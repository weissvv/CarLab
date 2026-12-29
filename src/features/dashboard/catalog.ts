/**
 * Декларативный каталог виджетов, групп профилей, флагов ЭБУ и ключей localStorage
 * для приборной панели CarLab. Построен напрямую на базе `src/core/sensors.ts`.
 */

import { STANDARD_MODE01_PIDS } from '../../core/protocols/obd2-pid-catalog';
import { obdHasFuelRate, obdHasMafOrSd, SENSOR_DEFINITIONS } from '../../core/sensors';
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
    title: 'Массовый расход воздуха (ДМРВ)',
    category: 'air',
    desc: 'Массовый расход воздуха, поступающего в двигатель (кг/ч)',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasMafOrSd
  },
  {
    id: 'cycle-air',
    title: 'Цикловой расход воздуха (ЦРВ)',
    category: 'air',
    desc: 'Наполнение цилиндра воздухом за один такт (мг/такт)',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: (hasPid) => hasPid('0C') && (hasPid('10') || hasPid('0B'))
  },
  {
    id: 'inj-time',
    title: 'Время впрыска форсунок',
    category: 'fuel',
    desc: 'Длительность открытия топливных форсунок (мс)',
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
    title: 'Мультипликативная коррекция (FRA)',
    category: 'fuel',
    desc: 'Долговременная адаптация смеси под нагрузкой (множитель)',
    groups: ['m73']
  },
  {
    id: 'add-adapt',
    title: 'Аддитивная коррекция на ХХ (TRA)',
    category: 'fuel',
    desc: 'Долговременная адаптация подачи топлива на холостом ходу (%)',
    groups: ['m73']
  },
  {
    id: 'spark',
    title: 'УОЗ и отскок при детонации',
    category: 'ignition',
    desc: 'Угол опережения зажигания и отскок при обнаружении детонации',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0E')
  },
  {
    id: 'throttle',
    title: 'Дроссельная заслонка (ДПДЗ)',
    category: 'main',
    desc: 'Угол открытия дроссельной заслонки (%)',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('11')
  },
  {
    id: 'temp',
    title: 'Температура ОЖ (ДТОЖ)',
    category: 'ignition',
    desc: 'Температура охлаждающей жидкости двигателя со шкалой',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('05')
  },
  {
    id: 'intake-temp',
    title: 'Температура воздуха на впуске (ДТВ)',
    category: 'air',
    desc: 'Температура воздуха во впускном тракте (°C)',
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
    title: 'Датчик неровной дороги (ДНД)',
    category: 'main',
    desc: 'Вертикальное ускорение кузова для отсечки ложных пропусков (g)',
    groups: ['m73']
  },
  {
    id: 'fuel-rate',
    title: 'Часовой расход топлива',
    category: 'fuel',
    desc: 'Текущий расход топлива в литрах в час (л/ч)',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasFuelRate
  },
  {
    id: 'iac',
    title: 'Положение регулятора ХХ (РХХ)',
    category: 'air',
    desc: 'Текущее положение шагового регулятора холостого хода (шаги)',
    groups: ['m73', 'vaz_kline']
  },
  {
    id: 'frl-load',
    title: 'Абсолютная нагрузка двигателя',
    category: 'air',
    desc: 'Абсолютное наполнение цилиндров воздухом (%)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('43')
  },
  {
    id: 'calc-load',
    title: 'Расчётная нагрузка двигателя',
    category: 'air',
    desc: 'Расчётная нагрузка двигателя по наполнению воздухом (%)',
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
    title: 'Датчик кислорода 2 (ДК2)',
    category: 'fuel',
    desc: 'Диагностический датчик после катализатора (В)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('15')
  },
  {
    id: 'lambda-corr',
    title: 'Коррекция впрыска (FR)',
    category: 'fuel',
    desc: 'Текущий коэффициент коррекции длительности впрыска по ДК1',
    groups: ['m73', 'vaz_kline']
  },
  {
    id: 'target-lambda',
    title: 'Целевой состав смеси (Лямбда)',
    category: 'fuel',
    desc: 'Заданный блоком управления коэффициент избытка воздуха (λ)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('44')
  },
  {
    id: 'purge-rate',
    title: 'Продувка адсорбера (КПА)',
    category: 'fuel',
    desc: 'Степень открытия клапана вентиляции топливного бака (%)',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('2E')
  },
  {
    id: 'altitude',
    title: 'Высотная коррекция',
    category: 'air',
    desc: 'Поправка подачи топлива по атмосферному давлению (барокоррекция)',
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
  'extra-map': 'Давление впуска (ДАД)',
  'extra-boost': 'Наддув / разрежение',
  'extra-stft': 'Краткосрочная (STFT)',
  'extra-ltft': 'Долгосрочная (LTFT)',
  'extra-cat-temp': 'Темп. катализатора',
  'extra-baro': 'Атмосферное давление',
  'extra-ambient-temp': 'Наружный воздух'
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
export { obdHasFuelRate, obdHasMafOrSd };
