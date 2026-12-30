/**
 * Чистый парсер кадров KWP2000 (ISO 14230) с заголовками (`AT H1`) и проверкой КС.
 * Поддерживает:
 *  - Формат с явной длиной: `80 <DST> <SRC> <LEN> <DATA...> <CS>`
 *  - Формат с длиной в первом байте: `8x <DST> <SRC> <DATA...> <CS>` (`0x81..0xBF`, LEN = fmt - 0x80)
 *  - Проверку контрольной суммы `sum(header + data) & 0xFF`
 *  - Очистку ведущего мусорного байта `FF` (idle K-Line) и хвоста `<DATA ERROR`
 *  - Детектор `STOPPED` и детектор рассинхрона ответа (для авто-фолбэка на `AT H1`)
 */

import type { ElmTransportLike } from '../types';

export type KwpFrameErrorCode =
  | 'EMPTY'
  | 'INVALID_HEX'
  | 'INVALID_FORMAT_BYTE'
  | 'INVALID_LENGTH'
  | 'TRUNCATED'
  | 'CHECKSUM_MISMATCH';

export interface KwpFrameParseResult {
  ok: boolean;
  payloadHex: string;
  payloadBytes: Uint8Array;
  formatByte?: number;
  dst?: number;
  src?: number;
  declaredLen?: number;
  checksumValid: boolean | null;
  hadDataError: boolean;
  strippedLeadingFf: boolean;
  error?: KwpFrameErrorCode;
}

const ELM_STATUS_TOKEN_RE =
  /(?:NO\s*DATA|NODATA|BUS\s*ERROR|BUSERROR|BUS\s*BUSY|BUSBUSY|BUS\s*INIT|BUSINIT|CAN\s*ERROR|CANERROR|FB\s*ERROR|FBERROR|UNABLE\s*TO\s*CONNECT|UNABLETOCONNECT|STOPPED|BUFFER\s*FULL|LV\s*RESET|ELM327|ERROR|\?|^OK$)/i;

const DATA_ERROR_TAIL_RE = /<\s*DATA\s*ERROR[\s\S]*$/i;

export function hasStoppedToken(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return /\bSTOPPED\b/i.test(String(raw));
}

export function stripDataErrorTail(raw: string | null | undefined): {
  text: string;
  hadDataError: boolean;
} {
  const src = String(raw || '');
  if (!DATA_ERROR_TAIL_RE.test(src)) {
    return { text: src, hadDataError: false };
  }
  return {
    text: src.replace(DATA_ERROR_TAIL_RE, '').trim(),
    hadDataError: true
  };
}

export function computeKwpChecksum(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) {
    sum = (sum + bytes[i]) & 0xff;
  }
  return sum;
}

function isHexString(str: string): boolean {
  if (!str || str.length % 2 !== 0) return false;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 70);
    if (!ok) return false;
  }
  return true;
}

