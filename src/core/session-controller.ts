/**
 * Главный платформо-независимый контроллер диагностической сессии CarLab.
 * Управляет подключением, циклом опроса, переключением профилей и вкладок,
 * мьютексом шины и записью поездок без прямой зависимости от DOM/Preact/Capacitor.
 */

import type { RawCommandLogger } from '../storage/raw-logger';
import type { TripLogger, TripMeta } from '../storage/trip-logger';
import { getActiveElmOptions, subscribeElmOptions } from './elm-options';
import { normalizeFuelCalcConfig } from './fuel-calculator';
import { BaseProtocol } from './protocols/base';
import type { ItelmaM73Protocol } from './protocols/m73';
import { handleDisconnectedStateImpl, toggleConnectionImpl } from './session-connect';
import {
  finishBusyOperation,
  getCoreBusRestoreCmds,
  readFresh2101ForSafety,
  reinitAfterTerminal,
  restoreTerminalBusConfig,
  tryFastKlineReinit,
  verifyBleChipAlive
} from './session-kline-recovery';
import {
  resumeFromNativeBackground,
  shouldArmNativeBg,
  syncNativeBgConfig
} from './session-native-bg';
import { checkPendingNativeBackgroundLogs } from './session-native-recovery';
import { runNativeStreamSession } from './session-native-stream';
import { type GenericTripFuelTracker, runPollLoop, updateGenericTripFuel } from './session-polling';
import {
  handleUnexpectedDisconnectImpl,
  handleVisibilityChangeImpl,
  handleWindowFocusImpl,
  performSilentReconnectImpl
} from './session-reconnect';
import {
  type ActiveRegulatorState,
  APP_VERSION,
  type BgKeeperAdapter,
  type EngineParams,
  type NativeBridgeAdapter,
  type SessionBannerLevel,
  type SessionControllerDeps,
  type SessionInternalContext,
  type SessionLinkHealth,
  type SessionProtocolLike,
  type SessionTabId,
  type SessionUiCallbacks,
  type StreamableElmTransport,
  type WakeLockAdapter
} from './session-types';
import type { CustomPidDef, TelemetryData, VehicleProfile } from './types';
import type { VehicleProfileManager } from './vehicle-profiles';

const ENGINE_PARAMS_STORAGE_KEY = 'carlab_engine_params_v1';
const NATIVE_BG_AUDIO_KEY = 'm73_native_bg_audio';

const DEFAULT_FALLBACK_PROFILE: VehicleProfile = {
  id: 'vaz_m73',
  name: 'ВАЗ / LADA — Итэлма / Автэл М73',
  shortBadge: 'М73',
  protocolType: 'm73'
};

export class SessionController implements SessionInternalContext {
  elm: StreamableElmTransport;
  m73: ItelmaM73Protocol;
  protocol: SessionProtocolLike;
  profileManager: VehicleProfileManager | null;
  activeProfile: VehicleProfile;
  logger: TripLogger;
  rawLogger: RawCommandLogger;
  wakeLockMgr: WakeLockAdapter;
  bgKeeper: BgKeeperAdapter;
  nativeBridge: NativeBridgeAdapter | null;
  isNativeApp: boolean;
  nativePlatform: string;
  callbacks: SessionUiCallbacks;
  engineParams: EngineParams;

  currentTab: SessionTabId = 'tab-dashboard';
  peakRpm = 0;
  isPolling = false;
  connecting = false;
  _cancellingConnect = false;
  _disconnecting = false;
  _resettingEcu = false;
  _connectSeq = 0;
  _hadConnectedSession = false;
  _connectedAt = 0;
  pollPromise: Promise<void> | null = null;

  userExplicitDisconnect = false;
  isReconnecting = false;
  shouldBeConnected = false;
  needsReconnectOnVisible = false;
  _hiddenAt = 0;
  _resumeBgRecoveryPending = false;
  _needsAtSt10Restore = false;

  _nativeBgActive = false;
  _nativeBgPendingResume = false;
  _nativeBgSeq = 0;
  _nativeBgAudioEnabled = true;
  _nativeSuffixSynced = false;
  _lastSyncedNativeSuffix: boolean | null = null;
  _nativeResumePromise: Promise<void> | null = null;
  _pollWasInNativeBg = false;
  _bgPauseWaitResolve: (() => void) | null = null;
  _nativeStreamWake: ((payload?: unknown) => void) | null = null;
  _nativeStreamUnsupported = false;

  isActuatorBusy = false;
  _cancelRegulatorRequested = false;
  _forceRegulatorSend = false;
  _regHoldFailCount = 0;
  _pendingReleases = new Set<string>();
  activeRegulator: ActiveRegulatorState | null = null;

  _lastManualTerminalAt = 0;
  _terminalDirtySession = false;
  _terminalNeedsFullReinit = false;
  _deferredTerminalReinit = false;
  _deferredTerminalRestore = false;
  _lastTerminalHeaderCmd: string | null = null;

  _stoppingLog = false;
  _retryingUnsavedTrip = false;
  lastAutoSavedTrip: TripMeta | null = null;
  onReleaseRegulatorRequest: ((key: ActiveRegulatorState['key']) => void) | null = null;

