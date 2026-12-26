/**
 * MikasKwpProtocol — поддержка KWP2000 ЭБУ семейства Микас (ГАЗ / УАЗ / ЗАЗ) через ELM327 (K-Line Fast Init):
 *  - Микас 7.6 (ЗАЗ Sens / Chance / Slavuta)
 *  - Микас 10.3 / 11.3 / 11.4+ (ГАЗ / УАЗ / ЗАЗ)
 *  - Микас 11 / VS8 Евро-2 (ГАЗ / УАЗ)
 *  - Микас 11CR (Евро-3, Chrysler), Микас 11MT (Евро-3, мех. дроссель), Микас 11ET (Евро-3, е-газ)
 *  - Микас 12 (УМЗ-421647 / EvoTech A274 / ЗМЗ-405/409, в т.ч. битопливные CNG/LPG)
 *  - Микас 12.3 (УМЗ-42164, Евро-4, е-газ)
 *  - Микас 12.48 (ЗМЗ-405 / 409 / УМЗ-4216, Евро-4/5, е-газ)
 *
 * Шина: AT SP 5, AT IIA 10, AT SH 81 10 F1, TP = 3E01 (плюс fallback нестандартного KWP2000 для клонов ELM327).
 * Если конкретная прошивка Микас возвращает 7F xx 33 (SecurityAccessDenied),
 * протокол выбрасывает MikasSecurityAccessError с понятным сообщением пользователю.
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { type DtcBrand, lookupDtc as lookupCatalogDtc } from '../dtc-catalog';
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
  buildMikas12GasFuelSwitchCmd,
  buildMikas12GasReducerValveCmd,
  decodeMikasCalibrationResponse,
  encodeMikasCalibrationCmd,
  evaluateMikasServicePreconditions,
  evaluateMikasThrottlePreconditions,
  formatMikasRoutineNrc,
  getMikasCalibrationSpec,
  getMikasCalibrationsForFamily,
  getMikasServiceProceduresForFamily,
  getMikasThrottleCalibrationCommands,
  type Mikas12GasFuelSwitchTarget,
  type MikasCalibrationKey,
  type MikasServiceProcedureId,
  type MikasServiceRunResult,
  type MikasThrottleWizardSnapshot,
  validateMikasCalibrationValue
} from './mikas-service';
import {
  type FirmwareIdentification,
  identifyEcuFirmware,
  VAZ_ECU_FAMILIES
} from './vaz-firmware-registry';
import { parseRecorder2105Frame } from './vaz-recorder';

export * from './mikas-service';

export type MikasFamilyId =
  | 'auto'
  | 'zaz_mikas76'
  | 'mikas_10_3'
  | 'mikas_11_e2'
  | 'mikas_11_cr'
  | 'mikas_11_mt'
  | 'mikas_11_et'
  | 'mikas_12'
  | 'mikas_12_cng'
  | 'mikas_12_3'
  | 'mikas_12_3_v8'
  | 'mikas_12_48';

export type Mikas103Variant = 'mikas76' | 'mikas103';
export type Mikas12Variant = 'mikas12' | 'mikas12_48';
export type Mikas12GasFuelScale = 'cng' | 'lpg';
export type Mikas12FuelMode = 'petrol' | 'gas' | 'mixed';

export interface Mikas12GasTelemetry {
  adcGasTempV: number;
  adcGasLowPressureV: number;
  adcFuelSwitchRequestV: number;
  adcGasLevelLpgV: number;
  adcGasHighPressureCngV: number;
  adcPetrolLevelV: number;
  adcRefuelSwitchV: number;
  gasTempC: number;
  gasLowPressureKpa: number;
  gasLowPressureMbar: number;
  gasHighPressureBar: number | null;
  gasHighPressureMpa: number | null;
  fuelModeCode: 0 | 1 | 2;
  fuelMode: Mikas12FuelMode;
  fuelRequestGas: boolean;
  gasLevelPct: number | null;
  petrolLevelPct: number | null;
  gasInjTimeUs: number | null;
  gasInjTimeMs: number | null;
  gasCycleFeedMg: number | null;
  valve1: boolean | null;
  valve2: boolean | null;
  valve3: boolean | null;
  reducerValvePct: number | null;
  gasMixRatioPct: number | null;
  refuelSwitch: boolean | null;
  gasAddAdapt: number | null;
  gasImbalanceCyl1: number | null;
  gasImbalanceCyl2: number | null;
  gasImbalanceCyl3: number | null;
  gasImbalanceCyl4: number | null;
}

export interface MikasParseOptions {
  variant?: Mikas103Variant;
  m12Variant?: Mikas12Variant;
  gasFuelScale?: Mikas12GasFuelScale;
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
  arch: 'mikas103' | 'mikas11' | 'mikas12' | 'mikas12_3';
  m103Variant?: Mikas103Variant;
  m12Variant?: Mikas12Variant;
  primaryPollCmd: '2101' | '2107' | '21E1';
  adcCmd: '21E2' | '2103' | '21F0';
  isElectronicThrottle?: boolean;
  supportsRecorder2105?: boolean;
  isBifuel?: boolean;
  cylinderCount?: 4 | 8;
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
  },
  mikas_12: {
    id: 'mikas_12',
    name: 'Микас 12 (ГАЗ)',
    brand: 'gaz',
    arch: 'mikas12',
    m12Variant: 'mikas12',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true,
    supportsRecorder2105: true
  },
  mikas_12_cng: {
    id: 'mikas_12_cng',
    name: 'Микас 12 CNG / LPG (ГАЗ, битопливо)',
    brand: 'gaz',
    arch: 'mikas12',
    m12Variant: 'mikas12',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true,
    supportsRecorder2105: true,
    isBifuel: true
  },
  mikas_12_3: {
    id: 'mikas_12_3',
    name: 'Микас 12.3 (ГАЗ)',
    brand: 'gaz',
    arch: 'mikas12_3',
    primaryPollCmd: '21E1',
    adcCmd: '21F0',
    isElectronicThrottle: true
  },
  mikas_12_3_v8: {
    id: 'mikas_12_3_v8',
    name: 'Микас 12.3 V8 (ГАЗ / ПАЗ, 8 цил.)',
    brand: 'gaz',
    arch: 'mikas12_3',
    primaryPollCmd: '21E1',
    adcCmd: '21F0',
    isElectronicThrottle: true,
    cylinderCount: 8
  },
  mikas_12_48: {
    id: 'mikas_12_48',
    name: 'Микас 12.48 (ГАЗ)',
    brand: 'gaz',
    arch: 'mikas12',
    m12Variant: 'mikas12_48',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true,
    supportsRecorder2105: true
  }
});

/** Безопасные ИМ на заведённом двигателе (строго при скорости 0 км/ч) */
const ALLOWED_ON_RUNNING_MIKAS_ACTUATORS: ReadonlySet<string> = new Set([
  'fan1_on',
  'fan2_on',
  'mil_test'
]);

const MIKAS12_FUEL_MODE_VALUE_MAP = Object.freeze({
  '0': 'Бензин',
  '1': 'Газ',
  '2': 'Смесь'
});

const MIKAS12_FUEL_REQUEST_VALUE_MAP = Object.freeze({
  '0': 'Бензин',
  '1': 'Газ'
});

const MIKAS12_VALVE_STATE_VALUE_MAP = Object.freeze({
  '0': 'Закр.',
  '1': 'Откр.'
});

const MIKAS12_REFUEL_SWITCH_VALUE_MAP = Object.freeze({
  '0': 'Выкл',
  '1': 'Вкл'
});

/** Декларативный каталог битопливных параметров ГБО Микас 12 / 12.48 (кадр `21 09` -> `61 09`). */
export const MIKAS12_BIFUEL_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'mikas12_fuel_mode',
    title: 'Режим топлива (ГБО)',
    shortTitle: 'Режим ГБО',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_FUEL_MODE_VALUE_MAP
  },
  {
    id: 'mikas12_fuel_request',
    title: 'Запрос топлива (ГБО)',
    shortTitle: 'Запр. топл.',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_FUEL_REQUEST_VALUE_MAP
  },
  {
    id: 'mikas12_gas_temp',
    title: 'Температура газа (ГБО)',
    shortTitle: 'Т газа ГБО',
    cmd: '2109',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'mikas12_gas_low_pressure_kpa',
    title: 'Давление газа в рампе (ГБО)',
    shortTitle: 'Рампа ГБО',
    cmd: '2109',
    unit: 'кПа',
    decimals: 1
  },
  {
    id: 'mikas12_gas_high_pressure_bar',
    title: 'Давление газа в баллоне (ГБО)',
    shortTitle: 'Баллон ГБО',
    cmd: '2109',
    unit: 'бар',
    decimals: 2
  },
  {
    id: 'mikas12_gas_level',
    title: 'Уровень газа (ГБО)',
    shortTitle: 'Уров. газа',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_petrol_level',
    title: 'Уровень бензина (ГБО)',
    shortTitle: 'Уров. бенз.',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_gas_inj_time_ms',
    title: 'Время газового впрыска (ГБО)',
    shortTitle: 'Впрыск ГБО',
    cmd: '2109',
    unit: 'мс',
    decimals: 3
  },
  {
    id: 'mikas12_gas_cycle_feed_mg',
    title: 'Цикловая подача газа (ГБО)',
    shortTitle: 'Подача ГБО',
    cmd: '2109',
    unit: 'мг/такт',
    decimals: 2
  },
  {
    id: 'mikas12_gas_valve_1',
    title: 'Клапан газа 1 (ГБО)',
    shortTitle: 'Клапан 1',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'mikas12_gas_valve_2',
    title: 'Клапан газа 2 (ГБО)',
    shortTitle: 'Клапан 2',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'mikas12_gas_valve_3',
    title: 'Клапан газа 3 (ГБО)',
    shortTitle: 'Клапан 3',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'mikas12_gas_reducer_valve_pct',
    title: 'Клапан редуктора (ГБО)',
    shortTitle: 'Кл. редукт.',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_gas_mix_ratio_pct',
    title: 'Доля газа в смеси (ГБО)',
    shortTitle: 'Доля газа',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_gas_refuel_switch',
    title: 'Концевик заправки (ГБО)',
    shortTitle: 'Заправка ГБО',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_REFUEL_SWITCH_VALUE_MAP
  },
  {
    id: 'mikas12_gas_add_adapt',
    title: 'Аддитивная коррекция газа (ГБО)',
    shortTitle: 'Адд. ГБО',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl1',
    title: 'Дисбаланс газа Ц1 (ГБО)',
    shortTitle: 'Дисб. ГБО 1',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl2',
    title: 'Дисбаланс газа Ц2 (ГБО)',
    shortTitle: 'Дисб. ГБО 2',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl3',
    title: 'Дисбаланс газа Ц3 (ГБО)',
    shortTitle: 'Дисб. ГБО 3',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl4',
    title: 'Дисбаланс газа Ц4 (ГБО)',
    shortTitle: 'Дисб. ГБО 4',
    cmd: '2109',
    unit: '',
    decimals: 3
  }
]);

