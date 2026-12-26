/**
 * Реактивный стор и бизнес-логика вкладки «Тесты механизмов и управление М73»:
 * регуляторы ХХ/РХХ/КПА, 14 тестов ИМ и сброс с инициализацией (11 01).
 */

import { batch, computed, signal } from '@preact/signals';
import {
  formatMikasCalibrationValue,
  getMikasCalibrationSpec,
  type MikasCalibrationKey,
  type MikasServiceProcedureDef,
  type MikasServiceProcedureId,
  type MikasServiceRunResult,
  type MikasThrottleWizardSnapshot,
  validateMikasCalibrationValue
} from '../../core/protocols/mikas-service';
import type { ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import { capabilities } from '../../state/session';
import {
  type ActuatorTestId,
  ALLOWED_ON_RUNNING_ENGINE,
  CYLINDER_BALANCE_HOLD_MS,
  type CylinderBalanceSafetySample,
  evaluateCylinderBalanceLiveAbort,
  evaluateCylinderBalanceSafety,
  formatDeltaRpm,
  formatRcoValue,
  type InjectorActuatorTestId,
  isInjectorTestId,
  RCO_COMPATIBLE_FAMILIES,
  RCO_MAX,
  RCO_MIN,
  REGULATOR_DEF_MAP,
  type RegulatorKey,
  validateRcoRange
} from './catalog';

export interface RegulatorValues {
  idleRpm: number;
  rxx: number;
  purge: number;
  throttleOpen: number;
  gasReducerValve: number;
}

export interface ActiveRegulatorState {
  key: RegulatorKey;
  idHex: '41' | '42' | '43' | '55' | '82';
  rawByte: number;
}

export interface CylinderBalanceResult {
  cylinder: InjectorActuatorTestId;
  baselineRpm: number;
  minRpm: number;
  deltaRpm: number;
  abortedReason?: string;
  timestamp: number;
}

export interface ActuatorsProtocolLike {
  capabilities?: Partial<ProtocolCapabilities> | null;
  _abortActuatorTest?: boolean;
  setActuatorSetpoint?(
    idHex: string,
    rawByte: number,
    options?: { keepBusConfig?: boolean; isCancelled?: () => boolean }
  ): Promise<boolean | undefined>;
  releaseActuatorControl?(idHex: string): Promise<boolean | undefined>;
  restoreRegulatorBusConfig?(): Promise<unknown>;
  runActuatorTest?(
    testType: string,
    options?: {
      allowIdleCylinderBalance?: boolean;
      durationMs?: number;
      onSample?: (sample: CylinderBalanceSafetySample) => boolean | undefined;
    } | null
  ): Promise<unknown>;
  resetController?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
  resetWithInit?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
  resetConfiguration?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
  readRcoValue?(): Promise<number | null>;
  setRcoTemporary?(value: number): Promise<number>;
  saveRcoToEcu?(value: number, options?: { skipSafetyRead?: boolean } | null): Promise<number>;
  releaseRcoControl?(): Promise<boolean>;
  isBifuelActive?(): boolean;
  getCylinderCount?(): 4 | 8;
  setCylinderCount?(count: 4 | 8): void;
  readMikasCalibration?(key: MikasCalibrationKey): Promise<number | null>;
  writeMikasCalibration?(
    key: MikasCalibrationKey,
    value: number,
    options?: { skipSafetyCheck?: boolean } | null
  ): Promise<number>;
  releaseMikasCalibration?(key: MikasCalibrationKey): Promise<boolean>;
  checkThrottleCalibrationPreconditions?(options?: {
    readFresh?: boolean;
  }): Promise<MikasThrottleWizardSnapshot>;
  startThrottleCalibrationStep1?(): Promise<MikasThrottleWizardSnapshot>;
  finishThrottleCalibrationStep2?(): Promise<MikasThrottleWizardSnapshot>;
  runMikasServiceProcedure?(
    procedureId: Exclude<MikasServiceProcedureId, 'throttle_calibration'>
  ): Promise<MikasServiceRunResult>;
}

export interface ActuatorsHost {
  getElm(): (ElmTransportLike & { disconnect?: () => Promise<void> }) | null | undefined;
  getActiveProtocol(): ActuatorsProtocolLike | null | undefined;
  getM73Protocol(): ActuatorsProtocolLike | null | undefined;
  getActiveEcuFamily?(): string;
  isCanActuatorBus?(): boolean;
  getCurrentTab(): string;
  isEcuChannelReady(): boolean;
  isActuatorBusy(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  isOperationAborted(startTab: string): boolean;
  getActiveRegulator(): ActiveRegulatorState | null;
  setActiveRegulator(reg: ActiveRegulatorState | null): void;
  setForceRegulatorSend(flag: boolean): void;
  setCancelRegulatorRequested(flag: boolean): void;
  resetRegHoldFailCount(): void;
  addPendingRelease(idHex: string): void;
  clearPendingReleases(): void;
  beginBusyOperation(resetCancelAndAbort?: boolean): void;
  endBusyAfterDisconnect(): void;
  setResettingEcu(flag: boolean): void;
  disconnectAfterEcuReset(): Promise<void>;
  stopPolling(): Promise<void>;
  finishBusy(prevPolling: boolean): Promise<void>;
  readFresh2101ForSafety(opts?: {
    checkRegCancel?: boolean;
  }): Promise<CylinderBalanceSafetySample | null>;
  delay(ms: number): Promise<void>;
  syncNativeBgConfig(): void;
  setConnectionStatus(text: string, level?: string): void;
  restoreConnectedStatusIfReady(): void;
  saveRawLogSnapshot(reason: string, opts?: { minIntervalMs?: number }): void;
  logSys(type: string, msg: string): void;
  showToast(message: string, durationMs?: number): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
  openEcuPassportModal(): void;
  openVehicleProfileModal(): void;
}

const DEFAULT_REGULATOR_VALUES: Readonly<RegulatorValues> = Object.freeze({
  idleRpm: 880,
  rxx: 60,
  purge: 20,
  throttleOpen: 10,
  gasReducerValve: 0
});

const DEFAULT_MIKAS_CALIBRATION_VALUES: Readonly<Record<MikasCalibrationKey, number>> =
  Object.freeze({
    rcod: 128,
    rcok: 128,
    octane: 0,
    spark: 10
  });

const INITIAL_THROTTLE_WIZARD: Readonly<MikasThrottleWizardSnapshot> = Object.freeze({
  phase: 'idle',
  stepIndex: 0,
  message: ''
});

function resolveActuatorProto(
  host: ActuatorsHost,
  methodName:
    | 'setActuatorSetpoint'
    | 'releaseActuatorControl'
    | 'runActuatorTest'
    | 'resetWithInit'
    | 'resetController'
    | 'resetConfiguration'
    | 'readRcoValue'
    | 'setRcoTemporary'
    | 'saveRcoToEcu'
    | 'releaseRcoControl'
    | 'readMikasCalibration'
    | 'writeMikasCalibration'
    | 'releaseMikasCalibration'
    | 'checkThrottleCalibrationPreconditions'
    | 'startThrottleCalibrationStep1'
    | 'finishThrottleCalibrationStep2'
    | 'runMikasServiceProcedure'
): ActuatorsProtocolLike | null | undefined {
  const active = host.getActiveProtocol();
  if (active) {
    return typeof active[methodName] === 'function' ? active : null;
  }
  const fallback = host.getM73Protocol();
  return fallback && typeof fallback[methodName] === 'function' ? fallback : null;
}

function resolveRegulatorRawByte(host: ActuatorsHost, key: RegulatorKey, value: number): number {
  const cfg = REGULATOR_DEF_MAP[key];
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (key === 'purge' && (fam === 'vaz_m74_8' || fam === 'vaz_m74_9')) {
    return Math.round((Math.max(0, Math.min(100, value)) * 255) / 100);
  }
  return cfg.toRaw(value);
}

export const regulatorValues = signal<RegulatorValues>({ ...DEFAULT_REGULATOR_VALUES });
export const activeRegulatorKey = signal<RegulatorKey | null>(null);
export const rcoValue = signal<number>(0);
export const rcoActive = signal<boolean>(false);
export const rcoSaving = signal<boolean>(false);
export const runningActuatorTest = signal<ActuatorTestId | null>(null);
export const cylinderBalanceMode = signal<boolean>(false);
export const cylinderBalanceResults = signal<
  Partial<Record<InjectorActuatorTestId, CylinderBalanceResult>>
>({});
export const mikasV8Enabled = signal<boolean>(false);
export const mikasCalibrationValues = signal<Record<MikasCalibrationKey, number>>({
  ...DEFAULT_MIKAS_CALIBRATION_VALUES
});
export const mikasCalibrationBusy = signal<MikasCalibrationKey | null>(null);
export const mikasThrottleWizard = signal<MikasThrottleWizardSnapshot>({
  ...INITIAL_THROTTLE_WIZARD
});
export const mikasServiceBusy = signal<boolean>(false);
export const mikasServiceLastResult = signal<MikasServiceRunResult | null>(null);

/** Опора на protocol.capabilities вместо isObd2Mode() */
export const supportsRegulators = computed<boolean>(() => Boolean(capabilities.value.regulators));
export const supportsActuators = computed<boolean>(() => Boolean(capabilities.value.actuators));
export const supportsResetWithInit = computed<boolean>(() =>
  Boolean(capabilities.value.resetWithInit)
);
export const supportsAnyActuatorFeature = computed<boolean>(
  () => supportsRegulators.value || supportsActuators.value || supportsResetWithInit.value
);

export function syncActiveRegulatorKey(key: RegulatorKey | null): void {
  activeRegulatorKey.value = key;
}

export async function toggleCylinderBalanceModeAction(
  host: ActuatorsHost,
  enabled: boolean
): Promise<boolean> {
  if (!enabled) {
    cylinderBalanceMode.value = false;
    return false;
  }
  const confirmed = await host.showConfirm(
    'ВНИМАНИЕ! Эксперт-режим «Баланс цилиндров на ХХ» разрешает кратковременное отключение одной форсунки (автоотмена через 3 сек) на работающем прогретом двигателе.\n\nУсловия допуска: стоянка 0 км/ч, активен признак ХХ, обороты 500–1500 об/мин. При нажатии газа или начале движения тест мгновенно прерывается. Включить режим?',
    {
      title: 'Режим проверки баланса цилиндров (на ХХ)',
      confirmText: 'Включить эксперт-режим',
      danger: true
    }
  );
  if (!confirmed) {
    cylinderBalanceMode.value = false;
    return false;
  }
  cylinderBalanceMode.value = true;
  host.logSys('sys', 'EXPERT cylinderBalanceMode=ON');
  return true;
}

export function clearCylinderBalanceResultsAction(): void {
  cylinderBalanceResults.value = {};
}

export function adjustRegulatorAction(
  host: ActuatorsHost,
  key: RegulatorKey,
  delta: number
): number | null {
  const cfg = REGULATOR_DEF_MAP[key];
  if (!cfg) return null;

  const current = regulatorValues.value[key];
  const rawNext = Math.max(cfg.min, Math.min(cfg.max, current + delta));
  const nextVal = cfg.step < 1 ? Math.round(rawNext * 1000) / 1000 : rawNext;
  regulatorValues.value = {
    ...regulatorValues.value,
    [key]: nextVal
  };

  // Если регулятор уже удерживается — обновляем rawByte и взводим мгновенную отправку в _pollLoop
  const activeReg = host.getActiveRegulator();
  if (activeReg && activeReg.key === key) {
    activeReg.rawByte = resolveRegulatorRawByte(host, key, nextVal);
    host.setForceRegulatorSend(true);
  }
  return nextVal;
}

async function releasePreviousActiveRegulator(host: ActuatorsHost): Promise<void> {
  const activeReg = host.getActiveRegulator();
  if (!activeReg) return;
  const prevIdHex = activeReg.idHex;
  host.resetRegHoldFailCount();
  host.setActiveRegulator(null);
  activeRegulatorKey.value = null;
  try {
    const proto = resolveActuatorProto(host, 'releaseActuatorControl');
    const prevOk = proto?.releaseActuatorControl
      ? await proto.releaseActuatorControl(prevIdHex)
      : undefined;
    if (prevOk === false) {
      host
        .getElm()
        ?.log(
          'warn',
          'Возврат управления регулятором не подтверждён ЭБУ (контроллер снимет удержание автоматически по таймауту).'
        );
    }
  } catch {
    // ignore release error during transition
  }
}

export async function applyRegulatorAction(host: ActuatorsHost, key: RegulatorKey): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.regulators) {
    host.showToast('Управление уставками не поддерживается активным профилем ЭБУ');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) return;

  const cfg = REGULATOR_DEF_MAP[key];
  if (!cfg) return;

  const confirmed = await host.showConfirm(
    'Внимание! Ручное управление уставками разрешено выполнять только на стоянке автомобиля. Применить выбранное значение?',
    {
      title: 'Управление уставкой',
      confirmText: 'Установить',
      danger: false
    }
  );
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', `ACTION applyRegulator(${key}, val=${regulatorValues.value[key]})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  const m73 = resolveActuatorProto(host, 'setActuatorSetpoint');
  let pendingAlert: string | null = null;
  try {
    await releasePreviousActiveRegulator(host);

    if (host.isOperationAborted(startTab)) {
      activeRegulatorKey.value = null;
      return;
    }

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (!freshData || !Number.isFinite(freshData.speed)) {
      if (host.isOperationAborted(startTab)) {
        activeRegulatorKey.value = null;
        return;
      }
      pendingAlert =
        'Не удалось проверить текущую скорость автомобиля (ЭБУ не ответил на запрос телеметрии). Проверьте зажигание.';
      return;
    }
    if (freshData.speed !== 0) {
      pendingAlert =
        'Внимание! Ручное управление уставками разрешено только на стоянке (скорость 0 км/ч). При движении автомобиля управление блокируется в целях безопасности.';
      return;
    }
    if (
      (cfg.idHex === '55' || cfg.idHex === '82') &&
      (!Number.isFinite(freshData.rpm) || freshData.rpm > 0)
    ) {
      pendingAlert =
        cfg.idHex === '82'
          ? 'Внимание! Ручное управление клапаном газового редуктора разрешено только при заглушенном двигателе (0 об/мин).'
          : 'Внимание! Ручное открытие электронного дросселя разрешено только при заглушенном двигателе (0 об/мин).';
      return;
    }
    if (host.isOperationAborted(startTab)) {
      activeRegulatorKey.value = null;
      return;
    }

    const rawByte = resolveRegulatorRawByte(host, key, regulatorValues.value[key]);
    const sent = m73?.setActuatorSetpoint
      ? await m73.setActuatorSetpoint(cfg.idHex, rawByte, {
          keepBusConfig: true,
          isCancelled: () => host.isOperationAborted(startTab)
        })
      : false;

    if (sent === false) {
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
    } else if (host.isOperationAborted(startTab)) {
      host.addPendingRelease(cfg.idHex);
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
    } else {
      const latestByte = resolveRegulatorRawByte(host, key, regulatorValues.value[key]);
      host.resetRegHoldFailCount();
      host.setActiveRegulator({ key, idHex: cfg.idHex, rawByte: latestByte });
      activeRegulatorKey.value = key;
      host.syncNativeBgConfig();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка установки параметра: ${message}`;
  } finally {
    if (!host.getActiveRegulator()) {
      try {
        await m73?.restoreRegulatorBusConfig?.();
      } catch {
        // ignore bus restore error before finishBusy
      }
    }
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('regulator_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Управление уставкой' });
    }
  }
}

export async function releaseRegulatorAction(
  host: ActuatorsHost,
  key: RegulatorKey
): Promise<void> {
  const cfg = REGULATOR_DEF_MAP[key];
  if (!cfg) return;
  const idHex = cfg.idHex;

  host.logSys('sys', `ACTION releaseRegulator(${key}, busy=${host.isActuatorBusy() ? 1 : 0})`);

  const activeReg = host.getActiveRegulator();
  const wasActive = Boolean(activeReg && activeReg.key === key);
  const otherRegulatorActive = Boolean(activeReg && activeReg.key !== key);

  if (!otherRegulatorActive) {
    host.setCancelRegulatorRequested(true);
    host.setForceRegulatorSend(false);
    host.resetRegHoldFailCount();
  }
  if (wasActive) {
    host.setActiveRegulator(null);
    activeRegulatorKey.value = null;
    host.syncNativeBgConfig();
  } else if (activeRegulatorKey.value === key) {
    activeRegulatorKey.value = null;
  }

  if (otherRegulatorActive) {
    return;
  }
  if (host.isActuatorBusy()) {
    if (wasActive) {
      host.addPendingRelease(idHex);
    }
    return;
  }
  if (!host.isEcuChannelReady()) {
    return;
  }
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!wasActive && !protoCaps.regulators) {
    return;
  }

  host.beginBusyOperation(false);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const elm = host.getElm();
    const proto = resolveActuatorProto(host, 'releaseActuatorControl');
    if (elm?.isConnected && proto?.releaseActuatorControl) {
      const ok = await proto.releaseActuatorControl(idHex);
      if (ok === false) {
        elm.log(
          'warn',
          'Возврат управления регулятором не подтверждён ЭБУ (контроллер снимет удержание автоматически по таймауту).'
        );
      }
    }
  } catch {
    // ignore release errors
  } finally {
    if (!host.getActiveRegulator()) {
      host.setCancelRegulatorRequested(false);
    }
    await host.finishBusy(prevPolling);
  }
}

export async function testActuatorAction(
  host: ActuatorsHost,
  testType: ActuatorTestId
): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.actuators) {
    host.showToast('Тесты исполнительных механизмов не поддерживаются активным профилем ЭБУ');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const allowRunning = ALLOWED_ON_RUNNING_ENGINE.has(testType);
  const isIdleBalance = cylinderBalanceMode.value && isInjectorTestId(testType);
  let confirmMsg: string;
  if (testType === 'starter_on') {
    confirmMsg =
      'ВНИМАНИЕ! Тест реле блокировки стартера (ID 0E).\n\nПеред запуском убедитесь, что КПП находится на НЕЙТРАЛИ, стояночный тормоз затянут, двигатель заглушен (0 об/мин), а зажигание включено. Продолжить?';
  } else if (testType === 'adapt_throttle') {
    confirmMsg =
      'ВНИМАНИЕ! Адаптация дроссельной заслонки (Bosch ME17.9.7 / ME17.9.71, ID 50).\n\nВыполнять строго на стоянке (0 км/ч) при ЗАГЛУШЕННОМ двигателе (0 об/мин) и включенном зажигании. Не нажимайте педаль газа во время процедуры. Запустить адаптацию?';
  } else if (testType === 'diff_lock_on') {
    confirmMsg =
      'ВНИМАНИЕ! Тест привода блокировки дифференциала заднего моста УАЗ (ID 60).\n\nВыполнять строго на стоянке (0 км/ч) при ЗАГЛУШЕННОМ двигателе (0 об/мин) и включенном зажигании. Убедитесь, что автомобиль на ровной площадке и стояночный тормоз затянут. Запустить тест?';
  } else if (testType === 'gas_switch_gas' || testType === 'gas_switch_petrol') {
    confirmMsg = `ВНИМАНИЕ! Запрос переключения вида топлива ГБО (${testType === 'gas_switch_gas' ? 'ГАЗ' : 'БЕНЗИН'}, ID 83).\n\nВыполнять строго на стоянке (0 км/ч) при заглушенном двигателе (0 об/мин) и включенном зажигании. Продолжить?`;
  } else if (testType.startsWith('gas_')) {
    confirmMsg =
      'ВНИМАНИЕ! Тест газового исполнительного механизма ГБО (Микас 12 CNG/LPG).\n\nУбедитесь в отсутствии утечек газа и хорошей вентиляции. Выполнять строго на стоянке (0 км/ч) при заглушенном двигателе (0 об/мин). Запустить тест?';
  } else if (isIdleBalance) {
    confirmMsg =
      'Эксперт-режим «Баланс цилиндров на ХХ»: кратковременно отключить выбранную форсунку на 3 сек для замера падения оборотов ΔRPM?\n\nАвтомобиль должен стоять (0 км/ч), педаль газа отпущена (ХХ), обороты 500–1500 об/мин.';
  } else if (allowRunning) {
    confirmMsg =
      'Внимание! Тест механизма разрешено выполнять на стоянке автомобиля (скорость 0 км/ч). Запустить проверку?';
  } else {
    confirmMsg =
      'Внимание! Тест этого механизма разрешено выполнять только на стоянке при заглушенном двигателе (0 об/мин) и включенном зажигании. Запустить тест?';
  }

  const confirmed = await host.showConfirm(confirmMsg, {
    title:
      testType === 'starter_on'
        ? 'Тест реле стартера'
        : testType === 'adapt_throttle'
          ? 'Адаптация дросселя (ID 50)'
          : testType === 'diff_lock_on'
            ? 'Блокировка дифференциала (ID 60)'
            : isIdleBalance
              ? 'Баланс цилиндров на ХХ (3 с)'
              : 'Тест механизма',
    confirmText: testType === 'adapt_throttle' ? 'Запустить адаптацию' : 'Запустить',
    danger:
      testType === 'starter_on' ||
      testType === 'adapt_throttle' ||
      testType === 'diff_lock_on' ||
      testType.startsWith('gas_') ||
      isIdleBalance
  });
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', `ACTION testActuator(${testType}, idleBalance=${isIdleBalance ? 1 : 0})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (host.isOperationAborted(startTab)) return;

    if (!freshData) {
      pendingAlert =
        'Не удалось считать текущее состояние двигателя (ЭБУ не ответил на запрос телеметрии). Проверьте, включено ли зажигание.';
      return;
    }
    if (isIdleBalance) {
      const safetyCheck = evaluateCylinderBalanceSafety(freshData);
      if (!safetyCheck.allowed) {
        pendingAlert =
          safetyCheck.reason || 'Условия безопасности для баланса цилиндров на ХХ не соблюдены.';
        return;
      }
    } else {
      if (!Number.isFinite(freshData.speed) || freshData.speed !== 0) {
        pendingAlert =
          'Внимание! Любые тесты исполнительных механизмов разрешены только на СТОЯНКЕ автомобиля (скорость 0 км/ч)!';
        return;
      }
      if (!allowRunning && (!Number.isFinite(freshData.rpm) || freshData.rpm > 0)) {
        pendingAlert =
          'Внимание! Тесты форсунок, катушек зажигания, бензонасоса, кондиционера и стартера разрешены только при ЗАГЛУШЕННОМ двигателе (0 об/мин) и включенном зажигании!\n\nНа заведённом моторе разрешены тесты Вентиляторов 1/2 и Лампы Check Engine.';
        return;
      }
    }

    await host.delay(150);
    if (host.isOperationAborted(startTab)) return;

    runningActuatorTest.value = testType;
    const baselineRpm = Math.round(freshData.rpm);
    let minRpm = baselineRpm;
    let sawLiveSample = false;
    let liveAbortReason: string | null = null;

    try {
      host.setConnectionStatus(
        isIdleBalance
          ? 'Баланс цилиндров: отключение форсунки (3 сек)...'
          : 'Выполняется тест исполнительного механизма...',
        'info'
      );
      const proto = resolveActuatorProto(host, 'runActuatorTest');
      if (!proto?.runActuatorTest) {
        throw new Error('Протокол не поддерживает тесты ИМ');
      }

      if (isIdleBalance) {
        await proto.runActuatorTest(testType, {
          allowIdleCylinderBalance: true,
          durationMs: CYLINDER_BALANCE_HOLD_MS,
          onSample: (sample) => {
            sawLiveSample = true;
            if (typeof sample.rpm === 'number' && Number.isFinite(sample.rpm)) {
              minRpm = Math.min(minRpm, Math.round(sample.rpm));
            }
            const abortMsg = evaluateCylinderBalanceLiveAbort(sample);
            if (abortMsg) {
              liveAbortReason = abortMsg;
              proto._abortActuatorTest = true;
              return false;
            }
            if (host.isOperationAborted(startTab)) {
              liveAbortReason = 'Тест баланса прерван пользователем.';
              proto._abortActuatorTest = true;
              return false;
            }
            return true;
          }
        });

        const deltaRpm = sawLiveSample ? minRpm - baselineRpm : 0;
        cylinderBalanceResults.value = {
          ...cylinderBalanceResults.value,
          [testType]: {
            cylinder: testType,
            baselineRpm,
            minRpm,
            deltaRpm,
            abortedReason: liveAbortReason || undefined,
            timestamp: Date.now()
          }
        };

        if (liveAbortReason) {
          pendingAlert = liveAbortReason;
        } else if (sawLiveSample) {
          host.showToast(
            `Баланс (${testType.replace('_test', '').toUpperCase()}): ΔRPM ${formatDeltaRpm(deltaRpm)} (ХХ ${baselineRpm} → ${minRpm})`
          );
        }
      } else {
        await proto.runActuatorTest(testType);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pendingAlert = `Ошибка выполнения теста: ${message}`;
    } finally {
      runningActuatorTest.value = null;
      host.restoreConnectedStatusIfReady();
    }
  } finally {
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('actuator_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Тест механизма' });
    }
  }
}

