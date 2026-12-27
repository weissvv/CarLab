/**
 * Unit-тесты для расширенного каталога SAE J1979 Mode 01 (100+ PID),
 * OBD-on-UDS / WWH-OBD (ISO 27145, префикс 22 F4 xx / 22 F8 xx),
 * 6-уровневого каскадного расчёта расхода топлива с 8-точечной картой VE
 * и экрана «Все датчики» с режимом UpdateOnlyVisible.
 */

import assert from 'node:assert';
import { afterEach, describe, test, vi } from 'vitest';
import {
  calculateInstantFuelRate,
  interpolateVePct,
  selectFuelCalcMethod
} from '../src/core/fuel-calculator';
import { Obd2Protocol } from '../src/core/protocols/obd2';
import {
  MODE01_BITMASK_OFFSETS,
  MODE01_BY_HEX,
  STANDARD_MODE01_PIDS
} from '../src/core/protocols/obd2-pid-catalog';
import {
  buildAllSensorsRows,
  closeAllSensorsModal,
  filterAllSensorRows,
  formatAllSensorsSnapshotText,
  openAllSensorsModal,
  resetAllSensorsState,
  resolveAllSensorsPollIds,
  setAllSensorsFilteredIds,
  setAllSensorsUpdateOnlyVisible,
  setAllSensorsVisibleIds,
  setWidgetGalleryTab,
  VisibleSensorTracker,
  widgetGalleryTab
} from '../src/features/dashboard/all-sensors-store';
import {
  applyProfileContext,
  closeWidgetGallery,
  getActiveObdSensorIds,
  openWidgetGallery,
  resetDashboardFeatureState
} from '../src/features/dashboard/store';
import { closeAllModals } from '../src/state/modals';
import { makeFakeElm } from './helpers/test-env.js';

