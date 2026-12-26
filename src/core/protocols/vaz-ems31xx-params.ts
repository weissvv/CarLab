/**
 * Реестры параметров, пресеты опроса и чистые декодеры кадров для семейства ЭБУ
 * Siemens EMS3132 (K-Line KWP2000 `21 A2..21 AE`) и Continental EMS3120 / EMS3125 (CAN UDS `22 2001..22 2C04`).
 *
 * Архитектура:
 *  - EMS3132: 10 динамических блоков (`A5, A9, A4, A2, A6, A7, AA, AB, AD, A3`) с разнесением
 *    приоритетов через `skipCyclesTarget` + 1 блок комплектации (`AE`, 17 флагов при инициализации).
 *  - EMS3120 / EMS3125: полный реестр UDS DID (`2001..2C04`) с фиксированной длиной данных (1 или 2 байта)
 *    для детерминированного разбора пакетных Multi-DID (`22 <DID1><DID2><DID3>`) и одиночных (`22 <DID>`)
 *    ответов, плюс тематические пресеты опроса для высокой частоты без перегрузки CAN/BLE.
 */

import type { CustomPidDef, PidValueMap, TelemetryData } from '../types';
import { BaseProtocol } from './base';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from './kwp-frame';
import { IsoTpParser } from './obd2';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function u16be(hi: number, lo: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}

function cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/SEARCHING\.*/gi, '')
    .replace(
      /(?:ELM327[^\r\n]*|BUS\s*INIT\s*:?[^\r\n]*|UNABLE\s*TO\s*CONNECT|BUFFER\s*FULL|LV\s*RESET|NO\s*DATA|BUS\s*ERROR|BUS\s*BUSY|CAN\s*ERROR|FB\s*ERROR|DATA\s*ERROR|STOPPED|\bERROR\b|\bOK\b|\?|>)/gi,
      ''
    )
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase();
}

