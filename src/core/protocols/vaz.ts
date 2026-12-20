/**
 * VazExtendedProtocol & VazBodyScanner — поддержка массовых ЭБУ ВАЗ / LADA
 * (автоопределение по идентификатору прошивки, Январь 7.2, Bosch M7.9.7/M7.9.7+,
 * Итэлма М74 / М74 CAN, М75, М86, Bosch ME17.9.7) и диагностика кузовных блоков ВАЗ по K-Line
 * (ЭУР, АБС Bosch 8.0 / 8.1 / 9.0, SRS, Электропакет / ЦБКЭ).
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { lookupDtc as lookupCatalogDtc, VAZ_BODY_DTC_DICT } from '../dtc-catalog';
import {
  type ElmConnectionOptions,
  getActiveElmOptions,
  getSpacesAtCommand,
  normalizeElmOptions,
  resolveElmPollingTiming
} from '../elm-options';
import type {
  DiscoveredEcu,
  DtcCode,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ReadinessResult,
  Recorder2105Data,
  TelemetryData,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import {
  hasStoppedToken,
  isDesyncResponseForRequest,
  looksLikeKwpHeaderedFrame,
  parseKwpFrame,
  stripDataErrorTail
} from './kwp-frame';
import {
  ItelmaM73Protocol,
  type M73ActuatorRunOptions,
  type M73CycleConfig,
  type M73ParseOptions,
  type M73ResetResult,
  type M73SetpointOptions
} from './m73';
import { type EngineParamsInput, IsoTpParser } from './obd2';
import {
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  type VazBodyActuatorAction,
  type VazBodyActuatorRunOptions,
  type VazBodyActuatorRunResult,
  type VazBodyBrand,
  VazBodyFrameParsers,
  type VazBodyGroup,
  type VazBodyLiveData,
  type VazBodyModule,
  type VazBodyParamItem,
  type VazBodyParserKind,
  VazBodyScanner,
  type VazBodyScanResult
} from './vaz-body-modules';
import { VazCanFrameParsers, type VazCanResetResult, VazCanUdsProtocol } from './vaz-can-uds';
import {
  type DetectedVazBus,
  detectVazFamilyByFirmware,
  type EcuBrand,
  type EcuEuroClass,
  type EcuThrottleType,
  FIRMWARE_IDENT_RULES,
  type FirmwareIdentification,
  HARDWARE_IDENT_RULES,
  type IdentificationConfidence,
  type IdentifyFirmwareInput,
  identifyEcuFirmware,
  VAZ_ECU_FAMILIES,
  type VazBusKind,
  type VazEcuFamily
} from './vaz-firmware-registry';
import { isLegacyVazFamily, VazLegacyKlineProtocol, VazLegacyParsers } from './vaz-legacy-kline';

export type {
  DetectedVazBus,
  EcuBrand,
  EcuEuroClass,
  EcuThrottleType,
  FirmwareIdentification,
  IdentificationConfidence,
  IdentifyFirmwareInput,
  VazBodyActuatorAction,
  VazBodyActuatorRunOptions,
  VazBodyActuatorRunResult,
  VazBodyBrand,
  VazBodyGroup,
  VazBodyLiveData,
  VazBodyModule,
  VazBodyParamItem,
  VazBodyParserKind,
  VazBodyScanResult,
  VazBusKind,
  VazEcuFamily
};
export {
  detectVazFamilyByFirmware,
  FIRMWARE_IDENT_RULES,
  HARDWARE_IDENT_RULES,
  identifyEcuFirmware,
  VAZ_BODY_DTC_DICT,
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  VAZ_ECU_FAMILIES,
  VazBodyFrameParsers,
  VazBodyScanner,
  VazCanFrameParsers,
  VazCanUdsProtocol,
  VazLegacyKlineProtocol,
  VazLegacyParsers
};

interface VazIdentResult {
  bus: DetectedVazBus;
  firmware: string;
  raw: string;
  radr?: string;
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
function _s16be(hi: number, lo: number): number {
  const v = _u16be(hi, lo);
  return v > 32767 ? v - 65536 : v;
}

function _cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/SEARCHING\.\.\./gi, '')
    .replace(/BUS\s*INIT:[^\r\n]*/gi, '')
    .replace(/OK|NO\s*DATA|ERROR|\?|>/gi, '')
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

function _extractKwpPayload(
  rawResp: string | null | undefined,
  positiveSidByte: number,
  requireHeadered = false
): Uint8Array | null {
  if (requireHeadered) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < 2) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    return parsed.payloadBytes;
  }

  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < 2) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    return parsed.payloadBytes;
  }

  const clean = _cleanHex(stripped);
  if (!clean || clean.length < 4) return null;
  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  // Ищем SID строго по чётным границам байтов, чтобы шум/префикс на нечётном смещении не давал ложный null
  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      return _hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

function _parseKwpDtcs(
  rawResp: string | null | undefined,
  ecuName: string,
  lookupFn: (code: string) => string,
  requireHeadered = false
): DtcCode[] {
  const bytes =
    _extractKwpPayload(rawResp, 0x58, requireHeadered) ||
    _extractKwpPayload(rawResp, 0x57, requireHeadered);
  if (!bytes || bytes.length < 2) return [];
  const count = bytes[1];
  const dtcs: DtcCode[] = [];
  // Формат KWP2000 58 <count> [HI LO STATUS] × count
  for (let i = 2; i + 2 < bytes.length && dtcs.length < Math.max(count, 16); i += 3) {
    const b1 = bytes[i];
    const b2 = bytes[i + 1];
    const st = bytes[i + 2];
    if (b1 === 0 && b2 === 0) continue;
    const code = _formatDtc2Bytes(b1, b2);
    const isActive = (st & 0x60) !== 0 || (st & 0x01) !== 0;
    dtcs.push({
      code,
      desc: lookupFn(code),
      ecu: ecuName,
      statusByte: st,
      isActive,
      statusText: isActive ? 'Текущая (KWP)' : 'Сохранённая (KWP)'
    });
  }
  // Если формат 2-байтный (без statusByte, например 57 <cnt> [HI LO])
  if (dtcs.length === 0 && count > 0 && bytes.length >= 2 + count * 2) {
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      if (b1 === 0 && b2 === 0) continue;
      const code = _formatDtc2Bytes(b1, b2);
      dtcs.push({
        code,
        desc: lookupFn(code),
        ecu: ecuName,
        statusByte: 0x40,
        isActive: true,
        statusText: 'Сохранённая (KWP)'
      });
    }
  }
  return dtcs;
}

