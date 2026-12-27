/**
 * Бинарные и ISO-TP / UDS хелперы разбора ответов и негативных кодов (NRC) для CAN-ЭБУ ВАЗ.
 */

import {
  bytesToAscii,
  bytesToHex,
  extractUdsNrcFromText,
  formatDtc2Bytes,
  round1,
  round2,
  round3,
  s8,
  s16beBytes,
  u16beBytes
} from '../hex-utils';
import { IsoTpParser } from '../obd2';

export {
  bytesToHex as _bytesToHex,
  formatDtc2Bytes as _formatDtc2Bytes,
  round1 as _round1,
  round2 as _round2,
  round3 as _round3,
  s8 as _s8,
  s16beBytes as _s16be,
  u16beBytes as _u16be
};

export function _decodeAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start >= bytes.length) return '';
  return bytesToAscii(bytes, start, start + len);
}

export function _extractUdsPayload(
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

export function _extractNegativeResponse(
  rawResp: string | null | undefined,
  expectedReqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const reqSidUpper = expectedReqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidUpper);
  for (const bytes of parsed.values()) {
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSidNum && bytes[2] !== 0x78) {
      return {
        sid: bytes[1],
        nrc: bytes[2],
        rawHex: bytesToHex(bytes.subarray(0, 3))
      };
    }
  }
  return extractUdsNrcFromText(rawResp, reqSidUpper);
}

export function _hasResponsePending78(
  rawResp: string | null | undefined,
  reqSidHex: string
): boolean {
  const clean = String(rawResp || '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  return clean.includes(`7F${reqSidHex.toUpperCase()}78`);
}

export function _isBgHandoffError(err: unknown): boolean {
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
