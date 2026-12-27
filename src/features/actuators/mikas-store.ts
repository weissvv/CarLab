/**
 * Подстор сервисных процедур, калибровок и мастера дросселя ЭБУ Микас (ГАЗ / УАЗ).
 */

import { batch, signal } from '@preact/signals';
import {
  formatMikasCalibrationValue,
  getMikasCalibrationSpec,
  type MikasCalibrationKey,
  type MikasServiceProcedureDef,
  type MikasServiceRunResult,
  type MikasThrottleWizardSnapshot,
  validateMikasCalibrationValue
} from '../../core/protocols/mikas-service';
import { type ActuatorsHost, releasePreviousActiveRegulator, resolveActuatorProto } from './shared';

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

export function resetMikasServiceState(): void {
  batch(() => {
    mikasV8Enabled.value = false;
    mikasCalibrationValues.value = { ...DEFAULT_MIKAS_CALIBRATION_VALUES };
    mikasCalibrationBusy.value = null;
    mikasThrottleWizard.value = { ...INITIAL_THROTTLE_WIZARD };
    mikasServiceBusy.value = false;
    mikasServiceLastResult.value = null;
  });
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

async function verifyFreshStoppedAndEngineOffForMikasThrottle(
  host: ActuatorsHost,
  stepLabel: string
): Promise<string | null> {
  if (typeof host.readFresh2101ForSafety !== 'function') {
    return `${stepLabel} заблокирован: невозможно проверить скорость и обороты ЭБУ.`;
  }
  const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false }).catch(() => null);
  if (!fresh || !Number.isFinite(fresh.speed) || !Number.isFinite(fresh.rpm)) {
    return `${stepLabel} заблокирован: не удалось получить свежие скорость и обороты от ЭБУ.`;
  }
  if (fresh.speed > 0 || fresh.rpm > 0) {
    return `${stepLabel} заблокирован: требуется 0 км/ч и 0 об/мин (текущие: ${fresh.speed} км/ч, ${fresh.rpm} об/мин).`;
  }
  return null;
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
  const startTab = host.getCurrentTab();

  const confirmed = await host.showConfirm(
    'Запустить шаг 1 калибровки электронного дросселя?\n\nУбедитесь: автомобиль неподвижен (0 км/ч), зажигание ВКЛ, двигатель ЗАГЛУШЁН (0 об/мин), педаль газа полностью отпущена.',
    {
      title: 'Калибровка дросселя — Шаг 1',
      confirmText: 'Запустить шаг 1',
      danger: true
    }
  );
  if (!confirmed) return null;
  if (
    !elm.isConnected ||
    !host.isEcuChannelReady() ||
    host.isActuatorBusy() ||
    mikasServiceBusy.value ||
    host.isOperationAborted(startTab)
  ) {
    return null;
  }

  host.beginBusyOperation(true);
  mikasServiceBusy.value = true;
  mikasThrottleWizard.value = {
    ...mikasThrottleWizard.value,
    phase: 'running_step1',
    stepIndex: 1,
    message: 'Проверка условий и отправка команды шага 1 калибровки дросселя...'
  };
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    await releasePreviousActiveRegulator(host);
    const safetyErr = await verifyFreshStoppedAndEngineOffForMikasThrottle(
      host,
      'Шаг 1 калибровки'
    );
    if (safetyErr) {
      const blockedSnap: MikasThrottleWizardSnapshot = {
        phase: 'preconditions_failed',
        stepIndex: 0,
        message: safetyErr
      };
      mikasThrottleWizard.value = blockedSnap;
      return blockedSnap;
    }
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
    message: 'Проверка условий и завершение калибровки дросселя...'
  };
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    await releasePreviousActiveRegulator(host);
    const safetyErr = await verifyFreshStoppedAndEngineOffForMikasThrottle(
      host,
      'Шаг 2 калибровки'
    );
    if (safetyErr) {
      const blockedSnap: MikasThrottleWizardSnapshot = {
        phase: 'preconditions_failed',
        stepIndex: 2,
        message: safetyErr
      };
      mikasThrottleWizard.value = blockedSnap;
      return blockedSnap;
    }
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
