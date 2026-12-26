/**
 * Полный каталог стандартных PID OBD-II Mode 01 по открытому стандарту SAE J1979 / ISO 15031-5.
 * Содержит 120+ PID (диапазон 0x03..0xA6) с точными длинами полезной нагрузки, формулами декодирования,
 * приоритетами прореживания (`skipCyclesTarget`) и опциональными таблицами кодов состояний.
 */

import type { PidValueMap, SensorCategory, TelemetryData } from '../types';

export type NumericTelemetryKey = {
  [K in keyof TelemetryData]: TelemetryData[K] extends number ? K : never;
}[keyof TelemetryData];

export interface StandardMode01PidDef {
  pid: string;
  id: string;
  /** Поле корневого объекта TelemetryData (для базовых 25 PID); при null значение хранится в customSensors[id]. */
  targetField?: NumericTelemetryKey | null;
  bytes: number;
  priority: number;
  /** Число пропускаемых циклов между опросами (0 = каждый цикл, N > 0 = раз в N+1 циклов). */
  skipCyclesTarget: number;
  title: string;
  unit: string;
  decimals: number;
  category?: SensorCategory;
  valueMap?: PidValueMap;
  decode: (b: Uint8Array) => number;
}

function round1(v: number): number {
  return (v < 0 ? -Math.round(-v * 10) : Math.round(v * 10)) / 10;
}

function round2(v: number): number {
  return (v < 0 ? -Math.round(-v * 100) : Math.round(v * 100)) / 100;
}

function round3(v: number): number {
  return (v < 0 ? -Math.round(-v * 1000) : Math.round(v * 1000)) / 1000;
}

function u16(b: Uint8Array, off = 0): number {
  return (b[off] << 8) | b[off + 1];
}

