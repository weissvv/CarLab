/**
 * Подстор кузовных и CAN-блоков (ВАЗ / LADA):
 *  - сканирование, подключение, сброс DTC блоков;
 *  - живой опрос параметров (`start/stop/toggleBodyModuleLivePollAction`);
 *  - запуск исполнительных механизмов кузовных блоков.
 */

import { batch, effect, signal } from '@preact/signals';
import { ensureDtcCatalogLoaded } from '../../core/dtc-catalog';
import {
  VAZ_BODY_MODULES,
  type VazBodyBus,
  type VazBodyBusFilter,
  VazBodyFrameParsers,
  type VazBodyGroup,
  type VazBodyLiveData,
  type VazBodyModule,
  VazBodyScanner,
  type VazBodyScanResult
} from '../../core/protocols/vaz-body-modules';
import { activeTab, capabilities, isConnected } from '../../state/session';
import {
  bcmConfigBusy,
  bodyLiveBusy,
  bodyScanBusy,
  closeEngineKlineBeforeBodyOp,
  type DtcHost,
  restoreEngineChannelAfterBodyOp,
  transServiceBusy
} from './shared';

export const bodySelectedGroup = signal<VazBodyGroup | 'ALL'>('ALL');
export const bodySelectedBus = signal<VazBodyBusFilter>('ALL');
export const bodyBusManuallyChosen = signal<boolean>(false);
export const bodySelectedModuleId = signal<string>(VAZ_BODY_MODULES[0]?.id || 'eps_30');
export const bodyScanResults = signal<VazBodyScanResult[]>([]);
export const bodyScanStatus = signal<string>('');
export const bodyActiveModuleId = signal<string | null>(null);
export const bodyParamGroupId = signal<string | null>(null);
export const bodyLiveData = signal<VazBodyLiveData | null>(null);
export const BODY_LIVE_POLL_INTERVAL_MS = 400;
export const BODY_TESTER_PRESENT_INTERVAL_MS = 1500;

export const bodyLiveError = signal<string>('');
export const bodyLivePollingActive = signal<boolean>(false);
export const bodyLivePollingPaused = signal<boolean>(false);
export const bodyRunningActuatorId = signal<string | null>(null);

let _bodyLivePollTimer: ReturnType<typeof setTimeout> | null = null;
let _bodyTesterPresentTimer: ReturnType<typeof setTimeout> | null = null;
let _bodyTesterPresentInFlight: Promise<void> | null = null;
let _bodyLivePollToken = 0;
let _bodyLivePollHost: DtcHost | null = null;
let _bodyLivePollModuleId: string | null = null;
let _bodyLivePollIntervalMs = BODY_LIVE_POLL_INTERVAL_MS;
let _bodyLivePollInFlight: Promise<boolean> | null = null;
let _bodyLivePollWatchDispose: (() => void) | null = null;
let _bodyLivePollConsecutiveErrors = 0;
let _bodyLiveOpSeq = 0;

// Удержание одной открытой сессии кузовного блока между тиками живого опроса:
// закрытие (`82` + `AT PC`) и восстановление канала ДВС выполняются ровно 1 раз при остановке/паузе.
let _bodyLiveSessionOpen = false;
let _bodyLiveSessionAcquired = false;
let _bodyLiveSessionModuleId: string | null = null;
let _bodyLiveSessionHost: DtcHost | null = null;
let _bodyLiveSessionPrevPolling = false;
let _bodyLiveSessionClosing: Promise<void> | null = null;

export function invalidateBodyLiveRequests(): void {
  _bodyLiveOpSeq += 1;
}

function clearBodyLivePollTimer(): void {
  if (_bodyLivePollTimer !== null) {
    clearTimeout(_bodyLivePollTimer);
    _bodyLivePollTimer = null;
  }
}

function clearBodyTesterPresentTimer(): void {
  if (_bodyTesterPresentTimer !== null) {
    clearTimeout(_bodyTesterPresentTimer);
    _bodyTesterPresentTimer = null;
  }
}

function needsBodyTesterPresent(moduleId: string | null): boolean {
  if (!moduleId) return false;
  const mod = VazBodyScanner.getModuleById(moduleId);
  return Boolean(mod?.sds && mod?.tp);
}