/** Динамический список АЦП Микас 12.3 (KWP 2C F0 80 -> 21 F0, первые 7 каналов из открытой спецификации) */
const MIKAS123_DYNAMIC_ADC_DEFINE_CMD =
  '2CF08001010702010102020101120201010C02010104020101090201010A02';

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
function _u32le(b0: number, b1: number, b2: number, b3: number): number {
  return (((b3 & 0xff) << 24) | ((b2 & 0xff) << 16) | ((b1 & 0xff) << 8) | (b0 & 0xff)) >>> 0;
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

/**
 * Парсер основного кадра `21 07` (или `21 01`) -> `61 07` / `61 01` для Микас 12 и Микас 12.48 (Little-Endian).
 * Учитывает сдвиг флагов после байта 32 на Микас 12.48 (`variant: 'mikas12_48'`, -2 байта).
 */
export function parseMikas12Frame2107(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 41 || (b[1] !== 0x07 && b[1] !== 0x01)) return null;

  const isM1248 = options?.m12Variant === 'mikas12_48';
  const shift = isM1248 ? -2 : 0;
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
  d.lambdaCorr = _round3(_u16le(b[24], b[25]) / 8192.0);
  d.iacSteps = Math.round(_u16le(b[26], b[27]) / 128.0);

  const purgeIdx = 35 + shift;
  const idleTargetIdx = 37 + shift;
  const sparkIdx = 39 + shift;
  const loadIdx = 41 + shift;
  const fullLoadIdx = 43 + shift;
  const o2Idx = 44 + shift;
  const multIdx = 46 + shift;
  const addIdx = 48 + shift;
  const modeIdx = 52 + shift;
  const cksIdx = 60 + shift;
  const dtcIdx = 64 + shift;
  const flags65Idx = 65 + shift;
  const o2_2Idx = isM1248 ? 64 : 67;

  if (b.length > purgeIdx + 1) {
    d.purgeRate = _round1(_u16le(b[purgeIdx], b[purgeIdx + 1]) / 16.0);
  }
  if (b.length > idleTargetIdx + 1) {
    d.idleTarget = Math.round(_u16le(b[idleTargetIdx], b[idleTargetIdx + 1]) / 2.0);
  }
  if (b.length > sparkIdx + 1) {
    d.spark = _round1(_s16le(b[sparkIdx], b[sparkIdx + 1]) / 16.0);
  }
  const loadWord = b.length > loadIdx + 1 ? _u16le(b[loadIdx], b[loadIdx + 1]) : 1;
  if (b.length > o2Idx + 1) {
    d.o2Volt = _round3(_s16le(b[o2Idx], b[o2Idx + 1]) / 1024.0);
  }
  if (b.length > multIdx + 1) {
    d.multAdapt = _round3(1.0 + _s16le(b[multIdx], b[multIdx + 1]) / 8192.0);
  }
  if (b.length > addIdx + 1) {
    d.addAdapt = _round3(_s16le(b[addIdx], b[addIdx + 1]) / 8192.0);
  }
  if (b.length > cksIdx + 1) {
    d.ecuChecksum = _u16be(b[cksIdx], b[cksIdx + 1]);
  }
  if (b.length > dtcIdx) {
    d.dtcCount = b[dtcIdx] || 0;
  }
  if (b.length > o2_2Idx + 1) {
    d.o2Volt2 = _round3(_s16le(b[o2_2Idx], b[o2_2Idx + 1]) / 1024.0);
  }
  if (!isM1248 && b.length >= 81) {
    // ДАД (кПа): байты 79..80 (/ 64.0)
    d.mapKpa = _round1(_u16le(b[79], b[80]) / 64.0);
  }
  if (!isM1248 && b.length >= 83) {
    d.baroKpa = _round1(_u16le(b[81], b[82]) / 64.0);
  }

  _computeDerivedMetrics(d);

  if (d.flags) {
    d.flags.fuelPump = (b[30] & 0x01) !== 0;
    d.flags.fan1 = (b[31] & 0x01) !== 0;
    d.flags.mil = (b[32] & 0x01) !== 0;
    if (!isM1248) {
      d.flags.acAllowed = (b[33] & 0x01) !== 0;
      d.flags.purgeActive = (b[34] & 0x01) !== 0;
    }
    const mode = b.length > modeIdx ? b[modeIdx] & 0x07 : -1;
    d.flags.idle = mode === 2 || (mode === -1 && d.rpm > 0 && loadWord === 0);
    d.flags.fullLoad = (b.length > fullLoadIdx && (b[fullLoadIdx] & 0x01) !== 0) || mode === 4;
    if (!isM1248 && b.length > flags65Idx) {
      const f65 = b[flags65Idx];
      d.flags.lambda = (f65 & 0x01) !== 0;
      d.flags.o2Ready = (f65 & 0x08) !== 0;
      d.flags.o2_2_ready = (f65 & 0x10) !== 0;
      d.flags.fuelCut = (f65 & 0x20) !== 0;
    } else if (isM1248 && b.length > 63) {
      d.flags.lambda = (b[63] & 0x01) !== 0;
    }
    if (!isM1248 && b.length >= 89) {
      d.flags.fan2 = (b[88] & 0x01) !== 0;
    }
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Полный разбор битопливного кадра `21 09` -> `61 09` Микас 12 / 12.48 (CNG/LPG, Little-Endian)
 * в структурированный объект `Mikas12GasTelemetry` (АЦП ГБО, давление газа высокое/низкое,
 * температура газа/редуктора, время газовпрыска, режим топливоподачи, клапаны, коррекции на газе).
 */
export function parseMikas12GasData(
  rawResp: string,
  options: MikasParseOptions | null = null
): Mikas12GasTelemetry | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 22 || b[1] !== 0x09) return null;

  const isLpgScale = options?.gasFuelScale === 'lpg';
  const lowPressureDiv = isLpgScale ? 8.0 : 4.0;
  const gasTempC = _round1(_s16le(b[16], b[17]) / 128.0);
  const gasLowPressureKpa = _round1(_u16le(b[18], b[19]) / lowPressureDiv);
  const gasLowPressureMbar = _round1(gasLowPressureKpa * 10.0);

  const rawMode = b[20] & 0x03;
  const fuelModeCode: 0 | 1 | 2 = rawMode === 1 ? 1 : rawMode === 2 ? 2 : 0;
  const fuelMode: Mikas12FuelMode =
    fuelModeCode === 1 ? 'gas' : fuelModeCode === 2 ? 'mixed' : 'petrol';
  const fuelRequestGas = (b[21] & 0x04) !== 0;

  const gasLevelPct = b.length >= 23 ? _round1(b[22] / 2.0) : null;
  const petrolLevelPct = b.length >= 24 ? _round1(b[23] / 2.0) : null;
  const gasHighPressureBar = b.length >= 26 ? _round2(_u16le(b[24], b[25]) / 256.0) : null;
  const gasHighPressureMpa =
    gasHighPressureBar !== null ? _round3(gasHighPressureBar / 10.0) : null;

  // b[26..29]: время газовпрыска (u32le * 32/33000 мкс = * 0.00096969696 мкс)
  const gasInjTimeUs =
    b.length >= 30 ? _round1(_u32le(b[26], b[27], b[28], b[29]) * 0.00096969696) : null;
  const gasInjTimeMs = gasInjTimeUs !== null ? _round3(gasInjTimeUs / 1000.0) : null;
  // b[30..31]: расчётная подача газа по цикловому наполнению (мг/цикл = u16le / 128)
  const gasCycleFeedMg = b.length >= 32 ? _round2(_u16le(b[30], b[31]) / 128.0) : null;

  const valve1 = b.length >= 33 ? (b[32] & 0x01) !== 0 : null;
  const valve2 = b.length >= 34 ? (b[33] & 0x01) !== 0 : null;
  const valve3 = b.length >= 35 ? (b[34] & 0x01) !== 0 : null;
  const reducerValvePct = b.length >= 36 ? _round1(b[35] / 2.0) : null;
  const gasMixRatioPct = b.length >= 37 ? _round1(b[36] / 2.0) : null;
  const refuelSwitch = b.length >= 38 ? (b[37] & 0x01) !== 0 : null;

  const gasAddAdapt = b.length >= 40 ? _round3(_s16le(b[38], b[39]) / 8192.0) : null;
  const gasImbalanceCyl1 = b.length >= 42 ? _round3(_s16le(b[40], b[41]) / 8192.0) : null;
  const gasImbalanceCyl3 = b.length >= 44 ? _round3(_s16le(b[42], b[43]) / 8192.0) : null;
  const gasImbalanceCyl4 = b.length >= 46 ? _round3(_s16le(b[44], b[45]) / 8192.0) : null;
  const gasImbalanceCyl2 = b.length >= 48 ? _round3(_s16le(b[46], b[47]) / 8192.0) : null;

  return {
    adcGasTempV: _round3((_u16le(b[2], b[3]) * 5.0) / 1024.0),
    adcGasLowPressureV: _round3((_u16le(b[4], b[5]) * 5.0) / 1024.0),
    adcFuelSwitchRequestV: _round3((_u16le(b[6], b[7]) * 5.0) / 1024.0),
    adcGasLevelLpgV: _round3((_u16le(b[8], b[9]) * 5.0) / 1024.0),
    adcGasHighPressureCngV: _round3((_u16le(b[10], b[11]) * 5.0) / 1024.0),
    adcPetrolLevelV: _round3((_u16le(b[12], b[13]) * 5.0) / 1024.0),
    adcRefuelSwitchV: _round3((_u16le(b[14], b[15]) * 5.0) / 1024.0),
    gasTempC,
    gasLowPressureKpa,
    gasLowPressureMbar,
    gasHighPressureBar,
    gasHighPressureMpa,
    fuelModeCode,
    fuelMode,
    fuelRequestGas,
    gasLevelPct,
    petrolLevelPct,
    gasInjTimeUs,
    gasInjTimeMs,
    gasCycleFeedMg,
    valve1,
    valve2,
    valve3,
    reducerValvePct,
    gasMixRatioPct,
    refuelSwitch,
    gasAddAdapt,
    gasImbalanceCyl1,
    gasImbalanceCyl2,
    gasImbalanceCyl3,
    gasImbalanceCyl4
  };
}

