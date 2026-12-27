/**
 * Реактивный стор и фасад вкладки «Тесты механизмов и управление М73»:
 * регуляторы ХХ/РХХ/КПА, тесты ИМ и баланс цилиндров живут здесь;
 * сбросы ЭБУ + RCO вынесены в `resets-rco-store.ts`, сервис Микас — в `mikas-store.ts`.
 */

import { batch, computed, signal } from '@preact/signals';
import { capabilities } from '../../state/session';
import {
  type ActuatorTestId,
  ALLOWED_ON_RUNNING_ENGINE,
  CYLINDER_BALANCE_HOLD_MS,
  evaluateCylinderBalanceLiveAbort,
  evaluateCylinderBalanceSafety,
  formatDeltaRpm,
  type InjectorActuatorTestId,
  isInjectorTestId,
  REGULATOR_DEF_MAP,
  type RegulatorKey
} from './catalog';
import {
  adjustMikasCalibrationAction,
  checkMikasThrottlePreconditionsAction,
  mikasCalibrationBusy,
  mikasCalibrationValues,
  mikasServiceBusy,
  mikasServiceLastResult,
  mikasThrottleWizard,
  mikasV8Enabled,
  readMikasCalibrationAction,
  releaseMikasCalibrationAction,
  resetMikasServiceState,
  resetMikasThrottleWizardAction,
  runMikasServiceProcedureAction,
  runMikasThrottleStep1Action,
  runMikasThrottleStep2Action,
  toggleMikasV8ModeAction,
  writeMikasCalibrationAction
} from './mikas-store';
import {
  adjustRcoAction,
  applyRcoTemporaryAction,
  rcoActive,
  rcoSaving,
  rcoValue,
  releaseRcoAction,
  resetConfigurationAction,
  resetControllerAction,
  resetRcoState,
  resetWithInitAction,
  saveRcoToEcuAction,
  setRcoValueAction
} from './resets-rco-store';
import {
  type ActiveRegulatorState,
  type ActuatorsHost,
  type ActuatorsProtocolLike,
  activeRegulatorKey,
  type CylinderBalanceResult,
  type RegulatorValues,
  releasePreviousActiveRegulator,
  resolveActuatorProto
} from './shared';

export type {
  ActiveRegulatorState,
  ActuatorsHost,
  ActuatorsProtocolLike,
  CylinderBalanceResult,
  RegulatorValues
};

export {
  activeRegulatorKey,
  adjustMikasCalibrationAction,
  adjustRcoAction,
  applyRcoTemporaryAction,
  checkMikasThrottlePreconditionsAction,
  mikasCalibrationBusy,
  mikasCalibrationValues,
  mikasServiceBusy,
  mikasServiceLastResult,
  mikasThrottleWizard,
  mikasV8Enabled,
  rcoActive,
  rcoSaving,
  rcoValue,
  readMikasCalibrationAction,
  releaseMikasCalibrationAction,
  releaseRcoAction,
  resetConfigurationAction,
  resetControllerAction,
  resetMikasThrottleWizardAction,
  resetWithInitAction,
  runMikasServiceProcedureAction,
  runMikasThrottleStep1Action,
  runMikasThrottleStep2Action,
  saveRcoToEcuAction,
  setRcoValueAction,
  toggleMikasV8ModeAction,
  writeMikasCalibrationAction
};

const DEFAULT_REGULATOR_VALUES: Readonly<RegulatorValues> = Object.freeze({
  idleRpm: 880,
  rxx: 60,
  purge: 20,
  throttleOpen: 10,
  gasReducerValve: 0
});

function resolveRegulatorRawByte(host: ActuatorsHost, key: RegulatorKey, value: number): number {
  const cfg = REGULATOR_DEF_MAP[key];
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (key === 'purge' && (fam === 'vaz_m74_8' || fam === 'vaz_m74_9')) {
    return Math.round((Math.max(0, Math.min(100, value)) * 255) / 100);
  }
  return cfg.toRaw(value);
}

export const regulatorValues = signal<RegulatorValues>({ ...DEFAULT_REGULATOR_VALUES });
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
    activeReg.rawByte = resolveRegulatorRawByte(host, key, nextVal);
    host.setForceRegulatorSend(true);
  }
  return nextVal;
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

export function resetActuatorsFeatureState(): void {
  batch(() => {
    regulatorValues.value = { ...DEFAULT_REGULATOR_VALUES };
    activeRegulatorKey.value = null;
    runningActuatorTest.value = null;
    cylinderBalanceMode.value = false;
    cylinderBalanceResults.value = {};
    resetRcoState();
    resetMikasServiceState();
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