function hexToBytes(hex: string): Uint8Array {
  const len = hex.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function extractKlineBlock(
  rawOrBytes: string | Uint8Array | null | undefined,
  blockByte: number,
  requireHeadered = false
): Uint8Array | null {
  if (!rawOrBytes) return null;
  if (rawOrBytes instanceof Uint8Array) {
    if (rawOrBytes.length < 3 || rawOrBytes[0] !== 0x61 || rawOrBytes[1] !== blockByte) {
      return null;
    }
    return rawOrBytes;
  }

  if (requireHeadered) {
    const parsed = parseKwpFrame(rawOrBytes);
    if (
      !parsed.ok ||
      parsed.payloadBytes.length < 3 ||
      parsed.payloadBytes[0] !== 0x61 ||
      parsed.payloadBytes[1] !== blockByte
    ) {
      return null;
    }
    return parsed.payloadBytes;
  }

  const { text: stripped, hadDataError } = stripDataErrorTail(rawOrBytes);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawOrBytes)) {
    const parsed = parseKwpFrame(rawOrBytes);
    if (
      !parsed.ok ||
      parsed.payloadBytes.length < 3 ||
      parsed.payloadBytes[0] !== 0x61 ||
      parsed.payloadBytes[1] !== blockByte
    ) {
      return null;
    }
    return parsed.payloadBytes;
  }

  let clean = cleanHex(stripped);
  clean = clean.replace(/^(?:7F2178)+/, '');
  if (!clean || clean.length < 6 || clean.startsWith('7F')) return null;

  const targetHex = `61${blockByte.toString(16).toUpperCase().padStart(2, '0')}`;
  for (let pos = 0; pos + 3 < clean.length; pos += 2) {
    if (clean.slice(pos, pos + 4) === targetHex) {
      return hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

function extractCan62Payload(
  rawOrBytes: string | Uint8Array | null | undefined
): Uint8Array | null {
  if (!rawOrBytes) return null;
  if (rawOrBytes instanceof Uint8Array) {
    return rawOrBytes.length >= 4 && rawOrBytes[0] === 0x62 ? rawOrBytes : null;
  }
  if (IsoTpParser.isNegativeOrEmpty(rawOrBytes)) return null;
  const parsed = IsoTpParser.parse(rawOrBytes, 'CAN_11BIT', '22');
  const preferredKeys = ['7E8', 'DEFAULT'];
  const ordered: Uint8Array[] = [];
  for (const k of preferredKeys) {
    const v = parsed.get(k);
    if (v) ordered.push(v);
  }
  for (const [k, v] of parsed.entries()) {
    if (!preferredKeys.includes(k)) ordered.push(v);
  }
  for (const bytes of ordered) {
    if (bytes && bytes.length >= 4 && bytes[0] === 0x62) {
      return bytes;
    }
  }
  return null;
}

// ============================================================================
// EMS3132 (K-Line 0x7A): блоки KWP2000 `21 A2..21 AE` (~60 параметров + 17 флагов комплектации)
// ============================================================================

export type Ems3132BlockHex =
  'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'A7' | 'A9' | 'AA' | 'AB' | 'AD' | 'AE';

export interface Ems3132KwpBlockDef {
  blockHex: Ems3132BlockHex;
  cmd: string;
  label: string;
  skipCyclesTarget: number;
  critical?: boolean;
  initOnly?: boolean;
}

/**
 * Приоритетная таблица KWP-блоков EMS3132:
 *  - Критичные (`skipCyclesTarget: 0`): A5 (RPM), A9 (MAP/ДТОЖ/ДПДЗ/скорость/УОЗ дет.), A4 (впрыск/УОЗ/реле), A2 (ДК1/ДТВ/АКБ/флаги).
 *  - Средние (`skipCyclesTarget: 2`): A6 (ДК2/КПА), A7 (РХХ/уставка ХХ), AA (коррекции STFT/LTFT).
 *  - Редкие (`skipCyclesTarget: 5`): AB (адаптация ХХ), AD (пропуски/сопротивления ДК), A3 (кондиционер).
 *  - Комплектация (`initOnly: true`): AE (17 флагов комплектации, читается однократно при инициализации).
 */
export const EMS3132_KWP_BLOCKS: readonly Ems3132KwpBlockDef[] = Object.freeze([
  { blockHex: 'A5', cmd: '21A5', label: 'Обороты двигателя', skipCyclesTarget: 0, critical: true },
  {
    blockHex: 'A9',
    cmd: '21A9',
    label: 'ДАД, ДТОЖ, ДПДЗ, скорость, детонация',
    skipCyclesTarget: 0,
    critical: true
  },
  {
    blockHex: 'A4',
    cmd: '21A4',
    label: 'Впрыск, УОЗ, исполнительные реле',
    skipCyclesTarget: 0,
    critical: true
  },
  {
    blockHex: 'A2',
    cmd: '21A2',
    label: 'ДК1, ДТВ, АКБ, момент, флаги состояния',
    skipCyclesTarget: 0,
    critical: true
  },
  { blockHex: 'A6', cmd: '21A6', label: 'ДК2 и продувка адсорбера', skipCyclesTarget: 2 },
  { blockHex: 'A7', cmd: '21A7', label: 'РХХ и желаемые обороты ХХ', skipCyclesTarget: 2 },
  { blockHex: 'AA', cmd: '21AA', label: 'Топливные коррекции STFT / LTFT', skipCyclesTarget: 2 },
  { blockHex: 'AB', cmd: '21AB', label: 'Адаптация и коррекция ХХ', skipCyclesTarget: 5 },
  {
    blockHex: 'AD',
    cmd: '21AD',
    label: 'Пропуски воспламенения и сопротивления ДК',
    skipCyclesTarget: 5
  },
  { blockHex: 'A3', cmd: '21A3', label: 'Кондиционер (мощность и давление)', skipCyclesTarget: 5 },
  {
    blockHex: 'AE',
    cmd: '21AE',
    label: 'Флаги комплектации ЭБУ (17 позиций)',
    skipCyclesTarget: 999,
    initOnly: true
  }
]);

export interface Ems3132ConfigFlags {
  vvtEnabled: boolean;
  o2Sensor2Present: boolean;
  gearboxType: 'АКПП' | 'МКПП';
  milLampEnabled: boolean;
  fanSpeedControl: boolean;
  o2Sensor1Type: 'Однопроводной' | 'Трёхпроводной';
  pencilCoils: boolean;
  fixedCapacityAcCompressor: boolean;
  lowFlowFuelPump: boolean;
  acInfoToEcu: boolean;
  alternatorDfPin: boolean;
  cabinHeaterElement: boolean;
  brakeNcContact: boolean;
  gearShiftDisplay: boolean;
  absLinkPresent: boolean;
  immoVersion: 'Версия 3' | 'Версия 2';
  vssLinkType: 'Мультиплекс' | 'Проводной';
}

export interface Ems3132ConfigFlagEntry {
  key: keyof Ems3132ConfigFlags;
  label: string;
  value: string;
}

/**
 * Разбирает блок комплектации EMS3132 (`21 AE` -> `61 AE ...`, 17 флагов).
 */
export function parseEms3132ConfigAE(
  rawOrBytes: string | Uint8Array | null | undefined,
  requireHeadered = false
): Ems3132ConfigFlags | null {
  const b = extractKlineBlock(rawOrBytes, 0xae, requireHeadered);
  if (!b || b.length < 7) return null;

  const b2 = b[2];
  const b3 = b[3];
  const b4 = b[4];
  const b5 = b[5];
  const b6 = b[6];

  return {
    vvtEnabled: (b2 & 0x01) !== 0,
    o2Sensor2Present: (b2 & 0x02) !== 0,
    gearboxType: (b2 & 0x08) !== 0 ? 'АКПП' : 'МКПП',
    milLampEnabled: (b2 & 0x40) !== 0,
    fanSpeedControl: (b2 & 0x80) !== 0,
    o2Sensor1Type: (b3 & 0x01) !== 0 ? 'Однопроводной' : 'Трёхпроводной',
    pencilCoils: (b3 & 0x04) !== 0,
    fixedCapacityAcCompressor: (b3 & 0x10) !== 0,
    lowFlowFuelPump: (b3 & 0x80) !== 0,
    acInfoToEcu: (b4 & 0x02) !== 0,
    alternatorDfPin: (b5 & 0x01) !== 0,
    cabinHeaterElement: (b5 & 0x08) !== 0,
    brakeNcContact: (b5 & 0x10) !== 0,
    gearShiftDisplay: (b5 & 0x20) !== 0,
    absLinkPresent: (b5 & 0x40) !== 0,
    immoVersion: (b6 & 0x20) !== 0 ? 'Версия 3' : 'Версия 2',
    vssLinkType: (b6 & 0x40) !== 0 ? 'Мультиплекс' : 'Проводной'
  };
}

export function formatEms3132ConfigFlags(cfg: Ems3132ConfigFlags): Ems3132ConfigFlagEntry[] {
  const yn = (v: boolean) => (v ? 'Да' : 'Нет');
  return [
    { key: 'vvtEnabled', label: 'Регулирование фаз газораспределения', value: yn(cfg.vvtEnabled) },
    { key: 'o2Sensor2Present', label: 'Датчик кислорода 2', value: yn(cfg.o2Sensor2Present) },
    { key: 'gearboxType', label: 'Тип коробки передач', value: cfg.gearboxType },
    { key: 'milLampEnabled', label: 'Лампа неисправности (MIL)', value: yn(cfg.milLampEnabled) },
    {
      key: 'fanSpeedControl',
      label: 'Управление скоростью вентилятора',
      value: yn(cfg.fanSpeedControl)
    },
    { key: 'o2Sensor1Type', label: 'Тип датчика кислорода 1', value: cfg.o2Sensor1Type },
    {
      key: 'pencilCoils',
      label: 'Индивидуальные катушки зажигания',
      value: yn(cfg.pencilCoils)
    },
    {
      key: 'fixedCapacityAcCompressor',
      label: 'Компрессор кондиционера пост. произв.',
      value: yn(cfg.fixedCapacityAcCompressor)
    },
    {
      key: 'lowFlowFuelPump',
      label: 'Бензонасос малой производительности',
      value: yn(cfg.lowFlowFuelPump)
    },
    {
      key: 'acInfoToEcu',
      label: 'Информация о кондиционере в ЭБУ',
      value: yn(cfg.acInfoToEcu)
    },
    { key: 'alternatorDfPin', label: 'Вывод DF генератора', value: yn(cfg.alternatorDfPin) },
    {
      key: 'cabinHeaterElement',
      label: 'Электронагреватель отопления салона',
      value: yn(cfg.cabinHeaterElement)
    },
    {
      key: 'brakeNcContact',
      label: 'Размыкающий контакт стоп-сигнала',
      value: yn(cfg.brakeNcContact)
    },
    {
      key: 'gearShiftDisplay',
      label: 'Индикатор переключения передач',
      value: yn(cfg.gearShiftDisplay)
    },
    {
      key: 'absLinkPresent',
      label: 'Связь между АБС и системой впрыска',
      value: yn(cfg.absLinkPresent)
    },
    { key: 'immoVersion', label: 'Версия иммобилайзера', value: cfg.immoVersion },
    { key: 'vssLinkType', label: 'Связь с датчиком скорости', value: cfg.vssLinkType }
  ];
}

/**
 * Разбирает любой KWP-блок EMS3132 (`61 A2..61 AD`) и обновляет стандартные поля `TelemetryData`
 * и расширенные поля `customSensors`.
 */
export function parseEms3132KwpBlock(
  blockHex: Exclude<Ems3132BlockHex, 'AE'>,
  rawOrBytes: string | Uint8Array | null | undefined,
  target?: TelemetryData | null,
  requireHeadered = false
): TelemetryData | null {
  const blockByte = Number.parseInt(blockHex, 16);
  const b = extractKlineBlock(rawOrBytes, blockByte, requireHeadered);
  if (!b) return null;

  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};
  const cs = d.customSensors;

  switch (blockHex) {
    case 'A2': {
      // Требуется минимум 18 байт (до напряжения бортсети на индексе 17)
      if (b.length < 18) return null;
      const voltage = round2(b[17] * 0.032 + 8.0);
      const intakeTemp = round1(b[16] * 0.625 - 40.0);
      if (voltage < 6.0 || voltage > 18.5 || intakeTemp < -45 || intakeTemp > 140) return null;

      const b2 = b[2];
      const b3 = b[3];
      const b4 = b[4];
      const b5 = b[5];
      const b6 = b[6];

      const throttleMode = ((b2 & 0x40) !== 0 ? 2 : 0) + ((b2 & 0x20) !== 0 ? 1 : 0);
      d.flags.idle = throttleMode === 1;
      d.flags.fullLoad = throttleMode === 2;
      d.flags.acRequest = (b3 & 0x80) !== 0;
      d.flags.lambda = (b4 & 0x80) !== 0;
      d.flags.o2Ready = d.flags.lambda;
      d.flags.o2_2_loop = (b4 & 0x20) !== 0;
      d.flags.o2_2_ready = d.flags.o2_2_loop;

      d.o2Volt = round2(b[13] * 0.01);
      d.intakeTemp = intakeTemp;
      d.voltage = voltage;
      if (b.length >= 20) {
        d.engineTorque = round1(b[19] * 2 - 100);
      }

      cs.ems3132_ign_switch = (b2 & 0x80) !== 0 ? 1 : 0;
      cs.ems3132_throttle_state = throttleMode;
      cs.ems3132_ps_switch = (b2 & 0x08) !== 0 ? 1 : 0;
      cs.ems3132_windshield_heat = (b2 & 0x04) !== 0 ? 1 : 0;
      cs.ems3132_ac_idle_up = (b3 & 0x20) !== 0 ? 1 : 0;
      cs.ems3132_gear_np = (b3 & 0x08) !== 0 ? 1 : 0;
      cs.ems3132_torque_red = (b3 & 0x04) !== 0 ? 1 : 0;
      cs.ems3132_at_mil_req = (b3 & 0x02) !== 0 ? 1 : 0;
      cs.ems3132_brake_pressed = (b3 & 0x01) !== 0 ? 1 : 0;
      cs.ems3132_idle_reg_active = (b4 & 0x40) !== 0 ? 1 : 0;
      cs.ems3132_cyl1_sync = (b4 & 0x01) !== 0 ? 1 : 0;
      cs.ems3132_crank_signal = (b5 & 0x80) !== 0 ? 1 : 0;
      cs.ems3132_immo_code_saved = (b5 & 0x08) !== 0 ? 1 : 0;
      cs.ems3132_immo_active = (b5 & 0x04) !== 0 ? 1 : 0;
      cs.ems3132_has_windshield_heat = (b6 & 0x40) !== 0 ? 1 : 0;
      cs.ems3132_has_at_link = (b6 & 0x20) !== 0 ? 1 : 0;
      cs.ems3132_has_ac = (b6 & 0x10) !== 0 ? 1 : 0;
      cs.ems3132_has_ps_switch = (b6 & 0x08) !== 0 ? 1 : 0;
      d.timestamp = Date.now();
      return d;
    }

    case 'A3': {
      if (b.length < 15) return null;
      cs.ems3132_ac_power_w = b[14] * 20;
      if (b.length >= 16) {
        cs.ems3132_ac_pressure_kpa = b[15] * 20;
      }
      d.timestamp = Date.now();
      return d;
    }

    case 'A4': {
      if (b.length < 17) return null;
      const b2 = b[2];
      const b3 = b[3];
      const b4 = b[4];

      d.flags.fuelPump = (b2 & 0x40) !== 0;
      d.flags.fan1 = (b2 & 0x20) !== 0;
      d.flags.fan2 = (b2 & 0x10) !== 0;
      d.flags.mil = (b2 & 0x04) !== 0;
      d.flags.purgeActive = (b3 & 0x40) !== 0;
      d.readiness.o2Heater = (b3 & 0x08) !== 0;
      d.flags.acAllowed = (b4 & 0x04) !== 0;

      d.injTime = round2(u16be(b[15], b[16]) * 0.004);
      if (b.length >= 18) {
        d.spark = round1(b[17] * 0.375 - 23.625);
      }

      cs.ems3132_main_relay = (b2 & 0x80) !== 0 ? 1 : 0;
      cs.ems3132_overheat_lamp = (b2 & 0x02) !== 0 ? 1 : 0;
      cs.ems3132_o2_2_heater = (b3 & 0x10) !== 0 ? 1 : 0;
      cs.ems3132_o2_1_heater = (b3 & 0x08) !== 0 ? 1 : 0;
      cs.ems3132_o2_1_reg_raw = b[14];
      d.timestamp = Date.now();
      return d;
    }

    case 'A5': {
      if (b.length < 14) return null;
      const rpm = u16be(b[12], b[13]);
      if (rpm > 9000) return null;
      d.rpm = rpm;
      d.timestamp = Date.now();
      return d;
    }

    case 'A6': {
      if (b.length < 17) return null;
      d.purgeRate = round1(b[16] * 0.392);
      if (b.length >= 19) {
        d.o2Volt2 = round2(b[18] * 0.01);
      }
      d.timestamp = Date.now();
      return d;
    }

    case 'A7': {
      if (b.length < 16) return null;
      const iacPct = round1(b[15] * 0.392);
      d.iacSteps = Math.round(iacPct);
      cs.ems3132_iac_pct = iacPct;
      if (b.length >= 18) {
        d.idleTarget = u16be(b[16], b[17]);
      }
      d.timestamp = Date.now();
      return d;
    }

    case 'A9': {
      if (b.length < 14) return null;
      const temp = round1(b[7] * 0.625 - 40.0);
      if (temp < -45 || temp > 160) return null;

      d.mapKpa = round1(b[5] * 0.37 + 10.3);
      d.throttle = round1((b[6] * 100) / 255);
      d.temp = temp;
      d.speed = b[11];
      const baro = round1(b[13] * -0.37 + 104.65);
      if (baro >= 50 && baro <= 120) {
        d.baroKpa = baro;
      }
      d.boostKpa = round1(d.mapKpa - d.baroKpa);

      cs.ems3132_tps_angle = b[6];
      cs.ems3132_tps_idle_learned = b[12];
      if (b.length >= 15) {
        cs.ems3132_knock_avg = b[14];
      }
      if (b.length >= 16) {
        d.sparkRetard = round1(b[15] * 0.375);
        d.flags.knock = d.sparkRetard > 0;
      }
      d.timestamp = Date.now();
      return d;
    }

    case 'AA': {
      if (b.length < 6) return null;
      const stftRaw = b[5];
      cs.ems3132_stft_raw = stftRaw;
      d.stft = round1(((stftRaw - 128) * 100) / 128);
      d.lambdaCorr = round3(1 + d.stft / 100);
      if (b.length >= 7) {
        const ltftRaw = b[6];
        cs.ems3132_ltft_raw = ltftRaw;
        d.ltft = round1(((ltftRaw - 128) * 100) / 128);
        d.multAdapt = round3(1 + d.ltft / 100);
      }
      d.timestamp = Date.now();
      return d;
    }

    case 'AB': {
      if (b.length < 7) return null;
      cs.ems3132_idle_corr_calc = b[6];
      if (b.length >= 8) {
        const adaptPct = round1(b[7] * 0.392);
        d.idleAdapt = adaptPct;
        cs.ems3132_idle_adapt_pct = adaptPct;
      }
      d.timestamp = Date.now();
      return d;
    }

    case 'AD': {
      if (b.length < 13) return null;
      const misfirePct = round1((b[12] * 100) / 255);
      cs.ems3132_misfire_rate_pct = misfirePct;
      if (b.length >= 21) {
        d.adc.o2Resist1 = b[20];
        cs.ems3132_o2_1_heater_ohm = b[20];
      }
      if (b.length >= 22) {
        d.adc.o2Resist2 = b[21];
        cs.ems3132_o2_2_heater_ohm = b[21];
      }
      d.timestamp = Date.now();
      return d;
    }

    default:
      return null;
  }
}

const EMS_ON_OFF_VALUE_MAP: Readonly<PidValueMap> = Object.freeze({
  '0': 'Выкл',
  '1': 'Вкл'
});

const EMS_YES_NO_VALUE_MAP: Readonly<PidValueMap> = Object.freeze({
  '0': 'Нет',
  '1': 'Да'
});

const EMS3132_THROTTLE_STATE_VALUE_MAP: Readonly<PidValueMap> = Object.freeze({
  '0': 'Част.',
  '1': 'ХХ',
  '2': 'Полн.',
  '3': 'Неиспр.'
});

/**
 * Описания расширенных `customSensors` EMS3132 для отображения в галерее виджетов и осциллографе CarLab.
 */
export const EMS3132_CUSTOM_SENSOR_DEFS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'ems3132_tps_angle',
    title: 'Положение дросселя (сырое)',
    shortTitle: 'ДПДЗ (уг.)',
    cmd: '21A9',
    unit: '°',
    decimals: 0
  },
  {
    id: 'ems3132_tps_idle_learned',
    title: 'Обученный угол ДЗ на ХХ',
    shortTitle: 'ДЗ ХХ обуч.',
    cmd: '21A9',
    unit: '°',
    decimals: 0
  },
  {
    id: 'ems3132_iac_pct',
    title: 'Регулятор холостого хода',
    shortTitle: 'РХХ (%)',
    cmd: '21A7',
    unit: '%',
    decimals: 1
  },
  {
    id: 'ems3132_idle_adapt_pct',
    title: 'Адаптация регулятора ХХ',
    shortTitle: 'Адапт. ХХ',
    cmd: '21AB',
    unit: '%',
    decimals: 1
  },
  {
    id: 'ems3132_idle_corr_calc',
    title: 'Расчётная коррекция ХХ',
    shortTitle: 'Корр. ХХ',
    cmd: '21AB',
    unit: '%',
    decimals: 0
  },
  {
    id: 'ems3132_knock_avg',
    title: 'Усреднённый сигнал ДД',
    shortTitle: 'Сигнал ДД',
    cmd: '21A9',
    unit: 'у.е.',
    decimals: 0
  },
  {
    id: 'ems3132_misfire_rate_pct',
    title: 'Частота пропусков воспламенения',
    shortTitle: 'Пропуски %',
    cmd: '21AD',
    unit: '%',
    decimals: 1
  },
  {
    id: 'ems3132_o2_1_heater_ohm',
    title: 'Сопротивление нагревателя ДК1',
    shortTitle: 'Нагр. ДК1',
    cmd: '21AD',
    unit: 'Ом',
    decimals: 0
  },
  {
    id: 'ems3132_o2_2_heater_ohm',
    title: 'Сопротивление нагревателя ДК2',
    shortTitle: 'Нагр. ДК2',
    cmd: '21AD',
    unit: 'Ом',
    decimals: 0
  },
  {
    id: 'ems3132_o2_1_reg_raw',
    title: 'Регулировка смеси по ДК1 (код)',
    shortTitle: 'Рег. ДК1',
    cmd: '21A4',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_stft_raw',
    title: 'Краткосрочная коррекция (код)',
    shortTitle: 'STFT код',
    cmd: '21AA',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_ltft_raw',
    title: 'Долгосрочная коррекция (код)',
    shortTitle: 'LTFT код',
    cmd: '21AA',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_ac_power_w',
    title: 'Потребляемая мощность А/С',
    shortTitle: 'Мощн. А/С',
    cmd: '21A3',
    unit: 'Вт',
    decimals: 0
  },
  {
    id: 'ems3132_ac_pressure_kpa',
    title: 'Давление хладагента А/С',
    shortTitle: 'Давл. А/С',
    cmd: '21A3',
    unit: 'кПа',
    decimals: 0
  },
  {
    id: 'ems3132_main_relay',
    title: 'Главное реле ЭБУ',
    shortTitle: 'Глав. реле',
    cmd: '21A4',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_overheat_lamp',
    title: 'Лампа перегрева двигателя',
    shortTitle: 'Перегрев',
    cmd: '21A4',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_o2_1_heater',
    title: 'Подогрев ДК1 (статус)',
    shortTitle: 'Под. ДК1',
    cmd: '21A4',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_o2_2_heater',
    title: 'Подогрев ДК2 (статус)',
    shortTitle: 'Под. ДК2',
    cmd: '21A4',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_brake_pressed',
    title: 'Педаль тормоза',
    shortTitle: 'Тормоз',
    cmd: '21A2',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_ps_switch',
    title: 'Датчик давления ГУР',
    shortTitle: 'ГУР',
    cmd: '21A2',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_immo_active',
    title: 'Иммобилайзер активен',
    shortTitle: 'Иммо',
    cmd: '21A2',
    unit: '',
    decimals: 0
  },
  {
    id: 'ems3132_ign_switch',
    title: 'Зажигание (+12В)',
    shortTitle: 'Зажигание',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_ON_OFF_VALUE_MAP
  },
  {
    id: 'ems3132_throttle_state',
    title: 'Режим дроссельной заслонки',
    shortTitle: 'Режим ДЗ',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS3132_THROTTLE_STATE_VALUE_MAP
  },
  {
    id: 'ems3132_windshield_heat',
    title: 'Обогрев лобового стекла',
    shortTitle: 'Обогр. лоб.',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_ON_OFF_VALUE_MAP
  },
  {
    id: 'ems3132_ac_idle_up',
    title: 'Повышение ХХ для А/С',
    shortTitle: 'ХХ А/С',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_gear_np',
    title: 'Селектор АКПП (P/N)',
    shortTitle: 'АКПП P/N',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_torque_red',
    title: 'Снижение момента (АКПП)',
    shortTitle: 'Сниж. мом.',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_at_mil_req',
    title: 'Запрос MIL от АКПП',
    shortTitle: 'MIL АКПП',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_idle_reg_active',
    title: 'Регулирование ХХ активно',
    shortTitle: 'Рег. ХХ',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_ON_OFF_VALUE_MAP
  },
  {
    id: 'ems3132_cyl1_sync',
    title: 'Синхронизация 1-го цилиндра',
    shortTitle: 'Синхр. Ц1',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_crank_signal',
    title: 'Сигнал датчика коленвала (ДПКВ)',
    shortTitle: 'Сигн. ДПКВ',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_immo_code_saved',
    title: 'Код иммобилайзера записан',
    shortTitle: 'Код иммо',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_has_windshield_heat',
    title: 'Комплектация: обогрев лобового',
    shortTitle: 'Компл. обогр.',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_has_at_link',
    title: 'Комплектация: связь с АКПП',
    shortTitle: 'Компл. АКПП',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_has_ac',
    title: 'Комплектация: кондиционер',
    shortTitle: 'Компл. А/С',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  },
  {
    id: 'ems3132_has_ps_switch',
    title: 'Комплектация: датчик ГУР',
    shortTitle: 'Компл. ГУР',
    cmd: '21A2',
    unit: '',
    decimals: 0,
    valueMap: EMS_YES_NO_VALUE_MAP
  }
]);

