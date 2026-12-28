/**
 * Общий парсер и K-Line ридер кадра регистратора (сервисных записей / «чёрного ящика») ЭБУ ВАЗ:
 *  - K-Line KWP2000 `21 05` -> `61 05 ...` (М73, Bosch M7.9.7+, Январь 7.2, М74/М74K/М75, ME17.9.7)
 *  - CAN UDS `22 00 05` -> `62 00 05 ...` (М74 CAN, М75 CAN, М86, ME17.9.7 CAN; после снятия ведущего `62`)
 *
 * Для счётчиков по смещениям `43..80` используется порядок байтов Little-Endian.
 */

import type { ElmTransportLike, Recorder2105Data } from '../types';
import { cleanElmHex as _cleanHex, round1 as _round1, round2 as _round2 } from './hex-utils';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from './kwp-frame';

function _decodeAsciiField(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    if (b === 0x00 || b === 0xff) continue;
    if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
    }
  }
  return out.trim();
}

function _readU32LE(bytes: Uint8Array, offset: number, maxLen = bytes.length): number | null {
  const limit = Math.min(bytes.length, maxLen);
  if (offset + 3 >= limit) return null;
  const val =
    ((bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) +
      bytes[offset + 3] * 16777216) >>>
    0;
  return val === 0xffffffff ? null : val;
}

function _readU16LE(bytes: Uint8Array, offset: number, maxLen = bytes.length): number | null {
  const limit = Math.min(bytes.length, maxLen);
  if (offset + 1 >= limit) return null;
  const val = (bytes[offset] | (bytes[offset + 1] << 8)) & 0xffff;
  return val === 0xffff ? null : val;
}

function _readU16BE(bytes: Uint8Array, offset: number, maxLen = bytes.length): number | null {
  const limit = Math.min(bytes.length, maxLen);
  if (offset + 1 >= limit) return null;
  const val = ((bytes[offset] << 8) | bytes[offset + 1]) & 0xffff;
  return val === 0xffff ? null : val;
}

function _hexToBytes(hex: string, startIndex = 0, maxBytes = 96): Uint8Array {
  const available = Math.floor((hex.length - startIndex) / 2);
  const len = Math.min(Math.max(0, available), maxBytes);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(hex.slice(startIndex + i * 2, startIndex + i * 2 + 2), 16);
  }
  return out;
}

function _findByteAlignedHex(hex: string, marker: string): number {
  let pos = 0;
  while (pos <= hex.length - marker.length) {
    const found = hex.indexOf(marker, pos);
    if (found === -1) return -1;
    if (found % 2 === 0) return found;
    pos = found + 1;
  }
  return -1;
}

export type Recorder2105Schema = 'm73' | 'j72';

/**
 * Разбирает байтовый буфер кадра регистратора ВАЗ.
 * Ожидает буфер с заголовком `61 05` (K-Line) или `00 05` (CAN UDS `62 00 05` со снятым ведущим `62`),
 * минимум 47 байт (до конца 4-байтного счётчика пробега `43..46`).
 * При `schema === 'j72'` использует раскладку сервисных записей Январь 7.2 (OpenDiag `yj.java`).
 */
