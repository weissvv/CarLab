/**
 * Регрессионные тесты NativeElm327BLE, Capacitor iOS/Android, PWA/SW и скриптов сборки.
 */

import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { test } from 'vitest';
import { ROOT, loadAppContext, makeTestApp, buildSample6101Hex, makeMockCapacitor } from './helpers/test-env.js';

// 16. Синхронность версии v61.8 и бренда CarLab во всех файлах + 45k RawLogger, src/, без XLSX и UI без msValue
test('Version 61.8, CarLab branding, src/ layout, CSV-only logger, and UI fixes are consistent across files', () => {
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const sessionTypesSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'session-types.ts'), 'utf8');
  const navbarSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'connection', 'NavbarHeader.tsx'), 'utf8');
  const logSrc = fs.readFileSync(path.join(ROOT, 'src', 'storage', 'trip-logger.ts'), 'utf8');
  const rawLogSrc = fs.readFileSync(path.join(ROOT, 'src', 'storage', 'raw-logger.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const capJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  const srcJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'source.json'), 'utf8'));
  const manifestJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'manifest.json'), 'utf8'));

  assert.ok(!fs.existsSync(path.join(ROOT, 'sw.js')), 'legacy manual sw.js must be removed (replaced by vite-plugin-pwa)');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'logger.js')), 'legacy src/logger.js must be removed');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'native-ble.js')), 'legacy src/native-ble.js must be removed');
  assert.ok(!fs.existsSync(path.join(ROOT, 'xlsx.full.min.js')), 'xlsx.full.min.js must be removed');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main.tsx'), 'utf8');
  const runtimeSrc = fs.readFileSync(path.join(ROOT, 'src', 'app-runtime.ts'), 'utf8');
  const viteCfgSrc = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
  assert.ok(
    htmlSrc.includes('<div id="app"></div>') &&
    htmlSrc.includes('<script type="module" src="/src/main.tsx"></script>') &&
    !htmlSrc.includes('?v=61.8') &&
    navbarSrc.includes('CarLab') &&
    navbarSrc.includes('APP_VERSION'),
    'index.html must mount Preact root #app via /src/main.tsx and NavbarHeader must render CarLab + APP_VERSION'
  );
  for (const mod of ['virtual:pwa-register', './styles.css', './App', './app-runtime', './transports/native-bridge']) {
    assert.ok(mainSrc.includes(mod), `src/main.tsx must import ${mod}`);
  }
  for (const mod of [
    './core/session-controller',
    './core/vehicle-profiles',
    './storage/trip-logger',
    './storage/raw-logger',
    './transports/web-ble',
    './transports/native-bridge'
  ]) {
    assert.ok(runtimeSrc.includes(mod), `src/app-runtime.ts must import ${mod}`);
  }
  assert.ok(
    viteCfgSrc.includes("outDir: 'www'") &&
    viteCfgSrc.includes("base: './'") &&
    viteCfgSrc.includes('CAPACITOR_BUILD') &&
    viteCfgSrc.includes("registerType: 'prompt'") &&
    viteCfgSrc.includes('cleanupOutdatedCaches: true') &&
    viteCfgSrc.includes('navigateFallbackDenylist') &&
    viteCfgSrc.includes('privacy.html') &&
    viteCfgSrc.includes('source.json'),
    'vite.config.js must build to www/, use base ./, disable VitePWA on CAPACITOR_BUILD=1, use prompt registerType, emit privacy.html + source.json, and denylist them in Workbox'
  );
  const pagesWorkflowSrc = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8');
  assert.ok(
    pagesWorkflowSrc.includes('actions/upload-pages-artifact') &&
    pagesWorkflowSrc.includes('actions/deploy-pages') &&
    pagesWorkflowSrc.includes('npm run build') &&
    pagesWorkflowSrc.includes('www/source.json') &&
    pagesWorkflowSrc.includes('www/privacy.html') &&
    pagesWorkflowSrc.includes('workflow_run:') &&
    pagesWorkflowSrc.includes('CarLab Release (Android APK & iOS IPA)') &&
    pagesWorkflowSrc.includes("conclusion == 'success'"),
    'pages.yml must build PWA, deploy www/ with source.json and privacy.html to GitHub Pages, and auto-redeploy after successful CarLab Release workflow_run'
  );
  assert.ok(!htmlSrc.includes('58.0') && !htmlSrc.includes('58.1') && !htmlSrc.includes('59.0') && !htmlSrc.includes('60.0') && !htmlSrc.includes('60.1') && !htmlSrc.includes('btnExportXlsx') && !/приор/i.test(htmlSrc), 'index.html must not contain stale versions, Priora, or XLSX references');
  assert.ok(!htmlSrc.includes('msValue') && !navbarSrc.includes('msValue'), 'Navbar must omit msValue from cadence pill');
  assert.ok(/\.adc-row-muted\s*\{\s*display:\s*none\s*!important;/m.test(cssSrc), 'styles.css must hide .adc-row-muted rows');
  assert.ok(sessionTypesSrc.includes("APP_VERSION = 'v61.8'"), 'session-types.ts APP_VERSION must be v61.8');
  assert.ok(rawLogSrc.includes("'v61.8'") && !rawLogSrc.includes("'v61.7'") && !rawLogSrc.includes("'v61.6'") && !rawLogSrc.includes("'v61.5'") && !rawLogSrc.includes("'v61.4'") && !rawLogSrc.includes("'v61.2'") && !rawLogSrc.includes("'v61.1'") && !rawLogSrc.includes("'v61.0'") && !rawLogSrc.includes("'v60.2'") && !rawLogSrc.includes("'v60.1'") && !rawLogSrc.includes("'v60.0'"), 'raw-logger.ts fallback version must be v61.8');
  assert.ok(logSrc.includes('CarLab_Trip_') && rawLogSrc.includes('CarLab_RawLog_'), 'loggers must export CarLab_*.csv and CarLab_*.txt');
  assert.strictEqual(pkgJson.name, 'carlab', 'package.json name must be carlab');
  assert.strictEqual(pkgJson.version, '61.8.0', 'package.json version must be 61.8.0');
  assert.strictEqual(manifestJson.name, 'CarLab', 'manifest.json name must be CarLab');
  assert.strictEqual(manifestJson.short_name, 'CarLab', 'manifest.json short_name must be CarLab');
  assert.strictEqual(
    pkgJson.dependencies && pkgJson.dependencies['m73-ble-plugin'],
    'file:./native/m73-ble-plugin',
    'package.json must depend on local m73-ble-plugin'
  );
  assert.strictEqual(capJson.appId, 'io.github.weissvv.carlab', 'capacitor.config.json appId mismatch');
  assert.strictEqual(capJson.appName, 'CarLab', 'capacitor.config.json appName must be CarLab');
  assert.ok(/^[\x20-\x7E]+$/.test(capJson.appName), 'capacitor.config.json appName must be pure ASCII');
  assert.strictEqual(srcJson.name, 'CarLab', 'source.json name must be CarLab');
  assert.strictEqual(srcJson.identifier, 'io.github.weissvv.carlab.source', 'source.json identifier mismatch');
  assert.strictEqual(srcJson.sourceURL, 'https://weissvv.github.io/CarLab/source.json', 'source.json URL mismatch');
  assert.strictEqual(
    srcJson.apps && srcJson.apps[0] && srcJson.apps[0].bundleIdentifier,
    'io.github.weissvv.carlab',
    'source.json bundleIdentifier mismatch'
  );
  assert.strictEqual(
    srcJson.apps && srcJson.apps[0] && srcJson.apps[0].name,
    'CarLab',
    'source.json apps[0].name must be CarLab'
  );
  assert.ok(
    /^[\x20-\x7E]+$/.test(srcJson.apps[0].name),
    'source.json apps[0].name must be pure ASCII for Apple Portal appIdName'
  );
});

// 43. Нативный режим Capacitor: NativeElm327BLE, отключение BackgroundKeeper/audioSession, WakeLock, экспорт CSV и .txt через saveAndShareFile
test('Native Capacitor mode wires NativeElm327BLE, WakeLock, disables BackgroundKeeper/audioSession, routes exports to saveAndShareFile', async () => {
  const mock = makeMockCapacitor();
  const { app, ctx, win } = makeTestApp({ Capacitor: mock.Capacitor });

  assert.strictEqual(app.isNativeApp, true, 'app.isNativeApp must be true');
  assert.ok(app.elm instanceof ctx.NativeElm327BLE, 'app.elm must be NativeElm327BLE');

  // WakeLockManager маршрутизируется в setKeepScreenOn
  await app.wakeLockMgr.request();
  assert.ok(
    mock.calls.some(([fn, arg]) => fn === 'setKeepScreenOn' && arg && arg.enabled === true),
    'WakeLockManager must invoke setKeepScreenOn(true)'
  );

  // BackgroundKeeper и HTML5 audioSession не используются в нативном режиме
  win.navigator.audioSession = { type: 'auto' };
  app.bgKeeper.start();
  app.logger._enableBackgroundMode();
  assert.strictEqual(win.navigator.audioSession.type, 'auto', 'native mode must NOT mutate navigator.audioSession');

  // Экспорт CSV и RawCommandLogger.shareOrDownloadText идут в чанковый экспорт M73Ble (begin/append/finish)
  app.logger.start();
  const parsed = app.m73.parseFrame2101(buildSample6101Hex());
  app.logger.addPoint(parsed, { timestampMs: app.logger.startWallTime + 100, intervalMs: 25, skipCadence: true });
  await app.logger.exportToCsv();

  const csvBegin = mock.calls.find(([fn]) => fn === 'beginFileExport');
  const csvChunks = mock.calls.filter(([fn]) => fn === 'appendFileChunk');
  const csvFinish = mock.calls.find(([fn]) => fn === 'finishFileExport');
  assert.ok(csvBegin && csvBegin[1].mimeType === 'text/csv', 'exportToCsv must call beginFileExport in native mode');
  assert.ok(csvChunks.length >= 1, 'exportToCsv must send at least one chunk via appendFileChunk');
  assert.ok(csvFinish, 'exportToCsv must call finishFileExport');
  const decodedCsv = Buffer.concat(csvChunks.map(([, arg]) => Buffer.from(arg.base64Chunk, 'base64'))).toString('utf8');
  assert.ok(decodedCsv.includes('Обороты') && decodedCsv.includes('840'), 'CSV chunked payload must contain headers and telemetry');

  mock.calls.length = 0;
  app.rawLogger.record('info', 'TEST_RAW_LINE');
  await app.rawLogger.shareOrDownloadText('TEST_LOG_BODY', 'test_raw.txt');
  const txtBegin = mock.calls.find(([fn]) => fn === 'beginFileExport');
  const txtChunks = mock.calls.filter(([fn]) => fn === 'appendFileChunk');
  const txtFinish = mock.calls.find(([fn]) => fn === 'finishFileExport');
  assert.ok(txtBegin && txtBegin[1].fileName === 'test_raw.txt' && txtBegin[1].mimeType === 'text/plain', 'RawCommandLogger must call beginFileExport');
  assert.ok(txtFinish, 'RawCommandLogger must call finishFileExport');
  const decodedTxt = Buffer.concat(txtChunks.map(([, arg]) => Buffer.from(arg.base64Chunk, 'base64'))).toString('utf8');
  assert.strictEqual(decodedTxt, '\uFEFFTEST_LOG_BODY');
});

