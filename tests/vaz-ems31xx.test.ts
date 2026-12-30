/**
 * Исчерпывающие unit-тесты семейства Renault / Siemens / Continental EMS3132 (Largus K-Line 0x7A),
 * EMS3120 (Largus 2 CAN 7E0/7E8) и EMS3125 (Vesta / XRAY CAN 7E0/7E8):
 *  - Двухветвевая инициализация (K-Line Slow Init AT SP 4 / Fast Init fallback AT SP 5, CAN AT SP 6 + Flow Control)
 *  - Разбор паспорта (`21 80`, `22 F1 80/87/90/91/94/95`) и классификация `ems3132` / `ems3120` / `ems3125`
 *  - EMS3132: парсинг всех родных KWP-блоков `61 A2..61 AE` (~60 параметров + 17 флагов комплектации)
 *    и разнесение опроса по приоритетам через `PollSkipScheduler`
 *  - EMS3120 / EMS3125: парсинг реестра UDS DID `62 2001..2C04`, пакетный Multi-DID Mode 22,
 *    автоматический fallback на одиночные `22 XX XX` при NRC `13` / `31` и пресеты опроса
 *  - Прозрачный OBD-II fallback (Mode 01/03/04) с явной пометкой режима в паспорте ЭБУ
 *  - Чтение и сброс DTC (`17 FF 00`, `19 02 FF`, `14 FF 00`, `14 FF FF FF`) с `pending78`
 *  - ИМ (EMS3132 / EMS3120 IOControl + UDS 2F fallback) со строгими safety-проверками (`speed === 0`, `rpm === 0`)
 *  - Интеграция с `VazExtendedProtocol`, паспортом, виджетами `customSensors` и осциллографом.
 */

import assert from 'node:assert';
import { describe, test } from 'vitest';
import { BaseProtocol } from '../src/core/protocols/base.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import {
  classifyEms31xxVariant,
  EMS312X_DID_REGISTRY,
  EMS312X_EXTRA_FLAG_KEYS,
  EMS312X_EXTRA_SENSOR_IDS,
  EMS312X_POLL_PRESETS,
  EMS3120_ACTUATOR_MAP,
  EMS3132_ACTUATOR_MAP,
  EMS3132_CUSTOM_SENSOR_DEFS,
  EMS3132_EXTRA_FLAG_KEYS,
  EMS3132_EXTRA_SENSOR_IDS,
  EMS3132_KWP_BLOCKS,
  Ems31xxFrameParsers,
  formatEms3132ConfigFlags,
  getEms312xCustomSensorDefs,
  parseEms312xDidResponse,
  parseEms312xSingleDid,
  parseEms3132ConfigAE,
  parseEms3132KwpBlock,
  VazEms31xxProtocol
} from '../src/core/protocols/vaz-ems31xx.ts';
import { identifyEcuFirmware } from '../src/core/protocols/vaz-firmware-registry.ts';
import { resolveProfileGroup } from '../src/core/sensors.ts';
import { BUILTIN_PROFILES, VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import { getActuatorCatalogForFamily } from '../src/features/actuators/catalog.ts';
import { buildAllSensorsRows } from '../src/features/dashboard/all-sensors-store.ts';
import { getSupportedFlagsCatalog } from '../src/features/dashboard/flags-store.ts';
import { buildChannelsForProfile } from '../src/features/dashboard/osc-channels.ts';
import {
  activeEmsPollPreset,
  applyProfileContext,
  customWidgetsCatalog,
  emsPollPresets,
  isWidgetSupported,
  resetDashboardFeatureState,
  selectEmsPollPreset
} from '../src/features/dashboard/store.ts';
import { buildEcuInfoSections } from '../src/features/passport/sections.ts';
import { makeFakeElm } from './helpers/test-env.js';

function toHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes)
    .map((b) => (b & 0xff).toString(16).padStart(2, '0').toUpperCase())
    .join('');
}

function asciiBytes(text: string): number[] {
  return Array.from(text).map((ch) => ch.charCodeAt(0));
}

function sentCmds(elm: { sent: Array<{ cmd: string }> }): string[] {
  return elm.sent.map((entry) => entry.cmd);
}

/**
 * Упаковывает полезную нагрузку в CAN 11-bit ISO-TP кадры `7E8 ...` (Single Frame или FF+CF).
 */
function encodeCanIsoTp7E8(payload: Uint8Array | number[]): string {
  const bytes = Array.from(payload);
  if (bytes.length <= 7) {
    const padded = [bytes.length, ...bytes];
    while (padded.length < 8) padded.push(0x00);
    return `7E8 ${padded.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')}`;
  }
  const len = bytes.length;
  const lines: string[] = [];
  const ff = [0x10 | ((len >> 8) & 0x0f), len & 0xff, ...bytes.slice(0, 6)];
  lines.push(`7E8 ${ff.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')}`);
  let pos = 6;
  let sn = 1;
  while (pos < len) {
    const chunk = bytes.slice(pos, pos + 7);
    while (chunk.length < 7) chunk.push(0x00);
    const cf = [0x20 | (sn & 0x0f), ...chunk];
    lines.push(`7E8 ${cf.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')}`);
    pos += 7;
    sn = (sn + 1) & 0x0f;
  }
  return lines.join('\r');
}

function u16beBytes(val: number): [number, number] {
  const v = Math.max(0, Math.min(0xffff, Math.round(val)));
  return [(v >> 8) & 0xff, v & 0xff];
}

/**
 * Строит KWP-ответ EMS3132 `61 <BLK> ...` заданной длины с установкой байтов по смещениям.
 */
function buildKlineBlock(
  blockByte: number,
  totalLen: number,
  overrides: Record<number, number>
): string {
  const arr = new Array<number>(totalLen).fill(0);
  arr[0] = 0x61;
  arr[1] = blockByte & 0xff;
  for (const [idxStr, val] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    if (idx >= 2 && idx < totalLen) {
      arr[idx] = val & 0xff;
    }
  }
  return toHex(arr);
}

/**
 * Набор реалистичных KWP-ответов EMS3132 (`21 A2..21 AE`) для тестов.
 */
function makeEms3132BlockMap(
  opts: { rpm?: number; speed?: number; temp?: number; voltage?: number } = {}
): Record<string, string> {
  const rpm = opts.rpm ?? 820;
  const speed = opts.speed ?? 0;
  const tempRaw = Math.round(((opts.temp ?? 88) + 40) / 0.625);
  const voltRaw = Math.round(((opts.voltage ?? 14.1) - 8.0) / 0.032);
  const iatRaw = Math.round((28 + 40) / 0.625);
  const mapRaw = Math.round((34.35 - 10.3) / 0.37); // ~34.4 кПа
  const baroRaw = Math.round((104.65 - 100.95) / 0.37); // ~101.0 кПа
  const injRaw = Math.round(3.4 / 0.004); // 850
  const sparkRaw = Math.round((12.375 + 23.625) / 0.375); // 96 -> 12.4°
  const [rpmHi, rpmLo] = u16beBytes(rpm);
  const [injHi, injLo] = u16beBytes(injRaw);
  const [idleHi, idleLo] = u16beBytes(800);

  return {
    '21A2': buildKlineBlock(0xa2, 20, {
      2: 0xa8, // ignSwitch (0x80) | idle (0x20) | psSwitch (0x08)
      3: 0xa9, // acRequest (0x80) | acIdleUp (0x20) | gearN (0x08) | brakePressed (0x01)
      4: 0xe1, // o2_1Loop (0x80) | idleReg (0x40) | o2_2Loop (0x20) | cyl1Sync (0x01)
      5: 0x88, // crankSignal (0x80) | immoCodeSaved (0x08)
      6: 0x58, // hasWindshield (0x40) | hasAc (0x10) | hasPs (0x08)
      13: 68, // O2_1 = 0.68 V
      16: iatRaw, // IAT ~ 28.1 C
      17: voltRaw, // Voltage ~ 14.1 V
      19: 65 // Torque = 65*2 - 100 = 30 Nm
    }),
    '21A3': buildKlineBlock(0xa3, 16, {
      14: 25, // AC power = 500 W
      15: 60 // AC pressure = 1200 kPa
    }),
    '21A4': buildKlineBlock(0xa4, 18, {
      2: 0xe4, // mainRelay (0x80) | fuelPump (0x40) | fan1 (0x20) | mil (0x04)
      3: 0x58, // purgeActive (0x40) | o2_2Heater (0x10) | o2_1Heater (0x08)
      4: 0x04, // acCompressor (0x04)
      14: 132, // o2_1_reg_raw
      15: injHi,
      16: injLo,
      17: sparkRaw
    }),
    '21A5': buildKlineBlock(0xa5, 14, {
      12: rpmHi,
      13: rpmLo
    }),
    '21A6': buildKlineBlock(0xa6, 19, {
      16: 50, // purgeRate ~ 19.6%
      18: 45 // O2_2 = 0.45 V
    }),
    '21A7': buildKlineBlock(0xa7, 18, {
      15: 80, // IAC ~ 31.4%
      16: idleHi,
      17: idleLo
    }),
    '21A9': buildKlineBlock(0xa9, 16, {
      5: mapRaw,
      6: 32, // TPS raw angle = 32
      7: tempRaw,
      11: speed,
      12: 28, // TPS idle learned = 28
      13: baroRaw,
      14: 12, // knock avg
      15: 4 // sparkRetard = 1.5°
    }),
    '21AA': buildKlineBlock(0xaa, 7, {
      5: 134, // STFT = +4.7%
      6: 124 // LTFT = -3.1%
    }),
    '21AB': buildKlineBlock(0xab, 8, {
      6: 15, // idle_corr_calc
      7: 100 // idle_adapt ~ 39.2%
    }),
    '21AD': buildKlineBlock(0xad, 22, {
      12: 5, // misfire rate ~ 2.0%
      20: 14, // O2_1 heater = 14 Ohm
      21: 18 // O2_2 heater = 18 Ohm
    }),
    '21AE': buildKlineBlock(0xae, 7, {
      2: 0xc3, // vvt | o2_2 | mil | fanSpeedCtrl (MT gearbox=0)
      3: 0x14, // pencilCoils | fixedAcCompressor (3-wire O2_1=0)
      4: 0x02, // acInfoToEcu
      5: 0x59, // altDfPin | cabinHeater | brakeNc | absLink
      6: 0x60 // immo v3 | multiplex VSS
    })
  };
}