function bytesToHex(bytes: Uint8Array): string {
  const HEX = '0123456789ABCDEF';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += HEX.charAt((b >> 4) & 0x0f) + HEX.charAt(b & 0x0f);
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const len = hex.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function sanitizeKwpRawToHex(raw: string | null | undefined): {
  hex: string;
  hadDataError: boolean;
  strippedLeadingFf: boolean;
} {
  const { text, hadDataError } = stripDataErrorTail(raw);
  let hex = text
    .replace(/SEARCHING\.+/gi, '')
    .replace(/BUS\s*INIT\s*:?\s*\.*OK/gi, '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();

  let strippedLeadingFf = false;
  while (hex.length > 2 && hex.startsWith('FF')) {
    hex = hex.slice(2);
    strippedLeadingFf = true;
  }

  return { hex, hadDataError, strippedLeadingFf };
}

function parseSingleFrameAt(
  bytes: Uint8Array,
  offset: number,
  hadDataError: boolean,
  strippedLeadingFf: boolean
): { result: KwpFrameParseResult; nextOffset: number } {
  const remaining = bytes.length - offset;
  if (remaining < 4) {
    return {
      result: {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        checksumValid: null,
        hadDataError,
        strippedLeadingFf,
        error: 'TRUNCATED'
      },
      nextOffset: bytes.length
    };
  }

  const fmt = bytes[offset];
  let headerLen: number;
  let declaredLen: number;

  if (fmt === 0x80) {
    headerLen = 4;
    declaredLen = bytes[offset + 3];
  } else if (fmt >= 0x81 && fmt <= 0xbf) {
    headerLen = 3;
    declaredLen = fmt - 0x80;
  } else {
    return {
      result: {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        formatByte: fmt,
        checksumValid: null,
        hadDataError,
        strippedLeadingFf,
        error: 'INVALID_FORMAT_BYTE'
      },
      nextOffset: bytes.length
    };
  }

  if (declaredLen < 1) {
    return {
      result: {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        formatByte: fmt,
        dst: bytes[offset + 1],
        src: bytes[offset + 2],
        declaredLen,
        checksumValid: null,
        hadDataError,
        strippedLeadingFf,
        error: 'INVALID_LENGTH'
      },
      nextOffset: bytes.length
    };
  }

  const dst = bytes[offset + 1];
  const src = bytes[offset + 2];
  const minNoCs = headerLen + declaredLen;

  if (remaining < minNoCs) {
    return {
      result: {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        formatByte: fmt,
        dst,
        src,
        declaredLen,
        checksumValid: null,
        hadDataError,
        strippedLeadingFf,
        error: 'TRUNCATED'
      },
      nextOffset: bytes.length
    };
  }

  let checksumValid: boolean | null = null;
  let consumed = minNoCs;

  if (remaining >= minNoCs + 1) {
    const expectedCs = computeKwpChecksum(bytes, offset, offset + minNoCs);
    const actualCs = bytes[offset + minNoCs];
    if (actualCs !== expectedCs) {
      return {
        result: {
          ok: false,
          payloadHex: '',
          payloadBytes: new Uint8Array(0),
          formatByte: fmt,
          dst,
          src,
          declaredLen,
          checksumValid: false,
          hadDataError,
          strippedLeadingFf,
          error: 'CHECKSUM_MISMATCH'
        },
        nextOffset: bytes.length
      };
    }
    checksumValid = true;
    consumed = minNoCs + 1;
  }

  if (hadDataError && checksumValid !== true) {
    return {
      result: {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        formatByte: fmt,
        dst,
        src,
        declaredLen,
        checksumValid,
        hadDataError,
        strippedLeadingFf,
        error: 'TRUNCATED'
      },
      nextOffset: bytes.length
    };
  }

  const payloadBytes = bytes.slice(offset + headerLen, offset + headerLen + declaredLen);
  return {
    result: {
      ok: true,
      payloadHex: bytesToHex(payloadBytes),
      payloadBytes,
      formatByte: fmt,
      dst,
      src,
      declaredLen,
      checksumValid,
      hadDataError,
      strippedLeadingFf
    },
    nextOffset: offset + consumed
  };
}

/**
 * Разбирает один или несколько последовательных KWP2000-кадров с заголовками (`AT H1`).
 */
export function parseKwpFrames(raw: string | null | undefined): KwpFrameParseResult[] {
  const { hex, hadDataError, strippedLeadingFf } = sanitizeKwpRawToHex(raw);
  if (!hex) {
    return [
      {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        checksumValid: null,
        hadDataError,
        strippedLeadingFf,
        error: 'EMPTY'
      }
    ];
  }
  if (!isHexString(hex)) {
    return [
      {
        ok: false,
        payloadHex: '',
        payloadBytes: new Uint8Array(0),
        checksumValid: null,
        hadDataError,
        strippedLeadingFf,
        error: 'INVALID_HEX'
      }
    ];
  }

  const bytes = hexToBytes(hex);
  const frames: KwpFrameParseResult[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    let localStrippedFf = offset === 0 ? strippedLeadingFf : false;
    while (offset < bytes.length - 1 && bytes[offset] === 0xff) {
      offset++;
      localStrippedFf = true;
    }
    const { result, nextOffset } = parseSingleFrameAt(bytes, offset, hadDataError, localStrippedFf);
    frames.push(result);
    if (!result.ok || nextOffset <= offset) {
      break;
    }
    offset = nextOffset;
  }

  return frames;
}

/**
 * Разбирает KWP2000-кадр с заголовками (`AT H1`) и возвращает финальный полезный кадр
 * (автоматически пропуская ведущие кадры ожидания `7F <SID> 78` ResponsePending, если за ними идёт ответ).
 */
export function parseKwpFrame(raw: string | null | undefined): KwpFrameParseResult {
  const frames = parseKwpFrames(raw);
  if (frames.length === 1) return frames[0];

  // Если пришло несколько склеенных кадров (например, 7F xx 78 + основной ответ), берём последний валидный не-78 кадр
  const validNonPending = frames.filter(
    (f) =>
      f.ok &&
      !(f.payloadBytes.length === 3 && f.payloadBytes[0] === 0x7f && f.payloadBytes[2] === 0x78)
  );
  if (validNonPending.length > 0) {
    return validNonPending[validNonPending.length - 1];
  }
  // Если все кадры были 7F xx 78 (или последний битый) — возвращаем последний результат
  return frames[frames.length - 1];
}

/**
 * Проверяет, имеет ли сырой ответ признаки KWP-заголовка (`80..BF`, опционально после `FF`).
 */
export function looksLikeKwpHeaderedFrame(raw: string | null | undefined): boolean {
  const { hex } = sanitizeKwpRawToHex(raw);
  if (hex.length < 8 || !isHexString(hex)) return false;
  const fmt = Number.parseInt(hex.slice(0, 2), 16);
  return fmt >= 0x80 && fmt <= 0xbf;
}

/**
 * Определяет рассинхрон ответа при выключенных заголовках (`AT H0`):
 * возвращает `true`, если ответ представляет собой не-`7F` hex-данные, у которых первый байт != `reqSid + 0x40`.
 * Текстовые статусы ELM327 (`NO DATA`, `STOPPED`, `BUS ERROR`, `OK`, `?`) и отрицательные ответы `7F` рассинхроном не считаются.
 */
export function isDesyncResponseForRequest(
  raw: string | null | undefined,
  reqSidHex: string
): boolean {
  if (!raw || !reqSidHex) return false;
  const sidByte = Number.parseInt(String(reqSidHex).trim().slice(0, 2), 16);
  if (!Number.isFinite(sidByte)) return false;

  const { text } = stripDataErrorTail(raw);
  const preTrimmed = text
    .replace(/SEARCHING\.+/gi, '')
    .replace(/BUS\s*INIT\s*:?\s*\.*OK/gi, '')
    .replace(/>/g, '')
    .trim();
  if (!preTrimmed) return false;
  if (ELM_STATUS_TOKEN_RE.test(preTrimmed)) return false;

  let clean = preTrimmed.replace(/[\s\r\n]/g, '').toUpperCase();
  if (!clean) return false;

  // Убираем ведущие кадры ожидания 7F <reqSid> 78
  const sidNorm = sidByte.toString(16).toUpperCase().padStart(2, '0');
  const pendingRe = new RegExp(`^(?:7F${sidNorm}78)+`);
  clean = clean.replace(pendingRe, '');
  if (!clean) return false;

  if (!isHexString(clean) || clean.length < 2) return false;

  const firstByte = Number.parseInt(clean.slice(0, 2), 16);
  if (firstByte === 0x7f) return false;

  const expectedPosSid = (sidByte + 0x40) & 0xff;
  return firstByte !== expectedPosSid;
}

export const BUSY_RETRY_DEFAULT_MAX_RETRIES = 2;
export const BUSY_RETRY_DEFAULT_DELAY_MS = 180;

const BUSY21_NOISE_RE = /^(?:SEARCHING\.*|BUS\s*INIT\s*:?\s*\.*OK)$/i;
const BUSY21_PLAIN_RE = /^7F([0-9A-F]{2})21$/;
const BUSY21_KWP_SHORT_RE = /^83[0-9A-F]{4}7F([0-9A-F]{2})21[0-9A-F]{2}$/;
const BUSY21_KWP_EXT_RE = /^80[0-9A-F]{4}037F([0-9A-F]{2})21[0-9A-F]{2}$/;
const BUSY21_CAN11_RE = /^[0-7][0-9A-F]{2}037F([0-9A-F]{2})21(?:[0-9A-F]{2}){0,4}$/;
const BUSY21_CAN29_RE = /^[01][0-9A-F]{7}037F([0-9A-F]{2})21(?:[0-9A-F]{2}){0,4}$/;
const BUSY21_PLAIN_SF_RE = /^037F([0-9A-F]{2})21(?:[0-9A-F]{2}){0,4}$/;

/**
 * Определяет отрицательный ответ `7F <SID> 21` (BusyRepeatRequest, ISO 14230 / ISO 14229)
 * в плоском (AT H0), KWP-заголовочном (AT H1) или CAN ISO-TP SF формате.
 * Возвращает `false`, если за `7F xx 21` уже присутствует иной ответ.
 */
export function isBusyRepeatRequest21(raw: string | null | undefined, reqSidHex?: string): boolean {
  if (!raw) return false;
  const expectedSid = reqSidHex
    ? String(reqSidHex).replace(/\s+/g, '').slice(0, 2).toUpperCase()
    : '';
  const { text } = stripDataErrorTail(raw);
  const lines = text
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;

  let matched = false;
  for (const line of lines) {
    if (BUSY21_NOISE_RE.test(line)) continue;
    let compact = line.replace(/\s+/g, '').toUpperCase();
    if (!compact) continue;
    while (compact.length > 6 && compact.startsWith('FF')) {
      compact = compact.slice(2);
    }
    const m =
      compact.match(BUSY21_PLAIN_RE) ||
      compact.match(BUSY21_KWP_SHORT_RE) ||
      compact.match(BUSY21_KWP_EXT_RE) ||
      compact.match(BUSY21_CAN11_RE) ||
      compact.match(BUSY21_CAN29_RE) ||
      compact.match(BUSY21_PLAIN_SF_RE);
    if (!m) return false;
    if (expectedSid && m[1] !== expectedSid) return false;
    matched = true;
  }
  return matched;
}

export interface BusyRetryOptions {
  maxRetries?: number;
  retryDelayMs?: number;
  reqSidHex?: string;
  delayFn?: (ms: number) => Promise<void>;
}

/**
 * Мягкий повтор KWP/UDS-запроса (1–2 попытки с паузой ~180 мс) при получении NRC `0x21` (`7F xx 21` BusyRepeatRequest).
 */
export async function sendWithBusyRetry(
  elm: ElmTransportLike,
  cmd: string,
  timeoutMs = 1200,
  options?: BusyRetryOptions
): Promise<string> {
  const maxRetries = Math.max(0, options?.maxRetries ?? BUSY_RETRY_DEFAULT_MAX_RETRIES);
  const retryDelayMs = Math.max(0, options?.retryDelayMs ?? BUSY_RETRY_DEFAULT_DELAY_MS);
  const delayFn =
    options?.delayFn ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
  const cleanCmd = String(cmd || '')
    .replace(/\s+/g, '')
    .toUpperCase();
  const reqSidHex =
    options?.reqSidHex ?? (/^[0-9A-F]{2}/.test(cleanCmd) ? cleanCmd.slice(0, 2) : '');

  let resp = await elm.send(cmd, timeoutMs);
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (!elm.isConnected || !isBusyRepeatRequest21(resp, reqSidHex)) {
      return resp;
    }
    elm.log(
      'warn',
      `ЭБУ занят (7F ${reqSidHex || 'xx'} 21 BusyRepeatRequest), повтор ${attempt}/${maxRetries} через ${retryDelayMs} мс...`
    );
    if (retryDelayMs > 0) {
      await delayFn(retryDelayMs);
    }
    if (!elm.isConnected) {
      return resp;
    }
    resp = await elm.send(cmd, timeoutMs);
  }
  return resp;
}
