/**
 * Бинарные и KWP2000 хелперы, расчёт производных метрик и кодеки RCO для ранних ЭБУ ВАЗ.
 */

import type { TelemetryData } from '../../types';
import {
  bytesToAscii as _bytesToAscii,
  bytesToMacCyrillic as _bytesToMacCyrillic,
  cleanElmHex as _cleanHex,
  formatDtc2Bytes as _formatDtc2Bytes,
  hexToBytes as _hexToBytes,
  isAtOk as _isAtOk,
  round1 as _round1,
  round2 as _round2,
  round3 as _round3,
  s8 as _s8,
  stripLeadingPending78 as _stripLeadingPending78,
  u16beBytes as _u16be,
  u16leBytes as _u16le
} from '../hex-utils';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from '../kwp-frame';

export {
  _bytesToAscii,
  _bytesToMacCyrillic,
  _cleanHex,
  _formatDtc2Bytes,
  _hexToBytes,
  _isAtOk,
  _round1,
  _round2,
  _round3,
  _s8,
  _stripLeadingPending78,
  _u16be,
  _u16le
};

function _findPositiveSidAtStart(clean: string, sidHex: string): number {
  if (!clean || clean.length < 2 || clean.startsWith('7F')) return -1;
  // Защита от рассинхрона: если ответ явно начинается с телеметрии 6101/6103, а мы ждём другой SID (70/51/54/58/5A),
  // не ищем случайное совпадение байта внутри чужого кадра.
  if (sidHex !== '61' && (clean.startsWith('6101') || clean.startsWith('6103'))) {
    return -1;
  }
  if (clean.startsWith(sidHex)) return 0;
  // Допускаем короткий KWP-заголовок ответа (до 8 байт = 16 hex-символов) на чётной границе,
  // но не произвольное совпадение в середине полезной нагрузки.
  const maxOffset = Math.min(clean.length - 2, 16);
  for (let pos = 2; pos <= maxOffset; pos += 2) {
    if (sidHex !== '61' && (clean.startsWith('6101', pos) || clean.startsWith('6103', pos))) {
      return -1;
    }
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      return pos;
    }
  }
  return -1;
}

export function _extractPayload(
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
  if (looksLikeKwpHeaderedFrame(stripped)) {
    const parsed = parseKwpFrame(stripped);
    if (parsed.ok && parsed.payloadBytes.length >= minLen) {
      return parsed.payloadBytes[0] === positiveSidByte ? parsed.payloadBytes : null;
    }
  }

  let clean = _cleanHex(stripped);
  if (positiveSidByte >= 0x40) {
    const reqSidHex = (positiveSidByte - 0x40).toString(16).toUpperCase().padStart(2, '0');
    clean = _stripLeadingPending78(clean, reqSidHex);
  }
  if (!clean || clean.length < minLen * 2 || clean.startsWith('7F')) return null;
  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  const pos = _findPositiveSidAtStart(clean, sidHex);
  if (pos === -1) return null;
  const payload = _hexToBytes(clean.slice(pos));
  return payload.length >= minLen ? payload : null;
}

export function _hasPositiveSid(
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
  const target = positiveSidHex.toUpperCase().padStart(2, '0');
  return _findPositiveSidAtStart(clean, target) !== -1;
}

export function _checkNegativeResponse(
  rawResp: string | null | undefined,
  reqSidHex: string
): string | null {
  const reqSidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const posSidNum = (reqSidNum + 0x40) & 0xff;
  const posSidHex = posSidNum.toString(16).toUpperCase().padStart(2, '0');

  const { text: stripped } = stripDataErrorTail(rawResp);
  if (looksLikeKwpHeaderedFrame(stripped)) {
    const parsed = parseKwpFrame(rawResp);
    if (parsed.ok && parsed.payloadBytes.length >= 1) {
      const p = parsed.payloadBytes;
      if (p[0] === posSidNum) return null;
      if (p[0] === 0x7f && p[1] === reqSidNum && p.length >= 3 && p[2] !== 0x78) {
        return p[2].toString(16).toUpperCase().padStart(2, '0');
      }
      if (!(p[0] === 0x7f && p.length >= 3 && p[2] === 0x78)) {
        return null;
      }
    }
  }

  const clean = _stripLeadingPending78(_cleanHex(stripped), reqSidUpper);
  if (clean.length < 6 || clean.startsWith(posSidHex)) return null;
  const prefix = `7F${reqSidUpper}`;
  if (clean.startsWith(prefix)) {
    const nrc = clean.slice(4, 6);
    return nrc === '78' ? null : nrc;
  }
  if (clean.length <= 18) {
    for (let pos = 0; pos + 5 < clean.length; pos += 2) {
      if (clean.slice(pos, pos + 4) === prefix) {
        const nrc = clean.slice(pos + 4, pos + 6);
        if (nrc === '78') continue;
        return nrc;
      }
    }
  }
  return null;
}

export function _computeDerivedEngineMetrics(d: TelemetryData): void {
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

export const RCO_MIN = -0.5;
export const RCO_MAX = 0.5;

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