function encodeBitmask(baseOffset: number, pidsHex: string[]): string {
  const mask = [0, 0, 0, 0];
  for (const hex of pidsHex) {
    const num = Number.parseInt(hex, 16);
    const rel = num - baseOffset;
    if (rel < 1 || rel > 32) continue;
    const byteIdx = Math.floor((rel - 1) / 8);
    const bitIdx = 7 - ((rel - 1) % 8);
    mask[byteIdx] |= 1 << bitIdx;
  }
  return mask.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

afterEach(() => {
  vi.useRealTimers();
  closeAllModals();
  resetAllSensorsState();
  resetDashboardFeatureState();
});

describe('SAE J1979 Mode 01 extended PID catalog (100+ PIDs)', () => {
  test('catalog contains 100+ unique standard PIDs with valid bitmask offsets through 0xC0', () => {
    assert.ok(
      STANDARD_MODE01_PIDS.length >= 100,
      `Expected >= 100 standard SAE J1979 PIDs, got ${STANDARD_MODE01_PIDS.length}`
    );

    const pidSet = new Set<string>();
    const idSet = new Set<string>();
    for (const def of STANDARD_MODE01_PIDS) {
      assert.match(def.pid, /^[0-9A-F]{2}$/);
      assert.ok(!pidSet.has(def.pid), `Duplicate PID hex: ${def.pid}`);
      assert.ok(!idSet.has(def.id), `Duplicate sensor id: ${def.id}`);
      assert.ok(def.bytes >= 1 && def.bytes <= 20, `Invalid byte length for PID ${def.pid}`);
      pidSet.add(def.pid);
      idSet.add(def.id);
    }

    assert.deepStrictEqual(
      Array.from(MODE01_BITMASK_OFFSETS),
      [0x20, 0x40, 0x60, 0x80, 0xa0, 0xc0]
    );
  });

  test('decodes extended SAE J1979 PIDs accurately across all ranges (21..A6)', () => {
    // Пробег с MIL (21) и после сброса DTC (31)
    assert.strictEqual(MODE01_BY_HEX.get('21')?.decode(Uint8Array.from([0x01, 0x2c])), 300);
    assert.strictEqual(MODE01_BY_HEX.get('31')?.decode(Uint8Array.from([0x13, 0x88])), 5000);

    // Давление в топливной рампе (22 относительное, 23 GDI/Diesel, 59 абсолютное)
    assert.strictEqual(MODE01_BY_HEX.get('22')?.decode(Uint8Array.from([0x03, 0xe8])), 79);
    assert.strictEqual(MODE01_BY_HEX.get('23')?.decode(Uint8Array.from([0x0b, 0xb8])), 30000);
    assert.strictEqual(
      MODE01_BY_HEX.get('59')?.decode(Uint8Array.from([0x0fa0 >> 8, 0x0fa0 & 0xff])),
      40000
    );

    // ШДК (24, 34 -> λ = 1.0 при 0x8000)
    assert.strictEqual(
      MODE01_BY_HEX.get('24')?.decode(Uint8Array.from([0x80, 0x00, 0x40, 0x00])),
      1
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('34')?.decode(Uint8Array.from([0x80, 0x00, 0x80, 0x00])),
      1
    );

    // EGR (2C, 2D)
    assert.strictEqual(MODE01_BY_HEX.get('2C')?.decode(Uint8Array.from([0xff])), 100);
    assert.strictEqual(MODE01_BY_HEX.get('2D')?.decode(Uint8Array.from([0x80])), 0);
    assert.strictEqual(MODE01_BY_HEX.get('2D')?.decode(Uint8Array.from([0x90])), 12.5);

    // Катализатор / EGT (3C..3F, 78, 7C)
    assert.strictEqual(MODE01_BY_HEX.get('3F')?.decode(Uint8Array.from([0x13, 0x88])), 460);
    assert.strictEqual(
      MODE01_BY_HEX.get('78')?.decode(Uint8Array.from([0x01, 0x17, 0x70, 0, 0, 0, 0, 0, 0])),
      560
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('7C')?.decode(Uint8Array.from([0x01, 0x1b, 0x58, 0, 0, 0, 0, 0, 0])),
      660
    );

    // Педаль газа (49..4C), этанол (52), масло (5C)
    assert.strictEqual(MODE01_BY_HEX.get('49')?.decode(Uint8Array.from([0x80])), 50.2);
    assert.strictEqual(MODE01_BY_HEX.get('52')?.decode(Uint8Array.from([0x33])), 20);
    assert.strictEqual(MODE01_BY_HEX.get('5C')?.decode(Uint8Array.from([0x87])), 95);

    // Крутящий момент (61..63)
    assert.strictEqual(MODE01_BY_HEX.get('61')?.decode(Uint8Array.from([0xaf])), 50);
    assert.strictEqual(MODE01_BY_HEX.get('62')?.decode(Uint8Array.from([0xa5])), 40);
    assert.strictEqual(MODE01_BY_HEX.get('63')?.decode(Uint8Array.from([0x01, 0x5e])), 350);

    // Дизель / турбо / DPF / NOx / AdBlue (70, 74, 7A, 83, 85)
    assert.strictEqual(
      MODE01_BY_HEX.get('70')?.decode(Uint8Array.from([0x01, 0, 0, 0x19, 0x00, 0, 0, 0, 0, 0])),
      200
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('74')?.decode(Uint8Array.from([0x01, 0x4e, 0x20, 0, 0])),
      20000
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('7A')?.decode(Uint8Array.from([0x01, 0x04, 0xb0, 0, 0, 0, 0])),
      12
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('83')?.decode(Uint8Array.from([0x01, 0x00, 0xfa, 0, 0])),
      250
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('85')?.decode(Uint8Array.from([0x0f, 0, 0, 0, 0, 0x80, 0, 0, 0, 0])),
      50.2
    );

    // Цикловая подача (A2), передаточное число (A4), одометр (A6)
    assert.strictEqual(MODE01_BY_HEX.get('A2')?.decode(Uint8Array.from([0x01, 0x40])), 10);
    assert.strictEqual(
      MODE01_BY_HEX.get('A4')?.decode(Uint8Array.from([0x01, 0x05, 0xdc, 0x00])),
      1.5
    );
    assert.strictEqual(
      MODE01_BY_HEX.get('A6')?.decode(Uint8Array.from([0x00, 0x0f, 0x42, 0x40])),
      100000
    );
  });

  test('initEcu traverses bitmasks 0100..01C0 and pollCycle decodes extended PIDs into customSensors', async () => {
    const queried: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      queried.push(up);
      if (up === 'ATDPN') return 'A6';
      if (up === '0100') return `7E8 06 41 00 ${encodeBitmask(0x00, ['0C', '20'])}`;
      if (up === '0120') return `7E8 06 41 20 ${encodeBitmask(0x20, ['23', '2C', '40'])}`;
      if (up === '0140') return `7E8 06 41 40 ${encodeBitmask(0x40, ['52', '5C', '60'])}`;
      if (up === '0160') return `7E8 06 41 60 ${encodeBitmask(0x60, ['62', '80'])}`;
      if (up === '0180') return `7E8 06 41 80 ${encodeBitmask(0x80, ['A0'])}`;
      if (up === '01A0') return `7E8 06 41 A0 ${encodeBitmask(0xa0, ['A2', 'A6', 'C0'])}`;
      if (up === '01C0') return `7E8 06 41 C0 ${encodeBitmask(0xc0, [])}`;
      if (up.startsWith('01') && up.length > 4) return 'NO DATA';
      if (up === '010C') return '7E8 04 41 0C 0F A0'; // 1000 rpm
      if (up === '0123') return '7E8 04 41 23 09 C4'; // 25000 kPa
      if (up === '0152') return '7E8 03 41 52 33'; // 20.0%
      if (up === '015C') return '7E8 03 41 5C 87'; // 95 C
      if (up === '01A2') return '7E8 04 41 A2 01 40'; // 10 mg/stroke
      if (up === '01A6') return '7E8 06 41 A6 00 0F 42 40'; // 100000.0 km
      return 'OK';
    });

    const obd = new Obd2Protocol(elm, {
      id: 'obd2_ext_test',
      name: 'OBD Extended',
      protocolCode: '6',
      defaultHeader: '7DF'
    });

    await obd.initEcu();
    assert.ok(queried.includes('01C0'), 'initEcu must query 01C0 when 01A0 sets bit C0');
    assert.ok(obd.supportedMode01Pids.has('23'));
    assert.ok(obd.supportedMode01Pids.has('52'));
    assert.ok(obd.supportedMode01Pids.has('A2'));
    assert.ok(obd.supportedMode01Pids.has('A6'));

    const d = await obd.pollCycle([
      'rpm',
      'fuelRailGdiKpa',
      'ethanolPct',
      'oilTemp',
      'cylFuelRateMg',
      'odometerKm'
    ]);
    assert.ok(d);
    assert.strictEqual(d.rpm, 1000);
    assert.strictEqual(d.oilTemp, 95);
    assert.strictEqual(d.customSensors.fuelRailGdiKpa, 25000);
    assert.strictEqual(d.customSensors.ethanolPct, 20);
    assert.strictEqual(d.customSensors.cylFuelRateMg, 10);
    assert.strictEqual(d.customSensors.odometerKm, 100000);
  });
});

