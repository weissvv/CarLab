/**
 * Нативный UDS-протокол CAN 11-bit (500 кбод) для ЭБУ ВАЗ / LADA:
 *  - Итэлма М74 CAN / М74 CAN MAP / М74.5 / М74М / М74.8 / М74.9
 *  - Итэлма М75 CAN
 *  - Итэлма М86 (Vesta / XRAY / Granta FL / Largus)
 *  - Bosch ME17.9.7 / ME17.9.71 CAN
 *
 * Реализует:
 *  - Инициализацию CAN 11-bit (`AT SP 6`, `7E0 -> 7E8`) с явным Flow Control
 *    (`AT D0`, `AT FCSH 7E0`, `AT FCSD 30 00 01`, `AT FCSM 1`, `AT CRA 7E8`, `AT CAF 1`)
 *    и переиспользованием `IsoTpParser` из `obd2.ts`.
 *  - Зондирование `22 00 01`: при `62 00 01` активирует быстрый нативный UDS-режим,
 *    при `7F 22` / `NO DATA` прозрачно откатывается на `Obd2Protocol`.
 *  - Парсинг `22 00 01` (основная телеметрия, флаги, ДК1/ДК2, коррекции, ДАД/ДМРВ),
 *    `22 00 02` (пропуски по цилиндрам 1–4), `22 00 03` (АЦП CAN-блоков),
 *    `22 00 05` (регистратор -> паспорт ЭБУ), `22 00 07` (каналы е-газ и отскоки УОЗ).
 *  - UDS DTC `19 02 FF` с декодированием FTB-симптома ISO 14229-1 и сбросом `14 FF FF FF`.
 *  - Нативные ИМ (UDS `2F 00 <ID>` с авто-fallback на `30 <ID>`, включая порядок цилиндров
 *    1-3-4-2 для Bosch ME17.9.7 CAN) и раздельные сервисные сбросы:
 *    сброс контроллера (`11 01`) и сброс с инициализацией обучения (`11 90`)
 *    строго при `speed === 0 && rpm === 0`.
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { formatDtcWithSymptom, lookupFtbSymptom, normalizeFtbHex } from '../dtc-catalog/index';
import { getActiveElmOptions, getSpacesAtCommand, resolveElmPollingTiming } from '../elm-options';
import type {
  ActuatorDef,
  CatalystWearInfo,
  CustomPidDef,
  DiscoveredEcu,
  DtcCode,
  EcuDetectedMeta,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ReadinessResult,
  Recorder2105Data,
  TelemetryData,
  UdsEcuTarget
} from '../types';
import { BaseProtocol } from './base';
import { sendFinalAtReset } from './kline-helpers';
import { sendWithBusyRetry } from './kwp-frame';
import { type EngineParamsInput, IsoTpParser, Obd2Protocol } from './obd2';
import { identifyEcuFirmware, VAZ_ECU_FAMILIES } from './vaz-firmware-registry';
import { parseRecorder2105Bytes } from './vaz-recorder';

export type VazCanResetResult = 'ok' | 'uncertain' | 'failed';
export type VazCanIoControlPrefix = '2F00' | '2FA8' | '30';

/** Стандартные поля из `22 00 01`, скрытые в базовой группе `m73`. */
export const VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS: readonly string[] = Object.freeze([
  'mapKpa',
  'baroKpa',
  'boostKpa',
  'stft',
  'ltft'
]);

const CNG_FUEL_MODE_VALUE_MAP = Object.freeze({
  '0': 'Бензин',
  '1': 'Газ'
});

const CNG_VALVE_STATE_VALUE_MAP = Object.freeze({
  '0': 'Закрыт',
  '1': 'Открыт'
});

const ME17_GEAR_VALUE_MAP = Object.freeze({
  '0': 'Нейтр.',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6'
});

/** Пользовательские параметры из основного кадра `22 00 01`. */
export const VAZ_CAN_220001_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'pedalPos',
    title: 'Положение педали газа',
    shortTitle: 'Педаль газа',
    cmd: '220001',
    unit: '%',
    decimals: 1
  }
]);

/** Неравномерность вращения по цилиндрам из кадра `22 00 02`. */
export const VAZ_CAN_220002_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'roughCyl1',
    title: 'Неравномерность вращения Ц1',
    shortTitle: 'Неравн. Ц1',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl2',
    title: 'Неравномерность вращения Ц2',
    shortTitle: 'Неравн. Ц2',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl3',
    title: 'Неравномерность вращения Ц3',
    shortTitle: 'Неравн. Ц3',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl4',
    title: 'Неравномерность вращения Ц4',
    shortTitle: 'Неравн. Ц4',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  }
]);

/** Параметры детонации и поцилиндровых отскоков УОЗ из кадра `22 00 07` (без дублей `egasCh1..4`). */
export const VAZ_CAN_220007_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'knockLevelCyl1',
    title: 'Уровень ДД Ц1',
    shortTitle: 'ДД Ц1',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockLevelCyl2',
    title: 'Уровень ДД Ц2',
    shortTitle: 'ДД Ц2',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockLevelCyl3',
    title: 'Уровень ДД Ц3',
    shortTitle: 'ДД Ц3',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockLevelCyl4',
    title: 'Уровень ДД Ц4',
    shortTitle: 'ДД Ц4',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockNoiseAvg',
    title: 'Фоновый шум ДД',
    shortTitle: 'Шум ДД',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'sparkRetardCyl1',
    title: 'Отскок УОЗ Ц1',
    shortTitle: 'Отскок Ц1',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'sparkRetardCyl2',
    title: 'Отскок УОЗ Ц2',
    shortTitle: 'Отскок Ц2',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'sparkRetardCyl3',
    title: 'Отскок УОЗ Ц3',
    shortTitle: 'Отскок Ц3',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'sparkRetardCyl4',
    title: 'Отскок УОЗ Ц4',
    shortTitle: 'Отскок Ц4',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'knockRetardBase',
    title: 'Базовый отскок УОЗ',
    shortTitle: 'Баз. отскок',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'knockRetardMax',
    title: 'Максимальный отскок УОЗ',
    shortTitle: 'Макс. отскок',
    cmd: '220007',
    unit: '°',
    decimals: 2
  }
]);

/** Газовые параметры М86 CNG / УАЗ М86 ГБО из кадра `22 00 0C`. */
export const VAZ_CAN_22000C_CNG_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'cngActiveFuelMode',
    title: 'Активное топливо (ГБО)',
    shortTitle: 'Топливо ГБО',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_FUEL_MODE_VALUE_MAP
  },
  {
    id: 'cngTankPressBar',
    title: 'Давление газа в баллоне (ГБО)',
    shortTitle: 'Баллон ГБО',
    cmd: '22000C',
    unit: 'бар',
    decimals: 1
  },
  {
    id: 'cngLowPressMbar',
    title: 'Давление газа в рампе (ГБО)',
    shortTitle: 'Рампа ГБО',
    cmd: '22000C',
    unit: 'мбар',
    decimals: 0
  },
  {
    id: 'cngGasTemp',
    title: 'Температура газа (ГБО)',
    shortTitle: 'Т газа ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'cngReducerTemp',
    title: 'Температура редуктора (ГБО)',
    shortTitle: 'Т ред. ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'cngGasLevelPct',
    title: 'Уровень газа (ГБО)',
    shortTitle: 'Уров. газа',
    cmd: '22000C',
    unit: '%',
    decimals: 1
  },
  {
    id: 'cngPetrolLevelPct',
    title: 'Уровень бензина (ГБО)',
    shortTitle: 'Уров. бенз.',
    cmd: '22000C',
    unit: '%',
    decimals: 1
  },
  {
    id: 'cngGasInjTimeMs',
    title: 'Время газового впрыска (ГБО)',
    shortTitle: 'Впрыск ГБО',
    cmd: '22000C',
    unit: 'мс',
    decimals: 2
  },
  {
    id: 'cngGasMassMg',
    title: 'Цикловая подача газа (ГБО)',
    shortTitle: 'Подача ГБО',
    cmd: '22000C',
    unit: 'мг',
    decimals: 1
  },
  {
    id: 'cngGasMixPct',
    title: 'Доля газа в смеси (ГБО)',
    shortTitle: 'Доля газа',
    cmd: '22000C',
    unit: '%',
    decimals: 0
  },
  {
    id: 'cngRelAirFillPct',
    title: 'Относ. наполнение воздухом (ГБО)',
    shortTitle: 'Наполн. ГБО',
    cmd: '22000C',
    unit: '%',
    decimals: 1
  },
  {
    id: 'cngFuelTypeReq',
    title: 'Запрос вида топлива (ГБО)',
    shortTitle: 'Запр. топл.',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_FUEL_MODE_VALUE_MAP
  },
  {
    id: 'cngReducerValveState',
    title: 'Клапан редуктора (ГБО)',
    shortTitle: 'Кл. редукт.',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'cngShutoffValveState',
    title: 'Запорный клапан баллона (ГБО)',
    shortTitle: 'Кл. баллона',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'cngGasAddAdapt',
    title: 'Аддитивная коррекция газа (ГБО)',
    shortTitle: 'Адд. ГБО',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasMultAdapt',
    title: 'Мультипликативная коррекция газа (ГБО)',
    shortTitle: 'Мульт. ГБО',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl1',
    title: 'Дисбаланс газа Ц1 (ГБО)',
    shortTitle: 'Дисб. ГБО 1',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl2',
    title: 'Дисбаланс газа Ц2 (ГБО)',
    shortTitle: 'Дисб. ГБО 2',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl3',
    title: 'Дисбаланс газа Ц3 (ГБО)',
    shortTitle: 'Дисб. ГБО 3',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl4',
    title: 'Дисбаланс газа Ц4 (ГБО)',
    shortTitle: 'Дисб. ГБО 4',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngVoltage',
    title: 'Напряжение бортсети (ГБО)',
    shortTitle: 'Бортсеть ГБО',
    cmd: '22000C',
    unit: 'В',
    decimals: 1
  },
  {
    id: 'cngRpm',
    title: 'Обороты двигателя (ГБО)',
    shortTitle: 'Обороты ГБО',
    cmd: '22000C',
    unit: 'об/мин',
    decimals: 0
  },
  {
    id: 'cngCoolantTemp',
    title: 'Температура ОЖ (ГБО)',
    shortTitle: 'ТОЖ ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'cngIntakeTemp',
    title: 'Температура впуска (ГБО)',
    shortTitle: 'Т вп. ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  }
]);

/** Дополнительные параметры Bosch ME17.9.7 / ME17.9.71 CAN из кадра `22 00 06`. */
export const VAZ_CAN_220006_ME17_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'me17Gear',
    title: 'Передача',
    shortTitle: 'Передача',
    cmd: '220006',
    unit: '',
    decimals: 0,
    valueMap: ME17_GEAR_VALUE_MAP
  },
  {
    id: 'me17BatteryChargePct',
    title: 'Заряд АКБ',
    shortTitle: 'Заряд АКБ',
    cmd: '220006',
    unit: '%',
    decimals: 1
  },
  {
    id: 'me17AltLoad',
    title: 'Нагрузка генератора',
    shortTitle: 'Нагр. ген.',
    cmd: '220006',
    unit: '',
    decimals: 2
  },
  {
    id: 'me17FuelRate06',
    title: 'Расход топлива (кадр 06)',
    shortTitle: 'Расход 06',
    cmd: '220006',
    unit: 'л/ч',
    decimals: 2
  },
  {
    id: 'me17AirTargetIdle',
    title: 'Желаемый воздух ХХ',
    shortTitle: 'Возд. ХХ',
    cmd: '220006',
    unit: 'кг/ч',
    decimals: 2
  },
  {
    id: 'me17Flags06',
    title: 'Флаги состояния (кадр 06)',
    shortTitle: 'Флаги 06',
    cmd: '220006',
    unit: '',
    decimals: 0
  }
]);

