/**
 * Регрессионные тесты протокола M73, транспорта Elm327BLE, ElmState и оркестрации M73Application.
 */

import assert from 'node:assert';
import { test } from 'vitest';
import { createMockElm } from '../src/transports/mock-elm.ts';
import { loadAppContext, makeTestApp, makeFakeElm, buildSample6101Hex } from './helpers/test-env.js';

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

// 10. Терминал: блокировка опасных KWP (2F, 30, 3D), блокировка при !isInitialized и при rpm > 0
test('M73Application sendManualCommand enforces safety for 2F/30/3D/1101, !isInitialized, and AT Z timeout', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  app.m73 = { isInitialized: false };
  app.currentTab = 'tab-terminal';

  // 10a: !isInitialized -> блокировка
  await app.sendManualCommand('2F 42 03');
  assert.strictEqual(app.elm.sent.length, 0, '2F must be blocked when !isInitialized');

  // 10b: isInitialized, speed=0, rpm=850 -> 11 01, 2F, 30 0E 06 FF (стартер) заблокированы при rpm > 0
  app.m73.isInitialized = true;
  app._readFresh2101ForSafety = async () => ({ speed: 0, rpm: 850 });
  for (const blockedCmd of ['11 01', '2F 42 03', '30 0E 06 FF', '30 01 06 FF']) {
    await app.sendManualCommand(blockedCmd);
    assert.strictEqual(app.elm.sent.length, 0, `${blockedCmd} must be blocked when rpm > 0`);
  }

  // 10c: безопасные на ХХ (вентилятор 0A, регулятор ХХ 42 07) разрешены при speed=0, rpm=850
  // и сохраняют пользовательский AT SH 84 10 F1 после проверки 21 01
  await app.sendManualCommand('AT SH 84 10 F1');
  app.elm.sent.length = 0;

  await app.sendManualCommand('30 0A 06 FF');
  const fanCmds = app.elm.sent.map(s => s.cmd);
  assert.ok(fanCmds.includes('AT SH 81 10 F1'), 'safety check must temporarily restore AT SH 81 10 F1');
  assert.strictEqual(fanCmds[fanCmds.length - 2], 'AT SH 84 10 F1', 'must restore user AT SH 84 10 F1 before sending 30 0A 06 FF');
  assert.strictEqual(fanCmds[fanCmds.length - 1], '30 0A 06 FF');

  app.elm.sent.length = 0;
  await app.sendManualCommand('30 42 07 58');
  assert.strictEqual(app.elm.sent[app.elm.sent.length - 1].cmd, '30 42 07 58');

  // 10d: speed=10 -> 3D заблокирована (не отправляется даже после восстановления 81 10 F1 для 21 01)
  app.elm.sent.length = 0;
  app._readFresh2101ForSafety = async () => ({ speed: 10, rpm: 0 });
  await app.sendManualCommand('3D 00 10');
  assert.ok(!app.elm.sent.some(s => s.cmd === '3D 00 10'), '3D must be blocked when speed > 0');

  // 10e: AT Z получает расширенный таймаут 2000 мс
  app.elm.sent.length = 0;
  await app.sendManualCommand('AT Z');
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
  const { app, win } = makeTestApp();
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
  const health = win.CarLabState.telemetry.adcHealth.value;
  assert.ok(health && health.summary.text.length > 0, 'adcHealth summary must be populated');
  assert.ok(!/Все.*в норме/i.test(health.summary.text), `Summary must not say all OK when channels are missing, got: "${health.summary.text}"`);
  assert.strictEqual(health.summary.orbClass, 'adc-status-orb status-orb-neutral');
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
  const { app, win } = makeTestApp();
  app.logger.isRecording = true;
  app.stopLogging = async () => { throw new Error('IDB quota exceeded'); };
  app._saveRawLogSnapshot = async () => { throw new Error('IDB unavailable'); };
  win.CarLabState.session.setConnectionState('connected');

  await app.handleDisconnectedState();
  assert.strictEqual(win.CarLabState.session.connectionState.value, 'disconnected', 'connectionState must reset to disconnected');
  assert.strictEqual(win.CarLabFeatures.connection.connectButtonLabel.value, 'Подключить', 'button label must reset to Подключить');
});

