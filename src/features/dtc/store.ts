/**
 * Реактивный стор и логика вкладки «Ошибки двигателя (DTC)» + панель кузовных/CAN блоков.
 */

import { batch, computed, effect, signal } from '@preact/signals';
import { ensureDtcCatalogLoaded } from '../../core/dtc-catalog';
import {
  VAZ_BODY_MODULES,
  type VazBodyBus,
  type VazBodyBusFilter,
  type VazBodyGroup,
  type VazBodyLiveData,
  type VazBodyModule,
  VazBodyScanner,
  type VazBodyScanResult
} from '../../core/protocols/vaz-body-modules';
import type { DtcCode, ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import { activeProfile, activeTab, capabilities, isConnected } from '../../state/session';
import { dtcCount } from '../../state/telemetry';

export type DtcViewMode = 'idle' | 'loading' | 'clean' | 'list' | 'error';

export interface DtcProtocolLike {
  isInitialized?: boolean;
  detectedBus?: string;
  capabilities?: Partial<ProtocolCapabilities> | null;
  latestData?: {
    timeSinceResetHours?: number;
  } | null;
  isPureObd2?(): boolean;
  isNativeKline?(): boolean;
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

// Состояние панели кузовных и CAN-блоков ВАЗ / ГАЗ / УАЗ
export const bodySelectedGroup = signal<VazBodyGroup | 'ALL'>('ALL');
export const bodySelectedBus = signal<VazBodyBusFilter>('ALL');
export const bodyBusManuallyChosen = signal<boolean>(false);
export const bodySelectedModuleId = signal<string>(VAZ_BODY_MODULES[0]?.id || 'eps_30');
export const bodyScanBusy = signal<boolean>(false);
export const bodyScanResults = signal<VazBodyScanResult[]>([]);
export const bodyScanStatus = signal<string>('');
export const bodyActiveModuleId = signal<string | null>(null);
export const bodyLiveData = signal<VazBodyLiveData | null>(null);
export const BODY_LIVE_POLL_INTERVAL_MS = 400;

export const bodyLiveBusy = signal<boolean>(false);
export const bodyLiveError = signal<string>('');
export const bodyLivePollingActive = signal<boolean>(false);
export const bodyLivePollingPaused = signal<boolean>(false);
export const bodyRunningActuatorId = signal<string | null>(null);

let _bodyLivePollTimer: ReturnType<typeof setTimeout> | null = null;
let _bodyLivePollToken = 0;
let _bodyLivePollHost: DtcHost | null = null;
let _bodyLivePollModuleId: string | null = null;
let _bodyLivePollIntervalMs = BODY_LIVE_POLL_INTERVAL_MS;
let _bodyLivePollInFlight: Promise<boolean> | null = null;
let _bodyLivePollWatchDispose: (() => void) | null = null;
let _bodyLivePollConsecutiveErrors = 0;

function clearBodyLivePollTimer(): void {
  if (_bodyLivePollTimer !== null) {
    clearTimeout(_bodyLivePollTimer);
    _bodyLivePollTimer = null;
  }
}

function disposeBodyLivePollWatch(): void {
  if (_bodyLivePollWatchDispose) {
    _bodyLivePollWatchDispose();
    _bodyLivePollWatchDispose = null;
  }
}

export function stopBodyModuleLivePollAction(): void {
  _bodyLivePollToken += 1;
  clearBodyLivePollTimer();
  disposeBodyLivePollWatch();
  _bodyLivePollHost = null;
  _bodyLivePollModuleId = null;
  _bodyLivePollConsecutiveErrors = 0;
  if (bodyLivePollingActive.value || bodyLivePollingPaused.value) {
    batch(() => {
      bodyLivePollingActive.value = false;
      bodyLivePollingPaused.value = false;
    });
  }
}

function pauseBodyModuleLivePoll(): boolean {
  if (!bodyLivePollingActive.value) return false;
  _bodyLivePollToken += 1;
  clearBodyLivePollTimer();
  bodyLivePollingPaused.value = true;
  return true;
}

function scheduleBodyLivePollTick(token: number, delayMs: number): void {
  clearBodyLivePollTimer();
  _bodyLivePollTimer = setTimeout(() => {
    _bodyLivePollTimer = null;
    void runBodyLivePollTick(token);
  }, delayMs);
}

function resumeBodyModuleLivePoll(): void {
  if (!bodyLivePollingActive.value || !bodyLivePollingPaused.value) return;
  const host = _bodyLivePollHost;
  const moduleId = _bodyLivePollModuleId;
  if (
    !host ||
    !moduleId ||
    bodyActiveModuleId.value !== moduleId ||
    !host.getElm()?.isConnected ||
    host.isDisconnectingOrReconnecting?.()
  ) {
    stopBodyModuleLivePollAction();
    return;
  }
  bodyLivePollingPaused.value = false;
  const token = ++_bodyLivePollToken;
  scheduleBodyLivePollTick(token, _bodyLivePollIntervalMs);
}

async function runBodyLivePollTick(token: number): Promise<void> {
  if (token !== _bodyLivePollToken || !bodyLivePollingActive.value || bodyLivePollingPaused.value) {
    return;
  }
  const host = _bodyLivePollHost;
  const moduleId = _bodyLivePollModuleId;
  if (
    !host ||
    !moduleId ||
    bodyActiveModuleId.value !== moduleId ||
    !host.getElm()?.isConnected ||
    host.isDisconnectingOrReconnecting?.()
  ) {
    stopBodyModuleLivePollAction();
    return;
  }

  if (
    _bodyLivePollInFlight ||
    bodyLiveBusy.value ||
    bodyRunningActuatorId.value ||
    bodyScanBusy.value ||
    host.isActuatorBusy() ||
    !host.isEcuChannelReady()
  ) {
    if (
      token === _bodyLivePollToken &&
      bodyLivePollingActive.value &&
      !bodyLivePollingPaused.value
    ) {
      scheduleBodyLivePollTick(token, _bodyLivePollIntervalMs);
    }
    return;
  }

  const readPromise = readBodyModuleParamsAction(host, moduleId, { fromLivePoll: true });
  _bodyLivePollInFlight = readPromise;
  let ok = false;
  try {
    ok = await readPromise;
  } finally {
    if (_bodyLivePollInFlight === readPromise) {
      _bodyLivePollInFlight = null;
    }
  }

  if (token !== _bodyLivePollToken || !bodyLivePollingActive.value || bodyLivePollingPaused.value) {
    return;
  }
  if (
    bodyActiveModuleId.value !== moduleId ||
    !host.getElm()?.isConnected ||
    host.isDisconnectingOrReconnecting?.()
  ) {
    stopBodyModuleLivePollAction();
    return;
  }

  if (ok) {
    _bodyLivePollConsecutiveErrors = 0;
  } else {
    _bodyLivePollConsecutiveErrors += 1;
    if (_bodyLivePollConsecutiveErrors >= 3) {
      stopBodyModuleLivePollAction();
      host.showToast('Живой опрос блока остановлен после серии ошибок связи');
      return;
    }
  }

  scheduleBodyLivePollTick(token, _bodyLivePollIntervalMs);
}

export function startBodyModuleLivePollAction(
  host: DtcHost,
  moduleId: string,
  options?: { intervalMs?: number }
): boolean {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return false;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return false;
  }
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod || mod.paramCmds.length === 0) {
    return false;
  }

  if (
    bodyLivePollingActive.value &&
    !bodyLivePollingPaused.value &&
    _bodyLivePollModuleId === moduleId &&
    _bodyLivePollHost === host
  ) {
    return true;
  }

  stopBodyModuleLivePollAction();

  const rawInterval = options?.intervalMs ?? BODY_LIVE_POLL_INTERVAL_MS;
  _bodyLivePollIntervalMs = Math.max(50, Math.min(5000, Math.round(rawInterval)));
  _bodyLivePollHost = host;
  _bodyLivePollModuleId = moduleId;
  _bodyLivePollConsecutiveErrors = 0;
  const token = ++_bodyLivePollToken;
  const startTab = activeTab.value;
  const startedConnectedSignal = isConnected.value;

  batch(() => {
    bodyActiveModuleId.value = moduleId;
    bodyLivePollingActive.value = true;
    bodyLivePollingPaused.value = false;
    bodyLiveError.value = '';
  });

  _bodyLivePollWatchDispose = effect(() => {
    const tab = activeTab.value;
    const conn = isConnected.value;
    const activeId = bodyActiveModuleId.value;
    if (!bodyLivePollingActive.value) return;
    if (activeId !== moduleId || tab !== startTab || (startedConnectedSignal && !conn)) {
      stopBodyModuleLivePollAction();
    }
  });

  host.logSys('sys', `ACTION startBodyModuleLivePoll(${moduleId}, ${_bodyLivePollIntervalMs}ms)`);
  void runBodyLivePollTick(token);
  return true;
}

