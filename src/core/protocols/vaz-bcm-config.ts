/**
 * Протокольный слой чтения, декодирования, безопасной read-modify-write кодировки,
 * записи и верификации конфигурации модулей ЦБКЭ / электропакета ВАЗ:
 *  - `bcm_41`: ЦБКЭ Приора (K-Line 0x41/F1, чтение `21 01` -> `61 01`, запись `3E` + `31 04 00 00` + `31 04 00 <byte>`)
 *  - `bcm_kalina_norma`: ЦБКЭ Калина НОРМА АПС-6.1 (K-Line 0x41/F1, чтение `21 30` -> `61 30`, запись `3E` + `3B <id> 0F|F0`)
 *  - `bcm_granta_can`: ЦБКЭ Granta / Priora 2 CAN (11-bit 7E7/7EF, чтение `31 03 00 01..07`, запись `31 01 00 01..07 <data>`)
 */

import type { ElmTransportLike } from '../types';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from './kwp-frame';
import { IsoTpParser } from './obd2';
import { VazBodyScanner } from './vaz-body-modules';
import { decodeUdsNrc } from './vaz-transmission-service';

export type BcmConfigModuleId = 'bcm_41' | 'bcm_kalina_norma' | 'bcm_granta_can';

export type BcmConfigValue = boolean | number | string;
export type BcmConfigValues = Record<string, BcmConfigValue>;

export interface BcmConfigParamBase {
  id: string;
  label: string;
  description: string;
  section: string;
  readSlot: string;
  readByteOffset: number;
  writeSlot: string;
  writeByteOffset: number;
  /** Проверяется ли параметр при повторном чтении после записи (по умолчанию true) */
  verifiable?: boolean;
  /** Команда записи для модулей с пофлаговой записью (например 3B 31 0F / F0) */
  writeCmdOn?: string;
  writeCmdOff?: string;
}

export interface BcmConfigBooleanParam extends BcmConfigParamBase {
  kind: 'boolean';
  readMask: number;
  writeMask: number;
  onLabel?: string;
  offLabel?: string;
}

export interface BcmConfigEnumOption {
  value: string;
  label: string;
  rawBits: number;
}

export interface BcmConfigEnumParam extends BcmConfigParamBase {
  kind: 'enum';
  readMask: number;
  writeMask: number;
  options: readonly BcmConfigEnumOption[];
  defaultValue: string;
}

export interface BcmConfigNumberParam extends BcmConfigParamBase {
  kind: 'number';
  byteLength: 1 | 2;
  endianness: 'be' | 'le';
  scale: number;
  min: number;
  max: number;
  step: number;
  decimals: number;
  unit: string;
}

export type BcmConfigParamSpec = BcmConfigBooleanParam | BcmConfigEnumParam | BcmConfigNumberParam;

export interface BcmConfigSchema {
  moduleId: BcmConfigModuleId;
  title: string;
  bus: 'KLINE' | 'CAN';
  notice?: string;
  params: readonly BcmConfigParamSpec[];
}

export interface BcmConfigDiffItem {
  paramId: string;
  label: string;
  beforeValue: BcmConfigValue;
  afterValue: BcmConfigValue;
  beforeFormatted: string;
  afterFormatted: string;
  slotKey: string;
  rawBeforeHex?: string;
  rawAfterHex?: string;
}

export interface BcmConfigMismatch {
  paramId: string;
  label: string;
  expected: string;
  actual: string;
}

export interface BcmConfigReadResult {
  moduleId: BcmConfigModuleId;
  rawSlots: Record<string, Uint8Array>;
  rawHexSlots: Record<string, string>;
  values: BcmConfigValues;
  readAt: number;
  sentCommands: string[];
}

export interface BcmConfigWriteOptions {
  /** Задержка перед контрольным повторным чтением, мс (по умолчанию 150) */
  verifyDelayMs?: number;
  /** Задержка при ожидании NRC 78 (ResponsePending), мс (по умолчанию 300) */
  pendingDelayMs?: number;
  /** Максимум повторов при NRC 78 (по умолчанию 5) */
  maxPendingRetries?: number;
  /** Кастомная функция ожидания (удобно для unit-тестов) */
  delayFn?: (ms: number) => Promise<void>;
  /** Принудительная запись всех слотов (например при откате) */
  forceWriteAll?: boolean;
}

export interface BcmConfigWriteResult {
  ok: boolean;
  verified: boolean;
  moduleId: BcmConfigModuleId;
  writtenRawSlots: Record<string, Uint8Array>;
  writtenHexSlots: Record<string, string>;
  verifiedRawSlots: Record<string, Uint8Array> | null;
  verifiedHexSlots: Record<string, string> | null;
  verifiedValues: BcmConfigValues | null;
  mismatches: BcmConfigMismatch[];
  sentCommands: string[];
  error?: string;
}

export interface BcmConfigEncodeResult {
  nextRawSlots: Record<string, Uint8Array>;
  validationErrors: Record<string, string>;
  changedSlotKeys: string[];
  changedParamIds: string[];
}

// ---------- Утилиты работы с байтами и масками ----------

export function bytesToHexUpper(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function hexToUint8Array(hex: string): Uint8Array {
  const clean = String(hex || '')
    .replace(/\s+/g, '')
    .toUpperCase();
  if (clean.length % 2 !== 0 || !/^[0-9A-F]*$/.test(clean)) {
    throw new Error(`Некорректная HEX-строка конфигурации: "${hex}"`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function cloneRawSlots(slots: Record<string, Uint8Array>): Record<string, Uint8Array> {
  const copy: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(slots)) {
    copy[k] = new Uint8Array(v);
  }
  return copy;
}

export function rawSlotsToHexMap(slots: Record<string, Uint8Array>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(slots)) {
    out[k] = bytesToHexUpper(v);
  }
  return out;
}

export function hexMapToRawSlots(hexSlots: Record<string, string>): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(hexSlots)) {
    out[k] = hexToUint8Array(v);
  }
  return out;
}

