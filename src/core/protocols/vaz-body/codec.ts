/**
 * Низкоуровневые бинарные, KWP2000 и CAN 11-bit (ISO-TP / UDS) утилиты
 * для кузовных и вспомогательных блоков ВАЗ / ГАЗ / УАЗ.
 */

import {
  type DtcSystem,
  formatDtcWithSymptom,
  lookupFtbSymptom,
  normalizeFtbHex
} from '../../dtc-catalog';
import type { DtcCode } from '../../types';
import {
  bytesToAscii as _bytesToAscii,
  cleanElmHex as _cleanHex,
  formatDtc2Bytes as _formatDtc2Bytes,
  hexToBytes as _hexToBytes,
  isAtOk as _isAtOk,
  round1 as _round1,
  round2 as _round2,
  s16beAt as _s16be,
  s16leAt as _s16le,
  u16beAt as _u16be,
  u16leAt as _u16le,
  extractUdsNrcFromText
} from '../hex-utils';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from '../kwp-frame';
import { IsoTpParser } from '../obd2';

// ---------- Низкоуровневые бинарные утилиты ----------

export {
  _bytesToAscii,
  _cleanHex,
  _formatDtc2Bytes,
  _hexToBytes,
  _isAtOk,
  _round1,
  _round2,
  _s16be,
  _s16le,
  _u16be,
  _u16le
};

export function _extractKwpPayload(
  rawResp: string | null | undefined,
  positiveSidByte: number,
  expectedSubByte?: number
): Uint8Array | null {
  const minLen = positiveSidByte === 0x54 && expectedSubByte === undefined ? 1 : 2;
  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < minLen) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    if (expectedSubByte !== undefined && parsed.payloadBytes[1] !== expectedSubByte) return null;
    return parsed.payloadBytes;
  }

  let clean = _cleanHex(stripped);
  if (positiveSidByte >= 0x40) {
    const reqSidHex = (positiveSidByte - 0x40).toString(16).toUpperCase().padStart(2, '0');
    clean = clean.replace(new RegExp(`^(?:7F${reqSidHex}78)+`), '');
  }
  if (!clean || clean.length < minLen * 2 || clean.startsWith('7F')) return null;
  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  const subHex =
    expectedSubByte !== undefined
      ? expectedSubByte.toString(16).toUpperCase().padStart(2, '0')
      : null;

  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      if (subHex && clean.slice(pos + 2, pos + 4) !== subHex) {
        continue;
      }
      return _hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

export function _parseKwpDtcs(
  rawResp: string | null | undefined,
  ecuName: string,
  lookupFn: (code: string) => string
): DtcCode[] | null {
  const bytes = _extractKwpPayload(rawResp, 0x58) || _extractKwpPayload(rawResp, 0x57);
  if (!bytes || bytes.length < 2) return null;
  const count = bytes[1];
  if (count === 0) return [];
  const dtcs: DtcCode[] = [];
  for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
    const b1 = bytes[i];
    const b2 = bytes[i + 1];
    const st = bytes[i + 2];
    if (b1 === 0 && b2 === 0) continue;
    const code = _formatDtc2Bytes(b1, b2);
    const isActive = (st & 0x60) !== 0 || (st & 0x01) !== 0;
    dtcs.push({
      code,
      desc: lookupFn(code),
      ecu: ecuName,
      statusByte: st,
      isActive,
      statusText: isActive ? 'Текущая (KWP)' : 'Сохранённая (KWP)'
    });
  }
  if (dtcs.length === 0 && count > 0 && bytes.length >= 2 + count * 2) {
    for (let i = 2; i + 1 < bytes.length && dtcs.length < count; i += 2) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      if (b1 === 0 && b2 === 0) continue;
      const code = _formatDtc2Bytes(b1, b2);
      dtcs.push({
        code,
        desc: lookupFn(code),
        ecu: ecuName,
        statusByte: 0x40,
        isActive: true,
        statusText: 'Сохранённая (KWP)'
      });
    }
  }
  return dtcs;
}