// 21. updateAdcUI / evaluateAdcHealth защищены от NaN и не красят прогрев ДК1 в warn
test('M73Application ADC UI prevents NaN and shows info Прогрев for cold engine O2', () => {
  const { app, win } = makeTestApp();
  app.updateAdcUI({ adc: { maf: undefined, tps: NaN, temp: null, o2: undefined, volt: undefined } });
  const h1 = win.CarLabState.telemetry.adcHealth.value;
  const { ADC_CHANNELS, formatAdcChannelValue } = win.CarLabFeatures.adc;
  const byKey = Object.fromEntries(ADC_CHANNELS.map(c => [c.key, c]));
  assert.strictEqual(formatAdcChannelValue(byKey.maf, h1.channels.maf.value), '—');
  assert.strictEqual(formatAdcChannelValue(byKey.tps, h1.channels.tps.value), '—');
  assert.strictEqual(formatAdcChannelValue(byKey.volt, h1.channels.volt.value), '—');
  assert.notStrictEqual(h1.channels.maf.status, 'danger', 'undefined MAF must not show danger');

  // Холодный заведённый двигатель (40°C, !o2Ready), ДК1 = 0.45 В -> info «Прогрев»
  app.m73._lastFrame2101At = Date.now();
  app.m73.latestData = { rpm: 1100, temp: 40, flags: { idle: true, o2Ready: false, fuelCut: false } };
  app.evaluateAdcHealth({ adc: { maf: 1.4, tps: 0.5, temp: 2.5, o2: 0.45, o2_2: 0.45, volt: 14.2 } });
  const h2 = win.CarLabState.telemetry.adcHealth.value;
  assert.strictEqual(h2.channels.o2.status, 'info', 'cold O2 ref voltage must be info, not warn');
  assert.strictEqual(h2.channels.o2_2.status, 'info', 'cold O2_2 ref voltage must be info, not warn');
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

// 28. Ручные AT IIA / AT SW помечают _terminalNeedsFullReinit
test('M73Application marks _terminalNeedsFullReinit on manual AT IIA and AT SW commands', async () => {
  const { app } = makeTestApp();
  app.elm = makeFakeElm();
  for (const cmd of ['AT IIA 10', 'AT SW 92']) {
    app._terminalNeedsFullReinit = false;
    await app.sendManualCommand(cmd);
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

  // 4) Кнопки Паспорта ЭБУ для VAG TP 2.0 скрывают неподдерживаемые OBD-II кнопки (C8), а OBD-II скрывает M73 АЦП/Тесты через capabilities
  await app.selectVehicleProfile('obd2_auto');
  assert.strictEqual(ctx.CarLabFeatures.adc.supportsAdc.value, false, 'OBD-II capabilities must disable M73 ADC view');
  assert.strictEqual(ctx.CarLabFeatures.actuators.supportsAnyActuatorFeature.value, false, 'OBD-II capabilities must disable M73 actuators view');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.readiness, true, 'OBD-II profile must enable Readiness');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.mode06, true, 'OBD-II profile must enable Mode 06');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.freezeFrame, true, 'OBD-II profile must enable FreezeFrame');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.canScan, true, 'OBD-II profile must enable CAN ECU scan');

  await app.selectVehicleProfile('vag_tp20');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.readiness, false, 'VAG TP 2.0 must disable unsupported Readiness');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.mode06, false, 'VAG TP 2.0 must disable unsupported Mode 06');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.freezeFrame, false, 'VAG TP 2.0 must disable unsupported FreezeFrame');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.canScan, false, 'VAG TP 2.0 must disable unsupported CAN ECU scan');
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

// MockElm327Adapter: симулятор M73 (2101/2103/2105/1800FF00), 7F..78 и таймауты
test('MockElm327Adapter simulates M73 2101/2103/2105/1800FF00, 7F..78 pending, and timeout scenarios', async () => {
  const { ctx } = loadAppContext();
  const mockElm = createMockElm({
    profile: 'm73',
    m73: { rpm: 1200, temp: 93, speed: 50 },
    m73Adc: { maf: 1.02, tps: 0.55 },
    m73Dtcs: [{ code: 'P0301', statusByte: 0x60 }],
    state: new ctx.ElmState()
  });
  const m73 = new ctx.ItelmaM73Protocol(mockElm);
  m73.isInitialized = true;

  const raw2101 = await mockElm.send('2101');
  const parsed2101 = m73.parseFrame2101(raw2101);
  assert.ok(parsed2101, 'MockElm327Adapter 2101 frame must parse');
  assert.strictEqual(parsed2101.rpm, 1200);
  assert.strictEqual(parsed2101.temp, 93);

  const raw2103 = await mockElm.send('2103');
  const parsed2103 = m73.parseFrame2103(raw2103);
  assert.ok(parsed2103 && parsed2103.adc, 'MockElm327Adapter 2103 ADC frame must parse');
  assert.ok(Math.abs(parsed2103.adc.maf - 1.02) < 0.02);

  const rec = await m73.readRecorder2105();
  assert.strictEqual(rec.vin, 'XTA21703090123456');
  assert.strictEqual(rec.totalMileageKm, 123456.7);

  mockElm.queuePending78('1800FF00', { serviceHex: '18', busFormat: 'kline' });
  const dtcs = await m73.readDtcCodes();
  assert.strictEqual(dtcs.length, 1);
  assert.strictEqual(dtcs[0].code, 'P0301');

  mockElm.queueTimeout('2101');
  await assert.rejects(() => mockElm.send('2101', 500), /Timeout: 2101/);
  assert.strictEqual(mockElm.consecutiveZeroRxTimeouts, 1);
});
