/**
 * Регрессионные тесты TripLogger, TripStorage, RawCommandLogger и crash-recovery.
 */

import assert from 'node:assert';
import { test } from 'vitest';
import { loadAppContext, makeTestApp, buildSample6101Hex, makeMockCapacitor } from './helpers/test-env.js';

// 9. TripStorage.saveTrip возвращает метаданные без массива records + exportToCsv безопасен для NaN + _exportLastAutoSavedTrip
test('TripLogger CSV export strips NaN/Infinity, saveTrip returns metadata only, and quick export loads from IDB', async () => {
  const { ctx, app } = makeTestApp();
  const logger = app.logger;
  let capturedCsv = '';
  ctx.navigator.canShare = () => true;
  ctx.navigator.share = async ({ files }) => { capturedCsv = files[0].textContent; };

  const fakeRow = new Array(66).fill(0);
  fakeRow[0] = 0;
  fakeRow[1] = 840;
  fakeRow[2] = NaN;
  fakeRow[3] = Infinity;
  await logger.exportToCsv([fakeRow], 'test.csv', ctx.TripLogger.COLUMNS, [ctx.TripLogger.FLAG_START, ctx.TripLogger.FLAG_END]);
  assert.ok(capturedCsv.includes('840'), 'CSV must include valid numeric fields');
  assert.ok(!capturedCsv.includes('NaN') && !capturedCsv.includes('Infinity'), 'CSV must not contain NaN or Infinity');

  // Проверяем _exportLastAutoSavedTrip с метаданными без records (подгружает полный trip из IndexedDB)
  let idbLoadedId = null;
  capturedCsv = '';
  app.lastAutoSavedTrip = { id: 777, pointCount: 1, fileName: 'saved_777.csv' };
  app.logger.currentTripId = null;
  app.logger.records = [];
  app.logger.hasUnsavedTrip = false;
  app.logger.storage.getTrip = async (id) => {
    idbLoadedId = id;
    return {
      id,
      fileName: 'saved_777.csv',
      columns: ctx.TripLogger.COLUMNS,
      flagRange: [ctx.TripLogger.FLAG_START, ctx.TripLogger.FLAG_END],
      records: [fakeRow]
    };
  };
  await app._exportLastAutoSavedTrip('csv');
  assert.strictEqual(idbLoadedId, 777, '_exportLastAutoSavedTrip must load trip from IndexedDB by id');
  assert.ok(capturedCsv.includes('840'), '_exportLastAutoSavedTrip must pass trip.records to exportToCsv');

  // Проверяем, что saveTrip не прикрепляет records к возвращаемому объекту
  const storage = new ctx.TripStorage();
  storage._pruneOldTrips = async () => {};
  storage._withDb = async (fn) => fn({
    transaction() {
      const tx = {
        objectStore() { return { put() {} }; },
        oncomplete: null,
        onerror: null,
        onabort: null
      };
      setImmediate(() => tx.oncomplete && tx.oncomplete());
      return tx;
    }
  });
  const saved = await storage.saveTrip([fakeRow], 4200, 777);
  assert.strictEqual(saved.records, undefined, 'saveTrip must return metadata-only without records array');
  assert.strictEqual(saved.pointCount, 1);
  assert.strictEqual(saved.maxRpm, 4200);
});

// 18. Гонка TripLogger.saveCheckpoint: старый чекпоинт не перезаписывает _lastSavedRecordCount новой поездки
test('TripLogger saveCheckpoint does not corrupt _lastSavedRecordCount of a newer trip', async () => {
  const { ctx } = loadAppContext();
  const logger = new ctx.TripLogger();
  let resolveSlowSave;
  logger.storage.saveTrip = () => new Promise((res) => { resolveSlowSave = res; });

  logger.start();
  logger.records.push([0], [1], [2], [3], [4]);
  const oldCheckpointPromise = logger.saveCheckpoint(3000);

  // Пользователь начинает новую поездку, пока старый чекпоинт ещё пишется в IndexedDB
  logger.start();
  logger.records.push([0], [1]);
  assert.strictEqual(logger._lastSavedRecordCount, 0);

  resolveSlowSave({ id: 1, pointCount: 5 });
  await oldCheckpointPromise;
  assert.strictEqual(logger._lastSavedRecordCount, 0, 'stale checkpoint must NOT overwrite new trip _lastSavedRecordCount');
});