export function toggleBodyModuleLivePollAction(
  host: DtcHost,
  moduleId: string,
  options?: { intervalMs?: number }
): boolean {
  if (bodyLivePollingActive.value) {
    stopBodyModuleLivePollAction();
    return false;
  }
  return startBodyModuleLivePollAction(host, moduleId, options);
}

export function filterBodyModules(
  group: VazBodyGroup | 'ALL',
  bus: VazBodyBusFilter
): VazBodyModule[] {
  return VAZ_BODY_MODULES.filter((m) => {
    if (group !== 'ALL' && m.group !== group) return false;
    if (bus !== 'ALL' && m.bus !== bus) return false;
    return true;
  });
}

export function detectActiveEngineBus(host?: DtcHost | null): VazBodyBus | null {
  const proto = host?.getActiveProtocol?.();
  if (proto?.detectedBus) {
    if (/CAN/i.test(proto.detectedBus)) return 'CAN';
    if (/K[\s-]?LINE/i.test(proto.detectedBus)) return 'KLINE';
  }
  if (typeof proto?.isNativeKline === 'function') {
    if (proto.isNativeKline()) return 'KLINE';
  }
  const caps = proto?.capabilities || capabilities.value;
  if (caps?.canScan || caps?.udsScan) return 'CAN';
  if (caps?.vazBodyScan) return 'KLINE';
  return null;
}

