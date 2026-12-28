/**
 * VazExtendedProtocol & VazBodyScanner — поддержка массовых ЭБУ ВАЗ / LADA
 * (автоопределение по идентификатору прошивки, Январь 7.2, Bosch M7.9.7/M7.9.7+,
 * Итэлма М74 / М74 CAN, М75, М86, Bosch ME17.9.7) и диагностика кузовных блоков ВАЗ по K-Line
 * (ЭУР, АБС Bosch 8.0 / 8.1 / 9.0, SRS, Электропакет / ЦБКЭ).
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
  DiscoveredEcu,
  DtcCode,
  EcuFlagKey,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ProtocolCapabilities,
  ReadinessResult,
  Recorder2105Data,
  TelemetryData,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import {
  bytesToAscii as _bytesToAscii,
  cleanElmHex as _cleanHex,
  formatDtc2Bytes as _formatDtc2Bytes,
  hexToBytes as _hexToBytes,
  isAtOk as _isAtOk,
  round1 as _round1,
  round2 as _round2,
  round3 as _round3,
  s8 as _s8,
  s16beBytes as _s16be,
  stripLeadingPending78 as _stripLeadingPending78,
  u16beBytes as _u16be,
  u16leBytes as _u16le
} from './hex-utils';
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
import {
  buildKlineReadinessResult,
  ItelmaM73Protocol,
  type M73ActuatorRunOptions,
  type M73CycleConfig,
  type M73ParseOptions,
  type M73ResetResult,
  type M73SetpointOptions
} from './m73';
import { type EngineParamsInput, IsoTpParser } from './obd2';
import {
  VAZ_CAN_220001_CUSTOM_PIDS,
  VAZ_CAN_220002_CUSTOM_PIDS,
  VAZ_CAN_220007_CUSTOM_PIDS,
  VazCanFrameParsers,
  type VazCanResetResult,
  VazCanUdsProtocol
} from './vaz-can-uds';
import {
  classifyEms31xxVariant,
  EMS3120_ACTUATOR_MAP,
  EMS3132_ACTUATOR_MAP,
  type Ems31xxConcreteVariant,
  Ems31xxFrameParsers,
  type Ems31xxIdentInfo,
  type Ems31xxResetResult,
  type Ems31xxTelemetryMode,
  type Ems31xxTransportMode,
  type Ems31xxVariant,
  type Ems312xPollGroupId,
  type Ems312xPollPreset,
  VazEms31xxProtocol
} from './vaz-ems31xx';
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
  isUazMe17Family,
  isUazMe17KlineMapFamily,
  isUazMe17Shift2Family,
  isVazMe17Family,
  VAZ_ECU_FAMILIES,
  type VazBusKind,
  type VazEcuFamily
} from './vaz-firmware-registry';
import {
  getLegacyVazBuiltInCustomPids,
  getLegacyVazExtraFlagKeys,
  getLegacyVazExtraSensorIds,
  isLegacyVazFamily,
  parseJ72Frame2104,
  VazLegacyKlineProtocol,
  VazLegacyParsers
} from './vaz-legacy-kline';
import { readKlineRecorder2105 } from './vaz-recorder';

export type {
  DetectedVazBus,
  EcuBrand,
  EcuEuroClass,
  EcuThrottleType,
  Ems31xxConcreteVariant,
  Ems31xxIdentInfo,
  Ems31xxResetResult,
  Ems31xxTelemetryMode,
  Ems31xxTransportMode,
  Ems31xxVariant,
  FirmwareIdentification,
  IdentificationConfidence,
  IdentifyFirmwareInput,
  VazBusKind,
  VazEcuFamily
};
export {
  classifyEms31xxVariant,
  detectVazFamilyByFirmware,
  EMS3120_ACTUATOR_MAP,
  EMS3132_ACTUATOR_MAP,
  Ems31xxFrameParsers,
  FIRMWARE_IDENT_RULES,
  HARDWARE_IDENT_RULES,
  identifyEcuFirmware,
  VAZ_ECU_FAMILIES,
  VazCanFrameParsers,
  VazCanUdsProtocol,
  VazEms31xxProtocol,
  VazLegacyKlineProtocol,
  VazLegacyParsers
};

interface VazIdentResult {
  bus: DetectedVazBus;
  firmware: string;
  hardwareId?: string;
  raw: string;
  radr?: string;
  canBusConfigured?: boolean;
  cachedCanResponses?: Record<string, string>;
}

function _checkKwpNegativeNrc(
  rawResp: string | null | undefined,
  reqSidHex: string
): string | null {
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

function _hasKwpResponsePending78(rawResp: string | null | undefined, reqSidHex: string): boolean {
  const clean = _cleanHex(stripDataErrorTail(rawResp).text);
  return clean.includes(`7F${reqSidHex.toUpperCase()}78`);
}

function _extractKwpPayload(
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
): DtcCode[] | null {
  const bytes =
    _extractKwpPayload(rawResp, 0x58, requireHeadered) ||
    _extractKwpPayload(rawResp, 0x57, requireHeadered);
  if (!bytes || bytes.length < 2) return null;
  const count = bytes[1];
  if (count === 0) return [];
  const dtcs: DtcCode[] = [];
  // Формат KWP2000 58 <count> [HI LO STATUS] × count
  for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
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
    // Итэлма М74 / М74K / М75 и ВАЗ Bosch ME17.9.7(1) K-Line 21 01 (`kl.java` G1, ответ 61 01, Big-Endian)
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 35 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};
    d.dtcCount = b[2] || 0;
    d.voltage = _round2(b[3] / 10);
    d.temp = _round1(_u16be(b[4], b[5]) * 0.75 - 48);
    d.rpm = Math.round(_u16be(b[6], b[7]) * 0.25);
    d.speed = Math.round(b[8] * 1.25);
    d.spark = _round1(_s8(b[9]) * 0.75);
    d.injTime = _round2(_u16be(b[10], b[11]) * 0.00634);
    d.throttle = _round1((_u16be(b[12], b[13]) * 100) / 4096);
    d.customSensors.pedalPos = _round1((_u16be(b[14], b[15]) * 100) / 65536);
    d.frlLoad = _round2((_u16be(b[16], b[17]) * 75) / 3200);
    // OpenDiag `param_129` (`b[18..19] / 10`): массовый расход воздуха (кг/ч)
    d.maf = _round1(_u16be(b[18], b[19]) / 10);
    // OpenDiag `param_205` (`b[20] / 256 + 0.5`): заданное значение коэффициента лямбда
    d.targetLambda = _round3(b[20] / 256 + 0.5);
    d.o2Volt = _round3(b[21] / 200);
    d.o2Period = _round2(b[22] / 100);
    d.o2Volt2 = _round3(b[23] / 200);
    // OpenDiag `param_209` (`b[24..25] / 32768`): текущий коэффициент коррекции впрыска (STFT)
    d.lambdaCorr = _round3(_u16be(b[24], b[25]) / 32768);
    d.stft = _round1((d.lambdaCorr - 1) * 100);
    d.altitudeFactor = _round3(b[26] / 64);
    d.addAdapt = _round3((_s16be(b[27], b[28]) * 4) / 10000);
    // OpenDiag `param_211` (`b[29..30] / 32768`): мультипликативная адаптация смеси (LTFT)
    d.multAdapt = _round3(_u16be(b[29], b[30]) / 32768);
    d.ltft = _round1((d.multAdapt - 1) * 100);
    // OpenDiag `param_212` (`b[31]` s8/4096): I-часть ДК; `param_213` (`b[32]` u8/256): старение катализатора
    d.customSensors.o2RegI = _round3(_s8(b[31]) / 4096);
    d.customSensors.catAgingFactor = _round3(b[32] / 256);
    d.fuelRate = _round2(_u16be(b[33], b[34]) * 0.00215);
    if (b.length > 35) d.intakeTemp = _round1(b[35] * 0.75 - 48);
    if (b.length > 37) d.purgeRate = _round1((_u16be(b[36], b[37]) * 100) / 65536);
    // OpenDiag `param_217` (`b[38..39] / 16384`): концентрация топлива в адсорбере (0..2.0)
    if (b.length > 39) d.customSensors.purgeFuelConc = _round3(_u16be(b[38], b[39]) / 16384);
    if (b.length > 40) d.sparkRetard = _round1(_s8(b[40]) * 0.75);
    if (b.length > 41) d.idleTarget = b[41] * 10;
    if (b.length > 43) d.idleAdapt = _round2((_s16be(b[42], b[43]) * 100) / 32768);
    // OpenDiag `param_220` (`b[44..45] / 10`): нормальная утечка воздуха через дроссель (кг/ч)
    if (b.length > 45) d.customSensors.throttleAirLeak = _round1(_u16be(b[44], b[45]) / 10);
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
    if (b.length > 53 && d.flags) {
      const fRelays = b[53];
      d.flags.fuelPump = (fRelays & 0x01) !== 0;
      d.flags.acRequest = (fRelays & 0x08) !== 0;
      d.flags.acAllowed = (fRelays & 0x10) !== 0;
      d.flags.fan1 = (fRelays & 0x40) !== 0;
      d.flags.fan2 = (fRelays & 0x80) !== 0;
    }
    if (b.length > 54 && d.flags) {
      const fState = b[54];
      d.flags.idle = (fState & 0x01) !== 0;
      d.flags.fullLoad = (fState & 0x02) !== 0;
      d.flags.purgeActive = (fState & 0x04) !== 0;
      d.flags.o2Ready = (fState & 0x08) !== 0;
      d.flags.lambda = (fState & 0x10) !== 0;
      d.flags.o2_2_ready = (fState & 0x20) !== 0;
      d.flags.o2_2_loop = (fState & 0x40) !== 0;
      d.flags.baseAdapt = (fState & 0x80) !== 0;
    }
    if (b.length > 55 && d.flags) {
      const fMon = b[55];
      d.flags.fuelCut = (fMon & 0x01) !== 0;
      d.flags.knock = (fMon & 0x02) !== 0;
      d.flags.misfirePaused = (fMon & 0x08) !== 0;
      d.flags.roughRoadFlag = (fMon & 0x10) !== 0;
      d.flags.mil = (fMon & 0x80) !== 0;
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
    d.fuelInst100 =
      d.speed >= 3 && d.fuelRate > 0 ? _round1(Math.min(99.9, (d.fuelRate / d.speed) * 100)) : 0;
    d.timestamp = Date.now();
    return d;
  },

  parseMe1797KlineFrame2101(
    rawResp: string,
    target?: TelemetryData | null,
    opts?: { v1?: number; familyId?: string; hardwareId?: string; softwareId?: string } | null
  ): TelemetryData | null {
    // УАЗ / ГАЗ Bosch ME17.9.7 / ME17.9.71 K-Line 21 01 (`hf.java` MT / `lg.java` ET / `ah.java` MAP & 17.9.71 MAP).
    // Для УАЗ ME17.9.71 MAP (ID 38, `ah.java` v1 = 2) смещения начиная с байта 46 сдвинуты на +2.
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 50 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    const isMt = opts?.familyId === 'uaz_me1797_mt';
    const v1 =
      opts?.v1 === 2
        ? 2
        : opts?.v1 === 0
          ? 0
          : isUazMe17Shift2Family(opts?.familyId) ||
              (opts?.softwareId && /\bVS3[5-8]B/i.test(opts.softwareId)) ||
              (opts?.hardwareId &&
                /\b(?:3163-3763014-30|3163-3763015|316300-3763015|220695-3763014-30|220695-3763015|315195-3763014-30|315195-3763015)\b/i.test(
                  opts.hardwareId
                )) ||
              b.length >= 133
            ? 2
            : 0;
    const isMap = isUazMe17KlineMapFamily(opts?.familyId) || v1 === 2 || b.length >= 131;

    d.rpm = Math.round(_u16be(b[2], b[3]) * 0.25);
    d.idleTarget = Math.round(_u16be(b[4], b[5]) * 0.25);
    d.temp = _round1(_u16be(b[8], b[9]) * 0.75 - 48);
    d.tempAtStart = _round1(b[10] * 0.75 - 48);
    d.intakeTemp = _round1(b[11] * 0.75 - 48);
    d.altitudeFactor = _round3(b[12] / 64);
    d.spark = _round1(_s8(b[13]) * 0.75);
    d.maf = _round1(_u16be(b[19], b[20]) / 10);
    // В `hf.java` (ID 35 MT, мех. дроссель) байты 23..24 (педаль газа) отсутствуют
    if (!isMt) {
      d.customSensors.pedalPos = Math.floor((_u16be(b[23], b[24]) * 100) / 65536);
    }
    d.throttle = _round2((_u16be(b[25], b[26]) * 100) / 4096);
    d.injTime = _round2(_u16be(b[27], b[28]) * 0.0064);
    d.frlLoad = _round2((_u16be(b[29], b[30]) * 3) / 128);
    d.calcLoad = _round1((_u16be(b[31], b[32]) * 3) / 64);
    d.idleAdapt = _round2((_s16be(b[35], b[36]) * 100) / 32768);
    d.targetLambda = _round3(_u16be(b[37], b[38]) / 32768);
    d.o2Volt = _round3(b[39] / 100);
    d.o2Volt2 = _round3(b[40] / 100);
    d.lambdaCorr = _round3(b[41] / 256 + 0.5);
    d.stft = _round1((d.lambdaCorr - 1) * 100);
    d.multAdapt = _round3(_u16be(b[42], b[43]) / 32768);
    d.ltft = _round1((d.multAdapt - 1) * 100);

    if (b.length > v1 + 47) d.airTargetIdle = _round2(_u16be(b[v1 + 46], b[v1 + 47]) / 640);
    if (b.length > v1 + 49) {
      d.voltage = _round2(b[v1 + 49] / 10);
      d.adc.volt = d.voltage;
    }

    // Встроенный АЦП УАЗ ME17.9.7 / ME17.9.71 K-Line (байты v1+49..v1+64, `hf`/`lg`/`ah.java` J1)
    if (!isMap && b.length > 51) {
      // Только MT (ID 35) и ET (ID 36) имеют ДМРВ в b[50..51]; у MAP (ID 37/38) АЦП ДАД лежит в b[v1+127..128]
      d.adc.maf = _round3((_u16be(b[50], b[51]) * 1.25) / 256);
    }
    if (b.length > v1 + 53) {
      const tps1V = _round3(_u16be(b[v1 + 52], b[v1 + 53]) * 0.003227);
      d.adc.tps = tps1V;
      d.customSensors.adcTps1 = tps1V;
    }
    if (b.length > v1 + 55) {
      d.customSensors.adcTps2 = _round3(_u16be(b[v1 + 54], b[v1 + 55]) * 0.003227);
    }
    if (!isMt && b.length > v1 + 57) {
      d.customSensors.adcPedal1 = _round3(_u16be(b[v1 + 56], b[v1 + 57]) * 0.003227);
    }
    if (!isMt && b.length > v1 + 59) {
      d.customSensors.adcPedal2 = _round3(_u16be(b[v1 + 58], b[v1 + 59]) * 0.003227);
    }
    if (b.length > v1 + 60) d.adc.o2 = _round3(b[v1 + 60] * 0.005);
    if (b.length > v1 + 61) d.adc.o2_2 = _round3(b[v1 + 61] * 0.005);
    if (b.length > v1 + 62) d.customSensors.adcKnockBg = _round3(b[v1 + 62] / 256);
    if (b.length > v1 + 63) d.customSensors.adcHumidityV = _round3(b[v1 + 63] / 100);

    if (b.length >= v1 + 74) {
      // Пропуски воспламенения УАЗ Bosch ME17.9.7 / ME17.9.71 K-Line (байты v1+66..v1+77)
      const cyl1 = _u16be(b[v1 + 66], b[v1 + 67]);
      const cyl2 = _u16be(b[v1 + 68], b[v1 + 69]);
      const cyl3 = _u16be(b[v1 + 70], b[v1 + 71]);
      const cyl4 = _u16be(b[v1 + 72], b[v1 + 73]);
      d.misfires.cyl1 = cyl1;
      d.misfires.cyl2 = cyl2;
      d.misfires.cyl3 = cyl3;
      d.misfires.cyl4 = cyl4;
      d.misfires.cylSum = cyl1 + cyl2 + cyl3 + cyl4;
      d.misfires.total = d.misfires.cylSum;
      if (b.length >= v1 + 78) {
        d.misfires.cycle = b[v1 + 74] + b[v1 + 75] + b[v1 + 76] + b[v1 + 77];
      }
    }
    if (b.length > v1 + 89) {
      const r1 = _round2(_s8(b[v1 + 86]) * 0.75);
      const r2 = _round2(_s8(b[v1 + 87]) * 0.75);
      const r3 = _round2(_s8(b[v1 + 88]) * 0.75);
      const r4 = _round2(_s8(b[v1 + 89]) * 0.75);
      d.customSensors.sparkRetardCyl1 = r1;
      d.customSensors.sparkRetardCyl2 = r2;
      d.customSensors.sparkRetardCyl3 = r3;
      d.customSensors.sparkRetardCyl4 = r4;
      d.sparkRetard = _round1(Math.max(0, -r1, -r2, -r3, -r4));
    }
    // Встроенные уровни ДД УАЗ K-Line (`hf`/`lg`/`ah.java` L1 cases 4..7: v1+90..v1+97 * 5/65536 В)
    if (b.length > v1 + 97) {
      const k1 = _round3((_u16be(b[v1 + 90], b[v1 + 91]) * 5) / 65536);
      const k2 = _round3((_u16be(b[v1 + 92], b[v1 + 93]) * 5) / 65536);
      const k3 = _round3((_u16be(b[v1 + 94], b[v1 + 95]) * 5) / 65536);
      const k4 = _round3((_u16be(b[v1 + 96], b[v1 + 97]) * 5) / 65536);
      const knockAvg = _round3((k1 + k2 + k3 + k4) / 4);
      d.customSensors.knockLevelCyl1 = k1;
      d.customSensors.knockLevelCyl2 = k2;
      d.customSensors.knockLevelCyl3 = k3;
      d.customSensors.knockLevelCyl4 = k4;
      d.customSensors.knockNoiseAvg = knockAvg;
      d.knockVolt = knockAvg;
    }
    if (b.length > v1 + 106) d.dtcCount = b[v1 + 106];
    if (b.length > v1 + 109) d.speed = Math.round(_u16be(b[v1 + 108], b[v1 + 109]) / 128);
    if (b.length > v1 + 111) d.fuelRate = _round2(_u16be(b[v1 + 110], b[v1 + 111]) * 0.00215);
    if (b.length > v1 + 112) d.purgeRate = _round1((b[v1 + 112] * 100) / 256);
    if (d.flags) {
      const f48 = b.length > v1 + 48 ? b[v1 + 48] : 0;
      const f107 = b.length > v1 + 107 ? b[v1 + 107] : 0;
      const f116 = b.length > v1 + 116 ? b[v1 + 116] : 0;
      // Строго `b[v1+107] & 0x08` (`hf`/`lg`/`ah.java` G1); без ложного fallback на `f48 & 0x01` (это lambda)
      d.flags.idle = b.length > v1 + 107 ? (f107 & 0x08) !== 0 : false;
      d.flags.fuelCut = (f107 & 0x10) !== 0;
      d.flags.fullLoad = (f107 & 0x20) !== 0;
      d.flags.lambda = (f48 & 0x01) !== 0;
      d.flags.o2Ready = (f48 & 0x02) !== 0;
      d.flags.fuelPump = (f116 & 0x01) !== 0;
      d.flags.fan1 = (f116 & 0x02) !== 0;
      d.flags.fan2 = (f116 & 0x04) !== 0;
      d.flags.mil = (f116 & 0x08) !== 0;
    }
    // Хвост ДАД для УАЗ ME17.9.7 MAP (ID 37, v1=0) и ME17.9.71 MAP (ID 38, v1=2) (`ah.java` cases 75..78)
    if (isMap) {
      if (b.length > v1 + 128) {
        d.adc.maf = _round3((_u16be(b[v1 + 127], b[v1 + 128]) * 5) / 1024);
      }
      if (b.length > v1 + 130) {
        const mapVal = _round1(_u16be(b[v1 + 129], b[v1 + 130]) / 256);
        if (mapVal >= 10 && mapVal <= 260) {
          d.mapKpa = mapVal;
          d.boostKpa = _round1(d.mapKpa - (d.baroKpa > 0 ? d.baroKpa : 101.3));
        }
      }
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
    d.fuelInst100 =
      d.speed >= 3 && d.fuelRate > 0 ? _round1(Math.min(99.9, (d.fuelRate / d.speed) * 100)) : 0;
    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает сервисный / регистраторный кадр УАЗ Bosch ME17.9.7 / ME17.9.71 K-Line `21 04` -> `61 04 ...`
   * (`hf`/`lg`/`ah.java` K1, 34 Б Big-Endian, без сдвига `v1`).
   */
  parseMe1797KlineFrame2104(
    rawResp: string,
    target?: TelemetryData | null
  ): {
    sourceCmd: '2104';
    total: number;
    time: number;
    flag: number;
    counters: number[];
    tail?: number;
  } | null {
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 10 || b[1] !== 0x04) return null;
    const total = b[2] * 0x1000000 + ((b[3] << 16) | (b[4] << 8) | b[5]);
    const time = _round1(_u16be(b[6], b[7]) / 10);
    const flag = b[8];
    const counters: number[] = [];
    for (let idx = 0; idx < 12; idx++) {
      const off = 9 + idx * 2;
      if (b.length <= off + 1) break;
      counters.push(Math.floor(_u16be(b[off], b[off + 1]) / 10));
    }
    const tail = b.length > 33 ? b[33] : undefined;
    if (target) {
      if (!target.customSensors) target.customSensors = {};
      target.customSensors.me17Frame04Total = total;
      target.customSensors.me17Frame04Time = time;
      target.customSensors.me17Frame04Flag = flag;
      counters.forEach((v, i) => {
        target.customSensors[`me17Counter${i + 1}`] = v;
      });
      if (tail !== undefined) target.customSensors.me17Frame04Tail = tail;
    }
    return { sourceCmd: '2104', total, time, flag, counters, tail };
  },

  parseM74KlineFrame2103(
    rawResp: string,
    target?: TelemetryData | null,
    opts?: { isMap?: boolean; familyId?: string } | null
  ): TelemetryData | null {
    // Итэлма М74 / М74K / М75 / ВАЗ Bosch ME17.9.7(1) K-Line 21 03 (`kl.java` I1, E1 = false)
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 16 || b[1] !== 0x03) return null;
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    d.adc.volt = _round2(b[2] / 10.616);
    d.adc.temp = _round3((b[3] * 5) / 256);
    d.adc.airTemp = _round3((b[4] * 5) / 256);

    // `kl.java` I1 L3033: для чётных ID (М74K = 12, ВАЗ ME17.9.7 = 14) — `u16be * 5 / 1023` (В);
    // для нечётных ID (М74 = 11, М75 = 13) — `u16be / 10.0` (период частотного ДМРВ, мкс).
    const rawAirAdc = _u16be(b[5], b[6]);
    const useVoltsScale =
      Boolean(opts?.isMap) || isVazMe17Family(opts?.familyId) || opts?.familyId === 'vaz_m74k';
    d.adc.maf = useVoltsScale ? _round3((rawAirAdc * 5) / 1023) : _round3(rawAirAdc / 10);

    // OpenDiag `param_278`/`279`: ДПДЗ-1 и ДПДЗ-2 (b[7..10], * 1.25 / 1024 В)
    const tps1V = _round3((_u16be(b[7], b[8]) * 1.25) / 1024);
    const tps2V = _round3((_u16be(b[9], b[10]) * 1.25) / 1024);
    d.adc.tps = tps1V;
    d.customSensors.adcTps1 = tps1V;
    d.customSensors.adcTps2 = tps2V;

    // OpenDiag `param_280`/`281`: Педаль газа 1 и 2 (b[11..14], / 310.3 В)
    d.customSensors.adcPedal1 = _round3(_u16be(b[11], b[12]) / 310.3);
    d.customSensors.adcPedal2 = _round3(_u16be(b[13], b[14]) / 310.3);

    // OpenDiag `param_282..286`: ДК1 (b[15]*0.025 В), R ДК1 (b[16..17]*2 Ом), ДК2 (b[18]*0.025 В), R ДК2 (b[19..20]*2 Ом), ДД (1 Б: b[21]*5/256 В)
    if (b.length > 15) d.adc.o2 = _round3(b[15] * 0.025);
    d.adc.o2Resist1 = b.length > 17 ? _u16be(b[16], b[17]) * 2 : null;
    if (b.length > 18) d.adc.o2_2 = _round3(b[18] * 0.025);
    d.adc.o2Resist2 = b.length > 20 ? _u16be(b[19], b[20]) * 2 : null;
    if (b.length > 21) d.customSensors.adcKnockBg = _round3((b[21] * 5) / 256);

    // В кадрах 21 03 (`kl.java` I1) нет датчика неровной дороги и клапана КПА
    d.adc.roughRoad = null;
    d.adc.roughRoadG = null;
    d.adc.valvePurge = null;

    // У ВАЗ Bosch ME17.9.7(1) K-Line (ID 14, `kl.java` W0) кадр АЦП заканчивается на байте 21
    if (!isVazMe17Family(opts?.familyId)) {
      if (b.length > 23) d.customSensors.adcFanMidpointV = _round3(b[23] * 0.0942);
      if (b.length > 24) d.customSensors.adcAltSignal = b[24];
      if (b.length > 25) {
        const sw = b[25];
        d.customSensors.adcBrakeSwitch1 = (sw & 0x01) !== 0 ? 1 : 0;
        d.customSensors.adcBrakeSwitch2 = (sw & 0x02) !== 0 ? 1 : 0;
        d.customSensors.adcClutchSwitch = (sw & 0x04) !== 0 ? 1 : 0;
        d.customSensors.adcAcSwitch = (sw & 0x08) !== 0 ? 1 : 0;
      }
      if (b.length > 26) d.customSensors.adcAcPressureV = _round3((b[26] * 5) / 256);
    }

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр детонации K-Line М74 / М74K / М75 `21 07` -> `61 07 ...`:
   *  - нормализованные уровни / фоновый шум ДД по цилиндрам 1..4 `b[18..25]` (u16BE / 13107 В)
   *  - поцилиндровые отскоки УОЗ при детонации `b[26..29]` (u8 * 0.75 °ПКВ)
   *  - базовый и максимальный отскок УОЗ `b[30..31]` (u8 * 0.75 °ПКВ)
   */
  parseM74KlineFrame2107(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 26 || b[1] !== 0x07) return null;
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    const k1 = _round3(_u16be(b[18], b[19]) / 13107);
    const k2 = _round3(_u16be(b[20], b[21]) / 13107);
    const k3 = _round3(_u16be(b[22], b[23]) / 13107);
    const k4 = _round3(_u16be(b[24], b[25]) / 13107);
    const knockAvg = _round3((k1 + k2 + k3 + k4) / 4);

    d.customSensors.egasCh1 = k1;
    d.customSensors.egasCh2 = k2;
    d.customSensors.egasCh3 = k3;
    d.customSensors.egasCh4 = k4;
    d.customSensors.knockLevelCyl1 = k1;
    d.customSensors.knockLevelCyl2 = k2;
    d.customSensors.knockLevelCyl3 = k3;
    d.customSensors.knockLevelCyl4 = k4;
    d.customSensors.knockNoiseAvg = knockAvg;
    d.customSensors.adcKnockBg = knockAvg;
    if (d.knockVolt === 0 && knockAvg > 0) {
      d.knockVolt = knockAvg;
    }

    if (b.length > 29) {
      const r1 = _round2(b[26] * 0.75);
      const r2 = _round2(b[27] * 0.75);
      const r3 = _round2(b[28] * 0.75);
      const r4 = _round2(b[29] * 0.75);
      d.customSensors.sparkRetardCyl1 = r1;
      d.customSensors.sparkRetardCyl2 = r2;
      d.customSensors.sparkRetardCyl3 = r3;
      d.customSensors.sparkRetardCyl4 = r4;
      const maxRetard = Math.max(r1, r2, r3, r4);
      if (maxRetard > 0 && d.sparkRetard === 0) {
        d.sparkRetard = _round1(maxRetard);
      }
    }
    if (b.length > 30) {
      d.customSensors.knockRetardBase = _round2(b[30] * 0.75);
    }
    if (b.length > 31) {
      d.customSensors.knockRetardMax = _round2(b[31] * 0.75);
    }

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр пропусков воспламенения K-Line М74 / М74K / М75 `21 02` -> `61 02 ...`
   * (структура совпадает с CAN UDS `62 00 02`).
   */
  parseM74KlineFrame2102(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 44 || b[1] !== 0x02) return null;
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    if (b.length > 31) {
      d.customSensors.roughCyl1 = _round3(_u16be(b[18], b[19]) * 8.583069e-5 - 2.8125);
      d.customSensors.roughCyl2 = _round3(_u16be(b[22], b[23]) * 8.583069e-5 - 2.8125);
      d.customSensors.roughCyl3 = _round3(_u16be(b[26], b[27]) * 8.583069e-5 - 2.8125);
      d.customSensors.roughCyl4 = _round3(_u16be(b[30], b[31]) * 8.583069e-5 - 2.8125);
    }

    const cyl1 = _u16be(b[34], b[35]);
    const cyl2 = _u16be(b[36], b[37]);
    const cyl3 = _u16be(b[38], b[39]);
    const cyl4 = _u16be(b[40], b[41]);
    const total = _u16be(b[42], b[43]);
    d.misfires.cyl1 = cyl1;
    d.misfires.cyl2 = cyl2;
    d.misfires.cyl3 = cyl3;
    d.misfires.cyl4 = cyl4;
    d.misfires.cylSum = cyl1 + cyl2 + cyl3 + cyl4;
    d.misfires.total = total;

    if (b.length > 53) {
      const t1 = _u16be(b[46], b[47]);
      const t2 = _u16be(b[48], b[49]);
      const t3 = _u16be(b[50], b[51]);
      const t4 = _u16be(b[52], b[53]);
      d.misfires.cycle = t1 + t2 + t3 + t4;
    }

    d.timestamp = Date.now();
    return d;
  },

  parseJ72Frame2104(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    return parseJ72Frame2104(rawResp, { target });
  }
};

