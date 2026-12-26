/**
 * VazLegacyKlineProtocol — поддержка ранних KWP2000 ЭБУ ВАЗ (Fast Init через ELM327):
 *  - Январь 5.1 / 5.1.x (R83 / Евро-2)
 *  - Итэлма VS5.1 (R83 / Евро-2)
 *  - Bosch M1.5.4 (R83 / Евро-2)
 *  - Январь 7.2 (Евро-2 / R83, АЦП, ИМ и регуляторы ХХ / РХХ)
 *  - Bosch MP7.0 (Евро-2 / Евро-3, нестандартный адрес шины RADR=0x11, TADR=0xF1, TP=3E)
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { lookupDtc as lookupCatalogDtc } from '../dtc-catalog';
import { logElmCloneWarningIfNeeded } from '../elm-bus-tracker';
import {
  type ElmConnectionOptions,
  getActiveElmOptions,
  getSpacesAtCommand,
  normalizeElmOptions,
  resolveElmPollingTiming
} from '../elm-options';
import type {
  CustomPidDef,
  DtcCode,
  EcuFlagKey,
  EcuInfo,
  ElmTransportLike,
  Recorder2105Data,
  TelemetryData,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import {
  isBusInitErrorResponse,
  isLegacyElmV13,
  probeKlineBusActivity,
  sendFinalAtReset,
  tryNonstandardKwpFallback
} from './kline-helpers';
import {
  hasStoppedToken,
  isDesyncResponseForRequest,
  looksLikeKwpHeaderedFrame,
  parseKwpFrame,
  sendWithBusyRetry,
  stripDataErrorTail
} from './kwp-frame';
import type { M73ResetResult, M73SetpointOptions } from './m73';
import {
  type FirmwareIdentification,
  identifyEcuFirmware,
  VAZ_ECU_FAMILIES,
  type VazEcuFamily
} from './vaz-firmware-registry';
import { readKlineRecorder2105 } from './vaz-recorder';

export type LegacyVazFamilyId = 'vaz_j5' | 'vaz_vs51' | 'vaz_m154' | 'vaz_j72' | 'vaz_mp70';
export type LegacyVazVariant = 'auto' | 'r83' | 'e2' | 'e3';

export interface LegacyVazBusConfig {
  radr: string;
  tadr: string;
  tpCmd: string;
  initHeader: string;
  iiaCmd: string;
}

export interface LegacyParseOptions {
  variant?: LegacyVazVariant;
  target?: TelemetryData | null;
  requireHeadered?: boolean;
}

interface LegacyActuatorCommand {
  id: string;
  name: string;
  durationMs: number;
  startCmd: string;
  stopCmd: string;
  releaseCmd?: string;
}

export const LEGACY_VAZ_FAMILY_IDS: ReadonlySet<string> = new Set<LegacyVazFamilyId>([
  'vaz_j5',
  'vaz_vs51',
  'vaz_m154',
  'vaz_j72',
  'vaz_mp70'
]);

export function isLegacyVazFamily(familyId?: string | null): familyId is LegacyVazFamilyId {
  return Boolean(familyId && LEGACY_VAZ_FAMILY_IDS.has(familyId));
}

export function getLegacyVazBusConfig(familyId?: string | null): LegacyVazBusConfig {
  if (familyId === 'vaz_mp70') {
    return {
      radr: '11',
      tadr: 'F1',
      tpCmd: '3E',
      initHeader: 'AT SH 81 11 F1',
      iiaCmd: 'AT IIA 11'
    };
  }
  return {
    radr: '10',
    tadr: 'F1',
    tpCmd: '3E01',
    initHeader: 'AT SH 81 10 F1',
    iiaCmd: 'AT IIA 10'
  };
}

function _round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function _round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function _round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function _s8(b: number): number {
  return b > 127 ? b - 256 : b;
}
function _u16le(lo: number, hi: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}
function _u16be(hi: number, lo: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}

function _isAtOk(resp: string | null | undefined): boolean {
  const clean = String(resp || '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  return clean.includes('OK') && !/ERROR|\?/.test(clean);
}

function _stripLeadingPending78(hex: string, reqSidHex: string): string {
  if (!hex) return '';
  const sid = reqSidHex.slice(0, 2).toUpperCase();
  return hex.replace(new RegExp(`^(?:7F${sid}78)+`), '');
}

function _cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/SEARCHING\.*/gi, '')
    .replace(
      /(?:ELM327[^\r\n]*|BUS\s*INIT\s*:?[^\r\n]*|UNABLE\s*TO\s*CONNECT|BUFFER\s*FULL|LV\s*RESET|NO\s*DATA|BUS\s*ERROR|BUS\s*BUSY|CAN\s*ERROR|FB\s*ERROR|DATA\s*ERROR|STOPPED|\bERROR\b|\bOK\b|\?|>)/gi,
      ''
    )
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase();
}

function _hexToBytes(hex: string | null | undefined): Uint8Array {
  const clean = _cleanHex(hex);
  const len = clean.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function _bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let s = '';
  for (let i = start; i < Math.min(bytes.length, end); i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b);
  }
  return s.trim();
}

function _formatDtc2Bytes(b1: number, b2: number): string {
  const prefix = ['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = (b1 & 0x0f).toString(16);
  const d3 = ((b2 >> 4) & 0x0f).toString(16);
  const d4 = (b2 & 0x0f).toString(16);
  return `${prefix}${d1}${d2}${d3}${d4}`.toUpperCase();
}

function _extractPayload(
  rawResp: string | null | undefined,
  positiveSidByte: number,
  requireHeadered = false
): Uint8Array | null {
  const minLen = positiveSidByte === 0x54 ? 1 : 2;
  if (requireHeadered) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < minLen) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    return parsed.payloadBytes;
  }

  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < minLen) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    return parsed.payloadBytes;
  }

  let clean = _cleanHex(stripped);
  if (positiveSidByte >= 0x40) {
    const reqSidHex = (positiveSidByte - 0x40).toString(16).toUpperCase().padStart(2, '0');
    clean = _stripLeadingPending78(clean, reqSidHex);
  }
  if (!clean || clean.length < minLen * 2 || clean.startsWith('7F')) return null;
  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      return _hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

function _hasPositiveSid(
  rawResp: string | null | undefined,
  reqSidHex: string,
  positiveSidHex: string,
  requireHeadered = false
): boolean {
  const posSidByte = Number.parseInt(positiveSidHex, 16);
  if (requireHeadered) {
    const parsed = parseKwpFrame(rawResp);
    return parsed.ok && parsed.payloadBytes.length >= 1 && parsed.payloadBytes[0] === posSidByte;
  }
  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    return parsed.ok && parsed.payloadBytes.length >= 1 && parsed.payloadBytes[0] === posSidByte;
  }
  if (looksLikeKwpHeaderedFrame(stripped)) {
    const parsed = parseKwpFrame(stripped);
    if (parsed.ok && parsed.payloadBytes.length >= 1) {
      return parsed.payloadBytes[0] === posSidByte;
    }
  }
  const clean = _stripLeadingPending78(_cleanHex(stripped), reqSidHex);
  if (!clean || clean.length < 2 || clean.startsWith('7F')) return false;
  const target = positiveSidHex.toUpperCase().padStart(2, '0');
  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === target[0] && clean[pos + 1] === target[1]) {
      return true;
    }
  }
  return false;
}

function _checkNegativeResponse(
  rawResp: string | null | undefined,
  reqSidHex: string
): string | null {
  const clean = _cleanHex(stripDataErrorTail(rawResp).text);
  const prefix = `7F${reqSidHex.toUpperCase()}`;
  const idx = clean.indexOf(prefix);
  if (idx < 0 || idx + 6 > clean.length) return null;
  const nrc = clean.slice(idx + 4, idx + 6);
  if (nrc === '78') return null; // ResponsePending
  return nrc;
}