// ============================================================================
// EMS3120 / EMS3125 (CAN 7E0/7E8): реестр UDS DID `22 2001..22 2C04` и пресеты опроса
// ============================================================================

export type Ems312xPollGroupId =
  'core' | 'fuel_o2' | 'ignition_misfires' | 'throttle_idle' | 'climate_cooling' | 'statuses';

export interface Ems312xPollPreset {
  id: Ems312xPollGroupId;
  label: string;
  shortLabel: string;
  description: string;
  dids: readonly string[];
}

export interface Ems312xDidDef {
  did: string;
  byteLength: 1 | 2;
  title: string;
  shortTitle: string;
  unit: string;
  decimals: number;
  group: Ems312xPollGroupId;
  skipCyclesTarget: number;
  customId?: string;
  decode: (data: Uint8Array, target: TelemetryData) => number | null;
}

function readDidValue(data: Uint8Array, byteLength: 1 | 2): number {
  return byteLength === 2 ? u16be(data[0], data[1]) : data[0] & 0xff;
}

function makeSimpleDid(opts: {
  did: string;
  byteLength: 1 | 2;
  title: string;
  shortTitle: string;
  unit: string;
  decimals: number;
  group: Ems312xPollGroupId;
  skipCyclesTarget: number;
  customId: string;
  transform: (raw: number) => number;
  apply?: (val: number, raw: number, target: TelemetryData) => void;
}): Ems312xDidDef {
  return {
    did: opts.did.toUpperCase(),
    byteLength: opts.byteLength,
    title: opts.title,
    shortTitle: opts.shortTitle,
    unit: opts.unit,
    decimals: opts.decimals,
    group: opts.group,
    skipCyclesTarget: opts.skipCyclesTarget,
    customId: opts.customId,
    decode: (data, target) => {
      if (data.length < opts.byteLength) return null;
      const raw = readDidValue(data, opts.byteLength);
      const val = opts.transform(raw);
      if (!target.customSensors) target.customSensors = {};
      target.customSensors[opts.customId] = val;
      if (opts.apply) opts.apply(val, raw, target);
      return val;
    }
  };
}