/** Стандартные поля из K-Line кадра `21 01` М74 / М75 / ВАЗ ME17.9.7 сверх базовой группы `vaz_kline`. */
export const VAZ_M74_KLINE_EXTRA_SENSOR_IDS: readonly string[] = Object.freeze([
  'o2Volt2',
  'o2Period',
  'knockVolt',
  'unbalanceRpm',
  'frlLoad',
  'calcLoad',
  'purgeRate',
  'addAdapt',
  'multAdapt',
  'targetLambda',
  'stft',
  'ltft',
  'altitudeFactor',
  'idleAdapt',
  'idleTorqueI',
  'idleTorquePD',
  'tempAtStart',
  'timeSinceReset',
  'timeSinceResetHours'
]);

/** Флаги состояния K-Line М74 / М75 / ВАЗ ME17.9.7 сверх базовой группы `vaz_kline`. */
export const VAZ_M74_KLINE_EXTRA_FLAG_KEYS: readonly EcuFlagKey[] = Object.freeze([
  'ac',
  'o2Ready',
  'purgeActive',
  'baseAdapt',
  'misfirePaused',
  'roughRoadFlag',
  'o2_2_loop',
  'o2_2_ready'
]);

/** Стандартные поля из K-Line кадра `21 01` УАЗ Bosch ME17.9.7 / ME17.9.71 сверх базовой группы `vaz_kline`. */
export const VAZ_ME1797_KLINE_EXTRA_SENSOR_IDS: readonly string[] = Object.freeze([
  'misfires',
  'o2Volt2',
  'knockVolt',
  'frlLoad',
  'calcLoad',
  'purgeRate',
  'multAdapt',
  'targetLambda',
  'stft',
  'ltft',
  'altitudeFactor',
  'idleAdapt',
  'airTargetIdle',
  'tempAtStart'
]);

