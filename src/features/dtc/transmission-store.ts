/**
 * Подстор безопасных сервисных процедур трансмиссий (АМТ ZF / CVT & АКПП Jatco).
 */

import { batch, signal } from '@preact/signals';
import {
  type AmtKissPointCheckResult,
  type AmtKissPointRunResult,
  checkAmtKissPointPreconditions,
  type JatcoOilCounterReadResult,
  type JatcoOilResetRunResult,
  readJatcoOilAgingCounter,
  runAmtKissPointAdaptation,
  runJatcoOilAgingReset,
  type TransmissionServiceSnapshot
} from '../../core/protocols/vaz-transmission-service';
import { isBodyLiveSessionAcquired, stopAndWaitBodyModuleLivePoll } from './body-store';
import {
  bodyLiveBusy,
  bodyScanBusy,
  type DtcHost,
  restoreEngineChannelAfterBodyOp,
  transServiceBusy
} from './shared';

export const transServiceSnapshot = signal<TransmissionServiceSnapshot | null>(null);
export const amtCheckResult = signal<AmtKissPointCheckResult | null>(null);
export const jatcoOilBefore = signal<JatcoOilCounterReadResult | null>(null);
let _transServiceAbortController: AbortController | null = null;

export function resetTransmissionServiceState(): void {
  if (_transServiceAbortController) {
    _transServiceAbortController.abort();
    _transServiceAbortController = null;
  }
  batch(() => {
    transServiceBusy.value = false;
    transServiceSnapshot.value = null;
    amtCheckResult.value = null;
    jatcoOilBefore.value = null;
  });
}

export function abortTransmissionServiceAction(): void {
  if (_transServiceAbortController) {
    _transServiceAbortController.abort();
  }
}