/**
 * Парсеры кадра KWP2000 21 01 для массовых K-Line ЭБУ ВАЗ (Январь 7.2, Bosch M7.9.7+, М74/М75/ME17.9.7).
 */
export const VazFrameParsers = {
  parseJ72Frame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 32 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    d.temp = _round1(b[10] - 40);
    d.targetLambda = _round3((b[11] * 0.057421874 + 7.35) / 14.7);
    d.throttle = b[12];
    d.rpm = b[13] * 40;
    d.idleRpm = b[14] * 10;
    d.iacSteps = b[15];
    // b[16] — желаемое положение РХХ (шаги)
    d.lambdaCorr = _round3(b[17] / 256 + 0.5);
    d.spark = _round1(_s8(b[18]) / 2);
    d.speed = b[19];
    d.voltage = _round2(5.2 + b[20] * 0.05);
    d.idleTarget = b[21] * 10;
    d.o2Volt = _round3((b[22] * 1.25) / 256);
    // b[23] — биты состояния ДК1
    d.injTime = _round2(_u16le(b[24], b[25]) / 125);
    d.maf = _round1(_u16le(b[26], b[27]) / 10);
    d.cycleAir = _round1(_u16le(b[28], b[29]) / 6);
    d.fuelRate = _round2(_u16le(b[30], b[31]) / 50);
    if (b.length >= 34) {
      const rawInst = _u16le(b[32], b[33]);
      d.fuelInst100 = rawInst === 0xffff ? 0 : _round2(rawInst / 128);
    }
    if (b.length >= 36) {
      d.ecuChecksum = _u16be(b[34], b[35]);
    }
    if (b.length >= 37) {
      d.intakeTemp = _round1(b[36] - 40);
    }
    if (d.rpm > 100 && d.maf > 0) {
      d.enginePower = _round2(d.maf / 3.49);
      d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
      d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
    } else {
      d.enginePower = 0;
      d.engineTorque = 0;
      d.dutyCycle = 0;
    }
    if (d.flags) {
      const f1 = b[4] || 0;
      const f2 = b[5] || 0;
      const o2Flags = b[23] || 0;
      d.flags.idle = (f1 & 0x02) !== 0;
      d.flags.fullLoad = (f1 & 0x04) !== 0;
      d.flags.fuelCut = (f1 & 0x08) !== 0;
      d.flags.lambda = (f1 & 0x10) !== 0;
      d.flags.knock = (f1 & 0x20) !== 0;
      d.flags.purgeActive = (f1 & 0x40) !== 0;
      d.flags.baseAdapt = (f1 & 0x80) !== 0;
      d.flags.fuelPump = (f2 & 0x01) !== 0;
      d.flags.fan1 = (f2 & 0x02) !== 0;
      d.flags.fan2 = (f2 & 0x04) !== 0;
      d.flags.mil = (f2 & 0x08) !== 0;
      d.flags.o2Ready = (o2Flags & 0x01) !== 0;
    }
    d.timestamp = Date.now();
    return d;
  },

  parseBosch797Frame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    // Bosch M7.9.7 / M7.9.7+ (Евро-2/Евро-3) и М73 делят единую побайтовую карту кадра 61 01
    const parsed = ItelmaM73Protocol.parseSharedFrame2101(rawResp, target);
    if (!parsed) return null;
    parsed.timestamp = Date.now();
    return parsed;
  },

  parseM74KlineFrame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    // Итэлма М74 / М75 K-Line 21 01 (ответ 61 01, Big-Endian)
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 35 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    d.dtcCount = b[2] || 0;
    d.voltage = _round2(b[3] / 10);
    d.temp = _round1(_u16be(b[4], b[5]) * 0.75 - 48);
    d.rpm = Math.round(_u16be(b[6], b[7]) * 0.25);
    d.speed = Math.round(b[8] * 1.25);
    d.spark = _round1(_s8(b[9]) * 0.75);
    d.injTime = _round2(_u16be(b[10], b[11]) * 0.00634);
    d.throttle = _round1((_u16be(b[12], b[13]) * 100) / 4096);
    d.frlLoad = _round2((_u16be(b[16], b[17]) * 75) / 3200);
    d.lambdaCorr = _round3(b[20] / 256 + 0.5);
    d.o2Volt = _round3(b[21] / 200);
    d.o2Volt2 = _round3(b[23] / 200);
    d.multAdapt = _round3(_u16be(b[24], b[25]) / 32768);
    d.altitudeFactor = _round3(b[26] / 64);
    d.targetLambda = _round3(_u16be(b[29], b[30]) / 32768);
    d.fuelRate = _round2(_u16be(b[33], b[34]) * 0.00215);
    if (b.length > 35) d.intakeTemp = _round1(b[35] * 0.75 - 48);
    if (b.length > 40) d.sparkRetard = _round1(_s8(b[40]) * 0.75);
    if (b.length > 41) d.idleTarget = b[41] * 10;
    if (b.length > 43) d.idleAdapt = _round2((_s16be(b[42], b[43]) * 100) / 32768);
    if (b.length > 45) d.maf = _round1(_u16be(b[44], b[45]) / 10);
    if (b.length > 47) d.idleTorqueI = _round2((_s16be(b[46], b[47]) * 100) / 32768);
    if (b.length > 49) d.idleTorquePD = _round2((_s16be(b[48], b[49]) * 100) / 32768);
    if (b.length > 50) d.tempAtStart = _round1(b[50] * 0.75 - 48);
    if (b.length > 51 && d.readiness) {
      const rd = b[51];
      d.readiness.cat = (rd & 0x01) !== 0;
      d.readiness.purge = (rd & 0x04) !== 0;
      d.readiness.o2 = (rd & 0x20) !== 0;
      d.readiness.o2Heater = (rd & 0x40) !== 0;
    }
    if (b.length > 54 && d.flags) {
      const f1 = b[54];
      const f2 = b.length > 55 ? b[55] : 0;
      d.flags.idle = (f1 & 0x01) !== 0;
      d.flags.fullLoad = (f1 & 0x02) !== 0;
      d.flags.acRequest = (f1 & 0x04) !== 0;
      d.flags.acAllowed = (f1 & 0x08) !== 0;
      d.flags.fuelPump = (f1 & 0x10) !== 0;
      d.flags.fan1 = (f1 & 0x20) !== 0;
      d.flags.fan2 = (f1 & 0x40) !== 0;
      d.flags.mil = (f1 & 0x80) !== 0;
      d.flags.knock = (f2 & 0x01) !== 0;
      d.flags.lambda = (f2 & 0x08) !== 0;
      d.flags.fuelCut = (f2 & 0x10) !== 0;
      d.flags.o2Ready = (f2 & 0x20) !== 0;
      d.flags.baseAdapt = (f2 & 0x40) !== 0;
      d.flags.purgeActive = (f2 & 0x80) !== 0;
    }
    if (b.length > 57) {
      const w56 = _u16be(b[56], b[57]);
      d.timeSinceReset = w56 * 6;
      d.timeSinceResetHours = _round1(w56 / 10);
    }
    if (b.length > 59) {
      d.ecuChecksum = _u16be(b[58], b[59]);
    }
    if (d.rpm > 100 && d.maf > 0) {
      d.cycleAir = _round1((d.maf * 8333.33) / d.rpm);
      d.enginePower = _round2(d.maf / 3.49);
      d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
      d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
    } else {
      d.cycleAir = 0;
      d.enginePower = 0;
      d.engineTorque = 0;
      d.dutyCycle = 0;
    }
    d.timestamp = Date.now();
    return d;
  },

  parseMe1797KlineFrame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    // Bosch ME17.9.7 K-Line 21 01 (ответ 61 01, Big-Endian)
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 50 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    d.rpm = Math.round(_u16be(b[2], b[3]) * 0.25);
    d.idleTarget = Math.round(_u16be(b[4], b[5]) * 0.25);
    d.temp = _round1(_u16be(b[8], b[9]) * 0.75 - 48);
    d.tempAtStart = _round1(b[10] * 0.75 - 48);
    d.intakeTemp = _round1(b[11] * 0.75 - 48);
    d.altitudeFactor = _round3(b[12] / 64);
    d.spark = _round1(_s8(b[13]) * 0.75);
    d.maf = _round1(_u16be(b[19], b[20]) / 10);
    d.throttle = _round2((_u16be(b[25], b[26]) * 100) / 4096);
    d.injTime = _round2(_u16be(b[27], b[28]) * 0.0064);
    d.frlLoad = _round2((_u16be(b[29], b[30]) * 3) / 128);
    d.calcLoad = _round1((_u16be(b[31], b[32]) * 3) / 64);
    d.idleAdapt = _round2((_s16be(b[35], b[36]) * 100) / 32768);
    d.targetLambda = _round3(_u16be(b[37], b[38]) / 32768);
    d.o2Volt = _round3(b[39] / 100);
    d.o2Volt2 = _round3(b[40] / 100);
    d.lambdaCorr = _round3(b[41] / 256 + 0.5);
    d.multAdapt = _round3(_u16be(b[42], b[43]) / 32768);
    d.airTargetIdle = _round2(_u16be(b[46], b[47]) / 640);
    d.voltage = _round2(b[49] / 10);
    if (b.length > 89) {
      d.sparkRetard = _round1(
        Math.max(0, -_s8(b[86]) * 0.75, -_s8(b[87]) * 0.75, -_s8(b[88]) * 0.75, -_s8(b[89]) * 0.75)
      );
    }
    if (b.length > 106) d.dtcCount = b[106];
    if (b.length > 109) d.speed = Math.round(_u16be(b[108], b[109]) / 128);
    if (b.length > 111) d.fuelRate = _round2(_u16be(b[110], b[111]) * 0.00215);
    if (d.flags) {
      const f48 = b[48] || 0;
      const f107 = b.length > 107 ? b[107] : 0;
      const f116 = b.length > 116 ? b[116] : 0;
      d.flags.idle = b.length > 107 ? (f107 & 0x08) !== 0 : (f48 & 0x01) !== 0;
      d.flags.fuelCut = (f107 & 0x10) !== 0;
      d.flags.fullLoad = (f107 & 0x20) !== 0;
      d.flags.lambda = (f48 & 0x01) !== 0;
      d.flags.o2Ready = (f48 & 0x02) !== 0;
      d.flags.fuelPump = (f116 & 0x01) !== 0;
      d.flags.fan1 = (f116 & 0x02) !== 0;
      d.flags.fan2 = (f116 & 0x04) !== 0;
      d.flags.mil = (f116 & 0x08) !== 0;
    }
    if (d.rpm > 100 && d.maf > 0) {
      d.cycleAir = _round1((d.maf * 8333.33) / d.rpm);
      d.enginePower = _round2(d.maf / 3.49);
      d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
      d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
    } else {
      d.cycleAir = 0;
      d.enginePower = 0;
      d.engineTorque = 0;
      d.dutyCycle = 0;
    }
    d.timestamp = Date.now();
    return d;
  }
};

