/**
 * Реактивный стор и логика вкладки «Ошибки двигателя (DTC)».
 */

import { batch, computed, signal } from '@preact/signals';
import type { DtcCode, ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import { activeProfile, capabilities, isConnected } from '../../state/session';
import { dtcCount } from '../../state/telemetry';

export type DtcViewMode = 'idle' | 'loading' | 'clean' | 'list' | 'error';

export interface DtcProtocolLike {
  capabilities?: Partial<ProtocolCapabilities> | null;
  latestData?: {
    timeSinceResetHours?: number;
  } | null;
  readDtcCodes(): Promise<DtcCode[]>;
  clearDtcCodes(): Promise<boolean>;
}

export interface DtcHost {
  getElm(): ElmTransportLike | null | undefined;
  getActiveProtocol(): DtcProtocolLike | null | undefined;
  isEcuChannelReady(): boolean;
  isActuatorBusy(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  beginBusyOperation(): void;
  stopPolling(): Promise<void>;
  finishBusy(prevPolling: boolean): Promise<void>;
  updateDockDtcBadge(count: number): void;
  openEcuPassportModal(): void;
  logSys(type: string, msg: string): void;
  showToast(message: string, durationMs?: number): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
}

export const dtcViewMode = signal<DtcViewMode>('idle');
export const dtcCodes = signal<DtcCode[]>([]);
export const dtcCleanTitle = signal<string>('Ошибок в ЭБУ не обнаружено');
export const dtcCleanSubtitle = signal<string>('Память неисправностей чиста, все цепи исправны');
export const dtcErrorMessage = signal<string>('');

export const dtcPanelSubtitle = computed<string>(() => {
  if (capabilities.value.obd2) {
    return `Ошибки двигателя и блоков — ${activeProfile.value.name}`;
  }
  return 'Ошибки двигателя (ВАЗ / LADA М73)';
});

export const dtcClearMuted = computed<boolean>(
  () => !isConnected.value || dtcViewMode.value !== 'list' || dtcCodes.value.length === 0
);

export const dtcIdleMessage = computed<string>(() =>
  isConnected.value
    ? 'Нажмите «Считать ошибки» для опроса памяти ЭБУ'
    : 'Подключитесь к адаптеру для чтения ошибок'
);

export function resetDtcErrorToIdle(): void {
  if (dtcViewMode.value === 'error') {
    batch(() => {
      dtcViewMode.value = 'idle';
      dtcErrorMessage.value = '';
    });
  }
}

export async function readDtcAction(host: DtcHost): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Шина K-Line занята завершением предыдущей команды, подождите');
    return;
  }

  host.beginBusyOperation();
  host.logSys('sys', 'ACTION readDtc()');
  dtcViewMode.value = 'loading';

  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const activeProto = host.getActiveProtocol();
    if (!activeProto) {
      throw new Error('Активный протокол ЭБУ не инициализирован');
    }
    const errors = await activeProto.readDtcCodes();
    host.updateDockDtcBadge(errors.length);
    dtcCount.value = errors.length;

    if (errors.length === 0) {
      const caps = activeProto.capabilities || capabilities.value;
      const hrsVal = activeProto.latestData?.timeSinceResetHours;
      const hrs =
        !caps.obd2 && hrsVal !== undefined
          ? `Время наработки после сброса: ${Number(hrsVal).toFixed(1)} ч`
          : 'Память неисправностей чиста, все цепи исправны';
      batch(() => {
        dtcCodes.value = [];
        dtcCleanTitle.value = 'Ошибок в ЭБУ не обнаружено';
        dtcCleanSubtitle.value = hrs;
        dtcErrorMessage.value = '';
        dtcViewMode.value = 'clean';
      });
    } else {
      batch(() => {
        dtcCodes.value = errors.slice();
        dtcErrorMessage.value = '';
        dtcViewMode.value = 'list';
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    batch(() => {
      dtcErrorMessage.value = `Ошибка чтения: ${message}`;
      dtcViewMode.value = 'error';
    });
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function clearDtcAction(host: DtcHost): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Шина K-Line занята завершением предыдущей команды, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'Вы действительно хотите сбросить ошибки в контроллере?',
    {
      title: 'Сброс ошибок ЭБУ',
      confirmText: 'Сбросить',
      danger: true
    }
  );
  if (!confirmed) return;
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;

  host.beginBusyOperation();
  host.logSys('sys', 'ACTION clearDtc()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let clearedOk = false;
  let pendingAlert: string | null = null;
  try {
    const activeProto = host.getActiveProtocol();
    if (!activeProto) {
      throw new Error('Активный протокол ЭБУ не инициализирован');
    }
    const ok = await activeProto.clearDtcCodes();
    if (ok) {
      clearedOk = true;
      host.updateDockDtcBadge(0);
      batch(() => {
        dtcCount.value = 0;
        dtcCodes.value = [];
      });
    } else {
      pendingAlert = 'Контроллер отклонил команду сброса';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса: ${message}`;
  } finally {
    await host.finishBusy(prevPolling && !clearedOk);
  }

  if (pendingAlert) {
    host.showAlert(pendingAlert, { title: 'Сброс ошибок ЭБУ' });
  } else if (clearedOk && host.isEcuChannelReady()) {
    await readDtcAction(host);
    if (dtcViewMode.value === 'clean') {
      dtcCleanTitle.value = 'Ошибки ЭБУ успешно сброшены';
      elm.log('info', 'Ошибки ЭБУ успешно сброшены');
    } else {
      elm.log(
        'warn',
        'Команда сброса принята ЭБУ, но после повторного чтения остались активные ошибки'
      );
    }
  }
}

export function resetDtcFeatureState(): void {
  batch(() => {
    dtcViewMode.value = 'idle';
    dtcCodes.value = [];
    dtcCleanTitle.value = 'Ошибок в ЭБУ не обнаружено';
    dtcCleanSubtitle.value = 'Память неисправностей чиста, все цепи исправны';
    dtcErrorMessage.value = '';
  });
}

export const dtcStore = {
  dtcViewMode,
  dtcCodes,
  dtcCleanTitle,
  dtcCleanSubtitle,
  dtcErrorMessage,
  dtcPanelSubtitle,
  dtcClearMuted,
  dtcIdleMessage,
  resetDtcErrorToIdle,
  readDtcAction,
  clearDtcAction,
  resetDtcFeatureState
};