/**
 * Набор реалистичных UDS DID-значений EMS3120 / EMS3125 для одиночных и пакетных Multi-DID ответов.
 */
function makeEms312xDidBytesMap(
  opts: { rpm?: number; speed?: number; temp?: number; voltage?: number } = {}
): Record<string, number[]> {
  const rpm = opts.rpm ?? 780;
  const speed = opts.speed ?? 0;
  const temp = opts.temp ?? 90;
  const voltage = opts.voltage ?? 14.2;

  return {
    '2002': [...u16beBytes(rpm / 0.25)], // RPM
    '2001': [...u16beBytes((temp + 273) * 10)], // ДТОЖ
    '2005': [...u16beBytes(voltage * 100)], // АКБ
    '2003': [...u16beBytes(speed * 100)], // Скорость
    '243F': [...u16beBytes((31 + 273) * 10)], // ДТВ 31°C
    '240B': [...u16beBytes(345)], // ДАД 34.5 кПа
    '24D7': [...u16beBytes(348)], // ДАД лин. 34.8 кПа
    '2401': [...u16beBytes(1012)], // Давление наддува/впуска 101.2 кПа
    '242F': [...u16beBytes(120)], // Дроссель 6.0%
    '202E': [...u16beBytes(12000)], // Педаль газа 15.0%
    '2804': [...u16beBytes(850)], // Впрыск 3.40 мс
    '2807': [96], // УОЗ 12.4°
    '2422': [...u16beBytes(220)], // Расход воздуха ~11.0 кг/ч
    '2004': [...u16beBytes((42 + 400) / 0.03125)], // Крутящий момент 42.0 Нм
    '2024': [...u16beBytes(800 / 0.25)], // Уставка ХХ 800 об/мин
    '2850': [...u16beBytes((1.03 - 0.7) / 0.000009)], // Корр. смеси ~1.030 (+3.0%)
    '2873': [...u16beBytes((1.02 - 0.7) / 0.000009)],
    '2851': [Math.round((0.98 - 0.7) / 0.002353)], // Усил. адаптации ~0.980 (-2.0%)
    '2852': [132], // Смещение +16 мкс
    '284E': [0x01], // Замкнутый контур ДК1
    '2506': [0x01], // Нагрев ДК1 активен
    '244B': [128], // ШИМ нагрева ДК1 ~50.2%
    '244C': [64], // ШИМ нагрева ДК2 ~25.1%
    '24C4': [...u16beBytes(12)],
    '2822': [...u16beBytes(Math.round(25 / 0.001526))], // КПА ~25.0%
    '281C': [0x01], // Реле бензонасоса ВКЛ
    '2862': [0x01],
    '281B': [0x00],
    '287F': [18],
    '2493': [0x02], // Тест катализатора OK
    '2494': [0x02], // Тест ДК OK
    '2874': [...u16beBytes(5)], // Всего пропусков = 5
    '2841': [...u16beBytes(2)], // Цил 1 = 2
    '2842': [...u16beBytes(0)], // Цил 2 = 0
    '2843': [...u16beBytes(3)], // Цил 3 = 3
    '2844': [...u16beBytes(0)], // Цил 4 = 0
    '284D': [14], // Средняя детонация = 14
    '2847': [...u16beBytes(120)],
    '2848': [...u16beBytes(115)],
    '2849': [...u16beBytes(140)],
    '284A': [...u16beBytes(110)],
    '2033': [...u16beBytes(3500)], // Фазорегулятор ~35.0%
    '2156': [42],
    '2014': [0x01],
    '2016': [0x01],
    '2161': [0x01],
    '2162': [...u16beBytes(0)],
    '215B': [0x01],
    '2147': [0x01],
    '2414': [...u16beBytes(130)], // Уставка ДЗ 6.5%
    '2415': [...u16beBytes(122)],
    '2416': [...u16beBytes(118)],
    '2418': [...u16beBytes(750)], // 0.75 В
    '2419': [...u16beBytes(4250)], // 4.25 В
    '200B': [...u16beBytes(820)], // 0.82 В
    '200C': [...u16beBytes(410)], // 0.41 В
    '244D': [...u16beBytes((33 + 273) * 10)],
    '245D': [0x01],
    '24C9': [...u16beBytes(200)],
    '2457': [...u16beBytes(60)],
    '2536': [...u16beBytes(120)],
    '205A': [0x02], // ХХ активен
    '209A': [...u16beBytes((2.5 + 1024) / 0.03125)], // Адаптация ХХ +2.5 Нм
    '2246': [...u16beBytes((1.5 + 1024) / 0.03125)],
    '2067': [...u16beBytes(60 / 0.03125)],
    '2069': [...u16beBytes(55 / 0.03125)],
    '2021': [...u16beBytes(5010)], // 5.01 В
    '2022': [...u16beBytes(4990)], // 4.99 В
    '2023': [...u16beBytes(5000)], // 5.00 В
    '204A': [0x41], // Низкая скорость вентилятора (final + ECU)
    '2229': [0x01], // Запрос A/C
    '2092': [0x01], // Разрешение A/C
    '201E': [0x01], // Компрессор A/C ВКЛ
    '222A': [...u16beBytes(115)], // Давление хладагента 11.5 бар
    '2099': [102], // Нагрузка генератора ~40.0%
    '2057': [...u16beBytes(135)], // Мощность генератора 1.35 кВт
    '2010': [0x30], // Двигатель работает (code 3)
    '200E': [0x01],
    '202D': [0x00],
    '2048': [0x01],
    '2047': [0x01],
    '2090': [0x0f],
    '2070': [0x00],
    '2074': [0x00],
    '2076': [0x00],
    '2077': [0x00],
    '2C04': [0x04], // 3-я передача (code 4)
    '222E': [0x00],
    '2036': [0x00],
    '200F': [0x00],
    '2026': [0x02], // Стоп-сигнал активен
    '2222': [0x00],
    '222D': [0x01],
    '222C': [0x00],
    '204F': [0x10],
    '204E': [0x40], // Скорость достоверна
    '2079': [0x10], // Стояночный тормоз
    '2170': [0x01], // Лампа STOP
    '2050': [...u16beBytes(speed * 100)],
    '222B': [0x01],
    '2035': [90], // Уставка КК 90 км/ч
    '2039': [...u16beBytes(2500)],
    '204B': [0x01],
    '204C': [0x01],
    '203C': [0x01],
    '222F': [0x01],
    '203B': [0x01],
    '203E': [0x00],
    '2078': [0x00],
    '207A': [0],
    '207B': [0],
    '207C': [0],
    '207D': [0],
    '207E': [0],
    '2051': [0x00],
    '2226': [0x01],
    '2225': [0x01],
    '203D': [0x01],
    '203A': [0x01],
    '2041': [0x01]
  };
}

/**
 * Генерирует CAN ISO-TP ответ для одиночного или пакетного `22 <DID1>[<DID2>...]` запроса.
 */
function respondCanMode22(
  cmd: string,
  didMap: Record<string, number[]>,
  opts: { allowMulti?: boolean; multiNrc?: number; unsupportedDids?: Set<string> } = {}
): string | null {
  if (!cmd.startsWith('22') || cmd.length < 6 || (cmd.length - 2) % 4 !== 0) return null;
  const dids: string[] = [];
  for (let i = 2; i < cmd.length; i += 4) {
    dids.push(cmd.slice(i, i + 4).toUpperCase());
  }
  if (dids.length > 1) {
    if (opts.allowMulti === false) {
      return encodeCanIsoTp7E8([0x7f, 0x22, opts.multiNrc ?? 0x13]);
    }
    if (dids.some((d) => opts.unsupportedDids?.has(d))) {
      return encodeCanIsoTp7E8([0x7f, 0x22, 0x31]);
    }
  } else if (opts.unsupportedDids?.has(dids[0])) {
    return encodeCanIsoTp7E8([0x7f, 0x22, 0x31]);
  }

  const payload: number[] = [0x62];
  for (const did of dids) {
    const valBytes = didMap[did];
    if (!valBytes) return encodeCanIsoTp7E8([0x7f, 0x22, 0x31]);
    payload.push(
      Number.parseInt(did.slice(0, 2), 16),
      Number.parseInt(did.slice(2, 4), 16),
      ...valBytes
    );
  }
  return encodeCanIsoTp7E8(payload);
}