function _computeDerivedEngineMetrics(d: TelemetryData): void {
  if (d.rpm > 100 && d.maf > 0) {
    if (!d.cycleAir) {
      d.cycleAir = _round1((d.maf * 8333.33) / d.rpm);
    }
    d.enginePower = _round2(d.maf / 3.49);
    d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
    d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
  } else {
    d.enginePower = 0;
    d.engineTorque = 0;
    d.dutyCycle = 0;
  }
}

/**
 * Парсер кадра 21 01 -> 61 01 для Январь-5.1 / Bosch M1.5.4 / Итэлма VS5.1 / Январь 7.2 (R83 и Евро-2).
 * Формат кадра KWP2000 (ISO 14230):
 *  - R83 (без ДК): 34 байта (`61 01` + 32 байта), b[11] = коррекция CO `s8 / 256`, injTime с байта 22.
 *  - E2 (с ДК): >=36 байт, b[11] = заданный AFR `(b[11]+128)*14.7/256`, b[22] = U_DK1, b[23] = флаги ДК1, injTime с байта 24.
 */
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
  d.iacSteps = b[15];
  // b[16] — желаемое положение РХХ (шаги)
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

  _computeDerivedEngineMetrics(d);

  if (d.flags) {
    const f1 = b[4] || 0;
    const f2 = b[5] || 0;
    const o2Flags = !isR83 ? b[23] || 0 : 0;
    d.flags.idle = (f1 & 0x02) !== 0;
    d.flags.fullLoad = (f1 & 0x04) !== 0;
    d.flags.fuelCut = (f1 & 0x08) !== 0;
    d.flags.lambda = (f1 & 0x10) !== 0 || (!isR83 && (o2Flags & 0x02) !== 0);
    d.flags.knock = (f1 & 0x20) !== 0;
    d.flags.purgeActive = (f1 & 0x40) !== 0;
    d.flags.baseAdapt = (f1 & 0x80) !== 0;
    d.flags.fuelPump = (f2 & 0x01) !== 0;
    d.flags.fan1 = (f2 & 0x02) !== 0;
    d.flags.fan2 = (f2 & 0x04) !== 0;
    d.flags.mil = (f2 & 0x08) !== 0;
    d.flags.acAllowed = (f2 & 0x10) !== 0;
    d.flags.o2Ready = !isR83 && (o2Flags & 0x01) !== 0;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер кадра АЦП 21 03 -> 61 03 для Январь-5.1 / Bosch M1.5.4 / Итэлма VS5.1 / Январь 7.2.
 * Калибровка каналов: b[2..4, 6..7] = raw * 5.0 / 256.0, b[5] (бортсеть) = raw / 11.0.
 */
export function parseJanvar5Frame2103(
  rawResp: string,
  options: LegacyParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 8 || b[1] !== 0x03) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.knockVolt = _round3((b[2] * 5.0) / 256);
  d.adc.temp = _round3((b[3] * 5.0) / 256);
  d.adc.maf = _round3((b[4] * 5.0) / 256);
  d.adc.volt = _round3(b[5] / 11.0);
  d.adc.o2 = _round3((b[6] * 5.0) / 256);
  d.adc.tps = _round3((b[7] * 5.0) / 256);
  d.adc.airTemp = null;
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

  if (isE3 && b.length >= 43 && (b[41] > 0 || b[42] > 0)) {
    d.maf = _round1(b[41] * 25.6 + b[42] * 0.1);
  } else {
    d.maf = _round1(b[25] * 0.25);
  }
  d.airTargetIdle = _round1(b[26] * 0.25);
  d.o2Volt = _round3(b[27] * 0.00443);
  d.purgeRate = _round1((b[31] * 100.0) / 256.0);

  if (b.length >= 36) {
    d.o2Volt2 = _round3(b[35] * 0.00443);
  }
  if (b.length >= 37) {
    d.knockVolt = _round3(b[36] * 0.0039);
  }
  if (isE3 && b.length >= 41) {
    d.multAdapt = _round3(b[28] / 128.0 + b[38] / 32768.0);
  }
  if (b.length >= 46) {
    d.intakeTemp = _round1(b[45] * 0.75 - 48.0);
  }
  if (b.length >= 47) {
    d.tempAtStart = _round1(b[46] * 0.75 - 48.0);
  }
  if (b.length >= 50) {
    d.lambdaCorr = _round3(b[49] / 128.0);
  }
  if (b.length >= 67) {
    d.altitudeFactor = _round3(b[66] / 64.0);
  }

  // Оценка часового расхода топлива по MAF (стехиометрия 14.7, плотность бензина 0.745 кг/л)
  d.fuelRate = d.maf > 0 ? _round2(d.maf / (14.7 * 0.745)) : 0;
  d.cycleAir = d.rpm > 100 && d.maf > 0 ? _round1((d.maf * 8333.33) / d.rpm) : 0;
  _computeDerivedEngineMetrics(d);

  if (d.flags) {
    const f32 = b[32] || 0;
    const f33 = b[33] || 0;
    d.flags.idle = (f32 & 0x02) !== 0;
    d.flags.fullLoad = (f32 & 0x04) !== 0;
    d.flags.fuelCut = (f32 & 0x08) !== 0;
    d.flags.o2Ready = (f32 & 0x20) !== 0;
    d.flags.lambda = (f32 & 0x40) !== 0;
    d.flags.fuelPump = (f33 & 0x01) !== 0;
    d.flags.fan1 = (f33 & 0x02) !== 0;
    d.flags.fan2 = (f33 & 0x04) !== 0;
    d.flags.mil = (f33 & 0x08) !== 0;
    d.flags.acAllowed = (f33 & 0x10) !== 0;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Bosch MP7.0:
 *  - поддерживает стандартный KWP-кадр `61 03` (если прошивка/адаптер отвечает на `21 03`),
 *  - а также сборку из нативных ответов ReadMemoryByAddress `23 40 00 xx 01` -> `63 <val>`.
 */
export function parseMp70Frame2103(
  rawResp: string,
  options: LegacyParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 7 || b[1] !== 0x03) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.adc.maf = _round3((b[2] * 5.0) / 256);
  d.adc.temp = _round3((b[3] * 5.0) / 256);
  d.adc.tps = _round3((b[4] * 5.0) / 256);
  d.adc.volt = _round2(b[5] * 0.0943);
  d.adc.o2 = _round3((b[6] * 5.0) / 256);
  d.adc.o2_2 = b.length >= 8 ? _round3((b[7] * 5.0) / 256) : null;
  d.adc.airTemp = null;
  d.adc.o2Resist1 = null;
  d.adc.o2Resist2 = null;
  d.adc.roughRoad = b.length >= 9 ? _round3((b[8] * 5.0) / 256) : null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

export const RCO_MIN = -0.5;
export const RCO_MAX = 0.5;
export const RCO_STEP = 0.004;

export interface RcoValidationResult {
  valid: boolean;
  value?: number;
  error?: string;
}

/** Проверяет допустимость коэффициента коррекции СО (RCO) в диапазоне −0.5..+0.5. */
export function validateRcoValue(value: number): RcoValidationResult {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { valid: false, error: 'Некорректное значение коэффициента коррекции СО (RCO)' };
  }
  if (value < RCO_MIN - 1e-9 || value > RCO_MAX + 1e-9) {
    return {
      valid: false,
      error: `Коэффициент коррекции СО (${value.toFixed(3)}) вне допустимого диапазона ${RCO_MIN}..+${RCO_MAX}`
    };
  }
  return { valid: true, value: _round3(Math.max(RCO_MIN, Math.min(RCO_MAX, value))) };
}

/** Кодирует RCO (−0.5..+0.5) в знаковый байт KWP2000 (two's complement 0x00..0xFF). */
export function encodeRcoByte(value: number, familyId?: string | null): number {
  const check = validateRcoValue(value);
  if (!check.valid) {
    throw new Error(check.error || 'Значение RCO вне диапазона');
  }
  const scale = familyId === 'vaz_j72' ? 256 : 255;
  const signed = Math.max(-128, Math.min(127, Math.round(value * scale)));
  return signed & 0xff;
}

/** Декодирует знаковый байт RCO из ответа ЭБУ в коэффициент −0.5..+0.5. */
export function decodeRcoByte(rawByte: number, familyId?: string | null): number {
  const scale = familyId === 'vaz_j72' ? 256 : 255;
  return _round3(_s8(rawByte & 0xff) / scale);
}

export interface Mp70RamChannelDef {
  key: 'maf' | 'airTemp' | 'temp' | 'tps' | 'volt' | 'o2' | 'o2_2' | 'roughRoad' | 'knock';
  cmd: string;
  label: string;
  scale: 'volt' | 'adc5v';
  e3Only?: boolean;
  customSensorKey?: string;
}

/** Каналы ReadMemoryByAddress Bosch MP7.0 (сервис `23`, адреса `40000001..40000D01`). */
export const MP70_RAM_CHANNELS: readonly Mp70RamChannelDef[] = Object.freeze([
  { key: 'maf', cmd: '2340000001', label: 'АЦП ДМРВ', scale: 'adc5v' },
  {
    key: 'airTemp',
    cmd: '2340000101',
    label: 'АЦП доп. канала RAM 01',
    scale: 'adc5v',
    customSensorKey: 'mp70Ram01'
  },
  { key: 'temp', cmd: '2340000201', label: 'АЦП ДТОЖ', scale: 'adc5v' },
  { key: 'tps', cmd: '2340000301', label: 'АЦП ДПДЗ', scale: 'adc5v' },
  { key: 'volt', cmd: '2340000401', label: 'АЦП бортсети', scale: 'volt' },
  { key: 'o2', cmd: '2340000501', label: 'АЦП ДК1', scale: 'adc5v' },
  { key: 'o2_2', cmd: '2340000601', label: 'АЦП ДК2', scale: 'adc5v', e3Only: true },
  { key: 'roughRoad', cmd: '2340000701', label: 'АЦП ДНД', scale: 'adc5v', e3Only: true },
  {
    key: 'knock',
    cmd: '2340000D01',
    label: 'АЦП канала детонации (RAM 0D)',
    scale: 'adc5v',
    customSensorKey: 'mp70Ram0D'
  }
]);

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
 * Парсер кадра пропусков воспламенения Январь 7.2 / Bosch M7.9.7 `21 04` -> `61 04 ...`
 * (Little-Endian):
 *  - `b[10..17]` — неравномерность вращения по цилиндрам 1–4 (`u16LE / 32768`) -> `customSensors.roughCyl1..4`
 *  - `b[18..25]` — счётчики пропусков воспламенения по цилиндрам 1–4 (`u16LE`) -> `misfires.cyl1..4`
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

  const cyl1 = _u16le(b[18], b[19]);
  const cyl2 = _u16le(b[20], b[21]);
  const cyl3 = _u16le(b[22], b[23]);
  const cyl4 = _u16le(b[24], b[25]);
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

/** Таблица ИМ для Январь-5.1 / VS5.1 / Bosch M1.5.4 / Январь 7.2 (KWP2000 IOControl 30 <ID> 06 01/00) */
const J5_ACTUATOR_MAP: Readonly<Record<string, LegacyActuatorCommand>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '30090601',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Вентилятор охлаждения',
    durationMs: 4000,
    startCmd: '300A0601',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Муфта кондиционера',
    durationMs: 3500,
    startCmd: '300B0601',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C0601',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '30010601',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '30020601',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '30030601',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '30040601',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  coil1_test: {
    id: '05',
    name: 'Катушка зажигания 1–4',
    durationMs: 2500,
    startCmd: '30050601',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  coil2_test: {
    id: '06',
    name: 'Катушка зажигания 2–3',
    durationMs: 2500,
    startCmd: '30060601',
    stopCmd: '30060600',
    releaseCmd: '300600'
  }
});