export async function resetControllerAction(host: ActuatorsHost): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.resetWithInit) {
    host.showToast('Сброс контроллера не поддерживается активным профилем ЭБУ');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'Выполнить перезапуск контроллера ЭБУ (UDS 11 01) без сброса таблиц самообучения? Двигатель должен быть заглушен (0 об/мин), скорость 0 км/ч, зажигание включено.',
    {
      title: 'Сброс контроллера (11 01)',
      confirmText: 'Перезапустить ЭБУ',
      danger: true
    }
  );
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', 'ACTION resetController()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let sessionEnded = false;
  let pendingAlert: string | null = null;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (host.isOperationAborted(startTab)) return;

    if (!freshData || !Number.isFinite(freshData.speed) || !Number.isFinite(freshData.rpm)) {
      pendingAlert =
        'Не удалось проверить состояние двигателя (нет ответа от ЭБУ). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed !== 0) {
      pendingAlert =
        'Внимание! Сброс контроллера разрешён строго на СТОЯНКЕ (0 км/ч) при ЗАГЛУШЕННОМ двигателе (0 об/мин)!';
      return;
    }
    if (host.isOperationAborted(startTab)) return;

    host.setResettingEcu(true);
    const proto = resolveActuatorProto(host, 'resetController');
    const runner = proto?.resetController?.bind(proto) ?? proto?.resetWithInit?.bind(proto);
    if (!runner) {
      throw new Error('Протокол не поддерживает сброс контроллера');
    }
    const resetStatus = await runner();
    if (resetStatus === 'ok') {
      sessionEnded = true;
      pendingAlert =
        'Сброс контроллера подтверждён ЭБУ (51 01)! Выключите зажигание на 10 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда сброса контроллера (11 01) отправлена, ЭБУ перезагрузился без ответного кадра. Выключите зажигание на 10 секунд и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else {
      host.saveRawLogSnapshot('ecu_reset_failed', { minIntervalMs: 10000 });
      pendingAlert =
        'ЭБУ отклонил команду сброса контроллера или произошла ошибка обмена (подробности во вкладке «Терминал»).';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса контроллера: ${message}`;
  } finally {
    host.setResettingEcu(false);
    if (sessionEnded) {
      host.clearPendingReleases();
      host.endBusyAfterDisconnect();
    } else {
      await host.finishBusy(prevPolling);
    }
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: 'Сброс контроллера' });
    }
  }
}

export async function resetWithInitAction(host: ActuatorsHost): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.resetWithInit) {
    host.showToast('Сброс с инициализацией не поддерживается активным профилем ЭБУ');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'Внимание! Будут сброшены таблицы самообучения топлива и угла зажигания ЭБУ к заводским значениям. Двигатель должен быть заглушен, зажигание включено. Продолжить?',
    {
      title: 'Сброс с инициализацией',
      confirmText: 'Сбросить ЭБУ',
      danger: true
    }
  );
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', 'ACTION resetWithInit()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let sessionEnded = false;
  let pendingAlert: string | null = null;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (host.isOperationAborted(startTab)) return;

    if (!freshData || !Number.isFinite(freshData.speed) || !Number.isFinite(freshData.rpm)) {
      pendingAlert =
        'Не удалось проверить состояние двигателя (нет ответа от ЭБУ). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed !== 0) {
      pendingAlert =
        'Внимание! Сброс ЭБУ с инициализацией разрешен только на СТОЯНКЕ (скорость 0 км/ч) при ЗАГЛУШЕННОМ двигателе (обороты 0) и включенном зажигании!\n\nПерезапуск контроллера при заведённом двигателе или во время движения строго запрещен.';
      return;
    }
    if (host.isOperationAborted(startTab)) return;

    host.setResettingEcu(true);
    const proto = resolveActuatorProto(host, 'resetWithInit');
    if (!proto?.resetWithInit) {
      throw new Error('Протокол не поддерживает сброс с инициализацией');
    }
    const resetStatus = await proto.resetWithInit();
    if (resetStatus === 'ok') {
      sessionEnded = true;
      pendingAlert =
        'Сброс с инициализацией подтверждён ЭБУ! Выключите зажигание на 10 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда сброса с инициализацией отправлена, но ЭБУ перезагрузился без ответного кадра (или не ответил). Выключите зажигание на 10 секунд, затем включите, подключитесь заново и проверьте счётчик времени после сброса.';
      await host.disconnectAfterEcuReset();
    } else {
      host.saveRawLogSnapshot('ecu_reset_failed', { minIntervalMs: 10000 });
      pendingAlert =
        'ЭБУ отклонил команду сброса или произошла ошибка обмена (подробности во вкладке «Терминал»).';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса: ${message}`;
  } finally {
    host.setResettingEcu(false);
    if (sessionEnded) {
      host.clearPendingReleases();
      host.endBusyAfterDisconnect();
    } else {
      await host.finishBusy(prevPolling);
    }
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: 'Сброс с инициализацией' });
    }
  }
}

