/**
 * Нативный диагностический протокол семейства ЭБУ Renault / Siemens / Continental:
 *  - EMS3132 (LADA Largus K-Line: Slow Init 5-baud `AT SP 4`, `AT IIA 7A`, `AT SH 81 7A F1`,
 *    с Fast Init fallback `AT SP 5`, сессия `10 C0`, паспорт `21 80`, keep-alive `3E`);
 *  - EMS3120 (LADA Largus 2 CAN 11-bit: `AT SP 6`, `7E0/7E8`, Flow Control, `10 81`/`10 C0`, `3E 01`);
 *  - EMS3125 (LADA Vesta / XRAY CAN 11-bit: `AT SP 6`, `7E0/7E8`, Flow Control, `10 81`/`10 C0`, `3E 01`).
 *
 * Реализует:
 *  - Двухветвевую инициализацию (K-Line 0x7A и CAN 11-bit 7E0/7E8) с автоклассификацией
 *    `ems3132` / `ems3120` / `ems3125` по `21 80` и стандартным UDS DID (`F180/F187/F190/F191/F194/F195`).
 *  - Живую телеметрию EMS3132 по нативным KWP-блокам `21 A2..21 AE` (~60 параметров + 17 флагов
 *    комплектации) с разнесением приоритетов через `PollSkipScheduler`.
 *  - Живую телеметрию EMS3120 / EMS3125 по реестру UDS DID (`22 2001..22 2C04`) с пакетным
 *    Multi-DID Mode 22 (авто-fallback на одиночные `22 XX XX` при NRC `13`/`31`) и пресетами опроса.
 *  - Прозрачный fallback на `Obd2Protocol` (Mode 01/03/04) с явной пометкой режима в паспорте ЭБУ,
 *    если прошивка не отвечает на нативные KWP/UDS кадры.
 *  - Чтение и сброс DTC (`17 FF 00` / `19 02 FF` -> единый формат CarLab с расшифровкой и FTB-симптомами
 *    через `src/core/dtc-catalog`, сброс `14 FF 00` / `14 FF FF FF`, поддержка `7F xx 78` ResponsePending).
 *  - Тесты ИМ по спецификации Renault IOControl SID 0x30 (EMS3132: ID `80/86/88/A7/9F/A0/94/82/83/9E`;
 *    EMS3120/3125: ID `02/35/36/37/38/04/03/20/27/29/30/31/32`) со строгими
 *    safety-проверками CarLab (`speed === 0` и `rpm === 0`).
 */

import type { AdcProfileKind } from '../adc-evaluator';
import {
  formatDtcWithSymptom,
  lookupDtc as lookupCatalogDtc,
  lookupFtbSymptom,
  normalizeFtbHex
} from '../dtc-catalog/index';
import { VAZ_EMS3132_DTC_DICT } from '../dtc-catalog/vaz-ems3132';
import { logElmCloneWarningIfNeeded } from '../elm-bus-tracker';
import {
  type ElmConnectionOptions,
  getActiveElmOptions,
  getSpacesAtCommand,
  normalizeElmOptions,
  resolveElmPollingTiming
} from '../elm-options';
import type {
  ActuatorDef,
  CustomPidDef,
  DiscoveredEcu,
  DtcCode,
  EcuFlagKey,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  KlineReinitConfig,
  Mode06TestResult,
  ReadinessResult,
  TelemetryData,
  UdsEcuTarget
} from '../types';
import { BaseProtocol } from './base';
import { extractCanNegativeResponse, extractCanPayload } from './can-codec';
import {
  bytesToHex as _bytesToHex,
  cleanElmHex as _cleanHex,
  bytesToAscii as _decodeAscii,
  formatDtc2Bytes as _formatDtc2Bytes,
  hexToBytes as _hexToBytes,
  isAtOk as _isAtOk,
  stripLeadingPending78 as _stripLeadingPending78
} from './hex-utils';
import {
  isBusInitErrorResponse,
  isLegacyElmV13,
  probeKlineBusActivity,
  sendFinalAtReset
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
  type EngineParamsInput,
  getPollRequestKey,
  IsoTpParser,
  Obd2Protocol,
  type ObdPollRequest,
  PollSkipScheduler
} from './obd2';
import {
  EMS312X_DID_BY_CUSTOM_ID,
  EMS312X_DID_REGISTRY,
  EMS312X_POLL_PRESETS,
  EMS3132_CUSTOM_SENSOR_DEFS,
  EMS3132_KWP_BLOCKS,
  type Ems312xPollGroupId,
  type Ems312xPollPreset,
  type Ems3132BlockHex,
  type Ems3132ConfigFlags,
  formatEms3132ConfigFlags,
  getEms312xCustomSensorDefs,
  getEms312xPollPreset,
  parseEms312xDidResponse,
  parseEms312xSingleDid,
  parseEms3132ConfigAE,
  parseEms3132KwpBlock
} from './vaz-ems31xx-params';
import { type FirmwareIdentification, identifyEcuFirmware } from './vaz-firmware-registry';

export {
  EMS312X_DID_BY_CUSTOM_ID,
  EMS312X_DID_REGISTRY,
  EMS312X_POLL_PRESETS,
  EMS3132_CUSTOM_SENSOR_DEFS,
  EMS3132_KWP_BLOCKS,
  type Ems312xPollGroupId,
  type Ems312xPollPreset,
  type Ems3132BlockHex,
  type Ems3132ConfigFlags,
  formatEms3132ConfigFlags,
  getEms312xCustomSensorDefs,
  getEms312xPollPreset,
  parseEms312xDidResponse,
  parseEms312xSingleDid,
  parseEms3132ConfigAE,
  parseEms3132KwpBlock
};

export const EMS3132_EXTRA_SENSOR_IDS: readonly string[] = Object.freeze([
  'mapKpa',
  'boostKpa',
  'baroKpa',
  'stft',
  'ltft',
  'o2Volt2',
  'purgeRate',
  'multAdapt',
  'idleAdapt'
]);

export const EMS312X_EXTRA_SENSOR_IDS: readonly string[] = Object.freeze([
  ...EMS3132_EXTRA_SENSOR_IDS,
  'addAdapt',
  'misfires'
]);

export const EMS3132_EXTRA_FLAG_KEYS: readonly EcuFlagKey[] = Object.freeze([
  'ac',
  'o2Ready',
  'purgeActive',
  'o2_2_loop',
  'o2_2_ready'
]);

export const EMS312X_EXTRA_FLAG_KEYS: readonly EcuFlagKey[] = Object.freeze([
  'ac',
  'o2Ready',
  'purgeActive'
]);

export type Ems31xxVariant = 'auto' | 'ems3132' | 'ems3120' | 'ems3125';
export type Ems31xxConcreteVariant = 'ems3132' | 'ems3120' | 'ems3125';
export type Ems31xxTransportMode = 'KLINE' | 'CAN';
export type Ems31xxTelemetryMode = 'native_kwp' | 'native_uds' | 'obd2_fallback';
export type Ems31xxResetResult = 'ok' | 'uncertain' | 'failed';

export interface Ems31xxIdentInfo {
  variant: Ems31xxConcreteVariant;
  bus: Ems31xxTransportMode;
  supplierCode?: string;
  partNumber?: string;
  hardwareNumber?: string;
  softwareNumber?: string;
  softwareVersion?: string;
  calibrationId?: string;
  bootSoftwareId?: string;
  vdiag?: string;
  vin?: string;
  rawIdent?: string;
  configFlags?: Ems3132ConfigFlags | null;
}

export interface Ems31xxIdent2180Parsed {
  partNumber: string;
  vdiag: string;
  supplierCode: string;
  hardwareNumber: string;
  softwareNumber: string;
  softwareVersion: string;
  calibrationId: string;
  asciiIdent: string;
}

export interface Ems31xxClassifyInput {
  bus?: Ems31xxTransportMode | null;
  softwareId?: string | null;
  hardwareId?: string | null;
  partNumber?: string | null;
  bootSoftwareId?: string | null;
  calibrationId?: string | null;
  rawIdent?: string | null;
  preferredVariant?: Ems31xxVariant | null;
}

export interface VazEms31xxOptions {
  id?: string;
  name?: string;
  variant?: Ems31xxVariant;
  ecuFamily?: string;
  firmwareId?: string;
  hardwareId?: string;
  detectedMatch?: FirmwareIdentification | null;
  busHint?: Ems31xxTransportMode;
  pollPreset?: Ems312xPollGroupId;
  customPids?: CustomPidDef[];
  udsEcus?: UdsEcuTarget[];
  elmOptions?: Partial<ElmConnectionOptions> | null;
}

export interface VazEms31xxInitOptions {
  skipAtZ?: boolean;
  skipBusInit?: boolean;
  initialBus?: Ems31xxTransportMode;
  initialFirmware?: string;
  initialHardwareId?: string;
  initialRawIdent?: string;
  initialHeadersFallback?: boolean;
  cachedCanResponses?: Record<string, string>;
}

export interface VazEms31xxActuatorRunOptions {
  skipSafetyRead?: boolean;
  durationMs?: number;
  onSample?: (sample: TelemetryData) => boolean | undefined;
}

interface ExplicitRejectError extends Error {
  isExplicitReject?: boolean;
}

/**
 * Карта ИМ EMS3132 (K-Line 0x7A)
 * (Renault KWP2000 IOControl SID 0x30: `30 <ID> 00` старт / `30 <ID> 01` статус / `30 <ID> 11` стоп).
 */
export const EMS3132_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  pump_on: { id: '80', duration: 3000, name: 'Реле бензонасоса' },
  purge_valve_on: { id: '86', duration: 3000, name: 'Клапан продувки адсорбера' },
  o2_heater1_on: { id: '88', duration: 3500, name: 'Подогрев датчика кислорода 1' },
  o2_heater2_on: { id: 'A7', duration: 3500, name: 'Подогрев датчика кислорода 2' },
  fan1_on: { id: '9F', duration: 4000, name: 'Вентилятор охлаждения (1 скорость)' },
  fan2_on: { id: 'A0', duration: 4000, name: 'Вентилятор охлаждения (2 скорость)' },
  mil_test: { id: '94', duration: 3500, name: 'Лампа «Check Engine» (MIL)' },
  ac_on: { id: '82', duration: 3500, name: 'Муфта компрессора кондиционера' },
  iac_valve_on: { id: '83', duration: 3000, name: 'Регулятор холостого хода' },
  overheat_lamp_on: { id: '9E', duration: 3500, name: 'Лампа перегрева двигателя' }
});

/**
 * Карта ИМ EMS3120 / EMS3125 (CAN 7E0/7E8)
 * (Renault IOControl `30 <ID> 00` старт / `30 <ID> 01` статус / `30 <ID> 11` стоп,
 * с авто-fallback на UDS `2F 00 <ID> 03 FF` / `2F 00 <ID> 00`).
 */
export const EMS3120_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  pump_on: { id: '02', duration: 3000, name: 'Топливный насос' },
  inj1_test: { id: '35', duration: 2500, name: 'Форсунка цилиндра 1' },
  inj2_test: { id: '36', duration: 2500, name: 'Форсунка цилиндра 2' },
  inj3_test: { id: '37', duration: 2500, name: 'Форсунка цилиндра 3' },
  inj4_test: { id: '38', duration: 2500, name: 'Форсунка цилиндра 4' },
  fan2_on: { id: '04', duration: 4000, name: 'Вентилятор охлаждения (высокая скорость)' },
  fan1_on: { id: '03', duration: 4000, name: 'Вентилятор охлаждения (низкая скорость)' },
  purge_valve_on: { id: '20', duration: 3000, name: 'Клапан продувки адсорбера' },
  ac_on: { id: '27', duration: 3500, name: 'Реле компрессора кондиционера' },
  coil1_test: { id: '29', duration: 2500, name: 'Катушка зажигания 1' },
  coil2_test: { id: '30', duration: 2500, name: 'Катушка зажигания 2' },
  coil3_test: { id: '31', duration: 2500, name: 'Катушка зажигания 3' },
  coil4_test: { id: '32', duration: 2500, name: 'Катушка зажигания 4' }
});

const VARIANT_DISPLAY_NAMES: Readonly<Record<Ems31xxConcreteVariant, string>> = Object.freeze({
  ems3132: 'Siemens EMS3132 (K-Line, Largus)',
  ems3120: 'Continental EMS3120 (CAN, Largus 2)',
  ems3125: 'Continental EMS3125 (CAN, Vesta / XRAY)'
});

const EMS3132_MARKERS = [/EMS\s*3132/i, /\bS110140\w*/i, /SIRIUS\s*32/i];
const EMS3125_MARKERS = [
  /EMS\s*3125/i,
  /\bHW(?:4952|6049)R\b/i,
  /\b23710(?:66|75|78|86|93)\d*R\b/i
];
const EMS3120_MARKERS = [/EMS\s*3120/i, /\bHW4319R?\b/i, /\b23710(?:47|54|59|60|61)\d*R\b/i];

function _isMostlyPrintableAscii(bytes: Uint8Array, start = 0, end = bytes.length): boolean {
  const sliceEnd = Math.min(bytes.length, end);
  let total = 0;
  let printable = 0;
  for (let i = start; i < sliceEnd; i++) {
    const c = bytes[i];
    if (c === 0x00 || c === 0xff || c === 0x20) continue;
    total++;
    if (c >= 0x21 && c <= 0x7e) printable++;
  }
  return total >= 4 && printable / total >= 0.85;
}

function _hasPending78(raw: string | null | undefined, reqSidHex: string): boolean {
  const clean = _cleanHex(stripDataErrorTail(raw).text);
  return clean.includes(`7F${reqSidHex.slice(0, 2).toUpperCase()}78`);
}

