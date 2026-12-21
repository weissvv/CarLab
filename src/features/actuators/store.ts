/**
 * Реактивный стор и бизнес-логика вкладки «Тесты механизмов и управление М73»:
 * регуляторы ХХ/РХХ/КПА, 14 тестов ИМ и сброс с инициализацией (11 01).
 */

import { batch, computed, signal } from '@preact/signals';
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
  type InjectorActuatorTestId,
  isInjectorTestId,
  REGULATOR_DEF_MAP,
  type RegulatorKey
} from './catalog';

export interface RegulatorValues {
  idleRpm: number;
  rxx: number;
  purge: number;
  throttleOpen: number;
  coCorrection: number;
}

export interface ActiveRegulatorState {
  key: RegulatorKey;
  idHex: '41' | '42' | '43' | '55' | '61';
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
  saveCalibrationToEeprom?(
    idHex: string,
    rawByte: number,
    options?: { skipSafetyRead?: boolean }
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
  coCorrection: 0
});

function resolveActuatorProto(
  host: ActuatorsHost,
  methodName:
    | 'setActuatorSetpoint'
    | 'saveCalibrationToEeprom'
    | 'releaseActuatorControl'
    | 'runActuatorTest'
    | 'resetWithInit'
    | 'resetController'
    | 'resetConfiguration'
): ActuatorsProtocolLike | null | undefined {
  const active = host.getActiveProtocol();
  if (active && typeof active[methodName] === 'function') {
    return active;
  }
  return host.getM73Protocol();
}

export const regulatorValues = signal<RegulatorValues>({ ...DEFAULT_REGULATOR_VALUES });
export const activeRegulatorKey = signal<RegulatorKey | null>(null);
export const runningActuatorTest = signal<ActuatorTestId | null>(null);
export const cylinderBalanceMode = signal<boolean>(false);
export const cylinderBalanceResults = signal<
  Partial<Record<InjectorActuatorTestId, CylinderBalanceResult>>
