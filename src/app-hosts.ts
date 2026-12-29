/**
 * Фабрика типизированных Host-адаптеров для всех вертикальных срезов CarLab.
 */

import { UnitConverter } from './core/formula-engine';
import type { SessionController } from './core/session-controller';
import type { SessionBannerLevel, SessionTabId } from './core/session-types';
import type { AdapterDiagnosticsSummary, ElmTransportLike, UnitPreferences } from './core/types';
import type { ActuatorsHost, ActuatorsProtocolLike } from './features/actuators/shared';
import type { AdcHost } from './features/adc/store';
import {
  type ConnectionHost,
  initElmConnectionOptions,
  setDockDtcBadgeCount
} from './features/connection/store';
import { reloadAllSensorsPrefsFromStorage } from './features/dashboard/all-sensors-store';
import { reloadFlagsLayoutFromStorage } from './features/dashboard/flags-store';
import {
  type DashboardLoggerHost,
  nativeBgAudioEnabled,
  reloadLoggerPrefsFromStorage
} from './features/dashboard/logger-store';
import { type OscProtocolHint, oscEngine } from './features/dashboard/osc-engine';
import {
  isEditMode,
  refreshDashboardUnits,
  reloadRemovedCustomIdsFromStorage,
  toggleEditMode
} from './features/dashboard/store';
import type { DtcHost, DtcProtocolLike } from './features/dtc/shared';
import type { PassportHost, PassportProtocolLike } from './features/passport/store';
import type { ProfilesHost } from './features/profiles/store';
import type { TerminalHost, TerminalProtocolLike } from './features/terminal/store';
import { getLazyFeatureHooks } from './state/feature-hooks';
import { openAlert, openConfirm, openModal, showToast } from './state/modals';
import { dtcCount, setPeakRpm } from './state/telemetry';

export interface CarLabHosts {
  connection: ConnectionHost;
  logger: DashboardLoggerHost;
  dtc: DtcHost;
  adc: AdcHost;
  actuators: ActuatorsHost;
  terminal: TerminalHost;
  profiles: ProfilesHost;
  passport: PassportHost;
}