  private _storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  private _getVisibilityState: () => 'visible' | 'hidden';
  private _delayFn: (ms: number) => Promise<void>;
  private _tripFuelTracker: GenericTripFuelTracker = { lastTs: 0, distKm: 0, liters: 0 };
  private _linkHealth: SessionLinkHealth = 'ok';
  private _lastPageHideAt = 0;
  private _profileSwitchSeq = 0;
  private _unsubscribeElmOptions: (() => void) | null = null;

  constructor(deps: SessionControllerDeps) {
    this.elm = deps.elm;
    this.m73 = deps.m73;
    this.profileManager = deps.profileManager;
    this.logger = deps.logger;
    this.rawLogger = deps.rawLogger;
    this.wakeLockMgr = deps.wakeLockMgr;
    this.bgKeeper = deps.bgKeeper;
    this.nativeBridge = deps.nativeBridge ?? null;
    this.isNativeApp = Boolean(deps.isNativeApp);
    this.nativePlatform = deps.nativePlatform || (this.isNativeApp ? 'ios' : 'web');
    this.callbacks = deps.callbacks ?? {};
    this._storage =
      deps.storage !== undefined
        ? deps.storage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null;
    this._getVisibilityState =
      deps.getVisibilityState ??
      (() =>
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
          ? 'hidden'
          : 'visible');
    this._delayFn = deps.delay ?? ((ms) => new Promise((res) => setTimeout(res, ms)));

    this.rawLogger.appVersion = APP_VERSION;
    this.activeProfile = this.profileManager
      ? this.profileManager.getActiveProfile()
      : { ...DEFAULT_FALLBACK_PROFILE };
    this.protocol = this._createOfflineProtocolStub(this.activeProfile);
    this.engineParams = this._loadEngineParams();
    this.protocol.setEngineParams?.(this.engineParams);

    try {
      this._nativeBgAudioEnabled = this._storage?.getItem(NATIVE_BG_AUDIO_KEY) !== 'false';
    } catch {
      this._nativeBgAudioEnabled = true;
    }

    this.elm.interCommandDelayMs = getActiveElmOptions().interCommandDelayMs;
    this._unsubscribeElmOptions = subscribeElmOptions((opts) => {
      if (this.elm) {
        this.elm.interCommandDelayMs = opts.interCommandDelayMs;
        if (this.elm.isConnected) {
          this.wakeNativeStream();
          if (this.isNativeApp) {
            void this.syncNativeBgConfig();
          }
        }
      }
    });

    this.elm.onLog = (type, msg, meta) => this.appendTerminal(type, msg, meta);
    this.elm.onStatus = (text, level) => {
      if (this.elm.isConnected && !this._disconnecting && !this.isReconnecting) {
        this._transientStatusActive = true;
        this.setConnectionStatus(text, level ?? 'info');
      }
    };
    this.elm.onDisconnect = () => {
      void this.handleUnexpectedDisconnect();
    };
  }

  getVisibilityState(): 'visible' | 'hidden' {
    return this._getVisibilityState();
  }

  delay(ms: number): Promise<void> {
    return this._delayFn(ms);
  }

  private _createOfflineProtocolStub(profile: VehicleProfile): SessionProtocolLike {
    if (!profile || profile.protocolType === 'm73') {
      return this.m73 as unknown as SessionProtocolLike;
    }
    const isVazExt = profile.protocolType === 'vaz_ext';
    const isObd = !isVazExt;
    const isCanEms = profile.ecuFamily === 'vaz_ems31xx';
    const caps = BaseProtocol.createDefaultCapabilities(
      isObd
        ? {
            obd2: true,
            freezeFrame: true,
            readiness: true,
            mode06: true,
            canScan: true,
            udsScan: Boolean(profile.enableUdsScan)
          }
        : {
            adc: true,
            actuators: true,
            regulators: true,
            resetWithInit: true,
            vazBodyScan: true,
            obd2: isCanEms
          }
    );
    const stub: SessionProtocolLike = {
      elm: this.elm,
      isInitialized: false,
      _isLazyStub: true,
      latestData: BaseProtocol.createEmptyData(),
      capabilities: caps,
      customPids: Array.isArray(profile.customPids) ? [...profile.customPids] : [],
      detectedProtocolName: profile.name,
      isPureObd2: () => isObd || isCanEms,
      isNativeKline: () => isVazExt && !isCanEms,
      getDisplayName: () => profile.name || profile.shortBadge || '',
      initEcu: async () => {
        const real = await this.ensureProtocolReady();
        return real.initEcu();
      },
      stopSession: async () => {},
      checkEcuAlive: async () => false
    };
    return stub;
  }