/**
 * Безопасная read-modify-write модификация одного байта по битовой маске:
 * биты за пределами `mask` гарантированно сохраняют исходное значение из `origByte`.
 */
export function applyBitMaskRmw(origByte: number, mask: number, encodedBits: number): number {
  const safeOrig = origByte & 0xff;
  const safeMask = mask & 0xff;
  const safeBits = encodedBits & safeMask;
  return (safeOrig & (~safeMask & 0xff)) | safeBits;
}

function readUintFromBytes(
  buf: Uint8Array,
  offset: number,
  byteLength: 1 | 2,
  endianness: 'be' | 'le'
): number {
  if (offset < 0 || offset + byteLength > buf.length) {
    throw new Error(
      `Недостаточная длина буфера конфигурации (offset=${offset}, len=${byteLength}, size=${buf.length})`
    );
  }
  if (byteLength === 1) return buf[offset];
  return endianness === 'le'
    ? ((buf[offset + 1] << 8) | buf[offset]) >>> 0
    : ((buf[offset] << 8) | buf[offset + 1]) >>> 0;
}

function writeUintToBytes(
  buf: Uint8Array,
  offset: number,
  byteLength: 1 | 2,
  endianness: 'be' | 'le',
  rawInt: number
): void {
  if (offset < 0 || offset + byteLength > buf.length) {
    throw new Error(
      `Выход за границы буфера конфигурации при записи (offset=${offset}, len=${byteLength}, size=${buf.length})`
    );
  }
  if (byteLength === 1) {
    buf[offset] = rawInt & 0xff;
    return;
  }
  const hi = (rawInt >>> 8) & 0xff;
  const lo = rawInt & 0xff;
  if (endianness === 'le') {
    buf[offset] = lo;
    buf[offset + 1] = hi;
  } else {
    buf[offset] = hi;
    buf[offset + 1] = lo;
  }
}

function roundToDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

// ---------- Декларативные схемы конфигурации 3 блоков ЦБКЭ ----------

const BCM_PRIORA_SCHEMA: BcmConfigSchema = {
  moduleId: 'bcm_41',
  title: 'Конфигурация ЦБКЭ Приора (K-Line 0x41)',
  bus: 'KLINE',
  notice:
    'Кадр 21 01 возвращает 6 флагов охраны и ЦЗ, но не передаёт бит комплектации «Норма / Люкс». Перед записью убедитесь, что выбран тип комплектации вашего автомобиля.',
  params: [
    {
      id: 'auto_arm',
      label: 'Автопостановка в режим охраны',
      description: 'Автоматический возврат в охрану при случайном снятии без открытия дверей',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x01,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'auto_unlock_ign_off',
      label: 'Авторазблокировка при выкл. зажигания',
      description: 'Открытие центрального замка после выключения зажигания (Кл. 15)',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x02,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x02,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'siren_enabled',
      label: 'Работа сирены в режиме охраны',
      description: 'Разрешение звукового оповещения штатной сирены при срабатывании тревоги',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x04,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x04,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'alarm_disabled',
      label: 'Запрет штатной охранной системы',
      description: 'Отключение функций штатной охранной сигнализации (только ЦЗ)',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x20,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x08,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'siren_monotone',
      label: 'Монотонный сигнал сирены',
      description: 'Непрерывный тон сирены вместо прерывистого сигнала тревоги',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x40,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x10,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'step_unlock',
      label: 'Раздельная (ступенчатая) разблокировка',
      description: 'Первое нажатие ПДУ открывает дверь водителя, второе — остальные двери',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x80,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x20,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'trim_level',
      label: 'Комплектация электропакета',
      description: 'Выбор аппаратной конфигурации блока: «Норма» (бит 6) или «Люкс» (бит 7)',
      section: 'Комплектация',
      kind: 'enum',
      readSlot: 'write_cfg',
      readByteOffset: 0,
      readMask: 0xc0,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0xc0,
      verifiable: false,
      defaultValue: 'norma',
      options: [
        { value: 'norma', label: 'Норма', rawBits: 0x40 },
        { value: 'lux', label: 'Люкс', rawBits: 0x80 }
      ]
    }
  ]
};

const BCM_KALINA_NORMA_SCHEMA: BcmConfigSchema = {
  moduleId: 'bcm_kalina_norma',
  title: 'Конфигурация ЦБКЭ Калина НОРМА (АПС-6.1, K-Line 0x41)',
  bus: 'KLINE',
  params: [
    {
      id: 'siren_enabled',
      label: 'Автономная охранная сирена',
      description: 'Разрешение звукового сигнала охранной сигнализации (3B 31 0F / F0)',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2130',
      readByteOffset: 9,
      readMask: 0x08,
      writeSlot: 'frame_2130',
      writeByteOffset: 9,
      writeMask: 0x08,
      writeCmdOn: '3B310F',
      writeCmdOff: '3B31F0',
      onLabel: 'Вкл',
      offLabel: 'Выкл'
    },
    {
      id: 'step_unlock',
      label: 'Режим разблокировки дверей',
      description: 'Переключение режима разблокировки центрального замка (3B 36 0F / F0)',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2130',
      readByteOffset: 0,
      readMask: 0x10,
      writeSlot: 'frame_2130',
      writeByteOffset: 0,
      writeMask: 0x10,
      writeCmdOn: '3B360F',
      writeCmdOff: '3B36F0',
      onLabel: 'Вкл',
      offLabel: 'Выкл'
    },
    {
      id: 'auto_relock',
      label: 'Возврат в заблокированное состояние',
      description:
        'Автоматическая перепостановка замков при отсутствии открытия дверей (3B 37 0F / F0)',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2130',
      readByteOffset: 0,
      readMask: 0x20,
      writeSlot: 'frame_2130',
      writeByteOffset: 0,
      writeMask: 0x20,
      writeCmdOn: '3B370F',
      writeCmdOff: '3B37F0',
      onLabel: 'Вкл',
      offLabel: 'Выкл'
    }
  ]
};

