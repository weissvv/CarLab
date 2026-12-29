/**
 * Единая сборка рантайма CarLab:
 *  - Связывает `SessionController`, транспорты (Web BLE / Native Capacitor), протоколы,
 *    логгеры (IndexedDB), платформенные хранители и сигналы всех вертикальных срезов.
 *  - Экспортирует фасад `window.M73App` для `NativeElm327BLE`, `TripLogger` и `RawCommandLogger`.
 */

import { type CarLabHosts, createCarLabHosts } from './app-hosts';
import { ItelmaM73Protocol } from './core/protocols/m73';
import { getObdExtraCsvSchema } from './core/sensors';
import { SessionController } from './core/session-controller';
import type { SessionProtocolLike, StreamableElmTransport } from './core/session-types';
import type { CustomPidDef, VehicleProfile } from './core/types';
import { VehicleProfileManager } from './core/vehicle-profiles';
import {
  evaluateAndStoreAdcHealth,
  resetAdcPending,
  resetAdcWindowState
} from './features/adc/store';
import {
  BackgroundKeeper,
  type RegisterSwFn,
  WakeLockManager
} from './features/connection/platform-keepers';
import { initPwaUpdater } from './features/connection/pwa-updater';
import {
  handleNativeScanResult,
  initElmConnectionOptions,
  pickNativeBleDevice,
  setDockDtcBadgeCount
} from './features/connection/store';
import {
  autoRecordEnabled,
  hideTripBanner,
  refreshHistoryCountAction,
  showTripSavedBanner,
  showTripUnsavedBanner,
  syncLoggerUiFromLogger
} from './features/dashboard/logger-store';
import { oscEngine } from './features/dashboard/osc-engine';
import {
  applyProfileContext,
  type DashboardProtocolHint,
  getActiveObdSensorIds
} from './features/dashboard/store';
import {
  appendTerminalEntry,
  refreshRawLogHistoryCount,
  syncTerminalFromLogger
} from './features/terminal/store';
import { getLazyFeatureHooks } from './state/feature-hooks';
import { cancelPendingConfirm, openAlert, openConfirm, showToast } from './state/modals';
import {
  setActiveProfile,
  setActiveTab,
  setActiveTransport,
  setConnectionState,
  setIsPolling,
  setLinkHealth,
  setPlatformContext,
  setPollHz,
  setStatusBanner
} from './state/session';
import { dtcCount, resetAdcFrame, setPeakRpm, updateTelemetry } from './state/telemetry';
import { RawCommandLogger } from './storage/raw-logger';
import { TripLogger } from './storage/trip-logger';
import { M73Native, NativeElm327BLE } from './transports/native-bridge';
import { Elm327BLE } from './transports/web-ble';

export interface M73AppFacade {
  elm: StreamableElmTransport;
  m73: ItelmaM73Protocol;
  session: SessionController;
  logger: TripLogger;
  rawLogger: RawCommandLogger;
  wakeLockMgr: WakeLockManager;
  bgKeeper: BackgroundKeeper;
  readonly peakRpm: number;
  showAlert: typeof openAlert;
  showToast: typeof showToast;
  pickNativeBleDevice: typeof pickNativeBleDevice;
  initPwaUpdater: (registerSWFn: RegisterSwFn) => void;
  toggleConnection: () => Promise<void>;
  switchTab: (tabId: Parameters<SessionController['switchTab']>[0]) => void;
}

export interface CarLabRuntime {
  session: SessionController;
  hosts: CarLabHosts;
  facade: M73AppFacade;
  mountLifecycle(): () => void;
}

function syncLoggerExtraColumns(
  logger: TripLogger,
  profile: VehicleProfile,
  protocol: SessionProtocolLike
): void {
  const isPureObd =
    typeof protocol.isPureObd2 === 'function'
      ? protocol.isPureObd2()
      : Boolean(protocol.capabilities?.obd2);
  const isObd = isPureObd || Boolean(protocol._canDelegate || protocol.nativeUdsActive);
  if (!isObd) {
    logger.configureExtraColumns([]);
    return;
  }
  const schema = getObdExtraCsvSchema().map((col) => ({
    key: col.key,
    title: col.title,
    isCustom: Boolean(col.isCustom)
  }));
  const obdSrc = protocol._canDelegate || protocol;
  const customPids = Array.isArray(obdSrc.customPids)
    ? (obdSrc.customPids as CustomPidDef[])
    : Array.isArray(profile.customPids)
      ? profile.customPids
      : [];
  for (const cp of customPids) {
    if (!cp?.id || cp.supported === false) continue;
    const unitPart = cp.unit ? ` (${cp.unit})` : '';
    schema.push({
      key: cp.id,
      title: `${cp.title || cp.shortTitle || cp.id}${unitPart}`,
      isCustom: true
    });
  }
  logger.configureExtraColumns(schema);
}

