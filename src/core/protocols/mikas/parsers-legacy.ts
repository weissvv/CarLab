/**
 * Чистые парсеры телеметрии и АЦП для ЭБУ Микас 7.6 / 10.3 / 11.3 / 11.4+ и Микас 11 (VS8 / CR / MT / ET).
 */

import type { TelemetryData } from '../../types';
import { BaseProtocol } from '../base';
import type { MikasParseOptions } from './catalog';
import {
  _computeDerivedMetrics,
  _extractPayload,
  _round1,
  _round2,
  _round3,
  _s16be,
  _s16le,
  _u16be,
  _u16le
} from './codec';

export function parseMikas103Frame2101(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 38 || b[1] !== 0x01) return null;

  const isM76 = options?.variant === 'mikas76';
  const d = options?.target || BaseProtocol.createEmptyData();

  d.rpm = _u16be(b[18], b[19]);
  d.throttle = _round1(_u16be(b[20], b[21]) / 10.0);
  d.spark = _round1(_s16be(b[22], b[23]) / 10.0);
  d.injTime = _round2(_u16be(b[24], b[25]) / 100.0);

  // b[26..27]: ДАД (на Микас 7.6 / 10.3 передаётся в мм рт.ст. * 10; переводим в кПа, если > 140)
  const rawMap = _u16be(b[26], b[27]) / 10.0;
  d.mapKpa = rawMap > 140 ? _round1(rawMap * 0.133322) : _round1(rawMap);

  d.idleTarget = _u16be(b[28], b[29]);
  d.temp = _round1(b[30] - 40);
  d.intakeTemp = _round1(b[31] - 40);
  d.fuelRate = _round2(_u16be(b[32], b[33]) / 100.0);
  d.maf = _round1(_u16be(b[34], b[35]) / 10.0);
  d.speed = b[36];
  d.voltage = _round2(b[37] / 10.0);

  if (isM76) {
    if (b.length >= 39) d.iacSteps = b[38];
    if (b.length >= 43) d.o2Volt = _round3((_u16be(b[41], b[42]) * 1.25) / 256.0);
  } else {
    if (b.length >= 40) d.iacSteps = _u16be(b[38], b[39]);
    if (b.length >= 42) d.o2Volt = _round3((b[41] * 1.25) / 256.0);
    if (b.length >= 43 && b[42] <= 15) d.o2Volt2 = _round2(b[42] / 10.0);
  }

  _computeDerivedMetrics(d);

  if (d.flags) {
    const f14 = b[14] || 0;
    const f15 = b[15] || 0;
    const f16 = b[16] || 0;
    d.flags.idle = (f14 & 0x02) !== 0;
    d.flags.fullLoad = (f14 & 0x04) !== 0;
    d.flags.fuelCut = (f14 & 0x08) !== 0;
    d.flags.lambda = (f14 & 0x10) !== 0;
    d.flags.knock = (f14 & 0x80) !== 0;
    d.flags.fuelPump = (f15 & 0x01) !== 0;
    d.flags.fan1 = (f15 & 0x02) !== 0;
    d.flags.acAllowed = (f15 & 0x04) !== 0;
    d.flags.mil = (f15 & 0x08) !== 0;
    d.flags.purgeActive = (f15 & 0x40) !== 0;
    d.flags.o2Ready = (f16 & 0x01) !== 0;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Микас 7.6 / 10.3 / 11.3 / 11.4+ (кадры `61 E2` или `61 03`, Big-Endian 2-байтные каналы).
 */
export function parseMikas103FrameAdc(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 10 || (b[1] !== 0xe2 && b[1] !== 0x03)) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.adc.temp = _round3((_u16be(b[2], b[3]) * 1.25) / 256.0);
  const rawVoltWord = _u16be(b[4], b[5]);
  // На Микас 10.3 делитель 5.75/256 (~600 -> 13.5В), на 7.6/11.4 делитель 1.25/256 (~2800 -> 13.7В)
  d.adc.volt =
    rawVoltWord > 1400
      ? _round2((rawVoltWord * 1.25) / 256.0)
      : _round2((rawVoltWord * 5.75) / 256.0);
  d.adc.tps = _round3((_u16be(b[6], b[7]) * 1.25) / 256.0);
  d.adc.maf = _round3((_u16be(b[8], b[9]) * 1.25) / 256.0);
  d.adc.o2 = b.length >= 14 ? _round3((_u16be(b[12], b[13]) * 1.25) / 256.0) : 0;
  d.adc.airTemp = b.length >= 16 ? _round3((_u16be(b[14], b[15]) * 1.25) / 256.0) : null;
  d.adc.o2_2 = b.length >= 20 ? _round3((_u16be(b[18], b[19]) * 1.25) / 256.0) : null;
  d.adc.o2Resist1 = null;
  d.adc.o2Resist2 = null;
  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер кадра 21 01 (Евро-2) и 21 07 (Евро-3) -> 61 01 / 61 07 для Микас 11 / VS8 / 11CR / 11MT / 11ET (KWP2000, Little-Endian).
 */
export function parseMikas11Frame2101(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 43 || (b[1] !== 0x01 && b[1] !== 0x07)) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.rpm = Math.round(_u16le(b[2], b[3]) / 2);
  d.temp = _round1(_s16le(b[4], b[5]) / 128.0);
  d.intakeTemp = _round1(_s16le(b[6], b[7]) / 128.0);
  d.throttle = _round1(_u16le(b[8], b[9]) / 128.0);
  d.injTime = _round2(_u16le(b[10], b[11]) / 1024.0);
  d.maf = _round1(_u16le(b[12], b[13]) / 16.0);
  d.cycleAir = _round1(_u16le(b[14], b[15]) / 16.0);
  d.speed = _round1(_u16le(b[16], b[17]) / 128.0);
  d.voltage = _round2(_u16le(b[18], b[19]) / 200.0);
  d.fuelRate = _round2(_u16le(b[20], b[21]) / 256.0);
  d.fuelInst100 = _round1(_u16le(b[22], b[23]) / 16.0);
  d.lambdaCorr = _round3((_u16le(b[24], b[25]) * 2.0) / 16384.0);
  d.iacSteps = Math.round(_u16le(b[26], b[27]) / 128.0);
  d.purgeRate = _round1(_u16le(b[35], b[36]) / 16.0);
  d.idleTarget = Math.round(_u16le(b[37], b[38]) / 2.0);
  d.spark = _round1(_s16le(b[39], b[40]) / 16.0);

  const loadWord41 = _u16le(b[41], b[42]);
  if (b.length >= 46) {
    d.o2Volt = _round3(_s16le(b[44], b[45]) / 1024.0);
  }
  if (b.length >= 48) {
    d.multAdapt = _round3(1.0 + _s16le(b[46], b[47]) / 8192.0);
  }
  if (b.length >= 50) {
    d.addAdapt = _round3(_s16le(b[48], b[49]) / 8192.0);
  }
  if (b.length >= 62) {
    d.ecuChecksum = _u16be(b[60], b[61]);
  }
  if (b.length >= 63) {
    d.dtcCount = b[62] || 0;
  }

  _computeDerivedMetrics(d);

  if (d.flags) {
    d.flags.fuelPump = (b[30] & 0x01) !== 0;
    d.flags.fan1 = (b[31] & 0x01) !== 0;
    d.flags.mil = (b[32] & 0x01) !== 0;
    d.flags.acAllowed = (b[33] & 0x01) !== 0;
    d.flags.purgeActive = (b[34] & 0x01) !== 0;
    d.flags.idle = d.rpm > 0 && loadWord41 === 0;
    if (b.length >= 44) {
      d.flags.fullLoad = (b[43] & 0x01) !== 0;
    }
    if (b.length >= 53) {
      d.flags.lambda = (b[52] & 0x01) !== 0;
    }
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Микас 11 / VS8 / 11CR / 11MT / 11ET (`21 03` -> `61 03`, Little-Endian).
 */
export function parseMikas11Frame2103(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 14 || b[1] !== 0x03) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.adc.volt = _round2(_u16le(b[2], b[3]) / 256.0);
  d.adc.temp = _round3((_u16le(b[4], b[5]) * 5.0) / 1024.0);
  d.adc.tps = _round3((_u16le(b[6], b[7]) * 5.0) / 1024.0);
  d.adc.maf = _round3((_u16le(b[8], b[9]) * 5.0) / 1024.0);
  d.adc.airTemp = _round3((_u16le(b[10], b[11]) * 5.0) / 1024.0);
  d.adc.o2 = _round3(_u16le(b[12], b[13]) / 1024.0);
  if (b.length >= 16) {
    d.knockVolt = _round3((_u16le(b[14], b[15]) * 5.0) / 1024.0);
  }
  d.adc.o2Resist1 = b.length >= 18 ? _u16le(b[16], b[17]) * 4 : null;
  d.adc.o2Resist2 = b.length >= 22 ? _u16le(b[20], b[21]) * 4 : null;
  d.adc.o2_2 = b.length >= 24 ? _round3(_u16le(b[22], b[23]) / 1024.0) : null;
  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер основного кадра `21 07` (или `21 01`) -> `61 07` / `61 01` для Микас 12 и Микас 12.48 (Little-Endian).
 * Учитывает сдвиг флагов после байта 32 на Микас 12.48 (`variant: 'mikas12_48'`, -2 байта).
 */
