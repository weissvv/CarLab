/**
 * Протокольный слой калибровок (УОЗ, октан-корректор, RCOD/RCOK),
 * газовых команд (Микас 12 CNG/LPG) и сервисных процедур семейства Микас (ГАЗ / УАЗ / ЗАЗ).
 * Не зависит от DOM, Preact и Capacitor.
 */

export type MikasCalibrationKey = 'rcod' | 'rcok' | 'octane' | 'spark';

export interface MikasCalibrationSpec {
  key: MikasCalibrationKey;
  idHex: '61' | '63' | '6F' | '44';
  subFunction: '07' | '08';
  byteLen: 1 | 2;
  signed: boolean;
  scale: number;
  min: number;
  max: number;
  step: number;
  coarseStep: number;
  defaultValue: number;
  unit: string;
  title: string;
  subtitle: string;
  isPersistent: boolean;
}

export interface MikasCalibrationValidation {
  valid: boolean;
  error?: string;
  spec?: MikasCalibrationSpec;
}

export interface MikasCalibrationEncodedCmd {
  idHex: string;
  cmd: string;
  readCmd: string;
  releaseCmd: string;
  isPersistent: boolean;
  encodedHex: string;
}

export type Mikas12GasFuelSwitchTarget = 'petrol' | 'gas';

export interface MikasGasControlCmd {
  idHex: '82' | '83';
  cmd: string;
  releaseCmd: string;
  rawByte: number;
}

export type MikasServiceProcedureId =
  | 'throttle_calibration'
  | 'catalyst_test'
  | 'o2_aging_test'
  | 'reset_adapt_info'
  | 'reset_co_octane'
  | 'reset_ecu_init'
  | 'reset_hours'
  | 'reset_max_values';

export type MikasServiceCategory = 'calibration' | 'diagnostic_test' | 'adaptation_reset';

export interface MikasServiceProcedureDef {
  id: MikasServiceProcedureId;
  title: string;
  subtitle: string;
  category: MikasServiceCategory;
  commandHex: string;
  step2CommandHex?: string;
  expectedPositiveSidHex: '71' | '51';
  requiresEngineOff: boolean;
  requiresWarmEngine?: boolean;
  minCoolantTempC?: number;
  danger: boolean;
  confirmText: string;
}

export type MikasPreconditionStatus = 'pass' | 'warn' | 'fail';

export interface MikasPreconditionCheckItem {
  id: 'speed' | 'rpm' | 'voltage' | 'throttle' | 'temp';
  label: string;
  value: string;
  status: MikasPreconditionStatus;
  detail?: string;
}

export interface MikasPreconditionResult {
  canProceed: boolean;
  checks: MikasPreconditionCheckItem[];
  blockingReason?: string;
}

export interface MikasServiceSafetySample {
  speed: number;
  rpm: number;
  voltage?: number;
  throttle?: number;
  temp?: number;
}

export type MikasThrottleWizardPhase =
  | 'idle'
  | 'checking_preconditions'
  | 'preconditions_failed'
  | 'ready_step1'
  | 'running_step1'
  | 'awaiting_pedal_cycle'
  | 'running_step2'
  | 'completed'
  | 'error';

export interface MikasThrottleCommandPair {
  familyId: string;
  step1Cmd: string;
  step2Cmd: string;
}

export interface MikasThrottleWizardSnapshot {
  phase: MikasThrottleWizardPhase;
  stepIndex: 0 | 1 | 2 | 3;
  message: string;
  instruction?: string;
  preconditions?: MikasPreconditionResult;
  step1Ok?: boolean;
  step2Ok?: boolean;
  throttleBeforePct?: number | null;
  throttleAfterPct?: number | null;
  nrcHex?: string | null;
  securityDenied?: boolean;
}

export interface MikasServiceRunResult {
  ok: boolean;
  procedureId: MikasServiceProcedureId;
  commandHex: string;
  message: string;
  nrcHex?: string | null;
  securityDenied?: boolean;
  requiresIgnitionCycle?: boolean;
}