const BCM_GRANTA_CAN_SCHEMA: BcmConfigSchema = {
  moduleId: 'bcm_granta_can',
  title: 'Конфигурация ЦБКЭ Granta / Priora 2 (CAN 7E7/7EF)',
  bus: 'CAN',
  params: [
    {
      id: 'wiper_washer_delay',
      label: 'Задержка стеклоочистителей после омывателя',
      description: 'Пауза между подачей омывающей жидкости и первым взмахом щёток (0.00–2.55 с)',
      section: 'Таймеры и комфорт',
      kind: 'number',
      readSlot: 'r01',
      readByteOffset: 0,
      writeSlot: 'r01',
      writeByteOffset: 0,
      byteLength: 1,
      endianness: 'be',
      scale: 100,
      min: 0,
      max: 2.55,
      step: 0.05,
      decimals: 2,
      unit: 'сек'
    },
    {
      id: 'dome_light_ign_off',
      label: 'Плафон после выключения зажигания',
      description: 'Автоматическое включение плафона освещения салона при выключении Кл. 15',
      section: 'Освещение салона',
      kind: 'boolean',
      readSlot: 'r02',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r02',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'dome_light_off_delay',
      label: 'Задержка выключения плафона салона',
      description: 'Время плавного гашения плафона освещения после закрытия дверей (0–60 с)',
      section: 'Освещение салона',
      kind: 'number',
      readSlot: 'r03',
      readByteOffset: 0,
      writeSlot: 'r03',
      writeByteOffset: 0,
      byteLength: 2,
      endianness: 'le',
      scale: 100,
      min: 0,
      max: 60,
      step: 0.5,
      decimals: 1,
      unit: 'сек'
    },
    {
      id: 'power_save_delay',
      label: 'Задержка режима энергосбережения',
      description:
        'Время до автоматического отключения потребителей салона после выключения зажигания (0–10 мин)',
      section: 'Таймеры и комфорт',
      kind: 'number',
      readSlot: 'r04',
      readByteOffset: 0,
      writeSlot: 'r04',
      writeByteOffset: 0,
      byteLength: 2,
      endianness: 'le',
      scale: 6000,
      min: 0,
      max: 10,
      step: 0.5,
      decimals: 1,
      unit: 'мин'
    },
    {
      id: 'step_unlock',
      label: 'Ступенчатая разблокировка дверей',
      description: 'Раздельное отпирание: сначала дверь водителя, вторым нажатием — все двери',
      section: 'Центральный замок и ЭСП',
      kind: 'boolean',
      readSlot: 'r05',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r05',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'auto_unlock_ign_off',
      label: 'Авторазблокировка дверей при выкл. Кл. 15',
      description: 'Автоматическое отпирание замков дверей после выключения зажигания',
      section: 'Центральный замок и ЭСП',
      kind: 'boolean',
      readSlot: 'r06',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r06',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'auto_windows',
      label: 'Автоматический подъём и опускание стёкол',
      description: 'Режим однократного нажатия («в одно касание») для электростеклоподъёмников',
      section: 'Центральный замок и ЭСП',
      kind: 'boolean',
      readSlot: 'r07',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r07',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    }
  ]
};

export const BCM_CONFIG_SCHEMAS: Readonly<Record<BcmConfigModuleId, BcmConfigSchema>> =
  Object.freeze({
    bcm_41: BCM_PRIORA_SCHEMA,
    bcm_kalina_norma: BCM_KALINA_NORMA_SCHEMA,
    bcm_granta_can: BCM_GRANTA_CAN_SCHEMA
  });

export const BCM_CONFIG_MODULE_IDS: readonly BcmConfigModuleId[] = [
  'bcm_41',
  'bcm_kalina_norma',
  'bcm_granta_can'
];

export function isBcmConfigSupported(
  moduleId: string | null | undefined
): moduleId is BcmConfigModuleId {
  return moduleId === 'bcm_41' || moduleId === 'bcm_kalina_norma' || moduleId === 'bcm_granta_can';
}

export function getBcmConfigSchema(moduleId: string): BcmConfigSchema | undefined {
  return isBcmConfigSupported(moduleId) ? BCM_CONFIG_SCHEMAS[moduleId] : undefined;
}

// ---------- Валидация, декодирование, RMW-кодирование и дифф ----------

export function validateBcmConfigValue(
  param: BcmConfigParamSpec,
  value: BcmConfigValue | undefined
): string | null {
  if (param.kind === 'boolean') {
    if (typeof value !== 'boolean') {
      return `Параметр «${param.label}» должен быть логическим значением`;
    }
    return null;
  }
  if (param.kind === 'enum') {
    if (typeof value !== 'string' || !param.options.some((o) => o.value === value)) {
      const allowed = param.options.map((o) => o.label).join(', ');
      return `Недопустимое значение для «${param.label}» (допустимо: ${allowed})`;
    }
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return `Введите корректное число для «${param.label}»`;
  }
  if (value < param.min - 1e-9 || value > param.max + 1e-9) {
    return `Значение «${param.label}» вне диапазона ${param.min}–${param.max} ${param.unit}`;
  }
  const rawMax = param.byteLength === 1 ? 0xff : 0xffff;
  const rawInt = Math.round(value * param.scale);
  if (rawInt < 0 || rawInt > rawMax) {
    return `Закодированное значение «${param.label}» превышает разрядность поля (${rawMax})`;
  }
  return null;
}

export function validateBcmConfigValues(
  moduleId: BcmConfigModuleId,
  values: BcmConfigValues
): Record<string, string> {
  const schema = BCM_CONFIG_SCHEMAS[moduleId];
  const errors: Record<string, string> = {};
  for (const param of schema.params) {
    const err = validateBcmConfigValue(param, values[param.id]);
    if (err) errors[param.id] = err;
  }
  return errors;
}

export function formatBcmConfigValue(
  param: BcmConfigParamSpec,
  value: BcmConfigValue | undefined
): string {
  if (param.kind === 'boolean') {
    return value ? param.onLabel || 'Вкл' : param.offLabel || 'Выкл';
  }
  if (param.kind === 'enum') {
    const opt = param.options.find((o) => o.value === value);
    return opt ? opt.label : String(value ?? '—');
  }
  const num = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return `${num.toFixed(param.decimals)} ${param.unit}`;
}

export function decodeBcmConfig(
  moduleId: BcmConfigModuleId,
  rawSlots: Record<string, Uint8Array>
): BcmConfigValues {
  const schema = BCM_CONFIG_SCHEMAS[moduleId];
  const values: BcmConfigValues = {};

  for (const param of schema.params) {
    const buf = rawSlots[param.readSlot];
    if (param.kind === 'boolean') {
      if (!buf || param.readByteOffset >= buf.length) {
        throw new Error(
          `Отсутствует слот «${param.readSlot}» (байт ${param.readByteOffset}) для параметра «${param.label}»`
        );
      }
      values[param.id] = (buf[param.readByteOffset] & param.readMask) !== 0;
    } else if (param.kind === 'enum') {
      if (!buf || param.readByteOffset >= buf.length) {
        values[param.id] = param.defaultValue;
      } else {
        const masked = buf[param.readByteOffset] & param.readMask;
        const match = param.options.find((o) => (o.rawBits & param.readMask) === masked);
        values[param.id] = match ? match.value : param.defaultValue;
      }
    } else {
      if (!buf || param.readByteOffset + param.byteLength > buf.length) {
        throw new Error(
          `Отсутствует слот «${param.readSlot}» (${param.byteLength} байт с ${param.readByteOffset}) для параметра «${param.label}»`
        );
      }
      const rawInt = readUintFromBytes(
        buf,
        param.readByteOffset,
        param.byteLength,
        param.endianness
      );
      values[param.id] = roundToDecimals(rawInt / param.scale, param.decimals);
    }
  }

  return values;
}

/**
 * Сравнивает два значения параметра с учётом погрешности округления таймеров.
 */
export function areBcmConfigValuesEqual(
  param: BcmConfigParamSpec,
  a: BcmConfigValue | undefined,
  b: BcmConfigValue | undefined
): boolean {
  if (param.kind === 'number') {
    if (typeof a !== 'number' || typeof b !== 'number') return false;
    return Math.round(a * param.scale) === Math.round(b * param.scale);
  }
  return a === b;
}

/**
 * Безопасное read-modify-write кодирование конфигурации в сырые слоты:
 * - валидирует все значения;
 * - клонирует исходные сырые байты;
 * - модифицирует строго битовые маски / диапазоны целевых параметров,
 *   не затрагивая зарезервированные и неизвестные биты/байты.
 */
export function encodeBcmConfigRmw(
  moduleId: BcmConfigModuleId,
  baseRawSlots: Record<string, Uint8Array>,
  targetValues: BcmConfigValues
): BcmConfigEncodeResult {
  const schema = BCM_CONFIG_SCHEMAS[moduleId];
  const validationErrors = validateBcmConfigValues(moduleId, targetValues);
  const nextRawSlots = cloneRawSlots(baseRawSlots);

  if (Object.keys(validationErrors).length > 0) {
    return {
      nextRawSlots,
      validationErrors,
      changedSlotKeys: [],
      changedParamIds: []
    };
  }

  const currentValues = decodeBcmConfig(moduleId, baseRawSlots);
  const changedParamIds: string[] = [];
  const changedSlotSet = new Set<string>();

  for (const param of schema.params) {
    const nextVal = targetValues[param.id];
    const prevVal = currentValues[param.id];
    const valueChanged = !areBcmConfigValuesEqual(param, prevVal, nextVal);

    if (valueChanged) {
      changedParamIds.push(param.id);
    }

    const slotBuf = nextRawSlots[param.writeSlot];
    if (!slotBuf) {
      throw new Error(`Отсутствует базовый буфер слота «${param.writeSlot}» для RMW-кодирования`);
    }

    if (param.kind === 'boolean') {
      const origByte = slotBuf[param.writeByteOffset] ?? 0;
      const updated = applyBitMaskRmw(origByte, param.writeMask, nextVal ? param.writeMask : 0);
      if (updated !== origByte || valueChanged) {
        slotBuf[param.writeByteOffset] = updated;
        changedSlotSet.add(param.writeSlot);
      }
    } else if (param.kind === 'enum') {
      const opt = param.options.find((o) => o.value === nextVal);
      if (!opt) {
        validationErrors[param.id] = `Недопустимая опция «${String(nextVal)}»`;
        continue;
      }
      const origByte = slotBuf[param.writeByteOffset] ?? 0;
      const updated = applyBitMaskRmw(origByte, param.writeMask, opt.rawBits);
      if (updated !== origByte || valueChanged) {
        slotBuf[param.writeByteOffset] = updated;
        changedSlotSet.add(param.writeSlot);
      }
    } else {
      const numVal = nextVal as number;
      const rawInt = Math.round(numVal * param.scale);
      const prevRawInt = readUintFromBytes(
        slotBuf,
        param.writeByteOffset,
        param.byteLength,
        param.endianness
      );
      if (rawInt !== prevRawInt || valueChanged) {
        writeUintToBytes(
          slotBuf,
          param.writeByteOffset,
          param.byteLength,
          param.endianness,
          rawInt
        );
        changedSlotSet.add(param.writeSlot);
      }
    }
  }

  return {
    nextRawSlots,
    validationErrors,
    changedSlotKeys: Array.from(changedSlotSet),
    changedParamIds
  };
}

export function computeBcmConfigDiff(
  moduleId: BcmConfigModuleId,
  beforeValues: BcmConfigValues,
  afterValues: BcmConfigValues,
  beforeRawSlots?: Record<string, Uint8Array> | null,
  afterRawSlots?: Record<string, Uint8Array> | null
): BcmConfigDiffItem[] {
  const schema = BCM_CONFIG_SCHEMAS[moduleId];
  const diff: BcmConfigDiffItem[] = [];

  for (const param of schema.params) {
    const beforeVal = beforeValues[param.id];
    const afterVal = afterValues[param.id];
    if (areBcmConfigValuesEqual(param, beforeVal, afterVal)) continue;

    const beforeSlot = beforeRawSlots?.[param.writeSlot];
    const afterSlot = afterRawSlots?.[param.writeSlot];
    diff.push({
      paramId: param.id,
      label: param.label,
      beforeValue: beforeVal,
      afterValue: afterVal,
      beforeFormatted: formatBcmConfigValue(param, beforeVal),
      afterFormatted: formatBcmConfigValue(param, afterVal),
      slotKey: param.writeSlot,
      ...(beforeSlot ? { rawBeforeHex: bytesToHexUpper(beforeSlot) } : {}),
      ...(afterSlot ? { rawAfterHex: bytesToHexUpper(afterSlot) } : {})
    });
  }

  return diff;
}

export function buildBcmConfigConfirmText(
  moduleName: string,
  diff: readonly BcmConfigDiffItem[],
  mode: 'write' | 'restore'
): string {
  const header =
    mode === 'restore'
      ? `Восстановить исходную конфигурацию блока «${moduleName}»?\n\nБудут применены изменения (Было → Станет):`
      : `Записать изменения конфигурации в блок «${moduleName}»?\n\nПроверьте список изменений (Было → Станет):`;

  const lines = diff.map((item) => {
    const hexPart =
      item.rawBeforeHex && item.rawAfterHex && item.rawBeforeHex !== item.rawAfterHex
        ? ` [${item.rawBeforeHex} → ${item.rawAfterHex}]`
        : '';
    return `• ${item.label}: ${item.beforeFormatted} → ${item.afterFormatted}${hexPart}`;
  });

  const footer =
    'Условия: зажигание ВКЛ, автомобиль на стоянке (0 км/ч). После записи выполнится автоматическая верификация повторным чтением.';

  return `${header}\n${lines.join('\n')}\n\n${footer}`;
}

// ---------- Протокольный парсинг K-Line и CAN ответов ----------

function cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/[\r\n>]/g, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function isBusFatalError(raw: string | null | undefined): boolean {
  return /CAN\s*ERROR|BUS\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
    String(raw || '')
  );
}

