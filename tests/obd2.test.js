/**
 * Регрессионные тесты IsoTpParser, Obd2Protocol и VehicleProfileManager (OBDb / Torque / OBD-II).
 */

import assert from 'node:assert';
import { test } from 'vitest';
import { createMockElm } from '../src/transports/mock-elm.ts';
import { loadAppContext, makeTestApp, makeFakeElm } from './helpers/test-env.js';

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
  const proto = await pm.createProtocolInstance(elm, profObdb);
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

  // 4) OscilloscopeEngine + dashboard store: UnitConverter + clearHistoryOnUnitChange + resetDashboardLayout + Infinity guard
  app.oscEngine.oscHistory.push(1.2, 1.5);
  app.setUnitPreferences({ pressure: 'bar' });
  assert.strictEqual(app.oscEngine.oscHistory.length, 0, 'setUnitPreferences must clear oscHistory via clearHistoryOnUnitChange()');

  const mapCh = app.oscEngine.oscChannels.mapKpa || { id: 'mapKpa', title: 'MAP', shortTitle: 'MAP', unit: 'кПа', min: 0, max: 250, decimals: 0, color: '#00F5A0', groups: ['obd2'], extract: () => null };
  const barMax = app.oscEngine.convertValue(mapCh, mapCh.max);
  assert.ok(Math.abs(barMax - 2.5) < 0.05, `Oscilloscope scale max 250 kPa in bar must be 2.5, got ${barMax}`);
  assert.strictEqual(app.oscEngine.getDisplayUnit(mapCh), 'бар');
  assert.ok(app.oscEngine.getDisplayDecimals(mapCh) >= 2, 'Bar display decimals must be >= 2');

  // resetDashboardLayout сохраняет динамические OBD-II / custom каналы в oscChannels
  await app.selectVehicleProfile(p1.id);
  const customKey = `custom:${p1.customPids[0].id}`;
  assert.ok(app.oscEngine.oscChannels[customKey], 'Custom osc channel must exist before resetDashboardLayout');
  ctx.CarLabFeatures.dashboard.resetDashboardLayout();
  assert.ok(app.oscEngine.oscChannels[customKey], 'Custom osc channel must survive resetDashboardLayout()');

  // OscilloscopeEngine.feed() и telemetry store с Infinity не допускают Infinity
  const prevLen = app.oscEngine.oscHistory.length;
  app.oscEngine.feed({ mapKpa: Number.POSITIVE_INFINITY, rpm: Number.POSITIVE_INFINITY });
  assert.strictEqual(app.oscEngine.oscHistory.length, prevLen, 'OscilloscopeEngine.feed must ignore non-finite Infinity values');
});

// MockElm327Adapter: симулятор OBD-II (0100, Mode 01/03/09), 7F..78 и таймауты
test('MockElm327Adapter simulates OBD-II 0100/Mode 01/03/09, 7F..78 pending, and timeout scenarios', async () => {
  const { ctx } = loadAppContext();
  const mockElm = createMockElm({
    profile: 'obd2',
    vin: 'WVWZZZ1KZ9W123456',
    obd2: { rpm: 1500, speed: 60, temp: 88, mapKpa: 140, voltage: 14.1 },
    obd2Dtcs: ['P0171'],
    obd2PendingDtcs: ['P0300'],
    state: new ctx.ElmBusTracker()
  });
  const obd = new ctx.Obd2Protocol(mockElm, {
    id: 'obd2_mock',
    name: 'OBD-II Mock',
    protocolCode: '6',
    defaultHeader: '7DF'
  });

  await obd.initEcu();
  assert.strictEqual(obd.busFormat, 'CAN_11BIT');
  assert.ok(obd.supportedMode01Pids.has('0C') && obd.supportedMode01Pids.has('05'));

  const data = await obd.pollCycle();
  assert.ok(data, 'OBD-II pollCycle must succeed on MockElm327Adapter');
  assert.strictEqual(data.rpm, 1500);
  assert.strictEqual(data.speed, 60);
  assert.strictEqual(data.temp, 88);

  const dtcs = await obd.readDtcCodes();
  assert.ok(dtcs.some(d => d.code === 'P0171'), 'Mode 03 must decode P0171');
  assert.ok(dtcs.some(d => d.code === 'P0300'), 'Mode 07 must decode P0300');

  mockElm.queuePending78('0902', { serviceHex: '09', busFormat: 'can11' });
  const info = await obd.readEcuInfo();
  assert.strictEqual(info.vin, 'WVWZZZ1KZ9W123456');

  mockElm.queueTimeout('010C', '7E8');
  await assert.rejects(() => mockElm.send('010C', 400), /Timeout: 010C/);
  assert.strictEqual(mockElm.consecutiveZeroRxTimeouts, 0, 'Partial RX timeout must not increment zeroRxTimeouts');
});
