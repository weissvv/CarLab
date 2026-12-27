/**
 * Unit-тесты Этапа 5 CarLab:
 *  - Ранние ВАЗ KWP2000: Январь-5.1 / VS5.1 / Bosch M1.5.4 (R83 и E2), Январь 7.2, Bosch MP7.0 (RADR=0x11, TP=3E)
 *  - ГАЗ / УАЗ / ЗАЗ Микас KWP2000: Микас 7.6, Микас 10.3 / 11.3 / 11.4+, Микас 11 / VS8 E2, 11CR / 11MT / 11ET E3
 *  - Обработка SecurityAccessDenied (7F xx 33), ИМ/регуляторы и профили UI.
 */

import assert from 'node:assert';
import { describe, test } from 'vitest';
import { computeKwpChecksum } from '../src/core/protocols/kwp-frame.ts';
import {
  detectKwpSecurityAccessDenied,
  MIKAS12_BIFUEL_CUSTOM_PIDS,
  MikasFrameParsers,
  MikasKwpProtocol,
  MikasSecurityAccessError
} from '../src/core/protocols/mikas-kwp.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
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

function writeS16LE(buf: Uint8Array, offset: number, val: number): void {
  writeU16LE(buf, offset, val < 0 ? val + 65536 : val);
}

function writeU16BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >> 8) & 0xff;
  buf[offset + 1] = val & 0xff;
}

function writeS16BE(buf: Uint8Array, offset: number, val: number): void {
  writeU16BE(buf, offset, val < 0 ? val + 65536 : val);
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

    // Синтетический кадр 61 01 Bosch MP7.0 E3 (67 байт, KWP2000)
    const mp70 = new Uint8Array(68);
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
    mp70[25] = 36; // maf = 36*0.25 = 9.0 kg/h
    mp70[26] = 34; // airTargetIdle = 8.5
    mp70[27] = 102; // o2Volt = 102*0.00443 ≈ 0.452V
    mp70[31] = 64; // purgeRate = 25.0%
    mp70[32] = 0x62; // idle (0x02) + o2Ready (0x20) + lambda (0x40)
    mp70[33] = 0x03; // fuelPump (0x01) + fan1 (0x02)
    mp70[35] = 110; // o2Volt2 = 0.487V
    mp70[41] = 0;
    mp70[42] = 92; // E3 MAF = 9.2 kg/h
    mp70[45] = 104; // intakeTemp = 104*0.75 - 48 = 30.0°C
    mp70[46] = 96; // tempAtStart = 24.0°C
    mp70[49] = 128; // lambdaCorr = 1.000
    mp70[66] = 64; // altitudeFactor = 1.000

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
    assert.strictEqual(parsedMp.maf, 9.2);
    assert.strictEqual(parsedMp.o2Volt, 0.452);
    assert.strictEqual(parsedMp.o2Volt2, 0.487);
    assert.strictEqual(parsedMp.intakeTemp, 30);
    assert.strictEqual(parsedMp.lambdaCorr, 1);
    assert.strictEqual(parsedMp.flags.idle, true);
    assert.strictEqual(parsedMp.flags.lambda, true);
    assert.strictEqual(parsedMp.flags.fuelPump, true);

    // Парсер 61 03 для MP7.0
    const mpAdc = new Uint8Array([0x61, 0x03, 51, 40, 24, 148, 25, 28]);
    const parsedMpAdc = VazLegacyParsers.parseMp70Frame2103(toHex(mpAdc));
    assert.ok(parsedMpAdc);
    assert.strictEqual(parsedMpAdc.adc.maf, 0.996);
    assert.strictEqual(parsedMpAdc.adc.volt, 13.96);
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
      if (up === '2340000001') return '6333'; // MAF 51*5/256 = 0.996V
      if (up === '2340000201') return '6328'; // Temp 40*5/256 = 0.781V
      if (up === '2340000301') return '6318'; // TPS 24*5/256 = 0.469V
      if (up === '2340000401') return '6394'; // Volt 148*0.0943 = 13.96V
      if (up === '2340000501') return '6319'; // O2 25*5/256 = 0.488V
      if (up === '2340000601') return '631C'; // O2_2
      if (up === '2340000701') return '6300';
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
});

