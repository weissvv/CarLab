/**
 * MikasKwpProtocol — поддержка KWP2000 ЭБУ семейства Микас (ГАЗ / УАЗ / ЗАЗ) через ELM327 (K-Line Fast Init):
 *  - Микас 7.6 (ЗАЗ Sens / Chance / Slavuta)
 *  - Микас 10.3 / 11.3 / 11.4+ (ГАЗ / УАЗ / ЗАЗ)
 *  - Микас 11 / VS8 Евро-2 (ГАЗ / УАЗ)
 *  - Микас 11CR (Евро-3, Chrysler), Микас 11MT (Евро-3, мех. дроссель), Микас 11ET (Евро-3, е-газ)
 *
 * Шина: AT SP 5, AT IIA 10, AT SH 81 10 F1, TP = 3E01.
 * Если конкретная прошивка Микас возвращает 7F xx 33 (SecurityAccessDenied),
 * протокол формирует понятную ошибку при отказе доступа.
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { type DtcBrand, lookupDtc as lookupCatalogDtc } from '../dtc-catalog';
import {
  type ElmConnectionOptions,
  getActiveElmOptions,
  getSpacesAtCommand,
  normalizeElmOptions,
  resolveElmPollingTiming
} from '../elm-options';
import { logElmCloneWarningIfNeeded } from '../elm-state';
import type { DtcCode, EcuInfo, ElmTransportLike, TelemetryData, VehicleProfile } from '../types';
import { BaseProtocol } from './base';
import { isLegacyElmV13, sendFinalAtReset } from './kline-helpers';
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
  VAZ_ECU_FAMILIES
} from './vaz-firmware-registry';

export type MikasFamilyId =
  | 'auto'
  | 'zaz_mikas76'
  | 'mikas_10_3'
  | 'mikas_11_e2'
  | 'mikas_11_cr'
  | 'mikas_11_mt'
  | 'mikas_11_et';

export type Mikas103Variant = 'mikas76' | 'mikas103';

export interface MikasParseOptions {
  variant?: Mikas103Variant;
  target?: TelemetryData | null;
  requireHeadered?: boolean;
}

export interface KwpSecurityAccessCheck {
  denied: boolean;
  serviceHex: string;
  nrcHex: string;
  message: string;
}

export class MikasSecurityAccessError extends Error {
  readonly isSecurityAccessDenied = true;
  readonly serviceHex: string;
  readonly nrcHex: string;

  constructor(serviceHex: string, message?: string) {
    const sid = serviceHex.toUpperCase();
    super(
      message ||
        `ЭБУ Микас отклонил запрос (7F ${sid} 33 — SecurityAccessDenied): данная прошивка требует закрытый ключ доступа безопасности, диагностика защищённого сервиса недоступна.`
    );
    this.name = 'MikasSecurityAccessError';
    this.serviceHex = sid;
    this.nrcHex = '33';
  }
}

interface MikasActuatorDef {
  id: string;
  name: string;
  durationMs: number;
  startCmd: string;
  stopCmd: string;
  releaseCmd: string;
}

interface MikasFamilyDescriptor {
  id: Exclude<MikasFamilyId, 'auto'>;
  name: string;
  brand: DtcBrand;
  arch: 'mikas103' | 'mikas11';
  m103Variant?: Mikas103Variant;
  primaryPollCmd: '2101' | '2107';
  adcCmd: '21E2' | '2103';
  isElectronicThrottle?: boolean;
}

export const MIKAS_FAMILIES: Readonly<
  Record<Exclude<MikasFamilyId, 'auto'>, MikasFamilyDescriptor>
> = Object.freeze({
  zaz_mikas76: {
    id: 'zaz_mikas76',
    name: 'Микас 7.6 (ЗАЗ)',
    brand: 'zaz',
    arch: 'mikas103',
    m103Variant: 'mikas76',
    primaryPollCmd: '2101',
    adcCmd: '21E2'
  },
  mikas_10_3: {
    id: 'mikas_10_3',
    name: 'Микас 10.3 / 11.3 / 11.4+',
    brand: 'gaz',
    arch: 'mikas103',
    m103Variant: 'mikas103',
    primaryPollCmd: '2101',
    adcCmd: '21E2'
  },
  mikas_11_e2: {
    id: 'mikas_11_e2',
    name: 'Микас 11 / VS8 (Евро-2)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2101',
    adcCmd: '2103'
  },
  mikas_11_cr: {
    id: 'mikas_11_cr',
    name: 'Микас 11CR (Евро-3)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2107',
    adcCmd: '2103'
  },
  mikas_11_mt: {
    id: 'mikas_11_mt',
    name: 'Микас 11MT (Евро-3)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2107',
    adcCmd: '2103'
  },
  mikas_11_et: {
    id: 'mikas_11_et',
    name: 'Микас 11ET (Евро-3, е-газ)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true
  }
});

function _round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function _round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function _round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function _u16be(hi: number, lo: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}
function _s16be(hi: number, lo: number): number {
  const v = _u16be(hi, lo);
  return v > 32767 ? v - 65536 : v;
}
function _u16le(lo: number, hi: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}
function _s16le(lo: number, hi: number): number {
  const v = _u16le(lo, hi);
  return v > 32767 ? v - 65536 : v;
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

/**
 * Распознаёт негативный ответ KWP2000 `7F <SID> 33` (SecurityAccessDenied).
 */