function scheduleBodyTesterPresent(host: DtcHost, moduleId: string, token: number): void {
  clearBodyTesterPresentTimer();
  if (!_bodyLiveSessionOpen || _bodyLiveSessionModuleId !== moduleId) return;
  if (!needsBodyTesterPresent(moduleId)) return;

  _bodyTesterPresentTimer = setTimeout(() => {
    _bodyTesterPresentTimer = null;
    if (!_bodyLiveSessionOpen || _bodyLiveSessionModuleId !== moduleId) return;
    if (!bodyLivePollingActive.value || bodyActiveModuleId.value !== moduleId) return;
    const isPaused = bodyLivePollingPaused.value;
    const isLongPollWait =
      !isPaused &&
      token === _bodyLivePollToken &&
      _bodyLivePollIntervalMs > BODY_TESTER_PRESENT_INTERVAL_MS;
    if (!isPaused && !isLongPollWait) return;

    const elm = host.getElm();
    if (!elm?.isConnected || host.isDisconnectingOrReconnecting?.()) return;
    if (bodyLiveBusy.value || _bodyLivePollInFlight || bodyRunningActuatorId.value) {
      scheduleBodyTesterPresent(host, moduleId, token);
      return;
    }

    const tpPromise = VazBodyScanner.sendTesterPresentInSession(elm, moduleId)
      .then(() => undefined)
      .catch(() => undefined);
    _bodyTesterPresentInFlight = tpPromise;
    void tpPromise.finally(() => {
      if (_bodyTesterPresentInFlight === tpPromise) {
        _bodyTesterPresentInFlight = null;
      }
      if (
        _bodyLiveSessionOpen &&
        _bodyLiveSessionModuleId === moduleId &&
        bodyLivePollingActive.value &&
        (bodyLivePollingPaused.value ||
          (token === _bodyLivePollToken &&
            _bodyLivePollIntervalMs > BODY_TESTER_PRESENT_INTERVAL_MS))
      ) {
        scheduleBodyTesterPresent(host, moduleId, token);
      }
    });
  }, BODY_TESTER_PRESENT_INTERVAL_MS);
}

function disposeBodyLivePollWatch(): void {
  if (_bodyLivePollWatchDispose) {
    _bodyLivePollWatchDispose();
    _bodyLivePollWatchDispose = null;
  }
}

function releaseBodyLiveSession(): Promise<void> {
  clearBodyTesterPresentTimer();
  if (!_bodyLiveSessionAcquired && !_bodyLiveSessionOpen && !_bodyLiveSessionHost) {
    return _bodyLiveSessionClosing ?? Promise.resolve();
  }
  const host = _bodyLiveSessionHost;
  const moduleId = _bodyLiveSessionModuleId;
  const prevPolling = _bodyLiveSessionPrevPolling;
  const wasOpen = _bodyLiveSessionOpen;
  const wasAcquired = _bodyLiveSessionAcquired;

  _bodyLiveSessionOpen = false;
  _bodyLiveSessionAcquired = false;
  _bodyLiveSessionModuleId = null;
  _bodyLiveSessionHost = null;
  _bodyLiveSessionPrevPolling = false;

  const prevClosing = _bodyLiveSessionClosing;
  const inFlight = _bodyLivePollInFlight;
  const tpInFlight = _bodyTesterPresentInFlight;

  const closePromise = (async () => {
    if (prevClosing) await prevClosing.catch(() => {});
    if (inFlight) await inFlight.catch(() => {});
    if (tpInFlight) await tpInFlight.catch(() => {});
    const elm = host?.getElm();
    try {
      if (wasOpen && elm?.isConnected && moduleId) {
        await VazBodyScanner.closeBodySession(elm, moduleId).catch(() => {});
      }
    } finally {
      if (wasAcquired && host) {
        const restored = await restoreEngineChannelAfterBodyOp(host);
        await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
      }
    }
  })();

  _bodyLiveSessionClosing = closePromise;
  void closePromise.finally(() => {
    if (_bodyLiveSessionClosing === closePromise) {
      _bodyLiveSessionClosing = null;
    }
  });
  return closePromise;
}

export function isBodyLiveSessionAcquired(): boolean {
  return _bodyLiveSessionAcquired || Boolean(_bodyLiveSessionClosing);
}

