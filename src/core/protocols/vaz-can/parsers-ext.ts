/**
 * Чистые парсеры расширенных CAN UDS кадров (CNG, Bosch ME17.9.7, M86 DID, UDS DTC 59 02).
 */

import { formatDtcWithSymptom, lookupFtbSymptom, normalizeFtbHex } from '../../dtc-catalog/index';
import type { CatalystWearInfo, DtcCode, TelemetryData } from '../../types';
import { BaseProtocol } from '../base';
import { isUazMe17CanFamily, isUazMe17Vs35Family } from '../vaz-firmware-registry';
import {
  _extractUdsPayload,
  _formatDtc2Bytes,
  _round1,
  _round2,
  _round3,
  _s16be,
  _u16be
} from './codec';

/**
 * Разбирает кадр `22 00 0B` -> `62 00 0B ...`:
 *  - М86 / М86 CNG: 9 коэффициентов осцилляции (`p[2..19] / 65535`) и индекс износа катализатора (`p[20..21] / 100`);
 *  - Bosch ME17.9.7 / ME17.9.71 CAN: флаги `p[2..3]`, счётчик `p[4]` и параметр `p[5..6] * 7.629e-4 - 25`.
 */
export function parseFrame22000B(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  opts?: { familyId?: string } | null
): CatalystWearInfo | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x0b);
  if (!raw || raw.length < 6) return null;
  const p = raw.subarray(1);
  const d = target || null;
  if (d && !d.customSensors) d.customSensors = {};

  const isMe17 = isUazMe17CanFamily(opts?.familyId) && p.length < 22;

  if (isMe17) {
    const me17StatusFlags = p[2];
    const me17CruiseState = p.length > 3 ? p[3] & 0x03 : null;
    const me17CruiseMode = p.length > 3 ? (p[3] >> 2) & 0x03 : null;
    const me17CruiseFlag = p.length > 3 ? (p[3] & 0x10) !== 0 : null;
    const me17Counter = p.length > 4 ? p[4] : null;
    const me17CatDelta = p.length > 6 ? _round3(_u16be(p[5], p[6]) * 7.629e-4 - 25) : null;
    if (d?.customSensors) {
      d.customSensors.me17StatusFlags = me17StatusFlags;
      if (me17CruiseState !== null) d.customSensors.me17CruiseState = me17CruiseState;
      if (me17CruiseMode !== null) d.customSensors.me17CruiseMode = me17CruiseMode;
      if (me17Counter !== null) d.customSensors.me17CatCounter = me17Counter;
      if (me17CatDelta !== null) d.customSensors.me17CatDelta = me17CatDelta;
    }
    return {
      me17StatusFlags,
      me17CruiseState,
      me17CruiseMode,
      me17CruiseFlag,
      me17Counter,
      me17CatDelta
    };
  }

  const oscRatios: number[] = [];
  for (let i = 0; i < 9; i++) {
    const off = 2 + i * 2;
    if (off + 1 >= p.length) break;
    const val = _round3(_u16be(p[off], p[off + 1]) / 65535);
    oscRatios.push(val);
    if (d?.customSensors) {
      d.customSensors[`catOscRatio${i + 1}`] = val;
    }
  }
  const wearIndex = p.length > 21 ? _round2(_u16be(p[20], p[21]) / 100) : null;
  if (d?.customSensors && wearIndex !== null) {
    d.customSensors.catWearIndex = wearIndex;
  }
  return { oscRatios, wearIndex };
}

/**
 * Разбирает кадр АЦП газовой системы М86 CNG / УАЗ М86 `22 00 04` -> `62 00 04 ...`.
 */
export function parseFrame220004Cng(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x04);
  if (!raw || raw.length < 10) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  d.customSensors.cngAdcGasTemp = _round3((p[2] * 5) / 256);
  d.customSensors.cngAdcLowPress = _round3((p[3] * 5) / 256);
  d.customSensors.cngAdcFuelType = _round3((p[4] * 5) / 256);
  d.customSensors.cngAdcPetrolLevel = _round3((p[5] * 5) / 256);
  d.customSensors.cngAdcGasLevel = _round3((p[6] * 5) / 256);
  d.customSensors.cngAdcHighPress = _round3((p[7] * 5) / 256);
  d.customSensors.cngAdcReducerTemp = _round3((p[8] * 5) / 256);
  if (p.length > 9) {
    d.customSensors.cngAdcRefuelSwitch = _round3((p[9] * 5) / 256);
  }
  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает кадр параметров М86 CNG / УАЗ М86 ГБО `22 00 0C` -> `62 00 0C ...`:
 * высокое/низкое давление газа, температуры газа и редуктора, время газовпрыска,
 * состав смеси, клапаны, а также коррекции и поцилиндровый дисбаланс на газе (при расширенном кадре).
 */