function extractKwpReply(
  rawResp: string | null | undefined,
  reqSid: number,
  expectedSubByte?: number
):
  | { kind: 'positive'; payload: Uint8Array }
  | { kind: 'negative'; nrc: number; rawHex: string }
  | { kind: 'no_data' } {
  const posSid = (reqSid + 0x40) & 0xff;
  const reqSidHex = reqSid.toString(16).toUpperCase().padStart(2, '0');
  const posSidHex = posSid.toString(16).toUpperCase().padStart(2, '0');
  const subHex =
    expectedSubByte !== undefined
      ? expectedSubByte.toString(16).toUpperCase().padStart(2, '0')
      : null;

  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    if (parsed.ok && parsed.payloadBytes.length >= 1) {
      if (parsed.payloadBytes[0] === posSid) {
        if (expectedSubByte === undefined || parsed.payloadBytes[1] === expectedSubByte) {
          return { kind: 'positive', payload: parsed.payloadBytes };
        }
      }
      if (
        parsed.payloadBytes[0] === 0x7f &&
        parsed.payloadBytes[1] === reqSid &&
        parsed.payloadBytes.length >= 3 &&
        parsed.payloadBytes[2] !== 0x78
      ) {
        return {
          kind: 'negative',
          nrc: parsed.payloadBytes[2],
          rawHex: bytesToHexUpper(parsed.payloadBytes.subarray(0, 3))
        };
      }
    }
    return { kind: 'no_data' };
  }

  let clean = cleanHex(stripped);
  clean = clean.replace(new RegExp(`^(?:7F${reqSidHex}78)+`), '');
  if (!clean || clean.length < 2) return { kind: 'no_data' };

  const negMatch = clean.match(new RegExp(`7F${reqSidHex}([0-9A-F]{2})`));
  if (negMatch && negMatch[1] !== '78') {
    const nrc = Number.parseInt(negMatch[1], 16);
    return { kind: 'negative', nrc, rawHex: `7F${reqSidHex}${negMatch[1]}` };
  }

  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean.slice(pos, pos + 2) === posSidHex) {
      if (subHex && clean.slice(pos + 2, pos + 4) !== subHex) continue;
      return { kind: 'positive', payload: hexToUint8Array(clean.slice(pos)) };
    }
  }
  return { kind: 'no_data' };
}