// 44. NativeElm327BLE помечает BG_HANDOFF как err.isBgHandoff и _pollLoop не плодит ложные POLL_FAIL
test('NativeElm327BLE marks BG_HANDOFF errors and _pollLoop pauses cleanly without POLL_FAIL', async () => {
  let rejectWithHandoff = true;
  const mock = makeMockCapacitor({
    onSend: () => {
      if (rejectWithHandoff) throw new Error('BG_HANDOFF');
      return { response: buildSample6101Hex(), rttMs: 20, zeroRxTimeouts: 0 };
    }
  });
  const { app, doc } = makeTestApp({ Capacitor: mock.Capacitor });
  app.elm.isConnected = true;

  let caught = null;
  try {
    await app.elm.send('21011', 1200);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught && caught.isBgHandoff === true, 'BG_HANDOFF must set err.isBgHandoff = true');
  assert.strictEqual(app.elm.consecutiveZeroRxTimeouts, 0, 'BG_HANDOFF must not increment consecutiveZeroRxTimeouts');

  app.isPolling = true;
  app.m73.isInitialized = true;
  app.currentTab = 'tab-dashboard';
  app._waitWhileHidden = async () => {
    app.isPolling = false;
  };
  await app._pollLoop();
  const textDump = app.rawLogger.getTail(100).map(e => `${e.type}:${e.msg}`).join('\n');
  assert.ok(!textDump.includes('POLL_FAIL'), `BG_HANDOFF must not log POLL_FAIL, got:\n${textDump}`);
  assert.ok(textDump.includes('POLL_PAUSED_BG'), '_pollLoop must transition to POLL_PAUSED_BG on BG_HANDOFF');
  assert.strictEqual(doc.visibilityState, 'visible');
});

// 47. CLI-скрипты scripts/prepare-ios.mjs и scripts/update-source-json.mjs (ESM, Info.plist, SHA256/size)
test('scripts/prepare-ios.mjs and scripts/update-source-json.mjs work end-to-end in temp dir', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm73-ios-scripts-'));
  try {
    const outWww = path.join(tmpDir, 'www');
    fs.mkdirSync(path.join(outWww, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(outWww, 'index.html'), '<!doctype html><html></html>', 'utf8');
    fs.writeFileSync(path.join(outWww, 'assets', 'index-test.js'), 'console.log("ok");', 'utf8');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-ios.mjs'), '--out-dir', outWww], { stdio: 'pipe' });
    fs.writeFileSync(path.join(outWww, 'sw.js'), '// bad', 'utf8');
    assert.throws(
      () => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-ios.mjs'), '--out-dir', outWww], { stdio: 'pipe' }),
      'prepare-ios.mjs must reject www/ containing sw.js'
    );
    fs.rmSync(path.join(outWww, 'sw.js'), { force: true });

    const fakeIosAppDir = path.join(tmpDir, 'ios', 'App', 'App');
    fs.mkdirSync(fakeIosAppDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeIosAppDir, 'capacitor.config.json'),
      JSON.stringify({ appId: 'io.github.weissvv.carlab', packageClassList: ['M73BlePlugin'] }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(fakeIosAppDir, 'Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>1.0</string>\n\t<key>CFBundleVersion</key>\n\t<string>1</string>\n</dict>\n</plist>\n',
      'utf8'
    );

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [path.join(ROOT, 'scripts', 'prepare-ios.mjs'), '--post-sync', '--ios-dir', path.join(tmpDir, 'ios')],
          { stdio: 'pipe' }
        ),
      'prepare-ios.mjs --post-sync must fail when neither CapApp-SPM/Package.swift nor Podfile exists'
    );

    const fakeSpmDir = path.join(tmpDir, 'ios', 'App', 'CapApp-SPM');
    fs.mkdirSync(fakeSpmDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeSpmDir, 'Package.swift'),
      '// swift-tools-version: 5.9\nlet deps = ["M73BlePlugin"]\n',
      'utf8'
    );

    execFileSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'prepare-ios.mjs'), '--post-sync', '--ios-dir', path.join(tmpDir, 'ios')],
      { stdio: 'pipe' }
    );
    const trapezeYaml = fs.readFileSync(path.join(ROOT, 'scripts', 'trapeze.yaml'), 'utf8');
    assert.ok(trapezeYaml.includes('bluetooth-central'), 'trapeze.yaml must include bluetooth-central');
    assert.ok(trapezeYaml.includes('- audio'), 'trapeze.yaml must include audio');
    assert.ok(trapezeYaml.includes('NSBluetoothAlwaysUsageDescription'), 'trapeze.yaml must include NSBluetoothAlwaysUsageDescription');
    assert.ok(trapezeYaml.includes('NSBluetoothPeripheralUsageDescription'), 'trapeze.yaml must include NSBluetoothPeripheralUsageDescription');
    assert.ok(trapezeYaml.includes('UIFileSharingEnabled: true'), 'trapeze.yaml must enable UIFileSharingEnabled');
    assert.ok(trapezeYaml.includes('LSSupportsOpeningDocumentsInPlace: true'), 'trapeze.yaml must enable LSSupportsOpeningDocumentsInPlace');
    assert.ok(trapezeYaml.includes('CFBundleDisplayName: CarLab'), 'trapeze.yaml must set ASCII CFBundleDisplayName');
    assert.ok(trapezeYaml.includes('CFBundleName: CarLab'), 'trapeze.yaml must set ASCII CFBundleName');
    assert.ok(trapezeYaml.includes('version: $APP_VERSION') && trapezeYaml.includes('buildNumber: $BUILD_NUMBER'), 'trapeze.yaml must update iOS version and buildNumber');

    const fakeIpa = path.join(tmpDir, 'CarLab-v58.0-unsigned.ipa');
    const ipaBytes = Buffer.from('FAKE_IPA_BINARY_PAYLOAD_V57');
    fs.writeFileSync(fakeIpa, ipaBytes);
    const expectedSha = crypto.createHash('sha256').update(ipaBytes).digest('hex');

    const tmpSource = path.join(tmpDir, 'source.json');
    fs.copyFileSync(path.join(ROOT, 'public', 'source.json'), tmpSource);

    const runUpdate = () => execFileSync(
      process.execPath,
      [
        path.join(ROOT, 'scripts', 'update-source-json.mjs'),
        '--version', '57.5',
        '--build', '7',
        '--ipa', fakeIpa,
        '--download-url', 'https://example.com/app.ipa',
        '--source', tmpSource
      ],
      { stdio: 'pipe' }
    );
    runUpdate();
    runUpdate(); // повторный запуск должен дедуплицировать версию+билд

    const updated = JSON.parse(fs.readFileSync(tmpSource, 'utf8'));
    assert.strictEqual(
      updated.apps[0].versions.filter(v => v.version === '57.5' && v.buildVersion === '7').length,
      1,
      'duplicate version+build must be deduplicated'
    );
    assert.strictEqual(updated.apps[0].name, 'CarLab');
    assert.strictEqual(updated.apps[0].versions[0].version, '57.5');
    assert.strictEqual(updated.apps[0].versions[0].buildVersion, '7');
    assert.strictEqual(updated.apps[0].versions[0].size, ipaBytes.length);
    assert.strictEqual(updated.apps[0].versions[0].sha256, expectedSha);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 48. v57.2: RTT в NativeElm327BLE, гонка BG_HANDOFF при visible, монотонность доклейки, 45k RawLogger и скрытие Евро-2
test('NativeElm327BLE records RTT, _waitWhileHidden holds on _nativeBgActive race, resume skips stale timestamps, and Euro2 hides rows', async () => {
  const baseHex = buildSample6101Hex();
  const mock = makeMockCapacitor({
    onSend: (arg) => {
      if (arg.cmd === '21011') return { response: baseHex, rttMs: 247, zeroRxTimeouts: 0 };
      return { response: 'OK', rttMs: 35, zeroRxTimeouts: 0 };
    }
  });
  const { app, ctx, doc } = makeTestApp({ Capacitor: mock.Capacitor });
  assert.strictEqual(app.rawLogger.capacity, 45000, 'rawLogger default capacity must be 45000');

  app.elm.isConnected = true;
  await app.elm.send('21011', 1200);
  const tail = app.rawLogger.getTail(10);
  const rxEntry = tail.find(e => e.type === 'rx');
  assert.ok(rxEntry && rxEntry.rtt === 247, 'NativeElm327BLE must forward rttMs to RawCommandLogger');
  const formattedRx = ctx.RawCommandLogger.formatTerminalLine(rxEntry);
  assert.ok(formattedRx.includes('247ms'), `formatted raw log line must show 247ms RTT, got: ${formattedRx}`);

  // Гонка BG_HANDOFF при visibilityState === 'visible' (didEnterBackground на 2мс раньше visibilitychange)
  assert.strictEqual(doc.visibilityState, 'visible');
  app.isPolling = true;
  app._nativeBgActive = true;
  let waitResolvedEarly = false;
  const waitPromise = app._waitWhileHidden().then(() => { waitResolvedEarly = true; });
  await Promise.resolve();
  assert.strictEqual(waitResolvedEarly, false, '_waitWhileHidden must stay paused while _nativeBgActive is true even if visibilityState is visible');
  app._nativeBgActive = false;
  app._wakeBgPause();
  await waitPromise;
  assert.strictEqual(waitResolvedEarly, true, '_waitWhileHidden must wake when _nativeBgActive clears and _wakeBgPause runs');

  // Строгая монотонность при _resumeFromNativeBackground (устаревший timestamp <= последнего отбрасывается)
  const t0 = 1700000000000;
  app.logger.start();
  app.logger.startWallTime = t0;
  app.logger.currentTripId = t0;
  app.logger.addPoint(app.m73.parseFrame2101(baseHex), { timestampMs: t0 + 1000, intervalMs: 250, skipCadence: true });
  mock.Capacitor.Plugins.M73Ble.stopBackgroundPolling = async () => ({
    sessionFile: 'bg_mono.jsonl',
    tripId: t0,
    tripStartedAt: t0,
    pollCmd: '21011',
    frames: [
      { timestampMs: t0 + 800, rttMs: 240, hex: baseHex },  // старше уже записанной t0+1000 -> должен отброситься
      { timestampMs: t0 + 1300, rttMs: 260, hex: baseHex }  // новее -> должен добавиться
    ],
    events: [],
    releasedRegulatorId: '',
    busDirty: false,
    bleConnected: true
  });
  app.logger.saveCheckpoint = async () => null;
  await app._resumeFromNativeBackground();
  assert.strictEqual(app.logger.records.length, 2, 'resume must skip older frame and append only monotonic frame');
  assert.strictEqual(app.logger.records[1][0], 1.3);

  // Режим Евро-2 исключает ДК2 и нагреватель ДК2 из оценки АЦП
  ctx.CarLabFeatures.adc.toggleEuro2Mode(true, app._adcHost);
  assert.strictEqual(ctx.CarLabState.telemetry.isEuro2Mode.value, true, 'Euro-2 mode must be enabled in telemetry signal');
  app.updateAdcUI({ adc: { volt: 14.1, maf: 1.01, tps: 0.5, temp: 2.0, o2: 0.45, o2_2: 0.1, o2Resist2: 120 } });
  const euro2Health = ctx.CarLabState.telemetry.adcHealth.value;
  assert.strictEqual(euro2Health.channels.o2_2.badgeText, 'Откл. (Евро-2)', 'Euro-2 mode must exclude o2_2');
  assert.strictEqual(euro2Health.channels.o2Resist2.badgeText, 'Откл. (Евро-2)', 'Euro-2 mode must exclude o2Resist2');
  ctx.CarLabFeatures.adc.toggleEuro2Mode(false, app._adcHost);
  assert.strictEqual(ctx.CarLabState.telemetry.isEuro2Mode.value, false, 'Non-Euro-2 mode must disable Euro-2 signal');
  const euro3Health = ctx.CarLabState.telemetry.adcHealth.value;
  assert.notStrictEqual(euro3Health.channels.o2_2.badgeText, 'Откл. (Евро-2)', 'Non-Euro-2 mode must re-evaluate o2_2');
});

