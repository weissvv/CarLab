/**
 * Бинарные и ISO-TP / UDS хелперы разбора ответов и негативных кодов (NRC) для CAN-ЭБУ ВАЗ.
 */

import { extractCanNegativeResponse, extractCanPayload } from '../can-codec';
import {
  bytesToAscii,
  formatDtc2Bytes,
  round1,
  round2,
  round3,
  s8,
  s16beBytes,
  u16beBytes
} from '../hex-utils';

export {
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
  return extractCanPayload(rawOrBytes, expectedReqSidHex, expectedRespSid, {
    sub1: expectedDidHi,
    sub2: expectedDidLo,
    preferredRxId: '7E8',
    onWarn
  });
}

export function _extractNegativeResponse(
  rawResp: string | null | undefined,
  expectedReqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  return extractCanNegativeResponse(rawResp, expectedReqSidHex);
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