describe('VazEms31xxProtocol — паспорта, классификация и чистые парсеры', () => {
  test('парсит стандартный 26-байтный бинарный паспорт Renault 21 80 и ASCII 21 80', () => {
    const binary2180 = new Uint8Array([
      0x61, 0x80, 0x82, 0x00, 0x32, 0x63, 0x87, 0x44, 0x30, 0x33, 0x37, 0x82, 0x00, 0x32, 0x63,
      0x91, 0x00, 0xc5, 0x01, 0x02, 0x4b, 0x2a, 0x00, 0x00, 0x00, 0x00
    ]);
    const parsedBin = Ems31xxFrameParsers.parseIdent2180(toHex(binary2180), 'KLINE');
    assert.ok(parsedBin);
    assert.strictEqual(parsedBin.partNumber, '8200326387');
    assert.strictEqual(parsedBin.vdiag, '44');
    assert.strictEqual(parsedBin.supplierCode, '037');
    assert.strictEqual(parsedBin.hardwareNumber, '8200326391');
    assert.strictEqual(parsedBin.softwareNumber, '00C5');
    assert.strictEqual(parsedBin.softwareVersion, '0102');
    assert.strictEqual(parsedBin.calibrationId, '4B2A');

    const ascii2180 = `7F21786180${toHex(asciiBytes('S110140025A'))}`;
    const parsedAscii = Ems31xxFrameParsers.parseIdent2180(ascii2180, 'KLINE');
    assert.ok(parsedAscii);
    assert.strictEqual(parsedAscii.asciiIdent, 'S110140025A');
    assert.strictEqual(parsedAscii.calibrationId, 'S110140025A');
  });

  test('классифицирует ems3132 vs ems3120 vs ems3125 по шине и идентификаторам', () => {
    assert.strictEqual(
      classifyEms31xxVariant({ bus: 'KLINE', softwareId: 'S110140025A' }),
      'ems3132'
    );
    assert.strictEqual(classifyEms31xxVariant({ bus: 'CAN', hardwareId: 'HW4319R' }), 'ems3120');
    assert.strictEqual(classifyEms31xxVariant({ bus: 'CAN', softwareId: 'EMS3120' }), 'ems3120');
    assert.strictEqual(classifyEms31xxVariant({ bus: 'CAN', hardwareId: 'HW4952R' }), 'ems3125');
    assert.strictEqual(classifyEms31xxVariant({ bus: 'CAN', hardwareId: 'HW6049R' }), 'ems3125');
    assert.strictEqual(classifyEms31xxVariant({ bus: 'CAN', partNumber: '237106651R' }), 'ems3125');
    assert.strictEqual(classifyEms31xxVariant({ bus: 'CAN', partNumber: '237104789R' }), 'ems3120');

    const id3132 = identifyEcuFirmware({ softwareId: 'S110140025A', busHint: 'KLINE' });
    assert.strictEqual(id3132?.familyId, 'vaz_ems31xx');
    assert.strictEqual(id3132?.bus, 'KLINE');
    const id3125 = identifyEcuFirmware({ softwareId: 'HW6049R', busHint: 'CAN' });
    assert.strictEqual(id3125?.familyId, 'vaz_ems31xx');
    assert.strictEqual(id3125?.bus, 'CAN');
  });

  test('разбирает все родные KWP-блоки EMS3132 (61 A2..61 AD) и 17 флагов комплектации (61 AE)', () => {
    const blocks = makeEms3132BlockMap({ rpm: 840, speed: 45, temp: 90, voltage: 14.2 });
    const data = BaseProtocol.createEmptyData();

    for (const blk of ['A5', 'A9', 'A4', 'A2', 'A6', 'A7', 'AA', 'AB', 'AD', 'A3'] as const) {
      const parsed = parseEms3132KwpBlock(blk, blocks[`21${blk}`], data);
      assert.ok(parsed, `Блок 61 ${blk} должен успешно парситься`);
    }

    assert.strictEqual(data.rpm, 840);
    assert.strictEqual(data.speed, 45);
    assert.ok(Math.abs(data.temp - 90) <= 0.7);
    assert.ok(Math.abs(data.intakeTemp - 28.1) <= 0.7);
    assert.ok(Math.abs(data.voltage - 14.2) <= 0.05);
    assert.ok(Math.abs(data.mapKpa - 34.4) <= 0.5);
    assert.ok(Math.abs(data.baroKpa - 101.0) <= 0.5);
    assert.ok(data.boostKpa < -60);
    assert.strictEqual(data.injTime, 3.4);
    assert.strictEqual(data.spark, 12.4);
    assert.strictEqual(data.sparkRetard, 1.5);
    assert.strictEqual(data.o2Volt, 0.68);
    assert.strictEqual(data.o2Volt2, 0.45);
    assert.strictEqual(data.purgeRate, 19.6);
    assert.strictEqual(data.iacSteps, 31);
    assert.strictEqual(data.idleTarget, 800);
    assert.strictEqual(data.engineTorque, 30);
    assert.ok(data.stft > 4 && data.stft < 5);
    assert.ok(data.ltft < -2.5 && data.ltft > -3.5);
    assert.strictEqual(data.idleAdapt, 39.2);
    assert.strictEqual(data.adc.o2Resist1, 14);
    assert.strictEqual(data.adc.o2Resist2, 18);

    // Стандартные флаги и расширенные customSensors
    assert.strictEqual(data.flags.idle, true);
    assert.strictEqual(data.flags.fullLoad, false);
    assert.strictEqual(data.flags.acRequest, true);
    assert.strictEqual(data.flags.acAllowed, true);
    assert.strictEqual(data.flags.fuelPump, true);
    assert.strictEqual(data.flags.fan1, true);
    assert.strictEqual(data.flags.fan2, false);
    assert.strictEqual(data.flags.mil, true);
    assert.strictEqual(data.flags.lambda, true);
    assert.strictEqual(data.flags.o2_2_loop, true);
    assert.strictEqual(data.flags.purgeActive, true);
    assert.strictEqual(data.flags.knock, true);

    assert.strictEqual(data.customSensors.ems3132_tps_angle, 32);
    assert.strictEqual(data.customSensors.ems3132_tps_idle_learned, 28);
    assert.strictEqual(data.customSensors.ems3132_knock_avg, 12);
    assert.strictEqual(data.customSensors.ems3132_ac_power_w, 500);
    assert.strictEqual(data.customSensors.ems3132_ac_pressure_kpa, 1200);
    assert.strictEqual(data.customSensors.ems3132_misfire_rate_pct, 2);
    assert.strictEqual(data.customSensors.ems3132_o2_1_heater_ohm, 14);
    assert.strictEqual(data.customSensors.ems3132_o2_2_heater_ohm, 18);
    assert.strictEqual(data.customSensors.ems3132_main_relay, 1);
    assert.strictEqual(data.customSensors.ems3132_brake_pressed, 1);

    // 17 флагов комплектации из блока 61 AE
    const cfg = parseEms3132ConfigAE(blocks['21AE']);
    assert.ok(cfg);
    assert.strictEqual(cfg.vvtEnabled, true);
    assert.strictEqual(cfg.o2Sensor2Present, true);
    assert.strictEqual(cfg.gearboxType, 'МКПП');
    assert.strictEqual(cfg.milLampEnabled, true);
    assert.strictEqual(cfg.fanSpeedControl, true);
    assert.strictEqual(cfg.o2Sensor1Type, 'Трёхпроводной');
    assert.strictEqual(cfg.pencilCoils, true);
    assert.strictEqual(cfg.fixedCapacityAcCompressor, true);
    assert.strictEqual(cfg.lowFlowFuelPump, false);
    assert.strictEqual(cfg.acInfoToEcu, true);
    assert.strictEqual(cfg.alternatorDfPin, true);
    assert.strictEqual(cfg.cabinHeaterElement, true);
    assert.strictEqual(cfg.brakeNcContact, true);
    assert.strictEqual(cfg.absLinkPresent, true);
    assert.strictEqual(cfg.immoVersion, 'Версия 3');
    assert.strictEqual(cfg.vssLinkType, 'Мультиплекс');
    assert.strictEqual(formatEms3132ConfigFlags(cfg).length, 17);

    // Защита от битых/несовместимых кадров
    const bogusRpm = buildKlineBlock(0xa5, 14, { 12: 0xff, 13: 0xff });
    assert.strictEqual(parseEms3132KwpBlock('A5', bogusRpm), null);
    const shortA2 = '61A2000102';
    assert.strictEqual(parseEms3132KwpBlock('A2', shortA2), null);

    // Полное покрытие customSensors: каждый ключ cs.ems3132_* обязан быть описан в EMS3132_CUSTOM_SENSOR_DEFS
    const ems3132DefById = new Map(EMS3132_CUSTOM_SENSOR_DEFS.map((d) => [d.id, d]));
    const parsed3132Keys = Object.keys(data.customSensors);
    assert.strictEqual(parsed3132Keys.length, 36);
    for (const key of parsed3132Keys) {
      assert.ok(
        ems3132DefById.has(key),
        `Ключ customSensors.${key} должен присутствовать в EMS3132_CUSTOM_SENSOR_DEFS`
      );
    }
    const throttleStateDef = ems3132DefById.get('ems3132_throttle_state');
    assert.deepStrictEqual(throttleStateDef?.valueMap, {
      '0': 'Част.',
      '1': 'ХХ',
      '2': 'Полн.',
      '3': 'Неиспр.'
    });
  });

  test('разбирает одиночные и пакетные UDS DID EMS3120/3125 (62 2001..2C04) по всем группам', () => {
    assert.ok(
      EMS312X_DID_REGISTRY.size >= 115,
      'Реестр UDS DID должен покрывать все основные группы'
    );
    assert.ok(EMS312X_POLL_PRESETS.length >= 6);

    const didMap = makeEms312xDidBytesMap({ rpm: 2450, speed: 68, temp: 92, voltage: 14.3 });
    const data = BaseProtocol.createEmptyData();

    // Пакетный Multi-DID ответ 22 2002 2001 2005 (через ISO-TP FF+CF)
    const multiResp = respondCanMode22('22200220012005', didMap, { allowMulti: true });
    assert.ok(multiResp);
    const multiParsed = parseEms312xDidResponse(multiResp, data, ['2002', '2001', '2005']);
    assert.ok(multiParsed);
    assert.deepStrictEqual(multiParsed.decodedDids, ['2002', '2001', '2005']);
    assert.strictEqual(multiParsed.truncated, false);
    assert.strictEqual(data.rpm, 2450);
    assert.strictEqual(data.temp, 92);
    assert.strictEqual(data.voltage, 14.3);

    // Проверяем ключевые DID всех групп: топливо, воздух, зажигание/пропуски/детонация, E-Gas, климат, статусы
    for (const did of [
      '2003',
      '243F',
      '240B',
      '242F',
      '202E',
      '2804',
      '2807',
      '2422',
      '2004',
      '2024',
      '2850',
      '2851',
      '2852',
      '284E',
      '2822',
      '281C',
      '2874',
      '2841',
      '2842',
      '2843',
      '2844',
      '284D',
      '2847',
      '2033',
      '2414',
      '2418',
      '200B',
      '2021',
      '205A',
      '209A',
      '204A',
      '2229',
      '2092',
      '201E',
      '222A',
      '2099',
      '2057',
      '2C04',
      '204E',
      '2079',
      '2170',
      '2493',
      '2494'
    ]) {
      const resp = respondCanMode22(`22${did}`, didMap);
      assert.ok(resp, `Должен быть фикстурный ответ для DID ${did}`);
      const ok = parseEms312xSingleDid(resp, did, data);
      assert.ok(ok, `DID 22 ${did} должен корректно декодироваться`);
    }

    assert.strictEqual(data.speed, 68);
    assert.strictEqual(data.intakeTemp, 31);
    assert.strictEqual(data.mapKpa, 34.5);
    assert.strictEqual(data.throttle, 6);
    assert.strictEqual(data.customSensors.pedalPos, 15);
    assert.strictEqual(data.injTime, 3.4);
    assert.strictEqual(data.spark, 12.4);
    assert.ok(Math.abs(data.maf - 11.0) <= 0.1);
    assert.ok(data.cycleAir > 35 && data.cycleAir < 40);
    assert.strictEqual(data.engineTorque, 42);
    assert.strictEqual(data.idleTarget, 800);
    assert.ok(Math.abs(data.lambdaCorr - 1.03) <= 0.002);
    assert.ok(Math.abs(data.multAdapt - 0.98) <= 0.005);
    assert.strictEqual(data.customSensors.ems_fuel_adapt_offset_us, 16);
    assert.strictEqual(data.flags.lambda, true);
    assert.strictEqual(data.flags.fuelPump, true);
    assert.strictEqual(data.flags.fan1, true);
    assert.strictEqual(data.flags.fan2, false);
    assert.strictEqual(data.flags.acRequest, true);
    assert.strictEqual(data.flags.acAllowed, true);
    assert.strictEqual(data.flags.idle, true);
    assert.strictEqual(data.flags.knock, true);
    assert.strictEqual(data.readiness.cat, true);
    assert.strictEqual(data.readiness.o2, true);
    assert.strictEqual(data.misfires.total, 5);
    assert.strictEqual(data.misfires.cyl1, 2);
    assert.strictEqual(data.misfires.cyl3, 3);
    assert.strictEqual(data.misfires.cylSum, 5);
    assert.strictEqual(data.customSensors.ems_ac_pressure_bar, 11.5);
    assert.strictEqual(data.customSensors.ems_alt_power_kw, 1.35);
    assert.strictEqual(data.customSensors.ems_gear_engaged, 4);
    assert.strictEqual(data.customSensors.ems_vss_valid, 1);
    assert.strictEqual(data.customSensors.ems_handbrake, 1);
    assert.strictEqual(data.customSensors.ems_stop_lamp, 1);

    // Полное покрытие customSensors: каждый ключ target.customSensors.* из всех DID (включая 29 битовых флагов)
    // обязан присутствовать в getEms312xCustomSensorDefs() и в соответствующем пресете
    const allDidData = BaseProtocol.createEmptyData();
    for (const did of EMS312X_DID_REGISTRY.keys()) {
      const resp = respondCanMode22(`22${did}`, didMap);
      assert.ok(resp, `Фикстура должна содержать DID ${did}`);
      const ok = parseEms312xSingleDid(resp, did, allDidData);
      assert.ok(ok, `DID ${did} должен декодироваться`);
    }
    const fullEms312xDefs = getEms312xCustomSensorDefs();
    const fullDefById = new Map(fullEms312xDefs.map((d) => [d.id, d]));
    for (const key of Object.keys(allDidData.customSensors)) {
      assert.ok(
        fullDefById.has(key),
        `Ключ customSensors.${key} должен присутствовать в getEms312xCustomSensorDefs()`
      );
    }

    // Проверяем, что для каждого пресета каждый распакованный ключ его DID есть в getEms312xCustomSensorDefs(preset.id)
    for (const preset of EMS312X_POLL_PRESETS) {
      const presetData = BaseProtocol.createEmptyData();
      for (const did of preset.dids) {
        const resp = respondCanMode22(`22${did}`, didMap);
        assert.ok(resp);
        parseEms312xSingleDid(resp, did, presetData);
      }
      const presetDefIds = new Set(getEms312xCustomSensorDefs(preset.id).map((d) => d.id));
      for (const key of Object.keys(presetData.customSensors)) {
        assert.ok(
          presetDefIds.has(key),
          `В пресете ${preset.id} ключ customSensors.${key} должен присутствовать в getEms312xCustomSensorDefs('${preset.id}')`
        );
      }
    }
  });
});