// 25. RawCommandLogger.persistSnapshot не обрезает уже сохранённую более полную сессию на pagehide
test('RawCommandLogger persistSnapshot does not truncate previously saved fuller session on pagehide', async () => {
  const { ctx } = loadAppContext();
  const rawLogger = new ctx.RawCommandLogger();
  let saveCalls = 0;
  rawLogger.storage.saveSession = async (snap) => {
    saveCalls++;
    return { id: snap.id, count: snap.entries.length };
  };
  for (let i = 0; i < 10; i++) rawLogger.record('info', `msg-${i}`, 'tab-dashboard');
  // Симулируем, что ранее уже сохранился более полный снимок (5000 строк)
  rawLogger._lastSavedEntryCount = 5000;
  const skipped = await rawLogger.persistSnapshot({}, 'pagehide', { maxEntries: 3000, strictMaxEntries: true });
  assert.strictEqual(skipped, null, 'must NOT overwrite 5000-entry saved session with 3000-entry tail');
  assert.strictEqual(saveCalls, 0);

  // А если ранее ничего не сохранялось (_lastSavedEntryCount === 0) — сохраняет хвост
  rawLogger._lastSavedEntryCount = 0;
  const saved = await rawLogger.persistSnapshot({}, 'pagehide', { maxEntries: 3000, strictMaxEntries: true });
  assert.ok(saved && saveCalls === 1, 'must save pagehide snapshot when no fuller snapshot exists');
});

// 38. Гонка TripLogger.retrySaveUnsaved не портит состояние новой поездки
test('TripLogger retrySaveUnsaved does not overwrite state if a newer trip started during save', async () => {
  const { ctx } = loadAppContext();
  const logger = new ctx.TripLogger();
  let resolveSlowRetry;
  logger.storage.saveTrip = () => new Promise((res) => { resolveSlowRetry = res; });

  logger.start();
  logger.records.push([0], [1], [2]);
  logger.hasUnsavedTrip = true;
  const retryPromise = logger.retrySaveUnsaved(3500);

  // Пользователь начал новую поездку, пока retrySaveUnsaved ещё в IndexedDB
  logger.start();
  logger.records.push([0]);
  resolveSlowRetry({ id: 1, pointCount: 3 });
  await retryPromise;

  assert.strictEqual(logger._lastSavedRecordCount, 0, 'stale retry must NOT overwrite newer trip _lastSavedRecordCount');
});

// 39. RawCommandLogger.persistSnapshot допускает автосохранение в первые 15с и не троттлит после пропуска
test('RawCommandLogger persistSnapshot allows early autosave and does not throttle after skipped save', async () => {
  const { ctx } = loadAppContext();
  let fakeNow = 5000;
  const origDateNow = Date.now;
  Date.now = () => fakeNow;
  ctx.performance.now = () => fakeNow;

  try {
    const rawLogger = new ctx.RawCommandLogger();
    let saveCalls = 0;
    rawLogger.storage.saveSession = async (snap) => {
      saveCalls++;
      return { id: snap.id, count: snap.entries.length };
    };
    for (let i = 0; i < 5; i++) rawLogger.record('info', `e-${i}`, 'tab-dashboard');

    // 1) Сразу на t=5000ms (меньше minIntervalMs=15000) сохранение должно сработать (_lastAutoSaveAt = -Infinity)
    const first = await rawLogger.persistSnapshot({}, 'auto', { minIntervalMs: 15000 });
    assert.ok(first && saveCalls === 1, 'first autosave within 15s of load must succeed');

    // 2) Пропускаем strictMaxEntries на t=25000ms -> _lastAutoSaveAt не должен обновиться
    fakeNow = 25000;
    rawLogger.record('info', 'e-new', 'tab-dashboard');
    rawLogger._lastSavedEntryCount = 5000;
    const skipped = await rawLogger.persistSnapshot({}, 'pagehide', { maxEntries: 3000, strictMaxEntries: true, minIntervalMs: 15000 });
    assert.strictEqual(skipped, null);

    // 3) Сразу на t=25100ms нормальный auto-save должен пройти без ложного 15с троттлинга
    fakeNow = 25100;
    const second = await rawLogger.persistSnapshot({}, 'auto', { minIntervalMs: 15000 });
    assert.ok(second && saveCalls === 2, 'skipped strictMaxEntries save must NOT throttle next autosave');
  } finally {
    Date.now = origDateNow;
  }
});