export function createCarLabHosts(session: SessionController): CarLabHosts {
  const showConfirmBool = (msg: string, opts?: Parameters<typeof openConfirm>[1]) =>
    openConfirm(msg, { ...(opts || {}), returnDetail: false });

  const passport: PassportHost = {
    getElm: () => session.elm as unknown as ElmTransportLike,
    getActiveProtocol: () => session.getActiveProtocol() as unknown as PassportProtocolLike,
    isObd2Mode: () => session.isObd2Mode(),
    isEcuChannelReady: () => session.isEcuChannelReady(),
    isActuatorBusy: () => session.isActuatorBusy,
    isDisconnectingOrReconnecting: () => session._disconnecting || session.isReconnecting,
    isPollingOrShouldBeConnected: () => session.isPolling || session.shouldBeConnected,
    beginBusyOperation: () => session.beginBusyOperation(false),
    stopPolling: () => session.stopPolling(),
    finishBusy: (prevPolling, opts) => session.finishBusy(prevPolling, opts),
    showToast: (msg, durationMs) => showToast(msg, durationMs),
    showConfirm: showConfirmBool,
    addCustomPidToActiveProfile: (pid) => session.addCustomPidToActiveProfile(pid)
  };

  const openPassport = (): void => {
    void import('./features/passport/store').then((m) => {
      m.openEcuPassportModalAction(passport);
    });
  };

  const openFreezeFrame = (): void => {
    void import('./features/passport/store').then((m) => {
      m.openFreezeFrameModalAction(passport);
    });
  };

  const openProfileModal = (): void => {
    const hook = getLazyFeatureHooks().openVehicleProfileModal;
    if (hook) hook();
    else openModal('vehicleProfile');
  };

  const connection: ConnectionHost = {
    isNativeApp: () => session.isNativeApp,
    getNativePlatform: () => session.nativePlatform,
    isNativeBgAudioEnabled: () => session._nativeBgAudioEnabled,
    isConnected: () => Boolean(session.elm.isConnected),
    isConnectingOrTransitioning: () =>
      session.connecting || session._disconnecting || session.isReconnecting,
    isRecordingOrUnsaved: () =>
      Boolean(session.logger.isRecording || session.logger.hasUnsavedTrip),
    isObd2Mode: () => session.isObd2Mode(),
    getActiveProfileName: () => session.activeProfile?.name || 'М73',
    getActiveProfileBadge: () => session.activeProfile?.shortBadge || 'М73',
    getTransportLabel: () => {
      const t = session.elm.transportType || session.elm.device?.transport || '';
      if (t === 'wifi') return 'Wi-Fi TCP';
      if (t === 'spp') return 'Bluetooth Classic SPP';
      if (session.isNativeApp) return 'Native BLE';
      return 'Web Bluetooth';
    },
    getObdBusSummary: () => {
      const proto = session.getActiveProtocol();
      const obdSrc = proto._canDelegate || proto;
      return {
        bus: obdSrc.detectedBus || proto.detectedProtocolName || 'OBD-II',
        pidCount: obdSrc.supportedMode01Pids ? obdSrc.supportedMode01Pids.size : 0
      };
    },
    getM73SuffixSupported: () => session.m73.singleFrameSuffixSupported,
    toggleConnection: () => session.toggleConnection(),
    switchTab: (tabId) => session.switchTab(tabId as SessionTabId),
    openVehicleProfileModal: openProfileModal,
    openSpeedTestModal: () => {
      const hook = getLazyFeatureHooks().openSpeedTestModal;
      if (hook) hook();
      else openModal('speedTest');
    },
    toggleDashboardEditMode: () => toggleEditMode(),
    isDashboardEditMode: () => isEditMode.value
  };

  const logger: DashboardLoggerHost = {
    getLogger: () => session.logger,
    isConnected: () => Boolean(session.elm.isConnected),
    isReconnectingOrPaused: () => session.isReconnecting || session.needsReconnectOnVisible,
    getCurrentTab: () => session.currentTab,
    getPeakRpm: () => session.peakRpm,
    resetPeakRpm: () => {
      session.peakRpm = 0;
      setPeakRpm(0);
    },
    isNativeApp: () => session.isNativeApp,
    getNativePlatform: () => session.nativePlatform,
    setNativeAudioKeepAlive: (enabled) => session.setNativeBgAudioEnabled(enabled),
    syncNativeBgConfig: () => {
      void session.syncNativeBgConfig();
    },
    startLogging: () => session.startLogging(),
    stopLogging: () => session.stopLogging(),
    toggleLogging: () => session.toggleLogging(),
    clearLastAutoSavedTrip: () => {
      session.lastAutoSavedTrip = null;
    },
    getLastAutoSavedTrip: () => session.lastAutoSavedTrip,
    isStoppingLogging: () => Boolean(session._stoppingLog),
    retrySaveUnsavedTrip: () => session.retrySaveUnsavedTrip(),
    exportLastAutoSavedTrip: () => session.exportLastAutoSavedTrip(),
    logSys: (type, msg) => session.logSys(type, msg),
    showToast: (msg, durationMs) => showToast(msg, durationMs),
    showConfirm: showConfirmBool,
    showAlert: (msg, opts) => openAlert(msg, opts)
  };

  const dtc: DtcHost = {
    getElm: () => session.elm as unknown as ElmTransportLike,
    getActiveProtocol: () => session.getActiveProtocol() as unknown as DtcProtocolLike,
    isEcuChannelReady: () => session.isEcuChannelReady(),
    isActuatorBusy: () => session.isActuatorBusy,
    isDisconnectingOrReconnecting: () => session._disconnecting || session.isReconnecting,
    isPollingOrShouldBeConnected: () => session.isPolling || session.shouldBeConnected,
    beginBusyOperation: () => session.beginBusyOperation(false),
    stopPolling: () => session.stopPolling(),
    finishBusy: (prevPolling, opts) => session.finishBusy(prevPolling, opts),
    readFresh2101ForSafety: (opts) => session.readFresh2101ForSafety(opts),
    updateDockDtcBadge: (count) => {
      setDockDtcBadgeCount(count);
      dtcCount.value = Math.max(0, Number(count) || 0);
    },
    openEcuPassportModal: openPassport,
    openFreezeFrameModal: openFreezeFrame,
    switchTab: (tabId) => session.switchTab(tabId),
    logSys: (type, msg) => session.logSys(type, msg),
    showToast: (msg, durationMs) => showToast(msg, durationMs),
    showConfirm: showConfirmBool,
    showAlert: (msg, opts) => openAlert(msg, opts)
  };

  const isActiveCanUdsBus = (): boolean => {
    const proto = session.getActiveProtocol();
    if (proto?._canDelegate?.nativeUdsActive || proto?.nativeUdsActive) return true;
    if (proto?._m73Delegate || proto?._legacyDelegate) return false;
    if (proto?.isInitialized && proto.detectedBus) return proto.detectedBus === 'CAN';
    return session.activeProfile?.protocolCode === '6';
  };

  const adc: AdcHost = {
    getLatestFrame2101: () => {
      const proto = session.getActiveProtocol();
      const src = proto && proto !== (session.m73 as unknown) ? proto : session.m73;
      const delegateTs = '_m73Delegate' in src ? src._m73Delegate?._lastFrame2101At : undefined;
      return {
        latestData: src.latestData,
        lastFrame2101At: (delegateTs || src._lastFrame2101At) ?? null,
        latestAdc: src.latestData?.adc ?? null
      };
    },
    getAdcProfile: () => {
      const proto = session.getActiveProtocol();
      return typeof proto?.getAdcProfile === 'function' ? proto.getAdcProfile() : 'm73_hfm5';
    },
    isCanAdcBus: isActiveCanUdsBus,
    openEcuPassportModal: openPassport,
    openVehicleProfileModal: openProfileModal
  };

  const actuators: ActuatorsHost = {
    getElm: () => session.elm as unknown as ElmTransportLike & { disconnect?: () => Promise<void> },
    getActiveProtocol: () => session.getActiveProtocol() as unknown as ActuatorsProtocolLike,
    getM73Protocol: () => {
      const proto = session.getActiveProtocol();
      if (proto && typeof proto.runActuatorTest === 'function') {
        return proto as unknown as ActuatorsProtocolLike;
      }
      return session.usesM73Pipeline() ? (session.m73 as unknown as ActuatorsProtocolLike) : null;
    },
    getActiveEcuFamily: () => {
      const proto = session.getActiveProtocol();
      if (typeof proto?.getActuatorFamilyId === 'function') {
        return proto.getActuatorFamilyId();
      }
      return (
        proto?.detectedFamily?.id ||
        session.activeProfile?.ecuFamily ||
        session.activeProfile?.id ||
        'vaz_m73'
      );
    },
    isCanActuatorBus: isActiveCanUdsBus,
    getCurrentTab: () => session.currentTab,
    isEcuChannelReady: () => session.isEcuChannelReady(),
    isActuatorBusy: () => session.isActuatorBusy,
    isPollingOrShouldBeConnected: () => session.isPolling || session.shouldBeConnected,
    isOperationAborted: (startTab) =>
      session.currentTab !== startTab ||
      !session.elm.isConnected ||
      session._disconnecting ||
      session.isReconnecting ||
      session.needsReconnectOnVisible ||
      session._cancelRegulatorRequested,
    getActiveRegulator: () =>
      session.activeRegulator as import('./features/actuators/index').ActiveRegulatorState | null,
    setActiveRegulator: (reg) => {
      session.activeRegulator = reg;
    },
    setForceRegulatorSend: (flag) => {
      session._forceRegulatorSend = flag;
    },
    setCancelRegulatorRequested: (flag) => {
      session._cancelRegulatorRequested = flag;
    },
    resetRegHoldFailCount: () => {
      session._regHoldFailCount = 0;
    },
    addPendingRelease: (idHex) => {
      session._pendingReleases.add(idHex);
    },
    clearPendingReleases: () => {
      session._pendingReleases.clear();
    },
    beginBusyOperation: (resetCancelAndAbort) =>
      session.beginBusyOperation(Boolean(resetCancelAndAbort)),
    endBusyAfterDisconnect: () => {
      session.isActuatorBusy = false;
      session._pendingReleases.clear();
      session.clearActiveRegulatorLocal();
    },
    setResettingEcu: (flag) => {
      session._resettingEcu = flag;
    },
    disconnectAfterEcuReset: async () => {
      session._connectSeq++;
      session.shouldBeConnected = false;
      session.userExplicitDisconnect = true;
      session._disconnecting = true;
      session.needsReconnectOnVisible = false;
      try {
        await session.elm.disconnect();
      } catch {
        // ignore disconnect errors during reset
      }
      try {
        await session.handleDisconnectedState();
      } finally {
        session._disconnecting = false;
      }
    },
    stopPolling: () => session.stopPolling(),
    finishBusy: (prevPolling) => session.finishBusy(prevPolling),
    readFresh2101ForSafety: (opts) => session.readFresh2101ForSafety(opts),
    delay: (ms) => session.delay(ms),
    syncNativeBgConfig: () => session.syncNativeBgConfig(),
    setConnectionStatus: (text, level) =>
      session.setConnectionStatus(text, (level as SessionBannerLevel) || 'normal'),
    restoreConnectedStatusIfReady: () => {
      if (session.elm.isConnected && !session.isReconnecting && !session._disconnecting) {
        const suffix = session.activeProfile?.shortBadge
          ? ` (${session.activeProfile.shortBadge})`
          : '';
        session.setConnectionStatus(`Подключено${suffix}`, 'normal');
      }
    },
    saveRawLogSnapshot: (reason, opts) => {
      void session.saveRawLogSnapshot(reason, opts);
    },
    logSys: (type, msg) => session.logSys(type, msg),
    showToast: (msg, durationMs) => showToast(msg, durationMs),
    showConfirm: showConfirmBool,
    showAlert: (msg, opts) => openAlert(msg, opts),
    openEcuPassportModal: openPassport,
    openVehicleProfileModal: openProfileModal
  };

  const terminal: TerminalHost = {
    getRawLogger: () => session.rawLogger,
    getElm: () => session.elm as unknown as ElmTransportLike,
    getActiveProtocol: () => session.getActiveProtocol() as unknown as TerminalProtocolLike,
    getCurrentTab: () => session.currentTab,
    isBusyOrTransitioning: () =>
      session.isActuatorBusy ||
      session.connecting ||
      session._disconnecting ||
      session.isReconnecting ||
      session.needsReconnectOnVisible,
    isManualCommandAborted: () =>
      !session.elm.isConnected ||
      session._disconnecting ||
      session.isReconnecting ||
      session.needsReconnectOnVisible,
    isPollingOrShouldBeConnected: () => session.isPolling || session.shouldBeConnected,
    isTerminalDirty: () => session._terminalDirtySession,
    useStableSuffixTiming: () => session.m73.singleFrameSuffixSupported !== false,
    getLastTerminalHeaderCmd: () => session._lastTerminalHeaderCmd,
    markTerminalCommandSent: ({ needsReinitAfter, isSetHeaderCmd, cmd }) => {
      session._lastManualTerminalAt = Date.now();
      session._terminalDirtySession = true;
      if (needsReinitAfter) session._terminalNeedsFullReinit = true;
      if (isSetHeaderCmd) session._lastTerminalHeaderCmd = cmd;
      const activeProto = session.getActiveProtocol() as {
        _busConfigDirty?: boolean;
        _canDelegate?: { _busConfigDirty?: boolean } | null;
        _m73Delegate?: { _busConfigDirty?: boolean } | null;
      } | null;
      if (activeProto && '_busConfigDirty' in activeProto) {
        activeProto._busConfigDirty = true;
      }
      if (activeProto?._canDelegate && '_busConfigDirty' in activeProto._canDelegate) {
        activeProto._canDelegate._busConfigDirty = true;
      }
      if (activeProto?._m73Delegate) {
        activeProto._m73Delegate._busConfigDirty = true;
      }
      if (session.m73 && session.usesM73Pipeline()) {
        session.m73._busConfigDirty = true;
      }
    },
    beginBusyOperation: (resetCancelFlags) => session.beginBusyOperation(Boolean(resetCancelFlags)),
    stopPolling: () => session.stopPolling(),
    finishBusy: (prevPolling) => session.finishBusy(prevPolling),
    readFresh2101ForSafety: (opts) => session.readFresh2101ForSafety(opts),
    getRawLogContext: () => session.getRawLogContext(),
    onClearTerminal: () => {
      session.rawLogger.clear();
    },
    showConfirm: showConfirmBool,
    showAlert: (msg, opts) => openAlert(msg, opts)
  };

  const profiles: ProfilesHost = {
    getProfileManager: () => session.profileManager,
    isConnected: () => Boolean(session.elm.isConnected),
    getAdapterSummary: () => {
      const st = session.elm.state as { getSummary?: () => AdapterDiagnosticsSummary } | null;
      return typeof st?.getSummary === 'function' ? st.getSummary() : null;
    },
    selectProfile: async (profileId) => {
      await session.selectVehicleProfile(profileId);
    },
    onUnitsChanged: (prefs: UnitPreferences) => {
      refreshDashboardUnits(prefs);
      oscEngine.syncChannelsForProfile(
        session.activeProfile,
        session.getActiveProtocol() as unknown as OscProtocolHint
      );
    },
    onEngineParamsChanged: (params) => {
      session.setEngineParams(params);
    },
    onSettingsBackupRestored: async () => {
      initElmConnectionOptions();
      const prefs = UnitConverter.getPreferences();
      refreshDashboardUnits(prefs);
      session.reloadEngineParamsFromStorage();
      reloadFlagsLayoutFromStorage();
      reloadLoggerPrefsFromStorage();
      session.setNativeBgAudioEnabled(nativeBgAudioEnabled.value);
      reloadRemovedCustomIdsFromStorage();
      reloadAllSensorsPrefsFromStorage();
      getLazyFeatureHooks().reloadSpeedTestFromStorage?.();
      oscEngine.reloadFromStorage();
      if (session.profileManager) {
        const restoredProfile = session.profileManager.reloadFromStorage();
        await session.selectVehicleProfile(restoredProfile.id);
      }
      oscEngine.syncChannelsForProfile(
        session.activeProfile,
        session.getActiveProtocol() as unknown as OscProtocolHint
      );
    },
    showToast: (msg, durationMs) => showToast(msg, durationMs),
    showConfirm: showConfirmBool,
    showAlert: (msg, opts) => openAlert(msg, opts)
  };

  return {
    connection,
    logger,
    dtc,
    adc,
    actuators,
    terminal,
    profiles,
    passport
  };
}