/** Флаги состояния K-Line УАЗ Bosch ME17.9.7 / ME17.9.71 сверх базовой группы `vaz_kline`. */
export const VAZ_ME1797_KLINE_EXTRA_FLAG_KEYS: readonly EcuFlagKey[] = Object.freeze(['o2Ready']);

/** Пользовательские параметры из основного кадра `21 01` (педаль газа). */
export const VAZ_M74_KLINE_2101_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze(
  VAZ_CAN_220001_CUSTOM_PIDS.map((p) => Object.freeze({ ...p, cmd: '2101' }))
);

/** Неравномерность вращения по цилиндрам K-Line М74 / М75 / ВАЗ ME17.9.7 (кадр `21 02`). */
export const VAZ_M74_KLINE_2102_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze(
  VAZ_CAN_220002_CUSTOM_PIDS.map((p) => Object.freeze({ ...p, cmd: '2102' }))
);

/** Параметры детонации и отскоков УОЗ K-Line М74 / М75 / ВАЗ ME17.9.7 (кадр `21 07`). */
export const VAZ_M74_KLINE_2107_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze(
  VAZ_CAN_220007_CUSTOM_PIDS.map((p) => Object.freeze({ ...p, cmd: '2107' }))
);

const KLINE_READINESS_FRESH_MS = 5000;

/**
 * Универсальный протокол ЭБУ ВАЗ/LADA (автоопределение + K-Line Я7.2/B797/M74/M75/ME17.9.7 + CAN M74C/M86/M75/ME17).
 */
const ALLOWED_ON_RUNNING_KLINE_ACTUATORS = new Set<string>(['fan1_on', 'fan2_on', 'mil_test']);

export class VazExtendedProtocol extends BaseProtocol {
  static VAZ_ECU_FAMILIES = VAZ_ECU_FAMILIES;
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
  private _canBusConfiguredInIdent = false;
  private _canIdentCache: Record<string, string> = {};
  _canDelegate: VazCanUdsProtocol | null = null;
  _ems31xxDelegate: VazEms31xxProtocol | null = null;
  _legacyDelegate: VazLegacyKlineProtocol | null = null;
  _m73Delegate: ItelmaM73Protocol | null = null;
  _sharedM73: ItelmaM73Protocol | null = null;
  _lastFrame2101At = 0;
  latestRecorder: Recorder2105Data | null = null;
  private _abortActuatorFlag = false;
  private _regulatorBusActive = false;
  private _adcTick = 0;
  private _pollTick = 0;
  private _supportsMisfireFrame: boolean | null = null;
  private _supportsKnockFrame2107: boolean | null = null;
  _headersFallbackActive = false;
  _desyncResponseCount = 0;
  _elmOptionsOverride: Partial<ElmConnectionOptions> | null = null;