// 45. TripLogger.addPoint с явным timestampMs и intervalMs рассчитывает точный elapsedSec и колонку 65
test('TripLogger.addPoint computes exact elapsedSec and intervalMs column when options are provided', () => {
  const { app } = makeTestApp();
  const parsed = app.m73.parseFrame2101(buildSample6101Hex());
  app.logger.start();
  const t0 = app.logger.startWallTime;

  // Проверяем, что с skipCadence: true близкие по времени (10 мс) фоновые кадры не отбрасываются и сохраняют точный интервал
  app.logger.addPoint(parsed, { timestampMs: t0, intervalMs: 30, skipCadence: true });
  app.logger.addPoint(parsed, { timestampMs: t0 + 150, intervalMs: 42, skipCadence: true });
  app.logger.addPoint(parsed, { timestampMs: t0 + 170, intervalMs: 20, skipCadence: true });

  assert.strictEqual(app.logger.records.length, 3, 'all 3 background points must be recorded');
  assert.strictEqual(app.logger.records[1][0], 0.15, 'tuple[0] must be exact elapsedSec');
  assert.strictEqual(app.logger.records[1][65], 42, 'tuple[65] must preserve rttMs/intervalMs');
  assert.strictEqual(app.logger.records[2][0], 0.17);
  assert.strictEqual(app.logger.records[2][65], 20);
});

