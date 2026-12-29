/**
 * Типы и контракты платформо-независимого контроллера диагностической сессии CarLab.
 * Не зависит от DOM, Preact, `src/state/` и `@capacitor/*`.
 */

import type { RawCommandLogger } from '../storage/raw-logger';
import type { TripLogger, TripMeta } from '../storage/trip-logger';
import type { ElmTransport } from '../transports/types';
import type { FuelCalcMethod, FuelCalcSchemeSetting, FuelType } from './fuel-calculator';
import type { ItelmaM73Protocol } from './protocols/m73';
import type {
  CustomPidDef,
  EcuFlagKey,
  ProtocolCapabilities,
  TelemetryData,
  VehicleProfile
} from './types';
import type { VehicleProfileManager } from './vehicle-profiles';

export const APP_VERSION = 'v70.5';

export type SessionTabId =
  'tab-dashboard' | 'tab-dtc' | 'tab-adc' | 'tab-actuators' | 'tab-terminal';

export type SessionConnectionPhase =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'paused_bg';

export type SessionBannerLevel = 'normal' | 'info' | 'warn' | 'danger';

export type SessionLinkHealth = 'ok' | 'ecu_silent' | 'adapter_silent';

export interface ActiveRegulatorState {
  key: 'idleRpm' | 'rxx' | 'purge';
  idHex: string;
  rawByte: number;
}

export interface EngineParams {
  displacementL: number;
  volumetricEfficiency: number;
  veMap?: number[];
  fuelType?: FuelType;
  fuelCalcScheme?: FuelCalcSchemeSetting;
  cylinders?: number;
  injectorFlowCcMin?: number;
  correctionFactor?: number;
  detectFuelCut?: boolean;
}

export interface SessionConfirmOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  returnDetail?: boolean;
  deferIfAlertOpen?: boolean;
}

export interface SessionConfirmDetail {
  confirmed: boolean;
  explicitCancel: boolean;
  busy: boolean;
}

export interface SessionAlertOptions {
  title?: string;
  confirmText?: string;
  danger?: boolean;
  monoText?: string;
}

export interface WakeLockAdapter {
  isEnabled?: boolean;
  request(): Promise<void> | void;
  release(): Promise<void> | void;
  reapplyIfNeeded(): Promise<void> | void;
}

export interface BgKeeperAdapter {
  isActive?: boolean;
  start(): void;
  stop(): void;
  resumeIfNeeded(): void;
}

export interface NativeBgFrame {
  hex?: string;
  timestampMs?: number;
  rttMs?: number;
}

export interface NativeBgEvent {
  level?: string;
  msg?: string;
  timestampMs?: number;
}

export interface NativeBgStopResult {
  sessionFile?: string;
  tripId?: number;
  tripStartedAt?: number;
  pollCmd?: string;
  frames?: NativeBgFrame[];
  events?: NativeBgEvent[];
  totalFrames?: number;
  hasMore?: boolean;
  nextOffset?: number;
  releasedRegulatorId?: string;
  busDirty?: boolean;
  bleConnected?: boolean;
  transportConnected?: boolean;
  hasPending?: boolean;
}

export interface NativeBridgeAdapter {
  isNative(): boolean;
  getPlatform(): string;
  setAudioKeepAlive(enabled: boolean): Promise<void>;
  configureBackgroundPolling(config: Record<string, unknown>): Promise<void>;
  startBackgroundPolling(): Promise<void>;
  stopBackgroundPolling(options?: { maxInlineFrames?: number }): Promise<unknown>;
  getPendingBackgroundLog(options?: {
    sessionFile?: string;
    offset?: number;
    limit?: number;
  }): Promise<unknown>;
  clearPendingBackgroundLog(sessionFile?: string | null): Promise<void>;
}

export interface StreamableElmTransport extends ElmTransport {
  onStreamFrame?: ((ev: Record<string, unknown>) => void) | null;
  onStreamError?: ((ev: Record<string, unknown>) => void) | null;
  supportsPollingStream?(): boolean;
  startPollingStream?(config: Record<string, unknown>): Promise<boolean>;
  stopPollingStream?(): Promise<void>;
  ensureListeners?(): void;
  destroyListeners?(): void;
}