  private async _createProtocolForProfile(profile: VehicleProfile): Promise<SessionProtocolLike> {
    if (!profile || profile.protocolType === 'm73') {
      return this.m73 as unknown as SessionProtocolLike;
    }
    const elmLike = this.elm as unknown as import('./types').ElmTransportLike;
    let proto: SessionProtocolLike;
    if (this.profileManager) {
      proto = (await this.profileManager.createProtocolInstance(
        elmLike,
        profile
      )) as unknown as SessionProtocolLike;
    } else {
      const { Obd2Protocol } = await import('./protocols/obd2');
      proto = new Obd2Protocol(elmLike, profile) as unknown as SessionProtocolLike;
    }
    if (proto && '_sharedM73' in proto) {
      proto._sharedM73 = this.m73;
    }
    return proto;
  }

  async ensureProtocolReady(): Promise<SessionProtocolLike> {
    if (!this.activeProfile || this.activeProfile.protocolType === 'm73') {
      this.protocol = this.m73 as unknown as SessionProtocolLike;
      return this.protocol;
    }
    if (this.protocol && !this.protocol._isLazyStub) {
      return this.protocol;
    }
    const targetId = this.activeProfile.id;
    const real = await this._createProtocolForProfile(this.activeProfile);
    if (this.activeProfile.id !== targetId) {
      return this.getActiveProtocol();
    }
    this.protocol = real;
    this.protocol.setEngineParams?.(this.engineParams);
    this.applyProtocolCapabilities();
    return this.protocol;
  }

  getActiveProtocol(): SessionProtocolLike {
    if (!this.activeProfile || this.activeProfile.protocolType === 'm73') {
      return this.m73 as unknown as SessionProtocolLike;
    }
    return this.protocol || (this.m73 as unknown as SessionProtocolLike);
  }

  _transientStatusActive = false;

  usesM73Pipeline(): boolean {
    const p = this.getActiveProtocol();
    return Boolean(p && (p === (this.m73 as unknown) || p._m73Delegate));
  }

  isKlineProtocol(): boolean {
    const p = this.getActiveProtocol();
    if (!p) return false;
    if (typeof p.isNativeKline === 'function') return p.isNativeKline();
    return this.usesM73Pipeline();
  }

  isObd2Mode(): boolean {
    const p = this.getActiveProtocol();
    if (!p || p === (this.m73 as unknown) || p._m73Delegate) return false;
    if (typeof p.isPureObd2 === 'function') return p.isPureObd2();
    return Boolean(p.capabilities?.obd2);
  }

  getKeepAliveLabel(): string {
    const p = this.getActiveProtocol();
    if (p && typeof p.getKeepAliveCommand === 'function') {
      return p.getKeepAliveCommand();
    }
    return this.isObd2Mode() ? '01 00' : '3E';
  }

  getConnectedStatusText(): string {
    const p = this.getActiveProtocol();
    if (this.isObd2Mode()) {
      return `Подключено (${this.activeProfile.shortBadge || 'OBD-II'})`;
    }
    if (p && p !== (this.m73 as unknown)) {
      const displayName = typeof p.getDisplayName === 'function' ? p.getDisplayName() : '';
      if (displayName) {
        return `Подключено (${displayName})`;
      }
    }
    return 'Подключено';
  }

  isEcuChannelReady(): boolean {
    const proto = this.getActiveProtocol();
    return Boolean(
      this.elm?.isConnected &&
        proto?.isInitialized &&
        !this.connecting &&
        !this.isReconnecting &&
        !this._disconnecting
    );
  }

  setConnectionStatus(text: string, level: SessionBannerLevel = 'normal'): void {
    this.callbacks.onStatusBanner?.(text, level);
  }

  setLinkHealth(health: SessionLinkHealth): void {
    if (this._linkHealth === health) return;
    this._linkHealth = health;
    this.callbacks.onLinkHealthChanged?.(health);
  }

  logSys(type: string, msg: string, meta: Record<string, unknown> | null = null): void {
    this.appendTerminal(type, msg, meta);
  }

  appendTerminal(type: string, msg: string, meta: Record<string, unknown> | null = null): void {
    if (this.callbacks.onTerminalEntry) {
      this.callbacks.onTerminalEntry(type, msg, this.currentTab, meta);
      return;
    }
    this.rawLogger.record(type, msg, this.currentTab, meta);
  }

  getRawLogContext(): Record<string, unknown> {
    const devName = this.elm?.device?.name ? this.elm.device.name : '—';
    const regStr = this.activeRegulator
      ? `${this.activeRegulator.key}(${this.activeRegulator.idHex}=${this.activeRegulator.rawByte})`
      : 'none';
    const rawTripStart = this.logger?.startWallTime || null;
    const tripStartedAt =
      rawTripStart && this.rawLogger && rawTripStart >= this.rawLogger.startedAt
        ? rawTripStart
        : null;
    return {
      deviceName: devName,
      suffixSupported: this.m73 ? this.m73.singleFrameSuffixSupported : null,
      activeTab: this.currentTab,
      connectedAt: this._connectedAt || null,
      tripStartedAt,
      stateSummary: `conn=${this.elm?.isConnected ? 1 : 0} init=${this.getActiveProtocol()?.isInitialized ? 1 : 0} poll=${this.isPolling ? 1 : 0} busy=${this.isActuatorBusy ? 1 : 0} reconn=${this.isReconnecting ? 1 : 0} rec=${this.logger?.isRecording ? 1 : 0} reg=${regStr} vis=${this.getVisibilityState()}`
    };
  }