// 50. v57.5: Кросс-проверка DOM ID/CSS-классов, безопасность GitHub Actions и Swift BLE контракты
test('v57.5 static integrity: DOM IDs, CSS classes, CI injection guard, and Swift handoff safety', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const pointerDndSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'dashboard', 'pointer-dnd.ts'), 'utf8');
  const liquidDockSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'connection', 'LiquidDock.tsx'), 'utf8');
  const ciSrc = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  const transportSwift = fs.readFileSync(
    path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BleTransportManager.swift'),
    'utf8'
  );
  const pollerSwift = fs.readFileSync(
    path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BackgroundPoller.swift'),
    'utf8'
  );

  assert.ok(html.includes('id="app"'), 'index.html must declare root #app mount point');
  for (const [fname, src] of [['pointer-dnd.ts', pointerDndSrc], ['LiquidDock.tsx', liquidDockSrc]]) {
    for (const m of src.matchAll(/classList\.(?:add|remove|toggle|contains)\(\s*['"]([^'"]+)['"]/g)) {
      const cls = m[1];
      const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const inCss = new RegExp(`\\.${escaped}(?![\\w-])`).test(css);
      assert.ok(inCss, `${fname} toggles unknown CSS class .${cls}`);
    }
  }

  assert.ok(!/RAW_VER="\$\{\{\s*inputs\.version/.test(ciSrc), 'CI must not interpolate inputs.version directly in bash');
  assert.ok(!/--version "\$\{\{\s*steps\.meta/.test(ciSrc), 'CI must pass metadata outputs via env:');
  assert.ok(ciSrc.includes('publish-release:'), 'CI must isolate contents:write in publish-release job');
  assert.ok(ciSrc.includes('Payload/App.app/public/index.html') && ciSrc.includes('Payload/App\\.app/public/(sw\\.js|workbox-.*\\.js)'), 'CI must verify .ipa web assets and absence of sw.js');

  assert.ok(transportSwift.includes('if fromBackground && !self.backgroundSessionActive'), 'Swift send() must block stale background commands');
  assert.ok(transportSwift.includes('func interruptBackgroundPendingForForeground()'), 'Swift must interrupt pending bg commands on resume');
  assert.ok(transportSwift.includes('pendingRestoredPeripheral'), 'Swift State Restoration must defer discoverServices until poweredOn');
  assert.ok(transportSwift.includes('pendingPrioritizedServiceUUIDs.isEmpty'), 'Swift must wait for prioritized profiles before fallback');
  assert.ok(pollerSwift.includes('extractCleanFrameHex') && pollerSwift.includes('stripPending78') && pollerSwift.includes('sessionToken'), 'BackgroundPoller must use clean frame extraction, 7F3078 stripping, and sessionToken');
});

// 51. v57.5: Защита _shouldArmNativeBg, безопасный crash recovery (.jsonl) без мутации latestData и TIMEOUT_N
test('v57.5 safety: _shouldArmNativeBg blocks busy/terminal, crash recovery preserves file on dismiss & keeps live latestData, native TIMEOUT_N syncs', async () => {
  const baseHex = buildSample6101Hex();
  let clearCalls = [];
  const mock = makeMockCapacitor({
    onSend: () => {
      const err = new Error('Таймаут ответа от ELM327 на команду: 2101');
      err.code = 'TIMEOUT_0';
      throw err;
    }
  });
  mock.Capacitor.Plugins.M73Ble.clearPendingBackgroundLog = async (arg) => {
    clearCalls.push(arg);
  };
  mock.Capacitor.Plugins.M73Ble.getPendingBackgroundLog = async () => ({
    hasPending: true,
    sessionFile: 'bg_crash_test.jsonl',
    tripId: 1700001000000,
    tripStartedAt: 1700001000000,
    pollCmd: '21011',
    frames: [{ timestampMs: 1700001001000, rttMs: 120, hex: baseHex }],
    events: [{ timestampMs: 1700001000500, level: 'warn', msg: 'NATIVE_BG_POLL_FAIL #1' }]
  });

  const env = loadAppContext({ Capacitor: mock.Capacitor, setTimeout: () => 0, clearTimeout: () => {} });
  const app = vm.runInContext('new M73Application()', env.ctx);
  app.delay = async () => {};
  app.elm.isConnected = true;
  app.m73.isInitialized = true;
  app.logger.isRecording = true;

  assert.strictEqual(app._shouldArmNativeBg(), true, 'Should arm when connected, initialized, recording, and idle');
  app.isActuatorBusy = true;
  assert.strictEqual(app._shouldArmNativeBg(), false, 'Must NOT arm BackgroundPoller while isActuatorBusy is true');
  app.isActuatorBusy = false;
  app._terminalDirtySession = true;
  assert.strictEqual(app._shouldArmNativeBg(), false, 'Must NOT arm BackgroundPoller while terminal session is dirty');
  app._terminalDirtySession = false;

  // Native TIMEOUT_0 (partial RX) не инкрементирует consecutiveZeroRxTimeouts, но учитывается в rawLogger.stats.timeout
  await assert.rejects(() => app.elm.send('2101', 1200), /Таймаут/);
  assert.strictEqual(app.elm.consecutiveZeroRxTimeouts, 0, 'TIMEOUT_0 must sync consecutiveZeroRxTimeouts to 0');
  assert.strictEqual(app.rawLogger.stats.timeout, 1, 'Native timeout must increment rawLogger.stats.timeout');

  // Dismiss по фону (explicitCancel: false) НЕ удаляет pending .jsonl
  const modals = env.win.CarLabState.modals;
  const pDismiss = app._checkPendingNativeBackgroundLogs();
  for (let i = 0; i < 20 && !modals.activeDialog.value; i++) await Promise.resolve();
  assert.ok(modals.activeDialog.value && modals.activeDialog.value.mode === 'confirm', 'showConfirm must be open for crash recovery dismiss test');
  app._closeConfirm(false, { explicitCancel: false });
  await pDismiss;
  assert.strictEqual(clearCalls.length, 0, 'Backdrop/Escape dismiss must NOT delete pending .jsonl backup');

  // Восстановление не должно мутировать живой m73.latestData и должно сохранить timestampMs событий
  app.m73.latestData.rpm = 3200;
  let savedTripCall = null;
  app.logger.storage.getTrip = async () => null;
  app.logger.storage.saveTrip = async (recs, maxRpm, tripId) => {
    savedTripCall = { count: recs.length, maxRpm, tripId };
    return { id: tripId, pointCount: recs.length, maxRpm, dateStr: '04.12.2026 15:00' };
  };
  const pRestore = app._checkPendingNativeBackgroundLogs();
  for (let i = 0; i < 20 && !modals.activeDialog.value; i++) await Promise.resolve();
  assert.ok(modals.activeDialog.value && modals.activeDialog.value.mode === 'confirm', 'showConfirm must be open for crash recovery restore test');
  app._closeConfirm(true, { explicitCancel: false });
  await pRestore;
  assert.strictEqual(app.m73.latestData.rpm, 3200, 'Crash recovery must NOT overwrite live m73.latestData');
  assert.ok(savedTripCall && savedTripCall.count === 1, 'Crash recovery must save recovered frame');
  const bgEv = app.rawLogger.getTail(20).find(e => e.msg && e.msg.includes('NATIVE_BG_POLL_FAIL'));
  assert.ok(bgEv && bgEv.ts === 1700001000500, 'Recovered [BG] event must preserve original timestampMs');
  // Закрываем итоговый alert
  app._closeConfirm(true);

  // vaz_auto с активным M73-делегатом также должен разрешать нативный фоновый BLE-поллинг
  await app.selectVehicleProfile('vaz_auto');
  app.elm.isConnected = true;
  app.userExplicitDisconnect = false;
  app.logger.isRecording = true;
  assert.strictEqual(app._shouldArmNativeBg(), false, 'vaz_auto without active M73 delegate must NOT arm BackgroundPoller');
  app.protocol._m73Delegate = app.m73;
  app.m73.isInitialized = true;
  app.protocol.capabilities = { ...app.m73.capabilities, vazBodyScan: true };
  assert.strictEqual(app._shouldArmNativeBg(), true, 'vaz_auto with active M73 delegate must arm BackgroundPoller');
});

// 52. v57.5: TripStorage UnknownError retry и монотонность NTP в TripLogger
test('v57.5 storage hardening: UnknownError retry and NTP monotonic elapsedSec', async () => {
  const { ctx } = loadAppContext();
  const storage = new ctx.TripStorage();
  let openCount = 0;
  storage._openDb = async () => {
    openCount++;
    const db = { id: openCount, close() {} };
    storage.db = db;
    return db;
  };
  let calls = 0;
  const res = await storage._withDb(async () => {
    calls++;
    if (calls === 1) {
      const e = new Error('Connection to Indexed Database server lost');
      e.name = 'UnknownError';
      throw e;
    }
    return 'recovered';
  });
  assert.strictEqual(res, 'recovered');
  assert.strictEqual(openCount, 2, '_withDb must reopen DB on WebKit UnknownError');

  const logger = new ctx.TripLogger();
  logger.start();
  const t0 = 1700000000000;
  logger.startWallTime = t0;
  logger.addPoint({ rpm: 2400 }, { timestampMs: t0 + 5000, skipCadence: true, skipCheckpoint: true });
  logger.addPoint({ rpm: 1800 }, { timestampMs: t0 + 2000, skipCadence: true, skipCheckpoint: true }); // NTP откат часов назад
  assert.strictEqual(logger.records[0][0], 5);
  assert.strictEqual(logger.records[1][0], 5, 'elapsedSec must remain monotonic on backwards NTP clock step');
  assert.strictEqual(logger.tripMaxRpm, 2400, 'TripLogger must track tripMaxRpm internally');
});

// 53. v57.5: Остановка RAF осциллографа при _lastPointTime===0, безопасный Info.plist upsert и дедупликация source.json по downloadURL
test('v57.5 widgets & iOS scripts: osc RAF stops without stream, Info.plist upsert handles nested dict & $&, source.json deduplicates downloadURL', async () => {
  const { app, getOrCreateEl } = makeTestApp();
  let rafCount = 0;
  let lastCb = null;
  const origRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => { rafCount++; lastCb = cb; return rafCount; };
  try {
    const osc = app.oscEngine;
    osc.attachCanvas('tile', getOrCreateEl('canvasO2'));
    osc.oscHistory = [0.2, 0.7];
    osc.isOscPaused = false;
    osc._lastPointTime = 0;
    osc.drawOscilloscope = () => {};
    osc.ensureOscLoop();
    assert.strictEqual(rafCount, 1);
    lastCb(performance.now());
    assert.strictEqual(rafCount, 1, 'ensureOscLoop must NOT reschedule RAF infinitely when _lastPointTime === 0');
    assert.strictEqual(osc._oscAnimId, null);
  } finally {
    globalThis.requestAnimationFrame = origRaf;
  }

  // Проверка scripts/trapeze.yaml (валидный YAML и ключи Info.plist) и updateSourceJson (downloadURL dedup)
  const { updateSourceJson } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'update-source-json.mjs')).href);
  const trapezeCfg = fs.readFileSync(path.join(ROOT, 'scripts', 'trapeze.yaml'), 'utf8');
  assert.ok(trapezeCfg.includes('UIBackgroundModes:') && trapezeCfg.includes('bluetooth-central') && trapezeCfg.includes('- audio'), 'trapeze.yaml must configure UIBackgroundModes');
  assert.ok(trapezeCfg.includes('CFBundleName: CarLab') && trapezeCfg.includes('CFBundleDisplayName: CarLab'), 'trapeze.yaml must configure CFBundleName and CFBundleDisplayName');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm73-source-dedup-'));
  try {
    const fakeIpa = path.join(tmpDir, 'test.ipa');
    fs.writeFileSync(fakeIpa, Buffer.from('IPA_V1'));
    const tmpSource = path.join(tmpDir, 'source.json');
    fs.copyFileSync(path.join(ROOT, 'public', 'source.json'), tmpSource);
    updateSourceJson({ version: '57.5', build: '10', ipa: fakeIpa, downloadUrl: 'https://example.com/same.ipa', sourcePath: tmpSource });
    fs.writeFileSync(fakeIpa, Buffer.from('IPA_V2_NEW_SHA'));
    updateSourceJson({ version: '57.5', build: '11', ipa: fakeIpa, downloadUrl: 'https://example.com/same.ipa', sourcePath: tmpSource });
    const parsed = JSON.parse(fs.readFileSync(tmpSource, 'utf8'));
    const sameUrlEntries = parsed.apps[0].versions.filter(v => v.downloadURL === 'https://example.com/same.ipa');
    assert.strictEqual(sameUrlEntries.length, 1, 'updateSourceJson must deduplicate stale entry with same downloadURL');
    assert.strictEqual(sameUrlEntries[0].buildVersion, '11');
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(sameUrlEntries[0].date), 'date must be full ISO-8601 UTC timestamp');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 54. Регрессии по боевым iOS-логам: гонка focus/resume/cancel, защита .jsonl, быстрый ATFI на NO DATA и Swift BG↔FG дренаж
test('Field-log fixes: focus/cancel await native bg resume, unimported .jsonl preserved, 4x NO DATA triggers ATFI, and Swift BG/FG drain & verify', async () => {
  const baseHex = buildSample6101Hex();
  const t0 = 1796450077706;
  const order = [];
  let clearCalls = [];

  const mock = makeMockCapacitor({
    stopBgResult: {
      sessionFile: 'bg_focus_race.jsonl',
      tripId: t0,
      tripStartedAt: t0,
      pollCmd: '21011',
      frames: [
        { timestampMs: t0 + 1000, rttMs: 240, hex: baseHex },
        { timestampMs: t0 + 1300, rttMs: 250, hex: baseHex }
      ],
      events: [{ timestampMs: t0 + 500, level: 'sys', msg: 'NATIVE_BG_POLL_START reason=didEnterBackground cmd=21011 reg=none' }],
      releasedRegulatorId: '',
      busDirty: false,
      bleConnected: false
    }
  });
  mock.Capacitor.Plugins.M73Ble.stopBackgroundPolling = async () => {
    order.push('stopBackgroundPolling');
    await Promise.resolve();
    return {
      sessionFile: 'bg_focus_race.jsonl',
      tripId: t0,
      tripStartedAt: t0,
      pollCmd: '21011',
      frames: [
        { timestampMs: t0 + 1000, rttMs: 240, hex: baseHex },
        { timestampMs: t0 + 1300, rttMs: 250, hex: baseHex }
      ],
      events: [{ timestampMs: t0 + 500, level: 'sys', msg: 'NATIVE_BG_POLL_START reason=didEnterBackground cmd=21011 reg=none' }],
      releasedRegulatorId: '',
      busDirty: false,
      bleConnected: false
    };
  };
  mock.Capacitor.Plugins.M73Ble.clearPendingBackgroundLog = async (arg) => {
    clearCalls.push(arg);
  };

  // 1) Гонка window.focus после обрыва BLE в фоне: импорт 5133 кадров должен завершиться ДО performSilentReconnect
  const env = loadAppContext({ Capacitor: mock.Capacitor, setTimeout: () => 0, clearTimeout: () => {} });
  const app = vm.runInContext('new M73Application()', env.ctx);
  app.delay = async () => {};
  app.shouldBeConnected = true;
  app.elm.isConnected = false;
  app.elm.device = { id: 'DEV-1', name: 'OBD BLE', gatt: { connected: false } };
  app.logger.start();
  app.logger.startWallTime = t0;
  app.logger.currentTripId = t0;
  app.logger.saveCheckpoint = async () => {
    order.push('saveCheckpoint');
    return { id: t0, pointCount: app.logger.records.length, maxRpm: app.peakRpm };
  };
  app.performSilentReconnect = async () => {
    order.push('performSilentReconnect');
    assert.strictEqual(app.logger.records.length, 2, 'Background frames must already be imported before performSilentReconnect starts');
  };

  env.ctx.document.visibilityState = 'hidden';
  app._nativeBgActive = true;
  await app.handleUnexpectedDisconnect();
  assert.strictEqual(app._nativeBgPendingResume, true, 'Unexpected disconnect in background must arm _nativeBgPendingResume');

  env.ctx.document.visibilityState = 'visible';
  await app.handleWindowFocus();
  assert.deepStrictEqual(
    order.slice(0, 3),
    ['stopBackgroundPolling', 'saveCheckpoint', 'performSilentReconnect'],
    'handleWindowFocus must finish native background import BEFORE starting reconnect'
  );
  assert.strictEqual(clearCalls.length, 1, 'Imported session file should be cleared after checkpoint');

  // 2) Защита от удаления .jsonl, если запись уже остановлена (isRecording === false)
  clearCalls = [];
  app.logger.isRecording = false;
  app._nativeBgPendingResume = true;
  await app._resumeFromNativeBackground();
  assert.strictEqual(clearCalls.length, 0, 'Must NOT delete bg .jsonl when tripId > 0 frames could not be imported');
  assert.ok(
    app.rawLogger.getTail(20).some(e => e.msg && e.msg.includes('NATIVE_BG_PRESERVED_FILE')),
    'Preserving unimported bg .jsonl must log NATIVE_BG_PRESERVED_FILE'
  );

  // 3) Отмена реконнекта (toggleConnection) должна собрать фоновые кадры ДО elm.disconnect() и stopLogging()
  const cancelOrder = [];
  const env2 = loadAppContext({ Capacitor: mock.Capacitor, setTimeout: () => 0, clearTimeout: () => {} });
  const app2 = vm.runInContext('new M73Application()', env2.ctx);
  app2.delay = async () => {};
  app2.shouldBeConnected = true;
  app2.isReconnecting = true;
  app2._nativeBgPendingResume = true;
  app2.logger.start();
  app2.logger.startWallTime = t0;
  app2.logger.currentTripId = t0;
  app2.logger.saveCheckpoint = async () => {
    cancelOrder.push(`checkpoint:${app2.logger.records.length}`);
    return { id: t0, pointCount: app2.logger.records.length, maxRpm: app2.peakRpm };
  };
  app2.elm.disconnect = async () => {
    cancelOrder.push(`disconnect:${app2.logger.records.length}`);
  };
  app2.stopLogging = async () => {
    cancelOrder.push(`stopLogging:${app2.logger.records.length}`);
    app2.logger.isRecording = false;
  };
  await app2.toggleConnection();
  assert.deepStrictEqual(
    cancelOrder,
    ['checkpoint:2', 'disconnect:2', 'stopLogging:2'],
    'Cancel reconnect must import background frames before disconnect and stopLogging'
  );

  // 4) В активном _pollLoop 4 последовательных NO DATA на tab-dashboard запускают _tryFastKlineReinit сразу на 4-м сбое (не на 10-м)
  const env3 = loadAppContext();
  const app3 = vm.runInContext('new M73Application()', env3.ctx);
  app3.delay = async () => {};
  app3.currentTab = 'tab-dashboard';
  app3.elm.isConnected = true;
  app3.m73.isInitialized = true;
  let noDataCalls = 0;
  let reinitCalledAt = 0;
  app3.m73.sendRawFrame = async () => {
    noDataCalls++;
    return 'NO DATA';
  };
  app3._tryFastKlineReinit = async () => {
    reinitCalledAt = noDataCalls;
    app3.isPolling = false;
    return { fastOk: false, fiResp: '', data: null, bleDead: false };
  };
  app3.isPolling = true;
  await app3._pollLoop();
  assert.strictEqual(reinitCalledAt, 4, `Foreground NO DATA must trigger AT FI on 4th failure, got ${reinitCalledAt}`);

  // 5) Статическая проверка Swift-правок (симметричный дренаж BG↔FG, адаптивный resync, верификация 21011 в BackgroundPoller)
  const transportSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BleTransportManager.swift'), 'utf8');
  const pollerSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BackgroundPoller.swift'), 'utf8');
  assert.ok(transportSwift.includes('private func startTransitionDrainLocked(timeoutMs: Int)'), 'BleTransportManager must have shared startTransitionDrainLocked');
  assert.ok(transportSwift.includes('if !active && wasActive'), 'setBackgroundSessionActive(false) must not cancel an already-started FG transition drain');
  assert.ok(transportSwift.includes('scheduleAdaptiveResyncLocked'), 'BleTransportManager must use adaptive resync timer');
  assert.ok(pollerSwift.includes('NATIVE_BG_REINIT_VERIFY_FAIL'), 'BackgroundPoller must verify 21011 frame before declaring KLINE_REINIT_OK');
  assert.ok(pollerSwift.includes('raw=\\(snippet)'), 'BackgroundPoller must log sanitized response snippet on NATIVE_BG_BAD_FRAME');
});