describe('VazEms31xxProtocol — K-Line EMS3132 (0x7A, блоки 21 A2..AE и прореживание)', () => {
  test('инициализирует EMS3132, читает комплектацию 21 AE при старте и прореживает второстепенные блоки по приоритетам', async () => {
    const blocks = makeEms3132BlockMap({ rpm: 810, speed: 0, temp: 87, voltage: 14.0 });
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT SI') return 'BUS INIT: ...OK';
      if (cmd === '10C0') return '50C0';
      if (cmd === '2180') return `6180${toHex(asciiBytes('S110140025A'))}`;
      if (blocks[cmd]) return blocks[cmd];
      if (cmd === '3E') return '7E';
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(proto.isInitialized, true);
    assert.strictEqual(proto.detectedBus, 'KLINE');
    assert.strictEqual(proto.variant, 'ems3132');
    assert.strictEqual(proto.telemetryMode, 'native_kwp');
    assert.strictEqual(proto.detectedFirmware, 'S110140025A');
    assert.strictEqual(proto.getKeepAliveCommand(), '3E');
    assert.ok(
      proto.ems3132ConfigFlags,
      'Комплектация 21 AE должна быть прочитана при инициализации'
    );
    assert.strictEqual(proto.ems3132ConfigFlags?.vvtEnabled, true);
    assert.strictEqual(proto.ems3132ConfigFlags?.immoVersion, 'Версия 3');
    assert.deepStrictEqual(proto.getKlineReinitConfig(), {
      iiaCmd: 'AT IIA 7A',
      initHeader: 'AT SH 81 7A F1',
      protocolCode: '4',
      initCmd: 'AT SI',
      postInitCmd: '10C0',
      radr: '7A'
    });
    assert.ok(sentCmds(fakeElm).includes('AT SP 4'));
    assert.ok(sentCmds(fakeElm).includes('AT IIA 7A'));
    assert.ok(sentCmds(fakeElm).includes('AT SH 81 7A F1'));
    assert.ok(sentCmds(fakeElm).includes('10C0'));
    assert.ok(sentCmds(fakeElm).includes('2180'));
    assert.ok(sentCmds(fakeElm).includes('21AE'));

    // Проверяем паспорт и секцию комплектации EMS3132
    assert.strictEqual(await proto.checkEcuAlive(), true);
    const info = await proto.readEcuInfo();
    assert.strictEqual(info.calibrationId, 'S110140025A');
    assert.match(info.bus || '', /Slow Init 5-baud \(0x7A\)/);
    assert.match(info.telemetryModeLabel || '', /Нативный KWP2000/i);
    assert.strictEqual(info.emsConfigFlags?.length, 17);
    const sections = buildEcuInfoSections(info);
    assert.ok(sections.some((s) => /Комплектация EMS3132/i.test(s.title) && s.rows.length === 17));

    // Проверяем прореживание циклов PollSkipScheduler:
    const runCycleAndGet21Cmds = async (): Promise<string[]> => {
      const startIdx = fakeElm.sent.length;
      const d = await proto.pollCycle();
      assert.ok(d);
      return fakeElm.sent
        .slice(startIdx)
        .map((e) => e.cmd)
        .filter((c) => c.startsWith('21'));
    };

    // Цикл 0: опрашиваются все 10 динамических блоков (A5..A3), но НЕ 21AE
    const c0 = await runCycleAndGet21Cmds();
    assert.strictEqual(c0.length, EMS3132_KWP_BLOCKS.filter((b) => !b.initOnly).length);
    assert.ok(!c0.includes('21AE'), '21 AE не должен опрашиваться в цикле телеметрии');

    // Циклы 1 и 2: опрашиваются ТОЛЬКО 4 критичных блока (A5, A9, A4, A2)
    const c1 = await runCycleAndGet21Cmds();
    assert.deepStrictEqual(c1, ['21A5', '21A9', '21A4', '21A2']);
    const c2 = await runCycleAndGet21Cmds();
    assert.deepStrictEqual(c2, ['21A5', '21A9', '21A4', '21A2']);

    // Цикл 3: добавляются средние блоки (A6, A7, AA), редкие (AB, AD, A3) всё ещё пропущены
    const c3 = await runCycleAndGet21Cmds();
    assert.deepStrictEqual(c3, ['21A5', '21A9', '21A4', '21A2', '21A6', '21A7', '21AA']);

    // Циклы 4 и 5: снова только 4 критичных блока
    assert.deepStrictEqual(await runCycleAndGet21Cmds(), ['21A5', '21A9', '21A4', '21A2']);
    assert.deepStrictEqual(await runCycleAndGet21Cmds(), ['21A5', '21A9', '21A4', '21A2']);

    // Цикл 6: подключаются средние + редкие блоки (AB, AD, A3)
    const c6 = await runCycleAndGet21Cmds();
    assert.ok(
      c6.includes('21A5') && c6.includes('21AB') && c6.includes('21AD') && c6.includes('21A3')
    );
  });

  test('выполняет Fast Init fallback (AT SP 5, AT FI) при отказе Slow Init AT SP 4', async () => {
    const blocks = makeEms3132BlockMap({ rpm: 0, speed: 0, temp: 24, voltage: 12.6 });
    let currentSp = '0';
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd.startsWith('AT SP ')) {
        currentSp = cmd.slice(6).trim();
        return 'OK';
      }
      if (cmd === 'AT SI') return 'BUS INIT: ERROR';
      if (cmd === 'AT FI') return 'BUS INIT: OK';
      if (cmd === '10C0') return currentSp === '5' ? '50C0' : 'BUS INIT: ERROR';
      if (cmd === '2180') return `6180${toHex(asciiBytes('EMS3132'))}`;
      if (blocks[cmd]) return blocks[cmd];
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(proto.detectedBus, 'KLINE');
    assert.strictEqual(proto.variant, 'ems3132');
    assert.strictEqual(proto.telemetryMode, 'native_kwp');
    assert.strictEqual(proto._klineProtocolCode, '5');
    assert.ok(sentCmds(fakeElm).includes('AT SP 4'));
    assert.ok(sentCmds(fakeElm).includes('AT SP 5'));
    assert.ok(sentCmds(fakeElm).includes('AT FI'));
  });

  test('переходит в OBD-II fallback с явной пометкой в паспорте, если EMS3132 отклоняет блоки 21 A5/A9', async () => {
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT SI') return 'BUS INIT: ...OK';
      if (cmd === '10C0') return '50C0';
      if (cmd === '2180') return `6180${toHex(asciiBytes('S110140025A'))}`;
      if (cmd === '21A5' || cmd === '21A9') return '7F2112';
      if (cmd === 'AT DPN') return 'A4';
      if (cmd === '0100' || cmd === '01 00') return '41 00 08 38 00 00';
      if (cmd === '0120' || cmd === '01 20') return 'NO DATA';
      if (cmd === '010C') return '41 0C 0C 80'; // 800 RPM
      if (cmd === '010D') return '41 0D 00';
      if (cmd === '0105') return '41 05 7D';
      if (cmd === '010B') return '41 0B 24';
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(proto.telemetryMode, 'obd2_fallback');
    assert.strictEqual(proto.isPureObd2(), true);
    const info = await proto.readEcuInfo();
    assert.match(info.protocol, /OBD-II fallback/i);
    assert.match(info.telemetryModeLabel || '', /OBD-II fallback/i);
  });

  test('читает DTC 17 FF 00 с поддержкой pending78, расшифровывает через dtc-catalog и сбрасывает 14 FF 00', async () => {
    const blocks = makeEms3132BlockMap({ rpm: 0, speed: 0, voltage: 12.5 });
    let dtcCalls = 0;
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT SI') return 'BUS INIT: ...OK';
      if (cmd === '10C0') return '50C0';
      if (cmd === '2180') return `6180${toHex(asciiBytes('S110140025A'))}`;
      if (blocks[cmd]) return blocks[cmd];
      if (cmd === '17FF00') {
        dtcCalls++;
        if (dtcCalls === 1) return '7F1778';
        return '57020115E0030000';
      }
      if (cmd === '14FF00') return '7F147854';
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    const dtcs = await proto.readDtcCodes();
    assert.strictEqual(dtcCalls, 2);
    assert.strictEqual(dtcs.length, 2);
    assert.strictEqual(dtcs[0].code, 'P0115');
    assert.strictEqual(dtcs[0].isActive, true);
    assert.ok(dtcs[0].desc.length > 5 && !/неизвест/i.test(dtcs[0].desc));
    assert.strictEqual(dtcs[1].code, 'P0300');
    assert.strictEqual(dtcs[1].isActive, false);

    const cleared = await proto.clearDtcCodes();
    assert.strictEqual(cleared, true);
    assert.ok(sentCmds(fakeElm).includes('14FF00'));
  });

  test('выполняет ИМ EMS3132 (30 80 00 -> 30 80 11) и блокирует запуск при speed > 0 или rpm > 0', async () => {
    let liveRpm = 0;
    let liveSpeed = 0;
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT SI') return 'BUS INIT: ...OK';
      if (cmd === '10C0') return '50C0';
      if (cmd === '2180') return `6180${toHex(asciiBytes('S110140025A'))}`;
      const blocks = makeEms3132BlockMap({ rpm: liveRpm, speed: liveSpeed, voltage: 12.5 });
      if (blocks[cmd]) return blocks[cmd];
      if (cmd === '308000') return '708001';
      if (cmd === '308001') return '708002';
      if (cmd === '308011') return '708011';
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    const ok = await proto.runActuatorTest('pump_on', { durationMs: 200 });
    assert.strictEqual(ok, true);
    assert.ok(sentCmds(fakeElm).includes('308000'));
    assert.ok(sentCmds(fakeElm).includes('308011'));
    assert.strictEqual(EMS3132_ACTUATOR_MAP.pump_on.id, '80');

    liveRpm = 900;
    await assert.rejects(() => proto.runActuatorTest('fan1_on'), /двигатель работает.*0 об\/мин/i);

    liveRpm = 0;
    liveSpeed = 12;
    await assert.rejects(() => proto.runActuatorTest('pump_on'), /автомобиль в движении/i);
  });
});