  async saveRawLogSnapshot(
    reason = 'auto',
    options: Record<string, unknown> = {}
  ): Promise<unknown> {
    if (!this.rawLogger) return null;
    try {
      const saved = await this.rawLogger.persistSnapshot(this.getRawLogContext(), reason, options);
      if (saved) this.callbacks.onRefreshRawLogHistoryCount?.();
      return saved;
    } catch {
      return null;
    }
  }

  clearActiveRegulatorLocal(): void {
    this._cancelRegulatorRequested = true;
    this._forceRegulatorSend = false;
    this._regHoldFailCount = 0;
    this._pendingReleases.clear();
    this.activeRegulator = null;
    this.callbacks.onActiveRegulatorSync?.(null);
  }

  releaseRegulatorByKey(key: ActiveRegulatorState['key']): void {
    if (this.onReleaseRegulatorRequest) {
      this.onReleaseRegulatorRequest(key);
    } else {
      this.clearActiveRegulatorLocal();
    }
  }

  dispatchDashboardFrame(data: TelemetryData, options?: { skipOscFeed?: boolean }): void {
    if (!data) return;
    if (data.rpm > this.peakRpm) {
      this.peakRpm = data.rpm;
      this.callbacks.onPeakRpmChanged?.(this.peakRpm);
    }
    const activeProto = this.getActiveProtocol();
    const hasNativeObdFuel = Boolean(
      activeProto && typeof activeProto.isPureObd2 === 'function' && activeProto.isPureObd2()
    );
    if (!hasNativeObdFuel) {
      updateGenericTripFuel(this._tripFuelTracker, data);
    }
    if (data.dtcCount !== undefined) {
      this.callbacks.onDtcBadgeCount?.(data.dtcCount);
    }
    this.callbacks.onTelemetryFrame?.(data, options);
  }

  dispatchAdcFrame(data: TelemetryData): void {
    if (data) this.callbacks.onAdcFrame?.(data);
  }

  applyProtocolCapabilities(): void {
    this.callbacks.onProfileApplied?.(this.activeProfile, this.getActiveProtocol());
  }

  getActiveObdSensorIds(): string[] | null {
    if (this.logger?.isRecording) return null;
    return this.callbacks.getActiveObdSensorIds ? this.callbacks.getActiveObdSensorIds() : null;
  }

  toggleConnection = (): Promise<void> => toggleConnectionImpl(this);
  handleUnexpectedDisconnect = (): Promise<void> => handleUnexpectedDisconnectImpl(this);
  handleVisibilityChange = (): Promise<void> => handleVisibilityChangeImpl(this);
  handleWindowFocus = (): Promise<void> => handleWindowFocusImpl(this);
  performSilentReconnect = (maxRetries = 3): Promise<void> =>
    performSilentReconnectImpl(this, maxRetries);
  handleDisconnectedState = (): Promise<void> => {
    this._nativeBgSeq++;
    this._nativeStreamUnsupported = false;
    return handleDisconnectedStateImpl(this);
  };

  startContinuousPolling(): Promise<void> | null {
    if (this.isPolling || this.pollPromise) return this.pollPromise;
    this.isPolling = true;
    this.callbacks.onPollingChanged?.(true);
    this.pollPromise = runPollLoop(this).finally(() => {
      this.pollPromise = null;
      this.callbacks.onPollingChanged?.(false);
    });
    return this.pollPromise;
  }

  async stopPolling(): Promise<void> {
    this.isPolling = false;
    this.callbacks.onPollingChanged?.(false);
    this.wakeBgPause();
    this.wakeNativeStream();
    if (this.pollPromise) {
      await this.pollPromise.catch(() => {});
    }
  }

  wakeNativeStream(payload: unknown = null): void {
    const resolve = this._nativeStreamWake;
    this._nativeStreamWake = null;
    if (resolve) resolve(payload);
  }

  wakeBgPause(): void {
    const resolve = this._bgPauseWaitResolve;
    this._bgPauseWaitResolve = null;
    if (resolve) resolve();
  }

