/**
 * Бортовые тесты OBD-II Mode 06 (SAE J1979): таблицы UASID/MID/TID,
 * генератор формул и stateless-декодеры 9-байтовых ответов `46 ...`.
 */

import { FormulaEngine } from '../../formula-engine';
import type { CustomPidDef, Mode06SensorMeta, Mode06TestResult } from '../../types';

interface UasidScale {
  mul: number;
  unit: string;
  signed: boolean;
  offset?: number;
}

function _round3(v: number): number {
  return (v < 0 ? -Math.round(-v * 1000) : Math.round(v * 1000)) / 1000;
}

const MODE06_UASID_TABLE: Record<number, UasidScale> = {
  1: { mul: 1, unit: '', signed: false },
  2: { mul: 0.1, unit: '', signed: false },
  3: { mul: 0.01, unit: '', signed: false },
  4: { mul: 0.001, unit: '', signed: false },
  5: { mul: 0.0000305, unit: '', signed: false },
  6: { mul: 0.000305, unit: '', signed: false },
  7: { mul: 0.25, unit: 'об/мин', signed: false },
  8: { mul: 0.01, unit: 'км/ч', signed: false },
  9: { mul: 1, unit: 'км/ч', signed: false },
  10: { mul: 0.122, unit: 'мВ', signed: false },
  11: { mul: 0.001, unit: 'В', signed: false },
  12: { mul: 0.01, unit: 'В', signed: false },
  13: { mul: 0.00390625, unit: 'мА', signed: false },
  14: { mul: 0.001, unit: 'А', signed: false },
  15: { mul: 0.01, unit: 'А', signed: false },
  16: { mul: 1, unit: 'мс', signed: false },
  17: { mul: 100, unit: 'мс', signed: false },
  18: { mul: 1, unit: 'с', signed: false },
  19: { mul: 1, unit: 'мОм', signed: false },
  20: { mul: 1, unit: 'Ом', signed: false },
  21: { mul: 1, unit: 'кОм', signed: false },
  22: { mul: 0.1, unit: '°C', offset: -40, signed: false },
  23: { mul: 0.01, unit: 'кПа', signed: false },
  24: { mul: 0.0117, unit: 'кПа', signed: false },
  25: { mul: 0.079, unit: 'кПа', signed: false },
  26: { mul: 1, unit: 'кПа', signed: false },
  27: { mul: 10, unit: 'кПа', signed: false },
  28: { mul: 0.01, unit: '°', signed: false },
  29: { mul: 0.5, unit: '°', signed: false },
  30: { mul: 0.0000305, unit: 'λ', signed: false },
  32: { mul: 0.00390625, unit: '%', signed: false },
  33: { mul: 1, unit: 'мг/такт', signed: false },
  36: { mul: 1, unit: 'счёт', signed: false },
  37: { mul: 1, unit: 'счёт', signed: false },
  39: { mul: 0.01, unit: 'г/с', signed: false },
  41: { mul: 0.25, unit: 'Па', signed: false },
  42: { mul: 0.001, unit: 'кг/ч', signed: false },
  44: { mul: 0.01, unit: 'г', signed: false },
  45: { mul: 0.01, unit: 'мг', signed: false },
  47: { mul: 0.01, unit: '%', signed: false },
  48: { mul: 0.001526, unit: '%', signed: false },
  129: { mul: 1, unit: '', signed: true },
  130: { mul: 0.1, unit: '', signed: true },
  131: { mul: 0.01, unit: '', signed: true },
  132: { mul: 0.001, unit: '', signed: true },
  138: { mul: 0.122, unit: 'мВ', signed: true },
  139: { mul: 0.001, unit: 'В', signed: true },
  140: { mul: 0.01, unit: 'В', signed: true },
  144: { mul: 1, unit: 'мс', signed: true },
  150: { mul: 0.1, unit: '°C', signed: true },
  156: { mul: 0.01, unit: '°', signed: true },
  157: { mul: 0.5, unit: '°', signed: true },
  164: { mul: 1, unit: 'счёт', signed: true },
  175: { mul: 0.01, unit: '%', signed: true },
  252: { mul: 0.01, unit: 'кПа', signed: true },
  253: { mul: 0.001, unit: 'кПа', signed: true },
  254: { mul: 0.25, unit: 'Па', signed: true }
};

