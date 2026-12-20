/**
 * Каталог регуляторов (ХХ/РХХ/КПА) и 14 тестов исполнительных механизмов ВАЗ М73.
 */

export type RegulatorKey = 'idleRpm' | 'rxx' | 'purge';

export type RelayActuatorTestId =
  'fan1_on' | 'fan2_on' | 'pump_on' | 'ac_on' | 'mil_test' | 'starter_on';

export type InjectorActuatorTestId = 'inj1_test' | 'inj2_test' | 'inj3_test' | 'inj4_test';

export type CoilActuatorTestId = 'coil1_test' | 'coil2_test' | 'coil3_test' | 'coil4_test';

export type ActuatorTestId = RelayActuatorTestId | InjectorActuatorTestId | CoilActuatorTestId;

export interface RegulatorDef {
  key: RegulatorKey;
  idHex: '41' | '42' | '43';
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  toRaw: (value: number) => number;
  cardId: string;
  statusId: string;
  valId: string;
  title: string;
  subtitle: string;
  iconClass: string;
  iconTitle: string;
  decLabel: string;
  incLabel: string;
}

export interface RelayActuatorDef {
  id: RelayActuatorTestId;
  title: string;
  subtitle: string;
  iconClass: string;
  iconTitle: string;
}

export interface CompactActuatorDef {
  id: InjectorActuatorTestId | CoilActuatorTestId;
  title: string;
  subtitle: string;
}

export const REGULATOR_DEFS: readonly RegulatorDef[] = Object.freeze([
  {
    key: 'idleRpm',
    idHex: '42',
    min: 600,
    max: 1800,
    step: 40,
    defaultValue: 880,
    unit: 'об/мин',
    toRaw: (v) => Math.round(v / 10),
    cardId: 'regCardIdleRpm',
    statusId: 'regStatusIdleRpm',
    valId: 'regValIdleRpm',
    title: 'Обороты холостого хода',
    subtitle: 'Работает на заведённом двигателе',
    iconClass: 'act-icon-rpm',
    iconTitle: 'Тахометр',
    decLabel: '−40',
    incLabel: '+40'
  },
  {
    key: 'rxx',
    idHex: '41',
    min: 10,
    max: 200,
    step: 5,
    defaultValue: 60,
    unit: 'шагов',
    toRaw: (v) => Math.round(v),
    cardId: 'regCardRxx',
    statusId: 'regStatusRxx',
    valId: 'regValRxx',
    title: 'Регулятор холостого хода',
    subtitle: 'Прямое перемещение штока клапана',
    iconClass: 'act-icon-rxx',
    iconTitle: 'Шаговый клапан РХХ',
    decLabel: '−5',
    incLabel: '+5'
  },
  {
    key: 'purge',
    idHex: '43',
    min: 0,
    max: 100,
    step: 10,
    defaultValue: 20,
    unit: '%',
    toRaw: (v) => Math.round(v),
    cardId: 'regCardPurge',
    statusId: 'regStatusPurge',
    valId: 'regValPurge',
    title: 'Клапан продувки адсорбера',
    subtitle: 'Процент открытия клапана продувки бака',
    iconClass: 'act-icon-purge',
    iconTitle: 'Электромагнитный клапан КПА',
    decLabel: '−10%',
    incLabel: '+10%'
  }
]);

export const REGULATOR_DEF_MAP: Readonly<Record<RegulatorKey, RegulatorDef>> = Object.freeze({
  idleRpm: REGULATOR_DEFS[0],
  rxx: REGULATOR_DEFS[1],
  purge: REGULATOR_DEFS[2]
});

export const RELAY_ACTUATOR_TESTS: readonly RelayActuatorDef[] = Object.freeze([
  {
    id: 'fan1_on',
    title: 'Вентилятор охлаждения (1\u00A0скорость)',
    subtitle: 'Низкая скорость (4\u00A0сек • можно на заведённом)',
    iconClass: 'act-icon-fan1',
    iconTitle: 'Вентилятор 1 (Низкая скорость)'
  },
  {
    id: 'fan2_on',
    title: 'Вентилятор охлаждения (2\u00A0скорость)',
    subtitle: 'Высокая скорость (4\u00A0сек • можно на заведённом)',
    iconClass: 'act-icon-fan2',
    iconTitle: 'Вентилятор 2 (Высокая скорость)'
  },
  {
    id: 'pump_on',
    title: 'Бензонасос',
    subtitle: 'Принудительная прокачка топлива (3\u00A0сек)',
    iconClass: 'act-icon-pump',
    iconTitle: 'Бензонасос'
  },
  {
    id: 'ac_on',
    title: 'Муфта кондиционера',
    subtitle: 'Проверка включения компрессора (3.5\u00A0сек)',
    iconClass: 'act-icon-ac',
    iconTitle: 'Кондиционер'
  },
  {
    id: 'mil_test',
    title: 'Лампа «Check Engine»',
    subtitle: 'Проверка лампы на панели (3.5\u00A0сек • можно на заведённом)',
    iconClass: 'act-icon-mil',
    iconTitle: 'Check Engine'
  },
  {
    id: 'starter_on',
    title: 'Реле блокировки стартера',
    subtitle: 'Проверка цепи защиты стартера (2.5\u00A0сек)',
    iconClass: 'act-icon-starter',
    iconTitle: 'Стартер'
  }
]);

export const INJECTOR_ACTUATOR_TESTS: readonly CompactActuatorDef[] = Object.freeze([
  { id: 'inj1_test', title: 'Форсунка 1', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'inj2_test', title: 'Форсунка 2', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'inj3_test', title: 'Форсунка 3', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'inj4_test', title: 'Форсунка 4', subtitle: 'Проверка (2.5\u00A0сек)' }
]);

export const COIL_ACTUATOR_TESTS: readonly CompactActuatorDef[] = Object.freeze([
  { id: 'coil1_test', title: 'Катушка 1', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'coil2_test', title: 'Катушка 2', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'coil3_test', title: 'Катушка 3', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'coil4_test', title: 'Катушка 4', subtitle: 'Проверка (2.5\u00A0сек)' }
]);

export const ALL_ACTUATOR_TEST_IDS: readonly ActuatorTestId[] = Object.freeze([
  ...RELAY_ACTUATOR_TESTS.map((t) => t.id),
  ...INJECTOR_ACTUATOR_TESTS.map((t) => t.id),
  ...COIL_ACTUATOR_TESTS.map((t) => t.id)
]);

/** Безопасные на заведённом двигателе (строго на стоянке, 0 км/ч) */
export const ALLOWED_ON_RUNNING_ENGINE: ReadonlySet<string> = new Set<ActuatorTestId>([
  'fan1_on',
  'fan2_on',
  'mil_test'
]);

export function formatRegulatorValue(def: RegulatorDef, value: number): string {
  return def.unit === '%' ? `${value}%` : `${value}\u00A0${def.unit}`;
}