/** Таблица ИМ для Bosch MP7.0 (сервис Start/StopRoutineByLocalIdentifier 31 10 / 32 10) */
const MP70_ACTUATOR_MAP: Readonly<Record<string, LegacyActuatorCommand>> = Object.freeze({
  pump_on: {
    id: '03',
    name: 'Реле бензонасоса (MP7.0)',
    durationMs: 3000,
    startCmd: '311003FFFF',
    stopCmd: '321003FFFF'
  },
  fan1_on: {
    id: '46',
    name: 'Вентилятор 1 (MP7.0)',
    durationMs: 4000,
    startCmd: '311046FFFF',
    stopCmd: '321046FFFF'
  },
  fan2_on: {
    id: '06',
    name: 'Вентилятор 2 (MP7.0)',
    durationMs: 4000,
    startCmd: '311006FFFF',
    stopCmd: '321006FFFF'
  },
  ac_on: {
    id: '23',
    name: 'Муфта кондиционера (MP7.0)',
    durationMs: 3500,
    startCmd: '311023FFFF',
    stopCmd: '321023FFFF'
  },
  inj1_test: {
    id: '17',
    name: 'Форсунка 1 (цил. 1)',
    durationMs: 2500,
    startCmd: '3110178010',
    stopCmd: '3210178010'
  },
  inj2_test: {
    id: '35',
    name: 'Форсунка 2 (цил. 3)',
    durationMs: 2500,
    startCmd: '3110358010',
    stopCmd: '3210358010'
  },
  inj3_test: {
    id: '16',
    name: 'Форсунка 3 (цил. 4)',
    durationMs: 2500,
    startCmd: '3110168010',
    stopCmd: '3210168010'
  },
  inj4_test: {
    id: '34',
    name: 'Форсунка 4 (цил. 2)',
    durationMs: 2500,
    startCmd: '3110348010',
    stopCmd: '3210348010'
  },
  coil1_test: {
    id: '01',
    name: 'Катушка зажигания 1–4',
    durationMs: 2500,
    startCmd: '3110011005',
    stopCmd: '3210011005'
  },
  coil2_test: {
    id: '21',
    name: 'Катушка зажигания 2–3',
    durationMs: 2500,
    startCmd: '3110211005',
    stopCmd: '3210211005'
  }
});

/** Каналы ReadMemoryByAddress Bosch MP7.0 для АЦП (23 40 00 xx 01) */
const MP70_ADC_MEM_CMDS: readonly Mp70RamChannelDef[] = MP70_RAM_CHANNELS;

/** Неравномерность вращения по цилиндрам 1–4 для Январь 7.2 (кадр `21 04`). */
export const VAZ_LEGACY_J72_2104_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'roughCyl1',
    title: 'Неравномерность вращения Ц1',
    shortTitle: 'Неравн. Ц1',
    cmd: '2104',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl2',
    title: 'Неравномерность вращения Ц2',
    shortTitle: 'Неравн. Ц2',
    cmd: '2104',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl3',
    title: 'Неравномерность вращения Ц3',
    shortTitle: 'Неравн. Ц3',
    cmd: '2104',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl4',
    title: 'Неравномерность вращения Ц4',
    shortTitle: 'Неравн. Ц4',
    cmd: '2104',
    unit: 'рад/с²',
    decimals: 3
  }
]);

/** Коррекция СО (RCO) из кадра `21 01` для Январь 5.1 / VS5.1 / Bosch M1.5.4 (R83). */
export const VAZ_LEGACY_R83_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'coCorrection',
    title: 'Коррекция СО',
    shortTitle: 'Корр. СО',
    cmd: '2101',
    unit: 'коэфф.',
    decimals: 3
  }
]);

/** Дополнительные каналы АЦП RAM (сервис `23`) для Bosch MP7.0. */
export const VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'mp70Ram01',
    title: 'Доп. канал АЦП RAM 01',
    shortTitle: 'АЦП RAM 01',
    cmd: '2340000101',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'mp70Ram0D',
    title: 'Канал детонации RAM 0D',
    shortTitle: 'Детонация 0D',
    cmd: '2340000D01',
    unit: 'В',
    decimals: 3
  }
]);

