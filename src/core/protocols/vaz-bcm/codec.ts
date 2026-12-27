/**
 * Битовые RMW-утилиты, валидация, декодирование, кодирование и дифф конфигурации ЦБКЭ.
 */

import {
  BCM_CONFIG_SCHEMAS,
  type BcmConfigDiffItem,
  type BcmConfigEncodeResult,
  type BcmConfigModuleId,
  type BcmConfigParamSpec,
  type BcmConfigValue,
  type BcmConfigValues
} from './schemas';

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