  waitWhileHidden(): Promise<void> {
    if (
      (this.getVisibilityState() !== 'hidden' && !this._nativeBgActive) ||
      !this.isPolling ||
      !this.elm.isConnected
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (this._bgPauseWaitResolve === finish) this._bgPauseWaitResolve = null;
        resolve();
      };
      const timer = setTimeout(finish, 500);
      this._bgPauseWaitResolve = finish;
    });
  }

  shouldArmNativeBg = (): boolean => shouldArmNativeBg(this);
  syncNativeBgConfig = (): Promise<void> => syncNativeBgConfig(this);
  resumeFromNativeBackground = (): Promise<void> => resumeFromNativeBackground(this);
  checkPendingNativeBackgroundLogs = (): Promise<void> => checkPendingNativeBackgroundLogs(this);
  runNativeStreamSession = (
    tabId: SessionTabId,
    onGoodFrame: () => void
  ): Promise<{ unsupported?: boolean; error?: Record<string, unknown> } | null> =>
    runNativeStreamSession(this, tabId, onGoodFrame);

  handleNativeAppBackground(): void {
    this.wakeNativeStream();
    if (this.shouldArmNativeBg()) {
      this._nativeBgActive = true;
      this._nativeBgPendingResume = true;
      if (!this._hiddenAt) this._hiddenAt = Date.now();
    } else if (this.logger?.isRecording) {
      this._nativeBgPendingResume = true;
    }
  }

  triggerNativeForegroundResume(): Promise<void> {
    this._nativeBgSeq++;
    if (!this.isNativeApp || !this.nativeBridge) return Promise.resolve();
    if (this._nativeResumePromise) return this._nativeResumePromise;
    const p = this.resumeFromNativeBackground().finally(() => {
      if (this._nativeResumePromise === p) this._nativeResumePromise = null;
    });
    this._nativeResumePromise = p;
    return p;
  }

  getCoreBusRestoreCmds = (): string[] => getCoreBusRestoreCmds(this);
  verifyBleChipAlive = (): Promise<boolean> => verifyBleChipAlive(this);
  tryFastKlineReinit = (
    attemptLabel = '#1',
    options?: { requirePolling?: boolean } | null
  ): Promise<{ fastOk: boolean; fiResp: string; data: TelemetryData | null; bleDead: boolean }> =>
    tryFastKlineReinit(this, attemptLabel, options);
  readFresh2101ForSafety = (opts?: { checkRegCancel?: boolean }): Promise<TelemetryData | null> =>
    readFresh2101ForSafety(this, opts);
  finishBusy = (
    prevPolling: boolean,
    options?: { forceRestartPolling?: boolean } | null
  ): Promise<void> => finishBusyOperation(this, prevPolling, options);
  reinitAfterTerminal = (): Promise<void> => reinitAfterTerminal(this);
  restoreTerminalBusConfig = (): Promise<void> => restoreTerminalBusConfig(this);

  private _setAbortActuatorTest(flag: boolean): void {
    if (this.m73) this.m73._abortActuatorTest = flag;
    if (this.protocol) {
      this.protocol._abortActuatorTest = flag;
      if (this.protocol._canDelegate) this.protocol._canDelegate._abortActuatorTest = flag;
      if (this.protocol._legacyDelegate) this.protocol._legacyDelegate._abortActuatorTest = flag;
      if (this.protocol._m73Delegate) this.protocol._m73Delegate._abortActuatorTest = flag;
    }
  }

  beginBusyOperation(resetCancelFlags = false): void {
    this.isActuatorBusy = true;
    if (this.isNativeApp) this.syncNativeBgConfig();
    if (resetCancelFlags) {
      this._cancelRegulatorRequested = false;
      this._setAbortActuatorTest(false);
    }
  }

  switchTab(tabId: SessionTabId): void {
    const prevTab = this.currentTab;
    if (prevTab !== tabId) {
      this.logSys(
        'sys',
        `TAB_SWITCH ${prevTab} -> ${tabId} conn=${this.elm.isConnected ? 1 : 0} poll=${this.isPolling ? 1 : 0} busy=${this.isActuatorBusy ? 1 : 0} reg=${this.activeRegulator ? this.activeRegulator.key : 'none'}`
      );
    }
    if (prevTab === 'tab-actuators' && tabId !== 'tab-actuators') {
      if (this.activeRegulator) this.releaseRegulatorByKey(this.activeRegulator.key);
      else if (this.isActuatorBusy) {
        this._cancelRegulatorRequested = true;
        this._setAbortActuatorTest(true);
      }
      void this.callbacks.onReleaseRcoIfActive?.();
    }
    if (
      prevTab === 'tab-terminal' &&
      tabId !== 'tab-terminal' &&
      this._terminalDirtySession &&
      this.elm.isConnected
    ) {
      if (this._terminalNeedsFullReinit) {
        if (this.isActuatorBusy) this._deferredTerminalReinit = true;
        else {
          this._terminalDirtySession = false;
          this._terminalNeedsFullReinit = false;
          this._lastTerminalHeaderCmd = null;
          void this.reinitAfterTerminal();
        }
      } else if (this.isActuatorBusy) {
        this._deferredTerminalRestore = true;
      } else if (!this._disconnecting && !this.isReconnecting && !this.connecting) {
        this._terminalDirtySession = false;
        this._lastTerminalHeaderCmd = null;
        const activeM73 = this.protocol?._m73Delegate || this.m73;
        if (activeM73) activeM73._busConfigDirty = true;
        void this.restoreTerminalBusConfig();
      }
    }

    this.currentTab = tabId;
    if (prevTab !== tabId) this.wakeNativeStream();
    if (tabId === 'tab-adc') this.callbacks.onResetAdcWindow?.();
    const isTelemetryTab = tabId === 'tab-dashboard' || tabId === 'tab-adc';
    if (prevTab !== tabId && this.logger) {
      if (!isTelemetryTab) {
        this.logger.resetCadence();
        this.callbacks.onPollHz?.(0);
      } else if (prevTab !== 'tab-dashboard' && prevTab !== 'tab-adc') {
        this.logger.resetCadence();
      }
    }
    this.callbacks.onTabChanged?.(tabId, prevTab);
    if (tabId === 'tab-terminal') this.callbacks.onSyncTerminal?.();
    if (this.isNativeApp) this.syncNativeBgConfig();
  }

  resetTripFuelTracker(): void {
    this._tripFuelTracker = { lastTs: 0, distKm: 0, liters: 0 };
    this.protocol?.resetTripFuelStats?.();
    this.protocol?._canDelegate?.resetTripFuelStats?.();
    this.protocol?._canDelegate?._obdFallback?.resetTripFuelStats?.();
    this.protocol?._ems31xxDelegate?.resetTripFuelStats?.();
    this.protocol?._ems31xxDelegate?._obdFallback?.resetTripFuelStats?.();
  }

  startLogging(): void {
    this.resetTripFuelTracker();
    this.peakRpm = 0;
    this.callbacks.onPeakRpmChanged?.(0);
    this.logger.start();
    this.logSys('sys', `TRIP_REC_START tripId=${this.logger.currentTripId}`);
    this.callbacks.onTripBannerHidden?.();
    this.callbacks.onLoggerStateChanged?.();
    if (this.isNativeApp) this.syncNativeBgConfig();
  }

  async stopLogging(): Promise<TripMeta | null> {
    if (this._stoppingLog) return null;
    this._stoppingLog = true;
    try {
      const saved = await this.logger.stop(this.peakRpm || 0);
      if (this.isNativeApp) this.syncNativeBgConfig();
      this.logSys(
        'sys',
        `TRIP_REC_STOP points=${this.logger.records.length} saved=${saved ? 1 : 0}`
      );
      if (saved) {
        this.lastAutoSavedTrip = saved;
        this.callbacks.onTripSavedBanner?.(saved);
        this.callbacks.onRefreshHistoryCount?.();
      }
      this.callbacks.onLoggerStateChanged?.();
      return saved;
    } finally {
      this._stoppingLog = false;
    }
  }

  async toggleLogging(): Promise<void> {
    if (this._stoppingLog) return;
    if (!this.logger.isRecording) {
      if (!this.elm.isConnected || this.isReconnecting || this.needsReconnectOnVisible) {
        this.callbacks.showToast?.('Сначала подключитесь к адаптеру');
        return;
      }
      if (this.logger.records.length > 0) {
        const unsavedWarn = this.logger.hasUnsavedTrip
          ? `ВНИМАНИЕ! Предыдущая поездка (${this.logger.records.length} точек) НЕ сохранена в память устройства и хранится только в ОЗУ.\n\nЕсли начать новую запись сейчас, старые данные будут безвозвратно удалены. Продолжить?`
          : `Предыдущая сессия содержит ${this.logger.records.length} точек. Начать новую запись? Предыдущий буфер будет очищен.`;
        const confirmed = this.callbacks.showConfirm
          ? await this.callbacks.showConfirm(unsavedWarn, {
              title: this.logger.hasUnsavedTrip ? 'Несохранённая поездка' : 'Новая запись поездки',
              confirmText: this.logger.hasUnsavedTrip ? 'Удалить и начать' : 'Начать заново',
              danger: true
            })
          : true;
        if (!confirmed) return;
        if (
          this.logger.isRecording ||
          !this.elm.isConnected ||
          this.isReconnecting ||
          this.needsReconnectOnVisible
        ) {
          return;
        }
      }
      this.startLogging();
    } else {
      await this.stopLogging();
    }
  }

  async retrySaveUnsavedTrip(): Promise<void> {
    if (this._retryingUnsavedTrip) return;
    this._retryingUnsavedTrip = true;
    try {
      const saved = await this.logger.retrySaveUnsaved(this.peakRpm || 0);
      if (saved) {
        this.lastAutoSavedTrip = saved;
        this.callbacks.onTripSavedBanner?.(saved);
        this.callbacks.onRefreshHistoryCount?.();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.callbacks.showAlert?.(
        `Повторное сохранение не удалось: ${msg}\n\nВы можете выгрузить поездку кнопкой CSV.`,
        { title: 'Ошибка сохранения' }
      );
    } finally {
      this._retryingUnsavedTrip = false;
    }
  }

  async exportLastAutoSavedTrip(): Promise<void> {
    try {
      const meta = this.lastAutoSavedTrip;
      if (meta?.id && !this.logger.hasUnsavedTrip) {
        const sameLive =
          this.logger.currentTripId === meta.id &&
          this.logger.records.length >= (meta.pointCount || 0) &&
          this.logger.records.length > 0;
        if (!sameLive) {
          const trip = await this.logger.storage.getTrip(meta.id);
          if (!trip?.records || trip.records.length === 0) {
            this.callbacks.showAlert?.(
              'Поездка не найдена в памяти устройства (возможно, была удалена из истории).',
              { title: 'Экспорт поездки' }
            );
            return;
          }
          await this.logger.exportToCsv(trip.records, trip.fileName, trip.columns, trip.flagRange);
          return;
        }
      }
      await this.logger.exportToCsv();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.callbacks.showAlert?.(`Ошибка экспорта поездки: ${msg}`, { title: 'Экспорт поездки' });
    }
  }

  async ensureActiveProfileLoaded(): Promise<VehicleProfile | null> {
    if (!this.profileManager || !this.activeProfile?.catalogStub) {
      return this.activeProfile;
    }
    const targetId = this.activeProfile.id;
    const loaded =
      typeof this.profileManager.loadProfileById === 'function'
        ? await this.profileManager.loadProfileById(targetId)
        : this.profileManager.getProfileById(targetId);
    if (!loaded || this.activeProfile.id !== targetId) return this.activeProfile;
    this.activeProfile = loaded;
    if (!this.protocol?.isInitialized) {
      this.protocol = await this._createProtocolForProfile(loaded);
      this.protocol.setEngineParams?.(this.engineParams);
      this.applyProtocolCapabilities();
    }
    return loaded;
  }

  async selectVehicleProfile(profileId: string): Promise<VehicleProfile | null> {
    if (!this.profileManager) return null;
    const seq = ++this._profileSwitchSeq;
    const prevId = this.activeProfile?.id;
    const targetProf =
      typeof this.profileManager.loadProfileById === 'function'
        ? await this.profileManager.loadProfileById(profileId)
        : this.profileManager.getProfileById(profileId);
    if (!targetProf || seq !== this._profileSwitchSeq) return null;
    if (prevId === targetProf.id && !this.activeProfile?.catalogStub) {
      this.profileManager.setActiveProfileId(targetProf.id);
      return targetProf;
    }
    if (this._disconnecting || this._cancellingConnect) {
      const waitUntil = Date.now() + 3000;
      while ((this._disconnecting || this._cancellingConnect) && Date.now() < waitUntil) {
        await this.delay(50);
        if (seq !== this._profileSwitchSeq) return null;
      }
      if (this._disconnecting || this._cancellingConnect) {
        this.logSys(
          'warn',
          `PROFILE_SWITCH_ABORTED profile=${targetProf.id} reason=disconnect_timeout`
        );
        this.callbacks.showToast?.(
          'Не удалось завершить отключение — повторите выбор профиля чуть позже'
        );
        return null;
      }
    }
    if (seq !== this._profileSwitchSeq) return null;
    if (
      this.elm?.isConnected ||
      this.connecting ||
      this.isReconnecting ||
      this.needsReconnectOnVisible
    ) {
      await this.toggleConnection();
      if (seq !== this._profileSwitchSeq) return null;
      if (
        this.elm?.isConnected ||
        this.connecting ||
        this.isReconnecting ||
        this._disconnecting ||
        this._cancellingConnect
      ) {
        this.logSys(
          'warn',
          `PROFILE_SWITCH_ABORTED profile=${targetProf.id} reason=still_connected`
        );
        return null;
      }
    }
    const nextProf = this.profileManager.setActiveProfileId(targetProf.id);
    if (!nextProf || seq !== this._profileSwitchSeq) return null;
    const resolvedProf = nextProf.catalogStub ? targetProf : nextProf;
    this.resetTripFuelTracker();
    this.callbacks.onResetFeatureStatesOnProfileChange?.();
    this.activeProfile = resolvedProf;
    this.protocol = await this._createProtocolForProfile(resolvedProf);
    this.protocol.setEngineParams?.(this.engineParams);
    this.applyProtocolCapabilities();
    this.callbacks.showToast?.(`Активный профиль: ${resolvedProf.name}`);
    return resolvedProf;
  }

  /**
   * Сохраняет пользовательский PID (например, созданный из теста Mode 06) в активный профиль
   * и сразу регистрирует его в текущем протоколе и каталоге виджетов без разрыва связи.
   */
  addCustomPidToActiveProfile(pid: CustomPidDef): {
    profile: VehicleProfile;
    pid: CustomPidDef;
    alreadyExists: boolean;
  } {
    let saved: { profile: VehicleProfile; pid: CustomPidDef; alreadyExists: boolean };
    if (this.profileManager) {
      saved = this.profileManager.addCustomPidToActiveProfile(pid);
    } else {
      const existing = Array.isArray(this.activeProfile.customPids)
        ? this.activeProfile.customPids.slice()
        : [];
      const idx = existing.findIndex((p) => p.id === pid.id);
      const alreadyExists = idx >= 0;
      if (alreadyExists) existing[idx] = { ...pid };
      else existing.push({ ...pid });
      saved = {
        profile: { ...this.activeProfile, customPids: existing },
        pid: { ...pid },
        alreadyExists
      };
    }

    this.activeProfile = saved.profile;
    const proto = this.getActiveProtocol();
    proto.addCustomPid?.(saved.pid);
    proto._canDelegate?.addCustomPid?.(saved.pid);
    proto._ems31xxDelegate?.addCustomPid?.(saved.pid);
    this.applyProtocolCapabilities();
    return saved;
  }

  private _loadEngineParams(): EngineParams {
    try {
      const raw = this._storage?.getItem(ENGINE_PARAMS_STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw) as Partial<EngineParams>;
        const norm = normalizeFuelCalcConfig({
          displacementL: p.displacementL,
          volumetricEfficiency: p.volumetricEfficiency,
          veMap: p.veMap,
          fuelType: p.fuelType,
          scheme: p.fuelCalcScheme,
          cylinders: p.cylinders,
          injectorFlowCcMin: p.injectorFlowCcMin,
          correctionFactor: p.correctionFactor,
          detectFuelCut: p.detectFuelCut
        });
        return {
          displacementL: norm.displacementL,
          volumetricEfficiency: norm.volumetricEfficiency,
          veMap: norm.veMap ? [...norm.veMap] : undefined,
          fuelType: norm.fuelType,
          fuelCalcScheme: norm.scheme,
          cylinders: norm.cylinders,
          injectorFlowCcMin: norm.injectorFlowCcMin,
          correctionFactor: norm.correctionFactor,
          detectFuelCut: norm.detectFuelCut
        };
      }
    } catch {
      // ignore invalid JSON
    }
    return { displacementL: 1.6, volumetricEfficiency: 0.85 };
  }

  reloadEngineParamsFromStorage(): EngineParams {
    return this.setEngineParams(this._loadEngineParams());
  }

  setEngineParams(next: Partial<EngineParams> = {}): EngineParams {
    const prev = this.engineParams || { displacementL: 1.6, volumetricEfficiency: 0.85 };
    const veExplicit = next.veMap !== undefined;
    const veScalarChanged =
      next.volumetricEfficiency !== undefined &&
      next.volumetricEfficiency !== prev.volumetricEfficiency &&
      !veExplicit;
    const norm = normalizeFuelCalcConfig({
      displacementL: next.displacementL ?? prev.displacementL,
      volumetricEfficiency: next.volumetricEfficiency ?? prev.volumetricEfficiency,
      veMap: veExplicit ? next.veMap : veScalarChanged ? undefined : prev.veMap,
      fuelType: next.fuelType ?? prev.fuelType,
      scheme: next.fuelCalcScheme ?? prev.fuelCalcScheme,
      cylinders: next.cylinders ?? prev.cylinders,
      injectorFlowCcMin: next.injectorFlowCcMin ?? prev.injectorFlowCcMin,
      correctionFactor: next.correctionFactor ?? prev.correctionFactor,
      detectFuelCut: next.detectFuelCut ?? prev.detectFuelCut
    });
    this.engineParams = {
      displacementL: norm.displacementL,
      volumetricEfficiency: norm.volumetricEfficiency,
      veMap: norm.veMap ? [...norm.veMap] : undefined,
      fuelType: norm.fuelType,
      fuelCalcScheme: norm.scheme,
      cylinders: norm.cylinders,
      injectorFlowCcMin: norm.injectorFlowCcMin,
      correctionFactor: norm.correctionFactor,
      detectFuelCut: norm.detectFuelCut
    };
    try {
      this._storage?.setItem(ENGINE_PARAMS_STORAGE_KEY, JSON.stringify(this.engineParams));
    } catch {
      // ignore storage error
    }
    this.protocol.setEngineParams?.(this.engineParams);
    return this.engineParams;
  }

  async setNativeBgAudioEnabled(enabled: boolean): Promise<void> {
    this._nativeBgAudioEnabled = Boolean(enabled);
    try {
      this._storage?.setItem(NATIVE_BG_AUDIO_KEY, String(this._nativeBgAudioEnabled));
    } catch {
      // ignore storage error
    }
    if (this.isNativeApp && this.nativeBridge) {
      if (this.elm.isConnected && !this._disconnecting) {
        await this.nativeBridge.setAudioKeepAlive(this._nativeBgAudioEnabled);
      }
      await this.syncNativeBgConfig();
    }
  }

  handlePageHide(): void {
    const now = Date.now();
    if (now - this._lastPageHideAt < 500) return;
    this._lastPageHideAt = now;
    this.logSys(
      'sys',
      `PAGEHIDE conn=${this.elm.isConnected ? 1 : 0} rec=${this.logger?.isRecording ? 1 : 0} reg=${this.activeRegulator ? this.activeRegulator.key : 'none'}`
    );
    if (this.activeRegulator) this.releaseRegulatorByKey(this.activeRegulator.key);
    else if (this.isActuatorBusy) {
      this._cancelRegulatorRequested = true;
      this._setAbortActuatorTest(true);
    }
    void this.callbacks.onReleaseRcoIfActive?.();
    if (this.logger?.isRecording) {
      this.logger.saveCheckpoint(this.peakRpm || 0).catch(() => {});
    }
    const pagehideMax = Math.max(3000, this.rawLogger._lastSavedEntryCount || 0);
    void this.saveRawLogSnapshot('pagehide', {
      maxEntries: pagehideMax,
      strictMaxEntries: true
    });
  }

  dispose(): void {
    if (this._unsubscribeElmOptions) {
      this._unsubscribeElmOptions();
      this._unsubscribeElmOptions = null;
    }
  }
}

export type * from './session-types';
export { APP_VERSION, updateGenericTripFuel };