const EMS312X_DID_LIST: readonly Ems312xDidDef[] = [
  // ---- Основные (core) ----
  {
    did: '2002',
    byteLength: 2,
    title: 'Обороты двигателя',
    shortTitle: 'Обороты',
    unit: 'об/мин',
    decimals: 0,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const rpm = Math.round(u16be(data[0], data[1]) * 0.25);
      if (rpm > 9500) return null;
      target.rpm = rpm;
      return rpm;
    }
  },
  {
    did: '2001',
    byteLength: 2,
    title: 'Температура охлаждающей жидкости',
    shortTitle: 'ДТОЖ',
    unit: '°C',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 2,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const temp = round1(u16be(data[0], data[1]) / 10.0 - 273.0);
      if (temp < -50 || temp > 165) return null;
      target.temp = temp;
      return temp;
    }
  },
  {
    did: '2005',
    byteLength: 2,
    title: 'Напряжение питания ЭБУ',
    shortTitle: 'Бортсеть',
    unit: 'В',
    decimals: 2,
    group: 'core',
    skipCyclesTarget: 2,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const v = round2(u16be(data[0], data[1]) / 100.0);
      if (v < 5.0 || v > 20.0) return null;
      target.voltage = v;
      return v;
    }
  },
  {
    did: '2003',
    byteLength: 2,
    title: 'Скорость автомобиля',
    shortTitle: 'Скорость',
    unit: 'км/ч',
    decimals: 0,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const spd = Math.round(u16be(data[0], data[1]) * 0.01);
      target.speed = spd;
      return spd;
    }
  },
  {
    did: '243F',
    byteLength: 2,
    title: 'Температура забираемого воздуха',
    shortTitle: 'ДТВ',
    unit: '°C',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 3,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const t = round1(u16be(data[0], data[1]) / 10.0 - 273.0);
      if (t < -50 || t > 140) return null;
      target.intakeTemp = t;
      return t;
    }
  },
  {
    did: '240B',
    byteLength: 2,
    title: 'Давление во впускном коллекторе (ДАД)',
    shortTitle: 'ДАД',
    unit: 'кПа',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const kpa = round1(u16be(data[0], data[1]) / 10.0);
      target.mapKpa = kpa;
      target.boostKpa = round1(kpa - target.baroKpa);
      return kpa;
    }
  },
  {
    did: '242F',
    byteLength: 2,
    title: 'Измеренное положение дросселя',
    shortTitle: 'Дроссель',
    unit: '%',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const pct = round1(u16be(data[0], data[1]) * 0.05);
      target.throttle = pct;
      return pct;
    }
  },
  {
    did: '202E',
    byteLength: 2,
    title: 'Положение педали акселератора',
    shortTitle: 'Педаль газа',
    unit: '%',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 0,
    customId: 'pedalPos',
    decode: (data, target) => {
      if (data.length < 2) return null;
      const pct = round1(u16be(data[0], data[1]) * 0.00125);
      if (!target.customSensors) target.customSensors = {};
      target.customSensors.pedalPos = pct;
      return pct;
    }
  },
  {
    did: '2804',
    byteLength: 2,
    title: 'Продолжительность впрыска',
    shortTitle: 'Впрыск',
    unit: 'мс',
    decimals: 2,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const ms = round2(u16be(data[0], data[1]) * 0.004);
      target.injTime = ms;
      return ms;
    }
  },
  {
    did: '2807',
    byteLength: 1,
    title: 'Угол опережения зажигания',
    shortTitle: 'УОЗ',
    unit: '°',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 1) return null;
      const deg = round1(data[0] * 0.375 - 23.625);
      target.spark = deg;
      return deg;
    }
  },
  {
    did: '2422',
    byteLength: 2,
    title: 'Массовый расход воздуха',
    shortTitle: 'Расход возд.',
    unit: 'кг/ч',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 0,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const kgh = round1(u16be(data[0], data[1]) * 0.049805);
      target.maf = kgh;
      if (target.rpm > 100 && kgh > 0) {
        target.cycleAir = round1((kgh * 8333.33) / target.rpm);
      }
      return kgh;
    }
  },
  {
    did: '2004',
    byteLength: 2,
    title: 'Крутящий момент двигателя',
    shortTitle: 'Момент ДВС',
    unit: 'Н·м',
    decimals: 1,
    group: 'core',
    skipCyclesTarget: 1,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const nm = round1(u16be(data[0], data[1]) * 0.03125 - 400.0);
      target.engineTorque = nm;
      return nm;
    }
  },
  {
    did: '2024',
    byteLength: 2,
    title: 'Уставка оборотов холостого хода',
    shortTitle: 'Уставка ХХ',
    unit: 'об/мин',
    decimals: 0,
    group: 'core',
    skipCyclesTarget: 2,
    decode: (data, target) => {
      if (data.length < 2) return null;
      const rpm = Math.round(u16be(data[0], data[1]) * 0.25);
      target.idleTarget = rpm;
      return rpm;
    }
  },

  // ---- Топливо, воздух и ДК (fuel_o2) ----
  makeSimpleDid({
    did: '2850',
    byteLength: 2,
    title: 'Коррекция рабочего состава смеси',
    shortTitle: 'Корр. смеси',
    unit: 'коэфф.',
    decimals: 3,
    group: 'fuel_o2',
    skipCyclesTarget: 1,
    customId: 'ems_lambda_corr_work',
    transform: (raw) => round3(raw * 0.000009 + 0.7),
    apply: (val, _raw, target) => {
      target.lambdaCorr = val;
      target.stft = round1((val - 1.0) * 100);
    }
  }),
  makeSimpleDid({
    did: '2873',
    byteLength: 2,
    title: 'Текущая коррекция состава смеси',
    shortTitle: 'Корр. тек.',
    unit: 'коэфф.',
    decimals: 3,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_lambda_corr_live',
    transform: (raw) => round3(raw * 0.000009 + 0.7)
  }),
  makeSimpleDid({
    did: '2851',
    byteLength: 1,
    title: 'Усиление адаптации состава смеси',
    shortTitle: 'Усил. адапт.',
    unit: 'коэфф.',
    decimals: 3,
    group: 'fuel_o2',
    skipCyclesTarget: 3,
    customId: 'ems_fuel_adapt_gain',
    transform: (raw) => round3(raw * 0.002353 + 0.7),
    apply: (val, _raw, target) => {
      target.multAdapt = val;
      target.ltft = round1((val - 1.0) * 100);
    }
  }),
  makeSimpleDid({
    did: '2852',
    byteLength: 1,
    title: 'Смещение адаптации состава смеси',
    shortTitle: 'Смещ. адапт.',
    unit: 'мкс',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 3,
    customId: 'ems_fuel_adapt_offset_us',
    transform: (raw) => raw * 4 - 512,
    apply: (val, _raw, target) => {
      target.addAdapt = round2(val / 1000);
    }
  }),
  makeSimpleDid({
    did: '284E',
    byteLength: 1,
    title: 'Режим регулировки состава смеси',
    shortTitle: 'Реж. ДК1',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_o2_loop_mode',
    transform: (raw) => raw & 0x03,
    apply: (val, _raw, target) => {
      target.flags.lambda = val === 1 || val === 2;
      target.flags.o2Ready = target.flags.lambda;
    }
  }),
  makeSimpleDid({
    did: '2506',
    byteLength: 1,
    title: 'Статус подогрева ДК1',
    shortTitle: 'Нагрев ДК1',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 3,
    customId: 'ems_o2_1_heat_state',
    transform: (raw) => raw & 0x03,
    apply: (val, _raw, target) => {
      target.readiness.o2Heater = val === 1 || val === 2;
    }
  }),
  makeSimpleDid({
    did: '244B',
    byteLength: 1,
    title: 'Скважность подогрева ДК1',
    shortTitle: 'ШИМ ДК1',
    unit: '%',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_o2_1_heat_pwm',
    transform: (raw) => round1(raw * 0.392157)
  }),
  makeSimpleDid({
    did: '244C',
    byteLength: 1,
    title: 'Скважность подогрева ДК2',
    shortTitle: 'ШИМ ДК2',
    unit: '%',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_o2_2_heat_pwm',
    transform: (raw) => round1(raw * 0.392157)
  }),
  makeSimpleDid({
    did: '24C4',
    byteLength: 2,
    title: 'Задержка подогрева верхнего ДК',
    shortTitle: 'Зад. нагр. ДК1',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 4,
    customId: 'ems_o2_1_heat_delay',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2822',
    byteLength: 2,
    title: 'Клапан продувки адсорбера (КПА)',
    shortTitle: 'КПА',
    unit: '%',
    decimals: 1,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_purge_pwm',
    transform: (raw) => round1(raw * 0.001526),
    apply: (val, _raw, target) => {
      target.purgeRate = val;
      target.flags.purgeActive = val > 0.5;
    }
  }),
  makeSimpleDid({
    did: '24D7',
    byteLength: 2,
    title: 'Линеаризованное давление в коллекторе',
    shortTitle: 'ДАД лин.',
    unit: 'кПа',
    decimals: 1,
    group: 'fuel_o2',
    skipCyclesTarget: 1,
    customId: 'ems_map_lin_kpa',
    transform: (raw) => round1(raw / 10.0)
  }),
  makeSimpleDid({
    did: '2401',
    byteLength: 2,
    title: 'Давление наддува / впуска',
    shortTitle: 'Наддув абс.',
    unit: 'кПа',
    decimals: 1,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_boost_abs_kpa',
    transform: (raw) => round1(raw / 10.0)
  }),
  makeSimpleDid({
    did: '281C',
    byteLength: 1,
    title: 'Команда реле топливного насоса',
    shortTitle: 'Реле БН',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 2,
    customId: 'ems_fuel_pump_cmd',
    transform: (raw) => raw & 0x01,
    apply: (val, _raw, target) => {
      target.flags.fuelPump = val !== 0;
    }
  }),
  makeSimpleDid({
    did: '2862',
    byteLength: 1,
    title: 'Прокачка топливного насоса выполнена',
    shortTitle: 'Прокачка БН',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 5,
    customId: 'ems_fuel_pump_primed',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '281B',
    byteLength: 1,
    title: 'Минимальный уровень топлива',
    shortTitle: 'Мин. топливо',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 5,
    customId: 'ems_low_fuel_flag',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '287F',
    byteLength: 1,
    title: 'Дополнительный расчёт объёма топлива',
    shortTitle: 'Топливо доп.',
    unit: 'л',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 5,
    customId: 'ems_fuel_extra_l',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2493',
    byteLength: 1,
    title: 'Результат теста катализатора',
    shortTitle: 'Тест кат.',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 6,
    customId: 'ems_cat_test_state',
    transform: (raw) => raw & 0xff,
    apply: (val, _raw, target) => {
      target.readiness.cat = val === 2;
    }
  }),
  makeSimpleDid({
    did: '2494',
    byteLength: 1,
    title: 'Результат теста датчиков кислорода',
    shortTitle: 'Тест ДК',
    unit: '',
    decimals: 0,
    group: 'fuel_o2',
    skipCyclesTarget: 6,
    customId: 'ems_o2_test_state',
    transform: (raw) => raw & 0xff,
    apply: (val, _raw, target) => {
      target.readiness.o2 = val === 2;
    }
  }),

  // ---- Зажигание, детонация, пропуски и фазы (ignition_misfires) ----
  makeSimpleDid({
    did: '2874',
    byteLength: 2,
    title: 'Суммарный счётчик пропусков воспламенения',
    shortTitle: 'Пропуски все',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 1,
    customId: 'ems_misfires_total',
    transform: (raw) => raw,
    apply: (val, _raw, target) => {
      target.misfires.total = val;
      target.misfires.cycle = val;
    }
  }),
  makeSimpleDid({
    did: '2841',
    byteLength: 2,
    title: 'Пропуски воспламенения — цилиндр 1',
    shortTitle: 'Проп. цил.1',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 1,
    customId: 'ems_misfire_cyl1',
    transform: (raw) => raw,
    apply: (val, _raw, target) => {
      target.misfires.cyl1 = val;
      target.misfires.cylSum =
        target.misfires.cyl1 + target.misfires.cyl2 + target.misfires.cyl3 + target.misfires.cyl4;
    }
  }),
  makeSimpleDid({
    did: '2842',
    byteLength: 2,
    title: 'Пропуски воспламенения — цилиндр 2',
    shortTitle: 'Проп. цил.2',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 1,
    customId: 'ems_misfire_cyl2',
    transform: (raw) => raw,
    apply: (val, _raw, target) => {
      target.misfires.cyl2 = val;
      target.misfires.cylSum =
        target.misfires.cyl1 + target.misfires.cyl2 + target.misfires.cyl3 + target.misfires.cyl4;
    }
  }),
  makeSimpleDid({
    did: '2843',
    byteLength: 2,
    title: 'Пропуски воспламенения — цилиндр 3',
    shortTitle: 'Проп. цил.3',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 1,
    customId: 'ems_misfire_cyl3',
    transform: (raw) => raw,
    apply: (val, _raw, target) => {
      target.misfires.cyl3 = val;
      target.misfires.cylSum =
        target.misfires.cyl1 + target.misfires.cyl2 + target.misfires.cyl3 + target.misfires.cyl4;
    }
  }),
  makeSimpleDid({
    did: '2844',
    byteLength: 2,
    title: 'Пропуски воспламенения — цилиндр 4',
    shortTitle: 'Проп. цил.4',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 1,
    customId: 'ems_misfire_cyl4',
    transform: (raw) => raw,
    apply: (val, _raw, target) => {
      target.misfires.cyl4 = val;
      target.misfires.cylSum =
        target.misfires.cyl1 + target.misfires.cyl2 + target.misfires.cyl3 + target.misfires.cyl4;
    }
  }),
  makeSimpleDid({
    did: '284D',
    byteLength: 1,
    title: 'Средний сигнал детонации',
    shortTitle: 'Детон. ср.',
    unit: 'у.е.',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 1,
    customId: 'ems_knock_avg',
    transform: (raw) => raw,
    apply: (val, _raw, target) => {
      target.flags.knock = val > 0;
    }
  }),
  makeSimpleDid({
    did: '2847',
    byteLength: 2,
    title: 'Уровень детонации — цилиндр 1',
    shortTitle: 'Детон. ц.1',
    unit: 'у.е.',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 2,
    customId: 'ems_knock_cyl1',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2848',
    byteLength: 2,
    title: 'Уровень детонации — цилиндр 2',
    shortTitle: 'Детон. ц.2',
    unit: 'у.е.',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 2,
    customId: 'ems_knock_cyl2',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2849',
    byteLength: 2,
    title: 'Уровень детонации — цилиндр 3',
    shortTitle: 'Детон. ц.3',
    unit: 'у.е.',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 2,
    customId: 'ems_knock_cyl3',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '284A',
    byteLength: 2,
    title: 'Уровень детонации — цилиндр 4',
    shortTitle: 'Детон. ц.4',
    unit: 'у.е.',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 2,
    customId: 'ems_knock_cyl4',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2033',
    byteLength: 2,
    title: 'Клапан фазорегулятора распредвала',
    shortTitle: 'Фазорег. %',
    unit: '%',
    decimals: 1,
    group: 'ignition_misfires',
    skipCyclesTarget: 2,
    customId: 'ems_vvt_pwm',
    transform: (raw) => round1(raw * 0.009995)
  }),
  makeSimpleDid({
    did: '2156',
    byteLength: 1,
    title: 'Запрограммированное значение фазы ДВС',
    shortTitle: 'Фаза ДВС',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 4,
    customId: 'ems_phase_learned',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2014',
    byteLength: 1,
    title: 'Синхронизация ВМТ распредвала',
    shortTitle: 'Синхр. ДПРВ',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 4,
    customId: 'ems_cam_tdc_sync',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2016',
    byteLength: 1,
    title: 'Синхронизация коленчатого вала',
    shortTitle: 'Синхр. ДПКВ',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 4,
    customId: 'ems_crank_sync',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2161',
    byteLength: 1,
    title: 'Сигнал ВМТ коленвала',
    shortTitle: 'Сигнал ВМТ',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 4,
    customId: 'ems_tdc_signal',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2162',
    byteLength: 2,
    title: 'Счётчик потерь синхронизации ДПКВ',
    shortTitle: 'Потери ДПКВ',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 4,
    customId: 'ems_crank_sync_losses',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '215B',
    byteLength: 1,
    title: 'Обучение мишени маховика (этап 1)',
    shortTitle: 'Мишень мах.1',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 6,
    customId: 'ems_flywheel_learn_1',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2147',
    byteLength: 1,
    title: 'Обучение мишени маховика (этап 2)',
    shortTitle: 'Мишень мах.2',
    unit: '',
    decimals: 0,
    group: 'ignition_misfires',
    skipCyclesTarget: 6,
    customId: 'ems_flywheel_learn_2',
    transform: (raw) => raw & 0xff
  }),

  // ---- Дроссель E-Gas, педаль, ХХ и питание датчиков (throttle_idle) ----
  makeSimpleDid({
    did: '2414',
    byteLength: 2,
    title: 'Уставка положения дросселя E-Gas',
    shortTitle: 'Уст. дросселя',
    unit: '%',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 0,
    customId: 'ems_throttle_target_pct',
    transform: (raw) => round1(raw * 0.05)
  }),
  makeSimpleDid({
    did: '2415',
    byteLength: 2,
    title: 'Дроссель — дорожка 1 (%)',
    shortTitle: 'ДЗ дор.1 %',
    unit: '%',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 1,
    customId: 'ems_tps1_pct',
    transform: (raw) => round1(raw * 0.05)
  }),
  makeSimpleDid({
    did: '2416',
    byteLength: 2,
    title: 'Дроссель — дорожка 2 (%)',
    shortTitle: 'ДЗ дор.2 %',
    unit: '%',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 1,
    customId: 'ems_tps2_pct',
    transform: (raw) => round1(raw * 0.05)
  }),
  makeSimpleDid({
    did: '2418',
    byteLength: 2,
    title: 'Дроссель — дорожка 1 (В)',
    shortTitle: 'ДЗ дор.1 В',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 1,
    customId: 'ems_tps1_v',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '2419',
    byteLength: 2,
    title: 'Дроссель — дорожка 2 (В)',
    shortTitle: 'ДЗ дор.2 В',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 1,
    customId: 'ems_tps2_v',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '200B',
    byteLength: 2,
    title: 'Педаль акселератора — тракт 1 (В)',
    shortTitle: 'Педаль 1 В',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 1,
    customId: 'ems_pedal1_v',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '200C',
    byteLength: 2,
    title: 'Педаль акселератора — тракт 2 (В)',
    shortTitle: 'Педаль 2 В',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 1,
    customId: 'ems_pedal2_v',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '244D',
    byteLength: 2,
    title: 'Температура воздуха перед дросселем',
    shortTitle: 'Т перед ДЗ',
    unit: '°C',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 3,
    customId: 'ems_pre_throttle_temp',
    transform: (raw) => round1(raw / 10.0 - 273.0)
  }),
  makeSimpleDid({
    did: '245D',
    byteLength: 1,
    title: 'Обучение крайних положений ДЗ',
    shortTitle: 'Обуч. ДЗ',
    unit: '',
    decimals: 0,
    group: 'throttle_idle',
    skipCyclesTarget: 5,
    customId: 'ems_throttle_limits_learned',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '24C9',
    byteLength: 2,
    title: 'Резервное положение дросселя',
    shortTitle: 'ДЗ резерв',
    unit: '%',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 5,
    customId: 'ems_throttle_limp_pct',
    transform: (raw) => round1(raw * 0.05)
  }),
  makeSimpleDid({
    did: '2457',
    byteLength: 2,
    title: 'Крайнее нижнее положение дросселя',
    shortTitle: 'ДЗ нижн.',
    unit: '%',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 5,
    customId: 'ems_throttle_min_pct',
    transform: (raw) => round1(raw * 0.05)
  }),
  makeSimpleDid({
    did: '2536',
    byteLength: 2,
    title: 'Переданное положение дросселя',
    shortTitle: 'ДЗ пере. %',
    unit: '%',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 3,
    customId: 'ems_throttle_sent_pct',
    transform: (raw) => round1(raw * 0.05)
  }),
  makeSimpleDid({
    did: '205A',
    byteLength: 1,
    title: 'Регулировка режима холостого хода',
    shortTitle: 'Режим ХХ',
    unit: '',
    decimals: 0,
    group: 'throttle_idle',
    skipCyclesTarget: 2,
    customId: 'ems_idle_reg_state',
    transform: (raw) => raw,
    apply: (_val, raw, target) => {
      target.flags.idle = raw !== 0 && raw !== 255;
    }
  }),
  makeSimpleDid({
    did: '209A',
    byteLength: 2,
    title: 'Коррекция адаптации холостого хода',
    shortTitle: 'Адапт. ХХ Нм',
    unit: 'Н·м',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 3,
    customId: 'ems_idle_adapt_nm',
    transform: (raw) => round1(raw * 0.03125 - 1024.0),
    apply: (val, _raw, target) => {
      target.idleAdapt = val;
    }
  }),
  makeSimpleDid({
    did: '2246',
    byteLength: 2,
    title: 'Общая коррекция регулировки ХХ',
    shortTitle: 'Корр. ХХ Нм',
    unit: 'Н·м',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 3,
    customId: 'ems_idle_total_corr_nm',
    transform: (raw) => round1(raw * 0.03125 - 1024.0)
  }),
  makeSimpleDid({
    did: '2067',
    byteLength: 2,
    title: 'Полный крутящий момент двигателя',
    shortTitle: 'Полн. момент',
    unit: 'Н·м',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 2,
    customId: 'ems_torque_gross_nm',
    transform: (raw) => round1(raw * 0.03125)
  }),
  makeSimpleDid({
    did: '2069',
    byteLength: 2,
    title: 'Уставка крутящего момента',
    shortTitle: 'Уст. момента',
    unit: 'Н·м',
    decimals: 1,
    group: 'throttle_idle',
    skipCyclesTarget: 2,
    customId: 'ems_torque_target_nm',
    transform: (raw) => round1(raw * 0.03125)
  }),
  makeSimpleDid({
    did: '2021',
    byteLength: 2,
    title: 'Питание датчиков — линия 1',
    shortTitle: 'Пит. датч. 1',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 4,
    customId: 'ems_sensor_vref1',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '2022',
    byteLength: 2,
    title: 'Питание датчиков — линия 2',
    shortTitle: 'Пит. датч. 2',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 4,
    customId: 'ems_sensor_vref2',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '2023',
    byteLength: 2,
    title: 'Питание датчиков — линия 3',
    shortTitle: 'Пит. датч. 3',
    unit: 'В',
    decimals: 2,
    group: 'throttle_idle',
    skipCyclesTarget: 4,
    customId: 'ems_sensor_vref3',
    transform: (raw) => round2(raw * 0.001)
  }),

  // ---- Климат, охлаждение и генератор (climate_cooling) ----
  {
    did: '204A',
    byteLength: 1,
    title: 'Запросы электровентилятора охлаждения',
    shortTitle: 'Вентиляторы',
    unit: '',
    decimals: 0,
    group: 'climate_cooling',
    skipCyclesTarget: 2,
    customId: 'ems_fan_requests_mask',
    decode: (data, target) => {
      if (data.length < 1) return null;
      const b = data[0] & 0xff;
      if (!target.customSensors) target.customSensors = {};
      const lowFinal = (b & 0x40) !== 0;
      const highFinal = (b & 0x80) !== 0;
      const lowEcu = (b & 0x01) !== 0;
      const lowAc = (b & 0x08) !== 0;
      target.flags.fan1 = lowFinal || lowEcu || lowAc;
      target.flags.fan2 = highFinal;
      target.customSensors.ems_fan_requests_mask = b;
      target.customSensors.ems_fan_any_req = (b & 0xc9) !== 0 ? 1 : 0;
      target.customSensors.ems_fan_low_final = lowFinal ? 1 : 0;
      target.customSensors.ems_fan_high_final = highFinal ? 1 : 0;
      target.customSensors.ems_fan_low_ecu = lowEcu ? 1 : 0;
      target.customSensors.ems_fan_low_ac = lowAc ? 1 : 0;
      return b;
    }
  },
  makeSimpleDid({
    did: '2229',
    byteLength: 1,
    title: 'Запрос включения кондиционера',
    shortTitle: 'Запрос А/С',
    unit: '',
    decimals: 0,
    group: 'climate_cooling',
    skipCyclesTarget: 2,
    customId: 'ems_ac_request',
    transform: (raw) => raw & 0xff,
    apply: (val, _raw, target) => {
      target.flags.acRequest = val === 1;
    }
  }),
  makeSimpleDid({
    did: '2092',
    byteLength: 1,
    title: 'Разрешение включения кондиционера',
    shortTitle: 'Разр. А/С',
    unit: '',
    decimals: 0,
    group: 'climate_cooling',
    skipCyclesTarget: 2,
    customId: 'ems_ac_allowed',
    transform: (raw) => raw & 0xff,
    apply: (val, _raw, target) => {
      target.flags.acAllowed = val === 1;
    }
  }),
  makeSimpleDid({
    did: '201E',
    byteLength: 1,
    title: 'Компрессор кондиционера',
    shortTitle: 'Компрессор',
    unit: '',
    decimals: 0,
    group: 'climate_cooling',
    skipCyclesTarget: 2,
    customId: 'ems_ac_compressor',
    transform: (raw) => raw & 0x01,
    apply: (val, _raw, target) => {
      if (val !== 0) target.flags.acAllowed = true;
    }
  }),
  makeSimpleDid({
    did: '222A',
    byteLength: 2,
    title: 'Давление хладагента кондиционера',
    shortTitle: 'Давл. А/С',
    unit: 'бар',
    decimals: 1,
    group: 'climate_cooling',
    skipCyclesTarget: 2,
    customId: 'ems_ac_pressure_bar',
    transform: (raw) => round1(raw / 10.0)
  }),
  makeSimpleDid({
    did: '2099',
    byteLength: 1,
    title: 'Нагрузка генератора',
    shortTitle: 'Генератор %',
    unit: '%',
    decimals: 0,
    group: 'climate_cooling',
    skipCyclesTarget: 2,
    customId: 'ems_alt_load_pct',
    transform: (raw) => round1(raw * 0.392157)
  }),
  makeSimpleDid({
    did: '2057',
    byteLength: 2,
    title: 'Электрическая мощность генератора',
    shortTitle: 'Мощн. ген.',
    unit: 'кВт',
    decimals: 2,
    group: 'climate_cooling',
    skipCyclesTarget: 3,
    customId: 'ems_alt_power_kw',
    transform: (raw) => round2(raw / 100.0)
  }),

  // ---- Все статусы, защита, трансмиссия, педали и круиз (statuses) ----
  makeSimpleDid({
    did: '2010',
    byteLength: 1,
    title: 'Состояние двигателя',
    shortTitle: 'Статус ДВС',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 2,
    customId: 'ems_engine_state',
    transform: (raw) => (raw >>> 4) & 0x03
  }),
  makeSimpleDid({
    did: '200E',
    byteLength: 1,
    title: 'Питание +12В после зажигания',
    shortTitle: 'Зажигание',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_ign_plus',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '202D',
    byteLength: 1,
    title: 'Статус иммобилайзера',
    shortTitle: 'Иммобилайзер',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_immo_state',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2048',
    byteLength: 1,
    title: 'Разрешение запуска двигателя',
    shortTitle: 'Запуск разр.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_start_allowed',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2047',
    byteLength: 1,
    title: 'Признак первого запуска двигателя',
    shortTitle: 'Первый пуск',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_first_start',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2090',
    byteLength: 1,
    title: 'Обнаружение удара (блокировка)',
    shortTitle: 'Удар',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_crash_detected',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2070',
    byteLength: 1,
    title: 'Защита системы впрыска (канал 0)',
    shortTitle: 'Защита 0',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_inj_prot_0',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2074',
    byteLength: 1,
    title: 'Защита системы впрыска (канал 4)',
    shortTitle: 'Защита 4',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_inj_prot_4',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2076',
    byteLength: 1,
    title: 'Защита системы впрыска (канал 6)',
    shortTitle: 'Защита 6',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_inj_prot_6',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2077',
    byteLength: 1,
    title: 'Защита системы впрыска (канал 7)',
    shortTitle: 'Защита 7',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_inj_prot_7',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2C04',
    byteLength: 1,
    title: 'Включённая передача КПП',
    shortTitle: 'Передача',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 1,
    customId: 'ems_gear_engaged',
    transform: (raw) => raw & 0x07
  }),
  makeSimpleDid({
    did: '222E',
    byteLength: 1,
    title: 'Нейтральное положение МКПП',
    shortTitle: 'Нейтраль',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 2,
    customId: 'ems_gear_neutral',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '2036',
    byteLength: 1,
    title: 'Флаги педалей тормоза и акселератора',
    shortTitle: 'Флаги пед.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 2,
    customId: 'ems_pedal_flags',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '200F',
    byteLength: 1,
    title: 'Сигнал торможения по CAN-сети',
    shortTitle: 'Тормоз CAN',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 2,
    customId: 'ems_brake_can_state',
    transform: (raw) => raw & 0x03
  }),
  makeSimpleDid({
    did: '2026',
    byteLength: 1,
    title: 'Выключатель стоп-сигнала',
    shortTitle: 'Стоп-сигнал',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 2,
    customId: 'ems_brake_switch',
    transform: (raw) => ((raw & 0x02) !== 0 ? 1 : 0)
  }),
  makeSimpleDid({
    did: '2222',
    byteLength: 1,
    title: 'Сигнал педали сцепления по CAN',
    shortTitle: 'Сцепл. CAN',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 3,
    customId: 'ems_clutch_can',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '222D',
    byteLength: 1,
    title: 'Контакт педали сцепления',
    shortTitle: 'Конт. сцепл.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 2,
    customId: 'ems_clutch_switch',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '222C',
    byteLength: 1,
    title: 'Датчик начала хода сцепления (провод)',
    shortTitle: 'Сцепл. ход',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 3,
    customId: 'ems_clutch_wire',
    transform: (raw) => raw & 0xff
  }),
  {
    did: '204F',
    byteLength: 1,
    title: 'Статусы педалей, замедления и АКПП',
    shortTitle: 'Флаги 204F',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_flags_204f',
    decode: (data, target) => {
      if (data.length < 1) return null;
      const b = data[0] & 0xff;
      if (!target.customSensors) target.customSensors = {};
      target.customSensors.ems_flags_204f = b;
      target.customSensors.ems_clutch_info_unavail = (b & 0x01) !== 0 ? 1 : 0;
      target.customSensors.ems_clutch_info_absent = (b & 0x02) !== 0 ? 1 : 0;
      target.customSensors.ems_brake_info_unavail = (b & 0x04) !== 0 ? 1 : 0;
      target.customSensors.ems_brake_info_absent = (b & 0x08) !== 0 ? 1 : 0;
      target.customSensors.ems_decel_no_brake = (b & 0x10) !== 0 ? 1 : 0;
      target.customSensors.ems_hard_decel_no_brake = (b & 0x20) !== 0 ? 1 : 0;
      target.customSensors.ems_at_limp_mode = (b & 0x40) !== 0 ? 1 : 0;
      target.customSensors.ems_cc_disabled_by_ecu = (b & 0x80) !== 0 ? 1 : 0;
      return b;
    }
  },
  {
    did: '204E',
    byteLength: 1,
    title: 'Достоверность и флаги скорости',
    shortTitle: 'Флаги скор.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_flags_204e',
    decode: (data, target) => {
      if (data.length < 1) return null;
      const b = data[0] & 0xff;
      if (!target.customSensors) target.customSensors = {};
      target.customSensors.ems_flags_204e = b;
      target.customSensors.ems_vss_unavail = (b & 0x01) !== 0 ? 1 : 0;
      target.customSensors.ems_disp_vss_unavail = (b & 0x02) !== 0 ? 1 : 0;
      target.customSensors.ems_vss_absent = (b & 0x04) !== 0 ? 1 : 0;
      target.customSensors.ems_disp_vss_absent = (b & 0x08) !== 0 ? 1 : 0;
      target.customSensors.ems_vss_unit_change = (b & 0x10) !== 0 ? 1 : 0;
      target.customSensors.ems_sl_disabled_by_ecu = (b & 0x20) !== 0 ? 1 : 0;
      target.customSensors.ems_vss_valid = (b & 0x40) !== 0 ? 1 : 0;
      return b;
    }
  },
  {
    did: '2079',
    byteLength: 1,
    title: 'Статусы ручника, ESP и блокировок круиза',
    shortTitle: 'Флаги 2079',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_flags_2079',
    decode: (data, target) => {
      if (data.length < 1) return null;
      const b = data[0] & 0xff;
      if (!target.customSensors) target.customSensors = {};
      target.customSensors.ems_flags_2079 = b;
      target.customSensors.ems_start_btn = (b & 0x01) !== 0 ? 1 : 0;
      target.customSensors.ems_esp_active = (b & 0x04) !== 0 ? 1 : 0;
      target.customSensors.ems_cc_fault = (b & 0x08) !== 0 ? 1 : 0;
      target.customSensors.ems_handbrake = (b & 0x10) !== 0 ? 1 : 0;
      target.customSensors.ems_cc_blocked = (b & 0x20) !== 0 ? 1 : 0;
      target.customSensors.ems_sl_blocked = (b & 0x40) !== 0 ? 1 : 0;
      return b;
    }
  },
  {
    did: '2170',
    byteLength: 1,
    title: 'Лампа STOP, AEB и блокировки круиза',
    shortTitle: 'Лампа STOP',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_flags_2170',
    decode: (data, target) => {
      if (data.length < 1) return null;
      const b = data[0] & 0xff;
      if (!target.customSensors) target.customSensors = {};
      target.customSensors.ems_flags_2170 = b;
      target.customSensors.ems_stop_lamp = (b & 0x01) !== 0 ? 1 : 0;
      target.customSensors.ems_aeb_req = (b & 0x04) !== 0 ? 1 : 0;
      target.customSensors.ems_vss_unit_change_2 = (b & 0x08) !== 0 ? 1 : 0;
      target.customSensors.ems_cc_blocked_2 = (b & 0x10) !== 0 ? 1 : 0;
      target.customSensors.ems_sl_blocked_2 = (b & 0x20) !== 0 ? 1 : 0;
      return b;
    }
  },
  makeSimpleDid({
    did: '2050',
    byteLength: 2,
    title: 'Скорость автомобиля (дублирующий канал)',
    shortTitle: 'Скорость 2',
    unit: 'км/ч',
    decimals: 1,
    group: 'statuses',
    skipCyclesTarget: 3,
    customId: 'ems_speed_alt_kmh',
    transform: (raw) => round1(raw / 100.0)
  }),
  makeSimpleDid({
    did: '222B',
    byteLength: 1,
    title: 'Стояночный тормоз (тип/состояние)',
    shortTitle: 'Ручник',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_parking_brake_state',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2035',
    byteLength: 1,
    title: 'Уставка круиз-контроля / ограничителя',
    shortTitle: 'Уст. круиза',
    unit: 'км/ч',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_cruise_setpoint_kmh',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2039',
    byteLength: 2,
    title: 'Напряжение на кнопках круиз-контроля',
    shortTitle: 'Кнопки КК В',
    unit: 'В',
    decimals: 2,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_cruise_switch_v',
    transform: (raw) => round2(raw * 0.001)
  }),
  makeSimpleDid({
    did: '204B',
    byteLength: 1,
    title: 'Выключатель круиз-контроля / ограничителя',
    shortTitle: 'Выкл. КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_cruise_switch_state',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '204C',
    byteLength: 1,
    title: 'Функция круиз-контроля / ограничителя',
    shortTitle: 'Функция КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_cruise_func_state',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '203C',
    byteLength: 1,
    title: 'Режим регулятора / ограничителя скорости',
    shortTitle: 'Режим КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 4,
    customId: 'ems_cruise_mode',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '222F',
    byteLength: 1,
    title: 'Разрешение включения круиз-контроля',
    shortTitle: 'Разр. КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 5,
    customId: 'ems_cruise_allowed',
    transform: (raw) => raw & 0x01
  }),
  makeSimpleDid({
    did: '203B',
    byteLength: 1,
    title: 'Соединение круиз-контроля после нажатия',
    shortTitle: 'Соед. КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 5,
    customId: 'ems_cc_engaged_after_sw',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '203E',
    byteLength: 1,
    title: 'Соединение ограничителя после нажатия',
    shortTitle: 'Соед. Огр.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 5,
    customId: 'ems_sl_engaged_after_sw',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2078',
    byteLength: 1,
    title: 'Отключение круиза / ограничителя водителем',
    shortTitle: 'Откл. КК вод.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 5,
    customId: 'ems_cc_driver_off',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '207A',
    byteLength: 1,
    title: 'Длительность нажатия «Возобновить»',
    shortTitle: 'КК Resume',
    unit: 'с',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cc_btn_resume_s',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '207B',
    byteLength: 1,
    title: 'Длительность нажатия «+»',
    shortTitle: 'КК Plus',
    unit: 'с',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cc_btn_plus_s',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '207C',
    byteLength: 1,
    title: 'Длительность нажатия «-»',
    shortTitle: 'КК Minus',
    unit: 'с',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cc_btn_minus_s',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '207D',
    byteLength: 1,
    title: 'Длительность нажатия «Пауза»',
    shortTitle: 'КК Pause',
    unit: 'с',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cc_btn_pause_s',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '207E',
    byteLength: 1,
    title: 'Нештатные переходы КК → ограничитель',
    shortTitle: 'Перех. КК/Огр',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cc_sl_abnormal',
    transform: (raw) => raw
  }),
  makeSimpleDid({
    did: '2051',
    byteLength: 1,
    title: 'Единицы измерения скорости',
    shortTitle: 'Ед. скор.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_speed_unit_cfg',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2226',
    byteLength: 1,
    title: 'Отображаемая скорость автомобиля (флаг)',
    shortTitle: 'Скор. экран',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_disp_speed_cfg',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2225',
    byteLength: 1,
    title: 'Мультиплексированная скорость (флаг)',
    shortTitle: 'Скор. CAN',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_mux_speed_cfg',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '203D',
    byteLength: 1,
    title: 'Конфигурация ограничителя скорости',
    shortTitle: 'Конф. Огр.',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cfg_speed_limiter',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '203A',
    byteLength: 1,
    title: 'Конфигурация круиз-контроля',
    shortTitle: 'Конф. КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cfg_cruise',
    transform: (raw) => raw & 0xff
  }),
  makeSimpleDid({
    did: '2041',
    byteLength: 1,
    title: 'Конфигурация выключателя КК/Огр',
    shortTitle: 'Конф. выкл. КК',
    unit: '',
    decimals: 0,
    group: 'statuses',
    skipCyclesTarget: 6,
    customId: 'ems_cfg_cruise_switch',
    transform: (raw) => raw & 0xff
  })
];