export async function resetConfigurationAction(host: ActuatorsHost): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.resetWithInit) {
    host.showToast('Сброс конфигурации ЭБУ не поддерживается активным профилем');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'ВНИМАНИЕ! Сброс конфигурации ЭБУ M86 (UDS 11 C1) сбрасывает сохранённую конфигурацию комплектации (кондиционер, круиз-контроль, АБС/ESC, датчики) к заводскому автоопределению при следующем включении зажигания.\n\nВыполнять строго при 0 км/ч, заглушенном двигателе (0 об/мин) и включенном зажигании. Продолжить?',
    {
      title: 'Сброс конфигурации ЭБУ (11 C1)',
      confirmText: 'Сбросить конфигурацию',
      danger: true
    }
  );
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', 'ACTION resetConfiguration()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let sessionEnded = false;
  let pendingAlert: string | null = null;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (host.isOperationAborted(startTab)) return;

    if (!freshData || !Number.isFinite(freshData.speed) || !Number.isFinite(freshData.rpm)) {
      pendingAlert =
        'Не удалось проверить состояние двигателя (нет ответа от ЭБУ). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed !== 0) {
      pendingAlert =
        'Внимание! Сброс конфигурации ЭБУ разрешён строго на СТОЯНКЕ (0 км/ч) при ЗАГЛУШЕННОМ двигателе (0 об/мин)!';
      return;
    }
    if (host.isOperationAborted(startTab)) return;

    host.setResettingEcu(true);
    const proto = resolveActuatorProto(host, 'resetConfiguration');
    if (!proto?.resetConfiguration) {
      throw new Error('Протокол не поддерживает сброс конфигурации ЭБУ (11 C1)');
    }
    const resetStatus = await proto.resetConfiguration();
    if (resetStatus === 'ok') {
      sessionEnded = true;
      pendingAlert =
        'Сброс конфигурации ЭБУ подтверждён (51 C1)! Выключите зажигание на 15 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда сброса конфигурации (11 C1) отправлена, ЭБУ перезагрузился без ответного кадра. Выключите зажигание на 15 секунд и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else {
      host.saveRawLogSnapshot('ecu_reset_conf_failed', { minIntervalMs: 10000 });
      pendingAlert =
        'ЭБУ отклонил команду сброса конфигурации (11 C1) или произошла ошибка обмена (подробности во вкладке «Терминал»).';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса конфигурации: ${message}`;
  } finally {
    host.setResettingEcu(false);
    if (sessionEnded) {
      host.clearPendingReleases();
      host.endBusyAfterDisconnect();
    } else {
      await host.finishBusy(prevPolling);
    }
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: 'Сброс конфигурации ЭБУ' });
    }
  }
}

export function adjustRcoAction(delta: number): number {
  const next = Math.max(
    RCO_MIN,
    Math.min(RCO_MAX, Math.round((rcoValue.value + delta) * 1000) / 1000)
  );
  rcoValue.value = next;
  return next;
}

export function setRcoValueAction(value: number): number {
  const check = validateRcoRange(value);
  if (!check.valid) {
    throw new Error(check.error || 'Значение RCO вне диапазона');
  }
  const rounded = Math.round(value * 1000) / 1000;
  rcoValue.value = rounded;
  return rounded;
}

export async function applyRcoTemporaryAction(host: ActuatorsHost): Promise<boolean> {
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (!RCO_COMPATIBLE_FAMILIES.has(fam)) {
    host.showToast('Регулировка RCO доступна только на Январь 5.1 / 7.2 / VS5.1 / M1.5.4');
    return false;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return false;
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) {
    host.showToast('ЭБУ занят другой операцией, подождите');
    return false;
  }
  const val = rcoValue.value;
  const check = validateRcoRange(val);
  if (!check.valid) {
    host.showAlert(check.error || 'Недопустимое значение RCO', { title: 'Коррекция СО (RCO)' });
    return false;
  }

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', `ACTION applyRcoTemporary(val=${val.toFixed(3)})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  let ok = false;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return false;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (!freshData || !Number.isFinite(freshData.speed)) {
      pendingAlert = 'Не удалось проверить скорость автомобиля перед регулировкой RCO.';
      return false;
    }
    if (freshData.speed !== 0) {
      pendingAlert = 'Регулировка RCO разрешена только на стоянке (0 км/ч).';
      return false;
    }

    const proto = resolveActuatorProto(host, 'setRcoTemporary');
    if (!proto?.setRcoTemporary) {
      throw new Error('Протокол не поддерживает регулировку RCO');
    }
    const applied = await proto.setRcoTemporary(val);
    rcoValue.value = applied;
    rcoActive.value = true;
    ok = true;
    host.showToast(`RCO временно установлен: ${formatRcoValue(applied)}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка регулировки RCO: ${message}`;
  } finally {
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('rco_apply_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Коррекция СО (RCO)' });
    }
  }
  return ok;
}