  get _abortActuatorTest(): boolean {
    return this._abortActuatorFlag;
  }

  set _abortActuatorTest(flag: boolean) {
    const next = Boolean(flag);
    this._abortActuatorFlag = next;
    if (this._canDelegate) this._canDelegate._abortActuatorTest = next;
    if (this._ems31xxDelegate) this._ems31xxDelegate._abortActuatorTest = next;
    if (this._legacyDelegate) this._legacyDelegate._abortActuatorTest = next;
    if (this._m73Delegate) this._m73Delegate._abortActuatorTest = next;
  }

  private _createInitialCapabilities(ecuFamily: string): ProtocolCapabilities {
    if (ecuFamily === 'vaz_ems31xx') {
      return BaseProtocol.createDefaultCapabilities({
        adc: false,
        actuators: true,
        regulators: false,
        resetWithInit: false,
        recorder2105: false,
        freezeFrame: true,
        readiness: true,
        mode06: true,
        canScan: true,
        obd2: true,
        udsScan: true,
        vazBodyScan: true
      });
    }
    const fam = ecuFamily && ecuFamily !== 'auto' ? VAZ_ECU_FAMILIES[ecuFamily] : null;
    const isLegacy = isLegacyVazFamily(ecuFamily);
    const isCan = fam?.bus === 'CAN';
    const isM73Family = ecuFamily === 'vaz_m73' || ecuFamily === 'vaz_b797';
    const isM74KlineReadiness =
      ecuFamily === 'vaz_m74' ||
      ecuFamily === 'vaz_m74k' ||
      ecuFamily === 'vaz_m75' ||
      isVazMe17Family(ecuFamily);
    const hasRecorder = !isLegacy && !isUazMe17Family(ecuFamily) && (isCan || isM73Family);
    return BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: hasRecorder,
      freezeFrame: isCan,
      readiness: isCan || isM73Family || isM74KlineReadiness,
      mode06: isCan,
      canScan: isCan,
      obd2: true,
      udsScan: isCan,
      vazBodyScan: true
    });
  }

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
    this.capabilities = this._createInitialCapabilities(this.ecuFamily);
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

  _isKlineBusInitError(resp: string | null | undefined): boolean {
    return /BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(String(resp || ''));
  }

  _isCanBusFatalError(resp: string | null | undefined): boolean {
    return /CAN\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
      String(resp || '')
    );
  }

  async _tryKlineIdent(
    radr = '10',
    stateOut?: { busInitErrorCount: number }
  ): Promise<VazIdentResult | null> {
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
        if (this._isKlineInitResponseOk(initResp, targetAddr)) break;
        if (attempt < 2) await this.delay(200);
      }
    } else if (legacyV13) {
      this.elm.log(
        'info',
        `ELM327 v1.3 и ниже: пропуск AT FI (RADR=0x${targetAddr}), отправка 81...`
      );
      for (let attempt = 0; attempt < 3; attempt++) {
        initResp = await this.elm.send('81', 2200).catch(() => '');
        if (hasStoppedToken(initResp)) {
          await this.delay(200);
          continue;
        }
        if (isBusInitErrorResponse(initResp)) busInitErrors++;
        if (this._isKlineInitResponseOk(initResp, targetAddr)) break;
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
        if (this._isKlineInitResponseOk(initResp, targetAddr)) break;
        if (attempt < 2) await this.delay(200);
      }
    }

    if (stateOut) {
      stateOut.busInitErrorCount = Math.max(stateOut.busInitErrorCount, busInitErrors);
    }

    if (!this._isKlineInitResponseOk(initResp, targetAddr)) {
      const fallbackKwp = await tryNonstandardKwpFallback(this.elm, targetAddr);
      if (!fallbackKwp.ok) {
        return null;
      }
      if (fallbackKwp.nonstandardKwp) {
        this._headersFallbackActive = true;
      }
      if (fallbackKwp.firmware) {
        return {
          bus: 'KLINE',
          firmware: fallbackKwp.firmware,
          raw: fallbackKwp.raw,
          radr: targetAddr
        };
      }
      initResp = fallbackKwp.raw;
    }
    let id91 = '';
    let id91Raw = '';
    for (const q of ['1A91', '1A9A', '1A80', '2180']) {
      const resp = await this.elm.send(q, 1200).catch(() => '');
      // При BUS INIT: ERROR на текущем (BUS, RADR, TADR)
      // сразу прекращаем опрос не отвечающего адреса и не шлём оставшиеся 1A9A/1A80/2180
      if (this._isKlineBusInitError(resp)) {
        return null;
      }
      let b: Uint8Array;
      if (this._headersFallbackActive) {
        const parsedId = parseKwpFrame(resp);
        if (!parsedId.ok) continue;
        b = parsedId.payloadBytes;
      } else {
        b = _hexToBytes(
          _stripLeadingPending78(_cleanHex(stripDataErrorTail(resp).text), q.slice(0, 2))
        );
      }
      if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
        const ascii = _bytesToAscii(b, 2);
        if (ascii.length >= 3) {
          if (q === '1A91') {
            // 1A91 часто содержит каталожный номер (hardwareId), поэтому дочитываем 1A9A для кода ПО
            id91 = ascii;
            id91Raw = resp;
            continue;
          }
          if (q === '1A9A') {
            return {
              bus: 'KLINE',
              firmware: ascii,
              hardwareId: id91 || undefined,
              raw: resp,
              radr: targetAddr
            };
          }
          if (id91) {
            return {
              bus: 'KLINE',
              firmware: id91,
              hardwareId:
                /(?:\d{4,5}-1411020-\d{2}|(?:3163(?:-00|00)?|220695|315195)-376301[345](?:-\d{2})?)/i.test(
                  id91
                )
                  ? id91
                  : undefined,
              raw: id91Raw,
              radr: targetAddr
            };
          }
          return { bus: 'KLINE', firmware: ascii, raw: resp, radr: targetAddr };
        }
      }
      if (q === '1A9A' && id91) {
        return {
          bus: 'KLINE',
          firmware: id91,
          hardwareId:
            /(?:\d{4,5}-1411020-\d{2}|(?:3163(?:-00|00)?|220695|315195)-376301[345](?:-\d{2})?)/i.test(
              id91
            )
              ? id91
              : undefined,
          raw: id91Raw,
          radr: targetAddr
        };
      }
    }
    if (id91) {
      return {
        bus: 'KLINE',
        firmware: id91,
        hardwareId:
          /(?:\d{4,5}-1411020-\d{2}|(?:3163(?:-00|00)?|220695|315195)-376301[345](?:-\d{2})?)/i.test(
            id91
          )
            ? id91
            : undefined,
        raw: id91Raw,
        radr: targetAddr
      };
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
    this._canBusConfiguredInIdent = true;
    const cachedCanResponses: Record<string, string> = {};
    let hwId = '';
    let hwRaw = '';
    let swId = '';
    let swRaw = '';
    // OpenDiag QID 1: 22009A (SoftwareID) + 220091 (Hardware), затем резервные DIDs (220094/0904/22F194/22F187/22F191/2180)
    for (const q of ['220091', '22009A', '220094', '0904', '22F194', '22F187', '22F191', '2180']) {
      if (swId && hwId) break;
      const resp = await this.elm.send(q, 1400).catch(() => '');
      if (!resp) continue;
      // При CAN ERROR мгновенно пропускаем оставшиеся CAN-запросы
      if (this._isCanBusFatalError(resp)) {
        this._canBusConfiguredInIdent = false;
        return null;
      }
      if (/NO\s*DATA|ERROR|UNABLE|\?/i.test(resp)) continue;
      cachedCanResponses[q] = resp;
      if (q === '2180') {
        const parsed2180 = Ems31xxFrameParsers.parseIdent2180(resp, 'CAN');
        const fw =
          parsed2180?.asciiIdent || parsed2180?.softwareNumber || parsed2180?.partNumber || '';
        if (fw.length >= 3) {
          this._canIdentCache = cachedCanResponses;
          return {
            bus: 'CAN',
            firmware: fw,
            hardwareId: hwId || undefined,
            raw: resp,
            canBusConfigured: true,
            cachedCanResponses
          };
        }
        continue;
      }
      const map = IsoTpParser.parse(resp, 'CAN_11BIT', q.slice(0, 2));
      for (const bytes of map.values()) {
        if (bytes.length > 4 && (bytes[0] === 0x62 || bytes[0] === 0x49)) {
          const ascii = _bytesToAscii(bytes, 3);
          if (ascii.length >= 3) {
            if (q === '220091' || q === '22F187' || q === '22F191') {
              if (!hwId) {
                hwId = ascii;
                hwRaw = resp;
              }
            } else if (!swId) {
              swId = ascii;
              swRaw = resp;
            }
            break;
          }
        }
      }
      // Если уже нашли код ПО (swId) или каталожный номер (hwId), дальше Renault 2180 не шлём
      if ((swId || hwId) && q === '22F191') break;
    }
    this._canIdentCache = cachedCanResponses;
    if (swId || hwId) {
      return {
        bus: 'CAN',
        firmware: swId || hwId,
        hardwareId: hwId || undefined,
        raw: swRaw || hwRaw,
        canBusConfigured: true,
        cachedCanResponses
      };
    }
    return null;
  }

  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this._canDelegate = null;
    this._ems31xxDelegate = null;
    this._legacyDelegate = null;
    this._m73Delegate = null;
    this.detectedFamily = null;
    this.detectedMatch = null;
    this.detectedFirmware = '';
    this.detectedHardwareId = '';
    this._canBusConfiguredInIdent = false;
    this._canIdentCache = {};
    this._headersFallbackActive = false;
    this._desyncResponseCount = 0;
    this._regulatorBusActive = false;
    this._adcTick = 0;
    this._pollTick = 0;
    this._supportsMisfireFrame = null;
    this._supportsKnockFrame2107 = null;
    this.latestRecorder = null;
    this._lastFrame2101At = 0;
    this.latestData = BaseProtocol.createEmptyData();
    this.capabilities = this._createInitialCapabilities(this.ecuFamily);

    await this.elm.send('AT Z', 1500).catch(() => {});
    await this.delay(100);

    const requested =
      this.ecuFamily && this.ecuFamily !== 'auto' ? VAZ_ECU_FAMILIES[this.ecuFamily] : null;

    if (requested?.id === 'vaz_ems31xx') {
      const ems = new VazEms31xxProtocol(this.elm, {
        id: this.profile.id,
        name: this.profile.name,
        ecuFamily: 'vaz_ems31xx',
        customPids: this.profile.customPids || [],
        elmOptions: this._elmOptionsOverride
      });
      ems.delay = this.delay.bind(this);
      await ems.initEcu({ skipAtZ: true });
      this._ems31xxDelegate = ems;
      this.detectedFamily = requested;
      this.detectedBus = ems.detectedBus;
      this.detectedFirmware = ems.detectedFirmware;
      this.detectedHardwareId = ems.detectedHardwareId;
      this.detectedMatch = ems.detectedMatch;
      this.latestData = ems.latestData;
      this._lastFrame2101At = ems._lastFrame2101At;
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        ...ems.capabilities,
        vazBodyScan: true
      });
      this.isInitialized = true;
      this.elm.log(
        'info',
        `ВАЗ ЭБУ определён: ${ems.getDisplayName()} [${this.detectedBus}] прошивка: ${this.detectedFirmware || '—'}`
      );
      return true;
    }

    if (requested && requested.bus === 'CAN') {
      const canId = await this._tryCanIdent();
      this.detectedFamily = requested;
      this.detectedBus = 'CAN';
      this.detectedFirmware = canId?.firmware || '';
      if (canId?.hardwareId) {
        this.detectedHardwareId = canId.hardwareId;
      }
      this.detectedMatch = identifyEcuFirmware({
        softwareId: this.detectedFirmware,
        hardwareId: this.detectedHardwareId,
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
      const klineDiag = { busInitErrorCount: 0 };
      const klId = await this._tryKlineIdent(targetRadr, klineDiag);
      if (!klId) {
        let diagHint = '';
        if (klineDiag.busInitErrorCount >= 3) {
          const probe = await probeKlineBusActivity(this.elm);
          diagHint = `. ${probe.hint}`;
        }
        throw new Error(
          `ЭБУ ${requested.name} не ответил по K-Line (RADR=${targetRadr}, AT FI)${diagHint}`
        );
      }
      this.detectedFamily = requested;
      this.detectedBus = 'KLINE';
      this.detectedFirmware = klId.firmware || '';
      if (klId.hardwareId) {
        this.detectedHardwareId = klId.hardwareId;
      }
      this.detectedMatch = identifyEcuFirmware({
        softwareId: this.detectedFirmware,
        hardwareId: this.detectedHardwareId,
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
      const klineDiag = { busInitErrorCount: 0 };
      let ident = preferCan
        ? await this._tryCanIdent()
        : await this._tryKlineIdent('10', klineDiag);
      if (!ident) {
        ident = preferCan ? await this._tryKlineIdent('10', klineDiag) : await this._tryCanIdent();
      }
      if (!ident && !requested) {
        ident = await this._tryKlineIdent('11', klineDiag);
      }
      if (!ident && !requested) {
        const emsProbe = await VazEms31xxProtocol.probeKline0x7A(this.elm, {
          elmOptions: this._elmOptionsOverride,
          delayFn: (ms) => this.delay(ms)
        });
        if (emsProbe) {
          ident = {
            bus: 'KLINE',
            firmware: emsProbe.firmware,
            raw: emsProbe.raw,
            radr: '7A'
          };
          if (emsProbe.hardwareId) {
            this.detectedHardwareId = emsProbe.hardwareId;
          }
        }
      }
      if (!ident) {
        let diagHint = 'Проверьте зажигание.';
        if (klineDiag.busInitErrorCount >= 3) {
          const probe = await probeKlineBusActivity(this.elm);
          diagHint = probe.hint;
        }
        throw new Error(
          `ЭБУ ВАЗ/LADA не обнаружен ни по K-Line (10/11/7A/F1), ни по CAN (7E0/7E8). ${diagHint}`
        );
      }
      this.detectedBus = ident.bus;
      this.detectedFirmware = ident.firmware || '';
      if (ident.hardwareId) {
        this.detectedHardwareId = ident.hardwareId;
      }
      const registryMatch = identifyEcuFirmware({
        softwareId: ident.firmware,
        hardwareId: this.detectedHardwareId,
        busHint: ident.bus
      });
      if (ident.radr === '7A' && VAZ_ECU_FAMILIES.vaz_ems31xx) {
        this.detectedFamily = VAZ_ECU_FAMILIES.vaz_ems31xx;
        this.detectedMatch = registryMatch || {
          familyId: 'vaz_ems31xx',
          brand: 'vaz',
          name: 'Sirius EMS3132',
          bus: 'KLINE',
          euroClass: 'E3/E4',
          throttleType: 'mechanical',
          confidence: 'medium',
          matchedBy: 'busFallback'
        };
      } else if (registryMatch && VAZ_ECU_FAMILIES[registryMatch.familyId]) {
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

    // Для семейства Renault / Continental EMS3132 / EMS3120 / EMS3125 делегируем в VazEms31xxProtocol
    if (this.detectedFamily.id === 'vaz_ems31xx') {
      const ems = new VazEms31xxProtocol(this.elm, {
        id: this.detectedFamily.id,
        name: this.detectedFamily.name,
        ecuFamily: 'vaz_ems31xx',
        firmwareId: this.detectedFirmware,
        hardwareId: this.detectedHardwareId,
        detectedMatch: this.detectedMatch,
        busHint: this.detectedBus,
        customPids: this.profile.customPids || [],
        elmOptions: this._elmOptionsOverride
      });
      ems.delay = this.delay.bind(this);
      await ems.initEcu({
        skipAtZ: true,
        skipBusInit:
          this.detectedBus === 'KLINE' ||
          (this.detectedBus === 'CAN' && this._canBusConfiguredInIdent),
        initialBus: this.detectedBus,
        initialFirmware: this.detectedFirmware,
        initialHardwareId: this.detectedHardwareId,
        initialHeadersFallback: this._headersFallbackActive,
        cachedCanResponses: this.detectedBus === 'CAN' ? this._canIdentCache : undefined
      });
      this._ems31xxDelegate = ems;
      this.detectedBus = ems.detectedBus;
      this.detectedFirmware = ems.detectedFirmware || this.detectedFirmware;
      this.detectedHardwareId = ems.detectedHardwareId || this.detectedHardwareId;
      this.detectedMatch = ems.detectedMatch || this.detectedMatch;
      this.latestData = ems.latestData;
      this._lastFrame2101At = ems._lastFrame2101At;
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        ...ems.capabilities,
        vazBodyScan: true
      });
    } else if (this.detectedBus === 'CAN') {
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
      await this._canDelegate.initEcu({
        skipBusConfig: this._canBusConfiguredInIdent,
        cachedIdentDids: this._canIdentCache
      });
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
      m73._headersFallbackActive = this._headersFallbackActive;
      m73._desyncResponseCount = 0;
      const m73Timing = this._getKlineTimingCmds('AT ST 10');
      const m73HdrCmd = this._headersFallbackActive ? 'AT H1' : 'AT H0';
      for (const fastCmd of ['AT SW 00', m73HdrCmd, m73Timing.atCmd, m73Timing.stCmd]) {
        await this.elm.send(fastCmd, 500).catch(() => {});
      }
      m73.isInitialized = true;
      this._m73Delegate = m73;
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
        customPids: this.profile.customPids || [],
        elmOptions: this._elmOptionsOverride
      });
      legacy.delay = this.delay.bind(this);
      await legacy.initEcu({
        skipFastInit: true,
        initialHeadersFallback: this._headersFallbackActive
      });
      this._legacyDelegate = legacy;
      this.latestData = legacy.latestData;
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        ...legacy.capabilities,
        vazBodyScan: true
      });
    } else {
      // K-Line ЭБУ семейства М74 / М74K / М75 (K-Line) / Bosch ME17.9.7 (ВАЗ и УАЗ K-Line):
      // ВАЗ поддерживают 21 01, АЦП 21 03, регистратор 21 05, ИМ 0x30 и сбросы 11 01 / 11 90;
      // УАЗ K-Line используют 21 01 (с встроенным АЦП/пропусками/детонацией/ДАД) и 21 04 (сервисные счётчики).
      const famId = this.detectedFamily.id;
      const isUazKline = isUazMe17Family(famId);
      const hasKlineReadiness =
        famId === 'vaz_m74' ||
        famId === 'vaz_m74k' ||
        famId === 'vaz_m75' ||
        isVazMe17Family(famId);
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        adc: true,
        actuators: true,
        regulators: true,
        resetWithInit: true,
        recorder2105: !isUazKline,
        readiness: hasKlineReadiness,
        obd2: true,
        vazBodyScan: true
      });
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
    if (this._ems31xxDelegate) {
      this._ems31xxDelegate.setEngineParams(params);
    }
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    if (this._canDelegate) return this._canDelegate.stopSession();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.stopSession();
    if (this._legacyDelegate) return this._legacyDelegate.stopSession();
    if (this._m73Delegate) {
      await this._m73Delegate.stopSession();
      return true;
    }
    if (this.elm?.isConnected) {
      await this.elm.send('AT PC', 400).catch(() => {});
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  override isPureObd2(): boolean {
    if (this._canDelegate) return this._canDelegate.isPureObd2();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.isPureObd2();
    return false;
  }

  private _getDirectKlineFamilyId(): string {
    if (this._canDelegate || this._ems31xxDelegate || this._legacyDelegate || this._m73Delegate) {
      return '';
    }
    if (this.detectedBus === 'CAN') return '';
    return this.detectedFamily?.id || this.ecuFamily;
  }

  private _isM74KlineFamily(famId: string): boolean {
    return (
      famId === 'vaz_m74' || famId === 'vaz_m74k' || famId === 'vaz_m75' || isVazMe17Family(famId)
    );
  }

  private _isMe1797KlineFamily(famId: string): boolean {
    return isUazMe17Family(famId);
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getExtraSupportedSensorIds();
    if (this._canDelegate) return this._canDelegate.getExtraSupportedSensorIds();
    if (this._legacyDelegate) return this._legacyDelegate.getExtraSupportedSensorIds();
    if (this._m73Delegate) return this._m73Delegate.getExtraSupportedSensorIds();
    const famId = this._getDirectKlineFamilyId();
    if (this._isM74KlineFamily(famId)) {
      return this._supportsMisfireFrame === false
        ? VAZ_M74_KLINE_EXTRA_SENSOR_IDS
        : ['misfires', ...VAZ_M74_KLINE_EXTRA_SENSOR_IDS];
    }
    if (this._isMe1797KlineFamily(famId)) {
      return isUazMe17KlineMapFamily(famId)
        ? [...VAZ_ME1797_KLINE_EXTRA_SENSOR_IDS, 'mapKpa', 'boostKpa']
        : VAZ_ME1797_KLINE_EXTRA_SENSOR_IDS;
    }
    if (isLegacyVazFamily(famId)) {
      return getLegacyVazExtraSensorIds(famId);
    }
    return [];
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getExtraSupportedFlagKeys();
    if (this._canDelegate) return this._canDelegate.getExtraSupportedFlagKeys();
    if (this._legacyDelegate) return this._legacyDelegate.getExtraSupportedFlagKeys();
    if (this._m73Delegate) return this._m73Delegate.getExtraSupportedFlagKeys();
    const famId = this._getDirectKlineFamilyId();
    if (this._isM74KlineFamily(famId)) {
      return VAZ_M74_KLINE_EXTRA_FLAG_KEYS;
    }
    if (this._isMe1797KlineFamily(famId)) {
      return VAZ_ME1797_KLINE_EXTRA_FLAG_KEYS;
    }
    if (isLegacyVazFamily(famId)) {
      return getLegacyVazExtraFlagKeys(famId);
    }
    return [];
  }

  get customPids(): CustomPidDef[] {
    if (this._ems31xxDelegate) return this._ems31xxDelegate.customPids;
    if (this._canDelegate) return this._canDelegate.customPids;
    if (this._legacyDelegate) return this._legacyDelegate.customPids;
    const userPids = Array.isArray(this.profile.customPids) ? this.profile.customPids : [];
    const famId = this._getDirectKlineFamilyId();
    const builtIn: CustomPidDef[] = [];
    if (this._isM74KlineFamily(famId)) {
      builtIn.push(...VAZ_M74_KLINE_2101_CUSTOM_PIDS);
      if (this._supportsMisfireFrame !== false) {
        builtIn.push(...VAZ_M74_KLINE_2102_CUSTOM_PIDS);
      }
      if (this._supportsKnockFrame2107 !== false) {
        builtIn.push(...VAZ_M74_KLINE_2107_CUSTOM_PIDS);
      }
    } else if (this._isMe1797KlineFamily(famId)) {
      if (famId !== 'uaz_me1797_mt') {
        builtIn.push(VAZ_M74_KLINE_2101_CUSTOM_PIDS[0]);
      }
      builtIn.push(
        ...VAZ_M74_KLINE_2107_CUSTOM_PIDS.filter(
          (p) => p.id !== 'knockRetardBase' && p.id !== 'knockRetardMax'
        )
      );
    } else if (isLegacyVazFamily(famId)) {
      builtIn.push(...getLegacyVazBuiltInCustomPids(famId));
    }
    if (builtIn.length === 0) return userPids;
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
    if (!Array.isArray(this.profile.customPids)) {
      this.profile.customPids = [];
    }
    const idx = this.profile.customPids.findIndex((p) => p.id === pid.id);
    if (idx >= 0) this.profile.customPids[idx] = { ...pid };
    else this.profile.customPids.push({ ...pid });
    this._canDelegate?.addCustomPid(pid);
    this._ems31xxDelegate?.addCustomPid(pid);
    this._legacyDelegate?.addCustomPid(pid);
  }

  resetPollScheduler(): void {
    this._ems31xxDelegate?.resetPollScheduler();
    this._canDelegate?.resetPollScheduler();
  }

  getPollPresets(): readonly Ems312xPollPreset[] {
    return this._ems31xxDelegate?.getPollPresets() || [];
  }

  getActivePollPreset(): Ems312xPollGroupId | '' {
    return this._ems31xxDelegate?.getActivePollPreset() || '';
  }

  setActivePollPreset(presetId: string): boolean {
    if (!this._ems31xxDelegate) return false;
    return this._ems31xxDelegate.setActivePollPreset(presetId as Ems312xPollGroupId);
  }

  override isNativeKline(): boolean {
    if (this._ems31xxDelegate) return this._ems31xxDelegate.isNativeKline();
    if (this._canDelegate || this.detectedBus === 'CAN') return false;
    return true;
  }

  override getKeepAliveCommand(): string {
    if (this._canDelegate) return this._canDelegate.getKeepAliveCommand();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getKeepAliveCommand();
    if (this._legacyDelegate) return this._legacyDelegate.getKeepAliveCommand();
    if (this._m73Delegate) return this._m73Delegate.getKeepAliveCommand();
    return '3E';
  }

  override getDisplayName(): string {
    if (this._canDelegate) return this._canDelegate.getDisplayName();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getDisplayName();
    if (this._legacyDelegate) return this._legacyDelegate.getDisplayName();
    return this.detectedMatch?.name || this.detectedFamily?.name || this.protocolName;
  }

  override getKlineReinitConfig(): { iiaCmd: string; initHeader: string } | null {
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getKlineReinitConfig();
    if (this._canDelegate || this.detectedBus === 'CAN') return null;
    if (this._legacyDelegate) return this._legacyDelegate.getKlineReinitConfig();
    return { iiaCmd: 'AT IIA 10', initHeader: 'AT SH 81 10 F1' };
  }

  async checkEcuAlive(): Promise<boolean> {
    if (this._canDelegate) return this._canDelegate.checkEcuAlive();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.checkEcuAlive();
    if (this._legacyDelegate) {
      const ok = await this._legacyDelegate.checkEcuAlive();
      this._headersFallbackActive = this._legacyDelegate._headersFallbackActive;
      return ok;
    }
    if (this._m73Delegate) return this._m73Delegate.checkEcuAlive();
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    try {
      const r = await sendWithBusyRetry(this.elm, '3E', 600, {
        reqSidHex: '3E',
        delayFn: (ms) => this.delay(ms)
      });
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
    if (this._ems31xxDelegate) {
      const d = await this._ems31xxDelegate.pollCycle(activeSensorIds);
      if (d) {
        this.latestData = d;
        this._lastFrame2101At = this._ems31xxDelegate._lastFrame2101At || Date.now();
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
      if (d) {
        this.latestData = this._m73Delegate.latestData;
        this._lastFrame2101At = this._m73Delegate._lastFrame2101At || Date.now();
      }
      return d;
    }
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await sendWithBusyRetry(this.elm, '2101', 1200, {
      reqSidHex: '21',
      delayFn: (ms) => this.delay(ms)
    });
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
    if (famId === 'vaz_b797') {
      parsed = VazFrameParsers.parseBosch797Frame2101(frameInput, this.latestData);
    } else if (isUazMe17Family(famId)) {
      parsed = VazFrameParsers.parseMe1797KlineFrame2101(frameInput, this.latestData, {
        familyId: famId,
        hardwareId: this.detectedHardwareId,
        softwareId: this.detectedFirmware
      });
    } else if (famId === 'vaz_m73') {
      parsed = ItelmaM73Protocol.parseSharedFrame2101(frameInput, this.latestData);
    } else {
      parsed = VazFrameParsers.parseM74KlineFrame2101(frameInput, this.latestData);
    }
    if (parsed) {
      this._lastFrame2101At = Date.now();
      this._pollTick += 1;

      const isM74Kline = famId !== 'vaz_b797' && famId !== 'vaz_m73' && !isUazMe17Family(famId);

      // Периодическое чтение пропусков по цилиндрам раз в 4 цикла (без просадки FPS, с автоотключением при 7F 21)
      if (isM74Kline && this._supportsMisfireFrame !== false && this._pollTick % 4 === 0) {
        const rawMis = await this.elm.send('2102', 1100).catch(() => '');
        let misInput = rawMis;
        if (this._headersFallbackActive) {
          const parsedHdr = parseKwpFrame(rawMis);
          misInput = parsedHdr.ok ? parsedHdr.payloadHex : '';
        } else {
          const { text: stripped, hadDataError } = stripDataErrorTail(rawMis);
          if (hadDataError && looksLikeKwpHeaderedFrame(rawMis)) {
            const parsedHdr = parseKwpFrame(rawMis);
            misInput = parsedHdr.ok ? parsedHdr.payloadHex : '';
          } else {
            misInput = stripped;
          }
        }
        const misParsed = misInput
          ? VazFrameParsers.parseM74KlineFrame2102(misInput, this.latestData)
          : null;
        if (misParsed) {
          this._supportsMisfireFrame = true;
        } else if (_checkKwpNegativeNrc(rawMis, '21')) {
          this._supportsMisfireFrame = false;
        }
      }

      // Периодическое чтение кадра детонации `21 07` на K-Line М74 раз в 6 циклов (с автоотключением при 7F 21)
      if (isM74Kline && this._supportsKnockFrame2107 !== false && this._pollTick % 6 === 0) {
        const rawKnock = await this.elm.send('2107', 1100).catch(() => '');
        let knockInput = rawKnock;
        if (this._headersFallbackActive) {
          const parsedHdr = parseKwpFrame(rawKnock);
          knockInput = parsedHdr.ok ? parsedHdr.payloadHex : '';
        } else {
          const { text: stripped, hadDataError } = stripDataErrorTail(rawKnock);
          if (hadDataError && looksLikeKwpHeaderedFrame(rawKnock)) {
            const parsedHdr = parseKwpFrame(rawKnock);
            knockInput = parsedHdr.ok ? parsedHdr.payloadHex : '';
          } else {
            knockInput = stripped;
          }
        }
        const knockParsed = knockInput
          ? VazFrameParsers.parseM74KlineFrame2107(knockInput, this.latestData)
          : null;
        if (knockParsed) {
          this._supportsKnockFrame2107 = true;
        } else if (_checkKwpNegativeNrc(rawKnock, '21')) {
          this._supportsKnockFrame2107 = false;
        }
      }

      return this.latestData;
    }
    return null;
  }

  async restoreBusConfig(): Promise<boolean> {
    this._regulatorBusActive = false;
    if (this._canDelegate) {
      return this._canDelegate.restoreBusConfig();
    }
    if (this._ems31xxDelegate) {
      return this._ems31xxDelegate.restoreBusConfig();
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
    if (this._ems31xxDelegate) return this._ems31xxDelegate.readDtcCodes();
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
      const parsed = _parseKwpDtcs(
        raw,
        ecuLabel,
        (c) => lookupCatalogDtc(c, { system: 'engine', brand }),
        this._headersFallbackActive
      );
      if (parsed === null) {
        const nrc = _checkKwpNegativeNrc(raw, '18');
        if (nrc) {
          throw new Error(`ЭБУ ВАЗ отклонил запрос ошибок (7F 18 ${nrc})`);
        }
        if (!raw || /NO\s*DATA|ERROR|UNABLE|STOPPED|\?/i.test(raw)) {
          throw new Error('ЭБУ ВАЗ не ответил на запрос ошибок (проверьте зажигание)');
        }
        throw new Error(
          `Некорректный ответ ЭБУ ВАЗ на запрос ошибок: ${String(raw).slice(0, 32) || 'пусто'}`
        );
      }
      return parsed;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async clearDtcCodes(): Promise<boolean> {
    if (this._canDelegate) return this._canDelegate.clearDtcCodes();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.clearDtcCodes();
    if (this._legacyDelegate) return this._legacyDelegate.clearDtcCodes();
    if (this._m73Delegate) return this._m73Delegate.clearDtcCodes();
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST FF', 500).catch(() => {});
    await this.elm.send('AT SH 83 10 F1', 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 3500);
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
    if (this._ems31xxDelegate) {
      return this._ems31xxDelegate.readEcuInfo();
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
    const famId = this.detectedFamily?.id || this.ecuFamily;
    let recorder: Recorder2105Data | undefined;
    let me17Service04: EcuInfo['me17Service04'];
    if (isUazMe17Family(famId)) {
      // УАЗ Bosch ME17.9.7 / ME17.9.71 K-Line используют сервисный кадр `21 04` (`hf`/`lg`/`ah.java` K1), а не `21 05`
      try {
        const raw04 = await sendWithBusyRetry(this.elm, '2104', 1800, {
          reqSidHex: '21',
          delayFn: (ms) => this.delay(ms)
        });
        const parsed04 = VazFrameParsers.parseMe1797KlineFrame2104(raw04, this.latestData);
        if (parsed04) me17Service04 = parsed04;
      } catch (err) {
        if (!this.elm?.isConnected) throw err;
      }
    } else {
      try {
        recorder = await this.readRecorder2105();
      } catch (err) {
        if (!this.elm?.isConnected) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.elm.log(
          'warn',
          `Регистратор 21 05 недоступен (${msg}), возвращён базовый паспорт ЭБУ`
        );
      }
    }
    return {
      protocol: this.detectedFamily?.name || this.profile.name,
      bus: busLabel,
      vin: recorder?.vin || '—',
      calibrationId: this.detectedFirmware || recorder?.firmwareId || '—',
      hardwareId: this.detectedHardwareId || undefined,
      ecuName: this.detectedMatch?.name || this.detectedFamily?.name || 'ВАЗ ЭБУ',
      ecuMeta: this.detectedMatch || undefined,
      engineCode: recorder?.engineCode || undefined,
      programDate: recorder?.programDate || undefined,
      recorder,
      me17Service04,
      adapter: st
    };
  }

  getActiveM73Delegate(): ItelmaM73Protocol | null {
    return this._m73Delegate;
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
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getAdcProfile();
    if (this._legacyDelegate) return this._legacyDelegate.getAdcProfile();
    if (this._m73Delegate) return 'm73_hfm5';
    const fam = this.detectedFamily?.id || this.ecuFamily;
    if (
      fam === 'vaz_m74_can_map' ||
      fam === 'vaz_m86' ||
      fam === 'vaz_m86_cng' ||
      fam === 'uaz_m86' ||
      isUazMe17KlineMapFamily(fam) ||
      fam === 'uaz_me17971_can_vs35' ||
      fam === 'uaz_me17971_can_vs36'
    ) {
      return 'vaz_can_map';
    }
    if (
      fam === 'vaz_m74' ||
      fam === 'vaz_m75' ||
      fam === 'vaz_m74_can' ||
      fam === 'vaz_m74m' ||
      fam === 'vaz_me1797_can'
    ) {
      return 'vaz_can_freq_maf';
    }
    if (
      fam === 'vaz_m74_8' ||
      fam === 'vaz_m74_9' ||
      fam === 'vaz_m74k' ||
      fam === 'vaz_me1797' ||
      isUazMe17Family(fam)
    ) {
      return 'vaz_can_uds';
    }
    return 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    if (this._canDelegate) return this._canDelegate.getActuatorFamilyId();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.getActuatorFamilyId();
    if (this._legacyDelegate) return this._legacyDelegate.getActuatorFamilyId();
    return this.detectedFamily?.id || this.ecuFamily || 'vaz_m73';
  }

  private _klineHeaderForCmd(cmdHex: string): string {
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmt = (0x80 | byteLen).toString(16).toUpperCase();
    return `AT SH ${fmt} 10 F1`;
  }

  private async _delayInterruptibleKline(totalMs: number): Promise<void> {
    if (this.delay !== BaseProtocol.prototype.delay) {
      await this.delay(totalMs);
      return;
    }
    const endAt = Date.now() + totalMs;
    while (!this._abortActuatorFlag && this.elm?.isConnected) {
      const left = endAt - Date.now();
      if (left <= 0) break;
      await this.delay(Math.min(50, left));
    }
  }

  private async _sendKlineIoControl(
    cmdHex: string,
    timeoutMs = 1500
  ): Promise<{ ok: boolean; raw: string; nrc: string | null }> {
    const hdrCmd = this._klineHeaderForCmd(cmdHex);
    const shResp = await this.elm.send(hdrCmd, 500);
    if (!_isAtOk(shResp)) {
      throw new Error(`Адаптер не подтвердил заголовок ${hdrCmd} (${shResp || 'пусто'})`);
    }
    const raw = await this.elm.send(cmdHex, timeoutMs);
    const nrc = _checkKwpNegativeNrc(raw, '30');
    if (nrc) {
      return { ok: false, raw, nrc };
    }
    const okPayload = _extractKwpPayload(raw, 0x70, this._headersFallbackActive);
    return { ok: okPayload !== null, raw, nrc: null };
  }

  private _assertKlineIoResult(
    res: { ok: boolean; raw: string; nrc: string | null },
    label: string
  ): void {
    if (res.ok) return;
    if (res.nrc === '22') {
      throw new Error(
        `ЭБУ отклонил управление «${label}» (7F 30 22: условия безопасности не соблюдены).`
      );
    }
    if (res.nrc === '11' || res.nrc === '12' || res.nrc === '31' || res.nrc === '80') {
      throw new Error(
        `Механизм «${label}» не поддерживается данной прошивкой ЭБУ (7F 30 ${res.nrc}).`
      );
    }
    if (res.nrc) {
      throw new Error(`ЭБУ отклонил команду управления «${label}» (7F 30 ${res.nrc}).`);
    }
    throw new Error(`Нет подтверждения от ЭБУ для «${label}» (${res.raw || 'пустой ответ'}).`);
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
    if (this._ems31xxDelegate) {
      return null;
    }
    if (this._legacyDelegate) {
      const d = await this._legacyDelegate.pollAdcCycle();
      if (d) {
        this.latestData = d;
        this._lastFrame2101At = this._legacyDelegate._lastFrame2101At || this._lastFrame2101At;
      }
      return d;
    }
    if (this._m73Delegate) {
      const d = await this._m73Delegate.readConfiguredCycle({ targetFrame: '2103' });
      if (d) {
        this.latestData = this._m73Delegate.latestData;
        this._lastFrame2101At = this._m73Delegate._lastFrame2101At || this._lastFrame2101At;
      }
      return d;
    }

    // УАЗ Bosch ME17.9.7 / ME17.9.71 K-Line не поддерживает 21 03: АЦП встроен в 21 01 (v1+49..v1+64 и ДАД v1+127..128)
    const famId = this.detectedFamily?.id || this.ecuFamily;
    if (isUazMe17Family(famId)) {
      const polled = await this.pollCycle();
      if (polled) this._adcTick += 1;
      return polled;
    }

    // K-Line М74 / М74K / М75 / ВАЗ Bosch ME17.9.7(1): периодическая подсинхронизация 21 01 + кадр АЦП 21 03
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

    const raw = await sendWithBusyRetry(this.elm, '2103', 1200, {
      reqSidHex: '21',
      delayFn: (ms) => this.delay(ms)
    });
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

    const parsed = VazFrameParsers.parseM74KlineFrame2103(frameInput, this.latestData, {
      familyId: famId
    });
    if (!parsed) return null;
    this._adcTick += 1;
    return this.latestData;
  }

  async readRecorder2105(): Promise<Recorder2105Data> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.readRecorder2105();
    }
    if (this._m73Delegate) {
      return this._m73Delegate.readRecorder2105();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.readRecorder2105();
    }
    const famId = this.detectedFamily?.id || this.ecuFamily;
    const parsed = await readKlineRecorder2105(this.elm, {
      ecuLabel: this.detectedMatch?.name || this.detectedFamily?.name || 'ВАЗ ЭБУ',
      requireHeadered: this._headersFallbackActive,
      // OpenDiag `kl.java` J1: М74 / М74K / М75 / ВАЗ ME17.9.7 K-Line используют раскладку `'j72'`
      schema: this._isM74KlineFamily(famId) ? 'j72' : 'm73',
      restoreBusConfig: () => this.restoreBusConfig(),
      onRawResponse: (raw) => this._trackDesyncAndMaybeEnableHeaders(raw, '21')
    });
    this.latestRecorder = parsed;
    return parsed;
  }

  private async _readFreshKlineSafetyState(): Promise<{
    speed: number;
    rpm: number;
    flags?: TelemetryData['flags'];
  } | null> {
    for (let i = 0; i < 2; i++) {
      if (!this.elm?.isConnected) return null;
      await this.elm.send('AT SH 81 10 F1', 400).catch(() => '');
      const parsed = await this.pollCycle().catch(() => null);
      if (parsed) {
        return {
          speed: parsed.speed,
          rpm: parsed.rpm,
          flags: parsed.flags
        };
      }
      if (i === 0) await this.delay(80);
    }
    return null;
  }

  async runActuatorTest(
    testType: string,
    options: (M73ActuatorRunOptions & { skipSafetyRead?: boolean }) | null = null
  ): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      this._canDelegate._abortActuatorTest = this._abortActuatorFlag;
      return this._canDelegate.runActuatorTest(testType, options);
    }
    if (this._ems31xxDelegate) {
      this._ems31xxDelegate._abortActuatorTest = this._abortActuatorFlag;
      return this._ems31xxDelegate.runActuatorTest(testType, options);
    }
    if (this._legacyDelegate) {
      this._legacyDelegate._abortActuatorTest = this._abortActuatorFlag;
      return this._legacyDelegate.runActuatorTest(testType, options);
    }
    if (this._m73Delegate) {
      this._m73Delegate._abortActuatorTest = this._abortActuatorFlag;
      return this._m73Delegate.runActuatorTest(testType, options);
    }

    // K-Line М74 / М74K / М75 / ВАЗ Bosch ME17.9.7(1) (`m74_im_menu.xml`, 1-2-3-4 с `0E`)
    // и УАЗ Bosch ME17.9.7 / ME17.9.71 (`b18_im_menu.xml`, 1-2-3-4 без `0E`): KWP2000 IOControl 0x30
    const famId = this.detectedFamily?.id || this.ecuFamily;
    const map = isUazMe17Family(famId)
      ? VazCanUdsProtocol.UAZ_ME1797_KLINE_ACTUATOR_MAP
      : VazCanUdsProtocol.M74_ACTUATOR_MAP;
    const target = map[testType];
    if (!target) {
      throw new Error(
        `Механизм «${testType}» не поддерживается ЭБУ ${this.detectedFamily?.name || famId}`
      );
    }
    if (this._abortActuatorFlag) {
      this._abortActuatorFlag = false;
      return false;
    }

    const isInjector = /^inj[1-4]_test$/.test(testType);
    const allowIdleBalance = Boolean(options?.allowIdleCylinderBalance && isInjector);
    const allowRunning = ALLOWED_ON_RUNNING_KLINE_ACTUATORS.has(testType);
    const safety = options?.skipSafetyRead
      ? {
          speed: this.latestData.speed,
          rpm: this.latestData.rpm,
          flags: this.latestData.flags
        }
      : await this._readFreshKlineSafetyState();

    if (!safety) {
      throw new Error('Не удалось проверить состояние двигателя (нет ответа 21 01).');
    }
    if (safety.speed > 0) {
      throw new Error('Тесты ИМ заблокированы: автомобиль в движении (скорость > 0 км/ч).');
    }
    if (allowIdleBalance) {
      if (safety.rpm < 500 || safety.rpm > 1500) {
        throw new Error(
          `Баланс цилиндров заблокирован: обороты (${safety.rpm} об/мин) вне допустимого диапазона ХХ 500–1500 об/мин.`
        );
      }
      if (safety.flags && safety.flags.idle === false) {
        throw new Error('Баланс цилиндров заблокирован: отсутствует признак холостого хода.');
      }
    } else if (!allowRunning && safety.rpm > 0) {
      throw new Error(
        `Тест «${target.name}» заблокирован: двигатель работает (${safety.rpm} об/мин). Разрешено только при заглушенном ДВС.`
      );
    }

    const idUpper = target.id.toUpperCase().padStart(2, '0');
    const holdDurationMs =
      typeof options?.durationMs === 'number' && options.durationMs > 0
        ? options.durationMs
        : target.duration;
    const onSample = typeof options?.onSample === 'function' ? options.onSample : null;

    this.elm.log('info', `[K-Line ИМ] Запуск теста: ${target.name} (ID ${idUpper})`);
    this._regulatorBusActive = false;
    let controlAcquired = false;
    let activationAttempted = false;
    let activationRejected = false;

    try {
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST 40', 500).catch(() => '');

      const initRes = await this._sendKlineIoControl(`30${idUpper}01`, 1500);
      this._assertKlineIoResult(initRes, target.name);
      controlAcquired = true;
      if (this._abortActuatorFlag) return false;

      activationAttempted = true;
      const onRes = await this._sendKlineIoControl(`30${idUpper}06FF`, 1800);
      if (!onRes.ok && onRes.nrc) activationRejected = true;
      this._assertKlineIoResult(onRes, target.name);

      const stepWaitMs = onSample ? 350 : 650;
      const useWallClock = this.delay === BaseProtocol.prototype.delay;
      const startAt = Date.now();
      let virtualElapsed = 0;
      while (!this._abortActuatorFlag && this.elm.isConnected) {
        const elapsed = useWallClock ? Date.now() - startAt : virtualElapsed;
        const remaining = holdDurationMs - elapsed;
        if (remaining <= 0) break;
        const waitMs = Math.min(stepWaitMs, remaining);
        await this._delayInterruptibleKline(waitMs);
        virtualElapsed += waitMs;
        if (this._abortActuatorFlag || !this.elm.isConnected) break;
        const afterElapsed = useWallClock ? Date.now() - startAt : virtualElapsed;
        if (holdDurationMs - afterElapsed <= 150) break;
        try {
          if (onSample) {
            await this.elm.send('AT SH 81 10 F1', 400).catch(() => '');
            const sample = await this.pollCycle().catch(() => null);
            if (sample && onSample(sample) === false) {
              this._abortActuatorFlag = true;
              break;
            }
          }
          await this._sendKlineIoControl(`30${idUpper}01`, 800);
        } catch {
          if (!this.elm.isConnected) break;
        }
      }

      return !this._abortActuatorFlag;
    } finally {
      this._abortActuatorFlag = false;
      const needOff = activationAttempted && !activationRejected;
      if (this.elm?.isConnected) {
        if (needOff) {
          for (let attempt = 0; attempt < 2 && this.elm.isConnected; attempt++) {
            try {
              const offRes = await this._sendKlineIoControl(`30${idUpper}0600`, 1200);
              if (offRes.ok) break;
            } catch {
              // ignore transient off retry error
            }
          }
        }
        if (controlAcquired && this.elm.isConnected) {
          if (needOff) await this.delay(60);
          await this._sendKlineIoControl(`30${idUpper}00`, 1200).catch(() => {});
        }
        await this.restoreBusConfig();
      }
    }
  }

  async readActuatorSetpoint(idHex: string): Promise<number | null> {
    if (this._legacyDelegate) {
      return this._legacyDelegate.readActuatorSetpoint(idHex);
    }
    if (this._m73Delegate) {
      return this._m73Delegate.readActuatorSetpoint(idHex);
    }
    return null;
  }

  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: (M73SetpointOptions & { skipSafetyRead?: boolean }) | null = null
  ): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.setActuatorSetpoint(idHex, rawByte, options);
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.setActuatorSetpoint(idHex, rawByte, options);
    }
    if (this._m73Delegate) {
      return this._m73Delegate.setActuatorSetpoint(idHex, rawByte, options);
    }

    if (typeof idHex !== 'string' || !/^[0-9A-Fa-f]{2}$/.test(idHex)) {
      throw new Error('Некорректный идентификатор регулятора ИМ');
    }
    if (!Number.isFinite(rawByte)) {
      throw new Error('Некорректное значение уставки регулятора');
    }
    if (options?.isCancelled?.()) {
      if (!options?.keepBusConfig) await this.restoreBusConfig();
      return false;
    }

    const idUp = idHex.toUpperCase();
    const byteHex = Math.max(0, Math.min(255, Math.round(rawByte)))
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');

    const safety =
      !this._regulatorBusActive && !options?.skipSafetyRead
        ? await this._readFreshKlineSafetyState()
        : { speed: this.latestData.speed, rpm: this.latestData.rpm };
    if (!safety) {
      throw new Error('Не удалось проверить скорость автомобиля (нет ответа 21 01).');
    }
    if (safety.speed > 0) {
      throw new Error(
        'Управление уставкой заблокировано: автомобиль в движении (скорость > 0 км/ч).'
      );
    }
    if (idUp === '55' && safety.rpm > 0) {
      throw new Error(
        'Управление дросселем (ID 55) разрешено только при заглушенном ДВС (0 об/мин).'
      );
    }

    try {
      if (!this._regulatorBusActive) {
        await this.elm.send('AT AT 0', 500).catch(() => '');
        await this.elm.send('AT ST 40', 500).catch(() => '');
        // OpenDiag `FragmentParams.java:533-584`: предварительный запрос `30 <ID> 01` перед уставкой `07`
        await this._sendKlineIoControl(`30${idUp}01`, 900).catch(() => {});
        this._regulatorBusActive = true;
      }
      if (options?.isCancelled?.()) {
        await this.restoreBusConfig();
        return false;
      }
      const res = await this._sendKlineIoControl(`30${idUp}07${byteHex}`, 1600);
      this._assertKlineIoResult(res, `Регулятор ${idUp}`);
      return true;
    } finally {
      if (!options?.keepBusConfig) {
        await this.restoreBusConfig();
      }
    }
  }

  async releaseActuatorControl(idHex: string): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.releaseActuatorControl(idHex);
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.releaseActuatorControl(idHex);
    }
    if (this._m73Delegate) {
      return this._m73Delegate.releaseActuatorControl(idHex);
    }

    const idUp = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST 40', 500).catch(() => '');
    try {
      const res = await this._sendKlineIoControl(`30${idUp}00`, 1200);
      return res.ok;
    } catch {
      return false;
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  restoreRegulatorBusConfig(): Promise<boolean> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.restoreRegulatorBusConfig();
    }
    if (this._ems31xxDelegate) {
      return this._ems31xxDelegate.restoreRegulatorBusConfig();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.restoreRegulatorBusConfig();
    }
    if (this._m73Delegate) {
      return this._m73Delegate.restoreRegulatorBusConfig();
    }
    return this.restoreBusConfig();
  }

  private async _executeKlineReset(
    subFnHex: '01' | '90',
    allowFallbackTo01 = false
  ): Promise<VazCanResetResult> {
    if (!this.elm?.isConnected) return 'failed';
    let speed = Number(this.latestData?.speed || 0);
    let rpm = Number(this.latestData?.rpm || 0);
    if (speed > 0 || rpm > 0) {
      const fresh = await this.pollCycle().catch(() => null);
      if (fresh) {
        speed = Number(fresh.speed || 0);
        rpm = Number(fresh.rpm || 0);
      }
    }
    if (speed > 0 || rpm > 0) {
      throw new Error(
        `Сброс ЭБУ заблокирован: разрешено строго на стоянке при заглушенном двигателе (текущие: ${speed} км/ч, ${rpm} об/мин).`
      );
    }
    const wasInitialized = this.isInitialized;
    let dispatched = false;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST FF', 500).catch(() => '');
      const shResp = await this.elm.send('AT SH 82 10 F1', 500);
      if (!_isAtOk(shResp)) return 'failed';

      const sendOne = async (sub: '01' | '90') => {
        dispatched = true;
        const raw = await this.elm.send(`11${sub}`, 3500);
        const nrc = _checkKwpNegativeNrc(raw, '11');
        if (nrc) return { status: 'failed' as const, nrc };
        const okPayload = _extractKwpPayload(raw, 0x51, this._headersFallbackActive);
        if (okPayload) {
          this.isInitialized = false;
          return { status: 'ok' as const, nrc: null };
        }
        const clean = _cleanHex(stripDataErrorTail(raw).text);
        if (
          (/NO\s*DATA|STOPPED/i.test(raw) || !clean || _hasKwpResponsePending78(raw, '11')) &&
          wasInitialized
        ) {
          this.isInitialized = false;
          return { status: 'uncertain' as const, nrc: null };
        }
        return { status: 'failed' as const, nrc: null };
      };

      const first = await sendOne(subFnHex);
      if (first.status !== 'failed') return first.status;
      if (allowFallbackTo01 && subFnHex === '90' && (first.nrc === '12' || first.nrc === '31')) {
        const second = await sendOne('01');
        return second.status;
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

  resetController(): Promise<VazCanResetResult> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.resetController();
    }
    if (this._ems31xxDelegate) {
      return this._ems31xxDelegate.resetController();
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.resetController();
    }
    if (this._m73Delegate) {
      return this._m73Delegate.resetController();
    }
    return this._executeKlineReset('01', false);
  }

  resetWithInit(): Promise<M73ResetResult> {
    if (this._canDelegate) {
      if (this._canDelegate.nativeUdsActive) {
        return this._canDelegate.resetWithInit();
      }
      return Promise.resolve('failed');
    }
    if (this._ems31xxDelegate) {
      return Promise.resolve('failed');
    }
    if (this._legacyDelegate) {
      return this._legacyDelegate.resetWithInit();
    }
    if (this._m73Delegate) {
      return this._m73Delegate.resetWithInit();
    }
    const famId = this.detectedFamily?.id || this.ecuFamily;
    if (famId === 'vaz_m74k') {
      return this._executeKlineReset('01', false);
    }
    return this._executeKlineReset('90', true);
  }

  resetConfiguration(): Promise<VazCanResetResult> {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.resetConfiguration();
    }
    throw new Error('Сброс конфигурации ЭБУ (11 91) доступен только для Итэлма М86 CAN');
  }

  async readCatalyst22000B() {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.readCatalyst22000B();
    }
    return null;
  }

  async readM86ExtraDids(dids?: readonly string[]) {
    if (this._canDelegate?.nativeUdsActive) {
      return this._canDelegate.readM86ExtraDids(dids);
    }
    return {};
  }

  async readRcoValue(): Promise<number | null> {
    if (this._legacyDelegate) {
      return this._legacyDelegate.readRcoValue();
    }
    return null;
  }

  async setRcoTemporary(value: number): Promise<number> {
    if (this._legacyDelegate) {
      return this._legacyDelegate.setRcoTemporary(value);
    }
    throw new Error('Регулировка RCO доступна только для ЭБУ Январь 5.1 / 7.2 / VS5.1 / M1.5.4');
  }

  async saveRcoToEcu(value: number): Promise<number> {
    if (this._legacyDelegate) {
      return this._legacyDelegate.saveRcoToEcu(value);
    }
    throw new Error('Запись RCO в ЭБУ доступна только для ЭБУ Январь 5.1 / 7.2 / VS5.1 / M1.5.4');
  }

  async releaseRcoControl(): Promise<boolean> {
    if (this._legacyDelegate) {
      return this._legacyDelegate.releaseRcoControl();
    }
    return false;
  }

  async readReadinessMonitors(): Promise<ReadinessResult> {
    if (this._canDelegate) return this._canDelegate.readReadinessMonitors();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.readReadinessMonitors();
    if (this._m73Delegate) return this._m73Delegate.readReadinessMonitors();
    const famId = this.detectedFamily?.id || this.ecuFamily;
    const supportsKlineReadiness =
      !this._legacyDelegate &&
      (famId === 'vaz_m73' || famId === 'vaz_b797' || this._isM74KlineFamily(famId));
    if (!supportsKlineReadiness) {
      throw new Error(
        'Мониторы готовности поддерживаются для CAN-блоков ВАЗ, а также K-Line М73 / Bosch M7.9.7+ / М74 / М75'
      );
    }
    const isFresh =
      this._lastFrame2101At > 0 && Date.now() - this._lastFrame2101At <= KLINE_READINESS_FRESH_MS;
    if (!isFresh) {
      const polled = await this.pollCycle();
      if (!polled) {
        throw new Error('ЭБУ ВАЗ не ответил на запрос кадра 21 01 для чтения мониторов готовности');
      }
    }
    return buildKlineReadinessResult(this.latestData);
  }

  async readMode06Tests(): Promise<Mode06TestResult[]> {
    if (this._canDelegate) return this._canDelegate.readMode06Tests();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.readMode06Tests();
    throw new Error('Тесты Mode 06 доступны для CAN-блоков ВАЗ');
  }

  async readFreezeFrame(): Promise<FreezeFrameResult> {
    if (this._canDelegate) return this._canDelegate.readFreezeFrame();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.readFreezeFrame();
    throw new Error('Стоп-кадр OBD-II (Mode 02) доступен для CAN-блоков ВАЗ');
  }

  async scanSupportedEcus(): Promise<DiscoveredEcu[]> {
    if (this._canDelegate) return this._canDelegate.scanSupportedEcus();
    if (this._ems31xxDelegate) return this._ems31xxDelegate.scanSupportedEcus();
    return [];
  }
}