/** Дополнительные UDS DID ЭБУ М86 / М86 CNG (ISO 14229). */
export const M86_EXTRA_DIDS: readonly string[] = Object.freeze([
  '2035',
  '2039',
  '203A',
  '203B',
  '203C',
  '203E',
  '2041',
  '2042',
  '2043',
  '2093',
  '222A',
  '222F',
  '2A00',
  '2A01'
]);

export interface VazCanUdsOptions {
  id?: string;
  name?: string;
  ecuFamily?: string;
  firmwareId?: string;
  hardwareId?: string;
  detectedMatch?: EcuDetectedMeta | null;
  customPids?: CustomPidDef[];
  udsEcus?: UdsEcuTarget[];
  ioControlPrefix?: VazCanIoControlPrefix;
}

export interface VazCanSetpointOptions {
  keepBusConfig?: boolean;
  isCancelled?: () => boolean;
  skipSafetyRead?: boolean;
}

export interface VazCanActuatorRunOptions {
  skipSafetyRead?: boolean;
  allowIdleCylinderBalance?: boolean;
  durationMs?: number;
  onSample?: (sample: TelemetryData) => boolean | undefined;
}

export interface VazCanParse220001Options {
  familyId?: string;
  isMap?: boolean;
}

interface ExplicitRejectError extends Error {
  isExplicitReject?: boolean;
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
function _s8(v: number): number {
  return v > 127 ? v - 256 : v;
}
function _u16be(hi: number, lo: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}
function _s16be(hi: number, lo: number): number {
  const v = _u16be(hi, lo);
  return v > 32767 ? v - 65536 : v;
}

function _decodeAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start >= bytes.length) return '';
  const end = Math.min(bytes.length, start + len);
  let out = '';
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    if (c >= 0x20 && c <= 0x7e) {
      out += String.fromCharCode(c);
    }
  }
  return out.trim();
}

function _formatDtc2Bytes(b1: number, b2: number): string {
  const letters = ['P', 'C', 'B', 'U'];
  const prefix = letters[(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = b1 & 0x0f;
  const d3 = (b2 >> 4) & 0x0f;
  const d4 = b2 & 0x0f;
  return `${prefix}${d1}${d2.toString(16).toUpperCase()}${d3.toString(16).toUpperCase()}${d4.toString(16).toUpperCase()}`;
}

function _bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

function _extractUdsPayload(
  rawOrBytes: string | Uint8Array | null | undefined,
  expectedReqSidHex: string,
  expectedRespSid: number,
  expectedDidHi?: number,
  expectedDidLo?: number,
  onWarn?: ((msg: string) => void) | null
): Uint8Array | null {
  if (!rawOrBytes) return null;
  if (rawOrBytes instanceof Uint8Array) {
    if (rawOrBytes.length < 1 || rawOrBytes[0] !== expectedRespSid) return null;
    if (expectedDidHi !== undefined && (rawOrBytes.length < 2 || rawOrBytes[1] !== expectedDidHi)) {
      return null;
    }
    if (expectedDidLo !== undefined && (rawOrBytes.length < 3 || rawOrBytes[2] !== expectedDidLo)) {
      return null;
    }
    return rawOrBytes;
  }
  if (IsoTpParser.isNegativeOrEmpty(rawOrBytes)) return null;
  const parsed = IsoTpParser.parse(rawOrBytes, 'CAN_11BIT', expectedReqSidHex, onWarn);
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
    if (!bytes || bytes.length < 1) continue;
    if (bytes[0] !== expectedRespSid) continue;
    if (expectedDidHi !== undefined && (bytes.length < 2 || bytes[1] !== expectedDidHi)) continue;
    if (expectedDidLo !== undefined && (bytes.length < 3 || bytes[2] !== expectedDidLo)) continue;
    return bytes;
  }
  return null;
}

function _extractNegativeResponse(
  rawResp: string | null | undefined,
  expectedReqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', expectedReqSidHex);
  for (const bytes of parsed.values()) {
    if (bytes.length >= 3 && bytes[0] === 0x7f) {
      return {
        sid: bytes[1],
        nrc: bytes[2],
        rawHex: _bytesToHex(bytes.subarray(0, 3))
      };
    }
  }
  const clean = String(rawResp)
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  const m = clean.match(new RegExp(`7F(${expectedReqSidHex.toUpperCase()})([0-9A-F]{2})`));
  if (m) {
    return {
      sid: Number.parseInt(m[1], 16),
      nrc: Number.parseInt(m[2], 16),
      rawHex: `7F${m[1]}${m[2]}`
    };
  }
  return null;
}

function _hasResponsePending78(rawResp: string | null | undefined, reqSidHex: string): boolean {
  const clean = String(rawResp || '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  return clean.includes(`7F${reqSidHex.toUpperCase()}78`);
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

/**
 * Карты ИМ CAN-блоков ВАЗ (М74 CAN, М75 CAN, М86, Bosch ME17.9.7 CAN).
 */
const M74_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  inj1_test: { id: '01', duration: 2500, name: 'Форсунка цилиндра 1' },
  inj2_test: { id: '02', duration: 2500, name: 'Форсунка цилиндра 2' },
  inj3_test: { id: '03', duration: 2500, name: 'Форсунка цилиндра 3' },
  inj4_test: { id: '04', duration: 2500, name: 'Форсунка цилиндра 4' },
  coil1_test: { id: '05', duration: 2500, name: 'Катушка зажигания 1' },
  coil2_test: { id: '06', duration: 2500, name: 'Катушка зажигания 2' },
  coil3_test: { id: '07', duration: 2500, name: 'Катушка зажигания 3' },
  coil4_test: { id: '08', duration: 2500, name: 'Катушка зажигания 4' },
  pump_on: { id: '09', duration: 3000, name: 'Реле бензонасоса' },
  fan1_on: { id: '0A', duration: 4000, name: 'Вентилятор охлаждения 1' },
  ac_on: { id: '0B', duration: 3500, name: 'Муфта кондиционера' },
  mil_test: { id: '0C', duration: 3500, name: 'Лампа Check Engine (MIL)' },
  fan2_on: { id: '0D', duration: 4000, name: 'Вентилятор охлаждения 2' },
  starter_on: { id: '0E', duration: 2500, name: 'Реле блокировки стартера' }
});

/** Итэлма М74.8 / М74.9 CAN: префикс `2F A8`, доп. ИМ `0F` и `10`. */
const M7489_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  ...M74_ACTUATOR_MAP,
  intake_valve_on: { id: '0F', duration: 3000, name: 'Клапан впускного коллектора' },
  lever_lock_on: { id: '10', duration: 2500, name: 'Соленоид блокировки рычага КПП' }
});

/** Bosch ME17.9.7 / ME17.9.71 CAN: порядок цилиндров 1-3-4-2, без стартера `0E`, + адаптация дросселя `50`. */
const ME1797_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  inj1_test: { id: '01', duration: 2500, name: 'Форсунка цилиндра 1' },
  inj3_test: { id: '02', duration: 2500, name: 'Форсунка цилиндра 3' },
  inj4_test: { id: '03', duration: 2500, name: 'Форсунка цилиндра 4' },
  inj2_test: { id: '04', duration: 2500, name: 'Форсунка цилиндра 2' },
  coil1_test: { id: '05', duration: 2500, name: 'Катушка зажигания 1' },
  coil3_test: { id: '06', duration: 2500, name: 'Катушка зажигания 3' },
  coil4_test: { id: '07', duration: 2500, name: 'Катушка зажигания 4' },
  coil2_test: { id: '08', duration: 2500, name: 'Катушка зажигания 2' },
  pump_on: { id: '09', duration: 3000, name: 'Реле бензонасоса' },
  fan1_on: { id: '0A', duration: 4000, name: 'Вентилятор охлаждения 1' },
  ac_on: { id: '0B', duration: 3500, name: 'Муфта кондиционера' },
  mil_test: { id: '0C', duration: 3500, name: 'Лампа Check Engine (MIL)' },
  fan2_on: { id: '0D', duration: 4000, name: 'Вентилятор охлаждения 2' },
  adapt_throttle: { id: '50', duration: 4000, name: 'Адаптация дроссельной заслонки' }
});

/** УАЗ Bosch ME17.9.71 CAN: все ИМ ME17.9.7 + блокировка заднего дифференциала `60`. */
const UAZ_ME1797_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  ...ME1797_ACTUATOR_MAP,
  diff_lock_on: { id: '60', duration: 4000, name: 'Блокировка дифференциала' }
});

const ALLOWED_ON_RUNNING_ACTUATORS = new Set<string>(['fan1_on', 'fan2_on', 'mil_test']);

/**
 * Чистые парсеры CAN UDS кадров ВАЗ (`62 00 01`, `62 00 02`, `62 00 03`, `62 00 05`, `62 00 07`, `59 02`).
 */