const MIKAS103_CALIBRATIONS: readonly MikasCalibrationSpec[] = Object.freeze([
  {
    key: 'rcod',
    idHex: '61',
    subFunction: '08',
    byteLen: 2,
    signed: false,
    scale: 1,
    min: 0,
    max: 255,
    step: 1,
    coarseStep: 5,
    defaultValue: 128,
    unit: 'ед.',
    title: 'Коррекция СО на ХХ (RCOD)',
    subtitle: 'Топливоподача на холостом ходу (ID 61 • 0..255, сохранение в ЭБУ)',
    isPersistent: true
  },
  {
    key: 'rcok',
    idHex: '63',
    subFunction: '08',
    byteLen: 2,
    signed: false,
    scale: 1,
    min: 0,
    max: 255,
    step: 1,
    coarseStep: 5,
    defaultValue: 128,
    unit: 'ед.',
    title: 'Коррекция СО под нагрузкой (RCOK)',
    subtitle: 'Общая коррекция топливоподачи (ID 63 • 0..255, сохранение в ЭБУ)',
    isPersistent: true
  },
  {
    key: 'octane',
    idHex: '6F',
    subFunction: '08',
    byteLen: 1,
    signed: true,
    scale: 10,
    min: -10,
    max: 10,
    step: 0.5,
    coarseStep: 1,
    defaultValue: 0,
    unit: '°ПКВ',
    title: 'Октан-корректор (поправка УОЗ)',
    subtitle: 'Поправка угла зажигания под топливо (ID 6F • −10.0..+10.0 °ПКВ, в ЭБУ)',
    isPersistent: true
  }
]);

const MIKAS123_SPARK_CALIBRATION: Readonly<MikasCalibrationSpec> = Object.freeze({
  key: 'spark',
  idHex: '44',
  subFunction: '07',
  byteLen: 2,
  signed: true,
  scale: 10,
  min: -15,
  max: 45,
  step: 0.5,
  coarseStep: 2,
  defaultValue: 10,
  unit: '°ПКВ',
  title: 'Угол опережения зажигания (УОЗ)',
  subtitle: 'Временное управление УОЗ на ХХ (ID 44 • −15.0..+45.0 °ПКВ)',
  isPersistent: false
});

const MIKAS11_E3_CALIBRATIONS: readonly MikasCalibrationSpec[] = Object.freeze([
  {
    key: 'octane',
    idHex: '63',
    subFunction: '08',
    byteLen: 1,
    signed: false,
    scale: 1,
    min: 0,
    max: 100,
    step: 1,
    coarseStep: 5,
    defaultValue: 0,
    unit: '%',
    title: 'Октан-корректор (Микас 11 E3)',
    subtitle: 'Смещение коррекции детонации/УОЗ (ID 63 • 0..100%, сохранение в ЭБУ)',
    isPersistent: true
  }
]);

const MIKAS12_CALIBRATIONS: readonly MikasCalibrationSpec[] = Object.freeze([
  {
    key: 'spark',
    idHex: '63',
    subFunction: '07',
    byteLen: 1,
    signed: false,
    scale: 1,
    min: 0,
    max: 60,
    step: 1,
    coarseStep: 5,
    defaultValue: 10,
    unit: '°ПКВ',
    title: 'Угол опережения зажигания (УОЗ)',
    subtitle: 'Временная коррекция УОЗ (ID 63 • 0..60 °ПКВ)',
    isPersistent: false
  }
]);

function normalizeMikasFamily(familyId: string | null | undefined): string {
  return String(familyId || '')
    .trim()
    .toLowerCase();
}

export function isMikasFamilyId(familyId: string | null | undefined): boolean {
  const fam = normalizeMikasFamily(familyId);
  return fam === 'zaz_mikas76' || fam.startsWith('mikas_');
}

export function isMikasBifuelFamilyId(familyId: string | null | undefined): boolean {
  const fam = normalizeMikasFamily(familyId);
  return fam === 'mikas_12_cng' || fam === 'mikas_12_48_cng';
}

