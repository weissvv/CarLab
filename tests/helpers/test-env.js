/**
 * Общие тестовые фабрики окружения, DOM, Capacitor и фреймов для CarLab.
 * Построены напрямую поверх TypeScript `SessionController` и Preact-срезов (`src/features/*`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { evaluateAdcHealth } from '../../src/core/adc-evaluator.ts';
import { ElmBusTracker } from '../../src/core/elm-bus-tracker.ts';
import { createUnitConverter, FormulaEngine } from '../../src/core/formula-engine.ts';
import { BaseProtocol } from '../../src/core/protocols/base.ts';
import { ItelmaM73Protocol } from '../../src/core/protocols/m73.ts';
import {
  BusProtocolDetector,
  IsoTpParser,
  Obd2Protocol,
  PollBatchScheduler
} from '../../src/core/protocols/obd2.ts';
import { VagTp20Protocol } from '../../src/core/protocols/vag-tp20.ts';
import { VazExtendedProtocol } from '../../src/core/protocols/vaz.ts';
import { VazBodyScanner } from '../../src/core/protocols/vaz-body-modules.ts';
import {
  getObdExtraCsvSchema,
  OSC_CHANNELS,
  resolveProfileGroup,
  SENSOR_DEFINITIONS,
  SensorRegistry
} from '../../src/core/sensors.ts';
import { SessionController } from '../../src/core/session-controller.ts';
import { canUseNativeStream } from '../../src/core/session-native-stream.ts';
import { runPollLoop } from '../../src/core/session-polling.ts';
import { SpeedTestEngine } from '../../src/core/speed-test.ts';
import { VehicleProfileManager } from '../../src/core/vehicle-profiles.ts';
import { createCarLabHosts } from '../../src/app-hosts.ts';
import * as ActuatorsFeature from '../../src/features/actuators/index.ts';
import * as AdcFeature from '../../src/features/adc/index.ts';
import * as ConnectionFeature from '../../src/features/connection/index.ts';
import * as DashboardFeature from '../../src/features/dashboard/index.ts';
import * as DtcFeature from '../../src/features/dtc/index.ts';
import * as PassportFeature from '../../src/features/passport/index.ts';
import * as ProfilesFeature from '../../src/features/profiles/index.ts';
import * as SpeedTestFeature from '../../src/features/speed-test/index.ts';
import * as TerminalFeature from '../../src/features/terminal/index.ts';
import { CarLabState } from '../../src/state/index.ts';
import {
  cancelPendingConfirm,
  openAlert,
  openConfirm,
  resolveDialog,
  showToast
} from '../../src/state/modals.ts';
import { RawCommandLogger, RawLogStorage } from '../../src/storage/raw-logger.ts';
import { TripLogger, TripStorage } from '../../src/storage/trip-logger.ts';
import { M73Native, NativeElm327BLE } from '../../src/transports/native-bridge.ts';
import { Elm327BLE } from '../../src/transports/web-ble.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT = path.resolve(__dirname, '../..');

export function readStylesCss() {
  const entryPath = path.join(ROOT, 'src', 'styles.css');
  const entryDir = path.dirname(entryPath);
  const entrySrc = fs.readFileSync(entryPath, 'utf8');
  return entrySrc.replace(
    /@import\s+['"]([^'"]+)['"]\s*;/g,
    (_, relPath) => fs.readFileSync(path.resolve(entryDir, relPath), 'utf8')
  );
}

function createTestSessionFacade(env) {
  const { ctx, doc, win } = env;
  const isNative = Boolean(win.M73Native && win.M73Native.isNative());
  const nativePlatform = isNative && typeof win.M73Native.getPlatform === 'function'
    ? win.M73Native.getPlatform()
    : 'web';

  const elm = isNative ? new ctx.NativeElm327BLE() : new ctx.Elm327BLE();
  const m73 = new win.ItelmaM73Protocol(elm);
  const profileManager = new win.VehicleProfileManager();
  const logger = new ctx.TripLogger();
  const rawLogger = new ctx.RawCommandLogger();
  const wakeLockMgr = new ConnectionFeature.WakeLockManager();
  const bgKeeper = new ConnectionFeature.BackgroundKeeper();
  const oscEngine = DashboardFeature.oscEngine;
  oscEngine.setUnitPrefsProvider(() => win.UnitConverter.getPreferences());
  oscEngine.clearHistory();
  oscEngine.stopOscLoop();

  CarLabState.resetAll();
  TerminalFeature.resetTerminalFeatureState();
  DtcFeature.resetDtcFeatureState();
  AdcFeature.resetAdcFeatureState();
  ActuatorsFeature.resetActuatorsFeatureState();
  ConnectionFeature.resetConnectionFeatureState();
  ConnectionFeature.resetPwaUpdaterState();
  DashboardFeature.resetDashboardFeatureState();
  DashboardFeature.resetLoggerFeatureState();
  ProfilesFeature.resetProfilesFeatureState();
  PassportFeature.resetPassportFeatureState();
  SpeedTestFeature.resetSpeedTestFeatureState();

  const nativeBridgeAdapter = isNative ? win.M73Native : null;

  const syncLoggerExtraColumns = (profile, protocol) => {
    const isObd = Boolean(protocol && protocol.capabilities && protocol.capabilities.obd2);
    if (!isObd) {
      logger.configureExtraColumns([]);
      return;
    }
    const schema = getObdExtraCsvSchema().map((c) => ({
      key: c.key,
      title: c.title,
      isCustom: Boolean(c.isCustom)
    }));
    const obdSrc = (protocol && protocol._canDelegate) || protocol;
    const customPids = (obdSrc && Array.isArray(obdSrc.customPids))
      ? obdSrc.customPids
      : ((profile && Array.isArray(profile.customPids)) ? profile.customPids : []);
    for (const cp of customPids) {
      if (!cp || !cp.id || cp.supported === false) continue;
      const unitPart = cp.unit ? ` (${cp.unit})` : '';
      schema.push({
        key: cp.id,
        title: `${cp.title || cp.shortTitle || cp.id}${unitPart}`,
        isCustom: true
      });
    }
    logger.configureExtraColumns(schema);
  };

  let hosts = null;
  let facade = null;

  const session = new SessionController({
    elm,
    m73,
    profileManager,
    logger,
    rawLogger,
    wakeLockMgr,
    bgKeeper,
    nativeBridge: nativeBridgeAdapter,
    isNativeApp: isNative,
    nativePlatform,
    storage: win.localStorage,
    getVisibilityState: () => (doc.visibilityState === 'hidden' ? 'hidden' : 'visible'),
    callbacks: {
      onConnectionPhase: (phase, transport) => {
        CarLabState.session.setConnectionState(phase, elm.device || null);
        if (transport) {
          CarLabState.session.setActiveTransport(
            transport === 'ble' && !isNative ? 'web-ble' : transport
          );
        }
      },
      onLinkHealthChanged: (health) => CarLabState.session.setLinkHealth(health),
      onStatusBanner: (text, level) => CarLabState.session.setStatusBanner(text, level),
      onPollingChanged: (polling) => CarLabState.session.setIsPolling(polling),
      onPollHz: (hz) => CarLabState.session.setPollHz(hz),
      onTabChanged: (tabId) => CarLabState.session.setActiveTab(tabId),
      onProfileApplied: (profile, protocol) => {
        CarLabState.session.setActiveProfile(profile, protocol.capabilities);
        DashboardFeature.applyProfileContext(profile, protocol);
        syncLoggerExtraColumns(profile, protocol);
      },
      onTelemetryFrame: (data, opts) => {
        CarLabState.telemetry.updateTelemetry(data);
        SpeedTestFeature.feedSpeedTestSample(data.speed);
        if (!opts || !opts.skipOscFeed) {
          oscEngine.feed(data);
        }
      },
      onAdcFrame: (data) => {
        if (!data || !data.adc) return;
        AdcFeature.evaluateAndStoreAdcHealth(
          { adc: data.adc },
          { latestData: session.m73.latestData, lastFrame2101At: session.m73._lastFrame2101At }
        );
      },
      onPeakRpmChanged: (peak) => CarLabState.telemetry.setPeakRpm(peak),
      onDtcBadgeCount: (count) => {
        ConnectionFeature.setDockDtcBadgeCount(count);
        CarLabState.telemetry.dtcCount.value = count;
      },
      onActiveRegulatorSync: (key) => ActuatorsFeature.syncActiveRegulatorKey(key),
      onTerminalEntry: (type, msg, tab, meta) => {
        TerminalFeature.appendTerminalEntry(rawLogger, type, msg, tab, meta || null);
      },
      onSyncTerminal: () => TerminalFeature.syncTerminalFromLogger(rawLogger),
      onResetAdcPending: () => AdcFeature.resetAdcPending(),
      onResetAdcWindow: () => AdcFeature.resetAdcWindowState(),
      onResetDtcErrorToIdle: () => DtcFeature.resetDtcErrorToIdle(),
      onStopOscLoop: () => oscEngine.stopOscLoop(),
      onLoggerStateChanged: () => DashboardFeature.syncLoggerUiFromLogger(logger, session.currentTab),
      onTripSavedBanner: (trip) => DashboardFeature.showTripSavedBanner(trip),
      onTripUnsavedBanner: (count, errMsg) => DashboardFeature.showTripUnsavedBanner(count, errMsg),
      onTripBannerHidden: () => DashboardFeature.hideTripBanner(),
      getActiveObdSensorIds: () =>
        logger.isRecording
          ? null
          : DashboardFeature.collectActiveObdSensorIds({
              visibleWidgetIds: DashboardFeature.dashboardLayout.value.map((w) => w.id),
              oscChannelId: oscEngine.oscChannel,
              isOscModalOpen: CarLabState.modals.isModalOpen('oscilloscope'),
              isSpeedTestActiveOrOpen: SpeedTestFeature.isSpeedTestActiveOrOpen()
            }),
      isAutoRecordEnabled: () => DashboardFeature.autoRecordEnabled.value,
      showConfirm: (msg, opts) => facade.showConfirm(msg, opts),
      showAlert: (msg, opts) => facade.showAlert(msg, opts),
      showToast: (msg, durationMs) => facade.showToast(msg, durationMs),
      cancelPendingConfirm: () => cancelPendingConfirm()
    }
  });

  hosts = createCarLabHosts(session);
  CarLabState.session.setPlatformContext(isNative, elm.transportType || (isNative ? 'ble' : 'web-ble'));
  session.applyProtocolCapabilities();

  win.addEventListener('pagehide', () => session.handlePageHide());

  logger.onStatsUpdate = (stats) => {
    DashboardFeature.syncLoggerUiFromLogger(logger, session.currentTab);
    if (stats && Number.isFinite(stats.hz)) CarLabState.session.setPollHz(stats.hz);
  };

  // Проксируем ключевые свойства/методы SessionController и Preact-срезов для тестов
  facade = {
    session,
    hosts,
    oscEngine,
    _adcHost: hosts.adc,
    _dtcHost: hosts.dtc,
    _actuatorsHost: hosts.actuators,
    _terminalHost: hosts.terminal,
    wakeLockMgr,
    bgKeeper,
    profileManager,
    logger,
    rawLogger,
    speedTest: SpeedTestFeature.speedTestEngine,
    get isNativeApp() { return session.isNativeApp; },
    set isNativeApp(v) { session.isNativeApp = Boolean(v); },
    get nativePlatform() { return session.nativePlatform; },
    set nativePlatform(v) { session.nativePlatform = v; },
    get elm() { return session.elm; },
    set elm(v) { session.elm = v; },
    get m73() { return session.m73; },
    set m73(v) { session.m73 = v; },
    get protocol() { return session.protocol; },
    set protocol(v) { session.protocol = v; },
    get activeProfile() { return session.activeProfile; },
    set activeProfile(v) { session.activeProfile = v; },
    get currentTab() { return session.currentTab; },
    set currentTab(v) { session.currentTab = v; },
    get isPolling() { return session.isPolling; },
    set isPolling(v) { session.isPolling = v; },
    get isActuatorBusy() { return session.isActuatorBusy; },
    set isActuatorBusy(v) { session.isActuatorBusy = v; },
    get isReconnecting() { return session.isReconnecting; },
    set isReconnecting(v) { session.isReconnecting = v; },
    get shouldBeConnected() { return session.shouldBeConnected; },
    set shouldBeConnected(v) { session.shouldBeConnected = v; },
    get needsReconnectOnVisible() { return session.needsReconnectOnVisible; },
    set needsReconnectOnVisible(v) { session.needsReconnectOnVisible = v; },
    get userExplicitDisconnect() { return session.userExplicitDisconnect; },
    set userExplicitDisconnect(v) { session.userExplicitDisconnect = v; },
    get _disconnecting() { return session._disconnecting; },
    set _disconnecting(v) { session._disconnecting = v; },
    get _nativeBgActive() { return session._nativeBgActive; },
    set _nativeBgActive(v) { session._nativeBgActive = v; },
    get _nativeBgPendingResume() { return session._nativeBgPendingResume; },
    set _nativeBgPendingResume(v) { session._nativeBgPendingResume = v; },
    get _terminalDirtySession() { return session._terminalDirtySession; },
    set _terminalDirtySession(v) { session._terminalDirtySession = v; },
    get _terminalNeedsFullReinit() { return session._terminalNeedsFullReinit; },
    set _terminalNeedsFullReinit(v) { session._terminalNeedsFullReinit = v; },
    get _deferredTerminalReinit() { return session._deferredTerminalReinit; },
    set _deferredTerminalReinit(v) { session._deferredTerminalReinit = v; },
    get _pendingReleases() { return session._pendingReleases; },
    get activeRegulator() { return session.activeRegulator; },
    set activeRegulator(v) { session.activeRegulator = v; },
    get _cancelRegulatorRequested() { return session._cancelRegulatorRequested; },
    set _cancelRegulatorRequested(v) { session._cancelRegulatorRequested = v; },
    get peakRpm() { return session.peakRpm; },
    set peakRpm(v) { session.peakRpm = v; },
    get lastAutoSavedTrip() { return session.lastAutoSavedTrip; },
    set lastAutoSavedTrip(v) { session.lastAutoSavedTrip = v; },
    get delay() { return session.delay.bind(session); },
    set delay(fn) { session.delay = fn; },
    get performSilentReconnect() { return session.performSilentReconnect; },
    set performSilentReconnect(fn) { session.performSilentReconnect = fn; },
    get startContinuousPolling() { return session.startContinuousPolling.bind(session); },
    set startContinuousPolling(fn) { session.startContinuousPolling = fn; },
    get stopPolling() { return session.stopPolling.bind(session); },
    set stopPolling(fn) { session.stopPolling = fn; },
    get stopLogging() { return session.stopLogging.bind(session); },
    set stopLogging(fn) { session.stopLogging = fn; },
    get _tryFastKlineReinit() { return session.tryFastKlineReinit; },
    set _tryFastKlineReinit(fn) { session.tryFastKlineReinit = fn; },
    get _readFresh2101ForSafety() { return session.readFresh2101ForSafety; },
    set _readFresh2101ForSafety(fn) { session.readFresh2101ForSafety = fn; },
    get _reinitAfterTerminal() { return session.reinitAfterTerminal; },
    set _reinitAfterTerminal(fn) { session.reinitAfterTerminal = fn; },
    get _restoreTerminalBusConfig() { return session.restoreTerminalBusConfig; },
    set _restoreTerminalBusConfig(fn) { session.restoreTerminalBusConfig = fn; },
    get _waitWhileHidden() { return session.waitWhileHidden.bind(session); },
    set _waitWhileHidden(fn) { session.waitWhileHidden = fn; },
    get _wakeBgPause() { return session.wakeBgPause.bind(session); },
    set _wakeBgPause(fn) { session.wakeBgPause = fn; },
    get _saveRawLogSnapshot() { return session.saveRawLogSnapshot.bind(session); },
    set _saveRawLogSnapshot(fn) { session.saveRawLogSnapshot = fn; },
    get _finishBusy() { return session.finishBusy; },
    set _finishBusy(fn) { session.finishBusy = fn; },

    showConfirm: (msg, opts) =>
      opts && opts.returnDetail
        ? openConfirm(msg, { ...opts, returnDetail: true })
        : openConfirm(msg, { ...(opts || {}), returnDetail: false }),
    showAlert: (msg, opts) => openAlert(msg, opts),
    showToast: (msg, durationMs) => showToast(msg, durationMs),
    _closeConfirm: (result, opts) => resolveDialog(result, opts),

    getActiveProtocol: () => session.getActiveProtocol(),
    isObd2Mode: () => session.isObd2Mode(),
    _setConnectionStatus: (text, level) => session.setConnectionStatus(text, level),
    _scheduleDashboardRender: (data, opts) => session.dispatchDashboardFrame(data, opts),
    switchTab: (tabId) => session.switchTab(tabId),
    toggleConnection: () => session.toggleConnection(),
    handleUnexpectedDisconnect: () => session.handleUnexpectedDisconnect(),
    handleVisibilityChange: () => session.handleVisibilityChange(),
    handleWindowFocus: () => session.handleWindowFocus(),
    handleDisconnectedState: () => session.handleDisconnectedState(),
    handlePageHide: () => session.handlePageHide(),
    _pollLoop: () => runPollLoop(session),
    _shouldArmNativeBg: () => session.shouldArmNativeBg(),
    _syncNativeBgConfig: () => session.syncNativeBgConfig(),
    _resumeFromNativeBackground: () => session.resumeFromNativeBackground(),
    _checkPendingNativeBackgroundLogs: () => session.checkPendingNativeBackgroundLogs(),
    _canUseNativeStream: () => canUseNativeStream(session),
    _exportLastAutoSavedTrip: () => session.exportLastAutoSavedTrip(),
    selectVehicleProfile: (id) => session.selectVehicleProfile(id),
    setUnitPreferences: (prefs) => ProfilesFeature.setUnitPreferencesAction(hosts.profiles, prefs),
    _applyProtocolCapabilitiesUI: () => session.applyProtocolCapabilities(),
    getActiveObdSensorIds: () => session.getActiveObdSensorIds(),
    openVehicleProfileModal: () => ProfilesFeature.openVehicleProfileModal(),
    closeVehicleProfileModal: () => ProfilesFeature.closeVehicleProfileModal(),
    initPwaUpdater: (fn) => ConnectionFeature.initPwaUpdater(fn),

    sendManualCommand: (cmd) => TerminalFeature.sendManualTerminalCommand(hosts.terminal, cmd),
    readDtc: () => DtcFeature.readDtcAction(hosts.dtc),
    clearDtc: () => DtcFeature.clearDtcAction(hosts.dtc),
    adjustRegulator: (key, delta) => ActuatorsFeature.adjustRegulatorAction(hosts.actuators, key, delta),
    applyRegulator: (key) => ActuatorsFeature.applyRegulatorAction(hosts.actuators, key),
    releaseRegulator: (key) => ActuatorsFeature.releaseRegulatorAction(hosts.actuators, key),
    testActuator: (id) => ActuatorsFeature.testActuatorAction(hosts.actuators, id),
    resetWithInit: () => ActuatorsFeature.resetWithInitAction(hosts.actuators),
    updateAdcUI: (data, opts) =>
      AdcFeature.evaluateAndStoreAdcHealth(
        data,
        {
          latestData: session.m73.latestData,
          lastFrame2101At: session.m73._lastFrame2101At,
          skipSignalUpdate: Boolean(opts && opts.skipSignalBridge)
        },
        opts
      ),
    evaluateAdcHealth: (data, opts) =>
      AdcFeature.evaluateAndStoreAdcHealth(
        data,
        {
          latestData: session.m73.latestData,
          lastFrame2101At: session.m73._lastFrame2101At,
          skipSignalUpdate: true
        },
        opts
      )
  };

  // Пробрасываем на хосты актуальные тестовые моки showConfirm / showAlert / showToast
  for (const h of [hosts.dtc, hosts.actuators, hosts.terminal, hosts.logger, hosts.passport, hosts.profiles]) {
    if ('showConfirm' in h) h.showConfirm = (msg, opts) => facade.showConfirm(msg, opts);
    if ('showAlert' in h) h.showAlert = (msg, opts) => facade.showAlert(msg, opts);
    if ('showToast' in h) h.showToast = (msg, dur) => facade.showToast(msg, dur);
  }

  win.M73App = facade;
  return facade;
}

function loadAppContext(extraGlobals = {}) {
  const listeners = { window: new Map(), document: new Map() };
  const elements = new Map();

  function makeElement(id) {
    const classes = new Set();
    const attrs = new Map();
    const el = {
      id,
      textContent: '',
      innerHTML: '',
      value: '',
      disabled: false,
      checked: false,
      style: {},
      dataset: {},
      isConnected: true,
      parentNode: null,
      children: [],
      _classes: classes,
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(val) {
        classes.clear();
        String(val || '').trim().split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
      classList: {
        add(...cls) { cls.forEach((c) => { if (c) classes.add(c); }); },
        remove(...cls) { cls.forEach((c) => classes.delete(c)); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) { classes.delete(c); return false; }
            classes.add(c); return true;
          }
          if (force) classes.add(c); else classes.delete(c);
          return !!force;
        },
        contains(c) { return classes.has(c); }
      },
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild(child) {
        if (child && !this.children.includes(child)) {
          child.parentNode = this;
          child.isConnected = true;
          this.children.push(child);
        }
        return child;
      },
      remove() {
        this.isConnected = false;
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
        }
        this.parentNode = null;
      },
      getContext() {
        return {
          save() {}, restore() {}, scale() {}, clearRect() {},
          beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
          closePath() {}, stroke() {}, fill() {}, arc() {}, rect() {}, clip() {},
          setLineDash() {}, fillText() {},
          createLinearGradient() { return { addColorStop() {} }; }
        };
      },
      closest() { return null; }
    };
    return el;
  }

  function getOrCreateEl(id) {
    if (!elements.has(id)) {
      elements.set(id, makeElement(id));
    }
    return elements.get(id);
  }

  const doc = {
    visibilityState: 'visible',
    addEventListener(ev, fn) {
      if (!listeners.document.has(ev)) listeners.document.set(ev, []);
      listeners.document.get(ev).push(fn);
    },
    removeEventListener() {},
    getElementById(id) { return getOrCreateEl(id); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) {
      const el = makeElement(tag);
      el.click = () => {};
      return el;
    },
    createDocumentFragment() { return { appendChild() {} }; },
    head: { appendChild() {}, removeChild() {} },
    body: { appendChild() {}, removeChild() {} }
  };

  const storage = new Map();
  const localStorageStub = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
    clear() { storage.clear(); }
  };

  class FakeAudio {
    constructor() { this.loop = false; this.volume = 1; this.src = ''; }
    play() { return Promise.resolve(); }
    pause() {}
    setAttribute() {}
  }

  const win = {
    document: doc,
    navigator: { bluetooth: {}, userAgent: 'NodeTest' },
    localStorage: localStorageStub,
    location: { reload() {} },
    Audio: FakeAudio,
    requestAnimationFrame(cb) { return setTimeout(() => cb(Date.now()), 16); },
    cancelAnimationFrame(id) { clearTimeout(id); },
    URL: {
      createObjectURL() { return 'blob:test'; },
      revokeObjectURL() {}
    },
    Blob: class FakeBlob {
      constructor(parts = [], opts = {}) {
        this.parts = parts;
        this.type = opts && opts.type;
        const buffers = parts.map((p) => {
          if (p instanceof Uint8Array) return Buffer.from(p.buffer, p.byteOffset, p.byteLength);
          if (p instanceof ArrayBuffer) return Buffer.from(p);
          if (p && typeof p === 'object' && p._buf instanceof Uint8Array) return Buffer.from(p._buf);
          if (p && typeof p === 'object' && 'textContent' in p) return Buffer.from(String(p.textContent), 'utf8');
          return Buffer.from(String(p), 'utf8');
        });
        this._buf = Buffer.concat(buffers);
        this.size = this._buf.length;
      }
      get textContent() { return this._buf.toString('utf8'); }
      slice(start = 0, end = this.size, contentType = '') {
        const s = Math.max(0, start < 0 ? this.size + start : start);
        const e = Math.min(this.size, end < 0 ? this.size + end : end);
        const sub = this._buf.subarray(s, Math.max(s, e));
        return new win.Blob([new Uint8Array(sub)], { type: contentType });
      }
      async arrayBuffer() {
        return this._buf.buffer.slice(this._buf.byteOffset, this._buf.byteOffset + this._buf.byteLength);
      }
    },
    File: class FakeFile {
      constructor(parts, name, opts) { this.parts = parts; this.name = name; this.type = opts && opts.type; }
      get textContent() { return this.parts.map((p) => (p && typeof p === 'object' && 'textContent' in p) ? p.textContent : String(p)).join(''); }
    },
    addEventListener(ev, fn) {
      if (!listeners.window.has(ev)) listeners.window.set(ev, []);
      listeners.window.get(ev).push(fn);
    },
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    performance: { now: () => Date.now() },
    TextEncoder,
    TextDecoder,
    Uint8Array,
    DataView,
    ArrayBuffer,
    Map,
    Set,
    Promise,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    JSON,
    console,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (str) => Buffer.from(str, 'base64').toString('binary'),
    ...extraGlobals
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;

  // Синхронизируем изолированные браузерные глобалы в globalThis для TS-модулей
  Object.defineProperty(globalThis, 'window', {
    value: win,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageStub,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: win.navigator,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, 'Blob', {
    value: win.Blob,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, 'File', {
    value: win.File,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, 'performance', {
    value: win.performance,
    configurable: true,
    writable: true
  });
  if (typeof globalThis.URL === 'function') {
    globalThis.URL.createObjectURL = (...args) => win.URL.createObjectURL(...args);
    globalThis.URL.revokeObjectURL = (...args) => win.URL.revokeObjectURL(...args);
  }
  if (extraGlobals.Capacitor) {
    globalThis.Capacitor = extraGlobals.Capacitor;
  } else {
    delete globalThis.Capacitor;
  }

  const isCtxBgFrozen = () => {
    if (win.M73Native && typeof win.M73Native.isNative === 'function' && win.M73Native.isNative()) {
      return false;
    }
    return doc.visibilityState === 'hidden';
  };

  class CtxItelmaM73Protocol extends ItelmaM73Protocol {
    constructor(elm, opts) {
      super(elm, { isBgFrozen: isCtxBgFrozen, ...(opts || {}) });
    }
  }

  class CtxVehicleProfileManager extends VehicleProfileManager {
    constructor(opts) {
      super({
        storageProvider: () => win.localStorage,
        m73Options: { isBgFrozen: isCtxBgFrozen },
        ...(opts || {})
      });
    }
  }

  win.evaluateAdcHealth = evaluateAdcHealth;
  win.ElmBusTracker = ElmBusTracker;
  win.FormulaEngine = FormulaEngine;
  win.UnitConverter = createUnitConverter(() => win.localStorage);
  win.SensorRegistry = SensorRegistry;
  win.BaseProtocol = BaseProtocol;
  win.ItelmaM73Protocol = CtxItelmaM73Protocol;
  win.BusProtocolDetector = BusProtocolDetector;
  win.IsoTpParser = IsoTpParser;
  win.PollBatchScheduler = PollBatchScheduler;
  win.Obd2Protocol = Obd2Protocol;
  win.VazExtendedProtocol = VazExtendedProtocol;
  win.VazBodyScanner = VazBodyScanner;
  win.VagTp20Protocol = VagTp20Protocol;
  win.VehicleProfileManager = CtxVehicleProfileManager;
  win.SpeedTestEngine = SpeedTestEngine;
  win.CarLabSensors = {
    SENSOR_DEFINITIONS,
    OSC_CHANNELS,
    getObdExtraCsvSchema,
    resolveProfileGroup
  };
  win.CarLabState = CarLabState;
  win.CarLabFeatures = {
    terminal: TerminalFeature,
    dtc: DtcFeature,
    adc: AdcFeature,
    actuators: ActuatorsFeature,
    connection: ConnectionFeature,
    dashboard: DashboardFeature,
    profiles: ProfilesFeature,
    passport: PassportFeature,
    speedTest: SpeedTestFeature
  };

  win.Elm327BLE = Elm327BLE;
  win.M73Native = M73Native;
  win.NativeElm327BLE = NativeElm327BLE;
  win.TripStorage = TripStorage;
  win.TripLogger = TripLogger;
  win.RawLogStorage = RawLogStorage;
  win.RawCommandLogger = RawCommandLogger;

  const ctx = vm.createContext(win);

  const env = { ctx, doc, win, listeners, getOrCreateEl, elements, makeElement };
  win.M73Application = function TestM73Application() {
    return createTestSessionFacade(env);
  };
  return env;
}

function makeTestApp(extraGlobals = {}) {
  const env = loadAppContext(extraGlobals);
  const app = createTestSessionFacade(env);
  app._alerts = [];
  app.showAlert = (msg, opts) => { app._alerts.push({ msg, opts }); };
  app.showConfirm = async () => true;
  app.delay = async () => {};
  return { ...env, app };
}

function makeFakeElm(handler) {
  const sent = [];
  const logs = [];
  return {
    isConnected: true,
    isBusy: false,
    sent,
    logs,
    onLog: null,
    log(type, msg, meta = null) {
      logs.push({ type, msg, meta });
      if (typeof this.onLog === 'function') this.onLog(type, msg, meta);
    },
    async send(cmd, timeoutMs) {
      sent.push({ cmd, timeoutMs });
      return handler ? await handler(cmd, timeoutMs, sent.length) : 'OK';
    },
    async disconnect() { this.isConnected = false; }
  };
}

function buildSample6101Hex() {
  const payload = new Array(72).fill(0);
  payload[2] = Math.round((90 + 48) / 0.75);  // temp = 90.0°C (184)
  payload[3] = Math.round((24 + 48) / 0.75);  // intakeTemp = 24.0°C (96)
  payload[4] = Math.round(14.0 / 0.073765);   // voltage ≈ 14.02V (190)
  payload[5] = 48;                            // speed = 60 km/h (48 * 1.25)
  payload[6] = 51;                            // throttle = 19.92% (51 * 100 / 256)
  payload[7] = 21;                            // rpm = 840 (21 * 40)
  payload[8] = 0x00; payload[9] = 0x64;       // maf = 10.0 kg/h (100 / 10)
  payload[10] = 16;                           // spark = 12.0° (16 * 0.75)
  payload[16] = 0x00; payload[17] = 225;      // injTime = 3.00 ms (225 / 75)
  payload[19] = 45;                           // iacSteps = 45
  payload[36] = 0x00; payload[37] = 0x03;     // cyl1 = 3
  payload[38] = 0x00; payload[39] = 0x05;     // cyl3 = 5
  payload[40] = 0x00; payload[41] = 0x01;     // cyl4 = 1
  payload[42] = 0x00; payload[43] = 0x02;     // cyl2 = 2
  payload[62] = 0x01;                         // flags.idle = true
  payload[63] = 0x08;                         // flags.lambda = true
  const bytes = [0x61, 0x01, ...payload];
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
}

function makeMockCapacitor(overrides = {}) {
  const calls = [];
  const listeners = new Map();
  let exportSeq = 0;
  const exportSessions = new Map();
  const plugin = {
    async startScan(arg) { calls.push(['startScan', arg]); },
    async stopScan() { calls.push(['stopScan']); },
    async connect(arg) { calls.push(['connect', arg]); return { id: arg.deviceId, name: 'MockELM' }; },
    async disconnect() { calls.push(['disconnect']); },
    async send(arg) {
      calls.push(['send', arg]);
      if (overrides.onSend) return overrides.onSend(arg);
      return { response: 'OK', rttMs: 12, zeroRxTimeouts: 0 };
    },
    async isConnected() { calls.push(['isConnected']); return { connected: true, id: 'UUID-1', name: 'MockELM', zeroRxTimeouts: 0 }; },
    async setKeepScreenOn(arg) { calls.push(['setKeepScreenOn', arg]); },
    async setAudioKeepAlive(arg) { calls.push(['setAudioKeepAlive', arg]); },
    async configureBackgroundPolling(arg) { calls.push(['configureBackgroundPolling', arg]); },
    async startBackgroundPolling() { calls.push(['startBackgroundPolling']); },
    async stopBackgroundPolling() {
      calls.push(['stopBackgroundPolling']);
      return overrides.stopResult || { sessionFile: '', tripId: 0, tripStartedAt: 0, frames: [], events: [], releasedRegulatorId: '', bleConnected: true };
    },
    async getPendingBackgroundLog() {
      calls.push(['getPendingBackgroundLog']);
      return overrides.pendingLog || { hasPending: false };
    },
    async clearPendingBackgroundLog(arg) { calls.push(['clearPendingBackgroundLog', arg]); },
    async beginFileExport(arg) {
      calls.push(['beginFileExport', arg]);
      if (overrides.onBeginFileExport) return overrides.onBeginFileExport(arg);
      const handle = `export-${++exportSeq}`;
      exportSessions.set(handle, { fileName: arg.fileName, mimeType: arg.mimeType, chunks: [] });
      return { handle };
    },
    async appendFileChunk(arg) {
      calls.push(['appendFileChunk', arg]);
      if (overrides.onAppendFileChunk) return overrides.onAppendFileChunk(arg);
      const sess = exportSessions.get(arg.handle);
      if (!sess) throw new Error('Неизвестный handle экспорта');
      sess.chunks.push(Buffer.from(arg.base64Chunk || '', 'base64'));
    },
    async finishFileExport(arg) {
      calls.push(['finishFileExport', arg]);
      if (overrides.onFinishFileExport) return overrides.onFinishFileExport(arg);
      const sess = exportSessions.get(arg.handle);
      if (!sess) throw new Error('Неизвестный handle экспорта');
      exportSessions.delete(arg.handle);
      return { path: `/tmp/${sess.fileName}` };
    },
    async abortFileExport(arg) {
      calls.push(['abortFileExport', arg]);
      if (overrides.onAbortFileExport) return overrides.onAbortFileExport(arg);
      exportSessions.delete(arg && arg.handle);
    },
    async saveAndShareFile(arg) { calls.push(['saveAndShareFile', arg]); return { path: `/tmp/${arg.fileName}` }; },
    async getAppInfo() { calls.push(['getAppInfo']); return { platform: 'ios', version: '58.0', build: '1', bundleId: 'io.github.weissvv.carlab', audioKeepAlive: true }; },
    async addListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      return { remove() {} };
    }
  };
  return {
    calls,
    listeners,
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: { M73Ble: plugin }
    }
  };
}

function makeInteractiveDashboardEnv() {
  const { app, ...env } = makeTestApp();
  return { ...env, app, dashboard: DashboardFeature, oscEngine: app.oscEngine };
}

export {
  loadAppContext,
  makeTestApp,
  makeFakeElm,
  buildSample6101Hex,
  makeMockCapacitor,
  makeInteractiveDashboardEnv
};