export async function waitForBodyLiveSessionClose(): Promise<void> {
  if (_bodyLiveSessionClosing) {
    await _bodyLiveSessionClosing.catch(() => {});
  }
}

export async function stopAndWaitBodyModuleLivePoll(): Promise<void> {
  stopBodyModuleLivePollAction();
  await waitForBodyLiveSessionClose();
}

export function stopBodyModuleLivePollAction(): void {
  _bodyLivePollToken += 1;
  clearBodyLivePollTimer();
  clearBodyTesterPresentTimer();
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
  void releaseBodyLiveSession();
}

function pauseBodyModuleLivePoll(options?: { keepSessionOpen?: boolean }): boolean {
  if (!bodyLivePollingActive.value) return false;
  const token = ++_bodyLivePollToken;
  clearBodyLivePollTimer();
  clearBodyTesterPresentTimer();
  bodyLivePollingPaused.value = true;
  if (
    options?.keepSessionOpen &&
    _bodyLiveSessionOpen &&
    _bodyLiveSessionHost &&
    _bodyLiveSessionModuleId &&
    needsBodyTesterPresent(_bodyLiveSessionModuleId)
  ) {
    scheduleBodyTesterPresent(_bodyLiveSessionHost, _bodyLiveSessionModuleId, token);
  } else {
    void releaseBodyLiveSession();
  }
  return true;
}

function scheduleBodyLivePollTick(token: number, delayMs: number): void {
  clearBodyLivePollTimer();
  if (
    delayMs > BODY_TESTER_PRESENT_INTERVAL_MS &&
    _bodyLiveSessionOpen &&
    _bodyLiveSessionHost &&
    _bodyLiveSessionModuleId &&
    needsBodyTesterPresent(_bodyLiveSessionModuleId)
  ) {
    scheduleBodyTesterPresent(_bodyLiveSessionHost, _bodyLiveSessionModuleId, token);
  } else {
    clearBodyTesterPresentTimer();
  }
  _bodyLivePollTimer = setTimeout(() => {
    _bodyLivePollTimer = null;
    clearBodyTesterPresentTimer();
    void runBodyLivePollTick(token);
  }, delayMs);
}