export function _bodyGroupToDtcSystem(group?: string, moduleId?: string): DtcSystem | undefined {
  if (moduleId === 'bcm_granta_can') return 'bcm_can';
  if (moduleId === 'cluster_vesta_can') return 'cluster';
  if (moduleId === 'gateway_vesta_can') return 'gateway';
  if (moduleId === 'ipdm_vesta_can') return 'ipdm';
  if (moduleId === 'era_glonass_can') return 'glonass';
  if (moduleId === 'multimedia_vesta_can') return 'multimedia';
  if (moduleId === 'parktronic_vesta_can') return 'parktronic';
  if (group === 'ЭУР') return 'eps';
  if (group === 'АБС') return 'abs';
  if (group === 'SRS') return 'srs';
  if (group === 'КПП / Трансмиссия') return 'amt';
  if (group === 'Климат / САУО') return 'climate';
  if (group === 'Электропакет / ЦБКЭ' || group === 'Электропакет') return 'bcm';
  if (group === 'Приборная панель') return 'cluster';
  return undefined;
}

// ---------- Утилиты CAN 11-bit (ISO-TP / UDS / KWP-over-CAN) ----------

export function _isCanBusFatalError(rawResp: string | null | undefined): boolean {
  return /CAN\s*ERROR|BUS\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
    String(rawResp || '')
  );
}

export function _bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function _extractCanPayload(
  rawResp: string | null | undefined,
  reqSidHex: string,
  expectedRespSid: number,
  expectedSub1?: number,
  expectedSub2?: number,
  preferredRxId?: string
): Uint8Array | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidHex);
  const preferredKeys: string[] = [];
  if (preferredRxId) preferredKeys.push(preferredRxId.toUpperCase());
  preferredKeys.push('DEFAULT');

  const ordered: Uint8Array[] = [];
  for (const key of preferredKeys) {
    const val = parsed.get(key);
    if (val) ordered.push(val);
  }
  for (const [key, val] of parsed.entries()) {
    if (!preferredKeys.includes(key)) ordered.push(val);
  }

  for (const bytes of ordered) {
    if (!bytes || bytes.length < 1) continue;
    if (bytes[0] !== expectedRespSid) continue;
    if (expectedSub1 !== undefined && (bytes.length < 2 || bytes[1] !== expectedSub1)) continue;
    if (expectedSub2 !== undefined && (bytes.length < 3 || bytes[2] !== expectedSub2)) continue;
    return bytes;
  }
  return null;
}

export function _extractCanNegativeResponse(
  rawResp: string | null | undefined,
  reqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const reqSidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidUpper);
  for (const bytes of parsed.values()) {
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSidNum && bytes[2] !== 0x78) {
      return {
        sid: bytes[1],
        nrc: bytes[2],
        rawHex: _bytesToHex(bytes.subarray(0, 3))
      };
    }
  }
  return extractUdsNrcFromText(rawResp, reqSidUpper);
}

export function _decodeCanIdent(payload: Uint8Array, cmdHex: string): string {
  const sid = cmdHex.slice(0, 2).toUpperCase();
  const headerLen = sid === '22' && cmdHex.length >= 6 ? 3 : 2;
  if (payload.length <= headerLen) return '';
  const data = payload.subarray(headerLen);
  let hasMeaningfulByte = false;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (b !== 0x00 && b !== 0xff && b !== 0x20) {
      hasMeaningfulByte = true;
      break;
    }
  }
  if (!hasMeaningfulByte) return '';
  const ascii = _bytesToAscii(payload, headerLen);
  if (ascii.length >= 3) return ascii;
  if (ascii.length === 2) {
    let allPrintableOrPad = true;
    for (let i = 0; i < data.length; i++) {
      const b = data[i];
      if (b !== 0x00 && b !== 0xff && (b < 0x20 || b > 0x7e)) {
        allPrintableOrPad = false;
        break;
      }
    }
    if (allPrintableOrPad) return ascii;
  }
  const rawSlice = data.subarray(0, Math.min(data.length, 10));
  return rawSlice.length > 0 ? _bytesToHex(rawSlice) : '';
}

export const UDS_IDENT_SHORT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  '22F187': '',
  '22F190': 'VIN',
  '22F194': 'ПО',
  '22F195': 'Версия',
  '22F18A': 'Поставщик'
});

export function _formatUdsIdentSummary(details: Record<string, string>): string {
  const entries = Object.entries(details).filter(([, v]) => Boolean(v));
  if (entries.length === 0) return '';
  if (entries.length === 1) return entries[0][1];
  return entries
    .map(([cmd, val]) => {
      const prefix = UDS_IDENT_SHORT_LABELS[cmd.toUpperCase()];
      return prefix ? `${prefix}: ${val}` : val;
    })
    .join(' • ');
}