function _isOnlyPending78(raw: string | null | undefined, reqSidHex: string): boolean {
  if (!raw) return false;
  const sid = reqSidHex.slice(0, 2).toUpperCase();
  const clean = _cleanHex(stripDataErrorTail(raw).text);
  if (!clean) return false;
  // Плоский формат: ровно (7F <SID> 78)+
  if (new RegExp(`^(?:7F${sid}78)+$`).test(clean)) return true;
  // CAN 11-bit SF формат: 7E8 03 7F <SID> 78 [padding]
  const canOnly = new RegExp(`^(?:7E[89A-F]037F${sid}78(?:[0-9A-F]{2}){0,4})+$`).test(clean);
  if (canOnly) return true;
  // KWP AT H1 формат: 83 F1 7A 7F <SID> 78 <CS>
  if (looksLikeKwpHeaderedFrame(raw)) {
    const parsed = parseKwpFrame(raw);
    if (
      parsed.ok &&
      parsed.payloadBytes.length === 3 &&
      parsed.payloadBytes[0] === 0x7f &&
      parsed.payloadBytes[1] === Number.parseInt(sid, 16) &&
      parsed.payloadBytes[2] === 0x78
    ) {
      return true;
    }
  }
  return false;
}

function _extractKlinePayload(
  rawResp: string | Uint8Array | null | undefined,
  positiveSidByte: number,
  requireHeadered = false,
  expectedSecondByte?: number
): Uint8Array | null {
  if (!rawResp) return null;
  const minLen =
    expectedSecondByte !== undefined
      ? 2
      : positiveSidByte === 0x51 || positiveSidByte === 0x54 || positiveSidByte === 0x7e
        ? 1
        : 2;
  if (rawResp instanceof Uint8Array) {
    if (rawResp.length < minLen || rawResp[0] !== positiveSidByte) return null;
    if (expectedSecondByte !== undefined && rawResp[1] !== expectedSecondByte) return null;
    return rawResp;
  }

  if (requireHeadered) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < minLen) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    if (expectedSecondByte !== undefined && parsed.payloadBytes[1] !== expectedSecondByte) {
      return null;
    }
    return parsed.payloadBytes;
  }

  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < minLen) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    if (expectedSecondByte !== undefined && parsed.payloadBytes[1] !== expectedSecondByte) {
      return null;
    }
    return parsed.payloadBytes;
  }

  let clean = _cleanHex(stripped);
  if (positiveSidByte >= 0x40) {
    const reqSidHex = (positiveSidByte - 0x40).toString(16).toUpperCase().padStart(2, '0');
    clean = _stripLeadingPending78(clean, reqSidHex);
  }
  if (!clean || clean.length < minLen * 2 || clean.startsWith('7F')) return null;

  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  const secondHex =
    expectedSecondByte !== undefined
      ? expectedSecondByte.toString(16).toUpperCase().padStart(2, '0')
      : null;

  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      if (secondHex) {
        if (pos + 3 >= clean.length) continue;
        if (clean[pos + 2] !== secondHex[0] || clean[pos + 3] !== secondHex[1]) continue;
      }
      return _hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

function _extractCanPayload(
  rawOrBytes: string | Uint8Array | null | undefined,
  expectedReqSidHex: string,
  expectedRespSid: number,
  expectedByte1?: number,
  expectedByte2?: number
): Uint8Array | null {
  return extractCanPayload(rawOrBytes, expectedReqSidHex, expectedRespSid, {
    sub1: expectedByte1,
    sub2: expectedByte2,
    preferredRxId: '7E8'
  });
}

function _extractNegativeResponse(
  rawResp: string | null | undefined,
  expectedReqSidHex: string,
  bus: Ems31xxTransportMode
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp) return null;
  if (bus === 'CAN') {
    return extractCanNegativeResponse(rawResp, expectedReqSidHex);
  }
  const sidUp = expectedReqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(sidUp, 16);
  const posSidNum = (reqSidNum + 0x40) & 0xff;
  const posSidHex = posSidNum.toString(16).toUpperCase().padStart(2, '0');

  const { text: stripped } = stripDataErrorTail(rawResp);
  if (bus === 'KLINE' && looksLikeKwpHeaderedFrame(stripped)) {
    const parsed = parseKwpFrame(rawResp);
    if (parsed.ok && parsed.payloadBytes.length >= 1) {
      if (parsed.payloadBytes[0] === posSidNum) return null;
      if (
        parsed.payloadBytes[0] === 0x7f &&
        parsed.payloadBytes[1] === reqSidNum &&
        parsed.payloadBytes.length >= 3 &&
        parsed.payloadBytes[2] !== 0x78
      ) {
        return {
          sid: parsed.payloadBytes[1],
          nrc: parsed.payloadBytes[2],
          rawHex: _bytesToHex(parsed.payloadBytes, 0, 3)
        };
      }
      if (!(parsed.payloadBytes[0] === 0x7f && parsed.payloadBytes[2] === 0x78)) {
        return null;
      }
    }
  }

  const clean = _stripLeadingPending78(_cleanHex(stripped), sidUp);
  if (clean.length < 6 || clean.startsWith(posSidHex)) return null;
  const prefix = `7F${sidUp}`;
  if (clean.startsWith(prefix)) {
    const nrcHex = clean.slice(4, 6);
    if (nrcHex === '78') return null;
    return {
      sid: reqSidNum,
      nrc: Number.parseInt(nrcHex, 16),
      rawHex: `7F${sidUp}${nrcHex}`
    };
  }
  if (clean.length <= 20) {
    for (let pos = 0; pos + 5 < clean.length; pos += 2) {
      if (clean.slice(pos, pos + 4) === prefix) {
        const nrcHex = clean.slice(pos + 4, pos + 6);
        if (nrcHex === '78') continue;
        return {
          sid: reqSidNum,
          nrc: Number.parseInt(nrcHex, 16),
          rawHex: `7F${sidUp}${nrcHex}`
        };
      }
    }
  }
  return null;
}

function _isBgHandoffError(err: unknown): boolean {
  const rec = err as { isBgHandoff?: boolean; code?: unknown; message?: unknown } | null;
  return Boolean(
    rec &&
      (rec.isBgHandoff ||
        rec.code === 'BG_HANDOFF' ||
        String(rec.message || '').includes('BG_HANDOFF'))
  );
}

function _isFatalBusError(resp: string | null | undefined): boolean {
  return /CAN\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
    String(resp || '')
  );
}

/**
 * Классифицирует конкретную модификацию семейства EMS31xx (`ems3132` / `ems3120` / `ems3125`)
 * по шине, идентификаторам прошивки / железа (`21 80`, `F180`, `F187`, `F191`, `F194`, `F195`).
 */
export function classifyEms31xxVariant(input: Ems31xxClassifyInput): Ems31xxConcreteVariant {
  if (input.bus === 'KLINE') {
    return 'ems3132';
  }
  const combined = [
    input.softwareId,
    input.hardwareId,
    input.partNumber,
    input.bootSoftwareId,
    input.calibrationId,
    input.rawIdent
  ]
    .filter(Boolean)
    .join(' ');

  if (combined) {
    if (EMS3125_MARKERS.some((re) => re.test(combined))) return 'ems3125';
    if (EMS3120_MARKERS.some((re) => re.test(combined))) return 'ems3120';
    if (EMS3132_MARKERS.some((re) => re.test(combined))) return 'ems3132';
  }

  if (
    input.preferredVariant === 'ems3132' ||
    input.preferredVariant === 'ems3120' ||
    input.preferredVariant === 'ems3125'
  ) {
    return input.preferredVariant;
  }

  return 'ems3120';
}

/**
 * Чистые парсеры кадров Renault / Continental EMS3132 / EMS3120 / EMS3125.
 */
export const Ems31xxFrameParsers = {
  /**
   * Разбирает ответ на Renault `21 80` -> `61 80 ...` (K-Line или CAN ISO-TP).
   * Поддерживает как стандартный 26-байтный двоичный/BCD блок идентификации Renault,
   * так и ASCII-идентификатор прошивки (`S110140025A`, `EMS3132`, `EMS3120`, `HW4319R`).
   */
  parseIdent2180(
    rawOrBytes: string | Uint8Array | null | undefined,
    bus: Ems31xxTransportMode = 'KLINE',
    requireHeadered = false
  ): Ems31xxIdent2180Parsed | null {
    const bytes =
      bus === 'CAN'
        ? _extractCanPayload(rawOrBytes, '21', 0x61, 0x80)
        : _extractKlinePayload(rawOrBytes, 0x61, requireHeadered, 0x80);
    if (!bytes || bytes.length < 5) return null;

    const payload = bytes.subarray(2);
    if (_isMostlyPrintableAscii(payload)) {
      const ascii = _decodeAscii(payload);
      return {
        partNumber: '',
        vdiag: '',
        supplierCode: '',
        hardwareNumber: '',
        softwareNumber: ascii,
        softwareVersion: '',
        calibrationId: ascii,
        asciiIdent: ascii
      };
    }

    // Стандартный 26-байтный формат Renault KWP2000 `61 80` (24 байта после `61 80`):
    // [0..4] partNumber (5B), [5] vdiag (1B), [6..8] supplier ASCII (3B),
    // [9..13] hardwareNumber (5B), [14..15] swNumber (2B), [16..17] swVersion (2B),
    // [18..19] calibration (2B)
    const partNumber = payload.length >= 5 ? _bytesToHex(payload, 0, 5) : '';
    const vdiag = payload.length >= 6 ? _bytesToHex(payload, 5, 6) : '';
    const supplierCode = payload.length >= 9 ? _decodeAscii(payload, 6, 9) : '';
    const hardwareNumber = payload.length >= 14 ? _bytesToHex(payload, 9, 14) : '';
    const softwareNumber = payload.length >= 16 ? _bytesToHex(payload, 14, 16) : '';
    const softwareVersion = payload.length >= 18 ? _bytesToHex(payload, 16, 18) : '';
    const calibrationId = payload.length >= 20 ? _bytesToHex(payload, 18, 20) : softwareNumber;

    return {
      partNumber,
      vdiag,
      supplierCode,
      hardwareNumber,
      softwareNumber,
      softwareVersion,
      calibrationId,
      asciiIdent: _decodeAscii(payload)
    };
  },

  /**
   * Разбирает ASCII-ответ UDS `22 <DID>` -> `62 <HI> <LO> <ASCII...>` (F180/F187/F190/F191/F194/F195/0091/009A).
   */
  parseUdsAsciiDid(
    rawOrBytes: string | Uint8Array | null | undefined,
    didHex: string
  ): string | null {
    const cleanDid = String(didHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    if (cleanDid.length !== 4) return null;
    const hi = Number.parseInt(cleanDid.slice(0, 2), 16);
    const lo = Number.parseInt(cleanDid.slice(2, 4), 16);
    const bytes = _extractCanPayload(rawOrBytes, '22', 0x62, hi, lo);
    if (!bytes || bytes.length <= 3) return null;
    const ascii = _decodeAscii(bytes, 3);
    return ascii.length >= 2 ? ascii : null;
  },

  /**
   * Разбирает нативный KWP-блок EMS3132 (`61 A2..61 AD`).
   */
  parseEms3132KwpBlock,

  /**
   * Разбирает блок комплектации EMS3132 (`61 AE`, 17 флагов).
   */
  parseEms3132ConfigAE,

  /**
   * Разбирает одиночный или пакетный UDS-ответ EMS3120 / EMS3125 (`62 20xx..2Cxx`).
   */
  parseEms312xDidResponse,

  /**
   * Разбирает одиночный UDS DID EMS3120 / EMS3125 (`62 <DID> <DATA>`).
   */
  parseEms312xSingleDid,

  /**
   * Разбирает Renault KWP2000 DTC (`17 FF 00` -> `57 <count> [B1 B2 ST]...` или `18 00 FF 00` -> `58 ...`).
   */
  parseRenaultDtcs57(
    rawOrBytes: string | Uint8Array,
    ecuLabel = 'EMS3132',
    bus: Ems31xxTransportMode = 'KLINE',
    requireHeadered = false
  ): DtcCode[] | null {
    const bytes57 =
      bus === 'CAN'
        ? _extractCanPayload(rawOrBytes, '17', 0x57)
        : _extractKlinePayload(rawOrBytes, 0x57, requireHeadered);
    const bytes58 = bytes57
      ? null
      : bus === 'CAN'
        ? _extractCanPayload(rawOrBytes, '18', 0x58)
        : _extractKlinePayload(rawOrBytes, 0x58, requireHeadered);
    const bytes = bytes57 || bytes58;
    if (!bytes || bytes.length < 2) return null;
    const is57 = Boolean(bytes57);
    const count = bytes[1];
    if (count === 0) return [];

    const out: DtcCode[] = [];
    const seen = new Set<string>();
    for (let i = 2; i + 2 < bytes.length && out.length < count; i += 3) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      const st = bytes[i + 2];
      if (b1 === 0 && b2 === 0) continue;

      const code = _formatDtc2Bytes(b1, b2);
      if (seen.has(code)) continue;
      seen.add(code);

      const isActive = (st & 0x40) !== 0;
      const isStored = (st & 0x20) !== 0;
      const isMil = (st & 0x80) !== 0;
      const kwpSymptom = is57 ? st & 0x1f : undefined;
      let statusText = 'Сохранённая (KWP)';
      if (isActive && isMil) statusText = 'Активная, MIL (KWP)';
      else if (isActive) statusText = 'Текущая (KWP)';
      else if (isMil) statusText = 'Сохранённая, MIL (KWP)';

      out.push({
        code,
        desc: lookupCatalogDtc(code, { system: 'engine', brand: 'vaz' }),
        ecu: ecuLabel,
        statusByte: st,
        statusFormat: 'kwp',
        isActive,
        isStored,
        isMil,
        ...(kwpSymptom !== undefined ? { kwpSymptom } : {}),
        statusText
      });
    }
    return out;
  },

  /**
   * Разбирает UDS DTC (`19 02 FF` -> `59 02 <availMask> [B1 B2 FTB STATUS]...`) с FTB-симптомами.
   */
  parseUdsDtcs5902(
    rawOrBytes: string | Uint8Array,
    ecuLabel = 'EMS3120 / EMS3125'
  ): DtcCode[] | null {
    const bytes = _extractCanPayload(rawOrBytes, '19', 0x59, 0x02);
    if (!bytes || bytes.length < 3) return null;
    if (bytes.length < 7) return [];

    const out: DtcCode[] = [];
    const seen = new Set<string>();
    for (let i = 3; i + 3 < bytes.length; i += 4) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      const ftb = bytes[i + 2];
      const status = bytes[i + 3];
      if (b1 === 0 && b2 === 0) continue;
      // Фильтр OpenDiag b3.java: статус 0x50 (только флаги «тест не завершён», (status & 0xAF) === 0) не является активной/сохранённой ошибкой
      if ((status & 0xaf) === 0) continue;

      const baseCode = _formatDtc2Bytes(b1, b2);
      const ftbHex = ftb ? (normalizeFtbHex(ftb) ?? undefined) : undefined;
      const fullCode = ftbHex ? `${baseCode}-${ftbHex}` : baseCode;
      if (seen.has(fullCode)) continue;
      seen.add(fullCode);

      const ftbSymptom = ftbHex ? (lookupFtbSymptom(ftbHex) ?? undefined) : undefined;
      const isTestFailed = (status & 0x01) !== 0;
      const isPending = (status & 0x04) !== 0;
      const isConfirmed = (status & 0x08) !== 0;
      const isMil = (status & 0x80) !== 0;
      const isActive = isTestFailed || isConfirmed;

      let statusText = 'Сохранённая (UDS)';
      if (isTestFailed && isMil) statusText = 'Активная, MIL (UDS)';
      else if (isTestFailed) statusText = 'Активная (UDS)';
      else if (isConfirmed) statusText = 'Подтверждённая (UDS)';
      else if (isPending) statusText = 'Ожидающая (UDS)';

      out.push({
        code: fullCode,
        desc: formatDtcWithSymptom(baseCode, ftbHex, { system: 'engine', brand: 'vaz' }),
        ecu: ecuLabel,
        statusByte: status,
        statusFormat: 'uds',
        isActive,
        statusText,
        ftbHex,
        ftbSymptom
      });
    }
    return out;
  }
};