export function detectKwpSecurityAccessDenied(
  rawResp: string | null | undefined
): KwpSecurityAccessCheck | null {
  const { text: stripped } = stripDataErrorTail(rawResp);
  const clean = _cleanHex(stripped);
  if (clean.length < 6) return null;
  for (let pos = 0; pos + 5 < clean.length; pos += 2) {
    if (clean[pos] === '7' && clean[pos + 1] === 'F') {
      const sid = clean.slice(pos + 2, pos + 4);
      const nrc = clean.slice(pos + 4, pos + 6);
      if (nrc === '78') continue; // ResponsePending
      if (nrc === '33') {
        return {
          denied: true,
          serviceHex: sid,
          nrcHex: '33',
          message: `ЭБУ Микас вернул 7F ${sid} 33 (SecurityAccessDenied): прошивка защищена закрытым доступом безопасности, сервис 0x${sid} недоступен без заводского ключа.`
        };
      }
    }
  }
  return null;
}

function _extractNegativeNrc(rawResp: string | null | undefined, reqSidHex: string): string | null {
  const clean = _cleanHex(stripDataErrorTail(rawResp).text);
  const prefix = `7F${reqSidHex.toUpperCase()}`;
  for (let pos = 0; pos + 5 < clean.length; pos += 2) {
    if (clean.slice(pos, pos + 4) === prefix) {
      const nrc = clean.slice(pos + 4, pos + 6);
      if (nrc === '78') continue;
      return nrc;
    }
  }
  return null;
}

function _computeDerivedMetrics(d: TelemetryData): void {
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
 * Парсер кадра 21 01 -> 61 01 для Микас 7.6 / Микас 10.3 / 11.3 / 11.4+ (KWP2000, Big-Endian).
 */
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

export const MikasFrameParsers = {
  parseMikas103Frame2101,
  parseMikas103FrameAdc,
  parseMikas11Frame2101,
  parseMikas11Frame2103,
  detectKwpSecurityAccessDenied
};

/** Таблица ИМ Микас 7.6 / 10.3 / 11.3 / 11.4+ (дискретное управление IOControl 30 <ID> 06 FF/00) */
const MIKAS103_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '300906FF',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Реле вентилятора',
    durationMs: 4000,
    startCmd: '300A06FF',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
    durationMs: 3500,
    startCmd: '300B06FF',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C06FF',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '300106FF',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '300206FF',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '300306FF',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '300406FF',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  coil1_test: {
    id: '11',
    name: 'Катушка зажигания 1–4',
    durationMs: 2500,
    startCmd: '301106FF',
    stopCmd: '30110600',
    releaseCmd: '301100'
  },
  coil2_test: {
    id: '12',
    name: 'Катушка зажигания 2–3',
    durationMs: 2500,
    startCmd: '301206FF',
    stopCmd: '30120600',
    releaseCmd: '301200'
  }
});