export async function releaseRcoAction(host: ActuatorsHost): Promise<void> {
  rcoActive.value = false;
  const elm = host.getElm();
  if (!elm?.isConnected || !host.isEcuChannelReady() || host.isActuatorBusy()) return;

  host.beginBusyOperation(false);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    const proto = resolveActuatorProto(host, 'releaseRcoControl');
    await proto?.releaseRcoControl?.();
  } catch {
    // ignore release errors
  } finally {
    await host.finishBusy(prevPolling);
  }
}

/**
 * Запись коэффициента коррекции СО (RCO) в энергонезависимую память ЭБУ (`30 61 08 <s8>`)
 * с валидацией диапазона −0.5..+0.5, проверкой совместимого семейства, явным подтверждением
 * пользователя и проверкой скорости 0 км/ч.
 */
export async function saveRcoToEcuAction(host: ActuatorsHost): Promise<boolean> {
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (!RCO_COMPATIBLE_FAMILIES.has(fam)) {
    host.showToast('Запись RCO доступна только на совместимых ЭБУ R83 / Евро-2 (Январь 5.1 / 7.2)');
    return false;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return false;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return false;
  }
  if (host.isActuatorBusy() || rcoSaving.value) {
    host.showToast('Выполняется другая операция, подождите');
    return false;
  }

  const val = rcoValue.value;
  const check = validateRcoRange(val);
  if (!check.valid) {
    host.showAlert(check.error || 'Значение RCO вне допустимого диапазона −0.5..+0.5', {
      title: 'Сохранить RCO в ЭБУ'
    });
    return false;
  }

  const confirmed = await host.showConfirm(
    `ВНИМАНИЕ! Коэффициент коррекции СО (RCO = ${formatRcoValue(val)}) будет ПОСТОЯННО записан в энергонезависимую память (EEPROM) ЭБУ командой 30 61 08.\n\nВыполнять строго на стоянке (0 км/ч). Убедитесь в правильности выбранного значения. Сохранить в ЭБУ?`,
    {
      title: 'Сохранить RCO в ЭБУ',
      confirmText: 'Сохранить в ЭБУ',
      danger: true
    }
  );
  if (!confirmed) return false;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return false;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  rcoSaving.value = true;
  host.logSys('sys', `ACTION saveRcoToEcu(val=${val.toFixed(3)})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  let savedOk = false;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return false;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (!freshData || !Number.isFinite(freshData.speed)) {
      pendingAlert = 'Не удалось проверить скорость автомобиля перед сохранением RCO в ЭБУ.';
      return false;
    }
    if (freshData.speed !== 0) {
      pendingAlert =
        'Запись RCO в ЭБУ разрешена строго на стоянке (0 км/ч). При движении запись заблокирована.';
      return false;
    }

    const proto = resolveActuatorProto(host, 'saveRcoToEcu');
    if (!proto?.saveRcoToEcu) {
      throw new Error('Активный протокол не поддерживает сохранение RCO в ЭБУ');
    }
    const saved = await proto.saveRcoToEcu(val, { skipSafetyRead: true });
    rcoValue.value = saved;
    rcoActive.value = false;
    savedOk = true;
    host.showToast(`RCO (${formatRcoValue(saved)}) успешно сохранён в память ЭБУ`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сохранения RCO в ЭБУ: ${message}`;
  } finally {
    rcoSaving.value = false;
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('rco_save_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Сохранить RCO в ЭБУ' });
    }
  }
  return savedOk;
}