export function isMikasV8FamilyId(familyId: string | null | undefined): boolean {
  const fam = normalizeMikasFamily(familyId);
  return fam === 'mikas_12_3_v8' || fam.endsWith('_v8');
}

/**
 * Возвращает список поддерживаемых калибровок (УОЗ / октан-корректор / RCOD / RCOK)
 * для выбранного семейства Микас.
 */
export function getMikasCalibrationsForFamily(
  familyId: string | null | undefined
): readonly MikasCalibrationSpec[] {
  const fam = normalizeMikasFamily(familyId);
  if (fam === 'zaz_mikas76' || fam === 'mikas_10_3') {
    return MIKAS103_CALIBRATIONS;
  }
  if (fam === 'mikas_12_3' || fam === 'mikas_12_3_v8') {
    return Object.freeze([...MIKAS103_CALIBRATIONS, MIKAS123_SPARK_CALIBRATION]);
  }
  if (fam === 'mikas_11_cr' || fam === 'mikas_11_mt' || fam === 'mikas_11_et') {
    return MIKAS11_E3_CALIBRATIONS;
  }
  if (fam === 'mikas_12' || fam === 'mikas_12_cng' || fam === 'mikas_12_48') {
    return MIKAS12_CALIBRATIONS;
  }
  return [];
}

export function getMikasCalibrationSpec(
  familyId: string | null | undefined,
  key: MikasCalibrationKey
): MikasCalibrationSpec | null {
  const list = getMikasCalibrationsForFamily(familyId);
  return list.find((s) => s.key === key) || null;
}

/**
 * Жёсткая проверка диапазона и совместимости калибровки перед записью в ЭБУ Микас.
 */
export function validateMikasCalibrationValue(
  familyId: string | null | undefined,
  key: MikasCalibrationKey,
  value: number
): MikasCalibrationValidation {
  const spec = getMikasCalibrationSpec(familyId, key);
  if (!spec) {
    return {
      valid: false,
      error: `Калибровка «${key}» не поддерживается семейством ЭБУ ${familyId || 'неизвестно'}`
    };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return {
      valid: false,
      error: `Некорректное числовое значение для «${spec.title}»`,
      spec
    };
  }
  if (value < spec.min - 1e-9 || value > spec.max + 1e-9) {
    return {
      valid: false,
      error: `Значение ${formatMikasCalibrationValue(spec, value)} выходит за допустимый диапазон ${spec.min}..${spec.max} ${spec.unit} для «${spec.title}»`,
      spec
    };
  }
  return { valid: true, spec };
}

/**
 * Кодирует значение калибровки в KWP2000 IOControl кадр `30 <ID> <07|08> <DATA>`.
 */