/**
 * Универсальный протокол ЭБУ ВАЗ/LADA (автоопределение + K-Line Я7.2/B797/M74/M75/ME17.9.7 + CAN M74C/M86/M75/ME17).
 */
export class VazExtendedProtocol extends BaseProtocol {
  static VAZ_ECU_FAMILIES = VAZ_ECU_FAMILIES;
  static VAZ_BODY_MODULES = VAZ_BODY_MODULES;
  static detectVazFamilyByFirmware = detectVazFamilyByFirmware;
  static identifyEcuFirmware = identifyEcuFirmware;
  static VazFrameParsers = VazFrameParsers;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  ecuFamily: string;
  detectedFamily: VazEcuFamily | null = null;
  detectedMatch: FirmwareIdentification | null = null;
  detectedFirmware = '';
  detectedHardwareId = '';
  detectedBus: DetectedVazBus = 'KLINE';
  _canDelegate: VazCanUdsProtocol | null = null;
  _legacyDelegate: VazLegacyKlineProtocol | null = null;
  _m73Delegate: ItelmaM73Protocol | null = null;
  _sharedM73: ItelmaM73Protocol | null = null;
  _m73Parser: ItelmaM73Protocol | null = null;
  _lastFrame2101At = 0;
  _abortActuatorTest = false;
  _headersFallbackActive = false;
  _desyncResponseCount = 0;
  _elmOptionsOverride: Partial<ElmConnectionOptions> | null = null;

