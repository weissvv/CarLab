/**
 * Каталог 11 каналов АЦП (Итэлма / Автэл М73) и форматирование значений.
 */

import type { AdcEvaluationResult } from '../../core/adc-evaluator';

export type AdcChannelKey = keyof AdcEvaluationResult['channels'];

export interface AdcChannelMeta {
  key: AdcChannelKey;
  title: string;
  highlight?: boolean;
  euro2Muted?: boolean;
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
    title: 'ДМРВ',
    highlight: true,
    rowId: 'rowAdcMaf',
    valId: 'adcMaf',
    healthId: 'healthAdcMaf',
    descId: 'descAdcMaf',
    barId: 'barAdcMaf',
    idleDesc: 'Эталон покоя: 0.996–1.020\u00A0В',
    pendingDesc: 'Покой: 0.996–1.020\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'tps',
    title: 'ДПДЗ',
    rowId: 'rowAdcThrottle',
    valId: 'adcThrottle',
    healthId: 'healthAdcThrottle',
    descId: 'descAdcThrottle',
    barId: 'barAdcThrottle',
    idleDesc: 'Потенциометр заслонки (покой: 0.35–0.65\u00A0В)',
    pendingDesc: 'Закрытая заслонка (0%): 0.35–0.65\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'volt',
    title: 'Бортовая сеть',
    rowId: 'rowAdcVolt',
    valId: 'adcVolt',
    healthId: 'healthAdcVolt',
    descId: 'descAdcVolt',
    barId: 'barAdcVolt',
    idleDesc: 'АКБ: 12.4–12.8\u00A0В | Генератор: 13.8–14.7\u00A0В',
    pendingDesc: 'Покой: ≥12.4\u00A0В • Генератор: 13.8–14.7\u00A0В',
    idleValue: '0.00 В',
    decimals: 2,
    unit: 'В'
  },
  {
    key: 'temp',
    title: 'ДТОЖ',
    rowId: 'rowAdcTemp',
    valId: 'adcTemp',
    healthId: 'healthAdcTemp',
    descId: 'descAdcTemp',
    barId: 'barAdcTemp',
    idleDesc: 'Сигнал терморезистора (0.2–4.8\u00A0В)',
    pendingDesc: 'Рабочий диапазон цепи: 0.20–4.80\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'airTemp',
    title: 'ДТВ',
    rowId: 'rowAdcAirTemp',
    valId: 'adcAirTemp',
    healthId: 'healthAdcAirTemp',
    descId: 'descAdcAirTemp',
    barId: 'barAdcAirTemp',
    idleDesc: 'Сигнал терморезистора воздуха (0.2–4.8\u00A0В)',
    pendingDesc: 'Рабочий диапазон цепи: 0.20–4.80\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'o2',
    title: 'ДК1',
    rowId: 'rowAdcO2',
    valId: 'adcO2',
    healthId: 'healthAdcO2',
    descId: 'descAdcO2',
    barId: 'barAdcO2',
    idleDesc: 'Опорное: 0.45\u00A0В | Регулирование: 0.1–0.9\u00A0В',
    pendingDesc: 'Переключение смеси: 0.1–0.9\u00A0В (опорное ~0.45\u00A0В)',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'o2_2',
    title: 'ДК2',
    euro2Muted: true,
    rowId: 'rowAdcO2_2',
    valId: 'adcO2_2',
    healthId: 'healthAdcO2_2',
    descId: 'descAdcO2_2',
    barId: 'barAdcO2_2',
    idleDesc: 'Контроль катализатора (0.55–0.78\u00A0В)',
    pendingDesc: 'Контроль катализатора (0.55–0.78\u00A0В)',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'roughRoad',
    title: 'ДНД',
    rowId: 'rowAdcRoughRoad',
    valId: 'adcRoughRoad',
    healthId: 'healthAdcRoughRoad',
    descId: 'descAdcRoughRoad',
    barId: 'barAdcRoughRoad',
    idleDesc: 'Опорный акселерометр: ~2.50\u00A0В в покое',
    pendingDesc: 'Опорное в покое: ~2.5\u00A0В',
    idleValue: '0.000 В',
    decimals: 3,
    unit: 'В'
  },
  {
    key: 'o2Resist1',
    title: 'Нагреватель ДК1',
    rowId: 'rowAdcO2Resist1',
    valId: 'adcO2Resist1',
    healthId: 'healthAdcO2Resist1',
    descId: 'descAdcO2Resist1',
    barId: 'barAdcO2Resist1',
    idleDesc: 'Сопротивление спирали подогрева (норма: 4–30\u00A0Ом)',
    pendingDesc: 'Сопротивление спирали подогрева (норма: 4–30\u00A0Ом)',
    idleValue: '0 Ом',
    decimals: 0,
    unit: 'Ом'
  },
  {
    key: 'o2Resist2',
    title: 'Нагреватель ДК2',
    euro2Muted: true,
    rowId: 'rowAdcO2Resist2',
    valId: 'adcO2Resist2',
    healthId: 'healthAdcO2Resist2',
    descId: 'descAdcO2Resist2',
    barId: 'barAdcO2Resist2',
    idleDesc: 'Сопротивление спирали подогрева (норма: 4–30\u00A0Ом)',
    pendingDesc: 'Сопротивление спирали подогрева (норма: 4–30\u00A0Ом)',
    idleValue: '0 Ом',
    decimals: 0,
    unit: 'Ом'
  },
  {
    key: 'valvePurge',
    title: 'Клапан КПА',
    rowId: 'rowAdcValvePurge',
    valId: 'adcValvePurge',
    healthId: 'healthAdcValvePurge',
    descId: 'descAdcValvePurge',
    barId: 'barAdcValvePurge',
    idleDesc: 'Напряжение в цепи управления (0–14.8\u00A0В)',
    pendingDesc: 'Контроль цепи клапана продувки адсорбера',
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
 * 18 расширенных каналов АЦП для CAN-блоков ВАЗ/УАЗ (М74/М74.8/М74.9/М86/ME17.9.7).
 * Вместе с 11 базовыми каналами `ADC_CHANNELS` дают до 29 каналов на вкладке АЦП,
 * не изменяя контракт анализатора `adc-evaluator.ts`.
 */
export const EXTENDED_ADC_CHANNELS: readonly ExtendedAdcChannelMeta[] = Object.freeze([
  {
    key: 'adcTps1',
    title: 'ДПДЗ-1 (E-Gas)',
    desc: 'Основной датчик положения дросселя (0.3–4.7\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcTps2',
    title: 'ДПДЗ-2 (E-Gas)',
    desc: 'Дублирующий датчик дросселя (противофаза, сумма ≈ 5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcPedal1',
    title: 'Педаль газа 1',
    desc: 'Основной канал датчика педали акселератора (0.3–4.6\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcPedal2',
    title: 'Педаль газа 2',
    desc: 'Контрольный канал педали (≈ 1/2 напряжения канала 1)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcKnockBg',
    title: 'Фоновый шум ДД',
    desc: 'Усреднённый уровень сигнала датчика детонации (22\u00A000\u00A007 / 21\u00A007)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcAcPressureV',
    title: 'Датчик давления кондиционера',
    desc: 'Напряжение датчика давления хладагента (0.5–4.5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcAcPressureBar',
    title: 'Давление хладагента',
    desc: 'Расчётное давление в контуре кондиционера',
    unit: 'бар',
    decimals: 2,
    maxScale: 25
  },
  {
    key: 'adcHumidityV',
    title: 'Доп. канал АЦП (байт 30)',
    desc: 'Дополнительный аналоговый вход ЭБУ М86 / CAN (0–5\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'adcAux200D',
    title: 'Вспом. канал М86 (20 0D)',
    desc: 'Контрольный канал напряжения / уровня М86',
    unit: 'В',
    decimals: 2,
    maxScale: 15
  },
  {
    key: 'adcBrakeSwitch1',
    title: 'Концевик педали тормоза 1',
    desc: 'Основной дискретный вход выключателя стоп-сигнала',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcBrakeSwitch2',
    title: 'Концевик педали тормоза 2',
    desc: 'Дублирующий вход педали тормоза (контроль E-Gas)',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcClutchSwitch',
    title: 'Концевик педали сцепления',
    desc: 'Состояние выключателя сцепления (круиз / демпфирование)',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcAcSwitch',
    title: 'Вход запроса кондиционера',
    desc: 'Дискретный сигнал включения кондиционера в ЭБУ',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcIgnDiag',
    title: 'Диагностика зажигания (байт 24)',
    desc: 'Код состояния цепей зажигания из кадра АЦП 22\u00A000\u00A003',
    unit: 'raw',
    decimals: 0,
    maxScale: 255
  },
  {
    key: 'adcDiagFlag4',
    title: 'Диагностический флаг 4 (байт 25)',
    desc: 'Дискретный диагностический вход (бит 4 байта концевиков)',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcDiagFlag5',
    title: 'Диагностический флаг 5 (байт 25)',
    desc: 'Дискретный диагностический вход (бит 5 байта концевиков)',
    unit: 'flag',
    decimals: 0,
    maxScale: 1
  },
  {
    key: 'adcExtraTemp',
    title: 'Доп. температура (байт 28)',
    desc: 'Дополнительный температурный канал кадра АЦП 22\u00A000\u00A003',
    unit: '°C',
    decimals: 0,
    maxScale: 130
  },
  {
    key: 'adcExtraRpm',
    title: 'Доп. обороты (байт 29)',
    desc: 'Контрольный канал оборотов из кадра АЦП 22\u00A000\u00A003',
    unit: 'об/мин',
    decimals: 0,
    maxScale: 7000
  }
]);

/** 8 каналов АЦП заводского ГБО (М86 CNG / УАЗ М86, кадр `22 00 04`). */
export const CNG_ADC_CHANNELS: readonly ExtendedAdcChannelMeta[] = Object.freeze([
  {
    key: 'cngAdcHighPress',
    title: 'АЦП высокого давления газа',
    desc: 'Датчик давления газа в баллонах CNG (0.2–4.8\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcLowPress',
    title: 'АЦП низкого давления газа',
    desc: 'Датчик давления газа в рампе форсунок (0.2–4.8\u00A0В)',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcGasTemp',
    title: 'АЦП температуры газа',
    desc: 'Терморезистор температуры газа на входе рампы',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcReducerTemp',
    title: 'АЦП температуры редуктора',
    desc: 'Терморезистор обогрева газового редуктора',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcFuelType',
    title: 'АЦП переключателя газ/бензин',
    desc: 'Вход кнопки выбора вида топлива',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcGasLevel',
    title: 'АЦП уровня газа',
    desc: 'Аналоговый канал датчика запаса газа',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcPetrolLevel',
    title: 'АЦП уровня бензина',
    desc: 'Аналоговый канал датчика уровня бензина',
    unit: 'В',
    decimals: 3,
    maxScale: 5
  },
  {
    key: 'cngAdcRefuelSwitch',
    title: 'АЦП концевика лючка заправки ГБО',
    desc: 'Концевик заправочного лючка / кнопки заправки ГБО (0–5\u00A0В)',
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