// 46. Возврат из фона и аварийное восстановление доклеивают кадры в TripStorage без дубликатов
test('Foreground resume and crash-recovery import frames, update peakRpm, clear regulator, and merge tail without duplicates', async () => {
  const baseHex = buildSample6101Hex();
  const highRpmHex = baseHex.slice(0, 18) + '32' + baseHex.slice(20); // 50 * 40 = 2000 об/мин
  const t0 = 1700000000000;

  let savedCalls = [];
  const mock = makeMockCapacitor({
    stopResult: {
      sessionFile: 'bg_100.jsonl',
      tripId: t0,
      tripStartedAt: t0,
      pollCmd: '21011',
      frames: [
        { timestampMs: t0 + 500, rttMs: 28, hex: baseHex },
        { timestampMs: t0 + 1000, rttMs: 31, hex: highRpmHex }
      ],
      events: [{ timestampMs: t0 + 400, level: 'sys', msg: 'NATIVE_BG_POLL_START' }],
      releasedRegulatorId: '41',
      busDirty: false,
      bleConnected: true
    },
    pendingLog: {
      hasPending: true,
      sessionFile: 'bg_recovery.jsonl',
      tripId: t0,
      tripStartedAt: t0,
      pollCmd: '21011',
      frames: [
        { timestampMs: t0 + 1000, rttMs: 25, hex: baseHex },      // дубликат lastExistingSec=1.0 -> должен быть отброшен
        { timestampMs: t0 + 2000, rttMs: 33, hex: highRpmHex }    // новый хвост -> должен добавиться
      ],
      events: []
    }
  });

  const { app } = makeTestApp({ Capacitor: mock.Capacitor });
  app.elm.isConnected = true;
  app.m73.isInitialized = true;
  app.logger.start();
  app.logger.startWallTime = t0;
  app.logger.currentTripId = t0;
  app.logger.saveCheckpoint = async () => ({ id: t0, pointCount: app.logger.records.length, maxRpm: app.peakRpm });
  app.activeRegulator = { idHex: '41', name: 'ХХ', busActive: true };

  await app._resumeFromNativeBackground();
  assert.strictEqual(app.logger.records.length, 2, 'resume must import both background frames');
  assert.strictEqual(app.peakRpm, 2000, 'resume must update peakRpm from imported frames');
  assert.strictEqual(app.activeRegulator, null, 'resume must clear activeRegulator released in background');
  assert.ok(
    app.rawLogger.getTail(100).some(e => e.msg.includes('NATIVE_BG_POLL_START')),
    'resume must append native background events to rawLogger'
  );
  assert.ok(
    mock.calls.some(([fn, arg]) => fn === 'clearPendingBackgroundLog' && arg && arg.sessionFile === 'bg_100.jsonl'),
    'resume must clear processed sessionFile'
  );

  // Аварийное восстановление после выгрузки приложения (дозапись хвоста без дублирования t0+1000)
  const existingTuple = app.logger.buildTuple(app.m73.parseFrame2101(baseHex), 1.0, 20);
  app.logger.storage.getTrip = async (id) => (id === t0 ? { id: t0, maxRpm: 900, records: [existingTuple] } : null);
  app.logger.storage.saveTrip = async (records, maxRpm, existingId, skipPrune, fromIndex) => {
    savedCalls.push({ records, maxRpm, existingId, skipPrune, fromIndex });
    return { id: existingId, pointCount: records.length, maxRpm };
  };

  await app._checkPendingNativeBackgroundLogs();
  assert.strictEqual(savedCalls.length, 1, 'crash recovery must call saveTrip once');
  assert.strictEqual(savedCalls[0].records.length, 2, 'tail merge must skip duplicate <= 1.01s and append new 2.0s point');
  assert.strictEqual(savedCalls[0].fromIndex, 1, 'fromIndex must equal existing.records.length');
  assert.strictEqual(savedCalls[0].maxRpm, 2000, 'merged maxRpm must reflect higher RPM in tail');
  assert.ok(
    mock.calls.some(([fn, arg]) => fn === 'clearPendingBackgroundLog' && arg && arg.sessionFile === 'bg_recovery.jsonl'),
    'crash recovery must delete processed pending session file'
  );
});