export function createCarLabRuntime(): CarLabRuntime {
  initElmConnectionOptions();
  const isNative = M73Native.isNative();
  const nativePlatform = M73Native.getPlatform();
  const elm = (isNative ? new NativeElm327BLE() : new Elm327BLE()) as StreamableElmTransport;
  const m73 = new ItelmaM73Protocol(elm as unknown as import('./core/types').ElmTransportLike);
  const profileManager = new VehicleProfileManager();
  const logger = new TripLogger();
  const rawLogger = new RawCommandLogger();
  const wakeLockMgr = new WakeLockManager();
  const bgKeeper = new BackgroundKeeper();

  let hostsRef: CarLabHosts | null = null;

  const session = new SessionController({
    elm,
    m73,
    profileManager,
    logger,
    rawLogger,
    wakeLockMgr,
    bgKeeper,
    nativeBridge: isNative ? M73Native : null,
    isNativeApp: isNative,
    nativePlatform,
    callbacks: {
      onConnectionPhase: (phase, transport) => {
        setConnectionState(
          phase,
          elm.device
            ? {
                id: elm.device.id,
                name: elm.device.name,
                transport:
                  (elm.device.transport as 'ble' | 'spp' | 'wifi' | 'web-ble' | 'mock') ||
                  (isNative ? 'ble' : 'web-ble')
              }
            : null
        );
        if (transport) {
          setActiveTransport(
            transport === 'ble' && !isNative
              ? 'web-ble'
              : (transport as 'ble' | 'spp' | 'wifi' | 'web-ble' | 'mock')
          );
        }
        syncLoggerUiFromLogger(logger, session.currentTab);
      },
      onLinkHealthChanged: (health) => setLinkHealth(health),
      onStatusBanner: (text, level) => setStatusBanner(text, level),
      onPollingChanged: (polling) => setIsPolling(polling),
      onPollHz: (hz) => setPollHz(hz),
      onTabChanged: (tabId) => {
        setActiveTab(tabId);
        syncLoggerUiFromLogger(logger, tabId);
      },
      onProfileApplied: (profile, protocol) => {
        setActiveProfile(profile, protocol.capabilities);
        applyProfileContext(profile, protocol as unknown as DashboardProtocolHint);
        syncLoggerExtraColumns(logger, profile, protocol);
      },
      onTelemetryFrame: (data, opts) => {
        updateTelemetry(data);
        getLazyFeatureHooks().feedSpeedTestSample?.(data.speed);
        if (!opts?.skipOscFeed) {
          oscEngine.feed(data as unknown as Record<string, unknown>);
        }
      },
      onAdcFrame: (data) => {
        if (!data.adc) return;
        const activeProto = session.getActiveProtocol();
        const adcProfile =
          typeof activeProto?.getAdcProfile === 'function'
            ? activeProto.getAdcProfile()
            : 'm73_hfm5';
        const frameSrc = activeProto || m73;
        const delegateTs =
          '_m73Delegate' in frameSrc ? frameSrc._m73Delegate?._lastFrame2101At : undefined;
        evaluateAndStoreAdcHealth(
          { adc: data.adc, customSensors: data.customSensors },
          {
            latestData: activeProto?.latestData ?? m73.latestData,
            lastFrame2101At: (delegateTs || frameSrc._lastFrame2101At) ?? null,
            adcProfile
          }
        );
      },
      onPeakRpmChanged: (peak) => setPeakRpm(peak),
      onDtcBadgeCount: (count) => {
        setDockDtcBadgeCount(count);
        dtcCount.value = count;
      },
      onActiveRegulatorSync: (key) => getLazyFeatureHooks().syncActiveRegulatorKey?.(key),
      onTerminalEntry: (type, msg, tab, meta) => {
        appendTerminalEntry(
          rawLogger,
          type,
          msg,
          tab,
          (meta as import('./storage/raw-logger').RawLogRecordMeta | null) ?? null
        );
      },
      onSyncTerminal: () => syncTerminalFromLogger(rawLogger),
      onResetAdcPending: () => resetAdcPending(),
      onResetAdcWindow: () => resetAdcWindowState(),
      onResetDtcErrorToIdle: () => getLazyFeatureHooks().resetDtcErrorToIdle?.(),
      onStopBodyLivePoll: () => getLazyFeatureHooks().stopBodyLivePollAndWait?.(),
      onReleaseRcoIfActive: () => {
        if (hostsRef) return getLazyFeatureHooks().releaseRcoIfActive?.(hostsRef.actuators);
      },
      onResetFeatureStatesOnDisconnect: () => {
        const lazyHooks = getLazyFeatureHooks();
        lazyHooks.resetActuatorsFeatureState?.();
        lazyHooks.resetPassportFeatureState?.();
        lazyHooks.resetSpeedTestSession?.();
        dtcCount.value = 0;
        resetAdcPending();
        resetAdcFrame();
      },
      onResetFeatureStatesOnProfileChange: () => {
        const lazyHooks = getLazyFeatureHooks();
        lazyHooks.resetActuatorsFeatureState?.();
        lazyHooks.resetDtcFeatureState?.();
        lazyHooks.resetPassportFeatureState?.();
        resetAdcPending();
        resetAdcWindowState();
        resetAdcFrame();
      },
      onStopOscLoop: () => oscEngine.stopOscLoop(),
      onLoggerStateChanged: () => syncLoggerUiFromLogger(logger, session.currentTab),
      onTripSavedBanner: (trip) => showTripSavedBanner(trip),
      onTripUnsavedBanner: (count, errMsg) => showTripUnsavedBanner(count, errMsg),
      onTripBannerHidden: () => hideTripBanner(),
      onRefreshHistoryCount: () => {
        if (hostsRef) void refreshHistoryCountAction(hostsRef.logger);
      },
      onRefreshRawLogHistoryCount: () => {
        if (hostsRef) void refreshRawLogHistoryCount(hostsRef.terminal);
      },
      getActiveObdSensorIds: () =>
        logger.isRecording
          ? null
          : getActiveObdSensorIds(Boolean(getLazyFeatureHooks().isSpeedTestActiveOrOpen?.())),
      isAutoRecordEnabled: () => autoRecordEnabled.value,
      showConfirm: (msg, opts) =>
        opts?.returnDetail
          ? openConfirm(msg, { ...opts, returnDetail: true })
          : openConfirm(msg, { ...(opts || {}), returnDetail: false }),
      showAlert: (msg, opts) => openAlert(msg, opts),
      showToast: (msg, durationMs) => showToast(msg, durationMs),
      cancelPendingConfirm: () => cancelPendingConfirm()
    }
  });

  const hosts = createCarLabHosts(session);
  hostsRef = hosts;

  session.onReleaseRegulatorRequest = (key) => {
    void getLazyFeatureHooks().releaseRegulator?.(hosts.actuators, key);
  };

  if (isNative && typeof document !== 'undefined') {
    document.documentElement?.classList?.add(
      nativePlatform === 'android' ? 'native-android-app' : 'native-ios-app'
    );
  }

  setPlatformContext(isNative, elm.transportType || (isNative ? 'ble' : 'web-ble'));
  session.applyProtocolCapabilities();

  logger.onStatsUpdate = (stats) => {
    syncLoggerUiFromLogger(logger, session.currentTab);
    if (stats && Number.isFinite(stats.hz)) {
      setPollHz(stats.hz);
    }
  };
  logger.onSaveError = (errMsg, count) => {
    showTripUnsavedBanner(count, errMsg);
  };

  const facade: M73AppFacade = {
    elm,
    m73,
    session,
    logger,
    rawLogger,
    wakeLockMgr,
    bgKeeper,
    get peakRpm() {
      return session.peakRpm;
    },
    showAlert: openAlert,
    showToast,
    pickNativeBleDevice,
    initPwaUpdater: (registerSWFn) => initPwaUpdater(registerSWFn),
    toggleConnection: () => session.toggleConnection(),
    switchTab: (tabId) => session.switchTab(tabId)
  };

  const mountLifecycle = (): (() => void) => {
    const onVisibility = (): void => {
      void session.handleVisibilityChange();
    };
    const onFocus = (): void => {
      void session.handleWindowFocus();
    };
    const onPageHide = (): void => {
      session.handlePageHide();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('beforeunload', onPageHide);
    }

    let disposed = false;
    const nativeListeners: Array<{ remove(): Promise<void> | void }> = [];
    const registerNative = (
      eventName: string,
      handler: (ev: Record<string, unknown>) => void
    ): void => {
      void M73Native.addListener(eventName, handler)
        .then((h) => {
          if (!h) return;
          if (disposed) {
            void h.remove();
            return;
          }
          nativeListeners.push(h);
        })
        .catch(() => {});
    };

    if (isNative) {
      elm.ensureListeners?.();
      registerNative('appBackground', () => {
        session.handleNativeAppBackground();
      });
      registerNative('appForeground', (ev) => {
        if (session._nativeBgActive || session._nativeBgPendingResume || ev?.bgPollerRunning) {
          void session.triggerNativeForegroundResume();
        }
      });
      registerNative('scanResult', (ev) => {
        handleNativeScanResult(ev);
      });

      void session.checkPendingNativeBackgroundLogs();
    }

    void refreshHistoryCountAction(hosts.logger);
    void refreshRawLogHistoryCount(hosts.terminal);
    if (session.activeProfile?.catalogStub) {
      void session.ensureActiveProfileLoaded().catch(() => {});
    }

    return () => {
      disposed = true;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('beforeunload', onPageHide);
      }
      for (const h of nativeListeners) {
        void h.remove();
      }
      elm.destroyListeners?.();
    };
  };

  return { session, hosts, facade, mountLifecycle };
}