// 55. Zero-sacrifice оптимизации частоты и стабильности опроса (0-hop стрим, АЦП конвейер, гармонические Гц, CR-повтор, stable AT ST 19, Canvas cache)
test('Zero-sacrifice polling optimizations: 0-hop native stream, ADC prefetch reuse, harmonic Hz, CR repeat, stable suffix timing, and Swift binary RX', async () => {
  const baseHex = buildSample6101Hex();
  const adcBytes = new Array(22).fill(0);
  adcBytes[0] = 0x61; adcBytes[1] = 0x03; adcBytes[6] = 205;
  const adcHex = adcBytes.map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');

  // 1) Нативный 0-hop стрим: startPollingStream -> pollFrame -> запись в logger -> чистый stopPollingStream при stopPolling
  const streamEvents = [];
  let streamStopped = 0;
  let streamStartedCfg = null;
  const mock = makeMockCapacitor({});
  mock.Capacitor.Plugins.M73Ble.startPollingStream = async (cfg) => {
    streamStartedCfg = cfg;
    streamEvents.push('start');
    // Эмулируем приход 2 валидных кадров 6101 и остановку
    setTimeout(() => {
      const fns = mock.listeners.get('pollFrame') || [];
      for (const fn of fns) {
        fn({ target: '2101', response: baseHex, rttMs: 198, timestampMs: Date.now() });
        fn({ target: '2101', response: baseHex, rttMs: 202, timestampMs: Date.now() + 200 });
      }
      app.stopPolling();
    }, 5);
  };
  mock.Capacitor.Plugins.M73Ble.stopPollingStream = async () => {
    streamStopped++;
    streamEvents.push('stop');
  };

  const env = loadAppContext({ Capacitor: mock.Capacitor });
  const app = vm.runInContext('new M73Application()', env.ctx);
  app.elm.isConnected = true;
  app.m73.isInitialized = true;
  app.m73.singleFrameSuffixSupported = true;
  app.currentTab = 'tab-dashboard';
  app.logger.start();
  app.isPolling = true;
  await app._pollLoop();

  assert.ok(streamStartedCfg && streamStartedCfg.primaryCmd === '21011', 'Native stream must start with 21011 on dashboard');
  assert.strictEqual(app.logger.records.length, 2, 'Native 0-hop stream must record every pollFrame into TripLogger');
  assert.strictEqual(streamStopped, 1, 'stopPollingStream must be awaited cleanly when polling stops');
  assert.deepStrictEqual(streamEvents, ['start', 'stop'], 'Stream lifecycle must be start -> stop');

  // 2) Вкладка АЦП: prefetched 2103 не должен выбрасываться при переходе порога since2101 >= 2800
  const envAdc = loadAppContext({ setTimeout: () => 0, clearTimeout: () => {} });
  const appAdc = vm.runInContext('new M73Application()', envAdc.ctx);
  appAdc.delay = async () => {};
  appAdc.elm.isConnected = true;
  appAdc.m73.isInitialized = true;
  appAdc.m73.singleFrameSuffixSupported = true;
  appAdc.currentTab = 'tab-adc';
  const nowBase = Date.now();
  // Задаём _lastFrame2101At так, чтобы при первом префетче было <2600мс, а к следующему кадру >2800мс
  appAdc.m73._lastFrame2101At = nowBase - 2500;
  const sentTargets = [];
  const committedTargets = [];
  const origCommit = appAdc.m73.commitRawFrame.bind(appAdc.m73);
  appAdc.m73.commitRawFrame = async (target, raw, clean) => {
    committedTargets.push(target);
    if (committedTargets.length >= 3) appAdc.isPolling = false;
    return origCommit(target, raw, clean);
  };
  appAdc.m73.sendRawFrame = async (target) => {
    sentTargets.push(target);
    if (sentTargets.length === 2) {
      // Эмулируем переход времени через границу 2800 мс пока prefetched 2103 в полёте
      appAdc.m73._lastFrame2101At = Date.now() - 2900;
    }
    return target === '2103' ? adcHex : baseHex;
  };
  appAdc.isPolling = true;
  await appAdc._pollLoop();
  // Все отправленные кадры 2103/2101 должны быть потреблены без выброса prefetched 2103
  assert.strictEqual(committedTargets[0], '2103', 'First ADC frame must be 2103');
  assert.strictEqual(committedTargets[1], '2103', 'Second ADC frame must reuse prefetched 2103 without discarding');
  assert.strictEqual(committedTargets[2], '2101', 'Third ADC frame must be scheduled sync 2101');

  // 3) Гармоническое среднее частоты Гц (без завышения по неравенству Йенсена)
  const logger = new envAdc.ctx.TripLogger();
  logger.resetCadence();
  let t = 1000;
  logger._recordFrameTiming(t);
  for (const dt of [190, 260, 190, 260, 190, 260, 190, 260]) {
    t += dt;
    logger._recordFrameTiming(t);
  }
  assert.strictEqual(logger.currentHz, 4.4, `Harmonic Hz for [190,260]ms must be 4.4 Hz, got ${logger.currentHz}`);

  // 4) Стабильный тайминг AT AT 0 + AT ST 19 при подтверждённом суффиксе 1
  const m73Env = loadAppContext();
  const m73Ctx = m73Env.ctx;
  const busCmds = [];
  let fakeNow = 1000;
  m73Ctx.performance = { now: () => fakeNow };
  const fakeElm = {
    isConnected: true,
    log: () => {},
    send: async (cmd) => {
      busCmds.push(cmd);
      if (cmd === '21011') {
        fakeNow += 205;
        return baseHex;
      }
      return 'OK';
    }
  };
  const proto = new m73Ctx.ItelmaM73Protocol(fakeElm);
  proto.singleFrameSuffixSupported = true;
  proto._2101SuffixVerified = true;
  const stableOk = await proto._probeStableSuffixTiming(200);
  assert.strictEqual(stableOk, true, 'Stable suffix timing probe must succeed when RTT stays within +25ms');
  assert.strictEqual(proto._useStableSuffixTiming, true);
  busCmds.length = 0;
  proto._busConfigDirty = true;
  await proto.restoreBusConfig();
  assert.ok(busCmds.includes('AT AT 0') && busCmds.includes('AT ST 19'), 'restoreBusConfig must restore AT AT 0 + AT ST 19 when stable suffix timing is active');

  // 5) Elm327BLE fast-path при свободной очереди + <CR> повтор в M73
  const bleCtx = loadAppContext().ctx;
  const writtenPayloads = [];
  const elm = new bleCtx.Elm327BLE();
  elm.isConnected = true;
  elm.txCharacteristic = {
    properties: { writeWithoutResponse: true, write: true },
    writeValueWithoutResponse: (data) => {
      writtenPayloads.push(Array.from(data));
      setTimeout(() => {
        const enc = new TextEncoder().encode(baseHex + '\r>');
        elm._onDataReceived({ target: { value: enc } });
      }, 0);
      return Promise.resolve();
    }
  };
  const m73Cr = new bleCtx.ItelmaM73Protocol(elm);
  m73Cr.singleFrameSuffixSupported = true;
  m73Cr._2101SuffixVerified = true;
  const p1 = m73Cr.sendRawFrame('2101');
  // Fast-path: запись 21011\r должна уйти синхронно до первого await
  assert.strictEqual(writtenPayloads.length, 1, 'Elm327BLE idle fast-path must dispatch writeValueWithoutResponse synchronously');
  await p1;
  await m73Cr.sendRawFrame('2101');
  assert.deepStrictEqual(writtenPayloads[1], [0x0D], 'Second consecutive identical 21011 must probe 1-byte <CR> repeat');
  assert.strictEqual(m73Cr._crRepeatSupported, true, 'Valid 6101 response to <CR> must enable _crRepeatSupported');

  // 6) Статические проверки Swift бинарного RX, 0-hop стримера, stateSnapshotLock и zero-regex BackgroundPoller
  const transportSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BleTransportManager.swift'), 'utf8');
  const pluginSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'M73BlePlugin.swift'), 'utf8');
  const pollerSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BackgroundPoller.swift'), 'utf8');
  assert.ok(transportSwift.includes('struct PollingStreamConfig') && transportSwift.includes('func startPollingStream(') && transportSwift.includes('func stopPollingStream('), 'BleTransportManager must expose 0-hop native polling stream');
  assert.ok(transportSwift.includes('private var rxData = Data(') && transportSwift.includes('data.contains(0x3E)'), 'BleTransportManager must accumulate binary rxData and scan 0x3E');
  assert.ok(transportSwift.includes('monotonicNowMs()') && transportSwift.includes('stateSnapshotLock'), 'BleTransportManager must use monotonic timing and lock-protected snapshots');
  assert.ok(pluginSwift.includes('CAPPluginMethod(name: "startPollingStream"') && pluginSwift.includes('notifyListeners("pollFrame"'), 'M73BlePlugin must expose startPollingStream and pollFrame events');
  assert.ok(!pollerSwift.includes('extractCleanFrameHex(_ raw: String, expectedHeader: String, minHexLen: Int) -> String? {\n        let compact = raw\n            .replacingOccurrences'), 'BackgroundPoller extractCleanFrameHex must not compile regex per frame');
});