describe('Этап 5: ГАЗ / УАЗ / ЗАЗ Микас KWP2000 (7.6, 10.3/11.3/11.4+, 11 E2/CR/MT/ET)', () => {
  test('Микас 7.6 и Микас 10.3/11.3/11.4+: парсинг 61 01 (BE), АЦП 61 E2, ИМ и 2-байтные регуляторы', async () => {
    // Синтетический кадр 61 01 Микас 10.3 (Big-Endian, KWP2000)
    const m103 = new Uint8Array(44);
    m103[0] = 0x61;
    m103[1] = 0x01;
    m103[14] = 0x12; // idle (0x02) + lambda (0x10)
    m103[15] = 0x03; // fuelPump (0x01) + fan1 (0x02)
    m103[16] = 0x01; // o2Ready
    writeU16BE(m103, 18, 820); // rpm = 820
    writeU16BE(m103, 20, 5); // throttle = 0.5%
    writeS16BE(m103, 22, 105); // spark = 10.5°
    writeU16BE(m103, 24, 595); // injTime = 5.95 ms
    writeU16BE(m103, 26, 3000); // map = 300.0 mmHg -> 40.0 kPa
    writeU16BE(m103, 28, 820); // idleTarget = 820
    m103[30] = 128; // temp = 88°C
    m103[31] = 72; // intakeTemp = 32°C
    writeU16BE(m103, 32, 92); // fuelRate = 0.92 l/h
    writeU16BE(m103, 34, 115); // maf = 11.5 kg/h
    m103[36] = 0; // speed = 0
    m103[37] = 141; // voltage = 14.1V
    writeU16BE(m103, 38, 95); // iacSteps = 95
    m103[41] = 92; // o2Volt = 92*1.25/256 ≈ 0.449V

    const d103 = MikasFrameParsers.parseMikas103Frame2101(toHex(m103), { variant: 'mikas103' });
    assert.ok(d103);
    assert.strictEqual(d103.rpm, 820);
    assert.strictEqual(d103.throttle, 0.5);
    assert.strictEqual(d103.spark, 10.5);
    assert.strictEqual(d103.injTime, 5.95);
    assert.strictEqual(d103.mapKpa, 40);
    assert.strictEqual(d103.idleTarget, 820);
    assert.strictEqual(d103.temp, 88);
    assert.strictEqual(d103.intakeTemp, 32);
    assert.strictEqual(d103.fuelRate, 0.92);
    assert.strictEqual(d103.maf, 11.5);
    assert.strictEqual(d103.voltage, 14.1);
    assert.strictEqual(d103.iacSteps, 95);
    assert.strictEqual(d103.o2Volt, 0.449);
    assert.strictEqual(d103.flags.idle, true);
    assert.strictEqual(d103.flags.fuelPump, true);
    assert.strictEqual(d103.flags.o2Ready, true);

    // АЦП 61 E2 для Микас 10.3 (Big-Endian)
    const m103Adc = new Uint8Array(16);
    m103Adc[0] = 0x61;
    m103Adc[1] = 0xe2;
    writeU16BE(m103Adc, 2, 160); // temp ≈ 0.781V
    writeU16BE(m103Adc, 4, 620); // volt = 620*5.75/256 = 13.93V
    writeU16BE(m103Adc, 6, 96); // tps ≈ 0.469V
    writeU16BE(m103Adc, 8, 204); // maf/map ≈ 0.996V
    writeU16BE(m103Adc, 12, 92); // o2 ≈ 0.449V
    writeU16BE(m103Adc, 14, 300); // airTemp ≈ 1.465V

    const parsedAdc = MikasFrameParsers.parseMikas103FrameAdc(toHex(m103Adc));
    assert.ok(parsedAdc);
    assert.strictEqual(parsedAdc.adc.temp, 0.781);
    assert.strictEqual(parsedAdc.adc.volt, 13.93);
    assert.strictEqual(parsedAdc.adc.tps, 0.469);
    assert.strictEqual(parsedAdc.adc.maf, 0.996);
    assert.strictEqual(parsedAdc.adc.o2, 0.449);
    assert.strictEqual(parsedAdc.adc.airTemp, 1.465);

    // Микас 7.6 (ЗАЗ): автоопределение по AEC 02.30 + живой цикл + 2-байтный регулятор ХХ
    const m76 = new Uint8Array(45);
    m76.set(m103.slice(0, 38), 0);
    m76[38] = 62; // iacSteps (1 байт на 7.6)
    writeU16BE(m76, 41, 92); // o2Volt (2 байта BE на 7.6)

    const sent: string[] = [];
    const elmM76 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91') return `5A91${Buffer.from('AEC 02.30.092').toString('hex').toUpperCase()}`;
      if (up === '2101') return toHex(m76);
      if (up === '21E2') return toHex(m103Adc);
      if (up === '1800FF00') return '5801030060'; // P0300
      if (up === '14FF00') return '54FF00';
      if (up === '3E01') return '7E';
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      if (up === '1101') return '5101';
      return 'OK';
    });

    const proto = new MikasKwpProtocol(elmM76, {
      id: 'mikas_auto',
      name: 'Авто Микас',
      ecuFamily: 'auto'
    });
    proto.delay = async () => {};
    await proto.initEcu();
    assert.strictEqual(proto.activeFamily.id, 'zaz_mikas76');
    assert.ok(sent.includes('ATSP5'));
    assert.ok(sent.includes('ATIIA10'));
    assert.ok(sent.includes('ATSH8110F1'));

    const live = await proto.pollCycle();
    assert.ok(live);
    assert.strictEqual(live.rpm, 820);
    assert.strictEqual(live.iacSteps, 62);
    assert.strictEqual(live.o2Volt, 0.449);

    const liveAdc = await proto.pollAdcCycle();
    assert.ok(liveAdc);
    assert.strictEqual(liveAdc.adc.volt, 13.93);

    const dtcs = await proto.readDtcCodes();
    assert.strictEqual(dtcs.length, 1);
    assert.strictEqual(dtcs[0].code, 'P0300');
    assert.strictEqual(await proto.clearDtcCodes(), true);

    // Катушка 1–4 на Микас 7.6/10.3 = ID 11 (30 11 06 FF)
    assert.strictEqual(await proto.runActuatorTest('coil1_test'), true);
    assert.ok(sent.includes('301106FF'));
    assert.ok(sent.includes('30110600'));
    assert.ok(sent.includes('301100'));

    // 2-байтный BE регулятор ХХ: 900 об/мин (rawByte=90 -> 900 = 0x0384)
    assert.strictEqual(await proto.setActuatorSetpoint('42', 90), true);
    assert.ok(sent.includes('3042070384'));
    // Сброс ЭБУ выполняется на заглушенном двигателе (RPM = 0, скорость = 0)
    proto.latestData.rpm = 0;
    proto.latestData.speed = 0;
    assert.strictEqual(await proto.resetWithInit(), 'ok');
  });

  test('Микас 11 / VS8 E2 и Микас 11ET E3: парсинг 61 01 / 61 07 (LE), АЦП 61 03 и 7F xx 33 (SecurityAccess)', async () => {
    // Синтетический кадр 61 01 / 61 07 Микас 11 (Little-Endian, KWP2000)
    const m11 = new Uint8Array(64);
    m11[0] = 0x61;
    m11[1] = 0x01;
    writeU16LE(m11, 2, 1680); // rpm = 840
    writeS16LE(m11, 4, 90 * 128); // temp = 90.0°C
    writeS16LE(m11, 6, 28 * 128); // intakeTemp = 28.0°C
    writeU16LE(m11, 8, 0); // throttle = 0%
    writeU16LE(m11, 10, 4096); // injTime = 4.00 ms
    writeU16LE(m11, 12, 224); // maf = 14.0 kg/h
    writeU16LE(m11, 14, 1920); // cycleAir = 120.0
    writeU16LE(m11, 16, 0); // speed = 0
    writeU16LE(m11, 18, 2760); // voltage = 13.80V
    writeU16LE(m11, 20, 307); // fuelRate = 307/256 ≈ 1.20 l/h
    writeU16LE(m11, 22, 0); // fuelInst100 = 0
    writeU16LE(m11, 24, 8192); // lambdaCorr = 1.000
    writeU16LE(m11, 26, 48 * 128); // iacSteps = 48
    m11[30] = 1; // fuelPump
    m11[31] = 0; // fan1
    m11[32] = 1; // mil
    writeU16LE(m11, 35, 160); // purgeRate = 10.0%
    writeU16LE(m11, 37, 1680); // idleTarget = 840
    writeS16LE(m11, 39, 12 * 16); // spark = 12.0°
    writeU16LE(m11, 41, 0); // loadWord41 === 0 -> idle = true
    writeS16LE(m11, 44, 512); // o2Volt = 0.500V
    writeS16LE(m11, 46, 0); // multAdapt = 1.000
    writeS16LE(m11, 48, 0); // addAdapt = 0.000
    writeU16BE(m11, 60, 0xbeef);
    m11[62] = 2; // dtcCount

    const dM11 = MikasFrameParsers.parseMikas11Frame2101(toHex(m11));
    assert.ok(dM11);
    assert.strictEqual(dM11.rpm, 840);
    assert.strictEqual(dM11.temp, 90);
    assert.strictEqual(dM11.intakeTemp, 28);
    assert.strictEqual(dM11.injTime, 4);
    assert.strictEqual(dM11.maf, 14);
    assert.strictEqual(dM11.cycleAir, 120);
    assert.strictEqual(dM11.voltage, 13.8);
    assert.strictEqual(dM11.fuelRate, 1.2);
    assert.strictEqual(dM11.lambdaCorr, 1);
    assert.strictEqual(dM11.iacSteps, 48);
    assert.strictEqual(dM11.idleTarget, 840);
    assert.strictEqual(dM11.spark, 12);
    assert.strictEqual(dM11.o2Volt, 0.5);
    assert.strictEqual(dM11.multAdapt, 1);
    assert.strictEqual(dM11.ecuChecksum, 0xbeef);
    assert.strictEqual(dM11.dtcCount, 2);
    assert.strictEqual(dM11.flags.idle, true);
    assert.strictEqual(dM11.flags.fuelPump, true);
    assert.strictEqual(dM11.flags.mil, true);

    // АЦП 61 03 Микас 11 (Little-Endian, KWP2000)
    const m11Adc = new Uint8Array(24);
    m11Adc[0] = 0x61;
    m11Adc[1] = 0x03;
    writeU16LE(m11Adc, 2, 3533); // volt = 3533/256 ≈ 13.80V
    writeU16LE(m11Adc, 4, 160); // temp = 160*5/1024 ≈ 0.781V
    writeU16LE(m11Adc, 6, 96); // tps ≈ 0.469V
    writeU16LE(m11Adc, 8, 204); // maf ≈ 0.996V
    writeU16LE(m11Adc, 10, 300); // airTemp ≈ 1.465V
    writeU16LE(m11Adc, 12, 460); // o2 = 460/1024 ≈ 0.449V
    writeU16LE(m11Adc, 14, 40); // knock ≈ 0.195V
    writeU16LE(m11Adc, 16, 25); // o2Resist1 = 100 Ohm
    writeU16LE(m11Adc, 20, 30); // o2Resist2 = 120 Ohm
    writeU16LE(m11Adc, 22, 512); // o2_2 = 0.500V

    const dM11Adc = MikasFrameParsers.parseMikas11Frame2103(toHex(m11Adc));
    assert.ok(dM11Adc);
    assert.strictEqual(dM11Adc.adc.volt, 13.8);
    assert.strictEqual(dM11Adc.adc.temp, 0.781);
    assert.strictEqual(dM11Adc.adc.tps, 0.469);
    assert.strictEqual(dM11Adc.adc.maf, 0.996);
    assert.strictEqual(dM11Adc.adc.airTemp, 1.465);
    assert.strictEqual(dM11Adc.adc.o2, 0.449);
    assert.strictEqual(dM11Adc.knockVolt, 0.195);
    assert.strictEqual(dM11Adc.adc.o2Resist1, 100);
    assert.strictEqual(dM11Adc.adc.o2Resist2, 120);
    assert.strictEqual(dM11Adc.adc.o2_2, 0.5);

    // --- Проверка корректной обработки 7F xx 33 (SecurityAccessDenied) на закрытом Микас 11ET ---
    const secCheck = detectKwpSecurityAccessDenied('7F 21 33');
    assert.ok(secCheck?.denied);
    assert.strictEqual(secCheck?.serviceHex, '21');
    assert.strictEqual(secCheck?.nrcHex, '33');

    const elmLocked = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91') return `5A91${Buffer.from('0799_52').toString('hex').toUpperCase()}`;
      if (up === '2107' || up === '2103') return '7F 21 33';
      if (up === '1800FF00') return '7F 18 33';
      if (up.startsWith('30')) return '7F 30 33';
      return 'OK';
    });

    const protoEt = new MikasKwpProtocol(elmLocked, {
      id: 'mikas_11_et',
      name: 'Микас 11ET',
      ecuFamily: 'mikas_11_et'
    });
    protoEt.delay = async () => {};
    await protoEt.initEcu();
    assert.strictEqual(protoEt.activeFamily.id, 'mikas_11_et');

    await assert.rejects(
      () => protoEt.pollCycle(),
      (err: unknown) => {
        assert.ok(err instanceof MikasSecurityAccessError);
        assert.strictEqual(err.isSecurityAccessDenied, true);
        assert.strictEqual(err.serviceHex, '21');
        assert.match(err.message, /7F 21 33|SecurityAccessDenied/i);
        return true;
      }
    );
    assert.strictEqual(protoEt.securityAccessDenied, true);

    await assert.rejects(
      () => protoEt.readDtcCodes(),
      (err: unknown) => err instanceof MikasSecurityAccessError && err.serviceHex === '18'
    );
    await assert.rejects(
      () => protoEt.runActuatorTest('pump_on'),
      (err: unknown) => err instanceof MikasSecurityAccessError && err.serviceHex === '30'
    );
  });

  test('Профили, маршрутизация протоколов, группы датчиков и каталоги ИМ', async () => {
    const mgr = new VehicleProfileManager({ storage: null });
    const ids = BUILTIN_PROFILES.map((p) => p.id);

    for (const reqId of [
      'vaz_j5',
      'vaz_mp70',
      'mikas_auto',
      'zaz_mikas76',
      'mikas_10_3',
      'mikas_11_e2',
      'mikas_11_cr',
      'mikas_11_mt',
      'mikas_11_et'
    ]) {
      assert.ok(ids.includes(reqId), `Профиль ${reqId} должен присутствовать в BUILTIN_PROFILES`);
    }

    const elm = makeFakeElm(() => 'OK');
    const mikasProf = mgr.getProfileById('mikas_10_3');
    assert.ok(mikasProf);
    assert.strictEqual(getProfileCategory(mikasProf), 'gaz');
    assert.strictEqual(resolveProfileGroup(mikasProf), 'vaz_kline');
    const mikasInst = await mgr.createProtocolInstance(elm, mikasProf);
    assert.ok(mikasInst instanceof MikasKwpProtocol);

    const mp70Prof = mgr.getProfileById('vaz_mp70');
    assert.ok(mp70Prof);
    assert.strictEqual(getProfileCategory(mp70Prof), 'vaz');
    assert.strictEqual(resolveProfileGroup(mp70Prof), 'vaz_kline');
    const mp70Inst = await mgr.createProtocolInstance(elm, mp70Prof);
    assert.ok(mp70Inst instanceof VazExtendedProtocol);

    // Проверяем каталоги ИМ/регуляторов
    const j5Cat = getActuatorCatalogForFamily('vaz_j5');
    assert.strictEqual(j5Cat.regulators.length, 2);
    assert.ok(j5Cat.regulators.some((r) => r.key === 'idleRpm' && r.idHex === '42'));
    assert.ok(j5Cat.regulators.some((r) => r.key === 'rxx' && r.idHex === '41'));
    assert.strictEqual(j5Cat.coils.length, 2);

    const mpCat = getActuatorCatalogForFamily('vaz_mp70');
    assert.strictEqual(mpCat.regulators.length, 2);
    assert.ok(mpCat.relays.some((r) => r.id === 'fan2_on'));

    const m11EtCat = getActuatorCatalogForFamily('mikas_11_et');
    assert.ok(m11EtCat.regulators.some((r) => r.key === 'throttleOpen'));
    assert.strictEqual(m11EtCat.coils.length, 4);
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

  test('Микас 12 (УМЗ-421647 / EvoTech A274 / битопливный CNG/LPG): автоопределение, 61 07 / 61 09 / 61 03 / 61 04 / 61 05, ИМ и safety', async () => {
    // Кадр 61 07 Микас 12 (Little-Endian, 89 байт)
    const m12 = new Uint8Array(89);
    m12[0] = 0x61;
    m12[1] = 0x07;
    writeU16LE(m12, 2, 1640); // rpm = 820
    writeS16LE(m12, 4, 88 * 128); // temp = 88.0°C
    writeS16LE(m12, 6, 30 * 128); // intakeTemp = 30.0°C
    writeU16LE(m12, 8, Math.round(3.5 * 128)); // throttle = 3.5%
    writeU16LE(m12, 10, 4608); // injTime = 4.50 ms
    writeU16LE(m12, 12, 240); // maf = 15.0 kg/h
    writeU16LE(m12, 14, 2000); // cycleAir = 125.0
    writeU16LE(m12, 16, 0); // speed = 0 km/h
    writeU16LE(m12, 18, 2820); // voltage = 14.10V
    writeU16LE(m12, 20, 320); // fuelRate = 1.25 l/h
    writeU16LE(m12, 22, 0); // fuelInst100 = 0
    writeU16LE(m12, 24, 8192); // lambdaCorr = 1.000
    writeU16LE(m12, 26, 32 * 128); // iacSteps = 32
    m12[30] = 1; // fuelPump
    m12[31] = 1; // fan1
    m12[32] = 0; // mil
    m12[33] = 1; // acAllowed
    m12[34] = 1; // purgeActive
    writeU16LE(m12, 35, 240); // purgeRate = 15.0
    writeU16LE(m12, 37, 1640); // idleTarget = 820
    writeS16LE(m12, 39, 11 * 16); // spark = 11.0°
    writeU16LE(m12, 41, 0); // loadWord = 0
    m12[43] = 0; // fullLoad
    writeS16LE(m12, 44, 480); // o2Volt = 0.469V
    writeS16LE(m12, 46, 82); // multAdapt ≈ 1.010
    writeS16LE(m12, 48, -41); // addAdapt ≈ -0.005
    m12[52] = 2; // mode = 2 (idle)
    writeU16BE(m12, 60, 0x1234);
    m12[64] = 1; // dtcCount = 1
    m12[65] = 0x19; // lambda(1) + o2Ready(8) + o2_2_ready(16)
    writeS16LE(m12, 67, 512); // o2Volt2 = 0.500V
    writeU16LE(m12, 79, Math.round(38.5 * 64)); // mapKpa = 38.5 kPa
    writeU16LE(m12, 81, Math.round(100.5 * 64)); // baroKpa = 100.5 kPa
    m12[88] = 0x01; // fan2

    // Битопливный кадр 61 09 (CNG/LPG)
    const m12Gas = new Uint8Array(36);
    m12Gas[0] = 0x61;
    m12Gas[1] = 0x09;
    writeS16LE(m12Gas, 16, 42 * 128); // gasTemp = 42.0°C
    writeU16LE(m12Gas, 18, 600); // gasPressure = 600 / 4 = 150.0 kPa
    m12Gas[20] = 1; // fuelMode = 1 (газ)
    m12Gas[21] = 0x04; // fuelRequest = газ
    m12Gas[22] = 140; // gasLevel = 70.0%
    writeU16LE(m12Gas, 24, 384); // gasRate = 1.50
    writeU16LE(m12Gas, 30, 704); // gasInj = 5.50 ms
    m12Gas[32] = 1; // gasValve1
    m12Gas[33] = 1; // gasValve2
    m12Gas[34] = 0; // gasValve3

    // АЦП 61 03 Микас 12 (36 байт, LE)
    const m12Adc = new Uint8Array(36);
    m12Adc[0] = 0x61;
    m12Adc[1] = 0x03;
    writeU16LE(m12Adc, 2, 3610); // volt = 14.10V
    writeU16LE(m12Adc, 4, 160); // temp ≈ 0.781V
    writeU16LE(m12Adc, 6, 128); // tps ≈ 0.625V
    writeU16LE(m12Adc, 8, 256); // maf/map ≈ 1.250V
    writeU16LE(m12Adc, 10, 320); // airTemp ≈ 1.563V
    writeU16LE(m12Adc, 12, 92); // o2 ≈ 0.449V
    writeU16LE(m12Adc, 14, 30); // o2Resist1 = 120 Ohm
    writeU16LE(m12Adc, 16, 102); // o2_2 ≈ 0.498V
    writeU16LE(m12Adc, 18, 35); // o2Resist2 = 140 Ohm
    writeU16LE(m12Adc, 20, 48); // knock ≈ 0.234V
    writeU16LE(m12Adc, 22, 896); // tps2 ≈ 4.375V
    writeU16LE(m12Adc, 24, 154); // pedal1 ≈ 0.752V
    writeU16LE(m12Adc, 26, 77); // pedal2 ≈ 0.376V

    // Пропуски 61 04 Микас 12 (54 байта, LE)
    const m12Mis = new Uint8Array(54);
    m12Mis[0] = 0x61;
    m12Mis[1] = 0x04;
    writeU16LE(m12Mis, 30, 12); // total
    writeU16LE(m12Mis, 46, 3); // cyl1
    writeU16LE(m12Mis, 48, 0); // cyl2
    writeU16LE(m12Mis, 50, 7); // cyl3
    writeU16LE(m12Mis, 52, 2); // cyl4

    const recHex = buildM73Frame2105({
      vin: 'X96A21R22H2681234',
      engineCode: 'A27400',
      firmwareId: 'UE1008',
      prodDate: '2017-06',
      totalMileageKm: 98450.5,
      totalFuelLiters: 11200.25,
      totalEngineTimeMin: 4200,
      engineStartsCount: 2800,
      recorderActive: true
    });

    const sent: string[] = [];
    const elmM12 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91')
        return `5A91${Buffer.from('9867.3763001-01').toString('hex').toUpperCase()}`;
      if (up === '1A9A') return `5A9A${Buffer.from('UE1008_14').toString('hex').toUpperCase()}`;
      if (up === '2107') return toHex(m12);
      if (up === '2109') return toHex(m12Gas);
      if (up === '2103') return toHex(m12Adc);
      if (up === '2104') return toHex(m12Mis);
      if (up === '2105') return recHex;
      if (up === '1800FF00') return '5801013460'; // P0134
      if (up === '14FF00') return '54FF00';
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      if (up === '1101') return '5101';
      return 'OK';
    });

    const proto = new MikasKwpProtocol(elmM12, {
      id: 'mikas_auto',
      name: 'Авто Микас',
      ecuFamily: 'auto'
    });
    proto.delay = async () => {};
    await proto.initEcu();
    assert.strictEqual(proto.activeFamily.id, 'mikas_12');
    assert.strictEqual(proto.detectedHardware, '9867.3763001-01');
    assert.strictEqual(proto.detectedFirmware, 'UE1008_14');
    assert.strictEqual(proto.capabilities.recorder2105, true);

    const live = await proto.pollCycle();
    assert.ok(live);
    assert.strictEqual(live.rpm, 820);
    assert.strictEqual(live.temp, 88);
    assert.strictEqual(live.intakeTemp, 30);
    assert.strictEqual(live.throttle, 3.5);
    assert.strictEqual(live.injTime, 4.5);
    assert.strictEqual(live.maf, 15);
    assert.strictEqual(live.voltage, 14.1);
    assert.strictEqual(live.spark, 11);
    assert.strictEqual(live.o2Volt, 0.469);
    assert.strictEqual(live.o2Volt2, 0.5);
    assert.strictEqual(live.mapKpa, 38.5);
    assert.strictEqual(live.baroKpa, 100.5);
    assert.strictEqual(live.dtcCount, 1);
    assert.strictEqual(live.flags.idle, true);
    assert.strictEqual(live.flags.fuelPump, true);
    assert.strictEqual(live.flags.fan1, true);
    assert.strictEqual(live.flags.fan2, true);
    assert.strictEqual(live.flags.lambda, true);
    assert.strictEqual(live.flags.o2Ready, true);

    const gas = await proto.pollBifuelCycle();
    assert.ok(gas);
    assert.strictEqual(gas.customSensors.mikas12_gas_temp, 42);
    assert.strictEqual(gas.customSensors.mikas12_gas_pressure_kpa, 150);
    assert.strictEqual(gas.fuelPressureKpa, 150);
    assert.strictEqual(gas.customSensors.mikas12_fuel_mode, 1);
    assert.strictEqual(gas.customSensors.mikas12_gas_inj_ms, 5.5);
    assert.strictEqual(gas.customSensors.mikas12_gas_valve_1, 1);

    const adc = await proto.pollAdcCycle();
    assert.ok(adc);
    assert.strictEqual(adc.adc.volt, 14.1);
    assert.strictEqual(adc.adc.o2Resist1, 120);
    assert.strictEqual(adc.adc.o2Resist2, 140);
    assert.strictEqual(adc.customSensors.adcTps2, 4.375);
    assert.strictEqual(adc.customSensors.adcPedal1, 0.752);
    assert.strictEqual(adc.customSensors.adcPedal2, 0.376);
    assert.strictEqual(adc.customSensors.adc_tps2, undefined);
    assert.strictEqual(adc.customSensors.adc_pedal1, undefined);
    assert.strictEqual(adc.customSensors.adc_pedal2, undefined);

    const mis = await proto.pollMisfiresCycle();
    assert.ok(mis);
    assert.strictEqual(mis.misfires.cyl1, 3);
    assert.strictEqual(mis.misfires.cyl3, 7);
    assert.strictEqual(mis.misfires.cyl4, 2);
    assert.strictEqual(mis.misfires.total, 12);

    const info = await proto.readEcuInfo();
    assert.strictEqual(info.vin, 'X96A21R22H2681234');
    assert.strictEqual(info.recorder?.totalMileageKm, 98450.5);

    const dtcs = await proto.readDtcCodes();
    assert.strictEqual(dtcs.length, 1);
    assert.strictEqual(dtcs[0].code, 'P0134');
    assert.strictEqual(await proto.clearDtcCodes(), true);

    // --- Safety-проверки CarLab на работающем двигателе (rpm = 820, speed = 0) ---
    assert.strictEqual(await proto.runActuatorTest('fan1_on'), true);
    assert.strictEqual(await proto.runActuatorTest('fan2_on'), true);
    assert.strictEqual(await proto.runActuatorTest('mil_test'), true);
    assert.ok(sent.includes('300D06FF')); // Вентилятор 2 (Микас 12 IOControl)

    // Опасные ИМ и E-Gas дроссель и сброс заблокированы при rpm > 0
    await assert.rejects(() => proto.runActuatorTest('pump_on'), /двигатель работает/i);
    await assert.rejects(() => proto.runActuatorTest('starter_on'), /двигатель работает/i);
    await assert.rejects(() => proto.runActuatorTest('inj1_test'), /двигатель работает/i);
    await assert.rejects(() => proto.setActuatorSetpoint('55', 15), /двигатель работает/i);
    await assert.rejects(() => proto.resetWithInit(), /заглушенном двигателе/i);

    // Баланс цилиндров на ХХ разрешён при allowIdleCylinderBalance + idle === true + 500..1500 rpm
    assert.strictEqual(
      await proto.runActuatorTest('inj1_test', { allowIdleCylinderBalance: true, durationMs: 10 }),
      true
    );

    // При скорости > 0 заблокировано всё, включая вентилятор и регуляторы
    proto.latestData.speed = 12;
    await assert.rejects(() => proto.runActuatorTest('fan1_on'), /в движении/i);
    await assert.rejects(() => proto.setActuatorSetpoint('42', 90), /в движении/i);

    // При 0 км/ч и 0 об/мин все опасные ИМ, E-Gas, ГБО и сброс 11 01 разрешены
    proto.latestData.speed = 0;
    proto.latestData.rpm = 0;
    assert.strictEqual(await proto.runActuatorTest('starter_on'), true);
    assert.ok(sent.includes('300E06FF'));
    assert.strictEqual(await proto.runActuatorTest('intake_valve_on'), true);
    assert.ok(sent.includes('301006FF'));
    assert.strictEqual(await proto.runActuatorTest('gas_inj1_test'), true);
    assert.ok(sent.includes('307106FF'));
    assert.strictEqual(await proto.setActuatorSetpoint('55', 20), true);
    assert.ok(sent.includes('30C10714')); // 20 = 0x14 -> E-Gas C1
    assert.strictEqual(await proto.setActuatorSetpoint('42', 90), true);
    assert.ok(sent.includes('3042075A')); // 90 = 0x5A (900 об/мин)
    assert.strictEqual(await proto.resetWithInit(), 'ok');
  });

  test('Микас 12.3 (УМЗ-42164) и Микас 12.48 (ЗМЗ-405/409): парсинг 61 E1 / 61 F0 / 61 07 (-2 байта), ИМ (01) и 7F xx 33', async () => {
    // 1) Микас 12.3: кадр 61 E1 (Big-Endian, 109 байт)
    const m123 = new Uint8Array(109);
    m123[0] = 0x61;
    m123[1] = 0xe1;
    writeU16BE(m123, 2, 840); // rpm = 840
    writeU16BE(m123, 4, 42); // throttle = 4.2%
    writeS16BE(m123, 6, 125); // spark = 12.5°
    writeU16BE(m123, 10, 850); // idleTarget = 850
    writeU16BE(m123, 14, 3000); // map = 300.0 mmHg -> 40.0 kPa
    writeU16BE(m123, 16, 102); // o2Volt = 102*5/1024 ≈ 0.498V
    writeU16BE(m123, 18, 43500); // injTime = 4.35 ms
    m123[20] = 127; // temp = 87°C
    m123[21] = 68; // intakeTemp = 28°C
    m123[24] = 0x1a; // idle(0x02) + o2Ready(0x08) + lambda(0x10)
    m123[25] = 0x0c; // fuelPump(0x04) + fan1(0x08)
    writeU16BE(m123, 58, 72); // iacSteps = 72
    m123[64] = 0x40; // mil(0x40)
    m123[66] = 139; // voltage = 13.9V
    writeU16BE(m123, 72, 118); // fuelRate = 1.18 l/h
    writeU16BE(m123, 92, 145); // maf = 14.5 kg/h
    m123[98] = 0; // speed = 0
    writeU16BE(m123, 99, 92); // o2Volt2 ≈ 0.449V
    writeU16BE(m123, 105, 102); // lambdaCorr = 1.02
    m123[108] = 1; // dtcCount = 1

    // Динамический АЦП 61 F0 Микас 12.3 (Big-Endian)
    const m123Adc = new Uint8Array(16);
    m123Adc[0] = 0x61;
    m123Adc[1] = 0xf0;
    writeU16BE(m123Adc, 2, 160); // temp ≈ 0.781V
    writeU16BE(m123Adc, 4, 100); // tps ≈ 0.488V
    writeU16BE(m123Adc, 6, 205); // maf/map ≈ 1.001V
    writeU16BE(m123Adc, 8, 300); // airTemp ≈ 1.465V
    writeU16BE(m123Adc, 10, 92); // o2 ≈ 0.449V
    writeU16BE(m123Adc, 12, 102); // o2_2 ≈ 0.498V
    writeU16BE(m123Adc, 14, 712); // volt = 712*20/1024 ≈ 13.91V

    const sent123: string[] = [];
    const elm123 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent123.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91')
        return `5A91${Buffer.from('42164.3763001-01').toString('hex').toUpperCase()}`;
      if (up === '1A9A')
        return `5A9A${Buffer.from('M124152GA294060').toString('hex').toUpperCase()}`;
      if (up === '21E1') return toHex(m123);
      if (up.startsWith('2CF080')) return '6CF0';
      if (up === '21F0') return toHex(m123Adc);
      if (up.startsWith('30')) return `70${up.slice(2, 6)}`;
      if (up === '1101') return '5101';
      return 'OK';
    });

    const proto123 = new MikasKwpProtocol(elm123, {
      id: 'mikas_auto',
      name: 'Авто Микас',
      ecuFamily: 'auto'
    });
    proto123.delay = async () => {};
    await proto123.initEcu();
    assert.strictEqual(proto123.activeFamily.id, 'mikas_12_3');

    const d123 = await proto123.pollCycle();
    assert.ok(d123);
    assert.strictEqual(d123.rpm, 840);
    assert.strictEqual(d123.throttle, 4.2);
    assert.strictEqual(d123.spark, 12.5);
    assert.strictEqual(d123.mapKpa, 40);
    assert.strictEqual(d123.injTime, 4.35);
    assert.strictEqual(d123.temp, 87);
    assert.strictEqual(d123.voltage, 13.9);
    assert.strictEqual(d123.o2Volt, 0.498);
    assert.strictEqual(d123.o2Volt2, 0.449);
    assert.strictEqual(d123.flags.idle, true);
    assert.strictEqual(d123.flags.fuelPump, true);
    assert.strictEqual(d123.flags.fan1, true);
    assert.strictEqual(d123.flags.mil, true);

    const adc123 = await proto123.pollAdcCycle();
    assert.ok(adc123);
    assert.strictEqual(adc123.adc.temp, 0.781);
    assert.strictEqual(adc123.adc.volt, 13.91);

    // ИМ Микас 12.3: байт включения 01 + 2-байтные BE регуляторы
    proto123.latestData.rpm = 0;
    assert.strictEqual(await proto123.runActuatorTest('coil1_test'), true);
    assert.ok(sent123.includes('30110601'));
    assert.ok(sent123.includes('30110600'));
    assert.strictEqual(await proto123.runActuatorTest('starter_on'), true);
    assert.ok(sent123.includes('301B0601'));
    assert.strictEqual(await proto123.setActuatorSetpoint('42', 90), true);
    assert.ok(sent123.includes('3042070384')); // 900 rpm BE
    assert.strictEqual(await proto123.setActuatorSetpoint('43', 20), true);
    assert.ok(sent123.includes('30510700C8')); // 20% * 10 = 200 = 0x00C8

    // 2) Микас 12.48: сдвиг -2 байта после байта 32 + АЦП + 7F xx 33
    const m1248 = new Uint8Array(68);
    m1248[0] = 0x61;
    m1248[1] = 0x07;
    writeU16LE(m1248, 2, 1600); // rpm = 800
    writeS16LE(m1248, 4, 85 * 128); // temp = 85°C
    m1248[30] = 1; // fuelPump
    m1248[31] = 0; // fan1
    m1248[32] = 1; // mil
    writeU16LE(m1248, 33, 160); // purgeRate = 10.0 (-2 shift)
    writeU16LE(m1248, 35, 1600); // idleTarget = 800 (-2 shift)
    writeS16LE(m1248, 37, 13 * 16); // spark = 13.0° (-2 shift)
    writeS16LE(m1248, 42, 460); // o2Volt ≈ 0.449V (-2 shift)
    m1248[50] = 2; // mode = idle (-2 shift)
    m1248[62] = 3; // dtcCount = 3 (-2 shift)
    writeS16LE(m1248, 64, 512); // o2Volt2 = 0.500V (-2 shift)

    const parsed1248 = MikasFrameParsers.parseMikas12Frame2107(toHex(m1248), {
      m12Variant: 'mikas12_48'
    });
    assert.ok(parsed1248);
    assert.strictEqual(parsed1248.rpm, 800);
    assert.strictEqual(parsed1248.purgeRate, 10);
    assert.strictEqual(parsed1248.idleTarget, 800);
    assert.strictEqual(parsed1248.spark, 13);
    assert.strictEqual(parsed1248.o2Volt, 0.449);
    assert.strictEqual(parsed1248.o2Volt2, 0.5);
    assert.strictEqual(parsed1248.dtcCount, 3);
    assert.strictEqual(parsed1248.flags.idle, true);

    const m1248Adc = new Uint8Array(22);
    m1248Adc[0] = 0x61;
    m1248Adc[1] = 0x03;
    writeU16LE(m1248Adc, 2, 3533); // volt = 13.80V
    writeU16LE(m1248Adc, 12, 40); // knock
    writeU16LE(m1248Adc, 14, 102); // o2 ≈ 0.498V
    writeU16LE(m1248Adc, 16, 25); // o2Resist1 = 100
    writeU16LE(m1248Adc, 18, 92); // o2_2 ≈ 0.449V
    writeU16LE(m1248Adc, 20, 30); // o2Resist2 = 120
    const parsed1248Adc = MikasFrameParsers.parseMikas12Frame2103(toHex(m1248Adc), {
      m12Variant: 'mikas12_48'
    });
    assert.ok(parsed1248Adc);
    assert.strictEqual(parsed1248Adc.adc.o2, 0.498);
    assert.strictEqual(parsed1248Adc.adc.o2Resist1, 100);
    assert.strictEqual(parsed1248Adc.adc.o2Resist2, 120);

    // 7F xx 33 (SecurityAccessDenied) на Микас 12.48: не отправляет 27 01/02, выбрасывает MikasSecurityAccessError
    const sentLocked: string[] = [];
    const elmLocked12 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sentLocked.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91')
        return `5A91${Buffer.from('9865.3763001-01').toString('hex').toUpperCase()}`;
      if (up === '1A9A') return `5A9A${Buffer.from('M12448').toString('hex').toUpperCase()}`;
      if (up === '2107' || up === '2105') return '7F 21 33';
      if (up === '1101') return '7F 11 33';
      return 'OK';
    });
    const protoLocked = new MikasKwpProtocol(elmLocked12, {
      id: 'mikas_auto',
      name: 'Авто Микас',
      ecuFamily: 'auto'
    });
    protoLocked.delay = async () => {};
    await protoLocked.initEcu();
    assert.strictEqual(protoLocked.activeFamily.id, 'mikas_12_48');
    await assert.rejects(
      () => protoLocked.pollCycle(),
      (err: unknown) => err instanceof MikasSecurityAccessError && err.serviceHex === '21'
    );
    await assert.rejects(
      () => protoLocked.readRecorder2105(),
      (err: unknown) => err instanceof MikasSecurityAccessError && err.serviceHex === '21'
    );
    await assert.rejects(
      () => protoLocked.resetWithInit(),
      (err: unknown) => err instanceof MikasSecurityAccessError && err.serviceHex === '11'
    );
    assert.ok(
      !sentLocked.some((c) => c.startsWith('27')),
      'Запрещено отправлять закрытые 27 01/02'
    );
  });

  test('Микас 12 nonstandard KWP fallback (FF8383... / <DATA ERROR): инициализация, заголовки 81 10 80/84/85 и парсинг с AT H1', async () => {
    const buildHeaderedKwp = (payload: Uint8Array): string => {
      const hdr =
        payload.length <= 63
          ? Uint8Array.from([0x80 | payload.length, 0xf1, 0x10])
          : Uint8Array.from([0x80, 0xf1, 0x10, payload.length]);
      const frame = new Uint8Array(hdr.length + payload.length + 1);
      frame.set(hdr, 0);
      frame.set(payload, hdr.length);
      frame[frame.length - 1] = computeKwpChecksum(frame, 0, frame.length - 1);
      return `FF ${toHex(frame)} <DATA ERROR`;
    };

    const m12Payload = new Uint8Array(85);
    m12Payload[0] = 0x61;
    m12Payload[1] = 0x07;
    writeU16LE(m12Payload, 2, 1760); // rpm = 880
    writeS16LE(m12Payload, 4, 91 * 128); // temp = 91°C
    writeU16LE(m12Payload, 18, 2800); // voltage = 14.0V
    m12Payload[52] = 2; // idle

    const sent: string[] = [];
    const elmCompatKwp = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: ERROR';
      if (up === '84') return 'BUS INIT: OK\rFF 83 83 10 7F 84 11 <DATA ERROR';
      if (up === '1A91') {
        return `FF 80 F1 10 11 5A91${Buffer.from('9867.3763001-01').toString('hex').toUpperCase()} <DATA ERROR`;
      }
      if (up === '2107') return buildHeaderedKwp(m12Payload);
      if (up.startsWith('30')) {
        const ack = Uint8Array.from([0x70, Number.parseInt(up.slice(2, 4), 16), 0x06]);
        return buildHeaderedKwp(ack);
      }
      return 'OK';
    });

    const proto = new MikasKwpProtocol(elmCompatKwp, {
      id: 'mikas_auto',
      name: 'Авто Микас',
      ecuFamily: 'auto'
    });
    proto.delay = async () => {};
    await proto.initEcu();
    assert.strictEqual(proto._nonstandardKwpActive, true);
    assert.strictEqual(proto._headersFallbackActive, true);
    assert.strictEqual(proto.activeFamily.id, 'mikas_12');
    assert.ok(sent.includes('ATSH811083'));
    assert.ok(sent.includes('ATSH811092'));

    const live = await proto.pollCycle();
    assert.ok(live);
    assert.strictEqual(live.rpm, 880);
    assert.strictEqual(live.temp, 91);
    assert.strictEqual(live.voltage, 14);
    assert.ok(sent.includes('ATSH811080'));

    assert.strictEqual(await proto.runActuatorTest('fan1_on'), true);
    assert.ok(sent.includes('ATSH811084'));

    assert.strictEqual(await proto.setActuatorSetpoint('42', 90), true);
    assert.ok(sent.includes('ATSH811085'));
  });

  test('Профили, каталоги ИМ и уточнённый реестр прошивок Микас 12 / 12.3 / 12.48 / ВАЗ', async () => {
    const mgr = new VehicleProfileManager({ storage: null });
    const ids = BUILTIN_PROFILES.map((p) => p.id);
    for (const id of ['mikas_12', 'mikas_12_3', 'mikas_12_48']) {
      assert.ok(ids.includes(id), `Профиль ${id} должен быть в BUILTIN_PROFILES`);
      const prof = mgr.getProfileById(id);
      assert.ok(prof);
      assert.strictEqual(getProfileCategory(prof), 'gaz');
      assert.strictEqual(resolveProfileGroup(prof), 'vaz_kline');
      assert.ok(
        (await mgr.createProtocolInstance(
          makeFakeElm(() => 'OK'),
          prof
        )) instanceof MikasKwpProtocol
      );
    }

    const m12Cat = getActuatorCatalogForFamily('mikas_12');
    assert.ok(m12Cat.regulators.some((r) => r.key === 'throttleOpen'));
    assert.ok(m12Cat.relays.some((r) => r.id === 'fan2_on'));
    assert.ok(m12Cat.relays.some((r) => r.id === 'intake_valve_on'));
    assert.strictEqual(m12Cat.coils.length, 4);

    const m123Cat = getActuatorCatalogForFamily('mikas_12_3');
    assert.ok(m123Cat.regulators.some((r) => r.key === 'rxx'));
    assert.ok(m123Cat.relays.some((r) => r.id === 'starter_on'));
    assert.ok(!m123Cat.relays.some((r) => r.id === 'fan2_on'));

    const m1248Cat = getActuatorCatalogForFamily('mikas_12_48');
    assert.ok(m1248Cat.regulators.some((r) => r.key === 'throttleOpen'));
    assert.ok(m1248Cat.relays.some((r) => r.id === 'fan2_on'));

    // Проверка уточнённых правил реестра прошивок и аппаратных номеров Микас / ВАЗ
    const regCases: Array<{
      sw?: string;
      hw?: string;
      busHint?: 'KLINE' | 'CAN';
      familyId: string;
      nameIncludes?: string;
    }> = [
      { sw: 'UE2214_15', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: 'Микас 12' },
      { sw: 'UE4216_01', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: 'Микас 12' },
      { sw: 'M12448', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: '12.48' },
      { sw: 'M124152GA294060', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: '12.3' },
      { hw: '9866.3763001-01', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: 'Микас 12' },
      { hw: '9867.3763 001', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: 'Микас 12' },
      { hw: '9893.3763001-01', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: 'Микас 12' },
      { hw: '42164-3763001-01', busHint: 'KLINE', familyId: 'mikas_12', nameIncludes: '12.3' },
      { hw: '4216.3763000-82', busHint: 'KLINE', familyId: 'mikas_10_3' },
      { hw: 'TF698K-1411020-01', busHint: 'KLINE', familyId: 'mikas_10_3' },
      { hw: '905.3761000-01', busHint: 'KLINE', familyId: 'mikas_11', nameIncludes: '11 ЕТ' },
      { hw: '3163-3763011-00', busHint: 'KLINE', familyId: 'mikas_11' },
      { sw: 'I455GDB1', busHint: 'CAN', familyId: 'vaz_m74_can', nameIncludes: 'MAP' },
      { hw: '2130-1411020-02', busHint: 'KLINE', familyId: 'vaz_j72' },
      { hw: '2360213763015-00', busHint: 'CAN', familyId: 'uaz_m86' }
    ];
    for (const c of regCases) {
      const res = identifyEcuFirmware({
        softwareId: c.sw,
        hardwareId: c.hw,
        busHint: c.busHint
      });
      assert.ok(res, `Должен распознаться ${c.sw || c.hw}`);
      assert.strictEqual(res.familyId, c.familyId);
      if (c.nameIncludes) {
        assert.ok(
          res.name.includes(c.nameIncludes),
          `Ожидалось "${c.nameIncludes}" в "${res.name}"`
        );
      }
    }
    // Отсутствие ложных срабатываний на произвольной строке
    assert.strictEqual(identifyEcuFirmware({ softwareId: 'UNKNOWN_9999' }), null);
  });

  test('Микас 12: периодический опрос 21 09 (раз в 3) и 21 04 (раз в 4), автоотключение при NRC и протокольные хинты всех семейств', async () => {
    const m12Frame = new Uint8Array(89);
    m12Frame[0] = 0x61;
    m12Frame[1] = 0x07;
    writeU16LE(m12Frame, 2, 1680); // 840 rpm
    writeS16LE(m12Frame, 4, 86 * 128);
    writeU16LE(m12Frame, 18, 2800);
    m12Frame[52] = 2;

    const m12Mis = new Uint8Array(54);
    m12Mis[0] = 0x61;
    m12Mis[1] = 0x04;
    writeU16LE(m12Mis, 30, 5);
    writeU16LE(m12Mis, 46, 2);
    writeU16LE(m12Mis, 48, 0);
    writeU16LE(m12Mis, 50, 3);
    writeU16LE(m12Mis, 52, 0);

    const m12Gas = new Uint8Array(36);
    m12Gas[0] = 0x61;
    m12Gas[1] = 0x09;
    writeU16LE(m12Gas, 2, 512); // adcGasTempV = 2.5V
    writeS16LE(m12Gas, 16, 44 * 128);
    writeU16LE(m12Gas, 18, 720); // 180.0 kPa
    m12Gas[20] = 1; // gas
    m12Gas[21] = 0x04;

    // 1) Живой Микас 12 с поддержкой 21 04 и 21 09: тики 1..2 только 21 07, тик 3 -> 21 09, тик 4 -> 21 04
    const sentOk: string[] = [];
    const elmOk = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sentOk.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '2107') return toHex(m12Frame);
      if (up === '2109') return toHex(m12Gas);
      if (up === '2104') return toHex(m12Mis);
      return 'OK';
    });
    const protoOk = new MikasKwpProtocol(elmOk, {
      id: 'mikas_12',
      name: 'Микас 12',
      ecuFamily: 'mikas_12'
    });
    protoOk.delay = async () => {};
    await protoOk.initEcu();
    sentOk.length = 0;

    await protoOk.pollCycle();
    await protoOk.pollCycle();
    assert.ok(!sentOk.includes('2109'), 'Cycles 1..2 must not poll 21 09');
    assert.ok(!sentOk.includes('2104'), 'Cycles 1..2 must not poll 21 04');

    const d3 = await protoOk.pollCycle();
    assert.ok(sentOk.includes('2109'), '3rd cycle must poll 21 09');
    assert.ok(!sentOk.includes('2104'), '3rd cycle must not poll 21 04');
    assert.strictEqual(protoOk._supports2109, true);
    assert.strictEqual(protoOk.isBifuelProfile, true);
    assert.strictEqual(d3?.fuelPressureKpa, 180);
    assert.strictEqual(d3?.customSensors.mikas12_gas_temp, 44);
    assert.ok(protoOk.getExtraSupportedSensorIds().includes('fuelPressureKpa'));

    const d4 = await protoOk.pollCycle();
    assert.ok(sentOk.includes('2104'), '4th cycle must poll 21 04');
    assert.strictEqual(protoOk._supports2104, true);
    assert.strictEqual(d4?.misfires.cyl1, 2);
    assert.strictEqual(d4?.misfires.cyl3, 3);
    assert.strictEqual(d4?.misfires.total, 5);

    // 2) Автоотключение 21 04 и 21 09 при NRC (7F 21 12 / 7F 21 31)
    const sentNrc: string[] = [];
    const elmNrc = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sentNrc.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '2107') return toHex(m12Frame);
      if (up === '2104') return '7F 21 12';
      if (up === '2109') return '7F 21 31';
      return 'OK';
    });
    const protoNrc = new MikasKwpProtocol(elmNrc, {
      id: 'mikas_12_cng',
      name: 'Микас 12 CNG',
      ecuFamily: 'mikas_12_cng',
      bifuel: true
    });
    protoNrc.delay = async () => {};
    await protoNrc.initEcu();
    assert.strictEqual(protoNrc.customPids.length, MIKAS12_BIFUEL_CUSTOM_PIDS.length);
    assert.ok(protoNrc.getExtraSupportedSensorIds().includes('misfires'));
    assert.ok(protoNrc.getExtraSupportedSensorIds().includes('fuelPressureKpa'));

    sentNrc.length = 0;
    for (let i = 0; i < 8; i++) {
      await protoNrc.pollCycle();
    }
    assert.strictEqual(
      sentNrc.filter((c) => c === '2109').length,
      1,
      'After 7F 21 31, 21 09 must not be polled again'
    );
    assert.strictEqual(
      sentNrc.filter((c) => c === '2104').length,
      1,
      'After 7F 21 12, 21 04 must not be polled again'
    );
    assert.strictEqual(protoNrc._supports2109, false);
    assert.strictEqual(protoNrc._supports2104, false);
    assert.deepStrictEqual(protoNrc.customPids, []);
    assert.ok(!protoNrc.getExtraSupportedSensorIds().includes('misfires'));
    assert.ok(!protoNrc.getExtraSupportedSensorIds().includes('fuelPressureKpa'));

    // Повторный initEcu() сбрасывает счётчик и флаги поддержки
    await protoNrc.initEcu();
    assert.strictEqual(protoNrc._pollTick, 0);
    assert.strictEqual(protoNrc._supports2104, null);
    assert.strictEqual(protoNrc._supports2109, null);

    // 3) Матрица getExtraSupportedSensorIds() и getExtraSupportedFlagKeys() по семействам Микас
    const dummyElm = makeFakeElm(() => 'OK');
    const m76 = new MikasKwpProtocol(dummyElm, { id: 'zaz_mikas76', ecuFamily: 'zaz_mikas76' });
    assert.deepStrictEqual(m76.getExtraSupportedSensorIds(), ['mapKpa']);
    assert.deepStrictEqual(m76.getExtraSupportedFlagKeys(), ['ac', 'purgeActive', 'o2Ready']);
    assert.deepStrictEqual(m76.customPids, []);

    const m103 = new MikasKwpProtocol(dummyElm, { id: 'mikas_10_3', ecuFamily: 'mikas_10_3' });
    assert.deepStrictEqual(m103.getExtraSupportedSensorIds(), ['mapKpa', 'o2Volt2']);
    assert.deepStrictEqual(m103.getExtraSupportedFlagKeys(), ['ac', 'purgeActive', 'o2Ready']);
    assert.deepStrictEqual(m103.customPids, []);

    const m123 = new MikasKwpProtocol(dummyElm, { id: 'mikas_12_3', ecuFamily: 'mikas_12_3' });
    assert.deepStrictEqual(m123.getExtraSupportedSensorIds(), ['mapKpa', 'o2Volt2']);
    assert.deepStrictEqual(m123.getExtraSupportedFlagKeys(), ['ac', 'purgeActive', 'o2Ready']);
    assert.deepStrictEqual(m123.customPids, []);

    const m11 = new MikasKwpProtocol(dummyElm, { id: 'mikas_11_et', ecuFamily: 'mikas_11_et' });
    assert.deepStrictEqual(m11.getExtraSupportedSensorIds(), [
      'purgeRate',
      'multAdapt',
      'addAdapt',
      'knockVolt'
    ]);
    assert.deepStrictEqual(m11.getExtraSupportedFlagKeys(), ['ac', 'purgeActive']);
    assert.deepStrictEqual(m11.customPids, []);

    const m12 = new MikasKwpProtocol(dummyElm, { id: 'mikas_12', ecuFamily: 'mikas_12' });
    assert.deepStrictEqual(m12.getExtraSupportedSensorIds(), [
      'mapKpa',
      'baroKpa',
      'o2Volt2',
      'purgeRate',
      'multAdapt',
      'addAdapt',
      'knockVolt',
      'misfires'
    ]);
    assert.deepStrictEqual(m12.getExtraSupportedFlagKeys(), [
      'ac',
      'purgeActive',
      'o2Ready',
      'o2_2_ready'
    ]);
    assert.strictEqual(m12.customPids.length, MIKAS12_BIFUEL_CUSTOM_PIDS.length);

    const m12Cng = new MikasKwpProtocol(dummyElm, {
      id: 'mikas_12_cng',
      ecuFamily: 'mikas_12_cng',
      bifuel: true
    });
    assert.deepStrictEqual(m12Cng.getExtraSupportedSensorIds(), [
      'mapKpa',
      'baroKpa',
      'o2Volt2',
      'purgeRate',
      'multAdapt',
      'addAdapt',
      'knockVolt',
      'misfires',
      'fuelPressureKpa'
    ]);

    const m1248 = new MikasKwpProtocol(dummyElm, { id: 'mikas_12_48', ecuFamily: 'mikas_12_48' });
    assert.deepStrictEqual(m1248.getExtraSupportedSensorIds(), [
      'o2Volt2',
      'purgeRate',
      'multAdapt',
      'addAdapt',
      'knockVolt',
      'misfires'
    ]);
    assert.deepStrictEqual(m1248.getExtraSupportedFlagKeys(), []);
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

    // 3) Bosch MP7.0: 7 extra sensors, флаги ac/o2Ready, customPids mp70Ram01 + mp70Ram0D с автоотключением при NRC
    const elmMp70 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '2340000001') return '6333';
      if (up === '2340000101') return '7F2331';
      if (up === '2340000201') return '6328';
      if (up === '2340000301') return '6318';
      if (up === '2340000401') return '6394';
      if (up === '2340000501') return '6319';
      if (up === '2340000D01') return '6340';
      return 'OK';
    });
    const mp70 = new VazLegacyKlineProtocol(elmMp70, {
      id: 'vaz_mp70',
      ecuFamily: 'vaz_mp70',
      variant: 'e2'
    });
    mp70.delay = async () => {};
    assert.deepStrictEqual(mp70.getExtraSupportedSensorIds(), [
      'o2Volt2',
      'knockVolt',
      'purgeRate',
      'multAdapt',
      'idleAdapt',
      'airTargetIdle',
      'altitudeFactor',
      'tempAtStart'
    ]);
    assert.deepStrictEqual(mp70.getExtraSupportedFlagKeys(), ['ac', 'o2Ready']);
    assert.deepStrictEqual(
      mp70.customPids.map((p) => p.id),
      VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS.map((p) => p.id)
    );

    await mp70.pollAdcCycle();
    assert.deepStrictEqual(
      mp70.customPids.map((p) => p.id),
      ['mp70Ram0D'],
      'NRC on 2340000101 must hide mp70Ram01 while keeping mp70Ram0D'
    );

    // 4) Проброс от активного _legacyDelegate в VazExtendedProtocol
    const vazWrap = new VazExtendedProtocol(elmMp70, { id: 'vaz_mp70', ecuFamily: 'vaz_mp70' });
    vazWrap._legacyDelegate = mp70;
    vazWrap.isInitialized = true;
    assert.deepStrictEqual(vazWrap.getExtraSupportedSensorIds(), mp70.getExtraSupportedSensorIds());
    assert.deepStrictEqual(vazWrap.getExtraSupportedFlagKeys(), ['ac', 'o2Ready']);
    assert.deepStrictEqual(
      vazWrap.customPids.map((p) => p.id),
      ['mp70Ram0D']
    );
  });
});
