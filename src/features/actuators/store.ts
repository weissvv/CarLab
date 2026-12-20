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
  REGULATOR_DEF_MAP,
  type RegulatorKey
} from './catalog';

export interface RegulatorValues {
  idleRpm: number;
  rxx: number;
  purge: number;
}

export interface ActiveRegulatorState {
  key: RegulatorKey;
  idHex: '41' | '42' | '43';
  rawByte: number;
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
  runActuatorTest?(testType: string): Promise<unknown>;
  resetWithInit?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
}

export interface ActuatorsHost {
  getElm(): (ElmTransportLike & { disconnect?: () => Promise<void> }) | null | undefined;
  getActiveProtocol(): ActuatorsProtocolLike | null | undefined;
  getM73Protocol(): ActuatorsProtocolLike | null | undefined;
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
  }): Promise<{ speed: number; rpm: number } | null>;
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
  purge: 20
});

export const regulatorValues = signal<RegulatorValues>({ ...DEFAULT_REGULATOR_VALUES });
export const activeRegulatorKey = signal<RegulatorKey | null>(null);
export const runningActuatorTest = signal<ActuatorTestId | null>(null);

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

export function adjustRegulatorAction(
  host: ActuatorsHost,
  key: RegulatorKey,
  delta: number
): number | null {
  const cfg = REGULATOR_DEF_MAP[key];
  if (!cfg) return null;

  const current = regulatorValues.value[key];
  const nextVal = Math.max(cfg.min, Math.min(cfg.max, current + delta));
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
    const m73 = host.getM73Protocol();
    const prevOk = m73?.releaseActuatorControl
      ? await m73.releaseActuatorControl(prevIdHex)
      : undefined;
    if (prevOk === false) {
      host
        .getElm()
        ?.log(
          'warn',
          'Возврат управления регулятором не подтверждён ЭБУ (М73 снимет удержание автоматически по таймауту ~2–3 с).'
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
    host.showToast('Управление уставками доступно только в профиле ВАЗ М73');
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
      confirmText: 'Установить'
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

  const m73 = host.getM73Protocol();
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
        'Не удалось проверить текущую скорость автомобиля (ЭБУ не ответил на запрос 21 01). Проверьте зажигание.';
      return;
    }
    if (freshData.speed > 0) {
      pendingAlert =
        'Внимание! Ручное управление уставками разрешено только на стоянке (скорость 0 км/ч). При движении автомобиля управление блокируется в целях безопасности.';
      return;
    }
    if (host.isOperationAborted(startTab)) {
      activeRegulatorKey.value = null;
      return;
    }

    const rawByte = cfg.toRaw(regulatorValues.value[key]);
    const sent = m73?.setActuatorSetpoint
      ? await m73.setActuatorSetpoint(cfg.idHex, rawByte, {
          keepBusConfig: true,
          isCancelled: () => host.isOperationAborted(startTab)
        })
      : false;

    if (sent === false) {
      host.setActiveRegulator(null);
      activeRegulatorKey.value = null;
      await m73?.restoreRegulatorBusConfig?.();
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
    const m73 = host.getM73Protocol();
    if (elm?.isConnected && m73?.releaseActuatorControl) {
      const ok = await m73.releaseActuatorControl(idHex);
      if (ok === false) {
        elm.log(
          'warn',
          'Возврат управления регулятором не подтверждён ЭБУ (М73 снимет удержание автоматически по таймауту ~2–3 с).'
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
    host.showToast('Тесты ИМ KWP2000 доступны только в профиле ВАЗ М73');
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
  let confirmMsg: string;
  if (testType === 'starter_on') {
    confirmMsg =
      'ВНИМАНИЕ! Тест реле блокировки стартера (ID 0E).\n\nПеред запуском убедитесь, что КПП находится на НЕЙТРАЛИ, стояночный тормоз затянут, двигатель заглушен (0 об/мин), а зажигание включено. Продолжить?';
  } else if (allowRunning) {
    confirmMsg =
      'Внимание! Тест механизма разрешено выполнять на стоянке автомобиля (скорость 0 км/ч). Запустить проверку?';
  } else {
    confirmMsg =
      'Внимание! Тест этого механизма разрешено выполнять только на стоянке при заглушенном двигателе (0 об/мин) и включенном зажигании. Запустить тест?';
  }

  const confirmed = await host.showConfirm(confirmMsg, {
    title: testType === 'starter_on' ? 'Тест реле стартера' : 'Тест механизма',
    confirmText: 'Запустить',
    danger: testType === 'starter_on'
  });
  if (!confirmed) return;

  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || isHidden) return;

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(true);
  host.logSys('sys', `ACTION testActuator(${testType})`);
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
        'Не удалось считать текущее состояние двигателя (ЭБУ не ответил на запрос 21 01). Проверьте, включено ли зажигание.';
      return;
    }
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

    await host.delay(150);
    if (host.isOperationAborted(startTab)) return;

    runningActuatorTest.value = testType;
    try {
      host.setConnectionStatus('Выполняется тест исполнительного механизма...', 'info');
      const m73 = host.getM73Protocol();
      if (!m73?.runActuatorTest) {
        throw new Error('Протокол не поддерживает тесты ИМ');
      }
      await m73.runActuatorTest(testType);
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

export async function resetWithInitAction(host: ActuatorsHost): Promise<void> {
  const activeProto = host.getActiveProtocol();
  const protoCaps = activeProto?.capabilities || capabilities.value;
  if (!protoCaps.resetWithInit) {
    host.showToast('Сброс с инициализацией (11 01) доступен только в профиле ВАЗ М73');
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
    'Внимание! Будут сброшены таблицы самообучения топлива и угла зажигания М73 к заводским значениям. Двигатель должен быть заглушен, зажигание включено. Продолжить?',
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
    const m73 = host.getM73Protocol();
    if (!m73?.resetWithInit) {
      throw new Error('Протокол не поддерживает сброс с инициализацией');
    }
    const resetStatus = await m73.resetWithInit();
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

export function resetActuatorsFeatureState(): void {
  batch(() => {
    regulatorValues.value = { ...DEFAULT_REGULATOR_VALUES };
    activeRegulatorKey.value = null;
    runningActuatorTest.value = null;
  });
}

export const actuatorsStore = {
  regulatorValues,
  activeRegulatorKey,
  runningActuatorTest,
  supportsRegulators,
  supportsActuators,
  supportsResetWithInit,
  supportsAnyActuatorFeature,
  syncActiveRegulatorKey,
  adjustRegulatorAction,
  applyRegulatorAction,
  releaseRegulatorAction,
  testActuatorAction,
  resetWithInitAction,
  resetActuatorsFeatureState
};
