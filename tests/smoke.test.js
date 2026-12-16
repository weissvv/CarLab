'use strict';

/**
 * Автономный smoke-набор регрессионных тестов для CarLab (v60.2).
 * Запуск: node tests/smoke.test.js
 * Не подключается в index.html и sw.js.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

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
        String(val || '').trim().split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
      },
      classList: {
        add(...cls) { cls.forEach(c => { if (c) classes.add(c); }); },
        remove(...cls) { cls.forEach(c => classes.delete(c)); },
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
      const el = makeElement(id);
      elements.set(id, el);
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
  class FakeAudio {
    constructor() { this.loop = false; this.volume = 1; this.src = ''; }
    play() { return Promise.resolve(); }
    pause() {}
    setAttribute() {}
  }
  const win = {
    document: doc,
    navigator: { bluetooth: {}, userAgent: 'NodeTest' },
    localStorage: {
      getItem(k) { return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { storage.set(k, String(v)); },
      removeItem(k) { storage.delete(k); }
    },
    location: { reload() {} },
    Audio: FakeAudio,
    requestAnimationFrame(cb) { return setTimeout(() => cb(Date.now()), 16); },
    cancelAnimationFrame(id) { clearTimeout(id); },
    URL: {
      createObjectURL() { return 'blob:test'; },
      revokeObjectURL() {}
    },
    Blob: class FakeBlob {
      constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
      get textContent() { return this.parts.map(p => (p && typeof p === 'object' && 'textContent' in p) ? p.textContent : String(p)).join(''); }
    },
    File: class FakeFile {
      constructor(parts, name, opts) { this.parts = parts; this.name = name; this.type = opts && opts.type; }
      get textContent() { return this.parts.map(p => (p && typeof p === 'object' && 'textContent' in p) ? p.textContent : String(p)).join(''); }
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

  const ctx = vm.createContext(win);
  for (const file of [
    'src/elm-state.js',
    'src/elm327.js',
    'src/native-ble.js',
    'src/formula-engine.js',
    'src/m73.js',
    'src/obd2-protocol.js',
    'src/vaz-protocols.js',
    'src/vag-tp20.js',
    'src/vehicle-profiles.js',
    'src/speed-test.js',
    'src/logger.js',
    'src/dashboard-widgets.js',
    'src/app.js'
  ]) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(src, ctx, { filename: file });
  }
  return { ctx, doc, win, listeners, getOrCreateEl, elements, makeElement };
}

function makeTestApp(extraGlobals = {}) {
  const env = loadAppContext(extraGlobals);
  const app = vm.runInContext('new M73Application()', env.ctx);
  // Мокаем showAlert / showConfirm, чтобы тесты не ждали DOM-модалки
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
    log(type, msg) { logs.push({ type, msg }); },
    async send(cmd, timeoutMs) {
      sent.push({ cmd, timeoutMs });
      return handler ? await handler(cmd, timeoutMs, sent.length) : 'OK';
    },
    async disconnect() { this.isConnected = false; }
  };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// Вспомогательная генерация валидного 74-байтного ответа 61 01 (2 байта заголовка + 72 байта данных)
function buildSample6101Hex() {
  const payload = new Array(72).fill(0);
  payload[2] = Math.round((90 + 48) / 0.75);  // temp = 90.0°C (184)
  payload[3] = Math.round((24 + 48) / 0.75);  // intakeTemp = 24.0°C (96)
  payload[4] = Math.round(14.0 / 0.073765);   // voltage ≈ 14.02V (190)
  payload[5] = 48;                            // speed = 60 km/h (48 * 1.25)
  payload[6] = 51;                            // throttle = 20.0% (51 * 100 / 255)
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
  return bytes.map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
}

// 1. Декодирование эталонного 74-байтного кадра 61 01
test('M73 parseFrame2101 decodes real 74-byte payload accurately', () => {
  const { ctx } = loadAppContext();
  const elm = makeFakeElm();
  const m73 = new ctx.ItelmaM73Protocol(elm);

  const hex = buildSample6101Hex();
  const parsed = m73.parseFrame2101(hex);
  assert.ok(parsed, 'parseFrame2101 must succeed');
  assert.strictEqual(parsed.temp, 90);
  assert.strictEqual(parsed.intakeTemp, 24);
  assert.strictEqual(parsed.throttle, 20);
  assert.strictEqual(parsed.rpm, 840);
  assert.strictEqual(parsed.speed, 60);
  assert.strictEqual(parsed.iacSteps, 45);
  assert.strictEqual(parsed.spark, 12);
  assert.strictEqual(parsed.injTime, 3);
  assert.strictEqual(parsed.maf, 10);
  assert.strictEqual(parsed.flags.idle, true);
  assert.strictEqual(parsed.flags.lambda, true);
  assert.strictEqual(parsed.misfires.cyl1, 3);
  assert.strictEqual(parsed.misfires.cyl2, 2);
  assert.strictEqual(parsed.misfires.cyl3, 5);
  assert.strictEqual(parsed.misfires.cyl4, 1);
  assert.strictEqual(parsed.misfires.cylSum, 11);
});

// 2. Декодирование 22-байтного кадра 61 03 (АЦП)
test('M73 parseFrame2103 decodes 22-byte ADC payload', () => {
  const { ctx } = loadAppContext();
  const m73 = new ctx.ItelmaM73Protocol(makeFakeElm());
  const bytes = new Array(22).fill(0);
  bytes[0] = 0x61; bytes[1] = 0x03;
  // maf (bytes 5-6): raw * 1.25 / 256 -> 205 * 1.25 / 256 ≈ 1.001V
  bytes[5] = 0x00; bytes[6] = 205;
  // tps (bytes 7-8): raw * 1.25 / 16384 -> 6554 * 1.25 / 16384 ≈ 0.500V
  bytes[7] = (6554 >> 8) & 0xFF; bytes[8] = 6554 & 0xFF;
  const hex = bytes.map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const data = m73.parseFrame2103(hex);
  assert.ok(data && data.adc, 'parseFrame2103 must succeed');
  assert.ok(Math.abs(data.adc.maf - 1.001) < 0.01, `expected maf ~1.001V, got ${data.adc.maf}`);
  assert.ok(Math.abs(data.adc.tps - 0.500) < 0.01, `expected tps ~0.500V, got ${data.adc.tps}`);
});

// 3. _writePayload не отправляет fallback/следующие фрагменты после settled (таймаут send)
test('Elm327BLE _writePayload aborts fallback when isSettled() becomes true', async () => {
  const { ctx } = loadAppContext();
  const elm = new ctx.Elm327BLE();
  let withoutRespCalls = 0;
  let withRespCalls = 0;
  let settled = false;
  const txChar = {
    properties: { writeWithoutResponse: true, write: true },
    async writeValueWithoutResponse() {
      withoutRespCalls++;
      settled = true; // Имитируем срабатывание таймаута send() во время зависшей записи
      throw new Error('GATT write stalled');
    },
    async writeValueWithResponse() {
      withRespCalls++;
    }
  };
  elm.isConnected = true;
  elm.txCharacteristic = txChar;
  await assert.rejects(
    () => elm._writePayload(txChar, new Uint8Array([0x32, 0x31, 0x30, 0x31, 0x0d]), elm._connGen, '2101', () => settled),
    /Команда отменена/
  );
  assert.strictEqual(withoutRespCalls, 1, 'writeValueWithoutResponse must be attempted once');
  assert.strictEqual(withRespCalls, 0, 'writeValueWithResponse must NOT be called after send() settled');
});

// 4. Фильтры BLE включают UPPERCASE дубли для регистрозависимого Web Bluetooth
test('Elm327BLE requestAndConnect filters include uppercase variants', async () => {
  const { ctx } = loadAppContext();
  let capturedOpts = null;
  ctx.navigator.bluetooth.requestDevice = async (opts) => {
    capturedOpts = opts;
    const err = new Error('User cancelled');
    err.name = 'NotFoundError';
    throw err;
  };
  const elm = new ctx.Elm327BLE();
  await assert.rejects(() => elm.requestAndConnect(), /отменен/);
  const prefixes = capturedOpts.filters.map(f => f.namePrefix).filter(Boolean);
  for (const p of ['VIECAR', 'VLINKER', 'VEEPEAK', 'VGATE', 'ICAR', 'ANDROID', 'K-LINE']) {
    assert.ok(prefixes.includes(p), `Missing uppercase BLE namePrefix: ${p}`);
  }
});

// 5. _busConfigDirty сохраняется при ошибке в finally и автовосстанавливается перед 2101/3E
test('ItelmaM73Protocol _busConfigDirty stays dirty on failed restore and auto-restores later', async () => {
  const { ctx } = loadAppContext();
  let failRestore = true;
  const elm = makeFakeElm(async (cmd) => {
    if (cmd === '1800FF00') return '58 00';
    if (failRestore && (cmd === 'AT SH 81 10 F1' || cmd === 'AT ST 10')) {
      throw new Error('BLE busy');
    }
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73.isInitialized = true;

  await m73.readDtcCodes();
  assert.strictEqual(m73._busConfigDirty, true, '_busConfigDirty must remain true if restore failed');

  failRestore = false;
  elm.sent.length = 0;
  await m73.checkEcuAlive();
  const cmds = elm.sent.map(s => s.cmd);
  assert.ok(cmds.includes('AT SH 81 10 F1'), 'checkEcuAlive must restore AT SH 81 10 F1');
  assert.ok(cmds.includes('AT ST 10'), 'checkEcuAlive must restore AT ST 10');
  assert.strictEqual(m73._busConfigDirty, false, '_busConfigDirty must clear after successful restore');
});

// 6. readDtcCodes делает мягкий ретрай при пустом/мусорном 1-м ответе
test('ItelmaM73Protocol readDtcCodes retries once on NO DATA first response', async () => {
  const { ctx } = loadAppContext();
  let dtcCalls = 0;
  const elm = makeFakeElm(async (cmd) => {
    if (cmd === '1800FF00') {
      dtcCalls++;
      return dtcCalls === 1 ? 'NO DATA' : '58 01 03 01 60';
    }
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73.isInitialized = true;
  const dtcs = await m73.readDtcCodes();
  assert.strictEqual(dtcCalls, 2);
  assert.strictEqual(dtcs.length, 1);
  assert.strictEqual(dtcs[0].code, 'P0301');
  assert.strictEqual(dtcs[0].isActive, true);
  assert.strictEqual(dtcs[0].statusText, 'Текущая');
  assert.strictEqual(m73._busConfigDirty, false);
});

// 7. Расширенный словарь DTC_DICTIONARY содержит новые коды М73
test('ItelmaM73Protocol DTC_DICTIONARY covers added M73 codes', () => {
  const { ctx } = loadAppContext();
  const dict = ctx.ItelmaM73Protocol.DTC_DICTIONARY;
  for (const code of ['P0031', 'P0325', 'P0363', 'P0420', 'P0650', 'P1301', 'P1600', 'P2187']) {
    assert.ok(dict[code], `Missing DTC description for ${code}`);
  }
});

// 8. releaseActuatorControl возвращает false, если ни 70, ни 2101 не подтвердили
test('ItelmaM73Protocol releaseActuatorControl returns false when unconfirmed', async () => {
  const { ctx } = loadAppContext();
  const elm = makeFakeElm(async (cmd) => {
    if (cmd.startsWith('30') || cmd === '2101') return 'NO DATA';
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73.isInitialized = true;
  const ok = await m73.releaseActuatorControl('42');
  assert.strictEqual(ok, false);
});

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
  const storage = vm.runInContext('new TripStorage()', ctx);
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

// 10. Терминал: блокировка опасных KWP (2F, 30, 3D), блокировка при !isInitialized и при rpm > 0
test('M73Application sendManualCommand enforces safety for 2F/30/3D/1101, !isInitialized, and AT Z timeout', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.m73 = { isInitialized: false };
  app.currentTab = 'tab-terminal';

  // 10a: !isInitialized -> блокировка
  app.terminalInput.value = '2F 42 03';
  await app.sendManualCommand();
  assert.strictEqual(app.elm.sent.length, 0, '2F must be blocked when !isInitialized');

  // 10b: isInitialized, speed=0, rpm=850 -> 11 01, 2F, 30 0E 06 FF (стартер) заблокированы при rpm > 0
  app.m73.isInitialized = true;
  app._readFresh2101ForSafety = async () => ({ speed: 0, rpm: 850 });
  for (const blockedCmd of ['11 01', '2F 42 03', '30 0E 06 FF', '30 01 06 FF']) {
    app.terminalInput.value = blockedCmd;
    await app.sendManualCommand();
    assert.strictEqual(app.elm.sent.length, 0, `${blockedCmd} must be blocked when rpm > 0`);
  }

  // 10c: безопасные на ХХ (вентилятор 0A, регулятор ХХ 42 07) разрешены при speed=0, rpm=850
  // и сохраняют пользовательский AT SH 84 10 F1 после проверки 21 01
  app.terminalInput.value = 'AT SH 84 10 F1';
  await app.sendManualCommand();
  app.elm.sent.length = 0;

  app.terminalInput.value = '30 0A 06 FF';
  await app.sendManualCommand();
  const fanCmds = app.elm.sent.map(s => s.cmd);
  assert.ok(fanCmds.includes('AT SH 81 10 F1'), 'safety check must temporarily restore AT SH 81 10 F1');
  assert.strictEqual(fanCmds[fanCmds.length - 2], 'AT SH 84 10 F1', 'must restore user AT SH 84 10 F1 before sending 30 0A 06 FF');
  assert.strictEqual(fanCmds[fanCmds.length - 1], '30 0A 06 FF');

  app.elm.sent.length = 0;
  app.terminalInput.value = '30 42 07 58';
  await app.sendManualCommand();
  assert.strictEqual(app.elm.sent[app.elm.sent.length - 1].cmd, '30 42 07 58');

  // 10d: speed=10 -> 3D заблокирована (не отправляется даже после восстановления 81 10 F1 для 21 01)
  app.elm.sent.length = 0;
  app._readFresh2101ForSafety = async () => ({ speed: 10, rpm: 0 });
  app.terminalInput.value = '3D 00 10';
  await app.sendManualCommand();
  assert.ok(!app.elm.sent.some(s => s.cmd === '3D 00 10'), '3D must be blocked when speed > 0');

  // 10e: AT Z получает расширенный таймаут 2000 мс
  app.elm.sent.length = 0;
  app.terminalInput.value = 'AT Z';
  await app.sendManualCommand();
  assert.strictEqual(app.elm.sent.length, 1);
  assert.strictEqual(app.elm.sent[0].timeoutMs, 2000, 'AT Z must use 2000ms timeout');
});

// 11. _abortActuatorTest взводится при switchTab, visibilitychange('hidden') и pagehide
test('M73Application sets _abortActuatorTest on switchTab, hidden, and pagehide', () => {
  const { app, doc, listeners } = makeTestApp();
  app.elm = makeFakeElm();
  app.isActuatorBusy = true;

  // switchTab с tab-actuators
  app.currentTab = 'tab-actuators';
  app.m73._abortActuatorTest = false;
  app.switchTab('tab-dashboard');
  assert.strictEqual(app.m73._abortActuatorTest, true, 'switchTab must abort active actuator test');

  // visibilitychange -> hidden
  app.m73._abortActuatorTest = false;
  doc.visibilityState = 'hidden';
  app.handleVisibilityChange();
  assert.strictEqual(app.m73._abortActuatorTest, true, 'visibilitychange hidden must abort active actuator test');

  // pagehide
  app.m73._abortActuatorTest = false;
  const pagehideHandlers = listeners.window.get('pagehide') || [];
  assert.ok(pagehideHandlers.length > 0, 'pagehide listener must be registered');
  pagehideHandlers.forEach(fn => fn());
  assert.strictEqual(app.m73._abortActuatorTest, true, 'pagehide must abort active actuator test');
});

// 12. releaseRegulator во время _readFresh2101ForSafety не шлёт ложный 30 <ID> 00
test('M73Application releaseRegulator does not enqueue spurious 30 <ID> 00 when regulator was not active', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.isActuatorBusy = true;
  app.activeRegulator = null;
  app._pendingReleases.clear();

  await app.releaseRegulator('idleRpm');
  assert.strictEqual(app._cancelRegulatorRequested, true);
  assert.strictEqual(app._pendingReleases.size, 0, 'must not enqueue 30 42 00 when activeRegulator was null');

  // А если activeRegulator реально активен — обязан добавить в _pendingReleases
  app.activeRegulator = { key: 'idleRpm', idHex: '42', rawByte: 88 };
  await app.releaseRegulator('idleRpm');
  assert.strictEqual(app._pendingReleases.has('42'), true, 'must enqueue 30 42 00 when activeRegulator was active');
});

// 13. Выход с tab-terminal при busy-команде откладывает _reinitAfterTerminal в _finishBusy()
test('M73Application switchTab from tab-terminal defers reinit while busy and runs it in _finishBusy', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.currentTab = 'tab-terminal';
  app._terminalDirtySession = true;
  app._terminalNeedsFullReinit = true;
  app.isActuatorBusy = true;

  let reinitCalls = 0;
  app._reinitAfterTerminal = () => { reinitCalls++; };

  app.switchTab('tab-dashboard');
  assert.strictEqual(app._deferredTerminalReinit, true);
  assert.strictEqual(reinitCalls, 0);

  await app._finishBusy(true);
  assert.strictEqual(reinitCalls, 1, '_finishBusy must trigger deferred _reinitAfterTerminal');
  assert.strictEqual(app._deferredTerminalReinit, false);
});

// 14. _tryFastKlineReinit отправляет AT SP 5, AT IIA 10, AT SH 81 10 F1 перед 2-м ATFI и AT SW 00 в CORE_ELM_CMDS
test('M73Application _tryFastKlineReinit restores SP/IIA/SH before second ATFI and sends AT SW 00', async () => {
  const { app } = makeTestApp();
  let atfiCount = 0;
  const frameHex = buildSample6101Hex();
  app.isPolling = true;
  app.elm = makeFakeElm(async (cmd) => {
    if (cmd === 'ATFI') {
      atfiCount++;
      return atfiCount === 1 ? 'BUS INIT: ERROR' : 'BUS INIT: OK';
    }
    if (cmd === '2101' || cmd === '21011') return frameHex;
    return 'OK';
  });
  app.m73.elm = app.elm;
  const res = await app._tryFastKlineReinit('test');
  assert.strictEqual(res.fastOk, true);
  assert.strictEqual(atfiCount, 2);
  const cmds = app.elm.sent.map(s => s.cmd);
  const firstIdx = cmds.indexOf('ATFI');
  const secondIdx = cmds.lastIndexOf('ATFI');
  const between = cmds.slice(firstIdx + 1, secondIdx);
  assert.ok(between.includes('AT SP 5'), 'AT SP 5 must be sent before 2nd ATFI');
  assert.ok(between.includes('AT IIA 10'), 'AT IIA 10 must be sent before 2nd ATFI');
  assert.ok(between.includes('AT SH 81 10 F1'), 'AT SH 81 10 F1 must be sent before 2nd ATFI');
  assert.ok(cmds.includes('AT SW 00'), 'AT SW 00 must be restored after ATFI');
  assert.ok(cmds.includes('AT AT 2'), 'restoreBusConfig must restore AT AT 2');
});

// 15. evaluateAdcHealth не пишет "Все 11 каналов в норме", если есть каналы без данных, и красит orb в neutral
test('M73Application evaluateAdcHealth reflects missing channels and neutral orb in summary', () => {
  const { app, getOrCreateEl } = makeTestApp();
  app.m73.latestData = {
    rpm: 0, speed: 0, temp: 25,
    flags: { idle: true, fuelCut: false, o2Ready: false }
  };
  app.evaluateAdcHealth({
    adc: {
      volt: undefined, maf: undefined, tps: undefined, temp: undefined,
      airTemp: undefined, o2: undefined, o2_2: undefined, roughRoad: undefined,
      o2Resist1: undefined, o2Resist2: undefined, valvePurge: undefined
    }
  });
  const summary = getOrCreateEl('adcSummaryText').textContent;
  assert.ok(summary.length > 0, 'adcSummaryText must be populated');
  assert.ok(!/Все.*в норме/i.test(summary), `Summary must not say all OK when channels are missing, got: "${summary}"`);
  assert.strictEqual(getOrCreateEl('adcSummaryOrb').className, 'adc-status-orb status-orb-neutral');
});

// 16. Синхронность версии v60.2 и бренда CarLab во всех файлах + 45k RawLogger, src/, без XLSX и UI без msValue
test('Version 60.2, CarLab branding, src/ layout, CSV-only logger, and UI fixes are consistent across files', () => {
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const logSrc = fs.readFileSync(path.join(ROOT, 'src', 'logger.js'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const capJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  const srcJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'source.json'), 'utf8'));
  const manifestJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

  assert.ok(swSrc.includes("const APP_VERSION = '60.2'"), 'sw.js APP_VERSION must be 60.2');
  assert.ok(swSrc.includes("const CACHE_PREFIX = 'carlab-cache-'"), 'sw.js CACHE_PREFIX must be carlab-cache-');
  assert.ok(swSrc.includes("const LEGACY_M73_CACHE_PREFIX = 'm73-diag-cache-'"), 'sw.js must clean up legacy m73-diag-cache-*');
  assert.ok(swSrc.includes('./src/native-ble.js?v=${APP_VERSION}'), 'sw.js CORE_ASSETS must include src/native-ble.js');
  assert.ok(
    swSrc.includes('./src/elm-state.js?v=${APP_VERSION}') &&
    swSrc.includes('./src/obd2-protocol.js?v=${APP_VERSION}') &&
    swSrc.includes('./src/vaz-protocols.js?v=${APP_VERSION}') &&
    swSrc.includes('./src/vag-tp20.js?v=${APP_VERSION}') &&
    swSrc.includes('./src/speed-test.js?v=${APP_VERSION}') &&
    swSrc.includes('./src/vehicle-profiles.js?v=${APP_VERSION}') &&
    swSrc.includes('./src/formula-engine.js?v=${APP_VERSION}'),
    'sw.js CORE_ASSETS must include all v60.2 multi-protocol & SpeedTest modules'
  );
  assert.ok(swSrc.includes("const LEGACY_VENDOR_CACHE_PREFIX = 'm73-vendor-cache-'"), 'sw.js must clean up legacy vendor cache');
  assert.ok(!fs.existsSync(path.join(ROOT, 'xlsx.full.min.js')), 'xlsx.full.min.js must be removed');
  assert.ok(swSrc.includes('async function cleanRedirectedResponse('), 'sw.js must unwrap redirected navigate responses');
  assert.ok(
    htmlSrc.includes('src/styles.css?v=60.2') &&
    htmlSrc.includes('src/native-ble.js?v=60.2') &&
    htmlSrc.includes('src/obd2-protocol.js?v=60.2') &&
    htmlSrc.includes('src/vaz-protocols.js?v=60.2') &&
    htmlSrc.includes('src/vag-tp20.js?v=60.2') &&
    htmlSrc.includes('src/speed-test.js?v=60.2') &&
    htmlSrc.includes('>v60.2<') &&
    htmlSrc.includes('>CarLab<'),
    'index.html must reference CarLab v60.2 and load src/ assets'
  );
  assert.ok(!htmlSrc.includes('58.0') && !htmlSrc.includes('58.1') && !htmlSrc.includes('59.0') && !htmlSrc.includes('60.0') && !htmlSrc.includes('60.1') && !htmlSrc.includes('btnExportXlsx') && !/приор/i.test(htmlSrc), 'index.html must not contain stale versions, Priora, or XLSX references');
  assert.ok(!htmlSrc.includes('msValue'), 'index.html must omit msValue from cadence pill');
  assert.ok(/\.adc-row-muted\s*\{\s*display:\s*none\s*!important;/m.test(cssSrc), 'styles.css must hide .adc-row-muted rows');
  assert.ok(appSrc.includes("const APP_VERSION = 'v60.2'"), 'app.js APP_VERSION must be v60.2');
  assert.ok(logSrc.includes("'v60.2'") && !logSrc.includes("'v60.1'") && !logSrc.includes("'v60.0'"), 'logger.js fallback version must be v60.2');
  assert.ok(logSrc.includes('CarLab_Trip_') && logSrc.includes('CarLab_RawLog_'), 'logger.js must export CarLab_*.csv and CarLab_*.txt');
  assert.strictEqual(pkgJson.name, 'carlab', 'package.json name must be carlab');
  assert.strictEqual(pkgJson.version, '60.2.0', 'package.json version must be 60.2.0');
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

// 17. testActuator и resetWithInit отменяются при смене вкладки или сворачивании во время проверки 21 01
test('M73Application aborts testActuator and resetWithInit if tab changes or app hides during safety check', async () => {
  const { app, doc } = makeTestApp();
  app.elm = makeFakeElm();
  app.m73.elm = app.elm;
  app.m73.isInitialized = true;
  app.currentTab = 'tab-actuators';

  let actuatorStarted = 0;
  app.m73.runActuatorTest = async () => { actuatorStarted++; };
  app._readFresh2101ForSafety = async () => {
    // Пользователь переключил вкладку прямо во время чтения 21 01
    app.switchTab('tab-dashboard');
    return { speed: 0, rpm: 0 };
  };
  await app.testActuator('inj1_test');
  assert.strictEqual(actuatorStarted, 0, 'runActuatorTest must NOT execute after tab switch');

  let resetStarted = 0;
  app.currentTab = 'tab-actuators';
  app.m73.resetWithInit = async () => { resetStarted++; return 'ok'; };
  app._readFresh2101ForSafety = async () => {
    doc.visibilityState = 'hidden';
    app.handleVisibilityChange();
    return { speed: 0, rpm: 0 };
  };
  await app.resetWithInit();
  assert.strictEqual(resetStarted, 0, 'm73.resetWithInit must NOT execute after app hides');
});

// 18. Гонка TripLogger.saveCheckpoint: старый чекпоинт не перезаписывает _lastSavedRecordCount новой поездки
test('TripLogger saveCheckpoint does not corrupt _lastSavedRecordCount of a newer trip', async () => {
  const { ctx } = loadAppContext();
  const logger = vm.runInContext('new TripLogger()', ctx);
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

// 19. releaseActuatorControl не шлёт 2101 с чужим заголовком при visibilityState === hidden
test('ItelmaM73Protocol releaseActuatorControl skips 2101 when document is hidden', async () => {
  const { ctx, doc } = loadAppContext();
  doc.visibilityState = 'hidden';
  const elm = makeFakeElm(async (cmd) => {
    if (cmd === '304200') return '704200';
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73.isInitialized = true;
  const ok = await m73.releaseActuatorControl('42');
  assert.strictEqual(ok, true);
  const cmds = elm.sent.map(s => s.cmd);
  assert.ok(!cmds.includes('2101') && !cmds.includes('21011'), 'must NOT send 2101 while hidden with un-restored AT SH 83');
  assert.strictEqual(m73._busConfigDirty, true, '_busConfigDirty must stay true until visible restore');
});

// 20. handleDisconnectedState завершает очистку UI даже при ошибке stopLogging()
test('M73Application handleDisconnectedState completes UI cleanup if stopLogging throws', async () => {
  const { app } = makeTestApp();
  app.logger.isRecording = true;
  app.stopLogging = async () => { throw new Error('IDB quota exceeded'); };
  app._saveRawLogSnapshot = async () => { throw new Error('IDB unavailable'); };
  app.btnConnect.classList.add('connected');
  app.btnConnectText.textContent = 'Отключить';

  await app.handleDisconnectedState();
  assert.strictEqual(app.btnConnect.classList.contains('connected'), false, 'connected class must be removed');
  assert.strictEqual(app.btnConnectText.textContent, 'Подключить', 'button label must reset to Подключить');
});

// 21. updateAdcUI / evaluateAdcHealth защищены от NaN и не красят прогрев ДК1 в warn
test('M73Application ADC UI prevents NaN and shows info Прогрев for cold engine O2', () => {
  const { app, getOrCreateEl } = makeTestApp();
  app.updateAdcUI({ adc: { maf: undefined, tps: NaN, temp: null, o2: undefined, volt: undefined } });
  assert.strictEqual(getOrCreateEl('adcMaf').textContent, '—');
  assert.strictEqual(getOrCreateEl('adcThrottle').textContent, '—');
  assert.strictEqual(getOrCreateEl('adcVolt').textContent, '—');
  assert.ok(!getOrCreateEl('healthAdcMaf').className.includes('danger'), 'undefined MAF must not show danger');

  // Холодный заведённый двигатель (40°C, !o2Ready), ДК1 = 0.45 В -> info «Прогрев»
  app.m73._lastFrame2101At = Date.now();
  app.m73.latestData = { rpm: 1100, temp: 40, flags: { idle: true, o2Ready: false, fuelCut: false } };
  app.evaluateAdcHealth({ adc: { maf: 1.4, tps: 0.5, temp: 2.5, o2: 0.45, o2_2: 0.45, volt: 14.2 } });
  assert.ok(getOrCreateEl('healthAdcO2').className.includes('badge-health-info'), 'cold O2 ref voltage must be info, not warn');
  assert.ok(getOrCreateEl('healthAdcO2_2').className.includes('badge-health-info'), 'cold O2_2 ref voltage must be info, not warn');
});

// 22. Elm327BLE не залипает в _forceWriteWithResponse на разовом сбое
test('Elm327BLE _writePayload switches permanently only after 3 failures or NotSupportedError', async () => {
  const { ctx } = loadAppContext();
  const elm = new ctx.Elm327BLE();
  elm.isConnected = true;
  let failOnce = true;
  const txChar = {
    properties: { writeWithoutResponse: true, write: true },
    async writeValueWithoutResponse() {
      if (failOnce) {
        failOnce = false;
        throw new Error('Transient GATT busy');
      }
    },
    async writeValueWithResponse() {}
  };
  elm.txCharacteristic = txChar;
  await elm._writePayload(txChar, new Uint8Array([0x32, 0x31, 0x0d]), elm._connGen, '2101');
  assert.strictEqual(elm._forceWriteWithResponse, false, 'single transient error must not stick _forceWriteWithResponse');
  assert.strictEqual(elm._writeNoRespFailures, 1);

  // Следующая успешная запись сбрасывает счётчик
  await elm._writePayload(txChar, new Uint8Array([0x32, 0x31, 0x0d]), elm._connGen, '2101');
  assert.strictEqual(elm._writeNoRespFailures, 0);

  // NotSupportedError переключает сразу
  txChar.writeValueWithoutResponse = async () => {
    const err = new Error('Not supported');
    err.name = 'NotSupportedError';
    throw err;
  };
  await elm._writePayload(txChar, new Uint8Array([0x32, 0x31, 0x0d]), elm._connGen, '2101');
  assert.strictEqual(elm._forceWriteWithResponse, true);
});

// 23. clearDtcCodes разделяет отсутствие ответа (throw) и явный отказ 7F (false)
test('ItelmaM73Protocol clearDtcCodes throws on NO DATA and returns false on 7F', async () => {
  const { ctx } = loadAppContext();
  let mode = 'nodata';
  const elm = makeFakeElm(async (cmd) => {
    if (cmd === '14FF00') return mode === 'nodata' ? 'NO DATA' : '7F 14 22';
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  await assert.rejects(() => m73.clearDtcCodes(), /Нет ответа от ЭБУ/);

  mode = 'reject';
  const res = await m73.clearDtcCodes();
  assert.strictEqual(res, false);
});

// 24. handleWindowFocus при hidden не запускает реконнект раньше visibilitychange
test('M73Application handleWindowFocus defers reconnect while document is hidden', async () => {
  const { app, doc } = makeTestApp();
  app.shouldBeConnected = true;
  app.elm.isConnected = false;
  doc.visibilityState = 'hidden';
  let reconnCalls = 0;
  app.performSilentReconnect = async () => { reconnCalls++; };

  await app.handleWindowFocus();
  assert.strictEqual(reconnCalls, 0, 'must not start reconnect while still hidden');
  assert.strictEqual(app.needsReconnectOnVisible, true, 'must arm needsReconnectOnVisible');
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

// 26. _finishBusy не вклинивает _pendingReleases и _pollLoop во время активного реконнекта
test('M73Application _finishBusy does not touch bus or start polling during isReconnecting', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.m73.elm = app.elm;
  app.m73.isInitialized = false;
  app.isReconnecting = true;
  app.isActuatorBusy = true;
  app._pendingReleases.add('42');

  let pollingStarted = 0;
  app.startContinuousPolling = () => { pollingStarted++; };

  await app._finishBusy(true);
  assert.strictEqual(app.isActuatorBusy, false);
  assert.strictEqual(app.elm.sent.length, 0, 'must NOT send release commands during reconnect');
  assert.strictEqual(pollingStarted, 0, 'must NOT start polling during reconnect');
});

// 27. Очередь showAlert() поверх открытого showConfirm()
test('M73Application queues showAlert while showConfirm is open and shows it after close', async () => {
  const env = loadAppContext();
  const app = vm.runInContext('new M73Application()', env.ctx);
  const confirmPromise = app.showConfirm('Подтвердить действие?');
  assert.strictEqual(app._confirmMode, 'confirm');

  let alertResolved = false;
  const alertPromise = app.showAlert('Важное уведомление').then(() => { alertResolved = true; });
  assert.strictEqual(app._alertQueue.length, 1, 'alert must be queued while confirm is open');
  assert.strictEqual(alertResolved, false);

  // Закрываем confirm -> автоматически открывается отложенный alert
  app._closeConfirm(false);
  assert.strictEqual(await confirmPromise, false);
  assert.strictEqual(app._confirmMode, 'alert');
  assert.strictEqual(app.confirmDialogMessage.textContent, 'Важное уведомление');

  app._closeConfirm(true);
  await alertPromise;
  assert.strictEqual(alertResolved, true);
});

// 28. Ручные AT IIA / AT SW помечают _terminalNeedsFullReinit
test('M73Application marks _terminalNeedsFullReinit on manual AT IIA and AT SW commands', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  for (const cmd of ['AT IIA 10', 'AT SW 92']) {
    app._terminalNeedsFullReinit = false;
    app.terminalInput.value = cmd;
    await app.sendManualCommand();
    assert.strictEqual(app._terminalNeedsFullReinit, true, `${cmd} must set _terminalNeedsFullReinit`);
  }
});

// 29. Elm327BLE._resetActiveState(null, true) всегда reject'ит висящий activeRejecter (нет deadlock)
test('Elm327BLE _resetActiveState rejects pending command even when rejectMsg is null', async () => {
  const { ctx } = loadAppContext();
  const elm = new ctx.Elm327BLE();
  let rejectedErr = null;
  const pendingPromise = new Promise((resolve, reject) => {
    elm.activeResolver = resolve;
    elm.activeRejecter = reject;
  }).catch((err) => { rejectedErr = err; });

  elm._resetActiveState(null, true);
  await pendingPromise;
  assert.ok(rejectedErr instanceof ctx.Error, 'activeRejecter must be called even if rejectMsg is null');
  assert.strictEqual(elm.activeRejecter, null);
  assert.strictEqual(elm.activeResolver, null);
});

// 30. Elm327BLE _writePayload не переключается на writeWithResponse если props.write === false
test('Elm327BLE _writePayload respects missing properties.write and does not set _forceWriteWithResponse', async () => {
  const { ctx } = loadAppContext();
  const elm = new ctx.Elm327BLE();
  elm.isConnected = true;
  let withRespCalled = 0;
  const txChar = {
    properties: { writeWithoutResponse: true, write: false },
    async writeValueWithoutResponse() {
      throw new Error('GATT busy');
    },
    async writeValueWithResponse() {
      withRespCalled++;
    }
  };
  elm.txCharacteristic = txChar;
  await assert.rejects(
    () => elm._writePayload(txChar, new Uint8Array([0x32, 0x31, 0x0d]), elm._connGen, '2101'),
    /GATT busy/
  );
  assert.strictEqual(withRespCalled, 0, 'must NOT call writeValueWithResponse when props.write === false');
  assert.strictEqual(elm._forceWriteWithResponse, false, 'must NOT stick _forceWriteWithResponse without props.write');
});

// 31. resetWithInit возвращает uncertain даже если send(1101) синхронно уронил GATT и сбросил isInitialized
test('ItelmaM73Protocol resetWithInit returns uncertain when BLE disconnects during 1101', async () => {
  const { ctx } = loadAppContext();
  const m73Holder = { m73: null };
  const elm = makeFakeElm(async (cmd) => {
    if (cmd === '1101') {
      // Имитируем синхронный разрыв BLE до reject из send()
      elm.isConnected = false;
      m73Holder.m73.isInitialized = false;
      throw new Error('Соединение Bluetooth разорвано');
    }
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73Holder.m73 = m73;
  m73.isInitialized = true;

  const status = await m73.resetWithInit();
  assert.strictEqual(status, 'uncertain', 'resetWithInit must return uncertain after 1101 was sent');
});

// 32. restoreBusConfig проверяет OK, восстанавливает AT AT 2 и сбрасывает _regulatorBusActive даже при hidden
test('ItelmaM73Protocol restoreBusConfig checks OK, restores AT AT 2, and clears _regulatorBusActive when hidden', async () => {
  const { ctx, doc } = loadAppContext();
  doc.visibilityState = 'hidden';
  const elm = makeFakeElm(async () => 'OK');
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73._busConfigDirty = true;
  m73._regulatorBusActive = true;

  const hiddenRes = await m73.restoreBusConfig();
  assert.strictEqual(hiddenRes, false);
  assert.strictEqual(m73._regulatorBusActive, false, '_regulatorBusActive must clear even when hidden');
  assert.strictEqual(m73._busConfigDirty, true);

  // При visible, если AT SH вернул ?, _busConfigDirty остаётся true
  doc.visibilityState = 'visible';
  let badAtSh = true;
  elm.send = async (cmd) => {
    elm.sent.push({ cmd });
    if (badAtSh && cmd === 'AT SH 81 10 F1') return '?';
    return 'OK';
  };
  const badRes = await m73.restoreBusConfig();
  assert.strictEqual(badRes, false);
  assert.strictEqual(m73._busConfigDirty, true, '_busConfigDirty must stay true when AT SH returns ?');

  badAtSh = false;
  elm.sent.length = 0;
  const okRes = await m73.restoreBusConfig();
  assert.strictEqual(okRes, true);
  assert.strictEqual(m73._busConfigDirty, false);
  const cmds = elm.sent.map(s => s.cmd);
  assert.ok(cmds.includes('AT SH 81 10 F1') && cmds.includes('AT AT 2') && cmds.includes('AT ST 10'));
});

// 33. _stripPending78 вырезает только ведущий 7F1878, не трогая байты 7F1878 внутри полезной нагрузки
test('ItelmaM73Protocol _stripPending78 only strips leading pending frames', () => {
  const { ctx } = loadAppContext();
  const m73 = new ctx.ItelmaM73Protocol(makeFakeElm());
  const cleaned = m73._stripPending78('7F18787F187858017F1878', '18');
  assert.strictEqual(cleaned, '58017F1878', 'interior 7F1878 payload bytes must be preserved');
});

// 34. runActuatorTest возвращает false при досрочной отмене и пробует 4-байтный 30<ID>0000 при 7F на 30<ID>00
test('ItelmaM73Protocol runActuatorTest returns false on abort and retries 4-byte 30<ID>0000 on 7F', async () => {
  const { ctx } = loadAppContext();
  const m73Holder = { m73: null };
  const elm = makeFakeElm(async (cmd) => {
    if (cmd === '300A01') return '700A01';
    if (cmd === '300A06FF') {
      // Отмена приходит прямо во время активного теста (после включения механизма)
      m73Holder.m73._abortActuatorTest = true;
      return '700A06FF';
    }
    if (cmd === '300A0600') return '700A0600';
    if (cmd === '300A00') return '7F3013';
    if (cmd === '300A0000') return '700A0000';
    return 'OK';
  });
  const m73 = new ctx.ItelmaM73Protocol(elm);
  m73Holder.m73 = m73;
  m73.delay = async () => {};
  m73.isInitialized = true;

  const completed = await m73.runActuatorTest('fan1_on');
  assert.strictEqual(completed, false, 'runActuatorTest must return false when aborted');
  const cmds = elm.sent.map(s => s.cmd);
  assert.ok(cmds.includes('300A0600'), 'must still send 300A0600 shutdown on abort');
  assert.ok(cmds.includes('300A00') && cmds.includes('300A0000'), 'must fallback to 4-byte 300A0000 after 7F');
});

// 35. releaseRegulator другого ключа не выставляет _cancelRegulatorRequested при активном другом регуляторе
test('M73Application releaseRegulator for inactive key does not cancel a different active regulator', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.isActuatorBusy = true;
  app.activeRegulator = { key: 'idleRpm', idHex: '42', rawByte: 88 };
  app._cancelRegulatorRequested = false;

  await app.releaseRegulator('rxx');
  assert.strictEqual(app._cancelRegulatorRequested, false, 'releasing rxx must not cancel active idleRpm');
  assert.strictEqual(app._pendingReleases.size, 0);
});

// 36. _reinitAfterTerminal при ошибке всё равно перезапускает polling (forceRestartPolling)
test('M73Application _reinitAfterTerminal restarts polling even when initEcu fails', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.m73.elm = app.elm;
  app.m73.initEcu = async () => false;
  app.isPolling = false;
  app.shouldBeConnected = true;

  let pollingStarted = 0;
  app.startContinuousPolling = () => { pollingStarted++; };

  await app._reinitAfterTerminal();
  assert.strictEqual(pollingStarted, 1, 'polling must restart on failed terminal reinit so auto-recovery works');
});

// 37. _alertQueue не затирается, когда showConfirm вытесняет открытый alert
test('M73Application showConfirm displacing an open alert preserves subsequent queued alerts', async () => {
  const env = loadAppContext();
  const app = vm.runInContext('new M73Application()', env.ctx);

  const a1 = app.showAlert('Alert 1');
  const a2 = app.showAlert('Alert 2');
  assert.strictEqual(app._confirmMode, 'alert');
  assert.strictEqual(app._alertQueue.length, 1);

  const c1 = app.showConfirm('Confirm 1');
  await a1;
  assert.strictEqual(app._confirmMode, 'confirm');
  assert.strictEqual(app.confirmDialogMessage.textContent, 'Confirm 1');
  assert.strictEqual(app._alertQueue.length, 1, 'Alert 2 must stay queued instead of replacing Confirm 1');

  app._closeConfirm(true);
  assert.strictEqual(await c1, true);
  assert.strictEqual(app._confirmMode, 'alert');
  assert.strictEqual(app.confirmDialogMessage.textContent, 'Alert 2');

  app._closeConfirm(true);
  await a2;
});

// 38. Гонка TripLogger.retrySaveUnsaved не портит состояние новой поездки
test('TripLogger retrySaveUnsaved does not overwrite state if a newer trip started during save', async () => {
  const { ctx } = loadAppContext();
  const logger = vm.runInContext('new TripLogger()', ctx);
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

// 40. DashboardWidgetManager._loadSavedLayout защищён от битого JSON ([null]) и toggleOscPause сбрасывает _lastPointTime
test('DashboardWidgetManager ignores corrupt layout array and resets _lastPointTime on unpause', () => {
  const { ctx, win, getOrCreateEl, makeElement } = loadAppContext();
  const grid = getOrCreateEl('dashboardGrid');
  const w1 = makeElement('w1');
  w1.setAttribute('data-widget-id', 'maf');
  const w2 = makeElement('w2');
  w2.setAttribute('data-widget-id', 'logger-card');
  grid.appendChild(w1);
  grid.appendChild(w2);
  grid.querySelectorAll = (sel) => sel === '.dashboard-widget' ? [w1, w2] : [];

  const mgr = new ctx.DashboardWidgetManager(null);
  mgr.container = grid;
  win.localStorage.setItem(mgr.storageKey, JSON.stringify([null, { id: 'nonexistent-widget' }]));
  mgr._loadSavedLayout();
  assert.strictEqual(w1.isConnected, true, 'corrupt layout must NOT remove standard widgets');
  assert.strictEqual(win.localStorage.getItem(mgr.storageKey), null, 'corrupt layout entry must be cleared');

  // toggleOscPause сбрасывает _lastPointTime при снятии паузы
  mgr.isOscPaused = true;
  mgr._lastPointTime = 12345;
  mgr.drawOscilloscope = () => {};
  mgr.ensureOscLoop = () => {};
  mgr.toggleOscPause();
  assert.strictEqual(mgr.isOscPaused, false);
  assert.strictEqual(mgr._lastPointTime, 0, 'unpausing oscilloscope must reset _lastPointTime');
});

// 41. Виброустойчивый тап по кнопке «Штатно (ЭБУ)»: срабатывает на pointerup (<= 18px), дедуплицирует click, игнорирует скролл
test('M73Application touch tap handler fires releaseRegulator on <=18px jitter, dedups click, ignores scroll', () => {
  const { app, listeners, makeElement } = makeTestApp();
  const relCalls = [];
  app.releaseRegulator = (key) => relCalls.push(key);

  const btn = makeElement('btnRelIdle');
  btn.setAttribute('data-reg-release', 'idleRpm');
  btn.closest = (sel) => sel.includes('data-reg-release') ? btn : null;

  const fire = (type, ev) => (listeners.document.get(type) || []).forEach(fn => fn(ev));

  // 1) Тап со сдвигом 12px (вибрация на заведённом двигателе) -> срабатывает сразу на pointerup без click
  fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200, target: btn });
  fire('pointerup', { pointerType: 'touch', pointerId: 1, clientX: 109, clientY: 208, target: btn });
  assert.deepStrictEqual(relCalls, ['idleRpm'], 'touch tap with 12px jitter must trigger releaseRegulator immediately');

  // 2) Последующий синтетический click от браузера в пределах 550 мс дедуплицируется
  fire('click', { target: btn });
  assert.deepStrictEqual(relCalls, ['idleRpm'], 'trailing synthetic click must be deduplicated');

  // 3) Свайп/скролл (>18px) НЕ должен вызывать releaseRegulator
  fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 200, target: btn });
  fire('pointerup', { pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 235, target: btn });
  assert.deepStrictEqual(relCalls, ['idleRpm'], 'scroll gesture (>18px) must NOT trigger releaseRegulator');
});

// 42. AT AT 0 отправляется перед AT ST 40 в _tryFastKlineReinit, setActuatorSetpoint и releaseActuatorControl
test('AT AT 0 is sent before AT ST 40 in _tryFastKlineReinit, setActuatorSetpoint, and releaseActuatorControl', async () => {
  const { app } = makeTestApp();
  const frameHex = buildSample6101Hex();
  app.isPolling = true;
  app.elm = makeFakeElm(async (cmd) => {
    if (cmd === 'ATFI') return 'BUS INIT: OK';
    if (cmd === '2101' || cmd === '21011') return frameHex;
    if (cmd === '30420764') return '70420764';
    if (cmd === '304200') return '70420064';
    return 'OK';
  });
  app.m73.elm = app.elm;
  app.m73.isInitialized = true;

  await app._tryFastKlineReinit('bg-resume');
  const reinitCmds = app.elm.sent.map(s => s.cmd);
  assert.ok(reinitCmds.indexOf('AT AT 0') >= 0 && reinitCmds.indexOf('AT AT 0') < reinitCmds.indexOf('ATFI'), '_tryFastKlineReinit must send AT AT 0 before ATFI');

  app.elm.sent.length = 0;
  app.m73._regulatorBusActive = false;
  await app.m73.setActuatorSetpoint('42', 0x64, { keepBusConfig: true });
  const setCmds = app.elm.sent.map(s => s.cmd);
  assert.ok(setCmds.indexOf('AT AT 0') >= 0 && setCmds.indexOf('AT AT 0') < setCmds.indexOf('AT ST 40'), 'setActuatorSetpoint must send AT AT 0 before AT ST 40');

  app.elm.sent.length = 0;
  app.m73._regulatorBusActive = false;
  await app.m73.releaseActuatorControl('42');
  const relCmds = app.elm.sent.map(s => s.cmd);
  assert.ok(relCmds.indexOf('AT AT 0') >= 0 && relCmds.indexOf('AT AT 0') < relCmds.indexOf('AT ST 40'), 'releaseActuatorControl must send AT AT 0 before AT ST 40');
});

function makeMockCapacitor(overrides = {}) {
  const calls = [];
  const listeners = new Map();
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

  // Экспорт CSV и RawCommandLogger.shareOrDownloadText идут в M73Ble.saveAndShareFile
  app.logger.start();
  const parsed = app.m73.parseFrame2101(buildSample6101Hex());
  app.logger.addPoint(parsed, { timestampMs: app.logger.startWallTime + 100, intervalMs: 25, skipCadence: true });
  await app.logger.exportToCsv();

  const csvCall = mock.calls.find(([fn]) => fn === 'saveAndShareFile');
  assert.ok(csvCall, 'exportToCsv must call M73Ble.saveAndShareFile in native mode');
  const decodedCsv = Buffer.from(csvCall[1].base64Data, 'base64').toString('utf8');
  assert.ok(decodedCsv.includes('Обороты') && decodedCsv.includes('840'), 'CSV base64 payload must contain headers and telemetry');

  mock.calls.length = 0;
  app.rawLogger.record('info', 'TEST_RAW_LINE');
  await app.rawLogger.shareOrDownloadText('TEST_LOG_BODY', 'test_raw.txt');
  const txtCall = mock.calls.find(([fn]) => fn === 'saveAndShareFile');
  assert.ok(txtCall && txtCall[1].fileName === 'test_raw.txt', 'RawCommandLogger must call saveAndShareFile');
  assert.strictEqual(Buffer.from(txtCall[1].base64Data, 'base64').toString('utf8'), '\uFEFFTEST_LOG_BODY');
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

// 47. CLI-скрипты scripts/prepare-ios.mjs и scripts/update-source-json.mjs (ESM, Info.plist, SHA256/size)
test('scripts/prepare-ios.mjs and scripts/update-source-json.mjs work end-to-end in temp dir', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm73-ios-scripts-'));
  try {
    const outWww = path.join(tmpDir, 'www');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-ios.mjs'), '--out-dir', outWww], { stdio: 'pipe' });
    assert.ok(fs.existsSync(path.join(outWww, 'index.html')), 'www/index.html must be copied');
    assert.ok(fs.existsSync(path.join(outWww, 'src', 'native-ble.js')), 'www/src/native-ble.js must be copied');
    assert.ok(!fs.existsSync(path.join(outWww, 'sw.js')), 'www/sw.js must NOT be copied to native bundle');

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

    execFileSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'prepare-ios.mjs'), '--post-sync', '--ios-dir', path.join(tmpDir, 'ios'), '--version', '57.5', '--build', '7'],
      { stdio: 'pipe' }
    );
    const plistOut = fs.readFileSync(path.join(fakeIosAppDir, 'Info.plist'), 'utf8');
    assert.ok(plistOut.includes('<string>bluetooth-central</string>'), 'Info.plist must include bluetooth-central');
    assert.ok(plistOut.includes('<string>audio</string>'), 'Info.plist must include audio');
    assert.ok(plistOut.includes('<key>NSBluetoothAlwaysUsageDescription</key>'), 'Info.plist must include NSBluetoothAlwaysUsageDescription');
    assert.ok(plistOut.includes('<key>UIFileSharingEnabled</key>\n\t<true/>'), 'Info.plist must enable UIFileSharingEnabled');
    assert.ok(plistOut.includes('<key>CFBundleDisplayName</key>\n\t<string>CarLab</string>'), 'Info.plist must set ASCII CFBundleDisplayName');
    assert.ok(plistOut.includes('<key>CFBundleName</key>\n\t<string>CarLab</string>'), 'Info.plist must set ASCII CFBundleName');
    assert.ok(plistOut.includes('<string>57.5</string>') && plistOut.includes('<string>7</string>'), 'Info.plist must update version and build');

    const fakeIpa = path.join(tmpDir, 'CarLab-v58.0-unsigned.ipa');
    const ipaBytes = Buffer.from('FAKE_IPA_BINARY_PAYLOAD_V57');
    fs.writeFileSync(fakeIpa, ipaBytes);
    const expectedSha = crypto.createHash('sha256').update(ipaBytes).digest('hex');

    const tmpSource = path.join(tmpDir, 'source.json');
    fs.copyFileSync(path.join(ROOT, 'source.json'), tmpSource);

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

  // Режим Евро-2 скрывает ДК2 и нагреватель ДК2
  app.isEuro2Mode = true;
  app._applyEuro2ModeUI();
  assert.strictEqual(app.rowAdcO2_2.hidden, true, 'Euro-2 mode must hide rowAdcO2_2');
  assert.strictEqual(app.rowAdcO2Resist2.hidden, true, 'Euro-2 mode must hide rowAdcO2Resist2');
  assert.ok(app.rowAdcO2_2.classList.contains('adc-row-muted'));
  app.isEuro2Mode = false;
  app._applyEuro2ModeUI();
  assert.strictEqual(app.rowAdcO2_2.hidden, false, 'Non-Euro-2 mode must unhide rowAdcO2_2');
});

// 49. v57.4: Монохромный док, полировка осциллографа/виджетов/терминала, тост (.visible) и режим уведомлений (confirmDialogMono)
test('v57.4 UI polish: monochrome dock, SVG resize, toast, alert monoText, and purge unit format', async () => {
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const widgetsSrc = fs.readFileSync(path.join(ROOT, 'src', 'dashboard-widgets.js'), 'utf8');

  assert.ok(!cssSrc.includes('.dock-glider::after'), 'Monochrome dock must remove .dock-glider::after blue indicator');
  assert.ok(cssSrc.includes('.app-toast.visible'), 'styles.css must define .app-toast.visible matching showToast()');
  assert.ok(cssSrc.includes('word-break: normal;') && cssSrc.includes('overflow-wrap: anywhere;'), 'Terminal must wrap cleanly without break-all');
  assert.ok(!widgetsSrc.includes("'⤢'"), 'Jiggle resize button must use crisp SVG instead of ⤢ glyph');
  assert.ok(
    htmlSrc.includes('<option value="o2Volt">Лямбда 1</option>') &&
    htmlSrc.includes('<option value="rpm">Обороты</option>') &&
    htmlSrc.includes('<option value="duty">Форсунки %</option>') &&
    !htmlSrc.includes('>RPM</option>') &&
    !htmlSrc.includes('>Duty %</option>'),
    'Mini oscilloscope widget select must use user-friendly Russian labels without RPM/Duty %'
  );
  assert.ok(htmlSrc.includes('id="confirmDialogMono" class="confirm-modal-mono" hidden'), 'confirmDialogMono must use hidden attribute instead of inline display:none');
  assert.ok(!htmlSrc.includes('id="confirmDialogMono" class="confirm-modal-mono" style="display: none;"'), 'confirmDialogMono must not use inline display:none');

  const { app, getOrCreateEl } = makeTestApp();
  app.showToast('Тестовое уведомление', 1000);
  const toastEl = getOrCreateEl('appToast');
  assert.strictEqual(toastEl.textContent, 'Тестовое уведомление');
  assert.ok(toastEl.classList.contains('visible'), 'showToast must mark #appToast visible');
  if (app._toastTimer) {
    clearTimeout(app._toastTimer);
    app._toastTimer = null;
  }

  app.regulatorValues.purge = 20;
  app.adjustRegulator('purge', 10);
  assert.strictEqual(getOrCreateEl('regValPurge').textContent, '30%', 'Purge unit % must have no space before %');

  const modalEnv = loadAppContext();
  const modalApp = vm.runInContext('new M73Application()', modalEnv.ctx);
  const alertPromise = modalApp.showAlert('Тело', { title: 'О программе', monoText: 'Bundle ID: io.test.m73' });
  const modalEl = modalEnv.getOrCreateEl('modalConfirmDialog');
  const monoEl = modalEnv.getOrCreateEl('confirmDialogMono');
  assert.ok(modalEl.classList.contains('is-alert-mode'), 'showAlert must toggle is-alert-mode');
  assert.strictEqual(monoEl.hidden, false);
  assert.strictEqual(monoEl.textContent, 'Bundle ID: io.test.m73');
  modalApp._closeConfirm(true);
  await alertPromise;

  const confirmPromise = modalApp.showConfirm('Подтвердить?');
  assert.strictEqual(modalEl.classList.contains('is-alert-mode'), false, 'showConfirm must clear is-alert-mode');
  assert.strictEqual(monoEl.hidden, true);
  modalApp._closeConfirm(false);
  await confirmPromise;
});

// 50. v57.5: Кросс-проверка DOM ID/CSS-классов, безопасность GitHub Actions и Swift BLE контракты
test('v57.5 static integrity: DOM IDs, CSS classes, CI injection guard, and Swift handoff safety', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
  const widgetsSrc = fs.readFileSync(path.join(ROOT, 'src', 'dashboard-widgets.js'), 'utf8');
  const ciSrc = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ios-release.yml'), 'utf8');
  const transportSwift = fs.readFileSync(
    path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BleTransportManager.swift'),
    'utf8'
  );
  const pollerSwift = fs.readFileSync(
    path.join(ROOT, 'native', 'm73-ble-plugin', 'ios', 'Sources', 'M73BlePlugin', 'BackgroundPoller.swift'),
    'utf8'
  );

  const htmlIds = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), m => m[1]));
  for (const [fname, src] of [['app.js', appSrc], ['dashboard-widgets.js', widgetsSrc]]) {
    for (const m of src.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      assert.ok(htmlIds.has(m[1]), `${fname} references missing DOM id #${m[1]}`);
    }
    for (const m of src.matchAll(/classList\.(?:add|remove|toggle|contains)\(\s*['"]([^'"]+)['"]/g)) {
      const cls = m[1];
      const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const inCss = new RegExp(`\\.${escaped}(?![\\w-])`).test(css);
      const inHtml = new RegExp(`class="[^"]*\\b${escaped}\\b`).test(html);
      assert.ok(inCss || inHtml, `${fname} toggles unknown CSS class .${cls}`);
    }
  }

  assert.ok(!/RAW_VER="\$\{\{\s*inputs\.version/.test(ciSrc), 'CI must not interpolate inputs.version directly in bash');
  assert.ok(!/--version "\$\{\{\s*steps\.meta/.test(ciSrc), 'CI must pass steps.meta outputs via env:');
  assert.ok(ciSrc.includes('publish-ios-release:'), 'CI must isolate contents:write in publish-ios-release job');
  assert.ok(ciSrc.includes('Payload/App.app/public/index.html') && ciSrc.includes('Payload/App.app/public/sw.js'), 'CI must verify .ipa web assets');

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
  const pDismiss = app._checkPendingNativeBackgroundLogs();
  for (let i = 0; i < 20 && !app._confirmResolve; i++) await Promise.resolve();
  assert.ok(app._confirmResolve, 'showConfirm must be open for crash recovery dismiss test');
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
  for (let i = 0; i < 20 && !app._confirmResolve; i++) await Promise.resolve();
  assert.ok(app._confirmResolve, 'showConfirm must be open for crash recovery restore test');
  app._closeConfirm(true, { explicitCancel: false });
  await pRestore;
  assert.strictEqual(app.m73.latestData.rpm, 3200, 'Crash recovery must NOT overwrite live m73.latestData');
  assert.ok(savedTripCall && savedTripCall.count === 1, 'Crash recovery must save recovered frame');
  const bgEv = app.rawLogger.getTail(20).find(e => e.msg && e.msg.includes('NATIVE_BG_POLL_FAIL'));
  assert.ok(bgEv && bgEv.ts === 1700001000500, 'Recovered [BG] event must preserve original timestampMs');
  // Закрываем итоговый alert
  app._closeConfirm(true);
});

// 52. v57.5: TripStorage UnknownError retry, монотонность NTP в TripLogger и защита sw.js от captive-портала/редиректов
test('v57.5 storage & SW hardening: UnknownError retry, NTP monotonic elapsedSec, captive portal reject, and cleanRedirectedResponse headers', async () => {
  const { ctx } = loadAppContext();
  const storage = vm.runInContext('new TripStorage()', ctx);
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

  // Тестируем функции sw.js в изолированном VM-контексте
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  class FakeHeaders {
    constructor(init = {}) {
      this._m = new Map();
      if (init instanceof FakeHeaders) {
        init._m.forEach((v, k) => this._m.set(k, v));
      } else {
        Object.entries(init).forEach(([k, v]) => this._m.set(k.toLowerCase(), v));
      }
    }
    get(k) { return this._m.get(k.toLowerCase()) || null; }
    delete(k) { this._m.delete(k.toLowerCase()); }
    has(k) { return this._m.has(k.toLowerCase()); }
  }
  class FakeResponse {
    constructor(body, opts = {}) {
      this.body = body;
      this.status = opts.status || 200;
      this.statusText = opts.statusText || 'OK';
      this.headers = opts.headers instanceof FakeHeaders ? opts.headers : new FakeHeaders(opts.headers);
      this.redirected = Boolean(opts.redirected);
    }
    async arrayBuffer() { return new ArrayBuffer(4); }
  }
  const swCtx = vm.createContext({
    self: {
      location: { origin: 'https://example.com' },
      addEventListener() {},
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() }
    },
    Headers: FakeHeaders,
    Response: FakeResponse,
    Request: class {},
    URL,
    caches: {},
    fetch: async () => new FakeResponse('', { status: 200 }),
    console
  });
  vm.runInContext(swSrc, swCtx, { filename: 'sw.js' });

  const captiveHtml = new FakeResponse('<html>Login</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const validJs = new FakeResponse('console.log(1)', { status: 200, headers: { 'content-type': 'application/javascript' } });
  assert.strictEqual(swCtx.isValidResponseForUrl('./app.js?v=57.5', captiveHtml), false, 'SW must reject captive portal text/html for .js');
  assert.strictEqual(swCtx.isValidResponseForUrl('./app.js?v=57.5', validJs), true, 'SW must accept application/javascript for .js');

  const redirectedGzip = new FakeResponse('<html></html>', {
    status: 200,
    redirected: true,
    headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', 'content-length': '123' }
  });
  const cleaned = await swCtx.cleanRedirectedResponse(redirectedGzip);
  assert.strictEqual(cleaned.headers.has('content-encoding'), false, 'cleanRedirectedResponse must strip content-encoding');
  assert.strictEqual(cleaned.headers.has('content-length'), false, 'cleanRedirectedResponse must strip content-length');
});

// 53. v57.5: Остановка RAF осциллографа при _lastPointTime===0, безопасный Info.plist upsert и дедупликация source.json по downloadURL
test('v57.5 widgets & iOS scripts: osc RAF stops without stream, Info.plist upsert handles nested dict & $&, source.json deduplicates downloadURL', async () => {
  const { app, win, getOrCreateEl } = makeTestApp();
  let rafCount = 0;
  let lastCb = null;
  win.requestAnimationFrame = (cb) => { rafCount++; lastCb = cb; return rafCount; };
  const dash = getOrCreateEl('tab-dashboard');
  dash.classList.add('active');
  getOrCreateEl('canvasO2');

  const wm = app.widgetManager;
  wm.oscHistory = [0.2, 0.7];
  wm.isOscPaused = false;
  wm._lastPointTime = 0;
  wm.drawOscilloscope = () => {};
  wm.ensureOscLoop();
  assert.strictEqual(rafCount, 1);
  lastCb(performance.now());
  assert.strictEqual(rafCount, 1, 'ensureOscLoop must NOT reschedule RAF infinitely when _lastPointTime === 0');
  assert.strictEqual(wm._oscAnimId, null);

  // Проверка patchInfoPlistXml (вложенный dict + $& + самозакрывающийся тег) и updateSourceJson (downloadURL dedup)
  const { patchInfoPlistXml } = await import(require('url').pathToFileURL(path.join(ROOT, 'scripts', 'prepare-ios.mjs')).href);
  const { updateSourceJson } = await import(require('url').pathToFileURL(path.join(ROOT, 'scripts', 'update-source-json.mjs')).href);

  const samplePlist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>CFBundleURLTypes</key>',
    '\t<array>',
    '\t\t<dict>',
    '\t\t\t<key>CFBundleName</key>',
    '\t\t\t<string>NestedKeepMe</string>',
    '\t\t</dict>',
    '\t</array>',
    '\t<key>CFBundleShortVersionString</key>',
    '\t<string/>',
    '</dict>',
    '</plist>'
  ].join('\n');
  const patched = patchInfoPlistXml(samplePlist, { version: '57.5', build: '11' });
  assert.ok(patched.includes('<string>NestedKeepMe</string>'), 'upsertPlistEntry must NOT overwrite nested dict CFBundleName');
  assert.ok(patched.includes('<key>CFBundleName</key>\n\t<string>CarLab</string>'), 'Root CFBundleName must be added');
  assert.ok(patched.includes('<key>CFBundleShortVersionString</key>\n\t<string>57.5</string>'), 'Self-closing <string/> must be replaced cleanly');
  assert.ok(!patched.includes('\t\t<array>'), 'Multi-line UIBackgroundModes must not have doubled tab indent');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm73-source-dedup-'));
  try {
    const fakeIpa = path.join(tmpDir, 'test.ipa');
    fs.writeFileSync(fakeIpa, Buffer.from('IPA_V1'));
    const tmpSource = path.join(tmpDir, 'source.json');
    fs.copyFileSync(path.join(ROOT, 'source.json'), tmpSource);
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
  const logger = vm.runInContext('new TripLogger()', envAdc.ctx);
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
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-android.mjs'), '--out-dir', outWww], { stdio: 'pipe' });
    assert.ok(fs.existsSync(path.join(outWww, 'index.html')), 'www/index.html must be copied');
    assert.ok(fs.existsSync(path.join(outWww, 'src', 'native-ble.js')), 'www/src/native-ble.js must be copied');
    assert.ok(!fs.existsSync(path.join(outWww, 'sw.js')), 'www/sw.js must NOT be copied to Android bundle');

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
      "buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:8.7.2'\n    }\n}\n",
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

    execFileSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'prepare-android.mjs'), '--post-sync', '--android-dir', fakeAndroid, '--version', '57.6', '--build', '42'],
      { stdio: 'pipe' }
    );

    const rootGradle = fs.readFileSync(path.join(fakeAndroid, 'build.gradle'), 'utf8');
    const appGradle = fs.readFileSync(path.join(fakeAndroid, 'app', 'build.gradle'), 'utf8');
    const stringsXml = fs.readFileSync(path.join(fakeAndroid, 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8');
    const stylesXml = fs.readFileSync(path.join(fakeAndroid, 'app', 'src', 'main', 'res', 'values', 'styles.xml'), 'utf8');
    assert.ok(rootGradle.includes('kotlin-gradle-plugin'), 'Root Android build.gradle must wire kotlin-gradle-plugin');
    assert.ok(appGradle.includes('versionCode 42') && appGradle.includes('versionName "57.6"'), 'App build.gradle must update versionCode and versionName');
    assert.ok(stringsXml.includes('>CarLab<'), 'strings.xml must set app_name to CarLab');
    assert.ok(stylesXml.includes('android:statusBarColor'), 'styles.xml must configure dark status bar');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) Android native UI в M73Application: скрытие iOS audio-toggle и корректная платформа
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
  assert.strictEqual(envAndroid.getOrCreateEl('nativeBgAudioRow').style.display, 'none', 'iOS-only audio row must stay hidden on Android');

  // 3) Статическая полнота Kotlin-плагина M73Ble, манифеста и CI workflow
  const androidBleDir = path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'java', 'io', 'github', 'weissvv', 'carlab', 'ble');
  const pluginKt = fs.readFileSync(path.join(androidBleDir, 'M73BlePlugin.kt'), 'utf8');
  const transportKt = fs.readFileSync(path.join(androidBleDir, 'BleTransportManager.kt'), 'utf8');
  const pollerKt = fs.readFileSync(path.join(androidBleDir, 'BackgroundPoller.kt'), 'utf8');
  const serviceKt = fs.readFileSync(path.join(androidBleDir, 'M73ForegroundService.kt'), 'utf8');
  const manifestXml = fs.readFileSync(path.join(ROOT, 'native', 'm73-ble-plugin', 'android', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  const androidCi = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'android-release.yml'), 'utf8');

  const requiredMethods = [
    'startScan', 'stopScan', 'connect', 'disconnect', 'send',
    'startPollingStream', 'stopPollingStream', 'isConnected',
    'setKeepScreenOn', 'setAudioKeepAlive', 'configureBackgroundPolling',
    'startBackgroundPolling', 'stopBackgroundPolling',
    'getPendingBackgroundLog', 'clearPendingBackgroundLog',
    'saveAndShareFile', 'getAppInfo'
  ];
  for (const m of requiredMethods) {
    assert.ok(pluginKt.includes(`fun ${m}(call: PluginCall)`), `M73BlePlugin.kt must implement @PluginMethod ${m}`);
  }
  assert.ok(pluginKt.includes('@CapacitorPlugin(') && pluginKt.includes('name = "M73Ble"'), 'M73BlePlugin.kt must declare @CapacitorPlugin(name = "M73Ble")');
  assert.ok(!pluginKt.includes('call.getDouble("tripId")') && pluginKt.includes('getLongCompat(call, "tripId"'), 'M73BlePlugin.kt must read 64-bit tripId via Long-safe helper instead of PluginCall.getDouble');
  assert.ok(pluginKt.includes('OnBackPressedCallback') && pluginKt.includes('moveTaskToBack(true)'), 'M73BlePlugin.kt must minimize task on Back press when BLE is active');
  assert.ok(pluginKt.includes('M73ForegroundService.start(appCtx, tripId > 0L, kind)'), 'M73BlePlugin.kt must proactively start M73ForegroundService in foreground with transport kind when armed');
  assert.ok(transportKt.includes('BluetoothDevice.TRANSPORT_LE') && transportKt.includes('CONNECTION_PRIORITY_HIGH'), 'BleTransportManager.kt must use TRANSPORT_LE and CONNECTION_PRIORITY_HIGH');
  assert.ok(transportKt.includes('0x3E.toByte()') && transportKt.includes('fun startPollingStream('), 'BleTransportManager.kt must implement binary 0x3E RX and 0-hop polling stream');
  assert.ok(pollerKt.includes('NATIVE_BG_REINIT_VERIFY_FAIL') && pollerKt.includes('M73ForegroundService.start(') && pollerKt.includes('tripId=${cfg.tripId}'), 'BackgroundPoller.kt must verify K-Line reinit, run M73ForegroundService, and log tripId/FGS diagnostics');
  assert.ok(serviceKt.includes('FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE') && serviceKt.includes('PARTIAL_WAKE_LOCK') && serviceKt.includes('fun statusSummary()'), 'M73ForegroundService.kt must use connectedDevice FGS type, partial WakeLock, and statusSummary diagnostics');
  const shareKt = fs.readFileSync(path.join(androidBleDir, 'FileShareHelper.kt'), 'utf8');
  assert.ok(shareKt.includes('MediaStore.Downloads.EXTERNAL_CONTENT_URI') && shareKt.includes('savedToDownloads'), 'FileShareHelper.kt must save public copy to Downloads/CarLab via MediaStore.Downloads');
  const capCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  assert.strictEqual(capCfg.android && capCfg.android.adjustMarginsForEdgeToEdge, 'force', 'capacitor.config.json must enable adjustMarginsForEdgeToEdge=force on Android');
  const stylesCss = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  assert.ok(stylesCss.includes('html.native-android-app .glass-navbar'), 'styles.css must reset duplicate safe-area-inset-top on native Android navbar');
  assert.ok(manifestXml.includes('neverForLocation') && manifestXml.includes('foregroundServiceType="connectedDevice"') && manifestXml.includes('M73FileProvider'), 'AndroidManifest.xml must declare neverForLocation, connectedDevice FGS, and isolated M73FileProvider');
  assert.ok(androidCi.includes('prepare-android.mjs') && androidCi.includes('apksigner') && androidCi.includes('verify --verbose') && androidCi.includes('GH_REPO:'), 'android-release.yml must run prepare-android.mjs, verify signed APK, and pass GH_REPO to gh release');
});

test('initEcu aborts AT FI retries immediately on BG_HANDOFF', async () => {
  const env = loadAppContext();
  let fiCalls = 0;
  const fakeElm = {
    isConnected: true,
    log() {},
    async send(cmd) {
      if (cmd === 'AT FI') {
        fiCalls++;
        const err = new Error('BG_HANDOFF');
        err.isBgHandoff = true;
        throw err;
      }
      return 'OK';
    }
  };
  const m73 = new env.ctx.ItelmaM73Protocol(fakeElm);
  m73.delay = async () => {};
  let caught = null;
  try {
    await m73.initEcu({ preserveSuffix: true });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught && caught.isBgHandoff, 'initEcu must rethrow BG_HANDOFF error');
  assert.strictEqual(fiCalls, 1, 'initEcu must not retry AT FI after BG_HANDOFF');
});

test('Elm327BLE requestAndConnect succeeds end-to-end without _connGen mismatch and closes GATT on cancel', async () => {
  const env = loadAppContext();
  let gattDisconnectCalls = 0;
  const fakeChar = {
    uuid: '0000fff1-0000-1000-8000-00805f9b34fb',
    properties: { notify: true, write: true, writeWithoutResponse: true },
    addEventListener() {},
    removeEventListener() {},
    async startNotifications() {}
  };
  const fakeService = {
    async getCharacteristic() { return fakeChar; }
  };
  const fakeServer = {
    async getPrimaryService() { return fakeService; }
  };
  const fakeDevice = {
    name: 'OBD BLE',
    addEventListener() {},
    removeEventListener() {},
    gatt: {
      connected: false,
      async connect() {
        this.connected = true;
        return fakeServer;
      },
      disconnect() {
        this.connected = false;
        gattDisconnectCalls++;
      }
    }
  };
  env.ctx.navigator.bluetooth = {
    async requestDevice() { return fakeDevice; }
  };

  const elm = new env.ctx.Elm327BLE();
  elm._queueDepth = 2; // Имитируем оставшуюся глубину от прошлой сессии
  await elm.requestAndConnect();
  assert.strictEqual(elm.isConnected, true, 'requestAndConnect must finish with isConnected=true');
  assert.strictEqual(elm._queueDepth, 0, 'requestAndConnect must reset _queueDepth');
  assert.strictEqual(elm.rxCharacteristic, fakeChar, 'requestAndConnect must bind rxCharacteristic');

  // Проверяем закрытие GATT при отмене в silentReconnect во время gatt.connect()
  fakeDevice.gatt.connected = false;
  let resolveGatt;
  fakeDevice.gatt.connect = () => new Promise((r) => { resolveGatt = r; });
  const reconnP = elm.silentReconnect();
  await Promise.resolve();
  assert.strictEqual(typeof resolveGatt, 'function', 'silentReconnect must enter gatt.connect()');
  await elm.disconnect();
  fakeDevice.gatt.connected = true;
  resolveGatt(fakeServer);
  await assert.rejects(() => reconnP, /прервано/);
  assert.ok(gattDisconnectCalls >= 1, 'Cancelled silentReconnect must close late GATT connection');
});

test('ItelmaM73Protocol safety: BUSINIT+7F3078 keeps actuator OFF, header check blocks 6103 inside 6101, resetWithInit failed on BG_HANDOFF, NaN guard', async () => {
  const env = loadAppContext();
  const sent = [];
  const fakeElm = {
    isConnected: true,
    log() {},
    async send(cmd) {
      sent.push(cmd);
      if (cmd === '300901') return '70 09 01';
      if (cmd === '300906FF') return 'BUS INIT: ...OK\r\n7F 30 78';
      if (cmd === '30090600') return '70 09 06';
      if (cmd === '300900') return '70 09 00';
      return 'OK';
    }
  };
  const m73 = new env.ctx.ItelmaM73Protocol(fakeElm);
  m73.delay = async () => {};

  await assert.rejects(() => m73.runActuatorTest('pump_on'), /7F 30 78/);
  assert.ok(sent.includes('30090600'), 'runActuatorTest must still send 30 09 06 00 after BUSINIT+7F3078 ResponsePending');

  // Подстрока 6103 внутри полезной нагрузки 6101 не должна приниматься как кадр АЦП 2103
  const sample6101 = buildSample6101Hex();
  const poisoned6101 = sample6101.slice(0, 20) + '6103' + sample6101.slice(24);
  assert.strictEqual(m73.parseFrame2103(poisoned6101), null, 'parseFrame2103 must reject 6103 bytes embedded inside 6101 frame');

  // resetWithInit при BG_HANDOFF возвращает failed (команда не отправлялась)
  m73.isInitialized = true;
  fakeElm.send = async (cmd) => {
    if (cmd === '1101') {
      const err = new Error('BG_HANDOFF');
      err.isBgHandoff = true;
      throw err;
    }
    return 'OK';
  };
  const resetRes = await m73.resetWithInit();
  assert.strictEqual(resetRes, 'failed', 'resetWithInit must return failed on BG_HANDOFF');

  // setActuatorSetpoint отклоняет NaN
  await assert.rejects(() => m73.setActuatorSetpoint('41', NaN), /Некорректное значение/);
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

test('Service Worker routes privacy.html via Network-First instead of serving cached index.html', async () => {
  const swCode = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  let fetchListener = null;
  const cacheMap = new Map([
    ['./index.html', { status: 200, redirected: false, body: 'INDEX_SHELL' }]
  ]);
  const fakeCache = {
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      return cacheMap.get(key) || null;
    },
    async put(req, resp) {
      const key = typeof req === 'string' ? req : req.url;
      cacheMap.set(key, resp);
    }
  };
  const sandbox = {
    URL,
    Headers: globalThis.Headers,
    Response: globalThis.Response,
    Request: globalThis.Request,
    AbortController: globalThis.AbortController,
    setTimeout,
    clearTimeout,
    console,
    caches: { async open() { return fakeCache; } },
    fetch: async (url) => ({
      status: 200,
      redirected: false,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
      clone() { return this; },
      body: 'PRIVACY_DOC:' + url
    }),
    self: {
      location: { origin: 'https://weissvv.github.io' },
      registration: { scope: 'https://weissvv.github.io/CarLab/' },
      addEventListener(type, fn) { if (type === 'fetch') fetchListener = fn; }
    }
  };
  vm.runInNewContext(swCode, sandbox, { filename: 'sw.js' });
  assert.ok(fetchListener, 'SW must register fetch listener');

  let privacyRespPromise = null;
  fetchListener({
    request: {
      mode: 'navigate',
      method: 'GET',
      cache: 'default',
      url: 'https://weissvv.github.io/CarLab/privacy.html',
      headers: { has: () => false }
    },
    respondWith(p) { privacyRespPromise = p; },
    waitUntil() {}
  });
  const privacyResp = await privacyRespPromise;
  assert.ok(String(privacyResp.body).startsWith('PRIVACY_DOC:'), 'privacy.html must be fetched from network, not replaced by index.html');

  let shellRespPromise = null;
  fetchListener({
    request: {
      mode: 'navigate',
      method: 'GET',
      cache: 'default',
      url: 'https://weissvv.github.io/CarLab/',
      headers: { has: () => false }
    },
    respondWith(p) { shellRespPromise = p; },
    waitUntil() {}
  });
  const shellResp = await shellRespPromise;
  assert.strictEqual(shellResp.body, 'INDEX_SHELL', 'App root navigation must still serve cached index.html');
});

test('Audit hardening integrity: native Swift/Kotlin concurrency, path safety, FGS, ProGuard, Manifest, and CI release race', async () => {
  const { pathToFileURL } = require('url');
  const { patchAndroidManifestXml } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'prepare-android.mjs')).href);
  const patchedManifest = patchAndroidManifestXml(
    '<application android:allowBackup="true"><activity android:configChanges="orientation|screenSize"/></application>'
  );
  assert.ok(patchedManifest.includes('android:allowBackup="false"'), 'patchAndroidManifestXml must disable allowBackup');
  assert.ok(patchedManifest.includes('density|fontScale|layoutDirection'), 'patchAndroidManifestXml must preserve Activity on density/fontScale/layoutDirection');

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

  const iosCi = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ios-release.yml'), 'utf8');
  const androidCi = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'android-release.yml'), 'utf8');
  assert.ok(
    iosCi.includes('retrying release view in case of concurrent creation') &&
    androidCi.includes('retrying release view in case of concurrent creation') &&
    iosCi.includes('--target "$TARGET_SHA"') &&
    androidCi.includes('--target "$TARGET_SHA"'),
    'Release workflows must handle concurrent gh release create with retry and pass --target for workflow_dispatch'
  );
  assert.ok(
    androidCi.includes('refusing to publish -debug.apk') && androidCi.includes('Refusing to publish debug APK'),
    'android-release.yml must forbid publishing -debug.apk to GitHub Release'
  );
  assert.ok(
    iosCi.includes('NSLocalNetworkUsageDescription') &&
    iosCi.indexOf('npx cap add ios --packagemanager SPM') < iosCi.indexOf('node scripts/prepare-ios.mjs'),
    'ios-release.yml must run cap add ios --packagemanager SPM before prepare-ios.mjs (Capacitor 7 lazy SPM detection) and verify NSLocalNetworkUsageDescription in packaged Info.plist'
  );
  for (const mod of ['elm-state.js', 'formula-engine.js', 'obd2-protocol.js', 'vaz-protocols.js', 'vag-tp20.js', 'vehicle-profiles.js', 'speed-test.js']) {
    assert.ok(iosCi.includes(mod) && androidCi.includes(mod), `CI workflows must verify ${mod} inside packaged IPA/APK`);
  }
  const sourceJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'source.json'), 'utf8'));
  assert.ok(sourceJson.apps[0].appPermissions.privacy.NSLocalNetworkUsageDescription, 'source.json must declare NSLocalNetworkUsageDescription');
  const privacyHtml = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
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

// 64. ElmState: кэширование AT-состояния, пропуск дубликатов, детекция STN/vLinker и неожиданный сброс
test('ElmState caches AT state, skips redundant sends, detects STN/vLinker, and resets on unexpected ELM reset', async () => {
  const { ctx } = loadAppContext();
  const state = new ctx.ElmState();
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATI') return 'ELM327 v1.5';
    if (up === 'STI') return 'STN2120 v5.6.5';
    if (up === 'VTI') return 'vLinker MC+ v2.2';
    return 'OK';
  });

  const info = await state.detectAdapterCapabilities(elm);
  assert.strictEqual(info.supportsST, true);
  assert.strictEqual(info.supportsVT, true);
  assert.strictEqual(info.chipType, 'vlinker');

  const countBefore = elm.sent.length;
  await state.sendIfChanged(elm, 'AT SH 7E0');
  await state.sendIfChanged(elm, 'AT SH 7E0'); // должен быть пропущен
  await state.sendIfChanged(elm, 'AT CRA 7E8');
  await state.sendIfChanged(elm, 'AT CRA 7E8'); // должен быть пропущен
  assert.strictEqual(elm.sent.length - countBefore, 2, 'Redundant AT SH / AT CRA must be skipped');

  await state.configureFlowControl(elm, '7E0', '7E8');
  assert.ok(elm.sent.some(s => s.cmd.includes('STCFCPA 7E0,7E8')), 'STN adapter must use STCFCPA flow control pair');

  const res = state.updateFromCommand('010C', 'ELM327 v1.5\r\n>');
  assert.strictEqual(res.unexpectedReset, true, 'Unexpected ELM327 banner must trigger reset');
  assert.strictEqual(state.header, null, 'Bus header cache must be cleared after unexpected reset');
});

// 65. ItelmaM73Protocol parseFrame2105 и readRecorder2105: разбор «чёрного ящика» М73
test('ItelmaM73Protocol parseFrame2105 and readRecorder2105 decode M73 black-box service records', async () => {
  const { ctx } = loadAppContext();
  const buf = new Uint8Array(82);
  buf[0] = 0x61; buf[1] = 0x05;
  const writeAscii = (off, str) => { for (let i = 0; i < str.length; i++) buf[off + i] = str.charCodeAt(i); };
  writeAscii(2, 'XTA21703090123456');
  writeAscii(19, '21126     ');
  writeAscii(29, 'A373DB0');
  writeAscii(36, '2009-05');
  // Mileage = 123456.7 km -> raw 1234567 = 0x0012D687
  buf[43] = 0x00; buf[44] = 0x12; buf[45] = 0xD6; buf[46] = 0x87;
  // Fuel = 9876.54 L -> raw 987654 = 0x000F1206
  buf[47] = 0x00; buf[48] = 0x0F; buf[49] = 0x12; buf[50] = 0x06;
  // Engine time = 4200 min -> 0x00001068
  buf[51] = 0x00; buf[52] = 0x00; buf[53] = 0x10; buf[54] = 0x68;
  // Overheat = 12 min, Knock = 35 min, OverRev = 4, Starts = 5120
  buf[55] = 0x00; buf[56] = 0x0C;
  buf[57] = 0x00; buf[58] = 0x23;
  buf[59] = 0x00; buf[60] = 0x04;
  buf[61] = 0x14; buf[62] = 0x00;
  // Unfilled 0xFFFF for MIL time
  buf[63] = 0xFF; buf[64] = 0xFF;
  // Recorder active flag
  buf[81] = 0x01;

  const hex = Array.from(buf).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const elm = makeFakeElm((cmd) => cmd === '2105' ? hex : 'OK');
  const m73 = new ctx.ItelmaM73Protocol(elm);
  const rec = await m73.readRecorder2105();

  assert.strictEqual(rec.vin, 'XTA21703090123456');
  assert.strictEqual(rec.engineCode, '21126');
  assert.strictEqual(rec.firmwareId, 'A373DB0');
  assert.strictEqual(rec.totalMileageKm, 123456.7);
  assert.strictEqual(rec.totalFuelLiters, 9876.54);
  assert.strictEqual(rec.totalEngineTimeMin, 4200);
  assert.strictEqual(rec.overheatTimeMin, 12);
  assert.strictEqual(rec.knockTimeMin, 35);
  assert.strictEqual(rec.overRevCount, 4);
  assert.strictEqual(rec.engineStartsCount, 5120);
  assert.strictEqual(rec.milTimeMin, null, '0xFFFF counter must decode to null');
  assert.strictEqual(rec.recorderActive, true);
  assert.strictEqual(m73._busConfigDirty, false, 'readRecorder2105 must restore bus config in finally');
});

// 66. FormulaEngine & UnitConverter: безопасные формулы без eval и битовые сигналы OBDb
test('FormulaEngine evaluates Torque expressions and OBDb bit-level signals safely without eval', () => {
  const { ctx } = loadAppContext();
  const fe = new ctx.FormulaEngine();

  // RPM: ((A*256)+B)/4 -> 0x0D 0x20 = 3360 / 4 = 840
  assert.strictEqual(fe.evaluate('((A * 256) + B) / 4', [0x0D, 0x20]), 840);
  // Signed 8-bit: -10 * 0.75 = -7.5
  assert.strictEqual(fe.evaluate('signed(A, 8) * 0.75', [246]), -7.5);
  // Conditional + bit extraction
  assert.strictEqual(fe.evaluate('if(bit(A, 3), u16(B, C) / 10, -1)', [0x08, 0x01, 0x2C]), 30);
  assert.strictEqual(fe.evaluate('if(bit(A, 3), u16(B, C) / 10, -1)', [0x00, 0x01, 0x2C]), -1);
  // OBDb bit signal (12-bit signed starting at bit 4)
  // bytes = [0x0F, 0xF6] -> bits 4..15 = 0xFF6 = -10 signed -> * 0.5 + 10 = 5.0
  assert.strictEqual(fe.evaluateBitSignal([0x0F, 0xF6], { bix: 4, len: 12, sign: true, mul: 1, div: 2, add: 10 }), 5);

  // UnitConverter
  assert.strictEqual(Math.round(ctx.UnitConverter.convert(10, 'g/s', 'кг/ч')), 36);
  assert.strictEqual(Math.round(ctx.UnitConverter.convert(100, '°C', '°F')), 212);
  assert.strictEqual(Math.round(ctx.UnitConverter.convert(100, 'kPa', 'bar') * 10) / 10, 1);
});

// 67. IsoTpParser: сборка многокадрового ISO-TP VIN, разделение ЭБУ (7E8/7E9) и очистка 7F..78
test('IsoTpParser reassembles CAN 11-bit multi-frame VIN, separates ECUs, and strips 7F..78', () => {
  const { ctx } = loadAppContext();
  // Многокадровый ответ 09 02 (VIN = "JTDBR32E120012345") с ведущим 7F 09 78
  const vinRaw = [
    '7E8 03 7F 09 78',
    '7E8 10 14 49 02 01 4A 54 44',
    '7E8 21 42 52 33 32 45 31 32',
    '7E8 22 30 30 31 32 33 34 35',
    '7E9 04 41 0C 0F A0'
  ].join('\r\n');

  const map = ctx.IsoTpParser.parse(vinRaw, 'CAN_11BIT', '09');
  assert.strictEqual(map.size, 2, 'Must separate 7E8 and 7E9 responses');
  const vinBytes = map.get('7E8');
  assert.strictEqual(vinBytes[0], 0x49);
  assert.strictEqual(vinBytes[1], 0x02);
  const vinStr = String.fromCharCode(...vinBytes.slice(3, 20));
  assert.strictEqual(vinStr, 'JTDBR32E120012345');

  const tcmBytes = map.get('7E9');
  assert.strictEqual(tcmBytes[0], 0x41);
  assert.strictEqual(tcmBytes[1], 0x0C);
});

// 68. Obd2Protocol: initEcu bitmask discovery, Multi-PID CAN + автооткат, DTC 03/07/UDS, VIN 0902, Freeze Frame
test('Obd2Protocol runs end-to-end CAN init, Multi-PID batching with fallback, DTC/UDS, FreezeFrame, and ECU scan', async () => {
  const { ctx } = loadAppContext();
  let rejectMultiOnce = true;

  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATI') return 'ELM327 v1.5';
    if (up === 'STI') return '?';
    if (up === 'VTI') return '?';
    if (up === 'ATDPN') return 'A6';
    if (up === '0100') return '7E8 06 41 00 BE 3F A8 10'; // 04,05,06,07,0B,0C,0D,0E,0F,10,11,14,15
    if (up === '0120') return '7E8 06 41 20 80 00 00 00'; // no 0140
    if (up.startsWith('01') && up.length > 4) {
      if (rejectMultiOnce) {
        rejectMultiOnce = false;
        return 'NO DATA';
      }
    }
    if (up === '010C') return '7E8 04 41 0C 0E 10'; // 900 rpm
    if (up === '010D') return '7E8 03 41 0D 50';    // 80 km/h
    if (up === '0105') return '7E8 03 41 05 82';    // 90 C
    if (up === '010B') return '7E8 03 41 0B 96';    // 150 kPa MAP -> boost ≈ +48.7 kPa
    if (up === '0111') return '7E8 03 41 11 33';    // 20%
    if (up === '0110') return '7E8 04 41 10 03 E8'; // 10.0 g/s = 36.0 kg/h
    if (up === '010E') return '7E8 03 41 0E A0';    // 16°
    if (up === '0104') return '7E8 03 41 04 80';    // 50.2%
    if (up === '0106') return '7E8 03 41 06 84';    // +3.13% STFT
    if (up === '0107') return '7E8 03 41 07 7C';    // -3.13% LTFT
    if (up === 'ATRV') return '14.2V';
    if (up === '03') return '7E8 04 43 01 01 71';   // P0171
    if (up === '07') return '7E8 04 47 01 03 00';   // P0300 pending
    if (up === '0A') return 'NO DATA';
    if (up === '190209') return '7E8 07 59 02 FF 04 20 00 09'; // P0420 UDS
    if (up === '04') return '7E8 01 44';
    if (up === '020200') return '7E8 05 42 02 00 01 71';
    if (up === '020C00') return '7E8 05 42 0C 00 17 70'; // 1500 rpm
    if (up === '0902') return '7E8 10 14 49 02 01 57 56 57\r\n7E8 21 5A 5A 5A 31 4B 5A 39\r\n7E8 22 57 31 32 33 34 35 36';
    if (up === '22F187') return '7E8 07 62 F1 87 30 34 45 39';
    return 'OK';
  });

  const obd = new ctx.Obd2Protocol(elm, {
    id: 'obd2_uds_can11',
    name: 'OBD-II + UDS',
    protocolCode: '6',
    defaultHeader: '7DF',
    enableUdsScan: true
  });

  await obd.initEcu();
  assert.strictEqual(obd.busFormat, 'CAN_11BIT');
  assert.ok(obd.supportedMode01Pids.has('0C') && obd.supportedMode01Pids.has('0B'));

  const data = await obd.pollCycle();
  assert.ok(data, 'pollCycle must succeed after multi-PID fallback');
  assert.strictEqual(data.rpm, 900);
  assert.strictEqual(data.speed, 80);
  assert.strictEqual(data.temp, 90);
  assert.strictEqual(data.mapKpa, 150);
  assert.ok(data.boostKpa > 45 && data.boostKpa < 52, `Expected boost ~48.7 kPa, got ${data.boostKpa}`);
  assert.strictEqual(data.voltage, 14.2);

  const dtcs = await obd.readDtcCodes();
  assert.ok(dtcs.some(d => d.code === 'P0171'), 'Must decode Mode 03 P0171');
  assert.ok(dtcs.some(d => d.code === 'P0300'), 'Must decode Mode 07 P0300');
  assert.ok(dtcs.some(d => d.code === 'P0420'), 'Must decode UDS 19 02 P0420');

  const cleared = await obd.clearDtcCodes();
  assert.strictEqual(cleared, true);

  const ff = await obd.readFreezeFrame();
  assert.strictEqual(ff.dtc, 'P0171');
  assert.ok(ff.params['Обороты двигателя'].includes('1500'));

  const info = await obd.readEcuInfo();
  assert.strictEqual(info.vin, 'WVWZZZ1KZ9W123456');

  const ecus = await obd.scanSupportedEcus();
  assert.ok(ecus.length >= 1 && ecus[0].partNumber === '04E9');
});

// 69. VehicleProfileManager: импорт OBDb JSON и Torque CSV + выполнение кастомных UDS PID + защита M73 в OBD-II
test('VehicleProfileManager imports OBDb JSON and Torque CSV and M73Application enforces OBD-II safety guards', async () => {
  const { ctx, app } = makeTestApp();
  const pm = app.profileManager;
  assert.ok(pm, 'VehicleProfileManager must be initialized on M73Application');

  const obdbJson = JSON.stringify({
    model: 'Toyota Test CAN',
    commands: [
      {
        hdr: '7E1',
        rax: '7E9',
        cmd: { '22': '1001' },
        freq: 2,
        signals: [
          { id: 'atf_temp', name: 'Температура ATF', fmt: { bix: 0, len: 16, mul: 1, div: 10, add: -40, sign: false, unit: '°C' } }
        ]
      }
    ]
  });
  const profObdb = pm.importObdbJson(obdbJson);
  assert.strictEqual(profObdb.customPids.length, 1);
  assert.strictEqual(profObdb.customPids[0].cmd, '221001');

  const torqueCsv = [
    'Name,ShortName,ModeAndPID,Equation,Min Value,Max Value,Units,Header',
    'Давление в рампе,RailP,22F423,((A*256)+B)*10,0,200000,кПа,7E0'
  ].join('\n');
  const profCsv = pm.importTorqueCsv(torqueCsv, 'VAG Custom');
  assert.strictEqual(profCsv.customPids.length, 1);
  assert.strictEqual(profCsv.customPids[0].header, '7E0');

  // Проверяем живой опрос импортированного OBDb PID
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATDPN') return 'A6';
    if (up === '0100') return '7E8 06 41 00 00 00 00 00';
    if (up === '221001') return '7E9 05 62 10 01 04 B0'; // 1200 / 10 - 40 = 80.0 °C
    return 'OK';
  });
  const proto = pm.createProtocolInstance(elm, profObdb);
  await proto.initEcu();
  const d = await proto.pollCycle();
  assert.strictEqual(d.customSensors[profObdb.customPids[0].id], 80);

  // Переключаем приложение в OBD-II профиль и проверяем блокировку M73 K-Line команд
  await app.selectVehicleProfile(profObdb.id);
  assert.strictEqual(app.isObd2Mode(), true);
  assert.strictEqual(app._canUseNativeStream(), false, 'Native M73 K-Line stream must be disabled in OBD-II mode');

  let sentInObd = 0;
  app.elm = makeFakeElm(() => { sentInObd++; return 'OK'; });
  app.protocol.elm = app.elm;
  app.protocol.isInitialized = true;
  await app.testActuator('fan1_on');
  await app.applyRegulator('rxx');
  await app.resetWithInit();
  assert.strictEqual(sentInObd, 0, 'M73 actuators/regulators/reset must never send commands on OBD-II profiles');
});

// 70. Блок A: умный опрос видимых датчиков + автозонд суффикса CAN + Speed-Density + расход л/100 км + UnitConverter
test('Block A: OBD-II smart visible-sensor polling, CAN suffix auto-probe, Speed-Density MAF, fuel l/100km, and UnitConverter UI prefs', async () => {
  const { ctx } = loadAppContext();
  const queried = [];
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    queried.push(up);
    if (up === 'ATDPN') return 'A6';
    // Поддерживаются 0B(MAP), 0C(RPM), 0D(Speed), 0F(IAT), 05(Temp), 2F(FuelLevel) — БЕЗ ДМРВ (10)!
    if (up === '0100' || up === '01001') return '7E8 06 41 00 08 3A 00 01';
    if (up === '0120') return '7E8 06 41 20 00 02 00 00'; // 2F = fuelLevel
    if (up === '010C' || up === '010C1') return '7E8 04 41 0C 27 10'; // 2500 rpm
    if (up === '010D' || up === '010D1') return '7E8 03 41 0D 64';    // 100 km/h
    if (up === '010B' || up === '010B1') return '7E8 03 41 0B 50';    // 80 kPa MAP
    if (up === '010F' || up === '010F1') return '7E8 03 41 0F 41';    // 25 C IAT
    if (up.startsWith('01') && up.length > 4) {
      // Отвечаем на Multi-PID для 0C/0D/0B/0F
      return '7E8 10 0B 41 0C 27 10 0D 64\r\n7E8 21 0B 50 0F 41 00 00 00';
    }
    return 'OK';
  });

  const obd = new ctx.Obd2Protocol(elm, { id: 'obd2_auto', name: 'OBD', protocolCode: '6', defaultHeader: '7DF' });
  obd.setEngineParams({ displacementL: 2.0, volumetricEfficiency: 0.85 });
  await obd.initEcu();

  // Запрашиваем только fuelInst100 -> планировщик обязан раскрыть зависимости (speed, mapKpa, intakeTemp, rpm), но НЕ запрашивать 2F (fuelLevel) и 05 (temp)
  const plan = obd.buildPollPlan(['fuelInst100']);
  const plannedPids = plan.flatMap(b => b.items.map(i => i.pidHex));
  assert.ok(plannedPids.includes('0C') && plannedPids.includes('0D') && plannedPids.includes('0B') && plannedPids.includes('0F'), 'buildPollPlan must expand derived dependencies for fuelInst100');
  assert.ok(!plannedPids.includes('2F') && !plannedPids.includes('05'), 'buildPollPlan must skip invisible sensors');

  const d1 = await obd.pollCycle(['fuelInst100']);
  assert.ok(d1 && d1.mafEstimated === true && d1.maf > 100 && d1.maf < 160, `Expected Speed-Density MAF ~120 kg/h for 2.0L @ 2500rpm 80kPa, got ${d1 && d1.maf}`);
  assert.ok(d1.fuelRate > 8 && d1.fuelRate < 16, `Expected estimated fuelRate ~11 l/h, got ${d1.fuelRate}`);
  assert.ok(d1.fuelInst100 > 8 && d1.fuelInst100 < 16, `Expected fuelInst100 ~11 l/100km at 100 km/h, got ${d1.fuelInst100}`);

  // 2-й цикл: после обучения числа строк ответа оптимизатор автоматически зондирует и подтверждает CAN-суффикс (0-мс закрытие кадра)
  await obd.pollCycle(['rpm']);
  await obd.pollCycle(['rpm']);
  assert.strictEqual(obd.optimizer.suffixSupported, true, 'CAN suffix auto-probe must confirm suffixSupported=true after learning line count');
  assert.ok(queried.includes('010C1'), 'Optimizer must send suffixed CAN command 010C1');

  // Проверяем UnitConverter preferences и конвертацию
  const prefs = ctx.UnitConverter.savePreferences({ pressure: 'psi', maf: 'g/s', temp: 'F' });
  assert.strictEqual(ctx.UnitConverter.getDisplayUnit('кПа', prefs), 'psi');
  assert.strictEqual(ctx.UnitConverter.getDisplayUnit('кг/ч', prefs), 'г/с');
  assert.strictEqual(ctx.UnitConverter.getDisplayUnit('°C', prefs), '°F');
  assert.ok(Math.abs(ctx.UnitConverter.convertForDisplay(100, 'кПа', prefs) - 14.5038) < 0.05);
  assert.strictEqual(Math.round(ctx.UnitConverter.convertForDisplay(36, 'кг/ч', prefs)), 10);
  assert.strictEqual(Math.round(ctx.UnitConverter.convertForDisplay(100, '°C', prefs)), 212);
});

// 71. Блок A: Мониторы готовности (01 01) и бортовые тесты (Mode 06 — пропуски и катализатор)
test('Block A: Obd2Protocol decodes Readiness Monitors (01 01) and On-Board Tests (Mode 06 misfires & catalyst)', async () => {
  const { ctx } = loadAppContext();
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATDPN') return 'A6';
    if (up === '0100') return '7E8 06 41 00 80 00 00 00';
    // 01 01: A=0x82 (MIL ON, 2 DTC), B=0x07 (SI petrol, misfire/fuel/comp supported, all ready), C=0x65 (cat, evap, o2, o2Heater supported), D=0x04 (evap incomplete)
    if (up === '0101') return '7E8 06 41 01 82 07 65 04';
    // Mode 06: 0600 -> bitmask supports MID 21 & A2 via 06A0
    if (up === '0600') return '7E8 06 46 00 00 00 00 01';
    if (up === '0620') return '7E8 06 46 20 80 00 00 01'; // MID 21
    if (up === '06A0') return '7E8 06 46 A0 40 00 00 00'; // MID A2 (Cyl 1)
    // MID 21 TID 81 UASID 03 (x0.01): val=0.45 (0x002D), min=0.00, max=0.80 (0x0050) -> PASS
    if (up === '0621') return '7E8 10 0A 46 21 81 03 00 2D\r\n7E8 21 00 00 00 50 00 00 00';
    // MID A2 TID 0C (current cycle misfires) UASID 24 (count x1): val=12 (0x000C), min=0, max=10 (0x000A) -> FAIL
    if (up === '06A2') return '7E8 10 0A 46 A2 0C 24 00 0C\r\n7E8 21 00 00 00 0A 00 00 00';
    return 'NO DATA';
  });

  const obd = new ctx.Obd2Protocol(elm);
  await obd.initEcu();
  const r = await obd.readReadinessMonitors();
  assert.strictEqual(r.milOn, true);
  assert.strictEqual(r.dtcCount, 2);
  assert.strictEqual(r.isDiesel, false);
  const catMon = r.monitors.find(m => m.id === 'catalyst');
  const evapMon = r.monitors.find(m => m.id === 'evap');
  assert.strictEqual(catMon.supported, true);
  assert.strictEqual(catMon.ready, true);
  assert.strictEqual(evapMon.supported, true);
  assert.strictEqual(evapMon.ready, false);

  const m6 = await obd.readMode06Tests();
  const catTest = m6.find(t => t.mid === '21');
  const misTest = m6.find(t => t.mid === 'A2' && t.tid === '0C');
  assert.ok(catTest && catTest.passed === true && Math.abs(catTest.value - 0.45) < 0.001, 'Mode 06 catalyst test must decode and pass');
  assert.ok(misTest && misTest.passed === false && misTest.value === 12, 'Mode 06 Cyl 1 misfire counter must decode and flag out-of-range');
});

// 72. Блок A: Осциллограф и CSV-логгер динамически включают расширенные OBD-II и OBDb/Torque PID + SpeedTest интерполяция
test('Block A: Oscilloscope & TripLogger dynamically include OBD-II + custom PIDs, and SpeedTest interpolates 0-60/0-100/60-100/80-120/402m/100-0', async () => {
  const { ctx, app } = makeTestApp();

  // Импортируем профиль с кастомным PID и переключаемся на него
  const prof = app.profileManager.importTorqueCsv(
    'Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header\nТемп. АКПП,ATF,221001,A-40,-40,160,°C,7E1',
    'AT Test'
  );
  await app.selectVehicleProfile(prof.id);
  const customPidId = prof.customPids[0].id;

  // Осциллограф должен содержать расширенные OBD-II каналы и импортированный custom PID
  assert.ok(app.widgetManager.oscChannels.mapKpa && app.widgetManager.oscChannels.boostKpa && app.widgetManager.oscChannels.oilTemp, 'Oscilloscope must include extended OBD-II channels');
  assert.ok(app.widgetManager.oscChannels[`custom:${customPidId}`], 'Oscilloscope must include imported Torque/OBDb PID');
  assert.strictEqual(app.widgetManager.oscChannels[`custom:${customPidId}`].extract({ customSensors: { [customPidId]: 88 } }), 88);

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

// 73. Блок B: Автоопределение ЭБУ ВАЗ/LADA (Я7.2, B797, М74/CAN, М75, М86, ME17.9.7), парсеры 21 01 и кузовные блоки K-Line
test('Block B: VAZ ECU autodetection, J7.2/B797/M86 protocols, and K-Line body modules (EPS/ABS/SRS/BCM) DTC read & clear', async () => {
  const { ctx } = loadAppContext();
  const det = ctx.VazExtendedProtocol.detectVazFamilyByFirmware;
  assert.strictEqual(det('I204DO57', 'KLINE').id, 'vaz_j72');
  assert.strictEqual(det('B174DR03', 'KLINE').id, 'vaz_b797');
  assert.strictEqual(det('I444CE06', 'KLINE').id, 'vaz_m74');
  assert.strictEqual(det('I444GG02', 'CAN').id, 'vaz_m74_can');
  assert.strictEqual(det('I674DC02', 'CAN').id, 'vaz_m75');
  assert.strictEqual(det('I765BH03', 'CAN').id, 'vaz_m86');
  assert.strictEqual(det('B574DB03', 'KLINE').id, 'vaz_me1797');

  // Проверка автоопределения и живого опроса Январь 7.2 по K-Line
  const j72Frame = new Uint8Array(40);
  j72Frame[0] = 0x61; j72Frame[1] = 0x01;
  j72Frame[4] = 0x09; // idle + lambda
  j72Frame[10] = 130; // 90 C
  j72Frame[12] = 0;   // throttle 0%
  j72Frame[13] = 21;  // 840 rpm
  j72Frame[15] = 48;  // IAC 48 steps
  j72Frame[17] = 60;  // 60 km/h
  j72Frame[18] = 176; // 5.2 + 176*0.05 = 14.0V
  j72Frame[23] = 24;  // 12.0 deg
  j72Frame[26] = 0xF4; j72Frame[27] = 0x01; // 500/125 = 4.00 ms
  j72Frame[28] = 0x64; j72Frame[29] = 0x00; // 100/10 = 10.0 kg/h
  const j72Hex = Array.from(j72Frame).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');

  const elmJ72 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('I204DO57').toString('hex').toUpperCase();
    if (up === '2101') return j72Hex;
    if (up === '1800FF00') return '5801017160'; // P0171 active
    if (up === '14FF00') return '54FF00';
    return 'OK';
  });
  const vazProto = new ctx.VazExtendedProtocol(elmJ72, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
  vazProto.delay = async () => {};
  await vazProto.initEcu();
  assert.strictEqual(vazProto.detectedFamily.id, 'vaz_j72');
  const d = await vazProto.pollCycle();
  assert.strictEqual(d.rpm, 840);
  assert.strictEqual(d.temp, 90);
  assert.strictEqual(d.voltage, 14.0);
  assert.strictEqual(d.injTime, 4.0);
  const dtcs = await vazProto.readDtcCodes();
  assert.ok(dtcs.length === 1 && dtcs[0].code === 'P0171');
  assert.strictEqual(await vazProto.clearDtcCodes(), true);

  // Кузовные блоки ВАЗ по K-Line: ЭУР (0x30) и АБС Bosch 8.1/9.0 (0x22 + SDS 10 83)
  let currentTargetAddr = '';
  let sawAbsSds = false;
  const elmBody = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up.startsWith('ATIIA')) { currentTargetAddr = up.slice(5); return 'OK'; }
    if (up === 'ATFI') return (currentTargetAddr === '30' || currentTargetAddr === '22') ? 'BUS INIT: OK' : 'BUS INIT: ERROR';
    if (up === '1083' && currentTargetAddr === '22') { sawAbsSds = true; return '5083'; }
    if (up === '2180' && currentTargetAddr === '30') return '6180' + Buffer.from('EPS-KEMZ').toString('hex').toUpperCase();
    if (up === '1A80' && currentTargetAddr === '22') return '5A80' + Buffer.from('BOSCH8.1').toString('hex').toUpperCase();
    if (up === '1800FF00' && currentTargetAddr === '30') return '5801500260'; // C1002
    if (up === '1800FF00' && currentTargetAddr === '22') return '5801403560'; // C0035
    if (up === '14FF00') return '54FF00';
    return 'OK';
  });

  const bodyFound = await ctx.VazBodyScanner.scanAllBodyModules(elmBody);
  assert.strictEqual(bodyFound.length, 2, 'Must detect responding EPS 0x30 and ABS 0x22 body modules');
  assert.strictEqual(sawAbsSds, true, 'ABS Bosch 8.1/9.0 must send SDS 10 83 after AT FI');
  const epsRes = bodyFound.find(x => x.module.id === 'eps_30');
  const absRes = bodyFound.find(x => x.module.id === 'abs_b81_90');
  assert.ok(epsRes.dtcs.some(e => e.code === 'C1002'), 'EPS must decode C1002');
  assert.ok(absRes.dtcs.some(e => e.code === 'C0035'), 'ABS must decode C0035');
  assert.strictEqual(await ctx.VazBodyScanner.clearBodyModuleDtc(elmBody, 'abs_b81_90'), true);
});

// 74. Блок B: VAG TP 2.0 поверх CAN 11-bit (открытие канала, keep-alive A3, чтение групп измерений и DTC)
test('Block B: VagTp20Protocol opens dynamic CAN channel, maintains keep-alive, decodes measuring blocks, and reads/clears DTCs', async () => {
  const { ctx } = loadAppContext();
  let curSh = '';
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up.startsWith('ATSH')) { curSh = up.slice(4); return 'OK'; }
    // Channel Setup Request на ID 200 для модуля 0x01 (Engine): ответ 201 00 D0 00 03 40 07 01 -> RX=300, TX=740
    if (curSh === '200' && up === '01C00010000301') return '201 00 D0 00 03 40 07 01';
    // Channel Parameters A0 -> A1
    if (curSh === '740' && up.startsWith('A0')) return '300 A1 0F 8A FF 32 FF';
    // Keep-Alive A3 -> A1
    if (curSh === '740' && up === 'A3') return '300 A1 0F 8A FF 32 FF';
    // Close channel A8
    if (curSh === '740' && up === 'A8') return '300 A8';
    // ACK (B0..BF) на финальный пакет
    if (curSh === '740' && /^B[0-9A-F]$/.test(up)) return 'NO DATA';
    // Start session 10 89 -> 50 89
    if (curSh === '740' && up.endsWith('00021089')) return '300 10 00 02 50 89';
    // Ident 1A 9B -> 5A 9B + "06A906033DM 1.6L"
    if (curSh === '740' && up.endsWith('00021A9B')) {
      const txt = Buffer.from('06A906033DM 1.6L').toString('hex').toUpperCase(); // 16 bytes -> total 18 = 0x12
      return [
        `300 20 00 12 5A 9B ${txt.slice(0, 6)}`,
        `300 21 ${txt.slice(6, 20)}`,
        `300 12 ${txt.slice(20)}`
      ].join('\r\n');
    }
    // Group 001 (21 01): Cell1 k=01 (RPM: 0.2*20*210=840), Cell2 k=05 (Temp: 10*(190-100)*0.1=90C), Cell3 k=14 (STFT: 10*(132-128)/128=+0.31%)
    if (curSh === '740' && up.endsWith('00022101')) {
      return [
        '300 23 00 0B 61 01 01 14 D2',
        '300 14 05 0A BE 14 0A 84'
      ].join('\r\n');
    }
    // Group 002 (21 02): Cell1 RPM, Cell2 Load k=02 (0.002*100*125=25%), Cell3 Inj k=16 (0.001*20*190=3.80ms), Cell4 MAF k=19
    if (curSh === '740' && up.endsWith('00022102')) {
      return [
        '300 25 00 0E 61 02 01 14 D2',
        '300 26 02 64 7D 16 14 BE 19',
        '300 17 00 02'
      ].join('\r\n');
    }
    // DTC Read 18 02 FF 00 -> 58 01 01 71 60 (P0171 active)
    if (curSh === '740' && up.endsWith('00041802FF00')) return '300 18 00 05 58 01 01 71 60';
    // DTC Clear 14 FF 00 -> 54 FF 00
    if (curSh === '740' && up.endsWith('000314FF00')) return '300 19 00 03 54 FF 00';
    return 'NO DATA';
  });

  const vag = new ctx.VagTp20Protocol(elm, { id: 'vag_tp20', name: 'VAG TP 2.0', moduleAddr: 0x01 });
  vag.delay = async () => {};
  await vag.initEcu();
  assert.strictEqual(vag.channelOpen, true);
  assert.strictEqual(vag.txCanId, '740');
  assert.strictEqual(vag.rxCanId, '300');
  assert.ok(vag.ecuPartNumber.includes('06A906033DM'), `Expected VAG part number, got ${vag.ecuPartNumber}`);

  assert.strictEqual(await vag.sendKeepAlive(), true, 'Keep-alive A3 must receive A1');

  const d = await vag.pollCycle();
  assert.strictEqual(d.rpm, 840);
  assert.strictEqual(d.temp, 90);
  assert.strictEqual(d.injTime, 3.8);

  const dtcs = await vag.readDtcCodes();
  assert.ok(dtcs.length === 1 && dtcs[0].code === 'P0171' && dtcs[0].isActive === true, 'VAG TP 2.0 must decode P0171');
  assert.strictEqual(await vag.clearDtcCodes(), true);
  await vag.stopSession();
  assert.strictEqual(vag.channelOpen, false);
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
  const prepIos = fs.readFileSync(path.join(ROOT, 'scripts', 'prepare-ios.mjs'), 'utf8');

  assert.ok(wifiSwift.includes('import Network') && wifiSwift.includes('NWConnection') && wifiSwift.includes('noDelay = true'), 'WifiTcpTransportManager.swift must use Apple Network.framework NWConnection with TCP noDelay');
  assert.ok(pluginSwift.includes('connectWifi') && pluginSwift.includes('listBondedSppDevices') && pluginSwift.includes('connectSpp'), 'M73BlePlugin.swift must bridge Wi-Fi TCP and SPP contract methods');
  assert.ok(podspec.includes("'Network'"), 'M73BlePlugin.podspec must link Network framework');
  assert.ok(prepIos.includes('NSLocalNetworkUsageDescription'), 'prepare-ios.mjs must inject NSLocalNetworkUsageDescription for Wi-Fi ELM327');
});

// 76. P0 регрессии оркестратора (C1/C2/C3/C8): изоляция M73 от OBD-II/VAG, _finishBusy, _shouldArmNativeBg, Wi-Fi/SPP resume, терминал и Паспорт ЭБУ
test('P0 orchestration: non-M73 protocols isolate m73.isInitialized, _finishBusy restarts polling, Wi-Fi/SPP survive resume, VAG hides OBD-only buttons', async () => {
  const stopBgPayloads = [];
  const mockPlugin = {
    addListener() { return Promise.resolve({ remove() {} }); },
    async configureBackgroundPolling() { return {}; },
    async stopBackgroundPolling() {
      return stopBgPayloads.shift() || { bleConnected: false, transportConnected: true, frames: [], tripId: 0 };
    },
    async getPendingBackgroundLog() { return { pending: false }; },
    async clearPendingBackgroundLog() { return {}; },
    async disconnect() { return {}; },
    async send() { return { response: 'OK', rttMs: 10, zeroRxTimeouts: 0 }; },
    async startPollingStream() {},
    async stopPollingStream() {}
  };

  const { ctx, app } = makeTestApp({
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: { M73Ble: mockPlugin }
    }
  });
  app.isNativeApp = true;

  // 1) Выбираем OBD-II профиль: _pollLoop и _finishBusy не должны взводить m73.isInitialized и слать M73 K-Line команды
  await app.selectVehicleProfile('obd2_auto');
  const sentCmds = [];
  const fakeElm = makeFakeElm((cmd) => {
    sentCmds.push(cmd.replace(/\s+/g, '').toUpperCase());
    return 'OK';
  });
  fakeElm.isConnected = true;
  fakeElm.transportType = 'ble';
  app.elm = fakeElm;
  app.protocol.elm = fakeElm;
  app.m73.elm = fakeElm;
  app.m73.isInitialized = false;
  app.protocol.isInitialized = true;
  app.shouldBeConnected = true;
  app.currentTab = 'tab-dashboard';

  // _shouldArmNativeBg обязан быть false на OBD-II даже при BLE
  assert.strictEqual(app._shouldArmNativeBg(), false, '_shouldArmNativeBg must be false for OBD-II profile');

  // _finishBusy на OBD-II перезапускает опрос через getActiveProtocol().isInitialized (даже при m73.isInitialized === false)
  let pollingStarted = 0;
  app.startContinuousPolling = () => { pollingStarted++; };
  app.isActuatorBusy = true;
  await app._finishBusy(true);
  assert.strictEqual(app.m73.isInitialized, false, '_finishBusy on OBD-II must not mark m73.isInitialized');
  assert.strictEqual(pollingStarted, 1, '_finishBusy must restart polling via active protocol isInitialized');
  assert.ok(!sentCmds.some(c => c.includes('ATSH8110F1')), '_finishBusy on OBD-II must never send M73 K-Line header AT SH 81 10 F1');

  // _reinitAfterTerminal и _restoreTerminalBusConfig делегируют активному протоколу (не m73.initEcu)
  let m73InitCalled = 0;
  let obdInitCalled = 0;
  let obdRestoreCalled = 0;
  app.m73.initEcu = async () => { m73InitCalled++; return true; };
  app.protocol.initEcu = async () => { obdInitCalled++; app.protocol.isInitialized = true; return true; };
  app.protocol.restoreBusConfig = async () => { obdRestoreCalled++; return true; };
  app._terminalNeedsFullReinit = true;
  await app._reinitAfterTerminal();
  assert.strictEqual(m73InitCalled, 0, '_reinitAfterTerminal on OBD-II must not call m73.initEcu');
  assert.strictEqual(obdInitCalled, 1, '_reinitAfterTerminal on OBD-II must call active protocol initEcu');
  sentCmds.length = 0;
  await app._restoreTerminalBusConfig();
  assert.strictEqual(obdRestoreCalled, 1, '_restoreTerminalBusConfig on OBD-II must call active protocol restoreBusConfig');
  assert.ok(!sentCmds.some(c => c.includes('ATSH8110F1')), '_restoreTerminalBusConfig on OBD-II must not leak M73 AT SH 81 10 F1');

  // 2) _shouldArmNativeBg для M73 на Wi-Fi и SPP обязан быть false, на BLE — true
  await app.selectVehicleProfile('vaz_m73');
  app.elm.isConnected = true;
  app.userExplicitDisconnect = false;
  app._disconnecting = false;
  app.shouldBeConnected = true;
  app.m73.isInitialized = true;
  app.elm.transportType = 'wifi';
  assert.strictEqual(app._shouldArmNativeBg(), false, '_shouldArmNativeBg must be false for Wi-Fi transport');
  app.elm.transportType = 'spp';
  assert.strictEqual(app._shouldArmNativeBg(), false, '_shouldArmNativeBg must be false for SPP transport');
  app.elm.transportType = 'ble';
  assert.strictEqual(app._shouldArmNativeBg(), true, '_shouldArmNativeBg must be true for M73 + BLE');

  // 3) _resumeFromNativeBackground на Wi-Fi/SPP при bleConnected: false, transportConnected: true НЕ рвёт соединение
  app.elm.transportType = 'wifi';
  app.elm.isConnected = true;
  app.shouldBeConnected = true;
  stopBgPayloads.push({ bleConnected: false, transportConnected: true, frames: [], tripId: 0 });
  await app._resumeFromNativeBackground();
  assert.strictEqual(app.elm.isConnected, true, 'Wi-Fi transport must stay connected when stopBackgroundPolling returns transportConnected=true and bleConnected=false');

  // А при transportConnected: false соединение корректно помечается разорванным
  stopBgPayloads.push({ bleConnected: false, transportConnected: false, frames: [], tripId: 0 });
  await app._resumeFromNativeBackground();
  assert.strictEqual(app.elm.isConnected, false, 'Transport must be marked disconnected when transportConnected=false');

  // 4) Кнопки Паспорта ЭБУ для VAG TP 2.0 скрывают неподдерживаемые OBD-II кнопки (C8), а OBD-II скрывает M73 АЦП/Тесты
  await app.selectVehicleProfile('obd2_auto');
  assert.strictEqual(app.m73AdcContent.style.display, 'none', 'OBD-II mode must hide M73 ADC content');
  assert.strictEqual(app.m73ActuatorsContent.style.display, 'none', 'OBD-II mode must hide M73 actuators content');
  assert.strictEqual(app.btnRunReadiness.style.display, 'inline-flex', 'OBD-II profile must show Readiness button');
  assert.strictEqual(app.btnRunMode06.style.display, 'inline-flex', 'OBD-II profile must show Mode 06 button');
  assert.strictEqual(app.btnRunFreezeFrame.style.display, 'inline-flex', 'OBD-II profile must show FreezeFrame button');
  assert.strictEqual(app.btnRunEcuScan.style.display, 'inline-flex', 'OBD-II profile must show CAN ECU scan button');

  await app.selectVehicleProfile('vag_tp20');
  assert.strictEqual(app.btnRunReadiness.style.display, 'none', 'VAG TP 2.0 must hide unsupported Readiness button');
  assert.strictEqual(app.btnRunMode06.style.display, 'none', 'VAG TP 2.0 must hide unsupported Mode 06 button');
  assert.strictEqual(app.btnRunFreezeFrame.style.display, 'none', 'VAG TP 2.0 must hide unsupported FreezeFrame button');
  assert.strictEqual(app.btnRunEcuScan.style.display, 'none', 'VAG TP 2.0 must hide unsupported CAN ECU scan button');
});

// 77. P1 регрессии ElmState и NativeElm327BLE: AT CRA после resetBusState, смена STN->ELM, очередь send/_connGen и валидация Wi-Fi
test('P1 ElmState & NativeElm327BLE: AT CRA resets after resetBusState, STN->ELM clears caps, send serializes and validates Wi-Fi', async () => {
  const { ctx } = loadAppContext();
  const st = new ctx.ElmState();
  let mode = 'stn';
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATI') return 'ELM327 v1.5';
    if (up === 'STI') return mode === 'stn' ? 'STN2120 v5.6' : '?';
    if (up === 'VTI') return mode === 'stn' ? 'vLinker MC+ v2.2' : '?';
    return 'OK';
  });

  await st.detectAdapterCapabilities(elm);
  assert.strictEqual(st.supportsST, true);
  assert.strictEqual(st.supportsVT, true);

  // После resetBusState() rxFilter неизвестен -> sendIfChanged('AT CRA') ОБЯЗАН реально отправить AT CRA
  st.resetBusState();
  const beforeCra = elm.sent.length;
  await st.sendIfChanged(elm, 'AT CRA');
  assert.strictEqual(elm.sent.length, beforeCra + 1, 'AT CRA must not be skipped right after resetBusState()');
  // Повторный AT CRA после уже известного сброса может быть пропущен
  await st.sendIfChanged(elm, 'AT CRA');
  assert.strictEqual(elm.sent.length, beforeCra + 1, 'Second consecutive AT CRA should be skipped');

  // Смена адаптера STN/vLinker -> обычный ELM327 обязана сбросить supportsST и supportsVT
  mode = 'elm';
  st.reset(true);
  const info2 = await st.detectAdapterCapabilities(elm);
  assert.strictEqual(info2.supportsST, false, 'supportsST must reset to false on plain ELM327');
  assert.strictEqual(info2.supportsVT, false, 'supportsVT must reset to false on plain ELM327');

  // NativeElm327BLE: сериализация send(), отбрасывание устаревшего _connGen и валидация Wi-Fi
  const sendOrder = [];
  let releaseFirst = null;
  let disconnectCount = 0;
  const nativeEnv = loadAppContext({
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        M73Ble: {
          addListener() { return Promise.resolve({ remove() {} }); },
          async connectWifi(opts) {
            return { id: `wifi:${opts.host}:${opts.port}`, name: 'WiFi', host: opts.host, port: opts.port, transport: 'wifi' };
          },
          async disconnect() { disconnectCount++; },
          async send(opts) {
            sendOrder.push(`start:${opts.cmd}`);
            if (opts.cmd === 'CMD1') {
              await new Promise(r => { releaseFirst = r; });
            }
            sendOrder.push(`end:${opts.cmd}`);
            return { response: `RESP:${opts.cmd}`, rttMs: 5, zeroRxTimeouts: 0 };
          }
        }
      }
    }
  });

  const tr = new nativeEnv.ctx.NativeElm327BLE();
  await assert.rejects(
    () => tr._connectTarget({ transport: 'wifi', host: 'bad host!!', port: 35000 }),
    /хост|IP|адрес|host/i,
    'Invalid Wi-Fi host must be rejected'
  );
  await assert.rejects(
    () => tr._connectTarget({ transport: 'wifi', host: '192.168.0.10', port: 99999 }),
    /порт|port/i,
    'Out-of-range Wi-Fi port must be rejected'
  );

  await tr._connectTarget({ transport: 'wifi', host: '192.168.0.10', port: 35000 });
  const p1 = tr.send('CMD1', 1000);
  const p2 = tr.send('CMD2', 1000);
  await new Promise(r => setTimeout(r, 10));
  assert.deepStrictEqual(sendOrder, ['start:CMD1'], 'Concurrent native send() calls must be serialized');
  releaseFirst();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.strictEqual(r1, 'RESP:CMD1');
  assert.strictEqual(r2, 'RESP:CMD2');
  assert.deepStrictEqual(sendOrder, ['start:CMD1', 'end:CMD1', 'start:CMD2', 'end:CMD2']);
  assert.strictEqual(disconnectCount, 0);
});

// 78. P1 регрессии FormulaEngine и UnitConverter: BITS 32-bit unsigned, -2^2, 2^-3, валидация RPN и prototype-safe UnitConverter
test('P1 FormulaEngine & UnitConverter: unsigned 32-bit BITS, ^ vs unary minus precedence, RPN validation, prototype safety', () => {
  const { ctx } = loadAppContext();
  const fe = new ctx.FormulaEngine();

  // 32-bit unsigned BITS (бит 31 установлен -> не должен быть отрицательным)
  const bitsVal = fe.evaluate('BITS((A*16777216)+(B*65536)+(C*256)+D, 0, 32)', new Uint8Array([0x80, 0x00, 0x00, 0x01]));
  assert.strictEqual(bitsVal, 2147483649, `BITS(..., 0, 32) must return unsigned 2147483649, got ${bitsVal}`);

  // Приоритет унарного минуса и возведения в степень
  assert.strictEqual(fe.evaluate('-2^2', new Uint8Array([0])), -4, '-2^2 must evaluate to -4');
  assert.strictEqual(fe.evaluate('2^-3', new Uint8Array([0])), 0.125, '2^-3 must evaluate to 0.125');

  // Валидация битых выражений и арности
  for (const bad of ['A +', 'A B', 'ABS(1,)', 'IF()', '0x', 'MAX(10, ABS(1,))', 'A + '.repeat(200)]) {
    assert.throws(() => fe.compile(bad), `FormulaEngine.compile must reject invalid expression: "${bad.slice(0, 30)}"`);
  }

  // UnitConverter.convert без уязвимости Object.prototype
  const protoRes = ctx.UnitConverter.convert(100, 'constructor', 'bar');
  assert.strictEqual(protoRes, 100, 'UnitConverter.convert must safely ignore Object.prototype keys like "constructor"');
});

// 79. P1 регрессии Obd2Protocol: Multi-PID partial fallback, Multi-ECU 7E8 приоритет, finally KWP vs CAN, Mode 06 CAN guard
test('P1 Obd2Protocol: Multi-PID partial fallback, Multi-ECU 7E8 priority, KWP vs CAN finally restore, Mode 06 guard', async () => {
  const { ctx } = loadAppContext();

  // 1) CAN: Multi-PID возвращает только 1 PID из 2 (partial reply) + Multi-ECU 7E8 и 7E9 в одном ответе
  const singleQueried = [];
  const elmCan = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATDPN') return 'A6';
    // Поддерживаются 05 (Temp) и 0C (RPM) и 0D (Speed)
    if (up === '0100') return '7E8 06 41 00 08 18 00 00';
    // Multi-PID запрос (>4 символов): ЭБУ отвечает только на 0C, теряя остальные PID
    if (up.startsWith('01') && up.length > 4) {
      return '7E9 04 41 0C 07 D0\r\n7E8 04 41 0C 1F 40'; // 7E9 = 500 rpm (TCM), 7E8 = 2000 rpm (ECM)
    }
    if (up === '010C' || up === '010C1') {
      singleQueried.push('0C');
      return '7E9 04 41 0C 07 D0\r\n7E8 04 41 0C 1F 40'; // 7E8 должен победить 7E9 независимо от порядка
    }
    if (up === '0105' || up === '01051') {
      singleQueried.push('05');
      return '7E8 03 41 05 82'; // 130 - 40 = 90 C
    }
    if (up === '010D' || up === '010D1') {
      singleQueried.push('0D');
      return '7E8 03 41 0D 3C'; // 60 km/h
    }
    return 'OK';
  });

  const obdCan = new ctx.Obd2Protocol(elmCan, { id: 'obd2_auto', name: 'OBD', protocolCode: '6', defaultHeader: '7DF' });
  await obdCan.initEcu();
  const data = await obdCan.pollCycle(['rpm', 'temp', 'speed']);
  assert.strictEqual(data.rpm, 2000, '7E8 (ECM) RPM=2000 must take priority over 7E9 (TCM) RPM=500');
  assert.strictEqual(data.temp, 90, 'Partial Multi-PID reply must fall back so missing PID 05 (temp=90) is still decoded');
  assert.strictEqual(data.speed, 60, 'Partial Multi-PID reply must fall back so missing PID 0D (speed=60) is still decoded');

  // 2) KWP2000 (protocolCode 5): _restorePollingBusConfig не шлёт CAN-тайминги AT AT 2 / AT ST 19, а readMode06Tests блокируется CAN guard
  const kwpCmds = [];
  const elmKwp = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    kwpCmds.push(up);
    if (up === 'ATDPN') return '5';
    if (up === '0100') return '48 6B 10 41 00 08 18 00 00';
    return 'OK';
  });
  const obdKwp = new ctx.Obd2Protocol(elmKwp, { id: 'obd2_kwp', name: 'OBD KWP', protocolCode: '5' });
  await obdKwp.initEcu();
  kwpCmds.length = 0;
  await obdKwp._restorePollingBusConfig(true);
  assert.ok(!kwpCmds.includes('ATAT2') && !kwpCmds.includes('ATST19'), 'KWP2000 bus restore must not send CAN-only AT AT 2 / AT ST 19');

  await assert.rejects(
    () => obdKwp.readMode06Tests(),
    /CAN/i,
    'readMode06Tests must reject with CAN-only guard error on non-CAN KWP bus'
  );
});

// 80. P0/P1 регрессии VagTp20Protocol, ItelmaM73Protocol и VazExtendedProtocol
test('P0/P1 protocols: VAG TP 2.0 final ACK 0/500ms + split ACK B1 + VAG DTC, M73 2105 short frame, VAZ CAN FC + Bosch 7.9.7+', async () => {
  const { ctx } = loadAppContext();

  // 1) VagTp20Protocol: финальный ACK с суффиксом '0' и таймаутом >= 500 мс, раздельный ACK B1 -> дочитывание A3, stopSession сбрасывает AT CRA / AT CAF 1, count===0 и VAG-коды
  const sentWithTimeout = [];
  let curSh = '';
  let splitStage = 0;
  const elmVag = {
    sent: [],
    isConnected: true,
    state: new ctx.ElmState(),
    log() {},
    async send(cmd, timeout = 1500) {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      this.sent.push({ cmd, timeout });
      sentWithTimeout.push({ up, timeout });
      if (up.startsWith('ATSH')) { curSh = up.slice(4); return 'OK'; }
      if (curSh === '200' && up === '01C00010000301') return '201 00 D0 00 03 40 07 01';
      if (curSh === '740' && up.startsWith('A0')) return '300 A1 0F 8A FF 32 FF';
      if (curSh === '740' && up.endsWith('00021089')) return '300 10 00 02 50 89';
      if (curSh === '740' && up.endsWith('00021A9B')) return '300 11 00 06 5A 9B 31 32 33 34';
      // Раздельный ACK (сначала только B1, реальный ответ приходит на дочитывание A3)
      if (curSh === '740' && up.endsWith('00041802FF00')) {
        if (splitStage === 10) {
          // Сценарий count === 0 с хвостовым мусором: не должен декодировать фейковые DTC
          return '300 13 00 05 58 00 AA BB CC';
        }
        splitStage = 1;
        return '300 B1';
      }
      if (curSh === '740' && up === 'A3' && splitStage === 1) {
        splitStage = 0;
        // 1 VAG код: 0x0522 = 01314 (Engine Control Module), статус 0x60 (active)
        return '300 12 00 05 58 01 05 22 60';
      }
      if (curSh === '740' && up.endsWith('00022101')) return '300 14 00 02 61 01';
      if (curSh === '740' && /^B[0-9A-F]0$/.test(up)) return 'NO DATA';
      if (curSh === '740' && up === 'A8') return '300 A8';
      return 'OK';
    }
  };

  const vag = new ctx.VagTp20Protocol(elmVag, { id: 'vag_tp20', name: 'VAG', moduleAddr: 0x01 });
  vag.delay = async () => {};
  await vag.initEcu();

  const finalAckCalls = sentWithTimeout.filter(x => /^B[0-9A-F]0$/.test(x.up));
  assert.ok(finalAckCalls.length > 0 && finalAckCalls.every(x => x.timeout >= 500), 'VAG TP 2.0 final ACK must use suffix "0" and timeout >= 500ms');

  const dtcs = await vag.readDtcCodes();
  assert.strictEqual(dtcs.length, 1, 'Split ACK B1 followed by A3 response must decode DTC');
  assert.ok(dtcs[0].code.includes('01314'), `VAG 16-bit code 0x0522 must decode as 01314, got ${dtcs[0].code}`);

  // Проверка count === 0 (не парсить мусор даже при лишних хвостовых байтах)
  splitStage = 10;
  const zeroDtcs = await vag.readDtcCodes();
  assert.strictEqual(zeroDtcs.length, 0, 'VAG readDtcCodes must return [] when count === 0');

  await vag.stopSession();
  assert.ok(sentWithTimeout.some(x => x.up === 'ATCRA'), 'VAG stopSession() must reset AT CRA');
  assert.ok(sentWithTimeout.some(x => x.up === 'ATCAF1'), 'VAG stopSession() must restore AT CAF 1');

  // 2) ItelmaM73Protocol.parseFrame2105() на коротком кадре ровно 47 байт
  const m73 = new ctx.ItelmaM73Protocol(makeFakeElm(() => 'OK'));
  const short2105 = new Uint8Array(47);
  short2105[0] = 0x61; short2105[1] = 0x05;
  // Пробег в байтах 43..46 = 12345 (1234.5 км), а байтов 47..54 нет!
  short2105[43] = 0x00; short2105[44] = 0x00; short2105[45] = 0x30; short2105[46] = 0x39;
  const shortHex = Array.from(short2105).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const rec = m73.parseFrame2105(shortHex);
  assert.ok(rec !== null, '47-byte 2105 frame must parse');
  assert.strictEqual(rec.totalMileageKm, 1234.5);
  assert.strictEqual(rec.totalFuelLiters, null, 'Short 47-byte 2105 frame must return null totalFuelLiters (not 0)');
  assert.strictEqual(rec.totalEngineTimeMin, null, 'Short 47-byte 2105 frame must return null totalEngineTimeMin (not 0)');

  // 3) VazExtendedProtocol: формулы Bosch 7.9.7+ (t = N*0.75-48, U = N*0.073765, speed = N*1.25) и порядок Flow Control после _canDelegate.initEcu()
  const b797 = new Uint8Array(40);
  b797[0] = 0x61; b797[1] = 0x01;
  b797[11] = 184; // 184*0.75 - 48 = 90.0 C
  b797[15] = 21;  // 840 rpm
  b797[20] = 80;  // 80*1.25 = 100 km/h
  b797[21] = 190; // 190*0.073765 = 14.02 V
  const b797Hex = Array.from(b797).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const elmB797 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('B174DR03').toString('hex').toUpperCase();
    if (up === '2101') return b797Hex;
    return 'OK';
  });
  const vazB797 = new ctx.VazExtendedProtocol(elmB797, { id: 'vaz_b797', name: 'Bosch 7.9.7+', ecuFamily: 'vaz_b797' });
  vazB797.delay = async () => {};
  await vazB797.initEcu();
  const parsedB797 = await vazB797.pollCycle();
  assert.strictEqual(parsedB797.temp, 90);
  assert.strictEqual(parsedB797.speed, 100);
  assert.ok(Math.abs(parsedB797.voltage - 14.02) < 0.02, `Expected Bosch 7.9.7+ voltage ~14.02V, got ${parsedB797.voltage}`);

  const canCmds = [];
  const elmVazCan = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    canCmds.push(up);
    if (up === 'ATDPN') return 'A6';
    if (up === '22F189') return '7E8 10 0B 62 F1 89 49 37 36\r\n7E8 21 35 42 48 30 33 00 00'; // I765BH03 (M86)
    if (up === '0100') return '7E8 06 41 00 08 18 00 00';
    return 'OK';
  });
  const vazCan = new ctx.VazExtendedProtocol(elmVazCan, { id: 'vaz_m86', name: 'M86', ecuFamily: 'vaz_m86' });
  vazCan.delay = async () => {};
  await vazCan.initEcu();
  const lastAtz = canCmds.lastIndexOf('ATZ');
  const lastFc = Math.max(canCmds.lastIndexOf('ATFCSM1'), canCmds.lastIndexOf('ATFCSH7E0'));
  assert.ok(lastFc > lastAtz, 'VAZ CAN Flow Control must be configured AFTER _canDelegate.initEcu() AT Z');
});

// 81. P1 регрессии VehicleProfileManager, SpeedTestEngine, TripLogger и DashboardWidgetManager
test('P1 managers: Cyrillic IDs + QuotaExceededError + CSV BOM/bad formula, SpeedTest spike/pause/roll, TripLogger schema lock + injection, Widgets units/resetLayout/Infinity', async () => {
  const { ctx, app } = makeTestApp();

  // 1) VehicleProfileManager: кириллические ID уникальны, битая строка CSV не роняет валидные, QuotaExceededError пробрасывается
  const p1 = app.profileManager.importTorqueCsv(
    '\uFEFFName,ShortName,ModeAndPID,Equation,Min,Max,Units,Header\nТемп АКПП 1,АКПП1,221001,A-40,-40,160,°C,7E1\nБитая,BAD,221002,A +,0,100,x,7E1\nДавл масла 1,Масло1,221003,A*2,0,500,кПа,7E1',
    'Тойота 1'
  );
  const p2 = app.profileManager.importTorqueCsv(
    'Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header\nТемп АКПП 1,АКПП1,221001,A-40,-40,160,°C,7E1',
    'Хонда 1'
  );
  assert.notStrictEqual(p1.id, p2.id, 'Cyrillic profiles "Тойота 1" and "Хонда 1" must get distinct IDs');
  assert.strictEqual(p1.customPids.length, 2, 'CSV import must skip single broken formula and keep 2 valid PIDs');
  assert.notStrictEqual(p1.customPids[0].id, p1.customPids[1].id, 'Cyrillic PIDs must get distinct IDs');

  const origSetItem = ctx.localStorage.setItem;
  ctx.localStorage.setItem = () => {
    const err = new Error('QuotaExceededError');
    err.name = 'QuotaExceededError';
    throw err;
  };
  assert.throws(
    () => app.profileManager.saveCustomProfile({ id: 'quota_test', name: 'Quota', protocolType: 'obd2', customPids: [] }),
    /QuotaExceeded|памяти|переполнено/i,
    'QuotaExceededError must propagate from saveCustomProfile'
  );
  ctx.localStorage.setItem = origSetItem;

  // 2) SpeedTestEngine: пауза > 2500 мс, выброс 255 км/ч, ролл-старт 60-100, maxSpeed в idle
  const st = new ctx.SpeedTestEngine();
  st.feedSample(180, 500);
  assert.strictEqual(st.maxSpeed, 0, 'maxSpeed must not update while state is idle');
  st.arm('accel');
  st.feedSample(0, 1000);
  st.feedSample(10, 2000);
  const distBeforePause = st.distanceM;
  st.feedSample(10, 8000); // пауза 6000 мс (> 2500 мс) — не должна добавить фантомную дистанцию
  assert.strictEqual(st.distanceM, distBeforePause, 'Pause > 2500ms must not add phantom distance');
  st.feedSample(255, 8500); // невозможный выброс +245 км/ч за 0.5с — игнорируется
  assert.ok(st.maxSpeed < 50, `Spike 255 km/h must be rejected, got maxSpeed=${st.maxSpeed}`);

  // Ролл-старт 60-100 должен считать elapsedSec и distanceM
  st.arm('accel');
  st.feedSample(55, 10000);
  st.feedSample(65, 11000); // пересекли 60 в 10500
  st.feedSample(85, 12000);
  st.feedSample(105, 13000); // пересекли 100 в 12750 -> 2.25с
  const rollSnap = st.getSnapshot();
  assert.strictEqual(rollSnap.results.s60_100, 2.25);
  assert.ok(rollSnap.elapsedSec > 2 && rollSnap.distanceM > 40, `Roll-start must track elapsedSec and distanceM, got ${rollSnap.elapsedSec}s / ${rollSnap.distanceM}m`);

  // 3) TripLogger: сохранение activeColumns после stop() при смене профиля + CSV formula injection с пробелами/\n
  await app.selectVehicleProfile(p1.id);
  app.logger.start();
  app.logger.addPoint({
    rpm: 1500, speed: 50, mapKpa: 110,
    customSensors: { [p1.customPids[0].id]: 77, [p1.customPids[1].id]: 320 }
  });
  await app.logger.stop(1500);
  // Меняем профиль обратно на М73 (вызовет configureExtraColumns([]))
  await app.selectVehicleProfile('vaz_m73');
  const colsAfterSwitch = app.logger.getActiveColumns();
  assert.ok(colsAfterSwitch.length > 70, `Stopped OBD-II trip must keep its extended activeColumns after profile switch, got ${colsAfterSwitch.length}`);

  let exportedCsvText = '';
  const origShare = ctx.navigator.share;
  ctx.navigator.canShare = () => true;
  ctx.navigator.share = async (payload) => {
    if (payload && payload.files && payload.files[0]) {
      exportedCsvText = payload.files[0].textContent || '';
    }
  };
  await app.logger.exportToCsv(
    [[0, 1000]],
    'inj_test.csv',
    [' =HYPERLINK("http://evil")', '\n=CMD("x")']
  );
  ctx.navigator.share = origShare;
  assert.ok(exportedCsvText.includes("' =HYPERLINK") || exportedCsvText.includes('"\' =HYPERLINK'), `CSV must neutralize leading-space formula injection, got: ${exportedCsvText.slice(0, 120)}`);
  assert.ok(exportedCsvText.includes("'\n=CMD") || exportedCsvText.includes('"\'\n=CMD') || exportedCsvText.includes("'=CMD"), `CSV must neutralize leading-newline formula injection, got: ${exportedCsvText.slice(0, 120)}`);

  // 4) DashboardWidgetManager: UnitConverter в осциллографе + clearOscHistoryOnUnitChange + resetLayout + Infinity
  app.widgetManager.oscHistory.push(1.2, 1.5);
  app.setUnitPreferences({ pressure: 'bar' });
  assert.strictEqual(app.widgetManager.oscHistory.length, 0, 'setUnitPreferences must clear oscHistory via clearOscHistoryOnUnitChange()');

  const mapCh = app.widgetManager.oscChannels.mapKpa || { key: 'mapKpa', unit: 'кПа', min: 0, max: 250, decimals: 0 };
  const barMax = app.widgetManager._convertOscValue(mapCh, mapCh.max);
  assert.ok(Math.abs(barMax - 2.5) < 0.05, `Oscilloscope scale max 250 kPa in bar must be 2.5, got ${barMax}`);
  assert.strictEqual(app.widgetManager._getOscDisplayUnit(mapCh), 'бар');
  assert.ok(app.widgetManager._getOscDisplayDecimals(mapCh) >= 2, 'Bar display decimals must be >= 2');

  // resetLayout сохраняет динамические OBD-II / custom каналы в oscChannels
  await app.selectVehicleProfile(p1.id);
  const customKey = `custom:${p1.customPids[0].id}`;
  assert.ok(app.widgetManager.oscChannels[customKey], 'Custom osc channel must exist before resetLayout');
  app.widgetManager.resetLayout();
  assert.ok(app.widgetManager.oscChannels[customKey], 'Custom osc channel must survive resetLayout()');

  // updateDynamicWidgets с Infinity не должен выводить "Infinity" (выводит '—')
  const firstExtra = app.widgetManager.extraSensorsCatalog[0];
  app.widgetManager._activeSensorsDirty = true;
  app.widgetManager.updateDynamicWidgets({ [firstExtra.field]: Infinity }, { skipOscFeed: true });
  const extraEl = ctx.document.getElementById(`val_${firstExtra.id}`);
  assert.strictEqual(extraEl.textContent, '—', `updateDynamicWidgets must guard Infinity with "—", got "${extraEl.textContent}"`);
});

// 82. v60.2: Полное удаление #obdExtendedPanel, .obd-ext-* и методов _rebuildObdExtendedGrid/_updateObdExtendedValues
test('v60.2: #obdExtendedPanel, .obd-ext-* styles, and legacy OBD extended panel methods are completely removed', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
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
  assert.ok(!appSrc.includes('obdExtendedPanel') && !appSrc.includes('_rebuildObdExtendedGrid') && !appSrc.includes('_updateObdExtendedValues'), 'app.js must not reference obdExtendedPanel or its legacy methods');
  assert.ok(ktSrc.includes('"60.2.0"'), 'M73BlePlugin.kt fallback version must be 60.2.0');
  assert.ok(swiftSrc.includes('"60.2.0"'), 'M73BlePlugin.swift fallback version must be 60.2.0');
});

// Вспомогательная фабрика DOM-дерева с querySelector/querySelectorAll для интеграционных тестов виджетов v60.2
function makeInteractiveDashboardEnv() {
  const env = loadAppContext();
  const { doc, getOrCreateEl, elements } = env;

  function patchTreeOps(el) {
    if (!el || el._treePatched) return el;
    el._treePatched = true;
    let _innerHtml = el.innerHTML || '';
    Object.defineProperty(el, 'innerHTML', {
      get() { return _innerHtml; },
      set(val) {
        _innerHtml = String(val || '');
        if (_innerHtml === '' && Array.isArray(el.children)) {
          for (const ch of el.children) {
            if (ch) { ch.parentNode = null; ch.isConnected = false; }
          }
          el.children.length = 0;
        }
      },
      configurable: true
    });
    const origAppend = el.appendChild.bind(el);
    el.appendChild = (child) => {
      if (!child) return child;
      if (child.isFragment && Array.isArray(child.children)) {
        for (const item of child.children.slice()) {
          el.appendChild(item);
        }
        child.children.length = 0;
        return child;
      }
      if (child.parentNode && child.parentNode !== el && Array.isArray(child.parentNode.children)) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      const idxSelf = el.children.indexOf(child);
      if (idxSelf >= 0) el.children.splice(idxSelf, 1);
      patchTreeOps(child);
      return origAppend(child);
    };
    const origSetAttr = el.setAttribute.bind(el);
    el.setAttribute = (k, v) => {
      origSetAttr(k, v);
      if (k === 'id') elements.set(String(v), el);
    };
    el.querySelectorAll = (sel) => {
      const res = [];
      const walk = (node) => {
        for (const ch of (node.children || [])) {
          if (matchesSimpleSelector(ch, sel)) res.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return res;
    };
    el.querySelector = (sel) => {
      const list = el.querySelectorAll(sel);
      return list.length > 0 ? list[0] : null;
    };
    el.cloneNode = () => {
      const cl = doc.createElement(el.tagName || 'div');
      cl.className = el.className;
      cl.innerHTML = el.innerHTML;
      cl.textContent = el.textContent;
      return cl;
    };
    return el;
  }

  function matchesSimpleSelector(node, sel) {
    if (!node) return false;
    const s = String(sel || '').trim();
    if (s === '.dashboard-widget') return node.classList.contains('dashboard-widget');
    if (s === '.dashboard-widget:not(.widget-leaving)') {
      return node.classList.contains('dashboard-widget') && !node.classList.contains('widget-leaving');
    }
    if (s === '.widget-action-btn') return node.classList.contains('widget-action-btn');
    if (s === '.widget-btn-resize') return node.classList.contains('widget-btn-resize');
    if (s === '.widget-btn-remove') return node.classList.contains('widget-btn-remove');
    if (s === '.tile-unit') return node.classList.contains('tile-unit');
    if (s === '[id]') return Boolean(node.id);
    const attrMatch = s.match(/^\[data-widget-id="([^"]+)"\]$/);
    if (attrMatch) return node.getAttribute('data-widget-id') === attrMatch[1];
    if (s.startsWith('#')) return node.id === s.slice(1);
    return false;
  }

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.tagName = String(tag || 'div').toUpperCase();
    // Регистрируем динамически создаваемые элементы с id (например val_extra-stft, val_custom_*)
    let _id = '';
    Object.defineProperty(el, 'id', {
      get() { return _id; },
      set(v) {
        _id = String(v || '');
        if (_id) elements.set(_id, el);
      },
      configurable: true
    });
    return patchTreeOps(el);
  };
  doc.createDocumentFragment = () => ({
    isFragment: true,
    children: [],
    appendChild(child) {
      if (child) this.children.push(child);
      return child;
    }
  });

  const grid = patchTreeOps(getOrCreateEl('dashboardGrid'));
  patchTreeOps(getOrCreateEl('galleryList'));
  patchTreeOps(getOrCreateEl('oscWidgetChannelSelect'));
  patchTreeOps(getOrCreateEl('oscChannelSelect'));
  patchTreeOps(getOrCreateEl('modalOscilloscope'));
  patchTreeOps(getOrCreateEl('speedTestModal'));

  // Засеваем заводские карточки из STANDARD_WIDGETS_CATALOG как в index.html
  for (const wMeta of env.ctx.DashboardWidgetManager.STANDARD_WIDGETS_CATALOG) {
    const w = doc.createElement('div');
    w.className = `dashboard-widget ${wMeta.defaultSize === 'wide' ? 'widget-wide' : 'widget-compact'}`;
    w.setAttribute('data-widget-id', wMeta.id);
    w.setAttribute('data-title', wMeta.title);
    grid.appendChild(w);
  }

  const app = vm.runInContext('new M73Application()', env.ctx);
  app._alerts = [];
  app.showAlert = (msg, opts) => { app._alerts.push({ msg, opts }); };
  app.showConfirm = async () => true;
  app.delay = async () => {};
  return { ...env, app, grid };
}

// 83. v60.2: Единая матрица совместимости виджетов, галереи и осциллографа при переключении vaz_m73 / vaz_j72 / vag_tp20 / obd2_auto
test('v60.2: Profile switching filters dashboardGrid, gallery, and oscilloscope across vaz_m73, vaz_j72, vag_tp20, and obd2_auto', async () => {
  const { app, grid, getOrCreateEl } = makeInteractiveDashboardEnv();
  const wm = app.widgetManager;
  const getGridIds = () => grid.querySelectorAll('.dashboard-widget').map(w => w.getAttribute('data-widget-id'));
  const getGalleryIds = () => {
    wm._populateGallery();
    return getOrCreateEl('galleryList').children.map(r => r.getAttribute('data-id'));
  };
  const getOscIds = () => Object.keys(wm.oscChannels);

  // 1) ВАЗ М73 (по умолчанию): полный набор М73, без OBD-II плиток
  const m73Grid = getGridIds();
  const m73Gallery = getGalleryIds();
  const m73Osc = getOscIds();
  assert.ok(m73Grid.includes('misfires') && m73Grid.includes('rough-road') && m73Grid.includes('iac') && m73Grid.includes('altitude') && m73Grid.includes('target-lambda') && m73Grid.includes('ecu-flags'), 'M73 grid must contain M73-specific widgets');
  assert.ok(!m73Grid.includes('extra-boost') && !m73Grid.includes('extra-oil-temp') && !m73Grid.includes('extra-cat-temp'), 'M73 grid must not contain OBD-II tiles');
  assert.ok(!m73Gallery.includes('extra-boost') && !m73Gallery.includes('extra-oil-temp') && !m73Gallery.includes('extra-fuel-level'), 'M73 gallery must hide OBD-II-only widgets');
  assert.ok(m73Osc.includes('o2Volt') && m73Osc.includes('o2Volt2') && m73Osc.includes('sparkRetard') && !m73Osc.includes('boostKpa') && !m73Osc.includes('oilTemp'), 'M73 oscilloscope must show M73 channels only');

  // 2) ВАЗ K-Line (Январь 7.2): без М73-only и без OBD-II плиток
  await app.selectVehicleProfile('vaz_j72');
  const j72Grid = getGridIds();
  const j72Gallery = getGalleryIds();
  const j72Osc = getOscIds();
  assert.ok(j72Grid.includes('hero-gauges') && j72Grid.includes('maf') && j72Grid.includes('cycle-air') && j72Grid.includes('inj-time') && j72Grid.includes('duty') && j72Grid.includes('iac') && j72Grid.includes('ecu-flags') && j72Grid.includes('logger-card'), 'J7.2 grid must contain VAZ K-Line widgets');
  assert.ok(!j72Grid.includes('misfires') && !j72Grid.includes('rough-road') && !j72Grid.includes('altitude') && !j72Grid.includes('target-lambda') && !j72Grid.includes('extra-boost') && !j72Grid.includes('extra-oil-temp'), 'J7.2 grid must exclude M73-only and OBD-II widgets');
  assert.ok(!j72Gallery.includes('misfires') && !j72Gallery.includes('rough-road') && !j72Gallery.includes('extra-boost') && !j72Gallery.includes('extra-cat-temp'), 'J7.2 gallery must exclude M73-only and OBD-II widgets');
  assert.ok(j72Osc.includes('o2Volt') && j72Osc.includes('injTime') && !j72Osc.includes('o2Volt2') && !j72Osc.includes('boostKpa'), 'J7.2 oscilloscope must show VAZ K-Line channels only');

  // 3) VAG TP 2.0: только поля групп 001–005, осциллограф автоматически переключается с недоступного o2Volt на rpm
  wm.setOscChannel('o2Volt');
  assert.strictEqual(wm.oscChannel, 'o2Volt');
  await app.selectVehicleProfile('vag_tp20');
  const vagGrid = getGridIds();
  const vagGallery = getGalleryIds();
  const vagOsc = getOscIds();
  assert.ok(vagGrid.includes('hero-gauges') && vagGrid.includes('temp') && vagGrid.includes('intake-temp') && vagGrid.includes('maf') && vagGrid.includes('inj-time') && vagGrid.includes('spark') && vagGrid.includes('throttle') && vagGrid.includes('voltage') && vagGrid.includes('calc-load') && vagGrid.includes('extra-stft') && vagGrid.includes('fuel-rate') && vagGrid.includes('o2-volt') && vagGrid.includes('logger-card'), 'VAG grid must include groups 001-005 widgets');
  assert.ok(!vagGrid.includes('misfires') && !vagGrid.includes('duty') && !vagGrid.includes('iac') && !vagGrid.includes('ecu-flags') && !vagGrid.includes('extra-boost') && !vagGrid.includes('extra-ltft') && !vagGrid.includes('extra-oil-temp'), 'VAG grid must exclude unsupported M73/OBD2 widgets');
  assert.ok(!vagGallery.includes('misfires') && !vagGallery.includes('extra-boost') && !vagGallery.includes('extra-oil-temp'), 'VAG gallery must exclude unsupported widgets');
  assert.ok(vagOsc.includes('rpm') && vagOsc.includes('stft') && vagOsc.includes('injTime') && !vagOsc.includes('o2Volt') && !vagOsc.includes('boostKpa'), 'VAG oscilloscope must expose VAG channels only');
  assert.strictEqual(wm.oscChannel, 'rpm', 'Oscilloscope must auto-switch to rpm when previous channel o2Volt is unavailable on VAG');

  // 4) OBD-II (obd2_auto): базовые общие + OBD-II плитки в единой сетке #dashboardGrid, без M73-only
  await app.selectVehicleProfile('obd2_auto');
  const obdGrid = getGridIds();
  const obdGallery = getGalleryIds();
  const obdOsc = getOscIds();
  assert.ok(obdGrid.includes('hero-gauges') && obdGrid.includes('extra-fuel-inst') && obdGrid.includes('extra-map') && obdGrid.includes('extra-boost') && obdGrid.includes('extra-stft') && obdGrid.includes('extra-ltft') && obdGrid.includes('extra-fuel-level') && obdGrid.includes('extra-oil-temp') && obdGrid.includes('extra-cat-temp') && obdGrid.includes('extra-ambient-temp') && obdGrid.includes('extra-fuel-pressure') && obdGrid.includes('extra-baro'), 'OBD-II grid must include all OBD-II tiles directly inside #dashboardGrid');
  assert.ok(!obdGrid.includes('misfires') && !obdGrid.includes('inj-time') && !obdGrid.includes('duty') && !obdGrid.includes('iac') && !obdGrid.includes('rough-road') && !obdGrid.includes('ecu-flags'), 'OBD-II grid must exclude M73/VAZ K-Line widgets');
  assert.ok(!obdGallery.includes('misfires') && !obdGallery.includes('iac') && !obdGallery.includes('rough-road'), 'OBD-II gallery must exclude M73-only widgets');
  assert.ok(obdOsc.includes('boostKpa') && obdOsc.includes('oilTemp') && obdOsc.includes('stft') && !obdOsc.includes('injTime') && !obdOsc.includes('duty'), 'OBD-II oscilloscope must expose OBD-II channels and exclude injTime/duty');
  const tileSelectOpts = getOrCreateEl('oscWidgetChannelSelect').children.map(o => o.value);
  const modalSelectOpts = getOrCreateEl('oscChannelSelect').children.map(o => o.value);
  assert.ok(tileSelectOpts.includes('boostKpa') && !tileSelectOpts.includes('injTime'), 'Oscilloscope tile <select> must match filtered OBD-II channels');
  assert.ok(modalSelectOpts.includes('boostKpa') && !modalSelectOpts.includes('injTime'), 'Oscilloscope modal <select> must match filtered OBD-II channels');

  // 5) ВАЗ CAN (Итэлма М86): работает через OBD-II/CAN группу (без М73-only пропусков и ДНД)
  await app.selectVehicleProfile('vaz_m86');
  const m86Grid = getGridIds();
  assert.strictEqual(wm.activeProfileGroup, 'obd2', 'vaz_m86 must resolve to obd2 group');
  assert.ok(m86Grid.includes('hero-gauges') && m86Grid.includes('extra-stft') && !m86Grid.includes('misfires') && !m86Grid.includes('rough-road'), 'vaz_m86 must show OBD-II/CAN widgets without M73-only widgets');
});

// 84. v60.2: Динамическая фильтрация после OBD-II initEcu() по supportedMode01Pids + Speed-Density + custom:* PIDs
test('v60.2: Dynamic OBD-II filtering after initEcu hides unsupported PIDs, preserves Speed-Density derived widgets, and integrates custom:* PIDs', async () => {
  const { app, grid, getOrCreateEl } = makeInteractiveDashboardEnv();
  const wm = app.widgetManager;
  const getGridIds = () => grid.querySelectorAll('.dashboard-widget').map(w => w.getAttribute('data-widget-id'));
  const getGalleryIds = () => {
    wm._populateGallery();
    return getOrCreateEl('galleryList').children.map(r => r.getAttribute('data-id'));
  };

  // Импортируем профиль с 2 кастомными PID: один поддерживается (221001), второй отклоняется ЭБУ (221002 -> NO DATA)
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
  // До подключения видны оба custom PID и все OBD-II карточки
  assert.ok(getGridIds().includes(`custom:${pidOk}`) && getGridIds().includes(`custom:${pidBad}`), 'Both custom PIDs must appear before initEcu');

  // Подключаем Speed-Density ЭБУ: поддерживает ТОЛЬКО 05(ECT), 0B(MAP), 0C(RPM), 0D(Speed), 0F(IAT) — БЕЗ MAF(10), OilTemp(5C), FuelLevel(2F), CatTemp(3C), STFT(06), LTFT(07), O2(14)
  const elm = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATDPN') return 'A6';
    // Bitmask 0100: bits 5(05)=0x08, 11(0B)=0x20, 12(0C)=0x10, 13(0D)=0x08, 15(0F)=0x02 => 08 3A 00 00
    if (up === '0100') return '7E8 06 41 00 08 3A 00 00';
    if (up === '221001') return '7E9 04 62 10 01 78'; // 120 - 40 = 80 °C
    if (up === '221002') return 'NO DATA';
    return 'OK';
  });
  app.elm = elm;
  app.protocol.elm = elm;
  await app.protocol.initEcu();
  app._applyProtocolCapabilitiesUI();

  const idsAfterInit = getGridIds();
  const galAfterInit = getGalleryIds();
  const oscAfterInit = Object.keys(wm.oscChannels);

  // Поддерживаемые + производные Speed-Density (maf, fuel-rate, extra-fuel-inst, extra-fuel-avg, extra-map, extra-boost) должны остаться
  assert.ok(idsAfterInit.includes('hero-gauges') && idsAfterInit.includes('temp') && idsAfterInit.includes('intake-temp') && idsAfterInit.includes('voltage'), 'Supported base widgets must remain visible');
  assert.ok(idsAfterInit.includes('maf') && idsAfterInit.includes('fuel-rate') && idsAfterInit.includes('extra-fuel-inst') && idsAfterInit.includes('extra-fuel-avg'), 'Speed-Density derived MAF and fuel l/100km must stay visible when MAP+RPM+Speed+IAT are supported');
  assert.ok(idsAfterInit.includes('extra-map') && idsAfterInit.includes('extra-boost'), 'MAP and Boost must stay visible when PID 0B is supported');
  assert.ok(idsAfterInit.includes(`custom:${pidOk}`), 'Supported custom PID must stay visible in #dashboardGrid');

  // Неподдерживаемые PID (oilTemp 5C, fuelLevel 2F, catTemp 3C, stft 06, ltft 07, fuelPressure 0A, baro 33, ambient 46, throttle 11, spark 0E, calcLoad 04, unsupported custom) скрыты везде
  for (const hiddenId of ['extra-oil-temp', 'extra-fuel-level', 'extra-cat-temp', 'extra-stft', 'extra-ltft', 'extra-fuel-pressure', 'extra-baro', 'extra-ambient-temp', 'throttle', 'spark', 'calc-load', `custom:${pidBad}`]) {
    assert.ok(!idsAfterInit.includes(hiddenId), `Unsupported widget ${hiddenId} must be hidden from #dashboardGrid after initEcu`);
    assert.ok(!galAfterInit.includes(hiddenId), `Unsupported widget ${hiddenId} must be hidden from gallery after initEcu`);
  }
  assert.ok(!oscAfterInit.includes('oilTemp') && !oscAfterInit.includes('fuelLevel') && !oscAfterInit.includes('o2Volt') && !oscAfterInit.includes(`custom:${pidBad}`), 'Unsupported channels must be hidden from oscilloscope');
  assert.ok(oscAfterInit.includes('rpm') && oscAfterInit.includes('mapKpa') && oscAfterInit.includes('boostKpa') && oscAfterInit.includes('maf') && oscAfterInit.includes('fuelInst100') && oscAfterInit.includes(`custom:${pidOk}`), 'Supported and Speed-Density channels must remain in oscilloscope');
  assert.strictEqual(wm.oscChannel, 'rpm', 'Oscilloscope must switch to rpm when o2Volt (PID 14) is not supported by ECU');

  // Проверяем обновление custom:* карточки через updateDynamicWidgets
  wm.updateDynamicWidgets({ rpm: 2000, mapKpa: 120, customSensors: { [pidOk]: 80 } }, { skipOscFeed: true });
  assert.strictEqual(getOrCreateEl(`val_custom_${pidOk}`).textContent, '80.00', 'Custom PID widget value must update inside #dashboardGrid');

  // Редактирование раскладки во время подключения к авто с урезанными PID не затирает временно скрытые (oilTemp) для других авто
  wm.toggleWidgetSize(grid.querySelector('[data-widget-id="temp"]'));
  await app.selectVehicleProfile('obd2_auto');
  assert.ok(getGridIds().includes('extra-oil-temp'), 'Saving layout on ECU without oilTemp must preserve extra-oil-temp for full OBD-II cars');
});

// 85. v60.2: Независимое сохранение раскладок по группам профилей и корректный getActiveObdSensorIds()
test('v60.2: Layouts persist independently per profile group and getActiveObdSensorIds collects from dashboardGrid, osc, SpeedTest, and logger', async () => {
  const { app, grid, win } = makeInteractiveDashboardEnv();
  const wm = app.widgetManager;
  const getGridIds = () => grid.querySelectorAll('.dashboard-widget').map(w => w.getAttribute('data-widget-id'));

  // 1) Кастомизируем раскладку М73: удаляем rough-road, меняем размер temp на wide
  const roughEl = grid.querySelector('[data-widget-id="rough-road"]');
  assert.ok(roughEl, 'rough-road must exist on default M73 grid');
  wm.removeWidget(roughEl, true);
  const tempElM73 = grid.querySelector('[data-widget-id="temp"]');
  wm.toggleWidgetSize(tempElM73);
  assert.strictEqual(tempElM73.classList.contains('widget-wide'), true);
  assert.ok(win.localStorage.getItem('carlab_dashboard_layout_v2'), 'M73 layout must save under m73 key');

  // 2) Переключаемся на OBD-II, кастомизируем раскладку OBD-II: удаляем extra-baro и extra-ambient-temp
  await app.selectVehicleProfile('obd2_auto');
  assert.strictEqual(wm.storageKey, 'carlab_dashboard_layout_v3_obd2');
  wm.removeWidget(grid.querySelector('[data-widget-id="extra-baro"]'), true);
  wm.removeWidget(grid.querySelector('[data-widget-id="extra-ambient-temp"]'), true);
  assert.ok(!getGridIds().includes('extra-baro') && !getGridIds().includes('extra-ambient-temp'));

  // 3) Возвращаемся на М73 — раскладка М73 не затёрта (rough-road удалён, temp wide)
  await app.selectVehicleProfile('vaz_m73');
  assert.strictEqual(wm.storageKey, 'carlab_dashboard_layout_v2');
  assert.ok(!getGridIds().includes('rough-road'), 'M73 removed widget must remain removed after switching to OBD-II and back');
  assert.strictEqual(grid.querySelector('[data-widget-id="temp"]').classList.contains('widget-wide'), true, 'M73 widget size must survive profile roundtrip');

  // 4) Возвращаемся на OBD-II — раскладка OBD-II тоже сохранена
  await app.selectVehicleProfile('obd2_auto');
  assert.ok(!getGridIds().includes('extra-baro') && !getGridIds().includes('extra-ambient-temp'), 'OBD-II custom removals must survive profile roundtrip');

  // 5) Проверяем getActiveObdSensorIds(): собирает датчики из #dashboardGrid + осциллографа + SpeedTest, а при записи лога возвращает null
  const customProf = app.profileManager.importTorqueCsv(
    'Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header\nТемп АКПП,ATF,221001,A-40,-40,160,°C,7E1',
    'Poll Scope Test'
  );
  const customId = customProf.customPids[0].id;
  await app.selectVehicleProfile(customProf.id);
  wm.setOscChannel('oilTemp');
  const activeIds = app.getActiveObdSensorIds();
  assert.ok(Array.isArray(activeIds), 'getActiveObdSensorIds must return array when logger is idle');
  assert.ok(activeIds.includes('rpm') && activeIds.includes('stft') && activeIds.includes('ltft') && activeIds.includes('boostKpa') && activeIds.includes('catTemp1') && activeIds.includes('oilTemp') && activeIds.includes(customId), `getActiveObdSensorIds must include visible OBD-II, osc, and custom:* sensors; got: ${activeIds.join(',')}`);
  assert.ok(!activeIds.includes('baroKpa') && !activeIds.includes('ambientTemp'), 'getActiveObdSensorIds must NOT include sensors removed from #dashboardGrid');

  // При записи CSV-лога возвращается null (опрос всех поддерживаемых PID)
  app.logger.isRecording = true;
  assert.strictEqual(app.getActiveObdSensorIds(), null, 'getActiveObdSensorIds must return null during active CSV recording');
  app.logger.isRecording = false;

  // При открытом SpeedTest без hero-gauges speed и rpm всё равно попадают в опрос
  wm.removeWidget(grid.querySelector('[data-widget-id="hero-gauges"]'), true);
  wm.setOscChannel('volt');
  app.speedTestModal.classList.add('open');
  const stIds = app.getActiveObdSensorIds();
  assert.ok(stIds.includes('speed') && stIds.includes('rpm'), 'Open SpeedTest modal must force speed and rpm polling');
  app.speedTestModal.classList.remove('open');
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL: ${t.name}\n  ${err && err.stack ? err.stack : err}`);
    }
  }
  console.log(`\nSummary: ${passed}/${tests.length} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