function i16(b: Uint8Array, off = 0): number {
  const raw = (b[off] << 8) | b[off + 1];
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

function u32(b: Uint8Array, off = 0): number {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

function pct255(byte: number): number {
  return round1((byte * 100) / 255);
}

function trim128(byte: number): number {
  return round2(((byte - 128) * 100) / 128);
}

function widebandLambda(b: Uint8Array): number {
  return round3((u16(b, 0) * 2) / 65536);
}

function temp01(b: Uint8Array, off = 0): number {
  return round1(u16(b, off) / 10 - 40);
}

/** Справочник статусов топливной системы SAE J1979 PID 03. */
export const FUEL_SYSTEM_STATUS_MAP: PidValueMap = Object.freeze({
  '0': 'Выкл.',
  '1': 'Разомкнут (прогрев)',
  '2': 'Замкнут (по ДК)',
  '4': 'Разомкнут (нагрузка / ПХХ)',
  '8': 'Разомкнут (ошибка)',
  '16': 'Замкнут (ошибка ДК)'
});

/** Справочник типов топлива SAE J1979 PID 51. */
export const OBD_FUEL_TYPE_MAP: PidValueMap = Object.freeze({
  '0': 'Недоступно',
  '1': 'Бензин',
  '2': 'Метанол',
  '3': 'Этанол',
  '4': 'Дизель',
  '5': 'Пропан (LPG)',
  '6': 'Метан (CNG)',
  '7': 'Пропан',
  '8': 'Электро',
  '9': 'Битопливо (Бензин)',
  '10': 'Битопливо (Метанол)',
  '11': 'Битопливо (Этанол)',
  '12': 'Битопливо (LPG)',
  '13': 'Битопливо (CNG)',
  '14': 'Битопливо (Пропан)',
  '15': 'Битопливо (Электро)',
  '16': 'Битопливо (ДВС+Электро)',
  '17': 'Гибрид (Бензин)',
  '18': 'Гибрид (Этанол)',
  '19': 'Гибрид (Дизель)',
  '20': 'Гибрид (Электро)',
  '21': 'Гибрид (ДВС+Электро)',
  '22': 'Гибрид (Рекуперация)',
  '23': 'Битопливо (Дизель)'
});

/** Справочник стандартов OBD SAE J1979 PID 1C. */
export const OBD_STANDARD_MAP: PidValueMap = Object.freeze({
  '1': 'OBD-II (CARB)',
  '2': 'OBD (EPA)',
  '3': 'OBD / OBD-II',
  '4': 'OBD-I',
  '5': 'Не OBD',
  '6': 'EOBD (Европа)',
  '7': 'EOBD + OBD-II',
  '8': 'EOBD + OBD',
  '9': 'EOBD + OBD + OBD-II',
  '10': 'JOBD (Япония)',
  '11': 'JOBD + OBD-II',
  '12': 'JOBD + EOBD',
  '13': 'JOBD + EOBD + OBD-II',
  '17': 'EMD',
  '18': 'EMD+',
  '19': 'HD OBD-C',
  '20': 'HD OBD',
  '21': 'WWH-OBD',
  '23': 'HD EOBD-I',
  '24': 'HD EOBD-I N',
  '25': 'HD EOBD-II',
  '26': 'HD EOBD-II N',
  '28': 'OBDBr-1',
  '29': 'OBDBr-2',
  '30': 'KOBD',
  '31': 'IOBD-I',
  '32': 'IOBD-II',
  '33': 'HD EOBD-IV'
});

/**
 * Стандартные PID Mode 01 (SAE J1979 / ISO 15031-5).
 * Первые 25 PID сохраняют точные `id`, `targetField`, формулы и приоритеты базового набора CarLab.
 */
export const STANDARD_MODE01_PIDS: StandardMode01PidDef[] = [
  // === Базовые динамические (priority 1, skipCyclesTarget 0) ===
  {
    pid: '0C',
    id: 'rpm',
    targetField: 'rpm',
    bytes: 2,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Обороты двигателя',
    unit: 'об/мин',
    decimals: 0,
    category: 'main',
    decode: (b) => Math.round(u16(b) / 4)
  },
  {
    pid: '0D',
    id: 'speed',
    targetField: 'speed',
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Скорость автомобиля',
    unit: 'км/ч',
    decimals: 0,
    category: 'main',
    decode: (b) => b[0]
  },
  {
    pid: '11',
    id: 'throttle',
    targetField: 'throttle',
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Положение дросселя',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '04',
    id: 'calcLoad',
    targetField: 'calcLoad',
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Расчётная нагрузка ДВС',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '10',
    id: 'maf',
    targetField: 'maf',
    bytes: 2,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Расход воздуха (ДМРВ)',
    unit: 'кг/ч',
    decimals: 1,
    category: 'air',
    decode: (b) => round1((u16(b) / 100) * 3.6)
  },
  {
    pid: '0B',
    id: 'mapKpa',
    targetField: 'mapKpa',
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Давление во впуске (MAP)',
    unit: 'кПа',
    decimals: 0,
    category: 'air',
    decode: (b) => b[0]
  },
  {
    pid: '0E',
    id: 'spark',
    targetField: 'spark',
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Угол опережения (УОЗ)',
    unit: '°',
    decimals: 1,
    category: 'ignition',
    decode: (b) => round1(b[0] / 2 - 64)
  },
  {
    pid: '14',
    id: 'o2Volt',
    targetField: 'o2Volt',
    bytes: 2,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Датчик кислорода B1S1',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },

  // === Базовые средние (priority 3, skipCyclesTarget 2) ===
  {
    pid: '06',
    id: 'stft',
    targetField: 'stft',
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Краткосрочная корр. (STFT)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '07',
    id: 'ltft',
    targetField: 'ltft',
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Долгосрочная корр. (LTFT)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '15',
    id: 'o2Volt2',
    targetField: 'o2Volt2',
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B1S2',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '0A',
    id: 'fuelPressure',
    targetField: 'fuelPressureKpa',
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Давление топлива',
    unit: 'кПа',
    decimals: 0,
    category: 'fuel',
    decode: (b) => b[0] * 3
  },
  {
    pid: '5E',
    id: 'fuelRate',
    targetField: 'fuelRate',
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Расход топлива ДВС',
    unit: 'л/ч',
    decimals: 2,
    category: 'fuel',
    decode: (b) => round2(u16(b) / 20)
  },
  {
    pid: '44',
    id: 'targetLambda',
    targetField: 'targetLambda',
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданная лямбда (EQ)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '2E',
    id: 'purgeRate',
    targetField: 'purgeRate',
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Продувка адсорбера (EVAP)',
    unit: '%',
    decimals: 1,
    category: 'fuel',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '43',
    id: 'frlLoad',
    targetField: 'frlLoad',
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Абсолютная нагрузка',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => round1((u16(b) * 100) / 255)
  },

  // === Базовые медленные (priority 6–8, skipCyclesTarget 5–7) ===
  {
    pid: '05',
    id: 'temp',
    targetField: 'temp',
    bytes: 1,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура ОЖ',
    unit: '°C',
    decimals: 0,
    category: 'ignition',
    decode: (b) => b[0] - 40
  },
  {
    pid: '0F',
    id: 'intakeTemp',
    targetField: 'intakeTemp',
    bytes: 1,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура впуска (IAT)',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[0] - 40
  },
  {
    pid: '42',
    id: 'voltage',
    targetField: 'voltage',
    bytes: 2,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Напряжение ЭБУ',
    unit: 'В',
    decimals: 2,
    category: 'main',
    decode: (b) => round2(u16(b) / 1000)
  },
  {
    pid: '33',
    id: 'baroKpa',
    targetField: 'baroKpa',
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Барометрическое давление',
    unit: 'кПа',
    decimals: 0,
    category: 'air',
    decode: (b) => b[0]
  },
  {
    pid: '2F',
    id: 'fuelLevel',
    targetField: 'fuelLevel',
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Уровень топлива',
    unit: '%',
    decimals: 1,
    category: 'fuel',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '5C',
    id: 'oilTemp',
    targetField: 'oilTemp',
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Температура масла ДВС',
    unit: '°C',
    decimals: 0,
    category: 'ignition',
    decode: (b) => b[0] - 40
  },
  {
    pid: '46',
    id: 'ambientTemp',
    targetField: 'ambientTemp',
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Температура наружного воздуха',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[0] - 40
  },
  {
    pid: '3C',
    id: 'catTemp1',
    targetField: 'catTemp1',
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Температура катализатора B1S1',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b)
  },
  {
    pid: '1F',
    id: 'runTimeSec',
    targetField: 'runTimeSec',
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Время работы после пуска',
    unit: 'с',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u16(b)
  },

  // === Расширенный каталог SAE J1979 Mode 01 (03..1E) ===
  {
    pid: '03',
    id: 'fuelSystemStatus',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Статус топливной системы (B1)',
    unit: '',
    decimals: 0,
    category: 'fuel',
    valueMap: FUEL_SYSTEM_STATUS_MAP,
    decode: (b) => b[0]
  },
  {
    pid: '08',
    id: 'stftBank2',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Краткосрочная корр. Банк 2 (STFT2)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '09',
    id: 'ltftBank2',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Долгосрочная корр. Банк 2 (LTFT2)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '12',
    id: 'secondaryAirStatus',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Статус вторичного воздуха',
    unit: '',
    decimals: 0,
    category: 'air',
    valueMap: {
      '1': 'До катализатора',
      '2': 'После катализатора',
      '4': 'Наружный воздух / Выкл.',
      '8': 'Насос включён (диагностика)'
    },
    decode: (b) => b[0]
  },
  {
    pid: '16',
    id: 'o2VoltB1S3',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B1S3',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '17',
    id: 'o2VoltB1S4',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B1S4',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '18',
    id: 'o2VoltB2S1',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B2S1',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '19',
    id: 'o2VoltB2S2',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B2S2',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '1A',
    id: 'o2VoltB2S3',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B2S3',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '1B',
    id: 'o2VoltB2S4',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Датчик кислорода B2S4',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(b[0] / 200)
  },
  {
    pid: '1C',
    id: 'obdStandard',
    targetField: null,
    bytes: 1,
    priority: 10,
    skipCyclesTarget: 15,
    title: 'Стандарт OBD',
    unit: '',
    decimals: 0,
    category: 'obd2',
    valueMap: OBD_STANDARD_MAP,
    decode: (b) => b[0]
  },
  {
    pid: '1E',
    id: 'auxInputStatus',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Состояние доп. входа (PTO)',
    unit: '',
    decimals: 0,
    category: 'obd2',
    valueMap: { '0': 'Выкл.', '1': 'Активен' },
    decode: (b) => b[0] & 0x01
  },

  // === Пробеги, давление в рампе, ШДК, EGR, EVAP, катализатор (21..3F) ===
  {
    pid: '21',
    id: 'milDistanceKm',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Пробег с горящим MIL',
    unit: 'км',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u16(b)
  },
  {
    pid: '22',
    id: 'fuelRailRelKpa',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Давление в рампе (отн. впуска)',
    unit: 'кПа',
    decimals: 1,
    category: 'fuel',
    decode: (b) => round1(u16(b) * 0.079)
  },
  {
    pid: '23',
    id: 'fuelRailGdiKpa',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Давление в топливной рампе (GDI/Diesel)',
    unit: 'кПа',
    decimals: 0,
    category: 'fuel',
    decode: (b) => u16(b) * 10
  },
  {
    pid: '24',
    id: 'o2WbLambda1',
    targetField: null,
    bytes: 4,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'ШДК O2S1 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '25',
    id: 'o2WbLambda2',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S2 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '26',
    id: 'o2WbLambda3',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S3 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '27',
    id: 'o2WbLambda4',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S4 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '28',
    id: 'o2WbLambda5',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S5 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '29',
    id: 'o2WbLambda6',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S6 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '2A',
    id: 'o2WbLambda7',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S7 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '2B',
    id: 'o2WbLambda8',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S8 (лямбда, напр.)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '2C',
    id: 'egrCommanded',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданный клапан EGR',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '2D',
    id: 'egrError',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Ошибка регулирования EGR',
    unit: '%',
    decimals: 2,
    category: 'air',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '30',
    id: 'warmupsSinceClr',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Прогревов после сброса DTC',
    unit: 'шт',
    decimals: 0,
    category: 'obd2',
    decode: (b) => b[0]
  },
  {
    pid: '31',
    id: 'distSinceClrKm',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Пробег после сброса DTC',
    unit: 'км',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u16(b)
  },
  {
    pid: '32',
    id: 'evapVaporPressurePa',
    targetField: null,
    bytes: 2,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Давление паров EVAP',
    unit: 'Па',
    decimals: 2,
    category: 'fuel',
    decode: (b) => round2(i16(b) / 4)
  },
  {
    pid: '34',
    id: 'o2WbCurLambda1',
    targetField: null,
    bytes: 4,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'ШДК O2S1 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '35',
    id: 'o2WbCurLambda2',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S2 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '36',
    id: 'o2WbCurLambda3',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S3 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '37',
    id: 'o2WbCurLambda4',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S4 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '38',
    id: 'o2WbCurLambda5',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S5 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '39',
    id: 'o2WbCurLambda6',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S6 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '3A',
    id: 'o2WbCurLambda7',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S7 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '3B',
    id: 'o2WbCurLambda8',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S8 (лямбда, ток)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => widebandLambda(b)
  },
  {
    pid: '3D',
    id: 'catTempB2S1',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Температура катализатора B2S1',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b)
  },
  {
    pid: '3E',
    id: 'catTempB1S2',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Температура катализатора B1S2',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b)
  },
  {
    pid: '3F',
    id: 'catTempB2S2',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Температура катализатора B2S2',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b)
  },

  // === Педаль, дроссель, топливо, этанол, время MIL/DTC, впрыск (45..5D) ===
  {
    pid: '45',
    id: 'relThrottlePos',
    targetField: null,
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Относительное положение дросселя',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '47',
    id: 'absThrottlePosB',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Абсолютное положение дросселя B',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '48',
    id: 'absThrottlePosC',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Абсолютное положение дросселя C',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '49',
    id: 'pedalPosD',
    targetField: null,
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Положение педали газа D',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '4A',
    id: 'pedalPosE',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Положение педали газа E',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '4B',
    id: 'pedalPosF',
    targetField: null,
    bytes: 1,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Положение педали газа F',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '4C',
    id: 'cmdThrottleActuator',
    targetField: null,
    bytes: 1,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Заданный привод дросселя',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '4D',
    id: 'milTimeMin',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Время работы с MIL',
    unit: 'мин',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u16(b)
  },
  {
    pid: '4E',
    id: 'timeSinceClrMin',
    targetField: null,
    bytes: 2,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Время после сброса DTC',
    unit: 'мин',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u16(b)
  },
  {
    pid: '50',
    id: 'maxMafGs',
    targetField: null,
    bytes: 4,
    priority: 10,
    skipCyclesTarget: 15,
    title: 'Макс. предел ДМРВ',
    unit: 'г/с',
    decimals: 0,
    category: 'air',
    decode: (b) => b[0] * 10
  },
  {
    pid: '51',
    id: 'fuelTypeCode',
    targetField: null,
    bytes: 1,
    priority: 10,
    skipCyclesTarget: 15,
    title: 'Тип топлива (OBD)',
    unit: '',
    decimals: 0,
    category: 'fuel',
    valueMap: OBD_FUEL_TYPE_MAP,
    decode: (b) => b[0]
  },
  {
    pid: '52',
    id: 'ethanolPct',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Доля этанола в топливе',
    unit: '%',
    decimals: 1,
    category: 'fuel',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '53',
    id: 'evapAbsPressureKpa',
    targetField: null,
    bytes: 2,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Абс. давление паров EVAP',
    unit: 'кПа',
    decimals: 2,
    category: 'fuel',
    decode: (b) => round2(u16(b) / 200)
  },
  {
    pid: '54',
    id: 'evapPressureSignedPa',
    targetField: null,
    bytes: 2,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Давление системы EVAP (расшир.)',
    unit: 'Па',
    decimals: 0,
    category: 'fuel',
    decode: (b) => u16(b) - 32767
  },
  {
    pid: '55',
    id: 'stSecO2TrimB1',
    targetField: null,
    bytes: 2,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Кратк. корр. втор. ДК B1',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '56',
    id: 'ltSecO2TrimB1',
    targetField: null,
    bytes: 2,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Долг. корр. втор. ДК B1',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '57',
    id: 'stSecO2TrimB2',
    targetField: null,
    bytes: 2,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Кратк. корр. втор. ДК B2',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '58',
    id: 'ltSecO2TrimB2',
    targetField: null,
    bytes: 2,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Долг. корр. втор. ДК B2',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    decode: (b) => trim128(b[0])
  },
  {
    pid: '59',
    id: 'fuelRailAbsKpa',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Абс. давление в топливной рампе',
    unit: 'кПа',
    decimals: 0,
    category: 'fuel',
    decode: (b) => u16(b) * 10
  },
  {
    pid: '5A',
    id: 'relPedalPos',
    targetField: null,
    bytes: 1,
    priority: 1,
    skipCyclesTarget: 0,
    title: 'Относительное положение педали газа',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '5B',
    id: 'hybridBatteryLifePct',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Остаток ресурса АКБ гибрида',
    unit: '%',
    decimals: 1,
    category: 'obd2',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '5D',
    id: 'fuelInjectionTiming',
    targetField: null,
    bytes: 2,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Угол опережения впрыска топлива',
    unit: '°',
    decimals: 2,
    category: 'fuel',
    decode: (b) => round2(u16(b) / 128 - 210)
  },

  // === Крутящий момент, дизель, турбо, EGT, DPF, NOx, SCR (61..7F) ===
  {
    pid: '61',
    id: 'driverTorquePct',
    targetField: null,
    bytes: 1,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Запрошенный момент (водитель)',
    unit: '%',
    decimals: 0,
    category: 'dynamics',
    decode: (b) => b[0] - 125
  },
  {
    pid: '62',
    id: 'actualTorquePct',
    targetField: null,
    bytes: 1,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Фактический крутящий момент (%)',
    unit: '%',
    decimals: 0,
    category: 'dynamics',
    decode: (b) => b[0] - 125
  },
  {
    pid: '63',
    id: 'refTorqueNm',
    targetField: null,
    bytes: 2,
    priority: 10,
    skipCyclesTarget: 15,
    title: 'Опорный крутящий момент ДВС',
    unit: 'Н·м',
    decimals: 0,
    category: 'dynamics',
    decode: (b) => u16(b)
  },
  {
    pid: '64',
    id: 'idleTorquePct',
    targetField: null,
    bytes: 5,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Крутящий момент на ХХ (%)',
    unit: '%',
    decimals: 0,
    category: 'dynamics',
    decode: (b) => b[0] - 125
  },
  {
    pid: '66',
    id: 'mafSensorA',
    targetField: null,
    bytes: 5,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Датчик ДМРВ A (расшир.)',
    unit: 'кг/ч',
    decimals: 1,
    category: 'air',
    decode: (b) => {
      const raw = b[0] & 0x01 ? u16(b, 1) : b[0] & 0x02 ? u16(b, 3) : u16(b, 1);
      return round1((raw / 32) * 3.6);
    }
  },
  {
    pid: '67',
    id: 'ectSensor1',
    targetField: null,
    bytes: 3,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура ОЖ (датчик 1, расшир.)',
    unit: '°C',
    decimals: 0,
    category: 'ignition',
    decode: (b) => (b[0] & 0x01 ? b[1] : b[0] & 0x02 ? b[2] : b[1]) - 40
  },
  {
    pid: '68',
    id: 'iatSensor1',
    targetField: null,
    bytes: 3,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура впуска (датчик 1, расшир.)',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => (b[0] & 0x01 ? b[1] : b[0] & 0x02 ? b[2] : b[1]) - 40
  },
  {
    pid: '69',
    id: 'cmdEgrA',
    targetField: null,
    bytes: 7,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданный EGR A (расшир.)',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[1])
  },
  {
    pid: '6A',
    id: 'dieselIntakeAirFlowA',
    targetField: null,
    bytes: 5,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданный поток впуска (дизель A)',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[1])
  },
  {
    pid: '6B',
    id: 'egrTempB1S1',
    targetField: null,
    bytes: 5,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура EGR B1S1',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[1] - 40
  },
  {
    pid: '6C',
    id: 'cmdThrottleControlA',
    targetField: null,
    bytes: 5,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданная заслонка впуска A',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[1])
  },
  {
    pid: '6D',
    id: 'fuelRailTargetKpa',
    targetField: null,
    bytes: 6,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданное давление в рампе',
    unit: 'кПа',
    decimals: 0,
    category: 'fuel',
    decode: (b) => u16(b, 1) * 10
  },
  {
    pid: '6E',
    id: 'injPressureTargetKpa',
    targetField: null,
    bytes: 5,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Заданное давление впрыска',
    unit: 'кПа',
    decimals: 0,
    category: 'fuel',
    decode: (b) => u16(b, 1) * 10
  },
  {
    pid: '6F',
    id: 'turboInletPressureA',
    targetField: null,
    bytes: 3,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Давление на входе турбины A',
    unit: 'кПа',
    decimals: 0,
    category: 'air',
    decode: (b) => b[1]
  },
  {
    pid: '70',
    id: 'boostPressureActualA',
    targetField: null,
    bytes: 10,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Давление наддува (факт. A)',
    unit: 'кПа',
    decimals: 1,
    category: 'air',
    decode: (b) => round1(u16(b, 3) * 0.03125)
  },
  {
    pid: '71',
    id: 'vgtPositionA',
    targetField: null,
    bytes: 5,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Геометрия турбины VGT A',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[2])
  },
  {
    pid: '72',
    id: 'wastegatePosA',
    targetField: null,
    bytes: 5,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Вестгейт турбины A',
    unit: '%',
    decimals: 1,
    category: 'air',
    decode: (b) => pct255(b[2])
  },
  {
    pid: '73',
    id: 'exhaustPressureB1',
    targetField: null,
    bytes: 5,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Давление ОГ на выпуске B1',
    unit: 'кПа',
    decimals: 2,
    category: 'air',
    decode: (b) => round2(u16(b, 1) * 0.01)
  },
  {
    pid: '74',
    id: 'turboRpmA',
    targetField: null,
    bytes: 5,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Обороты турбины A',
    unit: 'об/мин',
    decimals: 0,
    category: 'air',
    decode: (b) => u16(b, 1)
  },
  {
    pid: '75',
    id: 'turboTempA',
    targetField: null,
    bytes: 7,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура турбины A',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[1] - 40
  },
  {
    pid: '76',
    id: 'turboTempB',
    targetField: null,
    bytes: 7,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура турбины B',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[1] - 40
  },
  {
    pid: '77',
    id: 'intercoolerTempB1S1',
    targetField: null,
    bytes: 5,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура интеркулера (CACT)',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[1] - 40
  },
  {
    pid: '78',
    id: 'egtB1S1',
    targetField: null,
    bytes: 9,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Температура ОГ (EGT B1S1)',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b, 1)
  },
  {
    pid: '79',
    id: 'egtB2S1',
    targetField: null,
    bytes: 9,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Температура ОГ (EGT B2S1)',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b, 1)
  },
  {
    pid: '7A',
    id: 'dpfDeltaPB1',
    targetField: null,
    bytes: 7,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Перепад давления DPF (Банк 1)',
    unit: 'кПа',
    decimals: 2,
    category: 'obd2',
    decode: (b) => round2(u16(b, 1) * 0.01)
  },
  {
    pid: '7B',
    id: 'dpfDeltaPB2',
    targetField: null,
    bytes: 7,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Перепад давления DPF (Банк 2)',
    unit: 'кПа',
    decimals: 2,
    category: 'obd2',
    decode: (b) => round2(u16(b, 1) * 0.01)
  },
  {
    pid: '7C',
    id: 'dpfTempB1',
    targetField: null,
    bytes: 9,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Температура сажевого фильтра DPF B1',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b, 1)
  },
  {
    pid: '7D',
    id: 'noxNteStatus',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Статус контроля NOx NTE',
    unit: '',
    decimals: 0,
    category: 'obd2',
    decode: (b) => b[0]
  },
  {
    pid: '7E',
    id: 'pmNteStatus',
    targetField: null,
    bytes: 1,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Статус контроля сажи PM NTE',
    unit: '',
    decimals: 0,
    category: 'obd2',
    decode: (b) => b[0]
  },
  {
    pid: '7F',
    id: 'totalEngineRunTimeSec',
    targetField: null,
    bytes: 13,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Общая наработка ДВС',
    unit: 'с',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u32(b, 1)
  },

  // === Современные PID SAE J1979 (83..A6) ===
  {
    pid: '83',
    id: 'noxB1S1',
    targetField: null,
    bytes: 5,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Датчик NOx B1S1',
    unit: 'ppm',
    decimals: 0,
    category: 'obd2',
    decode: (b) => u16(b, 1)
  },
  {
    pid: '84',
    id: 'manifoldSurfaceTemp',
    targetField: null,
    bytes: 1,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура поверхности коллектора',
    unit: '°C',
    decimals: 0,
    category: 'air',
    decode: (b) => b[0] - 40
  },
  {
    pid: '85',
    id: 'defTankLevelPct',
    targetField: null,
    bytes: 10,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Уровень реагента AdBlue / DEF',
    unit: '%',
    decimals: 1,
    category: 'obd2',
    decode: (b) => pct255(b[5])
  },
  {
    pid: '86',
    id: 'pmSensorB1',
    targetField: null,
    bytes: 5,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Датчик сажи PM B1',
    unit: 'мг/м³',
    decimals: 2,
    category: 'obd2',
    decode: (b) => round2(u16(b, 1) * 0.0125)
  },
  {
    pid: '87',
    id: 'mapSensorExtA',
    targetField: null,
    bytes: 5,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Давление во впуске MAP A (расшир.)',
    unit: 'кПа',
    decimals: 1,
    category: 'air',
    decode: (b) => round1(u16(b, 1) * 0.03125)
  },
  {
    pid: '8C',
    id: 'o2WideRangeB1S1',
    targetField: null,
    bytes: 17,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'ШДК O2S1 (широкий диапазон)',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    decode: (b) => round3(u16(b, 1) / 32768)
  },
  {
    pid: '8D',
    id: 'throttlePosG',
    targetField: null,
    bytes: 1,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Положение дросселя G',
    unit: '%',
    decimals: 1,
    category: 'main',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '8E',
    id: 'engineFrictionTorquePct',
    targetField: null,
    bytes: 1,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Потери на трение ДВС',
    unit: '%',
    decimals: 0,
    category: 'dynamics',
    decode: (b) => b[0] - 125
  },
  {
    pid: '94',
    id: 'noxWarningStatus',
    targetField: null,
    bytes: 12,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Состояние системы SCR / NOx',
    unit: '',
    decimals: 0,
    category: 'obd2',
    decode: (b) => b[0]
  },
  {
    pid: '98',
    id: 'egtExtB1S1',
    targetField: null,
    bytes: 9,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Температура ОГ B1S1 (расшир.)',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b, 1)
  },
  {
    pid: '99',
    id: 'egtExtB2S1',
    targetField: null,
    bytes: 9,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Температура ОГ B2S1 (расшир.)',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b, 1)
  },
  {
    pid: '9A',
    id: 'hvBatteryVolt',
    targetField: null,
    bytes: 6,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Напряжение тяговой АКБ (HV)',
    unit: 'В',
    decimals: 1,
    category: 'obd2',
    decode: (b) => round1(u16(b, 1) * 0.02)
  },
  {
    pid: '9B',
    id: 'defSensorLevelPct',
    targetField: null,
    bytes: 4,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Датчик уровня реагента DEF',
    unit: '%',
    decimals: 1,
    category: 'obd2',
    decode: (b) => pct255(b[0])
  },
  {
    pid: '9C',
    id: 'o2ExtSensorTemp',
    targetField: null,
    bytes: 17,
    priority: 6,
    skipCyclesTarget: 5,
    title: 'Температура ОГ / ДК (расшир.)',
    unit: '°C',
    decimals: 1,
    category: 'obd2',
    decode: (b) => temp01(b, 1)
  },
  {
    pid: '9D',
    id: 'fuelRateMultiGs',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Расход топлива ДВС (мульти, г/с)',
    unit: 'г/с',
    decimals: 2,
    category: 'fuel',
    decode: (b) => round2(u16(b, 0) * 0.02)
  },
  {
    pid: '9E',
    id: 'exhaustFlowRateKgh',
    targetField: null,
    bytes: 2,
    priority: 4,
    skipCyclesTarget: 3,
    title: 'Массовый расход ОГ',
    unit: 'кг/ч',
    decimals: 1,
    category: 'air',
    decode: (b) => round1(u16(b, 0) * 0.2)
  },
  {
    pid: 'A2',
    id: 'cylFuelRateMg',
    targetField: null,
    bytes: 2,
    priority: 2,
    skipCyclesTarget: 1,
    title: 'Цикловая подача топлива',
    unit: 'мг/такт',
    decimals: 2,
    category: 'fuel',
    decode: (b) => round2(u16(b, 0) / 32)
  },
  {
    pid: 'A4',
    id: 'actualGearRatio',
    targetField: null,
    bytes: 4,
    priority: 3,
    skipCyclesTarget: 2,
    title: 'Передаточное число КПП',
    unit: '',
    decimals: 3,
    category: 'dynamics',
    decode: (b) => round3(u16(b, 1) / 1000)
  },
  {
    pid: 'A6',
    id: 'odometerKm',
    targetField: null,
    bytes: 4,
    priority: 8,
    skipCyclesTarget: 7,
    title: 'Одометр (OBD)',
    unit: 'км',
    decimals: 1,
    category: 'main',
    decode: (b) => round1(u32(b, 0) / 10)
  }
];

export const MODE01_BY_HEX: ReadonlyMap<string, StandardMode01PidDef> = new Map(
  STANDARD_MODE01_PIDS.map((p) => [p.pid, p])
);

export const MODE01_BY_ID: ReadonlyMap<string, StandardMode01PidDef> = new Map(
  STANDARD_MODE01_PIDS.map((p) => [p.id, p])
);

/** Блоки битовых масок поддержки Mode 01 SAE J1979 (0100..01C0). */
export const MODE01_BITMASK_OFFSETS: readonly number[] = Object.freeze([
  0x20, 0x40, 0x60, 0x80, 0xa0, 0xc0
]);