/**
 * Парсер битопливного кадра `21 09` -> `61 09` Микас 12 / 12.48 (CNG/LPG, Little-Endian).
 * Заполняет давление газа (высокое CNG и низкое в рампе), температуру газа/редуктора,
 * режим топливоподачи (`0=бензин, 1=газ, 2=смесь`), время газовпрыска, клапаны и коррекции на газе.
 */
export function parseMikas12Frame2109(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const gas = parseMikas12GasData(rawResp, options);
  if (!gas) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.customSensors.mikas12_adc_gas_temp = gas.adcGasTempV;
  d.customSensors.mikas12_adc_gas_low_p = gas.adcGasLowPressureV;
  d.customSensors.mikas12_adc_fuel_req = gas.adcFuelSwitchRequestV;
  d.customSensors.mikas12_adc_gas_level = gas.adcGasLevelLpgV;
  d.customSensors.mikas12_adc_gas_high_p = gas.adcGasHighPressureCngV;
  d.customSensors.mikas12_adc_petrol_level = gas.adcPetrolLevelV;
  d.customSensors.mikas12_adc_refuel_sw = gas.adcRefuelSwitchV;

  // Синхронная запись в канонические ключи CNG_ADC_CHANNELS для вкладки АЦП
  d.customSensors.cngAdcGasTemp = gas.adcGasTempV;
  d.customSensors.cngAdcLowPress = gas.adcGasLowPressureV;
  d.customSensors.cngAdcFuelType = gas.adcFuelSwitchRequestV;
  d.customSensors.cngAdcGasLevel = gas.adcGasLevelLpgV;
  d.customSensors.cngAdcHighPress = gas.adcGasHighPressureCngV;
  d.customSensors.cngAdcPetrolLevel = gas.adcPetrolLevelV;
  d.customSensors.cngAdcRefuelSwitch = gas.adcRefuelSwitchV;

  d.customSensors.mikas12_gas_temp = gas.gasTempC;
  d.customSensors.mikas12_gas_pressure_kpa = gas.gasLowPressureKpa;
  d.customSensors.mikas12_gas_low_pressure_kpa = gas.gasLowPressureKpa;
  d.customSensors.mikas12_gas_low_pressure_mbar = gas.gasLowPressureMbar;
  d.customSensors.mikas12_fuel_mode = gas.fuelModeCode;
  d.customSensors.mikas12_fuel_request = gas.fuelRequestGas ? 1 : 0;
  if (gas.gasLowPressureKpa > 0) {
    d.fuelPressureKpa = gas.gasLowPressureKpa;
  }
  if (gas.gasLevelPct !== null) {
    d.customSensors.mikas12_gas_level = gas.gasLevelPct;
  }
  if (gas.petrolLevelPct !== null) {
    d.customSensors.mikas12_petrol_level = gas.petrolLevelPct;
  }
  if (gas.gasHighPressureBar !== null) {
    d.customSensors.mikas12_gas_high_pressure_bar = gas.gasHighPressureBar;
    d.customSensors.mikas12_gas_rate = gas.gasHighPressureBar;
  }
  if (gas.gasInjTimeUs !== null) {
    d.customSensors.mikas12_gas_inj_us = gas.gasInjTimeUs;
  }
  if (gas.gasInjTimeMs !== null) {
    d.customSensors.mikas12_gas_inj_time_ms = gas.gasInjTimeMs;
  }
  if (gas.gasCycleFeedMg !== null) {
    d.customSensors.mikas12_gas_cycle_feed_mg = gas.gasCycleFeedMg;
    d.customSensors.mikas12_gas_inj_ms = gas.gasCycleFeedMg;
  }
  if (gas.valve1 !== null) {
    d.customSensors.mikas12_gas_valve_1 = gas.valve1 ? 1 : 0;
  }
  if (gas.valve2 !== null) {
    d.customSensors.mikas12_gas_valve_2 = gas.valve2 ? 1 : 0;
  }
  if (gas.valve3 !== null) {
    d.customSensors.mikas12_gas_valve_3 = gas.valve3 ? 1 : 0;
  }
  if (gas.reducerValvePct !== null) {
    d.customSensors.mikas12_gas_reducer_valve_pct = gas.reducerValvePct;
  }
  if (gas.gasMixRatioPct !== null) {
    d.customSensors.mikas12_gas_mix_ratio_pct = gas.gasMixRatioPct;
  }
  if (gas.refuelSwitch !== null) {
    d.customSensors.mikas12_gas_refuel_switch = gas.refuelSwitch ? 1 : 0;
  }
  if (gas.gasAddAdapt !== null) {
    d.customSensors.mikas12_gas_add_adapt = gas.gasAddAdapt;
  }
  if (gas.gasImbalanceCyl1 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl1 = gas.gasImbalanceCyl1;
  }
  if (gas.gasImbalanceCyl2 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl2 = gas.gasImbalanceCyl2;
  }
  if (gas.gasImbalanceCyl3 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl3 = gas.gasImbalanceCyl3;
  }
  if (gas.gasImbalanceCyl4 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl4 = gas.gasImbalanceCyl4;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Микас 12 / 12.48 (`21 03` -> `61 03`, Little-Endian).
 */
export function parseMikas12Frame2103(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 14 || b[1] !== 0x03) return null;

  const isM1248 = options?.m12Variant === 'mikas12_48';
  const d = options?.target || BaseProtocol.createEmptyData();

  d.adc.volt = _round2(_u16le(b[2], b[3]) / 256.0);
  d.adc.temp = _round3((_u16le(b[4], b[5]) * 5.0) / 1024.0);
  d.adc.tps = _round3((_u16le(b[6], b[7]) * 5.0) / 1024.0);
  d.adc.maf = _round3((_u16le(b[8], b[9]) * 5.0) / 1024.0);
  d.adc.airTemp = _round3((_u16le(b[10], b[11]) * 5.0) / 1024.0);

  if (isM1248) {
    d.knockVolt = _round3((_u16le(b[12], b[13]) * 5.0) / 1024.0);
    d.adc.o2 = b.length >= 16 ? _round3((_u16le(b[14], b[15]) * 5.0) / 1024.0) : 0;
    d.adc.o2Resist1 = b.length >= 18 ? _u16le(b[16], b[17]) * 4 : null;
    d.adc.o2_2 = b.length >= 20 ? _round3((_u16le(b[18], b[19]) * 5.0) / 1024.0) : null;
    d.adc.o2Resist2 = b.length >= 22 ? _u16le(b[20], b[21]) * 4 : null;
  } else {
    d.adc.o2 = _round3((_u16le(b[12], b[13]) * 5.0) / 1024.0);
    d.adc.o2Resist1 = b.length >= 16 ? _u16le(b[14], b[15]) * 4 : null;
    d.adc.o2_2 = b.length >= 18 ? _round3((_u16le(b[16], b[17]) * 5.0) / 1024.0) : null;
    d.adc.o2Resist2 = b.length >= 20 ? _u16le(b[18], b[19]) * 4 : null;
    if (b.length >= 22) {
      d.knockVolt = _round3((_u16le(b[20], b[21]) * 5.0) / 1024.0);
    }
    if (b.length >= 24) {
      d.customSensors.adcTps2 = _round3((_u16le(b[22], b[23]) * 5.0) / 1024.0);
    }
    if (b.length >= 28) {
      d.customSensors.adcPedal1 = _round3((_u16le(b[24], b[25]) * 5.0) / 1024.0);
      d.customSensors.adcPedal2 = _round3((_u16le(b[26], b[27]) * 5.0) / 1024.0);
    }
  }

  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер кадра пропусков воспламенения Микас 12 / 12.48 (`21 04` -> `61 04`, Little-Endian).
 */
export function parseMikas12Frame2104(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 32 || b[1] !== 0x04) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  const totalWord = _u16le(b[30], b[31]);
  if (b.length >= 54) {
    d.misfires.cyl1 = _u16le(b[46], b[47]);
    d.misfires.cyl2 = _u16le(b[48], b[49]);
    d.misfires.cyl3 = _u16le(b[50], b[51]);
    d.misfires.cyl4 = _u16le(b[52], b[53]);
    const sum = d.misfires.cyl1 + d.misfires.cyl2 + d.misfires.cyl3 + d.misfires.cyl4;
    d.misfires.total = Math.max(totalWord, sum);
  } else {
    d.misfires.total = totalWord;
  }
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер основного кадра Микас 12.3 (`21 E1` -> `61 E1`, Big-Endian).
 * При получении `61 01` автоматически делегирует в `parseMikas103Frame2101`.
 */
export function parseMikas123Frame21E1(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 26) return null;
  if (b[1] === 0x01) {
    return parseMikas103Frame2101(rawResp, { ...options, variant: 'mikas103' });
  }
  if (b[1] !== 0xe1) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.rpm = _u16be(b[2], b[3]);
  d.throttle = _round1(_u16be(b[4], b[5]) / 10.0);
  d.spark = _round1(_s16be(b[6], b[7]) / 10.0);
  d.idleTarget = _u16be(b[10], b[11]);

  const rawMap = _u16be(b[14], b[15]) / 10.0;
  d.mapKpa = rawMap > 140 ? _round1(rawMap * 0.133322) : _round1(rawMap);
  d.o2Volt = _round3((_u16be(b[16], b[17]) * 5.0) / 1024.0);

  const injUsTenths = _u16be(b[18], b[19]);
  d.injTime =
    injUsTenths > 0
      ? _round2(injUsTenths / 10000.0)
      : _round2(Math.max(0, _s16be(b[8], b[9])) / 100.0);
  d.temp = _round1(b[20] - 40);
  d.intakeTemp = _round1(b[21] - 40);

  if (b.length >= 60) {
    d.iacSteps = _u16be(b[58], b[59]);
  }
  if (b.length >= 67) {
    d.voltage = _round2(b[66] / 10.0);
  }
  if (b.length >= 74) {
    d.fuelRate = _round2(_u16be(b[72], b[73]) / 100.0);
  }
  if (b.length >= 94) {
    d.maf = _round1(_u16be(b[92], b[93]) / 10.0);
  }
  if (b.length >= 99) {
    d.speed = b[98];
  }
  if (b.length >= 101) {
    d.o2Volt2 = _round3((_u16be(b[99], b[100]) * 5.0) / 1024.0);
  }
  if (b.length >= 107) {
    d.lambdaCorr = _round3(_u16be(b[105], b[106]) / 100.0);
  }
  if (b.length >= 109) {
    d.dtcCount = b[108] || 0;
  }

  _computeDerivedMetrics(d);

  if (d.flags) {
    const f24 = b[24] || 0;
    const f25 = b[25] || 0;
    d.flags.fullLoad = (f24 & 0x01) !== 0;
    d.flags.idle = (f24 & 0x02) !== 0;
    d.flags.fuelCut = (f24 & 0x04) !== 0;
    d.flags.o2Ready = (f24 & 0x08) !== 0;
    d.flags.lambda = (f24 & 0x10) !== 0;
    d.flags.knock = (f24 & 0x80) !== 0;
    d.flags.fuelPump = (f25 & 0x04) !== 0;
    d.flags.fan1 = (f25 & 0x08) !== 0;
    d.flags.purgeActive = (f25 & 0x40) !== 0;
    if (b.length >= 65) {
      const f64 = b[64] || 0;
      d.flags.acAllowed = (f64 & 0x20) !== 0;
      d.flags.mil = (f64 & 0x40) !== 0;
    }
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Микас 12.3 (`21 F0` -> `61 F0`, Big-Endian каналы `* 5 / 1024`;
 * при получении `61 E2` / `61 03` делегирует в `parseMikas103FrameAdc`).
 */
export function parseMikas123FrameAdc(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 10) return null;
  if (b[1] === 0xe2 || b[1] === 0x03) {
    return parseMikas103FrameAdc(rawResp, options);
  }
  if (b[1] !== 0xf0) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.adc.temp = _round3((_u16be(b[2], b[3]) * 5.0) / 1024.0);
  d.adc.tps = _round3((_u16be(b[4], b[5]) * 5.0) / 1024.0);
  d.adc.maf = _round3((_u16be(b[6], b[7]) * 5.0) / 1024.0);
  d.adc.airTemp = _round3((_u16be(b[8], b[9]) * 5.0) / 1024.0);
  d.adc.o2 = b.length >= 12 ? _round3((_u16be(b[10], b[11]) * 5.0) / 1024.0) : 0;
  d.adc.o2_2 = b.length >= 14 ? _round3((_u16be(b[12], b[13]) * 5.0) / 1024.0) : null;
  d.adc.volt =
    b.length >= 16 ? _round2((_u16be(b[14], b[15]) * 20.0) / 1024.0) : Math.max(d.voltage, 0);
  d.adc.o2Resist1 = null;
  d.adc.o2Resist2 = null;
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
  parseMikas12Frame2107,
  parseMikas12Frame2109,
  parseMikas12GasData,
  parseMikas12Frame2103,
  parseMikas12Frame2104,
  parseMikas123Frame21E1,
  parseMikas123FrameAdc,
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

/** Таблица ИМ Микас 12 / 12.48 (KWP2000 IOControl 30 <ID> 06 FF / 00) */
const MIKAS12_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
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
  fan2_on: {
    id: '0D',
    name: 'Вентилятор охлаждения 2',
    durationMs: 4000,
    startCmd: '300D06FF',
    stopCmd: '300D0600',
    releaseCmd: '300D00'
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
  starter_on: {
    id: '0E',
    name: 'Реле блокировки стартера',
    durationMs: 2500,
    startCmd: '300E06FF',
    stopCmd: '300E0600',
    releaseCmd: '300E00'
  },
  intake_valve_on: {
    id: '10',
    name: 'Клапан впускного коллектора',
    durationMs: 3000,
    startCmd: '301006FF',
    stopCmd: '30100600',
    releaseCmd: '301000'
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
  },
  gas_inj1_test: {
    id: '71',
    name: 'Газовая форсунка 1',
    durationMs: 2500,
    startCmd: '307106FF',
    stopCmd: '30710600',
    releaseCmd: '307100'
  },
  gas_inj2_test: {
    id: '72',
    name: 'Газовая форсунка 2',
    durationMs: 2500,
    startCmd: '307206FF',
    stopCmd: '30720600',
    releaseCmd: '307200'
  },
  gas_inj3_test: {
    id: '73',
    name: 'Газовая форсунка 3',
    durationMs: 2500,
    startCmd: '307306FF',
    stopCmd: '30730600',
    releaseCmd: '307300'
  },
  gas_inj4_test: {
    id: '74',
    name: 'Газовая форсунка 4',
    durationMs: 2500,
    startCmd: '307406FF',
    stopCmd: '30740600',
    releaseCmd: '307400'
  },
  gas_valve1_on: {
    id: '79',
    name: 'Запорный газовый клапан 1',
    durationMs: 3000,
    startCmd: '307906FF',
    stopCmd: '30790600',
    releaseCmd: '307900'
  },
  gas_valve2_on: {
    id: '80',
    name: 'Запорный газовый клапан 2',
    durationMs: 3000,
    startCmd: '308006FF',
    stopCmd: '30800600',
    releaseCmd: '308000'
  },
  gas_valve3_on: {
    id: '81',
    name: 'Запорный газовый клапан 3',
    durationMs: 3000,
    startCmd: '308106FF',
    stopCmd: '30810600',
    releaseCmd: '308100'
  },
  gas_reducer_valve_on: {
    id: '82',
    name: 'Клапан газового редуктора',
    durationMs: 3000,
    startCmd: '30820764',
    stopCmd: '30820700',
    releaseCmd: '308200'
  },
  gas_switch_gas: {
    id: '83',
    name: 'Запрос переключения на газ (CNG/LPG)',
    durationMs: 3000,
    startCmd: '30830701',
    stopCmd: '30830700',
    releaseCmd: '308300'
  },
  gas_switch_petrol: {
    id: '83',
    name: 'Запрос переключения на бензин',
    durationMs: 3000,
    startCmd: '30830700',
    stopCmd: '30830700',
    releaseCmd: '308300'
  }
});

/** Таблица ИМ Микас 12.3 (KWP2000 IOControl 30 <ID> 06 01 / 00) */
const MIKAS123_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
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
    name: 'Реле вентилятора',
    durationMs: 4000,
    startCmd: '300A0601',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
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
  starter_on: {
    id: '1B',
    name: 'Реле блокировки стартера',
    durationMs: 2500,
    startCmd: '301B0601',
    stopCmd: '301B0600',
    releaseCmd: '301B00'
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
  inj5_test: {
    id: '05',
    name: 'Форсунка 5 (V8)',
    durationMs: 2500,
    startCmd: '30050601',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  inj6_test: {
    id: '06',
    name: 'Форсунка 6 (V8)',
    durationMs: 2500,
    startCmd: '30060601',
    stopCmd: '30060600',
    releaseCmd: '300600'
  },
  inj7_test: {
    id: '07',
    name: 'Форсунка 7 (V8)',
    durationMs: 2500,
    startCmd: '30070601',
    stopCmd: '30070600',
    releaseCmd: '300700'
  },
  inj8_test: {
    id: '08',
    name: 'Форсунка 8 (V8)',
    durationMs: 2500,
    startCmd: '30080601',
    stopCmd: '30080600',
    releaseCmd: '300800'
  },
  coil1_test: {
    id: '11',
    name: 'Канал зажигания 1',
    durationMs: 2500,
    startCmd: '30110601',
    stopCmd: '30110600',
    releaseCmd: '301100'
  },
  coil2_test: {
    id: '12',
    name: 'Канал зажигания 2',
    durationMs: 2500,
    startCmd: '30120601',
    stopCmd: '30120600',
    releaseCmd: '301200'
  },
  coil3_test: {
    id: '13',
    name: 'Канал зажигания 3',
    durationMs: 2500,
    startCmd: '30130601',
    stopCmd: '30130600',
    releaseCmd: '301300'
  },
  coil4_test: {
    id: '14',
    name: 'Канал зажигания 4',
    durationMs: 2500,
    startCmd: '30140601',
    stopCmd: '30140600',
    releaseCmd: '301400'
  },
  coil5_test: {
    id: '15',
    name: 'Канал зажигания 5 (V8)',
    durationMs: 2500,
    startCmd: '30150601',
    stopCmd: '30150600',
    releaseCmd: '301500'
  },
  coil6_test: {
    id: '16',
    name: 'Канал зажигания 6 (V8)',
    durationMs: 2500,
    startCmd: '30160601',
    stopCmd: '30160600',
    releaseCmd: '301600'
  },
  coil7_test: {
    id: '17',
    name: 'Канал зажигания 7 (V8)',
    durationMs: 2500,
    startCmd: '30170601',
    stopCmd: '30170600',
    releaseCmd: '301700'
  },
  coil8_test: {
    id: '18',
    name: 'Канал зажигания 8 (V8)',
    durationMs: 2500,
    startCmd: '30180601',
    stopCmd: '30180600',
    releaseCmd: '301800'
  }
});

function _resolveMikasFamilyFromMatch(
  match: FirmwareIdentification | null,
  firmware: string,
  hardware = ''
): Exclude<MikasFamilyId, 'auto'> | null {
  const combined = `${firmware} ${hardware}`.toUpperCase();
  if (/M12(?:\.48|448)|MIKAS\s*12\.48|9865\.3763/i.test(combined)) return 'mikas_12_48';
  if (/42164[.-]3763|\bM124\d{2,}|MIKAS\s*12\.3/i.test(combined)) return 'mikas_12_3';
  if (
    /\bUE(?:09|10|20|21|22|23|42)\d*_\d+|98(?:15|66|67|93)\.3763|\bM125|MIKAS\s*12(?:\.5)?\b/i.test(
      combined
    )
  ) {
    if (/\b(?:CNG|LPG)\b|ГБО/i.test(combined)) return 'mikas_12_cng';
    return 'mikas_12';
  }
  if (/0799_|M11ET|371\.3763|905\.3761/i.test(combined)) return 'mikas_11_et';
  if (/0800_|M11CR|581\.3763/i.test(combined)) return 'mikas_11_cr';
  if (/M11MT|0798_|825\.3763|220695-3763011/i.test(combined)) return 'mikas_11_mt';
  if (match?.familyId === 'mikas_12') {
    if (/12\.48/i.test(match.name)) return 'mikas_12_48';
    if (/12\.3/i.test(match.name)) return 'mikas_12_3';
    return 'mikas_12';
  }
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
  detectedHardware = '';
  latestRecorder: Recorder2105Data | null = null;
  latestGasData: Mikas12GasTelemetry | null = null;
  isBifuelProfile = false;
  cylinderCount: 4 | 8 = 4;
  gasFuelScale: Mikas12GasFuelScale = 'cng';
  securityAccessDenied = false;
  lastSecurityAccessMessage = '';
  _abortActuatorTest = false;
  _lastFrame2101At = 0;
  _headersFallbackActive = false;
  _nonstandardKwpActive = false;
  _desyncResponseCount = 0;
  _mikas11FallbackTo2101 = false;
  _mikas103FallbackTo2103 = false;
  _mikas123FallbackTo2101 = false;
  _mikas123DynamicAdcReady = false;
  _mikas123DynamicAdcFailed = false;
  _regulatorBusActive = false;
  _pollTick = 0;
  _supports2104: boolean | null = null;
  _supports2109: boolean | null = null;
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
    this.isBifuelProfile = Boolean(this.activeFamily.isBifuel || this.profile.bifuel);
    this.cylinderCount =
      this.profile.cylinderCount === 8 || this.activeFamily.cylinderCount === 8 ? 8 : 4;

    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: Boolean(this.activeFamily.supportsRecorder2105),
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
    const customHdr = this._nonstandardKwpHeaderForCmd(cmdHex);
    if (customHdr) return customHdr;
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmt = (0x80 | byteLen).toString(16).toUpperCase();
    return `AT SH ${fmt} 10 F1`;
  }

  private _isMikas12Family(): boolean {
    return this.activeFamily.arch === 'mikas12' || this.activeFamily.arch === 'mikas12_3';
  }

  /**
   * В режиме совместимости нестандартного KWP2000 возвращает скорректированный заголовок
   * `AT SH 81 10 <SRC>` для Микас 12 / 12.48 на адаптерах с некорректной КС.
   */
  private _nonstandardKwpHeaderForCmd(cmdHex: string): string | null {
    if (!this._nonstandardKwpActive) return null;
    const clean = String(cmdHex || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (this.activeFamily.arch === 'mikas12') {
      const isM1248 = this.activeFamily.m12Variant === 'mikas12_48';
      if (clean === '2107' || clean === '2101') return `AT SH 81 10 ${isM1248 ? 'CC' : '80'}`;
      if (clean === '2103') return `AT SH 81 10 ${isM1248 ? '96' : 'A4'}`;
      if (clean === '2104' || clean === '2105') return 'AT SH 81 10 80';
      if (clean === '2109') return 'AT SH 81 10 B0';
      if (clean.startsWith('30')) {
        const subId = clean.slice(2, 4);
        return `AT SH 81 10 ${subId === '42' || subId === '43' ? '85' : '84'}`;
      }
      if (clean.startsWith('11')) return 'AT SH 81 10 82';
    }
    return null;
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
   * Инициализация KWP2000 Fast Init для Микас (AT SP 5 + AT IIA 10 + AT SH 81 10 F1),
   * включая fallback `tryNonstandardKwpFallback` для нестандартного KWP2000 на клонах ELM327.
   */
  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.detectedMatch = null;
    this.detectedFirmware = '';
    this.detectedHardware = '';
    this.latestRecorder = null;
    this.latestGasData = null;
    this.securityAccessDenied = false;
    this.lastSecurityAccessMessage = '';
    this._headersFallbackActive = false;
    this._nonstandardKwpActive = false;
    this._desyncResponseCount = 0;
    this._mikas11FallbackTo2101 = false;
    this._mikas103FallbackTo2103 = false;
    this._mikas123FallbackTo2101 = false;
    this._mikas123DynamicAdcReady = false;
    this._mikas123DynamicAdcFailed = false;
    this._regulatorBusActive = false;
    this._pollTick = 0;
    this._supports2104 = null;
    this._supports2109 = null;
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
      const fallbackKwp = await tryNonstandardKwpFallback(this.elm, '10');
      if (fallbackKwp.ok) {
        if (fallbackKwp.nonstandardKwp) {
          this._nonstandardKwpActive = true;
          this._headersFallbackActive = true;
        }
        if (fallbackKwp.firmware) {
          this.detectedFirmware = fallbackKwp.firmware;
          this.detectedHardware = fallbackKwp.firmware;
        }
      } else {
        let extraHint = 'Проверьте зажигание.';
        if (isBusInitErrorResponse(initResp)) {
          const probe = await probeKlineBusActivity(this.elm);
          extraHint = `${probe.hint}.`;
        }
        throw new Error(
          `ЭБУ ${this.activeFamily.name} не ответил по K-Line (AT SP 5 / AT IIA 10 / AT FI). ${extraHint}`
        );
      }
    }

    // Идентификация прошивки и аппаратного номера (1A 91 = hardware, 1A 9A = software, 1A 80 / 21 80 = паспорт)
    if (!this._nonstandardKwpActive) {
      const readIdentAscii = async (q: string): Promise<string> => {
        const resp = await this.elm.send(q, 1200).catch(() => '');
        const parsedHdr = this._headersFallbackActive ? parseKwpFrame(resp) : null;
        const cleanIdHex = parsedHdr?.ok
          ? parsedHdr.payloadHex
          : _stripLeadingPending78(_cleanHex(stripDataErrorTail(resp).text), q.slice(0, 2));
        const b = _hexToBytes(cleanIdHex);
        if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
          const ascii = _bytesToAscii(b, 2);
          if (ascii.length >= 3) return ascii;
        }
        return '';
      };

      const id91 = await readIdentAscii('1A91');
      const id9a = await readIdentAscii('1A9A');
      let fallbackId = '';
      if (!id91 && !id9a) {
        fallbackId = (await readIdentAscii('1A80')) || (await readIdentAscii('2180'));
      }
      this.detectedHardware = id91;
      this.detectedFirmware = id9a || id91 || fallbackId;
    }

    if (this.detectedFirmware || this.detectedHardware) {
      const match = identifyEcuFirmware({
        softwareId: this.detectedFirmware,
        hardwareId: this.detectedHardware || this.detectedFirmware,
        busHint: 'KLINE'
      });
      this.detectedMatch = match;
      if (this.requestedFamily === 'auto') {
        const resolved = _resolveMikasFamilyFromMatch(
          match,
          this.detectedFirmware,
          this.detectedHardware
        );
        if (resolved && MIKAS_FAMILIES[resolved]) {
          this.activeFamily = MIKAS_FAMILIES[resolved];
        }
      }
    }

    this.capabilities.recorder2105 = Boolean(this.activeFamily.supportsRecorder2105);
    this.isBifuelProfile = Boolean(
      this.activeFamily.isBifuel ||
        this.profile.bifuel ||
        /\b(?:CNG|LPG)\b|ГБО/i.test(`${this.detectedFirmware} ${this.detectedHardware}`)
    );
    if (this.activeFamily.cylinderCount === 8 || this.profile.cylinderCount === 8) {
      this.cylinderCount = 8;
    }

    const timing = this._getKlineTimingCmds();
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});

    this.isInitialized = true;
    this.elm.log(
      'info',
      `ЭБУ Микас определён: ${this.detectedMatch?.name || this.activeFamily.name} (прошивка: ${this.detectedFirmware || '—'}${this._nonstandardKwpActive ? ', совместимый KWP' : ''})`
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

  override getExtraSupportedSensorIds(): readonly string[] {
    const arch = this.activeFamily.arch;
    if (arch === 'mikas103') {
      return this.activeFamily.m103Variant === 'mikas76' ? ['mapKpa'] : ['mapKpa', 'o2Volt2'];
    }
    if (arch === 'mikas12_3') {
      return ['mapKpa', 'o2Volt2'];
    }
    if (arch === 'mikas11') {
      return ['purgeRate', 'multAdapt', 'addAdapt', 'knockVolt'];
    }
    if (arch === 'mikas12') {
      const isM1248 = this.activeFamily.m12Variant === 'mikas12_48';
      const ids: string[] = isM1248
        ? ['o2Volt2', 'purgeRate', 'multAdapt', 'addAdapt', 'knockVolt']
        : ['mapKpa', 'baroKpa', 'o2Volt2', 'purgeRate', 'multAdapt', 'addAdapt', 'knockVolt'];
      if (this._supports2104 !== false) {
        ids.push('misfires');
      }
      if (this.isBifuelProfile && this._supports2109 !== false) {
        ids.push('fuelPressureKpa');
      }
      return ids;
    }
    return [];
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    const arch = this.activeFamily.arch;
    if (arch === 'mikas103' || arch === 'mikas12_3') {
      return ['ac', 'purgeActive', 'o2Ready'];
    }
    if (arch === 'mikas11') {
      return ['ac', 'purgeActive'];
    }
    if (arch === 'mikas12') {
      if (this.activeFamily.m12Variant === 'mikas12_48') {
        return [];
      }
      return ['ac', 'purgeActive', 'o2Ready', 'o2_2_ready'];
    }
    return [];
  }

  get customPids(): CustomPidDef[] {
    const userPids = Array.isArray(this.profile.customPids) ? this.profile.customPids : [];
    if (this.activeFamily.arch !== 'mikas12' || this._supports2109 === false) {
      return userPids;
    }
    const builtIn: CustomPidDef[] = [...MIKAS12_BIFUEL_CUSTOM_PIDS];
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

  private async _sendKwp(cmd: string, timeoutMs = 1200): Promise<string> {
    const customHdr = this._nonstandardKwpHeaderForCmd(cmd);
    if (customHdr && this.elm?.isConnected) {
      await this.elm.send(customHdr, 400).catch(() => {});
    }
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
    const arch = this.activeFamily.arch;
    let cmd: string;
    if (arch === 'mikas12_3') {
      cmd = this._mikas123FallbackTo2101 ? '2101' : '21E1';
    } else if (
      (arch === 'mikas12' || arch === 'mikas11') &&
      this.activeFamily.primaryPollCmd === '2107' &&
      !this._mikas11FallbackTo2101
    ) {
      cmd = '2107';
    } else {
      cmd = '2101';
    }

    let raw = await this._sendKwp(cmd, 1200);
    this._throwIfSecurityDenied(raw);

    if (cmd === '2107') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12') {
        this._mikas11FallbackTo2101 = true;
        raw = await this._sendKwp('2101', 1200);
        this._throwIfSecurityDenied(raw);
      }
    } else if (cmd === '21E1') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12') {
        this._mikas123FallbackTo2101 = true;
        raw = await this._sendKwp('2101', 1200);
        this._throwIfSecurityDenied(raw);
      }
    }

    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;

    let parsed: TelemetryData | null;
    if (arch === 'mikas12') {
      parsed = parseMikas12Frame2107(frameInput, {
        m12Variant: this.activeFamily.m12Variant || 'mikas12',
        target: this.latestData
      });
    } else if (arch === 'mikas12_3') {
      parsed = parseMikas123Frame21E1(frameInput, { target: this.latestData });
    } else if (arch === 'mikas11') {
      parsed = parseMikas11Frame2101(frameInput, { target: this.latestData });
    } else {
      parsed = parseMikas103Frame2101(frameInput, {
        variant: this.activeFamily.m103Variant || 'mikas103',
        target: this.latestData
      });
    }
    if (!parsed) return null;
    this._lastFrame2101At = Date.now();

    if (arch === 'mikas12') {
      this._pollTick += 1;
      if (this._supports2104 !== false && this._pollTick % 4 === 0) {
        await this.pollMisfiresCycle().catch((err) => {
          if (err instanceof MikasSecurityAccessError) throw err;
          return null;
        });
      }
      if (this._supports2109 !== false && this._pollTick % 3 === 0) {
        await this.pollBifuelCycle().catch((err) => {
          if (err instanceof MikasSecurityAccessError) throw err;
          return null;
        });
      }
    }

    return this.latestData;
  }

  /**
   * Опрос счётчиков пропусков воспламенения `21 04` -> `61 04` (Микас 12 / 12.48).
   */
  async pollMisfiresCycle(): Promise<TelemetryData | null> {
    if (this.activeFamily.arch !== 'mikas12') return null;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await this._sendKwp('2104', 1200);
    this._throwIfSecurityDenied(raw);
    const nrc = _extractNegativeNrc(raw, '21');
    if (nrc) {
      this._supports2104 = false;
      return null;
    }
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseMikas12Frame2104(frameInput, { target: this.latestData });
    if (parsed) {
      this._supports2104 = true;
      return this.latestData;
    }
    return null;
  }

  /**
   * Опрос битопливного кадра ГБО `21 09` -> `61 09` (Микас 12 / 12.48 CNG/LPG).
   */
  async pollBifuelCycle(): Promise<TelemetryData | null> {
    if (this.activeFamily.arch !== 'mikas12') return null;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await this._sendKwp('2109', 1200);
    this._throwIfSecurityDenied(raw);
    const nrc = _extractNegativeNrc(raw, '21');
    if (nrc) {
      this._supports2109 = false;
      return null;
    }
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const gas = parseMikas12GasData(frameInput, {
      gasFuelScale: this.gasFuelScale
    });
    const parsed = parseMikas12Frame2109(frameInput, {
      gasFuelScale: this.gasFuelScale,
      target: this.latestData
    });
    if (gas) {
      this.latestGasData = gas;
      this.isBifuelProfile = true;
      this._supports2109 = true;
    }
    return parsed ? this.latestData : null;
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

    if (this.activeFamily.arch === 'mikas12') {
      const raw = await this._sendKwp('2103', 1200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const frameInput = this._extractResponseForParser(raw);
      if (!frameInput) return null;
      const parsed = parseMikas12Frame2103(frameInput, {
        m12Variant: this.activeFamily.m12Variant || 'mikas12',
        target: this.latestData
      });
      if (!parsed) return null;
      this._adcTick += 1;
      if (this.isBifuelProfile && this._supports2109 !== false) {
        await this.pollBifuelCycle().catch((err) => {
          if (err instanceof MikasSecurityAccessError) throw err;
          return null;
        });
      }
      return this.latestData;
    }

    if (this.activeFamily.arch === 'mikas12_3') {
      if (!this._mikas123DynamicAdcFailed) {
        if (!this._mikas123DynamicAdcReady) {
          const defRaw = await this._sendKwp(MIKAS123_DYNAMIC_ADC_DEFINE_CMD, 1500);
          this._throwIfSecurityDenied(defRaw);
          if (_hasPositiveSid(defRaw, '2C', '6C', this._headersFallbackActive)) {
            this._mikas123DynamicAdcReady = true;
          } else {
            this._mikas123DynamicAdcFailed = true;
          }
        }
        if (this._mikas123DynamicAdcReady) {
          const rawF0 = await this._sendKwp('21F0', 1200);
          this._throwIfSecurityDenied(rawF0);
          await this._trackDesyncAndMaybeEnableHeaders(rawF0, '21');
          const frameInput = this._extractResponseForParser(rawF0);
          if (frameInput) {
            const parsed = parseMikas123FrameAdc(frameInput, { target: this.latestData });
            if (parsed) {
              this._adcTick += 1;
              return this.latestData;
            }
          }
          this._mikas123DynamicAdcFailed = true;
        }
      }

      const raw = await this._sendKwp('2103', 1200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const frameInput = this._extractResponseForParser(raw);
      if (!frameInput) return null;
      const parsed = parseMikas123FrameAdc(frameInput, { target: this.latestData });
      if (!parsed) return null;
      this._adcTick += 1;
      return this.latestData;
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

  /**
   * Чтение сервисных записей (регистратора) `21 05` -> `61 05` на Микас 12 / 12.48.
   */
  async readRecorder2105(): Promise<Recorder2105Data> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 60', 500).catch(() => {});
    const hdr = this._nonstandardKwpHeaderForCmd('2105') || 'AT SH 81 10 F1';
    await this.elm.send(hdr, 500).catch(() => {});
    try {
      const raw = await this.elm.send('2105', 2500);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc) {
        throw new Error(`ЭБУ Микас отклонил запрос регистратора 21 05 (7F 21 ${nrc})`);
      }
      const parsed = parseRecorder2105Frame(raw, {
        requireHeadered: this._headersFallbackActive
      });
      if (!parsed) {
        throw new Error('ЭБУ Микас не вернул корректный кадр сервисных записей 61 05');
      }
      this.latestRecorder = parsed;
      return parsed;
    } finally {
      await this.restoreBusConfig();
    }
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
    let recorder: Recorder2105Data | undefined = this.latestRecorder || undefined;
    if (!recorder && this.activeFamily.supportsRecorder2105 && this.elm?.isConnected) {
      recorder = await this.readRecorder2105().catch(() => undefined);
    }
    const regFamily =
      this.activeFamily.id === 'zaz_mikas76'
        ? VAZ_ECU_FAMILIES.zaz_mikas76
        : this.activeFamily.id === 'mikas_10_3'
          ? VAZ_ECU_FAMILIES.mikas_10_3
          : this._isMikas12Family()
            ? VAZ_ECU_FAMILIES.mikas_12
            : VAZ_ECU_FAMILIES.mikas_11;
    const calId = this.detectedFirmware || recorder?.firmwareId || '—';
    return {
      protocol: this.detectedMatch?.name || this.activeFamily.name,
      bus: this._nonstandardKwpActive
        ? 'K-Line KWP2000 (совместимый режим, AT H1, RADR=0x10)'
        : 'K-Line KWP2000 (Fast Init, RADR=0x10)',
      vin: recorder?.vin || '—',
      calibrationId: calId,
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
      recorder,
      adapter: st
    };
  }

  getAdcProfile(): AdcProfileKind {
    return 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    if (this.activeFamily.id === 'mikas_12' && this.isBifuelProfile) {
      return 'mikas_12_cng';
    }
    if (this.activeFamily.id === 'mikas_12_3' && this.cylinderCount === 8) {
      return 'mikas_12_3_v8';
    }
    return this.activeFamily.id;
  }

  isBifuelActive(): boolean {
    return this.activeFamily.arch === 'mikas12' && this.isBifuelProfile;
  }

  setBifuelMode(enabled: boolean): void {
    this.isBifuelProfile = Boolean(enabled) && this.activeFamily.arch === 'mikas12';
    if (this.isBifuelProfile && this._supports2109 === false) {
      this._supports2109 = null;
    }
  }

  getCylinderCount(): 4 | 8 {
    return this.cylinderCount;
  }

  setCylinderCount(count: 4 | 8): void {
    this.cylinderCount = count === 8 ? 8 : 4;
  }

  getSupportedCalibrations() {
    return getMikasCalibrationsForFamily(this.getActuatorFamilyId());
  }

  getSupportedServiceProcedures() {
    return getMikasServiceProceduresForFamily(this.getActuatorFamilyId());
  }

  private _getActuatorMap(): Readonly<Record<string, MikasActuatorDef>> {
    if (this.activeFamily.arch === 'mikas12') return MIKAS12_ACTUATOR_MAP;
    if (this.activeFamily.arch === 'mikas12_3') return MIKAS123_ACTUATOR_MAP;
    if (this.activeFamily.arch === 'mikas11') return MIKAS11_ACTUATOR_MAP;
    return MIKAS103_ACTUATOR_MAP;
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
    const map = this._getActuatorMap();
    const item = map[testType];
    if (!item) {
      throw new Error(`Механизм «${testType}» не поддерживается ЭБУ ${this.activeFamily.name}`);
    }

    if (/^(?:inj|coil)[5-8]_test$/.test(testType) && this.cylinderCount < 8) {
      throw new Error(
        `Механизм «${item.name}» доступен только в V8-конфигурации (8 цилиндров). Включите профиль или опцию V8.`
      );
    }

    // Встроенные проверки безопасности CarLab (строго speed === 0, и rpm === 0 для опасных ИМ на Микас 12/12.3/12.48)
    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0) {
      throw new Error(
        `Тесты ИМ заблокированы: автомобиль в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
      );
    }
    const isInjector = /^(?:gas_)?inj[1-8]_test$/.test(testType);
    const allowIdleBalance = Boolean(options?.allowIdleCylinderBalance && isInjector);
    const allowRunning = ALLOWED_ON_RUNNING_MIKAS_ACTUATORS.has(testType);
    if (this._isMikas12Family()) {
      if (allowIdleBalance) {
        if (rpm < 500 || rpm > 1500) {
          throw new Error(
            `Баланс цилиндров заблокирован: обороты (${rpm} об/мин) вне диапазона ХХ 500–1500 об/мин.`
          );
        }
        if (this.latestData.flags && this.latestData.flags.idle === false) {
          throw new Error('Баланс цилиндров заблокирован: отсутствует признак холостого хода.');
        }
      } else if (!allowRunning && rpm > 0) {
        throw new Error(
          `Тест «${item.name}» заблокирован: двигатель работает (${rpm} об/мин). Разрешено только при заглушенном ДВС (0 об/мин).`
        );
      }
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
          if (!this._nonstandardKwpActive) {
            await this.elm.send('AT SH 81 10 F1', 400).catch(() => '');
          }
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

    if (this.activeFamily.arch === 'mikas103' || this.activeFamily.arch === 'mikas12_3') {
      // Микас 7.6 / 10.3 / 11.4+ / 12.3: 2-байтный BE (41=РХХ, 42=обороты ХХ, 51=КПА * 10)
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

    if (this.activeFamily.arch === 'mikas12') {
      // Микас 12 / 12.48: 1-байтные уставки IOControl 30 <ID> 07 <VAL>
      // 41=шаговый мотор (%), 42=обороты ХХ (rawByte = rpm/10), 43=КПА (%), UI '55' -> 'C1' (дроссель E-Gas %)
      const wireId = cleanId === '55' ? 'C1' : cleanId;
      const byteHex = (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
      return { wireId, cmd: `30${wireId}07${byteHex}` };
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
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0) {
      throw new Error(
        `Регулировка ИМ заблокирована: автомобиль в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
      );
    }
    if ((cleanId === '55' || cleanId === 'C1' || cleanId === '82') && rpm > 0) {
      throw new Error(
        `Управление механизмом (${cleanId}) заблокировано: двигатель работает (${rpm} об/мин). Разрешено только при 0 об/мин.`
      );
    }

    const { cmd } = this._buildRegulatorCmd(idHex, rawByte);

    if (!this._regulatorBusActive || this._nonstandardKwpActive) {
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
      this.activeFamily.arch === 'mikas103' || this.activeFamily.arch === 'mikas12_3'
        ? cleanId === '43'
          ? '51'
          : cleanId
        : this.activeFamily.arch === 'mikas12'
          ? cleanId === '55'
            ? 'C1'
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

  /**
   * Прямое управление клапаном газового редуктора Микас 12 CNG/LPG (`30 82 07 <u8>`).
   */
  async setGasReducerValve(percent: number): Promise<boolean> {
    if (this.activeFamily.arch !== 'mikas12' || !this.isBifuelProfile) {
      throw new Error(
        'Клапан газового редуктора доступен только при активном профиле Микас 12 CNG/ГБО.'
      );
    }
    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0 || rpm > 0) {
      throw new Error(
        `Управление клапаном редуктора заблокировано: требуется стоянка 0 км/ч и заглушенный ДВС 0 об/мин (текущие: ${speed} км/ч, ${rpm} об/мин).`
      );
    }
    const built = buildMikas12GasReducerValveCmd(percent);
    return this._sendIoControlSingle(built.cmd, 'Клапан газового редуктора');
  }

  /**
   * Запрос переключения режима топливоподачи Газ / Бензин Микас 12 CNG/LPG (`30 83 07 <00|01>`).
   */
  async setGasFuelSwitch(target: Mikas12GasFuelSwitchTarget): Promise<boolean> {
    if (this.activeFamily.arch !== 'mikas12' || !this.isBifuelProfile) {
      throw new Error(
        'Переключение Газ/Бензин доступно только при активном профиле Микас 12 CNG/ГБО.'
      );
    }
    const speed = Number(this.latestData.speed || 0);
    if (speed > 0) {
      throw new Error(
        `Запрос переключения Газ/Бензин заблокирован в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
      );
    }
    const built = buildMikas12GasFuelSwitchCmd(target);
    return this._sendIoControlSingle(
      built.cmd,
      target === 'gas' ? 'Переключение на газ' : 'Переключение на бензин'
    );
  }

  async releaseGasControl(idHex: '82' | '83'): Promise<boolean> {
    return this.releaseActuatorControl(idHex);
  }

  private async _sendIoControlSingle(cmd: string, label: string): Promise<boolean> {
    this._regulatorBusActive = false;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const hdr = this._headerForCmd(cmd);
      const shResp = await this.elm.send(hdr, 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок ${hdr} (${shResp || 'пусто'})`);
      }
      const resp = await this.elm.send(cmd, 1500);
      this._throwIfSecurityDenied(resp);
      const nrc = _extractNegativeNrc(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил «${label}» (${cmd}, 7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения (70) на «${label}» (${cmd})`);
      }
      return true;
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Чтение текущей калибровки ЭБУ Микас (`30 <ID> 01` -> `70 <ID> 01 <DATA>`).
   */
  async readMikasCalibration(key: MikasCalibrationKey): Promise<number | null> {
    const famId = this.getActuatorFamilyId();
    const spec = getMikasCalibrationSpec(famId, key);
    if (!spec) {
      throw new Error(`Калибровка «${key}» не поддерживается ЭБУ ${this.activeFamily.name}`);
    }
    const cmd = `30${spec.idHex}01`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const hdr = this._headerForCmd(cmd);
      const shResp = await this.elm.send(hdr, 500);
      if (!_isAtOk(shResp)) return null;
      const resp = await this.elm.send(cmd, 1500);
      this._throwIfSecurityDenied(resp);
      const bytes = _extractPayload(resp, 0x70, this._headersFallbackActive);
      if (!bytes) return null;
      return decodeMikasCalibrationResponse(famId, key, bytes);
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Регулировка и сохранение калибровки (УОЗ, октан-корректор, RCOD, RCOK) в ЭБУ Микас
   * с жёсткой проверкой диапазонов и скорости 0 км/ч.
   */
  async writeMikasCalibration(
    key: MikasCalibrationKey,
    value: number,
    options?: { skipSafetyCheck?: boolean } | null
  ): Promise<number> {
    const famId = this.getActuatorFamilyId();
    const check = validateMikasCalibrationValue(famId, key, value);
    if (!check.valid || !check.spec) {
      throw new Error(check.error || `Недопустимое значение калибровки «${key}»`);
    }
    if (!options?.skipSafetyCheck) {
      const speed = Number(this.latestData.speed || 0);
      if (speed > 0) {
        throw new Error(
          `Запись калибровки «${check.spec.title}» заблокирована в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
        );
      }
    }
    const encoded = encodeMikasCalibrationCmd(famId, key, value);
    await this._sendIoControlSingle(encoded.cmd, check.spec.title);
    const rounded =
      check.spec.step < 1 || check.spec.scale > 1 ? Math.round(value * 10) / 10 : Math.round(value);
    return rounded;
  }

  async releaseMikasCalibration(key: MikasCalibrationKey): Promise<boolean> {
    const spec = getMikasCalibrationSpec(this.getActuatorFamilyId(), key);
    if (!spec) return false;
    return this.releaseActuatorControl(spec.idHex);
  }

  private async _sendRoutineCmd(
    cmdHex: string,
    expectedPosSidHex: '71' | '51',
    timeoutMs = 2500
  ): Promise<{ ok: boolean; nrcHex: string | null; raw: string }> {
    const reqSidHex = cmdHex.slice(0, 2).toUpperCase();
    this._regulatorBusActive = false;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 60', 500).catch(() => {});
    try {
      const hdr = this._headerForCmd(cmdHex);
      const shResp = await this.elm.send(hdr, 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок ${hdr} (${shResp || 'пусто'})`);
      }
      const raw = await this.elm.send(cmdHex, timeoutMs);
      this._throwIfSecurityDenied(raw);
      const nrcHex = _extractNegativeNrc(raw, reqSidHex);
      if (nrcHex) {
        return { ok: false, nrcHex, raw };
      }
      const ok = _hasPositiveSid(raw, reqSidHex, expectedPosSidHex, this._headersFallbackActive);
      return { ok, nrcHex: null, raw };
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Шаг 0 мастера калибровки электронного дросселя Микас:
   * проверка поддержки семейства, зажигания (связи), скорости 0 км/ч, оборотов 0 об/мин и АКБ.
   */
  async checkThrottleCalibrationPreconditions(options?: {
    readFresh?: boolean;
  }): Promise<MikasThrottleWizardSnapshot> {
    const famId = this.getActuatorFamilyId();
    const cmds = getMikasThrottleCalibrationCommands(famId);
    if (!cmds) {
      return {
        phase: 'error',
        stepIndex: 0,
        message: `Калибровка электронного дросселя не поддерживается для ${this.activeFamily.name} (механический привод заслонки).`
      };
    }

    let sample: TelemetryData | null = this.latestData;
    if (options?.readFresh !== false && this.elm?.isConnected) {
      const fresh = await this.pollCycle().catch(() => null);
      if (fresh) {
        sample = fresh;
      } else if (this._lastFrame2101At === 0) {
        sample = null;
      }
    }

    const preconditions = evaluateMikasThrottlePreconditions(sample);
    if (!preconditions.canProceed) {
      return {
        phase: 'preconditions_failed',
        stepIndex: 0,
        message: preconditions.blockingReason || 'Условия калибровки дросселя не выполнены.',
        preconditions,
        throttleBeforePct: sample ? sample.throttle : null
      };
    }

    return {
      phase: 'ready_step1',
      stepIndex: 1,
      message: 'Условия выполнены: зажигание ВКЛ, 0 км/ч, 0 об/мин. Можно запускать шаг 1.',
      instruction:
        'Не нажимайте педаль газа. Нажмите «Запустить шаг 1» для фиксации нулевого упора дросселя.',
      preconditions,
      throttleBeforePct: sample ? sample.throttle : null
    };
  }

  /**
   * Шаг 1 мастера калибровки электронного дросселя:
   * повторная проверка 0 км/ч и 0 об/мин, отправка `31 10 50` (Микас 11ET/12) или `31 10` (Микас 10.3+/12.3).
   */
  async startThrottleCalibrationStep1(): Promise<MikasThrottleWizardSnapshot> {
    const famId = this.getActuatorFamilyId();
    const cmds = getMikasThrottleCalibrationCommands(famId);
    if (!cmds) {
      return {
        phase: 'error',
        stepIndex: 0,
        message: `Калибровка электронного дросселя не поддерживается для ${this.activeFamily.name}.`
      };
    }

    const preconditions = evaluateMikasThrottlePreconditions(this.latestData);
    if (!preconditions.canProceed) {
      return {
        phase: 'preconditions_failed',
        stepIndex: 0,
        message: preconditions.blockingReason || 'Нарушены условия безопасности перед шагом 1.',
        preconditions,
        throttleBeforePct: this.latestData.throttle
      };
    }

    const throttleBeforePct = this.latestData.throttle;
    try {
      const res = await this._sendRoutineCmd(cmds.step1Cmd, '71', 3000);
      if (!res.ok) {
        return {
          phase: 'error',
          stepIndex: 1,
          message: res.nrcHex
            ? formatMikasRoutineNrc(res.nrcHex)
            : `ЭБУ не подтвердил запуск шага 1 калибровки (${cmds.step1Cmd}).`,
          preconditions,
          step1Ok: false,
          throttleBeforePct,
          nrcHex: res.nrcHex
        };
      }
      return {
        phase: 'awaiting_pedal_cycle',
        stepIndex: 2,
        message: `Шаг 1 подтверждён ЭБУ (71, команда ${cmds.step1Cmd}). Выполните ход педали газа.`,
        instruction:
          'Плавно нажмите педаль газа до упора в пол, удерживайте 1–2 секунды, затем полностью отпустите педаль и нажмите «Завершить калибровку».',
        preconditions,
        step1Ok: true,
        throttleBeforePct
      };
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) {
        return {
          phase: 'error',
          stepIndex: 1,
          message: err.message,
          preconditions,
          step1Ok: false,
          throttleBeforePct,
          nrcHex: '33',
          securityDenied: true
        };
      }
      return {
        phase: 'error',
        stepIndex: 1,
        message: err instanceof Error ? err.message : String(err),
        preconditions,
        step1Ok: false,
        throttleBeforePct
      };
    }
  }

  /**
   * Шаг 2 мастера калибровки электронного дросселя:
   * отправка `31 11 00` (Микас 11ET/12) или `31 11` (Микас 10.3+/12.3) и контрольное чтение статуса/положения заслонки.
   */
  async finishThrottleCalibrationStep2(): Promise<MikasThrottleWizardSnapshot> {
    const famId = this.getActuatorFamilyId();
    const cmds = getMikasThrottleCalibrationCommands(famId);
    if (!cmds) {
      return {
        phase: 'error',
        stepIndex: 0,
        message: `Калибровка электронного дросселя не поддерживается для ${this.activeFamily.name}.`
      };
    }

    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0 || rpm > 0) {
      return {
        phase: 'preconditions_failed',
        stepIndex: 2,
        message: `Шаг 2 заблокирован: требуется 0 км/ч и 0 об/мин (текущие: ${speed} км/ч, ${rpm} об/мин).`
      };
    }

    const throttleBeforePct = this.latestData.throttle;
    try {
      const res = await this._sendRoutineCmd(cmds.step2Cmd, '71', 3500);
      if (!res.ok) {
        return {
          phase: 'error',
          stepIndex: 2,
          message: res.nrcHex
            ? formatMikasRoutineNrc(res.nrcHex)
            : `ЭБУ не подтвердил завершение калибровки дросселя (${cmds.step2Cmd}).`,
          step1Ok: true,
          step2Ok: false,
          throttleBeforePct,
          nrcHex: res.nrcHex
        };
      }

      const freshAfter = await this.pollCycle().catch(() => null);
      const throttleAfterPct = freshAfter ? freshAfter.throttle : this.latestData.throttle;
      return {
        phase: 'completed',
        stepIndex: 3,
        message: `Калибровка электронного дросселя успешно завершена (${cmds.step2Cmd} → 71). Выключите зажигание на 10 секунд для сохранения адаптаций.`,
        step1Ok: true,
        step2Ok: true,
        throttleBeforePct,
        throttleAfterPct
      };
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) {
        return {
          phase: 'error',
          stepIndex: 2,
          message: err.message,
          step1Ok: true,
          step2Ok: false,
          throttleBeforePct,
          nrcHex: '33',
          securityDenied: true
        };
      }
      return {
        phase: 'error',
        stepIndex: 2,
        message: err instanceof Error ? err.message : String(err),
        step1Ok: true,
        step2Ok: false,
        throttleBeforePct
      };
    }
  }

  /**
   * Выполнение диагностических тестов (нейтрализатор `31 48 00`, старение ДК `31 47 00`)
   * и раздельных сбросов адаптаций/моточасов/максимумов строго на поддерживаемых подсемействах Микас.
   */
  async runMikasServiceProcedure(
    procedureId: Exclude<MikasServiceProcedureId, 'throttle_calibration'>
  ): Promise<MikasServiceRunResult> {
    const famId = this.getActuatorFamilyId();
    const procs = getMikasServiceProceduresForFamily(famId);
    const proc = procs.find((p) => p.id === procedureId);
    if (!proc) {
      throw new Error(
        `Сервисная процедура «${procedureId}» не поддерживается для ЭБУ ${this.activeFamily.name}`
      );
    }

    const pre = evaluateMikasServicePreconditions(proc, this.latestData);
    if (!pre.canProceed) {
      throw new Error(pre.blockingReason || `Условия запуска «${proc.title}» не выполнены.`);
    }

    try {
      const res = await this._sendRoutineCmd(proc.commandHex, proc.expectedPositiveSidHex, 3500);
      if (!res.ok) {
        return {
          ok: false,
          procedureId,
          commandHex: proc.commandHex,
          nrcHex: res.nrcHex,
          message: res.nrcHex
            ? formatMikasRoutineNrc(res.nrcHex)
            : `ЭБУ не подтвердил выполнение «${proc.title}» (${proc.commandHex}).`
        };
      }

      const requiresIgnitionCycle = proc.expectedPositiveSidHex === '51';
      if (requiresIgnitionCycle) {
        this.isInitialized = false;
      }
      return {
        ok: true,
        procedureId,
        commandHex: proc.commandHex,
        requiresIgnitionCycle,
        message: requiresIgnitionCycle
          ? `«${proc.title}» подтверждён ЭБУ (${proc.commandHex} → 51). Выключите зажигание на 10 секунд и переподключитесь.`
          : `«${proc.title}» успешно выполнен ЭБУ (${proc.commandHex} → 71).`
      };
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) {
        return {
          ok: false,
          procedureId,
          commandHex: proc.commandHex,
          nrcHex: '33',
          securityDenied: true,
          message: err.message
        };
      }
      throw err;
    }
  }

  async resetController(): Promise<M73ResetResult> {
    return this.resetWithInit();
  }

  async resetWithInit(): Promise<M73ResetResult> {
    if (!this.elm?.isConnected) return 'failed';
    if (this._isMikas12Family()) {
      const speed = Number(this.latestData.speed || 0);
      const rpm = Number(this.latestData.rpm || 0);
      if (speed > 0 || rpm > 0) {
        throw new Error(
          `Сброс ЭБУ с инициализацией заблокирован: разрешено строго на стоянке при заглушенном двигателе (текущие: ${speed} км/ч, ${rpm} об/мин).`
        );
      }
    }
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