export function encodeMikasCalibrationCmd(
  familyId: string | null | undefined,
  key: MikasCalibrationKey,
  value: number
): MikasCalibrationEncodedCmd {
  const check = validateMikasCalibrationValue(familyId, key, value);
  if (!check.valid || !check.spec) {
    throw new Error(check.error || 'Значение калибровки вне допустимого диапазона');
  }
  const spec = check.spec;
  const scaled = Math.round(value * spec.scale);
  let encodedHex: string;
  if (spec.byteLen === 1) {
    const minRaw = spec.signed ? -128 : 0;
    const maxRaw = spec.signed ? 127 : 255;
    const clamped = Math.max(minRaw, Math.min(maxRaw, scaled));
    encodedHex = (clamped & 0xff).toString(16).toUpperCase().padStart(2, '0');
  } else {
    const minRaw = spec.signed ? -32768 : 0;
    const maxRaw = spec.signed ? 32767 : 65535;
    const clamped = Math.max(minRaw, Math.min(maxRaw, scaled));
    encodedHex = (clamped & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  }
  return {
    idHex: spec.idHex,
    cmd: `30${spec.idHex}${spec.subFunction}${encodedHex}`,
    readCmd: `30${spec.idHex}01`,
    releaseCmd: `30${spec.idHex}00`,
    isPersistent: spec.isPersistent,
    encodedHex
  };
}

/**
 * Декодирует ответ ЭБУ `70 <ID> <SUB> <DATA>` на чтение/запись калибровки.
 */
export function decodeMikasCalibrationResponse(
  familyId: string | null | undefined,
  key: MikasCalibrationKey,
  payloadBytes: Uint8Array
): number | null {
  const spec = getMikasCalibrationSpec(familyId, key);
  if (!spec || payloadBytes.length < 3 + spec.byteLen) return null;
  if (payloadBytes[0] !== 0x70) return null;
  const expectedId = Number.parseInt(spec.idHex, 16);
  if (payloadBytes[1] !== expectedId) return null;

  let raw: number;
  if (spec.byteLen === 1) {
    const b = payloadBytes[3] & 0xff;
    raw = spec.signed && b > 127 ? b - 256 : b;
  } else {
    const w = ((payloadBytes[3] & 0xff) << 8) | (payloadBytes[4] & 0xff);
    raw = spec.signed && w > 32767 ? w - 65536 : w;
  }
  return Math.round((raw / spec.scale) * 100) / 100;
}

export function formatMikasCalibrationValue(spec: MikasCalibrationSpec, value: number): string {
  if (!Number.isFinite(value)) return `0 ${spec.unit}`;
  const isFloat = spec.step < 1 || spec.scale > 1;
  const rounded = isFloat ? Math.round(value * 10) / 10 : Math.round(value);
  const signPrefix = spec.signed && rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  const body = isFloat ? Math.abs(rounded).toFixed(1) : String(Math.abs(rounded));
  return spec.unit === '%' ? `${signPrefix}${body}%` : `${signPrefix}${body}\u00A0${spec.unit}`;
}

/**
 * Формирует KWP2000 команду управления клапаном редуктора Микас 12 CNG/LPG (`30 82 07 <u8>`).
 */
export function buildMikas12GasReducerValveCmd(percent: number): MikasGasControlCmd {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error(
      `Процент открытия клапана редуктора (${String(percent)}) вне диапазона 0..100%`
    );
  }
  const rawByte = Math.round(percent) & 0xff;
  const hex = rawByte.toString(16).toUpperCase().padStart(2, '0');
  return {
    idHex: '82',
    cmd: `308207${hex}`,
    releaseCmd: '308200',
    rawByte
  };
}

/**
 * Формирует KWP2000 команду запроса переключения Газ/Бензин Микас 12 CNG/LPG (`30 83 07 <00|01>`).
 */
export function buildMikas12GasFuelSwitchCmd(
  target: Mikas12GasFuelSwitchTarget
): MikasGasControlCmd {
  const rawByte = target === 'gas' ? 1 : 0;
  const hex = rawByte.toString(16).toUpperCase().padStart(2, '0');
  return {
    idHex: '83',
    cmd: `308307${hex}`,
    releaseCmd: '308300',
    rawByte
  };
}

/**
 * Возвращает пару KWP2000 StartRoutine-команд калибровки электронного дросселя
 * для поддерживаемых семейств Микас (либо `null` для механического дросселя).
 */
export function getMikasThrottleCalibrationCommands(
  familyId: string | null | undefined
): MikasThrottleCommandPair | null {
  const fam = normalizeMikasFamily(familyId);
  if (fam === 'mikas_10_3' || fam === 'mikas_12_3' || fam === 'mikas_12_3_v8') {
    return { familyId: fam, step1Cmd: '3110', step2Cmd: '3111' };
  }
  if (
    fam === 'mikas_11_et' ||
    fam === 'mikas_12' ||
    fam === 'mikas_12_cng' ||
    fam === 'mikas_12_48'
  ) {
    return { familyId: fam, step1Cmd: '311050', step2Cmd: '311100' };
  }
  return null;
}

