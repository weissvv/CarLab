/**
 * Бинарные утилиты, разбор KWP-кадров, детектор 7F xx 33 (SecurityAccessDenied)
 * и вычисление производных метрик двигателя для протокола Микас.
 */

import type { TelemetryData } from '../../types';
import {
  bytesToAscii as _bytesToAscii,
  cleanElmHex as _cleanHex,
  formatDtc2Bytes as _formatDtc2Bytes,
  hexToBytes as _hexToBytes,
  isAtOk as _isAtOk,
  round1 as _round1,
  round2 as _round2,
  round3 as _round3,
  s16beBytes as _s16be,
  s16leBytes as _s16le,
  stripLeadingPending78 as _stripLeadingPending78,
  u16beBytes as _u16be,
  u16leBytes as _u16le,
  u32leBytes as _u32le
} from '../hex-utils';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from '../kwp-frame';
import type { KwpSecurityAccessCheck } from './catalog';

export {
  _bytesToAscii,
  _cleanHex,
  _formatDtc2Bytes,
  _hexToBytes,
  _isAtOk,
  _round1,
  _round2,
  _round3,
  _s16be,
  _s16le,
  _stripLeadingPending78,
  _u16be,
  _u16le,
  _u32le
};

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
  if (!clean || clean.length < 2 || clean.startsWith('7F')) return false;
  const target = positiveSidHex.toUpperCase().padStart(2, '0');
  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === target[0] && clean[pos + 1] === target[1]) {
      return true;
    }
  }
  return false;
}

const MIKAS_POSITIVE_KWP_SIDS = new Set([
  '50',
  '51',
  '54',
  '58',
  '5A',
  '61',
  '62',
  '63',
  '70',
  '71',
  '7B',
  '7E',
  'C1',
  'C2'
]);

/**
 * Распознаёт негативный ответ KWP2000 `7F <SID> 33` (SecurityAccessDenied).
 * Игнорирует случайные совпадения байтов `7F xx 33` внутри валидных положительных кадров телеметрии.
 */
export function detectKwpSecurityAccessDenied(
  rawResp: string | null | undefined
): KwpSecurityAccessCheck | null {
  const { text: stripped } = stripDataErrorTail(rawResp);
  if (looksLikeKwpHeaderedFrame(stripped)) {
    const parsed = parseKwpFrame(rawResp);
    if (parsed.ok && parsed.payloadBytes.length >= 1) {
      const p = parsed.payloadBytes;
      if (p[0] === 0x7f && p.length >= 3 && p[2] === 0x33) {
        const sid = p[1].toString(16).toUpperCase().padStart(2, '0');
        return {
          denied: true,
          serviceHex: sid,
          nrcHex: '33',
          message: `ЭБУ Микас вернул 7F ${sid} 33 (SecurityAccessDenied): прошивка защищена закрытым доступом безопасности, сервис 0x${sid} недоступен без заводского ключа.`
        };
      }
      if (!(p[0] === 0x7f && p.length >= 3 && p[2] === 0x78)) {
        return null;
      }
    }
  }

  let clean = _cleanHex(stripped);
  clean = clean.replace(/^(?:7F[0-9A-F]{2}78)+/, '');
  if (clean.length < 6) return null;
  if (clean.startsWith('7F')) {
    const sid = clean.slice(2, 4);
    const nrc = clean.slice(4, 6);
    if (nrc === '33') {
      return {
        denied: true,
        serviceHex: sid,
        nrcHex: '33',
        message: `ЭБУ Микас вернул 7F ${sid} 33 (SecurityAccessDenied): прошивка защищена закрытым доступом безопасности, сервис 0x${sid} недоступен без заводского ключа.`
      };
    }
    return null;
  }
  if (MIKAS_POSITIVE_KWP_SIDS.has(clean.slice(0, 2)) || clean.length > 18) {
    return null;
  }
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

export function _extractNegativeNrc(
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

export function _computeDerivedMetrics(d: TelemetryData): void {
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