export const EMS312X_DID_REGISTRY: ReadonlyMap<string, Ems312xDidDef> = new Map(
  EMS312X_DID_LIST.map((def) => [def.did, def])
);

export const EMS312X_DID_BY_CUSTOM_ID: ReadonlyMap<string, Ems312xDidDef> = new Map(
  EMS312X_DID_LIST.filter((d): d is Ems312xDidDef & { customId: string } =>
    Boolean(d.customId)
  ).map((def) => [def.customId, def])
);

/**
 * Пресеты активного опроса EMS3120 / EMS3125:
 * позволяют держать высокую частоту (Hz) на CAN/BLE, опрашивая только нужную функциональную группу.
 */
export const EMS312X_POLL_PRESETS: readonly Ems312xPollPreset[] = Object.freeze([
  {
    id: 'core',
    label: 'Основные',
    shortLabel: 'Основные',
    description: 'Обороты, ДТОЖ, ДТВ, ДАД, дроссель, педаль, впрыск, УОЗ, ДК, АКБ, вентиляторы',
    dids: [
      '2002',
      '240B',
      '242F',
      '202E',
      '2804',
      '2807',
      '2003',
      '2422',
      '2001',
      '2005',
      '243F',
      '2004',
      '2024',
      '2850',
      '2851',
      '2822',
      '281C',
      '204A',
      '201E',
      '2874'
    ]
  },
  {
    id: 'fuel_o2',
    label: 'Топливо и ДК',
    shortLabel: 'Топливо и ДК',
    description: 'Впрыск, коррекции и адаптация смеси, подогрев ДК1/ДК2, КПА, ДАД, тесты кат./ДК',
    dids: [
      '2002',
      '2001',
      '2005',
      '240B',
      '24D7',
      '2401',
      '2422',
      '2804',
      '2850',
      '2873',
      '2851',
      '2852',
      '284E',
      '2506',
      '244B',
      '244C',
      '24C4',
      '2822',
      '281C',
      '2862',
      '281B',
      '287F',
      '2493',
      '2494'
    ]
  },
  {
    id: 'ignition_misfires',
    label: 'Зажигание и пропуски',
    shortLabel: 'Зажигание',
    description: 'УОЗ, пропуски по цилиндрам 1–4, детонация по цилиндрам 1–4, синхронизация и фазы',
    dids: [
      '2002',
      '2001',
      '2005',
      '2807',
      '2874',
      '2841',
      '2842',
      '2843',
      '2844',
      '284D',
      '2847',
      '2848',
      '2849',
      '284A',
      '2033',
      '2156',
      '2014',
      '2016',
      '2161',
      '2162',
      '215B',
      '2147'
    ]
  },
  {
    id: 'throttle_idle',
    label: 'Дроссель E-Gas и ХХ',
    shortLabel: 'Дроссель',
    description:
      'Дорожки дросселя и педали (% и В), адаптация ХХ (Н·м), опорное питание 5В датчиков',
    dids: [
      '2002',
      '2001',
      '2005',
      '242F',
      '2414',
      '2415',
      '2416',
      '2418',
      '2419',
      '202E',
      '200B',
      '200C',
      '244D',
      '245D',
      '24C9',
      '2457',
      '2536',
      '2024',
      '205A',
      '209A',
      '2246',
      '2067',
      '2069',
      '2021',
      '2022',
      '2023'
    ]
  },
  {
    id: 'climate_cooling',
    label: 'Климат и охлаждение',
    shortLabel: 'Климат',
    description: 'Вентиляторы, запросы и давление хладагента А/С, нагрузка и мощность генератора',
    dids: [
      '2002',
      '2001',
      '243F',
      '244D',
      '2005',
      '204A',
      '2229',
      '2092',
      '201E',
      '222A',
      '2099',
      '2057'
    ]
  },
  {
    id: 'statuses',
    label: 'Все статусы',
    shortLabel: 'Статусы',
    description:
      'Состояние ДВС, иммобилайзер, передача КПП, педали, ручник, круиз-контроль и флаги',
    dids: [
      '2002',
      '2003',
      '2005',
      '2010',
      '200E',
      '202D',
      '2048',
      '2047',
      '2090',
      '2070',
      '2074',
      '2076',
      '2077',
      '2C04',
      '222E',
      '2036',
      '200F',
      '2026',
      '2222',
      '222D',
      '222C',
      '204F',
      '204E',
      '2079',
      '2170',
      '2050',
      '222B',
      '2035',
      '2039',
      '204B',
      '204C',
      '203C',
      '222F',
      '203B',
      '203E',
      '2078',
      '207A',
      '207B',
      '207C',
      '207D',
      '207E',
      '2051',
      '2226',
      '2225',
      '203D',
      '203A',
      '2041'
    ]
  }
]);

