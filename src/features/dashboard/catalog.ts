/**
 * Декларативный каталог виджетов, групп профилей, флагов ЭБУ и ключей localStorage
 * для приборной панели CarLab. Построен напрямую на базе `src/core/sensors.ts`.
 */

import { STANDARD_MODE01_PIDS } from '../../core/protocols/obd2-pid-catalog';
import {
  obdHasFuelPer100,
  obdHasFuelRate,
  obdHasMafOrSd,
  SENSOR_DEFINITIONS
} from '../../core/sensors';
import type {
  ObdPidPredicate,
  PidValueMap,
  ProfileGroup,
  SensorCategory,
  SensorDefinition
} from '../../core/types';
import type { DashboardLayoutEntry, WidgetSize } from './layout-presets';

export type { DashboardLayoutEntry, WidgetSize };

export interface DashboardWidgetMeta {
  id: string;
  title: string;
  desc: string;
  category: SensorCategory;
  groups: readonly ProfileGroup[];
  defaultSize?: WidgetSize;
  system?: boolean;
  isExtra?: boolean;
  isExtendedObd?: boolean;
  isCustom?: boolean;
  customId?: string;
  obdPid?: string;
  field?: string;
  unit?: string;
  decimals?: number;
  valueMap?: PidValueMap | null;
  supported?: boolean;
  obdCheck?: ObdPidPredicate;
}

export const PROFILE_GROUP_STORAGE_KEYS: Readonly<Record<ProfileGroup, string>> = Object.freeze({
  m73: 'carlab_dashboard_layout_v2',
  vaz_kline: 'carlab_dashboard_layout_v3_vaz_kline',
  vag: 'carlab_dashboard_layout_v3_vag',
  obd2: 'carlab_dashboard_layout_v3_obd2'
});

export const REMOVED_CUSTOM_STORAGE_KEY = 'carlab_dashboard_removed_custom_v1';
export const FLAGS_STORAGE_KEY = 'carlab_flags_layout_v1';

export const CUSTOM_OSC_PALETTE: readonly string[] = [
  '#00F5A0',
  '#64D2FF',
  '#FFD60A',
  '#FF9F0A',
  '#BF5AF2',
  '#30D158',
  '#FF6482',
  '#0A84FF'
];