export function toggleMikasV8ModeAction(host: ActuatorsHost, enabled: boolean): boolean {
  const next = Boolean(enabled);
  mikasV8Enabled.value = next;
  const proto = host.getActiveProtocol();
  proto?.setCylinderCount?.(next ? 8 : 4);
  host.logSys('sys', `MIKAS_V8_MODE=${next ? 8 : 4}`);
  return next;
}

export function adjustMikasCalibrationAction(
  familyId: string,
  key: MikasCalibrationKey,
  delta: number
): number | null {
  const spec = getMikasCalibrationSpec(familyId, key);
  if (!spec) return null;
  const current = mikasCalibrationValues.value[key] ?? spec.defaultValue;
  const clamped = Math.max(spec.min, Math.min(spec.max, current + delta));
  const next =
    spec.step < 1 || spec.scale > 1 ? Math.round(clamped * 10) / 10 : Math.round(clamped);
  mikasCalibrationValues.value = {
    ...mikasCalibrationValues.value,
    [key]: next
  };
  return next;
}

export async function readMikasCalibrationAction(
  host: ActuatorsHost,
  key: MikasCalibrationKey
): Promise<number | null> {
  const elm = host.getElm();
  if (!elm?.isConnected || !host.isEcuChannelReady() || host.isActuatorBusy()) {
    host.showToast('ЭБУ не готов к чтению калибровки');
    return null;
  }
  const proto = resolveActuatorProto(host, 'readMikasCalibration');
  if (!proto?.readMikasCalibration) {
    host.showToast('Чтение калибровок Микас не поддерживается активным протоколом');
    return null;
  }

  host.beginBusyOperation(true);
  mikasCalibrationBusy.value = key;
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    const val = await proto.readMikasCalibration(key);
    if (val !== null) {
      mikasCalibrationValues.value = {
        ...mikasCalibrationValues.value,
        [key]: val
      };
      host.showToast(`Значение калибровки считано: ${val}`);
    } else {
      host.showToast('ЭБУ не вернул текущее значение калибровки');
    }
    return val;
  } catch (err) {
    host.showAlert(
      `Ошибка чтения калибровки: ${err instanceof Error ? err.message : String(err)}`,
      {
        title: 'Калибровки Микас'
      }
    );
    return null;
  } finally {
    mikasCalibrationBusy.value = null;
    await host.finishBusy(prevPolling);
  }
}