describe('VazEms31xxProtocol — CAN EMS3120 / EMS3125 (UDS DID, Multi-DID, NRC fallback, пресеты)', () => {
  test('инициализирует EMS3125 по CAN с Multi-DID, читает паспорт F180..F195, пресеты и UDS DTC 19 02 FF с FTB', async () => {
    const didMap = makeEms312xDidBytesMap({ rpm: 760, speed: 0, temp: 90, voltage: 14.3 });
    let dtcCalls = 0;
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '2180') return encodeCanIsoTp7E8([0x7f, 0x21, 0x11]);
      if (cmd === '22F180') return encodeCanIsoTp7E8([0x62, 0xf1, 0x80, ...asciiBytes('BOOT3125')]);
      if (cmd === '22F187')
        return encodeCanIsoTp7E8([0x62, 0xf1, 0x87, ...asciiBytes('237106651R')]);
      if (cmd === '22F190')
        return encodeCanIsoTp7E8([0x62, 0xf1, 0x90, ...asciiBytes('XTAGFL110LY123456')]);
      if (cmd === '22F191') return encodeCanIsoTp7E8([0x62, 0xf1, 0x91, ...asciiBytes('HW4952R')]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3125')]);
      if (cmd === '22F195') return encodeCanIsoTp7E8([0x62, 0xf1, 0x95, ...asciiBytes('SW7214S')]);
      const m22 = respondCanMode22(cmd, didMap, { allowMulti: true });
      if (m22) return m22;
      if (cmd === '3E01') return encodeCanIsoTp7E8([0x7e, 0x01]);
      if (cmd === '1902FF') {
        dtcCalls++;
        if (dtcCalls === 1) return encodeCanIsoTp7E8([0x7f, 0x19, 0x78]);
        return encodeCanIsoTp7E8([0x59, 0x02, 0xff, 0x01, 0x05, 0x14, 0x89]);
      }
      if (cmd === '14FFFFFF') return encodeCanIsoTp7E8([0x54]);
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'auto' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(proto.detectedBus, 'CAN');
    assert.strictEqual(proto.variant, 'ems3125');
    assert.strictEqual(proto.telemetryMode, 'native_uds');
    assert.strictEqual(proto.multiDidActive, true);
    assert.strictEqual(proto.getActivePollPreset(), 'core');
    assert.strictEqual(proto.getKeepAliveCommand(), '3E01');
    assert.strictEqual(proto.getKlineReinitConfig(), null);

    for (const fcCmd of [
      'AT SP 6',
      'AT SH 7E0',
      'AT FCSH 7E0',
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CRA 7E8',
      'AT CAF 1'
    ]) {
      assert.ok(sentCmds(fakeElm).includes(fcCmd), `Ожидалась команда ${fcCmd}`);
    }

    // Опрос цикла core должен отправлять Multi-DID пачки по 3 DID (`22` + 12 hex = 14 символов)
    const startIdx = fakeElm.sent.length;
    const d0 = await proto.pollCycle();
    assert.ok(d0);
    const cycle0Cmds = fakeElm.sent.slice(startIdx).map((e) => e.cmd);
    assert.ok(
      cycle0Cmds.some((c) => c.startsWith('22') && c.length === 14),
      `Ожидались Multi-DID пачки по 3 DID, получено: ${cycle0Cmds.join(', ')}`
    );
    assert.strictEqual(d0.rpm, 760);
    assert.strictEqual(d0.temp, 90);
    assert.strictEqual(d0.mapKpa, 34.5);
    assert.strictEqual(d0.injTime, 3.4);
    assert.strictEqual(d0.spark, 12.4);
    assert.strictEqual(d0.customSensors.pedalPos, 15);

    // Переключение пресета на «Зажигание и пропуски» опрашивает цилиндровые пропуски 2841..2844 и детонацию 2847..284A
    assert.strictEqual(proto.setActivePollPreset('ignition_misfires'), true);
    assert.strictEqual(proto.getActivePollPreset(), 'ignition_misfires');
    const ignStart = fakeElm.sent.length;
    const dIgn = await proto.pollCycle();
    assert.ok(dIgn);
    const ignCmds = fakeElm.sent
      .slice(ignStart)
      .map((e) => e.cmd)
      .join(' ');
    assert.ok(ignCmds.includes('2841') && ignCmds.includes('2844') && ignCmds.includes('2847'));
    assert.strictEqual(dIgn.misfires.cyl1, 2);
    assert.strictEqual(dIgn.misfires.cyl3, 3);
    assert.strictEqual(dIgn.misfires.cylSum, 5);
    assert.strictEqual(dIgn.customSensors.ems_knock_cyl3, 140);

    // Паспорт и UDS DTC с FTB
    assert.strictEqual(await proto.checkEcuAlive(), true);
    const info = await proto.readEcuInfo();
    assert.strictEqual(info.vin, 'XTAGFL110LY123456');
    assert.strictEqual(info.hardwareId, 'HW4952R');
    assert.strictEqual(info.calibrationId, 'SW7214S');
    assert.match(info.telemetryModeLabel || '', /Multi-DID/i);

    const dtcs = await proto.readDtcCodes();
    assert.strictEqual(dtcCalls, 2);
    assert.strictEqual(dtcs.length, 1);
    assert.strictEqual(dtcs[0].code, 'P0105-14');
    assert.strictEqual(dtcs[0].ftbHex, '14');
    assert.strictEqual(dtcs[0].isActive, true);
    assert.ok(dtcs[0].ftbSymptom && dtcs[0].ftbSymptom.length > 3);

    assert.strictEqual(await proto.clearDtcCodes(), true);
    assert.ok(sentCmds(fakeElm).includes('14FFFFFF'));
  });

  test('автоматически откатывается на одиночные 22 XX XX при NRC 13 на Multi-DID во время опроса', async () => {
    const didMap = makeEms312xDidBytesMap({ rpm: 920, temp: 88, voltage: 14.1 });
    let rejectMultiNow = false;

    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3120')]);
      const m22 = respondCanMode22(cmd, didMap, { allowMulti: !rejectMultiNow, multiNrc: 0x13 });
      if (m22) return m22;
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3120' });
    proto.delay = async () => {};
    await proto.initEcu();
    assert.strictEqual(proto.multiDidActive, true);

    // Имитируем отказ ЭБУ на Multi-DID с NRC 13 в рабочем цикле
    rejectMultiNow = true;
    const sample1 = await proto.pollCycle();
    assert.ok(sample1);
    assert.strictEqual(proto.multiDidActive, false, 'NRC 13 должен отключить Multi-DID');
    assert.strictEqual(sample1.rpm, 920);
    assert.strictEqual(sample1.mapKpa, 34.5);

    // Следующий цикл уже отправляет строго одиночные 22 XX XX без Multi-DID
    const nextStart = fakeElm.sent.length;
    const sample2 = await proto.pollCycle();
    assert.ok(sample2);
    const nextCmds = fakeElm.sent
      .slice(nextStart)
      .map((e) => e.cmd)
      .filter((c) => c.startsWith('22'));
    assert.ok(nextCmds.length > 0);
    assert.ok(
      nextCmds.every((c) => c.length === 6),
      `После NRC 13 должны идти только одиночные 22 XX XX, получено: ${nextCmds.join(', ')}`
    );
  });

  test('автоматически откатывается на одиночные 22 XX XX при NRC 31 на Multi-DID (и помечает неподдерживаемые DID)', async () => {
    const didMap = makeEms312xDidBytesMap({ rpm: 850, temp: 85, voltage: 14.0 });

    // Сценарий A: блок отвечает NRC 31 на любой Multi-DID (даже при зондировании), но одиночные DID валидны
    const fakeElmA = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3120')]);
      const m22 = respondCanMode22(cmd, didMap, { allowMulti: false, multiNrc: 0x31 });
      if (m22) return m22;
      return 'OK';
    });

    const protoA = new VazEms31xxProtocol(fakeElmA, { variant: 'ems3120' });
    protoA.delay = async () => {};
    await protoA.initEcu();
    assert.strictEqual(protoA.telemetryMode, 'native_uds');
    assert.strictEqual(protoA.multiDidActive, false);
    const dA = await protoA.pollCycle();
    assert.ok(dA);
    assert.strictEqual(dA.rpm, 850);
    assert.strictEqual(dA.temp, 85);
    assert.strictEqual(dA.voltage, 14.0);

    // Сценарий B: блок поддерживает Multi-DID, но один конкретный DID (2822) не поддерживается (NRC 31)
    const unsupported = new Set(['2822']);
    const fakeElmB = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3125')]);
      const m22 = respondCanMode22(cmd, didMap, { allowMulti: true, unsupportedDids: unsupported });
      if (m22) return m22;
      return 'OK';
    });

    const protoB = new VazEms31xxProtocol(fakeElmB, { variant: 'ems3125' });
    protoB.delay = async () => {};
    await protoB.initEcu();
    assert.strictEqual(protoB.multiDidActive, true);
    const dB = await protoB.pollCycle();
    assert.ok(dB);
    // Multi-DID остаётся включённым, а неподдерживаемый DID 2822 больше не запрашивается
    assert.strictEqual(protoB.multiDidActive, true);
    const afterStart = fakeElmB.sent.length;
    protoB.resetPollScheduler();
    await protoB.pollCycle();
    const afterCmds = fakeElmB.sent
      .slice(afterStart)
      .map((e) => e.cmd)
      .join(' ');
    assert.ok(
      !afterCmds.includes('2822'),
      'Неподдерживаемый DID 2822 должен быть исключён из опроса'
    );
  });

  test('выполняет прозрачный OBD-II fallback (Mode 01/03/04), когда EMS3120 отклоняет нативные UDS DID, сохраняя ИМ и пометку в паспорте', async () => {
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '22F191') return encodeCanIsoTp7E8([0x62, 0xf1, 0x91, ...asciiBytes('HW4319R')]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3120')]);
      if (cmd.startsWith('2220')) return encodeCanIsoTp7E8([0x7f, 0x22, 0x31]);
      if (cmd === 'AT DPN') return 'A6';
      if (cmd === '0100' || cmd === '01 00') return '7E8 06 41 00 08 38 00 00';
      if (cmd === '0120' || cmd === '01 20') return 'NO DATA';
      if (cmd.startsWith('01')) {
        if (cmd.includes('0C') && cmd.includes('0D')) {
          return encodeCanIsoTp7E8([0x41, 0x0c, 0x00, 0x00, 0x0d, 0x00]);
        }
        if (cmd.includes('0C')) return '7E8 04 41 0C 00 00';
        if (cmd.includes('0D')) return '7E8 03 41 0D 00';
        if (cmd.includes('05')) return '7E8 03 41 05 7D';
        if (cmd.includes('0B')) return '7E8 03 41 0B 64';
        return 'NO DATA';
      }
      if (cmd === '1902FF' || cmd === '190209') return encodeCanIsoTp7E8([0x7f, 0x19, 0x11]);
      if (cmd === '17FF00') return encodeCanIsoTp7E8([0x7f, 0x17, 0x11]);
      if (cmd === '03') return '7E8 04 43 01 01 30';
      if (cmd === '07') return '7E8 02 47 00';
      if (cmd === '14FFFFFF' || cmd === '14FF00') return encodeCanIsoTp7E8([0x7f, 0x14, 0x11]);
      if (cmd === '04') return '7E8 01 44';
      if (cmd === '303500') return encodeCanIsoTp7E8([0x70, 0x35, 0x01]);
      if (cmd === '303501') return encodeCanIsoTp7E8([0x70, 0x35, 0x02]);
      if (cmd === '303511') return encodeCanIsoTp7E8([0x70, 0x35, 0x11]);
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'auto' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(proto.variant, 'ems3120');
    assert.strictEqual(proto.telemetryMode, 'obd2_fallback');
    assert.strictEqual(proto.isPureObd2(), true);
    assert.strictEqual(proto.capabilities.actuators, true);

    const info = await proto.readEcuInfo();
    assert.match(info.protocol, /OBD-II fallback/i);
    assert.match(info.telemetryModeLabel || '', /OBD-II fallback/i);

    const sample = await proto.pollCycle();
    assert.ok(sample);
    assert.strictEqual(sample.rpm, 0);
    assert.strictEqual(sample.speed, 0);

    const dtcs = await proto.readDtcCodes();
    assert.ok(dtcs.some((d) => d.code === 'P0130'));
    assert.strictEqual(await proto.clearDtcCodes(), true);
    assert.ok(sentCmds(fakeElm).includes('04'));

    assert.strictEqual(EMS3120_ACTUATOR_MAP.inj1_test.id, '35');
    const actOk = await proto.runActuatorTest('inj1_test', { durationMs: 200 });
    assert.strictEqual(actOk, true);
    assert.ok(sentCmds(fakeElm).includes('303500'));
    assert.ok(sentCmds(fakeElm).includes('303511'));
  });

  test('переключается на UDS 2F 00 <ID> при 7F 30 11 и блокирует resetController (11 01) при rpm > 0', async () => {
    let liveRpm = 0;
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3125')]);
      const didMap = makeEms312xDidBytesMap({ rpm: liveRpm, speed: 0, voltage: 12.6 });
      const m22 = respondCanMode22(cmd, didMap, { allowMulti: true });
      if (m22) return m22;
      if (cmd === '302900') return encodeCanIsoTp7E8([0x7f, 0x30, 0x11]);
      if (cmd === '2F002903FF') return encodeCanIsoTp7E8([0x6f, 0x00, 0x29, 0x03]);
      if (cmd === '2F002901') return encodeCanIsoTp7E8([0x6f, 0x00, 0x29, 0x01]);
      if (cmd === '2F002900') return encodeCanIsoTp7E8([0x6f, 0x00, 0x29, 0x00]);
      if (cmd === '1101') return encodeCanIsoTp7E8([0x51, 0x01]);
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3125' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(EMS3120_ACTUATOR_MAP.coil1_test.id, '29');
    const coilOk = await proto.runActuatorTest('coil1_test', { durationMs: 150 });
    assert.strictEqual(coilOk, true);
    assert.ok(sentCmds(fakeElm).includes('2F002903FF'));
    assert.ok(sentCmds(fakeElm).includes('2F002900'));

    assert.strictEqual(await proto.resetController(), 'ok');

    liveRpm = 850;
    await assert.rejects(() => proto.resetController(), /0 об\/мин/i);
  });
});

