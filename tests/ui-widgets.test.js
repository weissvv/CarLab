/**
 * Регрессионные тесты dashboard-срезов (`src/features/dashboard/`), модальных окон,
 * touch-жестов и адаптивной сетки CarLab v60.2 (Preact + Signals).
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'vitest';
import { loadCatalogProfile } from '../src/core/profiles-catalog/index.ts';
import {
  MIKAS12_BIFUEL_CUSTOM_PIDS,
  MikasFrameParsers,
  MikasKwpProtocol
} from '../src/core/protocols/mikas-kwp.ts';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20.ts';
import {
  VAZ_M74_KLINE_2102_CUSTOM_PIDS,
  VAZ_M74_KLINE_2107_CUSTOM_PIDS,
  VazExtendedProtocol
} from '../src/core/protocols/vaz.ts';
import { VAZ_ECU_FAMILIES } from '../src/core/protocols/vaz-firmware-registry.ts';
import {
  EMS312X_EXTRA_FLAG_KEYS,
  EMS312X_EXTRA_SENSOR_IDS,
  EMS3132_CUSTOM_SENSOR_DEFS,
  EMS3132_EXTRA_FLAG_KEYS,
  EMS3132_EXTRA_SENSOR_IDS,
  getEms312xCustomSensorDefs,
  VazEms31xxProtocol
} from '../src/core/protocols/vaz-ems31xx.ts';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline.ts';
import {
  VAZ_CAN_220001_CUSTOM_PIDS,
  VAZ_CAN_220002_CUSTOM_PIDS,
  VAZ_CAN_220006_ME17_CUSTOM_PIDS,
  VAZ_CAN_220007_CUSTOM_PIDS,
  VAZ_CAN_22000C_CNG_CUSTOM_PIDS,
  VazCanUdsProtocol
} from '../src/core/protocols/vaz-can-uds.ts';
import {
  ADC_CHANNELS,
  CNG_ADC_CHANNELS,
  EXTENDED_ADC_CHANNELS,
  formatExtendedAdcValue
} from '../src/features/adc/channels.ts';
import {
  ROOT,
  readStylesCss,
  loadAppContext,
  makeTestApp,
  makeFakeElm,
  makeInteractiveDashboardEnv
} from './helpers/test-env.js';

// 27. Очередь showAlert() поверх открытого showConfirm()
test('SessionController / modals store queues showAlert while showConfirm is open and shows it after close', async () => {
  const env = loadAppContext();
  const app = vm.runInContext('new M73Application()', env.ctx);
  const modals = env.win.CarLabState.modals;
  const confirmPromise = app.showConfirm('Подтвердить действие?');
  assert.strictEqual(modals.activeDialog.value.mode, 'confirm');

  let alertResolved = false;
  const alertPromise = app.showAlert('Важное уведомление').then(() => { alertResolved = true; });
  assert.strictEqual(modals.queuedAlertCount.value, 1, 'alert must be queued while confirm is open');
  assert.strictEqual(alertResolved, false);

  // Закрываем confirm -> автоматически открывается отложенный alert
  app._closeConfirm(false);
  assert.strictEqual(await confirmPromise, false);
  assert.strictEqual(modals.activeDialog.value.mode, 'alert');
  assert.strictEqual(modals.activeDialog.value.message, 'Важное уведомление');

  app._closeConfirm(true);
  await alertPromise;
  assert.strictEqual(alertResolved, true);
});

// 37. Очередь alert не затирается, когда showConfirm вытесняет открытый alert
test('Modals store showConfirm displacing an open alert preserves subsequent queued alerts', async () => {
  const env = loadAppContext();
  const app = vm.runInContext('new M73Application()', env.ctx);
  const modals = env.win.CarLabState.modals;

  const a1 = app.showAlert('Alert 1');
  const a2 = app.showAlert('Alert 2');
  assert.strictEqual(modals.activeDialog.value.mode, 'alert');
  assert.strictEqual(modals.queuedAlertCount.value, 1);

  const c1 = app.showConfirm('Confirm 1');
  await a1;
  assert.strictEqual(modals.activeDialog.value.mode, 'confirm');
  assert.strictEqual(modals.activeDialog.value.message, 'Confirm 1');
  assert.strictEqual(modals.queuedAlertCount.value, 1, 'Alert 2 must stay queued instead of replacing Confirm 1');

  app._closeConfirm(true);
  assert.strictEqual(await c1, true);
  assert.strictEqual(modals.activeDialog.value.mode, 'alert');
  assert.strictEqual(modals.activeDialog.value.message, 'Alert 2');

  app._closeConfirm(true);
  await a2;
});

// 40. Dashboard store защищён от битого JSON ([null]) и oscEngine.togglePause сбрасывает _lastPointTime
test('Dashboard store ignores corrupt layout array and OscilloscopeEngine resets _lastPointTime on unpause', () => {
  const { win } = loadAppContext();
  const dash = win.CarLabFeatures.dashboard;
  dash.resetDashboardFeatureState();
  const key = dash.getStorageKeyForGroup('m73');
  win.localStorage.setItem(key, JSON.stringify([null, { id: 'nonexistent-widget' }]));
  dash.applyProfileContext({ id: 'vaz_m73', protocolType: 'm73' }, null);

  const ids = dash.dashboardLayout.value.map((w) => w.id);
  assert.ok(ids.includes('maf') && ids.includes('logger-card'), 'corrupt layout must fall back to default M73 widgets');
  assert.strictEqual(win.localStorage.getItem(key), null, 'corrupt layout entry must be cleared');

  // togglePause сбрасывает _lastPointTime при снятии паузы
  const osc = new dash.OscilloscopeEngine(() => win.UnitConverter.getPreferences());
  osc.isOscPaused = true;
  osc._lastPointTime = 12345;
  osc.drawOscilloscope = () => {};
  osc.ensureOscLoop = () => {};
  osc.togglePause();
  assert.strictEqual(osc.isOscPaused, false);
  assert.strictEqual(osc._lastPointTime, 0, 'unpausing oscilloscope must reset _lastPointTime');
});

// 41. Виброустойчивый тап по кнопке «Штатно (ЭБУ)»: срабатывает на pointerup (<= 18px), дедуплицирует click, игнорирует скролл
test('Actuators vibro-tap handler fires releaseRegulator on <=18px jitter, dedups click, ignores scroll', () => {
  const { win, makeElement } = makeTestApp();
  const relCalls = [];
  const vibroTap = win.CarLabFeatures.actuators.createVibroTapController((btn) => {
    const rel = btn.getAttribute('data-reg-release');
    if (rel) relCalls.push(rel);
  });

  const btn = makeElement('btnRelIdle');
  btn.setAttribute('data-reg-release', 'idleRpm');
  btn.closest = (sel) => (sel.includes('data-reg-release') ? btn : null);

  vibroTap.onPointerDown({ pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200, target: btn });
  vibroTap.onPointerUp({ pointerType: 'touch', pointerId: 1, clientX: 109, clientY: 208, target: btn });
  assert.deepStrictEqual(relCalls, ['idleRpm'], 'touch tap with 12px jitter must trigger releaseRegulator immediately');

  vibroTap.onClick({ target: btn });
  assert.deepStrictEqual(relCalls, ['idleRpm'], 'trailing synthetic click must be deduplicated');

  vibroTap.onPointerDown({ pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 200, target: btn });
  vibroTap.onPointerUp({ pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 235, target: btn });
  assert.deepStrictEqual(relCalls, ['idleRpm'], 'scroll gesture (>18px) must NOT trigger releaseRegulator');
});

// 49. v57.4: Монохромный док, полировка осциллографа/виджетов/терминала, тост (.visible) и режим уведомлений (confirmDialogMono)
test('v57.4 UI polish: monochrome dock, SVG resize, toast, alert monoText, and purge unit format', async () => {
  const cssSrc = readStylesCss();
  const dashTabSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'dashboard', 'DashboardTab.tsx'), 'utf8');
  const dialogsSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'connection', 'GlobalDialogs.tsx'), 'utf8');
  const sensorsSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'sensor-definitions.ts'), 'utf8');

  assert.ok(!cssSrc.includes('.dock-glider::after'), 'Monochrome dock must remove .dock-glider::after blue indicator');
  assert.ok(cssSrc.includes('.app-toast.visible'), 'styles.css must define .app-toast.visible matching showToast()');
  assert.ok(cssSrc.includes('word-break: normal;') && cssSrc.includes('overflow-wrap: anywhere;'), 'Terminal must wrap cleanly without break-all');
  assert.ok(!dashTabSrc.includes("'⤢'") && dashTabSrc.includes('widget-btn-resize') && dashTabSrc.includes('<svg'), 'Jiggle resize button must use crisp SVG instead of ⤢ glyph');
  assert.ok(
    sensorsSrc.includes("shortTitle: 'Лямбда 1'") &&
    sensorsSrc.includes("shortTitle: 'Обороты'") &&
    sensorsSrc.includes("shortTitle: 'Форсунки %'"),
    'Oscilloscope channel catalog must use user-friendly Russian shortTitle labels'
  );
  assert.ok(
    dialogsSrc.includes('id="confirmDialogMono"') && dialogsSrc.includes('hidden={!dialog?.monoText}'),
    'confirmDialogMono must use hidden attribute instead of inline display:none'
  );

  const { app, win } = makeTestApp();
  app.showToast('Тестовое уведомление', 1000);
  const toastState = win.CarLabState.modals.activeToast.value;
  assert.strictEqual(toastState.message, 'Тестовое уведомление');
  assert.strictEqual(toastState.visible, true, 'showToast must mark activeToast visible');
  win.CarLabState.modals.dismissToast();

  app.adjustRegulator('purge', 10);
  const { regulatorValues, REGULATOR_DEF_MAP, formatRegulatorValue } = win.CarLabFeatures.actuators;
  assert.strictEqual(
    formatRegulatorValue(REGULATOR_DEF_MAP.purge, regulatorValues.value.purge),
    '30%',
    'Purge unit % must have no space before %'
  );

  const modalEnv = loadAppContext();
  const modalApp = vm.runInContext('new M73Application()', modalEnv.ctx);
  const modals = modalEnv.win.CarLabState.modals;
  const alertPromise = modalApp.showAlert('Тело', { title: 'О программе', monoText: 'Bundle ID: io.test.m73' });
  assert.strictEqual(modals.activeDialog.value.mode, 'alert', 'showAlert must set mode=alert');
  assert.strictEqual(modals.activeDialog.value.monoText, 'Bundle ID: io.test.m73');
  modalApp._closeConfirm(true);
  await alertPromise;

  const confirmPromise = modalApp.showConfirm('Подтвердить?');
  assert.strictEqual(modals.activeDialog.value.mode, 'confirm', 'showConfirm must set mode=confirm');
  assert.strictEqual(modals.activeDialog.value.monoText, '');
  modalApp._closeConfirm(false);
  await confirmPromise;
});

// 82. v60.2: Полное удаление #obdExtendedPanel, .obd-ext-* и legacy OBD extended panel методов
test('v60.2: #obdExtendedPanel, .obd-ext-* styles, and legacy OBD extended panel methods are completely removed', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = readStylesCss();
  const runtimeSrc = fs.readFileSync(path.join(ROOT, 'src', 'app-runtime.ts'), 'utf8');
  const dashSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'dashboard', 'DashboardTab.tsx'), 'utf8');
  const ktSrc = fs.readFileSync(
    path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'java', 'io', 'github', 'weissvv', 'carlab', 'ble', 'M73BlePlugin.kt'),
    'utf8'
  );
  const swiftSrc = fs.readFileSync(
    path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'M73BlePlugin.swift'),
    'utf8'
  );

  assert.ok(!html.includes('obdExtendedPanel') && !html.includes('obdExtendedGrid'), 'index.html must not contain #obdExtendedPanel or #obdExtendedGrid');
  assert.ok(!css.includes('.obd-ext-'), 'styles.css must not contain .obd-ext-* classes');
  assert.ok(!runtimeSrc.includes('obdExtendedPanel') && !runtimeSrc.includes('_rebuildObdExtendedGrid') && !dashSrc.includes('obdExtended'), 'Preact slices must not reference obdExtendedPanel or legacy methods');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'app.js')) && !fs.existsSync(path.join(ROOT, 'src', 'dashboard-widgets.js')), 'Legacy app.js and dashboard-widgets.js must be removed');
  assert.ok(ktSrc.includes('"0.0.0"') && !ktSrc.includes('"60.2.0"'), 'M73BlePlugin.kt fallback version must be 0.0.0');
  assert.ok(swiftSrc.includes('"0.0.0"') && !swiftSrc.includes('"60.2.0"'), 'M73BlePlugin.swift fallback version must be 0.0.0');
});

// 83. v60.2: Единая матрица совместимости виджетов, галереи и осциллографа при переключении vaz_m73 / vaz_j72 / vag_tp20 / obd2_auto
test('v60.2: Profile switching filters dashboardGrid, gallery, and oscilloscope across vaz_m73, vaz_j72, vag_tp20, and obd2_auto', async () => {
  const { app, dashboard, oscEngine } = makeInteractiveDashboardEnv();
  const getGridIds = () => dashboard.dashboardLayout.value.map((w) => w.id);
  const getGalleryIds = () => dashboard.getSupportedWidgetsCatalog().map((w) => w.id);
  const getOscIds = () => Object.keys(oscEngine.oscChannels);

  // 1) ВАЗ М73 (по умолчанию)
  const m73Grid = getGridIds();
  const m73Gallery = getGalleryIds();
  const m73Osc = getOscIds();
  assert.ok(m73Grid.includes('misfires') && m73Grid.includes('rough-road') && m73Grid.includes('iac') && m73Grid.includes('altitude') && m73Grid.includes('target-lambda') && m73Grid.includes('ecu-flags'), 'M73 grid must contain M73-specific widgets');
  assert.ok(!m73Grid.includes('extra-boost') && !m73Grid.includes('extra-oil-temp') && !m73Grid.includes('extra-cat-temp'), 'M73 grid must not contain OBD-II tiles');
  assert.ok(!m73Gallery.includes('extra-boost') && !m73Gallery.includes('extra-oil-temp') && !m73Gallery.includes('extra-fuel-level'), 'M73 gallery must hide OBD-II-only widgets');
  assert.ok(m73Osc.includes('o2Volt') && m73Osc.includes('o2Volt2') && m73Osc.includes('sparkRetard') && !m73Osc.includes('boostKpa') && !m73Osc.includes('oilTemp'), 'M73 oscilloscope must show M73 channels only');

  // 2) ВАЗ K-Line (Январь 7.2)
  await app.selectVehicleProfile('vaz_j72');
  const j72Grid = getGridIds();
  const j72Gallery = getGalleryIds();
  const j72Osc = getOscIds();
  assert.ok(j72Grid.includes('hero-gauges') && j72Grid.includes('maf') && j72Grid.includes('cycle-air') && j72Grid.includes('inj-time') && j72Grid.includes('duty') && j72Grid.includes('iac') && j72Grid.includes('ecu-flags') && j72Grid.includes('logger-card'), 'J7.2 grid must contain VAZ K-Line widgets');
  assert.ok(!j72Grid.includes('misfires') && !j72Grid.includes('rough-road') && !j72Grid.includes('altitude') && !j72Grid.includes('target-lambda') && !j72Grid.includes('extra-boost') && !j72Grid.includes('extra-oil-temp'), 'J7.2 grid must exclude M73-only and OBD-II widgets');
  assert.ok(j72Gallery.includes('misfires') && j72Gallery.includes('target-lambda') && !j72Gallery.includes('rough-road') && !j72Gallery.includes('altitude') && !j72Gallery.includes('extra-boost') && !j72Gallery.includes('extra-cat-temp'), 'J7.2 gallery must include J7.2 extra widgets and exclude M73-only / OBD-II widgets');
  assert.ok(j72Osc.includes('o2Volt') && j72Osc.includes('injTime') && !j72Osc.includes('o2Volt2') && !j72Osc.includes('boostKpa'), 'J7.2 oscilloscope must show VAZ K-Line channels only');

  // 3) VAG TP 2.0
  oscEngine.setChannel('o2Volt');
  assert.strictEqual(oscEngine.oscChannel, 'o2Volt');
  await app.selectVehicleProfile('vag_tp20');
  const vagGrid = getGridIds();
  const vagGallery = getGalleryIds();
  const vagOsc = getOscIds();
  assert.ok(vagGrid.includes('hero-gauges') && vagGrid.includes('temp') && vagGrid.includes('intake-temp') && vagGrid.includes('maf') && vagGrid.includes('inj-time') && vagGrid.includes('spark') && vagGrid.includes('throttle') && vagGrid.includes('voltage') && vagGrid.includes('calc-load') && vagGrid.includes('extra-stft') && vagGrid.includes('fuel-rate') && vagGrid.includes('o2-volt') && vagGrid.includes('logger-card'), 'VAG grid must include groups 001-005 widgets');
  assert.ok(!vagGrid.includes('misfires') && !vagGrid.includes('duty') && !vagGrid.includes('iac') && !vagGrid.includes('ecu-flags') && !vagGrid.includes('extra-boost') && !vagGrid.includes('extra-ltft') && !vagGrid.includes('extra-oil-temp'), 'VAG grid must exclude unsupported M73/OBD2 widgets');
  assert.ok(!vagGallery.includes('misfires') && !vagGallery.includes('extra-boost') && !vagGallery.includes('extra-oil-temp'), 'VAG gallery must exclude unsupported widgets');
  assert.ok(vagOsc.includes('rpm') && vagOsc.includes('stft') && vagOsc.includes('injTime') && !vagOsc.includes('o2Volt') && !vagOsc.includes('boostKpa'), 'VAG oscilloscope must expose VAG channels only');
  assert.strictEqual(oscEngine.oscChannel, 'rpm', 'Oscilloscope must auto-switch to rpm when previous channel o2Volt is unavailable on VAG');

  // 4) OBD-II (obd2_auto)
  await app.selectVehicleProfile('obd2_auto');
  const obdGrid = getGridIds();
  const obdGallery = getGalleryIds();
  const obdOsc = getOscIds();
  assert.ok(obdGrid.includes('hero-gauges') && obdGrid.includes('extra-fuel-inst') && obdGrid.includes('extra-map') && obdGrid.includes('extra-boost') && obdGrid.includes('extra-stft') && obdGrid.includes('extra-ltft') && obdGrid.includes('extra-fuel-level') && obdGrid.includes('extra-oil-temp') && obdGrid.includes('extra-cat-temp') && obdGrid.includes('extra-ambient-temp') && obdGrid.includes('extra-fuel-pressure') && obdGrid.includes('extra-baro'), 'OBD-II grid must include all OBD-II tiles directly inside dashboardLayout');
  assert.ok(!obdGrid.includes('misfires') && !obdGrid.includes('inj-time') && !obdGrid.includes('duty') && !obdGrid.includes('iac') && !obdGrid.includes('rough-road') && !obdGrid.includes('ecu-flags'), 'OBD-II grid must exclude M73/VAZ K-Line widgets');
  assert.ok(!obdGallery.includes('misfires') && !obdGallery.includes('iac') && !obdGallery.includes('rough-road'), 'OBD-II gallery must exclude M73-only widgets');
  assert.ok(obdOsc.includes('boostKpa') && obdOsc.includes('oilTemp') && obdOsc.includes('stft') && !obdOsc.includes('injTime') && !obdOsc.includes('duty'), 'OBD-II oscilloscope must expose OBD-II channels and exclude injTime/duty');
  const reactiveOscIds = Object.keys(oscEngine.channelsSignal.value);
  assert.ok(reactiveOscIds.includes('boostKpa') && !reactiveOscIds.includes('injTime'), 'Oscilloscope channelsSignal must match filtered OBD-II channels');

  // 5) ВАЗ CAN (Итэлма М86)
  await app.selectVehicleProfile('vaz_m86');
  const m86Grid = getGridIds();
  assert.strictEqual(dashboard.activeProfileGroup.value, 'obd2', 'vaz_m86 must resolve to obd2 group');
  assert.ok(m86Grid.includes('hero-gauges') && m86Grid.includes('extra-stft') && !m86Grid.includes('misfires') && !m86Grid.includes('rough-road'), 'vaz_m86 must show OBD-II/CAN widgets without M73-only widgets');
});

// 84. v60.2: Динамическая фильтрация после OBD-II initEcu() по supportedMode01Pids + Speed-Density + custom:* PIDs
test('v60.2: Dynamic OBD-II filtering after initEcu hides unsupported PIDs, preserves Speed-Density derived widgets, and integrates custom:* PIDs', async () => {
  const { app, dashboard, oscEngine, win } = makeInteractiveDashboardEnv();
  const getGridIds = () => dashboard.dashboardLayout.value.map((w) => w.id);
  const getGalleryIds = () => dashboard.getSupportedWidgetsCatalog().map((w) => w.id);

  const customProf = app.profileManager.importTorqueCsv(
    [
      'Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header',
      'Темп. АКПП,ATF,221001,A-40,-40,160,°C,7E1',
      'Давл. турбины 2,Turbo2,221002,A*2,0,500,кПа,7E1'
    ].join('\n'),
    'Toyota Custom Filter'
  );
  const pidOk = customProf.customPids[0].id;
  const pidBad = customProf.customPids[1].id;

  await app.selectVehicleProfile(customProf.id);
  assert.ok(getGridIds().includes(`custom:${pidOk}`) && getGridIds().includes(`custom:${pidBad}`), 'Both custom PIDs must appear before initEcu');

  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATDPN') return 'A6';
    if (up === '0100') return '7E8 06 41 00 08 3A 00 00';
    if (up === '221001') return '7E9 04 62 10 01 78';
    if (up === '221002') return 'NO DATA';
    return 'OK';
  });
  app.elm = elm;
  app.protocol.elm = elm;
  await app.protocol.initEcu();
  app._applyProtocolCapabilitiesUI();

  const idsAfterInit = getGridIds();
  const galAfterInit = getGalleryIds();
  const oscAfterInit = Object.keys(oscEngine.oscChannels);

  assert.ok(idsAfterInit.includes('hero-gauges') && idsAfterInit.includes('temp') && idsAfterInit.includes('intake-temp') && idsAfterInit.includes('voltage'), 'Supported base widgets must remain visible');
  assert.ok(idsAfterInit.includes('maf') && idsAfterInit.includes('fuel-rate') && idsAfterInit.includes('extra-fuel-inst') && idsAfterInit.includes('extra-fuel-avg'), 'Speed-Density derived MAF and fuel l/100km must stay visible when MAP+RPM+Speed+IAT are supported');
  assert.ok(idsAfterInit.includes('extra-map') && idsAfterInit.includes('extra-boost'), 'MAP and Boost must stay visible when PID 0B is supported');
  assert.ok(idsAfterInit.includes(`custom:${pidOk}`), 'Supported custom PID must stay visible in dashboardLayout');

  for (const hiddenId of ['extra-oil-temp', 'extra-fuel-level', 'extra-cat-temp', 'extra-stft', 'extra-ltft', 'extra-fuel-pressure', 'extra-baro', 'extra-ambient-temp', 'throttle', 'spark', 'calc-load', `custom:${pidBad}`]) {
    assert.ok(!idsAfterInit.includes(hiddenId), `Unsupported widget ${hiddenId} must be hidden from dashboardLayout after initEcu`);
    assert.ok(!galAfterInit.includes(hiddenId), `Unsupported widget ${hiddenId} must be hidden from gallery after initEcu`);
  }
  assert.ok(!oscAfterInit.includes('oilTemp') && !oscAfterInit.includes('fuelLevel') && !oscAfterInit.includes('o2Volt') && !oscAfterInit.includes(`custom:${pidBad}`), 'Unsupported channels must be hidden from oscilloscope');
  assert.ok(oscAfterInit.includes('rpm') && oscAfterInit.includes('mapKpa') && oscAfterInit.includes('boostKpa') && oscAfterInit.includes('maf') && oscAfterInit.includes('fuelInst100') && oscAfterInit.includes(`custom:${pidOk}`), 'Supported and Speed-Density channels must remain in oscilloscope');
  assert.strictEqual(oscEngine.oscChannel, 'rpm', 'Oscilloscope must switch to rpm when o2Volt (PID 14) is not supported by ECU');

  // Проверяем обновление custom:* значения в реактивном сторе телеметрии
  app._scheduleDashboardRender({ rpm: 2000, mapKpa: 120, customSensors: { [pidOk]: 80 } }, { skipOscFeed: true });
  assert.strictEqual(win.CarLabState.telemetry.customSensors.value[pidOk], 80, 'Custom PID value must update in telemetry customSensors signal');

  // Редактирование раскладки на урезанном ЭБУ сохраняет временно скрытые виджеты (extra-oil-temp) для других авто
  dashboard.toggleWidgetSize('temp');
  await app.selectVehicleProfile('obd2_auto');
  assert.ok(getGridIds().includes('extra-oil-temp'), 'Saving layout on ECU without oilTemp must preserve extra-oil-temp for full OBD-II cars');
});

// 85. v60.2: Независимое сохранение раскладок по группам профилей и корректный getActiveObdSensorIds()
test('v60.2: Layouts persist independently per profile group and getActiveObdSensorIds collects from dashboardGrid, osc, SpeedTest, and logger', async () => {
  const { app, dashboard, oscEngine, win } = makeInteractiveDashboardEnv();
  const getGridIds = () => dashboard.dashboardLayout.value.map((w) => w.id);
  const getWidgetSize = (id) => dashboard.dashboardLayout.value.find((w) => w.id === id)?.size;

  // 1) Кастомизируем раскладку М73
  assert.ok(getGridIds().includes('rough-road'), 'rough-road must exist on default M73 grid');
  dashboard.removeWidget('rough-road');
  dashboard.toggleWidgetSize('temp');
  assert.strictEqual(getWidgetSize('temp'), 'wide');
  assert.ok(win.localStorage.getItem('carlab_dashboard_layout_v2'), 'M73 layout must save under m73 key');

  // 2) Переключаемся на OBD-II
  await app.selectVehicleProfile('obd2_auto');
  assert.strictEqual(dashboard.getStorageKeyForGroup(dashboard.activeProfileGroup.value), 'carlab_dashboard_layout_v3_obd2');
  dashboard.removeWidget('extra-baro');
  dashboard.removeWidget('extra-ambient-temp');
  assert.ok(!getGridIds().includes('extra-baro') && !getGridIds().includes('extra-ambient-temp'));

  // 3) Возвращаемся на М73 — раскладка М73 не затёрта
  await app.selectVehicleProfile('vaz_m73');
  assert.strictEqual(dashboard.getStorageKeyForGroup(dashboard.activeProfileGroup.value), 'carlab_dashboard_layout_v2');
  assert.ok(!getGridIds().includes('rough-road'), 'M73 removed widget must remain removed after switching to OBD-II and back');
  assert.strictEqual(getWidgetSize('temp'), 'wide', 'M73 widget size must survive profile roundtrip');

  // 4) Возвращаемся на OBD-II — раскладка OBD-II тоже сохранена
  await app.selectVehicleProfile('obd2_auto');
  assert.ok(!getGridIds().includes('extra-baro') && !getGridIds().includes('extra-ambient-temp'), 'OBD-II custom removals must survive profile roundtrip');

  // 5) Проверяем getActiveObdSensorIds()
  const customProf = app.profileManager.importTorqueCsv(
    'Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header\nТемп АКПП,ATF,221001,A-40,-40,160,°C,7E1',
    'Poll Scope Test'
  );
  const customId = customProf.customPids[0].id;
  await app.selectVehicleProfile(customProf.id);
  oscEngine.setChannel('oilTemp');
  const activeIds = app.getActiveObdSensorIds();
  assert.ok(Array.isArray(activeIds), 'getActiveObdSensorIds must return array when logger is idle');
  assert.ok(activeIds.includes('rpm') && activeIds.includes('stft') && activeIds.includes('ltft') && activeIds.includes('boostKpa') && activeIds.includes('catTemp1') && activeIds.includes('oilTemp') && activeIds.includes(customId), `getActiveObdSensorIds must include visible OBD-II, osc, and custom:* sensors; got: ${activeIds.join(',')}`);
  assert.ok(!activeIds.includes('baroKpa') && !activeIds.includes('ambientTemp'), 'getActiveObdSensorIds must NOT include sensors removed from dashboardLayout');

  // При записи CSV-лога возвращается null
  app.logger.isRecording = true;
  assert.strictEqual(app.getActiveObdSensorIds(), null, 'getActiveObdSensorIds must return null during active CSV recording');
  app.logger.isRecording = false;

  // При открытом SpeedTest без hero-gauges speed и rpm всё равно попадают в опрос
  dashboard.removeWidget('hero-gauges');
  oscEngine.setChannel('volt');
  win.CarLabFeatures.speedTest.openSpeedTestModal();
  const stIds = app.getActiveObdSensorIds();
  assert.ok(stIds.includes('speed') && stIds.includes('rpm'), 'Open SpeedTest modal must force speed and rpm polling');
  win.CarLabFeatures.speedTest.closeSpeedTestModal();
});

// 86. Протокольные хинты (getExtraSupportedSensorIds, customPids на делегатах) и новые общие датчики
test('Protocol hints expose extra standard sensors and customPids on non-OBD2 groups without flooding default grid', () => {
  const { dashboard, oscEngine, win } = makeInteractiveDashboardEnv();
  const vazKlineProfile = {
    id: 'vaz_j72',
    name: 'ВАЗ Январь 7.2',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_j72'
  };
  const protoWithLegacyDelegate = {
    isInitialized: true,
    detectedBus: 'KLINE',
    _legacyDelegate: {
      customPids: [
        { id: 'coPot', title: 'Коррекция СО', shortTitle: 'СО', unit: '', decimals: 3 },
        { id: 'disabledPid', title: 'Скрытый', unit: '', supported: false }
      ],
      getExtraSupportedSensorIds: () => ['misfires', 'knockVolt', 'mapKpa', 'o2Volt2']
    }
  };

  dashboard.resetDashboardFeatureState();
  dashboard.applyProfileContext(vazKlineProfile, protoWithLegacyDelegate);

  const gridIds = dashboard.dashboardLayout.value.map((w) => w.id);
  const galleryIds = dashboard.getSupportedWidgetsCatalog(vazKlineProfile, protoWithLegacyDelegate).map((w) => w.id);
  const customIds = dashboard.customWidgetsCatalog.value.map((w) => w.id);
  const oscIds = Object.keys(oscEngine.oscChannels);
  const allRows = dashboard.buildAllSensorsRows({
    profile: vazKlineProfile,
    protocol: protoWithLegacyDelegate,
    data: { knockVolt: 1.42, mapKpa: 98, customSensors: { coPot: 0.012 } },
    hasLiveFrame: true
  });

  // customPids на не-OBD2 группе попадают в каталог, Галерею, Осциллограф и Все датчики, но не захламляют стартовый экран
  assert.ok(customIds.includes('custom:coPot'), 'customWidgetsCatalog must include delegate customPids on vaz_kline');
  assert.ok(!gridIds.includes('custom:coPot'), 'non-OBD2 default grid must not auto-insert customPids');
  assert.ok(galleryIds.includes('custom:coPot'), 'Gallery must expose delegate customPids on vaz_kline');
  assert.ok(!galleryIds.includes('custom:disabledPid'), 'Unsupported customPid must stay hidden from Gallery');
  assert.ok(oscIds.includes('custom:coPot'), 'Oscilloscope must expose delegate customPids on vaz_kline');
  assert.ok(!oscIds.includes('custom:disabledPid'), 'Unsupported customPid must stay hidden from Oscilloscope');

  // Ручное добавление из Галереи работает
  dashboard.addWidget('custom:coPot');
  assert.ok(dashboard.dashboardLayout.value.some((w) => w.id === 'custom:coPot'), 'User must be able to add non-OBD2 custom widget from Gallery');

  // getExtraSupportedSensorIds() открывает стандартные/extra виджеты, осциллограф и Все датчики сверх ProfileGroup
  assert.ok(galleryIds.includes('misfires'), 'Extra sensor "misfires" must be supported in Gallery');
  assert.ok(galleryIds.includes('extra-knock-volt'), 'Extra sensor "knockVolt" must map to widget "extra-knock-volt"');
  assert.ok(galleryIds.includes('extra-map'), 'Extra sensor "mapKpa" must map to widget "extra-map"');
  assert.ok(galleryIds.includes('o2-volt2'), 'Extra sensor "o2Volt2" must map to widget "o2-volt2"');
  assert.ok(oscIds.includes('knockVolt') && oscIds.includes('mapKpa') && oscIds.includes('o2Volt2'), 'Oscilloscope must include channels from getExtraSupportedSensorIds()');

  const rowIds = allRows.map((r) => r.id);
  assert.ok(rowIds.includes('knockVolt') && rowIds.includes('mapKpa') && rowIds.includes('o2Volt2') && rowIds.includes('coPot'), 'buildAllSensorsRows must include extra sensors and delegate customPids');
  assert.ok(!rowIds.includes('disabledPid'), 'buildAllSensorsRows must skip unsupported customPids');

  // Новые стандартные датчики в каталоге
  assert.ok(galleryIds.includes('extra-ecu-checksum') && galleryIds.includes('extra-trip-distance') && galleryIds.includes('extra-trip-fuel'), 'vaz_kline gallery must expose ecuChecksum, tripDistanceKm, tripFuelLiters');
  assert.ok(!galleryIds.includes('extra-o2-2-amplitude'), 'o2_2_amplitude must stay m73-only unless hinted');

  // Выбор knockVolt в осциллографе не подменяется на sparkRetard
  win.localStorage.setItem('carlab_osc_channel', 'knockVolt');
  const freshOsc = new dashboard.OscilloscopeEngine(() => win.UnitConverter.getPreferences());
  assert.strictEqual(freshOsc.oscChannel, 'knockVolt', 'Stored knockVolt channel must not be forced back to sparkRetard');
});

// 87. VAG TP 2.0 UI: все 13 датчиков vag_tp20_ext, все 6 датчиков vag_tp20_dsg (с автоподстановкой) и ltft/boostKpa/oilTemp в группе vag
test('VAG TP 2.0 UI exposes all vag_tp20_ext (13) and vag_tp20_dsg (6) sensors in gallery, All Sensors, oscilloscope, and unlocks ltft/boostKpa/oilTemp', async () => {
  const { dashboard, oscEngine, win } = makeInteractiveDashboardEnv();
  const vagExt = await loadCatalogProfile('vag_tp20_ext');
  const vagDsg = await loadCatalogProfile('vag_tp20_dsg');
  assert.ok(vagExt && vagDsg, 'Catalog profiles vag_tp20_ext and vag_tp20_dsg must be available');

  const dummyElm = makeFakeElm(() => 'OK');
  const expectedExtIds = [
    'vag_tp20_mis_c1',
    'vag_tp20_mis_c2',
    'vag_tp20_mis_c3',
    'vag_tp20_mis_c4',
    'vag_tp20_kr_c1',
    'vag_tp20_kr_c2',
    'vag_tp20_kr_c3',
    'vag_tp20_kr_c4',
    'vag_tp20_ltft_idle',
    'vag_tp20_ltft_part',
    'vag_tp20_cam_phase',
    'vag_tp20_boost_req',
    'vag_tp20_boost_act'
  ];
  const expectedDsgIds = [
    'vag_dsg_tp20_gear',
    'vag_dsg_tp20_press',
    'vag_dsg_tp20_t_oil',
    'vag_dsg_tp20_t_mech',
    'vag_dsg_tp20_t_c1',
    'vag_dsg_tp20_t_c2'
  ];

  // 1) vag_tp20_ext: 13 датчиков + ltft в Галерее, Всех датчиках и осциллографе
  const protoExt = new VagTp20Protocol(dummyElm, vagExt);
  dashboard.resetDashboardFeatureState();
  dashboard.applyProfileContext(vagExt, protoExt);

  const extGridIds = dashboard.dashboardLayout.value.map((w) => w.id);
  const extGalleryIds = dashboard.getSupportedWidgetsCatalog(vagExt, protoExt).map((w) => w.id);
  const extOscIds = Object.keys(oscEngine.oscChannels);
  const extAllRows = dashboard.buildAllSensorsRows({
    profile: vagExt,
    protocol: protoExt,
    data: { ltft: 1.5, customSensors: { vag_tp20_mis_c1: 2, vag_tp20_boost_act: 1200 } },
    hasLiveFrame: true
  });
  const extRowById = new Map(extAllRows.map((r) => [r.id, r]));

  for (const id of expectedExtIds) {
    assert.ok(extGalleryIds.includes(`custom:${id}`), `vag_tp20_ext gallery must include custom:${id}`);
    assert.ok(extOscIds.includes(`custom:${id}`), `vag_tp20_ext oscilloscope must include custom:${id}`);
    assert.ok(extRowById.has(id), `vag_tp20_ext All Sensors must include ${id}`);
    assert.ok(!extGridIds.includes(`custom:${id}`), `vag_tp20_ext default grid must not auto-insert custom:${id}`);
  }
  assert.strictEqual(extRowById.get('vag_tp20_mis_c1')?.codeBadge, 'Группа 015');
  assert.strictEqual(extRowById.get('vag_tp20_boost_act')?.codeBadge, 'Группа 115');
  assert.strictEqual(extRowById.get('vag_tp20_boost_act')?.displayValue, '1200');
  assert.ok(extGalleryIds.includes('extra-ltft'), 'vag_tp20_ext gallery must expose extra-ltft via getExtraSupportedSensorIds()');
  assert.ok(extOscIds.includes('ltft'), 'vag_tp20_ext oscilloscope must expose ltft');
  assert.ok(extRowById.has('ltft'), 'vag_tp20_ext All Sensors must expose ltft');

  // Добавляем custom:* и extra-ltft на панель -> попадают в getActiveObdSensorIds() и сохраняются при перезагрузке раскладки
  dashboard.addWidget('custom:vag_tp20_mis_c1');
  dashboard.addWidget('custom:vag_tp20_boost_act');
  dashboard.addWidget('extra-ltft');
  const activeExtPollIds = dashboard.getActiveObdSensorIds(false);
  assert.ok(
    Array.isArray(activeExtPollIds) &&
      activeExtPollIds.includes('vag_tp20_mis_c1') &&
      activeExtPollIds.includes('vag_tp20_boost_act') &&
      activeExtPollIds.includes('ltft'),
    `Active VAG poll IDs must include added custom:* and extra-ltft; got: ${String(activeExtPollIds)}`
  );
  dashboard.applyProfileContext(vagExt, protoExt);
  const reloadedExtGrid = dashboard.dashboardLayout.value.map((w) => w.id);
  assert.ok(
    reloadedExtGrid.includes('custom:vag_tp20_mis_c1') &&
      reloadedExtGrid.includes('custom:vag_tp20_boost_act') &&
      reloadedExtGrid.includes('extra-ltft'),
    'Saved VAG layout must preserve custom:* and extra-ltft across applyProfileContext reloads'
  );

  // 2) vag_tp20_dsg (0x02): автоподстановка всех 6 датчиков DSG + oilTemp, без поломки vag_tp20_ext
  win.localStorage.removeItem(dashboard.getStorageKeyForGroup('vag'));
  const protoDsg = new VagTp20Protocol(dummyElm, vagDsg);
  dashboard.applyProfileContext(vagDsg, protoDsg);

  const dsgGridIds = dashboard.dashboardLayout.value.map((w) => w.id);
  const dsgGalleryIds = dashboard.getSupportedWidgetsCatalog(vagDsg, protoDsg).map((w) => w.id);
  const dsgOscIds = Object.keys(oscEngine.oscChannels);
  const dsgAllRows = dashboard.buildAllSensorsRows({
    profile: vagDsg,
    protocol: protoDsg,
    data: { oilTemp: 82, customSensors: { vag_dsg_tp20_gear: 4, vag_dsg_tp20_t_c1: 91.5 } },
    hasLiveFrame: true
  });
  const dsgRowById = new Map(dsgAllRows.map((r) => [r.id, r]));

  for (const id of expectedDsgIds) {
    assert.ok(dsgGridIds.includes(`custom:${id}`), `vag_tp20_dsg default grid must auto-insert custom:${id}`);
    assert.ok(dsgGalleryIds.includes(`custom:${id}`), `vag_tp20_dsg gallery must include custom:${id}`);
    assert.ok(dsgOscIds.includes(`custom:${id}`), `vag_tp20_dsg oscilloscope must include custom:${id}`);
    assert.ok(dsgRowById.has(id), `vag_tp20_dsg All Sensors must include ${id}`);
  }
  assert.strictEqual(dsgRowById.get('vag_dsg_tp20_gear')?.codeBadge, 'Группа 004');
  assert.strictEqual(dsgRowById.get('vag_dsg_tp20_t_c1')?.codeBadge, 'Группа 019');
  assert.ok(dsgGalleryIds.includes('extra-oil-temp') && dsgOscIds.includes('oilTemp') && dsgRowById.has('oilTemp'), 'vag_tp20_dsg must expose oilTemp across gallery, oscilloscope, and All Sensors');

  const activeDsgPollIds = dashboard.getActiveObdSensorIds(false);
  for (const id of expectedDsgIds) {
    assert.ok(activeDsgPollIds.includes(id), `vag_tp20_dsg active poll IDs must include ${id}`);
  }

  // Сохранение раскладки на DSG и переключение на vag_tp20_ext не ломает vag_tp20_ext и скрывает DSG-плитки
  dashboard.toggleWidgetSize('custom:vag_dsg_tp20_gear');
  dashboard.applyProfileContext(vagExt, protoExt);
  const backToExtGrid = dashboard.dashboardLayout.value.map((w) => w.id);
  assert.ok(
    backToExtGrid.includes('maf') && backToExtGrid.includes('inj-time') && backToExtGrid.includes('spark'),
    'Switching from vag_tp20_dsg back to vag_tp20_ext must preserve engine widgets'
  );
  for (const id of expectedDsgIds) {
    assert.ok(!backToExtGrid.includes(`custom:${id}`), `DSG widget custom:${id} must be hidden on vag_tp20_ext`);
  }

  // 3) Все три стандартных поля ltft, boostKpa, oilTemp в группе vag через targetField
  const vagAllTargets = {
    id: 'vag_tp20_all_targets',
    name: 'VAG TP 2.0 All Targets',
    protocolType: 'vag_tp20',
    moduleAddr: 0x01,
    vagMeasuringGroups: [
      {
        group: 32,
        title: 'LTFT',
        skipCyclesTarget: 2,
        cells: [{ cellIndex: 0, id: 'vag_t_ltft', title: 'LTFT', unit: '%', decimals: 1, targetField: 'ltft' }]
      },
      {
        group: 115,
        title: 'Boost',
        skipCyclesTarget: 1,
        cells: [{ cellIndex: 0, id: 'vag_t_boost', title: 'Boost', unit: 'кПа', decimals: 1, targetField: 'boostKpa' }]
      },
      {
        group: 134,
        title: 'Oil Temp',
        skipCyclesTarget: 4,
        cells: [{ cellIndex: 0, id: 'vag_t_oil', title: 'Oil Temp', unit: '°C', decimals: 1, targetField: 'oilTemp' }]
      }
    ]
  };
  const protoTargets = new VagTp20Protocol(dummyElm, vagAllTargets);
  win.localStorage.removeItem(dashboard.getStorageKeyForGroup('vag'));
  dashboard.applyProfileContext(vagAllTargets, protoTargets);

  const targetGalleryIds = dashboard.getSupportedWidgetsCatalog(vagAllTargets, protoTargets).map((w) => w.id);
  const targetOscIds = Object.keys(oscEngine.oscChannels);
  const targetAllIds = dashboard.buildAllSensorsRows({
    profile: vagAllTargets,
    protocol: protoTargets,
    data: { ltft: 2.1, boostKpa: 65.4, oilTemp: 96 },
    hasLiveFrame: true
  }).map((r) => r.id);

  assert.ok(
    targetGalleryIds.includes('extra-ltft') &&
      targetGalleryIds.includes('extra-boost') &&
      targetGalleryIds.includes('extra-oil-temp'),
    'VAG group gallery must expose extra-ltft, extra-boost, and extra-oil-temp when targetField is configured'
  );
  assert.ok(
    targetOscIds.includes('ltft') && targetOscIds.includes('boostKpa') && targetOscIds.includes('oilTemp'),
    'VAG group oscilloscope must expose ltft, boostKpa, and oilTemp'
  );
  assert.ok(
    targetAllIds.includes('ltft') && targetAllIds.includes('boostKpa') && targetAllIds.includes('oilTemp'),
    'VAG group All Sensors must expose ltft, boostKpa, and oilTemp'
  );

  dashboard.addWidget('extra-ltft');
  dashboard.addWidget('extra-boost');
  dashboard.addWidget('extra-oil-temp');
  const activeTargetIds = dashboard.getActiveObdSensorIds(false);
  assert.ok(
    activeTargetIds.includes('ltft') &&
      activeTargetIds.includes('boostKpa') &&
      activeTargetIds.includes('oilTemp'),
    'Adding extra-ltft/extra-boost/extra-oil-temp on VAG dashboard must propagate ltft/boostKpa/oilTemp to pollCycle'
  );
});

// 88. ВАЗ CAN UDS UI (М74 CAN / М86 / М86 CNG / ME17.9.7 CAN): стандартные поля, customPids и расширенные каналы АЦП
test('VAZ CAN UDS UI exposes standard extra sensors, frame customPids, and extended/CNG ADC channels without breaking on NRC auto-disable', async () => {
  const { dashboard, oscEngine } = makeInteractiveDashboardEnv();

  const encodeCan11IsoTp = (payload) => {
    if (payload.length <= 7) {
      const pci = payload.length.toString(16).toUpperCase().padStart(2, '0');
      const body = Array.from(payload, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      return `7E8 ${pci} ${body}`;
    }
    const lenHi = ((payload.length >> 8) & 0x0f).toString(16).toUpperCase();
    const lenLo = (payload.length & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const lines = [];
    lines.push(
      `7E8 1${lenHi} ${lenLo} ${Array.from(payload.subarray(0, 6), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`
    );
    let idx = 6;
    let seq = 1;
    while (idx < payload.length) {
      const slice = payload.subarray(idx, idx + 7);
      lines.push(
        `7E8 2${(seq & 0x0f).toString(16).toUpperCase()} ${Array.from(slice, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`
      );
      idx += 7;
      seq += 1;
    }
    return lines.join('\r');
  };

  const sample620001 = new Uint8Array(67);
  sample620001[0] = 0x62;
  sample620001[1] = 0x00;
  sample620001[2] = 0x01;
  sample620001[4] = 140;
  sample620001[6] = 184;
  sample620001[7] = 0x0d;
  sample620001[8] = 0x20;
  sample620001[63] = 0x02;
  sample620001[64] = 0x40;
  sample620001[65] = 0x06;
  sample620001[66] = 0x55;

  const makeVazCanProto = async (ecuFamily, { rejectFrames = [] } = {}) => {
    const rejectSet = new Set(rejectFrames);
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '220001') return encodeCan11IsoTp(sample620001);
      if (rejectSet.has(up)) return '7E8 03 7F 22 31';
      return 'OK';
    });
    const vaz = new VazExtendedProtocol(elm, { id: ecuFamily, name: ecuFamily, ecuFamily });
    vaz.delay = async () => {};
    const canDelegate = new VazCanUdsProtocol(elm, { id: ecuFamily, ecuFamily });
    canDelegate.delay = async () => {};
    await canDelegate.initEcu();
    vaz._canDelegate = canDelegate;
    vaz.isInitialized = true;
    vaz.detectedBus = 'CAN';
    return vaz;
  };

  const expectedExtraStd = [
    { sensorId: 'mapKpa', widgetId: 'extra-map' },
    { sensorId: 'baroKpa', widgetId: 'extra-baro' },
    { sensorId: 'boostKpa', widgetId: 'extra-boost' },
    { sensorId: 'stft', widgetId: 'extra-stft' },
    { sensorId: 'ltft', widgetId: 'extra-ltft' }
  ];
  const baseCustomIds = [
    ...VAZ_CAN_220001_CUSTOM_PIDS,
    ...VAZ_CAN_220002_CUSTOM_PIDS,
    ...VAZ_CAN_220007_CUSTOM_PIDS
  ].map((p) => p.id);

  // 1) М74 CAN / М86: стандартные extra поля + 220001/220002/220007 customPids
  const m86Profile = { id: 'vaz_m86', name: 'ВАЗ М86', protocolType: 'vaz_ext', ecuFamily: 'vaz_m86' };
  const m86Proto = await makeVazCanProto('vaz_m86', { rejectFrames: ['220007'] });
  dashboard.resetDashboardFeatureState();
  dashboard.applyProfileContext(m86Profile, m86Proto);

  const m86GridIds = dashboard.dashboardLayout.value.map((w) => w.id);
  const m86GalleryIds = dashboard.getSupportedWidgetsCatalog(m86Profile, m86Proto).map((w) => w.id);
  const m86OscIds = Object.keys(oscEngine.oscChannels);
  const m86AllRows = dashboard.buildAllSensorsRows({
    profile: m86Profile,
    protocol: m86Proto,
    data: {
      mapKpa: 36,
      baroKpa: 101.3,
      boostKpa: -65.3,
      stft: 1.5,
      ltft: -0.8,
      customSensors: { pedalPos: 12.5, roughCyl1: 0.12, knockNoiseAvg: 1.375, sparkRetardCyl1: 3 }
    },
    hasLiveFrame: true
  });
  const m86RowIds = new Set(m86AllRows.map((r) => r.id));

  for (const { sensorId, widgetId } of expectedExtraStd) {
    assert.ok(m86GalleryIds.includes(widgetId), `M86 gallery must include ${widgetId}`);
    assert.ok(m86OscIds.includes(sensorId), `M86 oscilloscope must include ${sensorId}`);
    assert.ok(m86RowIds.has(sensorId), `M86 All Sensors must include ${sensorId}`);
  }
  for (const cid of baseCustomIds) {
    assert.ok(m86GalleryIds.includes(`custom:${cid}`), `M86 gallery must include custom:${cid}`);
    assert.ok(m86OscIds.includes(`custom:${cid}`), `M86 oscilloscope must include custom:${cid}`);
    assert.ok(m86RowIds.has(cid), `M86 All Sensors must include ${cid}`);
    assert.ok(!m86GridIds.includes(`custom:${cid}`), `M86 default m73 grid must not auto-insert custom:${cid}`);
  }
  for (const dup of ['egasCh1', 'egasCh2', 'egasCh3', 'egasCh4']) {
    assert.ok(!m86GalleryIds.includes(`custom:${dup}`), `M86 gallery must not duplicate ${dup}`);
    assert.ok(!m86RowIds.has(dup), `M86 All Sensors must not duplicate ${dup}`);
  }

  // 2) М86 CNG: все газовые параметры 22 00 0C + valueMap и безопасное отключение при NRC
  const cngProfile = { id: 'vaz_m86_cng', name: 'ВАЗ М86 CNG', protocolType: 'vaz_ext', ecuFamily: 'vaz_m86_cng' };
  const cngProto = await makeVazCanProto('vaz_m86_cng', { rejectFrames: ['22000C'] });
  dashboard.applyProfileContext(cngProfile, cngProto);

  const cngGalleryIds = dashboard.getSupportedWidgetsCatalog(cngProfile, cngProto).map((w) => w.id);
  const cngOscIds = Object.keys(oscEngine.oscChannels);
  const cngAllRows = dashboard.buildAllSensorsRows({
    profile: cngProfile,
    protocol: cngProto,
    data: {
      customSensors: {
        cngActiveFuelMode: 1,
        cngReducerValveState: 1,
        cngShutoffValveState: 0,
        cngTankPressBar: 180
      }
    },
    hasLiveFrame: true
  });
  const cngRowById = new Map(cngAllRows.map((r) => [r.id, r]));

  for (const def of VAZ_CAN_22000C_CNG_CUSTOM_PIDS) {
    assert.ok(cngGalleryIds.includes(`custom:${def.id}`), `M86 CNG gallery must include custom:${def.id}`);
    assert.ok(cngOscIds.includes(`custom:${def.id}`), `M86 CNG oscilloscope must include custom:${def.id}`);
    assert.ok(cngRowById.has(def.id), `M86 CNG All Sensors must include ${def.id}`);
  }
  assert.strictEqual(cngRowById.get('cngActiveFuelMode')?.displayValue, 'Газ');
  assert.strictEqual(cngRowById.get('cngReducerValveState')?.displayValue, 'Открыт');
  assert.strictEqual(cngRowById.get('cngShutoffValveState')?.displayValue, 'Закрыт');

  // Добавляем газовый виджет на панель, затем 22 00 0C возвращает NRC -> UI не падает и скрывает его
  dashboard.addWidget('custom:cngActiveFuelMode');
  for (let i = 0; i < 3; i++) {
    await cngProto.pollCycle();
  }
  assert.ok(
    !dashboard.getSupportedWidgetsCatalog(cngProfile, cngProto).some((w) => w.id === 'custom:cngActiveFuelMode'),
    'Gallery must hide CNG widgets after _supports22000C becomes false'
  );
  assert.ok(
    !dashboard.buildAllSensorsRows({ profile: cngProfile, protocol: cngProto, hasLiveFrame: false }).some((r) => r.id === 'cngActiveFuelMode'),
    'All Sensors must hide CNG rows after _supports22000C becomes false'
  );
  dashboard.applyProfileContext(cngProfile, cngProto);
  assert.ok(
    !dashboard.dashboardLayout.value.some((w) => w.id === 'custom:cngActiveFuelMode'),
    'applyProfileContext must cleanly hide disabled CNG widget without throwing'
  );
  assert.ok(!oscEngine.oscChannels['custom:cngActiveFuelMode'], 'Oscilloscope must drop disabled CNG channel');

  // 3) УАЗ ME17.9.71 CAN: все 6 датчиков 22 00 06 + valueMap передачи и безопасное отключение при NRC
  const me17Profile = { id: 'uaz_me1797', name: 'УАЗ ME17.9.71 CAN', protocolType: 'vaz_ext', ecuFamily: 'uaz_me1797' };
  const me17Proto = await makeVazCanProto('uaz_me1797', { rejectFrames: ['220006', '220007'] });
  dashboard.applyProfileContext(me17Profile, me17Proto);

  const me17GalleryIds = dashboard.getSupportedWidgetsCatalog(me17Profile, me17Proto).map((w) => w.id);
  const me17OscIds = Object.keys(oscEngine.oscChannels);
  const me17AllRows = dashboard.buildAllSensorsRows({
    profile: me17Profile,
    protocol: me17Proto,
    data: { customSensors: { me17Gear: 0, me17BatteryChargePct: 86.3, me17FuelRate06: 0.72 } },
    hasLiveFrame: true
  });
  const me17RowById = new Map(me17AllRows.map((r) => [r.id, r]));

  for (const def of VAZ_CAN_220006_ME17_CUSTOM_PIDS) {
    assert.ok(me17GalleryIds.includes(`custom:${def.id}`), `UAZ ME17 gallery must include custom:${def.id}`);
    assert.ok(me17OscIds.includes(`custom:${def.id}`), `UAZ ME17 oscilloscope must include custom:${def.id}`);
    assert.ok(me17RowById.has(def.id), `UAZ ME17 All Sensors must include ${def.id}`);
  }
  assert.strictEqual(me17RowById.get('me17Gear')?.displayValue, 'Нейтр.');
  assert.ok(!me17GalleryIds.includes('custom:cngActiveFuelMode'), 'UAZ ME17 gallery must not expose CNG sensors');

  // ВАЗ ME17.9.7(1) CAN (`se.java`) НЕ должен показывать УАЗ-датчики 22 00 06
  const vazMe17Profile = { id: 'vaz_me1797', name: 'ВАЗ ME17.9.7 CAN', protocolType: 'vaz_ext', ecuFamily: 'vaz_me1797' };
  const vazMe17Proto = await makeVazCanProto('vaz_me1797');
  assert.ok(
    !dashboard.getSupportedWidgetsCatalog(vazMe17Profile, vazMe17Proto).some((w) => w.id === 'custom:me17Gear'),
    'VAZ ME17 CAN gallery must not expose UAZ 220006 sensors'
  );

  for (let i = 0; i < 8; i++) {
    await me17Proto.pollCycle();
  }
  dashboard.applyProfileContext(me17Profile, me17Proto);
  assert.ok(
    !dashboard.getSupportedWidgetsCatalog(me17Profile, me17Proto).some((w) => w.id === 'custom:me17Gear'),
    'UAZ ME17 gallery must hide 220006 widgets after _supports220006 becomes false'
  );
  assert.ok(
    !dashboard.getSupportedWidgetsCatalog(me17Profile, me17Proto).some((w) => w.id === 'custom:knockNoiseAvg'),
    'UAZ ME17 gallery must hide 220007 widgets after _supports220007 becomes false'
  );

  // 4) Расширенная вкладка АЦП: 5 новых каналов 22 00 03 и 8-й канал ГБО 22 00 04
  const extAdcKeys = EXTENDED_ADC_CHANNELS.map((c) => c.key);
  for (const k of ['adcIgnDiag', 'adcDiagFlag4', 'adcDiagFlag5', 'adcExtraTemp', 'adcExtraRpm']) {
    assert.ok(extAdcKeys.includes(k), `EXTENDED_ADC_CHANNELS must include ${k}`);
  }
  assert.strictEqual(ADC_CHANNELS.length + EXTENDED_ADC_CHANNELS.length, 29);
  assert.strictEqual(CNG_ADC_CHANNELS.length, 8);
  assert.ok(
    CNG_ADC_CHANNELS.some((c) => c.key === 'cngAdcRefuelSwitch'),
    'CNG_ADC_CHANNELS must include 8th channel cngAdcRefuelSwitch'
  );
  assert.strictEqual(
    formatExtendedAdcValue(EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcExtraTemp'), 42),
    '42 °C'
  );
  assert.strictEqual(
    formatExtendedAdcValue(EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcExtraRpm'), 840),
    '840 об/мин'
  );
  const adcTabSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'adc', 'AdcTab.tsx'), 'utf8');
  assert.ok(
    adcTabSrc.includes('ADC_CHANNELS.length + EXTENDED_ADC_CHANNELS.length'),
    'AdcTab.tsx must compute total extended ADC channel count dynamically'
  );
});

// 89. Микас KWP UI (7.6 / 10.3 / 11 / 12 / 12 CNG / 12.3): стандартные поля, флаги, customPids ГБО и АЦП
test('Mikas KWP UI exposes family extra sensors, ECU flags, bifuel customPids, and extended/CNG ADC channels with NRC auto-disable', async () => {
  const { dashboard, oscEngine } = makeInteractiveDashboardEnv();
  const dummyElm = makeFakeElm(() => 'OK');

  // 1) Микас 7.6: mapKpa без o2Volt2, флаги ac / purgeActive / o2Ready, без битопливных customPids
  const m76Profile = { id: 'zaz_mikas76', name: 'Микас 7.6', protocolType: 'mikas_kwp', ecuFamily: 'zaz_mikas76' };
  const m76Proto = new MikasKwpProtocol(dummyElm, m76Profile);
  dashboard.resetDashboardFeatureState();
  dashboard.applyProfileContext(m76Profile, m76Proto);

  const m76GalleryIds = dashboard.getSupportedWidgetsCatalog(m76Profile, m76Proto).map((w) => w.id);
  const m76FlagKeys = dashboard.getSupportedFlagsCatalog(m76Profile, m76Proto).map((f) => f.flagKey);
  assert.ok(m76GalleryIds.includes('extra-map'), 'Mikas 7.6 gallery must include extra-map');
  assert.ok(!m76GalleryIds.includes('o2-volt2'), 'Mikas 7.6 gallery must not include o2-volt2');
  assert.ok(m76FlagKeys.includes('ac') && m76FlagKeys.includes('purgeActive') && m76FlagKeys.includes('o2Ready'));
  assert.ok(!m76FlagKeys.includes('o2_2_ready'));
  assert.ok(!m76GalleryIds.includes('custom:mikas12_fuel_mode'));

  // 2) Микас 10.3 и Микас 12.3: mapKpa + o2Volt2, флаги ac / purgeActive / o2Ready
  for (const fam of ['mikas_10_3', 'mikas_12_3']) {
    const prof = { id: fam, name: fam, protocolType: 'mikas_kwp', ecuFamily: fam };
    const proto = new MikasKwpProtocol(dummyElm, prof);
    const galleryIds = dashboard.getSupportedWidgetsCatalog(prof, proto).map((w) => w.id);
    const flagKeys = dashboard.getSupportedFlagsCatalog(prof, proto).map((f) => f.flagKey);
    assert.ok(galleryIds.includes('extra-map'), `${fam} must include extra-map`);
    assert.ok(galleryIds.includes('o2-volt2'), `${fam} must include o2-volt2`);
    assert.ok(flagKeys.includes('ac') && flagKeys.includes('purgeActive') && flagKeys.includes('o2Ready'));
  }

  // 3) Микас 11: purgeRate, multAdapt, addAdapt + флаги ac, purgeActive
  const m11Profile = { id: 'mikas_11_et', name: 'Микас 11ET', protocolType: 'mikas_kwp', ecuFamily: 'mikas_11_et' };
  const m11Proto = new MikasKwpProtocol(dummyElm, m11Profile);
  const m11GalleryIds = dashboard.getSupportedWidgetsCatalog(m11Profile, m11Proto).map((w) => w.id);
  const m11FlagKeys = dashboard.getSupportedFlagsCatalog(m11Profile, m11Proto).map((f) => f.flagKey);
  for (const wid of ['purge-rate', 'mult-adapt', 'add-adapt']) {
    assert.ok(m11GalleryIds.includes(wid), `Mikas 11 gallery must include ${wid}`);
  }
  assert.ok(m11FlagKeys.includes('ac') && m11FlagKeys.includes('purgeActive'));
  assert.ok(!m11FlagKeys.includes('o2Ready'));

  // 4) Микас 12 CNG: полный набор extra датчиков, 4 флага и 20 газовых customPids с valueMap + автоотключение при NRC
  const m12Frame = new Uint8Array(89);
  m12Frame[0] = 0x61;
  m12Frame[1] = 0x07;
  m12Frame[2] = 0x68;
  m12Frame[3] = 0x06; // 820 rpm
  m12Frame[52] = 2;
  const m12FrameHex = Array.from(m12Frame, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

  const elmReject = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === '2107') return m12FrameHex;
    if (up === '2104') return '7F 21 12';
    if (up === '2109') return '7F 21 31';
    return 'OK';
  });
  const m12CngProfile = {
    id: 'mikas_12_cng',
    name: 'Микас 12 CNG',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_cng',
    bifuel: true
  };
  const m12CngProto = new MikasKwpProtocol(elmReject, m12CngProfile);
  m12CngProto.delay = async () => {};
  dashboard.applyProfileContext(m12CngProfile, m12CngProto);

  const m12GalleryIds = dashboard.getSupportedWidgetsCatalog(m12CngProfile, m12CngProto).map((w) => w.id);
  const m12OscIds = Object.keys(oscEngine.oscChannels);
  const m12FlagKeys = dashboard.getSupportedFlagsCatalog(m12CngProfile, m12CngProto).map((f) => f.flagKey);
  const m12AllRows = dashboard.buildAllSensorsRows({
    profile: m12CngProfile,
    protocol: m12CngProto,
    data: {
      mapKpa: 38,
      baroKpa: 100.5,
      o2Volt2: 0.52,
      purgeRate: 12,
      multAdapt: 1.01,
      addAdapt: -0.005,
      fuelPressureKpa: 185,
      customSensors: {
        mikas12_fuel_mode: 2,
        mikas12_fuel_request: 1,
        mikas12_gas_valve_1: 1,
        mikas12_gas_valve_3: 0,
        mikas12_gas_refuel_switch: 1,
        mikas12_gas_temp: 46.5
      }
    },
    hasLiveFrame: true
  });
  const m12RowById = new Map(m12AllRows.map((r) => [r.id, r]));

  for (const { sensorId, widgetId } of [
    { sensorId: 'mapKpa', widgetId: 'extra-map' },
    { sensorId: 'baroKpa', widgetId: 'extra-baro' },
    { sensorId: 'o2Volt2', widgetId: 'o2-volt2' },
    { sensorId: 'purgeRate', widgetId: 'purge-rate' },
    { sensorId: 'multAdapt', widgetId: 'mult-adapt' },
    { sensorId: 'addAdapt', widgetId: 'add-adapt' },
    { sensorId: 'fuelPressureKpa', widgetId: 'extra-fuel-pressure' }
  ]) {
    assert.ok(m12GalleryIds.includes(widgetId), `Mikas 12 CNG gallery must include ${widgetId}`);
    assert.ok(m12RowById.has(sensorId), `Mikas 12 CNG All Sensors must include ${sensorId}`);
  }
  assert.ok(m12GalleryIds.includes('misfires'), 'Mikas 12 CNG gallery must include misfires');
  for (const fk of ['ac', 'purgeActive', 'o2Ready', 'o2_2_ready']) {
    assert.ok(m12FlagKeys.includes(fk), `Mikas 12 CNG flags must include ${fk}`);
  }
  for (const def of MIKAS12_BIFUEL_CUSTOM_PIDS) {
    assert.ok(m12GalleryIds.includes(`custom:${def.id}`), `Mikas 12 CNG gallery must include custom:${def.id}`);
    assert.ok(m12OscIds.includes(`custom:${def.id}`), `Mikas 12 CNG osc must include custom:${def.id}`);
    assert.ok(m12RowById.has(def.id), `Mikas 12 CNG All Sensors must include ${def.id}`);
  }
  assert.strictEqual(m12RowById.get('mikas12_fuel_mode')?.displayValue, 'Смесь');
  assert.strictEqual(m12RowById.get('mikas12_fuel_request')?.displayValue, 'Газ');
  assert.strictEqual(m12RowById.get('mikas12_gas_valve_1')?.displayValue, 'Откр.');
  assert.strictEqual(m12RowById.get('mikas12_gas_valve_3')?.displayValue, 'Закр.');
  assert.strictEqual(m12RowById.get('mikas12_gas_refuel_switch')?.displayValue, 'Вкл');

  // Добавляем битопливный виджет и пропуски на панель, затем 4 цикла с NRC -> скрытие без ошибок
  dashboard.addWidget('custom:mikas12_fuel_mode');
  dashboard.addWidget('misfires');
  for (let i = 0; i < 4; i++) {
    await m12CngProto.pollCycle();
  }
  dashboard.applyProfileContext(m12CngProfile, m12CngProto);
  const afterGalleryIds = dashboard.getSupportedWidgetsCatalog(m12CngProfile, m12CngProto).map((w) => w.id);
  assert.ok(!afterGalleryIds.includes('custom:mikas12_fuel_mode'), 'Gallery must hide bifuel customPid after NRC 21 09');
  assert.ok(!afterGalleryIds.includes('misfires'), 'Gallery must hide misfires after NRC 21 04');
  assert.ok(!afterGalleryIds.includes('extra-fuel-pressure'), 'Gallery must hide fuelPressureKpa after NRC 21 09');
  assert.ok(!dashboard.dashboardLayout.value.some((w) => w.id === 'custom:mikas12_fuel_mode'));
  assert.ok(!dashboard.dashboardLayout.value.some((w) => w.id === 'misfires'));

  // 5) Совместимость ключей АЦП Микас 12 с EXTENDED_ADC_CHANNELS и CNG_ADC_CHANNELS
  const m12AdcBytes = new Uint8Array(28);
  m12AdcBytes[0] = 0x61;
  m12AdcBytes[1] = 0x03;
  m12AdcBytes[22] = 0x80;
  m12AdcBytes[23] = 0x03; // adcTps2
  m12AdcBytes[24] = 0x9a;
  m12AdcBytes[25] = 0x00; // adcPedal1
  m12AdcBytes[26] = 0x4d;
  m12AdcBytes[27] = 0x00; // adcPedal2
  const parsedM12Adc = MikasFrameParsers.parseMikas12Frame2103(
    Array.from(m12AdcBytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')
  );
  const extKeySet = new Set(EXTENDED_ADC_CHANNELS.map((c) => c.key));
  for (const k of ['adcTps2', 'adcPedal1', 'adcPedal2']) {
    assert.ok(extKeySet.has(k), `EXTENDED_ADC_CHANNELS must contain ${k}`);
    assert.ok(Number.isFinite(parsedM12Adc?.customSensors?.[k]), `parseMikas12Frame2103 must populate ${k}`);
  }

  const m12GasBytes = new Uint8Array(24);
  m12GasBytes[0] = 0x61;
  m12GasBytes[1] = 0x09;
  m12GasBytes[2] = 0x00;
  m12GasBytes[3] = 0x02;
  const parsedM12Gas = MikasFrameParsers.parseMikas12Frame2109(
    Array.from(m12GasBytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')
  );
  const cngKeySet = new Set(CNG_ADC_CHANNELS.map((c) => c.key));
  for (const k of [
    'cngAdcGasTemp',
    'cngAdcLowPress',
    'cngAdcFuelType',
    'cngAdcGasLevel',
    'cngAdcHighPress',
    'cngAdcPetrolLevel',
    'cngAdcRefuelSwitch'
  ]) {
    assert.ok(cngKeySet.has(k), `CNG_ADC_CHANNELS must contain ${k}`);
    assert.ok(Number.isFinite(parsedM12Gas?.customSensors?.[k]), `parseMikas12Frame2109 must populate ${k}`);
  }
});

// 90. ВАЗ K-Line UI (М74/М75, ME17.9.7, Я7.2, Я5.1 R83/E2, Bosch MP7.0): датчики, флаги, customPids и АЦП
test('VAZ K-Line UI exposes per-family extra sensors, ECU flags, customPids, and MP7.0 RAM ADC channels', async () => {
  const { dashboard, oscEngine } = makeInteractiveDashboardEnv();
  const toHex = (bytes) =>
    Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

  // 1) М74 K-Line: 12 extra sensors, 4 flags, 15 customPids (2102 + 2107) + NRC автоотключение
  const m74Frame = new Uint8Array(60);
  m74Frame[0] = 0x61;
  m74Frame[1] = 0x01;
  m74Frame[3] = 140;
  m74Frame[5] = 184;
  m74Frame[7] = 0x20;
  const elmM74Nrc = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === '2101') return toHex(m74Frame);
    if (up === '2102' || up === '2107') return '7F 21 12';
    return 'OK';
  });
  const m74Profile = { id: 'vaz_m74', name: 'Итэлма М74', protocolType: 'vaz_ext', ecuFamily: 'vaz_m74' };
  const m74Proto = new VazExtendedProtocol(elmM74Nrc, m74Profile);
  m74Proto.delay = async () => {};
  m74Proto.detectedFamily = VAZ_ECU_FAMILIES.vaz_m74;
  m74Proto.detectedBus = 'KLINE';
  m74Proto.isInitialized = true;

  dashboard.resetDashboardFeatureState();
  dashboard.applyProfileContext(m74Profile, m74Proto);

  const m74GridIds = dashboard.dashboardLayout.value.map((w) => w.id);
  const m74GalleryIds = dashboard.getSupportedWidgetsCatalog(m74Profile, m74Proto).map((w) => w.id);
  const m74OscIds = Object.keys(oscEngine.oscChannels);
  const m74FlagKeys = dashboard.getSupportedFlagsCatalog(m74Profile, m74Proto).map((f) => f.flagKey);
  const m74RowIds = new Set(
    dashboard
      .buildAllSensorsRows({
        profile: m74Profile,
        protocol: m74Proto,
        data: {
          o2Volt2: 0.62,
          frlLoad: 24.5,
          multAdapt: 1.01,
          targetLambda: 1.0,
          altitudeFactor: 1.0,
          idleAdapt: -0.5,
          idleTorqueI: 1.2,
          idleTorquePD: 0.3,
          tempAtStart: 18,
          timeSinceReset: 120,
          timeSinceResetHours: 2.0,
          customSensors: { roughCyl1: 0.12, knockNoiseAvg: 1.15, sparkRetardCyl1: 2.25 }
        },
        hasLiveFrame: true
      })
      .map((r) => r.id)
  );

  for (const wid of [
    'misfires',
    'o2-volt2',
    'frl-load',
    'mult-adapt',
    'target-lambda',
    'altitude',
    'extra-idle-adapt',
    'extra-idle-torque-i',
    'extra-idle-torque-pd',
    'extra-temp-start',
    'extra-time-reset',
    'extra-time-reset-hours'
  ]) {
    assert.ok(m74GalleryIds.includes(wid), `M74 K-Line gallery must include ${wid}`);
  }
  for (const fk of ['ac', 'o2Ready', 'purgeActive', 'baseAdapt']) {
    assert.ok(m74FlagKeys.includes(fk), `M74 K-Line flags must include ${fk}`);
  }
  for (const def of [...VAZ_M74_KLINE_2102_CUSTOM_PIDS, ...VAZ_M74_KLINE_2107_CUSTOM_PIDS]) {
    assert.ok(m74GalleryIds.includes(`custom:${def.id}`), `M74 K-Line gallery must include custom:${def.id}`);
    assert.ok(m74OscIds.includes(`custom:${def.id}`), `M74 K-Line osc must include custom:${def.id}`);
    assert.ok(m74RowIds.has(def.id), `M74 K-Line All Sensors must include ${def.id}`);
    assert.ok(!m74GridIds.includes(`custom:${def.id}`), `M74 K-Line default grid must not auto-insert custom:${def.id}`);
  }

  for (let i = 0; i < 6; i++) {
    await m74Proto.pollCycle();
  }
  dashboard.applyProfileContext(m74Profile, m74Proto);
  const m74AfterNrc = dashboard.getSupportedWidgetsCatalog(m74Profile, m74Proto).map((w) => w.id);
  assert.ok(!m74AfterNrc.includes('misfires'), 'M74 K-Line must hide misfires after 2102 NRC');
  assert.ok(!m74AfterNrc.includes('custom:roughCyl1'), 'M74 K-Line must hide roughCyl1 after 2102 NRC');
  assert.ok(!m74AfterNrc.includes('custom:knockNoiseAvg'), 'M74 K-Line must hide knockNoiseAvg after 2107 NRC');

  // 2) УАЗ Bosch ME17.9.7 K-Line: 10 extra sensors + флаг o2Ready; ВАЗ ME17.9.7 K-Line: полный набор M74 K-Line
  const dummyElm = makeFakeElm(() => 'OK');
  const me17Profile = { id: 'uaz_me1797', name: 'УАЗ Bosch ME17.9.7', protocolType: 'vaz_ext', ecuFamily: 'uaz_me1797' };
  const me17Proto = new VazExtendedProtocol(dummyElm, me17Profile);
  me17Proto.detectedFamily = VAZ_ECU_FAMILIES.uaz_me1797;
  me17Proto.detectedBus = 'KLINE';
  me17Proto.isInitialized = true;
  dashboard.applyProfileContext(me17Profile, me17Proto);
  const me17Gallery = dashboard.getSupportedWidgetsCatalog(me17Profile, me17Proto).map((w) => w.id);
  const me17Flags = dashboard.getSupportedFlagsCatalog(me17Profile, me17Proto).map((f) => f.flagKey);
  for (const wid of [
    'misfires',
    'o2-volt2',
    'frl-load',
    'calc-load',
    'mult-adapt',
    'target-lambda',
    'altitude',
    'extra-idle-adapt',
    'extra-air-idle',
    'extra-temp-start',
    'custom:pedalPos'
  ]) {
    assert.ok(me17Gallery.includes(wid), `UAZ ME17.9.7 K-Line gallery must include ${wid}`);
  }
  assert.ok(me17Flags.includes('o2Ready'));
  assert.ok(!me17Flags.includes('ac') && !me17Flags.includes('purgeActive'));

  const vazMe17KProfile = { id: 'vaz_me1797', name: 'ВАЗ Bosch ME17.9.7', protocolType: 'vaz_ext', ecuFamily: 'vaz_me1797' };
  const vazMe17KProto = new VazExtendedProtocol(dummyElm, vazMe17KProfile);
  vazMe17KProto.detectedFamily = VAZ_ECU_FAMILIES.vaz_me1797;
  vazMe17KProto.detectedBus = 'KLINE';
  vazMe17KProto.isInitialized = true;
  dashboard.applyProfileContext(vazMe17KProfile, vazMe17KProto);
  const vazMe17KGallery = dashboard.getSupportedWidgetsCatalog(vazMe17KProfile, vazMe17KProto).map((w) => w.id);
  const vazMe17KFlags = dashboard.getSupportedFlagsCatalog(vazMe17KProfile, vazMe17KProto).map((f) => f.flagKey);
  assert.ok(vazMe17KGallery.includes('custom:roughCyl1'), 'VAZ ME17.9.7 K-Line must expose 2102 roughCyl1');
  assert.ok(vazMe17KGallery.includes('custom:knockNoiseAvg'), 'VAZ ME17.9.7 K-Line must expose 2107 knockNoiseAvg');
  assert.ok(vazMe17KFlags.includes('ac') && vazMe17KFlags.includes('misfirePaused'));

  // 3) Январь 5.1 R83 vs E2 через _legacyDelegate
  const j5Profile = { id: 'vaz_j5', name: 'Январь 5.1', protocolType: 'vaz_ext', ecuFamily: 'vaz_j5' };
  const j5R83Wrap = new VazExtendedProtocol(dummyElm, j5Profile);
  j5R83Wrap._legacyDelegate = new VazLegacyKlineProtocol(dummyElm, {
    id: 'vaz_j5',
    ecuFamily: 'vaz_j5',
    variant: 'r83'
  });
  j5R83Wrap.isInitialized = true;
  dashboard.applyProfileContext(j5Profile, j5R83Wrap);
  const j5R83Gallery = dashboard.getSupportedWidgetsCatalog(j5Profile, j5R83Wrap).map((w) => w.id);
  const j5R83Flags = dashboard.getSupportedFlagsCatalog(j5Profile, j5R83Wrap).map((f) => f.flagKey);
  assert.ok(j5R83Gallery.includes('custom:coCorrection'), 'J5 R83 gallery must include custom:coCorrection');
  assert.ok(!j5R83Gallery.includes('target-lambda'), 'J5 R83 gallery must hide target-lambda');
  for (const fk of ['ac', 'o2Ready', 'purgeActive', 'baseAdapt']) {
    assert.ok(j5R83Flags.includes(fk), `J5 flags must include ${fk}`);
  }

  const j5E2Wrap = new VazExtendedProtocol(dummyElm, j5Profile);
  j5E2Wrap._legacyDelegate = new VazLegacyKlineProtocol(dummyElm, {
    id: 'vaz_j5',
    ecuFamily: 'vaz_j5',
    variant: 'e2'
  });
  j5E2Wrap.isInitialized = true;
  dashboard.applyProfileContext(j5Profile, j5E2Wrap);
  const j5E2Gallery = dashboard.getSupportedWidgetsCatalog(j5Profile, j5E2Wrap).map((w) => w.id);
  assert.ok(j5E2Gallery.includes('target-lambda'), 'J5 E2 gallery must include target-lambda');
  assert.ok(!j5E2Gallery.includes('custom:coCorrection'), 'J5 E2 gallery must hide custom:coCorrection');

  // 4) Bosch MP7.0: 7 extra sensors, флаги ac/o2Ready, custom:mp70Ram01 + custom:mp70Ram0D и АЦП
  const elmMp70 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === '2340000001') return '6333';
    if (up === '2340000101') return '6340';
    if (up === '2340000201') return '6328';
    if (up === '2340000301') return '6318';
    if (up === '2340000401') return '6394';
    if (up === '2340000501') return '6319';
    if (up === '2340000D01') return '6350';
    return 'OK';
  });
  const mp70Profile = { id: 'vaz_mp70', name: 'Bosch MP7.0', protocolType: 'vaz_ext', ecuFamily: 'vaz_mp70' };
  const mp70Delegate = new VazLegacyKlineProtocol(elmMp70, {
    id: 'vaz_mp70',
    ecuFamily: 'vaz_mp70',
    variant: 'e2'
  });
  mp70Delegate.delay = async () => {};
  const mp70Wrap = new VazExtendedProtocol(elmMp70, mp70Profile);
  mp70Wrap._legacyDelegate = mp70Delegate;
  mp70Wrap.isInitialized = true;
  dashboard.applyProfileContext(mp70Profile, mp70Wrap);

  const mp70Gallery = dashboard.getSupportedWidgetsCatalog(mp70Profile, mp70Wrap).map((w) => w.id);
  const mp70Flags = dashboard.getSupportedFlagsCatalog(mp70Profile, mp70Wrap).map((f) => f.flagKey);
  for (const wid of [
    'o2-volt2',
    'purge-rate',
    'mult-adapt',
    'extra-idle-adapt',
    'extra-air-idle',
    'altitude',
    'extra-temp-start',
    'custom:mp70Ram01',
    'custom:mp70Ram0D'
  ]) {
    assert.ok(mp70Gallery.includes(wid), `Bosch MP7.0 gallery must include ${wid}`);
  }
  assert.ok(mp70Flags.includes('ac') && mp70Flags.includes('o2Ready'));
  assert.ok(!mp70Flags.includes('purgeActive'));

  const mp70Adc = await mp70Delegate.pollAdcCycle();
  assert.ok(Number.isFinite(mp70Adc?.adc?.airTemp), 'MP7.0 RAM 01 must populate core ADC airTemp channel');
  assert.ok(Number.isFinite(mp70Adc?.customSensors?.mp70Ram01), 'MP7.0 RAM 01 must populate customSensors.mp70Ram01');
  assert.ok(Number.isFinite(mp70Adc?.customSensors?.mp70Ram0D), 'MP7.0 RAM 0D must populate customSensors.mp70Ram0D');
  assert.ok(
    EXTENDED_ADC_CHANNELS.some((c) => c.key === 'adcKnockBg') &&
      Number.isFinite(mp70Adc?.customSensors?.adcKnockBg),
    'MP7.0 RAM 0D must populate adcKnockBg for the ADC tab'
  );
});

// 91. EMS3132 / EMS3120 / EMS3125 UI: единые extra sensors/flags, осциллограф (включая baroKpa), «Все датчики» и customPids
test('EMS31xx UI exposes extra standard sensors, baroKpa osc, ECU flags, and complete EMS3132/312x customPids', () => {
  const { dashboard, oscEngine } = makeInteractiveDashboardEnv();
  const dummyElm = makeFakeElm(() => 'OK');
  const emsProfile = {
    id: 'vaz_ems31xx',
    name: 'EMS3132 / EMS3120 / EMS3125',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_ems31xx'
  };

  // 1) EMS3132 (native_kwp): 9 стандартных extra-полей, 5 extra-флагов, все 36 customPids
  const ems3132Delegate = new VazEms31xxProtocol(dummyElm, {
    id: 'vaz_ems31xx',
    variant: 'ems3132',
    busHint: 'KLINE'
  });
  ems3132Delegate.telemetryMode = 'native_kwp';
  ems3132Delegate.isInitialized = true;
  const ems3132Wrap = new VazExtendedProtocol(dummyElm, emsProfile);
  ems3132Wrap._ems31xxDelegate = ems3132Delegate;
  ems3132Wrap.detectedFamily = VAZ_ECU_FAMILIES.vaz_ems31xx;
  ems3132Wrap.detectedBus = 'KLINE';
  ems3132Wrap.isInitialized = true;

  dashboard.resetDashboardFeatureState();
  dashboard.applyProfileContext(emsProfile, ems3132Wrap);

  const ems3132Gallery = dashboard.getSupportedWidgetsCatalog(emsProfile, ems3132Wrap).map((w) => w.id);
  const ems3132Osc = Object.keys(oscEngine.oscChannels);
  const ems3132Flags = dashboard.getSupportedFlagsCatalog(emsProfile, ems3132Wrap).map((f) => f.flagKey);
  const ems3132Rows = dashboard.buildAllSensorsRows({
    profile: emsProfile,
    protocol: ems3132Wrap,
    data: {
      mapKpa: 34.4,
      boostKpa: -66.6,
      baroKpa: 101.0,
      stft: 4.7,
      ltft: -3.1,
      o2Volt2: 0.45,
      purgeRate: 19.6,
      multAdapt: 0.969,
      idleAdapt: 39.2,
      customSensors: {
        ems3132_ign_switch: 1,
        ems3132_throttle_state: 1,
        ems3132_has_ac: 1
      }
    },
    hasLiveFrame: true
  });
  const ems3132RowById = new Map(ems3132Rows.map((r) => [r.id, r]));

  for (const wid of [
    'extra-map',
    'extra-boost',
    'extra-baro',
    'extra-stft',
    'extra-ltft',
    'o2-volt2',
    'purge-rate',
    'mult-adapt',
    'extra-idle-adapt'
  ]) {
    assert.ok(ems3132Gallery.includes(wid), `EMS3132 gallery must include ${wid}`);
  }
  assert.ok(!ems3132Gallery.includes('add-adapt'), 'EMS3132 gallery must hide add-adapt');
  assert.ok(!ems3132Gallery.includes('misfires'), 'EMS3132 gallery must hide misfires');

  for (const chId of ['mapKpa', 'boostKpa', 'baroKpa', 'stft', 'ltft', 'o2Volt2']) {
    assert.ok(ems3132Osc.includes(chId), `EMS3132 osc must include ${chId}`);
  }
  for (const fk of EMS3132_EXTRA_FLAG_KEYS) {
    assert.ok(ems3132Flags.includes(fk), `EMS3132 flags must include ${fk}`);
  }
  for (const sid of EMS3132_EXTRA_SENSOR_IDS) {
    assert.ok(ems3132RowById.has(sid), `EMS3132 All Sensors must include ${sid}`);
  }
  for (const def of EMS3132_CUSTOM_SENSOR_DEFS) {
    assert.ok(ems3132Gallery.includes(`custom:${def.id}`), `EMS3132 gallery must include custom:${def.id}`);
    assert.ok(ems3132Osc.includes(`custom:${def.id}`), `EMS3132 osc must include custom:${def.id}`);
    assert.ok(ems3132RowById.has(def.id), `EMS3132 All Sensors must include ${def.id}`);
  }
  assert.strictEqual(ems3132RowById.get('ems3132_throttle_state')?.displayValue, 'ХХ');
  assert.strictEqual(ems3132RowById.get('ems3132_ign_switch')?.displayValue, 'Вкл');
  assert.strictEqual(ems3132RowById.get('ems3132_has_ac')?.displayValue, 'Да');

  // 2) EMS3125 (native_uds): 11 extra-полей (включая addAdapt и misfires), 3 extra-флага, пресеты + 29 битовых флагов
  const ems3125Delegate = new VazEms31xxProtocol(dummyElm, {
    id: 'vaz_ems31xx',
    variant: 'ems3125',
    busHint: 'CAN'
  });
  ems3125Delegate.telemetryMode = 'native_uds';
  ems3125Delegate.isInitialized = true;
  const ems3125Wrap = new VazExtendedProtocol(dummyElm, emsProfile);
  ems3125Wrap._ems31xxDelegate = ems3125Delegate;
  ems3125Wrap.detectedFamily = VAZ_ECU_FAMILIES.vaz_ems31xx;
  ems3125Wrap.detectedBus = 'CAN';
  ems3125Wrap.isInitialized = true;

  dashboard.applyProfileContext(emsProfile, ems3125Wrap);

  const ems3125Gallery = dashboard.getSupportedWidgetsCatalog(emsProfile, ems3125Wrap).map((w) => w.id);
  const ems3125Osc = Object.keys(oscEngine.oscChannels);
  const ems3125Flags = dashboard.getSupportedFlagsCatalog(emsProfile, ems3125Wrap).map((f) => f.flagKey);
  const ems3125CoreRows = new Map(
    dashboard
      .buildAllSensorsRows({
        profile: emsProfile,
        protocol: ems3125Wrap,
        data: {
          mapKpa: 34.5,
          boostKpa: -66.8,
          baroKpa: 101.3,
          stft: 3.0,
          ltft: -2.0,
          o2Volt2: 0.52,
          purgeRate: 25.0,
          multAdapt: 0.98,
          addAdapt: 0.02,
          idleAdapt: 2.5,
          customSensors: { ems_fan_any_req: 1, ems_fan_low_ecu: 1, ems_fan_low_ac: 0 }
        },
        hasLiveFrame: true
      })
      .map((r) => [r.id, r])
  );

  for (const wid of [
    'extra-map',
    'extra-boost',
    'extra-baro',
    'extra-stft',
    'extra-ltft',
    'o2-volt2',
    'purge-rate',
    'mult-adapt',
    'add-adapt',
    'extra-idle-adapt',
    'misfires'
  ]) {
    assert.ok(ems3125Gallery.includes(wid), `EMS3125 gallery must include ${wid}`);
  }
  for (const chId of ['mapKpa', 'boostKpa', 'baroKpa', 'stft', 'ltft', 'o2Volt2']) {
    assert.ok(ems3125Osc.includes(chId), `EMS3125 osc must include ${chId}`);
  }
  for (const fk of EMS312X_EXTRA_FLAG_KEYS) {
    assert.ok(ems3125Flags.includes(fk), `EMS3125 flags must include ${fk}`);
  }
  assert.ok(!ems3125Flags.includes('o2_2_loop') && !ems3125Flags.includes('o2_2_ready'));
  for (const sid of EMS312X_EXTRA_SENSOR_IDS.filter((id) => id !== 'misfires')) {
    assert.ok(ems3125CoreRows.has(sid), `EMS3125 All Sensors must include ${sid}`);
  }
  for (const fanBit of ['ems_fan_any_req', 'ems_fan_low_final', 'ems_fan_high_final', 'ems_fan_low_ecu', 'ems_fan_low_ac']) {
    assert.ok(ems3125Gallery.includes(`custom:${fanBit}`), `EMS3125 core gallery must include custom:${fanBit}`);
    assert.ok(ems3125Osc.includes(`custom:${fanBit}`), `EMS3125 core osc must include custom:${fanBit}`);
    assert.ok(ems3125CoreRows.has(fanBit), `EMS3125 core All Sensors must include ${fanBit}`);
  }
  assert.strictEqual(ems3125CoreRows.get('ems_fan_any_req')?.displayValue, 'Да');
  assert.strictEqual(ems3125CoreRows.get('ems_fan_low_ecu')?.displayValue, 'Вкл');
  assert.strictEqual(ems3125CoreRows.get('ems_fan_low_ac')?.displayValue, 'Выкл');

  // Переключаем пресет на statuses и проверяем все 26 распакованных битовых флагов 204F/204E/2079/2170
  assert.strictEqual(dashboard.selectEmsPollPreset('statuses'), true);
  const statusesGallery = dashboard.getSupportedWidgetsCatalog(emsProfile, ems3125Wrap).map((w) => w.id);
  const statusesOsc = Object.keys(oscEngine.oscChannels);
  const statusesRows = new Map(
    dashboard
      .buildAllSensorsRows({
        profile: emsProfile,
        protocol: ems3125Wrap,
        data: {
          customSensors: { ems_handbrake: 1, ems_vss_valid: 1, ems_stop_lamp: 0 }
        },
        hasLiveFrame: true
      })
      .map((r) => [r.id, r])
  );
  for (const def of getEms312xCustomSensorDefs('statuses')) {
    assert.ok(statusesGallery.includes(`custom:${def.id}`), `EMS3125 statuses gallery must include custom:${def.id}`);
    assert.ok(statusesOsc.includes(`custom:${def.id}`), `EMS3125 statuses osc must include custom:${def.id}`);
    assert.ok(statusesRows.has(def.id), `EMS3125 statuses All Sensors must include ${def.id}`);
  }
  assert.strictEqual(statusesRows.get('ems_handbrake')?.displayValue, 'Вкл');
  assert.strictEqual(statusesRows.get('ems_vss_valid')?.displayValue, 'Да');
  assert.strictEqual(statusesRows.get('ems_stop_lamp')?.displayValue, 'Выкл');
});
