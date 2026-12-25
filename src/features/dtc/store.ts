/**
 * Реактивный стор и логика вкладки «Ошибки двигателя (DTC)» + панель кузовных блоков (K-Line).
 */

import { batch, computed, signal } from '@preact/signals';
import { ensureDtcCatalogLoaded } from '../../core/dtc-catalog';
import {
  VAZ_BODY_MODULES,
  type VazBodyGroup,
  type VazBodyLiveData,
  VazBodyScanner,
  type VazBodyScanResult
} from '../../core/protocols/vaz-body-modules';
import type { DtcCode, ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import { activeProfile, capabilities, isConnected } from '../../state/session';
import { dtcCount } from '../../state/telemetry';

export type DtcViewMode = 'idle' | 'loading' | 'clean' | 'list' | 'error';

export interface DtcProtocolLike {
  isInitialized?: boolean;
  capabilities?: Partial<ProtocolCapabilities> | null;
  latestData?: {
    timeSinceResetHours?: number;
  } | null;
  isPureObd2?(): boolean;
  initEcu?(options?: unknown): Promise<unknown>;
  readDtcCodes(): Promise<DtcCode[]>;
  clearDtcCodes(): Promise<boolean>;
}

export interface DtcHost {
  getElm(): ElmTransportLike | null | undefined;
  getActiveProtocol(): DtcProtocolLike | null | undefined;
  isEcuChannelReady(): boolean;
  isActuatorBusy(): boolean;
  isDisconnectingOrReconnecting?(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  beginBusyOperation(): void;
  stopPolling(): Promise<void>;
  finishBusy(
    prevPolling: boolean,
    options?: { forceRestartPolling?: boolean } | null
  ): Promise<void>;
  readFresh2101ForSafety?(opts?: {
    checkRegCancel?: boolean;
  }): Promise<{ speed: number; rpm: number } | null>;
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

// Состояние панели кузовных блоков ВАЗ / ГАЗ / УАЗ (K-Line)
export const bodySelectedGroup = signal<VazBodyGroup | 'ALL'>('ALL');
export const bodySelectedModuleId = signal<string>(VAZ_BODY_MODULES[0]?.id || 'eps_30');
export const bodyScanBusy = signal<boolean>(false);
export const bodyScanResults = signal<VazBodyScanResult[]>([]);
export const bodyScanStatus = signal<string>('');
export const bodyActiveModuleId = signal<string | null>(null);
export const bodyLiveData = signal<VazBodyLiveData | null>(null);
export const bodyLiveBusy = signal<boolean>(false);
export const bodyLiveError = signal<string>('');
export const bodyRunningActuatorId = signal<string | null>(null);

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

async function restoreEngineChannelAfterBodyOp(host: DtcHost): Promise<boolean> {
  const elm = host.getElm();
  if (!elm?.isConnected || host.isDisconnectingOrReconnecting?.()) return true;
  const proto = host.getActiveProtocol();
  if (!proto?.initEcu) return true;
  try {
    const res = await proto.initEcu();
    if (res === false) {
      proto.isInitialized = false;
      return false;
    }
    return true;
  } catch {
    proto.isInitialized = false;
    return false;
  }
}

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
    await ensureDtcCatalogLoaded();
    const errors = await activeProto.readDtcCodes();
    host.updateDockDtcBadge(errors.length);
    dtcCount.value = errors.length;

    if (errors.length === 0) {
      const caps = activeProto.capabilities || capabilities.value;
      const isPureObd =
        typeof activeProto.isPureObd2 === 'function'
          ? activeProto.isPureObd2()
          : Boolean(caps.obd2);
      const hrsVal = activeProto.latestData?.timeSinceResetHours;
      const hrs =
        !isPureObd && hrsVal !== undefined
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

// ---------- Операции кузовных блоков (K-Line) ----------

export function selectBodyGroupAction(group: VazBodyGroup | 'ALL'): void {
  bodySelectedGroup.value = group;
  const list =
    group === 'ALL' ? VAZ_BODY_MODULES : VAZ_BODY_MODULES.filter((m) => m.group === group);
  if (list.length > 0 && !list.some((m) => m.id === bodySelectedModuleId.value)) {
    bodySelectedModuleId.value = list[0].id;
  }
}

export function selectBodyModuleAction(moduleId: string): void {
  bodySelectedModuleId.value = moduleId;
}

export async function scanBodyModulesAction(host: DtcHost, group?: VazBodyGroup): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy() || bodyScanBusy.value) {
    host.showToast('Шина K-Line занята другой операцией, подождите');
    return;
  }

  host.beginBusyOperation();
  bodyScanBusy.value = true;
  bodyScanStatus.value = group
    ? `Сканирование группы «${group}» по K-Line...`
    : 'Сканирование кузовных блоков (АБС, ЭУР, SRS, Климат, ЦБКЭ)...';
  host.logSys('sys', `ACTION scanBodyModules(group=${group || 'ALL'})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    await ensureDtcCatalogLoaded();
    const results = await VazBodyScanner.scanAllBodyModules(elm, group ? { group } : undefined);
    batch(() => {
      bodyScanResults.value = results;
      bodyScanStatus.value =
        results.length > 0
          ? `Найдено блоков на шине K-Line: ${results.length}`
          : 'Кузовные блоки на выбранных K-Line адресах не ответили';
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    bodyScanStatus.value = `Ошибка сканирования: ${msg}`;
    host.showToast(`Ошибка сканера кузова: ${msg}`);
  } finally {
    bodyScanBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function connectSingleBodyModuleAction(
  host: DtcHost,
  moduleId: string
): Promise<VazBodyScanResult | null> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return null;
  }
  if (host.isActuatorBusy() || bodyScanBusy.value) {
    host.showToast('Шина K-Line занята другой операцией, подождите');
    return null;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) {
    host.showToast(`Неизвестный блок: ${moduleId}`);
    return null;
  }

  host.beginBusyOperation();
  bodyScanBusy.value = true;
  bodyScanStatus.value = `Подключение к «${mod.shortName}» (0x${mod.radr})...`;
  host.logSys('sys', `ACTION connectSingleBodyModule(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    await ensureDtcCatalogLoaded();
    const res = await VazBodyScanner.readBodyModuleDtc(elm, moduleId);
    if (!res.online) {
      bodyScanStatus.value = `Блок «${mod.shortName}» (0x${mod.radr}) не ответил`;
      host.showToast(`Блок «${mod.shortName}» не ответил на 0x${mod.radr}`);
      return res;
    }

    const prev = bodyScanResults.value.filter((item) => item.module.id !== moduleId);
    batch(() => {
      bodyScanResults.value = [res, ...prev];
      bodyScanStatus.value = `Подключено: ${mod.shortName} (DTC: ${res.dtcs.length})`;
    });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    bodyScanStatus.value = `Ошибка подключения: ${msg}`;
    host.showToast(`Ошибка опроса «${mod.shortName}»: ${msg}`);
    return null;
  } finally {
    bodyScanBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function clearBodyModuleDtcAction(host: DtcHost, moduleId: string): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected || !host.isEcuChannelReady() || host.isActuatorBusy()) return;
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return;

  const confirmed = await host.showConfirm(`Сбросить коды неисправностей в блоке «${mod.name}»?`, {
    title: 'Сброс DTC кузовного блока',
    confirmText: 'Сбросить',
    danger: true
  });
  if (!confirmed) return;
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;

  host.beginBusyOperation();
  bodyScanBusy.value = true;
  host.logSys('sys', `ACTION clearBodyModuleDtc(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const ok = await VazBodyScanner.clearBodyModuleDtc(elm, moduleId);
    host.showToast(
      ok ? `Ошибки «${mod.shortName}» сброшены` : `Блок «${mod.shortName}» отклонил сброс`
    );
    if (ok) {
      const updated = await VazBodyScanner.readBodyModuleDtc(elm, moduleId);
      if (updated.online) {
        bodyScanResults.value = bodyScanResults.value.map((r) =>
          r.module.id === moduleId ? updated : r
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка сброса DTC: ${msg}`);
  } finally {
    bodyScanBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function readBodyModuleParamsAction(host: DtcHost, moduleId: string): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy() || bodyLiveBusy.value) {
    host.showToast('Шина K-Line занята другой операцией, подождите');
    return;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return;

  host.beginBusyOperation();
  batch(() => {
    bodyActiveModuleId.value = moduleId;
    bodyLiveBusy.value = true;
    bodyLiveError.value = '';
  });
  host.logSys('sys', `ACTION readBodyModuleParams(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const live = await VazBodyScanner.readBodyModuleParams(elm, moduleId);
    bodyLiveData.value = live;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    bodyLiveError.value = msg;
    host.showToast(`Ошибка чтения параметров: ${msg}`);
  } finally {
    bodyLiveBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export function openBodyModuleDetailsAction(host: DtcHost, moduleId: string): void {
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return;
  batch(() => {
    bodyActiveModuleId.value = moduleId;
    bodyLiveError.value = '';
    if (bodyLiveData.value?.moduleId !== moduleId) {
      bodyLiveData.value = null;
    }
  });
  if (host.getElm()?.isConnected && host.isEcuChannelReady() && mod.paramCmds.length > 0) {
    void readBodyModuleParamsAction(host, moduleId);
  }
}

export function closeBodyModuleDetailsAction(): void {
  batch(() => {
    bodyActiveModuleId.value = null;
    bodyLiveError.value = '';
  });
}

export async function runBodyModuleActuatorAction(
  host: DtcHost,
  moduleId: string,
  actuatorId: string
): Promise<boolean> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return false;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return false;
  }
  if (host.isActuatorBusy() || bodyRunningActuatorId.value) {
    host.showToast('Шина K-Line занята выполнением другой команды, подождите');
    return false;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  const action = mod?.actuators.find((a) => a.id === actuatorId);
  if (!mod || !action) return false;

  if (action.requiresDoubleParkingWarning) {
    const firstConfirm = await host.showConfirm(
      `ВНИМАНИЕ (предупреждение 1/2)! Тест «${action.label}» управляет гидравликой/насосом АБС.\n\nВыполнять СТРОГО на стоянке (0 км/ч) на ровной площадке с затянутым стояночным тормозом! Продолжить?`,
      {
        title: 'Опасный ИМ АБС — проверка стоянки (1/2)',
        confirmText: 'Авто стоит (0 км/ч)',
        danger: true
      }
    );
    if (!firstConfirm) return false;

    const secondConfirm = await host.showConfirm(
      `Подтверждение (2/2): вы подтверждаете, что автомобиль полностью неподвижен (0 км/ч), дорога свободна, и готовы активировать «${action.label}»?`,
      {
        title: 'Повторное подтверждение ИМ АБС (2/2)',
        confirmText: 'Запустить тест АБС',
        danger: true
      }
    );
    if (!secondConfirm) return false;
  } else {
    const confirmed = await host.showConfirm(
      `Выполнить тест ИМ «${action.label}» (${mod.shortName})?\n\nВыполнять строго на стоянке автомобиля (скорость 0 км/ч).`,
      {
        title: `ИМ блока: ${mod.shortName}`,
        confirmText: 'Запустить',
        danger: false
      }
    );
    if (!confirmed) return false;
  }

  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return false;

  host.beginBusyOperation();
  bodyRunningActuatorId.value = actuatorId;
  host.logSys('sys', `ACTION runBodyModuleActuator(${moduleId}, ${actuatorId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  let ok = false;
  try {
    if (typeof host.readFresh2101ForSafety !== 'function') {
      pendingAlert =
        'Невозможно проверить текущую скорость автомобиля. Исполнительные механизмы кузовных блоков заблокированы в целях безопасности.';
      return false;
    }
    const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false });
    if (!fresh || !Number.isFinite(fresh.speed)) {
      pendingAlert =
        'Не удалось проверить текущую скорость автомобиля (нет ответа от ЭБУ). Исполнительные механизмы кузовных блоков заблокированы в целях безопасности.';
      return false;
    }
    if (fresh.speed !== 0) {
      pendingAlert =
        'Исполнительные механизмы кузовных блоков заблокированы: автомобиль в движении (скорость > 0 км/ч)!';
      return false;
    }

    const res = await VazBodyScanner.runBodyModuleActuator(elm, moduleId, actuatorId, {
      speed: fresh.speed
    });
    ok = res.ok;
    host.showToast(
      res.ok
        ? `ИМ «${action.label}» выполнен`
        : `Команда ИМ «${action.label}» отправлена (без явного подтверждения)`
    );
    return ok;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка ИМ «${action.label}»: ${msg}`;
    return false;
  } finally {
    bodyRunningActuatorId.value = null;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: `ИМ блока: ${mod.shortName}` });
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
    bodyScanBusy.value = false;
    bodyScanResults.value = [];
    bodyScanStatus.value = '';
    bodyActiveModuleId.value = null;
    bodyLiveData.value = null;
    bodyLiveBusy.value = false;
    bodyLiveError.value = '';
    bodyRunningActuatorId.value = null;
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
  bodySelectedGroup,
  bodySelectedModuleId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodyActiveModuleId,
  bodyLiveData,
  bodyLiveBusy,
  bodyLiveError,
  bodyRunningActuatorId,
  resetDtcErrorToIdle,
  readDtcAction,
  clearDtcAction,
  selectBodyGroupAction,
  selectBodyModuleAction,
  scanBodyModulesAction,
  connectSingleBodyModuleAction,
  clearBodyModuleDtcAction,
  openBodyModuleDetailsAction,
  closeBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  runBodyModuleActuatorAction,
  resetDtcFeatureState
};