/**
 * Разбирает UDS DTC-ответ `19 02 FF` -> `59 02 <availMask> [B1 B2 FTB STATUS]...`
 * с расшифровкой 1-байтного FTB-симптома ISO 14229-1 (`ftb-symptoms.ts`).
 */
export function _parseUdsDtcs(
  rawResp: string | null | undefined,
  ecuName: string,
  system?: DtcSystem,
  preferredRxId?: string
): DtcCode[] | null {
  const bytes = _extractCanPayload(rawResp, '19', 0x59, 0x02, undefined, preferredRxId);
  if (!bytes || bytes.length < 3) return null;
  if (bytes.length < 7) return [];

  const dtcs: DtcCode[] = [];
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

    dtcs.push({
      code: fullCode,
      desc: formatDtcWithSymptom(baseCode, ftbHex, { system, brand: 'vaz' }),
      ecu: ecuName,
      statusByte: status,
      isActive,
      statusText,
      ftbHex,
      ftbSymptom
    });
  }
  return dtcs;
}

/**
 * Разбирает KWP-over-CAN DTC-ответы `18 02 FF 00` (`58 <cnt> ...`) и `17 FF 00` (`57 <cnt> ...`).
 */
export function _parseKwpCanDtcs(
  rawResp: string | null | undefined,
  reqSidHex: string,
  ecuName: string,
  lookupFn: (code: string) => string,
  preferredRxId?: string
): DtcCode[] | null {
  const sidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const posSid = sidUpper === '17' ? 0x57 : 0x58;
  const bytes = _extractCanPayload(rawResp, sidUpper, posSid, undefined, undefined, preferredRxId);
  if (!bytes || bytes.length < 2) return null;

  const count = bytes[1];
  if (count === 0) return [];
  const labelSuffix = sidUpper === '17' ? 'KWP/Renault' : 'KWP-CAN';
  const dtcs: DtcCode[] = [];
  for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
    const b1 = bytes[i];
    const b2 = bytes[i + 1];
    const st = bytes[i + 2];
    if (b1 === 0 && b2 === 0) continue;
    const code = _formatDtc2Bytes(b1, b2);
    const isActive = (st & 0x60) !== 0 || (st & 0x01) !== 0;
    dtcs.push({
      code,
      desc: lookupFn(code),
      ecu: ecuName,
      statusByte: st,
      isActive,
      statusText: isActive ? `Текущая (${labelSuffix})` : `Сохранённая (${labelSuffix})`
    });
  }
  if (dtcs.length === 0 && count > 0 && bytes.length >= 2 + count * 2) {
    for (let i = 2; i + 1 < bytes.length && dtcs.length < count; i += 2) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      if (b1 === 0 && b2 === 0) continue;
      const code = _formatDtc2Bytes(b1, b2);
      dtcs.push({
        code,
        desc: lookupFn(code),
        ecu: ecuName,
        statusByte: 0x40,
        isActive: true,
        statusText: `Сохранённая (${labelSuffix})`
      });
    }
  }
  return dtcs;
}

export function _onOff(flag: boolean): string {
  return flag ? 'Вкл' : 'Выкл';
}

export function _yesNo(flag: boolean): string {
  return flag ? 'Да' : 'Нет';
}

export function _openClosed(flag: boolean): string {
  return flag ? 'Открыта' : 'Закрыта';
}

export function _windowDir(code: number): string {
  if (code === 1) return 'Вниз';
  if (code === 2) return 'Вверх';
  if (code === 3) return 'Вниз';
  return 'Стоп';
}

export function _decodeTempSelectorKalina(nibble: number): string {
  const map: Record<number, string> = {
    1: 'min',
    2: '16 °C',
    3: '18 °C',
    4: '20 °C',
    5: '22 °C',
    6: '24 °C',
    7: '26 °C',
    8: '28 °C',
    9: 'max'
  };
  return map[nibble] || '—';
}

export function _decodeFillStatus(code: number): string {
  if (code === 0x00) return 'Заполнена (OK)';
  if (code === 0xaa) return 'Не заполнена';
  if (code === 0xee) return 'Частично (-)';
  if (code === 0xff) return 'Состояние поставки';
  return `Код 0x${code.toString(16).toUpperCase().padStart(2, '0')}`;
}
