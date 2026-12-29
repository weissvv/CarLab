/**
 * Каталог 11 каналов АЦП (Итэлма / Автэл М73) и форматирование значений.
 */

import type { AdcEvaluationResult } from '../../core/adc-evaluator';

export type AdcChannelKey = keyof AdcEvaluationResult['channels'];

export interface AdcChannelMeta {
  key: AdcChannelKey;
  title: string;
  highlight?: boolean;
  rowId: string;
  valId: string;
  healthId: string;
  descId: string;
  barId: string;
  idleDesc: string;
  pendingDesc: string;
  idleValue: string;
  decimals: number;
  unit: 'В' | 'Ом';
}

export const ADC_CHANNELS: readonly AdcChannelMeta[] = Object.freeze([
  {
    key: 'maf',
    title: 'ДМРВ — расход воздуха',
    highlight: true,
    rowId: 'rowAdcMaf',
    valId: 'adcMaf',
    healthId: 'healthAdcMaf',
    descId: 'descAdcMaf',
    barId: 'barAdcMaf',
    idleDesc: 'Норма на заглушенном двигателе: 0.996–1.020\u00A0В',
    pendingDesc: 'На заглушенном двигателе: 0.996–1.020\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'tps',
    title: 'ДПДЗ — дроссельная заслонка',
    rowId: 'rowAdcThrottle',
    valId: 'adcThrottle',
    healthId: 'healthAdcThrottle',
    descId: 'descAdcThrottle',
    barId: 'barAdcThrottle',
    idleDesc: 'Датчик положения дросселя (закрыта: 0.35–0.65\u00A0В)',
    pendingDesc: 'Закрытая заслонка (0%): 0.35–0.65\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'volt',
    title: 'Бортовая сеть (АКБ / генератор)',
    rowId: 'rowAdcVolt',
    valId: 'adcVolt',
    healthId: 'healthAdcVolt',
    descId: 'descAdcVolt',
    barId: 'barAdcVolt',
    idleDesc: 'Аккумулятор: 12.4–12.8\u00A0В | Генератор: 13.8–14.7\u00A0В',
    pendingDesc: 'Аккумулятор: ≥12.4\u00A0В • Генератор: 13.8–14.7\u00A0В',
    idleValue: '0.00 В',
    decimals: 2,
    unit: 'В'
  },
  {
    key: 'temp',
    title: 'ДТОЖ — температура ОЖ',
    rowId: 'rowAdcTemp',
    valId: 'adcTemp',
    healthId: 'healthAdcTemp',
    descId: 'descAdcTemp',
    barId: 'barAdcTemp',
    idleDesc: 'Датчик температуры охлаждающей жидкости (0.2–4.8\u00A0В)',
    pendingDesc: 'Рабочий диапазон сигнала: 0.20–4.80\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'airTemp',
    title: 'ДТВ — температура впуска',
    rowId: 'rowAdcAirTemp',
    valId: 'adcAirTemp',
    healthId: 'healthAdcAirTemp',
    descId: 'descAdcAirTemp',
    barId: 'barAdcAirTemp',
    idleDesc: 'Датчик температуры воздуха на впуске (0.2–4.8\u00A0В)',
    pendingDesc: 'Рабочий диапазон сигнала: 0.20–4.80\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'o2',
    title: 'ДК1 (Лямбда 1) — до катализатора',
    rowId: 'rowAdcO2',
    valId: 'adcO2',
    healthId: 'healthAdcO2',
    descId: 'descAdcO2',
    barId: 'barAdcO2',
    idleDesc: 'Управляющий датчик • норма в работе: 0.1–0.9\u00A0В',
    pendingDesc: 'Регулирование смеси: 0.1–0.9\u00A0В (опорное ~0.45\u00A0В)',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'o2_2',
    title: 'ДК2 (Лямбда 2) — после катализатора',
    rowId: 'rowAdcO2_2',
    valId: 'adcO2_2',
    healthId: 'healthAdcO2_2',
    descId: 'descAdcO2_2',
    barId: 'barAdcO2_2',
    idleDesc: 'Диагностический датчик (норма: 0.55–0.78\u00A0В)',
    pendingDesc: 'Контроль катализатора (0.55–0.78\u00A0В)',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'roughRoad',
    title: 'ДНД — датчик неровной дороги',
    rowId: 'rowAdcRoughRoad',
    valId: 'adcRoughRoad',
    healthId: 'healthAdcRoughRoad',
    descId: 'descAdcRoughRoad',
    barId: 'barAdcRoughRoad',
    idleDesc: 'Норма на неподвижном авто: ~2.50\u00A0В',
    pendingDesc: 'В покое: ~2.5\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'o2Resist1',
    title: 'Нагреватель ДК1 (сопротивление)',
    rowId: 'rowAdcO2Resist1',
    valId: 'adcO2Resist1',
    healthId: 'healthAdcO2Resist1',
    descId: 'descAdcO2Resist1',
    barId: 'barAdcO2Resist1',
    idleDesc: 'Сопротивление нагревателя (норма: 4–30\u00A0Ом)',
    pendingDesc: 'Сопротивление нагревателя (норма: 4–30\u00A0Ом)',
    idleValue: '0 Ом',
    decimals: 0,
    unit: 'Ом'
  },
  {
    key: 'o2Resist2',
    title: 'Нагреватель ДК2 (сопротивление)',
    rowId: 'rowAdcO2Resist2',
    valId: 'adcO2Resist2',
    healthId: 'healthAdcO2Resist2',
    descId: 'descAdcO2Resist2',
    barId: 'barAdcO2Resist2',
    idleDesc: 'Сопротивление нагревателя (норма: 4–30\u00A0Ом)',
    pendingDesc: 'Сопротивление нагревателя (норма: 4–30\u00A0Ом)',
    idleValue: '0 Ом',
    decimals: 0,
    unit: 'Ом'
  },
  {
    key: 'valvePurge',
    title: 'КПА — клапан продувки адсорбера',
    rowId: 'rowAdcValvePurge',
    valId: 'adcValvePurge',
    healthId: 'healthAdcValvePurge',
    descId: 'descAdcValvePurge',
    barId: 'barAdcValvePurge',
    idleDesc: 'Напряжение в цепи клапана (0–14.8\u00A0В)',
    pendingDesc: 'Проверка цепи клапана вентиляции бака',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  }
]);