describe('OBD-on-UDS / WWH-OBD (ISO 27145) auto-detection and transparent 22 F4 / 22 F8 routing', () => {
  test('auto-switches to 22 F4 xx when 01 00 returns NO DATA on CAN and reads VIN/CalID/ECU Name via 22 F8 xx', async () => {
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATDPN') return 'A6';
      if (up === '0100') return 'NO DATA';
      if (up === '22F810') return '7E8 05 62 F8 10 01 00';
      if (up === '22F400') return `7E8 07 62 F4 00 ${encodeBitmask(0x00, ['0C', '0D', '20'])}`;
      if (up === '22F420') return `7E8 07 62 F4 20 ${encodeBitmask(0x20, ['40'])}`;
      if (up === '22F440') return `7E8 07 62 F4 40 ${encodeBitmask(0x40, ['5C'])}`;

      // Multi-DID UDS ответ на 22 F4 0C F4 0D (RPM = 2000, Speed = 80)
      if (up === '22F40CF40D' || up === '22F40CF40DF45C') {
        return '7E8 10 0B 62 F4 0C 1F 40 F4\r\n7E8 21 0D 50 F4 5C 87 00 00';
      }
      if (up === '22F40C') return '7E8 05 62 F4 0C 1F 40';
      if (up === '22F40D') return '7E8 04 62 F4 0D 50';
      if (up === '22F45C') return '7E8 04 62 F4 5C 87';

      // WWH-OBD Readiness (22 F4 01)
      if (up === '22F401') return '7E8 07 62 F4 01 81 07 65 00';

      // WWH-OBD ECU Info: VIN (22 F8 02), CalID (22 F8 04), ECU Name (22 F8 0A)
      if (up === '22F802') {
        // 62 F8 02 01 + "WBA3A5C50CF256987"
        return [
          '7E8 10 15 62 F8 02 01 57 42',
          '7E8 21 41 33 41 35 43 35 30',
          '7E8 22 43 46 32 35 36 39 38',
          '7E8 23 37 00 00 00 00 00 00'
        ].join('\r\n');
      }
      if (up === '22F804') {
        // 62 F8 04 01 + "CAL9988"
        return '7E8 10 0B 62 F8 04 01 43 41\r\n7E8 21 4C 39 39 38 38 00 00';
      }
      if (up === '22F80A') {
        // 62 F8 0A 01 + "ECM-WWH"
        return '7E8 10 0B 62 F8 0A 01 45 43\r\n7E8 21 4D 2D 57 57 48 00 00';
      }
      return 'OK';
    });

    const obd = new Obd2Protocol(elm, {
      id: 'obd2_uds_can11',
      name: 'WWH-OBD CAN',
      protocolCode: '6',
      defaultHeader: '7DF'
    });

    await obd.initEcu();
    assert.strictEqual(obd.obdOnUdsActive, true, 'Must auto-enable OBD-on-UDS');
    assert.strictEqual(obd.mode01Prefix, '22F4');
    assert.strictEqual(obd.getKeepAliveCommand(), '22 F4 00');
    assert.ok(sent.includes('22F810') && sent.includes('22F400'));
    assert.ok(obd.supportedMode01Pids.has('0C'));
    assert.ok(obd.supportedMode01Pids.has('5C'));

    const d = await obd.pollCycle(['rpm', 'speed', 'oilTemp']);
    assert.ok(d);
    assert.strictEqual(d.rpm, 2000);
    assert.strictEqual(d.speed, 80);
    assert.strictEqual(d.oilTemp, 95);
    assert.ok(
      sent.some((c) => c.startsWith('22F40C')),
      'Poll requests must transparently use 22F4 prefix'
    );

    const alive = await obd.checkEcuAlive();
    assert.strictEqual(alive, true);

    const readiness = await obd.readReadinessMonitors();
    assert.strictEqual(readiness.milOn, true);
    assert.strictEqual(readiness.dtcCount, 1);

    const info = await obd.readEcuInfo();
    assert.strictEqual(info.obdOnUdsActive, true);
    assert.strictEqual(info.vin, 'WBA3A5C50CF256987');
    assert.strictEqual(info.calibrationId, 'CAL9988');
    assert.strictEqual(info.ecuName, 'ECM-WWH');
    assert.ok(info.telemetryModeLabel?.includes('22 F4'));
  });
});