/**
 * Возвращает список доступных сервисных процедур и раздельных сбросов
 * для конкретного подсемейства ЭБУ Микас.
 */
export function getMikasServiceProceduresForFamily(
  familyId: string | null | undefined
): readonly MikasServiceProcedureDef[] {
  const fam = normalizeMikasFamily(familyId);
  const procedures: MikasServiceProcedureDef[] = [];

  const throttleCmds = getMikasThrottleCalibrationCommands(fam);
  if (throttleCmds) {
    procedures.push({
      id: 'throttle_calibration',
      title: 'Калибровка электронного дросселя (E-Gas)',
      subtitle: `Пошаговое обучение крайних упоров педали и заслонки (${throttleCmds.step1Cmd} → ${throttleCmds.step2Cmd})`,
      category: 'calibration',
      commandHex: throttleCmds.step1Cmd,
      step2CommandHex: throttleCmds.step2Cmd,
      expectedPositiveSidHex: '71',
      requiresEngineOff: true,
      danger: true,
      confirmText:
        'Запустить пошаговую калибровку электронного дросселя? Требуется: автомобиль на стоянке (0 км/ч), зажигание ВКЛ, двигатель ЗАГЛУШЁН (0 об/мин).'
    });
  }

  // Тест нейтрализатора и тест старения ДК: Микас 11 Евро-3 (CR/MT/ET) и Микас 12 / 12.48
  if (
    fam === 'mikas_11_cr' ||
    fam === 'mikas_11_mt' ||
    fam === 'mikas_11_et' ||
    fam === 'mikas_12' ||
    fam === 'mikas_12_cng' ||
    fam === 'mikas_12_48'
  ) {
    procedures.push(
      {
        id: 'catalyst_test',
        title: 'Тест нейтрализатора (катализатора)',
        subtitle: 'Запуск встроенной диагностики эффективности нейтрализатора (KWP 31 48 00)',
        category: 'diagnostic_test',
        commandHex: '314800',
        expectedPositiveSidHex: '71',
        requiresEngineOff: false,
        requiresWarmEngine: true,
        minCoolantTempC: 75,
        danger: false,
        confirmText:
          'Запустить диагностический тест нейтрализатора (31 48 00)? Автомобиль должен стоять на месте (0 км/ч), двигатель прогрет (ОЖ ≥ 75 °C).'
      },
      {
        id: 'o2_aging_test',
        title: 'Тест старения ДК (датчика кислорода)',
        subtitle: 'Проверка скорости переключения и отклика ДК1 (KWP 31 47 00)',
        category: 'diagnostic_test',
        commandHex: '314700',
        expectedPositiveSidHex: '71',
        requiresEngineOff: false,
        requiresWarmEngine: true,
        minCoolantTempC: 75,
        danger: false,
        confirmText:
          'Запустить тест старения датчика кислорода (31 47 00)? Автомобиль должен стоять на месте (0 км/ч), двигатель прогрет (ОЖ ≥ 75 °C).'
      }
    );
  }

  // Раздельные сбросы Микас 7.6 / 10.3 / 11.3 / 11.4+ / 12.3
  if (
    fam === 'zaz_mikas76' ||
    fam === 'mikas_10_3' ||
    fam === 'mikas_12_3' ||
    fam === 'mikas_12_3_v8'
  ) {
    procedures.push(
      {
        id: 'reset_adapt_info',
        title: 'Сброс адаптаций (Л-регулятор и детонация)',
        subtitle: 'Очистка таблиц адаптационной информации топлива и УОЗ (KWP 31 60)',
        category: 'adaptation_reset',
        commandHex: '3160',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Сбросить адаптационную информацию (Л-регулятор и поправки детонации, 31 60)? Выполнять строго при 0 км/ч и заглушенном двигателе (0 об/мин).'
      },
      {
        id: 'reset_co_octane',
        title: 'Сброс СО, октан-корректора и ХХ',
        subtitle: 'Возврат RCOD/RCOK, октан-корректора и адаптаций ХХ к базовым (KWP 31 14)',
        category: 'adaptation_reset',
        commandHex: '3114',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Сбросить сохранённые коррекции СО (RCOD/RCOK), октан-корректор и настройки ХХ (31 14)? Выполнять строго на стоянке (0 км/ч) при 0 об/мин.'
      }
    );
  }

  // Раздельные сбросы Микас 11 (E2 / CR / MT / ET)
  if (
    fam === 'mikas_11_e2' ||
    fam === 'mikas_11_cr' ||
    fam === 'mikas_11_mt' ||
    fam === 'mikas_11_et'
  ) {
    procedures.push(
      {
        id: 'reset_ecu_init',
        title: 'Инициализация ЭБУ (сброс адаптаций)',
        subtitle: 'Сброс таблиц обучения Л-регулятора, детонации и ХХ (KWP 31 14 00)',
        category: 'adaptation_reset',
        commandHex: '311400',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Выполнить инициализацию ЭБУ со сбросом адаптаций (31 14 00)? Требуется: стоянка 0 км/ч, двигатель заглушён (0 об/мин), зажигание ВКЛ.'
      },
      {
        id: 'reset_hours',
        title: 'Сброс моточасов',
        subtitle: 'Обнуление сервисного счётчика времени наработки двигателя (KWP 31 10)',
        category: 'adaptation_reset',
        commandHex: '3110',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Сбросить счётчик моточасов в памяти ЭБУ (31 10)? Операция необратима. Выполнять при 0 км/ч и 0 об/мин.'
      },
      {
        id: 'reset_max_values',
        title: 'Сброс сохранённых максимумов',
        subtitle: 'Очистка пиковых значений оборотов, температуры и нагрузки (KWP 31 41)',
        category: 'adaptation_reset',
        commandHex: '3141',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Сбросить зафиксированные максимумы параметров (31 41)? Выполнять строго на стоянке (0 км/ч) и заглушенном двигателе (0 об/мин).'
      }
    );
  }

  // Раздельные сбросы Микас 12 / 12 CNG / 12.48
  if (fam === 'mikas_12' || fam === 'mikas_12_cng' || fam === 'mikas_12_48') {
    procedures.push(
      {
        id: 'reset_ecu_init',
        title: 'Сброс с инициализацией обучения (11 90)',
        subtitle: 'Полный сброс таблиц самообучения топлива, газа, дросселя и УОЗ (KWP 11 90)',
        category: 'adaptation_reset',
        commandHex: '1190',
        expectedPositiveSidHex: '51',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Выполнить сброс с инициализацией обучения ЭБУ Микас 12 (11 90)? Все таблицы самообучения будут обнулены. Выполнять при 0 км/ч и 0 об/мин.'
      },
      {
        id: 'reset_hours',
        title: 'Сброс моточасов',
        subtitle: 'Обнуление счётчика наработки (на поддерживающих прошивках, KWP 31 10)',
        category: 'adaptation_reset',
        commandHex: '3110',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Сбросить счётчик моточасов (31 10)? Поддерживается не всеми прошивками Микас 12. Выполнять при 0 км/ч и 0 об/мин.'
      },
      {
        id: 'reset_max_values',
        title: 'Сброс сохранённых максимумов',
        subtitle: 'Очистка пиковых значений параметров (KWP 31 41)',
        category: 'adaptation_reset',
        commandHex: '3141',
        expectedPositiveSidHex: '71',
        requiresEngineOff: true,
        danger: true,
        confirmText:
          'Сбросить сохранённые максимумы параметров (31 41)? Выполнять при 0 км/ч и 0 об/мин.'
      }
    );
  }

  return procedures;
}