function resumeBodyModuleLivePoll(): void {
  if (!bodyLivePollingActive.value || !bodyLivePollingPaused.value) return;
  clearBodyTesterPresentTimer();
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
    transServiceBusy.value ||
    bcmConfigBusy.value ||
    (host.isActuatorBusy() && !_bodyLiveSessionAcquired) ||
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

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) {
    stopBodyModuleLivePollAction();
    return;
  }

  const effectiveGroupId =
    mod.paramGroups && mod.paramGroups.length > 0
      ? bodyParamGroupId.value &&
        (bodyParamGroupId.value === 'ALL' ||
          mod.paramGroups.some((g) => g.id === bodyParamGroupId.value))
        ? bodyParamGroupId.value
        : mod.defaultParamGroupId || mod.paramGroups[0].id
      : undefined;

  const isCancelled = () =>
    token !== _bodyLivePollToken || !bodyLivePollingActive.value || bodyLivePollingPaused.value;

  const tickPromise = (async (): Promise<boolean> => {
    clearBodyTesterPresentTimer();
    await waitForBodyLiveSessionClose();
    if (_bodyTesterPresentInFlight) {
      await _bodyTesterPresentInFlight.catch(() => {});
    }
    if (isCancelled()) return false;
    const elm = host.getElm();
    if (!elm?.isConnected || host.isDisconnectingOrReconnecting?.()) return false;

    const myOpSeq = ++_bodyLiveOpSeq;
    batch(() => {
      if (effectiveGroupId && bodyParamGroupId.value !== effectiveGroupId) {
        bodyParamGroupId.value = effectiveGroupId;
      }
      bodyLiveBusy.value = true;
    });

    try {
      if (!_bodyLiveSessionAcquired) {
        _bodyLiveSessionAcquired = true;
        _bodyLiveSessionHost = host;
        _bodyLiveSessionModuleId = moduleId;
        _bodyLiveSessionPrevPolling = host.isPollingOrShouldBeConnected();
        host.beginBusyOperation();
        await host.stopPolling();
        await closeEngineKlineBeforeBodyOp(host);
      }
      if (isCancelled()) return false;

      if (!_bodyLiveSessionOpen) {
        await VazBodyScanner.openBodySession(elm, moduleId);
        if (isCancelled() || myOpSeq !== _bodyLiveOpSeq) {
          await VazBodyScanner.closeBodySession(elm, moduleId).catch(() => {});
          return false;
        }
        _bodyLiveSessionOpen = true;
      }

      const live = await VazBodyScanner.readBodyModuleParamsInSession(elm, moduleId, {
        ...(effectiveGroupId ? { paramGroupId: effectiveGroupId } : {}),
        strictBusCheck: true
      });
      if (isCancelled() || myOpSeq !== _bodyLiveOpSeq || bodyActiveModuleId.value !== moduleId) {
        return false;
      }
      batch(() => {
        bodyLiveData.value = live;
        bodyLiveError.value = '';
      });
      return true;
    } catch (err) {
      if (_bodyLiveSessionOpen && elm.isConnected) {
        _bodyLiveSessionOpen = false;
        await VazBodyScanner.closeBodySession(elm, moduleId).catch(() => {});
      }
      if (myOpSeq === _bodyLiveOpSeq && bodyActiveModuleId.value === moduleId) {
        bodyLiveError.value = err instanceof Error ? err.message : String(err);
      }
      return false;
    } finally {
      if (myOpSeq === _bodyLiveOpSeq) {
        bodyLiveBusy.value = false;
      }
    }
  })();

  _bodyLivePollInFlight = tickPromise;
  let ok = false;
  try {
    ok = await tickPromise;
  } finally {
    if (_bodyLivePollInFlight === tickPromise) {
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
    host.showToast('Идёт подключение к автомобилю, подождите');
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
    host.showToast('Идёт подключение к автомобилю, подождите');
    return;
  }
  if ((host.isActuatorBusy() && !isBodyLiveSessionAcquired()) || bodyScanBusy.value) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return;
  }

  const effectiveBus: VazBodyBusFilter =
    bus ??
    (bodyBusManuallyChosen.value
      ? bodySelectedBus.value
      : (detectActiveEngineBus(host) ?? bodySelectedBus.value));
  const busLabel =
    effectiveBus === 'CAN' ? 'CAN' : effectiveBus === 'KLINE' ? 'K-Line' : 'K-Line + CAN';

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || bodyScanBusy.value) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return;
  }
  host.beginBusyOperation();
  bodyScanBusy.value = true;
  bodyScanStatus.value = group
    ? `Поиск блоков в группе «${group}» (${busLabel})...`
    : `Поиск блоков (${busLabel})...`;
  host.logSys('sys', `ACTION scanBodyModules(group=${group || 'ALL'}, bus=${effectiveBus})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  await closeEngineKlineBeforeBodyOp(host);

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
          : `Блоки (${busLabel}) не ответили`;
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
    host.showToast('Идёт подключение к автомобилю, подождите');
    return null;
  }
  if ((host.isActuatorBusy() && !isBodyLiveSessionAcquired()) || bodyScanBusy.value) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) {
    host.showToast(`Неизвестный блок: ${moduleId}`);
    return null;
  }

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || bodyScanBusy.value) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return null;
  }
  host.beginBusyOperation();
  bodyScanBusy.value = true;
  bodyScanStatus.value = `Подключение к «${mod.shortName}»...`;
  host.logSys('sys', `ACTION connectSingleBodyModule(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  await closeEngineKlineBeforeBodyOp(host);

  try {
    await ensureDtcCatalogLoaded();
    const res = await VazBodyScanner.readBodyModuleDtc(elm, moduleId);
    if (!res.online) {
      bodyScanStatus.value = `Блок «${mod.shortName}» не ответил`;
      host.showToast(`Блок «${mod.shortName}» не ответил`);
      return res;
    }

    const prev = bodyScanResults.value.filter(
      (item) => item.module.id !== moduleId && item.module.id !== res.module.id
    );
    batch(() => {
      bodyScanResults.value = [res, ...prev];
      bodyScanStatus.value = res.dtcError
        ? `Подключено: ${res.module.shortName} (${res.dtcError})`
        : `Подключено: ${res.module.shortName} (ошибок: ${res.dtcs.length})`;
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
  if (
    !elm?.isConnected ||
    !host.isEcuChannelReady() ||
    (host.isActuatorBusy() && !isBodyLiveSessionAcquired())
  ) {
    return;
  }
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return;

  const confirmed = await host.showConfirm(`Сбросить ошибки в блоке «${mod.name}»?`, {
    title: 'Сброс ошибок блока',
    confirmText: 'Сбросить',
    danger: true
  });
  if (!confirmed) return;
  if (!host.isEcuChannelReady() || (host.isActuatorBusy() && !isBodyLiveSessionAcquired())) return;

  await stopAndWaitBodyModuleLivePoll();
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;
  host.beginBusyOperation();
  bodyScanBusy.value = true;
  host.logSys('sys', `ACTION clearBodyModuleDtc(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  await closeEngineKlineBeforeBodyOp(host);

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
    host.showToast(`Ошибка сброса ошибок: ${msg}`);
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
    if (!fromLivePoll) host.showToast('Идёт подключение к автомобилю, подождите');
    return false;
  }
  if (
    (host.isActuatorBusy() && !isBodyLiveSessionAcquired()) ||
    (bodyLiveBusy.value && !bodyLivePollingActive.value) ||
    transServiceBusy.value ||
    bcmConfigBusy.value
  ) {
    if (!fromLivePoll) host.showToast('Адаптер занят другой операцией, подождите');
    return false;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return false;

  const effectiveGroupId =
    mod.paramGroups && mod.paramGroups.length > 0
      ? bodyParamGroupId.value &&
        (bodyParamGroupId.value === 'ALL' ||
          mod.paramGroups.some((g) => g.id === bodyParamGroupId.value))
        ? bodyParamGroupId.value
        : mod.defaultParamGroupId || mod.paramGroups[0].id
      : undefined;

  if (!fromLivePoll && bodyLivePollingActive.value) {
    await stopAndWaitBodyModuleLivePoll();
  } else {
    await waitForBodyLiveSessionClose();
  }
  if (!host.isEcuChannelReady() || host.isActuatorBusy() || bodyLiveBusy.value) {
    if (!fromLivePoll) host.showToast('Адаптер занят другой операцией, подождите');
    return false;
  }
  const myOpSeq = ++_bodyLiveOpSeq;
  host.beginBusyOperation();
  batch(() => {
    bodyActiveModuleId.value = moduleId;
    if (effectiveGroupId && bodyParamGroupId.value !== effectiveGroupId) {
      bodyParamGroupId.value = effectiveGroupId;
    }
    bodyLiveBusy.value = true;
    if (!fromLivePoll) {
      bodyLiveError.value = '';
    }
  });
  if (!fromLivePoll) {
    host.logSys(
      'sys',
      `ACTION readBodyModuleParams(${moduleId}${effectiveGroupId ? `, group=${effectiveGroupId}` : ''})`
    );
  }
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  await closeEngineKlineBeforeBodyOp(host);

  try {
    const live = await VazBodyScanner.readBodyModuleParams(elm, moduleId, {
      ...(effectiveGroupId ? { paramGroupId: effectiveGroupId } : {})
    });
    if (myOpSeq !== _bodyLiveOpSeq || bodyActiveModuleId.value !== moduleId) {
      return false;
    }
    batch(() => {
      bodyLiveData.value = live;
      bodyLiveError.value = '';
    });
    return true;
  } catch (err) {
    if (myOpSeq !== _bodyLiveOpSeq || bodyActiveModuleId.value !== moduleId) {
      return false;
    }
    const msg = err instanceof Error ? err.message : String(err);
    bodyLiveError.value = msg;
    if (!fromLivePoll) {
      host.showToast(`Ошибка чтения параметров: ${msg}`);
    }
    return false;
  } finally {
    if (myOpSeq === _bodyLiveOpSeq) {
      bodyLiveBusy.value = false;
    }
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export function selectBodyParamGroupAction(host: DtcHost, moduleId: string, groupId: string): void {
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod?.paramGroups?.length) return;
  bodyParamGroupId.value = groupId;

  // Для АКПП Jatco все 56 параметров уже находятся в одном кадре `2101` — перепарсиваем мгновенно без запроса на шину
  const currentLive = bodyLiveData.value;
  if (
    mod.parserKind === 'at_jatco_can' &&
    currentLive &&
    currentLive.moduleId === moduleId &&
    currentLive.rawFrames['2101']
  ) {
    const reparsed = VazBodyFrameParsers.parseForModule(mod, currentLive.rawFrames, groupId);
    bodyLiveData.value = {
      ...currentLive,
      paramGroupId: groupId,
      params: reparsed
    };
    return;
  }

  if (
    host.getElm()?.isConnected &&
    host.isEcuChannelReady() &&
    !bodyLivePollingActive.value &&
    !bodyLiveBusy.value &&
    !transServiceBusy.value
  ) {
    void readBodyModuleParamsAction(host, moduleId);
  }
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
    host.showToast('Идёт подключение к автомобилю, подождите');
    return false;
  }
  if (
    bodyRunningActuatorId.value ||
    (host.isActuatorBusy() && !_bodyLivePollInFlight && !_bodyLiveSessionAcquired)
  ) {
    host.showToast('Адаптер занят выполнением другой команды, подождите');
    return false;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  const action = mod?.actuators.find((a) => a.id === actuatorId);
  if (!mod || !action) return false;

  let pausedLivePoll = false;
  if (bodyLivePollingActive.value) {
    if (_bodyLivePollModuleId === moduleId) {
      pausedLivePoll = pauseBodyModuleLivePoll({
        keepSessionOpen: needsBodyTesterPresent(moduleId)
      });
    } else {
      stopBodyModuleLivePollAction();
    }
  }

  let confirmed = false;
  try {
    if (action.requiresDoubleParkingWarning) {
      const firstConfirm = await host.showConfirm(
        `ВНИМАНИЕ (шаг 1 из 2)! Проверка «${action.label}» управляет гидравликой и насосом АБС.\n\nВыполнять СТРОГО на стоянке (0 км/ч) на ровной площадке с затянутым ручником! Продолжить?`,
        {
          title: 'Опасный тест АБС — проверка стоянки (1/2)',
          confirmText: 'Авто стоит (0 км/ч)',
          danger: true
        }
      );
      if (!firstConfirm) return false;

      const secondConfirm = await host.showConfirm(
        `Подтверждение (2 из 2): автомобиль полностью неподвижен (0 км/ч), дорога свободна, запустить «${action.label}»?`,
        {
          title: 'Повторное подтверждение теста АБС (2/2)',
          confirmText: 'Запустить тест АБС',
          danger: true
        }
      );
      if (!secondConfirm) return false;
      confirmed = true;
    } else {
      const okConfirm = await host.showConfirm(
        `Выполнить проверку «${action.label}» (${mod.shortName})?\n\nВыполнять строго на стоянке автомобиля (скорость 0 км/ч).`,
        {
          title: `Проверка механизма: ${mod.shortName}`,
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
    if (_bodyLiveSessionOpen || _bodyLiveSessionAcquired) {
      await releaseBodyLiveSession();
    }
    await waitForBodyLiveSessionClose();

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
          'Невозможно проверить текущую скорость автомобиля. Проверка механизмов заблокирована в целях безопасности.';
        return false;
      }
      const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false });
      if (!fresh || !Number.isFinite(fresh.speed)) {
        pendingAlert =
          'Не удалось проверить текущую скорость автомобиля (нет ответа от блока двигателя). Проверка механизмов заблокирована в целях безопасности.';
        return false;
      }
      if (fresh.speed !== 0) {
        pendingAlert =
          'Проверка механизмов заблокирована: автомобиль в движении (скорость > 0 км/ч)!';
        return false;
      }

      await closeEngineKlineBeforeBodyOp(host);
      const res = await VazBodyScanner.runBodyModuleActuator(elm, moduleId, actuatorId, {
        speed: fresh.speed
      });
      ok = res.ok;
      host.showToast(
        res.ok
          ? `Проверка «${action.label}» выполнена`
          : `Команда проверки «${action.label}» отправлена (без явного подтверждения)`
      );
      return ok;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pendingAlert = `Ошибка проверки «${action.label}»: ${msg}`;
      return false;
    } finally {
      bodyRunningActuatorId.value = null;
      const restored = await restoreEngineChannelAfterBodyOp(host);
      await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
      if (pendingAlert) {
        host.showAlert(pendingAlert, { title: `Проверка механизма: ${mod.shortName}` });
      }
    }
  } finally {
    if (pausedLivePoll && (confirmed || bodyLivePollingActive.value)) {
      resumeBodyModuleLivePoll();
    }
  }
}