export function syncBodyBusWithActiveEngine(host?: DtcHost | null): VazBodyBusFilter {
  if (bodyBusManuallyChosen.value || !isConnected.value) {
    return bodySelectedBus.value;
  }
  const detected = detectActiveEngineBus(host);
  if (!detected || bodySelectedBus.value === detected) {
    return bodySelectedBus.value;
  }
  const nextList = filterBodyModules(bodySelectedGroup.value, detected);
  batch(() => {
    bodySelectedBus.value = detected;
    if (nextList.length === 0) {
      bodySelectedGroup.value = 'ALL';
      const fallbackList = filterBodyModules('ALL', detected);
      if (fallbackList.length > 0) bodySelectedModuleId.value = fallbackList[0].id;
    } else if (!nextList.some((m) => m.id === bodySelectedModuleId.value)) {
      bodySelectedModuleId.value = nextList[0].id;
    }
  });
  return detected;
}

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

  stopBodyModuleLivePollAction();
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

  stopBodyModuleLivePollAction();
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

// ---------- Операции кузовных и CAN-блоков ----------

export function selectBodyGroupAction(group: VazBodyGroup | 'ALL'): void {
  bodySelectedGroup.value = group;
  let list = filterBodyModules(group, bodySelectedBus.value);
  if (list.length === 0 && bodySelectedBus.value !== 'ALL') {
    // Например, выбрана группа «КПП / Трансмиссия» (только CAN) при активном фильтре K-Line
    bodySelectedBus.value = 'ALL';
    bodyBusManuallyChosen.value = true;
    list = filterBodyModules(group, 'ALL');
  }
  if (list.length > 0 && !list.some((m) => m.id === bodySelectedModuleId.value)) {
    bodySelectedModuleId.value = list[0].id;
  }
}

