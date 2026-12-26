/**
 * Регрессионные тесты FormulaEngine и UnitConverter.
 */

import assert from 'node:assert';
import { test } from 'vitest';
import {
  FormulaCycleError,
  FormulaEngine,
  UnitConverter,
  evaluateFormulaGraph,
  formatValueMap,
  parseValueMap,
  resolveFormulaOrder,
  resolveValueMapLabel
} from '../src/core/formula-engine.ts';
import { BaseProtocol } from '../src/core/protocols/base.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import {
  Obd2Protocol,
  buildMode06Formula,
  createCustomPidFromMode06Test
} from '../src/core/protocols/obd2.ts';
import {
  OSC_CHANNELS,
  SENSOR_DEFINITIONS,
  SensorRegistry,
  getObdExtraCsvSchema
} from '../src/core/sensors.ts';
import { VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import {
  applyProfileContext,
  getSupportedWidgetsCatalog,
  getWidgetMeta,
  resetDashboardFeatureState
} from '../src/features/dashboard/store.ts';
import { buildMode06Sections } from '../src/features/passport/sections.ts';
import {
  addMode06TestAsSensorAction,
  addedMode06SensorIds,
  resetPassportFeatureState
} from '../src/features/passport/store.ts';
import { makeFakeElm } from './helpers/test-env.js';

// 66. FormulaEngine & UnitConverter: безопасные формулы без eval и битовые сигналы OBDb
test('FormulaEngine evaluates Torque expressions and OBDb bit-level signals safely without eval', () => {
  const fe = new FormulaEngine();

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
  assert.strictEqual(Math.round(UnitConverter.convert(10, 'g/s', 'кг/ч')), 36);
  assert.strictEqual(Math.round(UnitConverter.convert(100, '°C', '°F')), 212);
  assert.strictEqual(Math.round(UnitConverter.convert(100, 'kPa', 'bar') * 10) / 10, 1);
});

// 78. P1 регрессии FormulaEngine и UnitConverter: BITS 32-bit unsigned, -2^2, 2^-3, валидация RPN и prototype-safe UnitConverter
test('P1 FormulaEngine & UnitConverter: unsigned 32-bit BITS, ^ vs unary minus precedence, RPN validation, prototype safety', () => {
  const fe = new FormulaEngine();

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
  const protoRes = UnitConverter.convert(100, 'constructor', 'bar');
  assert.strictEqual(protoRes, 100, 'UnitConverter.convert must safely ignore Object.prototype keys like "constructor"');
});

test('Core sensors registry and BaseProtocol capabilities schema act as single source of truth', () => {
  assert.ok(SENSOR_DEFINITIONS.length >= 49, 'SENSOR_DEFINITIONS must cover core and extended sensors');
  assert.strictEqual(Object.keys(OSC_CHANNELS).length, 26, 'OSC_CHANNELS must expose all 26 oscilloscope channels');
  assert.strictEqual(getObdExtraCsvSchema().length, 10, 'OBD-II extra CSV schema must expose all 10 extended columns');

  const reg = new SensorRegistry(SENSOR_DEFINITIONS);
  assert.strictEqual(reg.get('rpm')?.csvHeader, 'Обороты двигателя (об/мин)');
  assert.strictEqual(reg.get('mapKpa')?.osc?.channelId, 'mapKpa');
  assert.strictEqual(reg.get('knockVolt')?.widgetId, 'extra-knock-volt');
  assert.strictEqual(reg.get('knockVolt')?.osc?.channelId, 'knockVolt');
  assert.strictEqual(OSC_CHANNELS.knockVolt?.unit, 'В');
  assert.strictEqual(reg.get('o2_2_amplitude')?.widgetId, 'extra-o2-2-amplitude');
  assert.strictEqual(reg.get('ecuChecksum')?.widgetId, 'extra-ecu-checksum');
  assert.strictEqual(reg.get('tripDistanceKm')?.widgetId, 'extra-trip-distance');
  assert.strictEqual(reg.get('tripFuelLiters')?.widgetId, 'extra-trip-fuel');

  const m73 = new ItelmaM73Protocol(makeFakeElm());
  assert.ok(m73 instanceof BaseProtocol, 'ItelmaM73Protocol must extend BaseProtocol');
  assert.strictEqual(m73.capabilities.adc, true);
  assert.strictEqual(m73.capabilities.vazBodyScan, true);
  assert.strictEqual(m73.capabilities.vagTp20, false);
  assert.deepStrictEqual(m73.getExtraSupportedSensorIds(), []);
  assert.deepStrictEqual(m73.getExtraSupportedFlagKeys(), []);
});

test('FormulaEngine v2: cross-PID PID()/SENSOR(), freshness checks, missing sensors, and syntax validation', () => {
  const fe = new FormulaEngine();

  // Базовые кросс-PID выражения (двойные/одинарные кавычки и идентификатор)
  assert.deepStrictEqual(
    fe.extractDependencies('PID("mapKpa") - SENSOR(\'baroKpa\') + PID(mapKpa)'),
    ['mapKpa', 'baroKpa']
  );
  assert.strictEqual(
    fe.evaluate('PID("mapKpa") - SENSOR(\'baroKpa\')', null, {
      sensors: { mapKpa: 145.5, baroKpa: 101.3 }
    }),
    44.2
  );
  // Комбинация сырых байт ответа и другого датчика (case-preserved идентификатор)
  assert.strictEqual(
    fe.evaluate('A * 0.5 + PID(intakeTemp)', [20], {
      sensors: { intakeTemp: 32 }
    }),
    42
  );

  // Отсутствующий датчик: по умолчанию null, при missingSensorPolicy='zero' -> 0
  assert.strictEqual(
    fe.evaluate('PID("oilTemp") - PID("temp")', null, {
      sensors: { temp: 90 }
    }),
    null
  );
  assert.strictEqual(
    fe.evaluate('PID("oilTemp") + PID("temp")', null, {
      sensors: { temp: 90 },
      missingSensorPolicy: 'zero'
    }),
    90
  );

  // Защита от prototype-ключей
  assert.strictEqual(
    fe.evaluate('PID("constructor") + 1', null, { sensors: { rpm: 800 } }),
    null
  );
  assert.strictEqual(
    fe.evaluate('PID("__proto__") + 1', null, { sensors: { rpm: 800 } }),
    null
  );

  // Проверка свежести значений (fresh vs stale)
  const freshRes = fe.evaluate('PID("rpm") / 100', null, {
    sensors: { rpm: { value: 2400, timestamp: 10_000 } },
    now: 12_500,
    maxAgeMs: 5_000
  });
  assert.strictEqual(freshRes, 24);

  const staleRes = fe.evaluate('PID("rpm") / 100', null, {
    sensors: { rpm: { value: 2400, timestamp: 10_000 } },
    now: 16_000,
    maxAgeMs: 5_000
  });
  assert.strictEqual(staleRes, null);

  // Отдельная карта timestamps: устаревший или нулевой timestamp даёт null
  assert.strictEqual(
    fe.evaluate('PID("rpm") / 100', null, {
      sensors: { rpm: 3000 },
      timestamps: { rpm: 0 },
      now: 10_000,
      maxAgeMs: 5_000
    }),
    null
  );

  // Валидация некорректных вызовов PID/SENSOR и строковых литералов
  for (const bad of ['PID()', 'PID("")', 'SENSOR("a", "b")', 'PID(123)', '"str" + 1', 'PID("unterminated']) {
    assert.throws(() => fe.compile(bad), `FormulaEngine.compile must reject invalid syntax: ${bad}`);
  }
});

test('FormulaEngine v2: topological sort (resolveFormulaOrder), cycle detection, and graph evaluation', () => {
  const fe = new FormulaEngine();

  // Многоступенчатая цепочка + ромбовидный граф (подана в обратном порядке)
  const nodes = [
    { id: 'final_eff', formula: 'ROUND(PID("power_kw") / MAX(PID("fuel_lph"), 0.1), 2)' },
    { id: 'power_kw', formula: 'PID("air_gs") * 0.95' },
    { id: 'fuel_lph', formula: 'PID("air_gs") * 0.32' },
    { id: 'air_gs', formula: 'PID("maf") / 3.6' }
  ];

  const ordered = resolveFormulaOrder(nodes, fe);
  const orderIds = ordered.map((n) => n.id);
  assert.strictEqual(orderIds[0], 'air_gs', 'air_gs must be evaluated first');
  assert.strictEqual(orderIds[orderIds.length - 1], 'final_eff', 'final_eff must be evaluated last');
  assert.ok(orderIds.indexOf('power_kw') < orderIds.indexOf('final_eff'));
  assert.ok(orderIds.indexOf('fuel_lph') < orderIds.indexOf('final_eff'));

  // Вычисление графа в топологическом порядке с проверкой свежести
  const freshVals = evaluateFormulaGraph(
    ordered,
    {
      sensors: { maf: { value: 36, timestamp: 20_000 } },
      now: 21_000,
      maxAgeMs: 5_000
    },
    fe
  );
  assert.strictEqual(freshVals.air_gs, 10);
  assert.strictEqual(freshVals.power_kw, 9.5);
  assert.strictEqual(freshVals.fuel_lph, 3.2);
  assert.strictEqual(freshVals.final_eff, 2.97);

  // Устаревший исходный датчик обнуляет (null) всю цепочку
  const staleVals = evaluateFormulaGraph(
    ordered,
    {
      sensors: { maf: { value: 36, timestamp: 10_000 } },
      now: 20_000,
      maxAgeMs: 5_000
    },
    fe
  );
  assert.strictEqual(staleVals.air_gs, null);
  assert.strictEqual(staleVals.power_kw, null);
  assert.strictEqual(staleVals.final_eff, null);

  // Защита от самозависимости (a -> a)
  assert.throws(
    () => resolveFormulaOrder([{ id: 'self_loop', formula: 'PID("self_loop") + 1' }], fe),
    (err) => err instanceof FormulaCycleError && err.cycle.join('->') === 'self_loop->self_loop'
  );

  // Защита от прямого цикла (a -> b -> a)
  assert.throws(
    () =>
      resolveFormulaOrder(
        [
          { id: 'a', formula: 'PID("b") + 1' },
          { id: 'b', formula: 'PID("a") + 1' }
        ],
        fe
      ),
    (err) => err instanceof FormulaCycleError && err.cycle.includes('a') && err.cycle.includes('b')
  );

  // Защита от 3-звенного косвенного цикла (x -> y -> z -> x)
  assert.throws(
    () =>
      resolveFormulaOrder(
        [
          { id: 'x', formula: 'PID("y") * 2' },
          { id: 'y', formula: 'PID("z") + 3' },
          { id: 'z', formula: 'SENSOR("x") - 1' }
        ],
        fe
      ),
    (err) =>
      err instanceof FormulaCycleError &&
      err.cycle.length === 4 &&
      err.cycle[0] === err.cycle[err.cycle.length - 1]
  );
});

test('FormulaEngine v2: valueMap parsing, lookup, prototype safety, and dashboard widget metadata', () => {
  // Парсинг строкового формата "0=Выкл;1=Вкл"
  const fromStr = parseValueMap('0=Выкл; 1=Вкл; 2=Авария; *=Неизвестно');
  assert.ok(fromStr);
  assert.strictEqual(resolveValueMapLabel(0, fromStr), 'Выкл');
  assert.strictEqual(resolveValueMapLabel(1, fromStr), 'Вкл');
  assert.strictEqual(resolveValueMapLabel(1.00000001, fromStr), 'Вкл');
  assert.strictEqual(resolveValueMapLabel(99, fromStr), 'Неизвестно');
  assert.strictEqual(formatValueMap(fromStr), '0=Выкл;1=Вкл;2=Авария;*=Неизвестно');

  // Парсинг объектного формата без wildcard: неизвестные значения -> null (числовой фоллбэк)
  const fromObj = parseValueMap({ '0': 'Закрыт', '1': 'Открыт', __proto__: 'hack', constructor: 'bad' });
  assert.ok(fromObj);
  assert.strictEqual(resolveValueMapLabel(0, fromObj), 'Закрыт');
  assert.strictEqual(resolveValueMapLabel(1, fromObj), 'Открыт');
  assert.strictEqual(resolveValueMapLabel(2, fromObj), null);
  assert.strictEqual(Object.hasOwn(fromObj, 'constructor'), false);

  // Прямой вызов со строкой
  assert.strictEqual(resolveValueMapLabel(1, '0=Нет;1=Да'), 'Да');
  assert.strictEqual(resolveValueMapLabel(null, '0=Нет;1=Да'), null);

  // Интеграция valueMap в Obd2Protocol и каталог виджетов приборной панели
  resetDashboardFeatureState();
  const profile = {
    id: 'test_valuemap_profile',
    name: 'Test ValueMap',
    protocolType: 'obd2',
    useObd2: true,
    customPids: [
      {
        id: 'ac_clutch',
        title: 'Муфта кондиционера',
        shortTitle: 'Кондиционер',
        cmd: '221234',
        formula: 'BIT(A, 0)',
        valueMap: '0=Выкл;1=Вкл'
      }
    ]
  };
  const obd = new Obd2Protocol(makeFakeElm(), profile);
  applyProfileContext(profile, obd);
  const meta = getWidgetMeta('custom:ac_clutch');
  assert.ok(meta, 'Custom PID with valueMap must be registered in dashboard catalog');
  assert.strictEqual(resolveValueMapLabel(0, meta.valueMap), 'Выкл');
  assert.strictEqual(resolveValueMapLabel(1, meta.valueMap), 'Вкл');
  resetDashboardFeatureState();
});

test('Obd2Protocol: virtual cross-PID evaluation in pollCycle and safe cycle isolation', async () => {
  const elm = makeFakeElm((cmd) => {
    if (cmd.startsWith('AT')) return 'OK';
    if (cmd === '010C0B') return '7E8 06 41 0C 0F A0 0B 78';
    if (cmd === '010B0C') return '7E8 06 41 0B 78 0C 0F A0';
    if (cmd === '010C') return '7E8 04 41 0C 0F A0'; // 1000 rpm
    if (cmd === '010B') return '7E8 03 41 0B 78'; // 120 kPa MAP
    return 'NO DATA';
  });
  const obd = new Obd2Protocol(elm, {
    id: 'cross_pid_test',
    name: 'Cross PID Test',
    protocolType: 'obd2',
    useObd2: true,
    customPids: [
      {
        id: 'rpm_k',
        title: 'Обороты (тыс.)',
        formula: 'PID("rpm") / 1000',
        unit: 'тыс.',
        decimals: 2
      },
      {
        id: 'load_idx',
        title: 'Индекс нагрузки',
        formula: 'ROUND(PID("rpm_k") * PID("mapKpa"), 1)',
        unit: 'ед.',
        decimals: 1
      },
      { id: 'cyc_a', title: 'Cycle A', formula: 'PID("cyc_b") + 1' },
      { id: 'cyc_b', title: 'Cycle B', formula: 'PID("cyc_a") + 1' }
    ]
  });
  obd.busFormat = 'CAN_11BIT';
  obd.supportedMode01Pids = new Set(['0C', '0B']);

  // Циклические PID должны быть безопасно отключены без зависания
  const cycA = obd.customPids.find((p) => p.id === 'cyc_a');
  const cycB = obd.customPids.find((p) => p.id === 'cyc_b');
  assert.strictEqual(cycA?.supported, false);
  assert.strictEqual(cycB?.supported, false);

  // Расширение активных датчиков должно автоматически подтягивать зависимости (rpm и mapKpa)
  const expanded = obd._expandActiveSensorIds(['custom:load_idx']);
  assert.ok(expanded?.has('rpm_k'));
  assert.ok(expanded?.has('rpm'));
  assert.ok(expanded?.has('mapKpa'));

  const data = await obd.pollCycle(['custom:load_idx']);
  assert.ok(data);
  assert.strictEqual(data.rpm, 1000);
  assert.strictEqual(data.mapKpa, 120);
  assert.strictEqual(data.customSensors.rpm_k, 1);
  assert.strictEqual(data.customSensors.load_idx, 120);
});

test('Mode 06 -> Live sensor: UASID scaling, multi-TID parsing, profile persistence, and widget gallery', async () => {
  // 1. Генерация формул по стандарту SAE J1979 UASID
  const uasidCount = buildMode06Formula('24'); // 36 -> count (unsigned * 1)
  assert.strictEqual(uasidCount.formula, 'U16(A, B)');
  assert.strictEqual(uasidCount.unit, 'счёт');
  assert.strictEqual(uasidCount.decimals, 0);

  const uasidVolt = buildMode06Formula('0B'); // 11 -> V (unsigned * 0.001)
  assert.strictEqual(uasidVolt.formula, 'U16(A, B) * 0.001');
  assert.strictEqual(uasidVolt.unit, 'В');
  assert.strictEqual(uasidVolt.decimals, 3);

  const uasidTemp = buildMode06Formula('16'); // 22 -> °C (unsigned * 0.1 - 40)
  assert.strictEqual(uasidTemp.formula, 'U16(A, B) * 0.1 - 40');
  assert.strictEqual(uasidTemp.unit, '°C');
  assert.strictEqual(uasidTemp.decimals, 1);

  const uasidSignedMv = buildMode06Formula('8A'); // 138 -> mV (signed * 0.122)
  assert.strictEqual(uasidSignedMv.formula, 'S16(A, B) * 0.122');
  assert.strictEqual(uasidSignedMv.unit, 'мВ');
  assert.strictEqual(uasidSignedMv.signed, true);

  // 2. Декодирование 2 записей Mode 06 в одном ответе 06A2 (MID=A2: TID=0B и TID=0C)
  const payloadA2 = new Uint8Array([
    0x46,
    0xa2, 0x0b, 0x24, 0x00, 0x03, 0x00, 0x00, 0xff, 0xff, // MID A2, TID 0B, UASID 24, val=3
    0xa2, 0x0c, 0x24, 0x00, 0x07, 0x00, 0x00, 0xff, 0xff // MID A2, TID 0C, UASID 24, val=7
  ]);
  const decodedList = Obd2Protocol.decodeMode06Payload(payloadA2);
  assert.strictEqual(decodedList.length, 2);

  // Проверка секций Паспорта ЭБУ: каждая строка Mode 06 имеет действие «Добавить как датчик»
  const sections = buildMode06Sections(decodedList);
  assert.strictEqual(sections.length, 1);
  assert.strictEqual(sections[0].rows.length, 2);
  assert.strictEqual(sections[0].rowActions?.length, 2);
  assert.strictEqual(sections[0].rowActions?.[1]?.buttonLabel, 'Добавить как датчик');
  assert.strictEqual(sections[0].rowActions?.[1]?.sensorId, 'm6_a2_0c');

  // 3. Генерация живых PID из обоих TID (0B и 0C) и проверка разбора нужного TID + signed отрицательного значения
  const pid0B = createCustomPidFromMode06Test(decodedList[0]);
  const pid0C = createCustomPidFromMode06Test(decodedList[1]);
  assert.strictEqual(pid0C.cmd, '06A2');
  assert.strictEqual(pid0C.id, 'm6_a2_0c');
  assert.deepStrictEqual(pid0C.mode06, { mid: 'A2', tid: '0C', uasid: '24' });

  // Signed отрицательный тест (MID 01, TID 05, UASID 8A -> raw 0xFF9C = -100 -> -12.2 мВ)
  const payloadSigned = new Uint8Array([
    0x46,
    0x01, 0x05, 0x8a, 0xff, 0x9c, 0xf0, 0x00, 0x0f, 0xff
  ]);
  const signedDecoded = Obd2Protocol.decodeMode06Payload(payloadSigned);
  const pidSigned = createCustomPidFromMode06Test(signedDecoded[0]);

  // 4. Сохранение в активный встроенный профиль (obd2_auto) с персистентностью и регистрацией в галерее виджетов
  const memStore = new Map();
  const fakeStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => {
      memStore.set(k, String(v));
    },
    removeItem: (k) => {
      memStore.delete(k);
    }
  };

  resetDashboardFeatureState();
  resetPassportFeatureState();
  const pm = new VehicleProfileManager({ storage: fakeStorage });
  pm.setActiveProfileId('obd2_auto');

  const elmSent = [];
  const fakeElm = makeFakeElm((cmd) => {
    elmSent.push(cmd);
    if (cmd.startsWith('AT')) return 'OK';
    if (cmd.startsWith('06A2')) {
      return '7E8 10 13 46 A2 0B 24 00 03 00\n7E8 21 00 FF FF A2 0C 24 00\n7E8 22 07 00 00 FF FF 00 00';
    }
    if (cmd.startsWith('0601')) {
      return '7E8 10 0A 46 01 05 8A FF 9C F0\n7E8 21 00 0F FF 00 00 00 00';
    }
    return 'NO DATA';
  });

  const obd = new Obd2Protocol(fakeElm, pm.getActiveProfile());
  obd.busFormat = 'CAN_11BIT';
  obd.supportedMode01Pids = new Set();

  const toasts = [];
  const passportHost = {
    getElm: () => fakeElm,
    getActiveProtocol: () => obd,
    isObd2Mode: () => true,
    isEcuChannelReady: () => true,
    isActuatorBusy: () => false,
    isDisconnectingOrReconnecting: () => false,
    isPollingOrShouldBeConnected: () => false,
    beginBusyOperation: () => {},
    stopPolling: async () => {},
    finishBusy: async () => {},
    showToast: (msg) => toasts.push(msg),
    showConfirm: async () => true,
    addCustomPidToActiveProfile: (pid) => {
      const res = pm.addCustomPidToActiveProfile(pid);
      obd.addCustomPid(res.pid);
      applyProfileContext(res.profile, obd);
      return res;
    }
  };

  const created0C = addMode06TestAsSensorAction(passportHost, decodedList[1]);
  assert.strictEqual(created0C?.id, 'm6_a2_0c');
  assert.strictEqual(addedMode06SensorIds.value.m6_a2_0c, true);
  assert.ok(toasts.some((t) => t.includes('добавлен в профиль')));

  // Добавляем также TID 0B (та же команда 06A2) и signed TID 05 (0601)
  addMode06TestAsSensorAction(passportHost, decodedList[0]);
  addMode06TestAsSensorAction(passportHost, signedDecoded[0]);

  // Проверяем доступность в галерее виджетов дашборда
  const galleryIds = getSupportedWidgetsCatalog(pm.getActiveProfile(), obd).map((w) => w.id);
  assert.ok(galleryIds.includes('custom:m6_a2_0c'), 'Mode 06 live sensor must appear in widget gallery');
  assert.ok(galleryIds.includes('custom:m6_a2_0b'));
  assert.ok(galleryIds.includes('custom:m6_01_05'));

  // Проверяем персистентность после пересоздания VehicleProfileManager из хранилища
  const pmReloaded = new VehicleProfileManager({ storage: fakeStorage });
  const reloadedActive = pmReloaded.getActiveProfile();
  assert.strictEqual(reloadedActive.id, 'obd2_auto');
  assert.ok(
    reloadedActive.customPids?.some((p) => p.id === 'm6_a2_0c' && p.cmd === '06A2'),
    'Saved Mode 06 sensor must persist in active profile'
  );

  // Живой опрос pollCycle: команда 06A2 должна быть отправлена ровно 1 раз (дедупликация),
  // но оба TID (0B=3 и 0C=7) и signed TID 05 (-12.2 мВ) должны корректно декодироваться!
  elmSent.length = 0;
  const liveData = await obd.pollCycle(['custom:m6_a2_0b', 'custom:m6_a2_0c', 'custom:m6_01_05']);
  assert.ok(liveData);
  assert.strictEqual(liveData.customSensors.m6_a2_0b, 3);
  assert.strictEqual(liveData.customSensors.m6_a2_0c, 7);
  assert.strictEqual(liveData.customSensors.m6_01_05, -12.2);
  assert.strictEqual(
    elmSent.filter((c) => c === '06A2').length,
    1,
    'Multiple Mode 06 TID sensors for the same MID must share one 06<MID> bus request'
  );

  // Очистка глобального состояния стора после теста
  assert.strictEqual(pid0B.cmd, '06A2');
  assert.strictEqual(pidSigned.cmd, '0601');
  resetDashboardFeatureState();
  resetPassportFeatureState();
});