export interface SessionProtocolLike {
  elm: ElmTransport;
  isInitialized: boolean;
  capabilities: ProtocolCapabilities;
  latestData: TelemetryData;
  detectedBus?: string;
  detectedProtocolName?: string;
  detectedFamily?: { id?: string; shortBadge?: string } | null;
  supportedMode01Pids?: Set<string>;
  obdOnUdsActive?: boolean;
  activeFuelCalcMethod?: FuelCalcMethod;
  customPids?: unknown[];
  addCustomPid?(pid: CustomPidDef): unknown;
  getExtraSupportedSensorIds?(): readonly string[];
  getExtraSupportedFlagKeys?(): readonly EcuFlagKey[];
  _canDelegate?: SessionProtocolLike | null;
  _ems31xxDelegate?: SessionProtocolLike | null;
  _obdFallback?: { resetTripFuelStats?(): void } | null;
  _legacyDelegate?: SessionProtocolLike | null;
  _m73Delegate?: ItelmaM73Protocol | null;
  _sharedM73?: ItelmaM73Protocol | null;
  _lastFrame2101At?: number;
  _abortActuatorTest?: boolean;
  _isLazyStub?: boolean;
  nativeUdsActive?: boolean;
  resetTripFuelStats?(): void;
  initEcu(options?: unknown): Promise<unknown>;
  stopSession(): Promise<void>;
  checkEcuAlive(): Promise<boolean>;
  isPureObd2?(): boolean;
  isNativeKline?(): boolean;
  getKeepAliveCommand?(): string;
  getDisplayName?(): string;
  getKlineReinitConfig?(): { iiaCmd: string; initHeader: string } | null;
  restoreBusConfig?(): Promise<unknown>;
  restoreRegulatorBusConfig?(): Promise<unknown>;
  resetPollScheduler?(): void;
  getPollPresets?(): readonly {
    id: string;
    label: string;
    shortLabel: string;
    description?: string;
  }[];
  getActivePollPreset?(): string;
  setActivePollPreset?(presetId: string): boolean;
  pollCycle?(activeSensorIds?: string[] | null): Promise<TelemetryData | null>;
  pollAdcCycle?(): Promise<TelemetryData | null>;
  setEngineParams?(params: EngineParams): void;
  readDtcCodes?(): Promise<unknown[]>;
  clearDtcCodes?(): Promise<boolean>;
  readEcuInfo?(): Promise<unknown>;
  readReadinessMonitors?(): Promise<unknown>;
  readMode06Tests?(): Promise<unknown>;
  readFreezeFrame?(): Promise<unknown>;
  scanSupportedEcus?(): Promise<unknown[]>;
  setActuatorSetpoint?(
    idHex: string,
    rawByte: number,
    options?: { keepBusConfig?: boolean; isCancelled?: () => boolean; forceSafetyRead?: boolean }
  ): Promise<boolean | undefined>;
  releaseActuatorControl?(idHex: string): Promise<boolean | undefined>;
  runActuatorTest?(testType: string): Promise<unknown>;
  resetController?(): Promise<string>;
  resetWithInit?(): Promise<string>;
  getAdcProfile?(): import('./adc-evaluator').AdcProfileKind;
  getActuatorFamilyId?(): string;
  getActiveM73Delegate?(): ItelmaM73Protocol | null;
}

export interface SessionUiCallbacks {
  onConnectionPhase?: (phase: SessionConnectionPhase, transport?: string | null) => void;
  onLinkHealthChanged?: (health: SessionLinkHealth) => void;
  onStatusBanner?: (text: string, level: SessionBannerLevel) => void;
  onPollingChanged?: (polling: boolean) => void;
  onPollHz?: (hz: number) => void;
  onTabChanged?: (tabId: SessionTabId, prevTab: SessionTabId) => void;
  onProfileApplied?: (profile: VehicleProfile, protocol: SessionProtocolLike) => void;
  onTelemetryFrame?: (data: TelemetryData, options?: { skipOscFeed?: boolean }) => void;
  onAdcFrame?: (data: TelemetryData) => void;
  onPeakRpmChanged?: (peakRpm: number) => void;
  onDtcBadgeCount?: (count: number) => void;
  onActiveRegulatorSync?: (key: ActiveRegulatorState['key'] | null) => void;
  onTerminalEntry?: (
    type: string,
    msg: string,
    tab: SessionTabId,
    meta?: Record<string, unknown> | null
  ) => void;
  onSyncTerminal?: () => void;
  onResetAdcPending?: () => void;
  onResetAdcWindow?: () => void;
  onResetDtcErrorToIdle?: () => void;
  onStopBodyLivePoll?: () => Promise<void> | void;
  onReleaseRcoIfActive?: () => Promise<void> | void;
  onResetFeatureStatesOnDisconnect?: () => void;
  onResetFeatureStatesOnProfileChange?: () => void;
  onStopOscLoop?: () => void;
  onLoggerStateChanged?: () => void;
  onTripSavedBanner?: (trip: TripMeta) => void;
  onTripUnsavedBanner?: (count: number, errMsg: string) => void;
  onTripBannerHidden?: () => void;
  onRefreshHistoryCount?: () => void;
  onRefreshRawLogHistoryCount?: () => void;
  getActiveObdSensorIds?: () => string[] | null;
  isAutoRecordEnabled?: () => boolean;
  showConfirm?: (
    message: string,
    options?: SessionConfirmOptions
  ) => Promise<boolean | SessionConfirmDetail>;
  showAlert?: (message: string, options?: SessionAlertOptions) => Promise<void> | void;
  showToast?: (message: string, durationMs?: number) => void;
  cancelPendingConfirm?: () => void;
}

