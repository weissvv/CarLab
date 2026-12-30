/**
 * Чистые парсеры расширенных CAN UDS кадров (CNG, M86 DID, UDS DTC 59 02).
 */

import { formatDtcWithSymptom, lookupFtbSymptom, normalizeFtbHex } from '../../dtc-catalog/index';
import type { CatalystWearInfo, DtcCode, TelemetryData } from '../../types';
import { BaseProtocol } from '../base';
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
 *  - М86 / М86 CNG: 9 коэффициентов осцилляции (`p[2..19] / 65535`) и индекс износа катализатора (`p[20..21] / 100`).
 */
export function parseFrame22000B(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  _opts?: { familyId?: string } | null
): CatalystWearInfo | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x0b);
  if (!raw || raw.length < 6) return null;
  const p = raw.subarray(1);
  const d = target || null;
  if (d && !d.customSensors) d.customSensors = {};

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
 * Разбирает кадр АЦП газовой системы М86 CNG `22 00 04` -> `62 00 04 ...`.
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
 * Разбирает кадр параметров М86 CNG `22 00 0C` -> `62 00 0C ...`:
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
  // OpenDiag un.java: p[7] (param_124) = температура впускного воздуха, p[10] (param_1141) = температура газа
  d.customSensors.cngIntakeTemp = _round1(p[7] * 0.75 - 48);
  d.customSensors.cngLowPressMbar = Math.round(_u16be(p[8], p[9]) * 0.25);
  d.customSensors.cngGasTemp = _round1(p[10] * 0.75 - 48);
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
 * Разбирает вспомогательный кадр М86 `22 20 0D` -> `62 20 0D ...`.
 */
export function parseFrame22200D(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x20, 0x0d);
  // OpenDiag dn.java:1869 / un.java:1954: строго 2-байтный uint16 BE (raw = 62 20 0D HI LO)
  if (!raw || raw.length < 5) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  const rawVal = _u16be(p[2], p[3]);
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
      parsed = {
        label: 'Установленная скорость круиз-контроля (км/ч)',
        value: p[2],
        numericValue: p[2]
      };
      break;
    case 0x2039:
      if (p.length > 3) {
        const v = _round3(_u16be(p[2], p[3]) / 1000);
        parsed = { label: 'Напряжение кнопок на руле (В)', value: v, numericValue: v };
      }
      break;
    case 0x203a: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Круиз-контроль сконфигурирован',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x203b: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Кнопки Вкл./Выкл. круиз-контроля сконфигурированы',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x203c: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Кнопка круиз-контроля',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x203e: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Кнопки Вкл./Выкл. ограничителя скорости сконфигурированы',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x2041: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Кнопки круиз-контроля и ограничителя на руле сконфигурированы',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x2042: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Контроллер кондиционера сконфигурирован',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x2043: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Датчик давления фреона сконфигурирован',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x2093: {
      const mode = p[2] & 3;
      const map = ['NO', '-', 'OK', 'OK/NO'];
      parsed = {
        label: 'Результат теста датчика давления фреона',
        value: map[mode],
        numericValue: mode
      };
      break;
    }
    case 0x222a:
      if (p.length > 3) {
        const v = _round1(_u16be(p[2], p[3]) / 10);
        parsed = { label: 'Относительное давление в кондиционере', value: v, numericValue: v };
      }
      break;
    case 0x222f: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Разрешение определения подключения КК и ограничителя',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x2a00: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Завершение первоначального обучения ЭБУ',
        value: flag,
        numericValue: flag ? 1 : 0
      };
      break;
    }
    case 0x2a01: {
      const flag = (p[2] & 1) !== 0;
      parsed = {
        label: 'Завершение обучения задающего диска (демпфера)',
        value: flag,
        numericValue: flag ? 1 : 0
      };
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
  brand: 'vaz' = 'vaz'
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
      statusFormat: 'uds',
      isActive,
      statusText,
      ftbHex,
      ftbSymptom
    });
  }
  return out;
}