export function formatAdcChannelValue(meta: AdcChannelMeta, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (meta.unit === 'Ом') return `${Math.round(value)} Ом`;
  return `${value.toFixed(meta.decimals)} В`;
}

export type ExtendedAdcUnit = 'В' | 'бар' | '°C' | 'об/мин' | 'flag' | 'raw';

export interface ExtendedAdcChannelMeta {
  key: string;
  title: string;
  desc: string;
  unit: ExtendedAdcUnit;
  decimals: number;
  maxScale: number;
}

/**
 * 18 расширенных каналов АЦП для CAN-блоков ВАЗ (М74/М74.8/М74.9/М86/ME17.9.7).
 * Вместе с 11 базовыми каналами `ADC_CHANNELS` дают до 29 каналов на вкладке АЦП,
 * не изменяя контракт анализатора `adc-evaluator.ts`.
 */
export const EXTENDED_ADC_CHANNELS: readonly ExtendedAdcChannelMeta[] = Object.freeze([
  {
    key: 'adcTps1',
    title: 'ДПДЗ — датчик дросселя 1 (АЦП)',
    desc: 'Основной датчик электронной заслонки (0.3–4.7\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcTps2',
    title: 'ДПДЗ — датчик дросселя 2 (АЦП)',
    desc: 'Дублирующий датчик заслонки (в сумме с 1-м ≈ 5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcPedal1',
    title: 'Датчик педали газа 1 (АЦП)',
    desc: 'Основной сигнал педали газа (0.3–4.6\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcPedal2',
    title: 'Датчик педали газа 2 (АЦП)',
    desc: 'Контрольный сигнал педали (≈ половина от датчика 1)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcKnockBg',
    title: 'Датчик детонации — ДД (АЦП)',
    desc: 'Сигнал датчика детонации (0–5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcFanMidpointV',
    title: 'Средняя точка вентиляторов',
    desc: 'Напряжение средней точки вентиляторов охлаждения (0–15\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 15
  },
  {
    key: 'adcAltSignal',
    title: 'Сигнал с генератора',
    desc: 'Контрольный сигнал состояния генератора',
    unit: 'raw',
    decimals: 0,
    maxScale: 255
  },
  {
    key: 'adcAcPressureV',
    title: 'Датчик давления кондиционера',
    desc: 'Напряжение датчика давления фреона (0.5–4.5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcAcPressureBar',
    title: 'Давление в кондиционере',
    desc: 'Расчётное давление фреона в системе',
    unit: 'бар',
    decimals: 2,
    maxScale: 25
  },
  {
    key: 'adcHumidityV',
    title: 'Аналоговый вход КК/ОС (АЦП)',
    desc: 'Напряжение аналогового входа круиз-контроля / доп. датчика (0–5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcAux200D',
    title: 'Контрольный канал М86',
    desc: 'Дополнительный канал напряжения блока М86',
    unit: 'В',
    decimals: 2,
    maxScale: 15
  },
  {
    key: 'adcBrakeSwitch1',
    title: 'Концевик педали тормоза 1',
    desc: 'Основной выключатель стоп-сигнала',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcBrakeSwitch2',
    title: 'Концевик педали тормоза 2',
    desc: 'Дублирующий выключатель педали тормоза',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcClutchSwitch',
    title: 'Концевик педали сцепления',
    desc: 'Выключатель педали сцепления (круиз-контроль и плавность хода)',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcAcSwitch',
    title: 'Запрос включения кондиционера',
    desc: 'Сигнал кнопки кондиционера в блок управления',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcIgnDiag',
    title: 'Состояние цепей зажигания',
    desc: 'Служебный код проверки цепей зажигания',
    unit: 'raw',
    decimals: 0,
    maxScale: 255
  },
  {
    key: 'adcDiagFlag4',
    title: 'Круиз-контроль / ограничитель (вход 1)',
    desc: 'Дискретный вход 1 системы круиз-контроля и ограничителя скорости',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcDiagFlag5',
    title: 'Круиз-контроль / ограничитель (вход 2)',
    desc: 'Дискретный вход 2 системы круиз-контроля и ограничителя скорости',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcExtraTemp',
    title: 'Температура генератора',
    desc: 'Температура генератора по данным блока управления (°C)',
    unit: '°C',
    decimals: 0,
    maxScale: 130
  },
  {
    key: 'adcExtraRpm',
    title: 'Обороты генератора',
    desc: 'Частота вращения ротора генератора (об/мин)',
    unit: 'об/мин',
    decimals: 0,
    maxScale: 7000
  }
]);