export const VazCanFrameParsers = {
  /**
   * Определяет наличие данных ДАД (MAP) в кадре `62 00 01` (М74 CAN MAP / М86).
   * Формат UDS `62 00 01` (М74 CAN MAP / М86): `p[62..63] / 16.0` кПа (абсолютное давление).
   */
  detectMapFrom220001(rawOrBytes: string | Uint8Array): boolean {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x01);
    if (!raw || raw.length < 65) return false;
    const p = raw.subarray(1);
    const mapKpa = _u16be(p[62], p[63]) / 16;
    return mapKpa >= 10 && mapKpa <= 260;
  },

  /**
   * Разбирает основной кадр `22 00 01` -> `62 00 01 ...` (М74 CAN / М74 CAN MAP / М75 / М86 / ME17.9.7 CAN).
   */
  parseFrame220001(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null,
    opts?: VazCanParse220001Options | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x01);
    if (!raw || raw.length < 36) return null;

    // p[0] = 0x00, p[1] = 0x01, p[2..] = данные кадра UDS 62 00 01 (после сервисного байта 0x62)
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    const isMe1797Compact =
      (opts?.familyId === 'vaz_me1797' || opts?.familyId === 'uaz_me1797') &&
      p.length > 5 &&
      p[4] !== 0x00;

    if (isMe1797Compact) {
      // Bosch ME17.9.7 CAN (компактный кадр): 1-байтная температура p[4], сдвиг -1 по сравнению с М74 CAN
      d.dtcCount = p[2] || 0;
      d.voltage = _round2(p[3] / 10);
      d.temp = _round1(p[4] * 0.75 - 48);
      d.rpm = Math.round(_u16be(p[5], p[6]) * 0.25);
      d.speed = Math.round(p[7] * 1.25);
      d.spark = _round1(_s8(p[8]) * 0.75);
      d.injTime = _round2(_u16be(p[9], p[10]) * 0.00634);
      d.throttle = _round1((_u16be(p[11], p[12]) * 100) / 4096);
      d.customSensors.pedalPos = _round1((_u16be(p[13], p[14]) * 100) / 65536);
      d.frlLoad = _round2((_u16be(p[15], p[16]) * 75) / 3200);
      d.cycleAir = _round1(_u16be(p[17], p[18]) / 10);
      d.lambdaCorr = _round3(p[19] / 256 + 0.5);
      d.stft = _round1((d.lambdaCorr - 1) * 100);
      d.o2Volt = _round3((_u16be(p[20], p[21]) * 5) / 1000);
      d.o2Period = _round2(p[22] / 100);
      d.o2Volt2 = _round3((_u16be(p[23], p[24]) * 5) / 1000);
      d.multAdapt = _round3(_u16be(p[25], p[26]) / 32768);
      d.ltft = _round1((d.multAdapt - 1) * 100);
      d.altitudeFactor = _round3(p[27] / 64);
      d.addAdapt = _round3((_s16be(p[28], p[29]) * 4) / 10000);
      d.targetLambda = _round3(_u16be(p[30], p[31]) / 32768);
      if (p.length > 35) d.fuelRate = _round2(_u16be(p[34], p[35]) * 0.00216);
      if (p.length > 36) d.intakeTemp = _round1(p[36] * 0.75 - 48);
      if (p.length > 38) d.airTargetIdle = _round2(_u16be(p[37], p[38]) / 640);
      if (p.length > 41) d.idleTarget = p[41] * 10;
      if (p.length > 43) d.idleAdapt = _round2((_s16be(p[42], p[43]) * 100) / 32768);
      if (p.length > 45) d.maf = _round1(_u16be(p[44], p[45]) / 10);
      if (p.length > 47) d.idleTorqueI = _round2((_s16be(p[46], p[47]) * 100) / 32768);
      if (p.length > 49) d.idleTorquePD = _round2((_s16be(p[48], p[49]) * 100) / 32768);
      if (p.length > 50) d.tempAtStart = _round1(p[50] * 0.75 - 48);
    } else {
      // Унифицированная карта UDS `62 00 01` для М74 CAN / М74 CAN MAP / М75 CAN / М86 / B17
      d.dtcCount = p[2] || 0;
      d.voltage = _round2(p[3] / 10);
      d.temp = _round1(_u16be(p[4], p[5]) * 0.75 - 48);
      d.rpm = Math.round(_u16be(p[6], p[7]) * 0.25);
      d.speed = Math.round(p[8] * 1.25);
      d.spark = _round1(_s8(p[9]) * 0.75);
      d.injTime = _round2(_u16be(p[10], p[11]) * 0.00634);
      d.throttle = _round1((_u16be(p[12], p[13]) * 100) / 4096);
      d.customSensors.pedalPos = _round1((_u16be(p[14], p[15]) * 100) / 65536);
      d.frlLoad = _round2((_u16be(p[16], p[17]) * 75) / 3200);
      d.cycleAir = _round1(_u16be(p[18], p[19]) / 10);
      d.lambdaCorr = _round3(p[20] / 256 + 0.5);
      d.stft = _round1((d.lambdaCorr - 1) * 100);
      d.o2Volt = _round3(p[21] / 200);
      d.o2Period = _round2(p[22] / 100);
      d.o2Volt2 = _round3(p[23] / 200);
      d.multAdapt = _round3(_u16be(p[24], p[25]) / 32768);
      d.ltft = _round1((d.multAdapt - 1) * 100);
      d.altitudeFactor = _round3(p[26] / 64);
      d.addAdapt = _round3((_s16be(p[27], p[28]) * 4) / 10000);
      d.targetLambda = _round3(_u16be(p[29], p[30]) / 32768);
      d.unbalanceRpm = _round3(_s8(p[31]) / 4096);
      d.knockVolt = _round3(p[32] / 256);
      d.fuelRate = _round2(_u16be(p[33], p[34]) * 0.00215);
      if (p.length > 35) d.intakeTemp = _round1(p[35] * 0.75 - 48);
      if (p.length > 37) d.purgeRate = _round1((_u16be(p[36], p[37]) * 100) / 65536);
      if (p.length > 39) d.calcLoad = _round1((_u16be(p[38], p[39]) * 100) / 16384);
      if (p.length > 40) d.sparkRetard = _round1(_s8(p[40]) * 0.75);
      if (p.length > 41) d.idleTarget = p[41] * 10;
      if (p.length > 43) d.idleAdapt = _round2((_s16be(p[42], p[43]) * 100) / 32768);
      if (p.length > 45) d.maf = _round1(_u16be(p[44], p[45]) / 10);
      if (p.length > 47) d.idleTorqueI = _round2((_s16be(p[46], p[47]) * 100) / 32768);
      if (p.length > 49) d.idleTorquePD = _round2((_s16be(p[48], p[49]) * 100) / 32768);
      if (p.length > 50) d.tempAtStart = _round1(p[50] * 0.75 - 48);
    }

    // Флаги готовности и состояния ЭБУ (общие смещения p[51..60])
    if (p.length > 51 && d.readiness) {
      const rd = p[51];
      d.readiness.cat = (rd & 0x01) !== 0;
      d.readiness.purge = (rd & 0x04) !== 0;
      d.readiness.o2 = (rd & 0x20) !== 0;
      d.readiness.o2Heater = (rd & 0x40) !== 0;
    }
    if (p.length > 54 && d.flags) {
      const f1 = p[54];
      const f2 = p.length > 55 ? p[55] : 0;
      d.flags.idle = (f1 & 0x01) !== 0;
      d.flags.fullLoad = (f1 & 0x02) !== 0;
      d.flags.acRequest = (f1 & 0x04) !== 0;
      d.flags.acAllowed = (f1 & 0x08) !== 0;
      d.flags.fuelPump = (f1 & 0x10) !== 0;
      d.flags.fan1 = (f1 & 0x20) !== 0;
      d.flags.fan2 = (f1 & 0x40) !== 0;
      d.flags.mil = (f1 & 0x80) !== 0;
      d.flags.knock = (f2 & 0x01) !== 0;
      d.flags.chassis = (f2 & 0x02) !== 0;
      d.flags.startChar = (f2 & 0x04) !== 0;
      d.flags.lambda = (f2 & 0x08) !== 0;
      d.flags.fuelCut = (f2 & 0x10) !== 0;
      d.flags.o2Ready = (f2 & 0x20) !== 0;
      d.flags.baseAdapt = (f2 & 0x40) !== 0;
      d.flags.purgeActive = (f2 & 0x80) !== 0;
      if (p.length > 60) {
        const f60 = p[60];
        d.flags.misfirePaused = (f60 & 0x01) !== 0;
        d.flags.roughRoadFlag = (f60 & 0x02) !== 0;
        d.flags.o2_2_loop = (f60 & 0x04) !== 0;
        d.flags.o2_2_ready = (f60 & 0x08) !== 0;
      }
    }
    if (p.length > 57) {
      const w56 = _u16be(p[56], p[57]);
      d.timeSinceReset = w56 * 6;
      d.timeSinceResetHours = _round1(w56 / 10);
    }
    if (p.length > 59) {
      d.ecuChecksum = _u16be(p[58], p[59]);
    }

    // ДАД (М74 CAN MAP / М86): p[62..63] — абсолютное давление (кПа), p[64..65] — барометрическое (кПа)
    if (p.length > 63) {
      const mapVal = _round1(_u16be(p[62], p[63]) / 16);
      if (opts?.isMap || (mapVal >= 10 && mapVal <= 260)) {
        d.mapKpa = mapVal;
      }
    }
    if (p.length > 65) {
      const baroVal = _round1(_u16be(p[64], p[65]) / 16);
      if (baroVal >= 50 && baroVal <= 120) {
        d.baroKpa = baroVal;
      }
    }
    if (d.mapKpa > 0) {
      d.boostKpa = _round1(d.mapKpa - (d.baroKpa > 0 ? d.baroKpa : 101.3));
    }

    // Расчётные показатели (мощность, момент, загрузка форсунок, мгновенный расход)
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
    d.fuelInst100 =
      d.speed >= 3 && d.fuelRate > 0 ? _round1(Math.min(99.9, (d.fuelRate / d.speed) * 100)) : 0;

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр пропусков воспламенения `22 00 02` -> `62 00 02 ...` (UDS CAN: М74 / М75 / М86).
   */
  parseFrame220002(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x02);
    if (!raw || raw.length < 44) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    // Неравномерность вращения по цилиндрам 1..4 (рад/с²)
    if (p.length > 31) {
      d.customSensors.roughCyl1 = _round3(_u16be(p[18], p[19]) * 8.583069e-5 - 2.8125);
      d.customSensors.roughCyl2 = _round3(_u16be(p[22], p[23]) * 8.583069e-5 - 2.8125);
      d.customSensors.roughCyl3 = _round3(_u16be(p[26], p[27]) * 8.583069e-5 - 2.8125);
      d.customSensors.roughCyl4 = _round3(_u16be(p[30], p[31]) * 8.583069e-5 - 2.8125);
    }

    // Счётчики пропусков воспламенения (u16BE: cyl1..cyl4, total)
    const cyl1 = _u16be(p[34], p[35]);
    const cyl2 = _u16be(p[36], p[37]);
    const cyl3 = _u16be(p[38], p[39]);
    const cyl4 = _u16be(p[40], p[41]);
    const total = _u16be(p[42], p[43]);
    d.misfires.cyl1 = cyl1;
    d.misfires.cyl2 = cyl2;
    d.misfires.cyl3 = cyl3;
    d.misfires.cyl4 = cyl4;
    d.misfires.cylSum = cyl1 + cyl2 + cyl3 + cyl4;
    d.misfires.total = total;

    // Счётчики пропусков за текущую поездку (u16BE: cyl1..cyl4)
    if (p.length > 53) {
      const t1 = _u16be(p[46], p[47]);
      const t2 = _u16be(p[48], p[49]);
      const t3 = _u16be(p[50], p[51]);
      const t4 = _u16be(p[52], p[53]);
      d.misfires.cycle = t1 + t2 + t3 + t4;
    }

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр АЦП CAN-блоков `22 00 03` -> `62 00 03 ...` (UDS CAN: М74 / М75 / М86).
   */
  parseFrame220003(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null,
    opts?: { isMap?: boolean; familyId?: string } | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x03);
    if (!raw || raw.length < 16) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    d.adc.volt = _round2(p[2] / 10.616);
    d.adc.temp = _round3((p[3] * 5) / 256);
    d.adc.airTemp = _round3((p[4] * 5) / 256);

    // Канал ДМРВ / ДАД (p[5..6]): для MAP/М86 — 10-бит АЦП (5/1023 В); для частотного ДМРВ — если > 1023, делим на 10 (или В)
    const rawAirAdc = _u16be(p[5], p[6]);
    const useVoltsScale =
      Boolean(opts?.isMap) ||
      opts?.familyId === 'vaz_m74_can_map' ||
      opts?.familyId === 'vaz_m86' ||
      opts?.familyId === 'vaz_m86_cng' ||
      opts?.familyId === 'uaz_m86' ||
      rawAirAdc <= 1023;
    d.adc.maf = useVoltsScale ? _round3((rawAirAdc * 5) / 1023) : _round3(rawAirAdc / 10);

    // ДК1 и ДК2 (10-бит, 1.25/1024 В)
    d.adc.o2 = _round3((_u16be(p[7], p[8]) * 1.25) / 1024);
    d.adc.o2_2 = _round3((_u16be(p[9], p[10]) * 1.25) / 1024);

    // Каналы электронного дросселя E-Gas (ДПДЗ-1 / ДПДЗ-2, u16be / 310.3 В)
    const tps1V = _round3(_u16be(p[11], p[12]) / 310.3);
    const tps2V = _round3(_u16be(p[13], p[14]) / 310.3);
    d.adc.tps = tps1V;
    d.customSensors.adcTps1 = tps1V;
    d.customSensors.adcTps2 = tps2V;

    // Каналы педали газа / цепи нагревателей и ДНД
    if (p.length > 15) d.customSensors.adcPedal1 = _round3(p[15] * 0.025);
    d.adc.o2Resist1 = p.length > 17 ? _u16be(p[16], p[17]) * 2 : null;
    if (p.length > 18) d.customSensors.adcPedal2 = _round3(p[18] * 0.025);
    d.adc.o2Resist2 = p.length > 20 ? _u16be(p[19], p[20]) * 2 : null;
    d.adc.roughRoad = p.length > 22 ? _round3(_u16be(p[21], p[22]) / 13107) : null;
    d.adc.roughRoadG = d.adc.roughRoad !== null ? _round2((d.adc.roughRoad - 2.5) / 0.3) : null;
    d.adc.valvePurge = p.length > 23 ? _round3(p[23] * 0.0942) : null;

    // Расширенные каналы АЦП CAN-блоков (M74 / M74.8 / M74.9 / M86 / ME17.9.7, до 24 каналов)
    if (p.length > 24) {
      d.customSensors.adcIgnDiag = p[24];
    }
    if (p.length > 25) {
      const sw = p[25];
      d.customSensors.adcBrakeSwitch1 = (sw & 0x01) !== 0 ? 1 : 0;
      d.customSensors.adcBrakeSwitch2 = (sw & 0x02) !== 0 ? 1 : 0;
      d.customSensors.adcClutchSwitch = (sw & 0x04) !== 0 ? 1 : 0;
      d.customSensors.adcAcSwitch = (sw & 0x08) !== 0 ? 1 : 0;
      d.customSensors.adcDiagFlag4 = (sw & 0x10) !== 0 ? 1 : 0;
      d.customSensors.adcDiagFlag5 = (sw & 0x20) !== 0 ? 1 : 0;
    }
    if (p.length > 26) {
      d.customSensors.adcAcPressureV = _round3((p[26] * 5) / 256);
    }
    if (p.length > 27) {
      d.customSensors.adcAcPressureBar = _round2(p[27] / 10);
    }
    if (p.length > 28) {
      d.customSensors.adcExtraTemp = p[28] - 40;
    }
    if (p.length > 29) {
      d.customSensors.adcExtraRpm = p[29] * 40;
    }
    if (p.length > 30) {
      d.customSensors.adcHumidityV = _round3((p[30] * 5) / 256);
    }

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр регистратора ЭБУ `22 00 05` -> `62 00 05 ...` (UDS CAN: М74 / М75 / М86).
   * Счётчики регистратора передаются в Little-Endian (u16LE / u32LE), формат идентичен K-Line `61 05`.
   */
  parseFrame220005(rawOrBytes: string | Uint8Array): Recorder2105Data | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x05);
    if (!raw || raw.length < 48) return null;
    const p = raw.subarray(1);
    return parseRecorder2105Bytes(p, p.length);
  },

  /**
   * Разбирает кадр детонации `22 00 07` -> `62 00 07 ...` (UDS CAN: М74 / М74.8 / М74.9 / М75 / М86 / ME17.9.7):
   *  - нормализованные уровни / фоновый шум ДД по цилиндрам 1..4 `p[18..25]` (u16be / 13107 В)
   *  - поцилиндровые отскоки УОЗ при детонации `p[26..29]` (u8 * 0.75 °ПКВ)
   *  - базовый и максимальный отскок УОЗ `p[30..31]` (u8 * 0.75 °ПКВ)
   */
  parseFrame220007(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x07);
    if (!raw || raw.length < 27) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    const k1 = _round3(_u16be(p[18], p[19]) / 13107);
    const k2 = _round3(_u16be(p[20], p[21]) / 13107);
    const k3 = _round3(_u16be(p[22], p[23]) / 13107);
    const k4 = _round3(_u16be(p[24], p[25]) / 13107);
    const knockAvg = _round3((k1 + k2 + k3 + k4) / 4);

    // Обратная совместимость + явные ключи фонового шума / АЦП детонации по цилиндрам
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

    if (p.length > 29) {
      const r1 = _round2(p[26] * 0.75);
      const r2 = _round2(p[27] * 0.75);
      const r3 = _round2(p[28] * 0.75);
      const r4 = _round2(p[29] * 0.75);
      d.customSensors.sparkRetardCyl1 = r1;
      d.customSensors.sparkRetardCyl2 = r2;
      d.customSensors.sparkRetardCyl3 = r3;
      d.customSensors.sparkRetardCyl4 = r4;
      const maxRetard = Math.max(r1, r2, r3, r4);
      if (maxRetard > 0 && d.sparkRetard === 0) {
        d.sparkRetard = _round1(maxRetard);
      }
    }
    if (p.length > 30) {
      d.customSensors.knockRetardBase = _round2(p[30] * 0.75);
    }
    if (p.length > 31) {
      d.customSensors.knockRetardMax = _round2(p[31] * 0.75);
    }

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр `22 00 0B` -> `62 00 0B ...`:
   *  - М86 / М86 CNG: 9 коэффициентов осцилляции (`p[2..19] / 65535`) и индекс износа катализатора (`p[20..21] / 100`);
   *  - Bosch ME17.9.7 / ME17.9.71 CAN: флаги `p[2..3]`, счётчик `p[4]` и параметр `p[5..6] * 7.629e-4 - 25`.
   */
  parseFrame22000B(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null,
    opts?: { familyId?: string } | null
  ): CatalystWearInfo | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x0b);
    if (!raw || raw.length < 6) return null;
    const p = raw.subarray(1);
    const d = target || null;
    if (d && !d.customSensors) d.customSensors = {};

    const isMe17 =
      (opts?.familyId === 'vaz_me1797' || opts?.familyId === 'uaz_me1797') && p.length < 22;

    if (isMe17) {
      const me17StatusFlags = p[2];
      const me17Counter = p.length > 4 ? p[4] : null;
      const me17CatDelta = p.length > 6 ? _round3(_u16be(p[5], p[6]) * 7.629e-4 - 25) : null;
      if (d?.customSensors) {
        d.customSensors.me17StatusFlags = me17StatusFlags;
        if (me17Counter !== null) d.customSensors.me17CatCounter = me17Counter;
        if (me17CatDelta !== null) d.customSensors.me17CatDelta = me17CatDelta;
      }
      return { me17StatusFlags, me17Counter, me17CatDelta };
    }

    const oscRatios: number[] = [];
    for (let i = 0; i < 9; i++) {
      const off = 2 + i * 2;
      if (off + 1 >= p.length) break;
      const val = _round3(_u16be(p[off], p[off + 1]) / 65535);
      oscRatios.push(val);
      if (d?.customSensors) {
        d.customSensors[`catOscRatio${i + 1}`] = val;
      }
    }
    const wearIndex = p.length > 21 ? _round2(_u16be(p[20], p[21]) / 100) : null;
    if (d?.customSensors && wearIndex !== null) {
      d.customSensors.catWearIndex = wearIndex;
    }
    return { oscRatios, wearIndex };
  },

  /**
   * Разбирает кадр АЦП газовой системы М86 CNG / УАЗ М86 `22 00 04` -> `62 00 04 ...`.
   */
  parseFrame220004Cng(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x04);
    if (!raw || raw.length < 10) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    d.customSensors.cngAdcGasTemp = _round3((p[2] * 5) / 256);
    d.customSensors.cngAdcLowPress = _round3((p[3] * 5) / 256);
    d.customSensors.cngAdcFuelType = _round3((p[4] * 5) / 256);
    d.customSensors.cngAdcPetrolLevel = _round3((p[5] * 5) / 256);
    d.customSensors.cngAdcGasLevel = _round3((p[6] * 5) / 256);
    d.customSensors.cngAdcHighPress = _round3((p[7] * 5) / 256);
    d.customSensors.cngAdcReducerTemp = _round3((p[8] * 5) / 256);
    if (p.length > 9) {
      d.customSensors.cngAdcRefuelSwitch = _round3((p[9] * 5) / 256);
    }
    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр параметров М86 CNG / УАЗ М86 ГБО `22 00 0C` -> `62 00 0C ...`:
   * высокое/низкое давление газа, температуры газа и редуктора, время газовпрыска,
   * состав смеси, клапаны, а также коррекции и поцилиндровый дисбаланс на газе (при расширенном кадре).
   */
  parseFrame22000CCng(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x0c);
    if (!raw || raw.length < 27) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    d.customSensors.cngVoltage = _round1(p[2] / 10);
    d.customSensors.cngRpm = Math.round(_u16be(p[3], p[4]) * 0.25);
    d.customSensors.cngCoolantTemp = _round1(_u16be(p[5], p[6]) * 0.75 - 48);
    d.customSensors.cngGasTemp = _round1(p[7] * 0.75 - 48);
    d.customSensors.cngLowPressMbar = Math.round(_u16be(p[8], p[9]) * 0.25);
    d.customSensors.cngIntakeTemp = _round1(p[10] * 0.75 - 48);
    d.customSensors.cngTankPressBar = _round1(_u16be(p[11], p[12]) / 256);
    d.customSensors.cngGasLevelPct = _round1(p[13] * 0.5);
    d.customSensors.cngPetrolLevelPct = _round1(p[14] * 0.5);
    d.customSensors.cngFuelTypeReq = p[15];
    d.customSensors.cngGasMassMg = _round1(_u16be(p[16], p[17]) / 128);
    d.customSensors.cngGasInjTimeMs = _round2(_u16be(p[18], p[19]) * 0.0064);
    d.customSensors.cngRelAirFillPct = _round1((_u16be(p[20], p[21]) * 0.75) / 32);
    d.customSensors.cngGasMixPct = Math.floor(p[22] / 2);
    d.customSensors.cngReducerValveState = p[23];
    d.customSensors.cngShutoffValveState = p[24];
    d.customSensors.cngReducerTemp = _round1(p[25] * 0.75 - 48);
    d.customSensors.cngActiveFuelMode =
      d.customSensors.cngGasMixPct > 0 || d.customSensors.cngFuelTypeReq > 0 ? 1 : 0;

    // Расширенный хвост 62 00 0C: газовые коррекции топливоподачи и дисбаланс цилиндров на газе
    if (p.length > 27) {
      d.customSensors.cngGasAddAdapt = _round3((_s16be(p[26], p[27]) * 4) / 10000);
    }
    if (p.length > 29) {
      d.customSensors.cngGasMultAdapt = _round3(_u16be(p[28], p[29]) / 32768);
    }
    if (p.length > 37) {
      d.customSensors.cngGasImbalanceCyl1 = _round3(_s16be(p[30], p[31]) / 32768);
      d.customSensors.cngGasImbalanceCyl2 = _round3(_s16be(p[32], p[33]) / 32768);
      d.customSensors.cngGasImbalanceCyl3 = _round3(_s16be(p[34], p[35]) / 32768);
      d.customSensors.cngGasImbalanceCyl4 = _round3(_s16be(p[36], p[37]) / 32768);
    }

    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает доп. кадр Bosch ME17.9.7 / ME17.9.71 CAN `22 00 06` -> `62 00 06 ...`.
   */
  parseFrame220006Me17(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x06);
    if (!raw || raw.length < 12) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    d.customSensors.me17Flags06 = p[2];
    d.customSensors.me17FuelRate06 = _round2(_u16be(p[3], p[4]) * 0.00214577);
    d.customSensors.me17Gear = p[5];
    d.customSensors.me17BatteryChargePct = _round1(p[6] / 2.55);
    d.customSensors.me17AirTargetIdle = _round2(_u16be(p[7], p[8]) / 640);
    d.customSensors.me17AltLoad = _round2((_u16be(p[9], p[10]) * 10) / 8192);
    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает кадр Bosch ME17.9.7 / ME17.9.71 CAN `22 00 04` -> `62 00 04 ...`.
   */
  parseFrame220004Me17(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x04);
    if (!raw || raw.length < 12) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    if (p.length > 8) d.customSensors.me17Frame04Flag = p[8];
    if (p.length > 10) d.customSensors.me17Counter1 = _u16be(p[9], p[10]);
    if (p.length > 12) d.customSensors.me17Counter2 = _u16be(p[11], p[12]);
    if (p.length > 14) d.customSensors.me17Counter3 = _u16be(p[13], p[14]);
    if (p.length > 16) d.customSensors.me17Counter4 = _u16be(p[15], p[16]);
    if (p.length > 33) d.customSensors.me17Frame04Tail = p[33];
    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает вспомогательный кадр М86 `22 20 0D` -> `62 20 0D ...`.
   */
  parseFrame22200D(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): TelemetryData | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x20, 0x0d);
    if (!raw || raw.length < 4) return null;
    const p = raw.subarray(1);
    const d = target || BaseProtocol.createEmptyData();
    if (!d.customSensors) d.customSensors = {};

    const rawVal = p.length > 3 ? _u16be(p[2], p[3]) : p[2];
    d.customSensors.m86Aux200D = rawVal;
    d.customSensors.adcAux200D = _round2(rawVal / 100);
    d.timestamp = Date.now();
    return d;
  },

  /**
   * Разбирает один из опциональных доп. DID ЭБУ М86 (`2035..2A01`).
   * При передаче `target` также сохраняет числовое представление в `target.customSensors`.
   */
  parseM86ExtraDid(
    rawOrBytes: string | Uint8Array,
    target?: TelemetryData | null
  ): {
    did: string;
    label: string;
    value: string | number | boolean;
    sensorKey: string;
    numericValue: number;
  } | null {
    const raw = _extractUdsPayload(rawOrBytes, '22', 0x62);
    if (!raw || raw.length < 4) return null;
    const p = raw.subarray(1);
    const didNum = _u16be(p[0], p[1]);
    const did = didNum.toString(16).toUpperCase().padStart(4, '0');
    const sensorKey = `m86Did${did}`;

    let parsed: { label: string; value: string | number | boolean; numericValue: number } | null =
      null;
    switch (didNum) {
      case 0x2035:
        parsed = { label: 'DID 2035 (статус/режим)', value: p[2], numericValue: p[2] };
        break;
      case 0x2039:
        if (p.length > 3) {
          const v = _round3(_u16be(p[2], p[3]) / 1000);
          parsed = { label: 'DID 2039 (напряжение/канал, В)', value: v, numericValue: v };
        }
        break;
      case 0x203a: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 203A (флаг 1)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x203b: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 203B (флаг 2)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x203c: {
        const flag = (p[2] & 1) !== 0;
        parsed = {
          label: 'DID 203C (концевик/состояние)',
          value: flag,
          numericValue: flag ? 1 : 0
        };
        break;
      }
      case 0x203e: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 203E (флаг 3)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x2041: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 2041 (флаг 4)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x2042: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 2042 (флаг 5)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x2043: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 2043 (флаг 6)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x2093: {
        const mode = p[2] & 3;
        const map = ['NO', '-', 'OK', 'OK/NO'];
        parsed = { label: 'DID 2093 (статус обучения)', value: map[mode], numericValue: mode };
        break;
      }
      case 0x222a:
        if (p.length > 3) {
          const v = _round1(_u16be(p[2], p[3]) / 10);
          parsed = { label: 'DID 222A (параметр, ×0.1)', value: v, numericValue: v };
        }
        break;
      case 0x222f: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 222F (флаг 7)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x2a00: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 2A00 (флаг 8)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      case 0x2a01: {
        const flag = (p[2] & 1) !== 0;
        parsed = { label: 'DID 2A01 (флаг 9)', value: flag, numericValue: flag ? 1 : 0 };
        break;
      }
      default:
        return null;
    }

    if (!parsed) return null;
    if (target) {
      if (!target.customSensors) target.customSensors = {};
      target.customSensors[sensorKey] = parsed.numericValue;
    }
    return { did, sensorKey, ...parsed };
  },

  /**
   * Разбирает UDS DTC-ответ `19 02 FF` -> `59 02 <availMask> [B1 B2 FTB STATUS]...`
   * с декодированием 1-байтного FTB-симптома ISO 14229-1 (`ftb-symptoms.ts`).
   */
  parseUdsDtcs5902(
    rawOrBytes: string | Uint8Array,
    ecuLabel = 'ВАЗ CAN ЭБУ',
    brand: 'vaz' | 'gaz' | 'uaz' | 'zaz' = 'vaz'
  ): DtcCode[] {
    const bytes = _extractUdsPayload(rawOrBytes, '19', 0x59, 0x02);
    if (!bytes || bytes.length < 7) return [];
    const out: DtcCode[] = [];
    const seen = new Set<string>();

    for (let i = 3; i + 3 < bytes.length; i += 4) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      const ftb = bytes[i + 2];
      const status = bytes[i + 3];
      if (b1 === 0 && b2 === 0) continue;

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
        desc: formatDtcWithSymptom(baseCode, ftbHex, { system: 'engine', brand }),
        ecu: ecuLabel,
        statusByte: status,
        isActive,
        statusText,
        ftbHex,
        ftbSymptom
      });
    }
    return out;
  }
};