export async function writeMikasCalibrationAction(
  host: ActuatorsHost,
  familyId: string,
  key: MikasCalibrationKey
): Promise<boolean> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return false;
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || mikasCalibrationBusy.value) {
    host.showToast('Выполняется другая операция, подождите');
    return false;
  }

  const spec = getMikasCalibrationSpec(familyId, key);
  if (!spec) {
    host.showToast('Выбранная калибровка не поддерживается данным ЭБУ Микас');
    return false;
  }
  const val = mikasCalibrationValues.value[key] ?? spec.defaultValue;
  const check = validateMikasCalibrationValue(familyId, key, val);
  if (!check.valid) {
    host.showAlert(check.error || 'Значение калибровки вне допустимого диапазона', {
      title: spec.title
    });
    return false;
  }

  const formatted = formatMikasCalibrationValue(spec, val);
  const confirmMsg = spec.isPersistent
    ? `ВНИМАНИЕ! Значение «${spec.title}» = ${formatted} будет ЗАПИСАНО в память ЭБУ (ID ${spec.idHex}, KWP 30 ${spec.idHex} ${spec.subFunction}).\n\nВыполнять строго на стоянке (0 км/ч). Проверьте корректность диапазона (${spec.min}..${spec.max} ${spec.unit}). Сохранить в ЭБУ?`
    : `Применить временную уставку «${spec.title}» = ${formatted} (ID ${spec.idHex}, KWP 30 ${spec.idHex} ${spec.subFunction})?\n\nВыполнять строго на стоянке (0 км/ч).`;

  const confirmed = await host.showConfirm(confirmMsg, {
    title: spec.title,
    confirmText: spec.isPersistent ? 'Сохранить в ЭБУ' : 'Применить',
    danger: spec.isPersistent
  });
  if (!confirmed) return false;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return false;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  mikasCalibrationBusy.value = key;
  host.logSys('sys', `ACTION writeMikasCalibration(${key}, val=${val})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  let ok = false;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return false;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (!freshData || !Number.isFinite(freshData.speed)) {
      pendingAlert = 'Не удалось проверить скорость автомобиля перед записью калибровки.';
      return false;
    }
    if (freshData.speed !== 0) {
      pendingAlert =
        'Запись калибровок ЭБУ Микас разрешена строго на стоянке (0 км/ч). В движении запись заблокирована.';
      return false;
    }

    const proto = resolveActuatorProto(host, 'writeMikasCalibration');
    if (!proto?.writeMikasCalibration) {
      throw new Error('Активный протокол не поддерживает запись калибровок Микас');
    }
    const saved = await proto.writeMikasCalibration(key, val, { skipSafetyCheck: true });
    mikasCalibrationValues.value = {
      ...mikasCalibrationValues.value,
      [key]: saved
    };
    ok = true;
    host.showToast(
      `${spec.title}: ${formatMikasCalibrationValue(spec, saved)} ${spec.isPersistent ? 'сохранено в ЭБУ' : 'применено'}`
    );
  } catch (err) {
    pendingAlert = `Ошибка записи калибровки: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    mikasCalibrationBusy.value = null;
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('mikas_calibration_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: spec.title });
    }
  }
  return ok;
}

