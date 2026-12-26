import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import {
  buildMikas12GasFuelSwitchCmd,
  buildMikas12GasReducerValveCmd,
  decodeMikasCalibrationResponse,
  encodeMikasCalibrationCmd,
  evaluateMikasThrottlePreconditions,
  getMikasCalibrationsForFamily,
  getMikasServiceProceduresForFamily,
  getMikasThrottleCalibrationCommands,
  MIKAS12_BIFUEL_CUSTOM_PIDS,
  MikasKwpProtocol,
  parseMikas12Frame2109,
  parseMikas12GasData,
  validateMikasCalibrationValue
} from '../src/core/protocols/mikas-kwp';
import { VehicleProfileManager } from '../src/core/vehicle-profiles';
import {
  type ActuatorsHost,
  adjustMikasCalibrationAction,
  getActuatorCatalogForFamily,
  mikasCalibrationValues,
  resetActuatorsFeatureState,
  writeMikasCalibrationAction
} from '../src/features/actuators/index';
import { makeFakeElm } from './helpers/test-env.js';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join('');
}

function writeU16LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >> 8) & 0xff;
}

function writeS16LE(buf: Uint8Array, offset: number, val: number): void {
  writeU16LE(buf, offset, val < 0 ? 65536 + val : val);
}

function writeU32LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
  buf[offset + 2] = (val >>> 16) & 0xff;
  buf[offset + 3] = (val >>> 24) & 0xff;
}

function buildM12Frame2107(opts?: {
  rpm?: number;
  speed?: number;
  temp?: number;
  voltage?: number;
  throttle?: number;
}): string {
  const b = new Uint8Array(89);
  b[0] = 0x61;
  b[1] = 0x07;
  writeU16LE(b, 2, Math.round((opts?.rpm ?? 0) * 2));
  writeS16LE(b, 4, Math.round((opts?.temp ?? 85) * 128));
  writeS16LE(b, 6, 28 * 128);
  writeU16LE(b, 8, Math.round((opts?.throttle ?? 2.5) * 128));
  writeU16LE(b, 16, Math.round((opts?.speed ?? 0) * 128));
  writeU16LE(b, 18, Math.round((opts?.voltage ?? 12.6) * 200));
  b[52] = 2;
  return toHex(b);
}

