/**
 * Чистые парсеры телеметрии, АЦП и каналов памяти RAM для Январь 5.1 / 7.2, VS5.1, M1.5.4 и Bosch MP7.0.
 */

import type { TelemetryData } from '../../types';
import { BaseProtocol } from '../base';
import { type LegacyParseOptions, MP70_RAM_CHANNELS, type Mp70RamChannelDef } from './catalog';
import {
  _computeDerivedEngineMetrics,
  _extractPayload,
  _round1,
  _round2,
  _round3,
  _s8,
  _u16be,
  _u16le,
  decodeRcoByte,
  encodeRcoByte,
  validateRcoValue
} from './codec';

export function parseJanvar5Frame2101(
  rawResp: string,
  options: LegacyParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 30 || b[1] !== 0x01) return null;

  const variant = options?.variant || 'auto';
  const isR83 = variant === 'r83' ? true : variant === 'e2' ? false : b.length <= 35;
  const offset = isR83 ? 0 : 2;
  if (b.length < 30 + offset) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.temp = _round1(b[10] - 40);
  if (isR83) {
    const coFactor = _round3(_s8(b[11]) / 256);
    d.customSensors = { ...(d.customSensors || {}), coCorrection: coFactor };
    d.targetLambda = 1.0;
    d.o2Volt = 0;
  } else {
    d.targetLambda = _round3((b[11] + 128) / 256);
    d.o2Volt = _round3((b[22] * 1.25) / 256);
  }
  d.throttle = b[12];
  d.rpm = b[13] * 40;
  d.idleRpm = b[14] * 10;
  // b[15] — желаемое положение РХХ (шаги), b[16] — текущее положение РХХ (шаги) (OpenDiag yj.java / tj.java)
  d.iacSteps = b[16];
  d.lambdaCorr = _round3((b[17] + 128) / 256);
  d.spark = _round1(_s8(b[18]) / 2);
  d.speed = b[19];
  d.voltage = _round2(5.2 + b[20] * 0.05);
  d.idleTarget = b[21] * 10;

  d.injTime = _round2(_u16le(b[22 + offset], b[23 + offset]) / 125);
  d.maf = _round1(_u16le(b[24 + offset], b[25 + offset]) / 10);
  d.cycleAir = _round1(_u16le(b[26 + offset], b[27 + offset]) / 6);
  d.fuelRate = _round2(_u16le(b[28 + offset], b[29 + offset]) / 50);

  if (b.length >= 32 + offset) {
    const rawInst = _u16le(b[30 + offset], b[31 + offset]);
    d.fuelInst100 = rawInst === 0xffff ? 0 : _round2(rawInst / 128);
  }
  if (b.length >= 34 + offset) {
    d.ecuChecksum = _u16be(b[32 + offset], b[33 + offset]);
  }
  if (!isR83 && b.length >= 37) {
    d.intakeTemp = _round1(b[36] - 40);
  }
  if (!isR83 && b.length >= 38) {
    d.dtcCount = b[37];
  }

  _computeDerivedEngineMetrics(d);

  if (d.flags) {
    const f1 = b[4] || 0;
    const f2 = b[5] || 0;
    const o2Flags = !isR83 ? b[23] || 0 : 0;
    d.flags.idle = (f1 & 0x02) !== 0;
    d.flags.fullLoad = (f1 & 0x04) !== 0;
    d.flags.fuelCut = (f1 & 0x08) !== 0;
    // b[23] & 0x02 — разрешение нагрева ДК, а не замкнутая петля регулирования по ДК (OpenDiag yj.java case 111)
    d.flags.lambda = (f1 & 0x10) !== 0;
    // b[4] & 0x20 — зона детонации, b[5] & 0x20 — обнаружение детонации (OpenDiag yj.java case 55 / case 65)
    d.flags.knock = (f1 & 0x20) !== 0 || (f2 & 0x20) !== 0;
    d.flags.purgeActive = (f1 & 0x40) !== 0;
    d.flags.baseAdapt = (f1 & 0x80) !== 0;
    // В кадре 21 01 Январь 5.1/7.2 байт b[5] — флаги режимов (прошлый цикл ХХ/детонации/ДК), а не реле БН/ВСО/MIL/АС.
    d.flags.fuelPump = false;
    d.flags.fan1 = false;
    d.flags.fan2 = false;
    d.flags.mil = false;
    d.flags.acAllowed = false;
    d.flags.o2Ready = !isR83 && (o2Flags & 0x01) !== 0;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер кадра АЦП 21 03 -> 61 03 для Январь-5.1 / Bosch M1.5.4 / Итэлма VS5.1 / Январь 7.2.
 * Калибровка каналов (OpenDiag tj.java / yj.java):
 *  - Январь 5.1 / VS5.1 / M1.5.4: b[2..4, 6..7] = raw * 5.0 / 256.0, b[5] (бортсеть) = raw / 11.0.
 *  - Январь 7.2 (`familyId: 'vaz_j72'`): b[5] = raw * 0.09084302, b[6] (ДК1) = raw * 1.25 / 256.0,
 *    b[12] (ДТВ) = raw * 5.0 / 256.0.
 */
export function parseJanvar5Frame2103(
  rawResp: string,
  options: LegacyParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 8 || b[1] !== 0x03) return null;

  const isJ72 = options?.familyId === 'vaz_j72';
  const d = options?.target || BaseProtocol.createEmptyData();
  d.knockVolt = _round3((b[2] * 5.0) / 256);
  d.adc.temp = _round3((b[3] * 5.0) / 256);
  d.adc.maf = _round3((b[4] * 5.0) / 256);
  d.adc.volt = isJ72 ? _round3(b[5] * 0.09084302) : _round3(b[5] / 11.0);
  d.adc.o2 = isJ72 ? _round3((b[6] * 1.25) / 256) : _round3((b[6] * 5.0) / 256);
  d.adc.tps = _round3((b[7] * 5.0) / 256);
  d.adc.airTemp = isJ72 && b.length >= 13 ? _round3((b[12] * 5.0) / 256) : null;
  d.adc.o2_2 = null;
  d.adc.o2Resist1 = null;
  d.adc.o2Resist2 = null;
  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер кадра 21 01 -> 61 01 для Bosch MP7.0 (Евро-2 / Евро-3, RADR=0x11).
 * Карта параметров KWP2000 для Bosch MP7.0 (Евро-2 / Евро-3).
 */
export function parseMp70Frame2101(
  rawResp: string,
  options: LegacyParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 34 || b[1] !== 0x01) return null;

  const variant = options?.variant || 'auto';
  const isE3 = variant === 'e3' ? true : variant === 'e2' ? false : b.length >= 47;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.dtcCount = b[2] || 0;
  d.voltage = _round2(b[11] * 0.0943);
  d.temp = _round1(b[12] * 0.75 - 48.0);
  d.spark = _round1(108.0 - b[13] * 0.75);
  d.sparkRetard = _round1(b[14] * 0.75);
  d.throttle = _round1((b[15] * 100.0) / 256.0);
  d.speed = b[16];
  d.rpm = b[17] * 40;
  d.injTime = _round2((b[18] * 6144 + b[19] * 24) / 1000.0);
  d.iacSteps = b[20];
  d.idleRpm = b[21] * 10;
  d.idleAdapt = b[23] - 128;
  d.idleTarget = b[24] * 10;

  // OpenDiag yn.java: b[25] = желаемый расход воздуха на ХХ, b[26] = фактический ДМРВ (кг/ч)
  d.airTargetIdle = _round1(b[25] * 0.25);
  d.maf = _round1(b[26] * 0.25);
  d.o2Volt = _round3(b[27] * 0.00443);
  d.purgeRate = _round1((b[31] * 100.0) / 256.0);

  if (!d.customSensors) d.customSensors = {};

  // OpenDiag yn.java:456-512:
  //  - b[28] (+ b[38] на E3) = выход лямбда-регулирования (lambdaCorr)
  //  - b[29] (+ b[39] на E3) = аддитивная адаптация (addAdapt)
  //  - b[30] (+ b[40] на E3) = мультипликативная адаптация (multAdapt)
  if (isE3 && b.length >= 39) {
    d.lambdaCorr = _round3(b[28] / 128.0 + b[38] / 32768.0);
  } else if (!isE3) {
    d.lambdaCorr = b[28];
  }
  if (isE3 && b.length >= 40) {
    d.addAdapt = _round3((b[29] - 255) * 6.25e-5 * 256.0 + (b[39] - 255) * 6.25e-5);
  } else if (!isE3) {
    d.addAdapt = b[29];
  }
  if (isE3 && b.length >= 41) {
    d.multAdapt = _round3(b[30] / 128.0 + b[40] / 32768.0);
  } else if (!isE3) {
    d.multAdapt = b[30];
  }

  if (b.length >= 36) {
    d.o2Volt2 = _round3(b[35] * 0.00443);
  }
  // b[36] — фактор старения катализатора (OpenDiag param_213), НЕ knockVolt
  // b[41..42] — время работы системы после сброса (часы, OpenDiag param_308), НЕ MAF
  if (isE3 && b.length >= 43) {
    d.timeSinceResetHours = _round1(b[41] * 25.6 + b[42] * 0.1);
  }
  if (b.length >= 46) {
    d.intakeTemp = _round1(b[45] * 0.75 - 48.0);
  }
  if (b.length >= 47) {
    d.tempAtStart = _round1(b[46] * 0.75 - 48.0);
  }
  // b[49] — фактор высотной адаптации (OpenDiag param_313: raw / 128.0)
  if (isE3 && b.length >= 50) {
    d.altitudeFactor = _round3(b[49] / 128.0);
  }
  // b[66] — фактор прогрева (OpenDiag param_327: raw / 64.0), НЕ altitudeFactor

  // Оценка часового расхода топлива по MAF (стехиометрия 14.7, плотность бензина 0.745 кг/л)
  d.fuelRate = d.maf > 0 ? _round2(d.maf / (14.7 * 0.745)) : 0;
  d.cycleAir = d.rpm > 100 && d.maf > 0 ? _round1((d.maf * 8333.33) / d.rpm) : 0;
  _computeDerivedEngineMetrics(d);

  // Битовые флаги строго по OpenDiag yn.java:890-1385 (раздельно E3 и E2)
  if (d.flags) {
    const f32 = b[32] || 0;
    const f33 = b[33] || 0;
    const f34 = b.length > 34 ? b[34] : 0;
    const f37 = b.length > 37 ? b[37] : 0;
    const f84 = b.length > 84 ? b[84] : 0;
    d.flags.fullLoad = (f32 & 0x01) !== 0;
    d.flags.idle = (f32 & 0x02) !== 0;
    d.flags.fuelPump = (f32 & 0x04) !== 0;
    d.flags.acRequest = (f32 & 0x20) !== 0;
    d.flags.fan1 = isE3 ? (f32 & 0x40) !== 0 : (f32 & 0x80) !== 0;
    d.flags.mil = (f33 & 0x01) !== 0;
    d.flags.knock = (f33 & 0x02) !== 0;
    d.flags.acAllowed = (f33 & 0x40) !== 0;
    d.flags.lambda = isE3 ? (f34 & 0x20) !== 0 : (f34 & 0x40) !== 0;
    d.flags.o2Ready = isE3 ? (f84 & 0x10) !== 0 : (f37 & 0x20) !== 0;
    d.flags.fuelCut = isE3 ? (f84 & 0x02) !== 0 : false;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Bosch MP7.0:
 *  - поддерживает стандартный KWP-кадр `61 03` (если прошивка/адаптер отвечает на `21 03`),
 *  - а также сборку из нативных ответов ReadMemoryByAddress `23 40 00 xx 01` -> `63 <val>`.
 * Порядок каналов синхронен с `MP70_RAM_CHANNELS` (OpenDiag yn.java): volt, temp, maf, tps, o2, o2_2, knock, roughRoad.
 */
export function parseMp70Frame2103(
  rawResp: string,
  options: LegacyParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 7 || b[1] !== 0x03) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.adc.volt = _round2(b[2] * 0.0943);
  d.adc.temp = _round3((b[3] * 5.0) / 256);
  d.adc.maf = _round3((b[4] * 5.0) / 256);
  d.adc.tps = _round3((b[5] * 5.0) / 256);
  d.adc.o2 = _round3((b[6] * 5.0) / 256);
  d.adc.o2_2 = b.length >= 8 ? _round3((b[7] * 5.0) / 256) : null;
  if (b.length >= 9) {
    d.knockVolt = _round3((b[8] * 5.0) / 256);
  }
  d.adc.airTemp = null;
  d.adc.o2Resist1 = null;
  d.adc.o2Resist2 = null;
  d.adc.roughRoad = b.length >= 10 ? _round3((b[9] * 5.0) / 256) : null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

export function parseMp70ReadMemoryAdcByte(
  rawResp: string,
  requireHeadered = false
): number | null {
  const b = _extractPayload(rawResp, 0x63, requireHeadered);
  if (!b || b.length < 2) return null;
  return b[1];
}

/** Разбирает ответ `63 <val>` конкретного RAM-канала Bosch MP7.0 с пересчётом в физическую величину. */
export function parseMp70ReadMemoryChannel(
  cmdHex: string,
  rawResp: string,
  requireHeadered = false
): { channel: Mp70RamChannelDef; rawByte: number; value: number } | null {
  const cleanCmd = String(cmdHex || '')
    .replace(/\s+/g, '')
    .toUpperCase();
  const channel = MP70_RAM_CHANNELS.find((c) => c.cmd === cleanCmd);
  if (!channel) return null;
  const rawByte = parseMp70ReadMemoryAdcByte(rawResp, requireHeadered);
  if (rawByte === null) return null;
  const value =
    channel.scale === 'volt' ? _round2(rawByte * 0.0943) : _round3((rawByte * 5.0) / 256);
  return { channel, rawByte, value };
}

/**
 * Парсер кадра пропусков воспламенения Январь 7.2 `21 04` -> `61 04 ...`
 * (Little-Endian, OpenDiag yj.java):
 *  - `b[10..17]` — адаптация неравномерности вращения по диапазонам 1–4 (`u16LE / 32768`) -> `customSensors.roughCyl1..4`
 *  - `b[18..25]` — счётчики пропусков воспламенения по цилиндрам (`u16LE`):
 *    `b[24..25]` = цил. 1, `b[18..19]` = цил. 2(3), `b[22..23]` = цил. 3(2), `b[20..21]` = цил. 4.
 */
export function parseJ72Frame2104(
  rawResp: string,
  opts?: LegacyParseOptions | null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(opts?.requireHeadered));
  if (!b || b.length < 26 || b[1] !== 0x04) return null;
  const d = opts?.target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  d.customSensors.roughCyl1 = _round3(_u16le(b[10], b[11]) / 32768);
  d.customSensors.roughCyl2 = _round3(_u16le(b[12], b[13]) / 32768);
  d.customSensors.roughCyl3 = _round3(_u16le(b[14], b[15]) / 32768);
  d.customSensors.roughCyl4 = _round3(_u16le(b[16], b[17]) / 32768);

  const cyl1 = _u16le(b[24], b[25]);
  const cyl2 = _u16le(b[18], b[19]);
  const cyl3 = _u16le(b[22], b[23]);
  const cyl4 = _u16le(b[20], b[21]);
  d.misfires.cyl1 = cyl1;
  d.misfires.cyl2 = cyl2;
  d.misfires.cyl3 = cyl3;
  d.misfires.cyl4 = cyl4;
  d.misfires.cylSum = cyl1 + cyl2 + cyl3 + cyl4;
  d.misfires.total = d.misfires.cylSum;

  d.timestamp = Date.now();
  return d;
}

export const VazLegacyParsers = {
  parseJanvar5Frame2101,
  parseJanvar5Frame2103,
  parseJ72Frame2104,
  parseMp70Frame2101,
  parseMp70Frame2103,
  parseMp70ReadMemoryAdcByte,
  parseMp70ReadMemoryChannel,
  validateRcoValue,
  encodeRcoByte,
  decodeRcoByte
};
