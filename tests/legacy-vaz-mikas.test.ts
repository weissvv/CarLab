/**
 * Unit-тесты Этапа 5 CarLab:
 *  - Ранние ВАЗ KWP2000: Январь-5.1 / VS5.1 / Bosch M1.5.4 (R83 и E2), Январь 7.2, Bosch MP7.0 (RADR=0x11, TP=3E)
 *  - ГАЗ / УАЗ / ЗАЗ Микас KWP2000: Микас 7.6, Микас 10.3 / 11.3 / 11.4+, Микас 11 / VS8 E2, 11CR / 11MT / 11ET E3
 *  - Коррекция CO (30 61 08 с подтверждением), обработка SecurityAccessDenied (7F xx 33) и профили UI.
 */

import assert from 'node:assert';
import { describe, test } from 'vitest';
import {
  detectKwpSecurityAccessDenied,
  MikasFrameParsers,
  MikasKwpProtocol,
  MikasSecurityAccessError
} from '../src/core/protocols/mikas-kwp.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import {
  getLegacyVazBusConfig,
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
  resetActuatorsFeatureState,
  saveRegulatorToEepromAction
} from '../src/features/actuators/store.ts';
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
    // --- E2 (36 байт: с ДК1 и флагами ДК) ---
    const e2 = new Uint8Array(36);
    e2[0] = 0x61;
    e2[1] = 0x01;
    e2[4] = 0x12; // idle (0x02) + lambda (0x10)
    e2[5] = 0x0b; // fuelPump (0x01) + fan1 (0x02) + mil (0x08)
    e2[10] = 132; // temp = 92°C
    e2[11] = 128; // targetLambda = (128+128)/256 = 1.000
    e2[12] = 0; // throttle = 0%
    e2[13] = 21; // rpm = 840
    e2[14] = 84; // idleRpm = 840
    e2[15] = 44; // iacSteps = 44
    e2[16] = 45; // desired IAC
    e2[17] = 128; // lambdaCorr = (128+128)/256 = 1.000
    e2[18] = 28; // spark = 14.0°
    e2[19] = 0; // speed = 0
    e2[20] = 172; // voltage = 5.2 + 172*0.05 = 13.80V
    e2[21] = 84; // idleTarget = 840
    e2[22] = 102; // o2Volt = 102*1.25/256 ≈ 0.498V
    e2[23] = 0x03; // o2Ready + lambda loop
    writeU16LE(e2, 24, 375); // injTime = 3.00 ms
    writeU16LE(e2, 26, 95); // maf = 9.5 kg/h
    writeU16LE(e2, 28, 540); // cycleAir = 90.0 mg/stroke
    writeU16LE(e2, 30, 42); // fuelRate = 0.84 l/h
    writeU16LE(e2, 32, 0xffff); // fuelInst100 -> 0 (стоянка)
    writeU16BE(e2, 34, 0xa5c3); // checksum

    const dE2 = VazLegacyParsers.parseJanvar5Frame2101(toHex(e2));
    assert.ok(dE2);
    assert.strictEqual(dE2.temp, 92);
    assert.strictEqual(dE2.targetLambda, 1);
    assert.strictEqual(dE2.rpm, 840);
    assert.strictEqual(dE2.idleRpm, 840);
    assert.strictEqual(dE2.iacSteps, 44);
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
    assert.strictEqual(dE2.flags.fuelPump, true);
    assert.strictEqual(dE2.flags.fan1, true);
    assert.strictEqual(dE2.flags.mil, true);
    assert.strictEqual(dE2.flags.o2Ready, true);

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

  test('Январь 5.1 R83: ИМ, регуляторы и запись коррекции CO 30 61 08 с подтверждением', async () => {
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

    // Подтверждённая запись коррекции CO (30 61 08) через actuators store
    resetActuatorsFeatureState();
    let confirmTitle = '';
    let confirmDanger = false;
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
      showConfirm: async (_msg, opts) => {
        confirmTitle = opts?.title || '';
        confirmDanger = Boolean(opts?.danger);
        return true;
      },
      showAlert: () => {},
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    };

    adjustRegulatorAction(host, 'coCorrection', -0.05);
    await applyRegulatorAction(host, 'coCorrection');
    assert.ok(confirmTitle.includes('30 61 08'), 'Должно запрашиваться подтверждение для 30 61 08');
    assert.strictEqual(confirmDanger, true, 'Подтверждение записи CO должно иметь danger=true');
    // -0.05 * 255 = -13 -> 0xF3
    assert.ok(sent.includes('306108F3'), 'Ожидалась команда 30 61 08 F3 для CO = -0.05');
    assert.strictEqual(
      activeReg,
      null,
      'Запись CO 30 61 08 не должна оставлять циклическое удержание'
    );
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

  test('Профили, маршрутизация протоколов, группы датчиков и каталоги ИМ', () => {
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
    const mikasInst = mgr.createProtocolInstance(elm, mikasProf);
    assert.ok(mikasInst instanceof MikasKwpProtocol);

    const mp70Prof = mgr.getProfileById('vaz_mp70');
    assert.ok(mp70Prof);
    assert.strictEqual(getProfileCategory(mp70Prof), 'vaz');
    assert.strictEqual(resolveProfileGroup(mp70Prof), 'vaz_kline');
    const mp70Inst = mgr.createProtocolInstance(elm, mp70Prof);
    assert.ok(mp70Inst instanceof VazExtendedProtocol);

    // Проверяем каталоги ИМ/регуляторов
    const j5Cat = getActuatorCatalogForFamily('vaz_j5');
    assert.ok(j5Cat.regulators.some((r) => r.key === 'coCorrection' && r.idHex === '61'));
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

    // Кадр 61 04 для Январь 7.2 (26 байт, Little-Endian по OpenDiag yj.java F1)
    const j72Frame04 = new Uint8Array(26);
    j72Frame04[0] = 0x61;
    j72Frame04[1] = 0x04;
    writeU16LE(j72Frame04, 10, 8192); // roughCyl1 = 0.25
    writeU16LE(j72Frame04, 12, 16384); // roughCyl2 = 0.5
    writeU16LE(j72Frame04, 14, 4096); // roughCyl3 = 0.125
    writeU16LE(j72Frame04, 16, 0); // roughCyl4 = 0
    writeU16LE(j72Frame04, 18, 6); // cyl1
    writeU16LE(j72Frame04, 20, 2); // cyl2
    writeU16LE(j72Frame04, 22, 0); // cyl3
    writeU16LE(j72Frame04, 24, 9); // cyl4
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
      overheatTimeMin: 9,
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

  test('Январь 5.1 / Январь 7.2: сохранение калибровки CO в EEPROM (30 61 08) с диалогом подтверждения и safety-проверкой', async () => {
    const sent: string[] = [];
    let speedKmh = 0;
    const frame01 = new Uint8Array(34);
    frame01[0] = 0x61;
    frame01[1] = 0x01;
    frame01[10] = 130;
    frame01[20] = 152;

    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '2101') {
        frame01[19] = speedKmh;
        return toHex(frame01);
      }
      if (up.startsWith('306108')) return '706108';
      return 'OK';
    });

    const j72 = new VazLegacyKlineProtocol(elm, { id: 'vaz_j72', ecuFamily: 'vaz_j72' });
    j72.delay = async () => {};
    await j72.initEcu({ skipFastInit: true });

    // При движении (speed > 0) сохранение в EEPROM блокируется
    speedKmh = 25;
    await assert.rejects(() => j72.saveCalibrationToEeprom('61', 0x0d), /в движении/);

    // На стоянке (speed === 0) отправляется команда 30 61 08 <byte>
    speedKmh = 0;
    assert.strictEqual(await j72.saveCalibrationToEeprom('61', 0x0d), true);
    assert.ok(sent.includes('3061080D'));

    // MP7.0 не поддерживает сохранение CO в EEPROM
    const mp70 = new VazLegacyKlineProtocol(elm, { id: 'vaz_mp70', ecuFamily: 'vaz_mp70' });
    await assert.rejects(
      () => mp70.saveCalibrationToEeprom('61', 0x05),
      /не поддерживается Bosch MP7\.0/
    );

    // Проверка каталога и action saveRegulatorToEepromAction с подтверждением
    const catJ5 = getActuatorCatalogForFamily('vaz_j5');
    const coReg = catJ5.regulators.find((r) => r.key === 'coCorrection');
    assert.strictEqual(coReg?.supportsEepromSave, true);

    resetActuatorsFeatureState();
    sent.length = 0;
    let confirmedTitle = '';
    let confirmedDanger = false;
    let toastText = '';
    const host: ActuatorsHost = {
      getElm: () => elm,
      getActiveProtocol: () => j72,
      getM73Protocol: () => null,
      getActiveEcuFamily: () => 'vaz_j72',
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
      showToast: (m) => {
        toastText = m;
      },
      showConfirm: async (_msg, opts) => {
        confirmedTitle = opts?.title || '';
        confirmedDanger = Boolean(opts?.danger);
        return true;
      },
      showAlert: () => {},
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    };

    adjustRegulatorAction(host, 'coCorrection', 0.05);
    await saveRegulatorToEepromAction(host, 'coCorrection');
    assert.ok(confirmedTitle.includes('EEPROM'));
    assert.strictEqual(confirmedDanger, true);
    assert.ok(sent.includes('3061080D'), 'saveRegulatorToEepromAction must send 30 61 08 0D');
    assert.ok(toastText.includes('EEPROM'));
  });
});