function extractCanReply(
  rawResp: string | null | undefined,
  reqSid: number,
  rxId = '7EF'
):
  | { kind: 'positive'; payload: Uint8Array }
  | { kind: 'pending'; rawHex: string }
  | { kind: 'negative'; nrc: number; rawHex: string }
  | { kind: 'bus_error'; message: string }
  | { kind: 'no_data' } {
  if (isBusFatalError(rawResp)) {
    return { kind: 'bus_error', message: `Ошибка шины CAN: ${String(rawResp || '').trim()}` };
  }
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) {
    return { kind: 'no_data' };
  }
  const reqSidHex = reqSid.toString(16).toUpperCase().padStart(2, '0');
  const posSid = (reqSid + 0x40) & 0xff;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidHex);

  const ordered: Uint8Array[] = [];
  const rxUpper = rxId.toUpperCase();
  const rxVal = parsed.get(rxUpper);
  if (rxVal) ordered.push(rxVal);
  const defVal = parsed.get('DEFAULT');
  if (defVal) ordered.push(defVal);
  for (const [k, v] of parsed.entries()) {
    if (k !== rxUpper && k !== 'DEFAULT') ordered.push(v);
  }

  for (const bytes of ordered) {
    if (bytes.length >= 1 && bytes[0] === posSid) {
      return { kind: 'positive', payload: bytes };
    }
  }
  for (const bytes of ordered) {
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSid) {
      const nrc = bytes[2];
      const rawHex = bytesToHexUpper(bytes.subarray(0, 3));
      if (nrc === 0x78) return { kind: 'pending', rawHex };
      return { kind: 'negative', nrc, rawHex };
    }
  }

  const clean = cleanHex(rawResp);
  const negRe = new RegExp(`7F${reqSidHex}([0-9A-F]{2})`, 'g');
  let sawPending = false;
  let m = negRe.exec(clean);
  while (m) {
    if (m[1] === '78') {
      sawPending = true;
    } else {
      return {
        kind: 'negative',
        nrc: Number.parseInt(m[1], 16),
        rawHex: `7F${reqSidHex}${m[1]}`
      };
    }
    m = negRe.exec(clean);
  }
  if (sawPending) return { kind: 'pending', rawHex: `7F${reqSidHex}78` };
  return { kind: 'no_data' };
}

