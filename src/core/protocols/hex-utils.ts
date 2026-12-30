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

export function round1Sym(v: number): number {
  return (v < 0 ? -Math.round(-v * 10) : Math.round(v * 10)) / 10;
}

export function round2Sym(v: number): number {
  return (v < 0 ? -Math.round(-v * 100) : Math.round(v * 100)) / 100;
}

export function round3Sym(v: number): number {
  return (v < 0 ? -Math.round(-v * 1000) : Math.round(v * 1000)) / 1000;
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

export function u16beAt(b: Uint8Array, offset = 0): number {
  return u16beBytes(b[offset], b[offset + 1]);
}

export function s16beAt(b: Uint8Array, offset = 0): number {
  return s16beBytes(b[offset], b[offset + 1]);
}

export function u32beAt(b: Uint8Array, offset = 0): number {
  return ((b[offset] << 24) | (b[offset + 1] << 16) | (b[offset + 2] << 8) | b[offset + 3]) >>> 0;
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

export function bytesToHex(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  const limit = Math.min(bytes.length, end);
  for (let i = start; i < limit; i++) {
    out += (bytes[i] & 0xff).toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

// Таблица MacCyrillic (байты 0x80..0xFE) — соответствует m8.F0(..., "MacCyrillic") в OpenDiag.
// Байты 0x00 и 0xFF отбрасываются как заполнители ПЗУ ЭБУ ВАЗ.
const MAC_CYRILLIC_HIGH =
  'АБВГДЕЖЗИЙКЛМНОП' +
  'РСТУФХЦЧШЩЪЫЬЭЮЯ' +
  '\u2020\u00B0\u00A2\u00A3\u00A7\u2022\u00B6\u0406\u00AE\u00A9\u2122\u0402\u0452\u2260\u0403\u0453' +
  '\u221E\u00B1\u2264\u2265\u0456\u00B5\u2202\u0408\u0404\u0454\u0407\u0457\u0409\u0459\u040A\u045A' +
  '\u0458\u0405\u00AC\u221A\u0192\u2248\u2206\u00AB\u00BB\u2026 \u040B\u045B\u040C\u045C\u0455' +
  '\u2013\u2014\u201C\u201D\u2018\u2019\u00F7\u201E\u040E\u045E\u040F\u045F\u2116\u0401\u0451\u044F' +
  'абвгдежзийклмноп' +
  'рстуфхцчшщъыьэю';

export function decodeMacCyrillicByte(b: number): string {
  if (b === 0x00 || b === 0xff) return '';
  if (b >= 0x20 && b <= 0x7e) return String.fromCharCode(b);
  if (b >= 0x80 && b <= 0xfe) return MAC_CYRILLIC_HIGH[b - 0x80] || '';
  return '';
}

export function bytesToMacCyrillic(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  const limit = Math.min(bytes.length, end);
  for (let i = start; i < limit; i++) {
    out += decodeMacCyrillicByte(bytes[i]);
  }
  return out.replace(/\s+/g, ' ').trim();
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
 * проверяя только байтово-выровненные позиции (построчно, с учётом возможного 3-символьного 11-bit CAN ID),
 * гарантированно пропуская промежуточные `7F <SID> 78` (Response Pending) и игнорируя
 * положительные ответы, внутри полезных данных которых случайно встретились байты `7F <SID> xx`.
 */
export function extractUdsNrcFromText(
  rawResp: string | null | undefined,
  reqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp) return null;
  const reqSidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const posSidHex = ((reqSidNum + 0x40) & 0xff).toString(16).toUpperCase().padStart(2, '0');
  const prefix = `7F${reqSidUpper}`;

  const lines = String(rawResp).split(/[\r\n]+/);
  for (const line of lines) {
    let clean = cleanElmHex(line);
    if (clean.length < 6) continue;
    // Если в строке присутствует 11-bit CAN ID (3 hex-символа + чётное число байт данных),
    // выравниваем срез на начало payload после CAN ID
    if (clean.length % 2 === 1 && clean.length >= 9) {
      clean = clean.slice(3);
    }
    clean = stripLeadingPending78(clean, reqSidUpper);
    if (clean.length < 6) continue;
    if (clean.startsWith(posSidHex)) continue;
    // Если строка начинается с PCI single-frame (`03 7F ...`) или голого `7F <SID> <NRC>`
    if (clean.startsWith(prefix)) {
      const nrcHex = clean.slice(4, 6);
      if (nrcHex !== '78') {
        return {
          sid: reqSidNum,
          nrc: Number.parseInt(nrcHex, 16),
          rawHex: `7F${reqSidUpper}${nrcHex}`
        };
      }
      continue;
    }
    // Короткий кадр (например `03 7F <SID> <NRC>`, `18DAF110 03 7F ...` или KWP с заголовком <= 10 байт)
    if (clean.length <= 24) {
      for (let pos = 0; pos + 5 < clean.length; pos += 2) {
        if (clean.slice(pos, pos + 4) === prefix) {
          const nrcHex = clean.slice(pos + 4, pos + 6);
          if (nrcHex === '78') continue;
          return {
            sid: reqSidNum,
            nrc: Number.parseInt(nrcHex, 16),
            rawHex: `7F${reqSidUpper}${nrcHex}`
          };
        }
      }
    }
  }
  return null;
}