export function getEms312xPollPreset(id: string | null | undefined): Ems312xPollPreset {
  return EMS312X_POLL_PRESETS.find((p) => p.id === id) || EMS312X_POLL_PRESETS[0];
}

export interface Ems312xMultiDidParseResult {
  decodedDids: string[];
  unknownDid?: string;
  truncated: boolean;
}

/**
 * Разбирает одиночный или пакетный UDS-ответ `62 <HI> <LO> <DATA> [<HI2> <LO2> <DATA2> ...]`
 * по известным длинам DID из `EMS312X_DID_REGISTRY`.
 */
export function parseEms312xDidResponse(
  rawOrBytes: string | Uint8Array | null | undefined,
  target?: TelemetryData | null,
  expectedDids?: readonly string[] | null
): Ems312xMultiDidParseResult | null {
  const bytes = extractCan62Payload(rawOrBytes);
  if (!bytes || bytes.length < 4) return null;

  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  const expectedSet = expectedDids ? new Set(expectedDids.map((x) => x.toUpperCase())) : null;
  const decodedDids: string[] = [];
  let unknownDid: string | undefined;
  let truncated = false;
  let pos = 1;

  while (pos + 2 <= bytes.length) {
    const didHex =
      bytes[pos].toString(16).toUpperCase().padStart(2, '0') +
      bytes[pos + 1].toString(16).toUpperCase().padStart(2, '0');
    const def = EMS312X_DID_REGISTRY.get(didHex);
    if (!def) {
      // Возможен нулевой хвостовой padding (00 00) после одиночного/пакетного кадра
      if (didHex === '0000' && decodedDids.length > 0) {
        break;
      }
      unknownDid = didHex;
      break;
    }
    if (pos + 2 + def.byteLength > bytes.length) {
      truncated = true;
      break;
    }
    if (expectedSet && expectedSet.size > 0 && !expectedSet.has(didHex)) {
      // Пропускаем неожиданный DID, но не ломаем разбор
      pos += 2 + def.byteLength;
      continue;
    }
    const val = def.decode(bytes.subarray(pos + 2, pos + 2 + def.byteLength), d);
    if (val !== null) {
      decodedDids.push(didHex);
    }
    pos += 2 + def.byteLength;
  }

  if (decodedDids.length === 0) return null;
  d.timestamp = Date.now();
  return { decodedDids, unknownDid, truncated };
}