/** 8 каналов АЦП заводского ГБО (М86 CNG, кадр `22 00 04`). */
export const CNG_ADC_CHANNELS: readonly ExtendedAdcChannelMeta[] = Object.freeze([
  {
    key: 'cngAdcHighPress',
    title: 'Давление газа в баллонах',
    desc: 'Датчик высокого давления газа (0.2–4.8\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcLowPress',
    title: 'Давление газа на форсунках',
    desc: 'Датчик низкого давления газа в рампе (0.2–4.8\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcGasTemp',
    title: 'Температура газа',
    desc: 'Датчик температуры газа перед форсунками',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcReducerTemp',
    title: 'Температура газового редуктора',
    desc: 'Датчик прогрева газового редуктора',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcFuelType',
    title: 'Кнопка «Газ / Бензин»',
    desc: 'Сигнал переключателя вида топлива',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcGasLevel',
    title: 'Уровень газа',
    desc: 'Датчик запаса газа в баллонах',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcPetrolLevel',
    title: 'Уровень бензина',
    desc: 'Датчик уровня бензина в баке',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcRefuelSwitch',
    title: 'Лючок заправки газа',
    desc: 'Датчик открытия лючка или кнопки заправки ГБО (0–5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  }
]);

export function formatExtendedAdcValue(
  meta: ExtendedAdcChannelMeta,
  value: number | null | undefined
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (meta.unit === 'flag') return value !== 0 ? 'Вкл' : 'Выкл';
  if (meta.unit === 'бар') return `${value.toFixed(meta.decimals)} бар`;
  if (meta.unit === '°C') return `${value.toFixed(meta.decimals)} °C`;
  if (meta.unit === 'об/мин') return `${Math.round(value)} об/мин`;
  if (meta.unit === 'raw') return String(Math.round(value));
  return `${value.toFixed(meta.decimals)} В`;
}