const VAZ_J72_EXTRA_FLAGS: readonly EcuFlagKey[] = Object.freeze([
  'o2Ready',
  'purgeActive',
  'baseAdapt'
]);

const VAZ_J5_EXTRA_FLAGS: readonly EcuFlagKey[] = Object.freeze([
  'ac',
  'o2Ready',
  'purgeActive',
  'baseAdapt'
]);

const VAZ_MP70_EXTRA_SENSORS: readonly string[] = Object.freeze([
  'o2Volt2',
  'knockVolt',
  'purgeRate',
  'multAdapt',
  'idleAdapt',
  'airTargetIdle',
  'altitudeFactor',
  'tempAtStart'
]);

const VAZ_MP70_EXTRA_FLAGS: readonly EcuFlagKey[] = Object.freeze(['ac', 'o2Ready']);

export function getLegacyVazExtraSensorIds(
  familyId: LegacyVazFamilyId,
  opts?: { variant?: LegacyVazVariant; supports2104?: boolean | null } | null
): readonly string[] {
  if (familyId === 'vaz_j72') {
    const ids: string[] = [];
    if (opts?.supports2104 !== false) {
      ids.push('misfires');
    }
    ids.push('targetLambda');
    return ids;
  }
  if (familyId === 'vaz_mp70') {
    return VAZ_MP70_EXTRA_SENSORS;
  }
  if (familyId === 'vaz_j5' || familyId === 'vaz_vs51' || familyId === 'vaz_m154') {
    return opts?.variant === 'r83' ? [] : ['targetLambda'];
  }
  return [];
}

export function getLegacyVazExtraFlagKeys(familyId: LegacyVazFamilyId): readonly EcuFlagKey[] {
  if (familyId === 'vaz_j72') return VAZ_J72_EXTRA_FLAGS;
  if (familyId === 'vaz_mp70') return VAZ_MP70_EXTRA_FLAGS;
  if (familyId === 'vaz_j5' || familyId === 'vaz_vs51' || familyId === 'vaz_m154') {
    return VAZ_J5_EXTRA_FLAGS;
  }
  return [];
}

export function getLegacyVazBuiltInCustomPids(
  familyId: LegacyVazFamilyId,
  opts?: {
    variant?: LegacyVazVariant;
    supports2104?: boolean | null;
    mp70UseReadMemoryAdc?: boolean;
    mp70UnsupportedRamCmds?: ReadonlySet<string> | null;
  } | null
): CustomPidDef[] {
  if (familyId === 'vaz_j72') {
    return opts?.supports2104 === false ? [] : [...VAZ_LEGACY_J72_2104_CUSTOM_PIDS];
  }
  if (familyId === 'vaz_j5' || familyId === 'vaz_vs51' || familyId === 'vaz_m154') {
    return opts?.variant === 'e2' ? [] : [...VAZ_LEGACY_R83_CUSTOM_PIDS];
  }
  if (familyId === 'vaz_mp70') {
    if (opts?.mp70UseReadMemoryAdc === false) return [];
    const unsupported = opts?.mp70UnsupportedRamCmds;
    return VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS.filter((p) => !p.cmd || !unsupported?.has(p.cmd));
  }
  return [];
}

export interface VazLegacyProtocolOptions {
  id?: string;
  name?: string;
  ecuFamily?: LegacyVazFamilyId;
  variant?: LegacyVazVariant;
  firmwareId?: string;
  hardwareId?: string;
  detectedMatch?: FirmwareIdentification | null;
  customPids?: CustomPidDef[];
  elmOptions?: Partial<ElmConnectionOptions> | null;
}

export class VazLegacyKlineProtocol extends BaseProtocol {
  static Parsers = VazLegacyParsers;
  static getBusConfig = getLegacyVazBusConfig;

  familyId: LegacyVazFamilyId;
  variant: LegacyVazVariant;
  busConfig: LegacyVazBusConfig;
  detectedFamily: VazEcuFamily;
  detectedMatch: FirmwareIdentification | null = null;
  detectedFirmware = '';
  detectedHardwareId = '';
  _abortActuatorTest = false;
  _lastFrame2101At = 0;
  _headersFallbackActive = false;
  _desyncResponseCount = 0;
  _mp70UseReadMemoryAdc = true;
  _mp70UnsupportedRamCmds = new Set<string>();
  _regulatorBusActive = false;
  latestRecorder: Recorder2105Data | null = null;
  private _pollTick = 0;
  private _adcTick = 0;
  private _supports2104: boolean | null = null;
  private _userCustomPids: CustomPidDef[];
  private _elmOptionsOverride: Partial<ElmConnectionOptions> | null;