const MODE06_MID_NAMES: Record<number, string> = {
  1: 'Датчик кислорода B1S1',
  2: 'Датчик кислорода B1S2',
  5: 'Датчик кислорода B2S1',
  6: 'Датчик кислорода B2S2',
  33: 'Катализатор (Банк 1)',
  34: 'Катализатор (Банк 2)',
  49: 'Система EGR / VVT (Банк 1)',
  58: 'EVAP (утечка паров)',
  65: 'Нагреватель ДК B1S1',
  66: 'Нагреватель ДК B1S2',
  161: 'Пропуски воспламенения (общие)',
  162: 'Пропуски: Цилиндр 1',
  163: 'Пропуски: Цилиндр 2',
  164: 'Пропуски: Цилиндр 3',
  165: 'Пропуски: Цилиндр 4',
  166: 'Пропуски: Цилиндр 5',
  167: 'Пропуски: Цилиндр 6',
  168: 'Пропуски: Цилиндр 7',
  169: 'Пропуски: Цилиндр 8'
};

const MODE06_TID_NAMES: Record<number, string> = {
  1: 'Порог богатая → бедная',
  2: 'Порог бедная → богатая',
  3: 'Низкое напряжение переключения',
  4: 'Высокое напряжение переключения',
  5: 'Время переключения богатая → бедная',
  6: 'Время переключения бедная → богатая',
  7: 'Мин. напряжение датчика',
  8: 'Макс. напряжение датчика',
  9: 'Период между переключениями',
  10: 'Период датчика',
  11: 'Счётчик пропусков (EWMA, последние 10 циклов)',
  12: 'Счётчик пропусков (текущий цикл вождения)'
};

export interface Mode06FormulaSpec {
  formula: string;
  unit: string;
  decimals: number;
  signed: boolean;
  mul: number;
  offset: number;
}

/**
 * Формирует безопасную RPN-формулу масштабирования 2-байтного значения Mode 06
 * по коду единицы измерения UASID (SAE J1979 Table B.1).
 */
export function buildMode06Formula(uasid: string | number): Mode06FormulaSpec {
  const uasidNum =
    typeof uasid === 'number'
      ? uasid & 0xff
      : Number.parseInt(String(uasid || '01').replace(/[^0-9A-Fa-f]/g, ''), 16) & 0xff;
  const scale: UasidScale = MODE06_UASID_TABLE[uasidNum] || {
    mul: 1,
    unit: '',
    signed: uasidNum >= 0x80
  };
  const rawExpr = scale.signed ? 'S16(A, B)' : 'U16(A, B)';
  const offset = scale.offset || 0;
  let formula = scale.mul === 1 ? rawExpr : `${rawExpr} * ${scale.mul}`;
  if (offset > 0) {
    formula = `${formula} + ${offset}`;
  } else if (offset < 0) {
    formula = `${formula} - ${Math.abs(offset)}`;
  }

  let decimals = 0;
  if (scale.mul < 0.001) decimals = 4;
  else if (scale.mul < 0.01) decimals = 3;
  else if (scale.mul < 0.1) decimals = 2;
  else if (scale.mul < 1) decimals = 1;

  return {
    formula,
    unit: scale.unit || '',
    decimals,
    signed: scale.signed,
    mul: scale.mul,
    offset
  };
}

/**
 * Генерирует определение живого пользовательского PID из результата бортового теста Mode 06
 * (команда `06 <MID>`, разбор нужного `TID` и масштабирование по SAE J1979 UASID).
 */
export function createCustomPidFromMode06Test(
  test: Mode06TestResult,
  options?: { header?: string; rxFilter?: string }
): CustomPidDef {
  const midHex = String(test?.mid || '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0');
  const tidHex = String(test?.tid || '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0');
  if (!/^[0-9A-F]{2}$/.test(midHex) || !/^[0-9A-F]{2}$/.test(tidHex)) {
    throw new Error('Некорректные коды MID/TID теста Mode 06');
  }
  const uasidHex = String(test?.uasid || '01')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0');
  const spec = buildMode06Formula(uasidHex);
  const midLabel = String(test.midName || `MID $${midHex}`).trim();
  const tidLabel = String(test.tidName || `TID $${tidHex}`).trim();
  const shortBase = midLabel.length > 22 ? `${midLabel.slice(0, 21)}…` : midLabel;

  return {
    id: `m6_${midHex.toLowerCase()}_${tidHex.toLowerCase()}`,
    title: `${midLabel}: ${tidLabel}`,
    shortTitle: `${shortBase} (${tidHex})`,
    cmd: `06${midHex}`,
    header: options?.header ? String(options.header).replace(/\s+/g, '').toUpperCase() : '',
    rxFilter: options?.rxFilter ? String(options.rxFilter).replace(/\s+/g, '').toUpperCase() : '',
    formula: spec.formula,
    unit: String(test.unit || spec.unit || ''),
    decimals: spec.decimals,
    priority: 3,
    mode06: {
      mid: midHex,
      tid: tidHex,
      uasid: uasidHex
    },
    supported: true
  };
}