export const STANDARD_WIDGETS_CATALOG: readonly DashboardWidgetMeta[] = Object.freeze([
  {
    id: 'hero-gauges',
    title: 'Спидометр и Тахометр',
    category: 'main',
    desc: 'Главные цифровые приборы скорости и оборотов',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    defaultSize: 'wide'
  },
  {
    id: 'misfires',
    title: 'Пропуски зажигания',
    category: 'main',
    desc: 'Счётчики пропусков по всем 4 цилиндрам',
    groups: ['m73'],
    defaultSize: 'wide'
  },
  {
    id: 'maf',
    title: 'Расход воздуха',
    category: 'air',
    desc: 'Количество воздуха, поступающего в двигатель (кг/ч)',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasMafOrSd
  },
  {
    id: 'cycle-air',
    title: 'Воздух за такт',
    category: 'air',
    desc: 'Наполнение цилиндра воздухом за один такт (мг/такт)',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: (hasPid) => hasPid('0C') && (hasPid('10') || hasPid('0B'))
  },
  {
    id: 'inj-time',
    title: 'Время впрыска',
    category: 'fuel',
    desc: 'Время открытия форсунок (мс)',
    groups: ['m73', 'vaz_kline', 'vag']
  },
  {
    id: 'duty',
    title: 'Загрузка форсунок',
    category: 'fuel',
    desc: 'Процент загруженности форсунок (%)',
    groups: ['m73', 'vaz_kline']
  },
  {
    id: 'mult-adapt',
    title: 'Коррекция (под нагрузкой)',
    category: 'fuel',
    desc: 'Долговременная коррекция смеси в движении',
    groups: ['m73']
  },
  {
    id: 'add-adapt',
    title: 'Коррекция (на холостых)',
    category: 'fuel',
    desc: 'Смещение подачи топлива на холостом ходу (%)',
    groups: ['m73']
  },
  {
    id: 'spark',
    title: 'Зажигание и детонация',
    category: 'ignition',
    desc: 'Угол опережения зажигания и коррекция при детонации',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0E')
  },
  {
    id: 'throttle',
    title: 'Дроссельная заслонка',
    category: 'main',
    desc: 'Степень открытия дроссельной заслонки (%)',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('11')
  },
  {
    id: 'temp',
    title: 'Температура двигателя',
    category: 'ignition',
    desc: 'Температура охлаждающей жидкости со шкалой',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('05')
  },
  {
    id: 'intake-temp',
    title: 'Температура воздуха',
    category: 'air',
    desc: 'Температура воздуха на впуске',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0F')
  },
  {
    id: 'voltage',
    title: 'Бортовая сеть',
    category: 'main',
    desc: 'Напряжение аккумулятора и генератора (В)',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2']
  },
  {
    id: 'rough-road',
    title: 'Неровная дорога',
    category: 'main',
    desc: 'Датчик тряски кузова (ускорение в g)',
    groups: ['m73']
  },
  {
    id: 'fuel-rate',
    title: 'Текущий расход',
    category: 'fuel',
    desc: 'Мгновенный расход топлива в л/ч',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasFuelRate
  },
  {
    id: 'iac',
    title: 'Регулятор холостого хода',
    category: 'air',
    desc: 'Положение клапана холостого хода (шаги)',
    groups: ['m73', 'vaz_kline']
  },
  {
    id: 'frl-load',
    title: 'Нагрузка двигателя',
    category: 'air',
    desc: 'Текущая нагрузка на двигатель (%)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('43')
  },
  {
    id: 'calc-load',
    title: 'Расчётная нагрузка',
    category: 'air',
    desc: 'Относительное наполнение воздухом (%)',
    groups: ['m73', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('04')
  },
  {
    id: 'o2-volt',
    title: 'Живой график датчиков',
    category: 'fuel',
    desc: 'График любого выбранного датчика в реальном времени',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2']
  },
  {
    id: 'o2-volt2',
    title: 'Датчик кислорода 2',
    category: 'fuel',
    desc: 'Датчик после катализатора (В)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('15')
  },
  {
    id: 'lambda-corr',
    title: 'Коррекция смеси',
    category: 'fuel',
    desc: 'Текущий коэффициент регулирования топлива',
    groups: ['m73', 'vaz_kline']
  },
  {
    id: 'target-lambda',
    title: 'Целевой состав смеси',
    category: 'fuel',
    desc: 'Заданный блоком состав топливной смеси',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('44')
  },
  {
    id: 'purge-rate',
    title: 'Продувка бака',
    category: 'fuel',
    desc: 'Степень открытия клапана вентиляции бака (%)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('2E')
  },
  {
    id: 'altitude',
    title: 'Поправка по высоте',
    category: 'air',
    desc: 'Коррекция топлива по атмосферному давлению',
    groups: ['m73']
  },
  {
    id: 'ecu-flags',
    title: 'Режимы работы двигателя',
    category: 'main',
    desc: 'Индикаторы холостого хода, вентиляторов и Check Engine',
    groups: ['m73', 'vaz_kline'],
    defaultSize: 'wide'
  },
  {
    id: 'logger-card',
    title: 'Запись поездки',
    category: 'main',
    desc: 'Запись поездки, автозапись и сохранение в таблицу',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    defaultSize: 'wide',
    system: true
  }
]);

const EXTRA_SENSOR_TITLE_OVERRIDES: Readonly<Record<string, string>> = {
  'extra-fuel-inst': 'Мгновенный расход',
  'extra-map': 'Давление впуска',
  'extra-boost': 'Наддув',
  'extra-stft': 'Быстрая коррекция',
  'extra-ltft': 'Долгая коррекция',
  'extra-cat-temp': 'Катализатор',
  'extra-baro': 'Атмосферное давление'
};

function buildExtraSensorsCatalog(defs: readonly SensorDefinition[]): DashboardWidgetMeta[] {
  const out: DashboardWidgetMeta[] = [];
  for (const def of defs) {
    if (!def.widgetId?.startsWith('extra-')) continue;
    const wid = def.widgetId;
    out.push({
      id: wid,
      title: EXTRA_SENSOR_TITLE_OVERRIDES[wid] || def.title,
      desc: def.desc || `Показание датчика${def.unit ? ` (${def.unit})` : ''}`,
      category: def.category,
      groups: def.groups ? [...def.groups] : ['m73', 'vaz_kline', 'vag', 'obd2'],
      field: def.field || def.id,
      unit: def.unit,
      decimals: def.decimals,
      isExtra: true,
      ...(def.obdCheck ? { obdCheck: def.obdCheck } : {})
    });
  }
  return out;
}

export const EXTRA_SENSORS_CATALOG: readonly DashboardWidgetMeta[] = Object.freeze(
  buildExtraSensorsCatalog(SENSOR_DEFINITIONS)
);

function buildExtendedMode01WidgetsCatalog(): DashboardWidgetMeta[] {
  const out: DashboardWidgetMeta[] = [];
  for (const p of STANDARD_MODE01_PIDS) {
    if (p.targetField) continue;
    out.push({
      id: `obd:${p.id}`,
      customId: p.id,
      obdPid: p.pid,
      title: p.title,
      desc: `Показание автомобиля${p.unit ? ` (${p.unit})` : ''}`,
      unit: p.unit,
      decimals: p.decimals,
      valueMap: p.valueMap ?? null,
      category: p.category || 'obd2',
      groups: ['obd2'],
      isExtra: true,
      isExtendedObd: true,
      obdCheck: (hasPid) => hasPid(p.pid)
    });
  }
  return out;
}

export const EXTENDED_MODE01_WIDGETS_CATALOG: readonly DashboardWidgetMeta[] = Object.freeze(
  buildExtendedMode01WidgetsCatalog()
);

export {
  collectActiveObdSensorIds,
  DEFAULT_GROUP_LAYOUTS,
  type EcuFlagMeta,
  FLAGS_CATALOG,
  type FlagLayoutEntry
} from './layout-presets';
export { obdHasFuelPer100, obdHasFuelRate, obdHasMafOrSd };