export function parseRecorder2105Bytes(
  bytes: Uint8Array,
  byteLen = bytes.length,
  schema: Recorder2105Schema = 'm73'
): Recorder2105Data | null {
  const len = Math.min(bytes.length, byteLen);
  if (len < 47) return null;

  const rawMileage = _readU32LE(bytes, 43, len);
  const rawFuel = _readU32LE(bytes, 47, len);
  const rawEngineTime = _readU32LE(bytes, 51, len);

  if (schema === 'j72') {
    const manufactureDate = _decodeAsciiField(bytes, 19, 10);
    const sparePartCode = _decodeAsciiField(bytes, 29, 7);
    const engineSerial = _decodeAsciiField(bytes, 36, 7);
    const startAttemptsCount = len >= 61 ? _readU16LE(bytes, 59, len) : null;
    const engineStartsCount = len >= 63 ? _readU16LE(bytes, 61, len) : null;
    const overRevTimeMin = len >= 65 ? _readU16LE(bytes, 63, len) : null;
    const breakInOverspeed1Min = len >= 67 ? _readU16LE(bytes, 65, len) : null;
    const breakInOverspeed2Min = len >= 69 ? _readU16LE(bytes, 67, len) : null;
    const noSpeedSensorMin = len >= 71 ? _readU16LE(bytes, 69, len) : null;
    const batteryDisconnects = len >= 73 ? _readU16LE(bytes, 71, len) : null;
    const misfireTimeMin = len >= 75 ? _readU16LE(bytes, 73, len) : null;
    const noKnockSensorMin = len >= 77 ? _readU16LE(bytes, 75, len) : null;
    const o2FaultTimeMin = len >= 79 ? _readU16LE(bytes, 77, len) : null;
    const milTimeMin = len >= 81 ? _readU16LE(bytes, 79, len) : null;
    // OpenDiag CAN (`se`/`zl`/`jl`/`dn`/`un.java`, cases 21..22): байты 82..83 и 84..85 в Big-Endian (`J0`), сек
    const starterDriveBefore5KmSec = len >= 84 ? _readU16BE(bytes, 82, len) : null;
    const starterDriveAfter5KmSec = len >= 86 ? _readU16BE(bytes, 84, len) : null;
    return {
      schema: 'j72',
      vin: _decodeAsciiField(bytes, 2, 17),
      engineCode: engineSerial,
      firmwareId: sparePartCode,
      programDate: manufactureDate,
      manufactureDate,
      sparePartCode,
      engineSerial,
      totalMileageKm: rawMileage !== null ? _round1(rawMileage / 10.0) : null,
      totalFuelLiters: rawFuel !== null ? _round2(rawFuel / 100.0) : null,
      totalEngineTimeMin: rawEngineTime !== null ? rawEngineTime : null,
      overheatTimeSec: len >= 57 ? _readU16LE(bytes, 55, len) : null,
      knockTimeMin: len >= 59 ? _readU16LE(bytes, 57, len) : null,
      overRevCount: startAttemptsCount,
      startAttemptsCount,
      engineStartsCount,
      overRevTimeMin,
      breakInOverspeed1Min,
      breakInOverspeed2Min,
      noSpeedSensorMin,
      noKnockSensorMin,
      milTimeMin,
      misfireTimeMin,
      o2FaultTimeMin,
      auxFaultTimeMin: noSpeedSensorMin,
      batteryDisconnects,
      highRpmTimeMin: overRevTimeMin,
      fullLoadTimeMin: null,
      criticalOverheatMin: null,
      criticalMisfireMin: null,
      recorderActive: len >= 82 ? bytes[81] !== 0 : null,
      starterDriveBefore5KmSec,
      starterDriveAfter5KmSec,
      rawLength: len,
      timestamp: Date.now()
    };
  }

  return {
    schema: 'm73',
    vin: _decodeAsciiField(bytes, 2, 17),
    engineCode: _decodeAsciiField(bytes, 19, 10),
    firmwareId: _decodeAsciiField(bytes, 29, 7),
    programDate: _decodeAsciiField(bytes, 36, 7),
    totalMileageKm: rawMileage !== null ? _round1(rawMileage / 10.0) : null,
    totalFuelLiters: rawFuel !== null ? _round2(rawFuel / 100.0) : null,
    totalEngineTimeMin: rawEngineTime !== null ? rawEngineTime : null,
    // Байты 55-56 (u16 LE): время работы двигателя с перегревом хранится в СЕКУНДАХ (в отличие от остальных счётчиков в минутах)
    overheatTimeSec: len >= 57 ? _readU16LE(bytes, 55, len) : null,
    knockTimeMin: len >= 59 ? _readU16LE(bytes, 57, len) : null,
    overRevCount: len >= 61 ? _readU16LE(bytes, 59, len) : null,
    engineStartsCount: len >= 63 ? _readU16LE(bytes, 61, len) : null,
    milTimeMin: len >= 65 ? _readU16LE(bytes, 63, len) : null,
    misfireTimeMin: len >= 67 ? _readU16LE(bytes, 65, len) : null,
    o2FaultTimeMin: len >= 69 ? _readU16LE(bytes, 67, len) : null,
    auxFaultTimeMin: len >= 71 ? _readU16LE(bytes, 69, len) : null,
    batteryDisconnects: len >= 73 ? _readU16LE(bytes, 71, len) : null,
    highRpmTimeMin: len >= 75 ? _readU16LE(bytes, 73, len) : null,
    fullLoadTimeMin: len >= 77 ? _readU16LE(bytes, 75, len) : null,
    criticalOverheatMin: len >= 79 ? _readU16LE(bytes, 77, len) : null,
    criticalMisfireMin: len >= 81 ? _readU16LE(bytes, 79, len) : null,
    recorderActive: len >= 82 ? bytes[81] !== 0 : null,
    rawLength: len,
    timestamp: Date.now()
  };
}