>({});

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
    activeReg.rawByte = cfg.toRaw(nextVal);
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

  const isCoWrite = cfg.idHex === '61';
  const confirmed = await host.showConfirm(
    isCoWrite
      ? `Внимание! Команда 30 61 08 запишет коэффициент коррекции CO (${regulatorValues.value[key].toFixed(2)}) в память ЭБУ (R83 / Январь 7.2). Изменение состава смеси влияет на токсичность, расход топлива и стабильность ХХ. Выполнять строго на стоянке. Записать значение?`
      : 'Внимание! Ручное управление уставками разрешено выполнять только на стоянке автомобиля. Применить выбранное значение?',
    {
      title: isCoWrite ? 'Запись коррекции CO (30 61 08)' : 'Управление уставкой',
      confirmText: isCoWrite ? 'Записать CO' : 'Установить',
      danger: isCoWrite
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
    if (!freshData) {
      if (host.isOperationAborted(startTab)) {
        activeRegulatorKey.value = null;
        return;
      }
      pendingAlert =
        'Не удалось проверить текущую скорость автомобиля (ЭБУ не ответил на запрос телеметрии). Проверьте зажигание.';
      return;
    }
    if (freshData.speed > 0) {
      pendingAlert =
        'Внимание! Ручное управление уставками разрешено только на стоянке (скорость 0 км/ч). При движении автомобиля управление блокируется в целях безопасности.';
      return;
    }
    if (cfg.idHex === '55' && freshData.rpm > 0) {
      pendingAlert =
        'Внимание! Ручное открытие электронного дросселя разрешено только при заглушенном двигателе (0 об/мин).';
      return;
    }
    if (host.isOperationAborted(startTab)) {
      activeRegulatorKey.value = null;
      return;
    }

    const activeFamily = host.getActiveEcuFamily?.() || '';
    const isM7489Purge =
      key === 'purge' &&
      (activeFamily.toLowerCase() === 'vaz_m74_8' || activeFamily.toLowerCase() === 'vaz_m74_9');
    const rawByte = isM7489Purge
      ? Math.round((Math.max(0, Math.min(100, regulatorValues.value[key])) * 255) / 100)
      : cfg.toRaw(regulatorValues.value[key]);
    const sent = m73?.setActuatorSetpoint
      ? await m73.setActuatorSetpoint(cfg.idHex, rawByte, {
          keepBusConfig: !isCoWrite,
          isCancelled: () => host.isOperationAborted(startTab)
        })
      : false;

    if (sent === false) {
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
      await m73?.restoreRegulatorBusConfig?.();
    } else if (isCoWrite) {
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
      host.showToast(
        `Коэффициент CO (${regulatorValues.value[key].toFixed(2)}) записан в ЭБУ (30 61 08)`
      );
    } else if (host.isOperationAborted(startTab)) {
      host.addPendingRelease(cfg.idHex);
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
    } else {
      const latestByte = cfg.toRaw(regulatorValues.value[key]);
      host.resetRegHoldFailCount();
      host.setActiveRegulator({ key, idHex: cfg.idHex, rawByte: latestByte });
      activeRegulatorKey.value = key;
      host.syncNativeBgConfig();
    }
  } catch (err) {
    await m73?.restoreRegulatorBusConfig?.();
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка установки параметра: ${message}`;
  } finally {
    if (!host.getActiveRegulator()) {
      await m73?.restoreRegulatorBusConfig?.();
    }
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('regulator_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Управление уставкой' });
    }
  }
}

export async function saveRegulatorToEepromAction(
  host: ActuatorsHost,
  key: RegulatorKey
): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.regulators) {
    host.showToast('Сохранение калибровки не поддерживается активным профилем ЭБУ');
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
  if (!cfg?.supportsEepromSave) return;

  const val = regulatorValues.value[key];
  const confirmed = await host.showConfirm(
    `ВНИМАНИЕ! Команда 30 ${cfg.idHex} 08 постоянно сохранит коэффициент коррекции CO (${val.toFixed(2)}) в энергонезависимую память EEPROM ЭБУ.\n\nВыполнять строго на стоянке (0 км/ч). Сохранить значение в EEPROM?`,
    {
      title: 'Сохранить в EEPROM (30 61 08)',
      confirmText: 'Сохранить в EEPROM',
      danger: true
    }
  );
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', `ACTION saveRegulatorToEeprom(${key}, val=${val})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  try {
    await releasePreviousActiveRegulator(host);
    if (host.isOperationAborted(startTab)) return;

    const freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
    if (!freshData) {
      if (host.isOperationAborted(startTab)) return;
      pendingAlert =
        'Не удалось проверить текущую скорость автомобиля (ЭБУ не ответил). Проверьте зажигание.';
      return;
    }
    if (freshData.speed > 0) {
      pendingAlert =
        'Сохранение калибровки в EEPROM разрешено строго на стоянке (скорость 0 км/ч).';
      return;
    }
    if (host.isOperationAborted(startTab)) return;

    const rawByte = cfg.toRaw(val);
    const protoSave = resolveActuatorProto(host, 'saveCalibrationToEeprom');
    const protoSet = resolveActuatorProto(host, 'setActuatorSetpoint');
    let ok = false;
    if (protoSave?.saveCalibrationToEeprom) {
      ok = Boolean(
        await protoSave.saveCalibrationToEeprom(cfg.idHex, rawByte, { skipSafetyRead: true })
      );
    } else if (protoSet?.setActuatorSetpoint) {
      ok = Boolean(
        await protoSet.setActuatorSetpoint(cfg.idHex, rawByte, {
          keepBusConfig: false,
          isCancelled: () => host.isOperationAborted(startTab)
        })
      );
    } else {
      throw new Error('Протокол не поддерживает сохранение калибровки в EEPROM');
    }

    if (ok) {
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
      host.showToast(`Калибровка CO (${val.toFixed(2)}) сохранена в EEPROM (30 ${cfg.idHex} 08)`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сохранения в EEPROM: ${message}`;
  } finally {
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('eeprom_save_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Сохранение в EEPROM' });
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

  if (host.isActuatorBusy()) {
    if (wasActive) {
      host.addPendingRelease(idHex);
    }
    return;
  }
  if (!host.isEcuChannelReady()) {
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
          : isIdleBalance
            ? 'Баланс цилиндров на ХХ (3 с)'
            : 'Тест механизма',
    confirmText: testType === 'adapt_throttle' ? 'Запустить адаптацию' : 'Запустить',
    danger: testType === 'starter_on' || testType === 'adapt_throttle' || isIdleBalance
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
      if (freshData.speed > 0) {
        pendingAlert =
          'Внимание! Любые тесты исполнительных механизмов разрешены только на СТОЯНКЕ автомобиля (скорость 0 км/ч)!';
        return;
      }
      if (!allowRunning && freshData.rpm > 0) {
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

    if (!freshData) {
      pendingAlert =
        'Не удалось проверить состояние двигателя (нет ответа от ЭБУ). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed > 0) {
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

    if (!freshData) {
      pendingAlert =
        'Не удалось проверить состояние двигателя (нет ответа от ЭБУ). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed > 0) {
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
        'Сброс с инициализацией подтверждён ЭБУ (51 01)! Выключите зажигание на 10 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда сброса (11 01) отправлена, но ЭБУ перезагрузился без ответного кадра (или не ответил). Выключите зажигание на 10 секунд, затем включите, подключитесь заново и проверьте счётчик времени после сброса.';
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

    if (!freshData) {
      pendingAlert =
        'Не удалось проверить состояние двигателя (нет ответа от ЭБУ). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed > 0) {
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

export function resetActuatorsFeatureState(): void {
  batch(() => {
    regulatorValues.value = { ...DEFAULT_REGULATOR_VALUES };
    activeRegulatorKey.value = null;
    runningActuatorTest.value = null;
    cylinderBalanceMode.value = false;
    cylinderBalanceResults.value = {};
  });
}

export const actuatorsStore = {
  regulatorValues,
  activeRegulatorKey,
  runningActuatorTest,
  cylinderBalanceMode,
  cylinderBalanceResults,
  supportsRegulators,
  supportsActuators,
  supportsResetWithInit,
  supportsAnyActuatorFeature,
  syncActiveRegulatorKey,
  toggleCylinderBalanceModeAction,
  clearCylinderBalanceResultsAction,
  adjustRegulatorAction,
  applyRegulatorAction,
  saveRegulatorToEepromAction,
  releaseRegulatorAction,
  testActuatorAction,
  resetControllerAction,
  resetWithInitAction,
  resetConfigurationAction,
  resetActuatorsFeatureState
};