  constructor(
    elm: ElmTransportLike,
    profile: Partial<VehicleProfile> | null = null,
    options?: { elmOptions?: Partial<ElmConnectionOptions> | null } | null
  ) {
    super(elm, {
      id: profile?.id || 'vaz_auto',
      name: profile?.name || 'ВАЗ / LADA — Автоопределение ЭБУ'
    });
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this.profile = {
      id: profile?.id || 'vaz_auto',
      name: profile?.name || 'ВАЗ / LADA — Автоопределение ЭБУ',
      ecuFamily: profile?.ecuFamily || 'auto',
      ...profile
    };
    this.ecuFamily = this.profile.ecuFamily || 'auto';
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      obd2: true,
      vazBodyScan: true
    });
  }

  _getElmOptions(): ElmConnectionOptions {
    const active = getActiveElmOptions();
    if (!this._elmOptionsOverride) return active;
    return normalizeElmOptions({ ...active, ...this._elmOptionsOverride });
  }

  _getKlineTimingCmds(defaultSt = 'AT ST 19'): {
    atCmd: string;
    stCmd: string;
    customTiming: boolean;
  } {
    return resolveElmPollingTiming(this._getElmOptions(), {
      atCmd: 'AT AT 2',
      stCmd: defaultSt,
      fixedAutoStCmd: 'AT ST 32'
    });
  }

  async _trackDesyncAndMaybeEnableHeaders(rawResp: string, reqSidHex: string): Promise<boolean> {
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
      `KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа подряд на SID ${reqSidHex} (ВАЗ K-Line) — включён AT H1 с ручным разбором KWP-заголовка и КС`,
      {
        event: 'KWP_ATH1_FALLBACK',
        reqSid: reqSidHex,
        sample: String(rawResp || '').slice(0, 64)
      }
    );
    return true;
  }

  _isKlineInitResponseOk(resp: string | null | undefined, radr = '10'): boolean {
    const clean = String(resp || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!clean) return false;
    if (/ERROR|NODATA|UNABLE|\?|STOPPED|BUSBUSY|FBERROR/.test(clean)) return false;
    return clean.includes('OK') || clean.includes('C1') || clean.includes(`81${radr}F1`);
  }

  async _tryKlineIdent(radr = '10'): Promise<VazIdentResult | null> {
    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const targetAddr = String(radr || '10').toUpperCase();
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H0',
      'AT AL',
      'AT AT 0',
      'AT ST 40',
      'AT SP 5',
      `AT IIA ${targetAddr}`,
      `AT SH 81 ${targetAddr} F1`
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }

    let initResp = '';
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
    } else {
      for (let attempt = 0; attempt < 2; attempt++) {
        initResp = await this.elm.send('AT FI', 2200).catch(() => '');
        if (!hasStoppedToken(initResp)) break;
        await this.delay(200);
      }
    }

    if (!this._isKlineInitResponseOk(initResp, targetAddr)) {
      return null;
    }
    for (const q of ['1A91', '1A9A', '1A80', '2180']) {
      const resp = await this.elm.send(q, 1200).catch(() => '');
      const b = _hexToBytes(stripDataErrorTail(resp).text);
      if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
        const ascii = _bytesToAscii(b, 2);
        if (ascii.length >= 3) {
          return { bus: 'KLINE', firmware: ascii, raw: resp, radr: targetAddr };
        }
      }
    }
    return { bus: 'KLINE', firmware: '', raw: initResp, radr: targetAddr };
  }

  async _tryCanIdent(): Promise<VazIdentResult | null> {
    const spacesCmd = getSpacesAtCommand(this._getElmOptions());
    // Явная настройка CAN Flow Control ВАЗ (избавляет от проблем клонов ELM327 на М74 CAN / М86)
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT AL',
      'AT D0',
      'AT SP 6',
      'AT SH 7E0',
      'AT FCSH 7E0',
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CRA 7E8',
      'AT CAF 1'
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    for (const q of ['220091', '22009A', '0904']) {
      const resp = await this.elm.send(q, 1400).catch(() => '');
      if (!resp || /NO\s*DATA|ERROR|UNABLE|\?/i.test(resp)) continue;
      const map = IsoTpParser.parse(resp, 'CAN_11BIT', q.slice(0, 2));
      for (const bytes of map.values()) {
        if (bytes.length > 4 && (bytes[0] === 0x62 || bytes[0] === 0x49)) {
          const ascii = _bytesToAscii(bytes, 3);
          if (ascii.length >= 3) {
            return { bus: 'CAN', firmware: ascii, raw: resp };
          }
        }
      }
    }
    return null;
  }

  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this._canDelegate = null;
    this._legacyDelegate = null;
    this._m73Delegate = null;
    this._m73Parser = null;
    this.detectedFamily = null;
    this.detectedMatch = null;
    this.detectedFirmware = '';
    this.detectedHardwareId = '';
    this._headersFallbackActive = false;
    this._desyncResponseCount = 0;
    this.latestData = BaseProtocol.createEmptyData();
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      obd2: true,
      vazBodyScan: true
    });

    await this.elm.send('AT Z', 1500).catch(() => {});
    await this.delay(100);

    const requested =
      this.ecuFamily && this.ecuFamily !== 'auto' ? VAZ_ECU_FAMILIES[this.ecuFamily] : null;

    if (requested && requested.bus === 'CAN') {
      const canId = await this._tryCanIdent();
      this.detectedFamily = requested;
      this.detectedBus = 'CAN';
      this.detectedFirmware = canId?.firmware || '';
      this.detectedMatch = identifyEcuFirmware({
        softwareId: this.detectedFirmware,
        busHint: 'CAN'
      }) || {
        familyId: requested.id,
        brand: requested.brand,
        name: requested.name,
        bus: requested.bus,
        euroClass: requested.euroClass,
        throttleType: requested.throttleType,
        confidence: 'low',
        matchedBy: 'busFallback'
      };
    } else if (requested && requested.bus === 'KLINE') {
      const targetRadr = requested.radr || '10';
      const klId = await this._tryKlineIdent(targetRadr);
      if (!klId) {
        throw new Error(`ЭБУ ${requested.name} не ответил по K-Line (RADR=${targetRadr}, AT FI)`);
      }
      this.detectedFamily = requested;
      this.detectedBus = 'KLINE';
      this.detectedFirmware = klId.firmware || '';
      this.detectedMatch = identifyEcuFirmware({
        softwareId: this.detectedFirmware,
        busHint: 'KLINE'
      }) || {
        familyId: requested.id,
        brand: requested.brand,
        name: requested.name,
        bus: requested.bus,
        euroClass: requested.euroClass,
        throttleType: requested.throttleType,
        confidence: 'low',
        matchedBy: 'busFallback'
      };
    } else {
      // Автоопределение или CAN_OR_KLINE (М75 / ME17.9.7 / Авто ВАЗ, включая MP7.0 RADR=11)
      const preferCan = Boolean(requested && requested.protocolCode === '6');
      let ident = preferCan ? await this._tryCanIdent() : await this._tryKlineIdent('10');
      if (!ident) {
        ident = preferCan ? await this._tryKlineIdent('10') : await this._tryCanIdent();
      }
      if (!ident && !requested) {
        ident = await this._tryKlineIdent('11');
      }
      if (!ident) {
        throw new Error(
          'ЭБУ ВАЗ/LADA не обнаружен ни по K-Line (10/11/F1), ни по CAN (7E0/7E8). Проверьте зажигание.'
        );
      }
      this.detectedBus = ident.bus;
      this.detectedFirmware = ident.firmware || '';
      const registryMatch = identifyEcuFirmware({
        softwareId: ident.firmware,
        busHint: ident.bus
      });
      if (registryMatch && VAZ_ECU_FAMILIES[registryMatch.familyId]) {
        this.detectedMatch = registryMatch;
        this.detectedFamily = VAZ_ECU_FAMILIES[registryMatch.familyId];
      } else {
        const fallbackFam =
          requested ||
          (ident.radr === '11'
            ? VAZ_ECU_FAMILIES.vaz_mp70
            : ident.bus === 'CAN'
              ? VAZ_ECU_FAMILIES.vaz_m86
              : VAZ_ECU_FAMILIES.vaz_m74);
        this.detectedFamily = fallbackFam;
        this.detectedMatch = {
          familyId: fallbackFam.id,
          brand: fallbackFam.brand,
          name: fallbackFam.name,
          bus: ident.bus,
          euroClass: fallbackFam.euroClass,
          throttleType: fallbackFam.throttleType,
          confidence: 'low',
          matchedBy: 'busFallback'
        };
      }
    }

    // Для CAN-блоков ВАЗ (М74 CAN / MAP, М86, М75 CAN, ME17.9.7 CAN) поднимаем нативный VazCanUdsProtocol
    // (с зондированием 22 00 01 и прозрачным fallback на Obd2Protocol)
    if (this.detectedBus === 'CAN') {
      this._canDelegate = new VazCanUdsProtocol(this.elm, {
        id: this.detectedFamily.id,
        name: this.detectedFamily.name,
        ecuFamily: this.detectedFamily.id,
        firmwareId: this.detectedFirmware,
        hardwareId: this.detectedHardwareId,
        detectedMatch: this.detectedMatch,
        udsEcus: [
          { tx: '7E0', rx: '7E8', name: `Двигатель ВАЗ (${this.detectedFamily.name})` },
          { tx: '7E1', rx: '7E9', name: 'АКПП / АМТ ВАЗ' },
          { tx: '7E3', rx: '7EB', name: 'АБС Bosch 9.0 CAN' },
          { tx: '7E5', rx: '7ED', name: 'SRS Takata CAN' }
        ],
        customPids: this.profile.customPids || []
      });
      this._canDelegate.delay = this.delay.bind(this);
      await this._canDelegate.initEcu();
      if (
        this._canDelegate.isMapVariant &&
        this.detectedFamily.id === 'vaz_m74_can' &&
        VAZ_ECU_FAMILIES.vaz_m74_can_map
      ) {
        this.detectedFamily = VAZ_ECU_FAMILIES.vaz_m74_can_map;
      }
      this.latestData = this._canDelegate.latestData;
      this._lastFrame2101At = this._canDelegate._lastFrame2101At;
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        ...this._canDelegate.capabilities,
        vazBodyScan: true
      });
    } else if (this.detectedFamily.id === 'vaz_m73' || this.detectedFamily.id === 'vaz_b797') {
      // Для М73 и Bosch M7.9.7/M7.9.7+ делегируем весь функционал (21 01, АЦП 21 03, ИМ 30, регуляторы, 21 05, 11 01) ItelmaM73Protocol
      const m73 = this._sharedM73 || new ItelmaM73Protocol(this.elm);
      if (m73.elm !== this.elm) m73.elm = this.elm;
      m73.delay = this.delay.bind(this);
      m73.singleFrameSuffixSupported = null;
      m73._2101SuffixVerified = false;
      m73._useStableSuffixTiming = false;
      m73._crRepeatSupported = null;
      m73._lastFastCmd = null;
      m73._lastParsedProbe = null;
      m73._regulatorBusActive = false;
      m73._busConfigDirty = false;
      m73._headersFallbackActive = false;
      m73._desyncResponseCount = 0;
      const m73Timing = this._getKlineTimingCmds('AT ST 10');
      for (const fastCmd of ['AT SW 00', 'AT H0', m73Timing.atCmd, m73Timing.stCmd]) {
        await this.elm.send(fastCmd, 500).catch(() => {});
      }
      m73.isInitialized = true;
      this._m73Delegate = m73;
      this._m73Parser = m73;
      this.latestData = m73.latestData;
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        ...m73.capabilities,
        vazBodyScan: true
      });
    } else if (isLegacyVazFamily(this.detectedFamily.id)) {
      // Ранние K-Line ЭБУ ВАЗ (Я5.1 / VS5.1 / Bosch M1.5.4 / Я7.2 / Bosch MP7.0 RADR=0x11)
      const legacy = new VazLegacyKlineProtocol(this.elm, {
        id: this.detectedFamily.id,
        name: this.detectedFamily.name,
        ecuFamily: this.detectedFamily.id,
        firmwareId: this.detectedFirmware,
        hardwareId: this.detectedHardwareId,
        detectedMatch: this.detectedMatch,
        elmOptions: this._elmOptionsOverride
      });
      legacy.delay = this.delay.bind(this);
      await legacy.initEcu({ skipFastInit: true });
      this._legacyDelegate = legacy;
      this.latestData = legacy.latestData;
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        ...legacy.capabilities,
        vazBodyScan: true
      });
    } else {
      this.capabilities.freezeFrame = false;
      this.capabilities.readiness = false;
      this.capabilities.mode06 = false;
      this.capabilities.canScan = false;
      this.capabilities.udsScan = false;
      // K-Line ускоренный тайминг (или пользовательские опции ELM327)
      const klTiming = this._getKlineTimingCmds('AT ST 19');
      await this.elm.send(klTiming.atCmd, 500).catch(() => {});
      await this.elm.send(klTiming.stCmd, 500).catch(() => {});
    }

    this.isInitialized = true;
    this.elm.log(
      'info',
      `ВАЗ ЭБУ определён: ${this.detectedFamily.name} [${this.detectedBus}] прошивка: ${this.detectedFirmware || '—'}`
    );
    return true;
  }

  setEngineParams(params: EngineParamsInput): void {
    if (this._canDelegate) {
      this._canDelegate.setEngineParams(params);
    }
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    if (this._canDelegate) return this._canDelegate.stopSession();
    if (this._legacyDelegate) return this._legacyDelegate.stopSession();
    if (this._m73Delegate) {
      await this._m73Delegate.stopSession();
      return true;
    }
    if (this.elm?.isConnected) {
      await this.elm.send('AT PC', 400).catch(() => {});
    }
    return true;
  }

  async checkEcuAlive(): Promise<boolean> {
    if (this._canDelegate) return this._canDelegate.checkEcuAlive();
    if (this._legacyDelegate) {
      const ok = await this._legacyDelegate.checkEcuAlive();
      this._headersFallbackActive = this._legacyDelegate._headersFallbackActive;
      return ok;
    }
    if (this._m73Delegate) return this._m73Delegate.checkEcuAlive();
    try {
      const r = await this.elm.send('3E', 600);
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
    }
  }

  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    if (this._canDelegate) {
      const d = await this._canDelegate.pollCycle(activeSensorIds);
      if (d) {
        this.latestData = d;
        this._lastFrame2101At = this._canDelegate._lastFrame2101At || Date.now();
      }
      return d;
    }
    if (this._legacyDelegate) {
      const d = await this._legacyDelegate.pollCycle();
      this._headersFallbackActive = this._legacyDelegate._headersFallbackActive;
      if (d) {
        this.latestData = d;
        this._lastFrame2101At = this._legacyDelegate._lastFrame2101At || Date.now();
      }
      return d;
    }
    if (this._m73Delegate) {
      const d = await this._m73Delegate.pollCycle();
      if (d) this.latestData = this._m73Delegate.latestData;
      return d;
    }
    const raw = await this.elm.send('2101', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');

    let frameInput = raw;
    if (this._headersFallbackActive) {
      const parsedHdr = parseKwpFrame(raw);
      if (!parsedHdr.ok) return null;
      frameInput = parsedHdr.payloadHex;
    } else {
      const { text: stripped, hadDataError } = stripDataErrorTail(raw);
      if (hadDataError) {
        if (looksLikeKwpHeaderedFrame(raw)) {
          const parsedHdr = parseKwpFrame(raw);
          if (!parsedHdr.ok) return null;
          frameInput = parsedHdr.payloadHex;
        } else {
          frameInput = stripped;
        }
      }
    }

    const famId = this.detectedFamily?.id || this.ecuFamily;
    let parsed: TelemetryData | null = null;
    if (famId === 'vaz_j72') {
      parsed = VazFrameParsers.parseJ72Frame2101(frameInput, this.latestData);
    } else if (famId === 'vaz_b797') {
      parsed = VazFrameParsers.parseBosch797Frame2101(frameInput, this.latestData);
    } else if (famId === 'vaz_me1797') {
      parsed = VazFrameParsers.parseMe1797KlineFrame2101(frameInput, this.latestData);
    } else if (famId === 'vaz_m73') {
      if (!this._m73Parser) {
        this._m73Parser = new ItelmaM73Protocol(this.elm);
      }
      parsed = this._m73Parser.parseFrame2101(frameInput);
      if (parsed) Object.assign(this.latestData, parsed);
    } else {
      parsed = VazFrameParsers.parseM74KlineFrame2101(frameInput, this.latestData);
    }
    return parsed ? this.latestData : null;
  }

  async restoreBusConfig(): Promise<boolean> {
    if (this._canDelegate) {
      return this._canDelegate.restoreBusConfig();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.restoreBusConfig();
    }
    if (this._m73Delegate) {
      return this._m73Delegate.restoreBusConfig();
    }
    if (!this.elm?.isConnected) return false;
    const timing = this._getKlineTimingCmds('AT ST 19');
    await this.elm.send(this._headersFallbackActive ? 'AT H1' : 'AT H0', 500).catch(() => {});
    await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});
    return true;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    if (this._canDelegate) return this._canDelegate.readDtcCodes();
    if (this._legacyDelegate) {
      const dtcs = await this._legacyDelegate.readDtcCodes();
      this._headersFallbackActive = this._legacyDelegate._headersFallbackActive;
      return dtcs;
    }
    if (this._m73Delegate) return this._m73Delegate.readDtcCodes();
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send('AT SH 84 10 F1', 500).catch(() => {});
    try {
      let raw = await this.elm.send('1800FF00', 2200);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
      if (hasStoppedToken(raw) && this.elm?.isConnected) {
        this.elm.log(
          'warn',
          'Адаптер вернул STOPPED на запрос DTC ВАЗ, мягкий повтор через 200мс...'
        );
        await this.delay(200);
        if (this.elm?.isConnected) {
          raw = await this.elm.send('1800FF00', 2200);
          await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
        }
      }
      const ecuLabel = this.detectedMatch?.name || this.detectedFamily?.name || 'ВАЗ ЭБУ';
      const brand = this.detectedMatch?.brand || this.detectedFamily?.brand || 'vaz';
      return _parseKwpDtcs(
        raw,
        ecuLabel,
        (c) => lookupCatalogDtc(c, { system: 'engine', brand }),
        this._headersFallbackActive
      );
    } finally {
      await this.restoreBusConfig();
    }
  }

  async clearDtcCodes(): Promise<boolean> {
    if (this._canDelegate) return this._canDelegate.clearDtcCodes();
    if (this._legacyDelegate) return this._legacyDelegate.clearDtcCodes();
    if (this._m73Delegate) return this._m73Delegate.clearDtcCodes();
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send('AT SH 83 10 F1', 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 2500);
      return _extractKwpPayload(raw, 0x54, this._headersFallbackActive) !== null;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readEcuInfo(): Promise<EcuInfo> {
    if (this._canDelegate) {
      const info = await this._canDelegate.readEcuInfo();
      info.ecuName = this.detectedMatch?.name || this.detectedFamily?.name || info.ecuName;
      if (this.detectedFirmware && (!info.calibrationId || info.calibrationId === '—')) {
        info.calibrationId = this.detectedFirmware;
      }
      if (this.detectedHardwareId && !info.hardwareId) {
        info.hardwareId = this.detectedHardwareId;
      }
      info.ecuMeta =
        this.detectedMatch ||
        identifyEcuFirmware({
          softwareId: info.calibrationId,
          hardwareId: info.hardwareId,
          busHint: 'CAN'
        }) ||
        undefined;
      return info;
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.readEcuInfo();
    }
    if (this._m73Delegate) {
      const info = await this._m73Delegate.readEcuInfo();
      if (this.detectedFamily?.name && info.ecuName === 'Итэлма / Автэл М73') {
        info.ecuName = this.detectedMatch?.name || this.detectedFamily.name;
      }
      if (this.detectedFirmware && (!info.calibrationId || info.calibrationId === '—')) {
        info.calibrationId = this.detectedFirmware;
      }
      if (this.detectedHardwareId && !info.hardwareId) {
        info.hardwareId = this.detectedHardwareId;
      }
      info.ecuMeta =
        info.ecuMeta ||
        this.detectedMatch ||
        identifyEcuFirmware({
          softwareId: info.calibrationId,
          hardwareId: info.hardwareId,
          busHint: 'KLINE'
        }) ||
        undefined;
      return info;
    }
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    const busLabel =
      this.detectedMatch?.bus === 'KLINE_9600_RAW'
        ? 'K-Line 9600 бод (RAW)'
        : this.detectedBus === 'CAN'
          ? 'CAN 11-bit (500 кбод)'
          : 'K-Line KWP2000 (Fast Init)';
    return {
      protocol: this.detectedFamily?.name || this.profile.name,
      bus: busLabel,
      vin: '—',
      calibrationId: this.detectedFirmware || '—',
      hardwareId: this.detectedHardwareId || undefined,
      ecuName: this.detectedMatch?.name || this.detectedFamily?.name || 'ВАЗ ЭБУ',
      ecuMeta: this.detectedMatch || undefined,
      adapter: st
    };
  }

  private _requireM73Delegate(featureLabel: string): ItelmaM73Protocol {
    if (!this._m73Delegate) {
      throw new Error(`${featureLabel} доступны только для ЭБУ М73 и Bosch M7.9.7+`);
    }
    return this._m73Delegate;
  }

  sendRawFrame(target = '2101'): Promise<string> {
    return this._requireM73Delegate('Кадры 21 01 / 21 03').sendRawFrame(target);
  }

  cleanRawHex(rawStr: unknown): string {
    return this._m73Delegate
      ? this._m73Delegate.cleanRawHex(rawStr)
      : _cleanHex(String(rawStr || ''));
  }

  isRawFrameValidForPipeline(target = '2101', rawOrCleanHex = '', preCleaned = false): boolean {
    return this._m73Delegate
      ? this._m73Delegate.isRawFrameValidForPipeline(target, rawOrCleanHex, preCleaned)
      : false;
  }

  async commitRawFrame(
    target = '2101',
    raw = '',
    preCleanedHex: string | null = null
  ): Promise<TelemetryData | null> {
    const m73 = this._requireM73Delegate('Кадры 21 01 / 21 03');
    const data = await m73.commitRawFrame(target, raw, preCleanedHex);
    if (data) this.latestData = m73.latestData;
    return data;
  }

  async readConfiguredCycle(
    configOrFrame: string | M73CycleConfig = '2101'
  ): Promise<TelemetryData | null> {
    const m73 = this._requireM73Delegate('Кадры 21 01 / 21 03');
    const data = await m73.readConfiguredCycle(configOrFrame);
    if (data) this.latestData = m73.latestData;
    return data;
  }

  parseFrame2101(
    rawStr: string,
    preCleanedHex: string | null = null,
    options: M73ParseOptions | null = null
  ): TelemetryData | null {
    return this._m73Delegate
      ? this._m73Delegate.parseFrame2101(rawStr, preCleanedHex, options)
      : VazFrameParsers.parseBosch797Frame2101(rawStr, options?.target ?? null);
  }

  parseFrame2103(rawStr: string, preCleanedHex: string | null = null): TelemetryData | null {
    const m73 = this._requireM73Delegate('АЦП (21 03)');
    const data = m73.parseFrame2103(rawStr, preCleanedHex);
    if (data) this.latestData = m73.latestData;
    return data;
  }

  getAdcProfile(): AdcProfileKind {
    if (this._canDelegate) return this._canDelegate.getAdcProfile();
    if (this._legacyDelegate) return this._legacyDelegate.getAdcProfile();
    return 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    if (this._canDelegate) return this._canDelegate.getActuatorFamilyId();
    if (this._legacyDelegate) return this._legacyDelegate.getActuatorFamilyId();
    return this.detectedFamily?.id || this.ecuFamily || 'vaz_m73';
  }

  async pollAdcCycle(): Promise<TelemetryData | null> {
    if (this._canDelegate?.nativeUdsActive) {
      const d = await this._canDelegate.pollAdcCycle();
      if (d) {
        this.latestData = d;
        this._lastFrame2101At = this._canDelegate._lastFrame2101At;
      }
      return d;
    }
    if (this._legacyDelegate) {
      const d = await this._legacyDelegate.pollAdcCycle();
      if (d) this.latestData = d;
      return d;
    }
    return null;
  }

  readRecorder2105(): Promise<Recorder2105Data> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.readRecorder2105();
    }
    return this._requireM73Delegate('Регистратор (21 05)').readRecorder2105();
  }

  runActuatorTest(
    testType: string,
    options: (M73ActuatorRunOptions & { skipSafetyRead?: boolean }) | null = null
  ): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      this._canDelegate._abortActuatorTest = this._abortActuatorTest;
      return this._canDelegate.runActuatorTest(testType, options);
    }
    if (this._legacyDelegate) {
      this._legacyDelegate._abortActuatorTest = this._abortActuatorTest;
      return this._legacyDelegate.runActuatorTest(testType, options);
    }
    return this._requireM73Delegate('Тесты ИМ (30)').runActuatorTest(testType, options);
  }

  setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: M73SetpointOptions | null = null
  ): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.setActuatorSetpoint(idHex, rawByte, options);
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.setActuatorSetpoint(idHex, rawByte, options);
    }
    return this._requireM73Delegate('Регуляторы (30)').setActuatorSetpoint(idHex, rawByte, options);
  }

  releaseActuatorControl(idHex: string): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.releaseActuatorControl(idHex);
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.releaseActuatorControl(idHex);
    }
    return this._requireM73Delegate('Регуляторы (30)').releaseActuatorControl(idHex);
  }

  restoreRegulatorBusConfig(): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.restoreRegulatorBusConfig();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.restoreRegulatorBusConfig();
    }
    return this._requireM73Delegate('Регуляторы (30)').restoreRegulatorBusConfig();
  }

  resetController(): Promise<VazCanResetResult> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.resetController();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.resetWithInit();
    }
    return this._requireM73Delegate('Сброс контроллера (11 01)').resetWithInit();
  }

  resetWithInit(): Promise<M73ResetResult> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.resetWithInit();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.resetWithInit();
    }
    return this._requireM73Delegate('Сброс ЭБУ (11 01)').resetWithInit();
  }

  async readReadinessMonitors(): Promise<ReadinessResult> {
    if (this._canDelegate) return this._canDelegate.readReadinessMonitors();
    throw new Error('Мониторы готовности OBD-II (01 01) доступны для CAN-блоков ВАЗ');
  }

  async readMode06Tests(): Promise<Mode06TestResult[]> {
    if (this._canDelegate) return this._canDelegate.readMode06Tests();
    throw new Error('Тесты Mode 06 доступны для CAN-блоков ВАЗ');
  }

  async readFreezeFrame(): Promise<FreezeFrameResult> {
    if (this._canDelegate) return this._canDelegate.readFreezeFrame();
    throw new Error('Стоп-кадр OBD-II (Mode 02) доступен для CAN-блоков ВАЗ');
  }

  async scanSupportedEcus(): Promise<DiscoveredEcu[]> {
    if (this._canDelegate) return this._canDelegate.scanSupportedEcus();
    return [];
  }
}