test('TripStorage QuotaExceededError progressively prunes down to 1 trip when <=2 old trips exist', async () => {
  const env = loadAppContext();
  const storage = new env.ctx.TripLogger().storage;
  const prunedLimits = [];
  let writeAttempts = 0;
  storage._withDb = async () => {
    writeAttempts++;
    if (writeAttempts < 3) {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    return { id: 999 };
  };
  storage._pruneOldTrips = async (maxCount) => {
    prunedLimits.push(maxCount);
    return true;
  };
  const res = await storage.saveTrip([[0, 800]], 800, 999, true, 0);
  assert.ok(res && res.id === 999, 'saveTrip must succeed after progressive prune');
  assert.deepStrictEqual(prunedLimits, [3, 1], 'QuotaExceededError must fall back from _pruneOldTrips(3) to _pruneOldTrips(1)');
});

// 72. Блок A: Осциллограф и CSV-логгер динамически включают расширенные OBD-II и OBDb/Torque PID + SpeedTest интерполяция
test('Block A: Oscilloscope & TripLogger dynamically include OBD-II + custom PIDs, and SpeedTest interpolates 0-60/0-100/60-100/80-120/402m/100-0', async () => {
  const { ctx, app } = makeTestApp();

  // Добавляем расширенный PID в OBD-II профиль и переключаемся на него
  const customPidId = 'atf_temp_test';
  app.profileManager.addCustomPidToProfile('obd2_auto', {
    id: customPidId,
    title: 'Темп. АКПП',
    shortTitle: 'ATF',
    cmd: '221001',
    header: '7E1',
    formula: 'A-40',
    unit: '°C',
    decimals: 1,
    priority: 3,
    supported: true
  });
  await app.selectVehicleProfile('obd2_auto');

  // Осциллограф должен содержать расширенные OBD-II каналы и импортированный custom PID
  assert.ok(app.oscEngine.oscChannels.mapKpa && app.oscEngine.oscChannels.boostKpa && app.oscEngine.oscChannels.oilTemp, 'Oscilloscope must include extended OBD-II channels');
  assert.ok(app.oscEngine.oscChannels[`custom:${customPidId}`], 'Oscilloscope must include imported Torque/OBDb PID');
  assert.strictEqual(app.oscEngine.oscChannels[`custom:${customPidId}`].extract({ customSensors: { [customPidId]: 88 } }), 88);

  // CSV-логгер должен включать расширенные OBD-II колонки и импортированный PID
  app.logger.start();
  app.logger.addPoint({
    rpm: 2000, speed: 60, mapKpa: 120, boostKpa: 18.7, stft: 2.5, ltft: -1.2,
    oilTemp: 94, fuelLevel: 65, catTemp1: 520, fuelPressureKpa: 380, fuelInst100: 7.4, fuelAvg100: 8.1,
    customSensors: { [customPidId]: 88 }
  });
  const cols = app.logger.getActiveColumns();
  assert.ok(cols.length > 75, `Expected >75 CSV columns in OBD-II mode with custom PID, got ${cols.length}`);
  assert.ok(cols.some(c => c.includes('MAP')) && cols.some(c => c.includes('Темп. АКПП')), 'CSV headers must include MAP and imported custom PID');
  assert.strictEqual(app.logger.records[0][cols.length - 1], 88, 'Last tuple column must store custom PID value');

  // SpeedTest: разгон 0->130 км/ч за 13 с (ровно 10 км/ч в секунду) -> 0-60 = 6.00с, 0-100 = 10.00с, 60-100 = 4.00с, 80-120 = 4.00с
  const st = new ctx.SpeedTestEngine();
  st.arm('accel');
  st.feedSample(0, 1000);
  for (let sec = 1; sec <= 22; sec++) {
    const spd = Math.min(130, sec * 10);
    st.feedSample(spd, 1000 + sec * 1000);
  }
  const accelSnap = st.getSnapshot();
  assert.strictEqual(accelSnap.results.s0_60, 6.0);
  assert.strictEqual(accelSnap.results.s0_100, 10.0);
  assert.strictEqual(accelSnap.results.s60_100, 4.0);
  assert.strictEqual(accelSnap.results.s80_120, 4.0);
  assert.ok(accelSnap.results.d402Time !== null && accelSnap.results.d402Time > 14 && accelSnap.results.d402Time < 18, `Expected 402m time ~16.1s, got ${accelSnap.results.d402Time}`);

  // SpeedTest: торможение 100->0 км/ч за 4.00с (линейное замедление 25 км/ч в секунду, путь = 55.6 м)
  st.arm('brake');
  st.feedSample(110, 50000);
  st.feedSample(100, 51000);
  st.feedSample(50, 53000);
  st.feedSample(0, 55000);
  const brakeSnap = st.getSnapshot();
  assert.strictEqual(brakeSnap.state, 'finished');
  assert.strictEqual(brakeSnap.results.brake100_0Time, 4.0);
  assert.ok(Math.abs(brakeSnap.results.brake100_0DistM - 55.6) < 0.3, `Expected brake distance ~55.6m, got ${brakeSnap.results.brake100_0DistM}`);
});

test('TripLogger preserves 66-column base CSV format and 10-column OBD extra schema after sensor catalog additions', () => {
  const { ctx, app } = makeTestApp();
  assert.strictEqual(ctx.TripLogger.COLUMNS.length, 66, 'Base TripLogger.COLUMNS must remain strictly 66 columns');
  assert.strictEqual(ctx.TripLogger.FLAG_START, 49);
  assert.strictEqual(ctx.TripLogger.FLAG_END, 64);
  assert.strictEqual(ctx.CarLabSensors.getObdExtraCsvSchema().length, 10, 'OBD extra CSV schema must remain 10 columns');

  const parsed = app.m73.parseFrame2101(buildSample6101Hex());
  const tuple = app.logger.buildTuple(parsed, 1.25, 25);
  assert.strictEqual(tuple.length, 66, 'M73 tuple length must remain 66');
});