describe('6-level cascading fuel consumption calculator', () => {
  const baseCfg = {
    displacementL: 2.0,
    volumetricEfficiency: 0.85,
    veMap: [75, 80, 88, 92, 90, 86, 82, 78],
    fuelType: 'gasoline' as const,
    scheme: 'auto' as const,
    cylinders: 4,
    injectorFlowCcMin: 150,
    correctionFactor: 1.0,
    detectFuelCut: true
  };

  test('Level 1: direct PID 01 5E Fuel Rate has top priority', () => {
    const res = calculateInstantFuelRate(
      {
        rpm: 2000,
        directFuelRateLph: 6.45,
        cycleFuelMg: 20,
        hardwareMafKgh: 90,
        mapKpa: 80,
        loadAbsPct: 55,
        injTimeMs: 5,
        availability: {
          hasFuelRate5E: true,
          hasCycleFuel: true,
          hasHardwareMaf: true,
          hasMap: true,
          hasRpm: true,
          hasLoadAbs: true,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(res.method, 'fuel_rate_5e');
    assert.strictEqual(res.fuelRateLph, 6.45);
  });

  test('Level 2: cycle fuel rate (PID A2, mg/stroke) used when 5E is absent', () => {
    // 10 mg/stroke, 4 cyl, 800 rpm, gasoline rho=0.745 => 10 * 2 * 800 * 60 / 745000 = 1.29 l/h
    const res = calculateInstantFuelRate(
      {
        rpm: 800,
        cycleFuelMg: 10,
        hardwareMafKgh: 30,
        availability: {
          hasFuelRate5E: false,
          hasCycleFuel: true,
          hasHardwareMaf: true,
          hasMap: true,
          hasRpm: true,
          hasLoadAbs: true,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(res.method, 'cycle_fuel');
    assert.ok(
      Math.abs(res.fuelRateLph - 1.29) < 0.05,
      `Expected ~1.29 l/h, got ${res.fuelRateLph}`
    );
  });

  test('Level 3: MAF + wideband Lambda adjusts AFR accurately', () => {
    // MAF = 36 kg/h, gasoline stoich 14.7, lambda = 0.90 (богатая) => AFR = 13.23
    // fuel = 36 / (13.23 * 0.745) = 3.65 l/h
    const res = calculateInstantFuelRate(
      {
        rpm: 2200,
        hardwareMafKgh: 36,
        lambda: 0.9,
        availability: {
          hasFuelRate5E: false,
          hasCycleFuel: false,
          hasHardwareMaf: true,
          hasMap: true,
          hasRpm: true,
          hasLoadAbs: true,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(res.method, 'maf_lambda');
    assert.ok(Math.abs(res.effectiveAfr - 13.23) < 0.05);
    assert.ok(
      Math.abs(res.fuelRateLph - 3.65) < 0.05,
      `Expected ~3.65 l/h, got ${res.fuelRateLph}`
    );
  });

  test('Level 4: MAP Speed-Density interpolates 8-point VE map (1000..8000 rpm) with IAT + BARO', () => {
    // 2500 rpm -> между 2000 (80%) и 3000 (88%) => VE = 84%
    assert.strictEqual(interpolateVePct(2500, baseCfg.veMap), 84);
    assert.strictEqual(interpolateVePct(500, baseCfg.veMap), 75);
    assert.strictEqual(interpolateVePct(9000, baseCfg.veMap), 78);

    const res = calculateInstantFuelRate(
      {
        rpm: 2500,
        mapKpa: 80,
        intakeTempC: 25,
        baroKpa: 101.325,
        availability: {
          hasFuelRate5E: false,
          hasCycleFuel: false,
          hasHardwareMaf: false,
          hasMap: true,
          hasRpm: true,
          hasLoadAbs: true,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(res.method, 'map_sd');
    assert.strictEqual(res.effectiveVePct, 84);
    assert.ok(
      res.estimatedMafKgh !== null && res.estimatedMafKgh > 105 && res.estimatedMafKgh < 130
    );
    assert.ok(
      res.fuelRateLph > 9 && res.fuelRateLph < 13,
      `Expected ~10.8 l/h, got ${res.fuelRateLph}`
    );
  });

  test('Level 5: LOAD_ABS uses air density from BARO + ambient temperature', () => {
    // 2.0L, 3000 rpm, LOAD_ABS = 50%, standard air density ~1.184 g/L
    // maf_gs = 0.5 * 1.184 * 2.0 * (3000/120) = 29.6 g/s = 106.56 kg/h -> ~9.73 l/h
    const res = calculateInstantFuelRate(
      {
        rpm: 3000,
        loadAbsPct: 50,
        baroKpa: 101.325,
        ambientTempC: 25,
        availability: {
          hasFuelRate5E: false,
          hasCycleFuel: false,
          hasHardwareMaf: false,
          hasMap: false,
          hasRpm: true,
          hasLoadAbs: true,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(res.method, 'load_abs');
    assert.ok(
      res.fuelRateLph > 9.0 && res.fuelRateLph < 10.6,
      `Expected ~9.7 l/h, got ${res.fuelRateLph}`
    );
  });

  test('Level 6: Injector pulse width + DFCO fuel cut (ПХХ) zeros fuel rate on decel', () => {
    // 4 cyl, 840 rpm, 3.8 ms, 150 cc/min => 0.96 l/h
    const normalRes = calculateInstantFuelRate(
      {
        rpm: 840,
        speed: 0,
        injTimeMs: 3.8,
        availability: {
          hasFuelRate5E: false,
          hasCycleFuel: false,
          hasHardwareMaf: false,
          hasMap: false,
          hasRpm: true,
          hasLoadAbs: false,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(normalRes.method, 'injector');
    assert.strictEqual(normalRes.fuelCutActive, false);
    assert.ok(Math.abs(normalRes.fuelRateLph - 0.96) < 0.05);

    // Торможение двигателем (PID 03 = 4, speed 60, rpm 2400, throttle 2%) -> ПХХ, расход 0!
    const cutRes = calculateInstantFuelRate(
      {
        rpm: 2400,
        speed: 60,
        throttle: 2,
        injTimeMs: 2.5,
        fuelSystemStatus: 4,
        availability: {
          hasFuelRate5E: false,
          hasCycleFuel: false,
          hasHardwareMaf: false,
          hasMap: false,
          hasRpm: true,
          hasLoadAbs: false,
          hasInjector: true
        }
      },
      baseCfg
    );
    assert.strictEqual(cutRes.method, 'injector');
    assert.strictEqual(cutRes.fuelCutActive, true);
    assert.strictEqual(cutRes.fuelRateLph, 0);
  });

  test('selectFuelCalcMethod respects manual override and diesel/LPG fuel properties change calculation', () => {
    const avail = {
      hasFuelRate5E: true,
      hasCycleFuel: true,
      hasHardwareMaf: true,
      hasMap: true,
      hasRpm: true,
      hasLoadAbs: true,
      hasInjector: true
    };
    assert.strictEqual(selectFuelCalcMethod(avail, 'map_sd'), 'map_sd');

    const gas = calculateInstantFuelRate(
      {
        rpm: 2000,
        hardwareMafKgh: 36,
        availability: { ...avail, hasFuelRate5E: false, hasCycleFuel: false }
      },
      { ...baseCfg, fuelType: 'gasoline' }
    );
    const lpg = calculateInstantFuelRate(
      {
        rpm: 2000,
        hardwareMafKgh: 36,
        availability: { ...avail, hasFuelRate5E: false, hasCycleFuel: false }
      },
      { ...baseCfg, fuelType: 'lpg' }
    );
    // Плотность пропана значительно ниже бензина -> объёмный расход в л/ч выше
    assert.ok(
      lpg.fuelRateLph > gas.fuelRateLph,
      `LPG (${lpg.fuelRateLph}) must exceed gasoline (${gas.fuelRateLph}) in l/h`
    );
  });

  test('Obd2Protocol propagates activeFuelCalcMethod to latestData during pollCycle', async () => {
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATDPN') return 'A6';
      if (up === '0100') return `7E8 06 41 00 ${encodeBitmask(0x00, ['0C', '0D', '20'])}`;
      if (up === '0120') return `7E8 06 41 20 ${encodeBitmask(0x20, ['40'])}`;
      if (up === '0140') return `7E8 06 41 40 ${encodeBitmask(0x40, ['43'])}`; // Только LOAD_ABS (level 5)
      if (up.startsWith('01') && up.length > 4) return 'NO DATA';
      if (up === '010C') return '7E8 04 41 0C 2E E0'; // 3000 rpm
      if (up === '010D') return '7E8 03 41 0D 64'; // 100 km/h
      if (up === '0143') return '7E8 04 41 43 00 80'; // ~50.2% LOAD_ABS
      return 'OK';
    });

    const obd = new Obd2Protocol(elm, { id: 'obd_l5', name: 'OBD L5', protocolCode: '6' });
    obd.setEngineParams({ displacementL: 2.0, fuelType: 'gasoline' });
    await obd.initEcu();
    const d = await obd.pollCycle(['fuelInst100']);
    assert.ok(d);
    assert.strictEqual(obd.activeFuelCalcMethod, 'load_abs');
    assert.strictEqual(d.fuelCalcMethod, 'load_abs');
    assert.ok(
      d.fuelRate > 8 && d.fuelRate < 12,
      `Expected ~9.7 l/h via LOAD_ABS, got ${d.fuelRate}`
    );
  });
});

describe('All Sensors modal & UpdateOnlyVisible polling queue filtering', () => {
  test('VisibleSensorTracker debounces IntersectionObserver bursts by 300ms and preserves list order', () => {
    vi.useFakeTimers();
    const updates: string[][] = [];
    const tracker = new VisibleSensorTracker((ids) => updates.push(ids), 300);
    tracker.setOrder(['rpm', 'speed', 'temp', 'oilTemp', 'dpfTempB1']);

    tracker.handleEntries([
      { id: 'oilTemp', isIntersecting: true },
      { id: 'rpm', isIntersecting: true }
    ]);
    vi.advanceTimersByTime(150);
    assert.strictEqual(updates.length, 0, 'Must not emit before 300ms debounce');

    // Прокрутка: rpm ушёл, появился dpfTempB1
    tracker.handleEntries([
      { id: 'rpm', isIntersecting: false },
      { id: 'dpfTempB1', isIntersecting: true }
    ]);
    vi.advanceTimersByTime(299);
    assert.strictEqual(updates.length, 0, 'Debounce timer must reset on new scroll entry');

    vi.advanceTimersByTime(1);
    assert.strictEqual(updates.length, 1);
    assert.deepStrictEqual(updates[0], ['oilTemp', 'dpfTempB1']);
    tracker.destroy();
  });

  test('UpdateOnlyVisible restricts Obd2Protocol.buildPollPlan strictly to visible viewport PIDs', async () => {
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATDPN') return 'A6';
      if (up === '0100')
        return `7E8 06 41 00 ${encodeBitmask(0x00, ['05', '0C', '0D', '11', '20'])}`;
      if (up === '0120') return `7E8 06 41 20 ${encodeBitmask(0x20, ['2F', '40'])}`;
      if (up === '0140') return `7E8 06 41 40 ${encodeBitmask(0x40, ['5C'])}`;
      return 'OK';
    });

    const profile = {
      id: 'obd2_auto',
      name: 'OBD Auto',
      protocolType: 'obd2' as const,
      protocolCode: '6'
    };
    const obd = new Obd2Protocol(elm, profile);
    await obd.initEcu();
    applyProfileContext(profile, obd);

    const rows = buildAllSensorsRows({
      profile,
      protocol: obd,
      data: obd.latestData,
      hasLiveFrame: true
    });
    const allIds = rows.map((r) => r.pollId);

    const dashboardIds = getActiveObdSensorIds(false);

    // Открываем объединённую галерею на вкладке «Виджеты» — очередь опроса остаётся на виджетах панели
    openWidgetGallery();
    assert.strictEqual(widgetGalleryTab.value, 'widgets');
    setAllSensorsUpdateOnlyVisible(true);
    setAllSensorsFilteredIds(allIds);
    setAllSensorsVisibleIds(['rpm', 'oilTemp']);
    assert.deepStrictEqual(
      getActiveObdSensorIds(false),
      dashboardIds,
      'Widgets tab must keep standard dashboard polling queue'
    );

    // Переключаемся на вкладку «Все датчики» — UpdateOnlyVisible=true перехватывает опрос
    setWidgetGalleryTab('sensors');
    setAllSensorsVisibleIds(['rpm', 'oilTemp']);

    const activeIdsVisible = getActiveObdSensorIds(false);
    assert.deepStrictEqual(activeIdsVisible, ['rpm', 'oilTemp']);

    // Возврат на вкладку «Виджеты» снова отдаёт приоритет виджетам панели
    setWidgetGalleryTab('widgets');
    assert.deepStrictEqual(
      getActiveObdSensorIds(false),
      dashboardIds,
      'Returning to widgets tab must restore dashboard polling queue'
    );
    closeWidgetGallery();

    // Открываем сразу вкладку «Все датчики» через openAllSensorsModal() — UpdateOnlyVisible=true
    openAllSensorsModal();
    assert.strictEqual(widgetGalleryTab.value, 'sensors');
    setAllSensorsUpdateOnlyVisible(true);
    setAllSensorsFilteredIds(allIds);
    setAllSensorsVisibleIds(['rpm', 'oilTemp']);
    assert.deepStrictEqual(getActiveObdSensorIds(false), ['rpm', 'oilTemp']);

    const planVisible = obd.buildPollPlan(activeIdsVisible);
    const plannedVisiblePids = planVisible.flatMap((b) => b.items.map((i) => i.pidHex));
    assert.ok(plannedVisiblePids.includes('0C') && plannedVisiblePids.includes('5C'));
    assert.ok(
      !plannedVisiblePids.includes('0D') &&
        !plannedVisiblePids.includes('05') &&
        !plannedVisiblePids.includes('2F'),
      `Non-visible PIDs must be excluded from poll queue, got ${plannedVisiblePids.join(',')}`
    );

    // Переключаем «Опрашивать все» (UpdateOnlyVisible = false) -> getActiveObdSensorIds возвращает null (все PID)
    setAllSensorsUpdateOnlyVisible(false);
    const activeIdsAll = getActiveObdSensorIds(false);
    assert.strictEqual(activeIdsAll, null);

    const planAll = obd.buildPollPlan(activeIdsAll);
    const plannedAllPids = planAll.flatMap((b) => b.items.map((i) => i.pidHex));
    assert.ok(
      plannedAllPids.includes('0C') &&
        plannedAllPids.includes('0D') &&
        plannedAllPids.includes('05') &&
        plannedAllPids.includes('2F') &&
        plannedAllPids.includes('5C'),
      'Poll-all mode must include all supported PIDs'
    );

    closeAllSensorsModal();
  });

  test('resolveAllSensorsPollIds handles empty search results, filtering, and snapshot export text', () => {
    assert.strictEqual(
      resolveAllSensorsPollIds({
        isOpen: false,
        updateOnlyVisible: true,
        visibleSensorIds: ['rpm'],
        filteredSensorIds: ['rpm', 'speed'],
        hasSearchQuery: false
      }),
      undefined
    );

    assert.deepStrictEqual(
      resolveAllSensorsPollIds({
        isOpen: true,
        updateOnlyVisible: true,
        visibleSensorIds: ['rpm'],
        filteredSensorIds: [],
        hasSearchQuery: true
      }),
      []
    );

    const rows = buildAllSensorsRows({
      profile: { id: 'obd2_auto', name: 'Test OBD', protocolType: 'obd2' },
      protocol: {
        isInitialized: true,
        obdOnUdsActive: true,
        supportedMode01Pids: new Set(['0C', '5C', '7A'])
      },
      data: {
        rpm: 1850,
        oilTemp: 92,
        customSensors: { dpfDeltaPB1: 4.5 }
      },
      hasLiveFrame: true
    });

    const filteredDpf = filterAllSensorRows(rows, 'DPF');
    assert.strictEqual(filteredDpf.length, 1);
    assert.strictEqual(filteredDpf[0].codeBadge, '22 F4 7A');

    const snapshotText = formatAllSensorsSnapshotText(rows, {
      profileName: 'Test OBD',
      protocolName: 'ISO 15765-4 CAN',
      fuelMethod: 'map_sd',
      updateOnlyVisible: true,
      timestamp: new Date('2026-12-26T10:00:00Z')
    });
    assert.ok(snapshotText.includes('CarLab — Снимок всех датчиков'));
    assert.ok(snapshotText.includes('22 F4 0C'));
    assert.ok(snapshotText.includes('1850'));
    assert.ok(snapshotText.includes('92'));
    assert.ok(snapshotText.includes('4.50'));
    assert.ok(snapshotText.includes('По давлению во впуске'));
  });
});
