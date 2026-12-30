/**
 * Unit-тесты Этапа 5 CarLab:
 *  - Ранние ВАЗ KWP2000: Январь-5.1 / VS5.1 / Bosch M1.5.4 (R83 и E2), Январь 7.2, Bosch MP7.0 (RADR=0x11, TP=3E)
 *  - ИМ/регуляторы и профили UI.
 */

import assert from 'node:assert';
import { describe, test } from 'vitest';
import { evaluateAdcHealth } from '../src/core/adc-evaluator.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import { parseFrame220003 } from '../src/core/protocols/vaz-can/parsers-core.ts';
import { VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds.ts';
import { identifyEcuFirmware } from '../src/core/protocols/vaz-firmware-registry.ts';
import {
  getLegacyVazBusConfig,
  VAZ_LEGACY_J72_2104_CUSTOM_PIDS,
  VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS,
  VAZ_LEGACY_R83_CUSTOM_PIDS,
  VazLegacyKlineProtocol,
  VazLegacyParsers
} from '../src/core/protocols/vaz-legacy-kline.ts';
import { resolveProfileGroup } from '../src/core/sensors.ts';
import { BUILTIN_PROFILES, VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import { getActuatorCatalogForFamily } from '../src/features/actuators/catalog.ts';
import {
  type ActuatorsHost,
  adjustRegulatorAction,
  applyRegulatorAction,
  resetActuatorsFeatureState
} from '../src/features/actuators/store.ts';
import { buildEcuInfoSections } from '../src/features/passport/sections.ts';
import { getProfileCategory } from '../src/features/profiles/store.ts';
import { buildM73Frame2105, MockElm327Adapter } from '../src/transports/mock-elm.ts';
import { makeFakeElm } from './helpers/test-env.js';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
}

function writeU16LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >> 8) & 0xff;
}

function writeU16BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >> 8) & 0xff;
  buf[offset + 1] = val & 0xff;
}

