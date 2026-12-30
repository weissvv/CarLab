/**
 * Низкоуровневые бинарные, KWP2000 и CAN 11-bit (ISO-TP / UDS) утилиты
 * для кузовных и вспомогательных блоков ВАЗ / LADA.
 */

import {
  type DtcSubSystem,
  type DtcSystem,
  formatDtcWithSymptom,
  lookupFtbSymptom,
  normalizeFtbHex
} from '../../dtc-catalog';
import type { DtcCode } from '../../types';
import { extractCanNegativeResponse, extractCanPayload } from '../can-codec';
import {
  bytesToAscii as _bytesToAscii,
  bytesToHex as _bytesToHex,
  cleanElmHex as _cleanHex,
  formatDtc2Bytes as _formatDtc2Bytes,
  hexToBytes as _hexToBytes,
  isAtOk as _isAtOk,
  round1 as _round1,
  round2 as _round2,
  s16beAt as _s16be,
  s16leAt as _s16le,
  u16beAt as _u16be
} from '../hex-utils';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from '../kwp-frame';

// ---------- Низкоуровневые бинарные утилиты ----------

export {
  _bytesToAscii,
  _bytesToHex,
  _cleanHex,
  _formatDtc2Bytes,
  _hexToBytes,
  _isAtOk,
  _round1,
  _round2,
  _s16be,
  _s16le,
  _u16be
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
  const bytes58 = _extractKwpPayload(rawResp, 0x58);
  const bytes57 = bytes58 ? null : _extractKwpPayload(rawResp, 0x57);
  const bytes53 = bytes58 || bytes57 ? null : _extractKwpPayload(rawResp, 0x53);
  const bytes = bytes58 || bytes57 || bytes53;
  if (!bytes || bytes.length < 2) return null;
  const count = bytes[1];
  if (count === 0) return [];

  const payloadLen = bytes.length - 2;
  const is53 = Boolean(bytes53);
  const is57 = Boolean(bytes57);
  // Ответ 0x53 (OpenDiag r6/j3) и 0x58 Калина НОРМА (o6) часто передают коды по 2 байта без байта статуса.
  const preferTwoByte =
    (is53 && (payloadLen === count * 2 || payloadLen < count * 3)) ||
    (!is53 && payloadLen === count * 2);

  const dtcs: DtcCode[] = [];
  if (!preferTwoByte) {
    for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      const st = bytes[i + 2];
      if (b1 === 0 && b2 === 0) continue;
      const code = _formatDtc2Bytes(b1, b2);
      const isActive = (st & 0x40) !== 0;
      const isStored = (st & 0x20) !== 0;
      const isMil = (st & 0x80) !== 0;
      const kwpSymptom = is57 ? st & 0x1f : undefined;
      let statusText = 'Сохранённая (KWP)';
      if (isActive && isMil) statusText = 'Активная, MIL (KWP)';
      else if (isActive) statusText = 'Текущая (KWP)';
      else if (isMil) statusText = 'Сохранённая, MIL (KWP)';
      dtcs.push({
        code,
        desc: lookupFn(code),
        ecu: ecuName,
        statusByte: st,
        statusFormat: 'kwp',
        isActive,
        isStored,
        isMil,
        ...(kwpSymptom !== undefined ? { kwpSymptom } : {}),
        statusText
      });
    }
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
        statusByte: 0x20,
        statusFormat: 'kwp',
        isActive: false,
        isStored: true,
        isMil: false,
        statusText: 'Сохранённая (KWP)'
      });
    }
  }
  return dtcs;
}