export interface Ems3132KlineProbeResult {
  bus: 'KLINE';
  radr: '7A';
  firmware: string;
  hardwareId: string;
  raw: string;
  usedFastInit: boolean;
}

/**
 * Основной класс протокола семейства Renault / Siemens / Continental EMS3132 / EMS3120 / EMS3125.
 */
export class VazEms31xxProtocol extends BaseProtocol {
  static Parsers = Ems31xxFrameParsers;
  static EMS3132_ACTUATOR_MAP = EMS3132_ACTUATOR_MAP;
  static EMS3120_ACTUATOR_MAP = EMS3120_ACTUATOR_MAP;

  ecuFamily = 'vaz_ems31xx';
  requestedVariant: Ems31xxVariant;
  variant: Ems31xxConcreteVariant = 'ems3120';
  detectedBus: Ems31xxTransportMode = 'CAN';
  telemetryMode: Ems31xxTelemetryMode = 'obd2_fallback';
  detectedProtocolName = 'Renault / Continental EMS31xx';
  detectedFirmware = '';
  detectedHardwareId = '';
  detectedMatch: FirmwareIdentification | null = null;
  identInfo: Ems31xxIdentInfo | null = null;
  ems3132ConfigFlags: Ems3132ConfigFlags | null = null;

  _lastFrame2101At = 0;
  _abortActuatorTest = false;
  _headersFallbackActive = false;
  _desyncResponseCount = 0;
  _klineProtocolCode: '4' | '5' = '4';
  _canSessionCmd: '1081' | '10C0' | '1003' = '1081';

  private _skipScheduler = new PollSkipScheduler();
  private _unsupportedKlineBlocks = new Set<Ems3132BlockHex>();
  private _unsupportedDids = new Set<string>();
  private _multiDidEnabled = true;
  private _activePollPresetId: Ems312xPollGroupId = 'core';
  private _busConfigDirty = false;
  private _obdFallback: Obd2Protocol | null = null;
  private _obdAuxHelper: Obd2Protocol | null = null;
  private _options: VazEms31xxOptions;
  private _elmOptionsOverride: Partial<ElmConnectionOptions> | null;

  constructor(elm: ElmTransportLike, options: VazEms31xxOptions | null = null) {
    super(elm, {
      id: options?.id || 'vaz_ems31xx',
      name: options?.name || 'EMS3132 / EMS3120 / EMS3125 (Largus / Vesta / XRAY)'
    });
    this._options = options || {};
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this.requestedVariant = options?.variant || 'auto';
    if (options?.pollPreset && EMS312X_POLL_PRESETS.some((p) => p.id === options.pollPreset)) {
      this._activePollPresetId = options.pollPreset;
    }
    if (this.requestedVariant === 'ems3132' || options?.busHint === 'KLINE') {
      this.variant = 'ems3132';
      this.detectedBus = 'KLINE';
    } else if (this.requestedVariant === 'ems3125') {
      this.variant = 'ems3125';
      this.detectedBus = 'CAN';
    } else {
      this.variant = 'ems3120';
      this.detectedBus = 'CAN';
    }
    this.detectedFirmware = options?.firmwareId || '';
    this.detectedHardwareId = options?.hardwareId || '';
    this.detectedMatch = options?.detectedMatch || null;
    this.capabilities = this._createCapabilitiesForMode(this.detectedBus);
  }

  private _createCapabilitiesForMode(bus: Ems31xxTransportMode) {
    const isCan = bus === 'CAN';
    return BaseProtocol.createDefaultCapabilities({
      adc: false,
      actuators: true,
      regulators: false,
      resetWithInit: false,
      recorder2105: false,
      freezeFrame: isCan,
      readiness: true,
      mode06: isCan,
      canScan: isCan,
      obd2: true,
      udsScan: isCan,
      vazBodyScan: true
    });
  }

  private _getElmOptions(): ElmConnectionOptions {
    const active = getActiveElmOptions();
    if (!this._elmOptionsOverride) return active;
    return normalizeElmOptions({ ...active, ...this._elmOptionsOverride });
  }

  get supportedMode01Pids(): Set<string> | undefined {
    return this._obdFallback?.supportedMode01Pids;
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    if (this.telemetryMode === 'native_kwp') {
      return EMS3132_EXTRA_SENSOR_IDS;
    }
    if (this.telemetryMode === 'native_uds') {
      return EMS312X_EXTRA_SENSOR_IDS;
    }
    return this._obdFallback ? this._obdFallback.getExtraSupportedSensorIds() : [];
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    if (this.telemetryMode === 'native_kwp') {
      return EMS3132_EXTRA_FLAG_KEYS;
    }
    if (this.telemetryMode === 'native_uds') {
      return EMS312X_EXTRA_FLAG_KEYS;
    }
    return this._obdFallback ? this._obdFallback.getExtraSupportedFlagKeys() : [];
  }

  get customPids(): CustomPidDef[] {
    if (this.telemetryMode === 'obd2_fallback' && this._obdFallback) {
      return this._obdFallback.customPids;
    }
    if (this.telemetryMode === 'native_kwp') {
      return [...EMS3132_CUSTOM_SENSOR_DEFS, ...(this._options.customPids || [])];
    }
    if (this.telemetryMode === 'native_uds') {
      return [
        ...getEms312xCustomSensorDefs(this._activePollPresetId),
        ...(this._options.customPids || [])
      ];
    }
    return this._options.customPids || [];
  }

  addCustomPid(pid: CustomPidDef): void {
    if (!Array.isArray(this._options.customPids)) {
      this._options.customPids = [];
    }
    const idx = this._options.customPids.findIndex((p) => p.id === pid.id);
    if (idx >= 0) this._options.customPids[idx] = { ...pid };
    else this._options.customPids.push({ ...pid });
    this._obdFallback?.addCustomPid(pid);
  }

  get nativeTelemetryActive(): boolean {
    return this.telemetryMode === 'native_kwp' || this.telemetryMode === 'native_uds';
  }

  get multiDidActive(): boolean {
    return this.telemetryMode === 'native_uds' && this._multiDidEnabled;
  }

  getPollPresets(): readonly Ems312xPollPreset[] {
    return this.telemetryMode === 'native_uds' ? EMS312X_POLL_PRESETS : [];
  }

  getActivePollPreset(): Ems312xPollGroupId {
    return this._activePollPresetId;
  }

  setActivePollPreset(presetId: Ems312xPollGroupId): boolean {
    if (!EMS312X_POLL_PRESETS.some((p) => p.id === presetId)) return false;
    if (this._activePollPresetId !== presetId) {
      this._activePollPresetId = presetId;
      this._skipScheduler.reset();
    }
    return true;
  }

  resetPollScheduler(): void {
    this._skipScheduler.reset();
    this._obdFallback?.resetPollScheduler();
  }

  getAdcProfile(): AdcProfileKind {
    return this.detectedBus === 'CAN' ? 'vaz_can_map' : 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    return this.variant === 'ems3132' ? 'vaz_ems3132' : 'vaz_ems31xx';
  }

  override isPureObd2(): boolean {
    return this.telemetryMode === 'obd2_fallback' && Boolean(this._obdFallback);
  }

  override isNativeKline(): boolean {
    return this.detectedBus === 'KLINE';
  }

  override getKeepAliveCommand(): string {
    if (this.telemetryMode === 'obd2_fallback' && this._obdFallback) {
      return '01 00';
    }
    return this.detectedBus === 'KLINE' ? '3E' : '3E01';
  }

  override getDisplayName(): string {
    return this.detectedMatch?.name || VARIANT_DISPLAY_NAMES[this.variant] || this.protocolName;
  }

  override getKlineReinitConfig(): KlineReinitConfig | null {
    if (this.detectedBus !== 'KLINE') return null;
    const isSlow = this._klineProtocolCode === '4';
    return {
      iiaCmd: 'AT IIA 7A',
      initHeader: 'AT SH 81 7A F1',
      protocolCode: this._klineProtocolCode,
      initCmd: isSlow ? 'AT SI' : 'AT FI',
      postInitCmd: '10C0',
      radr: '7A'
    };
  }

  /**
   * Статический зонд K-Line 0x7A (Slow Init `AT SP 4`, затем Fast Init `AT SP 5`) для автоопределения `vaz_auto`.
   */
  static async probeKline0x7A(
    elm: ElmTransportLike,
    options?: {
      elmOptions?: Partial<ElmConnectionOptions> | null;
      delayFn?: (ms: number) => Promise<void>;
    }
  ): Promise<Ems3132KlineProbeResult | null> {
    const delayFn =
      options?.delayFn ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
    const active = getActiveElmOptions();
    const elmOpts = options?.elmOptions
      ? normalizeElmOptions({ ...active, ...options.elmOptions })
      : active;
    const spacesCmd = getSpacesAtCommand(elmOpts);

    const runBranch = async (spCode: '4' | '5'): Promise<Ems3132KlineProbeResult | null> => {
      for (const cmd of [
        'AT E0',
        'AT L0',
        spacesCmd,
        'AT H0',
        'AT AL',
        'AT SW 00',
        'AT AT 0',
        'AT ST 40',
        `AT SP ${spCode}`,
        'AT IIA 7A',
        'AT SH 81 7A F1'
      ]) {
        await elm.send(cmd, 500).catch(() => '');
      }

      if (spCode === '4') {
        const siResp = await elm.send('AT SI', 3200).catch(() => '');
        if (isBusInitErrorResponse(siResp)) {
          return null;
        }
        if (hasStoppedToken(siResp)) {
          await delayFn(200);
          const siRetry = await elm.send('AT SI', 3200).catch(() => '');
          if (isBusInitErrorResponse(siRetry)) return null;
        }
      } else {
        const initCmd = elmOpts.bypassKlineInit || isLegacyElmV13(elm) ? '81' : 'AT FI';
        if (elmOpts.bypassKlineInit) {
          await elm.send('AT BI', 1200).catch(() => '');
        }
        const fiResp = await elm.send(initCmd, 2200).catch(() => '');
        if (isBusInitErrorResponse(fiResp)) return null;
      }

      const sdsRaw = await elm.send('10C0', 2200).catch(() => '');
      if (isBusInitErrorResponse(sdsRaw)) return null;
      const sdsOk = _extractKlinePayload(sdsRaw, 0x50, false) !== null;

      const idRaw = await elm.send('2180', 1800).catch(() => '');
      if (isBusInitErrorResponse(idRaw)) return null;
      const parsedId = Ems31xxFrameParsers.parseIdent2180(idRaw, 'KLINE', false);
      if (!sdsOk && !parsedId) return null;

      const firmware =
        parsedId?.asciiIdent ||
        parsedId?.calibrationId ||
        parsedId?.softwareNumber ||
        parsedId?.partNumber ||
        'EMS3132';
      const hardwareId = parsedId?.hardwareNumber || parsedId?.partNumber || '';
      return {
        bus: 'KLINE',
        radr: '7A',
        firmware,
        hardwareId,
        raw: idRaw || sdsRaw,
        usedFastInit: spCode === '5'
      };
    };

    const slow = await runBranch('4');
    if (slow) return slow;
    return runBranch('5');
  }