export function selectBodyBusAction(bus: VazBodyBusFilter): void {
  batch(() => {
    bodyBusManuallyChosen.value = true;
    bodySelectedBus.value = bus;
    let list = filterBodyModules(bodySelectedGroup.value, bus);
    if (list.length === 0 && bodySelectedGroup.value !== 'ALL') {
      bodySelectedGroup.value = 'ALL';
      list = filterBodyModules('ALL', bus);
    }
    if (list.length > 0 && !list.some((m) => m.id === bodySelectedModuleId.value)) {
      bodySelectedModuleId.value = list[0].id;
    }
  });
}

export function selectBodyModuleAction(moduleId: string): void {
  bodySelectedModuleId.value = moduleId;
}

export async function scanBodyModulesAction(
  host: DtcHost,
  group?: VazBodyGroup,
  bus?: VazBodyBusFilter
): Promise<void> {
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
    host.showToast('Шина занята другой операцией, подождите');
    return;
  }

  const effectiveBus: VazBodyBusFilter =
    bus ??
    (bodyBusManuallyChosen.value
      ? bodySelectedBus.value
      : (detectActiveEngineBus(host) ?? bodySelectedBus.value));
  const busLabel =
    effectiveBus === 'CAN' ? 'CAN 11-bit' : effectiveBus === 'KLINE' ? 'K-Line' : 'K-Line + CAN';

  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  bodyScanBusy.value = true;
  bodyScanStatus.value = group
    ? `Сканирование группы «${group}» (${busLabel})...`
    : `Сканирование блоков (${busLabel})...`;
  host.logSys('sys', `ACTION scanBodyModules(group=${group || 'ALL'}, bus=${effectiveBus})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    await ensureDtcCatalogLoaded();
    const results = await VazBodyScanner.scanAllBodyModules(elm, {
      ...(group ? { group } : {}),
      bus: effectiveBus
    });
    batch(() => {
      bodyScanResults.value = results;
      bodyScanStatus.value =
        results.length > 0
          ? `Найдено блоков (${busLabel}): ${results.length}`
          : `Блоки на выбранных адресах (${busLabel}) не ответили`;
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    bodyScanStatus.value = `Ошибка сканирования: ${msg}`;
    host.showToast(`Ошибка сканера блоков: ${msg}`);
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
    host.showToast('Шина занята другой операцией, подождите');
    return null;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) {
    host.showToast(`Неизвестный блок: ${moduleId}`);
    return null;
  }

  const addrLabel = VazBodyScanner.getModuleAddressLabel(mod);
  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  bodyScanBusy.value = true;
  bodyScanStatus.value = `Подключение к «${mod.shortName}» (${addrLabel})...`;
  host.logSys('sys', `ACTION connectSingleBodyModule(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    await ensureDtcCatalogLoaded();
    const res = await VazBodyScanner.readBodyModuleDtc(elm, moduleId);
    if (!res.online) {
      bodyScanStatus.value = `Блок «${mod.shortName}» (${addrLabel}) не ответил`;
      host.showToast(`Блок «${mod.shortName}» не ответил (${addrLabel})`);
      return res;
    }

    const prev = bodyScanResults.value.filter((item) => item.module.id !== moduleId);
    batch(() => {
      bodyScanResults.value = [res, ...prev];
      bodyScanStatus.value = `Подключено: ${mod.shortName} (${addrLabel}, DTC: ${res.dtcs.length})`;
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

  stopBodyModuleLivePollAction();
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

export async function readBodyModuleParamsAction(
  host: DtcHost,
  moduleId: string,
  options?: { fromLivePoll?: boolean }
): Promise<boolean> {
  const fromLivePoll = Boolean(options?.fromLivePoll);
  const elm = host.getElm();
  if (!elm?.isConnected) {
    if (!fromLivePoll) host.showToast('Сначала подключитесь к адаптеру');
    return false;
  }
  if (!host.isEcuChannelReady()) {
    if (!fromLivePoll) host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return false;
  }
  if (host.isActuatorBusy() || bodyLiveBusy.value) {
    if (!fromLivePoll) host.showToast('Шина занята другой операцией, подождите');
    return false;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return false;

  host.beginBusyOperation();
  batch(() => {
    bodyActiveModuleId.value = moduleId;
    bodyLiveBusy.value = true;
    if (!fromLivePoll) {
      bodyLiveError.value = '';
    }
  });
  if (!fromLivePoll) {
    host.logSys('sys', `ACTION readBodyModuleParams(${moduleId})`);
  }
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const live = await VazBodyScanner.readBodyModuleParams(elm, moduleId);
    batch(() => {
      bodyLiveData.value = live;
      bodyLiveError.value = '';
    });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    bodyLiveError.value = msg;
    if (!fromLivePoll) {
      host.showToast(`Ошибка чтения параметров: ${msg}`);
    }
    return false;
  } finally {
    bodyLiveBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export function openBodyModuleDetailsAction(host: DtcHost, moduleId: string): void {
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return;
  if (bodyActiveModuleId.value !== moduleId) {
    stopBodyModuleLivePollAction();
  }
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
  stopBodyModuleLivePollAction();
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
  if (bodyRunningActuatorId.value || (host.isActuatorBusy() && !_bodyLivePollInFlight)) {
    host.showToast('Шина занята выполнением другой команды, подождите');
    return false;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  const action = mod?.actuators.find((a) => a.id === actuatorId);
  if (!mod || !action) return false;

  let pausedLivePoll = false;
  if (bodyLivePollingActive.value) {
    if (_bodyLivePollModuleId === moduleId) {
      pausedLivePoll = pauseBodyModuleLivePoll();
    } else {
      stopBodyModuleLivePollAction();
    }
  }

  let confirmed = false;
  try {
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
      confirmed = true;
    } else {
      const okConfirm = await host.showConfirm(
        `Выполнить тест ИМ «${action.label}» (${mod.shortName})?\n\nВыполнять строго на стоянке автомобиля (скорость 0 км/ч).`,
        {
          title: `ИМ блока: ${mod.shortName}`,
          confirmText: 'Запустить',
          danger: false
        }
      );
      if (!okConfirm) return false;
      confirmed = true;
    }

    if (_bodyLivePollInFlight) {
      await _bodyLivePollInFlight.catch(() => {});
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
  } finally {
    if (pausedLivePoll && (confirmed || bodyLivePollingActive.value)) {
      resumeBodyModuleLivePoll();
    }
  }
}

export function resetDtcFeatureState(): void {
  stopBodyModuleLivePollAction();
  batch(() => {
    dtcViewMode.value = 'idle';
    dtcCodes.value = [];
    dtcCleanTitle.value = 'Ошибок в ЭБУ не обнаружено';
    dtcCleanSubtitle.value = 'Память неисправностей чиста, все цепи исправны';
    dtcErrorMessage.value = '';
    bodySelectedBus.value = 'ALL';
    bodyBusManuallyChosen.value = false;
    bodyScanBusy.value = false;
    bodyScanResults.value = [];
    bodyScanStatus.value = '';
    bodyActiveModuleId.value = null;
    bodyLiveData.value = null;
    bodyLiveBusy.value = false;
    bodyLiveError.value = '';
    bodyLivePollingActive.value = false;
    bodyLivePollingPaused.value = false;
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
  bodySelectedBus,
  bodyBusManuallyChosen,
  bodySelectedModuleId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodyActiveModuleId,
  bodyLiveData,
  bodyLiveBusy,
  bodyLiveError,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyRunningActuatorId,
  resetDtcErrorToIdle,
  readDtcAction,
  clearDtcAction,
  filterBodyModules,
  detectActiveEngineBus,
  syncBodyBusWithActiveEngine,
  selectBodyGroupAction,
  selectBodyBusAction,
  selectBodyModuleAction,
  scanBodyModulesAction,
  connectSingleBodyModuleAction,
  clearBodyModuleDtcAction,
  openBodyModuleDetailsAction,
  closeBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction,
  toggleBodyModuleLivePollAction,
  runBodyModuleActuatorAction,
  resetDtcFeatureState
};
