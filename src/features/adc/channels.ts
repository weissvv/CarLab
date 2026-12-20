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
    pendingDesc: 'Покой: 0.996–1.020\u00A0В (Bosch HFM5 116)',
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
