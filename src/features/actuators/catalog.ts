/**
 * Каталог регуляторов (ХХ/РХХ/КПА) и тестов исполнительных механизмов
 * для ЭБУ ВАЗ / LADA.
 */

import { isVazMe17Family } from '../../core/protocols/vaz-firmware-registry';

export type RegulatorKey = 'idleRpm' | 'rxx' | 'purge';

export type RelayActuatorTestId =
  | 'fan1_on'
  | 'fan2_on'
  | 'pump_on'
  | 'ac_on'
  | 'mil_test'
  | 'starter_on'
  | 'intake_valve_on'
  | 'lever_lock_on'
  | 'purge_valve_on'
  | 'o2_heater1_on'
  | 'o2_heater2_on'
  | 'iac_valve_on'
  | 'overheat_lamp_on';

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
  fromRaw?: (raw: number) => number;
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

export interface RcoControlDef {
  idHex: '61';
  familyId: string;
  min: number;
  max: number;
  step: number;
  coarseStep: number;
  defaultValue: number;
  title: string;
  subtitle: string;
  toRaw: (value: number) => number;
  fromRaw: (rawByte: number) => number;
  validate: (value: number) => { valid: boolean; error?: string };
}

export interface FamilyActuatorCatalog {
  familyId: string;
  familyLabel: string;
  isCanUds: boolean;
  hasSeparateControllerReset: boolean;
  hasConfigReset?: boolean;
  rco?: RcoControlDef | null;
  regulators: readonly RegulatorDef[];
  relays: readonly RelayActuatorDef[];
  injectors: readonly CompactActuatorDef[];
  coils: readonly CompactActuatorDef[];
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
    fromRaw: (raw) => raw * 10,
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
    fromRaw: (raw) => raw,
    cardId: 'regCardRxx',
    statusId: 'regStatusRxx',
    valId: 'regValRxx',
    title: 'Регулятор холостого хода',
    subtitle: 'Прямое перемещение штока клапана',
    iconClass: 'act-icon-rxx',
    iconTitle: 'Клапан холостого хода',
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
    fromRaw: (raw) => raw,
    cardId: 'regCardPurge',
    statusId: 'regStatusPurge',
    valId: 'regValPurge',
    title: 'Клапан продувки адсорбера',
    subtitle: 'Процент открытия клапана вентиляции бака',
    iconClass: 'act-icon-purge',
    iconTitle: 'Клапан продувки адсорбера',
    decLabel: '−10%',
    incLabel: '+10%'
  }
]);

export const PURGE_M7489_REGULATOR_DEF: Readonly<RegulatorDef> = Object.freeze({
  ...REGULATOR_DEFS[2],
  toRaw: (v: number) => Math.round((Math.max(0, Math.min(100, v)) * 255) / 100),
  fromRaw: (raw: number) => Math.round((Math.max(0, Math.min(255, raw)) * 100) / 255),
  subtitle: 'Процент открытия клапана продувки адсорбера'
});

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

export const M7489_EXTRA_RELAY_TESTS: readonly RelayActuatorDef[] = Object.freeze([
  {
    id: 'intake_valve_on',
    title: 'Клапан впускного коллектора',
    subtitle: 'Проверка привода впускного коллектора (3\u00A0сек)',
    iconClass: 'act-icon-purge',
    iconTitle: 'Клапан впускного коллектора'
  },
  {
    id: 'lever_lock_on',
    title: 'Блокировка рычага коробки передач',
    subtitle: 'Проверка привода блокировки рычага (2.5\u00A0сек)',
    iconClass: 'act-icon-starter',
    iconTitle: 'Блокировка рычага'
  }
]);

const LEGACY_PURGE_VALVE_TEST: Readonly<RelayActuatorDef> = Object.freeze({
  id: 'purge_valve_on',
  title: 'Клапан продувки адсорбера',
  subtitle: 'Проверка клапана вентиляции бака (3\u00A0сек)',
  iconClass: 'act-icon-purge',
  iconTitle: 'Клапан продувки адсорбера'
});