  private _createObdDelegate(): Obd2Protocol {
    const isCan = this.detectedBus === 'CAN';
    return new Obd2Protocol(this.elm, {
      id: this.protocolId,
      name: this.getDisplayName(),
      protocolCode: isCan ? '6' : '0',
      defaultHeader: isCan ? '7E0' : '',
      enableUdsScan: isCan,
      udsEcus: isCan
        ? this._options.udsEcus || [
            { tx: '7E0', rx: '7E8', name: `Двигатель (${this.getDisplayName()})` },
            { tx: '7E1', rx: '7E9', name: 'АКПП / АМТ' },
            { tx: '7E3', rx: '7EB', name: 'АБС Bosch 9.0 CAN' },
            { tx: '7E5', rx: '7ED', name: 'SRS CAN' }
          ]
        : [],
      customPids: this._options.customPids || []
    });
  }

  private _getObdAuxHelper(): Obd2Protocol {
    if (this._obdFallback) return this._obdFallback;
    if (!this._obdAuxHelper) {
      const helper = this._createObdDelegate();
      helper.busFormat = this.detectedBus === 'CAN' ? 'CAN_11BIT' : 'KWP';
      helper.isInitialized = true;
      this._obdAuxHelper = helper;
    }
    return this._obdAuxHelper;
  }