/**
 * Проверяет стартовые условия безопасности мастера калибровки электронного дросселя Микас:
 *  - скорость строго 0 км/ч;
 *  - обороты строго 0 об/мин (зажигание включено, двигатель заглушён);
 *  - бортовое напряжение >= 11.5 В (блокировка при < 11.0 В);
 *  - педаль газа отпущена в исходном положении.
 */
export function evaluateMikasThrottlePreconditions(
  sample: MikasServiceSafetySample | null | undefined
): MikasPreconditionResult {
  if (!sample) {
    return {
      canProceed: false,
      blockingReason:
        'Нет актуального ответа телеметрии ЭБУ. Проверьте, что зажигание включено и адаптер подключён.',
      checks: [
        {
          id: 'rpm',
          label: 'Связь с ЭБУ / Зажигание',
          value: 'Нет ответа',
          status: 'fail',
          detail: 'Включите зажигание (двигатель не запускать) и повторите проверку.'
        }
      ]
    };
  }

  const checks: MikasPreconditionCheckItem[] = [];
  let blockingReason: string | undefined;

  const speed = Number(sample.speed);
  if (!Number.isFinite(speed) || speed > 0) {
    checks.push({
      id: 'speed',
      label: 'Скорость автомобиля',
      value: Number.isFinite(speed) ? `${speed} км/ч` : 'Н/Д',
      status: 'fail',
      detail: 'Требуется полная остановка (0 км/ч).'
    });
    blockingReason = `Автомобиль движется (${Number.isFinite(speed) ? speed : '?'} км/ч) — калибровка заблокирована.`;
  } else {
    checks.push({
      id: 'speed',
      label: 'Скорость автомобиля',
      value: '0 км/ч',
      status: 'pass'
    });
  }

  const rpm = Number(sample.rpm);
  if (!Number.isFinite(rpm) || rpm > 0) {
    checks.push({
      id: 'rpm',
      label: 'Обороты двигателя',
      value: Number.isFinite(rpm) ? `${Math.round(rpm)} об/мин` : 'Н/Д',
      status: 'fail',
      detail: 'Заглушите двигатель и оставьте зажигание включённым (0 об/мин).'
    });
    if (!blockingReason) {
      blockingReason = `Двигатель работает (${Math.round(rpm)} об/мин). Калибровка дросселя разрешена строго при 0 об/мин.`;
    }
  } else {
    checks.push({
      id: 'rpm',
      label: 'Зажигание ВКЛ, ДВС заглушён',
      value: '0 об/мин',
      status: 'pass'
    });
  }

  if (typeof sample.voltage === 'number' && Number.isFinite(sample.voltage) && sample.voltage > 0) {
    if (sample.voltage < 11.0) {
      checks.push({
        id: 'voltage',
        label: 'Напряжение бортсети',
        value: `${sample.voltage.toFixed(2)} В`,
        status: 'fail',
        detail: 'Слишком низкое напряжение АКБ (< 11.0 В) — зарядите аккумулятор перед обучением.'
      });
      if (!blockingReason) {
        blockingReason = `Слишком низкое напряжение АКБ (${sample.voltage.toFixed(2)} В < 11.0 В).`;
      }
    } else if (sample.voltage < 11.5) {
      checks.push({
        id: 'voltage',
        label: 'Напряжение бортсети',
        value: `${sample.voltage.toFixed(2)} В`,
        status: 'warn',
        detail: 'Рекомендуется ≥ 11.5 В (отключите фары, печку и обогревы).'
      });
    } else {
      checks.push({
        id: 'voltage',
        label: 'Напряжение бортсети',
        value: `${sample.voltage.toFixed(2)} В`,
        status: 'pass'
      });
    }
  }

  if (typeof sample.throttle === 'number' && Number.isFinite(sample.throttle)) {
    if (sample.throttle > 25) {
      checks.push({
        id: 'throttle',
        label: 'Положение дросселя (до старта)',
        value: `${sample.throttle.toFixed(1)}%`,
        status: 'fail',
        detail: 'Отпустите педаль газа перед началом шага 1.'
      });
      if (!blockingReason) {
        blockingReason = `Педаль газа нажата (дроссель ${sample.throttle.toFixed(1)}%). Полностью отпустите педаль.`;
      }
    } else {
      checks.push({
        id: 'throttle',
        label: 'Положение дросселя (до старта)',
        value: `${sample.throttle.toFixed(1)}%`,
        status: 'pass'
      });
    }
  }

  return {
    canProceed: !blockingReason,
    checks,
    blockingReason
  };
}