export const RCO_MIN = -0.5;
export const RCO_MAX = 0.5;
export const RCO_STEP = 0.004;
export const RCO_COARSE_STEP = 0.02;

export const RCO_COMPATIBLE_FAMILIES: ReadonlySet<string> = new Set([
  'vaz_j5',
  'vaz_vs51',
  'vaz_m154',
  'vaz_j72'
]);

export function validateRcoRange(value: number): { valid: boolean; error?: string } {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { valid: false, error: 'Некорректное значение коррекции смеси (СО)' };
  }
  if (value < RCO_MIN - 1e-9 || value > RCO_MAX + 1e-9) {
    return {
      valid: false,
      error: `Значение коррекции СО (${value.toFixed(3)}) выходит за допустимые пределы −0.500..+0.500`
    };
  }
  return { valid: true };
}

export function encodeRcoRawByte(value: number, familyId?: string | null): number {
  const check = validateRcoRange(value);
  if (!check.valid) {
    throw new Error(check.error || 'Значение RCO вне диапазона');
  }
  const scale = familyId === 'vaz_j72' ? 256 : 255;
  const signed = Math.max(-128, Math.min(127, Math.round(value * scale)));
  return signed & 0xff;
}

export function formatRcoValue(value: number): string {
  if (!Number.isFinite(value)) return '0.000';
  const rounded = Math.round(value * 1000) / 1000;
  if (rounded > 0) return `+${rounded.toFixed(3)}`;
  if (rounded < 0) return `−${Math.abs(rounded).toFixed(3)}`;
  return '0.000';
}

export function createRcoControlDef(familyId: string): RcoControlDef {
  const scale = familyId === 'vaz_j72' ? 256 : 255;
  return Object.freeze({
    idHex: '61' as const,
    familyId,
    min: RCO_MIN,
    max: RCO_MAX,
    step: RCO_STEP,
    coarseStep: RCO_COARSE_STEP,
    defaultValue: 0,
    title: 'Коррекция топливной смеси (СО)',
    subtitle: 'Россия-83 / Евро-2 (−0.500..+0.500, сохранение в блок)',
    toRaw: (v: number) => encodeRcoRawByte(v, familyId),
    fromRaw: (raw: number) => {
      const b = raw & 0xff;
      const s = b > 127 ? b - 256 : b;
      return Math.round((s / scale) * 1000) / 1000;
    },
    validate: validateRcoRange
  });
}

/** Тесты ИМ Renault / Siemens EMS3132 (K-Line 0x7A). */
export const EMS3132_RELAY_ACTUATOR_TESTS: readonly RelayActuatorDef[] = Object.freeze([
  {
    id: 'pump_on',
    title: 'Реле бензонасоса',
    subtitle: 'Проверка насоса (стоянка, заглушенный двигатель)',
    iconClass: 'act-icon-pump',
    iconTitle: 'Бензонасос'
  },
  {
    id: 'purge_valve_on',
    title: 'Клапан продувки адсорбера',
    subtitle: 'Проверка клапана вентиляции бака (3\u00A0сек)',
    iconClass: 'act-icon-purge',
    iconTitle: 'Клапан продувки адсорбера'
  },
  {
    id: 'o2_heater1_on',
    title: 'Подогрев датчика кислорода 1',
    subtitle: 'Проверка цепи подогрева до катализатора (3.5\u00A0сек)',
    iconClass: 'act-icon-mil',
    iconTitle: 'Подогрев датчика кислорода 1'
  },
  {
    id: 'o2_heater2_on',
    title: 'Подогрев датчика кислорода 2',
    subtitle: 'Проверка цепи подогрева после катализатора (3.5\u00A0сек)',
    iconClass: 'act-icon-mil',
    iconTitle: 'Подогрев датчика кислорода 2'
  },
  {
    id: 'fan1_on',
    title: 'Вентилятор охлаждения (1\u00A0скорость)',
    subtitle: 'Низкая скорость (стоянка, заглушенный двигатель)',
    iconClass: 'act-icon-fan1',
    iconTitle: 'Вентилятор 1'
  },
  {
    id: 'fan2_on',
    title: 'Вентилятор охлаждения (2\u00A0скорость)',
    subtitle: 'Высокая скорость (стоянка, заглушенный двигатель)',
    iconClass: 'act-icon-fan2',
    iconTitle: 'Вентилятор 2'
  },
  {
    id: 'mil_test',
    title: 'Лампа «Check Engine»',
    subtitle: 'Проверка индикатора неисправности на панели (3.5\u00A0сек)',
    iconClass: 'act-icon-mil',
    iconTitle: 'Check Engine'
  },
  {
    id: 'ac_on',
    title: 'Муфта компрессора кондиционера',
    subtitle: 'Проверка реле компрессора (3.5\u00A0сек)',
    iconClass: 'act-icon-ac',
    iconTitle: 'Кондиционер'
  },
  {
    id: 'iac_valve_on',
    title: 'Регулятор холостого хода',
    subtitle: 'Проверка клапана холостого хода (3\u00A0сек)',
    iconClass: 'act-icon-rxx',
    iconTitle: 'Клапан холостого хода'
  },
  {
    id: 'overheat_lamp_on',
    title: 'Лампа перегрева двигателя',
    subtitle: 'Проверка индикатора перегрева на панели (3.5\u00A0сек)',
    iconClass: 'act-icon-mil',
    iconTitle: 'Лампа перегрева'
  }
]);