export interface SessionControllerDeps {
  elm: StreamableElmTransport;
  m73: ItelmaM73Protocol;
  profileManager: VehicleProfileManager | null;
  logger: TripLogger;
  rawLogger: RawCommandLogger;
  wakeLockMgr: WakeLockAdapter;
  bgKeeper: BgKeeperAdapter;
  nativeBridge?: NativeBridgeAdapter | null;
  isNativeApp?: boolean;
  nativePlatform?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  getVisibilityState?: () => 'visible' | 'hidden';
  callbacks?: SessionUiCallbacks;
  delay?: (ms: number) => Promise<void>;
}

export interface SessionInternalContext {
  elm: StreamableElmTransport;
  m73: ItelmaM73Protocol;
  protocol: SessionProtocolLike;
  activeProfile: VehicleProfile;
  logger: TripLogger;
  rawLogger: RawCommandLogger;
  nativeBridge: NativeBridgeAdapter | null;
  isNativeApp: boolean;
  nativePlatform: string;
  currentTab: SessionTabId;
  peakRpm: number;
  isPolling: boolean;
  connecting: boolean;
  isReconnecting: boolean;
  shouldBeConnected: boolean;
  needsReconnectOnVisible: boolean;
  userExplicitDisconnect: boolean;
  _disconnecting: boolean;
  _resettingEcu: boolean;
  _connectSeq: number;
  _hiddenAt: number;
  _resumeBgRecoveryPending: boolean;
  _needsAtSt10Restore: boolean;
  _nativeBgActive: boolean;
  _nativeBgPendingResume: boolean;
  _nativeBgSeq: number;
  _nativeBgAudioEnabled: boolean;
  _nativeSuffixSynced: boolean;
  _lastSyncedNativeSuffix: boolean | null;
  _nativeResumePromise: Promise<void> | null;
  _pollWasInNativeBg: boolean;
  _bgPauseWaitResolve: (() => void) | null;
  _nativeStreamWake: ((payload?: unknown) => void) | null;
  _nativeStreamUnsupported: boolean;
  isActuatorBusy: boolean;
  _cancelRegulatorRequested: boolean;
  _forceRegulatorSend: boolean;
  _regHoldFailCount: number;
  _pendingReleases: Set<string>;
  activeRegulator: ActiveRegulatorState | null;
  _lastManualTerminalAt: number;
  _terminalDirtySession: boolean;
  _terminalNeedsFullReinit: boolean;
  _deferredTerminalReinit: boolean;
  _deferredTerminalRestore: boolean;
  _lastTerminalHeaderCmd: string | null;
  _transientStatusActive?: boolean;
  lastAutoSavedTrip: TripMeta | null;
  callbacks: SessionUiCallbacks;
  getVisibilityState(): 'visible' | 'hidden';
  delay(ms: number): Promise<void>;
  getActiveProtocol(): SessionProtocolLike;
  isObd2Mode(): boolean;
  usesM73Pipeline?(): boolean;
  isKlineProtocol?(): boolean;
  getKeepAliveLabel?(): string;
  getConnectedStatusText?(): string;
  logSys(type: string, msg: string, meta?: Record<string, unknown> | null): void;
  setConnectionStatus(text: string, level?: SessionBannerLevel): void;
  setLinkHealth(health: SessionLinkHealth): void;
  clearActiveRegulatorLocal(): void;
  saveRawLogSnapshot(reason: string, options?: Record<string, unknown>): Promise<unknown>;
  startContinuousPolling(): Promise<void> | null;
  stopPolling(): Promise<void>;
  performSilentReconnect(maxRetries?: number): Promise<void>;
  applyProtocolCapabilities(): void;
  dispatchDashboardFrame(data: TelemetryData, options?: { skipOscFeed?: boolean }): void;
  dispatchAdcFrame(data: TelemetryData): void;
  wakeBgPause(): void;
  wakeNativeStream(payload?: unknown): void;
  waitWhileHidden(): Promise<void>;
  shouldArmNativeBg(): boolean;
  syncNativeBgConfig(): Promise<void> | void;
  triggerNativeForegroundResume(): Promise<void>;
  runNativeStreamSession(
    tabId: SessionTabId,
    onGoodFrame: () => void
  ): Promise<{ unsupported?: boolean; error?: Record<string, unknown> } | null>;
  tryFastKlineReinit(
    attemptLabel?: string,
    options?: { requirePolling?: boolean } | null
  ): Promise<{ fastOk: boolean; fiResp: string; data: TelemetryData | null; bleDead: boolean }>;
  verifyBleChipAlive(): Promise<boolean>;
  finishBusy(
    prevPolling: boolean,
    options?: { forceRestartPolling?: boolean } | null
  ): Promise<void>;
  reinitAfterTerminal(): Promise<void>;
  restoreTerminalBusConfig(): Promise<void>;
  getActiveObdSensorIds(): string[] | null;
}