/**
 * Проверяет условия безопасности для тестов нейтрализатора/ДК и раздельных сбросов Микас.
 */
export function evaluateMikasServicePreconditions(
  proc: MikasServiceProcedureDef,
  sample: MikasServiceSafetySample | null | undefined
): MikasPreconditionResult {
  if (!sample) {
    return {
      canProceed: false,
      blockingReason: 'Нет ответа телеметрии от ЭБУ. Проверьте, включено ли зажигание.',
      checks: []
    };
  }
  const checks: MikasPreconditionCheckItem[] = [];
  let blockingReason: string | undefined;

  if (!Number.isFinite(sample.speed) || sample.speed > 0) {
    checks.push({
      id: 'speed',
      label: 'Скорость автомобиля',
      value: `${sample.speed} км/ч`,
      status: 'fail',
      detail: 'Сервисная процедура разрешена строго на стоянке (0 км/ч).'
    });
    blockingReason = `Автомобиль в движении (${sample.speed} км/ч). Разрешено строго при 0 км/ч.`;
  } else {
    checks.push({ id: 'speed', label: 'Скорость', value: '0 км/ч', status: 'pass' });
  }

  if (proc.requiresEngineOff) {
    if (!Number.isFinite(sample.rpm) || sample.rpm > 0) {
      checks.push({
        id: 'rpm',
        label: 'Обороты двигателя',
        value: `${Math.round(sample.rpm)} об/мин`,
        status: 'fail',
        detail: 'Заглушите двигатель (требуется 0 об/мин).'
      });
      if (!blockingReason) {
        blockingReason = `Двигатель работает (${Math.round(sample.rpm)} об/мин). Процедура «${proc.title}» разрешена только при 0 об/мин.`;
      }
    } else {
      checks.push({ id: 'rpm', label: 'Обороты', value: '0 об/мин', status: 'pass' });
    }
  }

  if (
    proc.requiresWarmEngine &&
    typeof proc.minCoolantTempC === 'number' &&
    typeof sample.temp === 'number' &&
    Number.isFinite(sample.temp)
  ) {
    if (sample.temp < proc.minCoolantTempC) {
      checks.push({
        id: 'temp',
        label: 'Температура ОЖ',
        value: `${sample.temp.toFixed(1)} °C`,
        status: 'warn',
        detail: `Рекомендуется прогреть двигатель до ≥ ${proc.minCoolantTempC} °C для корректного теста.`
      });
    } else {
      checks.push({
        id: 'temp',
        label: 'Температура ОЖ',
        value: `${sample.temp.toFixed(1)} °C`,
        status: 'pass'
      });
    }
  }

  return { canProceed: !blockingReason, checks, blockingReason };
}

/**
 * Расшифровывает типовые коды отказа KWP2000 (NRC) для сервисных процедур 0x31 / 0x11.
 */
export function formatMikasRoutineNrc(nrcHex: string): string {
  const code = String(nrcHex || '').toUpperCase();
  switch (code) {
    case '11':
      return 'Сервис не поддерживается данной прошивкой (NRC 0x11)';
    case '12':
      return 'Процедура не поддерживается данной версией ЭБУ (NRC 0x12)';
    case '21':
      return 'ЭБУ занят другой операцией — повторите попытку (NRC 0x21)';
    case '22':
      return 'Условия запуска процедуры не выполнены (NRC 0x22: проверьте обороты, скорость, прогрев)';
    case '31':
      return 'Параметры запроса вне допустимого диапазона (NRC 0x31)';
    case '33':
      return 'Доступ запрещён (NRC 0x33 — SecurityAccessDenied): прошивка требует закрытый ключ безопасности';
    default:
      return `ЭБУ отклонил процедуру (NRC 0x${code || '??'})`;
  }
}