describe('Шаг 6: Расширение протокола Микас (CNG/LPG, V8, калибровки, сервисные процедуры)', () => {
  test('Микас 12 / 12.48 CNG/LPG: полный разбор газовых параметров кадра 61 09', () => {
    const frame = new Uint8Array(48);
    frame[0] = 0x61;
    frame[1] = 0x09;

    // 7 каналов АЦП газовой системы (u16le * 5 / 1024)
    writeU16LE(frame, 2, 512); // adcGasTempV = 2.500 В
    writeU16LE(frame, 4, 256); // adcGasLowPressureV = 1.250 В
    writeU16LE(frame, 6, 768); // adcFuelSwitchRequestV = 3.750 В
    writeU16LE(frame, 8, 410); // adcGasLevelLpgV ≈ 2.002 В
    writeU16LE(frame, 10, 614); // adcGasHighPressureCngV ≈ 2.998 В
    writeU16LE(frame, 12, 307); // adcPetrolLevelV ≈ 1.499 В
    writeU16LE(frame, 14, 102); // adcRefuelSwitchV ≈ 0.498 В

    writeS16LE(frame, 16, Math.round(48.5 * 128)); // gasTempC = 48.5°C
    writeU16LE(frame, 18, 840); // CNG: 840 / 4 = 210.0 кПа (2100 мБар); LPG: 105.0 кПа
    frame[20] = 0x01; // fuelMode = gas (1)
    frame[21] = 0x04; // fuelRequestGas = true
    frame[22] = 150; // gasLevelPct = 75.0%
    frame[23] = 84; // petrolLevelPct = 42.0%
    writeU16LE(frame, 24, Math.round(185.5 * 256)); // gasHighPressureBar = 185.50 бар (18.55 МПа)
    writeU32LE(frame, 26, Math.round(4250 / 0.00096969696)); // gasInjTimeUs ≈ 4250 мкс (4.25 мс)
    writeU16LE(frame, 30, Math.round(12.5 * 128)); // gasCycleFeedMg = 12.50 мг/цикл
    frame[32] = 1; // valve1 = ON
    frame[33] = 1; // valve2 = ON
    frame[34] = 0; // valve3 = OFF
    frame[35] = 90; // reducerValvePct = 45.0%
    frame[36] = 160; // gasMixRatioPct = 80.0%
    frame[37] = 1; // refuelSwitch = ON
    writeS16LE(frame, 38, -246); // gasAddAdapt ≈ -0.030
    writeS16LE(frame, 40, 164); // gasImbalanceCyl1 ≈ +0.020
    writeS16LE(frame, 42, -82); // gasImbalanceCyl3 ≈ -0.010
    writeS16LE(frame, 44, 41); // gasImbalanceCyl4 ≈ +0.005
    writeS16LE(frame, 46, -123); // gasImbalanceCyl2 ≈ -0.015

    const hex = toHex(frame);
    const gasCng = parseMikas12GasData(hex, { gasFuelScale: 'cng' });
    assert.ok(gasCng);
    assert.strictEqual(gasCng.adcGasTempV, 2.5);
    assert.strictEqual(gasCng.adcGasLowPressureV, 1.25);
    assert.strictEqual(gasCng.adcFuelSwitchRequestV, 3.75);
    assert.strictEqual(gasCng.gasTempC, 48.5);
    assert.strictEqual(gasCng.gasLowPressureKpa, 210);
    assert.strictEqual(gasCng.gasLowPressureMbar, 2100);
    assert.strictEqual(gasCng.gasHighPressureBar, 185.5);
    assert.strictEqual(gasCng.gasHighPressureMpa, 18.55);
    assert.strictEqual(gasCng.fuelModeCode, 1);
    assert.strictEqual(gasCng.fuelMode, 'gas');
    assert.strictEqual(gasCng.fuelRequestGas, true);
    assert.strictEqual(gasCng.gasLevelPct, 75);
    assert.strictEqual(gasCng.petrolLevelPct, 42);
    assert.ok(gasCng.gasInjTimeUs !== null && Math.abs(gasCng.gasInjTimeUs - 4250) < 0.2);
    assert.ok(gasCng.gasInjTimeMs !== null && Math.abs(gasCng.gasInjTimeMs - 4.25) < 0.002);
    assert.strictEqual(gasCng.gasCycleFeedMg, 12.5);
    assert.strictEqual(gasCng.valve1, true);
    assert.strictEqual(gasCng.valve2, true);
    assert.strictEqual(gasCng.valve3, false);
    assert.strictEqual(gasCng.reducerValvePct, 45);
    assert.strictEqual(gasCng.gasMixRatioPct, 80);
    assert.strictEqual(gasCng.refuelSwitch, true);
    assert.strictEqual(gasCng.gasAddAdapt, -0.03);
    assert.strictEqual(gasCng.gasImbalanceCyl1, 0.02);
    assert.strictEqual(gasCng.gasImbalanceCyl2, -0.015);
    assert.strictEqual(gasCng.gasImbalanceCyl3, -0.01);
    assert.strictEqual(gasCng.gasImbalanceCyl4, 0.005);

    // Масштаб LPG для низкого давления газа (/ 8 вместо / 4)
    const gasLpg = parseMikas12GasData(hex, { gasFuelScale: 'lpg' });
    assert.ok(gasLpg);
    assert.strictEqual(gasLpg.gasLowPressureKpa, 105);
    assert.strictEqual(gasLpg.gasLowPressureMbar, 1050);

    // Проверка режима «смесь» (2) и записи всех полей в TelemetryData.customSensors
    frame[20] = 0x02;
    const tel = parseMikas12Frame2109(toHex(frame));
    assert.ok(tel);
    assert.strictEqual(tel.customSensors.mikas12_fuel_mode, 2);
    assert.strictEqual(tel.customSensors.mikas12_gas_low_pressure_kpa, 210);
    assert.strictEqual(tel.customSensors.mikas12_gas_high_pressure_bar, 185.5);
    assert.strictEqual(tel.customSensors.mikas12_gas_reducer_valve_pct, 45);
    assert.strictEqual(tel.customSensors.mikas12_gas_mix_ratio_pct, 80);
    assert.strictEqual(tel.customSensors.mikas12_gas_add_adapt, -0.03);
    assert.strictEqual(tel.customSensors.mikas12_gas_imbalance_cyl1, 0.02);
    assert.strictEqual(tel.customSensors.mikas12_gas_imbalance_cyl2, -0.015);
    assert.strictEqual(tel.customSensors.mikas12_gas_imbalance_cyl3, -0.01);
    assert.strictEqual(tel.customSensors.mikas12_gas_imbalance_cyl4, 0.005);

    // Синхронное отображение 7 каналов АЦП ГБО в ключи CNG_ADC_CHANNELS для вкладки АЦП
    assert.strictEqual(tel.customSensors.cngAdcGasTemp, tel.customSensors.mikas12_adc_gas_temp);
    assert.strictEqual(tel.customSensors.cngAdcLowPress, tel.customSensors.mikas12_adc_gas_low_p);
    assert.strictEqual(tel.customSensors.cngAdcFuelType, tel.customSensors.mikas12_adc_fuel_req);
    assert.strictEqual(tel.customSensors.cngAdcGasLevel, tel.customSensors.mikas12_adc_gas_level);
    assert.strictEqual(tel.customSensors.cngAdcHighPress, tel.customSensors.mikas12_adc_gas_high_p);
    assert.strictEqual(
      tel.customSensors.cngAdcPetrolLevel,
      tel.customSensors.mikas12_adc_petrol_level
    );
    assert.strictEqual(
      tel.customSensors.cngAdcRefuelSwitch,
      tel.customSensors.mikas12_adc_refuel_sw
    );
  });

  test('Микас 12 CNG/LPG: формирование команд газовых ИМ и видимость строго на битопливном профиле', async () => {
    // 1) Каталог ИМ: на обычном Микас 12 газовые ИМ скрыты, на Микас 12 CNG — показаны
    const petrolCat = getActuatorCatalogForFamily('mikas_12');
    assert.strictEqual(petrolCat.isBifuel, false);
    assert.strictEqual(petrolCat.gasRelays?.length ?? 0, 0);
    assert.strictEqual(petrolCat.gasInjectors?.length ?? 0, 0);
    assert.ok(!petrolCat.regulators.some((r) => r.key === 'gasReducerValve'));

    const cngCat = getActuatorCatalogForFamily('mikas_12_cng');
    assert.strictEqual(cngCat.isBifuel, true);
    assert.deepStrictEqual(
      cngCat.gasInjectors?.map((i) => i.id),
      ['gas_inj1_test', 'gas_inj2_test', 'gas_inj3_test', 'gas_inj4_test']
    );
    assert.deepStrictEqual(
      cngCat.gasRelays?.map((r) => r.id),
      [
        'gas_valve1_on',
        'gas_valve2_on',
        'gas_valve3_on',
        'gas_reducer_valve_on',
        'gas_switch_gas',
        'gas_switch_petrol'
      ]
    );
    assert.ok(cngCat.regulators.some((r) => r.key === 'gasReducerValve' && r.idHex === '82'));

    // 2) Чистые построители команд клапана редуктора и переключения Газ/Бензин
    assert.deepStrictEqual(buildMikas12GasReducerValveCmd(50), {
      idHex: '82',
      cmd: '30820732',
      releaseCmd: '308200',
      rawByte: 50
    });
    assert.throws(() => buildMikas12GasReducerValveCmd(120), /вне диапазона/i);
    assert.throws(() => buildMikas12GasReducerValveCmd(-5), /вне диапазона/i);
    assert.strictEqual(buildMikas12GasFuelSwitchCmd('gas').cmd, '30830701');
    assert.strictEqual(buildMikas12GasFuelSwitchCmd('petrol').cmd, '30830700');

    // 3) Выполнение газовых ИМ через MikasKwpProtocol (профиль mikas_12_cng)
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      return 'OK';
    });
    const proto = new MikasKwpProtocol(elm, {
      id: 'mikas_12_cng',
      name: 'Микас 12 CNG',
      ecuFamily: 'mikas_12_cng',
      bifuel: true
    });
    proto.delay = async () => {};
    proto.latestData.speed = 0;
    proto.latestData.rpm = 0;

    assert.strictEqual(proto.isBifuelActive(), true);
    assert.strictEqual(await proto.runActuatorTest('gas_inj1_test', { durationMs: 5 }), true);
    assert.strictEqual(await proto.runActuatorTest('gas_inj4_test', { durationMs: 5 }), true);
    assert.strictEqual(await proto.runActuatorTest('gas_valve1_on', { durationMs: 5 }), true);
    assert.strictEqual(await proto.runActuatorTest('gas_valve2_on', { durationMs: 5 }), true);
    assert.strictEqual(await proto.runActuatorTest('gas_valve3_on', { durationMs: 5 }), true);
    assert.strictEqual(
      await proto.runActuatorTest('gas_reducer_valve_on', { durationMs: 5 }),
      true
    );
    assert.strictEqual(await proto.setGasReducerValve(75), true);
    assert.strictEqual(await proto.setGasFuelSwitch('gas'), true);
    assert.strictEqual(await proto.setGasFuelSwitch('petrol'), true);

    assert.ok(sent.includes('307106FF'));
    assert.ok(sent.includes('307406FF'));
    assert.ok(sent.includes('307906FF'));
    assert.ok(sent.includes('308006FF'));
    assert.ok(sent.includes('308106FF'));
    assert.ok(sent.includes('30820764'));
    assert.ok(sent.includes('3082074B')); // 75 = 0x4B
    assert.ok(sent.includes('30830701'));
    assert.ok(sent.includes('30830700'));

    // На небитопливном профиле прямые газовые методы заблокированы
    const petrolProto = new MikasKwpProtocol(elm, {
      id: 'mikas_12',
      name: 'Микас 12',
      ecuFamily: 'mikas_12'
    });
    await assert.rejects(() => petrolProto.setGasReducerValve(25), /Микас 12 CNG/i);
    await assert.rejects(() => petrolProto.setGasFuelSwitch('gas'), /Микас 12 CNG/i);
  });

  test('Микас 12.3 V8: поддержка 8 форсунок и 8 катушек и блокировка 5–8 на 4-цил. профиле', async () => {
    const cat4 = getActuatorCatalogForFamily('mikas_12_3');
    assert.strictEqual(cat4.injectors.length, 4);
    assert.strictEqual(cat4.coils.length, 4);
    assert.strictEqual(cat4.supportsV8Option, true);

    const cat8 = getActuatorCatalogForFamily('mikas_12_3_v8');
    assert.strictEqual(cat8.cylinderCount, 8);
    assert.strictEqual(cat8.injectors.length, 8);
    assert.strictEqual(cat8.coils.length, 8);
    assert.strictEqual(cat8.injectors[7].id, 'inj8_test');
    assert.strictEqual(cat8.coils[7].id, 'coil8_test');

    // Через опцию cylinders: 8 на базовом профиле mikas_12_3
    const catOpt8 = getActuatorCatalogForFamily('mikas_12_3', { cylinders: 8 });
    assert.strictEqual(catOpt8.injectors.length, 8);
    assert.strictEqual(catOpt8.coils.length, 8);

    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      return 'OK';
    });

    // На 4-цилиндровом профиле форсунка/катушка 5–8 отклоняются
    const proto4 = new MikasKwpProtocol(elm, {
      id: 'mikas_12_3',
      name: 'Микас 12.3',
      ecuFamily: 'mikas_12_3'
    });
    proto4.delay = async () => {};
    await assert.rejects(() => proto4.runActuatorTest('inj5_test'), /V8-конфигурации/i);
    await assert.rejects(() => proto4.runActuatorTest('coil8_test'), /V8-конфигурации/i);

    // На V8-профиле работают все 8 каналов (форсунки 01..08, катушки 11..18)
    const proto8 = new MikasKwpProtocol(elm, {
      id: 'mikas_12_3_v8',
      name: 'Микас 12.3 V8',
      ecuFamily: 'mikas_12_3_v8',
      cylinderCount: 8
    });
    proto8.delay = async () => {};
    assert.strictEqual(await proto8.runActuatorTest('inj5_test', { durationMs: 5 }), true);
    assert.strictEqual(await proto8.runActuatorTest('inj8_test', { durationMs: 5 }), true);
    assert.strictEqual(await proto8.runActuatorTest('coil5_test', { durationMs: 5 }), true);
    assert.strictEqual(await proto8.runActuatorTest('coil8_test', { durationMs: 5 }), true);

    assert.ok(sent.includes('30050601'));
    assert.ok(sent.includes('30080601'));
    assert.ok(sent.includes('30150601'));
    assert.ok(sent.includes('30180601'));

    // Встроенные профили в VehicleProfileManager
    const vpm = new VehicleProfileManager();
    const cngProfile = vpm.getProfileById('mikas_12_cng');
    const v8Profile = vpm.getProfileById('mikas_12_3_v8');
    assert.ok(cngProfile && cngProfile.bifuel === true);
    assert.ok(v8Profile && v8Profile.cylinderCount === 8);
  });

  test('Калибровки Микас (УОЗ, октан-корректор, RCOD/RCOK): валидация диапазонов, кодирование и подтверждение', async () => {
    // 1) Микас 10.3: RCOD (61, u16be), RCOK (63, u16be), октан-корректор (6F, s8 * 10, -10..+10°)
    assert.deepStrictEqual(
      getMikasCalibrationsForFamily('mikas_10_3').map((s) => s.key),
      ['rcod', 'rcok', 'octane']
    );
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_10_3', 'rcod', 135).cmd, '3061080087');
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_10_3', 'rcok', 120).cmd, '3063080078');
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_10_3', 'octane', -3.5).cmd, '306F08DD'); // -35 = 0xDD
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_10_3', 'octane', 4.0).cmd, '306F0828'); // +40 = 0x28

    // Жёсткая проверка диапазонов
    assert.strictEqual(validateMikasCalibrationValue('mikas_10_3', 'octane', -10.5).valid, false);
    assert.strictEqual(validateMikasCalibrationValue('mikas_10_3', 'octane', 10.5).valid, false);
    assert.strictEqual(validateMikasCalibrationValue('mikas_10_3', 'rcod', -1).valid, false);
    assert.strictEqual(validateMikasCalibrationValue('mikas_10_3', 'rcod', 256).valid, false);
    assert.strictEqual(
      validateMikasCalibrationValue('mikas_10_3', 'rcok', Number.NaN).valid,
      false
    );
    assert.strictEqual(validateMikasCalibrationValue('mikas_11_e2', 'octane', 10).valid, false);

    // 2) Микас 12.3: дополнительно временный УОЗ (44, s16be * 10, -15..+45°)
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_12_3', 'spark', 12.5).cmd, '304407007D');
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_12_3', 'spark', -5.0).cmd, '304407FFCE');
    assert.strictEqual(validateMikasCalibrationValue('mikas_12_3', 'spark', 50).valid, false);

    // 3) Микас 11 E3: октан-корректор (63, u8, 0..100%); Микас 12: УОЗ (63, u8, 0..60°)
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_11_et', 'octane', 25).cmd, '30630819');
    assert.strictEqual(encodeMikasCalibrationCmd('mikas_12', 'spark', 15).cmd, '3063070F');
    assert.strictEqual(validateMikasCalibrationValue('mikas_12', 'spark', 65).valid, false);

    // Декодирование ответа 70 <ID> 01 <DATA>
    assert.strictEqual(
      decodeMikasCalibrationResponse(
        'mikas_10_3',
        'octane',
        new Uint8Array([0x70, 0x6f, 0x01, 0xdd])
      ),
      -3.5
    );
    assert.strictEqual(
      decodeMikasCalibrationResponse(
        'mikas_10_3',
        'rcod',
        new Uint8Array([0x70, 0x61, 0x01, 0x00, 0x87])
      ),
      135
    );

    // Протокол: чтение, запись и блокировка в движении
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '306F01') return '706F01DD';
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      return 'OK';
    });
    const proto = new MikasKwpProtocol(elm, {
      id: 'mikas_10_3',
      name: 'Микас 10.3',
      ecuFamily: 'mikas_10_3'
    });
    proto.delay = async () => {};
    assert.strictEqual(await proto.readMikasCalibration('octane'), -3.5);
    assert.strictEqual(await proto.writeMikasCalibration('octane', -2.5), -2.5);
    assert.ok(sent.includes('306F08E7')); // -25 = 0xE7

    proto.latestData.speed = 20;
    await assert.rejects(() => proto.writeMikasCalibration('octane', 0), /в движении/i);

    // Проверка диалога подтверждения в сторе: при отмене запись не выполняется
    resetActuatorsFeatureState();
    adjustMikasCalibrationAction('mikas_10_3', 'octane', -2.0);
    assert.strictEqual(mikasCalibrationValues.value.octane, -2);
    let confirmShown = false;
    let writeCalled = false;
    const mockHost = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        writeMikasCalibration: async () => {
          writeCalled = true;
          return -2;
        }
      }),
      getM73Protocol: () => null,
      getCurrentTab: () => 'tab-actuators',
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isPollingOrShouldBeConnected: () => false,
      isOperationAborted: () => false,
      getActiveRegulator: () => null,
      setActiveRegulator: () => {},
      setForceRegulatorSend: () => {},
      setCancelRegulatorRequested: () => {},
      resetRegHoldFailCount: () => {},
      addPendingRelease: () => {},
      clearPendingReleases: () => {},
      beginBusyOperation: () => {},
      endBusyAfterDisconnect: () => {},
      setResettingEcu: () => {},
      disconnectAfterEcuReset: async () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      readFresh2101ForSafety: async () => ({ speed: 0, rpm: 0 }),
      delay: async () => {},
      syncNativeBgConfig: () => {},
      setConnectionStatus: () => {},
      restoreConnectedStatusIfReady: () => {},
      saveRawLogSnapshot: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => {
        confirmShown = true;
        return false;
      },
      showAlert: () => {},
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    } as unknown as ActuatorsHost;

    const cancelledOk = await writeMikasCalibrationAction(mockHost, 'mikas_10_3', 'octane');
    assert.strictEqual(confirmShown, true);
    assert.strictEqual(cancelledOk, false);
    assert.strictEqual(writeCalled, false);
  });

  test('Мастер калибровки электронного дросселя Микас: предусловия, шаги 31 10 50 -> 31 11 00 и 31 10 -> 31 11', async () => {
    // 1) Матрица поддержки команд калибровки дросселя
    assert.deepStrictEqual(getMikasThrottleCalibrationCommands('mikas_11_et'), {
      familyId: 'mikas_11_et',
      step1Cmd: '311050',
      step2Cmd: '311100'
    });
    assert.deepStrictEqual(getMikasThrottleCalibrationCommands('mikas_12'), {
      familyId: 'mikas_12',
      step1Cmd: '311050',
      step2Cmd: '311100'
    });
    assert.deepStrictEqual(getMikasThrottleCalibrationCommands('mikas_10_3'), {
      familyId: 'mikas_10_3',
      step1Cmd: '3110',
      step2Cmd: '3111'
    });
    assert.strictEqual(getMikasThrottleCalibrationCommands('mikas_11_mt'), null);
    assert.strictEqual(getMikasThrottleCalibrationCommands('zaz_mikas76'), null);

    // 2) Проверка предусловий безопасности (speed=0, rpm=0, АКБ >= 11В, педаль отпущена)
    assert.strictEqual(
      evaluateMikasThrottlePreconditions({ speed: 0, rpm: 0, voltage: 12.6, throttle: 2.5 })
        .canProceed,
      true
    );
    assert.strictEqual(
      evaluateMikasThrottlePreconditions({ speed: 0, rpm: 820, voltage: 14.1, throttle: 2.5 })
        .canProceed,
      false
    );
    assert.strictEqual(
      evaluateMikasThrottlePreconditions({ speed: 5, rpm: 0, voltage: 12.6, throttle: 2.5 })
        .canProceed,
      false
    );
    assert.strictEqual(
      evaluateMikasThrottlePreconditions({ speed: 0, rpm: 0, voltage: 10.4, throttle: 2.5 })
        .canProceed,
      false
    );
    assert.strictEqual(
      evaluateMikasThrottlePreconditions({ speed: 0, rpm: 0, voltage: 12.6, throttle: 45 })
        .canProceed,
      false
    );

    // 3) Полный проход мастера на Микас 12 (31 10 50 -> подсказка педали -> 31 11 00 -> чтение статуса)
    let pollStage = 0;
    const sentM12: string[] = [];
    const elmM12 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sentM12.push(up);
      if (up === '2107') {
        pollStage += 1;
        return buildM12Frame2107({
          rpm: 0,
          speed: 0,
          voltage: 12.7,
          throttle: pollStage === 1 ? 3.2 : 1.5
        });
      }
      if (up === '311050') return '7110';
      if (up === '311100') return '7111';
      return 'OK';
    });

    const protoM12 = new MikasKwpProtocol(elmM12, {
      id: 'mikas_12',
      name: 'Микас 12',
      ecuFamily: 'mikas_12'
    });
    protoM12.delay = async () => {};

    const step0 = await protoM12.checkThrottleCalibrationPreconditions();
    assert.strictEqual(step0.phase, 'ready_step1');
    assert.strictEqual(step0.stepIndex, 1);
    assert.strictEqual(step0.throttleBeforePct, 3.2);

    const step1 = await protoM12.startThrottleCalibrationStep1();
    assert.strictEqual(step1.phase, 'awaiting_pedal_cycle');
    assert.strictEqual(step1.stepIndex, 2);
    assert.strictEqual(step1.step1Ok, true);
    assert.match(step1.instruction || '', /педаль газа до упора/i);
    assert.ok(sentM12.includes('311050'));

    const step2 = await protoM12.finishThrottleCalibrationStep2();
    assert.strictEqual(step2.phase, 'completed');
    assert.strictEqual(step2.stepIndex, 3);
    assert.strictEqual(step2.step2Ok, true);
    assert.strictEqual(step2.throttleAfterPct, 1.5);
    assert.ok(sentM12.includes('311100'));

    // 4) Отказ SecurityAccessDenied (7F 31 33) корректно отражается в статусе мастера
    const elmSec = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '3110') return '7F3133';
      return 'OK';
    });
    const proto103 = new MikasKwpProtocol(elmSec, {
      id: 'mikas_10_3',
      name: 'Микас 10.3',
      ecuFamily: 'mikas_10_3'
    });
    proto103.delay = async () => {};
    proto103.latestData.speed = 0;
    proto103.latestData.rpm = 0;
    proto103.latestData.voltage = 12.6;
    const secSnap = await proto103.startThrottleCalibrationStep1();
    assert.strictEqual(secSnap.phase, 'error');
    assert.strictEqual(secSnap.securityDenied, true);
    assert.strictEqual(secSnap.nrcHex, '33');
  });

  test('Сервисные процедуры Микас: тест нейтрализатора, тест старения ДК и раздельные сбросы по подсемействам', async () => {
    // Проверка матрицы поддержки по подсемействам
    const p103 = getMikasServiceProceduresForFamily('mikas_10_3').map((p) => p.id);
    assert.ok(p103.includes('throttle_calibration'));
    assert.ok(p103.includes('reset_adapt_info'));
    assert.ok(p103.includes('reset_co_octane'));
    assert.ok(!p103.includes('catalyst_test'));

    const p11et = getMikasServiceProceduresForFamily('mikas_11_et').map((p) => p.id);
    assert.ok(p11et.includes('throttle_calibration'));
    assert.ok(p11et.includes('catalyst_test'));
    assert.ok(p11et.includes('o2_aging_test'));
    assert.ok(p11et.includes('reset_ecu_init'));
    assert.ok(p11et.includes('reset_hours'));
    assert.ok(p11et.includes('reset_max_values'));

    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '314800') return '7148';
      if (up === '314700') return '7147';
      if (up === '3110') return '7110';
      if (up === '3141') return '7141';
      if (up === '311400') return '7114';
      if (up === '1190') return '5190';
      if (up === '3160') return '7160';
      if (up === '3114') return '7114';
      return 'OK';
    });

    // Микас 11ET: тест нейтрализатора и ДК допустимы на прогретом работающем моторе при 0 км/ч
    const m11et = new MikasKwpProtocol(elm, {
      id: 'mikas_11_et',
      name: 'Микас 11ET',
      ecuFamily: 'mikas_11_et'
    });
    m11et.delay = async () => {};
    m11et.latestData.speed = 0;
    m11et.latestData.rpm = 840;
    m11et.latestData.temp = 86;

    const catRes = await m11et.runMikasServiceProcedure('catalyst_test');
    assert.strictEqual(catRes.ok, true);
    assert.ok(sent.includes('314800'));

    const o2Res = await m11et.runMikasServiceProcedure('o2_aging_test');
    assert.strictEqual(o2Res.ok, true);
    assert.ok(sent.includes('314700'));

    // Сброс моточасов и максимумов заблокированы на работающем двигателе
    await assert.rejects(() => m11et.runMikasServiceProcedure('reset_hours'), /0 об\/мин/i);
    await assert.rejects(() => m11et.runMikasServiceProcedure('reset_max_values'), /0 об\/мин/i);

    m11et.latestData.rpm = 0;
    assert.strictEqual((await m11et.runMikasServiceProcedure('reset_hours')).ok, true);
    assert.strictEqual((await m11et.runMikasServiceProcedure('reset_max_values')).ok, true);
    assert.strictEqual((await m11et.runMikasServiceProcedure('reset_ecu_init')).ok, true);
    assert.ok(sent.includes('3110'));
    assert.ok(sent.includes('3141'));
    assert.ok(sent.includes('311400'));

    // Микас 10.3: раздельные сбросы 31 60 и 31 14, а неподдерживаемый catalyst_test отклоняется
    const m103 = new MikasKwpProtocol(elm, {
      id: 'mikas_10_3',
      name: 'Микас 10.3',
      ecuFamily: 'mikas_10_3'
    });
    m103.delay = async () => {};
    m103.latestData.speed = 0;
    m103.latestData.rpm = 0;
    assert.strictEqual((await m103.runMikasServiceProcedure('reset_adapt_info')).ok, true);
    assert.strictEqual((await m103.runMikasServiceProcedure('reset_co_octane')).ok, true);
    await assert.rejects(
      () => m103.runMikasServiceProcedure('catalyst_test'),
      /не поддерживается/i
    );
    assert.ok(sent.includes('3160'));
    assert.ok(sent.includes('3114'));

    // Микас 12: сброс с инициализацией 11 90 -> 51 90 (требует цикла зажигания)
    const m12 = new MikasKwpProtocol(elm, {
      id: 'mikas_12',
      name: 'Микас 12',
      ecuFamily: 'mikas_12'
    });
    m12.delay = async () => {};
    m12.latestData.speed = 0;
    m12.latestData.rpm = 0;
    const initRes = await m12.runMikasServiceProcedure('reset_ecu_init');
    assert.strictEqual(initRes.ok, true);
    assert.strictEqual(initRes.requiresIgnitionCycle, true);
    assert.ok(sent.includes('1190'));
  });

  test('Микас 12 CNG/LPG: каталог MIKAS12_BIFUEL_CUSTOM_PIDS, газовые АЦП в pollAdcCycle и сброс _supports2109 через setBifuelMode', async () => {
    const expectedIds = [
      'mikas12_fuel_mode',
      'mikas12_fuel_request',
      'mikas12_gas_temp',
      'mikas12_gas_low_pressure_kpa',
      'mikas12_gas_high_pressure_bar',
      'mikas12_gas_level',
      'mikas12_petrol_level',
      'mikas12_gas_inj_time_ms',
      'mikas12_gas_cycle_feed_mg',
      'mikas12_gas_valve_1',
      'mikas12_gas_valve_2',
      'mikas12_gas_valve_3',
      'mikas12_gas_reducer_valve_pct',
      'mikas12_gas_mix_ratio_pct',
      'mikas12_gas_refuel_switch',
      'mikas12_gas_add_adapt',
      'mikas12_gas_imbalance_cyl1',
      'mikas12_gas_imbalance_cyl2',
      'mikas12_gas_imbalance_cyl3',
      'mikas12_gas_imbalance_cyl4'
    ];
    assert.deepStrictEqual(
      MIKAS12_BIFUEL_CUSTOM_PIDS.map((p) => p.id),
      expectedIds
    );
    const byId = new Map(MIKAS12_BIFUEL_CUSTOM_PIDS.map((p) => [p.id, p]));
    assert.deepStrictEqual(byId.get('mikas12_fuel_mode')?.valueMap, {
      '0': 'Бензин',
      '1': 'Газ',
      '2': 'Смесь'
    });
    assert.deepStrictEqual(byId.get('mikas12_fuel_request')?.valueMap, {
      '0': 'Бензин',
      '1': 'Газ'
    });
    assert.deepStrictEqual(byId.get('mikas12_gas_valve_1')?.valueMap, {
      '0': 'Закр.',
      '1': 'Откр.'
    });
    assert.deepStrictEqual(byId.get('mikas12_gas_refuel_switch')?.valueMap, {
      '0': 'Выкл',
      '1': 'Вкл'
    });

    // Кадр 21 03 (28 байт) + битопливный кадр 21 09 (48 байт) на pollAdcCycle()
    const m12Adc = new Uint8Array(28);
    m12Adc[0] = 0x61;
    m12Adc[1] = 0x03;
    writeU16LE(m12Adc, 2, 3584); // 14.0V
    writeU16LE(m12Adc, 22, 896); // adcTps2 = 4.375V
    writeU16LE(m12Adc, 24, 205); // adcPedal1 ≈ 1.001V
    writeU16LE(m12Adc, 26, 102); // adcPedal2 ≈ 0.498V

    const m12Gas = new Uint8Array(48);
    m12Gas[0] = 0x61;
    m12Gas[1] = 0x09;
    writeU16LE(m12Gas, 2, 512); // cngAdcGasTemp = 2.500V
    writeU16LE(m12Gas, 4, 256); // cngAdcLowPress = 1.250V
    writeU16LE(m12Gas, 6, 768); // cngAdcFuelType = 3.750V
    writeU16LE(m12Gas, 8, 410); // cngAdcGasLevel = 2.002V
    writeU16LE(m12Gas, 10, 614); // cngAdcHighPress = 2.998V
    writeU16LE(m12Gas, 12, 307); // cngAdcPetrolLevel = 1.499V
    writeU16LE(m12Gas, 14, 102); // cngAdcRefuelSwitch = 0.498V
    writeS16LE(m12Gas, 16, 45 * 128);
    writeU16LE(m12Gas, 18, 800);
    m12Gas[20] = 1;

    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '2103') return toHex(m12Adc);
      if (up === '2109') return toHex(m12Gas);
      return 'OK';
    });
    const proto = new MikasKwpProtocol(elm, {
      id: 'mikas_12_cng',
      name: 'Микас 12 CNG',
      ecuFamily: 'mikas_12_cng',
      bifuel: true
    });
    proto.delay = async () => {};

    const adcRes = await proto.pollAdcCycle();
    assert.ok(adcRes);
    assert.ok(sent.includes('2103'));
    assert.ok(sent.includes('2109'));
    assert.strictEqual(adcRes.customSensors.adcTps2, 4.375);
    assert.strictEqual(adcRes.customSensors.adcPedal1, 1.001);
    assert.strictEqual(adcRes.customSensors.adcPedal2, 0.498);
    assert.strictEqual(adcRes.customSensors.cngAdcGasTemp, 2.5);
    assert.strictEqual(adcRes.customSensors.cngAdcLowPress, 1.25);
    assert.strictEqual(adcRes.customSensors.cngAdcFuelType, 3.75);
    assert.strictEqual(adcRes.customSensors.cngAdcGasLevel, 2.002);
    assert.strictEqual(adcRes.customSensors.cngAdcHighPress, 2.998);
    assert.strictEqual(adcRes.customSensors.cngAdcPetrolLevel, 1.499);
    assert.strictEqual(adcRes.customSensors.cngAdcRefuelSwitch, 0.498);

    // Ручное повторное включение битопливного режима сбрасывает _supports2109 === false
    proto._supports2109 = false;
    assert.deepStrictEqual(proto.customPids, []);
    proto.setBifuelMode(true);
    assert.strictEqual(proto._supports2109, null);
    assert.strictEqual(proto.customPids.length, MIKAS12_BIFUEL_CUSTOM_PIDS.length);
  });
});