/** Таблица ИМ Микас 11 / VS8 / 11CR / 11MT / 11ET (Евро-2 / Евро-3, IOControl 30 <ID> 06 FF/00) */
const MIKAS11_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '300906FF',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Вентилятор охлаждения 1',
    durationMs: 4000,
    startCmd: '300A06FF',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
    durationMs: 3500,
    startCmd: '300B06FF',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C06FF',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '300106FF',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '300206FF',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '300306FF',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '300406FF',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  coil1_test: {
    id: '05',
    name: 'Катушка зажигания 1',
    durationMs: 2500,
    startCmd: '300506FF',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  coil2_test: {
    id: '06',
    name: 'Катушка зажигания 2',
    durationMs: 2500,
    startCmd: '300606FF',
    stopCmd: '30060600',
    releaseCmd: '300600'
  },
  coil3_test: {
    id: '07',
    name: 'Катушка зажигания 3',
    durationMs: 2500,
    startCmd: '300706FF',
    stopCmd: '30070600',
    releaseCmd: '300700'
  },
  coil4_test: {
    id: '08',
    name: 'Катушка зажигания 4',
    durationMs: 2500,
    startCmd: '300806FF',
    stopCmd: '30080600',
    releaseCmd: '300800'
  }
});

function _resolveMikasFamilyFromMatch(
  match: FirmwareIdentification | null,
  firmware: string
): Exclude<MikasFamilyId, 'auto'> | null {
  const fw = firmware.toUpperCase();
  if (/0799_|M11ET/i.test(fw)) return 'mikas_11_et';
  if (/0800_|M11CR/i.test(fw)) return 'mikas_11_cr';
  if (/M11MT|0798_/i.test(fw)) return 'mikas_11_mt';
  if (match?.familyId === 'zaz_mikas76') return 'zaz_mikas76';
  if (match?.familyId === 'mikas_10_3') return 'mikas_10_3';
  if (match?.familyId === 'mikas_11') {
    if (match.throttleType === 'electronic') return 'mikas_11_et';
    if (/CR/i.test(match.name)) return 'mikas_11_cr';
    if (match.euroClass === 'E3') return 'mikas_11_mt';
    return 'mikas_11_e2';
  }
  return null;
}

export class MikasKwpProtocol extends BaseProtocol {
  static Parsers = MikasFrameParsers;
  static FAMILIES = MIKAS_FAMILIES;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  requestedFamily: MikasFamilyId;
  activeFamily: MikasFamilyDescriptor;
  detectedMatch: FirmwareIdentification | null = null;
  detectedFirmware = '';
  securityAccessDenied = false;
  lastSecurityAccessMessage = '';
  _abortActuatorTest = false;
  _lastFrame2101At = 0;
  _headersFallbackActive = false;
  _desyncResponseCount = 0;
  _mikas11FallbackTo2101 = false;
  _mikas103FallbackTo2103 = false;
  _regulatorBusActive = false;
  private _adcTick = 0;
  private _elmOptionsOverride: Partial<ElmConnectionOptions> | null;