/** Тесты реле/клапанов Continental EMS3120 / EMS3125 (CAN 7E0/7E8). */
export const EMS3120_RELAY_ACTUATOR_TESTS: readonly RelayActuatorDef[] = Object.freeze([
  {
    id: 'pump_on',
    title: 'Топливный насос',
    subtitle: 'Проверка насоса (стоянка, заглушенный двигатель)',
    iconClass: 'act-icon-pump',
    iconTitle: 'Топливный насос'
  },
  {
    id: 'fan1_on',
    title: 'Вентилятор охлаждения (низкая скорость)',
    subtitle: 'Проверка низкой скорости (стоянка, заглушенный двигатель)',
    iconClass: 'act-icon-fan1',
    iconTitle: 'Вентилятор 1'
  },
  {
    id: 'fan2_on',
    title: 'Вентилятор охлаждения (высокая скорость)',
    subtitle: 'Проверка высокой скорости (стоянка, заглушенный двигатель)',
    iconClass: 'act-icon-fan2',
    iconTitle: 'Вентилятор 2'
  },
  {
    id: 'purge_valve_on',
    title: 'Клапан продувки адсорбера',
    subtitle: 'Проверка клапана паров топлива (3\u00A0сек)',
    iconClass: 'act-icon-purge',
    iconTitle: 'Клапан продувки адсорбера'
  },
  {
    id: 'ac_on',
    title: 'Реле компрессора кондиционера',
    subtitle: 'Проверка включения компрессора (3.5\u00A0сек)',
    iconClass: 'act-icon-ac',
    iconTitle: 'Кондиционер'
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

/** Катушки М73 / Bosch M7.9.7+: на 16V — 4 ИКЗ, на 8V — сдвоенные катушки на каналах 1 (1–4) и 3 (2–3). */
export const M73_COIL_ACTUATOR_TESTS: readonly CompactActuatorDef[] = Object.freeze([
  { id: 'coil1_test', title: 'Катушка 1', subtitle: '1–4 на 8V (2.5\u00A0сек)' },
  { id: 'coil2_test', title: 'Катушка 2', subtitle: 'Проверка (2.5\u00A0сек)' },
  { id: 'coil3_test', title: 'Катушка 3', subtitle: '2–3 на 8V (2.5\u00A0сек)' },
  { id: 'coil4_test', title: 'Катушка 4', subtitle: 'Проверка (2.5\u00A0сек)' }
]);

export const ALL_ACTUATOR_TEST_IDS: readonly ActuatorTestId[] = Object.freeze([
  ...RELAY_ACTUATOR_TESTS.map((t) => t.id),
  ...M7489_EXTRA_RELAY_TESTS.map((t) => t.id),
  'purge_valve_on',
  'o2_heater1_on',
  'o2_heater2_on',
  'iac_valve_on',
  'overheat_lamp_on',
  ...INJECTOR_ACTUATOR_TESTS.map((t) => t.id),
  ...COIL_ACTUATOR_TESTS.map((t) => t.id)
]);

/** Безопасные на заведённом двигателе (строго на стоянке, 0 км/ч) */
export const ALLOWED_ON_RUNNING_ENGINE: ReadonlySet<string> = new Set<ActuatorTestId>([
  'fan1_on',
  'fan2_on',
  'mil_test'
]);

export const INJECTOR_TEST_IDS: ReadonlySet<ActuatorTestId> = new Set<ActuatorTestId>([
  'inj1_test',
  'inj2_test',
  'inj3_test',
  'inj4_test'
]);

export const CYLINDER_BALANCE_MIN_RPM = 500;
export const CYLINDER_BALANCE_MAX_RPM = 1500;
export const CYLINDER_BALANCE_HOLD_MS = 3000;
export const CYLINDER_BALANCE_MAX_THROTTLE_PCT = 3;

export interface CylinderBalanceSafetySample {
  speed: number;
  rpm: number;
  throttle?: number;
  flags?: {
    idle?: boolean;
  } | null;
}

export interface CylinderBalanceSafetyCheck {
  allowed: boolean;
  reason?: string;
}

export function isInjectorTestId(id: string): id is InjectorActuatorTestId {
  return INJECTOR_TEST_IDS.has(id as ActuatorTestId);
}

/**
 * Проверка стартовых условий безопасности эксперт-режима «Баланс цилиндров на ХХ»:
 * speed === 0, flags.idle === true, throttle <= 3%, rpm в диапазоне 500–1500 об/мин.
 */
export function evaluateCylinderBalanceSafety(
  sample: CylinderBalanceSafetySample | null | undefined
): CylinderBalanceSafetyCheck {
  if (!sample) {
    return {
      allowed: false,
      reason: 'Нет актуальных данных двигателя (блок не ответил). Проверьте зажигание.'
    };
  }
  if (sample.speed > 0) {
    return {
      allowed: false,
      reason: `Проверка баланса цилиндров разрешена строго на стоянке (текущая скорость ${sample.speed} км/ч).`
    };
  }
  if (sample.flags?.idle !== true) {
    return {
      allowed: false,
      reason:
        'Двигатель не на холостом ходу. Отпустите педаль газа и дождитесь стабилизации оборотов.'
    };
  }
  if (typeof sample.throttle === 'number' && sample.throttle > CYLINDER_BALANCE_MAX_THROTTLE_PCT) {
    return {
      allowed: false,
      reason: `Нажата педаль газа (дроссель ${sample.throttle}%). Отпустите педаль перед запуском теста.`
    };
  }
  if (sample.rpm < CYLINDER_BALANCE_MIN_RPM || sample.rpm > CYLINDER_BALANCE_MAX_RPM) {
    return {
      allowed: false,
      reason: `Обороты двигателя (${Math.round(sample.rpm)} об/мин) вне допустимого диапазона холостого хода (${CYLINDER_BALANCE_MIN_RPM}–${CYLINDER_BALANCE_MAX_RPM} об/мин).`
    };
  }
  return { allowed: true };
}

/**
 * Проверка мгновенного аварийного прерывания во время 3-секундного отключения форсунки:
 * прерывает тест при начале движения (speed > 0) или нажатии газа (flags.idle === false / throttle > 3%).
 */
export function evaluateCylinderBalanceLiveAbort(
  sample: CylinderBalanceSafetySample | null | undefined
): string | null {
  if (!sample) return null;
  if (sample.speed > 0) {
    return `Началось движение автомобиля (${sample.speed} км/ч) — тест баланса мгновенно прерван.`;
  }
  if (sample.flags?.idle === false) {
    return 'Пропал режим холостого хода (нажата педаль газа) — тест баланса мгновенно прерван.';
  }
  if (typeof sample.throttle === 'number' && sample.throttle > CYLINDER_BALANCE_MAX_THROTTLE_PCT) {
    return `Нажата педаль газа (дроссель ${sample.throttle}%) — тест баланса мгновенно прерван.`;
  }
  return null;
}

export function formatDeltaRpm(deltaRpm: number): string {
  const rounded = Math.round(deltaRpm);
  if (rounded > 0) return `+${rounded}\u00A0об/мин`;
  if (rounded < 0) return `−${Math.abs(rounded)}\u00A0об/мин`;
  return '0\u00A0об/мин';
}

export function formatRegulatorValue(def: RegulatorDef, value: number): string {
  return def.unit === '%' ? `${value}%` : `${value}\u00A0${def.unit}`;
}

/**
 * Возвращает набор регуляторов, ИМ и сбросов, соответствующий активному семейству ЭБУ ВАЗ:
 *  - М73 / B797: ХХ + РХХ + КПА, 6 реле, 4 форсунки, 4 катушки, сброс 11 01;
 *  - М74 CAN / MAP / М75 CAN / М86 (UDS IOControl): ХХ + КПА (без РХХ — е-газ),
 *    6 реле, 4 форсунки, 4 катушки, раздельные сбросы (контроллер 11 01 + инициализация 11 90);
 *  - Bosch ME17.9.7 CAN (UDS IOControl): ХХ + КПА + дроссель 55, 5 реле (без стартера),
 *    4 форсунки, 4 катушки, раздельные сбросы.
 */
export type ActuatorBusKind = 'CAN' | 'KLINE';

export interface ActuatorCatalogOptions {
  bus?: ActuatorBusKind | null;
  isCanUds?: boolean;
  ecuVariant?: string | null;
}

export function getActuatorCatalogForFamily(
  familyId?: string | null,
  options?: ActuatorCatalogOptions | null
): FamilyActuatorCatalog {
  const fam = String(familyId || 'vaz_m73').toLowerCase();

  if (
    fam === 'vaz_ems3132' ||
    fam === 'vaz_ems31xx' ||
    fam === 'vaz_ems3120' ||
    fam === 'vaz_ems3125'
  ) {
    const isKline3132 =
      fam === 'vaz_ems3132' || (fam === 'vaz_ems31xx' && options?.bus === 'KLINE');
    if (isKline3132) {
      return {
        familyId: 'vaz_ems3132',
        familyLabel: 'Siemens EMS3132 (K-Line, Largus)',
        isCanUds: false,
        hasSeparateControllerReset: false,
        regulators: [],
        relays: EMS3132_RELAY_ACTUATOR_TESTS,
        injectors: [],
        coils: []
      };
    }
    const label =
      fam === 'vaz_ems3125'
        ? 'Continental EMS3125 (CAN, Vesta / XRAY)'
        : fam === 'vaz_ems3120'
          ? 'Continental EMS3120 (CAN, Largus 2)'
          : 'Continental EMS3120 / EMS3125 (CAN)';
    return {
      familyId: fam,
      familyLabel: label,
      isCanUds: true,
      hasSeparateControllerReset: false,
      regulators: [],
      relays: EMS3120_RELAY_ACTUATOR_TESTS,
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS
    };
  }

  if (isVazMe17Family(fam)) {
    const isCanUds =
      fam === 'vaz_me1797_can' ||
      (typeof options?.isCanUds === 'boolean' ? options.isCanUds : options?.bus === 'CAN');
    // ВАЗ Bosch ME17.9.7(1) (K-Line `kl.java` и CAN `se.java`): меню `m74_im_menu.xml` —
    // порядок цилиндров 1-2-3-4, все 6 реле (включая стартер `0E`), регуляторы ХХ (`42`) и КПА (`43`), без дросселя `55` и адаптации `50`.
    return {
      familyId: fam,
      familyLabel: isCanUds
        ? 'Bosch ME17.9.7 / ME17.9.71 CAN'
        : 'Bosch ME17.9.7 / ME17.9.71 (K-Line)',
      isCanUds,
      hasSeparateControllerReset: true,
      regulators: [REGULATOR_DEF_MAP.idleRpm, REGULATOR_DEF_MAP.purge],
      relays: RELAY_ACTUATOR_TESTS,
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS
    };
  }

  if (
    fam === 'vaz_m74_can' ||
    fam === 'vaz_m74_can_map' ||
    fam === 'vaz_m74m' ||
    fam === 'vaz_m74m_map' ||
    fam === 'vaz_m74_8' ||
    fam === 'vaz_m74_9' ||
    fam === 'vaz_m75' ||
    fam === 'vaz_m75_can' ||
    fam === 'vaz_m86' ||
    fam === 'vaz_m86_cng'
  ) {
    const isCanUds =
      fam === 'vaz_m75'
        ? typeof options?.isCanUds === 'boolean'
          ? options.isCanUds
          : options?.bus !== 'KLINE'
        : true;
    const isM7489 = fam === 'vaz_m74_8' || fam === 'vaz_m74_9';
    const isM86Family = fam === 'vaz_m86' || fam === 'vaz_m86_cng';
    const labelMap: Record<string, string> = {
      vaz_m74_can: 'Итэлма М74 CAN / М74.5',
      vaz_m74_can_map: 'Итэлма М74 CAN (MAP)',
      vaz_m74m: 'Итэлма М74М (CAN)',
      vaz_m74m_map: 'Итэлма М74М (CAN, MAP)',
      vaz_m74_8: 'Итэлма М74.8 (CAN)',
      vaz_m74_9: 'Итэлма М74.9 (CAN)',
      vaz_m75: isCanUds ? 'Итэлма М75 CAN' : 'Итэлма М75 (K-Line)',
      vaz_m75_can: 'Итэлма М75 CAN',
      vaz_m86: 'Итэлма М86 CAN',
      vaz_m86_cng: 'Итэлма М86 CNG (CAN)'
    };
    return {
      familyId: fam,
      familyLabel: labelMap[fam] || 'ВАЗ (CAN)',
      isCanUds,
      hasSeparateControllerReset: true,
      hasConfigReset: isM86Family,
      regulators: isM7489
        ? [REGULATOR_DEF_MAP.idleRpm, PURGE_M7489_REGULATOR_DEF]
        : [REGULATOR_DEF_MAP.idleRpm, REGULATOR_DEF_MAP.purge],
      relays: isM7489
        ? [...RELAY_ACTUATOR_TESTS, ...M7489_EXTRA_RELAY_TESTS]
        : RELAY_ACTUATOR_TESTS,
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS
    };
  }

  if (fam === 'vaz_mp70') {
    return {
      familyId: 'vaz_mp70',
      familyLabel: 'Bosch MP7.0 (K-Line 0x11)',
      isCanUds: false,
      hasSeparateControllerReset: true,
      regulators: [REGULATOR_DEF_MAP.idleRpm, REGULATOR_DEF_MAP.rxx],
      relays: RELAY_ACTUATOR_TESTS.filter((r) => r.id !== 'mil_test' && r.id !== 'starter_on'),
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS.slice(0, 2).map((c, idx) => ({
        ...c,
        title: idx === 0 ? 'Катушка 1–4' : 'Катушка 2–3'
      }))
    };
  }

  if (fam === 'vaz_j72') {
    return {
      familyId: 'vaz_j72',
      familyLabel: 'Январь 7.2',
      isCanUds: false,
      hasSeparateControllerReset: true,
      rco: createRcoControlDef('vaz_j72'),
      regulators: [REGULATOR_DEF_MAP.idleRpm, REGULATOR_DEF_MAP.rxx],
      relays: [
        ...RELAY_ACTUATOR_TESTS.filter((r) => r.id !== 'starter_on'),
        LEGACY_PURGE_VALVE_TEST
      ],
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS.slice(0, 2).map((c, idx) => ({
        ...c,
        title: idx === 0 ? 'Катушка 1–4' : 'Катушка 2–3'
      }))
    };
  }

  if (fam === 'vaz_j5' || fam === 'vaz_vs51' || fam === 'vaz_m154') {
    const labelMap: Record<string, string> = {
      vaz_j5: 'Январь 5.1 / 5.1.x',
      vaz_vs51: 'Итэлма VS5.1',
      vaz_m154: 'Bosch M1.5.4'
    };
    const isR83 = options?.ecuVariant === 'r83';
    const isE2 = options?.ecuVariant === 'e2';
    // OpenDiag j51e3_im_menu.xml (R83): одновременный впрыск (1 общая команда форсунок `01`) и нет КПА `0D`
    const j5Relays = isR83
      ? RELAY_ACTUATOR_TESTS.filter((r) => r.id !== 'fan2_on' && r.id !== 'starter_on')
      : [
          ...RELAY_ACTUATOR_TESTS.filter((r) => r.id !== 'fan2_on' && r.id !== 'starter_on'),
          LEGACY_PURGE_VALVE_TEST
        ];
    const j5Injectors = isR83
      ? [
          {
            ...INJECTOR_ACTUATOR_TESTS[0],
            title: 'Форсунки (одновременный впрыск)',
            shortLabel: 'Форс. 1–4'
          }
        ]
      : INJECTOR_ACTUATOR_TESTS;
    return {
      familyId: fam,
      familyLabel: isR83
        ? `${labelMap[fam] || 'Ранний ВАЗ K-Line'} (R83)`
        : labelMap[fam] || 'Ранний ВАЗ K-Line',
      isCanUds: false,
      hasSeparateControllerReset: true,
      rco: isE2 ? undefined : createRcoControlDef(fam),
      regulators: [REGULATOR_DEF_MAP.idleRpm, REGULATOR_DEF_MAP.rxx],
      relays: j5Relays,
      injectors: j5Injectors,
      coils: COIL_ACTUATOR_TESTS.slice(0, 2).map((c, idx) => ({
        ...c,
        title: idx === 0 ? 'Катушка 1–4' : 'Катушка 2–3'
      }))
    };
  }

  if (fam === 'vaz_m74') {
    return {
      familyId: 'vaz_m74',
      familyLabel: 'Итэлма М74 (K-Line, е-газ)',
      isCanUds: false,
      hasSeparateControllerReset: true,
      regulators: [REGULATOR_DEF_MAP.idleRpm, REGULATOR_DEF_MAP.purge],
      relays: RELAY_ACTUATOR_TESTS,
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS
    };
  }

  if (fam === 'vaz_m74k') {
    return {
      familyId: 'vaz_m74k',
      familyLabel: 'Итэлма М74K (Классика, K-Line)',
      isCanUds: false,
      hasSeparateControllerReset: true,
      regulators: REGULATOR_DEFS,
      relays: RELAY_ACTUATOR_TESTS,
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS
    };
  }

  if (fam === 'auto' || fam === 'vaz_auto') {
    return {
      familyId: 'vaz_auto',
      familyLabel: 'ВАЗ / LADA (Автоопределение)',
      isCanUds: false,
      hasSeparateControllerReset: false,
      regulators: REGULATOR_DEFS,
      relays: RELAY_ACTUATOR_TESTS,
      injectors: INJECTOR_ACTUATOR_TESTS,
      coils: COIL_ACTUATOR_TESTS
    };
  }

  return {
    familyId: fam === 'vaz_b797' ? 'vaz_b797' : 'vaz_m73',
    familyLabel: fam === 'vaz_b797' ? 'Bosch M7.9.7+' : 'Итэлма / Автэл М73',
    isCanUds: false,
    hasSeparateControllerReset: true,
    regulators: REGULATOR_DEFS,
    relays: RELAY_ACTUATOR_TESTS,
    injectors: INJECTOR_ACTUATOR_TESTS,
    coils: M73_COIL_ACTUATOR_TESTS
  };
}