export async function releaseMikasCalibrationAction(
  host: ActuatorsHost,
  key: MikasCalibrationKey
): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected || !host.isEcuChannelReady() || host.isActuatorBusy()) return;
  const proto = resolveActuatorProto(host, 'releaseMikasCalibration');
  if (!proto?.releaseMikasCalibration) return;

  host.beginBusyOperation(false);
  mikasCalibrationBusy.value = key;
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    await proto.releaseMikasCalibration(key);
    host.showToast('Управление возвращено ЭБУ');
  } catch {
    // ignore release errors
  } finally {
    mikasCalibrationBusy.value = null;
    await host.finishBusy(prevPolling);
  }
}

export function resetMikasThrottleWizardAction(): void {
  mikasThrottleWizard.value = { ...INITIAL_THROTTLE_WIZARD };
}

export async function checkMikasThrottlePreconditionsAction(
  host: ActuatorsHost
): Promise<MikasThrottleWizardSnapshot | null> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return null;
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || mikasServiceBusy.value) {
    host.showToast('Выполняется другая операция, подождите');
    return null;
  }
  const proto = resolveActuatorProto(host, 'checkThrottleCalibrationPreconditions');
  if (!proto?.checkThrottleCalibrationPreconditions) {
    host.showToast('Мастер калибровки дросселя не поддерживается активным протоколом');
    return null;
  }

  host.beginBusyOperation(true);
  mikasServiceBusy.value = true;
  mikasThrottleWizard.value = {
    phase: 'checking_preconditions',
    stepIndex: 0,
    message: 'Проверка зажигания, нулевых оборотов, скорости и АКБ...'
  };
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    await releasePreviousActiveRegulator(host);
    const snap = await proto.checkThrottleCalibrationPreconditions({ readFresh: true });
    mikasThrottleWizard.value = snap;
    return snap;
  } catch (err) {
    const errSnap: MikasThrottleWizardSnapshot = {
      phase: 'error',
      stepIndex: 0,
      message: err instanceof Error ? err.message : String(err)
    };
    mikasThrottleWizard.value = errSnap;
    return errSnap;
  } finally {
    mikasServiceBusy.value = false;
    await host.finishBusy(prevPolling);
  }
}

export async function runMikasThrottleStep1Action(
  host: ActuatorsHost
): Promise<MikasThrottleWizardSnapshot | null> {
  const elm = host.getElm();
  if (
    !elm?.isConnected ||
    !host.isEcuChannelReady() ||
    host.isActuatorBusy() ||
    mikasServiceBusy.value
  ) {
    host.showToast('ЭБУ занят или не подключен');
    return null;
  }
  const proto = resolveActuatorProto(host, 'startThrottleCalibrationStep1');
  if (!proto?.startThrottleCalibrationStep1) return null;

  const confirmed = await host.showConfirm(
    'Запустить шаг 1 калибровки электронного дросселя?\n\nУбедитесь: автомобиль неподвижен (0 км/ч), зажигание ВКЛ, двигатель ЗАГЛУШЁН (0 об/мин), педаль газа полностью отпущена.',
    {
      title: 'Калибровка дросселя — Шаг 1',
      confirmText: 'Запустить шаг 1',
      danger: true
    }
  );
  if (!confirmed) return null;

  host.beginBusyOperation(true);
  mikasServiceBusy.value = true;
  mikasThrottleWizard.value = {
    ...mikasThrottleWizard.value,
    phase: 'running_step1',
    stepIndex: 1,
    message: 'Отправка команды шага 1 калибровки дросселя...'
  };
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    const snap = await proto.startThrottleCalibrationStep1();
    mikasThrottleWizard.value = snap;
    return snap;
  } catch (err) {
    const errSnap: MikasThrottleWizardSnapshot = {
      phase: 'error',
      stepIndex: 1,
      message: err instanceof Error ? err.message : String(err)
    };
    mikasThrottleWizard.value = errSnap;
    return errSnap;
  } finally {
    mikasServiceBusy.value = false;
    await host.finishBusy(prevPolling);
  }
}