describe('Этап 5: Ранние ВАЗ K-Line (Январь 5.1 / VS5.1 / M1.5.4 / Bosch MP7.0)', () => {
  test('Январь 5.1 / VS5.1 / M1.5.4: парсинг 61 01 (E2 и R83) и АЦП 61 03', () => {
    // --- E2 (38 байт: с ДК1, флагами ДК, ТВВ и счётчиком ошибок) ---
    const e2 = new Uint8Array(38);
    e2[0] = 0x61;
    e2[1] = 0x01;
    e2[4] = 0x12; // idle (0x02) + lambda (0x10)
    e2[5] = 0x2b; // биты режимов + knock detected (0x20); не должны трактоваться как fuelPump/fan1/mil!
    e2[10] = 132; // temp = 92°C
    e2[11] = 128; // targetLambda = (128+128)/256 = 1.000
    e2[12] = 0; // throttle = 0%
    e2[13] = 21; // rpm = 840
    e2[14] = 84; // idleRpm = 840
    e2[15] = 44; // желаемое положение РХХ (OpenDiag yj.java case 15)
    e2[16] = 45; // текущее положение РХХ (OpenDiag yj.java case 16)
    e2[17] = 128; // lambdaCorr = (128+128)/256 = 1.000
    e2[18] = 28; // spark = 14.0°
    e2[19] = 0; // speed = 0
    e2[20] = 172; // voltage = 5.2 + 172*0.05 = 13.80V
    e2[21] = 84; // idleTarget = 840
    e2[22] = 102; // o2Volt = 102*1.25/256 ≈ 0.498V
    e2[23] = 0x03; // o2Ready (0x01) + o2HeaterEnabled (0x02)
    writeU16LE(e2, 24, 375); // injTime = 3.00 ms
    writeU16LE(e2, 26, 95); // maf = 9.5 kg/h
    writeU16LE(e2, 28, 540); // cycleAir = 90.0 mg/stroke
    writeU16LE(e2, 30, 42); // fuelRate = 0.84 l/h
    writeU16LE(e2, 32, 0xffff); // fuelInst100 -> 0 (стоянка)
    writeU16BE(e2, 34, 0xa5c3); // checksum
    e2[36] = 65; // intakeTemp = 25°C
    e2[37] = 2; // dtcCount = 2

    const dE2 = VazLegacyParsers.parseJanvar5Frame2101(toHex(e2));
    assert.ok(dE2);
    assert.strictEqual(dE2.temp, 92);
    assert.strictEqual(dE2.intakeTemp, 25);
    assert.strictEqual(dE2.dtcCount, 2);
    assert.strictEqual(dE2.targetLambda, 1);
    assert.strictEqual(dE2.rpm, 840);
    assert.strictEqual(dE2.idleRpm, 840);
    assert.strictEqual(dE2.iacSteps, 45);
    assert.strictEqual(dE2.lambdaCorr, 1);
    assert.strictEqual(dE2.spark, 14);
    assert.strictEqual(dE2.voltage, 13.8);
    assert.strictEqual(dE2.idleTarget, 840);
    assert.strictEqual(dE2.o2Volt, 0.498);
    assert.strictEqual(dE2.injTime, 3);
    assert.strictEqual(dE2.maf, 9.5);
    assert.strictEqual(dE2.cycleAir, 90);
    assert.strictEqual(dE2.fuelRate, 0.84);
    assert.strictEqual(dE2.fuelInst100, 0);
    assert.strictEqual(dE2.ecuChecksum, 0xa5c3);
    assert.strictEqual(dE2.flags.idle, true);
    assert.strictEqual(dE2.flags.lambda, true);
    assert.strictEqual(dE2.flags.knock, true);
    assert.strictEqual(dE2.flags.fuelPump, false);
    assert.strictEqual(dE2.flags.fan1, false);
    assert.strictEqual(dE2.flags.mil, false);
    assert.strictEqual(dE2.flags.o2Ready, true);

    // При f1 без бита 0x10, но с включённым нагревом ДК (b[23] & 0x02), флаг lambda должен быть false
    const e2Warmup = new Uint8Array(e2);
    e2Warmup[4] = 0x02; // только idle, без lambda
    e2Warmup[23] = 0x02; // нагрев ДК разрешён, но ДК не готов
    const dWarmup = VazLegacyParsers.parseJanvar5Frame2101(toHex(e2Warmup));
    assert.strictEqual(dWarmup?.flags.lambda, false);
    assert.strictEqual(dWarmup?.flags.o2Ready, false);

    // --- R83 (34 байта: без 2 байт ДК, b[11] = знаковая коррекция CO) ---
    const r83 = new Uint8Array(34);
    r83[0] = 0x61;
    r83[1] = 0x01;
    r83[4] = 0x02; // idle
    r83[5] = 0x01; // fuelPump
    r83[10] = 128; // 88°C
    r83[11] = 243; // s8 = -13 -> -13/256 ≈ -0.051 CO
    r83[12] = 0;
    r83[13] = 20; // 800 rpm
    r83[14] = 80; // 800 idleRpm
    r83[15] = 38;
    r83[17] = 128; // 1.000
    r83[18] = 24; // 12.0°
    r83[19] = 40; // 40 km/h
    r83[20] = 176; // 14.0V
    r83[21] = 80; // 800 rpm
    writeU16LE(r83, 22, 400); // injTime = 3.20 ms (сдвиг -2 байта!)
    writeU16LE(r83, 24, 110); // maf = 11.0 kg/h
    writeU16LE(r83, 26, 600); // cycleAir = 100.0
    writeU16LE(r83, 28, 50); // fuelRate = 1.00 l/h
    writeU16LE(r83, 30, 896); // fuelInst100 = 7.00 l/100km
    writeU16BE(r83, 32, 0x1234);

    const dR83 = VazLegacyParsers.parseJanvar5Frame2101(toHex(r83));
    assert.ok(dR83);
    assert.strictEqual(dR83.temp, 88);
    assert.strictEqual(dR83.customSensors.coCorrection, -0.051);
    assert.strictEqual(dR83.o2Volt, 0);
    assert.strictEqual(dR83.injTime, 3.2);
    assert.strictEqual(dR83.maf, 11);
    assert.strictEqual(dR83.fuelRate, 1);
    assert.strictEqual(dR83.fuelInst100, 7);
    assert.strictEqual(dR83.ecuChecksum, 0x1234);
    assert.strictEqual(dR83.flags.o2Ready, false);

    // --- АЦП 61 03 (KWP2000 Январь-5.1: b[5] / 11.0 = бортсеть, остальные * 5 / 256) ---
    const adc = new Uint8Array(12);
    adc[0] = 0x61;
    adc[1] = 0x03;
    adc[2] = 10; // knock ≈ 0.195V
    adc[3] = 36; // temp ≈ 0.703V
    adc[4] = 51; // maf ≈ 0.996V
    adc[5] = 152; // volt = 152 / 11 = 13.818V
    adc[6] = 23; // o2 ≈ 0.449V
    adc[7] = 24; // tps ≈ 0.469V

    const dAdc = VazLegacyParsers.parseJanvar5Frame2103(toHex(adc));
    assert.ok(dAdc);
    assert.strictEqual(dAdc.knockVolt, 0.195);
    assert.strictEqual(dAdc.adc.temp, 0.703);
    assert.strictEqual(dAdc.adc.maf, 0.996);
    assert.strictEqual(dAdc.adc.volt, 13.818);
    assert.strictEqual(dAdc.adc.o2, 0.449);
    assert.strictEqual(dAdc.adc.tps, 0.469);
  });

  test('Январь 5.1 R83: ИМ, регуляторы ХХ/РХХ и сброс с инициализацией', async () => {
    const sent: string[] = [];
    const r83Frame = new Uint8Array(34);
    r83Frame[0] = 0x61;
    r83Frame[1] = 0x01;
    r83Frame[10] = 130;
    r83Frame[13] = 0; // заглушен (0 об/мин)
    r83Frame[19] = 0; // стоянка (0 км/ч)
    r83Frame[20] = 152; // 12.8V

    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91') return `5A91${Buffer.from('J5V13I02').toString('hex').toUpperCase()}`;
      if (up === '2101') return toHex(r83Frame);
      if (up === '3E01') return '7E';
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      if (up === '1190') return '7F1112';
      if (up === '1101') return '5101';
      return 'OK';
    });

    const proto = new VazExtendedProtocol(elm, {
      id: 'vaz_j5',
      name: 'Январь 5.1',
      ecuFamily: 'vaz_j5'
    });
    proto.delay = async () => {};
    await proto.initEcu();
    assert.strictEqual(proto.detectedFamily?.id, 'vaz_j5');
    assert.ok(proto._legacyDelegate instanceof VazLegacyKlineProtocol);
    assert.strictEqual(proto.capabilities.actuators, true);
    assert.strictEqual(proto.capabilities.regulators, true);
    assert.strictEqual(proto.capabilities.adc, true);
    assert.strictEqual(await proto.checkEcuAlive(), true);
    assert.ok(sent.includes('3E01'), 'Я5.1 должен использовать TP=3E01');

    // Тест ИМ (бензонасос 30 09 06 01 -> 30 09 06 00 -> 30 09 00)
    assert.strictEqual(await proto.runActuatorTest('pump_on'), true);
    assert.ok(sent.includes('30090601'));
    assert.ok(sent.includes('30090600'));
    assert.ok(sent.includes('300900'));

    // Управление уставкой ХХ (30 42 07) через actuators store
    resetActuatorsFeatureState();
    let activeReg: unknown = null;
    const host: ActuatorsHost = {
      getElm: () => elm,
      getActiveProtocol: () => proto,
      getM73Protocol: () => null,
      getActiveEcuFamily: () => proto.getActuatorFamilyId(),
      getCurrentTab: () => 'tab-actuators',
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isPollingOrShouldBeConnected: () => false,
      isOperationAborted: () => false,
      getActiveRegulator: () => activeReg as never,
      setActiveRegulator: (r) => {
        activeReg = r;
      },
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
      showConfirm: async () => true,
      showAlert: () => {},
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    };

    adjustRegulatorAction(host, 'idleRpm', 40);
    await applyRegulatorAction(host, 'idleRpm');
    // 880 + 40 = 920 -> 92 = 0x5C
    assert.ok(sent.includes('3042075C'), 'Ожидалась команда 30 42 07 5C для ХХ = 920 об/мин');
    assert.strictEqual(await proto.resetWithInit(), 'ok');
  });

  test('Bosch MP7.0 (RADR=0x11, TP=3E): инициализация, парсинг 61 01 / 61 03 / 23 40, ИМ 31 10 и автоопределение', async () => {
    const cfg = getLegacyVazBusConfig('vaz_mp70');
    assert.strictEqual(cfg.radr, '11');
    assert.strictEqual(cfg.tadr, 'F1');
    assert.strictEqual(cfg.tpCmd, '3E');
    assert.strictEqual(cfg.iiaCmd, 'AT IIA 11');
    assert.strictEqual(cfg.initHeader, 'AT SH 81 11 F1');

    // Синтетический кадр 61 01 Bosch MP7.0 E3 (85 байт, OpenDiag yn.java)
    const mp70 = new Uint8Array(85);
    mp70[0] = 0x61;
    mp70[1] = 0x01;
    mp70[2] = 1; // dtcCount
    mp70[11] = 148; // voltage = 148 * 0.0943 ≈ 13.96V
    mp70[12] = 184; // temp = 184*0.75 - 48 = 90.0°C
    mp70[13] = 128; // spark = 108 - 128*0.75 = 12.0°
    mp70[14] = 0; // sparkRetard
    mp70[15] = 0; // throttle 0%
    mp70[16] = 0; // speed 0
    mp70[17] = 20; // rpm = 800
    mp70[18] = 0;
    mp70[19] = 80; // injTime = 80*24/1000 = 1.92 ms
    mp70[20] = 35; // iacSteps = 35
    mp70[21] = 80; // idleRpm = 800
    mp70[23] = 130; // idleAdapt = +2
    mp70[24] = 80; // idleTarget = 800
    mp70[25] = 34; // airTargetIdle = 34*0.25 = 8.5 kg/h
    mp70[26] = 36; // maf = 36*0.25 = 9.0 kg/h
    mp70[27] = 102; // o2Volt = 102*0.00443 ≈ 0.452V
    mp70[28] = 128; // lambdaCorr hi = 1.000
    mp70[30] = 128; // multAdapt hi = 1.000
    mp70[31] = 64; // purgeRate = 25.0%
    mp70[32] = 0x46; // idle (0x02) + fuelPump (0x04) + fan1 E3 (0x40)
    mp70[33] = 0x01; // mil (0x01)
    mp70[34] = 0x20; // lambda E3 (0x20)
    mp70[35] = 110; // o2Volt2 = 0.487V
    mp70[38] = 0; // lambdaCorr lo
    mp70[40] = 0; // multAdapt lo
    mp70[41] = 0;
    mp70[42] = 92; // timeSinceResetHours = 9.2 h
    mp70[45] = 104; // intakeTemp = 104*0.75 - 48 = 30.0°C
    mp70[46] = 96; // tempAtStart = 24.0°C
    mp70[49] = 128; // altitudeFactor = 1.000
    mp70[84] = 0x10; // o2Ready E3 (0x10)

    const parsedMp = VazLegacyParsers.parseMp70Frame2101(toHex(mp70));
    assert.ok(parsedMp);
    assert.strictEqual(parsedMp.dtcCount, 1);
    assert.strictEqual(parsedMp.voltage, 13.96);
    assert.strictEqual(parsedMp.temp, 90);
    assert.strictEqual(parsedMp.spark, 12);
    assert.strictEqual(parsedMp.rpm, 800);
    assert.strictEqual(parsedMp.injTime, 1.92);
    assert.strictEqual(parsedMp.iacSteps, 35);
    assert.strictEqual(parsedMp.idleTarget, 800);
    assert.strictEqual(parsedMp.airTargetIdle, 8.5);
    assert.strictEqual(parsedMp.maf, 9.0);
    assert.strictEqual(parsedMp.timeSinceResetHours, 9.2);
    assert.strictEqual(parsedMp.o2Volt, 0.452);
    assert.strictEqual(parsedMp.o2Volt2, 0.487);
    assert.strictEqual(parsedMp.intakeTemp, 30);
    assert.strictEqual(parsedMp.lambdaCorr, 1);
    assert.strictEqual(parsedMp.multAdapt, 1);
    assert.strictEqual(parsedMp.altitudeFactor, 1);
    assert.strictEqual(parsedMp.flags.idle, true);
    assert.strictEqual(parsedMp.flags.lambda, true);
    assert.strictEqual(parsedMp.flags.fuelPump, true);
    assert.strictEqual(parsedMp.flags.fan1, true);
    assert.strictEqual(parsedMp.flags.mil, true);
    assert.strictEqual(parsedMp.flags.o2Ready, true);

    // Парсер 61 03 для MP7.0 (порядок yn.java: volt, temp, maf, tps, o2, o2_2)
    const mpAdc = new Uint8Array([0x61, 0x03, 148, 40, 51, 24, 25, 28]);
    const parsedMpAdc = VazLegacyParsers.parseMp70Frame2103(toHex(mpAdc));
    assert.ok(parsedMpAdc);
    assert.strictEqual(parsedMpAdc.adc.volt, 13.96);
    assert.strictEqual(parsedMpAdc.adc.maf, 0.996);
    assert.strictEqual(parsedMpAdc.adc.tps, 0.469);

    // Живое автоопределение MP7.0 (RADR=10 молчит, CAN молчит, отвечает только RADR=11!)
    let activeIia = '';
    let activeSh = '';
    const sent: string[] = [];
    const elmMp = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up.startsWith('ATIIA')) {
        activeIia = up.slice(5);
        return 'OK';
      }
      if (up.startsWith('ATSH')) {
        activeSh = up.slice(4);
        return 'OK';
      }
      if (up === 'ATFI') return activeIia === '11' ? 'BUS INIT: OK' : 'BUS INIT: ERROR';
      if (up === '220091' || up === '22009A' || up === '0904') return 'NO DATA';
      if (up === '1A91' && activeIia === '11') {
        return `5A91${Buffer.from('M7V20L29').toString('hex').toUpperCase()}`;
      }
      if (up === '2101') return toHex(mp70);
      if (up === '3E') return '7E';
      if (up === '2340000001') return '6394'; // Volt 148*0.0943 = 13.96V
      if (up === '2340000201') return '6328'; // Temp 40*5/256 = 0.781V
      if (up === '2340000301') return '6333'; // MAF 51*5/256 = 0.996V
      if (up === '2340000401') return '6318'; // TPS 24*5/256 = 0.469V
      if (up === '2340000501') return '6319'; // O2 25*5/256 = 0.488V
      if (up === '2340000601') return '631C'; // O2_2
      if (up === '2340000701') return '6300'; // Knock
      if (up === '2340000D01') return '6300'; // RoughRoad
      if (up === '1800FF00' && activeSh === '8411F1') return '5801013460'; // P0134
      if (up === '311003FFFF' && activeSh === '8511F1') return '711003';
      if (up === '321003FFFF' && activeSh === '8511F1') return '721003';
      if (up === '3031065A' && activeSh === '8411F1') return '703106';
      if (up === '303100' && activeSh === '8311F1') return '703100';
      return 'OK';
    });

    const vazAuto = new VazExtendedProtocol(elmMp, {
      id: 'vaz_auto',
      name: 'ВАЗ Авто',
      ecuFamily: 'auto'
    });
    vazAuto.delay = async () => {};
    await vazAuto.initEcu();
    assert.strictEqual(vazAuto.detectedFamily?.id, 'vaz_mp70');
    assert.ok(sent.includes('ATIIA11'), 'Должен использоваться AT IIA 11 для MP7.0');
    assert.ok(sent.includes('ATSH8111F1'), 'Должен использоваться AT SH 81 11 F1 для MP7.0');

    assert.strictEqual(await vazAuto.checkEcuAlive(), true);
    assert.ok(sent.includes('3E'), 'MP7.0 должен использовать TP=3E (а не 3E01)');

    const adcRes = await vazAuto.pollAdcCycle();
    assert.ok(adcRes);
    assert.strictEqual(adcRes.adc.volt, 13.96);
    assert.strictEqual(adcRes.adc.maf, 0.996);

    const dtcs = await vazAuto.readDtcCodes();
    assert.strictEqual(dtcs.length, 1);
    assert.strictEqual(dtcs[0].code, 'P0134');

    // ИМ MP7.0 (31 10 03 FF FF -> 32 10 03 FF FF) и регулятор ХХ (42 -> 30 31 06)
    assert.strictEqual(await vazAuto.runActuatorTest('pump_on'), true);
    assert.ok(sent.includes('311003FFFF'));
    assert.ok(sent.includes('321003FFFF'));
    assert.strictEqual(await vazAuto.setActuatorSetpoint('42', 90), true);
    assert.ok(sent.includes('3031065A'));
    assert.strictEqual(await vazAuto.releaseActuatorControl('42'), true);
    assert.ok(sent.includes('303100'));
  });

  test('Профили, маршрутизация протоколов, группы датчиков и каталоги ИМ', async () => {
    const mgr = new VehicleProfileManager({ storage: null });
    const ids = BUILTIN_PROFILES.map((p) => p.id);
    for (const reqId of [
      'vaz_m154_r83',
      'vaz_m154_e2',
      'vaz_mp70_e3',
      'vaz_mp70_e2',
      'vaz_j5_r83',
      'vaz_j5_e2',
      'vaz_vs51_r83',
      'vaz_vs51_e2'
    ]) {
      assert.ok(ids.includes(reqId), `Профиль ${reqId} должен присутствовать в BUILTIN_PROFILES`);
    }
    const elm = makeFakeElm(() => 'OK');
    const mp70Prof = mgr.getProfileById('vaz_mp70');
    assert.ok(mp70Prof);
    assert.strictEqual(mp70Prof.id, 'vaz_mp70_e2');
    assert.strictEqual(getProfileCategory(mp70Prof), 'vaz');
    assert.strictEqual(resolveProfileGroup(mp70Prof), 'vaz_kline');
    const mp70Inst = await mgr.createProtocolInstance(elm, mp70Prof);
    assert.ok(mp70Inst instanceof VazExtendedProtocol);
    const j5Cat = getActuatorCatalogForFamily('vaz_j5');
    assert.strictEqual(j5Cat.regulators.length, 2);
    assert.ok(j5Cat.regulators.some((r) => r.key === 'idleRpm' && r.idHex === '42'));
    assert.ok(j5Cat.regulators.some((r) => r.key === 'rxx' && r.idHex === '41'));
    assert.strictEqual(j5Cat.coils.length, 2);
    const mpCat = getActuatorCatalogForFamily('vaz_mp70');
    assert.strictEqual(mpCat.regulators.length, 2);
    assert.ok(mpCat.relays.some((r) => r.id === 'fan2_on'));
    assert.strictEqual(
      identifyEcuFirmware({ softwareId: 'I455GDB1', busHint: 'CAN' })?.familyId,
      'vaz_m74_can_map'
    );
    assert.strictEqual(
      identifyEcuFirmware({ hardwareId: '2130-1411020-02', busHint: 'KLINE' })?.familyId,
      'vaz_j72'
    );
    assert.strictEqual(identifyEcuFirmware({ softwareId: 'UNKNOWN_9999' }), null);
  });

  test('Январь 7.2: регистратор 21 05 (61 05 / 7F 21 xx) и периодические пропуски 21 04 (61 04)', async () => {
    // Кадр 61 01 для Январь 7.2 (36 байт, E2)
    const j72Frame01 = new Uint8Array(36);
    j72Frame01[0] = 0x61;
    j72Frame01[1] = 0x01;
    j72Frame01[10] = 130; // 90°C
    j72Frame01[13] = 21; // 840 RPM
    j72Frame01[20] = 172; // 13.8V
    const j72Frame01Hex = toHex(j72Frame01);

    // Кадр 61 04 для Январь 7.2 (26 байт, Little-Endian, OpenDiag yj.java):
    // b[18..19]=цил.2(3), b[20..21]=цил.4, b[22..23]=цил.3(2), b[24..25]=цил.1
    const j72Frame04 = new Uint8Array(26);
    j72Frame04[0] = 0x61;
    j72Frame04[1] = 0x04;
    writeU16LE(j72Frame04, 10, 8192); // адаптация диап. 1 = 0.25
    writeU16LE(j72Frame04, 12, 16384); // адаптация диап. 2 = 0.5
    writeU16LE(j72Frame04, 14, 4096); // адаптация диап. 3 = 0.125
    writeU16LE(j72Frame04, 16, 0); // адаптация диап. 4 = 0
    writeU16LE(j72Frame04, 18, 2); // cyl2 (b[18..19])
    writeU16LE(j72Frame04, 20, 9); // cyl4 (b[20..21])
    writeU16LE(j72Frame04, 22, 0); // cyl3 (b[22..23])
    writeU16LE(j72Frame04, 24, 6); // cyl1 (b[24..25])
    const j72Frame04Hex = toHex(j72Frame04);

    // Прямой парсинг 61 04
    const direct04 = VazLegacyParsers.parseJ72Frame2104(j72Frame04Hex);
    assert.ok(direct04);
    assert.strictEqual(direct04.misfires.cyl1, 6);
    assert.strictEqual(direct04.misfires.cyl2, 2);
    assert.strictEqual(direct04.misfires.cyl3, 0);
    assert.strictEqual(direct04.misfires.cyl4, 9);
    assert.strictEqual(direct04.misfires.cylSum, 17);
    assert.strictEqual(direct04.misfires.total, 17);
    assert.strictEqual(direct04.customSensors?.roughCyl1, 0.25);
    assert.strictEqual(direct04.customSensors?.roughCyl2, 0.5);
    assert.strictEqual(direct04.customSensors?.roughCyl3, 0.125);
    assert.strictEqual(direct04.customSensors?.roughCyl4, 0);

    // Интеграция с MockElm327Adapter через VazExtendedProtocol (делегирует в VazLegacyKlineProtocol)
    const recHex = buildM73Frame2105({
      vin: 'XTA21104060998877',
      engineCode: '21124',
      firmwareId: 'I205DO5',
      prodDate: '2006-11',
      totalMileageKm: 152340.5,
      totalFuelLiters: 12345.67,
      totalEngineTimeMin: 6100,
      overheatTimeSec: 9,
      knockTimeMin: 22,
      overRevCount: 3,
      engineStartsCount: 4100,
      milTimeMin: 0,
      recorderActive: true
    });

    const sent: string[] = [];
    const mockJ72 = new MockElm327Adapter({
      handler: (cmd) => {
        sent.push(cmd);
        if (cmd === 'ATFI') return 'BUS INIT: OK';
        if (cmd === '1A91') return `5A91${Buffer.from('I205DO54').toString('hex').toUpperCase()}`;
        if (cmd === '2101') return j72Frame01Hex;
        if (cmd === '2104') return j72Frame04Hex;
        if (cmd === '2105') return recHex;
        return undefined;
      }
    });

    const vazJ72 = new VazExtendedProtocol(mockJ72, { id: 'vaz_auto', ecuFamily: 'auto' });
    vazJ72.delay = async () => {};
    await vazJ72.initEcu();
    assert.strictEqual(vazJ72.detectedFamily?.id, 'vaz_j72');
    assert.strictEqual(vazJ72.capabilities.recorder2105, true);

    const rec = await vazJ72.readRecorder2105();
    assert.strictEqual(rec.vin, 'XTA21104060998877');
    assert.strictEqual(rec.totalMileageKm, 152340.5);
    assert.strictEqual(rec.totalFuelLiters, 12345.67);
    assert.strictEqual(rec.totalEngineTimeMin, 6100);
    assert.strictEqual(rec.engineStartsCount, 4100);

    const ecuInfo = await vazJ72.readEcuInfo();
    assert.strictEqual(ecuInfo.vin, 'XTA21104060998877');
    assert.ok(ecuInfo.recorder && ecuInfo.recorder.totalMileageKm === 152340.5);

    // Периодический опрос 21 04 раз в 4 цикла
    sent.length = 0;
    for (let i = 0; i < 3; i++) {
      await vazJ72.pollCycle();
    }
    assert.ok(!sent.includes('2104'), 'Cycles 1..3 must not poll 2104');
    const d4 = await vazJ72.pollCycle();
    assert.ok(sent.includes('2104'), '4th cycle must poll 2104');
    assert.strictEqual(d4?.misfires.cyl1, 6);
    assert.strictEqual(d4?.misfires.cyl4, 9);
    assert.strictEqual(d4?.customSensors?.roughCyl2, 0.5);

    // Обработка 7F 21 12 на 21 05 и 21 04 (не поддерживается конкретной прошивкой Я7.2)
    const sentReject: string[] = [];
    const mockJ72Reject = new MockElm327Adapter({
      handler: (cmd) => {
        sentReject.push(cmd);
        if (cmd === 'ATFI') return 'BUS INIT: OK';
        if (cmd === '2101') return j72Frame01Hex;
        if (cmd === '2104') return '7F 21 12';
        if (cmd === '2105') return '7F 21 12';
        return undefined;
      }
    });
    const legacyReject = new VazLegacyKlineProtocol(mockJ72Reject, {
      id: 'vaz_j72',
      ecuFamily: 'vaz_j72'
    });
    legacyReject.delay = async () => {};
    await legacyReject.initEcu({ skipFastInit: true });
    await assert.rejects(() => legacyReject.readRecorder2105(), /7F2112/);
    const infoFallback = await legacyReject.readEcuInfo();
    assert.strictEqual(infoFallback.recorder, undefined);

    sentReject.length = 0;
    for (let i = 0; i < 8; i++) {
      await legacyReject.pollCycle();
    }
    assert.strictEqual(
      sentReject.filter((c) => c === '2104').length,
      1,
      'After 7F 21 12, 2104 polling must be disabled'
    );

    // Январь 5.1 не рекламирует recorder2105
    const j5 = new VazLegacyKlineProtocol(
      makeFakeElm(() => 'OK'),
      {
        id: 'vaz_j5',
        ecuFamily: 'vaz_j5'
      }
    );
    assert.strictEqual(j5.capabilities.recorder2105, false);
  });

  test('Январь 7.2 (эталон OpenDiag yj.java): АЦП 21 03, схема 21 05, DTC статусы, ИМ 0F/0D, уставки 30 xx 01, сбросы 11 01/11 90 и паспорт 1A 9x', async () => {
    // 1) АЦП 21 03 Январь 7.2: ДК1 в шкале 1.25В (b[6]*1.25/256), бортсеть b[5]*0.09084302, ДТВ b[12]*5/256
    const j72Adc = new Uint8Array(13);
    j72Adc[0] = 0x61;
    j72Adc[1] = 0x03;
    j72Adc[2] = 10; // knock ≈ 0.195V
    j72Adc[3] = 36; // temp ≈ 0.703V
    j72Adc[4] = 51; // maf ≈ 0.996V
    j72Adc[5] = 152; // volt = 152 * 0.09084302 ≈ 13.808V
    j72Adc[6] = 92; // o2 = 92 * 1.25 / 256 ≈ 0.449V (НЕ 1.797V!)
    j72Adc[7] = 24; // tps ≈ 0.469V
    j72Adc[12] = 128; // airTemp = 128 * 5 / 256 = 2.500V

    // 2) Кадр 21 05 по схеме OpenDiag yj.java (82 байта)
    const j72Rec = new Uint8Array(82);
    j72Rec[0] = 0x61;
    j72Rec[1] = 0x05;
    j72Rec.set(Buffer.from('XTA21144074412345'), 2); // VIN (2..18)
    j72Rec.set(Buffer.from('2007-04-12'), 19); // Дата изготовления (19..28)
    j72Rec.set(Buffer.from('2111432'), 29); // Код запчастей (29..35)
    j72Rec.set(Buffer.from('4567890'), 36); // Серийный номер ДВС (36..42)
    // Пробег 12345.6 км -> 123456 (0x0001E240 LE)
    j72Rec[43] = 0x40;
    j72Rec[44] = 0xe2;
    j72Rec[45] = 0x01;
    j72Rec[46] = 0x00;
    // Расход 987.65 л -> 98765 (0x000181CD LE)
    j72Rec[47] = 0xcd;
    j72Rec[48] = 0x81;
    j72Rec[49] = 0x01;
    j72Rec[50] = 0x00;
    // Время работы 5000 мин -> 0x1388 LE
    writeU16LE(j72Rec, 51, 5000);
    writeU16LE(j72Rec, 55, 120); // перегрев 120 с
    writeU16LE(j72Rec, 57, 15); // заниженные УОЗ 15 мин
    writeU16LE(j72Rec, 59, 4300); // попыток пуска
    writeU16LE(j72Rec, 61, 4250); // удачных пусков
    writeU16LE(j72Rec, 63, 7); // превышение макс. оборотов, мин
    writeU16LE(j72Rec, 65, 3); // обкатка 1, мин
    writeU16LE(j72Rec, 67, 1); // обкатка 2, мин
    writeU16LE(j72Rec, 69, 25); // без датчика скорости, мин
    writeU16LE(j72Rec, 71, 14); // отключения клеммы 30
    writeU16LE(j72Rec, 73, 4); // пропуски зажигания, мин
    writeU16LE(j72Rec, 75, 9); // без ДД, мин
    writeU16LE(j72Rec, 77, 11); // без ДК, мин
    writeU16LE(j72Rec, 79, 42); // лампа MIL, мин
    j72Rec[81] = 1; // изменение сервисных записей

    const sent: string[] = [];
    let reset90ShouldFail = false;
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91')
        return `5A91${Buffer.from('21114-1411020-32').toString('hex').toUpperCase()}`;
      if (up === '1A9A') return `5A9A${Buffer.from('I204DO57').toString('hex').toUpperCase()}`;
      if (up === '1A92') return `5A92${Buffer.from('ITELMA').toString('hex').toUpperCase()}`;
      if (up === '1A94') return `5A94${Buffer.from('I204DO57').toString('hex').toUpperCase()}`;
      if (up === '1A97') return `5A97${Buffer.from('21114 1.6L 8V').toString('hex').toUpperCase()}`;
      if (up === '1A99') return `5A99${Buffer.from('2006-05-11').toString('hex').toUpperCase()}`;
      if (up === '1A9C') return `5A9C${Buffer.from('DO57').toString('hex').toUpperCase()}`;
      if (up === '2103') return toHex(j72Adc);
      if (up === '2105') return toHex(j72Rec);
      // 3 ошибки: P0134 (0x40 текущая), P0300 (0x20 сохранённая), P0171 (0x60 текущая+сохранённая)
      if (up === '1800FF00') return '5803013440030020017160';
      if (up === '304101') return '7041012E'; // РХХ = 46 (байт 3)
      if (up === '304201') return '70420100000054'; // ХХ = 84*10 = 840 (байт 6 по j72e2_im_menu.xml!)
      if (up === '306101') return '706101E0'; // RCO = -32/256 = -0.125
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      if (up === '1101') return '5101';
      if (up === '1190') return reset90ShouldFail ? '7F1112' : '5190';
      return 'OK';
    });

    const proto = new VazExtendedProtocol(elm, {
      id: 'vaz_j72',
      name: 'Январь 7.2',
      ecuFamily: 'vaz_j72'
    });
    proto.delay = async () => {};
    await proto.initEcu();
    assert.strictEqual(proto.detectedFamily?.id, 'vaz_j72');
    assert.strictEqual(proto.detectedHardwareId, '21114-1411020-32');
    assert.strictEqual(proto.detectedFirmware, 'I204DO57');

    // АЦП 21 03
    const adc = await proto.pollAdcCycle();
    assert.ok(adc);
    assert.strictEqual(adc.adc.o2, 0.449);
    assert.strictEqual(adc.adc.volt, 13.808);
    assert.strictEqual(adc.adc.airTemp, 2.5);

    // Паспорт + регистратор 21 05 (схема j72)
    const info = await proto.readEcuInfo();
    assert.strictEqual(info.hardwareId, '21114-1411020-32');
    assert.strictEqual(info.calibrationId, 'I204DO57');
    assert.strictEqual(info.passport1A80?.supplierCode, 'ITELMA');
    assert.strictEqual(info.passport1A80?.engineType, '21114 1.6L 8V');
    assert.strictEqual(info.recorder?.schema, 'j72');
    assert.strictEqual(info.recorder?.manufactureDate, '2007-04-12');
    assert.strictEqual(info.recorder?.sparePartCode, '2111432');
    assert.strictEqual(info.recorder?.engineSerial, '4567890');
    assert.strictEqual(info.recorder?.startAttemptsCount, 4300);
    assert.strictEqual(info.recorder?.engineStartsCount, 4250);
    assert.strictEqual(info.recorder?.overRevTimeMin, 7);
    assert.strictEqual(info.recorder?.breakInOverspeed1Min, 3);
    assert.strictEqual(info.recorder?.breakInOverspeed2Min, 1);
    assert.strictEqual(info.recorder?.noSpeedSensorMin, 25);
    assert.strictEqual(info.recorder?.misfireTimeMin, 4);
    assert.strictEqual(info.recorder?.noKnockSensorMin, 9);
    assert.strictEqual(info.recorder?.o2FaultTimeMin, 11);
    assert.strictEqual(info.recorder?.milTimeMin, 42);

    const sections = buildEcuInfoSections(info);
    const recSec = sections.find((s) => s.title === 'Бортовой регистратор Январь 7.2');
    assert.ok(recSec, 'Ожидалась секция паспорта «Бортовой регистратор Январь 7.2»');
    assert.ok(recSec.rows.some(([k, v]) => k === 'Попыток пуска двигателя' && v === 4300));
    assert.ok(
      recSec.rows.some(([k, v]) => k === 'Время с лампой Check Engine (MIL)' && v === '42 мин')
    );

    // DTC статус-байт (OpenDiag I1=0x40 текущая, H1=0x20 сохранённая)
    const dtcs = await proto.readDtcCodes();
    assert.strictEqual(dtcs.length, 3);
    assert.strictEqual(dtcs[0].code, 'P0134');
    assert.strictEqual(dtcs[0].isActive, true);
    assert.strictEqual(dtcs[1].code, 'P0300');
    assert.strictEqual(
      dtcs[1].isActive,
      false,
      'Бит 0x20 должен трактоваться как сохранённая ошибка'
    );
    assert.strictEqual(dtcs[2].code, 'P0171');
    assert.strictEqual(dtcs[2].isActive, true);
    assert.match(dtcs[2].statusText || '', /Текущая \/ Сохранённая/);

    // ИМ каталог и тесты fan2_on (0F) + purge_valve_on (0D)
    const cat = getActuatorCatalogForFamily('vaz_j72');
    assert.strictEqual(cat.hasSeparateControllerReset, true);
    assert.ok(cat.relays.some((r) => r.id === 'fan2_on'));
    assert.ok(cat.relays.some((r) => r.id === 'purge_valve_on'));

    assert.strictEqual(await proto.runActuatorTest('fan2_on'), true);
    assert.ok(sent.includes('300F0601'));
    assert.ok(sent.includes('300F0600'));
    assert.ok(sent.includes('300F00'));

    assert.strictEqual(await proto.runActuatorTest('purge_valve_on'), true);
    assert.ok(sent.includes('300D0601'));
    assert.ok(sent.includes('300D0600'));
    assert.ok(sent.includes('300D00'));

    // Чтение уставок регуляторов через VazExtendedProtocol -> _legacyDelegate
    assert.strictEqual(await proto.readActuatorSetpoint('41'), 0x2e);
    assert.strictEqual(await proto.readActuatorSetpoint('42'), 0x54);
    assert.strictEqual(await proto.readActuatorSetpoint('61'), 0xe0);

    // Раздельные сбросы: resetController -> 1101, resetWithInit -> 1190 (и откат на 1101 при 7F 11 12)
    sent.length = 0;
    assert.strictEqual(await proto.resetController(), 'ok');
    assert.ok(sent.includes('1101'));
    assert.ok(!sent.includes('1190'));

    sent.length = 0;
    assert.strictEqual(await proto.resetWithInit(), 'ok');
    assert.ok(sent.includes('1190'));
    assert.ok(!sent.includes('1101'));

    sent.length = 0;
    reset90ShouldFail = true;
    assert.strictEqual(await proto.resetWithInit(), 'ok');
    assert.ok(sent.includes('1190'));
    assert.ok(sent.includes('1101'), 'При 7F 11 12 на 11 90 должен сработать откат на 11 01');
  });

  test('VazLegacyKlineProtocol exposes per-family extra sensors, ECU flags, customPids and NRC auto-disable with VazExtendedProtocol forwarding', async () => {
    const dummyElm = makeFakeElm(() => 'OK');

    // 1) Январь 7.2: misfires + targetLambda, флаги o2Ready/purgeActive/baseAdapt, customPids roughCyl1..4
    const j72Frame01 = new Uint8Array(37);
    j72Frame01[0] = 0x61;
    j72Frame01[1] = 0x01;
    j72Frame01[10] = 130;
    j72Frame01[11] = 128;
    j72Frame01[13] = 21;

    const elmJ72Nrc = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '2101') return toHex(j72Frame01);
      if (up === '2104') return '7F 21 12';
      return 'OK';
    });
    const j72 = new VazLegacyKlineProtocol(elmJ72Nrc, { id: 'vaz_j72', ecuFamily: 'vaz_j72' });
    j72.delay = async () => {};
    assert.deepStrictEqual(j72.getExtraSupportedSensorIds(), ['misfires', 'targetLambda']);
    assert.deepStrictEqual(j72.getExtraSupportedFlagKeys(), [
      'o2Ready',
      'purgeActive',
      'baseAdapt'
    ]);
    assert.deepStrictEqual(
      j72.customPids.map((p) => p.id),
      VAZ_LEGACY_J72_2104_CUSTOM_PIDS.map((p) => p.id)
    );

    // 4 цикла с NRC на 21 04 -> скрывает misfires и roughCyl1..4
    for (let i = 0; i < 4; i++) {
      await j72.pollCycle();
    }
    assert.deepStrictEqual(j72.getExtraSupportedSensorIds(), ['targetLambda']);
    assert.deepStrictEqual(j72.customPids, []);

    // Повторный initEcu восстанавливает поддержку 21 04
    await j72.initEcu({ skipFastInit: true });
    assert.deepStrictEqual(j72.getExtraSupportedSensorIds(), ['misfires', 'targetLambda']);
    assert.strictEqual(j72.customPids.length, 4);

    // 2) Январь 5.1 / VS5.1 / Bosch M1.5.4 (E2 vs R83 + автодетекция по длине кадра 21 01)
    for (const fam of ['vaz_j5', 'vaz_vs51', 'vaz_m154'] as const) {
      const e2 = new VazLegacyKlineProtocol(dummyElm, { id: fam, ecuFamily: fam, variant: 'e2' });
      assert.deepStrictEqual(e2.getExtraSupportedSensorIds(), ['targetLambda']);
      assert.deepStrictEqual(e2.getExtraSupportedFlagKeys(), [
        'ac',
        'o2Ready',
        'purgeActive',
        'baseAdapt'
      ]);
      assert.deepStrictEqual(e2.customPids, []);

      const r83 = new VazLegacyKlineProtocol(dummyElm, { id: fam, ecuFamily: fam, variant: 'r83' });
      assert.deepStrictEqual(r83.getExtraSupportedSensorIds(), []);
      assert.deepStrictEqual(r83.getExtraSupportedFlagKeys(), [
        'ac',
        'o2Ready',
        'purgeActive',
        'baseAdapt'
      ]);
      assert.deepStrictEqual(
        r83.customPids.map((p) => p.id),
        VAZ_LEGACY_R83_CUSTOM_PIDS.map((p) => p.id)
      );
      assert.strictEqual(r83.customPids[0].title, 'Коррекция смеси (CO)');
      assert.strictEqual(r83.customPids[0].unit, 'коэфф.');
    }

    // Автодетекция R83 по 34-байтному кадру 61 01 в pollCycle
    const r83Frame01 = new Uint8Array(34);
    r83Frame01[0] = 0x61;
    r83Frame01[1] = 0x01;
    r83Frame01[10] = 130;
    r83Frame01[11] = 0xf3;
    r83Frame01[13] = 20;
    const elmR83Auto = makeFakeElm((cmd) =>
      cmd.replace(/\s+/g, '').toUpperCase() === '2101' ? toHex(r83Frame01) : 'OK'
    );
    const j5Auto = new VazLegacyKlineProtocol(elmR83Auto, { id: 'vaz_j5', ecuFamily: 'vaz_j5' });
    j5Auto.delay = async () => {};
    await j5Auto.pollCycle();
    assert.strictEqual(j5Auto.variant, 'r83');
    assert.deepStrictEqual(j5Auto.getExtraSupportedSensorIds(), []);
    assert.deepStrictEqual(
      j5Auto.customPids.map((p) => p.id),
      ['coCorrection']
    );

    // 3) Bosch MP7.0: extra sensors, флаги ac/o2Ready, customPid mp70Ram0D с автоотключением при NRC
    const elmMp70 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '2340000001') return '6333';
      if (up === '2340000201') return '6328';
      if (up === '2340000301') return '6318';
      if (up === '2340000401') return '6394';
      if (up === '2340000501') return '6319';
      if (up === '2340000D01') return '7F2331';
      return 'OK';
    });
    const mp70 = new VazLegacyKlineProtocol(elmMp70, {
      id: 'vaz_mp70',
      ecuFamily: 'vaz_mp70',
      variant: 'e3'
    });
    mp70.delay = async () => {};
    assert.deepStrictEqual(mp70.getExtraSupportedSensorIds(), [
      'o2Volt2',
      'knockVolt',
      'purgeRate',
      'multAdapt',
      'addAdapt',
      'idleAdapt',
      'airTargetIdle',
      'altitudeFactor',
      'tempAtStart',
      'timeSinceResetHours'
    ]);
    assert.deepStrictEqual(mp70.getExtraSupportedFlagKeys(), ['ac', 'o2Ready']);
    assert.deepStrictEqual(
      mp70.customPids.map((p) => p.id),
      VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS.map((p) => p.id)
    );

    await mp70.pollAdcCycle();
    assert.deepStrictEqual(
      mp70.customPids.map((p) => p.id),
      [],
      'NRC on 2340000D01 must hide mp70Ram0D'
    );

    // 4) Проброс от активного _legacyDelegate в VazExtendedProtocol
    const vazWrap = new VazExtendedProtocol(elmMp70, { id: 'vaz_mp70', ecuFamily: 'vaz_mp70' });
    vazWrap._legacyDelegate = mp70;
    vazWrap.isInitialized = true;
    assert.deepStrictEqual(vazWrap.getExtraSupportedSensorIds(), mp70.getExtraSupportedSensorIds());
    assert.deepStrictEqual(vazWrap.getExtraSupportedFlagKeys(), ['ac', 'o2Ready']);
    assert.deepStrictEqual(
      vazWrap.customPids.map((p) => p.id),
      []
    );
  });

  test('Список ЭБУ ВАЗ соответствует OpenDiag 2.17.27 (30 отдельных блоков), алиасы и профильный АЦП', async () => {
    const vazIds = BUILTIN_PROFILES.filter((p) => p.category === 'vaz').map((p) => p.id);
    assert.deepStrictEqual(vazIds, [
      'vaz_auto',
      'vaz_m74_can',
      'vaz_m74',
      'vaz_m74_can_map',
      'vaz_m86',
      'vaz_m74_9',
      'vaz_m74_8',
      'vaz_m74m',
      'vaz_m74m_map',
      'vaz_j72',
      'vaz_b797_e3',
      'vaz_b797_e2',
      'vaz_m73',
      'vaz_me1797',
      'vaz_me1797_can',
      'vaz_ems3132',
      'vaz_ems3120',
      'vaz_ems3125',
      'vaz_j5_e2',
      'vaz_j5_r83',
      'vaz_m75',
      'vaz_m75_can',
      'vaz_m86_cng',
      'vaz_m74k',
      'vaz_vs51_e2',
      'vaz_vs51_r83',
      'vaz_m154_e2',
      'vaz_m154_r83',
      'vaz_mp70_e2',
      'vaz_mp70_e3'
    ]);

    // Алиасы обратной совместимости для старых сохранённых ID
    const mgr = new VehicleProfileManager({ storage: null });
    assert.strictEqual(mgr.getProfileById('vaz_j5')?.id, 'vaz_j5_e2');
    assert.strictEqual(mgr.getProfileById('vaz_mp70')?.id, 'vaz_mp70_e2');
    assert.strictEqual(mgr.getProfileById('vaz_b797')?.id, 'vaz_b797_e3');
    assert.strictEqual(mgr.getProfileById('vaz_ems31xx')?.id, 'vaz_ems3120');

    // R83: отдельный профиль АЦП vaz_r83 (потенциометр СО 2.5В = Норма, без ложного danger по ДК1)
    const elm = makeFakeElm(() => 'OK');
    const r83Profile = mgr.getProfileById('vaz_j5_r83');
    assert.ok(r83Profile);
    const r83Legacy = new VazLegacyKlineProtocol(elm, {
      id: r83Profile.id,
      ecuFamily: 'vaz_j5',
      variant: 'r83'
    });
    assert.strictEqual(r83Legacy.getAdcProfile(), 'vaz_r83');
    const r83Eval = evaluateAdcHealth({
      adc: { maf: 1.01, tps: 0.5, volt: 12.6, temp: 2.5, o2: 2.5 },
      adcProfile: 'vaz_r83'
    });
    assert.ok(r83Eval);
    assert.strictEqual(r83Eval.channels.o2.status, 'ok');
    assert.strictEqual(r83Eval.channels.o2.badgeText, 'Норма (СО R83)');

    // M74M CAN (freq MAF) vs M74M CAN MAP / M74.8 / M74.9 (MAP volts) & M75CAN (freq MAF + p[26] switches)
    for (const mapFam of ['vaz_m74m_map', 'vaz_m74_8', 'vaz_m74_9'] as const) {
      const p = new VazCanUdsProtocol(elm, { id: mapFam, ecuFamily: mapFam });
      assert.strictEqual(p.isMapVariant, true, `${mapFam} должен использовать ДАД (MAP)`);
      assert.strictEqual(p.getAdcProfile(), 'vaz_can_map');
    }
    const m74mFreq = new VazCanUdsProtocol(elm, { id: 'vaz_m74m', ecuFamily: 'vaz_m74m' });
    assert.strictEqual(m74mFreq.isMapVariant, false);
    assert.strictEqual(m74mFreq.getAdcProfile(), 'vaz_can_freq_maf');

    const m75Can = new VazCanUdsProtocol(elm, { id: 'vaz_m75_can', ecuFamily: 'vaz_m75_can' });
    assert.strictEqual(m75Can.getAdcProfile(), 'vaz_can_freq_maf');

    // Проверка parseFrame220003: сырое 800 на M74M MAP -> Вольты (~3.91В), на M74M CAN / M75 CAN -> мкс (80.0 мкс)
    const raw220003 = new Uint8Array(28);
    raw220003[0] = 0x62;
    raw220003[1] = 0x00;
    raw220003[2] = 0x03;
    raw220003[3] = 140; // volt
    raw220003[6] = 0x03;
    raw220003[7] = 0x20; // 800
    raw220003[27] = 0x05; // p[26]: brake1 + clutch
    const parsedMap = parseFrame220003(raw220003, null, { familyId: 'vaz_m74m_map' });
    const parsedFreq = parseFrame220003(raw220003, null, { familyId: 'vaz_m75_can' });
    assert.ok(parsedMap && parsedFreq);
    assert.ok(parsedMap.adc.maf !== null && Math.abs(parsedMap.adc.maf - 3.91) < 0.02);
    assert.strictEqual(parsedFreq.adc.maf, 80);
    assert.strictEqual(parsedFreq.customSensors?.adcBrakeSwitch1, 1);
    assert.strictEqual(parsedFreq.customSensors?.adcClutchSwitch, 1);

    // M75 K-Line vs M75 CAN & EMS3132 K-Line vs EMS3120/3125 CAN pre-init profile groups
    const m75KlineProf = mgr.getProfileById('vaz_m75');
    const m75CanProf = mgr.getProfileById('vaz_m75_can');
    const ems3132Prof = mgr.getProfileById('vaz_ems3132');
    const ems3125Prof = mgr.getProfileById('vaz_ems3125');
    assert.ok(m75KlineProf && m75CanProf && ems3132Prof && ems3125Prof);
    assert.strictEqual(resolveProfileGroup(m75KlineProf), 'vaz_kline');
    assert.strictEqual(resolveProfileGroup(m75CanProf), 'obd2');
    assert.strictEqual(resolveProfileGroup(ems3132Prof), 'vaz_kline');
    assert.strictEqual(resolveProfileGroup(ems3125Prof), 'obd2');

    // M75 K-Line не должен опрашивать CAN при явном выборе профиля vaz_m75
    const sentM75Kline: string[] = [];
    const elmM75Kline = makeFakeElm((cmd) => {
      sentM75Kline.push(cmd);
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A9A') return '5A 9A 49 35 37 34 44 44 30 32'; // I574DD02
      return 'OK';
    });
    const m75KlineProto = new VazExtendedProtocol(elmM75Kline, m75KlineProf);
    m75KlineProto.delay = async () => {};
    await m75KlineProto.initEcu();
    assert.strictEqual(m75KlineProto.detectedBus, 'KLINE');
    assert.ok(!sentM75Kline.some((c) => /AT\s*SP\s*6/i.test(c)));
  });
});
