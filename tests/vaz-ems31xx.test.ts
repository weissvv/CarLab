/**
 * Unit-тесты семейства Renault / Siemens / Continental EMS3132 (Largus K-Line 0x7A),
 * EMS3120 (Largus 2 CAN 7E0/7E8) и EMS3125 (Vesta / XRAY CAN 7E0/7E8):
 *  - Двухветвевая инициализация (K-Line Slow Init AT SP 4 / Fast Init fallback AT SP 5, CAN AT SP 6 + Flow Control)
 *  - Разбор паспорта (`21 80`, `22 F1 80/87/90/91/94/95`) и классификация `ems3132` / `ems3120` / `ems3125`
 *  - Живая телеметрия в `TelemetryData` + прозрачный fallback на `Obd2Protocol` (Mode 01/03/04)
 *  - Чтение и сброс DTC (`17 FF 00`, `19 02 FF`, `14 FF 00`, `14 FF FF FF`) с `pending78` и словарём `dtc-catalog`
 *  - ИМ (EMS3132 / EMS3120 IOControl) и строгие safety-блокировки (`speed === 0`, `rpm === 0`)
 *  - Интеграция с `VazExtendedProtocol` (`vaz_auto` и явный профиль `vaz_ems31xx`), профилями и каталогом ИМ.
 */