export function parseFrame22000CCng(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x0c);
  if (!raw || raw.length < 27) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  d.customSensors.cngVoltage = _round1(p[2] / 10);
  d.customSensors.cngRpm = Math.round(_u16be(p[3], p[4]) * 0.25);
  d.customSensors.cngCoolantTemp = _round1(_u16be(p[5], p[6]) * 0.75 - 48);
  d.customSensors.cngGasTemp = _round1(p[7] * 0.75 - 48);
  d.customSensors.cngLowPressMbar = Math.round(_u16be(p[8], p[9]) * 0.25);
  d.customSensors.cngIntakeTemp = _round1(p[10] * 0.75 - 48);
  d.customSensors.cngTankPressBar = _round1(_u16be(p[11], p[12]) / 256);
  d.customSensors.cngGasLevelPct = _round1(p[13] * 0.5);
  d.customSensors.cngPetrolLevelPct = _round1(p[14] * 0.5);
  d.customSensors.cngFuelTypeReq = p[15];
  d.customSensors.cngGasMassMg = _round1(_u16be(p[16], p[17]) / 128);
  d.customSensors.cngGasInjTimeMs = _round2(_u16be(p[18], p[19]) * 0.0064);
  d.customSensors.cngRelAirFillPct = _round1((_u16be(p[20], p[21]) * 0.75) / 32);
  d.customSensors.cngGasMixPct = Math.floor(p[22] / 2);
  d.customSensors.cngReducerValveState = p[23];
  d.customSensors.cngShutoffValveState = p[24];
  d.customSensors.cngReducerTemp = _round1(p[25] * 0.75 - 48);
  d.customSensors.cngActiveFuelMode =
    d.customSensors.cngGasMixPct > 0 || d.customSensors.cngFuelTypeReq > 0 ? 1 : 0;

  // Расширенный хвост 62 00 0C: газовые коррекции топливоподачи и дисбаланс цилиндров на газе
  if (p.length > 27) {
    d.customSensors.cngGasAddAdapt = _round3((_s16be(p[26], p[27]) * 4) / 10000);
  }
  if (p.length > 29) {
    d.customSensors.cngGasMultAdapt = _round3(_u16be(p[28], p[29]) / 32768);
  }
  if (p.length > 37) {
    d.customSensors.cngGasImbalanceCyl1 = _round3(_s16be(p[30], p[31]) / 32768);
    d.customSensors.cngGasImbalanceCyl2 = _round3(_s16be(p[32], p[33]) / 32768);
    d.customSensors.cngGasImbalanceCyl3 = _round3(_s16be(p[34], p[35]) / 32768);
    d.customSensors.cngGasImbalanceCyl4 = _round3(_s16be(p[36], p[37]) / 32768);
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает доп. кадр УАЗ Bosch ME17.9.71 CAN `22 00 06` -> `62 00 06 ...` (`wf.java` M1).
 * Для VS35 (`uaz_me17971_can_vs35`, ID 39, `wf.java:2914`) байты `p[6..10]` (АКБ, воздух ХХ, генератор) исключены.
 */
export function parseFrame220006Me17(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  opts?: { familyId?: string } | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x06);
  if (!raw || raw.length < 7) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  const f06 = p[2];
  d.customSensors.me17Flags06 = f06;
  d.customSensors.me17TransferCaseMode = (f06 >> 4) & 0x07;
  d.customSensors.me17FuelRate06 = _round2(_u16be(p[3], p[4]) * 0.00214577);
  d.customSensors.me17Gear = p[5];
  if (!isUazMe17Vs35Family(opts?.familyId)) {
    if (p.length > 6) d.customSensors.me17BatteryChargePct = _round1(p[6] / 2.55);
    if (p.length > 8) d.customSensors.me17AirTargetIdle = _round2(_u16be(p[7], p[8]) / 640);
    if (p.length > 10) d.customSensors.me17AltLoad = _round2((_u16be(p[9], p[10]) * 10) / 8192);
  }
  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает сервисный / регистраторный кадр УАЗ Bosch ME17.9.71 CAN `22 00 04` -> `62 00 04 ...` (`wf.java` L1).
 * Поля: `p[2..5]` (`u32be`), `p[6..7] * 6`, `p[8]`, 12 слов `p[9..32]` (`u16be`), `p[33]` (`u8`).
 */
export function parseFrame220004Me17(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x04);
  if (!raw || raw.length < 10) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  if (p.length > 5) {
    d.customSensors.me17Frame04Total = p[2] * 0x1000000 + ((p[3] << 16) | (p[4] << 8) | p[5]);
  }
  if (p.length > 7) d.customSensors.me17Frame04Time = _u16be(p[6], p[7]) * 6;
  if (p.length > 8) d.customSensors.me17Frame04Flag = p[8];
  for (let idx = 0; idx < 12; idx++) {
    const off = 9 + idx * 2;
    if (p.length > off + 1) {
      d.customSensors[`me17Counter${idx + 1}`] = _u16be(p[off], p[off + 1]);
    }
  }
  if (p.length > 33) d.customSensors.me17Frame04Tail = p[33];
  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает вспомогательный кадр М86 `22 20 0D` -> `62 20 0D ...`.
 */
export function parseFrame22200D(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x20, 0x0d);
  if (!raw || raw.length < 4) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  const rawVal = p.length > 3 ? _u16be(p[2], p[3]) : p[2];
  d.customSensors.m86Aux200D = rawVal;
  d.customSensors.adcAux200D = _round2(rawVal / 100);
  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает один из опциональных доп. DID ЭБУ М86 (`2035..2A01`).
 * При передаче `target` также сохраняет числовое представление в `target.customSensors`.
 */
export function parseM86ExtraDid(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null
): {
  did: string;
  label: string;
  value: string | number | boolean;
  sensorKey: string;
  numericValue: number;
} | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62);
  if (!raw || raw.length < 4) return null;
  const p = raw.subarray(1);
  const didNum = _u16be(p[0], p[1]);
  const did = didNum.toString(16).toUpperCase().padStart(4, '0');
  const sensorKey = `m86Did${did}`;

  let parsed: { label: string; value: string | number | boolean; numericValue: number } | null =
    null;
  switch (didNum) {
    case 0x2035:
      parsed = { label: 'DID 2035 (статус/режим)', value: p[2], numericValue: p[2] };
      break;
    case 0x2039:
      if (p.length > 3) {
        const v = _round3(_u16be(p[2], p[3]) / 1000);
        parsed = { label: 'DID 2039 (напряжение/канал, В)', value: v, numericValue: v };
      }
      break;
    case 0x203a: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 203A (флаг 1)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x203b: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 203B (флаг 2)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x203c: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'DID 203C (концевик/состояние)',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x203e: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 203E (флаг 3)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x2041: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 2041 (флаг 4)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x2042: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 2042 (флаг 5)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x2043: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 2043 (флаг 6)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x2093: {
      const mode = p[2] & 3;
      const map = ['NO', '-', 'OK', 'OK/NO'];
      parsed = { label: 'DID 2093 (статус обучения)', value: map[mode], numericValue: mode };
      break;
    }
    case 0x222a:
      if (p.length > 3) {
        const v = _round1(_u16be(p[2], p[3]) / 10);
        parsed = { label: 'DID 222A (параметр, ×0.1)', value: v, numericValue: v };
      }
      break;
    case 0x222f: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 222F (флаг 7)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x2a00: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 2A00 (флаг 8)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    case 0x2a01: {
      const flag = (p[2] & 1) !== 0;
      parsed = { label: 'DID 2A01 (флаг 9)', value: flag, numericValue: flag ? 1 : 0 };
      break;
    }
    default:
      return null;
  }

  if (!parsed) return null;
  if (target) {
    if (!target.customSensors) target.customSensors = {};
    target.customSensors[sensorKey] = parsed.numericValue;
  }
  return { did, sensorKey, ...parsed };
}

/**
 * Разбирает UDS DTC-ответ `19 02 FF` -> `59 02 <availMask> [B1 B2 FTB STATUS]...`
 * с декодированием 1-байтного FTB-симптома ISO 14229-1 (`ftb-symptoms.ts`).
 */
export function parseUdsDtcs5902(
  rawOrBytes: string | Uint8Array,
  ecuLabel = 'ВАЗ CAN ЭБУ',
  brand: 'vaz' | 'gaz' | 'uaz' | 'zaz' = 'vaz'
): DtcCode[] {
  const bytes = _extractUdsPayload(rawOrBytes, '19', 0x59, 0x02);
  if (!bytes || bytes.length < 7) return [];
  const out: DtcCode[] = [];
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

    out.push({
      code: fullCode,
      desc: formatDtcWithSymptom(baseCode, ftbHex, { system: 'engine', brand }),
      ecu: ecuLabel,
      statusByte: status,
      isActive,
      statusText,
      ftbHex,
      ftbSymptom
    });
  }
  return out;
}
