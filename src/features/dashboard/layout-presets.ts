/**
 * Пресеты раскладок приборной панели по группам профилей, каталог флагов ЭБУ
 * и маппинг видимых виджетов в список активных OBD-II датчиков.
 */

import type { EcuFlagKey, ProfileGroup } from '../../core/types';

export type WidgetSize = 'compact' | 'wide';

export interface DashboardLayoutEntry {
  id: string;
  size: WidgetSize;
}

export interface EcuFlagMeta {
  id: string;
  flagKey: EcuFlagKey;
  label: string;
  alert?: boolean;
  defaultHidden?: boolean;
  groups: readonly ProfileGroup[];
}

export interface FlagLayoutEntry {
  id: string;
  enabled: boolean;
}

export const DEFAULT_GROUP_LAYOUTS: Readonly<
  Record<ProfileGroup, readonly DashboardLayoutEntry[]>
> = Object.freeze({
  m73: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'misfires', size: 'wide' },
    { id: 'maf', size: 'compact' },
    { id: 'cycle-air', size: 'compact' },
    { id: 'inj-time', size: 'compact' },
    { id: 'duty', size: 'compact' },
    { id: 'mult-adapt', size: 'compact' },
    { id: 'add-adapt', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'rough-road', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'iac', size: 'compact' },
    { id: 'frl-load', size: 'compact' },
    { id: 'calc-load', size: 'compact' },
    { id: 'o2-volt', size: 'compact' },
    { id: 'o2-volt2', size: 'compact' },
    { id: 'lambda-corr', size: 'compact' },
    { id: 'target-lambda', size: 'compact' },
    { id: 'purge-rate', size: 'compact' },
    { id: 'altitude', size: 'compact' },
    { id: 'ecu-flags', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ],
  vaz_kline: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'maf', size: 'compact' },
    { id: 'cycle-air', size: 'compact' },
    { id: 'inj-time', size: 'compact' },
    { id: 'duty', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'iac', size: 'compact' },
    { id: 'o2-volt', size: 'compact' },
    { id: 'ecu-flags', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ],
  vag: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'maf', size: 'compact' },
    { id: 'inj-time', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'calc-load', size: 'compact' },
    { id: 'extra-stft', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'extra-fuel-inst', size: 'compact' },
    { id: 'o2-volt', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ],
  obd2: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'maf', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'calc-load', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'extra-fuel-inst', size: 'compact' },
    { id: 'extra-fuel-avg', size: 'compact' },
    { id: 'extra-map', size: 'compact' },
    { id: 'extra-boost', size: 'compact' },
    { id: 'extra-stft', size: 'compact' },
    { id: 'extra-ltft', size: 'compact' },
    { id: 'extra-fuel-level', size: 'compact' },
    { id: 'extra-oil-temp', size: 'compact' },
    { id: 'extra-cat-temp', size: 'compact' },
    { id: 'extra-ambient-temp', size: 'compact' },
    { id: 'extra-fuel-pressure', size: 'compact' },
    { id: 'extra-baro', size: 'compact' },
    { id: 'o2-volt', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ]
});

export const FLAGS_CATALOG: readonly EcuFlagMeta[] = Object.freeze([
  { id: 'flagIdle', flagKey: 'idle', label: 'Холостой ход', groups: ['m73', 'vaz_kline'] },
  {
    id: 'flagLambda',
    flagKey: 'lambda',
    label: 'Коррекция по ДК1',
    groups: ['m73', 'vaz_kline']
  },
  { id: 'flagKnock', flagKey: 'knock', label: 'Контроль детонации', groups: ['m73', 'vaz_kline'] },
  { id: 'flagFuelCut', flagKey: 'fuelCut', label: 'Отсечка топлива', groups: ['m73', 'vaz_kline'] },
  { id: 'flagPump', flagKey: 'fuelPump', label: 'Бензонасос', groups: ['m73', 'vaz_kline'] },
  { id: 'flagFan1', flagKey: 'fan1', label: 'Вентилятор 1', groups: ['m73', 'vaz_kline'] },
  { id: 'flagFan2', flagKey: 'fan2', label: 'Вентилятор 2', groups: ['m73', 'vaz_kline'] },
  {
    id: 'flagMil',
    flagKey: 'mil',
    label: 'Check Engine',
    alert: true,
    groups: ['m73', 'vaz_kline']
  },
  { id: 'flagO2Ready', flagKey: 'o2Ready', label: 'Готовность ДК1', groups: ['m73'] },
  { id: 'flagAc', flagKey: 'ac', label: 'Кондиционер', groups: ['m73'] },
  {
    id: 'flagFullLoad',
    flagKey: 'fullLoad',
    label: 'Полная нагрузка',
    groups: ['m73', 'vaz_kline']
  },
  { id: 'flagPurgeActive', flagKey: 'purgeActive', label: 'Продувка адсорбера', groups: ['m73'] },
  { id: 'flagRoughRoad', flagKey: 'roughRoadFlag', label: 'Неровная дорога', groups: ['m73'] },
  { id: 'flagO2Loop2', flagKey: 'o2_2_loop', label: 'Коррекция по ДК2', groups: ['m73'] },
  {
    id: 'flagO2Ready2',
    flagKey: 'o2_2_ready',
    label: 'Готовность ДК2',
    groups: ['m73'],
    defaultHidden: true
  },
  {
    id: 'flagChassis',
    flagKey: 'chassis',
    label: 'Тип шасси (осн./альт.)',
    groups: ['m73'],
    defaultHidden: true
  },
  {
    id: 'flagStartChar',
    flagKey: 'startChar',
    label: 'Пусковая х-ка (Европа/Россия)',
    groups: ['m73'],
    defaultHidden: true
  },
  {
    id: 'flagBaseAdapt',
    flagKey: 'baseAdapt',
    label: 'Адаптация ЭБУ',
    groups: ['m73', 'vaz_kline'],
    defaultHidden: true
  },
  {
    id: 'flagMisfirePaused',
    flagKey: 'misfirePaused',
    label: 'Пауза контроля пропусков',
    groups: ['m73'],
    defaultHidden: true
  },
  {
    id: 'flagImmoLearned',
    flagKey: 'immoLearned',
    label: 'ИММО: контроллер обучен',
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagImmoBlocked',
    flagKey: 'immoBlocked',
    label: 'ИММО: заблокирован',
    alert: true,
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagImmoCommError',
    flagKey: 'immoCommError',
    label: 'ИММО: ошибка связи',
    alert: true,
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagBrakePedal',
    flagKey: 'brakePedal',
    label: 'Педаль тормоза',
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagClutchPedal',
    flagKey: 'clutchPedal',
    label: 'Педаль сцепления',
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagAcHighPressure',
    flagKey: 'acHighPressure',
    label: 'Высокое давление конд.',
    alert: true,
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagDamperLearned1',
    flagKey: 'damperLearned1',
    label: 'Обучение демпфера (диап. 1)',
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagDamperLearned2',
    flagKey: 'damperLearned2',
    label: 'Обучение демпфера (диап. 2)',
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagDamperLearned3',
    flagKey: 'damperLearned3',
    label: 'Обучение демпфера (диап. 3)',
    groups: [],
    defaultHidden: true
  },
  {
    id: 'flagDamperLearned4',
    flagKey: 'damperLearned4',
    label: 'Обучение демпфера (диап. 4)',
    groups: [],
    defaultHidden: true
  }
]);

