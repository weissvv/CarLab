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
    host.showToast('Перезапуск блока не поддерживается выбранным профилем');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'Выполнить перезапуск блока управления двигателем без стирания настроек обучения? Двигатель должен быть заглушен (0 об/мин), скорость 0 км/ч, зажигание включено.',
    {
      title: 'Перезапуск блока двигателя',
      confirmText: 'Перезапустить',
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
        'Не удалось проверить состояние двигателя (блок управления не ответил). Проверьте, включено ли зажигание.';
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
        'Перезапуск подтверждён блоком управления! Выключите зажигание на 10 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда перезапуска отправлена, блок перезагрузился без ответного сообщения. Выключите зажигание на 10 секунд и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else {
      host.saveRawLogSnapshot('ecu_reset_failed', { minIntervalMs: 10000 });
      pendingAlert =
        'Блок управления отклонил команду перезапуска или произошла ошибка связи (подробности во вкладке «Терминал»).';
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
    host.showToast('Сброс адаптаций не поддерживается выбранным профилем');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'Внимание! Накопленные адаптации топлива и зажигания будут сброшены к заводским значениям. Двигатель должен быть заглушен, зажигание включено. Продолжить?',
    {
      title: 'Сброс адаптаций',
      confirmText: 'Сбросить',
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
        'Не удалось проверить состояние двигателя (блок управления не ответил). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed !== 0) {
      pendingAlert =
        'Внимание! Сброс адаптаций разрешён только на СТОЯНКЕ (скорость 0 км/ч) при ЗАГЛУШЕННОМ двигателе (0 об/мин) и включённом зажигании!\n\nПерезапуск блока при заведённом двигателе или во время движения строго запрещён.';
      return;
    }
    if (host.isOperationAborted(startTab)) return;

    host.setResettingEcu(true);
    const proto = resolveActuatorProto(host, 'resetWithInit');
    if (!proto?.resetWithInit) {
      throw new Error('Выбранный профиль не поддерживает сброс адаптаций');
    }
    const resetStatus = await proto.resetWithInit();
    if (resetStatus === 'ok') {
      sessionEnded = true;
      pendingAlert =
        'Сброс адаптаций подтверждён блоком управления! Выключите зажигание на 10 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда сброса отправлена, но блок перезагрузился без ответного сообщения. Выключите зажигание на 10 секунд, затем включите, подключитесь заново и проверьте время работы после сброса.';
      await host.disconnectAfterEcuReset();
    } else {
      host.saveRawLogSnapshot('ecu_reset_failed', { minIntervalMs: 10000 });
      pendingAlert =
        'Блок управления отклонил команду сброса или произошла ошибка связи (подробности во вкладке «Терминал»).';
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
    host.showToast('Сброс комплектации блока не поддерживается выбранным профилем');
    return;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Идёт тест механизма, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'ВНИМАНИЕ! Сброс комплектации блока M86 сбрасывает сохранённый состав оборудования (кондиционер, круиз-контроль, АБС/ESP, датчики) к автоопределению при следующем включении зажигания.\n\nВыполнять строго при 0 км/ч, заглушенном двигателе (0 об/мин) и включённом зажигании. Продолжить?',
    {
      title: 'Сброс комплектации блока',
      confirmText: 'Сбросить комплектацию',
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
        'Не удалось проверить состояние двигателя (блок управления не ответил). Проверьте, включено ли зажигание.';
      return;
    }
    if (freshData.rpm > 0 || freshData.speed !== 0) {
      pendingAlert =
        'Внимание! Сброс комплектации блока разрешён строго на СТОЯНКЕ (0 км/ч) при ЗАГЛУШЕННОМ двигателе (0 об/мин)!';
      return;
    }
    if (host.isOperationAborted(startTab)) return;

    host.setResettingEcu(true);
    const proto = resolveActuatorProto(host, 'resetConfiguration');
    if (!proto?.resetConfiguration) {
      throw new Error('Выбранный профиль не поддерживает сброс комплектации блока');
    }
    const resetStatus = await proto.resetConfiguration();
    if (resetStatus === 'ok') {
      sessionEnded = true;
      pendingAlert =
        'Сброс комплектации подтверждён блоком управления! Выключите зажигание на 15 секунд, затем включите и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else if (resetStatus === 'uncertain') {
      sessionEnded = true;
      pendingAlert =
        'Команда сброса комплектации отправлена, блок перезагрузился без ответного сообщения. Выключите зажигание на 15 секунд и подключитесь заново.';
      await host.disconnectAfterEcuReset();
    } else {
      host.saveRawLogSnapshot('ecu_reset_conf_failed', { minIntervalMs: 10000 });
      pendingAlert =
        'Блок управления отклонил команду сброса комплектации или произошла ошибка связи (подробности во вкладке «Терминал»).';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса комплектации: ${message}`;
  } finally {
    host.setResettingEcu(false);
    if (sessionEnded) {
      host.clearPendingReleases();
      host.endBusyAfterDisconnect();
    } else {
      await host.finishBusy(prevPolling);
    }
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: 'Сброс комплектации блока' });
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

/**
 * Считывает текущее значение коррекции СО (RCO) из ЭБУ командой `30 61 01`
 * и синхронизирует слайдер/поле ввода в UI.
 */
export async function readRcoValueAction(
  host: ActuatorsHost,
  options?: { silent?: boolean }
): Promise<number | null> {
  const silent = Boolean(options?.silent);
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (!RCO_COMPATIBLE_FAMILIES.has(fam)) {
    if (!silent) {
      host.showToast('Коррекция смеси (СО) доступна только на Январь 5.1 / 7.2 / VS5.1 / M1.5.4');
    }
    return null;
  }
  const activeProto = host.getActiveProtocol();
  if (typeof activeProto?.supportsRcoControl === 'function' && !activeProto.supportsRcoControl()) {
    if (!silent) host.showToast('Коррекция СО не поддерживается прошивкой Евро-2 данного блока');
    return null;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    if (!silent) host.showToast('Адаптер не подключен к автомобилю');
    return null;
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) {
    if (!silent) host.showToast('Блок управления занят другой операцией, подождите');
    return null;
  }
  const proto = resolveActuatorProto(host, 'readRcoValue');
  if (!proto?.readRcoValue) {
    if (!silent) host.showToast('Чтение коррекции СО не поддерживается этим блоком');
    return null;
  }

  const startTab = host.getCurrentTab();
  host.beginBusyOperation(false);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    const val = await proto.readRcoValue();
    if (host.isOperationAborted(startTab)) return null;
    if (val === null || !Number.isFinite(val)) {
      if (!silent) host.showToast('Блок не вернул текущее значение коррекции СО');
      return null;
    }
    const clamped = Math.max(RCO_MIN, Math.min(RCO_MAX, Math.round(val * 1000) / 1000));
    rcoValue.value = clamped;
    if (!silent) host.showToast(`Текущая коррекция СО: ${formatRcoValue(clamped)}`);
    return clamped;
  } catch (err) {
    if (!silent) {
      const message = err instanceof Error ? err.message : String(err);
      host.showToast(`Ошибка чтения коррекции СО: ${message}`);
    }
    return null;
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function applyRcoTemporaryAction(host: ActuatorsHost): Promise<boolean> {
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (!RCO_COMPATIBLE_FAMILIES.has(fam)) {
    host.showToast('Коррекция смеси (СО) доступна только на Январь 5.1 / 7.2 / VS5.1 / M1.5.4');
    return false;
  }
  const activeProto = host.getActiveProtocol();
  if (typeof activeProto?.supportsRcoControl === 'function' && !activeProto.supportsRcoControl()) {
    host.showToast('Коррекция СО не поддерживается прошивкой Евро-2 данного блока');
    return false;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к автомобилю');
    return false;
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) {
    host.showToast('Блок управления занят другой операцией, подождите');
    return false;
  }
  const val = rcoValue.value;
  const check = validateRcoRange(val);
  if (!check.valid) {
    host.showAlert(check.error || 'Недопустимое значение коррекции СО', {
      title: 'Коррекция смеси (СО)'
    });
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
    if (host.isOperationAborted(startTab)) return false;
    if (!freshData || !Number.isFinite(freshData.speed)) {
      pendingAlert = 'Не удалось проверить скорость автомобиля перед регулировкой смеси.';
      return false;
    }
    if (freshData.speed !== 0) {
      pendingAlert = 'Регулировка смеси (СО) разрешена только на стоянке (0 км/ч).';
      return false;
    }
    if (host.isOperationAborted(startTab)) return false;

    const proto = resolveActuatorProto(host, 'setRcoTemporary');
    if (!proto?.setRcoTemporary) {
      throw new Error('Выбранный профиль не поддерживает регулировку смеси (СО)');
    }
    const applied = await proto.setRcoTemporary(val);
    rcoValue.value = applied;
    rcoActive.value = true;
    ok = true;
    host.showToast(`Коррекция СО временно установлена: ${formatRcoValue(applied)}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка регулировки смеси: ${message}`;
  } finally {
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('rco_apply_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Коррекция смеси (СО)' });
    }
  }
  return ok;
}

export async function releaseRcoAction(
  host: ActuatorsHost,
  options?: { silent?: boolean }
): Promise<void> {
  const silent = Boolean(options?.silent);
  const elm = host.getElm();
  if (!elm?.isConnected) {
    rcoActive.value = false;
    if (!silent) host.showToast('Адаптер не подключен к автомобилю');
    return;
  }
  if (!host.isEcuChannelReady()) {
    if (!silent) host.showToast('Идёт подключение к автомобилю, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    // Если шина занята другой операцией — ставим `61` в отложенную очередь освобождения, не сбрасывая UI преждевременно
    host.addPendingRelease('61');
    return;
  }

  rcoActive.value = false;
  host.beginBusyOperation(false);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    const proto = resolveActuatorProto(host, 'releaseRcoControl');
    await proto?.releaseRcoControl?.();
  } catch {
    host.addPendingRelease('61');
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function releaseRcoIfActiveAction(host: ActuatorsHost): Promise<void> {
  if (!rcoActive.value) return;
  await releaseRcoAction(host, { silent: true });
}

/**
 * Запись коэффициента коррекции СО (RCO) в энергонезависимую память ЭБУ (`30 61 08 <s8>`)
 * с валидацией диапазона −0.5..+0.5, проверкой совместимого семейства, явным подтверждением
 * пользователя и проверкой скорости 0 км/ч.
 */
export async function saveRcoToEcuAction(host: ActuatorsHost): Promise<boolean> {
  const fam = (host.getActiveEcuFamily?.() || '').toLowerCase();
  if (!RCO_COMPATIBLE_FAMILIES.has(fam)) {
    host.showToast(
      'Сохранение коррекции СО доступно только на совместимых блоках (Январь 5.1 / 7.2)'
    );
    return false;
  }
  const activeProto = host.getActiveProtocol();
  if (typeof activeProto?.supportsRcoControl === 'function' && !activeProto.supportsRcoControl()) {
    host.showToast('Коррекция СО не поддерживается прошивкой Евро-2 данного блока');
    return false;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Адаптер не подключен к автомобилю');
    return false;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт подключение к автомобилю, подождите');
    return false;
  }
  if (host.isActuatorBusy() || rcoSaving.value) {
    host.showToast('Выполняется другая операция, подождите');
    return false;
  }

  const val = rcoValue.value;
  const check = validateRcoRange(val);
  if (!check.valid) {
    host.showAlert(check.error || 'Значение коррекции СО вне допустимого диапазона −0.5..+0.5', {
      title: 'Сохранить коррекцию СО'
    });
    return false;
  }

  const confirmed = await host.showConfirm(
    `ВНИМАНИЕ! Значение коррекции смеси (СО = ${formatRcoValue(val)}) будет ПОСТОЯННО записано в память блока управления двигателем.\n\nВыполнять строго на стоянке (0 км/ч). Убедитесь в правильности значения. Сохранить?`,
    {
      title: 'Сохранить коррекцию СО',
      confirmText: 'Сохранить в блок',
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
      pendingAlert = 'Не удалось проверить скорость автомобиля перед сохранением коррекции СО.';
      return false;
    }
    if (freshData.speed !== 0) {
      pendingAlert =
        'Сохранение коррекции СО разрешено строго на стоянке (0 км/ч). При движении запись заблокирована.';
      return false;
    }

    const proto = resolveActuatorProto(host, 'saveRcoToEcu');
    if (!proto?.saveRcoToEcu) {
      throw new Error('Выбранный профиль не поддерживает сохранение коррекции СО');
    }
    const saved = await proto.saveRcoToEcu(val, { skipSafetyRead: true });
    rcoValue.value = saved;
    rcoActive.value = false;
    savedOk = true;
    host.showToast(`Коррекция СО (${formatRcoValue(saved)}) сохранена в память блока`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сохранения коррекции СО: ${message}`;
  } finally {
    rcoSaving.value = false;
    await host.finishBusy(prevPolling);
    if (pendingAlert) {
      host.saveRawLogSnapshot('rco_save_error', { minIntervalMs: 15000 });
      host.showAlert(pendingAlert, { title: 'Сохранить коррекцию СО' });
    }
  }
  return savedOk;
}