export async function runMikasThrottleStep2Action(
  host: ActuatorsHost
): Promise<MikasThrottleWizardSnapshot | null> {
  const elm = host.getElm();
  if (
    !elm?.isConnected ||
    !host.isEcuChannelReady() ||
    host.isActuatorBusy() ||
    mikasServiceBusy.value
  ) {
    host.showToast('ЭБУ занят или не подключен');
    return null;
  }
  const proto = resolveActuatorProto(host, 'finishThrottleCalibrationStep2');
  if (!proto?.finishThrottleCalibrationStep2) return null;

  host.beginBusyOperation(true);
  mikasServiceBusy.value = true;
  mikasThrottleWizard.value = {
    ...mikasThrottleWizard.value,
    phase: 'running_step2',
    stepIndex: 2,
    message: 'Завершение калибровки дросселя и чтение статуса...'
  };
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    const snap = await proto.finishThrottleCalibrationStep2();
    mikasThrottleWizard.value = snap;
    if (snap.phase === 'completed') {
      host.showToast('Калибровка дросселя завершена успешно');
    }
    return snap;
  } catch (err) {
    const errSnap: MikasThrottleWizardSnapshot = {
      phase: 'error',
      stepIndex: 2,
      message: err instanceof Error ? err.message : String(err)
    };
    mikasThrottleWizard.value = errSnap;
    return errSnap;
  } finally {
    mikasServiceBusy.value = false;
    await host.finishBusy(prevPolling);
  }
}

export async function runMikasServiceProcedureAction(
  host: ActuatorsHost,
  proc: MikasServiceProcedureDef
): Promise<MikasServiceRunResult | null> {
  if (proc.id === 'throttle_calibration') return null;
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к ЭБУ');
    return null;
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || mikasServiceBusy.value) {
    host.showToast('Выполняется другая операция, подождите');
    return null;
  }
  const proto = resolveActuatorProto(host, 'runMikasServiceProcedure');
  if (!proto?.runMikasServiceProcedure) {
    host.showToast('Сервисные процедуры Микас не поддерживаются активным протоколом');
    return null;
  }

  const confirmed = await host.showConfirm(proc.confirmText, {
    title: proc.title,
    confirmText: 'Выполнить',
    danger: proc.danger
  });
  if (!confirmed) return null;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return null;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  mikasServiceBusy.value = true;
  host.logSys('sys', `ACTION runMikasServiceProcedure(${proc.id}, cmd=${proc.commandHex})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let sessionEnded = false;
  let pendingAlert: string | null = null;
  let result: MikasServiceRunResult | null = null;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return null;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (host.isOperationAborted(startTab)) return null;
    if (!freshData || !Number.isFinite(freshData.speed)) {
      pendingAlert = 'Не удалось проверить состояние двигателя (нет ответа телеметрии ЭБУ).';
      return null;
    }
    if (freshData.speed !== 0) {
      pendingAlert = `Сервисная процедура «${proc.title}» заблокирована в движении (${freshData.speed} км/ч).`;
      return null;
    }
    if (proc.requiresEngineOff && (!Number.isFinite(freshData.rpm) || freshData.rpm > 0)) {
      pendingAlert = `Процедура «${proc.title}» разрешена только при заглушенном двигателе (0 об/мин).`;
      return null;
    }

    if (proc.expectedPositiveSidHex === '51') {
      host.setResettingEcu(true);
    }
    result = await proto.runMikasServiceProcedure(proc.id);
    mikasServiceLastResult.value = result;
    if (result.ok && result.requiresIgnitionCycle) {
      sessionEnded = true;
      pendingAlert = result.message;
      await host.disconnectAfterEcuReset();
    } else if (result.ok) {
      host.showToast(result.message);
    } else {
      pendingAlert = result.message;
    }
  } catch (err) {
    pendingAlert = `Ошибка процедуры «${proc.title}»: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    host.setResettingEcu(false);
    mikasServiceBusy.value = false;
    if (sessionEnded) {
      host.clearPendingReleases();
      host.endBusyAfterDisconnect();
    } else {
      await host.finishBusy(prevPolling);
    }
    if (pendingAlert) {
      host.saveRawLogSnapshot('mikas_service_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: proc.title });
    }
  }
  return result;
}

export function resetActuatorsFeatureState(): void {
  batch(() => {
    regulatorValues.value = { ...DEFAULT_REGULATOR_VALUES };
    activeRegulatorKey.value = null;
    rcoValue.value = 0;
    rcoActive.value = false;
    rcoSaving.value = false;
    runningActuatorTest.value = null;
    cylinderBalanceMode.value = false;
    cylinderBalanceResults.value = {};
    mikasV8Enabled.value = false;
    mikasCalibrationValues.value = { ...DEFAULT_MIKAS_CALIBRATION_VALUES };
    mikasCalibrationBusy.value = null;
    mikasThrottleWizard.value = { ...INITIAL_THROTTLE_WIZARD };
    mikasServiceBusy.value = false;
    mikasServiceLastResult.value = null;
  });
}

export const actuatorsStore = {
  regulatorValues,
  activeRegulatorKey,
  rcoValue,
  rcoActive,
  rcoSaving,
  runningActuatorTest,
  cylinderBalanceMode,
  cylinderBalanceResults,
  mikasV8Enabled,
  mikasCalibrationValues,
  mikasCalibrationBusy,
  mikasThrottleWizard,
  mikasServiceBusy,
  mikasServiceLastResult,
  supportsRegulators,
  supportsActuators,
  supportsResetWithInit,
  supportsAnyActuatorFeature,
  syncActiveRegulatorKey,
  toggleCylinderBalanceModeAction,
  clearCylinderBalanceResultsAction,
  adjustRegulatorAction,
  applyRegulatorAction,
  releaseRegulatorAction,
  adjustRcoAction,
  setRcoValueAction,
  applyRcoTemporaryAction,
  releaseRcoAction,
  saveRcoToEcuAction,
  toggleMikasV8ModeAction,
  adjustMikasCalibrationAction,
  readMikasCalibrationAction,
  writeMikasCalibrationAction,
  releaseMikasCalibrationAction,
  resetMikasThrottleWizardAction,
  checkMikasThrottlePreconditionsAction,
  runMikasThrottleStep1Action,
  runMikasThrottleStep2Action,
  runMikasServiceProcedureAction,
  testActuatorAction,
  resetControllerAction,
  resetWithInitAction,
  resetConfigurationAction,
  resetActuatorsFeatureState
};