function _sliceAscii(bytes: Uint8Array, start: number, end: number): string {
  const safeEnd = Math.min(bytes.length, end);
  if (start < 0 || start >= safeEnd) return '';
  let out = '';
  for (let i = start; i < safeEnd; i++) {
    const b = bytes[i];
    if (b === 0x00 || b === 0xff) continue;
    if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function _sliceHex(hex: string, startHex: number, endHex: number): string {
  const safeEnd = Math.min(hex.length, endHex);
  if (startHex < 0 || startHex >= safeEnd) return '';
  const s = hex.slice(startHex, safeEnd).toUpperCase();
  if (!/^[0-9A-F]+$/.test(s) || /^(?:00|FF)+$/.test(s)) return '';
  return s;
}

function _isMostlyPrintableAscii(bytes: Uint8Array, start = 0): boolean {
  let meaningful = 0;
  let printable = 0;
  for (let i = start; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x00 || b === 0xff) continue;
    meaningful += 1;
    if (b >= 0x20 && b <= 0x7e) printable += 1;
  }
  return meaningful > 0 && printable === meaningful;
}

/**
 * Декодирование K-Line паспортов кузовных блоков ВАЗ по эталону OpenDiag:
 *  - АБС 0x22 (`1A80` -> `5A80`): `t8.java` (короткий 38 Б / длинный 43 Б кадр)
 *  - SRS 0x2C (`2180` -> `6180`): `n8.java` (BCD/hex обозначение БУ, HW, SW)
 *  - Климат 0xB1 (`1A80` -> `5A80`): `x8.java` (версия ПО, КС ПО, заводской №)
 *  - ЦБКЭ 0x41 (`1A80` -> `5A80`, `1AE0` -> `5AE0`): `q9.java` (каталожный №, код ПО, дата, МДВ)
 */
export function _decodeKlineBodyIdent(
  radr: string,
  cmdHex: string,
  payloadWithHeader: Uint8Array
): string {
  if (payloadWithHeader.length <= 2) return '';
  const addr = radr.toUpperCase();
  const cmd = cmdHex.toUpperCase();
  const data = payloadWithHeader.subarray(2);
  const dataHex = _bytesToHex(data);

  // АБС Bosch (0x22, 1A80): OpenDiag t8.java (76..120 hex-символов)
  if (addr === '22' && cmd === '1A80' && dataHex.length >= 76 && dataHex.length <= 120) {
    const isLong = dataHex.length >= 86;
    const hwEnd = isLong ? 16 : 11;
    const hw = _sliceAscii(data, 0, hwEnd);
    const sysType = _sliceAscii(data, hwEnd + 2, hwEnd + 8);
    const swCode = _sliceAscii(data, hwEnd + 13, hwEnd + 18);
    const swVer = _sliceAscii(data, hwEnd + 18, hwEnd + 26);
    const parts = [hw, sysType, swCode ? `ПО ${swCode}` : '', swVer ? `v${swVer}` : ''].filter(
      Boolean
    );
    if (parts.length > 0) return parts.join(' • ');
  }

  // SRS Autoliv ACU3 (0x2C, 2180): OpenDiag n8.java (BCD/hex поля)
  if (addr === '2C' && cmd === '2180' && dataHex.length >= 32 && !_isMostlyPrintableAscii(data)) {
    const ecuCode = _sliceHex(dataHex, 0, 10);
    const hwVer = _sliceHex(dataHex, 18, 24);
    const swVer = _sliceHex(dataHex, 28, 32);
    const parts = [ecuCode, hwVer ? `HW ${hwVer}` : '', swVer ? `SW ${swVer}` : ''].filter(Boolean);
    if (parts.length > 0) return parts.join(' • ');
  }

  // Климат / САУО (0xB1, 1A80): OpenDiag x8.java (0..2 разраб, 2..4 изгот, 4..6 тип, 6..10 дата, 10..12 ПО, 12..16 КС, 16.. заводской №)
  if (addr === 'B1' && cmd === '1A80' && data.length >= 10) {
    const swVer = _sliceHex(dataHex, 10, 12);
    const swCrc = _sliceHex(dataHex, 12, 16);
    const partNo = _sliceAscii(data, 8, data.length);
    if (partNo || swVer || swCrc) {
      const parts = [partNo, swVer ? `ПО ${swVer}` : '', swCrc ? `КС ${swCrc}` : ''].filter(
        Boolean
      );
      if (parts.length > 0) return parts.join(' • ');
    }
  }

  // ЦБКЭ Приора / Калина (0x41, 1A80): OpenDiag q9.java (0..19 VIN, 19..35 каталожный №, 35..43 ПО, 43..50 запчасти, 50..60 дата)
  if (addr === '41' && cmd === '1A80' && data.length >= 43) {
    const vin = _sliceAscii(data, 0, 19);
    const partNo = _sliceAscii(data, 19, 35);
    const swCode = _sliceAscii(data, 35, 43);
    const dateStr = data.length >= 50 ? _sliceAscii(data, 50, Math.min(data.length, 60)) : '';
    const parts = [partNo, swCode, dateStr, vin].filter(Boolean);
    if (parts.length > 0) return parts.join(' • ');
  }

  // ЦБКЭ МДВ (0x41, 1AE0): OpenDiag q9.java (первые 4 байта ASCII)
  if (addr === '41' && cmd === '1AE0') {
    const mdv = _sliceAscii(data, 0, Math.min(data.length, 4));
    if (mdv) return mdv;
  }

  return _bytesToAscii(payloadWithHeader, 2);
}

/** Форматирует причину отказа чтения DTC у вышедшего на связь кузовного блока. */
export function _formatBodyDtcError(negHex?: string): string {
  const clean = String(negHex || '')
    .replace(/\s+/g, '')
    .toUpperCase();
  if (/^7F[0-9A-F]{2}22$/.test(clean)) {
    return `Ошибки не прочитаны (${clean} — заглушите ДВС / проверьте зажигание)`;
  }
  if (/^7F[0-9A-F]{2}(?:11|12)$/.test(clean)) {
    return `Ошибки не прочитаны (${clean} — команда не поддерживается блоком)`;
  }
  if (/^7F[0-9A-F]{4}$/.test(clean)) {
    return `Ошибки не прочитаны (${clean})`;
  }
  return 'Блок вышел на связь, но не ответил на чтение ошибок';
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

export function _extractCanPayload(
  rawResp: string | null | undefined,
  reqSidHex: string,
  expectedRespSid: number,
  expectedSub1?: number,
  expectedSub2?: number,
  preferredRxId?: string
): Uint8Array | null {
  return extractCanPayload(rawResp, reqSidHex, expectedRespSid, {
    sub1: expectedSub1,
    sub2: expectedSub2,
    preferredRxId
  });
}

export function _extractCanNegativeResponse(
  rawResp: string | null | undefined,
  reqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  return extractCanNegativeResponse(rawResp, reqSidHex);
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
  preferredRxId?: string,
  subSystem?: DtcSubSystem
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
      desc: formatDtcWithSymptom(baseCode, ftbHex, { system, subSystem, brand: 'vaz' }),
      ecu: ecuName,
      statusByte: status,
      statusFormat: 'uds',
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
  const is57 = sidUpper === '17';
  const labelSuffix = is57 ? 'KWP/Renault' : 'KWP-CAN';
  const dtcs: DtcCode[] = [];
  for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
    const b1 = bytes[i];
    const b2 = bytes[i + 1];
    const st = bytes[i + 2];
    if (b1 === 0 && b2 === 0) continue;
    const code = _formatDtc2Bytes(b1, b2);
    const isActive = (st & 0x40) !== 0;
    const isStored = (st & 0x20) !== 0;
    const isMil = (st & 0x80) !== 0;
    const kwpSymptom = is57 ? st & 0x1f : undefined;
    let statusText = `Сохранённая (${labelSuffix})`;
    if (isActive && isMil) statusText = `Активная, MIL (${labelSuffix})`;
    else if (isActive) statusText = `Текущая (${labelSuffix})`;
    else if (isMil) statusText = `Сохранённая, MIL (${labelSuffix})`;
    dtcs.push({
      code,
      desc: lookupFn(code),
      ecu: ecuName,
      statusByte: st,
      statusFormat: 'kwp',
      isActive,
      isStored,
      isMil,
      ...(kwpSymptom !== undefined ? { kwpSymptom } : {}),
      statusText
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
        statusByte: 0x20,
        statusFormat: 'kwp',
        isActive: false,
        isStored: true,
        isMil: false,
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