  private async _sendWithPending78Retry(
    cmd: string,
    reqSidHex: string,
    timeoutMs = 1600,
    maxWaits = 2
  ): Promise<string> {
    let raw = await sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      reqSidHex,
      delayFn: (ms) => this.delay(ms)
    });
    for (let wait = 0; wait < maxWaits && this.elm.isConnected; wait++) {
      if (!_isOnlyPending78(raw, reqSidHex)) {
        return raw;
      }
      this.elm.log(
        'info',
        `EMS31xx: ожидание ответа ЭБУ (7F ${reqSidHex.toUpperCase()} 78 ResponsePending), попытка ${wait + 1}/${maxWaits}...`
      );
      await this.delay(250);
      if (!this.elm.isConnected) return raw;
      raw = await sendWithBusyRetry(this.elm, cmd, timeoutMs, {
        reqSidHex,
        delayFn: (ms) => this.delay(ms)
      });
    }
    return raw;
  }

  private async _trackKlineDesync(rawResp: string, reqSidHex: string): Promise<void> {
    if (this.detectedBus !== 'KLINE' || this._headersFallbackActive) return;
    if (!isDesyncResponseForRequest(rawResp, reqSidHex)) {
      const sidByte = Number.parseInt(reqSidHex.slice(0, 2), 16);
      const expectedHex = ((sidByte + 0x40) & 0xff).toString(16).toUpperCase().padStart(2, '0');
      const cleaned = _cleanHex(stripDataErrorTail(rawResp).text);
      if (cleaned.startsWith(expectedHex)) {
        this._desyncResponseCount = 0;
      }
      return;
    }
    this._desyncResponseCount += 1;
    if (this._desyncResponseCount >= 2) {
      this._headersFallbackActive = true;
      this._desyncResponseCount = 0;
      if (this.elm?.isConnected) {
        await this.elm.send('AT H1', 500).catch(() => '');
      }
      this.elm.log(
        'warn',
        `EMS3132 KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа на SID ${reqSidHex} — включён AT H1`
      );
    }
  }

  /**
   * Настраивает K-Line 0x7A (Slow Init `AT SP 4` или Fast Init `AT SP 5`).
   */
  async configureKlineBus(
    spCode: '4' | '5' = this._klineProtocolCode,
    stCmd = 'AT ST 32'
  ): Promise<void> {
    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const timing = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 1',
      stCmd,
      fixedAutoStCmd: stCmd
    });
    const hdrCmd = this._headersFallbackActive ? 'AT H1' : 'AT H0';
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      hdrCmd,
      'AT AL',
      'AT SW 00',
      `AT SP ${spCode}`,
      'AT IIA 7A',
      'AT SH 81 7A F1',
      timing.atCmd,
      timing.stCmd
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    this._klineProtocolCode = spCode;
    this._busConfigDirty = false;
  }

  /**
   * Настраивает CAN 11-bit (`AT SP 6`, `7E0/7E8`) с явным ISO-TP Flow Control.
   */
  async configureCanBus(stCmd = 'AT ST 32'): Promise<void> {
    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const timing = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 1',
      stCmd,
      fixedAutoStCmd: stCmd
    });
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT AL',
      'AT D0',
      'AT SW 00',
      'AT SP 6',
      'AT SH 7E0',
      'AT FCSH 7E0',
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CRA 7E8',
      'AT CAF 1',
      timing.atCmd,
      timing.stCmd
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    this._busConfigDirty = false;
  }

  async restoreBusConfig(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    if (this.telemetryMode === 'obd2_fallback' && this._obdFallback) {
      this._busConfigDirty = false;
      return this._obdFallback.restoreBusConfig();
    }
    if (this.detectedBus === 'CAN') {
      await this.configureCanBus('AT ST 32');
    } else {
      await this.configureKlineBus(this._klineProtocolCode, 'AT ST 32');
    }
    return true;
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  /**
   * Инициализация ветки K-Line (EMS3132: Slow Init 5-baud `AT SP 4`, fallback Fast Init `AT SP 5`).
   */
  private async _initKlineBranch(initOpts?: VazEms31xxInitOptions | null): Promise<{
    ok: boolean;
    ident2180: Ems31xxIdent2180Parsed | null;
    rawIdent: string;
    vin?: string;
    busInitErrorCount: number;
  }> {
    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    let busInitErrorCount = 0;

    const tryInitWithSp = async (
      spCode: '4' | '5'
    ): Promise<{
      ok: boolean;
      ident2180: Ems31xxIdent2180Parsed | null;
      rawIdent: string;
      vin?: string;
    }> => {
      if (!initOpts?.skipBusInit) {
        for (const cmd of [
          'AT E0',
          'AT L0',
          spacesCmd,
          this._headersFallbackActive ? 'AT H1' : 'AT H0',
          'AT AL',
          'AT SW 00',
          'AT AT 0',
          'AT ST 40',
          `AT SP ${spCode}`,
          'AT IIA 7A',
          'AT SH 81 7A F1'
        ]) {
          await this.elm.send(cmd, 500).catch(() => '');
        }
        logElmCloneWarningIfNeeded(this.elm);

        if (spCode === '4') {
          // 5-baud Slow Init (ISO 14230-4 KWP Slow Init, RADR 0x7A)
          let siOk = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            const siResp = await this.elm.send('AT SI', 3200).catch(() => '');
            if (hasStoppedToken(siResp)) {
              await this.delay(200);
              continue;
            }
            if (isBusInitErrorResponse(siResp)) {
              busInitErrorCount++;
              continue;
            }
            // Если адаптер не знает AT SI ('?'), ELM327 выполнит 5-baud init автоматически на первом запросе 10C0
            siOk = true;
            break;
          }
          if (!siOk && busInitErrorCount >= 2) {
            return { ok: false, ident2180: null, rawIdent: '' };
          }
        } else {
          // Fast Init fallback (`AT SP 5`, `AT IIA 7A`, `AT SH 81 7A F1`, `AT FI` / `81`)
          const use81 = elmOpts.bypassKlineInit || isLegacyElmV13(this.elm);
          if (elmOpts.bypassKlineInit) {
            await this.elm.send('AT BI', 1200).catch(() => '');
          }
          const fiResp = await this.elm.send(use81 ? '81' : 'AT FI', 2200).catch(() => '');
          if (isBusInitErrorResponse(fiResp)) {
            busInitErrorCount++;
            return { ok: false, ident2180: null, rawIdent: '' };
          }
        }
      }

      // Расширенная диагностическая сессия Renault (`10 C0` -> `50 C0`)
      const sdsRaw = await this._sendWithPending78Retry('10C0', '10', 2200, 1).catch(() => '');
      if (isBusInitErrorResponse(sdsRaw)) {
        busInitErrorCount++;
        return { ok: false, ident2180: null, rawIdent: '' };
      }
      const sdsOk = _extractKlinePayload(sdsRaw, 0x50, this._headersFallbackActive) !== null;

      // Паспорт ЭБУ Renault `21 80` -> `61 80 ...`
      const idRaw = await this._sendWithPending78Retry('2180', '21', 1800, 1).catch(() => '');
      if (isBusInitErrorResponse(idRaw)) {
        busInitErrorCount++;
        return { ok: false, ident2180: null, rawIdent: '' };
      }
      const ident2180 = Ems31xxFrameParsers.parseIdent2180(
        idRaw,
        'KLINE',
        this._headersFallbackActive
      );

      if (!sdsOk && !ident2180) {
        return { ok: false, ident2180: null, rawIdent: '' };
      }

      // OpenDiag c9.java: чтение VIN на K-Line EMS3132 запросом `21 81` (`61 81 <17 ASCII VIN>`)
      let vin: string | undefined;
      const rawVin = await this._sendWithPending78Retry('2181', '21', 1400, 1).catch(() => '');
      const vinBytes = _extractKlinePayload(rawVin, 0x61, this._headersFallbackActive);
      if (vinBytes && vinBytes.length >= 19 && vinBytes[1] === 0x81) {
        const cand = _decodeAscii(vinBytes, 2, 19).replace(/[^A-HJ-NPR-Z0-9]/gi, '');
        if (cand.length >= 10) vin = cand;
      }

      this._klineProtocolCode = spCode;
      return { ok: true, ident2180, rawIdent: idRaw || sdsRaw, vin };
    };

    const slowRes = await tryInitWithSp('4');
    if (slowRes.ok) {
      return { ...slowRes, busInitErrorCount };
    }
    if (initOpts?.skipBusInit) {
      return { ok: false, ident2180: null, rawIdent: '', busInitErrorCount };
    }

    this.elm.log(
      'info',
      'EMS3132: Slow Init 5-baud (AT SP 4) не дал ответа, пробую Fast Init fallback (AT SP 5, 0x7A)...'
    );
    const fastRes = await tryInitWithSp('5');
    return { ...fastRes, busInitErrorCount };
  }

  /**
   * Инициализация ветки CAN 11-bit (EMS3120 / EMS3125: `AT SP 6`, `7E0/7E8`, Flow Control, `10 81`/`10 C0`, `21 80` / `22 F1 xx`).
   */
  private async _initCanBranch(initOpts?: VazEms31xxInitOptions | null): Promise<{
    ok: boolean;
    ident: Ems31xxIdentInfo | null;
  }> {
    if (initOpts?.skipBusInit) {
      const timing = resolveElmPollingTiming(this._getElmOptions(), {
        atCmd: 'AT AT 1',
        stCmd: 'AT ST 40',
        fixedAutoStCmd: 'AT ST 40'
      });
      await this.elm.send(timing.atCmd, 500).catch(() => '');
      await this.elm.send(timing.stCmd, 500).catch(() => '');
      this._busConfigDirty = false;
    } else {
      await this.configureCanBus('AT ST 40');
    }

    // Пробуем открыть Renault CAN диагностическую сессию: 10 81 -> 10 C0 -> 10 03
    let sessionOpened = false;
    for (const sdsCmd of ['1081', '10C0', '1003'] as const) {
      const sdsRaw = await this._sendWithPending78Retry(sdsCmd, '10', 1600, 1).catch(() => '');
      if (_isFatalBusError(sdsRaw)) {
        return { ok: false, ident: null };
      }
      if (_extractCanPayload(sdsRaw, '10', 0x50) !== null) {
        sessionOpened = true;
        this._canSessionCmd = sdsCmd;
        break;
      }
    }

    // Сбор идентификаторов Renault / UDS (`21 80`, `22 F1 80/87/90/91/94/95`, `22 00 9A/91`)
    // Повторно используем уже прочитанные во время CAN-автоопределения ответы, чтобы не дублировать запросы.
    const cachedCan = initOpts?.cachedCanResponses || {};
    let ident2180: Ems31xxIdent2180Parsed | null = null;
    let raw2180 = '';
    const rawId2180 =
      cachedCan['2180'] ??
      (await this._sendWithPending78Retry('2180', '21', 1500, 1).catch(() => ''));
    if (_isFatalBusError(rawId2180)) {
      return { ok: false, ident: null };
    }
    if (rawId2180) {
      ident2180 = Ems31xxFrameParsers.parseIdent2180(rawId2180, 'CAN');
      if (ident2180) raw2180 = rawId2180;
    }

    const readDid = async (did: string): Promise<string> => {
      const cmdKey = `22${did.toUpperCase()}`;
      const r =
        cachedCan[cmdKey] ??
        (await this._sendWithPending78Retry(cmdKey, '22', 1200, 1).catch(() => ''));
      if (!r || _isFatalBusError(r)) return '';
      return Ems31xxFrameParsers.parseUdsAsciiDid(r, did) || '';
    };

    const bootSoftwareId = await readDid('F180');
    const partNumber = (await readDid('F187')) || ident2180?.partNumber || '';
    const hardwareNumber =
      (await readDid('F191')) || this.detectedHardwareId || ident2180?.hardwareNumber || '';
    const softwareNumber =
      (await readDid('F194')) ||
      (await readDid('009A')) ||
      (await readDid('0091')) ||
      initOpts?.initialFirmware ||
      this.detectedFirmware ||
      ident2180?.asciiIdent ||
      ident2180?.softwareNumber ||
      '';
    const softwareVersion = (await readDid('F195')) || ident2180?.softwareVersion || '';
    let vin = await readDid('F190');
    if (!vin || vin.length < 10) {
      // OpenDiag b9.java / k9.java: VIN EMS3120/3125 также читается командой `21 81` (`61 81` + 17 ASCII)
      const raw2181 = await this._sendWithPending78Retry('2181', '21', 1200, 1).catch(() => '');
      const b81 = _extractCanPayload(raw2181, '21', 0x61, 0x81);
      if (b81 && b81.length >= 19) {
        let asciiVin = '';
        for (let i = 2; i < Math.min(b81.length, 19); i++) {
          const ch = b81[i];
          if (ch >= 0x20 && ch <= 0x7e) asciiVin += String.fromCharCode(ch);
        }
        asciiVin = asciiVin.trim();
        if (asciiVin.length >= 10) vin = asciiVin;
      }
    }

    const hasAnyIdent = Boolean(
      ident2180 ||
        bootSoftwareId ||
        partNumber ||
        hardwareNumber ||
        softwareNumber ||
        softwareVersion
    );

    // Если CAN-блок не ответил ни на сессию 10 xx, ни на один из идентификаторов — проверяем стандартный OBD-II 01 00
    if (!sessionOpened && !hasAnyIdent) {
      const obdProbe = await this.elm.send('0100', 1400).catch(() => '');
      if (_extractCanPayload(obdProbe, '01', 0x41, 0x00) === null) {
        return { ok: false, ident: null };
      }
    }

    const variant = classifyEms31xxVariant({
      bus: 'CAN',
      softwareId: softwareNumber,
      hardwareId: hardwareNumber,
      partNumber,
      bootSoftwareId,
      calibrationId: softwareVersion || ident2180?.calibrationId,
      rawIdent: raw2180 || initOpts?.initialRawIdent,
      preferredVariant: this.requestedVariant
    });

    const ident: Ems31xxIdentInfo = {
      variant,
      bus: 'CAN',
      supplierCode: ident2180?.supplierCode || undefined,
      partNumber: partNumber || undefined,
      hardwareNumber: hardwareNumber || undefined,
      softwareNumber: softwareNumber || undefined,
      softwareVersion: softwareVersion || undefined,
      calibrationId: softwareVersion || softwareNumber || ident2180?.calibrationId || undefined,
      bootSoftwareId: bootSoftwareId || undefined,
      vdiag: ident2180?.vdiag || undefined,
      vin: vin.length >= 10 ? vin : undefined,
      rawIdent: raw2180 || undefined
    };

    return { ok: true, ident };
  }

  /**
   * Прозрачное переключение живой телеметрии на стандартный `Obd2Protocol` (Mode 01/03/04),
   * с сохранением нативных ИМ, паспорта и DTC EMS31xx.
   */
  private async _activateObd2Fallback(reason: string): Promise<void> {
    this.elm.log(
      'warn',
      `EMS31xx (${this.variant.toUpperCase()}): расширенная телеметрия не поддержана (${reason}), включён прозрачный OBD-II fallback (Mode 01/03/04).`
    );
    const fallback = this._createObdDelegate();
    fallback.delay = this.delay.bind(this);
    await fallback.initEcu();
    if (this.detectedBus === 'CAN' && fallback.busFormat === 'CAN_11BIT') {
      for (const fcCmd of ['AT D0', 'AT FCSH 7E0', 'AT FCSD 30 00 01', 'AT FCSM 1']) {
        await fallback._sendAt(fcCmd, 500).catch(() => '');
      }
    }
    this._obdFallback = fallback;
    this.telemetryMode = 'obd2_fallback';
    this.latestData = fallback.latestData;
  }

  async initEcu(initOpts?: VazEms31xxInitOptions | null): Promise<boolean> {
    this.isInitialized = false;
    this._obdFallback = null;
    this._obdAuxHelper = null;
    this._skipScheduler.reset();
    this._unsupportedKlineBlocks.clear();
    this._unsupportedDids.clear();
    this._multiDidEnabled = true;
    this.ems3132ConfigFlags = null;
    this._lastFrame2101At = 0;
    this._abortActuatorTest = false;
    this._desyncResponseCount = 0;
    this._headersFallbackActive = Boolean(initOpts?.initialHeadersFallback);
    this._busConfigDirty = false;
    this.latestData = BaseProtocol.createEmptyData();
    this.identInfo = null;

    if (initOpts?.initialFirmware) this.detectedFirmware = initOpts.initialFirmware;
    if (initOpts?.initialHardwareId) this.detectedHardwareId = initOpts.initialHardwareId;

    if (!initOpts?.skipAtZ) {
      await this.elm.send('AT Z', 1500).catch(() => {});
      await this.delay(100);
    }

    const preferKline =
      initOpts?.initialBus === 'KLINE' ||
      this.requestedVariant === 'ems3132' ||
      this._options.busHint === 'KLINE';
    const onlyCan =
      initOpts?.initialBus === 'CAN' ||
      this.requestedVariant === 'ems3120' ||
      this.requestedVariant === 'ems3125';

    let connectedBus: Ems31xxTransportMode | null = null;
    let klineBusInitErrors = 0;

    if (preferKline) {
      const kl = await this._initKlineBranch(initOpts);
      klineBusInitErrors = kl.busInitErrorCount;
      if (kl.ok) {
        connectedBus = 'KLINE';
        const id2180 = kl.ident2180;
        const sw =
          this.detectedFirmware ||
          id2180?.asciiIdent ||
          id2180?.calibrationId ||
          id2180?.softwareNumber ||
          id2180?.partNumber ||
          '';
        const hw = this.detectedHardwareId || id2180?.hardwareNumber || id2180?.partNumber || '';
        this.identInfo = {
          variant: 'ems3132',
          bus: 'KLINE',
          supplierCode: id2180?.supplierCode || undefined,
          partNumber: id2180?.partNumber || undefined,
          hardwareNumber: hw || undefined,
          softwareNumber: sw || undefined,
          softwareVersion: id2180?.softwareVersion || undefined,
          calibrationId: id2180?.calibrationId || sw || undefined,
          vdiag: id2180?.vdiag || undefined,
          vin: kl.vin || undefined,
          rawIdent: kl.rawIdent || undefined
        };
        this.variant = 'ems3132';
        this.detectedFirmware = sw;
        this.detectedHardwareId = hw;
      } else if (this.requestedVariant === 'auto' && !initOpts?.initialBus) {
        const can = await this._initCanBranch(initOpts);
        if (can.ok && can.ident) {
          connectedBus = 'CAN';
          this.identInfo = can.ident;
          this.variant = can.ident.variant;
          this.detectedFirmware =
            can.ident.softwareNumber || can.ident.calibrationId || this.detectedFirmware;
          this.detectedHardwareId =
            can.ident.hardwareNumber || can.ident.partNumber || this.detectedHardwareId;
        }
      }
    } else {
      const can = await this._initCanBranch(initOpts);
      if (can.ok && can.ident) {
        connectedBus = 'CAN';
        this.identInfo = can.ident;
        this.variant = can.ident.variant;
        this.detectedFirmware =
          can.ident.softwareNumber || can.ident.calibrationId || this.detectedFirmware;
        this.detectedHardwareId =
          can.ident.hardwareNumber || can.ident.partNumber || this.detectedHardwareId;
      } else if (!onlyCan) {
        const kl = await this._initKlineBranch(initOpts);
        klineBusInitErrors = kl.busInitErrorCount;
        if (kl.ok) {
          connectedBus = 'KLINE';
          const id2180 = kl.ident2180;
          const sw =
            this.detectedFirmware ||
            id2180?.asciiIdent ||
            id2180?.calibrationId ||
            id2180?.softwareNumber ||
            id2180?.partNumber ||
            '';
          const hw = this.detectedHardwareId || id2180?.hardwareNumber || id2180?.partNumber || '';
          this.identInfo = {
            variant: 'ems3132',
            bus: 'KLINE',
            supplierCode: id2180?.supplierCode || undefined,
            partNumber: id2180?.partNumber || undefined,
            hardwareNumber: hw || undefined,
            softwareNumber: sw || undefined,
            softwareVersion: id2180?.softwareVersion || undefined,
            calibrationId: id2180?.calibrationId || sw || undefined,
            vdiag: id2180?.vdiag || undefined,
            rawIdent: kl.rawIdent || undefined
          };
          this.variant = 'ems3132';
          this.detectedFirmware = sw;
          this.detectedHardwareId = hw;
        }
      }
    }

    if (!connectedBus) {
      let diagHint = 'Проверьте включение зажигания и подключение адаптера.';
      if (klineBusInitErrors >= 2) {
        const probe = await probeKlineBusActivity(this.elm);
        diagHint = probe.hint;
      }
      throw new Error(
        `ЭБУ Renault / Continental EMS3132 / EMS3120 / EMS3125 не обнаружен ни по CAN (7E0/7E8), ни по K-Line (0x7A). ${diagHint}`
      );
    }

    this.detectedBus = connectedBus;
    this.capabilities = this._createCapabilitiesForMode(connectedBus);
    this.detectedProtocolName = VARIANT_DISPLAY_NAMES[this.variant];

    const regMatch = identifyEcuFirmware({
      softwareId: this.detectedFirmware,
      hardwareId: this.detectedHardwareId,
      busHint: connectedBus
    });
    this.detectedMatch = {
      familyId: 'vaz_ems31xx',
      brand: 'vaz',
      name: VARIANT_DISPLAY_NAMES[this.variant],
      bus: connectedBus,
      euroClass: this.variant === 'ems3132' ? 'E3/E4' : this.variant === 'ems3125' ? 'E5' : 'E4/E5',
      throttleType: this.variant === 'ems3132' ? 'mechanical' : 'electronic',
      confidence: regMatch?.confidence || (this.detectedFirmware ? 'high' : 'medium'),
      matchedBy: regMatch?.matchedBy || (this.detectedFirmware ? 'softwareId' : 'busFallback')
    };

    // Зондирование нативной телеметрии:
    //  - K-Line EMS3132: родные KWP-блоки `21 A5` / `21 A9` / `21 A2` (+ однократное чтение комплектации `21 AE`);
    //  - CAN EMS3120 / EMS3125: UDS DID `22 2002` / `22 2001` / `22 2005` (Multi-DID с авто-fallback на одиночные).
    if (connectedBus === 'KLINE') {
      const probeOk = await this._probeKlineNativeBlocks();
      if (probeOk) {
        this.telemetryMode = 'native_kwp';
        this._lastFrame2101At = Date.now();
        // Однократно читаем блок комплектации 21 AE (17 флагов) при инициализации
        const rawAe = await this._sendWithPending78Retry('21AE', '21', 1500, 1).catch(() => '');
        const cfg = parseEms3132ConfigAE(rawAe, this._headersFallbackActive);
        if (cfg) {
          this.ems3132ConfigFlags = cfg;
          if (this.identInfo) this.identInfo.configFlags = cfg;
        }
        const timing = resolveElmPollingTiming(this._getElmOptions(), {
          atCmd: 'AT AT 1',
          stCmd: 'AT ST 32',
          fixedAutoStCmd: 'AT ST 32'
        });
        await this.elm.send(timing.atCmd, 500).catch(() => '');
        await this.elm.send(timing.stCmd, 500).catch(() => '');
      } else {
        await this._activateObd2Fallback('KWP-блоки 21 A2..A9 не поддержаны');
      }
    } else {
      const probeRes = await this._probeCanNativeDids();
      if (probeRes.ok) {
        this.telemetryMode = 'native_uds';
        this._lastFrame2101At = Date.now();
        const timing = resolveElmPollingTiming(this._getElmOptions(), {
          atCmd: 'AT AT 1',
          stCmd: 'AT ST 32',
          fixedAutoStCmd: 'AT ST 32'
        });
        await this.elm.send(timing.atCmd, 500).catch(() => '');
        await this.elm.send(timing.stCmd, 500).catch(() => '');
      } else {
        await this._activateObd2Fallback(
          probeRes.reason || 'UDS DID 22 2002/2001/2005 не поддержаны'
        );
      }
    }

    this.isInitialized = true;
    this.elm.log(
      'info',
      `EMS31xx инициализирован: ${VARIANT_DISPLAY_NAMES[this.variant]} [${this.detectedBus}], телеметрия=${this.telemetryMode}, прошивка=${this.detectedFirmware || '—'}`
    );
    return true;
  }

  setEngineParams(params: EngineParamsInput): void {
    this._obdFallback?.setEngineParams(params);
    this._obdAuxHelper?.setEngineParams(params);
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    this._abortActuatorTest = true;
    if (this._obdFallback) {
      return this._obdFallback.stopSession();
    }
    if (this.elm?.isConnected) {
      if (this.detectedBus === 'CAN') {
        await this.elm.send('AT CRA', 400).catch(() => '');
      }
      await this.elm.send('AT PC', 400).catch(() => '');
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    if (this.telemetryMode === 'obd2_fallback' && this._obdFallback) {
      return this._obdFallback.checkEcuAlive();
    }
    if (this._busConfigDirty) {
      await this.restoreBusConfig();
    }
    try {
      if (this.detectedBus === 'KLINE') {
        const r = await sendWithBusyRetry(this.elm, '3E', 800, {
          reqSidHex: '3E',
          delayFn: (ms) => this.delay(ms)
        });
        await this._trackKlineDesync(r, '3E');
        return (
          _extractKlinePayload(r, 0x7e, this._headersFallbackActive) !== null ||
          _extractNegativeResponse(r, '3E', 'KLINE') !== null
        );
      }
      const r = await sendWithBusyRetry(this.elm, '3E01', 800, {
        reqSidHex: '3E',
        delayFn: (ms) => this.delay(ms)
      });
      if (_extractCanPayload(r, '3E', 0x7e) !== null) return true;
      const r2 = await sendWithBusyRetry(this.elm, '3E00', 800, {
        reqSidHex: '3E',
        delayFn: (ms) => this.delay(ms)
      }).catch(() => '');
      return _extractCanPayload(r2, '3E', 0x7e) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Зондирование нативных KWP-блоков EMS3132 (`21 A5`, `21 A9`, `21 A2`).
   */
  private async _probeKlineNativeBlocks(): Promise<boolean> {
    let okCount = 0;
    for (const blk of ['A5', 'A9', 'A2'] as const) {
      const raw = await this._sendWithPending78Retry(`21${blk}`, '21', 1500, 1).catch(() => '');
      if (parseEms3132KwpBlock(blk, raw, this.latestData, this._headersFallbackActive)) {
        okCount += 1;
      } else {
        const neg = _extractNegativeResponse(raw, '21', 'KLINE');
        if (neg && (neg.nrc === 0x11 || neg.nrc === 0x12 || neg.nrc === 0x31)) {
          this._unsupportedKlineBlocks.add(blk);
        }
        // Если ни A5, ни A9 не ответили — блок не поддерживает нативные KWP-блоки EMS3132
        if (blk === 'A9' && okCount === 0) {
          return false;
        }
      }
    }
    return okCount > 0;
  }

  /**
   * Зондирование нативных UDS DID EMS3120 / EMS3125 (`22 2002`, `22 2001`, `22 2005`).
   * Сначала пробует пакетный Multi-DID `22 2002 2001 2005`, при NRC `13`/`31` или отказе —
   * автоматически откатывается на одиночные `22 XX XX`.
   */
  private async _probeCanNativeDids(): Promise<{ ok: boolean; reason?: string }> {
    const probeDids = ['2002', '2001', '2005'] as const;
    const multiRaw = await this._sendWithPending78Retry(
      `22${probeDids.join('')}`,
      '22',
      1500,
      1
    ).catch(() => '');
    const multiNeg = _extractNegativeResponse(multiRaw, '22', 'CAN');

    if (!multiNeg) {
      const parsed = parseEms312xDidResponse(multiRaw, this.latestData, probeDids);
      if (parsed && parsed.decodedDids.length >= 2) {
        this._multiDidEnabled = true;
        return { ok: true };
      }
      if (parsed && parsed.decodedDids.length === 1) {
        // ЭБУ декодировал только первый DID из пачки — отключаем Multi-DID и дочитываем остальные
        this._multiDidEnabled = false;
        for (const did of probeDids) {
          if (parsed.decodedDids.includes(did)) continue;
          const r = await this._sendWithPending78Retry(`22${did}`, '22', 1300, 1).catch(() => '');
          parseEms312xDidResponse(r, this.latestData, [did]);
        }
        return { ok: true };
      }
    }

    // Одиночное зондирование при NRC 13/12/31 или отсутствии ответа на Multi-DID
    let singleOkCount = 0;
    let lastNegHex = multiNeg?.rawHex || '';
    for (const did of probeDids) {
      const r = await this._sendWithPending78Retry(`22${did}`, '22', 1300, 1).catch(() => '');
      const parsed = parseEms312xDidResponse(r, this.latestData, [did]);
      if (parsed?.decodedDids.includes(did)) {
        singleOkCount += 1;
      } else {
        const neg = _extractNegativeResponse(r, '22', 'CAN');
        if (neg) {
          lastNegHex = neg.rawHex;
          if (neg.nrc === 0x31 || neg.nrc === 0x11 || neg.nrc === 0x12) {
            this._unsupportedDids.add(did);
          }
        }
      }
    }

    if (singleOkCount > 0) {
      if (multiNeg && (multiNeg.nrc === 0x13 || multiNeg.nrc === 0x12 || multiNeg.nrc === 0x31)) {
        this._multiDidEnabled = false;
      } else if (!multiNeg) {
        this._multiDidEnabled = false;
      }
      return { ok: true };
    }

    return { ok: false, reason: lastNegHex || 'UDS DID 22 2002/2001/2005 не поддержаны' };
  }

  private async _pollSingleUdsDid(did: string): Promise<{ ok: boolean; nrc?: number }> {
    const raw = await sendWithBusyRetry(this.elm, `22${did}`, 1200, {
      reqSidHex: '22',
      delayFn: (ms) => this.delay(ms)
    });
    const neg = _extractNegativeResponse(raw, '22', 'CAN');
    if (neg) {
      if (neg.nrc === 0x31 || neg.nrc === 0x11 || neg.nrc === 0x12) {
        this._unsupportedDids.add(did);
      }
      return { ok: false, nrc: neg.nrc };
    }
    const parsed = parseEms312xDidResponse(raw, this.latestData, [did]);
    return { ok: Boolean(parsed?.decodedDids.includes(did)) };
  }

  private _buildEms3132PollRequests(): ObdPollRequest[] {
    const reqs: ObdPollRequest[] = [];
    for (const blk of EMS3132_KWP_BLOCKS) {
      if (blk.initOnly || this._unsupportedKlineBlocks.has(blk.blockHex)) continue;
      reqs.push({
        isStandardMode01: false,
        pidHex: blk.blockHex,
        cmd: blk.cmd,
        header: '',
        rxFilter: '',
        priority: blk.skipCyclesTarget + 1,
        skipCyclesTarget: blk.skipCyclesTarget
      });
    }
    return reqs;
  }

  private _buildEms312xPollRequests(activeSensorIds: string[] | null): ObdPollRequest[] {
    const preset = getEms312xPollPreset(this._activePollPresetId);
    const didOrder: string[] = [];
    const seen = new Set<string>();

    const pushDid = (did: string) => {
      const up = did.toUpperCase();
      if (seen.has(up) || this._unsupportedDids.has(up)) return;
      if (!EMS312X_DID_REGISTRY.has(up)) return;
      seen.add(up);
      didOrder.push(up);
    };

    for (const did of preset.dids) {
      pushDid(did);
    }

    if (Array.isArray(activeSensorIds)) {
      for (const sid of activeSensorIds) {
        const cleanId = sid.startsWith('custom:') ? sid.slice(7) : sid;
        const def = EMS312X_DID_BY_CUSTOM_ID.get(cleanId);
        if (def) pushDid(def.did);
      }
    }

    const reqs: ObdPollRequest[] = [];
    for (const did of didOrder) {
      const def = EMS312X_DID_REGISTRY.get(did);
      if (!def) continue;
      reqs.push({
        isStandardMode01: false,
        pidHex: did,
        cmd: `22${did}`,
        header: '7E0',
        rxFilter: '7E8',
        priority: def.skipCyclesTarget + 1,
        skipCyclesTarget: def.skipCyclesTarget
      });
    }
    return reqs;
  }

  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    if (this.telemetryMode === 'obd2_fallback' && this._obdFallback) {
      const d = await this._obdFallback.pollCycle(activeSensorIds);
      if (d) {
        this.latestData = d;
        this._lastFrame2101At = Date.now();
      }
      return d;
    }
    if (this._busConfigDirty) {
      await this.restoreBusConfig();
    }

    // 1. EMS3132 K-Line 0x7A: нативные KWP-блоки 21 A2..AD с прореживанием через PollSkipScheduler
    if (this.detectedBus === 'KLINE') {
      const allReqs = this._buildEms3132PollRequests();
      if (allReqs.length === 0) return null;
      const { due } = this._skipScheduler.select(allReqs);
      const succeededKeys = new Set<string>();

      for (const req of due) {
        if (!this.elm?.isConnected) break;
        const blockHex = req.cmd.slice(2, 4).toUpperCase() as Exclude<Ems3132BlockHex, 'AE'>;
        const raw = await sendWithBusyRetry(this.elm, req.cmd, 1300, {
          reqSidHex: '21',
          delayFn: (ms) => this.delay(ms)
        });
        await this._trackKlineDesync(raw, '21');
        const parsed = parseEms3132KwpBlock(
          blockHex,
          raw,
          this.latestData,
          this._headersFallbackActive
        );
        if (parsed) {
          succeededKeys.add(getPollRequestKey(req));
        } else {
          const neg = _extractNegativeResponse(raw, '21', 'KLINE');
          if (neg && (neg.nrc === 0x11 || neg.nrc === 0x12 || neg.nrc === 0x31)) {
            this._unsupportedKlineBlocks.add(blockHex);
          }
        }
      }

      this._skipScheduler.commit(allReqs, due, succeededKeys);
      if (succeededKeys.size === 0) return null;
      this._lastFrame2101At = Date.now();
      return this.latestData;
    }

    // 2. EMS3120 / EMS3125 CAN UDS: пакетный Multi-DID Mode 22 с авто-fallback при NRC 13/31 и прореживанием
    const allReqs = this._buildEms312xPollRequests(activeSensorIds);
    if (allReqs.length === 0) return null;

    const { due, skipped } = this._skipScheduler.select(allReqs);
    const maxBatchSize = this._multiDidEnabled ? (this.elm?.state?.stnTxSeg ? 6 : 3) : 1;

    // Упаковываем редкие DID из skipped в свободные слоты последней пачки без лишних CAN-транзакций
    const scheduledReqs: ObdPollRequest[] = [...due];
    if (maxBatchSize > 1 && scheduledReqs.length > 0 && scheduledReqs.length % maxBatchSize !== 0) {
      const freeSlots = maxBatchSize - (scheduledReqs.length % maxBatchSize);
      const existingCmds = new Set(scheduledReqs.map((r) => r.cmd));
      let added = 0;
      for (const cand of skipped) {
        if (added >= freeSlots) break;
        if (!existingCmds.has(cand.cmd)) {
          scheduledReqs.push(cand);
          existingCmds.add(cand.cmd);
          added += 1;
        }
      }
    }

    const succeededKeys = new Set<string>();
    const reqByDid = new Map<string, ObdPollRequest>();
    for (const r of scheduledReqs) {
      reqByDid.set(r.cmd.slice(2, 6).toUpperCase(), r);
    }

    let cursor = 0;
    while (cursor < scheduledReqs.length && this.elm?.isConnected) {
      const chunkSize = this._multiDidEnabled ? maxBatchSize : 1;
      const batch = scheduledReqs.slice(cursor, cursor + chunkSize);
      cursor += batch.length;

      if (batch.length === 1) {
        const req = batch[0];
        const did = req.cmd.slice(2, 6).toUpperCase();
        const res = await this._pollSingleUdsDid(did);
        if (res.ok) succeededKeys.add(getPollRequestKey(req));
        continue;
      }

      const batchDids = batch.map((r) => r.cmd.slice(2, 6).toUpperCase());
      const multiCmd = `22${batchDids.join('')}`;
      const raw = await sendWithBusyRetry(this.elm, multiCmd, 1400, {
        reqSidHex: '22',
        delayFn: (ms) => this.delay(ms)
      });
      const neg = _extractNegativeResponse(raw, '22', 'CAN');

      if (neg && (neg.nrc === 0x13 || neg.nrc === 0x12 || neg.nrc === 0x31)) {
        if (neg.nrc === 0x13 || neg.nrc === 0x12) {
          this._multiDidEnabled = false;
          this.elm.log(
            'warn',
            `EMS31xx: ЭБУ отклонил пакетный Multi-DID (${neg.rawHex}), включён fallback на одиночные 22 XX XX.`
          );
        }

        let singleOk = 0;
        let singleNrc31 = 0;
        for (const req of batch) {
          if (!this.elm?.isConnected) break;
          const did = req.cmd.slice(2, 6).toUpperCase();
          const sRes = await this._pollSingleUdsDid(did);
          if (sRes.ok) {
            succeededKeys.add(getPollRequestKey(req));
            singleOk += 1;
          } else if (sRes.nrc === 0x31) {
            singleNrc31 += 1;
          }
        }

        // Если при NRC 31 на Multi-DID ни один одиночный DID не вернул NRC 31 — блок не поддерживает Multi-DID
        if (neg.nrc === 0x31 && singleNrc31 === 0 && singleOk > 0) {
          this._multiDidEnabled = false;
          this.elm.log(
            'warn',
            `EMS31xx: ЭБУ отклонил пакетный Multi-DID (${neg.rawHex}) при валидных одиночных DID — переключено на одиночные 22 XX XX.`
          );
        }
        continue;
      }

      const parsed = parseEms312xDidResponse(raw, this.latestData, batchDids);
      if (parsed && parsed.decodedDids.length > 0) {
        const decodedSet = new Set(parsed.decodedDids);
        for (const did of parsed.decodedDids) {
          const r = reqByDid.get(did);
          if (r) succeededKeys.add(getPollRequestKey(r));
        }

        if (parsed.decodedDids.length < batchDids.length) {
          // Если ЭБУ вернул только 1 DID на пакетный запрос без обрыва кадра — отключаем Multi-DID
          if (parsed.decodedDids.length === 1 && !parsed.truncated) {
            this._multiDidEnabled = false;
          }
          for (const req of batch) {
            if (!this.elm?.isConnected) break;
            const did = req.cmd.slice(2, 6).toUpperCase();
            if (decodedSet.has(did)) continue;
            const sRes = await this._pollSingleUdsDid(did);
            if (sRes.ok) succeededKeys.add(getPollRequestKey(req));
          }
        }
      } else {
        // Нечитаемый/пустой ответ на Multi-DID -> пробуем пачку поодиночке
        let fallbackOk = 0;
        for (const req of batch) {
          if (!this.elm?.isConnected) break;
          const did = req.cmd.slice(2, 6).toUpperCase();
          const sRes = await this._pollSingleUdsDid(did);
          if (sRes.ok) {
            succeededKeys.add(getPollRequestKey(req));
            fallbackOk += 1;
          }
        }
        if (fallbackOk > 0) {
          this._multiDidEnabled = false;
        }
      }
    }

    this._skipScheduler.commit(allReqs, scheduledReqs, succeededKeys);
    if (succeededKeys.size === 0) return null;
    this._lastFrame2101At = Date.now();
    return this.latestData;
  }

  /**
   * Входит в нативный диагностический контекст EMS31xx (актуально, если активен OBD-II fallback).
   * При `preferExtended === true` (для ИМ `30 xx` и сброса `11 01` на CAN EMS3120/3125)
   * открывает расширенную сессию `10 C0` / `10 03` вместо Default Session `10 81`.
   */
  private async _enterNativeDiagContext(options?: { preferExtended?: boolean }): Promise<void> {
    this._busConfigDirty = true;
    if (this.detectedBus === 'KLINE') {
      await this.configureKlineBus(this._klineProtocolCode, 'AT ST 40');
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST 40', 500).catch(() => '');
      await this._sendWithPending78Retry('10C0', '10', 1800, 1).catch(() => '');
    } else {
      await this.configureCanBus('AT ST 40');
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST 40', 500).catch(() => '');
      if (options?.preferExtended && this._canSessionCmd === '1081') {
        let extOpened = false;
        for (const extCmd of ['10C0', '1003'] as const) {
          const raw = await this._sendWithPending78Retry(extCmd, '10', 1500, 1).catch(() => '');
          if (_extractCanPayload(raw, '10', 0x50) !== null) {
            extOpened = true;
            break;
          }
        }
        if (!extOpened) {
          await this._sendWithPending78Retry(this._canSessionCmd, '10', 1500, 1).catch(() => '');
        }
      } else {
        await this._sendWithPending78Retry(this._canSessionCmd, '10', 1500, 1).catch(() => '');
      }
    }
  }

  /**
   * Разбирает проприетарные битовые карты ошибок Siemens EMS3132 (`21 A0`, `21 A1`, `21 AC`, `21 AD`),
   * в точности по алгоритму OpenDiag `e3.java` (`x0`, `y0`, `z0`, `A0`).
   */
  private _parseEms3132BitmapDtcs(
    frames: ReadonlyArray<{ cmd: '21A0' | '21A1' | '21AC' | '21AD'; raw: string }>,
    ecuLabel: string
  ): DtcCode[] | null {
    const specs: Record<
      '21A0' | '21A1' | '21AC' | '21AD',
      { sub: number; startByte: number; baseIdx: number; masks: readonly number[] }
    > = {
      '21A0': { sub: 0xa0, startByte: 2, baseIdx: 0, masks: [255, 255, 255, 255, 254, 254, 240] },
      '21A1': {
        sub: 0xa1,
        startByte: 2,
        baseIdx: 50,
        masks: [
          252, 252, 252, 252, 252, 255, 255, 255, 255, 255, 248, 248, 248, 255, 255, 224, 224, 224,
          224, 224
        ]
      },
      '21AC': { sub: 0xac, startByte: 2, baseIdx: 166, masks: [252, 255, 188, 193] },
      '21AD': { sub: 0xad, startByte: 6, baseIdx: 209, masks: [247, 247, 247, 247] }
    };

    let anyValid = false;
    const seen = new Set<string>();
    const dtcs: DtcCode[] = [];
    for (const f of frames) {
      const spec = specs[f.cmd];
      const payload = _extractKlinePayload(f.raw, 0x61, this._headersFallbackActive);
      if (!payload || payload.length < spec.startByte + 1 || payload[1] !== spec.sub) continue;
      anyValid = true;
      let idx = spec.baseIdx;
      for (let i = 0; i < spec.masks.length; i++) {
        const byteOff = spec.startByte + i;
        if (byteOff >= payload.length) break;
        const val = payload[byteOff];
        const mask = spec.masks[i];
        for (let bit = 0; bit < 8; bit++) {
          const bitMask = 0x80 >>> bit;
          if ((mask & bitMask) !== 0) {
            idx++;
            if ((val & bitMask) !== 0) {
              const hexId = idx.toString(16).toUpperCase().padStart(4, '0');
              // OpenDiag e3.java: проприетарный словарь EMS0001..EMS00ED, изолированный от SAE P0001
              const code = `EMS${hexId}`;
              if (!seen.has(code)) {
                seen.add(code);
                dtcs.push({
                  code,
                  desc: VAZ_EMS3132_DTC_DICT[code] || `Неисправность EMS3132 (${code})`,
                  ecu: ecuLabel,
                  statusByte: 0x40,
                  statusFormat: 'kwp',
                  isActive: true,
                  statusText: 'Активная (EMS3132)'
                });
              }
            }
          }
        }
      }
    }
    return anyValid ? dtcs : null;
  }

  /**
   * Чтение DTC:
   *  - K-Line (EMS3132): `17 FF 00` -> `18 00 FF 00` -> проприетарные битовые карты `21 A0/A1/AC/AD` (OpenDiag e3.java) -> OBD-II Mode `03`/`07`;
   *  - CAN (EMS3120/3125): `19 02 FF` -> `19 02 AF` -> `19 02 09` -> `17 FF 00` -> OBD-II Mode `03`/`07`.
   * Поддерживает `7F xx 78` ResponsePending и словарь `src/core/dtc-catalog`.
   */
  async readDtcCodes(): Promise<DtcCode[]> {
    const ecuLabel = this.getDisplayName();
    await this._enterNativeDiagContext();
    try {
      if (this.detectedBus === 'KLINE') {
        for (const q of [
          { cmd: '17FF00', sid: '17', hdr: 'AT SH 83 7A F1' },
          { cmd: '1800FF00', sid: '18', hdr: 'AT SH 84 7A F1' }
        ]) {
          await this.elm.send(q.hdr, 400).catch(() => '');
          let raw = await this._sendWithPending78Retry(q.cmd, q.sid, 2400, 2).catch(() => '');
          if (hasStoppedToken(raw) && this.elm?.isConnected) {
            await this.delay(200);
            raw = await this._sendWithPending78Retry(q.cmd, q.sid, 2400, 1).catch(() => '');
          }
          await this._trackKlineDesync(raw, q.sid);
          const parsed = Ems31xxFrameParsers.parseRenaultDtcs57(
            raw,
            ecuLabel,
            'KLINE',
            this._headersFallbackActive
          );
          if (parsed !== null) {
            return parsed;
          }
        }
        // OpenDiag e3.java: проприетарные битовые карты ошибок EMS3132 `21 A0 / 21 A1 / 21 AC / 21 AD`
        await this.elm.send('AT SH 82 7A F1', 400).catch(() => '');
        const bitmapFrames: Array<{ cmd: '21A0' | '21A1' | '21AC' | '21AD'; raw: string }> = [];
        for (const bmCmd of ['21A0', '21A1', '21AC', '21AD'] as const) {
          const rawBm = await this._sendWithPending78Retry(bmCmd, '21', 1800, 1).catch(() => '');
          if (rawBm) bitmapFrames.push({ cmd: bmCmd, raw: rawBm });
        }
        const parsedBitmap = this._parseEms3132BitmapDtcs(bitmapFrames, ecuLabel);
        if (parsedBitmap !== null) {
          return parsedBitmap;
        }
        return await this._getObdAuxHelper().readDtcCodes();
      }

      // CAN EMS3120 / EMS3125: UDS 19 02 AF (OpenDiag b3.java) -> 19 02 FF -> 19 02 09 -> Renault 17 FF 00
      for (const cmd of ['1902AF', '1902FF', '190209']) {
        const raw = await this._sendWithPending78Retry(cmd, '19', 2400, 2).catch(() => '');
        if (_isFatalBusError(raw)) {
          throw new Error(`Ошибка шины CAN при чтении DTC (${String(raw).trim().slice(0, 40)})`);
        }
        const parsed = Ems31xxFrameParsers.parseUdsDtcs5902(raw, ecuLabel);
        if (parsed !== null) {
          return parsed;
        }
      }

      const raw17 = await this._sendWithPending78Retry('17FF00', '17', 2200, 2).catch(() => '');
      const parsed17 = Ems31xxFrameParsers.parseRenaultDtcs57(raw17, ecuLabel, 'CAN');
      if (parsed17 !== null) {
        return parsed17;
      }

      return await this._getObdAuxHelper().readDtcCodes();
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Сброс DTC:
   *  - K-Line (EMS3132): `14 FF 00` (`54`) -> OBD-II `04` fallback;
   *  - CAN (EMS3120/3125): `14 FF FF FF` (`54`) -> `14 FF 00` (`54`) -> OBD-II `04` fallback.
   */
  async clearDtcCodes(): Promise<boolean> {
    await this._enterNativeDiagContext();
    await this.elm.send('AT ST FF', 500).catch(() => '');
    try {
      if (this.detectedBus === 'KLINE') {
        await this.elm.send('AT SH 83 7A F1', 400).catch(() => '');
        const raw = await this._sendWithPending78Retry('14FF00', '14', 3500, 2).catch(() => '');
        if (_extractKlinePayload(raw, 0x54, this._headersFallbackActive) !== null) {
          return true;
        }
        return await this._getObdAuxHelper().clearDtcCodes();
      }

      for (const cmd of ['14FFFFFF', '14FF00']) {
        const raw = await this._sendWithPending78Retry(cmd, '14', 3500, 2).catch(() => '');
        if (_extractCanPayload(raw, '14', 0x54) !== null) {
          return true;
        }
        const neg = _extractNegativeResponse(raw, '14', 'CAN');
        if (!neg) break;
      }

      return await this._getObdAuxHelper().clearDtcCodes();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readEcuInfo(): Promise<EcuInfo> {
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    let vin = this.identInfo?.vin || '';
    let calibrationId =
      this.identInfo?.calibrationId ||
      this.identInfo?.softwareVersion ||
      this.detectedFirmware ||
      '';
    const hardwareId =
      this.identInfo?.hardwareNumber || this.identInfo?.partNumber || this.detectedHardwareId || '';

    if (this._obdFallback && (!vin || !calibrationId)) {
      try {
        const obdInfo = await this._obdFallback.readEcuInfo();
        if (!vin && obdInfo.vin && obdInfo.vin !== '—') vin = obdInfo.vin;
        if (!calibrationId && obdInfo.calibrationId && obdInfo.calibrationId !== '—') {
          calibrationId = obdInfo.calibrationId;
        }
      } catch {
        // сохраняем нативный паспорт EMS31xx
      }
    }

    const busLabel =
      this.detectedBus === 'CAN'
        ? 'CAN 11-bit (500 кбод, 7E0/7E8)'
        : this._klineProtocolCode === '4'
          ? 'K-Line KWP2000 Slow Init 5-baud (0x7A)'
          : 'K-Line KWP2000 Fast Init (0x7A)';

    const protocolLabel =
      this.telemetryMode === 'obd2_fallback'
        ? `${VARIANT_DISPLAY_NAMES[this.variant]} (OBD-II fallback)`
        : VARIANT_DISPLAY_NAMES[this.variant];

    const telemetryModeLabel =
      this.telemetryMode === 'native_kwp'
        ? 'Нативный KWP2000 (блоки 21 A2..AE)'
        : this.telemetryMode === 'native_uds'
          ? this._multiDidEnabled
            ? `Нативный UDS (DID 22 20xx..2Cxx, Multi-DID • ${getEms312xPollPreset(this._activePollPresetId).label})`
            : `Нативный UDS (DID 22 20xx..2Cxx, одиночные • ${getEms312xPollPreset(this._activePollPresetId).label})`
          : 'OBD-II fallback (Mode 01/03/04)';

    const emsConfigFlags = this.ems3132ConfigFlags
      ? formatEms3132ConfigFlags(this.ems3132ConfigFlags).map((item) => ({
          label: item.label,
          value: item.value
        }))
      : undefined;

    const ident = this.identInfo;
    const passport1A80 =
      ident?.supplierCode ||
      ident?.softwareNumber ||
      ident?.softwareVersion ||
      ident?.vdiag ||
      ident?.bootSoftwareId ||
      ident?.partNumber
        ? {
            hardwareId: hardwareId || undefined,
            supplierCode: ident?.supplierCode || undefined,
            softwareCode: ident?.softwareNumber || undefined,
            softwareVersion: ident?.softwareVersion || undefined,
            sparePartCode: ident?.partNumber || undefined,
            vdiag: ident?.vdiag || undefined,
            bootSoftwareId: ident?.bootSoftwareId || undefined
          }
        : undefined;

    return {
      protocol: protocolLabel,
      bus: busLabel,
      telemetryModeLabel,
      vin: vin || '—',
      calibrationId: calibrationId || '—',
      hardwareId: hardwareId || undefined,
      ecuName: this.getDisplayName(),
      ecuMeta: this.detectedMatch || undefined,
      passport1A80,
      emsConfigFlags,
      supportedPidCount: this._obdFallback?.supportedMode01Pids?.size,
      multiPidActive:
        this.telemetryMode === 'native_uds'
          ? this._multiDidEnabled
          : this._obdFallback?.optimizer?.isMultiPidAllowed('DEFAULT', this._obdFallback.busFormat),
      adapter: st
    };
  }

  private async _readFreshSafetyState(): Promise<{ speed: number; rpm: number } | null> {
    for (let i = 0; i < 2; i++) {
      if (!this.elm?.isConnected) return null;
      const sample = await this.pollCycle().catch(() => null);
      if (sample) {
        return { speed: sample.speed, rpm: sample.rpm };
      }
      if (i === 0) await this.delay(80);
    }
    return null;
  }

  private _klineHeaderForCmd(cmdHex: string): string {
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmt = (0x80 | byteLen).toString(16).toUpperCase();
    return `AT SH ${fmt} 7A F1`;
  }

  private async _sendRenaultIoControl(
    idHex: string,
    mode: 'start' | 'status' | 'stop',
    useUds2f: boolean,
    timeoutMs = 1800
  ): Promise<{ ok: boolean; raw: string; negHex: string; usedUds2f: boolean }> {
    const idUp = idHex.toUpperCase().padStart(2, '0');
    const tail = mode === 'start' ? '00' : mode === 'status' ? '01' : '11';

    if (this.detectedBus === 'KLINE') {
      // OpenDiag gj.java:1395-1441 / dj.java / ej.java: EMS3132 K-Line принимает 4-байтные команды
      // `30 <ID> 00 0A` (старт), `30 <ID> 01 0A` (статус), `30 <ID> 11 00` (стоп), заголовок `AT SH 84 7A F1`.
      const tail4 = mode === 'start' ? '000A' : mode === 'status' ? '010A' : '1100';
      const sendKlineCmd = async (cmd: string) => {
        const shResp = await this.elm.send(this._klineHeaderForCmd(cmd), 500).catch(() => '');
        if (!_isAtOk(shResp)) {
          throw new Error(`Адаптер не подтвердил заголовок K-Line 0x7A (${shResp || 'пусто'})`);
        }
        const raw = await this._sendWithPending78Retry(cmd, '30', timeoutMs, 1);
        const neg = _extractNegativeResponse(raw, '30', 'KLINE');
        if (neg) {
          return { ok: false, raw, negHex: neg.rawHex, nrc: neg.nrc, usedUds2f: false };
        }
        const okPayload = _extractKlinePayload(raw, 0x70, this._headersFallbackActive);
        return { ok: okPayload !== null, raw, negHex: '', nrc: 0, usedUds2f: false };
      };
      const primary = await sendKlineCmd(`30${idUp}${tail4}`);
      if (primary.ok || (primary.negHex && primary.nrc !== 0x13)) {
        return { ok: primary.ok, raw: primary.raw, negHex: primary.negHex, usedUds2f: false };
      }
      // Fallback на 3-байтную форму `30 <ID> <00|01|11>` при NRC 13 или отсутствии ответа
      const fallback = await sendKlineCmd(`30${idUp}${tail}`);
      return { ok: fallback.ok, raw: fallback.raw, negHex: fallback.negHex, usedUds2f: false };
    }

    // CAN EMS3120 / EMS3125: Renault IOControl `30 <ID> <00|01|11>`;
    // при 7F 30 7F (OpenDiag zi.java:2234-2248) открываем 10 C0 и повторяем `30`;
    // при 7F 30 11/12 пробуем UDS `2F 00 <ID> <03FF|00>`
    const sendCan30 = async () => {
      const cmd = `30${idUp}${tail}`;
      const raw = await this._sendWithPending78Retry(cmd, '30', timeoutMs, 1);
      if (_extractCanPayload(raw, '30', 0x70) !== null) {
        return {
          ok: true,
          raw,
          negHex: '',
          usedUds2f: false,
          unsupported: false,
          wrongSession: false
        };
      }
      const neg = _extractNegativeResponse(raw, '30', 'CAN');
      return {
        ok: false,
        raw,
        negHex: neg?.rawHex || '',
        usedUds2f: false,
        unsupported: Boolean(neg && (neg.nrc === 0x11 || neg.nrc === 0x12)),
        wrongSession: Boolean(neg && neg.nrc === 0x7f)
      };
    };

    const sendCan2f = async () => {
      const udsTail = mode === 'start' ? '03FF' : mode === 'status' ? '01' : '00';
      const cmd = `2F00${idUp}${udsTail}`;
      const raw = await this._sendWithPending78Retry(cmd, '2F', timeoutMs, 1);
      if (_extractCanPayload(raw, '2F', 0x6f, 0x00) !== null) {
        return { ok: true, raw, negHex: '', usedUds2f: true };
      }
      const neg = _extractNegativeResponse(raw, '2F', 'CAN');
      return { ok: false, raw, negHex: neg?.rawHex || '', usedUds2f: true };
    };

    if (useUds2f) {
      return sendCan2f();
    }

    let res30 = await sendCan30();
    if (res30.ok) return res30;
    if (res30.wrongSession) {
      await this._sendWithPending78Retry('10C0', '10', 1500, 1).catch(() => '');
      res30 = await sendCan30();
      if (res30.ok) return res30;
    }
    if (res30.unsupported && mode === 'start') {
      const res2f = await sendCan2f();
      if (res2f.ok) return res2f;
      if (res2f.negHex) return res2f;
    }
    return res30;
  }

  private _assertIoResult(res: { ok: boolean; raw: string; negHex: string }, label: string): void {
    if (res.ok) return;
    if (res.negHex.endsWith('22')) {
      const err: ExplicitRejectError = new Error(
        `ЭБУ отклонил управление «${label}» (${res.negHex}: условия безопасности не соблюдены).`
      );
      err.isExplicitReject = true;
      throw err;
    }
    if (
      res.negHex.endsWith('11') ||
      res.negHex.endsWith('12') ||
      res.negHex.endsWith('31') ||
      res.negHex.endsWith('80')
    ) {
      const err: ExplicitRejectError = new Error(
        `Механизм «${label}» не поддерживается данной прошивкой EMS31xx (${res.negHex}).`
      );
      err.isExplicitReject = true;
      throw err;
    }
    if (res.negHex) {
      const err: ExplicitRejectError = new Error(
        `ЭБУ отклонил команду управления «${label}» (${res.negHex}).`
      );
      err.isExplicitReject = true;
      throw err;
    }
    throw new Error(`Нет подтверждения от ЭБУ для «${label}» (${res.raw || 'пустой ответ'}).`);
  }

  private async _delayInterruptible(totalMs: number): Promise<void> {
    if (this.delay !== BaseProtocol.prototype.delay) {
      await this.delay(totalMs);
      return;
    }
    const endAt = Date.now() + totalMs;
    while (!this._abortActuatorTest && this.elm?.isConnected) {
      const left = endAt - Date.now();
      if (left <= 0) break;
      await this.delay(Math.min(50, left));
    }
  }

  /**
   * Выполнение теста ИМ со строгими safety-проверками CarLab (`speed === 0` и `rpm === 0`).
   */
  async runActuatorTest(
    testType: string,
    options: VazEms31xxActuatorRunOptions | null = null
  ): Promise<boolean> {
    const map = this.variant === 'ems3132' ? EMS3132_ACTUATOR_MAP : EMS3120_ACTUATOR_MAP;
    const target = map[testType];
    if (!target) {
      throw new Error(
        `Механизм «${testType}» не поддерживается ЭБУ ${VARIANT_DISPLAY_NAMES[this.variant]}`
      );
    }
    if (this._abortActuatorTest) {
      this._abortActuatorTest = false;
      return false;
    }

    const safety = options?.skipSafetyRead
      ? { speed: this.latestData.speed, rpm: this.latestData.rpm }
      : await this._readFreshSafetyState();

    if (!safety) {
      throw new Error('Не удалось проверить состояние двигателя (нет актуальной телеметрии).');
    }
    if (safety.speed > 0) {
      throw new Error('Тесты ИМ заблокированы: автомобиль в движении (скорость > 0 км/ч).');
    }
    if (safety.rpm > 0) {
      throw new Error(
        `Тест «${target.name}» заблокирован: двигатель работает (${safety.rpm} об/мин). Разрешено строго при заглушенном ДВС (0 об/мин).`
      );
    }

    this.elm.log(
      'info',
      `[EMS31xx ИМ] Запуск теста: ${target.name} (ID ${target.id}, ${this.variant.toUpperCase()})`
    );

    let activationAttempted = false;
    let activationRejected = false;
    let usedUds2f = false;

    try {
      await this._enterNativeDiagContext({ preferExtended: true });
      if (this._abortActuatorTest) return false;

      activationAttempted = true;
      const startRes = await this._sendRenaultIoControl(target.id, 'start', false, 1800);
      usedUds2f = startRes.usedUds2f;
      try {
        this._assertIoResult(startRes, target.name);
      } catch (e) {
        if ((e as ExplicitRejectError)?.isExplicitReject) activationRejected = true;
        throw e;
      }

      const holdDurationMs =
        typeof options?.durationMs === 'number' && options.durationMs > 0
          ? options.durationMs
          : target.duration;
      const stepWaitMs = 650;
      const useWallClock = this.delay === BaseProtocol.prototype.delay;
      const startAt = Date.now();
      let virtualElapsed = 0;

      while (!this._abortActuatorTest && this.elm.isConnected) {
        const elapsed = useWallClock ? Date.now() - startAt : virtualElapsed;
        const remaining = holdDurationMs - elapsed;
        if (remaining <= 0) break;
        const waitMs = Math.min(stepWaitMs, remaining);
        await this._delayInterruptible(waitMs);
        virtualElapsed += waitMs;
        if (this._abortActuatorTest || !this.elm.isConnected) break;
        const afterElapsed = useWallClock ? Date.now() - startAt : virtualElapsed;
        if (holdDurationMs - afterElapsed <= 150) break;

        try {
          await this._sendRenaultIoControl(target.id, 'status', usedUds2f, 900);
        } catch (e) {
          if (_isBgHandoffError(e) || !this.elm.isConnected) throw e;
        }
      }

      return !this._abortActuatorTest;
    } finally {
      this._abortActuatorTest = false;
      const needStop = activationAttempted && !activationRejected;
      if (this.elm?.isConnected) {
        if (needStop) {
          for (let attempt = 0; attempt < 2 && this.elm.isConnected; attempt++) {
            try {
              const stopRes = await this._sendRenaultIoControl(target.id, 'stop', usedUds2f, 1200);
              if (stopRes.ok) break;
            } catch (e) {
              if (_isBgHandoffError(e)) break;
            }
          }
        }
        await this.restoreBusConfig().catch(() => {});
      } else {
        this._busConfigDirty = false;
      }
    }
  }

  /**
   * Аппаратный сброс контроллера / адаптаций (строго `speed === 0 && rpm === 0`):
   *  - CAN EMS3120/3125: UDS `11 01` (расширенная сессия `10 C0`);
   *  - K-Line EMS3132: OpenDiag `e3.java`/`d3.java` — сброс адаптаций `11 FF` (`AT SH 82 7A F1`).
   */
  async resetController(): Promise<Ems31xxResetResult> {
    if (!this.elm?.isConnected) return 'failed';

    const safety = await this._readFreshSafetyState();
    if (!safety) {
      throw new Error('Не удалось проверить состояние двигателя перед сбросом контроллера.');
    }
    if (safety.speed > 0 || safety.rpm > 0) {
      throw new Error(
        `Сброс контроллера заблокирован: требуется стоянка (0 км/ч) и заглушенный двигатель (0 об/мин). Сейчас: ${safety.speed} км/ч, ${safety.rpm} об/мин.`
      );
    }

    const wasInitialized = this.isInitialized;
    let dispatched = false;
    try {
      await this._enterNativeDiagContext({ preferExtended: true });
      await this.elm.send('AT ST FF', 500).catch(() => '');
      if (this.detectedBus === 'KLINE') {
        await this.elm.send('AT SH 82 7A F1', 400).catch(() => '');
        dispatched = true;
        const raw = await this.elm.send('11FF', 3500);
        const okBytes = _extractKlinePayload(raw, 0x51, this._headersFallbackActive);
        if (okBytes) {
          this.isInitialized = false;
          return 'ok';
        }
        const neg = _extractNegativeResponse(raw, '11', 'KLINE');
        if (neg) return 'failed';
        if ((/NO\s*DATA|STOPPED/i.test(raw) || _hasPending78(raw, '11')) && wasInitialized) {
          this.isInitialized = false;
          return 'uncertain';
        }
        return 'failed';
      }

      dispatched = true;
      const raw = await this.elm.send('1101', 3500);
      const okBytes = _extractCanPayload(raw, '11', 0x51);
      if (okBytes && (okBytes.length === 1 || okBytes[1] === 0x01)) {
        this.isInitialized = false;
        return 'ok';
      }
      const neg = _extractNegativeResponse(raw, '11', 'CAN');
      if (neg) {
        return 'failed';
      }
      if ((IsoTpParser.isNegativeOrEmpty(raw) || _hasPending78(raw, '11')) && wasInitialized) {
        this.isInitialized = false;
        return 'uncertain';
      }
      return 'failed';
    } catch (e) {
      if (_isBgHandoffError(e)) return 'failed';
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

  async readReadinessMonitors(): Promise<ReadinessResult> {
    try {
      return await this._getObdAuxHelper().readReadinessMonitors();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readMode06Tests(): Promise<Mode06TestResult[]> {
    try {
      return await this._getObdAuxHelper().readMode06Tests();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readFreezeFrame(): Promise<FreezeFrameResult> {
    try {
      return await this._getObdAuxHelper().readFreezeFrame();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async scanSupportedEcus(): Promise<DiscoveredEcu[]> {
    if (this.detectedBus !== 'CAN') return [];
    try {
      return await this._getObdAuxHelper().scanSupportedEcus();
    } finally {
      await this.restoreBusConfig();
    }
  }
}