/**
 * Основной класс нативного CAN UDS протокола ВАЗ с автоматическим fallback на `Obd2Protocol`.
 */
export class VazCanUdsProtocol extends BaseProtocol {
  static Parsers = VazCanFrameParsers;
  static M74_ACTUATOR_MAP = M74_ACTUATOR_MAP;
  static M7489_ACTUATOR_MAP = M7489_ACTUATOR_MAP;
  static ME1797_ACTUATOR_MAP = ME1797_ACTUATOR_MAP;
  static UAZ_ME1797_ACTUATOR_MAP = UAZ_ME1797_ACTUATOR_MAP;
  static M86_EXTRA_DIDS = M86_EXTRA_DIDS;

  ecuFamily: string;
  detectedBus = 'CAN 11-bit (500 кбод)';
  detectedProtocolName = 'ВАЗ CAN UDS (ISO 14229)';
  nativeUdsActive = false;
  isMapVariant = false;
  ioControlPrefix: VazCanIoControlPrefix;
  _ioControlResolved = false;

  detectedFirmware = '';
  detectedHardwareId = '';
  detectedMatch: EcuDetectedMeta | null = null;
  latestRecorder: Recorder2105Data | null = null;
  latestM86ExtraDids: Record<string, string | number | boolean> = {};
  _lastFrame2101At = 0;
  _abortActuatorTest = false;
  _busConfigDirty = false;
  _regulatorBusActive = false;