/**
 * Извлекает начальный байт конфигурации Приоры (write_cfg) из кадра 61 01 <d0..d17>,
 * сохраняя биты комплектации из prevWriteByte (по умолчанию 0x40 = «Норма»).
 */
export function buildPrioraWriteByteFrom2101(d2101: Uint8Array, prevWriteByte = 0x40): number {
  if (d2101.length < 10) {
    throw new Error(`Слишком короткий кадр 61 01 ЦБКЭ Приора (${d2101.length} байт)`);
  }
  const st = d2101[9];
  let cfg = prevWriteByte & 0xc0;
  if (cfg !== 0x40 && cfg !== 0x80) cfg = 0x40;
  if (st & 0x01) cfg |= 0x01;
  if (st & 0x02) cfg |= 0x02;
  if (st & 0x04) cfg |= 0x04;
  if (st & 0x20) cfg |= 0x08;
  if (st & 0x40) cfg |= 0x10;
  if (st & 0x80) cfg |= 0x20;
  return cfg & 0xff;
}

const CAN_GRANTA_SLOTS: readonly { slot: string; ridHex: string; minDataLen: number }[] = [
  { slot: 'r01', ridHex: '0001', minDataLen: 1 },
  { slot: 'r02', ridHex: '0002', minDataLen: 1 },
  { slot: 'r03', ridHex: '0003', minDataLen: 2 },
  { slot: 'r04', ridHex: '0004', minDataLen: 2 },
  { slot: 'r05', ridHex: '0005', minDataLen: 1 },
  { slot: 'r06', ridHex: '0006', minDataLen: 1 },
  { slot: 'r07', ridHex: '0007', minDataLen: 1 }
];

// ---------- Внутренние хелперы чтения/записи внутри открытой сессии ----------

async function sendKlineStep(
  elm: ElmTransportLike,
  mod: NonNullable<ReturnType<typeof VazBodyScanner.getModuleById>>,
  cmdHex: string,
  sentCommands: string[],
  timeoutMs = 1800
): Promise<string> {
  const hdrOk = await VazBodyScanner._setKlineHeaderForCmd(elm, mod, cmdHex);
  if (!hdrOk) {
    throw new Error(`Адаптер не подтвердил заголовок K-Line перед командой ${cmdHex}`);
  }
  sentCommands.push(cmdHex);
  const raw = await elm.send(cmdHex, timeoutMs);
  return String(raw || '');
}