  constructor(
    elm: ElmTransportLike,
    profile: Partial<VehicleProfile> | null = null,
    options?: { elmOptions?: Partial<ElmConnectionOptions> | null } | null
  ) {
    super(elm, {
      id: profile?.id || 'mikas_auto',
      name: profile?.name || 'ГАЗ / УАЗ / ЗАЗ (Микас KWP2000)'
    });
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this.profile = {
      id: profile?.id || 'mikas_auto',
      name: profile?.name || 'ГАЗ / УАЗ / ЗАЗ (Микас KWP2000)',
      ecuFamily: profile?.ecuFamily || 'auto',
      ...profile
    };
    const req = (this.profile.ecuFamily || 'auto') as MikasFamilyId;
    this.requestedFamily = req;
    this.activeFamily =
      req !== 'auto' && MIKAS_FAMILIES[req] ? MIKAS_FAMILIES[req] : MIKAS_FAMILIES.mikas_10_3;

    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      obd2: true,
      vazBodyScan: true
    });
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
    return `AT SH ${fmt} 10 F1`;
  }

  private _isInitOk(resp: string | null | undefined): boolean {
    const clean = String(resp || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!clean) return false;
    if (/ERROR|NODATA|UNABLE|\?|STOPPED|BUSBUSY|FBERROR/.test(clean)) return false;
    return clean.includes('OK') || clean.includes('C1') || clean.includes('8110F1');
  }

  private _throwIfSecurityDenied(rawResp: string): void {
    const sec = detectKwpSecurityAccessDenied(rawResp);
    if (!sec) return;
    this.securityAccessDenied = true;
    this.lastSecurityAccessMessage = sec.message;
    this.elm.log('warn', sec.message, {
      event: 'MIKAS_SECURITY_ACCESS_DENIED',
      service: sec.serviceHex,
      nrc: sec.nrcHex
    });
    throw new MikasSecurityAccessError(sec.serviceHex, sec.message);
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
      `KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа подряд на SID ${reqSidHex} (${this.activeFamily.name}) — включён AT H1`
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
   * Инициализация KWP2000 Fast Init для Микас (AT SP 5 + AT IIA 10 + AT SH 81 10 F1).
   */
  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.detectedMatch = null;
    this.detectedFirmware = '';
    this.securityAccessDenied = false;
    this.lastSecurityAccessMessage = '';
    this._headersFallbackActive = false;
    this._desyncResponseCount = 0;
    this._mikas11FallbackTo2101 = false;
    this._mikas103FallbackTo2103 = false;
    this._regulatorBusActive = false;
    this._adcTick = 0;
    this.latestData = BaseProtocol.createEmptyData();

    await this.elm.send('AT Z', 1500).catch(() => {});
    await this.delay(100);

    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H0',
      'AT AL',
      'AT AT 0',
      'AT ST 40',
      'AT SP 5',
      'AT IIA 10',
      'AT SH 81 10 F1'
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    logElmCloneWarningIfNeeded(this.elm);

    let initResp = '';
    const legacyV13 = !elmOpts.bypassKlineInit && isLegacyElmV13(this.elm);
    if (elmOpts.bypassKlineInit) {
      for (let attempt = 0; attempt < 2; attempt++) {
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
        break;
      }
    } else if (legacyV13) {
      this.elm.log('info', 'ELM327 v1.3 и ниже: пропуск AT FI (Микас), отправка 81...');
      for (let attempt = 0; attempt < 2; attempt++) {
        initResp = await this.elm.send('81', 2200).catch(() => '');
        if (!hasStoppedToken(initResp)) break;
        await this.delay(200);
      }
    } else {
      for (let attempt = 0; attempt < 2; attempt++) {
        initResp = await this.elm.send('AT FI', 2200).catch(() => '');
        if (!hasStoppedToken(initResp)) break;
        await this.delay(200);
      }
    }

    if (!this._isInitOk(initResp)) {
      throw new Error(
        `ЭБУ ${this.activeFamily.name} не ответил по K-Line (AT SP 5 / AT IIA 10 / AT FI). Проверьте зажигание.`
      );
    }

    // Идентификация прошивки (1A 91 / 1A 9A / 1A 80 / 21 80)
    for (const q of ['1A91', '1A9A', '1A80', '2180']) {
      const resp = await this.elm.send(q, 1200).catch(() => '');
      const cleanIdHex = _stripLeadingPending78(
        _cleanHex(stripDataErrorTail(resp).text),
        q.slice(0, 2)
      );
      const b = _hexToBytes(cleanIdHex);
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
      this.detectedMatch = match;
      if (this.requestedFamily === 'auto') {
        const resolved = _resolveMikasFamilyFromMatch(match, this.detectedFirmware);
        if (resolved && MIKAS_FAMILIES[resolved]) {
          this.activeFamily = MIKAS_FAMILIES[resolved];
        }
      }
    }

    const timing = this._getKlineTimingCmds();
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});

    this.isInitialized = true;
    this.elm.log(
      'info',
      `ЭБУ Микас определён: ${this.detectedMatch?.name || this.activeFamily.name} (прошивка: ${this.detectedFirmware || '—'})`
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
    await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});
    return true;
  }

  override isPureObd2(): boolean {
    return false;
  }

  override isNativeKline(): boolean {
    return true;
  }

  override getKeepAliveCommand(): string {
    return '3E01';
  }

  override getDisplayName(): string {
    return this.detectedMatch?.name || this.activeFamily.name || this.protocolName;
  }

  override getKlineReinitConfig(): { iiaCmd: string; initHeader: string } {
    return { iiaCmd: 'AT IIA 10', initHeader: 'AT SH 81 10 F1' };
  }

  private _sendKwp(cmd: string, timeoutMs = 1200): Promise<string> {
    return sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      delayFn: (ms) => this.delay(ms)
    });
  }

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    try {
      await this.elm.send('AT SH 82 10 F1', 400).catch(() => {});
      const r = await this._sendKwp('3E01', 700);
      await this._trackDesyncAndMaybeEnableHeaders(r, '3E');
      if (this._headersFallbackActive) {
        const parsed = parseKwpFrame(r);
        return (
          parsed.ok && (parsed.payloadHex.startsWith('7E') || parsed.payloadHex.startsWith('7F3E'))
        );
      }
      return _cleanHex(stripDataErrorTail(r).text).includes('7E');
    } catch {
      return false;
    } finally {
      await this.elm.send('AT SH 81 10 F1', 400).catch(() => {});
    }
  }

  async pollCycle(): Promise<TelemetryData | null> {
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const cmd =
      this.activeFamily.arch === 'mikas11' &&
      this.activeFamily.primaryPollCmd === '2107' &&
      !this._mikas11FallbackTo2101
        ? '2107'
        : '2101';

    let raw = await this._sendKwp(cmd, 1200);
    this._throwIfSecurityDenied(raw);

    if (cmd === '2107') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12') {
        this._mikas11FallbackTo2101 = true;
        raw = await this._sendKwp('2101', 1200);
        this._throwIfSecurityDenied(raw);
      }
    }

    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;

    const parsed =
      this.activeFamily.arch === 'mikas11'
        ? parseMikas11Frame2101(frameInput, { target: this.latestData })
        : parseMikas103Frame2101(frameInput, {
            variant: this.activeFamily.m103Variant || 'mikas103',
            target: this.latestData
          });
    if (!parsed) return null;
    this._lastFrame2101At = Date.now();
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

    if (this.activeFamily.arch === 'mikas11') {
      const raw = await this._sendKwp('2103', 1200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const frameInput = this._extractResponseForParser(raw);
      if (!frameInput) return null;
      const parsed = parseMikas11Frame2103(frameInput, { target: this.latestData });
      if (!parsed) return null;
      this._adcTick += 1;
      return this.latestData;
    }

    const cmd = this._mikas103FallbackTo2103 ? '2103' : '21E2';
    let raw = await this._sendKwp(cmd, 1200);
    this._throwIfSecurityDenied(raw);

    if (cmd === '21E2') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12' || _extractPayload(raw, 0x61) === null) {
        this._mikas103FallbackTo2103 = true;
        raw = await this._sendKwp('2103', 1200);
        this._throwIfSecurityDenied(raw);
      }
    }

    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseMikas103FrameAdc(frameInput, {
      variant: this.activeFamily.m103Variant || 'mikas103',
      target: this.latestData
    });
    if (!parsed) return null;
    this._adcTick += 1;
    return this.latestData;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send('AT SH 84 10 F1', 500).catch(() => {});
    try {
      let raw = await this.elm.send('1800FF00', 2200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
      if (hasStoppedToken(raw) && this.elm?.isConnected) {
        await this.delay(200);
        raw = await this.elm.send('1800FF00', 2200);
        this._throwIfSecurityDenied(raw);
      }
      const bytes =
        _extractPayload(raw, 0x58, this._headersFallbackActive) ||
        _extractPayload(raw, 0x57, this._headersFallbackActive);
      if (!bytes || bytes.length < 2) {
        const nrc = _extractNegativeNrc(raw, '18');
        if (nrc) {
          throw new Error(`ЭБУ Микас отклонил запрос ошибок (7F 18 ${nrc})`);
        }
        if (!raw || /NO\s*DATA|ERROR|UNABLE|STOPPED|\?/i.test(raw)) {
          throw new Error('ЭБУ Микас не ответил на запрос ошибок (проверьте зажигание)');
        }
        throw new Error(
          `Некорректный ответ ЭБУ Микас на запрос ошибок: ${String(raw).slice(0, 32) || 'пусто'}`
        );
      }
      const count = bytes[1];
      if (count === 0) return [];
      const brand: DtcBrand = this.detectedMatch?.brand || this.activeFamily.brand || 'gaz';
      const ecuLabel = this.detectedMatch?.name || this.activeFamily.name;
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
          desc: lookupCatalogDtc(code, { system: 'engine', brand }),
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
    await this.elm.send('AT SH 83 10 F1', 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 3500);
      this._throwIfSecurityDenied(raw);
      return _extractPayload(raw, 0x54, this._headersFallbackActive) !== null;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readEcuInfo(): Promise<EcuInfo> {
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    const regFamily =
      this.activeFamily.id === 'zaz_mikas76'
        ? VAZ_ECU_FAMILIES.zaz_mikas76
        : this.activeFamily.id === 'mikas_10_3'
          ? VAZ_ECU_FAMILIES.mikas_10_3
          : VAZ_ECU_FAMILIES.mikas_11;
    return {
      protocol: this.detectedMatch?.name || this.activeFamily.name,
      bus: 'K-Line KWP2000 (Fast Init, RADR=0x10)',
      vin: '—',
      calibrationId: this.detectedFirmware || '—',
      ecuName: this.detectedMatch?.name || this.activeFamily.name,
      ecuMeta:
        this.detectedMatch ||
        (regFamily
          ? {
              familyId: regFamily.id,
              brand: regFamily.brand,
              name: this.activeFamily.name,
              bus: 'KLINE',
              euroClass: regFamily.euroClass,
              throttleType: this.activeFamily.isElectronicThrottle ? 'electronic' : 'mechanical',
              confidence: 'low',
              matchedBy: 'busFallback'
            }
          : undefined),
      adapter: st
    };
  }

  getAdcProfile(): AdcProfileKind {
    return 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    return this.activeFamily.id;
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

  async runActuatorTest(
    testType: string,
    options?: {
      allowIdleCylinderBalance?: boolean;
      durationMs?: number;
      onSample?: (sample: TelemetryData) => boolean | undefined;
    } | null
  ): Promise<boolean> {
    const map = this.activeFamily.arch === 'mikas11' ? MIKAS11_ACTUATOR_MAP : MIKAS103_ACTUATOR_MAP;
    const item = map[testType];
    if (!item) {
      throw new Error(`Механизм «${testType}» не поддерживается ЭБУ ${this.activeFamily.name}`);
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
    try {
      const startHdr = this._headerForCmd(item.startCmd);
      const shStart = await this.elm.send(startHdr, 500);
      if (!_isAtOk(shStart)) {
        throw new Error(`Адаптер не подтвердил заголовок ${startHdr} (${shStart || 'пусто'})`);
      }
      activationAttempted = true;
      const resp = await this.elm.send(item.startCmd, 1800);
      try {
        this._throwIfSecurityDenied(resp);
      } catch (err) {
        activationRejected = true;
        throw err;
      }
      const nrc = _extractNegativeNrc(resp, '30');
      if (nrc) {
        activationRejected = true;
        throw new Error(`ЭБУ отклонил активацию «${item.name}» (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения активации «${item.name}» от ЭБУ`);
      }

      if (onSample) {
        const startAt = Date.now();
        while (!this._abortActuatorTest && this.elm.isConnected) {
          const remaining = holdDurationMs - (Date.now() - startAt);
          if (remaining <= 0) break;
          await this._delayInterruptible(Math.min(350, remaining));
          if (this._abortActuatorTest || !this.elm.isConnected) break;
          await this.elm.send('AT SH 81 10 F1', 400).catch(() => '');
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
          if (_hasPositiveSid(offResp, '30', '70', this._headersFallbackActive)) break;
        }
        await this.delay(60);
        const shRel = await this.elm.send(this._headerForCmd(item.releaseCmd), 500).catch(() => '');
        if (_isAtOk(shRel)) {
          await this.elm.send(item.releaseCmd, 1000).catch(() => '');
        }
      }
      if (this.elm?.isConnected) {
        await this.restoreBusConfig().catch(() => {});
      }
    }
  }

  private _buildRegulatorCmd(idHex: string, rawByte: number): { wireId: string; cmd: string } {
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const val = Math.max(0, Math.round(rawByte));

    if (this.activeFamily.arch === 'mikas103') {
      // Микас 7.6 / 10.3 / 11.4+: 2-байтный Big-Endian (41=РХХ, 42=обороты ХХ напрямую RPM, 51=КПА * 10)
      if (cleanId === '42') {
        const rpmVal = Math.min(0xffff, val * 10);
        return {
          wireId: '42',
          cmd: `304207${rpmVal.toString(16).toUpperCase().padStart(4, '0')}`
        };
      }
      if (cleanId === '43' || cleanId === '51') {
        const purgeVal = Math.min(1000, val * 10);
        return {
          wireId: '51',
          cmd: `305107${purgeVal.toString(16).toUpperCase().padStart(4, '0')}`
        };
      }
      const word = Math.min(0xffff, val);
      return {
        wireId: cleanId,
        cmd: `30${cleanId}07${word.toString(16).toUpperCase().padStart(4, '0')}`
      };
    }

    // Микас 11 (Евро-2 / Евро-3): 1-байтные уставки IOControl 30 <ID> 07 <val>
    // UI '41' (РХХ) -> 'C0' (РДВ %), UI '55' (дроссель E-Gas) -> 'C1'
    const wireId = cleanId === '41' ? 'C0' : cleanId === '55' ? 'C1' : cleanId;
    const byteHex = (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
    return { wireId, cmd: `30${wireId}07${byteHex}` };
  }

  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: M73SetpointOptions | null = null
  ): Promise<boolean> {
    if (options?.isCancelled?.()) return false;
    const { cmd } = this._buildRegulatorCmd(idHex, rawByte);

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
      this._throwIfSecurityDenied(resp);
      const nrc = _extractNegativeNrc(resp, '30');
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
      this.activeFamily.arch === 'mikas103'
        ? cleanId === '43'
          ? '51'
          : cleanId
        : cleanId === '41'
          ? 'C0'
          : cleanId === '55'
            ? 'C1'
            : cleanId;
    const cmd = `30${wireId}00`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500).catch(() => '');
      if (!_isAtOk(shResp)) return false;
      const resp = await this.elm.send(cmd, 1200);
      this._throwIfSecurityDenied(resp);
      return _hasPositiveSid(resp, '30', '70', this._headersFallbackActive);
    } finally {
      await this.restoreBusConfig();
    }
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  async resetWithInit(): Promise<M73ResetResult> {
    if (!this.elm?.isConnected) return 'failed';
    const wasInitialized = this.isInitialized;
    let dispatched = false;
    this._regulatorBusActive = false;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST FF', 500).catch(() => {});
      const shResp = await this.elm.send('AT SH 82 10 F1', 500);
      if (!_isAtOk(shResp)) return 'failed';
      if (!this.elm?.isConnected) return 'failed';
      dispatched = true;
      const resp = await this.elm.send('1101', 3500);
      this._throwIfSecurityDenied(resp);
      const nrc = _extractNegativeNrc(resp, '11');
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
      if (err instanceof MikasSecurityAccessError) throw err;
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