// 56. Android Capacitor: prepare-android.mjs, Android UI режим в app.js и полнота Kotlin-плагина M73Ble
test('Android Capacitor support: prepare-android.mjs, Android platform UI, and Kotlin M73Ble plugin integrity', async () => {
  // 1) Скрипт scripts/prepare-android.mjs end-to-end в temp dir
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm73-android-prep-'));
  try {
    const outWww = path.join(tmpDir, 'www');
    fs.mkdirSync(path.join(outWww, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(outWww, 'index.html'), '<!doctype html><html></html>', 'utf8');
    fs.writeFileSync(path.join(outWww, 'assets', 'index-test.js'), 'console.log("ok");', 'utf8');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-android.mjs'), '--out-dir', outWww], { stdio: 'pipe' });
    fs.writeFileSync(path.join(outWww, 'sw.js'), '// bad', 'utf8');
    assert.throws(
      () => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-android.mjs'), '--out-dir', outWww], { stdio: 'pipe' }),
      'prepare-android.mjs must reject www/ containing sw.js'
    );
    fs.rmSync(path.join(outWww, 'sw.js'), { force: true });

    const fakeAndroid = path.join(tmpDir, 'android');
    fs.mkdirSync(path.join(fakeAndroid, 'app', 'src', 'main', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(fakeAndroid, 'app', 'src', 'main', 'res', 'values'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeAndroid, 'app', 'src', 'main', 'assets', 'capacitor.plugins.json'),
      JSON.stringify([{ pkg: 'm73-ble-plugin', classpath: 'io.github.weissvv.carlab.ble.M73BlePlugin' }]),
      'utf8'
    );
    fs.writeFileSync(
      path.join(fakeAndroid, 'capacitor.settings.gradle'),
      "include ':m73-ble-plugin'\nproject(':m73-ble-plugin').projectDir = new File('../native/m73-ble-plugin/android')\n",
      'utf8'
    );
    fs.writeFileSync(
      path.join(fakeAndroid, 'build.gradle'),
      "buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:8.13.0'\n    }\n}\n",
      'utf8'
    );
    fs.writeFileSync(
      path.join(fakeAndroid, 'app', 'build.gradle'),
      'android {\n    defaultConfig {\n        versionCode 1\n        versionName "1.0"\n    }\n}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(fakeAndroid, 'app', 'src', 'main', 'res', 'values', 'strings.xml'),
      '<resources><string name="app_name">Old</string><string name="title_activity_main">Old</string></resources>',
      'utf8'
    );
    fs.writeFileSync(
      path.join(fakeAndroid, 'app', 'src', 'main', 'res', 'values', 'styles.xml'),
      '<resources><style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar"><item name="windowNoTitle">true</item></style></resources>',
      'utf8'
    );
    const anydpiDir = path.join(fakeAndroid, 'app', 'src', 'main', 'res', 'mipmap-anydpi-v26');
    fs.mkdirSync(anydpiDir, { recursive: true });
    const rawAdaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background>
        <inset android:drawable="@mipmap/ic_launcher_background" android:inset="16.7%" />
    </background>
    <foreground>
        <inset android:drawable="@mipmap/ic_launcher_foreground" android:inset="16.7%" />
    </foreground>
</adaptive-icon>`;
    fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), rawAdaptiveXml, 'utf8');
    fs.writeFileSync(path.join(anydpiDir, 'ic_launcher_round.xml'), rawAdaptiveXml, 'utf8');

    execFileSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'prepare-android.mjs'), '--post-sync', '--android-dir', fakeAndroid],
      { stdio: 'pipe' }
    );

    for (const xmlName of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      const patchedXml = fs.readFileSync(path.join(anydpiDir, xmlName), 'utf8');
      assert.ok(
        patchedXml.includes('<background android:drawable="@mipmap/ic_launcher_background" />'),
        `prepare-android.mjs --post-sync must remove 16.7% inset from <background> in ${xmlName}`
      );
      assert.ok(
        patchedXml.includes('<inset android:drawable="@mipmap/ic_launcher_foreground" android:inset="16.7%" />'),
        `prepare-android.mjs --post-sync must preserve <foreground> inset in ${xmlName}`
      );
    }

    const trapezeYaml = fs.readFileSync(path.join(ROOT, 'scripts', 'trapeze.yaml'), 'utf8');
    assert.ok(trapezeYaml.includes('kotlin-gradle-plugin'), 'trapeze.yaml must wire kotlin-gradle-plugin');
    assert.ok(trapezeYaml.includes('versionCode: $BUILD_NUMBER') && trapezeYaml.includes('versionName: $APP_VERSION'), 'trapeze.yaml must update versionCode and versionName');
    assert.ok(trapezeYaml.includes('<string name="app_name">CarLab</string>') && trapezeYaml.includes('<string name="title_activity_main">CarLab</string>'), 'trapeze.yaml must set strings.xml app_name and title_activity_main to CarLab');
    assert.ok(trapezeYaml.includes('android:windowBackground'), 'trapeze.yaml must preserve dark windowBackground in styles.xml');
    assert.ok(!trapezeYaml.includes('android:statusBarColor') && !trapezeYaml.includes('android:navigationBarColor'), 'trapeze.yaml must not inject deprecated statusBarColor/navigationBarColor on Capacitor 8');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) Android native UI в SessionController + LoggerCardWidget: скрытие iOS audio-toggle и корректная платформа
  const mockAndroid = makeMockCapacitor({});
  mockAndroid.Capacitor.getPlatform = () => 'android';
  mockAndroid.Capacitor.Plugins.M73Ble.getAppInfo = async () => ({
    platform: 'android',
    version: '57.6',
    build: '42',
    bundleId: 'io.github.weissvv.carlab',
    audioKeepAlive: true
  });
  const envAndroid = loadAppContext({ Capacitor: mockAndroid.Capacitor });
  const appAndroid = vm.runInContext('new M73Application()', envAndroid.ctx);
  assert.strictEqual(appAndroid.isNativeApp, true, 'Android Capacitor must set isNativeApp=true');
  assert.strictEqual(appAndroid.nativePlatform, 'android', 'Android Capacitor must detect nativePlatform=android');
  const loggerWidgetSrc = fs.readFileSync(path.join(ROOT, 'src', 'features', 'dashboard', 'LoggerCardWidget.tsx'), 'utf8');
  assert.ok(loggerWidgetSrc.includes("host.getNativePlatform() !== 'android'"), 'iOS-only audio row must stay hidden on Android in LoggerCardWidget');

  // 3) Статическая полнота Kotlin-плагина M73Ble, манифеста и CI workflow
  const androidBleDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'java', 'io', 'github', 'weissvv', 'carlab', 'ble');
  const pluginKt = fs.readFileSync(path.join(androidBleDir, 'M73BlePlugin.kt'), 'utf8');
  const transportKt = fs.readFileSync(path.join(androidBleDir, 'BleTransportManager.kt'), 'utf8');
  const pollerKt = fs.readFileSync(path.join(androidBleDir, 'BackgroundPoller.kt'), 'utf8');
  const serviceKt = fs.readFileSync(path.join(androidBleDir, 'M73ForegroundService.kt'), 'utf8');
  const manifestXml = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  const androidCi = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');

  const requiredMethods = [
    'startScan', 'stopScan', 'connect', 'disconnect', 'send',
    'startPollingStream', 'stopPollingStream', 'isConnected',
    'setKeepScreenOn', 'setAudioKeepAlive', 'configureBackgroundPolling',
    'startBackgroundPolling', 'stopBackgroundPolling',
    'getPendingBackgroundLog', 'clearPendingBackgroundLog',
    'beginFileExport', 'appendFileChunk', 'finishFileExport', 'abortFileExport',
    'saveAndShareFile', 'getAppInfo'
  ];
  for (const m of requiredMethods) {
    assert.ok(pluginKt.includes(`fun ${m}(call: PluginCall)`), `M73BlePlugin.kt must implement @PluginMethod ${m}`);
  }
  assert.ok(pluginKt.includes('@CapacitorPlugin(') && pluginKt.includes('name = "M73Ble"'), 'M73BlePlugin.kt must declare @CapacitorPlugin(name = "M73Ble")');
  assert.ok(!pluginKt.includes('call.getDouble("tripId")') && pluginKt.includes('getLongCompat(call, "tripId"'), 'M73BlePlugin.kt must read 64-bit tripId via Long-safe helper instead of PluginCall.getDouble');
  assert.ok(pluginKt.includes('OnBackPressedCallback') && pluginKt.includes('moveTaskToBack(true)'), 'M73BlePlugin.kt must minimize task on Back press when BLE is active');
  assert.ok(pluginKt.includes('configureEdgeToEdgeWindow()') && pluginKt.includes('WindowCompat.setDecorFitsSystemWindows(win, false)'), 'M73BlePlugin.kt must enable edge-to-edge on Android <= 14 to avoid double status bar inset');
  assert.ok(pluginKt.includes('M73ForegroundService.start(appCtx, tripId > 0L, kind)'), 'M73BlePlugin.kt must proactively start M73ForegroundService in foreground with transport kind when armed');
  assert.ok(transportKt.includes('BluetoothDevice.TRANSPORT_LE') && transportKt.includes('CONNECTION_PRIORITY_HIGH'), 'BleTransportManager.kt must use TRANSPORT_LE and CONNECTION_PRIORITY_HIGH');
  assert.ok(transportKt.includes('0x3E.toByte()') && transportKt.includes('fun startPollingStream('), 'BleTransportManager.kt must implement binary 0x3E RX and 0-hop polling stream');
  assert.ok(pollerKt.includes('NATIVE_BG_REINIT_VERIFY_FAIL') && pollerKt.includes('M73ForegroundService.start(') && pollerKt.includes('tripId=${cfg.tripId}'), 'BackgroundPoller.kt must verify K-Line reinit, run M73ForegroundService, and log tripId/FGS diagnostics');
  assert.ok(serviceKt.includes('FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE') && serviceKt.includes('PARTIAL_WAKE_LOCK') && serviceKt.includes('fun statusSummary()'), 'M73ForegroundService.kt must use connectedDevice FGS type, partial WakeLock, and statusSummary diagnostics');
  const shareKt = fs.readFileSync(path.join(androidBleDir, 'FileShareHelper.kt'), 'utf8');
  assert.ok(shareKt.includes('MediaStore.Downloads.EXTERNAL_CONTENT_URI') && shareKt.includes('savedToDownloads'), 'FileShareHelper.kt must save public copy to Downloads/CarLab via MediaStore.Downloads');
  const capCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  assert.strictEqual(capCfg.android && capCfg.android.adjustMarginsForEdgeToEdge, undefined, 'capacitor.config.json must not use removed adjustMarginsForEdgeToEdge on Capacitor 8');
  assert.strictEqual(capCfg.plugins && capCfg.plugins.SystemBars && capCfg.plugins.SystemBars.insetsHandling, 'css', 'capacitor.config.json must configure SystemBars insetsHandling');
  assert.strictEqual(capCfg.plugins && capCfg.plugins.SystemBars && capCfg.plugins.SystemBars.style, 'DARK', 'capacitor.config.json must configure SystemBars style=DARK');
  const stylesCss = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  assert.ok(!stylesCss.includes('html.native-android-app .app-scroll-view') && !stylesCss.includes('adjustMarginsForEdgeToEdge'), 'styles.css must not zero out safe-area-inset-* on native Android under Capacitor 8 SystemBars');
  assert.ok(/#app\s*\{[^}]*height:\s*100%/.test(stylesCss), 'styles.css must give #app height: 100% so .app-scroll-view can scroll inside body overflow:hidden');
  assert.ok(/\.app-scroll-view\s*\{[^}]*min-height:\s*0/.test(stylesCss), 'styles.css must set min-height: 0 on .app-scroll-view flex scroll container');
  assert.ok(!stylesCss.includes('.app-version-badge:not(.has-update)'), 'styles.css must keep .app-version-badge visible on compact mobile screens for manual PWA refresh');
  assert.ok(stylesCss.includes('.brand-version-trigger') && stylesCss.includes('flex-direction: column'), 'styles.css must stack version under CarLab on compact mobile screens to keep single-row navbar without clipping ECU badge');
  const iconOnlyBuf = fs.readFileSync(path.join(ROOT, 'native', 'assets', 'icon-only.png'));
  const iconFgBuf = fs.readFileSync(path.join(ROOT, 'native', 'assets', 'icon-foreground.png'));
  assert.ok(iconOnlyBuf.equals(iconFgBuf), 'native/assets/icon-foreground.png must match full-size native/assets/icon-only.png so Android adaptive icon preserves Liquid Glass design at full 72dp scale');
  assert.ok(manifestXml.includes('neverForLocation') && manifestXml.includes('foregroundServiceType="connectedDevice"') && manifestXml.includes('M73FileProvider'), 'AndroidManifest.xml must declare neverForLocation, connectedDevice FGS, and isolated M73FileProvider');
  assert.ok(androidCi.includes('prepare-android.mjs') && androidCi.includes('apksigner') && androidCi.includes('verify --verbose') && androidCi.includes('GITHUB_REPOSITORY'), 'release.yml must run prepare-android.mjs, verify signed APK, and reference GITHUB_REPOSITORY');
});

test('NativeElm327BLE resets isConnected synchronously on _connectById and ignores stale disconnected during connect', async () => {
  const listeners = {};
  let resolveConnect;
  const mockPlugin = {
    addListener(name, fn) {
      listeners[name] = fn;
      return Promise.resolve({ remove() { delete listeners[name]; } });
    },
    connect() {
      return new Promise((r) => { resolveConnect = r; });
    },
    async disconnect() {}
  };
  const env = loadAppContext({
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: { M73Ble: mockPlugin }
    }
  });
  const ble = new env.ctx.NativeElm327BLE();
  ble.isConnected = true;
  ble.device = { id: 'DEV-1', name: 'OBD', gatt: { connected: true } };

  const p = ble._connectById('DEV-1', 'OBD', 5000);
  assert.strictEqual(ble.isConnected, false, '_connectById must reset isConnected=false immediately');
  assert.strictEqual(ble.device.gatt.connected, false, '_connectById must reset gatt.connected=false immediately');
  // Запоздавшее disconnected от прошлой сессии не должно срывать текущий connect()
  listeners.disconnected({ explicit: false });
  resolveConnect({ id: 'DEV-1', name: 'OBD' });
  await p;
  assert.strictEqual(ble.isConnected, true, '_connectById must finish connected despite stale disconnected');
});

test('VitePWA Workbox config excludes privacy.html and source.json from SPA navigateFallback', async () => {
  const viteConfigMod = await import(pathToFileURL(path.join(ROOT, 'vite.config.js')).href);
  const pwaCfg = viteConfigMod.default({ mode: 'production', command: 'build' });
  const pwaPlugin = pwaCfg.plugins.flat().find((p) => p && p.name === 'vite-plugin-pwa');
  assert.ok(pwaPlugin, 'PWA build must enable vite-plugin-pwa');

  const viteCfgSrc = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
  assert.ok(viteCfgSrc.includes("globIgnores: ['**/privacy.html']"), 'Workbox must exclude privacy.html from precache');
  assert.ok(viteCfgSrc.includes("navigateFallback: 'index.html'"), 'Workbox must configure SPA navigateFallback to index.html');
  assert.ok(
    /(?:^|\/)privacy\.html(?:$|\?)/i.test('/CarLab/privacy.html') &&
    !/(?:^|\/)privacy\.html(?:$|\?)/i.test('/CarLab/') &&
    /(?:^|\/)source\.json(?:$|\?)/i.test('/CarLab/source.json'),
    'Workbox navigateFallbackDenylist patterns must match privacy.html and source.json but not app root'
  );

  const prevCap = process.env.CAPACITOR_BUILD;
  process.env.CAPACITOR_BUILD = '1';
  try {
    const capCfg = viteConfigMod.default({ mode: 'production', command: 'build' });
    const capPwaPlugin = capCfg.plugins.flat().find((p) => p && p.name === 'vite-plugin-pwa');
    assert.strictEqual(capPwaPlugin, undefined, 'CAPACITOR_BUILD=1 must disable vite-plugin-pwa');
  } finally {
    if (prevCap === undefined) delete process.env.CAPACITOR_BUILD;
    else process.env.CAPACITOR_BUILD = prevCap;
  }
});

test('Audit hardening integrity: native Swift/Kotlin concurrency, path safety, FGS, ProGuard, Manifest, and CI release race', async () => {
  const trapezeYaml = fs.readFileSync(path.join(ROOT, 'scripts', 'trapeze.yaml'), 'utf8');
  assert.ok(trapezeYaml.includes("android:allowBackup: 'false'"), 'trapeze.yaml must disable allowBackup');
  assert.ok(trapezeYaml.includes('density|fontScale|layoutDirection'), 'trapeze.yaml must preserve Activity on density/fontScale/layoutDirection');

  const pluginSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'M73BlePlugin.swift'), 'utf8');
  const transportSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BleTransportManager.swift'), 'utf8');
  const storeSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BackgroundLogStore.swift'), 'utf8');
  const audioSwift = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'SilentAudioKeeper.swift'), 'utf8');
  assert.ok(!pluginSwift.includes('lazy var bgPoller'), 'M73BlePlugin.swift must not use non-thread-safe lazy var bgPoller');
  assert.ok(pluginSwift.includes('self.audioKeeper.stop()') && pluginSwift.includes('stopWithoutCollect()'), 'M73BlePlugin.swift must stop audioKeeper on disconnect and use stopWithoutCollect');
  assert.ok(transportSwift.includes('private var portReady = false') && transportSwift.includes('central.state == .resetting') && transportSwift.includes('private let callbackQueue'), 'BleTransportManager.swift must gate isConnected with portReady, handle .resetting, and use serial callbackQueue');
  assert.ok(storeSwift.includes('isSafeSessionFileName') && storeSwift.includes('applicationSupportDirectory') && storeSwift.includes('maxFramesPerSession'), 'BackgroundLogStore.swift must validate filenames, cap session size, and store in Application Support');
  assert.ok(audioSwift.includes('mediaServicesWereResetNotification'), 'SilentAudioKeeper.swift must handle mediaServicesWereResetNotification');

  const androidBleDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'java', 'io', 'github', 'weissvv', 'carlab', 'ble');
  const transportKt = fs.readFileSync(path.join(androidBleDir, 'BleTransportManager.kt'), 'utf8');
  const serviceKt = fs.readFileSync(path.join(androidBleDir, 'M73ForegroundService.kt'), 'utf8');
  const storeKt = fs.readFileSync(path.join(androidBleDir, 'BackgroundLogStore.kt'), 'utf8');
  const shareKt = fs.readFileSync(path.join(androidBleDir, 'FileShareHelper.kt'), 'utf8');
  const pollerKt = fs.readFileSync(path.join(androidBleDir, 'BackgroundPoller.kt'), 'utf8');
  assert.ok(transportKt.includes('private var portReady = false') && transportKt.includes('private var portBoundForDiscovery = false') && transportKt.includes('newSingleThreadExecutor'), 'BleTransportManager.kt must wait for CCCD before portReady, guard onServicesDiscovered, and use serial callbackExecutor');
  assert.ok(serviceKt.includes('stopSelf(startId)') && serviceKt.includes('hasConnectedDevicePermission'), 'M73ForegroundService.kt must check BLUETOOTH_CONNECT and stop via stopSelf(startId)');
  assert.ok(storeKt.includes('SAFE_SESSION_NAME_REGEX') && storeKt.includes('bufferedReader(StandardCharsets.UTF_8).useLines'), 'BackgroundLogStore.kt must validate filenames and stream-read JSONL');
  assert.ok(shareKt.includes('ClipData.newRawUri') && shareKt.includes('sanitizeFileName'), 'FileShareHelper.kt must sanitize filename and attach ClipData URI permission');
  assert.ok(pollerKt.includes('SystemClock.elapsedRealtime()'), 'BackgroundPoller.kt backoff must use monotonic elapsedRealtime');
  assert.ok(fs.existsSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'consumer-rules.pro')), 'Android plugin must ship consumer-rules.pro for R8');

  const releaseCi = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.ok(
    releaseCi.includes('needs: [prepare, build-android, build-ios]') &&
    releaseCi.includes('gh release create "$TAG_NAME"') &&
    releaseCi.includes('gh release upload "$TAG_NAME" "$APK_NAME" "$IPA_NAME" --clobber') &&
    releaseCi.includes('--target "$TARGET_SHA"') &&
    !releaseCi.includes('sleep 2'),
    'release.yml must publish both artifacts in a single publish-release job without sleep 2 race workaround and pass --target for workflow_dispatch'
  );
  assert.ok(
    releaseCi.includes('refusing to publish -debug.apk') && releaseCi.includes('Refusing to publish debug APK'),
    'release.yml must forbid publishing -debug.apk to GitHub Release'
  );
  assert.ok(
    releaseCi.includes('NSLocalNetworkUsageDescription') &&
    releaseCi.includes('npm run build:native') &&
    releaseCi.includes('node scripts/prepare-ios.mjs') &&
    releaseCi.includes('npx trapeze run scripts/trapeze.yaml -y --ios') &&
    releaseCi.includes('npx trapeze run scripts/trapeze.yaml -y --android') &&
    releaseCi.includes('npx cap add ios') &&
    !releaseCi.includes('--packagemanager SPM') &&
    !releaseCi.includes('sw.js APP_VERSION') &&
    !releaseCi.includes('src/app.js?v='),
    'release.yml must build native bundle via Vite, verify version via package.json without sw.js/?v=, run standard Capacitor 8 SPM ios add, run Trapeze, and verify NSLocalNetworkUsageDescription'
  );
  assert.ok(
    releaseCi.includes('assets/public/assets/.*\\.js$') &&
    releaseCi.includes('Payload/App\\.app/public/assets/.*\\.js$') &&
    releaseCi.includes('Payload/App.app/capacitor.config.json | grep -q "M73BlePlugin"') &&
    releaseCi.includes('assets/capacitor.plugins.json | grep -q "M73BlePlugin"'),
    'release.yml must verify built Vite bundle and M73BlePlugin inside both .apk and .ipa'
  );
  const sourceJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'source.json'), 'utf8'));
  assert.ok(sourceJson.apps[0].appPermissions.privacy.NSLocalNetworkUsageDescription, 'source.json must declare NSLocalNetworkUsageDescription');
  const privacyHtml = fs.readFileSync(path.join(ROOT, 'public', 'privacy.html'), 'utf8');
  assert.ok(
    privacyHtml.includes('INTERNET') && privacyHtml.includes('ACCESS_NETWORK_STATE') &&
    privacyHtml.includes('CHANGE_NETWORK_STATE') && privacyHtml.includes('NSLocalNetworkUsageDescription'),
    'privacy.html must disclose Wi-Fi TCP and local network permissions'
  );
  const lockPath = path.join(ROOT, 'package-lock.json');
  assert.ok(fs.existsSync(lockPath), 'package-lock.json must exist for reproducible npm ci');
  const lockText = fs.readFileSync(lockPath, 'utf8');
  assert.ok(lockText.includes('"resolved":') && lockText.includes('"integrity":'), 'package-lock.json must contain resolved URLs and integrity hashes');
});

// 75. Блок C: Нативный единый контракт транспортов (BLE / BT Classic SPP / Wi-Fi TCP) в JS, Android Kotlin и iOS Swift
test('Block C: Unified native transport contract supports BLE, Android BT Classic SPP (1101), and iOS/Android Wi-Fi TCP', async () => {
  const calls = [];
  const mockPlugin = {
    addListener() { return Promise.resolve({ remove() {} }); },
    async listBondedSppDevices() {
      calls.push(['listBondedSppDevices']);
      return { supported: true, devices: [{ id: 'AA:BB:CC:11:22:33', name: 'OBDII Classic', transport: 'spp' }] };
    },
    async connectSpp(opts) {
      calls.push(['connectSpp', opts]);
      return { id: opts.address, name: 'OBDII Classic', transport: 'spp' };
    },
    async connectWifi(opts) {
      calls.push(['connectWifi', opts]);
      return { id: `wifi:${opts.host}:${opts.port}`, name: `Wi-Fi ELM327 (${opts.host}:${opts.port})`, host: opts.host, port: opts.port, transport: 'wifi' };
    },
    async send(opts) {
      calls.push(['send', opts.cmd]);
      return { response: 'ELM327 v1.5', rttMs: 12, zeroRxTimeouts: 0 };
    },
    async disconnect() { calls.push(['disconnect']); },
    async startPollingStream() {},
    async stopPollingStream() {}
  };

  const env = loadAppContext({
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: { M73Ble: mockPlugin }
    }
  });

  const supported = env.ctx.M73Native.getSupportedTransports();
  assert.strictEqual(supported.ble, true);
  assert.strictEqual(supported.spp, true);
  assert.strictEqual(supported.wifi, true);

  const bonded = await env.ctx.M73Native.listBondedSppDevices();
  assert.strictEqual(bonded.devices.length, 1);

  const transport = new env.ctx.NativeElm327BLE();
  // 1) Подключение по Bluetooth Classic SPP
  await transport._connectTarget({ transport: 'spp', id: 'AA:BB:CC:11:22:33', name: 'OBDII Classic' }, 8000);
  assert.strictEqual(transport.isConnected, true);
  assert.strictEqual(transport.transportType, 'spp');
  assert.strictEqual(transport.supportsPollingStream(), false, 'BLE 0-hop stream must be disabled on SPP transport');
  const r1 = await transport.send('AT I', 800);
  assert.strictEqual(r1, 'ELM327 v1.5');
  assert.strictEqual(env.ctx.M73Native.getLastSavedDevice().transport, 'spp');

  // 2) Подключение и silentReconnect по Wi-Fi TCP
  await transport._connectTarget({ transport: 'wifi', host: '192.168.0.10', port: 35000 }, 6000);
  assert.strictEqual(transport.isConnected, true);
  assert.strictEqual(transport.transportType, 'wifi');
  assert.strictEqual(transport.supportsPollingStream(), false, 'BLE 0-hop stream must be disabled on Wi-Fi transport');
  await transport.silentReconnect();
  assert.ok(calls.filter(c => c[0] === 'connectWifi').length === 2, 'silentReconnect must reconnect via connectWifi for saved Wi-Fi target');

  // 3) Статическая целостность нативных Android Kotlin и iOS Swift модулей SPP + Wi-Fi TCP
  const androidBleDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'java', 'io', 'github', 'weissvv', 'carlab', 'ble');
  const sppKt = fs.readFileSync(path.join(androidBleDir, 'BluetoothSppTransportManager.kt'), 'utf8');
  const wifiKt = fs.readFileSync(path.join(androidBleDir, 'WifiTcpTransportManager.kt'), 'utf8');
  const pluginKt = fs.readFileSync(path.join(androidBleDir, 'M73BlePlugin.kt'), 'utf8');
  const manifestXml = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'AndroidManifest.xml'), 'utf8');

  assert.ok(sppKt.includes('00001101-0000-1000-8000-00805F9B34FB') && sppKt.includes('createRfcommSocketToServiceRecord') && sppKt.includes('createInsecureRfcommSocketToServiceRecord'), 'BluetoothSppTransportManager.kt must use SPP UUID 1101 with secure+insecure RFCOMM fallback');
  assert.ok(wifiKt.includes('InetSocketAddress') && wifiKt.includes('tcpNoDelay = true'), 'WifiTcpTransportManager.kt must open TCP socket with tcpNoDelay');
  assert.ok(pluginKt.includes('fun listBondedSppDevices(') && pluginKt.includes('fun connectSpp(') && pluginKt.includes('fun connectWifi('), 'M73BlePlugin.kt must expose SPP and Wi-Fi @PluginMethods');
  assert.ok(manifestXml.includes('android.permission.INTERNET'), 'Android plugin manifest must declare INTERNET permission for Wi-Fi ELM327');

  const iosDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin');
  const wifiSwift = fs.readFileSync(path.join(iosDir, 'WifiTcpTransportManager.swift'), 'utf8');
  const pluginSwift = fs.readFileSync(path.join(iosDir, 'M73BlePlugin.swift'), 'utf8');
  const podspec = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'M73BlePlugin.podspec'), 'utf8');
  const trapezeYaml = fs.readFileSync(path.join(ROOT, 'scripts', 'trapeze.yaml'), 'utf8');

  assert.ok(wifiSwift.includes('import Network') && wifiSwift.includes('NWConnection') && wifiSwift.includes('noDelay = true'), 'WifiTcpTransportManager.swift must use Apple Network.framework NWConnection with TCP noDelay');
  assert.ok(pluginSwift.includes('connectWifi') && pluginSwift.includes('listBondedSppDevices') && pluginSwift.includes('connectSpp'), 'M73BlePlugin.swift must bridge Wi-Fi TCP and SPP contract methods');
  assert.ok(podspec.includes("'Network'"), 'M73BlePlugin.podspec must link Network framework');
  assert.ok(trapezeYaml.includes('NSLocalNetworkUsageDescription'), 'trapeze.yaml must inject NSLocalNetworkUsageDescription for Wi-Fi ELM327');
});

test('PWA virtual:pwa-register integration updates badge on prompt, calls updateSW(true) on click, and stays disabled in Capacitor', async () => {
  // 1) Веб/PWA режим
  let regOpts = null;
  const updateCalls = [];
  let swUpdateChecks = 0;

  const env = loadAppContext({
    navigator: {
      bluetooth: {},
      userAgent: 'NodeTest',
      serviceWorker: {
        controller: {},
        async getRegistration() {
          return {
            waiting: null,
            installing: null,
            async update() { swUpdateChecks++; }
          };
        }
      }
    }
  });

  const app = vm.runInContext('new M73Application()', env.ctx);
  const connFeat = env.win.CarLabFeatures.connection;
  const modals = env.win.CarLabState.modals;

  app.initPwaUpdater((opts) => {
    regOpts = opts;
    return async (reloadPage) => { updateCalls.push(reloadPage); };
  });

  assert.ok(regOpts && regOpts.immediate === true, 'initPwaUpdater must register SW via virtual:pwa-register with immediate: true');
  regOpts.onNeedRefresh();
  assert.strictEqual(connFeat.pwaUpdateReady.value, true, 'onNeedRefresh must set pwaUpdateReady signal');

  // При подключённом ЭБУ клик не должен перезагружать страницу (показывает alert)
  app.elm.isConnected = true;
  const pConnectedClick = connFeat.handleVersionBadgeClick(app.hosts.connection);
  for (let i = 0; i < 20 && !modals.activeDialog.value; i++) await Promise.resolve();
  modals.resolveDialog(true);
  await pConnectedClick;
  assert.strictEqual(updateCalls.length, 0, 'Badge click must NOT call updateSW while ECU is connected');
  assert.ok(swUpdateChecks >= 1, 'Badge click must trigger registration.update() check');

  // После отключения ЭБУ клик подтверждает и вызывает updateSW(true)
  app.elm.isConnected = false;
  const pIdleClick = connFeat.handleVersionBadgeClick(app.hosts.connection);
  for (let i = 0; i < 20 && !modals.activeDialog.value; i++) await Promise.resolve();
  modals.resolveDialog(true);
  await pIdleClick;
  assert.deepStrictEqual(updateCalls, [true], 'Badge click must invoke updateSW(true) when idle and confirmed');

  // 1b) Когда обновление не обнаружено автоматически, в idle доступен принудительный сброс кэша PWA:
  // в оффлайне кэш сохраняется, а в онлайне очищаются caches + unregister() + reload()
  let reloaded = 0;
  let unregistered = 0;
  const deletedCaches = [];
  const prevCaches = globalThis.caches;
  const prevFetch = globalThis.fetch;
  try {
    globalThis.caches = {
      async keys() { return ['carlab-cache-v60.2', 'workbox-precache-v2']; },
      async delete(k) { deletedCaches.push(k); return true; }
    };
    const forceEnv = loadAppContext({
      navigator: {
        bluetooth: {},
        userAgent: 'NodeTest',
        onLine: false,
        serviceWorker: {
          controller: {},
          async getRegistration() {
            return {
              waiting: null,
              installing: null,
              async update() {},
              async unregister() {
                unregistered++;
                return true;
              }
            };
          }
        }
      },
      location: { reload() { reloaded++; } }
    });
    const forceApp = vm.runInContext('new M73Application()', forceEnv.ctx);
    const forceConn = forceEnv.win.CarLabFeatures.connection;
    const forceModals = forceEnv.win.CarLabState.modals;
    forceConn.resetPwaUpdaterState();

    const pOfflineForce = forceConn.handleVersionBadgeClick(forceApp.hosts.connection);
    for (let i = 0; i < 20 && !forceModals.activeDialog.value; i++) await Promise.resolve();
    assert.strictEqual(forceModals.activeDialog.value.mode, 'confirm', 'Idle badge click without pending update must offer manual cache refresh confirm');
    forceModals.resolveDialog(true);
    for (let i = 0; i < 20 && !forceModals.activeDialog.value; i++) await Promise.resolve();
    assert.strictEqual(forceModals.activeDialog.value.title, 'Нет сети', 'Offline force refresh must keep offline cache and warn user');
    forceModals.resolveDialog(true);
    await pOfflineForce;
    assert.strictEqual(deletedCaches.length, 0, 'Offline force refresh must not delete caches');
    assert.strictEqual(reloaded, 0, 'Offline force refresh must not reload');

    forceEnv.win.navigator.onLine = true;
    globalThis.fetch = async () => ({ ok: true });
    const pOnlineForce = forceConn.handleVersionBadgeClick(forceApp.hosts.connection);
    for (let i = 0; i < 20 && !forceModals.activeDialog.value; i++) await Promise.resolve();
    forceModals.resolveDialog(true);
    await pOnlineForce;
    assert.deepStrictEqual(deletedCaches, ['carlab-cache-v60.2', 'workbox-precache-v2'], 'Online force refresh must clear all caches');
    assert.strictEqual(unregistered, 1, 'Online force refresh must unregister SW before reload');
    assert.strictEqual(reloaded, 1, 'Online force refresh must reload the page');
  } finally {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
    globalThis.fetch = prevFetch;
  }

  // 2) Нативный Capacitor-режим: registerSW никогда не вызывается
  const mockNative = makeMockCapacitor({});
  const nativeEnv = loadAppContext({
    Capacitor: mockNative.Capacitor,
    navigator: { bluetooth: {}, userAgent: 'NodeTest', serviceWorker: {} }
  });
  const nativeApp = vm.runInContext('new M73Application()', nativeEnv.ctx);
  let nativeRegisterCalled = false;
  nativeApp.initPwaUpdater(() => {
    nativeRegisterCalled = true;
    return async () => {};
  });
  assert.strictEqual(nativeRegisterCalled, false, 'initPwaUpdater must NEVER call registerSW inside Capacitor native runtime');
});

test('M73Native.saveAndShareBlob handles multi-chunk 512KB export, empty file, mid-write error abort, Share Sheet cancel, and native plugin completeness', async () => {
  // 1) Многочанковая нарезка по 512 КБ (> 1 МБ -> 3 последовательных чанка)
  const mockMulti = makeMockCapacitor();
  const envMulti = loadAppContext({ Capacitor: mockMulti.Capacitor });
  const bigBytes = new Uint8Array(512 * 1024 * 2 + 12345);
  for (let i = 0; i < bigBytes.length; i++) bigBytes[i] = i % 251;
  const bigBlob = new envMulti.win.Blob([bigBytes], { type: 'text/csv' });

  const multiRes = await envMulti.ctx.M73Native.saveAndShareBlob('large_trip.csv', bigBlob, 'text/csv');
  assert.strictEqual(multiRes.path, '/tmp/large_trip.csv');
  const chunkCalls = mockMulti.calls.filter(([fn]) => fn === 'appendFileChunk');
  assert.strictEqual(chunkCalls.length, 3, '1.01 MB blob must be split into 3 chunks of <= 512 KB');
  const reassembled = Buffer.concat(chunkCalls.map(([, arg]) => Buffer.from(arg.base64Chunk, 'base64')));
  assert.strictEqual(reassembled.length, bigBytes.length, 'Reassembled byte length must match original blob');
  assert.ok(Buffer.from(bigBytes).equals(reassembled), 'Reassembled bytes must match original blob byte-for-byte');
  assert.strictEqual(mockMulti.calls.filter(([fn]) => fn === 'abortFileExport').length, 0, 'abortFileExport must not be called on success');

  // 2) Пустой файл (0 байт): beginFileExport -> 0 appendFileChunk -> finishFileExport
  const mockEmpty = makeMockCapacitor();
  const envEmpty = loadAppContext({ Capacitor: mockEmpty.Capacitor });
  const emptyBlob = new envEmpty.win.Blob([], { type: 'text/plain' });
  const emptyRes = await envEmpty.ctx.M73Native.saveAndShareBlob('empty.txt', emptyBlob, 'text/plain');
  assert.strictEqual(emptyRes.path, '/tmp/empty.txt');
  assert.deepStrictEqual(
    mockEmpty.calls.map(([fn]) => fn),
    ['beginFileExport', 'finishFileExport'],
    'Empty blob must call beginFileExport and finishFileExport without appendFileChunk'
  );

  // 3) Ошибка в середине записи (на 2-м чанке) -> гарантированный abortFileExport и проброс ошибки
  let appendAttempt = 0;
  const mockFail = makeMockCapacitor({
    onAppendFileChunk() {
      appendAttempt += 1;
      if (appendAttempt === 2) {
        throw new Error('ENOSPC: нет места на диске');
      }
    }
  });
  const envFail = loadAppContext({ Capacitor: mockFail.Capacitor });
  const failBlob = new envFail.win.Blob([new Uint8Array(512 * 1024 + 100)], { type: 'text/csv' });
  let caughtErr = null;
  try {
    await envFail.ctx.M73Native.saveAndShareBlob('fail_trip.csv', failBlob, 'text/csv');
  } catch (err) {
    caughtErr = err;
  }
  assert.ok(caughtErr && /ENOSPC/.test(caughtErr.message), 'Mid-write error must propagate to caller');
  const abortCalls = mockFail.calls.filter(([fn]) => fn === 'abortFileExport');
  assert.strictEqual(abortCalls.length, 1, 'Mid-write error must invoke abortFileExport once');
  assert.strictEqual(abortCalls[0][1].handle, 'export-1', 'abortFileExport must receive active handle');
  assert.strictEqual(mockFail.calls.filter(([fn]) => fn === 'finishFileExport').length, 0, 'finishFileExport must NOT be called after append error');

  // 4) Отмена Share Sheet:
  // 4a) Штатная отмена пользователем (iOS completionWithItemsHandler / Android chooser) резолвит finishFileExport с path без abort
  const mockCancelOk = makeMockCapacitor({
    onFinishFileExport(arg) {
      return { path: `/tmp/cancelled_${arg.handle}.csv`, savedToDownloads: true, publicPath: 'Загрузки/CarLab/trip.csv' };
    }
  });
  const envCancelOk = loadAppContext({ Capacitor: mockCancelOk.Capacitor });
  const cancelRes = await envCancelOk.ctx.M73Native.saveAndShareBlob('trip.csv', new envCancelOk.win.Blob(['a;b'], { type: 'text/csv' }), 'text/csv');
  assert.strictEqual(cancelRes.savedToDownloads, true);
  assert.strictEqual(mockCancelOk.calls.filter(([fn]) => fn === 'abortFileExport').length, 0);

  // 4b) Если finishFileExport всё же отклонился — вызывается abortFileExport
  const mockFinishReject = makeMockCapacitor({
    onFinishFileExport() {
      throw new Error('Share sheet failed');
    }
  });
  const envFinishReject = loadAppContext({ Capacitor: mockFinishReject.Capacitor });
  let finishErr = null;
  try {
    await envFinishReject.ctx.M73Native.saveAndShareBlob('trip.csv', new envFinishReject.win.Blob(['a;b'], { type: 'text/csv' }), 'text/csv');
  } catch (err) {
    finishErr = err;
  }
  assert.ok(finishErr && /Share sheet failed/.test(finishErr.message));
  assert.strictEqual(mockFinishReject.calls.filter(([fn]) => fn === 'abortFileExport').length, 1, 'finishFileExport rejection must invoke abortFileExport');

  // 5) Обратная совместимость: saveAndShareFile работает напрямую, а старый плагин без beginFileExport использует fallback
  const legacyCalls = [];
  const legacyEnv = loadAppContext({
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        M73Ble: {
          async saveAndShareFile(arg) {
            legacyCalls.push(arg);
            return { path: `/tmp/${arg.fileName}` };
          }
        }
      }
    }
  });
  await legacyEnv.ctx.M73Native.saveAndShareBlob('legacy.txt', new legacyEnv.win.Blob(['HELLO'], { type: 'text/plain' }), 'text/plain');
  assert.strictEqual(legacyCalls.length, 1, 'Legacy plugin without chunked methods must fall back to saveAndShareFile');
  assert.strictEqual(Buffer.from(legacyCalls[0].base64Data, 'base64').toString('utf8'), 'HELLO');

  // 6) Статическая полнота Kotlin и Swift плагинов (чанковые методы + path traversal + saveAndShareFile)
  const androidBleDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'java', 'io', 'github', 'weissvv', 'carlab', 'ble');
  const iosBleDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin');
  const shareKt = fs.readFileSync(path.join(androidBleDir, 'FileShareHelper.kt'), 'utf8');
  const pluginSwift = fs.readFileSync(path.join(iosBleDir, 'M73BlePlugin.swift'), 'utf8');
  const shareSwift = fs.readFileSync(path.join(iosBleDir, 'FileShareHelper.swift'), 'utf8');

  for (const m of ['beginFileExport', 'appendFileChunk', 'finishFileExport', 'abortFileExport', 'saveAndShareFile']) {
    assert.ok(pluginSwift.includes(`CAPPluginMethod(name: "${m}"`), `M73BlePlugin.swift must register ${m}`);
    assert.ok(pluginSwift.includes(`@objc func ${m}(_ call: CAPPluginCall)`), `M73BlePlugin.swift must implement ${m}`);
  }
  assert.ok(shareKt.includes('fun beginExport(') && shareKt.includes('fun appendChunk(') && shareKt.includes('fun finishExport(') && shareKt.includes('fun abortExport(') && shareKt.includes('hasPathTraversal'), 'FileShareHelper.kt must implement chunked export and path traversal check');
  assert.ok(shareSwift.includes('func beginExport(') && shareSwift.includes('func appendChunk(') && shareSwift.includes('func finishExport(') && shareSwift.includes('func abortExport(') && shareSwift.includes('hasPathTraversal'), 'FileShareHelper.swift must implement chunked export and path traversal check');
});
