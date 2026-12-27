/**
 * Единые низкоуровневые бинарные, HEX и UDS/KWP утилиты для протоколов ЭБУ.
 * Листовой модуль без зависимостей (безопасен относительно циклических импортов).
 */

const ELM_NOISE_RE =
  /(?:ELM327[^\r\n]*|BUS\s*INIT\s*:?[^\r\n]*|UNABLE\s*TO\s*CONNECT|BUFFER\s*FULL|LV\s*RESET|NO\s*DATA|BUS\s*ERROR|BUS\s*BUSY|CAN\s*ERROR|FB\s*ERROR|DATA\s*ERROR|STOPPED|\bERROR\b|\bOK\b|\?|>)/gi;

const DTC_PREFIX_LETTERS = ['P', 'C', 'B', 'U'] as const;

export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function s8(v: number): number {
  const b = v & 0xff;
  return b > 127 ? b - 256 : b;
}

export function u16beBytes(hi: number, lo: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}

export function s16beBytes(hi: number, lo: number): number {
  const v = u16beBytes(hi, lo);
  return v > 32767 ? v - 65536 : v;
}

export function u16leBytes(lo: number, hi: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}

export function s16leBytes(lo: number, hi: number): number {
  const v = u16leBytes(lo, hi);
  return v > 32767 ? v - 65536 : v;
}

export function u32leBytes(b0: number, b1: number, b2: number, b3: number): number {
  return (((b3 & 0xff) << 24) | ((b2 & 0xff) << 16) | ((b1 & 0xff) << 8) | (b0 & 0xff)) >>> 0;
}

export function u16beAt(b: Uint8Array, offset: number): number {
  return u16beBytes(b[offset], b[offset + 1]);
}

export function s16beAt(b: Uint8Array, offset: number): number {
  return s16beBytes(b[offset], b[offset + 1]);
}

export function u16leAt(b: Uint8Array, offset: number): number {
  return u16leBytes(b[offset], b[offset + 1]);
}

export function s16leAt(b: Uint8Array, offset: number): number {
  return s16leBytes(b[offset], b[offset + 1]);
}

export function isAtOk(resp: string | null | undefined): boolean {
  const clean = String(resp || '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  return clean.includes('OK') && !/ERROR|\?/.test(clean);
}

export function stripLeadingPending78(hex: string, reqSidHex: string): string {
  if (!hex) return '';
  const sid = reqSidHex.slice(0, 2).toUpperCase();
  return hex.replace(new RegExp(`^(?:7F${sid}78)+`), '');
}

export function cleanElmHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/SEARCHING\.*/gi, '')
    .replace(ELM_NOISE_RE, '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase();
}

export function hexToBytes(hex: string | null | undefined): Uint8Array {
  const clean = cleanElmHex(hex);
  const len = clean.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  const limit = Math.min(bytes.length, end);
  for (let i = start; i < limit; i++) {
    const c = bytes[i];
    if (c >= 0x20 && c <= 0x7e) {
      out += String.fromCharCode(c);
    }
  }
  return out.trim();
}

export function formatDtc2Bytes(b1: number, b2: number): string {
  const prefix = DTC_PREFIX_LETTERS[(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = (b1 & 0x0f).toString(16);
  const d3 = ((b2 >> 4) & 0x0f).toString(16);
  const d4 = (b2 & 0x0f).toString(16);
  return `${prefix}${d1}${d2}${d3}${d4}`.toUpperCase();
}

/**
 * Извлекает первый реальный UDS/KWP Negative Response (`7F <SID> <NRC>`) из сырой строки,
 * гарантированно пропуская промежуточные `7F <SID> 78` (Response Pending).
 */
export function extractUdsNrcFromText(
  rawResp: string | null | undefined,
  reqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp) return null;
  const reqSidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const clean = cleanElmHex(rawResp);
  const re = new RegExp(`7F${reqSidUpper}([0-9A-F]{2})`, 'g');
  let m = re.exec(clean);
  while (m) {
    if (m[1] !== '78') {
      return {
        sid: reqSidNum,
        nrc: Number.parseInt(m[1], 16),
        rawHex: `7F${reqSidUpper}${m[1]}`
      };
    }
    m = re.exec(clean);
  }
  return null;
}