/**
 * Разбирает одиночный ответ UDS `22 <DID>` -> `62 <HI> <LO> <DATA>`.
 */
export function parseEms312xSingleDid(
  rawOrBytes: string | Uint8Array | null | undefined,
  didHex: string,
  target?: TelemetryData | null
): TelemetryData | null {
  const normDid = String(didHex || '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase();
  if (normDid.length !== 4 || !EMS312X_DID_REGISTRY.has(normDid)) return null;
  const d = target || BaseProtocol.createEmptyData();
  const res = parseEms312xDidResponse(rawOrBytes, d, [normDid]);
  return res?.decodedDids.includes(normDid) ? d : null;
}

interface Ems312xDerivedFlagGroup {
  did: string;
  skipCyclesTarget: number;
  flags: readonly {
    id: string;
    title: string;
    shortTitle: string;
    valueMap: Readonly<PidValueMap>;
  }[];
}

const EMS312X_DERIVED_BIT_FLAGS: readonly Ems312xDerivedFlagGroup[] = Object.freeze([
  {
    did: '204A',
    skipCyclesTarget: 2,
    flags: [
      {
        id: 'ems_fan_any_req',
        title: 'Любой запрос вентилятора',
        shortTitle: 'Запр. вент.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_fan_low_final',
        title: 'Запрос малой скорости вентилятора',
        shortTitle: 'Вент. 1 ск.',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_fan_high_final',
        title: 'Запрос высокой скорости вентилятора',
        shortTitle: 'Вент. 2 ск.',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_fan_low_ecu',
        title: 'Запрос 1 ск. вентилятора (ЭБУ)',
        shortTitle: 'Вент.1 ЭБУ',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_fan_low_ac',
        title: 'Запрос 1 ск. вентилятора (А/С)',
        shortTitle: 'Вент.1 А/С',
        valueMap: EMS_ON_OFF_VALUE_MAP
      }
    ]
  },
  {
    did: '204F',
    skipCyclesTarget: 4,
    flags: [
      {
        id: 'ems_clutch_info_unavail',
        title: 'Данные сцепления недоступны',
        shortTitle: 'Сцепл. недост.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_clutch_info_absent',
        title: 'Данные сцепления отсутствуют',
        shortTitle: 'Сцепл. отс.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_brake_info_unavail',
        title: 'Данные тормоза недоступны',
        shortTitle: 'Торм. недост.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_brake_info_absent',
        title: 'Данные тормоза отсутствуют',
        shortTitle: 'Торм. отс.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_decel_no_brake',
        title: 'Замедление без нажатия тормоза',
        shortTitle: 'Замедл. б/т',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_hard_decel_no_brake',
        title: 'Резкое замедление без тормоза',
        shortTitle: 'Резк. замедл.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_at_limp_mode',
        title: 'Аварийный режим АКПП',
        shortTitle: 'Авар. АКПП',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_cc_disabled_by_ecu',
        title: 'Круиз-контроль отключён ЭБУ',
        shortTitle: 'КК откл. ЭБУ',
        valueMap: EMS_YES_NO_VALUE_MAP
      }
    ]
  },
  {
    did: '204E',
    skipCyclesTarget: 4,
    flags: [
      {
        id: 'ems_vss_unavail',
        title: 'Сигнал скорости недоступен',
        shortTitle: 'Скор. недост.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_disp_vss_unavail',
        title: 'Отображ. скорость недоступна',
        shortTitle: 'Спид. недост.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_vss_absent',
        title: 'Сигнал скорости отсутствует',
        shortTitle: 'Скор. отс.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_disp_vss_absent',
        title: 'Отображ. скорость отсутствует',
        shortTitle: 'Спид. отс.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_vss_unit_change',
        title: 'Смена единиц скорости',
        shortTitle: 'Смена ед. ск.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_sl_disabled_by_ecu',
        title: 'Ограничитель скорости откл. ЭБУ',
        shortTitle: 'Огр. откл.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_vss_valid',
        title: 'Сигнал скорости достоверен',
        shortTitle: 'Скор. дост.',
        valueMap: EMS_YES_NO_VALUE_MAP
      }
    ]
  },
  {
    did: '2079',
    skipCyclesTarget: 4,
    flags: [
      {
        id: 'ems_start_btn',
        title: 'Кнопка запуска двигателя',
        shortTitle: 'Кнопка пуска',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_esp_active',
        title: 'Система ESP активна',
        shortTitle: 'ESP активна',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_cc_fault',
        title: 'Неисправность круиз-контроля',
        shortTitle: 'Ошибка КК',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_handbrake',
        title: 'Стояночный тормоз (ручник)',
        shortTitle: 'Ручник',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_cc_blocked',
        title: 'Круиз-контроль заблокирован',
        shortTitle: 'КК блок.',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_sl_blocked',
        title: 'Ограничитель скорости заблокирован',
        shortTitle: 'Огр. блок.',
        valueMap: EMS_YES_NO_VALUE_MAP
      }
    ]
  },
  {
    did: '2170',
    skipCyclesTarget: 4,
    flags: [
      {
        id: 'ems_stop_lamp',
        title: 'Контрольная лампа STOP',
        shortTitle: 'Лампа STOP',
        valueMap: EMS_ON_OFF_VALUE_MAP
      },
      {
        id: 'ems_aeb_req',
        title: 'Запрос экстренного торможения (AEB)',
        shortTitle: 'Запрос AEB',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_vss_unit_change_2',
        title: 'Смена единиц скорости (канал 2)',
        shortTitle: 'Смена ед. 2',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_cc_blocked_2',
        title: 'Блокировка круиз-контроля (канал 2)',
        shortTitle: 'КК блок. 2',
        valueMap: EMS_YES_NO_VALUE_MAP
      },
      {
        id: 'ems_sl_blocked_2',
        title: 'Блокировка ограничителя (канал 2)',
        shortTitle: 'Огр. блок. 2',
        valueMap: EMS_YES_NO_VALUE_MAP
      }
    ]
  }
]);

/**
 * Возвращает список описаний `CustomPidDef` для расширенных `customSensors` EMS3120/3125
 * (для активного пресета или полного реестра) для виджетов и осциллографа CarLab.
 */
export function getEms312xCustomSensorDefs(presetId?: Ems312xPollGroupId | null): CustomPidDef[] {
  const allowedDids = presetId ? new Set(getEms312xPollPreset(presetId).dids) : null;
  const out: CustomPidDef[] = [];
  const seen = new Set<string>();

  for (const def of EMS312X_DID_LIST) {
    if (!def.customId || seen.has(def.customId)) continue;
    if (allowedDids && !allowedDids.has(def.did)) continue;
    seen.add(def.customId);
    out.push({
      id: def.customId,
      title: def.title,
      shortTitle: def.shortTitle,
      cmd: `22${def.did}`,
      unit: def.unit,
      decimals: def.decimals,
      skipCyclesTarget: def.skipCyclesTarget,
      supported: true
    });
  }

  // Также добавляем распакованные битовые флаги при активности соответствующего DID
  for (const grp of EMS312X_DERIVED_BIT_FLAGS) {
    if (allowedDids && !allowedDids.has(grp.did)) continue;
    for (const extra of grp.flags) {
      if (seen.has(extra.id)) continue;
      seen.add(extra.id);
      out.push({
        id: extra.id,
        title: extra.title,
        shortTitle: extra.shortTitle,
        cmd: `22${grp.did}`,
        unit: '',
        decimals: 0,
        skipCyclesTarget: grp.skipCyclesTarget,
        valueMap: extra.valueMap,
        supported: true
      });
    }
  }

  return out;
}