const WIDGET_TO_OBD_SENSORS: Readonly<Record<string, readonly string[]>> = {
  'hero-gauges': ['rpm', 'speed', 'throttle'],
  maf: ['maf'],
  'cycle-air': ['cycleAir'],
  'inj-time': ['rpm', 'maf'],
  duty: ['duty'],
  'mult-adapt': ['ltft'],
  'add-adapt': ['stft'],
  spark: ['spark'],
  throttle: ['throttle'],
  temp: ['temp'],
  'intake-temp': ['intakeTemp'],
  voltage: ['voltage'],
  'fuel-rate': ['fuelRate'],
  'frl-load': ['frlLoad'],
  'calc-load': ['calcLoad'],
  'o2-volt2': ['o2Volt2'],
  'lambda-corr': ['stft'],
  'target-lambda': ['targetLambda'],
  'purge-rate': ['purgeRate'],
  altitude: ['baroKpa'],
  'extra-fuel-inst': ['fuelInst100'],
  'extra-fuel-avg': ['fuelAvg100'],
  'extra-map': ['mapKpa'],
  'extra-boost': ['boostKpa'],
  'extra-stft': ['stft'],
  'extra-ltft': ['ltft'],
  'extra-oil-temp': ['oilTemp'],
  'extra-fuel-level': ['fuelLevel'],
  'extra-cat-temp': ['catTemp1'],
  'extra-ambient-temp': ['ambientTemp'],
  'extra-fuel-pressure': ['fuelPressureKpa'],
  'extra-baro': ['baroKpa'],
  'extra-run-time': ['runTimeSec'],
  'extra-power': ['enginePower'],
  'extra-torque': ['engineTorque'],
  'extra-trip-distance': ['speed'],
  'extra-trip-fuel': ['fuelRate']
};

export function collectActiveObdSensorIds(params: {
  visibleWidgetIds: readonly string[];
  oscChannelId: string;
  isOscModalOpen: boolean;
  isSpeedTestActiveOrOpen: boolean;
}): string[] | null {
  const ids = new Set<string>();
  const stripPrefix = (raw: string): string =>
    raw.startsWith('custom:') ? raw.slice(7) : raw.startsWith('obd:') ? raw.slice(4) : raw;
  const addOscChannel = (chId: string): void => {
    if (!chId) return;
    const clean = stripPrefix(chId);
    if (clean) ids.add(clean);
  };

  for (const wid of params.visibleWidgetIds) {
    if (!wid) continue;
    if (wid === 'o2-volt') {
      addOscChannel(params.oscChannelId);
    }
    if (wid.startsWith('custom:') || wid.startsWith('obd:')) {
      const cid = stripPrefix(wid);
      if (cid) ids.add(cid);
      continue;
    }
    const mapped = WIDGET_TO_OBD_SENSORS[wid];
    if (mapped) {
      for (const s of mapped) ids.add(s);
    }
  }

  if (params.isOscModalOpen) addOscChannel(params.oscChannelId);
  if (params.isSpeedTestActiveOrOpen) {
    ids.add('speed');
    ids.add('rpm');
  }

  return ids.size > 0 ? Array.from(ids) : null;
}