export async function checkAmtKissPointPreconditionsAction(
  host: DtcHost
): Promise<AmtKissPointCheckResult | null> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return null;
  }
  if (
    (host.isActuatorBusy() && !isBodyLiveSessionAcquired()) ||
    (bodyLiveBusy.value && !isBodyLiveSessionAcquired()) ||
    transServiceBusy.value ||
    bodyScanBusy.value
  ) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || transServiceBusy.value) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }
  host.beginBusyOperation();
  batch(() => {
    transServiceBusy.value = true;
    amtCheckResult.value = null;
    transServiceSnapshot.value = {
      procedureId: 'amt_kiss_point_adaptation',
      phase: 'checking_preconditions',
      progress: 20,
      message: 'Проверка условий безопасности и чтение точки касания АМТ...'
    };
  });
  host.logSys('sys', 'ACTION checkAmtKissPointPreconditions()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    let engineSpeedKmh: number | undefined;
    let engineRpm: number | undefined;
    if (typeof host.readFresh2101ForSafety === 'function') {
      const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false }).catch(() => null);
      if (fresh) {
        if (Number.isFinite(fresh.speed)) engineSpeedKmh = fresh.speed;
        if (Number.isFinite(fresh.rpm)) engineRpm = fresh.rpm;
      }
    }

    const res = await checkAmtKissPointPreconditions(elm, {
      ...(engineSpeedKmh !== undefined ? { engineSpeedKmh } : {}),
      ...(engineRpm !== undefined ? { engineRpm } : {})
    });

    batch(() => {
      amtCheckResult.value = res;
      transServiceSnapshot.value = {
        procedureId: 'amt_kiss_point_adaptation',
        phase: res.canProceed ? 'ready_to_confirm' : 'preconditions_failed',
        progress: res.canProceed ? 100 : 0,
        message: res.canProceed
          ? 'Условия безопасности выполнены. Подтвердите удержание педали тормоза и запустите адаптацию.'
          : 'Не все обязательные условия выполнены — устраните замечания и повторите проверку.',
        ...(res.initialKissPoint
          ? {
              beforeLabel: `${res.initialKissPoint.rawInc} шагов (индекс ${res.initialKissPoint.index.toFixed(2)})`
            }
          : {})
      };
    });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    transServiceSnapshot.value = {
      procedureId: 'amt_kiss_point_adaptation',
      phase: 'error',
      progress: 0,
      message: `Ошибка проверки условий: ${msg}`
    };
    host.showToast(`Ошибка проверки условий АМТ: ${msg}`);
    return null;
  } finally {
    transServiceBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function runAmtKissPointAdaptationAction(
  host: DtcHost
): Promise<AmtKissPointRunResult | null> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return null;
  }
  if (
    (host.isActuatorBusy() && !isBodyLiveSessionAcquired()) ||
    (bodyLiveBusy.value && !isBodyLiveSessionAcquired()) ||
    transServiceBusy.value ||
    bodyScanBusy.value
  ) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }

  const check = amtCheckResult.value;
  if (!check?.canProceed) {
    host.showToast('Сначала выполните проверку условий безопасности АМТ');
    return null;
  }

  const confirmed = await host.showConfirm(
    'ВНИМАНИЕ! Запустить адаптацию точки касания сцепления (АМТ)?\n\n' +
      '• Автомобиль неподвижен (0 км/ч), ручник затянут\n' +
      '• Коробка передач в нейтрали (N), двигатель работает на холостом ходу\n' +
      '• НАЖМИТЕ И УДЕРЖИВАЙТЕ ПЕДАЛЬ ТОРМОЗА до окончания процедуры (~15 сек)\n' +
      '• После завершения выключите зажигание минимум на 60 секунд!',
    {
      title: 'Адаптация точки касания сцепления',
      confirmText: 'Запустить адаптацию',
      danger: true
    }
  );
  if (!confirmed) return null;
  if (!host.isEcuChannelReady() || (host.isActuatorBusy() && !isBodyLiveSessionAcquired())) {
    return null;
  }

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || transServiceBusy.value) return null;
  host.beginBusyOperation();
  transServiceBusy.value = true;
  const abortController = new AbortController();
  _transServiceAbortController = abortController;
  host.logSys('sys', 'ACTION runAmtKissPointAdaptation()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  try {
    if (typeof host.readFresh2101ForSafety !== 'function') {
      pendingAlert =
        'Адаптация точки касания АМТ заблокирована: невозможно проверить скорость автомобиля (0 км/ч)!';
      transServiceSnapshot.value = {
        procedureId: 'amt_kiss_point_adaptation',
        phase: 'error',
        progress: 0,
        message: pendingAlert
      };
      return null;
    }
    const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false }).catch(() => null);
    const verifiedSpeed = fresh && Number.isFinite(fresh.speed) ? fresh.speed : null;
    if (verifiedSpeed !== 0) {
      pendingAlert =
        'Адаптация точки касания АМТ заблокирована: не подтверждена нулевая скорость автомобиля (0 км/ч)!';
      transServiceSnapshot.value = {
        procedureId: 'amt_kiss_point_adaptation',
        phase: 'error',
        progress: 0,
        message: pendingAlert
      };
      return null;
    }

    const res = await runAmtKissPointAdaptation(elm, {
      speed: verifiedSpeed,
      confirmed: true,
      initialKissPoint: check.initialKissPoint,
      signal: abortController.signal,
      onStateChange: (snap) => {
        transServiceSnapshot.value = snap;
      }
    });

    if (res.ok) {
      host.showToast('Адаптация точки касания сцепления АМТ завершена');
    } else if (res.aborted) {
      host.showToast('Адаптация АМТ прервана пользователем');
    } else {
      pendingAlert = res.message;
    }
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка адаптации АМТ: ${msg}`;
    transServiceSnapshot.value = {
      procedureId: 'amt_kiss_point_adaptation',
      phase: 'error',
      progress: 0,
      message: pendingAlert
    };
    return null;
  } finally {
    if (_transServiceAbortController === abortController) {
      _transServiceAbortController = null;
    }
    transServiceBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: 'Адаптация АМТ ZF' });
    }
  }
}

export async function readJatcoOilAgingCounterAction(
  host: DtcHost
): Promise<JatcoOilCounterReadResult | null> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return null;
  }
  if (
    (host.isActuatorBusy() && !isBodyLiveSessionAcquired()) ||
    (bodyLiveBusy.value && !isBodyLiveSessionAcquired()) ||
    transServiceBusy.value ||
    bodyScanBusy.value
  ) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || transServiceBusy.value) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }
  host.beginBusyOperation();
  batch(() => {
    transServiceBusy.value = true;
    jatcoOilBefore.value = null;
    transServiceSnapshot.value = {
      procedureId: 'jatco_oil_aging_reset',
      phase: 'reading_before',
      progress: 25,
      message: 'Чтение счётчика старения масла...'
    };
  });
  host.logSys('sys', 'ACTION readJatcoOilAgingCounter()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const res = await readJatcoOilAgingCounter(elm);
    batch(() => {
      jatcoOilBefore.value = res;
      transServiceSnapshot.value = res.ok
        ? {
            procedureId: 'jatco_oil_aging_reset',
            phase: 'ready_to_confirm',
            progress: 100,
            message: `Текущий счётчик старения масла: ${res.counter}. Можно выполнить сброс после замены жидкости.`,
            beforeLabel: String(res.counter)
          }
        : {
            procedureId: 'jatco_oil_aging_reset',
            phase: 'error',
            progress: 0,
            message: res.error || 'Не удалось прочитать счётчик старения масла',
            nrc: res.nrc,
            nrcHex: res.nrcHex
          };
    });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    transServiceSnapshot.value = {
      procedureId: 'jatco_oil_aging_reset',
      phase: 'error',
      progress: 0,
      message: `Ошибка чтения счётчика масла: ${msg}`
    };
    host.showToast(`Ошибка чтения счётчика Jatco: ${msg}`);
    return null;
  } finally {
    transServiceBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function runJatcoOilAgingResetAction(
  host: DtcHost
): Promise<JatcoOilResetRunResult | null> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return null;
  }
  if (
    (host.isActuatorBusy() && !isBodyLiveSessionAcquired()) ||
    (bodyLiveBusy.value && !isBodyLiveSessionAcquired()) ||
    transServiceBusy.value ||
    bodyScanBusy.value
  ) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }

  const prevRead = jatcoOilBefore.value;
  const beforeTxt =
    prevRead?.ok && prevRead.counter !== null
      ? `${prevRead.counter}`
      : 'будет считано перед сбросом';

  const confirmed = await host.showConfirm(
    `Выполнить сброс счётчика старения масла коробки передач?\n\n` +
      `• Текущее значение: ${beforeTxt}\n` +
      `• Условия: автомобиль неподвижен (0 км/ч), зажигание включено, двигатель заглушён (0 об/мин)\n` +
      `• Выполняйте процедуру только после замены масла в коробке.`,
    {
      title: 'Сброс счётчика старения масла',
      confirmText: 'Сбросить счётчик',
      danger: true
    }
  );
  if (!confirmed) return null;
  if (!host.isEcuChannelReady() || (host.isActuatorBusy() && !isBodyLiveSessionAcquired())) {
    return null;
  }

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || transServiceBusy.value) return null;
  host.beginBusyOperation();
  transServiceBusy.value = true;
  host.logSys('sys', 'ACTION runJatcoOilAgingReset()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  try {
    if (typeof host.readFresh2101ForSafety !== 'function') {
      pendingAlert =
        'Невозможно проверить скорость автомобиля. Сброс счётчика масла заблокирован в целях безопасности.';
      transServiceSnapshot.value = {
        procedureId: 'jatco_oil_aging_reset',
        phase: 'error',
        progress: 0,
        message: pendingAlert
      };
      return null;
    }
    const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false }).catch(() => null);
    if (!fresh || !Number.isFinite(fresh.speed)) {
      pendingAlert =
        'Не удалось проверить скорость автомобиля (нет ответа блока двигателя). Сброс счётчика масла заблокирован в целях безопасности.';
      transServiceSnapshot.value = {
        procedureId: 'jatco_oil_aging_reset',
        phase: 'error',
        progress: 0,
        message: pendingAlert
      };
      return null;
    }
    const speed = fresh.speed;
    const rpm = Number.isFinite(fresh.rpm) ? fresh.rpm : undefined;

    const res = await runJatcoOilAgingReset(elm, {
      speed,
      ...(rpm !== undefined ? { rpm } : {}),
      confirmed: true,
      beforeCounter: prevRead?.ok ? prevRead.counter : null,
      onStateChange: (snap) => {
        transServiceSnapshot.value = snap;
      }
    });

    if (res.ok) {
      if (res.afterCounter !== null) {
        jatcoOilBefore.value = {
          ok: true,
          supported: true,
          counter: res.afterCounter,
          sentCommands: res.sentCommands
        };
      }
      host.showToast(
        res.verifiedZero
          ? 'Счётчик старения масла обнулён'
          : 'Команда сброса принята блоком управления'
      );
    } else {
      pendingAlert = res.message;
    }
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса счётчика Jatco: ${msg}`;
    transServiceSnapshot.value = {
      procedureId: 'jatco_oil_aging_reset',
      phase: 'error',
      progress: 0,
      message: pendingAlert
    };
    return null;
  } finally {
    transServiceBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: 'Сброс счётчика масла Jatco' });
    }
  }
}