// Типовые адреса CAN 11-bit блоков для сканера ЭБУ (ISO 15765-4 / ISO 14229)

/**
 * Извлекает и масштабирует значение заданного теста `(MID, TID)` из полезной нагрузки Mode 06 (`46 ...`).
 */
export function decodeMode06TestValue(
  payloadBytes: Uint8Array,
  mode06: Mode06SensorMeta,
  formula: string | null = null,
  formulaEngine: FormulaEngine = new FormulaEngine()
): number | null {
  if (!payloadBytes || payloadBytes.length < 10 || payloadBytes[0] !== 0x46) return null;
  const targetMid = Number.parseInt(mode06.mid, 16);
  const targetTid = Number.parseInt(mode06.tid, 16);
  if (!Number.isFinite(targetMid) || !Number.isFinite(targetTid)) return null;
  const expectedUasid = mode06.uasid ? Number.parseInt(mode06.uasid, 16) : Number.NaN;

  for (let i = 1; i + 8 < payloadBytes.length; i += 9) {
    const mid = payloadBytes[i];
    const tid = payloadBytes[i + 1];
    const uasid = payloadBytes[i + 2];
    if (mid !== targetMid || tid !== targetTid) continue;
    const valueBytes = payloadBytes.subarray(i + 3, i + 5);
    const useStoredFormula = Boolean(
      formula && (!Number.isFinite(expectedUasid) || uasid === expectedUasid)
    );
    const expr = useStoredFormula && formula ? formula : buildMode06Formula(uasid).formula;
    return formulaEngine.evaluate(expr, valueBytes);
  }
  return null;
}

export function decodeMode06Payload(bytes: Uint8Array): Mode06TestResult[] {
  if (!bytes || bytes.length < 10 || bytes[0] !== 0x46) return [];
  const tests: Mode06TestResult[] = [];
  const toSigned16 = (u16: number): number => (u16 > 0x7fff ? u16 - 0x10000 : u16);

  for (let i = 1; i + 8 < bytes.length; i += 9) {
    const mid = bytes[i];
    const tid = bytes[i + 1];
    const uasid = bytes[i + 2];
    const rawVal = (bytes[i + 3] << 8) | bytes[i + 4];
    const rawMin = (bytes[i + 5] << 8) | bytes[i + 6];
    const rawMax = (bytes[i + 7] << 8) | bytes[i + 8];
    if (mid === 0 && tid === 0 && uasid === 0) continue;

    const scale: UasidScale = MODE06_UASID_TABLE[uasid] || {
      mul: 1,
      unit: '',
      signed: uasid >= 0x80
    };
    const offset = scale.offset || 0;
    const vNum = (scale.signed ? toSigned16(rawVal) : rawVal) * scale.mul + offset;
    const minNum = (scale.signed ? toSigned16(rawMin) : rawMin) * scale.mul + offset;
    const maxNum = (scale.signed ? toSigned16(rawMax) : rawMax) * scale.mul + offset;
    const passed = vNum >= minNum && vNum <= maxNum;

    const midHex = mid.toString(16).toUpperCase().padStart(2, '0');
    const tidHex = tid.toString(16).toUpperCase().padStart(2, '0');
    const midName = MODE06_MID_NAMES[mid] || `MID $${midHex}`;
    const tidName = MODE06_TID_NAMES[tid] || `TID $${tidHex}`;

    tests.push({
      mid: midHex,
      tid: tidHex,
      uasid: uasid.toString(16).toUpperCase().padStart(2, '0'),
      midName,
      tidName,
      value: _round3(vNum),
      min: _round3(minNum),
      max: _round3(maxNum),
      unit: scale.unit || '',
      passed
    });
  }
  return tests;
}