  private _pollTick = 0;
  private _adcTick = 0;
  private _extraDidCursor = 0;
  private _unsupportedExtraDids = new Set<string>();
  private _supports220002: boolean | null = null;
  private _supports220004: boolean | null = null;
  private _supports220006: boolean | null = null;
  private _supports220007: boolean | null = null;
  private _supports22000C: boolean | null = null;
  private _supports22200D: boolean | null = null;
  private _obdFallback: Obd2Protocol | null = null;
  private _obdAuxHelper: Obd2Protocol | null = null;
  private _options: VazCanUdsOptions;

  constructor(elm: ElmTransportLike, options: VazCanUdsOptions | null = null) {
    super(elm, {
      id: options?.id || 'vaz_m74_can',
      name: options?.name || 'ВАЗ CAN UDS'
    });
    this._options = options || {};
    this.ecuFamily = options?.ecuFamily || 'vaz_m74_can';
    this.isMapVariant =
      this.ecuFamily === 'vaz_m74_can_map' ||
      this.ecuFamily === 'vaz_m86' ||
      this.ecuFamily === 'vaz_m86_cng' ||
      this.ecuFamily === 'uaz_m86';
    const isM7489Init = this.ecuFamily === 'vaz_m74_8' || this.ecuFamily === 'vaz_m74_9';
    this.ioControlPrefix = options?.ioControlPrefix || (isM7489Init ? '2FA8' : '2F00');
    this._ioControlResolved = Boolean(options?.ioControlPrefix);
    this.detectedFirmware = options?.firmwareId || '';
    this.detectedHardwareId = options?.hardwareId || '';
    this.detectedMatch = options?.detectedMatch || null;
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: true,
      obd2: true,
      freezeFrame: true,
      readiness: true,
      mode06: true,
      canScan: true,
      udsScan: true,
      vazBodyScan: true
    });
  }

  get supportedMode01Pids(): Set<string> | undefined {
    return this._obdFallback?.supportedMode01Pids;
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    if (this.nativeUdsActive) {
      return VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS;
    }
    return this._obdFallback ? this._obdFallback.getExtraSupportedSensorIds() : [];
  }

  get customPids(): CustomPidDef[] {
    if (this._obdFallback) {
      return this._obdFallback.customPids;
    }
    const userPids = this._options.customPids || [];
    if (!this.nativeUdsActive) {
      return userPids;
    }
    const builtIn: CustomPidDef[] = [...VAZ_CAN_220001_CUSTOM_PIDS];
    if (this._supports220002 !== false) {
      builtIn.push(...VAZ_CAN_220002_CUSTOM_PIDS);
    }
    if (this._supports220007 !== false) {
      builtIn.push(...VAZ_CAN_220007_CUSTOM_PIDS);
    }
    if (this.isCngCandidate && this._supports22000C !== false) {
      builtIn.push(...VAZ_CAN_22000C_CNG_CUSTOM_PIDS);
    }
    if (this.isMe1797 && this._supports220006 !== false) {
      builtIn.push(...VAZ_CAN_220006_ME17_CUSTOM_PIDS);
    }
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
    if (!Array.isArray(this._options.customPids)) {
      this._options.customPids = [];
    }
    const idx = this._options.customPids.findIndex((p) => p.id === pid.id);
    if (idx >= 0) this._options.customPids[idx] = { ...pid };
    else this._options.customPids.push({ ...pid });
    this._obdFallback?.addCustomPid(pid);
  }

  get isM7489(): boolean {
    return this.ecuFamily === 'vaz_m74_8' || this.ecuFamily === 'vaz_m74_9';
  }

  get isM86(): boolean {
    return (
      this.ecuFamily === 'vaz_m86' ||
      this.ecuFamily === 'vaz_m86_cng' ||
      this.ecuFamily === 'uaz_m86'
    );
  }

  get isM86Cng(): boolean {
    return (
      this.ecuFamily === 'vaz_m86_cng' ||
      /CNG|\bI765(?:G|BZ|LG)\w*/i.test(this.detectedFirmware || '') ||
      /CNG/i.test(this.detectedMatch?.name || '')
    );
  }

  get isCngCandidate(): boolean {
    return this.isM86Cng || this.ecuFamily === 'uaz_m86';
  }

  get isMe1797(): boolean {
    return this.ecuFamily === 'vaz_me1797' || this.ecuFamily === 'uaz_me1797';
  }

  getAdcProfile(): AdcProfileKind {
    if (this.isMapVariant || this.ecuFamily === 'vaz_m74_can_map' || this.isM86) {
      return 'vaz_can_map';
    }
    return 'vaz_can_uds';
  }

  getActuatorFamilyId(): string {
    return this.ecuFamily || 'vaz_m74_can';
  }

  private _getActuatorMap(): Readonly<Record<string, ActuatorDef>> {
    if (this.ecuFamily === 'uaz_me1797') return UAZ_ME1797_ACTUATOR_MAP;
    if (this.isMe1797) return ME1797_ACTUATOR_MAP;
    if (this.isM7489) return M7489_ACTUATOR_MAP;
    return M74_ACTUATOR_MAP;
  }

  private _createObdDelegate(): Obd2Protocol {
    const fam = VAZ_ECU_FAMILIES[this.ecuFamily];
    return new Obd2Protocol(this.elm, {
      id: this.protocolId,
      name: this.protocolName,
      protocolCode: '6',
      defaultHeader: '7E0',
      enableUdsScan: true,
      udsEcus: this._options.udsEcus || [
        { tx: '7E0', rx: '7E8', name: `Двигатель ВАЗ (${fam?.name || this.protocolName})` },
        { tx: '7E1', rx: '7E9', name: 'АКПП / АМТ ВАЗ' },
        { tx: '7E3', rx: '7EB', name: 'АБС Bosch 9.0 CAN' },
        { tx: '7E5', rx: '7ED', name: 'SRS Takata CAN' }
      ],
      customPids: this._options.customPids || []
    });
  }

  private _getObdAuxHelper(): Obd2Protocol {
    if (this._obdFallback) return this._obdFallback;
    if (!this._obdAuxHelper) {
      const helper = this._createObdDelegate();
      helper.busFormat = 'CAN_11BIT';
      helper.isInitialized = true;
      this._obdAuxHelper = helper;
    }
    return this._obdAuxHelper;
  }

  /**
   * Настраивает CAN 11-bit (`AT SP 6`, `7E0 -> 7E8`) с явным Flow Control ВАЗ.
   */
  async configureCanBus(timeoutCmd = 'AT ST 32'): Promise<void> {
    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const timing = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 1',
      stCmd: timeoutCmd,
      fixedAutoStCmd: timeoutCmd
    });
    const cmds = [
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
      'AT CAF 1',
      timing.atCmd,
      timing.stCmd
    ];
    for (const cmd of cmds) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    this._busConfigDirty = false;
  }

  async restoreBusConfig(): Promise<boolean> {
    if (this._obdFallback) {
      return this._obdFallback.restoreBusConfig();
    }
    if (!this.elm?.isConnected) return false;
    this._regulatorBusActive = false;
    await this.configureCanBus('AT ST 32');
    return true;
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  private _sendUds(cmd: string, timeoutMs = 1400): Promise<string> {
    return sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      delayFn: (ms) => this.delay(ms)
    });
  }

  private _flushIsoTpWarnings(): void {
    if (IsoTpParser.lastWarnings.length === 0) return;
    for (const w of IsoTpParser.lastWarnings) {
      this.elm.log('warn', w);
    }
    IsoTpParser.lastWarnings = [];
  }

  /**
   * Инициализация CAN-канала и зондирование `22 00 01`:
   *  - `62 00 01 ...` -> быстрый нативный UDS-режим;
   *  - `7F 22` / `NO DATA` -> прозрачный fallback на `Obd2Protocol`.
   */
  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.nativeUdsActive = false;
    this._obdFallback = null;
    this._obdAuxHelper = null;
    this._pollTick = 0;
    this._adcTick = 0;
    this._extraDidCursor = 0;
    this._unsupportedExtraDids.clear();
    this.latestM86ExtraDids = {};
    this._supports220002 = null;
    this._supports220004 = null;
    this._supports220006 = null;
    this._supports220007 = null;
    this._supports22000C = null;
    this._supports22200D = null;
    this._lastFrame2101At = 0;
    this._abortActuatorTest = false;
    this._regulatorBusActive = false;
    this.latestRecorder = null;
    this.latestData = BaseProtocol.createEmptyData();

    await this.configureCanBus('AT ST 40');

    const probeRaw = await this._sendUds('220001', 1600).catch(() => '');
    const probeParsed = VazCanFrameParsers.parseFrame220001(probeRaw, this.latestData, {
      familyId: this.ecuFamily,
      isMap: this.isMapVariant
    });
    this._flushIsoTpWarnings();

    if (probeParsed) {
      this.nativeUdsActive = true;
      this._lastFrame2101At = Date.now();
      if (!this.isMapVariant && VazCanFrameParsers.detectMapFrom220001(probeRaw)) {
        this.isMapVariant = true;
        if (this.ecuFamily === 'vaz_m74_can') {
          this.ecuFamily = 'vaz_m74_can_map';
        }
      }
      this.detectedProtocolName = this.isMapVariant
        ? 'ВАЗ CAN UDS MAP (22 00 01)'
        : 'ВАЗ CAN UDS (22 00 01)';
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        adc: true,
        actuators: true,
        regulators: true,
        resetWithInit: true,
        recorder2105: true,
        freezeFrame: true,
        readiness: true,
        mode06: true,
        canScan: true,
        obd2: true,
        udsScan: true,
        vazBodyScan: true
      });
      const pollTiming = resolveElmPollingTiming(getActiveElmOptions(), {
        atCmd: 'AT AT 1',
        stCmd: 'AT ST 32',
        fixedAutoStCmd: 'AT ST 32'
      });
      await this.elm.send(pollTiming.atCmd, 500).catch(() => '');
      await this.elm.send(pollTiming.stCmd, 500).catch(() => '');
      this.isInitialized = true;
      this.elm.log(
        'info',
        `ВАЗ CAN UDS активирован (${this.ecuFamily}${this.isMapVariant ? ', ДАД/MAP' : ''}): быстрый опрос 22 00 01, АЦП 22 00 03, регистратор 22 00 05, ИМ и сбросы.`
      );
      return true;
    }

    // Прозрачный откат на стандартный OBD-II CAN (Mode 01/03/04)
    const neg = _extractNegativeResponse(probeRaw, '22');
    this.elm.log(
      'warn',
      `Нативный UDS 22 00 01 не поддержан (${neg ? neg.rawHex : 'NO DATA'}), переключение на OBD-II CAN fallback...`
    );
    const fallback = this._createObdDelegate();
    await fallback.initEcu();
    if (fallback.busFormat === 'CAN_11BIT') {
      const fbHeader = String(fallback.profile?.defaultHeader || '')
        .replace(/\s+/g, '')
        .toUpperCase();
      if (fbHeader && fbHeader !== '7DF' && fbHeader !== '18DB33F1') {
        for (const fcCmd of ['AT D0', `AT FCSH ${fbHeader}`, 'AT FCSD 30 00 01', 'AT FCSM 1']) {
          await fallback._sendAt(fcCmd, 500).catch(() => '');
        }
      } else {
        await fallback._sendAt('AT D0', 500).catch(() => '');
        await fallback._sendAt('AT FCSM 0', 500).catch(() => '');
      }
    }
    this._obdFallback = fallback;
    this.nativeUdsActive = false;
    this.detectedBus =
      fallback.busFormat === 'CAN_29BIT' ? 'CAN 29-bit (500 кбод)' : 'CAN 11-bit (500 кбод)';
    this.detectedProtocolName = fallback.detectedProtocolName || 'OBD-II CAN (fallback)';
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      freezeFrame: true,
      readiness: true,
      mode06: true,
      canScan: true,
      obd2: true,
      udsScan: true,
      vazBodyScan: true
    });
    this.isInitialized = true;
    return true;
  }

  setEngineParams(params: EngineParamsInput): void {
    this._obdFallback?.setEngineParams(params);
    this._obdAuxHelper?.setEngineParams(params);
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    this._abortActuatorTest = true;
    this._regulatorBusActive = false;
    if (this._obdFallback) {
      return this._obdFallback.stopSession();
    }
    if (this.elm?.isConnected) {
      await this.elm.send('AT CRA', 400).catch(() => '');
      await this.elm.send('AT PC', 400).catch(() => '');
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  override isPureObd2(): boolean {
    return Boolean(this._obdFallback);
  }

  override isNativeKline(): boolean {
    return false;
  }

  override getKeepAliveCommand(): string {
    return this._obdFallback ? '01 00' : '3E00';
  }

  override getDisplayName(): string {
    if (this._obdFallback) {
      return this.detectedMatch?.name || this.detectedProtocolName || 'OBD-II CAN';
    }
    const fam = VAZ_ECU_FAMILIES[this.ecuFamily];
    return this.detectedMatch?.name || fam?.name || this.protocolName;
  }

  async checkEcuAlive(): Promise<boolean> {
    if (this._obdFallback) {
      return this._obdFallback.checkEcuAlive();
    }
    if (!this.elm?.isConnected) return false;
    if (this._busConfigDirty || this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    try {
      const raw = await this._sendUds('3E00', 800);
      if (_extractUdsPayload(raw, '3E', 0x7e) !== null) return true;
      const neg = _extractNegativeResponse(raw, '3E');
      if (neg) {
        const raw2 = await this._sendUds('3E01', 800).catch(() => '');
        if (_extractUdsPayload(raw2, '3E', 0x7e) !== null) return true;
      }
      const probe = await this._sendUds('220001', 1000).catch(() => '');
      return _extractUdsPayload(probe, '22', 0x62, 0x00, 0x01) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Быстрый цикл опроса: 1 запрос `22 00 01` даёт полный срез параметров,
   * а `22 00 02` (пропуски) и `22 00 07` (е-газ/отскоки УОЗ) подмешиваются с делителем частоты.
   */
  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    if (this._obdFallback) {
      const d = await this._obdFallback.pollCycle(activeSensorIds);
      if (d) this.latestData = d;
      return d;
    }
    if (this._busConfigDirty || this._regulatorBusActive) {
      await this.restoreBusConfig();
    }

    const raw = await this._sendUds('220001', 1400);
    const parsed = VazCanFrameParsers.parseFrame220001(raw, this.latestData, {
      familyId: this.ecuFamily,
      isMap: this.isMapVariant
    });
    this._flushIsoTpWarnings();
    if (!parsed) return null;

    this._lastFrame2101At = Date.now();
    this._pollTick += 1;

    // Раз в 4 цикла читаем `22 00 02` (пропуски по цилиндрам), если блок не отклонил его 7F 22
    if (this._supports220002 !== false && this._pollTick % 4 === 0) {
      const raw02 = await this.elm.send('220002', 1100).catch(() => '');
      if (VazCanFrameParsers.parseFrame220002(raw02, this.latestData)) {
        this._supports220002 = true;
      } else if (_extractNegativeResponse(raw02, '22')) {
        this._supports220002 = false;
      }
    }

    // Раз в 6 циклов читаем `22 00 07` (каналы е-газ и отскоки УОЗ по цилиндрам)
    if (this._supports220007 !== false && this._pollTick % 6 === 0) {
      const raw07 = await this.elm.send('220007', 1100).catch(() => '');
      if (VazCanFrameParsers.parseFrame220007(raw07, this.latestData)) {
        this._supports220007 = true;
      } else if (_extractNegativeResponse(raw07, '22')) {
        this._supports220007 = false;
      }
    }

    // Для M86 CNG / УАЗ M86 ГБО: раз в 3 цикла подмешиваем газовые параметры `22 00 0C` (при NRC отключается)
    if (this.isCngCandidate && this._supports22000C !== false && this._pollTick % 3 === 0) {
      const raw0c = await this.elm.send('22000C', 1100).catch(() => '');
      if (VazCanFrameParsers.parseFrame22000CCng(raw0c, this.latestData)) {
        this._supports22000C = true;
      } else if (_extractNegativeResponse(raw0c, '22')) {
        this._supports22000C = false;
      }
    }

    // Редкий цикл опроса доп. DID ЭБУ M86 (`22 2035..2A01`): по 2 DID раз в 12 циклов с автоотключением при NRC
    if (
      this.isM86 &&
      this._pollTick % 12 === 0 &&
      this._unsupportedExtraDids.size < M86_EXTRA_DIDS.length
    ) {
      let polled = 0;
      let checked = 0;
      while (polled < 2 && checked < M86_EXTRA_DIDS.length) {
        const did = M86_EXTRA_DIDS[this._extraDidCursor % M86_EXTRA_DIDS.length];
        this._extraDidCursor = (this._extraDidCursor + 1) % M86_EXTRA_DIDS.length;
        checked += 1;
        if (this._unsupportedExtraDids.has(did)) continue;
        polled += 1;
        const rawExtra = await this.elm.send(`22${did}`, 900).catch(() => '');
        const parsedExtra = VazCanFrameParsers.parseM86ExtraDid(rawExtra, this.latestData);
        if (parsedExtra) {
          this.latestM86ExtraDids[parsedExtra.label] = parsedExtra.value;
        } else if (_extractNegativeResponse(rawExtra, '22')) {
          this._unsupportedExtraDids.add(did);
        }
      }
    }

    // Для Bosch ME17.9.7 / ME17.9.71 CAN: раз в 8 циклов читаем `22 00 06`
    if (this.isMe1797 && this._supports220006 !== false && this._pollTick % 8 === 0) {
      const raw06 = await this.elm.send('220006', 1100).catch(() => '');
      if (VazCanFrameParsers.parseFrame220006Me17(raw06, this.latestData)) {
        this._supports220006 = true;
      } else if (_extractNegativeResponse(raw06, '22')) {
        this._supports220006 = false;
      }
    }

    return this.latestData;
  }

  /**
   * Чтение АЦП CAN-блоков (`22 00 03`) с периодической синхронизацией `22 00 01` для актуального `rpm`/`flags`.
   */
  async readAdc220003(): Promise<TelemetryData | null> {
    if (!this.nativeUdsActive) return null;
    const raw = await this._sendUds('220003', 1400);
    const parsed = VazCanFrameParsers.parseFrame220003(raw, this.latestData, {
      isMap: this.isMapVariant,
      familyId: this.ecuFamily
    });
    this._flushIsoTpWarnings();
    return parsed ? this.latestData : null;
  }

  async pollAdcCycle(): Promise<TelemetryData | null> {
    if (!this.nativeUdsActive) return null;
    if (this._busConfigDirty || this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const sinceMain = this._lastFrame2101At
      ? Date.now() - this._lastFrame2101At
      : Number.POSITIVE_INFINITY;
    if (this._adcTick > 0 && sinceMain >= 2800) {
      const rawMain = await this.elm.send('220001', 1400).catch(() => '');
      if (
        VazCanFrameParsers.parseFrame220001(rawMain, this.latestData, {
          familyId: this.ecuFamily,
          isMap: this.isMapVariant
        })
      ) {
        this._lastFrame2101At = Date.now();
        this._adcTick = 0;
      }
    }
    const adcData = await this.readAdc220003();
    if (adcData) {
      this._adcTick += 1;
      // Для M86 CNG / УАЗ M86 ГБО дополнительно читаем АЦП газовых датчиков `22 00 04` (при NRC отключается)
      if (this.isCngCandidate && this._supports220004 !== false) {
        const raw04 = await this.elm.send('220004', 1100).catch(() => '');
        if (VazCanFrameParsers.parseFrame220004Cng(raw04, this.latestData)) {
          this._supports220004 = true;
        } else if (_extractNegativeResponse(raw04, '22')) {
          this._supports220004 = false;
        }
      }
      // Раз в 2 цикла АЦП подмешиваем фоновый шум ДД `22 00 07` (если поддерживается блоком)
      if (this._supports220007 !== false && this._adcTick % 2 === 0) {
        const raw07 = await this.elm.send('220007', 1000).catch(() => '');
        if (VazCanFrameParsers.parseFrame220007(raw07, this.latestData)) {
          this._supports220007 = true;
        } else if (_extractNegativeResponse(raw07, '22')) {
          this._supports220007 = false;
        }
      }
      // Для M86 дополнительно читаем вспомогательный кадр `22 20 0D`
      if (this.isM86 && this._supports22200D !== false && this._adcTick % 2 === 1) {
        const raw200d = await this.elm.send('22200D', 1000).catch(() => '');
        if (VazCanFrameParsers.parseFrame22200D(raw200d, this.latestData)) {
          this._supports22200D = true;
        } else if (_extractNegativeResponse(raw200d, '22')) {
          this._supports22200D = false;
        }
      }
    }
    return adcData;
  }

  /**
   * Чтение кадра износа катализатора `22 00 0B` по запросу (не замедляет основной цикл `22 00 01`).
   */
  async readCatalyst22000B(): Promise<CatalystWearInfo | null> {
    if (!this.nativeUdsActive) return null;
    const raw = await this._sendUds('22000B', 1400).catch(() => '');
    const parsed = VazCanFrameParsers.parseFrame22000B(raw, this.latestData, {
      familyId: this.ecuFamily
    });
    this._flushIsoTpWarnings();
    return parsed;
  }

  /**
   * Опциональное чтение доп. UDS DID ЭБУ М86 (`2035..2A01`) по запросу пользователя / вкладки.
   */
  async readM86ExtraDids(
    dids: readonly string[] = M86_EXTRA_DIDS
  ): Promise<Record<string, string | number | boolean>> {
    const result: Record<string, string | number | boolean> = {};
    if (!this.nativeUdsActive) return result;
    for (const did of dids) {
      const cleanDid = did.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      if (cleanDid.length !== 4 || this._unsupportedExtraDids.has(cleanDid)) continue;
      const raw = await this.elm.send(`22${cleanDid}`, 900).catch(() => '');
      const parsed = VazCanFrameParsers.parseM86ExtraDid(raw, this.latestData);
      if (parsed) {
        result[parsed.label] = parsed.value;
        this.latestM86ExtraDids[parsed.label] = parsed.value;
      } else if (_extractNegativeResponse(raw, '22')) {
        this._unsupportedExtraDids.add(cleanDid);
      }
    }
    return result;
  }

  /**
   * Чтение регистратора / сервисных записей `22 00 05` (совместимый с паспортом `Recorder2105Data`).
   */
  async readRecorder220005(): Promise<Recorder2105Data> {
    if (!this.nativeUdsActive) {
      throw new Error('Регистратор 22 00 05 доступен только в нативном UDS-режиме');
    }
    this.elm.log('info', 'Чтение регистратора ЭБУ ВАЗ CAN (22 00 05)...');
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST 60', 500).catch(() => '');
    try {
      const raw = await this.elm.send('220005', 2200);
      const neg = _extractNegativeResponse(raw, '22');
      if (neg) {
        throw new Error(`ЭБУ отклонил запрос регистратора 22 00 05 (${neg.rawHex})`);
      }
      const parsed = VazCanFrameParsers.parseFrame220005(raw);
      if (!parsed) {
        throw new Error('ЭБУ не вернул корректный кадр регистратора 62 00 05');
      }
      this.latestRecorder = parsed;
      return parsed;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readRecorder2105(): Promise<Recorder2105Data> {
    return this.readRecorder220005();
  }

  /**
   * Чтение UDS DTC (`19 02 FF`) с FTB-симптомами; при отказе `7F 19` пробует `19 02 09`, затем OBD-II `03`.
   */
  async readDtcCodes(): Promise<DtcCode[]> {
    if (this._obdFallback) {
      return this._obdFallback.readDtcCodes();
    }
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST 40', 500).catch(() => '');
    try {
      const ecuLabel = this.detectedMatch?.name || this.protocolName || 'ВАЗ CAN ЭБУ';
      const brand = this.detectedMatch?.brand || 'vaz';

      for (const cmd of ['1902FF', '190209']) {
        const raw = await this.elm.send(cmd, 2200).catch(() => '');
        if (/CAN\s*ERROR|BUS\s*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(String(raw || ''))) {
          throw new Error(`Ошибка шины CAN при чтении DTC (${String(raw).trim().slice(0, 40)})`);
        }
        const payload = _extractUdsPayload(raw, '19', 0x59, 0x02);
        if (payload) {
          return VazCanFrameParsers.parseUdsDtcs5902(payload, ecuLabel, brand);
        }
        const neg = _extractNegativeResponse(raw, '19');
        if (!neg) break;
      }

      // Резервное чтение через стандартный OBD-II Mode 03/07
      return await this._getObdAuxHelper().readDtcCodes();
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Очистка UDS DTC (`14 FF FF FF` -> `54`, с поддержкой `7F 14 78` ResponsePending).
   */
  async clearDtcCodes(): Promise<boolean> {
    if (this._obdFallback) {
      return this._obdFallback.clearDtcCodes();
    }
    this.elm.log('info', 'Сброс кодов неисправностей UDS (14 FF FF FF)...');
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST FF', 500).catch(() => '');
    try {
      const raw = await this.elm.send('14FFFFFF', 3500);
      if (_extractUdsPayload(raw, '14', 0x54) !== null) {
        return true;
      }
      const neg = _extractNegativeResponse(raw, '14');
      if (neg && neg.nrc !== 0x78) {
        this.elm.log('warn', `ЭБУ отклонил 14 FF FF FF (${neg.rawHex}), попытка OBD-II 04...`);
        return await this._getObdAuxHelper().clearDtcCodes();
      }
      return false;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Чтение паспорта ЭБУ: регистратор `22 00 05` + VIN (`22 00 90` / `22 F1 90`) + ПО (`22 00 91` / `22 00 9A`).
   */
  async readEcuInfo(): Promise<EcuInfo> {
    if (this._obdFallback) {
      return this._obdFallback.readEcuInfo();
    }
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    let recorder: Recorder2105Data | undefined;
    try {
      recorder = await this.readRecorder220005();
    } catch {
      recorder = undefined;
    }

    let vin = recorder?.vin || '';
    let calibrationId = recorder?.firmwareId || this.detectedFirmware || '';
    let hardwareId = this.detectedHardwareId || '';

    const readAsciiDid = async (didHex: string): Promise<string> => {
      const raw = await this.elm.send(`22${didHex}`, 1200).catch(() => '');
      const hi = Number.parseInt(didHex.slice(0, 2), 16);
      const lo = Number.parseInt(didHex.slice(2, 4), 16);
      const bytes = _extractUdsPayload(raw, '22', 0x62, hi, lo);
      if (!bytes || bytes.length <= 3) return '';
      return _decodeAscii(bytes, 3, bytes.length - 3);
    };

    if (!vin || vin.length < 10) {
      for (const did of ['0090', 'F190']) {
        const v = await readAsciiDid(did);
        if (v.length >= 10) {
          vin = v;
          break;
        }
      }
    }
    if (!calibrationId) {
      for (const did of ['0091', '009A', 'F195']) {
        const fw = await readAsciiDid(did);
        if (fw.length >= 3) {
          calibrationId = fw;
          break;
        }
      }
    }
    if (!hardwareId) {
      const hw = await readAsciiDid('0092');
      if (hw.length >= 3) hardwareId = hw;
    }

    const fam = VAZ_ECU_FAMILIES[this.ecuFamily];
    const ecuMeta =
      this.detectedMatch ||
      identifyEcuFirmware({
        softwareId: calibrationId,
        hardwareId,
        busHint: 'CAN'
      }) ||
      (fam
        ? {
            familyId: fam.id,
            brand: fam.brand,
            name: fam.name,
            bus: fam.bus,
            euroClass: fam.euroClass,
            throttleType: fam.throttleType,
            confidence: 'medium' as const,
            matchedBy: 'busFallback' as const
          }
        : undefined);

    let catalystWear: CatalystWearInfo | undefined;
    if (this.isM86 || this.isMe1797) {
      try {
        const cw = await this.readCatalyst22000B();
        if (cw) catalystWear = cw;
      } catch {
        catalystWear = undefined;
      }
    }

    return {
      protocol: this.detectedProtocolName,
      bus: this.detectedBus,
      vin: vin || '—',
      calibrationId: calibrationId || '—',
      hardwareId: hardwareId || undefined,
      ecuName: ecuMeta?.name || fam?.name || this.protocolName,
      ecuMeta,
      engineCode: recorder?.engineCode || undefined,
      programDate: recorder?.programDate || undefined,
      recorder,
      catalystWear,
      adapter: st
    };
  }

  /**
   * Внутренняя safety-проверка состояния ДВС по свежему кадру `22 00 01`.
   */
  private async _readFreshSafetyState(): Promise<{
    speed: number;
    rpm: number;
    flags?: TelemetryData['flags'];
  } | null> {
    for (let i = 0; i < 2; i++) {
      if (!this.elm?.isConnected) return null;
      const raw = await this.elm.send('220001', 1200).catch(() => '');
      const parsed = VazCanFrameParsers.parseFrame220001(raw, this.latestData, {
        familyId: this.ecuFamily,
        isMap: this.isMapVariant
      });
      if (parsed) {
        this._lastFrame2101At = Date.now();
        return { speed: parsed.speed, rpm: parsed.rpm, flags: parsed.flags };
      }
      if (i === 0) await this.delay(80);
    }
    return null;
  }

  /**
   * Отправка команды IOControl (`2F 00 <ID> <tail>`, `2F A8 <ID> <tail>` для M74.8/M74.9,
   * с авто-fallback на `30 <ID> <tail>` при `7F 2F 11`).
   */
  private async _sendIoControl(
    idHex: string,
    tailHex: string,
    timeoutMs = 1500
  ): Promise<{ ok: boolean; raw: string; negHex: string; usedPrefix: VazCanIoControlPrefix }> {
    const idUp = idHex.toUpperCase().padStart(2, '0');
    const tryPrefix = async (prefix: VazCanIoControlPrefix) => {
      const is2f = prefix === '2F00' || prefix === '2FA8';
      const reqSid = is2f ? '2F' : '30';
      const respSid = is2f ? 0x6f : 0x70;
      const expectedDidHi = prefix === '2FA8' ? 0xa8 : 0x00;
      const cmd = `${prefix}${idUp}${tailHex}`;
      const raw = await this.elm.send(cmd, timeoutMs);
      const okBytes = is2f
        ? _extractUdsPayload(raw, reqSid, respSid, expectedDidHi)
        : _extractUdsPayload(raw, reqSid, respSid);
      if (okBytes) {
        return { ok: true, raw, negHex: '', usedPrefix: prefix, serviceUnsupported: false };
      }
      const neg = _extractNegativeResponse(raw, reqSid);
      const serviceUnsupported = Boolean(neg && (neg.nrc === 0x11 || neg.nrc === 0x12));
      return {
        ok: false,
        raw,
        negHex: neg?.rawHex || '',
        usedPrefix: prefix,
        serviceUnsupported
      };
    };

    const first = await tryPrefix(this.ioControlPrefix);
    if (first.ok) {
      this._ioControlResolved = true;
      return first;
    }

    if (!this._ioControlResolved && first.serviceUnsupported) {
      const altPrefix: VazCanIoControlPrefix = this.ioControlPrefix === '30' ? '2F00' : '30';
      const second = await tryPrefix(altPrefix);
      if (second.ok) {
        this.ioControlPrefix = altPrefix;
        this._ioControlResolved = true;
        return second;
      }
      if (second.negHex) return second;
    }
    return first;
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
        `Механизм «${label}» не поддерживается данной прошивкой ЭБУ (${res.negHex}).`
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
   * Дискретный тест ИМ по CAN UDS (`2F 00 <ID> 01` -> `06 FF` -> удержание -> `06 00` -> `00`).
   * Встроенная safety-проверка: строго `speed === 0`, а для опасных ИМ ещё и `rpm === 0`.
   */
  async runActuatorTest(
    testType: string,
    options: VazCanActuatorRunOptions | null = null
  ): Promise<boolean> {
    if (!this.nativeUdsActive) {
      throw new Error('Тесты ИМ доступны только в нативном UDS-режиме CAN');
    }
    const map = this._getActuatorMap();
    const target = map[testType];
    if (!target) {
      throw new Error(`Механизм «${testType}» не поддерживается семейством ${this.ecuFamily}`);
    }
    if (this._abortActuatorTest) {
      this._abortActuatorTest = false;
      return false;
    }

    const isInjector = /^inj[1-4]_test$/.test(testType);
    const allowIdleBalance = Boolean(options?.allowIdleCylinderBalance && isInjector);
    const allowRunning = ALLOWED_ON_RUNNING_ACTUATORS.has(testType);
    const safety = options?.skipSafetyRead
      ? {
          speed: this.latestData.speed,
          rpm: this.latestData.rpm,
          flags: this.latestData.flags
        }
      : await this._readFreshSafetyState();

    if (!safety) {
      throw new Error('Не удалось проверить состояние двигателя (нет ответа 22 00 01).');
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
      if ('flags' in safety && safety.flags && safety.flags.idle === false) {
        throw new Error('Баланс цилиндров заблокирован: отсутствует признак холостого хода.');
      }
    } else if (!allowRunning && safety.rpm > 0) {
      throw new Error(
        `Тест «${target.name}» заблокирован: двигатель работает (${safety.rpm} об/мин). Разрешено только при заглушенном ДВС.`
      );
    }

    this.elm.log('info', `[CAN ИМ] Запуск теста: ${target.name} (ID ${target.id})`);
    let controlAcquired = false;
    let activationAttempted = false;
    let activationRejected = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;

    const useM7489Mode = this.ioControlPrefix === '2FA8';
    const onTail = useM7489Mode ? '03FF' : '06FF';
    const offTail = useM7489Mode ? '0300' : '0600';

    try {
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST 40', 500).catch(() => '');

      if (useM7489Mode) {
        // M74.8/M74.9: чтение состояния `22 A8 <ID>` перед `2F A8 <ID> 03 FF`
        await this.elm.send(`22A8${target.id.toUpperCase().padStart(2, '0')}`, 900).catch(() => '');
        controlAcquired = true;
      } else {
        const initRes = await this._sendIoControl(target.id, '01', 1500);
        this._assertIoResult(initRes, target.name);
        controlAcquired = true;
      }
      if (this._abortActuatorTest) return false;

      activationAttempted = true;
      const onRes = await this._sendIoControl(target.id, onTail, 1800);
      try {
        this._assertIoResult(onRes, target.name);
      } catch (e) {
        if ((e as ExplicitRejectError)?.isExplicitReject) activationRejected = true;
        throw e;
      }

      const holdDurationMs =
        typeof options?.durationMs === 'number' && options.durationMs > 0
          ? options.durationMs
          : target.duration;
      const onSample = typeof options?.onSample === 'function' ? options.onSample : null;
      const stepWaitMs = onSample ? 350 : 650;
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
          if (onSample) {
            const sampleRaw = await this._sendUds('220001', 1200);
            const sample = VazCanFrameParsers.parseFrame220001(sampleRaw, this.latestData, {
              familyId: this.ecuFamily,
              isMap: this.isMapVariant
            });
            this._flushIsoTpWarnings();
            if (sample) {
              this._lastFrame2101At = Date.now();
              const keepGoing = onSample(sample);
              if (keepGoing === false) {
                this._abortActuatorTest = true;
                break;
              }
            }
          }
          if (useM7489Mode) {
            await this.elm
              .send(`22A8${target.id.toUpperCase().padStart(2, '0')}`, 800)
              .catch(() => '');
          } else {
            await this._sendIoControl(target.id, '01', 800);
          }
        } catch (e) {
          if (_isBgHandoffError(e) || !this.elm.isConnected) throw e;
        }
      }

      return !this._abortActuatorTest;
    } finally {
      this._abortActuatorTest = false;
      const needOff = activationAttempted && !activationRejected;
      if (this.elm?.isConnected) {
        if (needOff) {
          for (let attempt = 0; attempt < 2 && this.elm.isConnected; attempt++) {
            try {
              const offRes = await this._sendIoControl(target.id, offTail, 1200);
              if (offRes.ok) break;
            } catch (e) {
              if (_isBgHandoffError(e)) break;
            }
          }
        }
        if (controlAcquired && this.elm.isConnected) {
          if (needOff) await this.delay(60);
          await this._sendIoControl(target.id, '00', 1200).catch(() => {});
        }
        await this.restoreBusConfig();
      } else {
        this._busConfigDirty = false;
      }
    }
  }

  /**
   * Плавная уставка регулятора (желаемые обороты ХХ `42`, КПА `43`, открытие дросселя ME17 `55`).
   */
  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: VazCanSetpointOptions | null = null
  ): Promise<boolean> {
    if (!this.nativeUdsActive) {
      throw new Error('Регуляторы доступны только в нативном UDS-режиме CAN');
    }
    if (typeof idHex !== 'string' || !/^[0-9A-Fa-f]{2}$/.test(idHex)) {
      throw new Error('Некорректный идентификатор регулятора ИМ');
    }
    if (!Number.isFinite(rawByte)) {
      throw new Error('Некорректное значение уставки регулятора');
    }

    const keepBusConfig = Boolean(options?.keepBusConfig);
    const isCancelled = typeof options?.isCancelled === 'function' ? options.isCancelled : null;
    const clamped = Math.max(0, Math.min(255, Math.round(rawByte)));
    const hexVal = clamped.toString(16).toUpperCase().padStart(2, '0');

    if (isCancelled?.()) {
      if (!keepBusConfig) await this.restoreBusConfig();
      return false;
    }

    if (!this._regulatorBusActive && !options?.skipSafetyRead) {
      const safety = await this._readFreshSafetyState();
      if (!safety) {
        throw new Error('Не удалось проверить скорость автомобиля (нет ответа 22 00 01).');
      }
      if (safety.speed > 0) {
        throw new Error(
          'Управление уставкой заблокировано: автомобиль в движении (скорость > 0 км/ч).'
        );
      }
      if (idHex.toUpperCase() === '55' && safety.rpm > 0) {
        throw new Error(
          'Управление дросселем (ID 55) разрешено только при заглушенном ДВС (0 об/мин).'
        );
      }
    }

    try {
      if (!this._regulatorBusActive) {
        this._busConfigDirty = true;
        await this.elm.send('AT AT 0', 500).catch(() => '');
        await this.elm.send('AT ST 40', 500).catch(() => '');
        this._regulatorBusActive = true;
      }
      if (isCancelled?.()) {
        await this.restoreBusConfig();
        return false;
      }
      const subCmd = this.ioControlPrefix === '2FA8' ? '03' : '07';
      const res = await this._sendIoControl(idHex, `${subCmd}${hexVal}`, 1600);
      this._assertIoResult(res, `Регулятор ${idHex.toUpperCase()}`);
      return true;
    } finally {
      if (!keepBusConfig) {
        await this.restoreBusConfig();
      }
    }
  }

  /**
   * Возврат управления регулятором контроллеру (`2F 00 <ID> 00` / `30 <ID> 00`).
   */
  async releaseActuatorControl(idHex: string): Promise<boolean> {
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      const res = await this._sendIoControl(idHex, '00', 1200);
      await this.restoreBusConfig();
      return res.ok;
    } catch {
      await this.restoreBusConfig().catch(() => {});
      return false;
    }
  }

  /**
   * Внутренний исполнитель сервисного сброса UDS `11 <subFn>` строго при `speed === 0 && rpm === 0`.
   */
  private async _executeUdsReset(
    subFnHex: '01' | '90' | 'C1',
    label: string
  ): Promise<VazCanResetResult> {
    if (!this.nativeUdsActive) {
      throw new Error(`${label} доступен только в нативном UDS-режиме CAN`);
    }
    if (!this.elm?.isConnected) return 'failed';

    const safety = await this._readFreshSafetyState();
    if (!safety) {
      throw new Error(
        `Не удалось проверить состояние двигателя перед операцией «${label}» (нет ответа 22 00 01).`
      );
    }
    if (safety.speed > 0 || safety.rpm > 0) {
      throw new Error(
        `${label} заблокирован: требуется стоянка (0 км/ч) и заглушенный двигатель (0 об/мин). Сейчас: ${safety.speed} км/ч, ${safety.rpm} об/мин.`
      );
    }

    const wasInitialized = this.isInitialized;
    let dispatched = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;

    this.elm.log('info', `[CAN UDS] Выполнение: ${label} (11 ${subFnHex})...`);
    try {
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST FF', 500).catch(() => '');

      dispatched = true;
      const raw = await this.elm.send(`11${subFnHex}`, 3500);
      const subFnNum = Number.parseInt(subFnHex, 16);
      const okBytes = _extractUdsPayload(raw, '11', 0x51);
      if (okBytes && (okBytes.length === 1 || okBytes[1] === subFnNum)) {
        this.isInitialized = false;
        return 'ok';
      }
      const neg = _extractNegativeResponse(raw, '11');
      if (neg) {
        if (neg.nrc === 0x78 && wasInitialized) {
          this.isInitialized = false;
          return 'uncertain';
        }
        this.elm.log('err', `[CAN UDS] ${label} отклонён ЭБУ (${neg.rawHex})`);
        return 'failed';
      }
      if (
        (IsoTpParser.isNegativeOrEmpty(raw) || _hasResponsePending78(raw, '11')) &&
        wasInitialized
      ) {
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

  /**
   * Сброс контроллера без очистки адаптаций (`11 01` Hard Reset, строго при `speed === 0 && rpm === 0`).
   */
  async resetController(): Promise<VazCanResetResult> {
    return this._executeUdsReset('01', 'Сброс контроллера');
  }

  /**
   * Сброс с инициализацией обучения (UDS ECUReset `11 90`, строго при `speed === 0 && rpm === 0`).
   */
  async resetWithInit(): Promise<VazCanResetResult> {
    return this._executeUdsReset('90', 'Сброс с инициализацией обучения');
  }

  /**
   * Сброс конфигурации ЭБУ M86CAN (UDS ECUReset `11 C1`, строго при `speed === 0 && rpm === 0`).
   */
  async resetConfiguration(): Promise<VazCanResetResult> {
    return this._executeUdsReset('C1', 'Сброс конфигурации ЭБУ (M86)');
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
    try {
      return await this._getObdAuxHelper().scanSupportedEcus();
    } finally {
      await this.restoreBusConfig();
    }
  }
}
