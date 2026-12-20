/**
 * Регрессионные тесты dashboard-срезов (`src/features/dashboard/`), модальных окон,
 * touch-жестов и адаптивной сетки CarLab v60.2 (Preact + Signals).
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'vitest';
import {
  ROOT,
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
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const dashTabSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'dashboard', 'DashboardTab.tsx'), 'utf8');
  const dialogsSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'connection', 'GlobalDialogs.tsx'), 'utf8');
  const sensorsSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'sensors.ts'), 'utf8');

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
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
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
  assert.ok(!j72Gallery.includes('misfires') && !j72Gallery.includes('rough-road') && !j72Gallery.includes('extra-boost') && !j72Gallery.includes('extra-cat-temp'), 'J7.2 gallery must exclude M73-only and OBD-II widgets');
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