import assert from 'node:assert';
import { describe, test } from 'vitest';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import {
  classifyEms31xxVariant,
  EMS3120_ACTUATOR_MAP,
  EMS3132_ACTUATOR_MAP,
  Ems31xxFrameParsers,
  VazEms31xxProtocol
} from '../src/core/protocols/vaz-ems31xx.ts';
import { identifyEcuFirmware } from '../src/core/protocols/vaz-firmware-registry.ts';
import { resolveProfileGroup } from '../src/core/sensors.ts';
import { BUILTIN_PROFILES, VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import { getActuatorCatalogForFamily } from '../src/features/actuators/catalog.ts';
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

interface TelemetryFixtureInput {
  rpm?: number;
  speed?: number;
  temp?: number;
  intakeTemp?: number;
  mapKpa?: number;
  throttlePct?: number;
  voltage?: number;
  spark?: number;
  injMs?: number;
  o2Volt?: number;
  o2Volt2?: number;
  stftPct?: number;
  ltftPct?: number;
  purgePct?: number;
  idleTarget?: number;
  iacOrPedal?: number;
  baroKpa?: number;
  fl1?: number;
  fl2?: number;
  dtcCount?: number;
  calcLoadPct?: number;
  misfires?: [number, number, number, number];
}

function buildEmsTelemetryPayload(input: TelemetryFixtureInput = {}): number[] {
  const rpmRaw = Math.round((input.rpm ?? 820) * 4);
  const speed = input.speed ?? 0;
  const temp = Math.round((input.temp ?? 88) + 40);
  const intakeTemp = Math.round((input.intakeTemp ?? 32) + 40);
  const mapRaw = Math.round((input.mapKpa ?? 34.5) * 10);
  const throttle = Math.round(((input.throttlePct ?? 4.7) * 255) / 100);
  const voltage = Math.round((input.voltage ?? 14.1) * 10);
  const sparkRaw = Math.round((input.spark ?? 12.5) * 2) & 0xff;
  const injRaw = Math.round((input.injMs ?? 3.4) / 0.004);
  const o2 = Math.round((input.o2Volt ?? 0.65) / 0.005);
  const o2_2 = Math.round((input.o2Volt2 ?? 0.45) / 0.005);
  const stft = Math.round(((input.stftPct ?? 2.34) * 128) / 100 + 128);
  const ltft = Math.round(((input.ltftPct ?? -1.56) * 128) / 100 + 128);
  const purge = Math.round(((input.purgePct ?? 20) * 255) / 100);
  const idleTarget = Math.round((input.idleTarget ?? 800) / 10);
  const iacOrPedal = input.iacOrPedal ?? 42;
  const baro = Math.round(input.baroKpa ?? 100);
  const fl1 = input.fl1 ?? 0x31; // idle | fuelPump | fan1
  const fl2 = input.fl2 ?? 0x15; // lambda | o2Ready | purgeActive
  const dtcCount = input.dtcCount ?? 1;
  const calcLoad = Math.round(((input.calcLoadPct ?? 25.1) * 255) / 100);

  const out = [
    (rpmRaw >> 8) & 0xff,
    rpmRaw & 0xff,
    speed & 0xff,
    temp & 0xff,
    intakeTemp & 0xff,
    (mapRaw >> 8) & 0xff,
    mapRaw & 0xff,
    throttle & 0xff,
    voltage & 0xff,
    sparkRaw,
    (injRaw >> 8) & 0xff,
    injRaw & 0xff,
    o2 & 0xff,
    o2_2 & 0xff,
    stft & 0xff,
    ltft & 0xff,
    purge & 0xff,
    idleTarget & 0xff,
    iacOrPedal & 0xff,
    baro & 0xff,
    fl1 & 0xff,
    fl2 & 0xff,
    dtcCount & 0xff,
    calcLoad & 0xff
  ];
  if (input.misfires) {
    out.push(...input.misfires);
  }
  return out;
}

describe('VazEms31xxProtocol — парсеры паспорта, классификация и телеметрия', () => {
  test('парсит стандартный 26-байтный бинарный паспорт Renault 21 80 и ASCII 21 80', () => {
    // 61 80 + 5B part + 1B vdiag + 3B supplier("037") + 5B hw + 2B sw + 2B ver + 2B cal + 4B tail
    const binary2180 = new Uint8Array([
      0x61,
      0x80,
      0x82,
      0x00,
      0x32,
      0x63,
      0x87, // partNumber
      0x44, // vdiag
      0x30,
      0x33,
      0x37, // supplier "037" (Siemens)
      0x82,
      0x00,
      0x32,
      0x63,
      0x91, // hardwareNumber
      0x00,
      0xc5, // softwareNumber
      0x01,
      0x02, // softwareVersion
      0x4b,
      0x2a, // calibrationId
      0x00,
      0x00,
      0x00,
      0x00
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

    // ASCII-вариант 21 80 (например, S110140025A) с ведущим pending78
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

    // Проверка реестра прошивок (K-Line и CAN для EMS3132/3120/3125)
    const id3132 = identifyEcuFirmware({ softwareId: 'S110140025A', busHint: 'KLINE' });
    assert.strictEqual(id3132?.familyId, 'vaz_ems31xx');
    assert.strictEqual(id3132?.bus, 'KLINE');
    const id3125 = identifyEcuFirmware({ softwareId: 'HW6049R', busHint: 'CAN' });
    assert.strictEqual(id3125?.familyId, 'vaz_ems31xx');
    assert.strictEqual(id3125?.bus, 'CAN');
  });

  test('разбирает телеметрию EMS3132 (61 01) и EMS3120/3125 (62 20 01) и отбрасывает битые кадры', () => {
    const payload = buildEmsTelemetryPayload({
      rpm: 850,
      speed: 42,
      temp: 91,
      intakeTemp: 28,
      mapKpa: 36.2,
      throttlePct: 12.5,
      voltage: 14.2,
      spark: 14.5,
      injMs: 3.6,
      o2Volt: 0.72,
      o2Volt2: 0.44,
      stftPct: 3.125,
      ltftPct: -2.344,
      purgePct: 30,
      idleTarget: 840,
      iacOrPedal: 55,
      baroKpa: 101,
      fl1: 0x35, // idle | acRequest | fuelPump | fan1
      fl2: 0x15, // lambda | o2Ready | purgeActive
      dtcCount: 2,
      calcLoadPct: 32,
      misfires: [1, 0, 2, 0]
    });

    const klData = Ems31xxFrameParsers.parseEms3132Frame2101(`6101${toHex(payload)}`);
    assert.ok(klData);
    assert.strictEqual(klData.rpm, 850);
    assert.strictEqual(klData.speed, 42);
    assert.strictEqual(klData.temp, 91);
    assert.strictEqual(klData.intakeTemp, 28);
    assert.strictEqual(klData.mapKpa, 36.2);
    assert.strictEqual(klData.baroKpa, 101);
    assert.strictEqual(klData.boostKpa, -64.8);
    assert.strictEqual(klData.voltage, 14.2);
    assert.strictEqual(klData.spark, 14.5);
    assert.strictEqual(klData.injTime, 3.6);
    assert.strictEqual(klData.o2Volt, 0.72);
    assert.strictEqual(klData.o2Volt2, 0.44);
    assert.strictEqual(klData.iacSteps, 55);
    assert.strictEqual(klData.flags.idle, true);
    assert.strictEqual(klData.flags.acRequest, true);
    assert.strictEqual(klData.flags.fuelPump, true);
    assert.strictEqual(klData.flags.fan1, true);
    assert.strictEqual(klData.flags.lambda, true);
    assert.strictEqual(klData.flags.purgeActive, true);
    assert.strictEqual(klData.misfires.cyl1, 1);
    assert.strictEqual(klData.misfires.cyl3, 2);
    assert.strictEqual(klData.misfires.total, 3);

    const canFrame = encodeCanIsoTp7E8([0x62, 0x20, 0x01, ...payload]);
    const canData = Ems31xxFrameParsers.parseEms312xFrame222001(canFrame, null, 'ems3125');
    assert.ok(canData);
    assert.strictEqual(canData.rpm, 850);
    assert.strictEqual(canData.mapKpa, 36.2);
    assert.ok(canData.customSensors.pedalPos > 20 && canData.customSensors.pedalPos < 23);

    // Некорректное напряжение АКБ (0 В) -> защита от чужой структуры возвращает null
    const bogusPayload = buildEmsTelemetryPayload({ voltage: 0 });
    assert.strictEqual(
      Ems31xxFrameParsers.parseEms3132Frame2101(`6101${toHex(bogusPayload)}`),
      null
    );
  });
});

describe('VazEms31xxProtocol — K-Line EMS3132 (0x7A)', () => {
  test('инициализирует EMS3132 через Slow Init AT SP 4 / AT IIA 7A / AT SH 81 7A F1, читает паспорт 21 80, телеметрию и keep-alive 3E', async () => {
    const payload2101 = buildEmsTelemetryPayload({ rpm: 800, speed: 0, temp: 87, voltage: 14.0 });
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT SI') return 'BUS INIT: ...OK';
      if (cmd === '10C0') return '50C0';
      if (cmd === '2180') return `6180${toHex(asciiBytes('S110140025A'))}`;
      if (cmd === '2101') return `6101${toHex(payload2101)}`;
      if (cmd === '2102') return '61020001000200000003';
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
    assert.deepStrictEqual(proto.getKlineReinitConfig(), {
      iiaCmd: 'AT IIA 7A',
      initHeader: 'AT SH 81 7A F1'
    });
    assert.ok(sentCmds(fakeElm).includes('AT SP 4'));
    assert.ok(sentCmds(fakeElm).includes('AT IIA 7A'));
    assert.ok(sentCmds(fakeElm).includes('AT SH 81 7A F1'));
    assert.ok(sentCmds(fakeElm).includes('10C0'));
    assert.ok(sentCmds(fakeElm).includes('2180'));

    assert.strictEqual(await proto.checkEcuAlive(), true);
    const info = await proto.readEcuInfo();
    assert.strictEqual(info.calibrationId, 'S110140025A');
    assert.match(info.bus || '', /Slow Init 5-baud \(0x7A\)/);

    // На 4-м цикле опроса подмешиваются пропуски 21 02
    for (let i = 0; i < 4; i++) {
      await proto.pollCycle();
    }
    assert.strictEqual(proto.latestData.misfires.cyl1, 1);
    assert.strictEqual(proto.latestData.misfires.cyl2, 2);
    assert.strictEqual(proto.latestData.misfires.cyl4, 3);
    assert.strictEqual(proto.latestData.misfires.total, 6);
  });

  test('выполняет Fast Init fallback (AT SP 5, AT FI) при отказе Slow Init AT SP 4', async () => {
    const payload2101 = buildEmsTelemetryPayload({ rpm: 0, speed: 0, temp: 24, voltage: 12.6 });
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
      if (cmd === '2101') return `6101${toHex(payload2101)}`;
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    assert.strictEqual(proto.detectedBus, 'KLINE');
    assert.strictEqual(proto.variant, 'ems3132');
    assert.strictEqual(proto._klineProtocolCode, '5');
    assert.ok(sentCmds(fakeElm).includes('AT SP 4'));
    assert.ok(sentCmds(fakeElm).includes('AT SP 5'));
    assert.ok(sentCmds(fakeElm).includes('AT FI'));
  });

  test('читает DTC 17 FF 00 с поддержкой pending78, расшифровывает через dtc-catalog и сбрасывает 14 FF 00', async () => {
    const payload2101 = buildEmsTelemetryPayload({ rpm: 0, speed: 0, voltage: 12.5 });
    let dtcCalls = 0;
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === 'AT SI') return 'BUS INIT: ...OK';
      if (cmd === '10C0') return '50C0';
      if (cmd === '2180') return `6180${toHex(asciiBytes('S110140025A'))}`;
      if (cmd === '2101') return `6101${toHex(payload2101)}`;
      if (cmd === '17FF00') {
        dtcCalls++;
        if (dtcCalls === 1) return '7F1778';
        // 2 кода: P0115 (01 15, active+MIL 0xE0) и P0300 (03 00, stored 0x00)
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
      if (cmd === '2101') {
        return `6101${toHex(buildEmsTelemetryPayload({ rpm: liveRpm, speed: liveSpeed, voltage: 12.5 }))}`;
      }
      if (cmd === '308000') return '708001';
      if (cmd === '308001') return '708002';
      if (cmd === '308011') return '708011';
      return 'OK';
    });

    const proto = new VazEms31xxProtocol(fakeElm, { variant: 'ems3132' });
    proto.delay = async () => {};
    await proto.initEcu();

    // 1) При speed === 0 и rpm === 0 тест бензонасоса (ID 80) проходит штатно и отправляет стоп 30 80 11
    const ok = await proto.runActuatorTest('pump_on', { durationMs: 200 });
    assert.strictEqual(ok, true);
    assert.ok(sentCmds(fakeElm).includes('308000'));
    assert.ok(sentCmds(fakeElm).includes('308011'));
    assert.strictEqual(EMS3132_ACTUATOR_MAP.pump_on.id, '80');

    // 2) При rpm > 0 — строгая блокировка (даже для вентилятора!)
    liveRpm = 900;
    await assert.rejects(() => proto.runActuatorTest('fan1_on'), /двигатель работает.*0 об\/мин/i);

    // 3) При speed > 0 — строгая блокировка
    liveRpm = 0;
    liveSpeed = 12;
    await assert.rejects(() => proto.runActuatorTest('pump_on'), /автомобиль в движении/i);
  });
});

describe('VazEms31xxProtocol — CAN EMS3120 / EMS3125 (7E0/7E8)', () => {
  test('инициализирует EMS3125 по CAN с Flow Control, читает UDS DID F180/F187/F190/F191/F194/F195 и UDS DTC 19 02 FF с FTB', async () => {
    const payload = buildEmsTelemetryPayload({ rpm: 760, speed: 0, temp: 90, voltage: 14.3 });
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
      if (cmd === '222001') return encodeCanIsoTp7E8([0x62, 0x20, 0x01, ...payload]);
      if (cmd === '3E01') return encodeCanIsoTp7E8([0x7e, 0x01]);
      if (cmd === '1902FF') {
        dtcCalls++;
        if (dtcCalls === 1) return encodeCanIsoTp7E8([0x7f, 0x19, 0x78]);
        // P0105-14 (01 05 14) active+MIL (0x89)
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
    assert.strictEqual(proto.getKeepAliveCommand(), '3E01');
    assert.strictEqual(proto.getKlineReinitConfig(), null);
    // Проверяем явную настройку CAN Flow Control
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

    assert.strictEqual(await proto.checkEcuAlive(), true);
    const info = await proto.readEcuInfo();
    assert.strictEqual(info.vin, 'XTAGFL110LY123456');
    assert.strictEqual(info.hardwareId, 'HW4952R');
    assert.strictEqual(info.calibrationId, 'SW7214S');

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

  test('выполняет прозрачный OBD-II fallback (Mode 01/03/04), когда EMS3120 отклоняет расширенные кадры 22/21, но сохраняет нативные ИМ', async () => {
    const fakeElm = makeFakeElm((cmd) => {
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '22F191') return encodeCanIsoTp7E8([0x62, 0xf1, 0x91, ...asciiBytes('HW4319R')]);
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3120')]);
      if (cmd === '222001') return encodeCanIsoTp7E8([0x7f, 0x22, 0x31]);
      if (cmd === '2101') return encodeCanIsoTp7E8([0x7f, 0x21, 0x12]);
      // OBD-II Mode 01/03/04 ответы
      if (cmd === 'AT DPN') return 'A6';
      if (cmd === '0100' || cmd === '01 00') {
        // Поддержка PIDs 05 (temp), 0B (MAP), 0C (RPM), 0D (speed)
        return '7E8 06 41 00 08 38 00 00';
      }
      if (cmd === '0120' || cmd === '01 20') return 'NO DATA';
      if (cmd.startsWith('01')) {
        // Отвечаем на одиночные или мульти-PID запросы Mode 01
        if (cmd.includes('0C') && cmd.includes('0D')) {
          // 0C = 0000 (0 RPM), 0D = 00 (0 km/h)
          return encodeCanIsoTp7E8([0x41, 0x0c, 0x00, 0x00, 0x0d, 0x00]);
        }
        if (cmd.includes('0C')) return '7E8 04 41 0C 00 00';
        if (cmd.includes('0D')) return '7E8 03 41 0D 00';
        if (cmd.includes('05')) return '7E8 03 41 05 7D'; // 85 °C
        if (cmd.includes('0B')) return '7E8 03 41 0B 64'; // 100 kPa
        return 'NO DATA';
      }
      // Нативный UDS DTC отклонён -> fallback на Mode 03/04
      if (cmd === '1902FF' || cmd === '190209') return encodeCanIsoTp7E8([0x7f, 0x19, 0x11]);
      if (cmd === '17FF00') return encodeCanIsoTp7E8([0x7f, 0x17, 0x11]);
      if (cmd === '03') return '7E8 04 43 01 01 30'; // P0130
      if (cmd === '07') return '7E8 02 47 00';
      if (cmd === '14FFFFFF' || cmd === '14FF00') return encodeCanIsoTp7E8([0x7f, 0x14, 0x11]);
      if (cmd === '04') return '7E8 01 44';
      // ИМ EMS3120: тест форсунки 1 (ID 35) через 30 35 00 -> 30 35 11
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

    const sample = await proto.pollCycle();
    assert.ok(sample);
    assert.strictEqual(sample.rpm, 0);
    assert.strictEqual(sample.speed, 0);

    // Fallback чтения и сброса DTC через OBD-II Mode 03/04
    const dtcs = await proto.readDtcCodes();
    assert.ok(dtcs.some((d) => d.code === 'P0130'));
    assert.strictEqual(await proto.clearDtcCodes(), true);
    assert.ok(sentCmds(fakeElm).includes('04'));

    // Нативный тест форсунки 1 (EMS3120 ID 35) работает даже при OBD-II fallback!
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
      if (cmd === '222001') {
        return encodeCanIsoTp7E8([
          0x62,
          0x20,
          0x01,
          ...buildEmsTelemetryPayload({ rpm: liveRpm, speed: 0, voltage: 12.6 })
        ]);
      }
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

    // Катушка 1 (ID 29): 30 -> 7F 30 11 -> автоматический fallback на 2F 00 29 03 FF и стоп 2F 00 29 00
    assert.strictEqual(EMS3120_ACTUATOR_MAP.coil1_test.id, '29');
    const coilOk = await proto.runActuatorTest('coil1_test', { durationMs: 150 });
    assert.strictEqual(coilOk, true);
    assert.ok(sentCmds(fakeElm).includes('2F002903FF'));
    assert.ok(sentCmds(fakeElm).includes('2F002900'));

    // Сброс контроллера 11 01 на 0 об/мин проходит успешно
    assert.strictEqual(await proto.resetController(), 'ok');

    // При rpm > 0 сброс контроллера заблокирован
    liveRpm = 850;
    await assert.rejects(() => proto.resetController(), /0 об\/мин/i);
  });
});

describe('Интеграция EMS31xx с VazExtendedProtocol, профилями и каталогом ИМ', () => {
  test('vaz_auto автоматически определяет CAN EMS3120 и делегирует в VazEms31xxProtocol', async () => {
    const payload = buildEmsTelemetryPayload({ rpm: 780, speed: 0, temp: 86, voltage: 14.1 });
    const fakeElm = makeFakeElm((cmd) => {
      // K-Line 0x10 не отвечает
      if (cmd === 'AT FI') return 'BUS INIT: ERROR';
      // CAN ident отвечает на 22 F1 94 (EMS3120)
      if (cmd === '22F194') return encodeCanIsoTp7E8([0x62, 0xf1, 0x94, ...asciiBytes('EMS3120')]);
      if (cmd === '22F191') return encodeCanIsoTp7E8([0x62, 0xf1, 0x91, ...asciiBytes('HW4319R')]);
      if (cmd === '1081') return encodeCanIsoTp7E8([0x50, 0x81]);
      if (cmd === '222001') return encodeCanIsoTp7E8([0x62, 0x20, 0x01, ...payload]);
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

    const data = await vaz.pollCycle();
    assert.strictEqual(data?.rpm, 780);
  });

  test('vaz_auto автоматически определяет K-Line 0x7A EMS3132 и делегирует в VazEms31xxProtocol', async () => {
    const payload = buildEmsTelemetryPayload({ rpm: 810, speed: 0, temp: 84, voltage: 13.9 });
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
      if (cmd === '2101' && activeRadr === '7A') return `6101${toHex(payload)}`;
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
    assert.deepStrictEqual(vaz.getKlineReinitConfig(), {
      iiaCmd: 'AT IIA 7A',
      initHeader: 'AT SH 81 7A F1'
    });
  });

  test('профиль vaz_ems31xx зарегистрирован в BUILTIN_PROFILES и каталоге ИМ (EMS3132 vs EMS3120/3125)', () => {
    const profile = BUILTIN_PROFILES.find((p) => p.id === 'vaz_ems31xx');
    assert.ok(profile, 'Профиль vaz_ems31xx должен присутствовать в BUILTIN_PROFILES');
    assert.strictEqual(profile.protocolType, 'vaz_ext');
    assert.strictEqual(profile.ecuFamily, 'vaz_ems31xx');

    const mgr = new VehicleProfileManager();
    const fakeElm = makeFakeElm(() => 'OK');
    const proto = mgr.createProtocolInstance(fakeElm, profile);
    assert.ok(proto instanceof VazExtendedProtocol);
    assert.strictEqual(resolveProfileGroup(profile), 'obd2');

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