async function sendCanWithPending(
  elm: ElmTransportLike,
  cmdHex: string,
  reqSid: number,
  rxId: string,
  sentCommands: string[],
  delayFn: (ms: number) => Promise<void>,
  pendingDelayMs: number,
  maxPendingRetries: number,
  timeoutMs = 2000
): Promise<Uint8Array> {
  sentCommands.push(cmdHex);
  let raw = String((await elm.send(cmdHex, timeoutMs)) || '');
  for (let attempt = 0; attempt <= maxPendingRetries; attempt++) {
    const reply = extractCanReply(raw, reqSid, rxId);
    if (reply.kind === 'positive') {
      return reply.payload;
    }
    if (reply.kind === 'bus_error') {
      throw new Error(reply.message);
    }
    if (reply.kind === 'negative') {
      throw new Error(
        `Блок отклонил команду ${cmdHex}: ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
      );
    }
    if (reply.kind === 'pending' && attempt < maxPendingRetries) {
      await delayFn(pendingDelayMs);
      sentCommands.push('3E00');
      raw = String((await elm.send('3E00', 1200).catch(() => '')) || '');
      continue;
    }
    throw new Error(`Блок не ответил на команду ${cmdHex}`);
  }
  throw new Error(`Превышено ожидание ответа блока на команду ${cmdHex}`);
}

async function readRawSlotsInSession(
  elm: ElmTransportLike,
  moduleId: BcmConfigModuleId,
  mod: NonNullable<ReturnType<typeof VazBodyScanner.getModuleById>>,
  sentCommands: string[],
  delayFn: (ms: number) => Promise<void>,
  pendingDelayMs: number,
  maxPendingRetries: number,
  prevPrioraWriteByte?: number
): Promise<Record<string, Uint8Array>> {
  if (moduleId === 'bcm_41') {
    const raw = await sendKlineStep(elm, mod, '2101', sentCommands, 1800);
    const reply = extractKwpReply(raw, 0x21, 0x01);
    if (reply.kind === 'negative') {
      throw new Error(
        `ЦБКЭ Приора отклонил чтение 21 01: ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
      );
    }
    if (reply.kind !== 'positive' || reply.payload.length < 12) {
      throw new Error('ЦБКЭ Приора не вернул корректный кадр конфигурации (61 01)');
    }
    const d = reply.payload.subarray(2);
    const writeByte = buildPrioraWriteByteFrom2101(d, prevPrioraWriteByte ?? 0x40);
    return {
      frame_2101: new Uint8Array(d),
      write_cfg: new Uint8Array([writeByte])
    };
  }

  if (moduleId === 'bcm_kalina_norma') {
    const raw = await sendKlineStep(elm, mod, '2130', sentCommands, 1800);
    const reply = extractKwpReply(raw, 0x21, 0x30);
    if (reply.kind === 'negative') {
      throw new Error(
        `ЦБКЭ Калина НОРМА отклонил чтение 21 30: ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
      );
    }
    if (reply.kind !== 'positive' || reply.payload.length < 12) {
      throw new Error('ЦБКЭ Калина НОРМА не вернул корректный кадр конфигурации (61 30)');
    }
    const d = reply.payload.subarray(2);
    return {
      frame_2130: new Uint8Array(d)
    };
  }

  // bcm_granta_can (CAN 7E7/7EF): 31 03 00 01 .. 31 03 00 07
  const rxId = (mod.rxId || mod.tadr || '7EF').toUpperCase();
  const rawSlots: Record<string, Uint8Array> = {};
  for (const item of CAN_GRANTA_SLOTS) {
    const cmd = `3103${item.ridHex}`;
    const payload = await sendCanWithPending(
      elm,
      cmd,
      0x31,
      rxId,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries,
      2000
    );
    const expectedRidHi = Number.parseInt(item.ridHex.slice(0, 2), 16);
    const expectedRidLo = Number.parseInt(item.ridHex.slice(2, 4), 16);
    if (
      payload.length < 4 + item.minDataLen ||
      payload[1] !== 0x03 ||
      payload[2] !== expectedRidHi ||
      payload[3] !== expectedRidLo
    ) {
      throw new Error(`Некорректный формат ответа ЦБКЭ CAN на ${cmd}: ${bytesToHexUpper(payload)}`);
    }
    rawSlots[item.slot] = new Uint8Array(payload.subarray(4));
  }
  return rawSlots;
}

// ---------- Публичные протокольные функции чтения и записи ----------

/**
 * Чтение сырых байтов и декодирование конфигурации ЦБКЭ.
 */
export async function readBcmConfig(
  elm: ElmTransportLike,
  moduleId: BcmConfigModuleId,
  options?: {
    delayFn?: (ms: number) => Promise<void>;
    pendingDelayMs?: number;
    maxPendingRetries?: number;
    prevPrioraWriteByte?: number;
  }
): Promise<BcmConfigReadResult> {
  if (!elm?.isConnected) throw new Error('Адаптер не подключен');
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) throw new Error(`Неизвестный блок ЦБКЭ: ${moduleId}`);

  const delayFn = options?.delayFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pendingDelayMs = options?.pendingDelayMs ?? 300;
  const maxPendingRetries = options?.maxPendingRetries ?? 5;
  const sentCommands: string[] = [];

  const alive = await VazBodyScanner._initTarget(elm, mod);
  if (!alive) {
    await VazBodyScanner._closeTarget(elm, mod);
    throw new Error(
      `Блок «${mod.shortName}» (${VazBodyScanner.getModuleAddressLabel(mod)}) не ответил на инициализацию`
    );
  }

  try {
    const rawSlots = await readRawSlotsInSession(
      elm,
      moduleId,
      mod,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries,
      options?.prevPrioraWriteByte
    );
    const values = decodeBcmConfig(moduleId, rawSlots);
    return {
      moduleId,
      rawSlots,
      rawHexSlots: rawSlotsToHexMap(rawSlots),
      values,
      readAt: Date.now(),
      sentCommands
    };
  } finally {
    await VazBodyScanner._closeTarget(elm, mod);
  }
}

/**
 * Безопасная read-modify-write запись конфигурации ЦБКЭ с обязательной верификацией
 * повторным чтением блока и сравнением записанных значений/байтов.
 */
export async function writeBcmConfig(
  elm: ElmTransportLike,
  moduleId: BcmConfigModuleId,
  baseRawSlots: Record<string, Uint8Array>,
  targetValues: BcmConfigValues,
  options?: BcmConfigWriteOptions
): Promise<BcmConfigWriteResult> {
  if (!elm?.isConnected) throw new Error('Адаптер не подключен');
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) throw new Error(`Неизвестный блок ЦБКЭ: ${moduleId}`);

  const encoded = encodeBcmConfigRmw(moduleId, baseRawSlots, targetValues);
  const errorMessages = Object.values(encoded.validationErrors);
  if (errorMessages.length > 0) {
    throw new Error(`Ошибка валидации конфигурации: ${errorMessages[0]}`);
  }

  const schema = BCM_CONFIG_SCHEMAS[moduleId];
  const delayFn = options?.delayFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const verifyDelayMs = options?.verifyDelayMs ?? 150;
  const pendingDelayMs = options?.pendingDelayMs ?? 300;
  const maxPendingRetries = options?.maxPendingRetries ?? 5;
  const sentCommands: string[] = [];

  const alive = await VazBodyScanner._initTarget(elm, mod);
  if (!alive) {
    await VazBodyScanner._closeTarget(elm, mod);
    throw new Error(
      `Блок «${mod.shortName}» (${VazBodyScanner.getModuleAddressLabel(mod)}) не ответил на инициализацию`
    );
  }

  try {
    if (moduleId === 'bcm_41') {
      const cfgByte = encoded.nextRawSlots.write_cfg?.[0];
      if (cfgByte === undefined) {
        throw new Error('Отсутствует целевой байт конфигурации ЦБКЭ Приора');
      }
      const cfgHex = cfgByte.toString(16).toUpperCase().padStart(2, '0');
      await sendKlineStep(elm, mod, '3E', sentCommands, 1200);

      const rawReset = await sendKlineStep(elm, mod, '31040000', sentCommands, 1800);
      const resetReply = extractKwpReply(rawReset, 0x31);
      if (resetReply.kind === 'negative') {
        throw new Error(
          `ЦБКЭ Приора отклонил подготовку записи (31 04 00 00): ${decodeUdsNrc(resetReply.nrc)} (${resetReply.rawHex})`
        );
      }
      if (resetReply.kind !== 'positive') {
        throw new Error('ЦБКЭ Приора не подтвердил подготовку записи (31 04 00 00)');
      }

      const writeCmd = `310400${cfgHex}`;
      const rawWrite = await sendKlineStep(elm, mod, writeCmd, sentCommands, 2000);
      const writeReply = extractKwpReply(rawWrite, 0x31);
      if (writeReply.kind === 'negative') {
        throw new Error(
          `ЦБКЭ Приора отклонил запись (${writeCmd}): ${decodeUdsNrc(writeReply.nrc)} (${writeReply.rawHex})`
        );
      }
      if (writeReply.kind !== 'positive') {
        throw new Error(`ЦБКЭ Приора не подтвердил запись конфигурации (${writeCmd})`);
      }
    } else if (moduleId === 'bcm_kalina_norma') {
      const paramsToWrite = options?.forceWriteAll
        ? schema.params
        : schema.params.filter((p) => encoded.changedParamIds.includes(p.id));

      for (const param of paramsToWrite) {
        const val = Boolean(targetValues[param.id]);
        const cmd = val ? param.writeCmdOn : param.writeCmdOff;
        if (!cmd) continue;
        await sendKlineStep(elm, mod, '3E', sentCommands, 1200);
        const rawWrite = await sendKlineStep(elm, mod, cmd, sentCommands, 1800);
        const reply = extractKwpReply(rawWrite, 0x3b);
        if (reply.kind === 'negative') {
          throw new Error(
            `ЦБКЭ Калина НОРМА отклонил запись «${param.label}» (${cmd}): ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
          );
        }
        if (reply.kind !== 'positive') {
          throw new Error(`ЦБКЭ Калина НОРМА не подтвердил запись «${param.label}» (${cmd})`);
        }
      }
    } else {
      // bcm_granta_can: 31 01 00 0N <rmwData>
      const rxId = (mod.rxId || mod.tadr || '7EF').toUpperCase();
      const slotsToWrite = options?.forceWriteAll
        ? CAN_GRANTA_SLOTS
        : CAN_GRANTA_SLOTS.filter((s) => encoded.changedSlotKeys.includes(s.slot));

      for (const item of slotsToWrite) {
        const dataBuf = encoded.nextRawSlots[item.slot];
        if (!dataBuf) continue;
        const cmd = `3101${item.ridHex}${bytesToHexUpper(dataBuf)}`;
        const payload = await sendCanWithPending(
          elm,
          cmd,
          0x31,
          rxId,
          sentCommands,
          delayFn,
          pendingDelayMs,
          maxPendingRetries,
          2000
        );
        if (payload.length < 2 || payload[1] !== 0x01) {
          throw new Error(
            `Неожиданный ответ ЦБКЭ CAN на запись ${cmd}: ${bytesToHexUpper(payload)}`
          );
        }
      }
    }

    // Верификация после записи: пауза и повторное чтение из блока
    if (verifyDelayMs > 0) {
      await delayFn(verifyDelayMs);
    }

    const prioraWriteByte = moduleId === 'bcm_41' ? encoded.nextRawSlots.write_cfg?.[0] : undefined;
    const verifiedRawSlots = await readRawSlotsInSession(
      elm,
      moduleId,
      mod,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries,
      prioraWriteByte
    );
    const verifiedValues = decodeBcmConfig(moduleId, verifiedRawSlots);

    const mismatches: BcmConfigMismatch[] = [];
    for (const param of schema.params) {
      if (param.verifiable === false) continue;
      const expected = targetValues[param.id];
      const actual = verifiedValues[param.id];
      if (!areBcmConfigValuesEqual(param, expected, actual)) {
        mismatches.push({
          paramId: param.id,
          label: param.label,
          expected: formatBcmConfigValue(param, expected),
          actual: formatBcmConfigValue(param, actual)
        });
      }
    }

    // Дополнительная побайтная проверка для CAN слотов, которые записывались
    if (moduleId === 'bcm_granta_can') {
      const slotsChecked = options?.forceWriteAll
        ? CAN_GRANTA_SLOTS
        : CAN_GRANTA_SLOTS.filter((s) => encoded.changedSlotKeys.includes(s.slot));
      for (const item of slotsChecked) {
        const expectedHex = bytesToHexUpper(encoded.nextRawSlots[item.slot] || new Uint8Array(0));
        const actualHex = bytesToHexUpper(verifiedRawSlots[item.slot] || new Uint8Array(0));
        if (expectedHex !== actualHex) {
          const alreadyReported = mismatches.some((m) => {
            const p = schema.params.find((sp) => sp.id === m.paramId);
            return p?.writeSlot === item.slot;
          });
          if (!alreadyReported) {
            mismatches.push({
              paramId: item.slot,
              label: `Слот ${item.ridHex}`,
              expected: expectedHex,
              actual: actualHex
            });
          }
        }
      }
    }

    const verified = mismatches.length === 0;
    return {
      ok: true,
      verified,
      moduleId,
      writtenRawSlots: encoded.nextRawSlots,
      writtenHexSlots: rawSlotsToHexMap(encoded.nextRawSlots),
      verifiedRawSlots,
      verifiedHexSlots: rawSlotsToHexMap(verifiedRawSlots),
      verifiedValues,
      mismatches,
      sentCommands,
      ...(verified
        ? {}
        : {
            error: `Запись выполнена, но верификация выявила расхождения (${mismatches.length})`
          })
    };
  } finally {
    await VazBodyScanner._closeTarget(elm, mod);
  }
}