export interface ParseRecorder2105Options {
  preCleanedHex?: string | null;
  requireHeadered?: boolean;
  schema?: Recorder2105Schema;
}

/**
 * Разбирает сырой K-Line ответ на команду `21 05` (`61 05 ...`) в `Recorder2105Data`.
 */
export function parseRecorder2105Frame(
  rawResp: string,
  opts?: ParseRecorder2105Options | null
): Recorder2105Data | null {
  const schema = opts?.schema || 'm73';
  if (opts?.requireHeadered) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < 47) return null;
    if (parsed.payloadBytes[0] !== 0x61 || parsed.payloadBytes[1] !== 0x05) return null;
    return parseRecorder2105Bytes(parsed.payloadBytes, parsed.payloadBytes.length, schema);
  }

  let hex = opts?.preCleanedHex ? _cleanHex(opts.preCleanedHex) : '';
  if (!hex) {
    const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
    if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
      const parsed = parseKwpFrame(rawResp);
      if (!parsed.ok || parsed.payloadBytes.length < 47) return null;
      if (parsed.payloadBytes[0] !== 0x61 || parsed.payloadBytes[1] !== 0x05) return null;
      return parseRecorder2105Bytes(parsed.payloadBytes, parsed.payloadBytes.length, schema);
    }
    hex = _cleanHex(stripped);
  }

  if (!hex) return null;
  const idx = _findByteAlignedHex(hex, '6105');
  if (idx === -1) return null;
  const bytes = _hexToBytes(hex, idx, 96);
  return parseRecorder2105Bytes(bytes, bytes.length, schema);
}

export interface ReadKlineRecorderOptions {
  ecuLabel: string;
  initHeader?: string;
  requireHeadered?: boolean;
  schema?: Recorder2105Schema;
  restoreBusConfig: () => Promise<unknown>;
  onRawResponse?: (raw: string) => Promise<unknown> | unknown;
}

/**
 * Читает кадр регистратора `21 05` по K-Line KWP2000 с безопасным восстановлением шины в `finally`
 * и корректной обработкой `7F 21 78` (ResponsePending) и `7F 21 xx` (отказ прошивки).
 */
export async function readKlineRecorder2105(
  elm: ElmTransportLike,
  opts: ReadKlineRecorderOptions
): Promise<Recorder2105Data> {
  elm.log('info', `Чтение паспорта и регистратора ${opts.ecuLabel} (21 05)...`);
  try {
    await elm.send('AT AT 0', 500).catch(() => {});
    await elm.send('AT ST 60', 500).catch(() => {});
    await elm.send(opts.initHeader || 'AT SH 81 10 F1', 500);
    const raw = await elm.send('2105', 2500);
    if (opts.onRawResponse) {
      await opts.onRawResponse(raw);
    }

    const stripped = stripDataErrorTail(raw).text;
    const upper = String(stripped || '')
      .toUpperCase()
      .replace(/[\r\n\s>]+/g, '');
    if (!upper || /NODATA|ERROR|UNABLE|\?/.test(upper)) {
      throw new Error(
        'ЭБУ не ответил на запрос 21 05 (возможно, регистратор не поддерживается прошивкой)'
      );
    }

    const clean = _cleanHex(stripped);
    const has6105 = _findByteAlignedHex(clean, '6105') !== -1;
    const hadPending78 = clean.includes('7F2178');
    if (!has6105) {
      if (hadPending78 && !/7F21(?!78)[0-9A-F]{2}/.test(clean)) {
        throw new Error('ЭБУ не успел отдать регистратор 21 05 (7F 21 78). Повторите запрос.');
      }
      const negMatch = clean.match(/7F21([0-9A-F]{2})/);
      if (negMatch) {
        throw new Error(`Прошивка ЭБУ отклонила запрос регистратора 21 05 (7F21${negMatch[1]})`);
      }
    }

    const parsed = parseRecorder2105Frame(raw, {
      requireHeadered: opts.requireHeadered,
      schema: opts.schema
    });
    if (!parsed) {
      throw new Error(`Некорректный формат кадра 61 05: ${clean.substring(0, 24) || 'пусто'}`);
    }
    return parsed;
  } finally {
    await opts.restoreBusConfig();
  }
}