describe('Интеграция EMS31xx с VazExtendedProtocol, UI виджетами customSensors и профилями', () => {
  test('vaz_auto определяет CAN EMS3120, делегирует пресеты и подключает customSensors в UI/осциллограф', async () => {
    const didMap = makeEms312xDidBytesMap({ rpm: 780, speed: 0, temp: 86, voltage: 14.1 });
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT FI') return 'BUS INIT: ERROR';
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3120')]);
      if (cmd === '22F191') return encodeCanIsoTp7E8([0x62, 0xf1, 0x91, ...asciiBytes('HW4319R')]);
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      const m22 = respondCanMode22(cmd, didMap, { allowMulti: true });
      if (m22) return m22;
      if (cmd === '220091' || cmd === '22009A' || cmd === '0904') return 'NO DATA';
      return 'OK';
    });

    const vaz = new VazExtendedProtocol(fakeElm, { id: 'vaz_auto', ecuFamily: 'auto' });
    vaz.delay = async () => {};
    await vaz.initEcu();

    assert.strictEqual(vaz.detectedFamily?.id, 'vaz_ems31xx');
    assert.ok(vaz._ems31xxDelegate instanceof VazEms31xxProtocol);
    assert.strictEqual(vaz._ems31xxDelegate.variant, 'ems3120');
    assert.strictEqual(vaz.detectedBus, 'CAN');
    assert.strictEqual(vaz.getActuatorFamilyId(), 'vaz_ems31xx');
    assert.deepStrictEqual(vaz.getExtraSupportedSensorIds(), [...EMS312X_EXTRA_SENSOR_IDS]);
    assert.deepStrictEqual(vaz.getExtraSupportedFlagKeys(), [...EMS312X_EXTRA_FLAG_KEYS]);
    assert.ok(vaz.customPids.some((cp) => cp.id === 'pedalPos'));
    assert.ok(vaz.customPids.some((cp) => cp.id === 'ems_fan_any_req'));
    assert.ok(vaz.customPids.some((cp) => cp.id === 'ems_fan_low_ecu'));
    assert.ok(vaz.customPids.some((cp) => cp.id === 'ems_fan_low_ac'));
    assert.strictEqual(vaz.getPollPresets().length, EMS312X_POLL_PRESETS.length);

    const data = await vaz.pollCycle();
    assert.strictEqual(data?.rpm, 780);

    // Проверяем интеграцию с Dashboard стором, «Всеми датчиками», флагами и осциллографом
    const profile = BUILTIN_PROFILES.find((p) => p.id === 'vaz_ems3120');
    assert.ok(profile);
    resetDashboardFeatureState();
    applyProfileContext(profile, vaz);
    assert.strictEqual(emsPollPresets.value.length, EMS312X_POLL_PRESETS.length);
    assert.strictEqual(activeEmsPollPreset.value, 'core');
    assert.ok(customWidgetsCatalog.value.some((w) => w.id === 'custom:pedalPos'));
    assert.ok(customWidgetsCatalog.value.some((w) => w.id === 'custom:ems_fan_any_req'));
    assert.strictEqual(isWidgetSupported('custom:pedalPos', profile, vaz), true);
    for (const wid of [
      'extra-map',
      'extra-boost',
      'extra-baro',
      'extra-stft',
      'extra-ltft',
      'o2-volt2',
      'purge-rate',
      'mult-adapt',
      'add-adapt',
      'extra-idle-adapt',
      'misfires'
    ]) {
      assert.strictEqual(isWidgetSupported(wid, profile, vaz), true, `EMS3120 widget ${wid}`);
    }

    const flagKeys = getSupportedFlagsCatalog('vaz_kline', vaz).map((f) => f.flagKey);
    for (const fk of EMS312X_EXTRA_FLAG_KEYS) {
      assert.ok(flagKeys.includes(fk), `EMS3120 flags must include ${fk}`);
    }
    assert.ok(!flagKeys.includes('o2_2_loop') && !flagKeys.includes('o2_2_ready'));

    const allRowIds = new Set(
      buildAllSensorsRows({ profile, protocol: vaz, data, hasLiveFrame: true }).map((r) => r.id)
    );
    for (const sid of [
      'mapKpa',
      'boostKpa',
      'baroKpa',
      'stft',
      'ltft',
      'o2Volt2',
      'purgeRate',
      'multAdapt',
      'addAdapt',
      'idleAdapt'
    ]) {
      assert.ok(allRowIds.has(sid), `EMS3120 All Sensors must include ${sid}`);
    }

    const oscChannels = buildChannelsForProfile(profile, vaz);
    assert.ok(oscChannels['custom:pedalPos']);
    assert.ok(oscChannels['custom:ems_fan_any_req']);
    for (const chId of ['mapKpa', 'boostKpa', 'baroKpa', 'stft', 'ltft', 'o2Volt2']) {
      assert.ok(oscChannels[chId], `EMS3120 osc must include ${chId}`);
    }

    // Переключение пресета через UI-функцию обновляет каталог customSensors
    assert.strictEqual(selectEmsPollPreset('climate_cooling'), true);
    assert.strictEqual(activeEmsPollPreset.value, 'climate_cooling');
    assert.ok(customWidgetsCatalog.value.some((w) => w.id === 'custom:ems_ac_pressure_bar'));
    assert.strictEqual(selectEmsPollPreset('statuses'), true);
    for (const bitId of [
      'ems_clutch_info_unavail',
      'ems_at_limp_mode',
      'ems_vss_valid',
      'ems_handbrake',
      'ems_stop_lamp',
      'ems_aeb_req'
    ]) {
      assert.ok(
        customWidgetsCatalog.value.some((w) => w.id === `custom:${bitId}`),
        `Statuses preset must expose custom:${bitId}`
      );
    }
    resetDashboardFeatureState();
  });

  test('vaz_auto определяет K-Line 0x7A EMS3132 и подключает customSensors EMS3132 в UI', async () => {
    const blocks = makeEms3132BlockMap({ rpm: 810, speed: 0, temp: 84, voltage: 13.9 });
    let activeRadr = '10';
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd.startsWith('AT IIA ')) {
        activeRadr = cmd.slice(7).trim().toUpperCase();
        return 'OK';
      }
      if (cmd === 'AT FI') return 'BUS INIT: ERROR';
      if (cmd === '84') return 'BUS INIT: ERROR';
      if (
        cmd === '220091' ||
        cmd === '22009A' ||
        cmd === '0904' ||
        cmd === '22F194' ||
        cmd === '22F187' ||
        cmd === '22F191'
      ) {
        return 'CAN ERROR';
      }
      if (cmd === 'AT SI') return activeRadr === '7A' ? 'BUS INIT: ...OK' : 'BUS INIT: ERROR';
      if (cmd === '10C0' && activeRadr === '7A') return '50C0';
      if (cmd === '2180' && activeRadr === '7A') return `6180${toHex(asciiBytes('S110140025A'))}`;
      if (activeRadr === '7A' && blocks[cmd]) return blocks[cmd];
      return 'OK';
    });

    const vaz = new VazExtendedProtocol(fakeElm, { id: 'vaz_auto', ecuFamily: 'auto' });
    vaz.delay = async () => {};
    await vaz.initEcu();

    assert.strictEqual(vaz.detectedFamily?.id, 'vaz_ems31xx');
    assert.ok(vaz._ems31xxDelegate instanceof VazEms31xxProtocol);
    assert.strictEqual(vaz._ems31xxDelegate.variant, 'ems3132');
    assert.strictEqual(vaz.detectedBus, 'KLINE');
    assert.strictEqual(vaz.getActuatorFamilyId(), 'vaz_ems3132');
    assert.deepStrictEqual(vaz.getExtraSupportedSensorIds(), [...EMS3132_EXTRA_SENSOR_IDS]);
    assert.deepStrictEqual(vaz.getExtraSupportedFlagKeys(), [...EMS3132_EXTRA_FLAG_KEYS]);
    assert.strictEqual(vaz.customPids.length, EMS3132_CUSTOM_SENSOR_DEFS.length);
    assert.ok(vaz.customPids.some((cp) => cp.id === 'ems3132_o2_1_heater_ohm'));
    assert.ok(vaz.customPids.some((cp) => cp.id === 'ems3132_throttle_state'));
    assert.deepStrictEqual(vaz.getKlineReinitConfig(), {
      iiaCmd: 'AT IIA 7A',
      initHeader: 'AT SH 81 7A F1',
      protocolCode: '4',
      initCmd: 'AT SI',
      postInitCmd: '10C0',
      radr: '7A'
    });

    const profile = BUILTIN_PROFILES.find((p) => p.id === 'vaz_ems3132');
    assert.ok(profile);
    resetDashboardFeatureState();
    applyProfileContext(profile, vaz);
    assert.strictEqual(emsPollPresets.value.length, 0);
    assert.ok(customWidgetsCatalog.value.some((w) => w.id === 'custom:ems3132_o2_1_heater_ohm'));
    assert.ok(customWidgetsCatalog.value.some((w) => w.id === 'custom:ems3132_ign_switch'));
    assert.strictEqual(isWidgetSupported('custom:ems3132_o2_1_heater_ohm', profile, vaz), true);
    for (const wid of [
      'extra-map',
      'extra-boost',
      'extra-baro',
      'extra-stft',
      'extra-ltft',
      'o2-volt2',
      'purge-rate',
      'mult-adapt',
      'extra-idle-adapt'
    ]) {
      assert.strictEqual(isWidgetSupported(wid, profile, vaz), true, `EMS3132 widget ${wid}`);
    }
    assert.strictEqual(isWidgetSupported('add-adapt', profile, vaz), false);
    assert.strictEqual(isWidgetSupported('misfires', profile, vaz), false);

    const flags3132 = getSupportedFlagsCatalog('vaz_kline', vaz).map((f) => f.flagKey);
    for (const fk of EMS3132_EXTRA_FLAG_KEYS) {
      assert.ok(flags3132.includes(fk), `EMS3132 flags must include ${fk}`);
    }

    const osc3132 = buildChannelsForProfile(profile, vaz);
    for (const chId of ['mapKpa', 'boostKpa', 'baroKpa', 'stft', 'ltft', 'o2Volt2']) {
      assert.ok(osc3132[chId], `EMS3132 osc must include ${chId}`);
    }

    const allRows3132 = new Set(
      buildAllSensorsRows({ profile, protocol: vaz, hasLiveFrame: false }).map((r) => r.id)
    );
    for (const sid of EMS3132_EXTRA_SENSOR_IDS) {
      assert.ok(allRows3132.has(sid), `EMS3132 All Sensors must include ${sid}`);
    }
    for (const def of EMS3132_CUSTOM_SENSOR_DEFS) {
      assert.ok(allRows3132.has(def.id), `EMS3132 All Sensors must include ${def.id}`);
    }
    resetDashboardFeatureState();
  });

  test('профили vaz_ems3132 / vaz_ems3120 / vaz_ems3125 зарегистрированы в BUILTIN_PROFILES и каталоге ИМ', async () => {
    const profile3132 = BUILTIN_PROFILES.find((p) => p.id === 'vaz_ems3132');
    const profile3120 = BUILTIN_PROFILES.find((p) => p.id === 'vaz_ems3120');
    const profile3125 = BUILTIN_PROFILES.find((p) => p.id === 'vaz_ems3125');
    assert.ok(profile3132, 'Профиль vaz_ems3132 должен присутствовать в BUILTIN_PROFILES');
    assert.ok(profile3120, 'Профиль vaz_ems3120 должен присутствовать в BUILTIN_PROFILES');
    assert.ok(profile3125, 'Профиль vaz_ems3125 должен присутствовать в BUILTIN_PROFILES');
    for (const p of [profile3132, profile3120, profile3125]) {
      assert.strictEqual(p.protocolType, 'vaz_ext');
      assert.strictEqual(p.ecuFamily, 'vaz_ems31xx');
    }
    assert.strictEqual(profile3132.ecuVariant, 'ems3132');
    assert.strictEqual(profile3120.ecuVariant, 'ems3120');
    assert.strictEqual(profile3125.ecuVariant, 'ems3125');

    const mgr = new VehicleProfileManager();
    const fakeElm = makeFakeElm(() => 'OK');
    const proto = await mgr.createProtocolInstance(fakeElm, profile3120);
    assert.ok(proto instanceof VazExtendedProtocol);
    assert.strictEqual(resolveProfileGroup(profile3132), 'vaz_kline');
    assert.strictEqual(resolveProfileGroup(profile3120), 'obd2');
    assert.strictEqual(resolveProfileGroup(profile3125), 'obd2');

    const cat3132 = getActuatorCatalogForFamily('vaz_ems3132');
    assert.strictEqual(cat3132.isCanUds, false);
    assert.strictEqual(cat3132.relays.length, 10);
    assert.strictEqual(cat3132.injectors.length, 0);
    assert.strictEqual(cat3132.coils.length, 0);
    assert.ok(cat3132.relays.some((r) => r.id === 'purge_valve_on'));
    assert.ok(cat3132.relays.some((r) => r.id === 'iac_valve_on'));
    assert.ok(cat3132.relays.some((r) => r.id === 'overheat_lamp_on'));

    const cat3120 = getActuatorCatalogForFamily('vaz_ems31xx', { bus: 'CAN' });
    assert.strictEqual(cat3120.isCanUds, true);
    assert.strictEqual(cat3120.relays.length, 5);
    assert.strictEqual(cat3120.injectors.length, 4);
    assert.strictEqual(cat3120.coils.length, 4);
    assert.ok(cat3120.relays.some((r) => r.id === 'purge_valve_on'));
  });
});
