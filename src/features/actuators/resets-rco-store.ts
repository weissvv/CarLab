/**
 * Подстор сбросов ЭБУ (11 01, сброс с инициализацией, сброс конфигурации 11 C1)
 * и коррекции СО (RCO) для вкладки «Исполнительные механизмы».
 */

import { batch, signal } from '@preact/signals';
import { capabilities } from '../../state/session';
import {
  formatRcoValue,
  RCO_COMPATIBLE_FAMILIES,
  RCO_MAX,
  RCO_MIN,
  validateRcoRange
} from './catalog';
import { type ActuatorsHost, releasePreviousActiveRegulator, resolveActuatorProto } from './shared';

export const rcoValue = signal<number>(0);
export const rcoActive = signal<boolean>(false);
export const rcoSaving = signal<boolean>(false);

export function resetRcoState(): void {
  batch(() => {
    rcoValue.value = 0;
    rcoActive.value = false;
    rcoSaving.value = false;
  });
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