  constructor(
    elm: ElmTransportLike,
    options: (VazLegacyProtocolOptions & Partial<VehicleProfile>) | null = null
  ) {
    const fam: LegacyVazFamilyId = isLegacyVazFamily(options?.ecuFamily)
      ? options.ecuFamily
      : 'vaz_j5';
    const famInfo = VAZ_ECU_FAMILIES[fam] || VAZ_ECU_FAMILIES.vaz_j5;
    super(elm, {
      id: options?.id || fam,
      name: options?.name || famInfo.name
    });
    this.familyId = fam;
    this.variant = options?.variant || 'auto';
    this.busConfig = getLegacyVazBusConfig(fam);
    this.detectedFamily = famInfo;
    this.detectedFirmware = options?.firmwareId || '';
    this.detectedHardwareId = options?.hardwareId || '';
    this.detectedMatch = options?.detectedMatch || null;
    this._userCustomPids = Array.isArray(options?.customPids) ? [...options.customPids] : [];
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this._syncVariantFromMatch();
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: fam === 'vaz_j72',
      obd2: true,
      vazBodyScan: true
    });
  }

  private _syncVariantFromMatch(): void {
    if (this.variant !== 'auto') return;
    const euro = this.detectedMatch?.euroClass;
    if (euro === 'R83') this.variant = 'r83';
    else if (euro === 'E2') this.variant = 'e2';
    else if (euro === 'E3') this.variant = 'e3';
  }

  private _getElmOptions(): ElmConnectionOptions {
    const active = getActiveElmOptions();
    if (!this._elmOptionsOverride) return active;
    return normalizeElmOptions({ ...active, ...this._elmOptionsOverride });
  }

  private _getKlineTimingCmds(): { atCmd: string; stCmd: string; customTiming: boolean } {
    return resolveElmPollingTiming(this._getElmOptions(), {
      atCmd: 'AT AT 2',
      stCmd: 'AT ST 19',
      fixedAutoStCmd: 'AT ST 32'
    });
  }

  private _headerForCmd(cmdHex: string): string {
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmt = (0x80 | byteLen).toString(16).toUpperCase();
    return `AT SH ${fmt} ${this.busConfig.radr} ${this.busConfig.tadr}`;
  }

  private _isInitOk(resp: string | null | undefined): boolean {
    const clean = String(resp || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!clean) return false;
    if (/ERROR|NODATA|UNABLE|\?|STOPPED|BUSBUSY|FBERROR/.test(clean)) return false;
    return (
      clean.includes('OK') ||
      clean.includes('C1') ||
      clean.includes(`81${this.busConfig.radr}${this.busConfig.tadr}`)
    );
  }

  private async _trackDesyncAndMaybeEnableHeaders(
    rawResp: string,
    reqSidHex: string
  ): Promise<boolean> {
    if (this._headersFallbackActive) return false;
    if (!isDesyncResponseForRequest(rawResp, reqSidHex)) {
      const sidByte = Number.parseInt(reqSidHex.slice(0, 2), 16);
      const expectedHex = ((sidByte + 0x40) & 0xff).toString(16).toUpperCase().padStart(2, '0');
      const cleaned = _cleanHex(stripDataErrorTail(rawResp).text);
      if (cleaned.startsWith(expectedHex)) {
        this._desyncResponseCount = 0;
      }
      return false;
    }

    this._desyncResponseCount += 1;
    if (this._desyncResponseCount < 2) return false;

    this._headersFallbackActive = true;
    this._desyncResponseCount = 0;
    if (this.elm?.isConnected) {
      await this.elm.send('AT H1', 500).catch(() => {});
    }
    this.elm.log(
      'warn',
      `KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа подряд на SID ${reqSidHex} (${this.detectedFamily.name}) — включён AT H1`
    );
    return true;
  }

  private _extractResponseForParser(raw: string): string | null {
    if (this._headersFallbackActive) {
      const parsedHdr = parseKwpFrame(raw);
      return parsedHdr.ok ? parsedHdr.payloadHex : null;
    }
    const { text: stripped, hadDataError } = stripDataErrorTail(raw);
    if (hadDataError && looksLikeKwpHeaderedFrame(raw)) {
      const parsedHdr = parseKwpFrame(raw);
      return parsedHdr.ok ? parsedHdr.payloadHex : null;
    }
    return stripped;
  }

  /**
   * Инициализация KWP2000 Fast Init для раннего ВАЗ (AT IIA 10 для Я5.1/M1.5.4/VS5.1/Я7.2, AT IIA 11 для Bosch MP7.0).
   */
  async initEcu(options?: {
    skipAtReset?: boolean;
    skipFastInit?: boolean;
    initialHeadersFallback?: boolean;
  }): Promise<boolean> {
    this.isInitialized = false;
    this._headersFallbackActive = Boolean(options?.initialHeadersFallback);
    this._desyncResponseCount = 0;
    this._mp70UseReadMemoryAdc = true;
    this._mp70UnsupportedRamCmds.clear();
    this._regulatorBusActive = false;
    this._pollTick = 0;
    this._adcTick = 0;
    this._supports2104 = null;
    this.latestData = BaseProtocol.createEmptyData();

    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);

    if (!options?.skipFastInit) {
      if (!options?.skipAtReset) {
        await this.elm.send('AT Z', 1500).catch(() => {});
        await this.delay(100);
      }
      for (const cmd of [
        'AT E0',
        'AT L0',
        spacesCmd,
        'AT H0',
        'AT AL',
        'AT AT 0',
        'AT ST 40',
        'AT SP 5',
        this.busConfig.iiaCmd,
        this.busConfig.initHeader
      ]) {
        await this.elm.send(cmd, 500).catch(() => '');
      }
      logElmCloneWarningIfNeeded(this.elm);

      let initResp = '';
      let busInitErrors = 0;
      const legacyV13 = !elmOpts.bypassKlineInit && isLegacyElmV13(this.elm);

      if (elmOpts.bypassKlineInit) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const bi = await this.elm.send('AT BI', 1200).catch(() => '');
          if (hasStoppedToken(bi)) {
            await this.delay(200);
            continue;
          }
          initResp = await this.elm.send('81', 2200).catch(() => '');
          if (hasStoppedToken(initResp)) {
            await this.delay(200);
            continue;
          }
          if (isBusInitErrorResponse(initResp)) busInitErrors++;
          if (this._isInitOk(initResp)) break;
          if (attempt < 2) await this.delay(200);
        }
      } else if (legacyV13) {
        this.elm.log(
          'info',
          `ELM327 v1.3 и ниже: пропуск AT FI (RADR=0x${this.busConfig.radr}), отправка 81...`
        );
        for (let attempt = 0; attempt < 3; attempt++) {
          initResp = await this.elm.send('81', 2200).catch(() => '');
          if (hasStoppedToken(initResp)) {
            await this.delay(200);
            continue;
          }
          if (isBusInitErrorResponse(initResp)) busInitErrors++;
          if (this._isInitOk(initResp)) break;
          if (attempt < 2) await this.delay(200);
        }
      } else {
        for (let attempt = 0; attempt < 3; attempt++) {
          initResp = await this.elm.send('AT FI', 2200).catch(() => '');
          if (hasStoppedToken(initResp)) {
            await this.delay(200);
            continue;
          }
          if (isBusInitErrorResponse(initResp)) busInitErrors++;
          if (this._isInitOk(initResp)) break;
          if (attempt < 2) await this.delay(200);
        }
      }

      if (!this._isInitOk(initResp)) {
        const fallbackKwp = await tryNonstandardKwpFallback(this.elm, this.busConfig.radr);
        if (fallbackKwp.ok) {
          if (fallbackKwp.nonstandardKwp) {
            this._headersFallbackActive = true;
          }
          if (fallbackKwp.firmware) {
            this.detectedFirmware = fallbackKwp.firmware;
          }
        } else {
          let diagHint = '';
          if (busInitErrors >= 3) {
            const probe = await probeKlineBusActivity(this.elm);
            diagHint = `. ${probe.hint}`;
          }
          throw new Error(
            `ЭБУ ${this.detectedFamily.name} не ответил по K-Line (RADR=${this.busConfig.radr}, AT FI)${diagHint}`
          );
        }
      }

      // Чтение идентификации прошивки для точного определения R83 / E2 / E3
      for (const q of ['1A91', '1A9A', '1A80', '2180']) {
        const resp = await this.elm.send(q, 1200).catch(() => '');
        let b: Uint8Array;
        if (this._headersFallbackActive) {
          const parsedId = parseKwpFrame(resp);
          if (!parsedId.ok) continue;
          b = parsedId.payloadBytes;
        } else {
          const cleanIdHex = _stripLeadingPending78(
            _cleanHex(stripDataErrorTail(resp).text),
            q.slice(0, 2)
          );
          b = _hexToBytes(cleanIdHex);
        }
        if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
          const ascii = _bytesToAscii(b, 2);
          if (ascii.length >= 3) {
            this.detectedFirmware = ascii;
            break;
          }
        }
      }

      if (this.detectedFirmware) {
        const match = identifyEcuFirmware({
          softwareId: this.detectedFirmware,
          busHint: 'KLINE'
        });
        if (match) {
          this.detectedMatch = match;
          if (isLegacyVazFamily(match.familyId) && this.familyId !== 'vaz_mp70') {
            this.familyId = match.familyId;
            this.detectedFamily = VAZ_ECU_FAMILIES[match.familyId] || this.detectedFamily;
            this.capabilities.recorder2105 = this.familyId === 'vaz_j72';
          }
          this._syncVariantFromMatch();
        }
      }
    }

    const timing = this._getKlineTimingCmds();
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});

    this.isInitialized = true;
    this.elm.log(
      'info',
      `Ранний ВАЗ K-Line активен: ${this.detectedMatch?.name || this.detectedFamily.name} (RADR=0x${this.busConfig.radr}, TP=${this.busConfig.tpCmd})`
    );
    return true;
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    if (this.elm?.isConnected) {
      await this.elm.send('AT PC', 400).catch(() => {});
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  async restoreBusConfig(): Promise<boolean> {
    this._regulatorBusActive = false;
    if (!this.elm?.isConnected) return false;
    const timing = this._getKlineTimingCmds();
    await this.elm.send(this._headersFallbackActive ? 'AT H1' : 'AT H0', 500).catch(() => {});
    await this.elm.send(this.busConfig.initHeader, 500).catch(() => {});
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});
    return true;
  }

  private _sendKwp(cmd: string, timeoutMs = 1200): Promise<string> {
    return sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      delayFn: (ms) => this.delay(ms)
    });
  }

  override isPureObd2(): boolean {
    return false;
  }

  override isNativeKline(): boolean {
    return true;
  }

  override getKeepAliveCommand(): string {
    return this.busConfig.tpCmd || '3E';
  }

  override getDisplayName(): string {
    return this.detectedMatch?.name || this.detectedFamily.name || this.protocolName;
  }

  override getKlineReinitConfig(): { iiaCmd: string; initHeader: string } {
    return {
      iiaCmd: `AT IIA ${this.busConfig.radr}`,
      initHeader: this.busConfig.initHeader
    };
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    return getLegacyVazExtraSensorIds(this.familyId, {
      variant: this.variant,
      supports2104: this._supports2104
    });
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    return getLegacyVazExtraFlagKeys(this.familyId);
  }

  get customPids(): CustomPidDef[] {
    const builtIn = getLegacyVazBuiltInCustomPids(this.familyId, {
      variant: this.variant,
      supports2104: this._supports2104,
      mp70UseReadMemoryAdc: this._mp70UseReadMemoryAdc,
      mp70UnsupportedRamCmds: this._mp70UnsupportedRamCmds
    });
    const userPids = this._userCustomPids;
    if (userPids.length === 0) return builtIn;
    const byId = new Map<string, number>();
    for (let i = 0; i < builtIn.length; i++) {
      byId.set(builtIn[i].id, i);
    }
    for (const p of userPids) {
      if (!p?.id) continue;
      const existingIdx = byId.get(p.id);
      if (existingIdx !== undefined) {
        builtIn[existingIdx] = p;
      } else {
        byId.set(p.id, builtIn.length);
        builtIn.push(p);
      }
    }
    return builtIn;
  }

  addCustomPid(pid: CustomPidDef): void {
    const idx = this._userCustomPids.findIndex((p) => p.id === pid.id);
    if (idx >= 0) this._userCustomPids[idx] = { ...pid };
    else this._userCustomPids.push({ ...pid });
  }

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const hdr = this._headerForCmd(this.busConfig.tpCmd);
    try {
      if (hdr !== this.busConfig.initHeader) {
        await this.elm.send(hdr, 400).catch(() => {});
      }
      const r = await this._sendKwp(this.busConfig.tpCmd, 700);
      await this._trackDesyncAndMaybeEnableHeaders(r, '3E');
      if (this._headersFallbackActive) {
        const parsed = parseKwpFrame(r);
        return (
          parsed.ok && (parsed.payloadHex.startsWith('7E') || parsed.payloadHex.startsWith('7F3E'))
        );
      }
      const cleaned = _cleanHex(stripDataErrorTail(r).text);
      return cleaned.includes('7E');
    } catch {
      return false;
    } finally {
      if (hdr !== this.busConfig.initHeader && this.elm?.isConnected) {
        await this.elm.send(this.busConfig.initHeader, 400).catch(() => {});
      }
    }
  }

  async pollCycle(): Promise<TelemetryData | null> {
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await this._sendKwp('2101', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;

    const parsed =
      this.familyId === 'vaz_mp70'
        ? parseMp70Frame2101(frameInput, {
            variant: this.variant,
            target: this.latestData
          })
        : parseJanvar5Frame2101(frameInput, {
            variant: this.variant,
            target: this.latestData
          });
    if (!parsed) return null;
    if (this.variant === 'auto') {
      const payload = _extractPayload(frameInput, 0x61, false);
      if (payload && payload[1] === 0x01) {
        if (this.familyId === 'vaz_mp70') {
          this.variant = payload.length >= 47 ? 'e3' : 'e2';
        } else {
          this.variant = payload.length <= 35 ? 'r83' : 'e2';
        }
      }
    }
    this._lastFrame2101At = Date.now();
    this._pollTick += 1;

    // Раз в 4 цикла читаем `21 04` (пропуски по цилиндрам Январь 7.2), если блок не отклонил его 7F 21
    if (this.familyId === 'vaz_j72' && this._supports2104 !== false && this._pollTick % 4 === 0) {
      const raw04 = await this.elm.send('2104', 1100).catch(() => '');
      const frame04 = this._extractResponseForParser(raw04);
      if (frame04 && parseJ72Frame2104(frame04, { target: this.latestData })) {
        this._supports2104 = true;
      } else if (_checkNegativeResponse(raw04, '21')) {
        this._supports2104 = false;
      }
    }

    return this.latestData;
  }

  async pollAdcCycle(): Promise<TelemetryData | null> {
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const sinceMain = this._lastFrame2101At
      ? Date.now() - this._lastFrame2101At
      : Number.POSITIVE_INFINITY;
    if (this._adcTick > 0 && sinceMain >= 2800) {
      const syncData = await this.pollCycle().catch(() => null);
      if (syncData) {
        this._adcTick = 0;
      }
    }
    if (this.familyId === 'vaz_mp70') {
      const mpData = await this._pollMp70AdcCycle();
      if (mpData) this._adcTick += 1;
      return mpData;
    }
    const raw = await this._sendKwp('2103', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseJanvar5Frame2103(frameInput, { target: this.latestData });
    if (!parsed) return null;
    this._adcTick += 1;
    return this.latestData;
  }

  private async _pollMp70AdcCycle(): Promise<TelemetryData | null> {
    // Сначала пробуем нативные команды ReadMemoryByAddress `23 40 00 xx 01` (40000001..40000D01)
    if (this._mp70UseReadMemoryAdc) {
      await this.elm.send(this._headerForCmd('2340000001'), 500).catch(() => {});
      let okCount = 0;
      const isE3 = this.variant === 'e3';
      if (!this.latestData.customSensors) this.latestData.customSensors = {};
      try {
        for (const ch of MP70_ADC_MEM_CMDS) {
          if (ch.e3Only && !isE3) continue;
          if (this._mp70UnsupportedRamCmds.has(ch.cmd)) continue;
          const raw = await this._sendKwp(ch.cmd, 900).catch(() => '');
          const nrc = _checkNegativeResponse(raw, '23');
          if (nrc === '11') {
            // Сервис 23 (ReadMemoryByAddress) не поддерживается блоком — откат на 21 03
            this._mp70UseReadMemoryAdc = false;
            break;
          }
          if (nrc) {
            // Конкретный адрес RAM отклонён ЭБУ (NRC 12/22/31/33 и др.) — автоотключение адреса
            this._mp70UnsupportedRamCmds.add(ch.cmd);
            continue;
          }
          const val = parseMp70ReadMemoryAdcByte(raw, this._headersFallbackActive);
          if (val === null) continue;
          okCount += 1;
          const phys = ch.scale === 'volt' ? _round2(val * 0.0943) : _round3((val * 5.0) / 256);
          if (ch.key === 'knock') {
            this.latestData.knockVolt = phys;
            this.latestData.customSensors.adcKnockBg = phys;
          } else {
            this.latestData.adc[ch.key] = phys;
          }
          if (ch.customSensorKey) {
            this.latestData.customSensors[ch.customSensorKey] = phys;
          }
        }
      } finally {
        await this.elm.send(this.busConfig.initHeader, 400).catch(() => {});
      }
      if (okCount >= 3) {
        this.latestData.timestamp = Date.now();
        return this.latestData;
      }
    }

    // Резервный вариант: стандартный KWP 21 03 -> 61 03
    const raw = await this._sendKwp('2103', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseMp70Frame2103(frameInput, { target: this.latestData });
    return parsed ? this.latestData : null;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send(this._headerForCmd('1800FF00'), 500).catch(() => {});
    try {
      let raw = await this.elm.send('1800FF00', 2200);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
      if (hasStoppedToken(raw) && this.elm?.isConnected) {
        await this.delay(200);
        raw = await this.elm.send('1800FF00', 2200);
      }
      const bytes =
        _extractPayload(raw, 0x58, this._headersFallbackActive) ||
        _extractPayload(raw, 0x57, this._headersFallbackActive);
      if (!bytes || bytes.length < 2) {
        const nrc = _checkNegativeResponse(raw, '18');
        if (nrc) {
          throw new Error(`ЭБУ ${this.detectedFamily.name} отклонил запрос ошибок (7F 18 ${nrc})`);
        }
        if (!raw || /NO\s*DATA|ERROR|UNABLE|STOPPED|\?/i.test(raw)) {
          throw new Error(
            `ЭБУ ${this.detectedFamily.name} не ответил на запрос ошибок (проверьте зажигание)`
          );
        }
        throw new Error(
          `Некорректный ответ ЭБУ ${this.detectedFamily.name} на запрос ошибок: ${String(raw).slice(0, 32) || 'пусто'}`
        );
      }
      const count = bytes[1];
      if (count === 0) return [];
      const ecuLabel = this.detectedMatch?.name || this.detectedFamily.name;
      const dtcs: DtcCode[] = [];
      for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
        const b1 = bytes[i];
        const b2 = bytes[i + 1];
        const st = bytes[i + 2];
        if (b1 === 0 && b2 === 0) continue;
        const code = _formatDtc2Bytes(b1, b2);
        const isActive = (st & 0x60) !== 0 || (st & 0x01) !== 0;
        dtcs.push({
          code,
          desc: lookupCatalogDtc(code, { system: 'engine', brand: 'vaz' }),
          ecu: ecuLabel,
          statusByte: st,
          isActive,
          statusText: isActive ? 'Текущая (KWP)' : 'Сохранённая (KWP)'
        });
      }
      return dtcs;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async clearDtcCodes(): Promise<boolean> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST FF', 500).catch(() => {});
    await this.elm.send(this._headerForCmd('14FF00'), 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 3500);
      return _extractPayload(raw, 0x54, this._headersFallbackActive) !== null;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readRecorder2105(): Promise<Recorder2105Data> {
    if (this.familyId !== 'vaz_j72') {
      throw new Error(`Регистратор 21 05 не поддерживается для ${this.detectedFamily.name}`);
    }
    const parsed = await readKlineRecorder2105(this.elm, {
      ecuLabel: this.detectedMatch?.name || this.detectedFamily.name,
      initHeader: this.busConfig.initHeader,
      requireHeadered: this._headersFallbackActive,
      restoreBusConfig: () => this.restoreBusConfig(),
      onRawResponse: (raw) => this._trackDesyncAndMaybeEnableHeaders(raw, '21')
    });
    this.latestRecorder = parsed;
    return parsed;
  }

  async readEcuInfo(): Promise<EcuInfo> {
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    let recorder: Recorder2105Data | undefined;
    if (this.familyId === 'vaz_j72') {
      try {
        recorder = await this.readRecorder2105();
      } catch (err) {
        if (!this.elm?.isConnected) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.elm.log('warn', `Регистратор 21 05 (${this.detectedFamily.name}) недоступен: ${msg}`);
      }
    }
    return {
      protocol: this.detectedMatch?.name || this.detectedFamily.name,
      bus: `K-Line KWP2000 (Fast Init, RADR=0x${this.busConfig.radr})`,
      vin: recorder?.vin || '—',
      calibrationId: this.detectedFirmware || recorder?.firmwareId || '—',
      hardwareId: this.detectedHardwareId || undefined,
      ecuName: this.detectedMatch?.name || this.detectedFamily.name,
      ecuMeta: this.detectedMatch || undefined,
      engineCode: recorder?.engineCode || undefined,
      programDate: recorder?.programDate || undefined,
      recorder,
      adapter: st
    };
  }

  getAdcProfile(): AdcProfileKind {
    return 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    return this.familyId;
  }

  private async _delayInterruptible(totalMs: number): Promise<void> {
    const stepMs = 150;
    let elapsed = 0;
    while (elapsed < totalMs) {
      if (this._abortActuatorTest || !this.elm?.isConnected) return;
      const chunk = Math.min(stepMs, totalMs - elapsed);
      await this.delay(chunk);
      elapsed += chunk;
    }
  }

  /**
   * Тест исполнительного механизма (Я5.1 / VS5.1 / M1.5.4 / Я7.2 -> 30 xx 06 01/00; Bosch MP7.0 -> 31 10 / 32 10).
   */
  async runActuatorTest(
    testType: string,
    options?: {
      allowIdleCylinderBalance?: boolean;
      durationMs?: number;
      onSample?: (sample: TelemetryData) => boolean | undefined;
    } | null
  ): Promise<boolean> {
    const map = this.familyId === 'vaz_mp70' ? MP70_ACTUATOR_MAP : J5_ACTUATOR_MAP;
    const item = map[testType];
    if (!item) {
      throw new Error(`Механизм «${testType}» не поддерживается ЭБУ ${this.detectedFamily.name}`);
    }
    const holdDurationMs =
      typeof options?.durationMs === 'number' && options.durationMs > 0
        ? options.durationMs
        : item.durationMs;
    const onSample = typeof options?.onSample === 'function' ? options.onSample : null;

    this._abortActuatorTest = false;
    this._regulatorBusActive = false;
    let activationAttempted = false;
    let activationRejected = false;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    const reqSid = item.startCmd.slice(0, 2);
    const positiveSid = ((Number.parseInt(reqSid, 16) + 0x40) & 0xff)
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');
    const stopSid = item.stopCmd.slice(0, 2);
    const stopPositiveSid = ((Number.parseInt(stopSid, 16) + 0x40) & 0xff)
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');

    try {
      const startHdr = this._headerForCmd(item.startCmd);
      const shStart = await this.elm.send(startHdr, 500);
      if (!_isAtOk(shStart)) {
        throw new Error(`Адаптер не подтвердил заголовок ${startHdr} (${shStart || 'пусто'})`);
      }
      activationAttempted = true;
      const resp = await this.elm.send(item.startCmd, 1800);
      const nrc = _checkNegativeResponse(resp, reqSid);
      if (nrc) {
        activationRejected = true;
        throw new Error(`ЭБУ отклонил активацию «${item.name}» (7F ${reqSid} ${nrc})`);
      }
      if (!_hasPositiveSid(resp, reqSid, positiveSid, this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения активации «${item.name}» от ЭБУ`);
      }

      if (onSample) {
        const startAt = Date.now();
        while (!this._abortActuatorTest && this.elm.isConnected) {
          const remaining = holdDurationMs - (Date.now() - startAt);
          if (remaining <= 0) break;
          await this._delayInterruptible(Math.min(350, remaining));
          if (this._abortActuatorTest || !this.elm.isConnected) break;
          await this.elm.send(this.busConfig.initHeader, 400).catch(() => '');
          const sample = await this.pollCycle().catch(() => null);
          if (sample && onSample(sample) === false) {
            this._abortActuatorTest = true;
            break;
          }
        }
      } else {
        await this._delayInterruptible(holdDurationMs);
      }

      return !this._abortActuatorTest;
    } finally {
      this._abortActuatorTest = false;
      if (this.elm?.isConnected && activationAttempted && !activationRejected) {
        for (let attempt = 0; attempt < 2 && this.elm.isConnected; attempt++) {
          const shOff = await this.elm.send(this._headerForCmd(item.stopCmd), 500).catch(() => '');
          if (!_isAtOk(shOff)) continue;
          const offResp = await this.elm.send(item.stopCmd, 1200).catch(() => '');
          if (_hasPositiveSid(offResp, stopSid, stopPositiveSid, this._headersFallbackActive)) {
            break;
          }
        }
        if (item.releaseCmd && this.elm.isConnected) {
          await this.delay(60);
          const shRel = await this.elm
            .send(this._headerForCmd(item.releaseCmd), 500)
            .catch(() => '');
          if (_isAtOk(shRel)) {
            await this.elm.send(item.releaseCmd, 1000).catch(() => '');
          }
        }
      }
      if (this.elm?.isConnected) {
        await this.restoreBusConfig().catch(() => {});
      }
    }
  }

  private _resolveRegulatorCommand(
    idHex: string,
    rawByte: number
  ): { wireId: string; subFunc: string; cmd: string } {
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const clamped = Math.max(0, Math.min(255, Math.round(rawByte)));
    const byteHex = clamped.toString(16).toUpperCase().padStart(2, '0');

    if (this.familyId === 'vaz_mp70') {
      // В MP7.0: 31 06 = желаемые обороты ХХ (из UI может прийти '42'), 70 07 = РХХ (из UI '41')
      if (cleanId === '42' || cleanId === '31') {
        return { wireId: '31', subFunc: '06', cmd: `303106${byteHex}` };
      }
      if (cleanId === '41' || cleanId === '70') {
        return { wireId: '70', subFunc: '07', cmd: `307007${byteHex}` };
      }
      throw new Error(`Регулятор 0x${cleanId} не поддерживается Bosch MP7.0`);
    }

    // Январь 5.1 / VS5.1 / M1.5.4 / Январь 7.2:
    // 41 -> РХХ (`30 41 07`), 42 -> ХХ (`30 42 07`)
    if (cleanId !== '41' && cleanId !== '42') {
      throw new Error(`Регулятор 0x${cleanId} не поддерживается данным ЭБУ`);
    }
    return { wireId: cleanId, subFunc: '07', cmd: `30${cleanId}07${byteHex}` };
  }

  /**
   * Установка уставки регулятора (ХХ `30 42 07`, РХХ `30 41 07`,
   * либо MP7.0 `30 31 06` / `30 70 07`).
   */
  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: M73SetpointOptions | null = null
  ): Promise<boolean> {
    if (options?.isCancelled?.()) return false;
    const { cmd } = this._resolveRegulatorCommand(idHex, rawByte);

    if (!this._regulatorBusActive) {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});
      const regHdr = this._headerForCmd(cmd);
      const shResp = await this.elm.send(regHdr, 500);
      if (!_isAtOk(shResp)) {
        await this.restoreBusConfig().catch(() => {});
        throw new Error(`Адаптер не подтвердил заголовок ${regHdr} (${shResp || 'пусто'})`);
      }
      this._regulatorBusActive = true;
    }

    try {
      const resp = await this.elm.send(cmd, 1500);
      const nrc = _checkNegativeResponse(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил уставку ${cmd} (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет ответа ЭБУ (70) на команду ${cmd}`);
      }
      return true;
    } finally {
      if (!options?.keepBusConfig) {
        await this.restoreBusConfig();
      }
    }
  }

  async releaseActuatorControl(idHex: string): Promise<boolean> {
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const wireId =
      this.familyId === 'vaz_mp70'
        ? cleanId === '42'
          ? '31'
          : cleanId === '41'
            ? '70'
            : cleanId
        : cleanId;
    const cmd = `30${wireId}00`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500).catch(() => '');
      if (!_isAtOk(shResp)) return false;
      const resp = await this.elm.send(cmd, 1200);
      return _hasPositiveSid(resp, '30', '70', this._headersFallbackActive);
    } finally {
      await this.restoreBusConfig();
    }
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  /** Проверяет поддержку регулировки и записи RCO (Январь 5.1 / VS5.1 / M1.5.4 / Январь 7.2 R83/Евро-2). */
  supportsRcoControl(): boolean {
    if (this.familyId === 'vaz_mp70') return false;
    return this.variant !== 'e3';
  }

  /** Читает текущий коэффициент коррекции СО (RCO) командой `30 61 01`. */
  async readRcoValue(): Promise<number | null> {
    if (!this.supportsRcoControl()) return null;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd('306101'), 500).catch(() => '');
      if (!_isAtOk(shResp)) return null;
      const resp = await this.elm.send('306101', 1200);
      const b = _extractPayload(resp, 0x70, this._headersFallbackActive);
      if (!b || b.length < 4 || b[1] !== 0x61) return null;
      const decoded = decodeRcoByte(b[3], this.familyId);
      this.latestData.customSensors = {
        ...(this.latestData.customSensors || {}),
        coCorrection: decoded
      };
      return decoded;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /** Временная регулировка RCO в ОЗУ (`30 61 07 <s8>`, без записи в EEPROM). */
  async setRcoTemporary(value: number): Promise<number> {
    if (!this.supportsRcoControl()) {
      throw new Error(`Регулировка RCO не поддерживается ЭБУ ${this.detectedFamily.name}`);
    }
    const rawByte = encodeRcoByte(value, this.familyId);
    const byteHex = rawByte.toString(16).toUpperCase().padStart(2, '0');
    const cmd = `306107${byteHex}`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок для ${cmd} (${shResp || 'пусто'})`);
      }
      const resp = await this.elm.send(cmd, 1500);
      const nrc = _checkNegativeResponse(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил установку RCO ${cmd} (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения ЭБУ (70) на команду ${cmd}`);
      }
      const applied = decodeRcoByte(rawByte, this.familyId);
      this.latestData.customSensors = {
        ...(this.latestData.customSensors || {}),
        coCorrection: applied
      };
      return applied;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Постоянная запись коэффициента коррекции СО (RCO) в энергонезависимую память ЭБУ
   * командой KWP2000 LongTermAdjustment `30 61 08 <s8>` строго на стоянке (0 км/ч).
   */
  async saveRcoToEcu(
    value: number,
    options?: { skipSafetyRead?: boolean } | null
  ): Promise<number> {
    if (!this.supportsRcoControl()) {
      throw new Error(`Запись RCO не поддерживается ЭБУ ${this.detectedFamily.name}`);
    }
    const rawByte = encodeRcoByte(value, this.familyId);

    if (!options?.skipSafetyRead) {
      const fresh = await this.pollCycle().catch(() => null);
      if (!fresh || !Number.isFinite(fresh.speed)) {
        throw new Error('Не удалось проверить скорость автомобиля перед записью RCO в ЭБУ.');
      }
      if (fresh.speed > 0) {
        throw new Error(
          `Запись RCO в ЭБУ заблокирована: автомобиль в движении (${fresh.speed} км/ч).`
        );
      }
    }

    const byteHex = rawByte.toString(16).toUpperCase().padStart(2, '0');
    const cmd = `306108${byteHex}`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок для ${cmd} (${shResp || 'пусто'})`);
      }
      const resp = await this.elm.send(cmd, 1800);
      const nrc = _checkNegativeResponse(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил запись RCO в память (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения записи RCO (70) от ЭБУ на команду ${cmd}`);
      }
      // Возвращаем управление штатной логике ЭБУ после сохранения калибровки
      const relSh = await this.elm.send(this._headerForCmd('306100'), 500).catch(() => '');
      if (_isAtOk(relSh)) {
        await this.elm.send('306100', 1000).catch(() => '');
      }
      const saved = decodeRcoByte(rawByte, this.familyId);
      this.latestData.customSensors = {
        ...(this.latestData.customSensors || {}),
        coCorrection: saved
      };
      return saved;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /** Возврат управления RCO контроллеру (`30 61 00`). */
  async releaseRcoControl(): Promise<boolean> {
    return this.releaseActuatorControl('61');
  }

  async resetWithInit(): Promise<M73ResetResult> {
    if (!this.elm?.isConnected) return 'failed';
    const wasInitialized = this.isInitialized;
    let dispatched = false;
    this._regulatorBusActive = false;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST FF', 500).catch(() => {});
      const shResp = await this.elm.send(this._headerForCmd('1101'), 500);
      if (!_isAtOk(shResp)) return 'failed';
      if (!this.elm?.isConnected) return 'failed';
      dispatched = true;
      const resp = await this.elm.send('1101', 3500);
      const nrc = _checkNegativeResponse(resp, '11');
      if (nrc) return 'failed';
      const rawClean = _cleanHex(stripDataErrorTail(resp).text);
      const clean = _stripLeadingPending78(rawClean, '11');
      const hadPending78 = clean !== rawClean;
      if (_hasPositiveSid(resp, '11', '51', this._headersFallbackActive)) {
        this.isInitialized = false;
        return 'ok';
      }
      if (
        (hadPending78 && !clean) ||
        ((/NO\s*DATA|STOPPED/i.test(resp) || !clean) && wasInitialized)
      ) {
        this.isInitialized = false;
        return 'uncertain';
      }
      return 'failed';
    } catch (err) {
      const isBgHandoff = Boolean(
        err &&
          typeof err === 'object' &&
          'isBgHandoff' in err &&
          (err as { isBgHandoff?: unknown }).isBgHandoff
      );
      if (isBgHandoff) return 'failed';
      if (dispatched && wasInitialized) {
        this.isInitialized = false;
        return 'uncertain';
      }
      return 'failed';
    } finally {
      if (this.elm?.isConnected) {
        await this.restoreBusConfig().catch(() => {});
      }
    }
  }
}
