/**
 * Регрессионные тесты протоколов ВАЗ (J7.2 / Bosch 7.9.7 / M86 / K-Line) и VAG TP 2.0.
 */

import assert from 'node:assert';
import { test } from 'vitest';
import { evaluateAdcHealth } from '../src/core/adc-evaluator.ts';
import {
  ensureDtcCatalogLoaded,
  formatDtcWithSymptom,
  isExtendedDtcCatalogLoaded,
  lookupDtc,
  lookupDtcDetail,
  lookupFtbSymptom
} from '../src/core/dtc-catalog/index.ts';
import {
  resetActiveElmOptions,
  setActiveElmOptions
} from '../src/core/elm-options.ts';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import { loadCatalogProfile } from '../src/core/profiles-catalog/index.ts';
import { computeKwpChecksum } from '../src/core/protocols/kwp-frame.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { OBD2_DTC_DICTIONARY, Obd2Protocol } from '../src/core/protocols/obd2.ts';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20.ts';
import { VAZ_BODY_DTC_DICT } from '../src/core/dtc-catalog/index.ts';
import {
  identifyEcuFirmware,
  VazCanFrameParsers,
  VazCanUdsProtocol,
  VazExtendedProtocol,
  VazFrameParsers
} from '../src/core/protocols/vaz.ts';
import {
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  VazBodyFrameParsers,
  VazBodyScanner
} from '../src/core/protocols/vaz-body-modules.ts';
import { BUILTIN_PROFILES } from '../src/core/vehicle-profiles.ts';
import { getActuatorCatalogForFamily } from '../src/features/actuators/catalog.ts';
import { collectActiveObdSensorIds } from '../src/features/dashboard/layout-presets.ts';
import { buildEcuInfoSections } from '../src/features/passport/sections.ts';
import { buildSample6101Hex, makeFakeElm, makeTestApp } from './helpers/test-env.js';

// 73. Блок B: Автоопределение ЭБУ ВАЗ/LADA (Я7.2, B797, М74/CAN, М75, М86, ME17.9.7), парсеры 21 01 и кузовные блоки K-Line
test('Block B: VAZ ECU autodetection, J7.2/B797/M86 protocols, and K-Line body modules (EPS/ABS/SRS/BCM) DTC read & clear', async () => {
  const det = VazExtendedProtocol.detectVazFamilyByFirmware;
  assert.strictEqual(det('I204DO57', 'KLINE').id, 'vaz_j72');
  assert.strictEqual(det('B174DR03', 'KLINE').id, 'vaz_b797');
  assert.strictEqual(det('I444CE06', 'KLINE').id, 'vaz_m74');
  assert.strictEqual(det('I444GG02', 'CAN').id, 'vaz_m74_can');
  assert.strictEqual(det('I674DC02', 'CAN').id, 'vaz_m75');
  assert.strictEqual(det('I765BH03', 'CAN').id, 'vaz_m86');
  assert.strictEqual(det('B574DB03', 'KLINE').id, 'vaz_me1797');

  // Проверка автоопределения и живого опроса Январь 7.2 по K-Line (карта кадра 61 01 KWP2000)
  const j72Frame = new Uint8Array(38);
  j72Frame[0] = 0x61; j72Frame[1] = 0x01;
  j72Frame[4] = 0x12; // idle (0x02) + lambda (0x10)
  j72Frame[5] = 0x03; // флаги режимов (прошлый цикл ХХ и т.д. — не реле!)
  j72Frame[10] = 130; // 90 C
  j72Frame[11] = 128; // AFR ~14.7 -> targetLambda ~1.000
  j72Frame[12] = 0;   // throttle 0%
  j72Frame[13] = 21;  // 840 rpm
  j72Frame[14] = 84;  // 840 idleRpm
  j72Frame[15] = 48;  // желаемый РХХ (шаги, OpenDiag yj.java case 15)
  j72Frame[16] = 50;  // текущее положение РХХ (шаги, OpenDiag yj.java case 16)
  j72Frame[17] = 128; // lambdaCorr = 128/256 + 0.5 = 1.000
  j72Frame[18] = 24;  // spark = 24/2 = 12.0 deg
  j72Frame[19] = 60;  // speed = 60 km/h
  j72Frame[20] = 176; // voltage = 5.2 + 176*0.05 = 14.0V
  j72Frame[21] = 85;  // idleTarget = 850 rpm
  j72Frame[22] = 102; // o2Volt = 102*1.25/256 ≈ 0.498V
  j72Frame[23] = 0x01; // o2Ready
  j72Frame[24] = 0xF4; j72Frame[25] = 0x01; // injTime = 500/125 = 4.00 ms (LE)
  j72Frame[26] = 0x64; j72Frame[27] = 0x00; // maf = 100/10 = 10.0 kg/h (LE)
  j72Frame[28] = 0x58; j72Frame[29] = 0x02; // cycleAir = 600/6 = 100.0 mg/stroke (LE)
  j72Frame[30] = 0x2D; j72Frame[31] = 0x00; // fuelRate = 45/50 = 0.90 l/h (LE)
  j72Frame[32] = 0x80; j72Frame[33] = 0x03; // fuelInst100 = 896/128 = 7.00 l/100km (LE)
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
  const vazProto = new VazExtendedProtocol(elmJ72, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
  vazProto.delay = async () => {};
  await vazProto.initEcu();
  assert.strictEqual(vazProto.detectedFamily.id, 'vaz_j72');
  const d = await vazProto.pollCycle();
  assert.strictEqual(d.rpm, 840);
  assert.strictEqual(d.idleRpm, 840);
  assert.strictEqual(d.temp, 90);
  assert.strictEqual(d.iacSteps, 50);
  assert.strictEqual(d.lambdaCorr, 1.0);
  assert.strictEqual(d.spark, 12.0);
  assert.strictEqual(d.speed, 60);
  assert.strictEqual(d.voltage, 14.0);
  assert.strictEqual(d.idleTarget, 850);
  assert.strictEqual(d.o2Volt, 0.498);
  assert.strictEqual(d.injTime, 4.0);
  assert.strictEqual(d.maf, 10.0);
  assert.strictEqual(d.cycleAir, 100.0);
  assert.strictEqual(d.fuelRate, 0.9);
  assert.strictEqual(d.fuelInst100, 7.0);
  assert.strictEqual(d.flags.idle, true);
  assert.strictEqual(d.flags.lambda, true);
  assert.strictEqual(d.flags.fuelPump, false);
  assert.strictEqual(d.flags.fan1, false);
  assert.strictEqual(d.flags.o2Ready, true);
  const dtcs = await vazProto.readDtcCodes();
  assert.ok(dtcs.length === 1 && dtcs[0].code === 'P0171');
  assert.strictEqual(await vazProto.clearDtcCodes(), true);

  // Кузовные блоки ВАЗ по K-Line: ЭУР (0x30 -> 2191) и АБС Bosch 8.1/9.0 (0x22 + SDS 10 83)
  let currentTargetAddr = '';
  let sawAbsSds = false;
  const elmBody = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up.startsWith('ATIIA')) { currentTargetAddr = up.slice(5); return 'OK'; }
    if (up === 'ATFI') return (currentTargetAddr === '30' || currentTargetAddr === '22') ? 'BUS INIT: OK' : 'BUS INIT: ERROR';
    if (up === '1083' && currentTargetAddr === '22') { sawAbsSds = true; return '5083'; }
    if (up === '2191' && currentTargetAddr === '30') return '6191' + Buffer.from('EPS-KEMZ').toString('hex').toUpperCase();
    if (up === '1A80' && currentTargetAddr === '22') return '5A80' + Buffer.from('BOSCH8.1').toString('hex').toUpperCase();
    if (up === '1800FF00' && currentTargetAddr === '30') return '5801500260'; // C1002
    if (up === '1800FF00' && currentTargetAddr === '22') return '5801403560'; // C0035
    if (up === '14FF00') return '54FF00';
    return 'OK';
  });

  const bodyFound = await VazBodyScanner.scanAllBodyModules(elmBody);
  assert.strictEqual(bodyFound.length, 2, 'Must detect responding EPS 0x30 and ABS 0x22 body modules');
  assert.strictEqual(sawAbsSds, true, 'ABS Bosch 8.1/9.0 must send SDS 10 83 after AT FI');
  const epsRes = bodyFound.find(x => x.module.id === 'eps_30');
  const absRes = bodyFound.find(x => x.module.id === 'abs_b81_90');
  assert.ok(epsRes.dtcs.some(e => e.code === 'C1002'), 'EPS must decode C1002');
  assert.ok(absRes.dtcs.some(e => e.code === 'C0035'), 'ABS must decode C0035');
  assert.strictEqual(await VazBodyScanner.clearBodyModuleDtc(elmBody, 'abs_b81_90'), true);
});

// 74. Блок B: VAG TP 2.0 поверх CAN 11-bit (открытие канала, keep-alive A3, чтение групп измерений и DTC)
test('Block B: VagTp20Protocol opens dynamic CAN channel, maintains keep-alive, decodes measuring blocks, and reads/clears DTCs', async () => {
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

  const vag = new VagTp20Protocol(elm, { id: 'vag_tp20', name: 'VAG TP 2.0', moduleAddr: 0x01 });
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

// 80. P0/P1 регрессии VagTp20Protocol, ItelmaM73Protocol и VazExtendedProtocol
test('P0/P1 protocols: VAG TP 2.0 final ACK 0/500ms + split ACK B1 + VAG DTC, M73 2105 short frame, VAZ CAN FC + Bosch 7.9.7+', async () => {
  // 1) VagTp20Protocol: финальный ACK с суффиксом '0' и таймаутом >= 500 мс, раздельный ACK B1 -> дочитывание A3, stopSession сбрасывает AT CRA / AT CAF 1, count===0 и VAG-коды
  const sentWithTimeout = [];
  let curSh = '';
  let splitStage = 0;
  const elmVag = {
    sent: [],
    isConnected: true,
    state: new ElmBusTracker(),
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

  const vag = new VagTp20Protocol(elmVag, { id: 'vag_tp20', name: 'VAG', moduleAddr: 0x01 });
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
  const m73 = new ItelmaM73Protocol(makeFakeElm(() => 'OK'));
  const short2105 = new Uint8Array(47);
  short2105[0] = 0x61; short2105[1] = 0x05;
  // Пробег в байтах 43..46 = 12345 (1234.5 км, Little-Endian), а байтов 47..54 нет!
  short2105[43] = 0x39; short2105[44] = 0x30; short2105[45] = 0x00; short2105[46] = 0x00;
  const shortHex = Array.from(short2105).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const rec = m73.parseFrame2105(shortHex);
  assert.ok(rec !== null, '47-byte 2105 frame must parse');
  assert.strictEqual(rec.totalMileageKm, 1234.5);
  assert.strictEqual(rec.totalFuelLiters, null, 'Short 47-byte 2105 frame must return null totalFuelLiters (not 0)');
  assert.strictEqual(rec.totalEngineTimeMin, null, 'Short 47-byte 2105 frame must return null totalEngineTimeMin (not 0)');

  // 3) VazExtendedProtocol: единая карта Bosch 7.9.7+ / M73 (KWP2000) и порядок Flow Control после _canDelegate.initEcu()
  const b797Full = new Uint8Array(74);
  b797Full[0] = 0x61; b797Full[1] = 0x01;
  b797Full[4] = 184; // temp = 184*0.75 - 48 = 90.0 C
  b797Full[6] = 190; // voltage = 190*0.073765 = 14.02 V
  b797Full[7] = 80;  // speed = 80*1.25 = 100 km/h
  b797Full[9] = 21;  // rpm = 21*40 = 840
  const b797Hex = Array.from(b797Full).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const elmB797 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('B174DR03').toString('hex').toUpperCase();
    if (up === '2101' || up === '21011') return b797Hex;
    return 'OK';
  });
  const vazB797 = new VazExtendedProtocol(elmB797, { id: 'vaz_b797', name: 'Bosch 7.9.7+', ecuFamily: 'vaz_b797' });
  vazB797.delay = async () => {};
  await vazB797.initEcu();
  const parsedB797 = await vazB797.pollCycle();
  assert.strictEqual(parsedB797.temp, 90);
  assert.strictEqual(parsedB797.rpm, 840);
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
  const vazCan = new VazExtendedProtocol(elmVazCan, { id: 'vaz_m86', name: 'M86', ecuFamily: 'vaz_m86' });
  vazCan.delay = async () => {};
  await vazCan.initEcu();
  const lastAtz = canCmds.lastIndexOf('ATZ');
  const lastFc = Math.max(canCmds.lastIndexOf('ATFCSM1'), canCmds.lastIndexOf('ATFCSH7E0'));
  assert.ok(lastFc > lastAtz, 'VAZ CAN Flow Control must be configured AFTER _canDelegate.initEcu() AT Z');
});

// 81. Этап 1: Точные карты кадров KWP2000 (J7.2, Bosch M7.9.7 E2/E3, M74/M75 K-Line, ME17.9.7 K-Line), ЭУР identCmd и делегация vaz_auto -> M73
test('Stage 1 VAZ KWP2000 parsers: J7.2 signed spark, Bosch 7.9.7 Euro-2 short frame, M74 K-Line, ME17.9.7 K-Line, and EPS identCmd', async () => {
  const toHex = (arr) => Array.from(arr).map(b => (b & 0xff).toString(16).padStart(2, '0').toUpperCase()).join('');

  // 1) Январь 7.2: отрицательный УОЗ (s8/2) и проверка отсутствия сдвига после b[15]
  const j72 = new Uint8Array(38);
  j72[0] = 0x61; j72[1] = 0x01;
  j72[4] = 0x26; // idle (0x02) + fullLoad (0x04) + knock (0x20)
  j72[10] = 125; // 85 C
  j72[13] = 25;  // 1000 rpm
  j72[15] = 42;  // iacSteps = 42
  j72[16] = 99;  // желаемый РХХ (пропускается без сдвига)
  j72[17] = 154; // lambdaCorr = 154/256 + 0.5 = 1.102
  j72[18] = 0xF6; // -10 / 2 = -5.0 deg
  j72[19] = 75;  // 75 km/h
  j72[20] = 172; // 5.2 + 172*0.05 = 13.8V
  j72[21] = 88;  // 880 rpm
  j72[22] = 164; // 164*1.25/256 ≈ 0.801V
  j72[24] = 0xC4; j72[25] = 0x09; // 2500/125 = 20.0 ms
  j72[26] = 0xC8; j72[27] = 0x00; // 200/10 = 20.0 kg/h
  j72[28] = 0xB0; j72[29] = 0x04; // 1200/6 = 200.0 mg/stroke
  j72[30] = 0xFA; j72[31] = 0x00; // 250/50 = 5.0 l/h
  j72[32] = 0xFF; j72[33] = 0xFF; // 0xFFFF -> 0 (защита от неинициализированного значения)
  const j72Parsed = VazFrameParsers.parseJ72Frame2101(toHex(j72));
  assert.ok(j72Parsed);
  assert.strictEqual(j72Parsed.temp, 85);
  assert.strictEqual(j72Parsed.iacSteps, 42);
  assert.strictEqual(j72Parsed.lambdaCorr, 1.102);
  assert.strictEqual(j72Parsed.spark, -5.0);
  assert.strictEqual(j72Parsed.speed, 75);
  assert.strictEqual(j72Parsed.voltage, 13.8);
  assert.strictEqual(j72Parsed.idleTarget, 880);
  assert.strictEqual(j72Parsed.o2Volt, 0.801);
  assert.strictEqual(j72Parsed.injTime, 20.0);
  assert.strictEqual(j72Parsed.maf, 20.0);
  assert.strictEqual(j72Parsed.cycleAir, 200.0);
  assert.strictEqual(j72Parsed.fuelRate, 5.0);
  assert.strictEqual(j72Parsed.fuelInst100, 0);
  assert.strictEqual(j72Parsed.flags.idle, true);
  assert.strictEqual(j72Parsed.flags.fullLoad, true);
  assert.strictEqual(j72Parsed.flags.knock, true);

  // 2) Bosch M7.9.7 Евро-2: укороченный кадр 67 байт (без ДК2 и ДНД) на единой карте M73/Bosch
  const b797E2 = new Uint8Array(67);
  b797E2[0] = 0x61; b797E2[1] = 0x01;
  b797E2[2] = 2;   // dtcCount
  b797E2[4] = 188; // temp = 188*0.75 - 48 = 93.0 C
  b797E2[5] = 96;  // intakeTemp = 96*0.75 - 48 = 24.0 C
  b797E2[6] = 187; // voltage = 187*0.073765 = 13.79 V
  b797E2[7] = 48;  // speed = 48*1.25 = 60 km/h
  b797E2[8] = 51;  // throttle = 51*100/255 = 20%
  b797E2[9] = 30;  // rpm = 1200
  b797E2[10] = 0x00; b797E2[11] = 0x96; // maf = 150/10 = 15.0 kg/h
  b797E2[12] = 20; // spark = 20*0.75 = 15.0 deg
  b797E2[18] = 0x01; b797E2[19] = 0x2C; // injTime = 300/75 = 4.00 ms
  b797E2[20] = 84; // idleTarget = 840
  b797E2[21] = 45; // iacSteps = 45
  b797E2[26] = 134; // o2Volt = 134/192 - 0.2 ≈ 0.498 V
  b797E2[52] = 0x01; b797E2[53] = 0xF4; // fuelRate = 500*0.00215 = 1.08 l/h
  b797E2[64] = 0x31; // b62: idle (0x01) + fuelPump (0x10) + fan1 (0x20)
  b797E2[65] = 0x28; // b63: lambda (0x08) + o2Ready (0x20)
  const b797E2Parsed = VazFrameParsers.parseBosch797Frame2101(toHex(b797E2));
  assert.ok(b797E2Parsed, 'Short 67-byte Bosch M7.9.7 Euro-2 frame must parse safely');
  assert.strictEqual(b797E2Parsed.dtcCount, 2);
  assert.strictEqual(b797E2Parsed.temp, 93);
  assert.strictEqual(b797E2Parsed.intakeTemp, 24);
  assert.strictEqual(b797E2Parsed.voltage, 13.79);
  assert.strictEqual(b797E2Parsed.speed, 60);
  assert.strictEqual(b797E2Parsed.throttle, 19.92);
  assert.strictEqual(b797E2Parsed.rpm, 1200);
  assert.strictEqual(b797E2Parsed.maf, 15.0);
  assert.strictEqual(b797E2Parsed.spark, 15.0);
  assert.strictEqual(b797E2Parsed.injTime, 4.0);
  assert.strictEqual(b797E2Parsed.o2Volt, 0.498);
  assert.strictEqual(b797E2Parsed.o2Volt2, 0, 'Euro-2 frame without O2#2 must default o2Volt2 to 0');
  assert.strictEqual(b797E2Parsed.roughRoad, 0, 'Euro-2 frame without DND must default roughRoad to 0');
  assert.strictEqual(b797E2Parsed.flags.idle, true);
  assert.strictEqual(b797E2Parsed.flags.fuelPump, true);
  assert.strictEqual(b797E2Parsed.flags.fan1, true);
  assert.strictEqual(b797E2Parsed.flags.lambda, true);

  // 3) М74 / М75 K-Line (KWP2000)
  const m74 = new Uint8Array(60);
  m74[0] = 0x61; m74[1] = 0x01;
  m74[2] = 1;    // dtcCount
  m74[3] = 141;  // voltage = 14.1 V
  m74[4] = 0x00; m74[5] = 184; // temp = 184*0.75 - 48 = 90.0 C
  m74[6] = 0x0D; m74[7] = 0x20; // rpm = 3360*0.25 = 840
  m74[8] = 64;   // speed = 64*1.25 = 80 km/h
  m74[9] = 16;   // spark = 16*0.75 = 12.0 deg
  m74[10] = 0x02; m74[11] = 0x58; // injTime = 600*0.00634 = 3.80 ms
  m74[12] = 0x02; m74[13] = 0x00; // throttle = 512*100/4096 = 12.5%
  m74[18] = 0x00; m74[19] = 0x6E; // maf = 110/10 = 11.0 kg/h (OpenDiag param_129)
  m74[20] = 128; // targetLambda = 1.000
  m74[21] = 140; // o2Volt = 0.700 V
  m74[24] = 0x80; m74[25] = 0x00; // lambdaCorr = 1.000
  m74[33] = 0x01; m74[34] = 0x90; // fuelRate = 400*0.00215 = 0.86 l/h
  m74[35] = 96;  // intakeTemp = 24.0 C
  m74[41] = 85;  // idleTarget = 850
  m74[44] = 0x00; m74[45] = 0x69; // throttleAirLeak = 10.5 kg/h (OpenDiag param_220)
  m74[53] = 0x41; // fuelPump (0x01) + fan1 (0x40)
  m74[54] = 0x19; // idle (0x01) + o2Ready (0x08) + lambda (0x10)
  const m74Hex = toHex(m74);
  const elmM74 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('I444CE06').toString('hex').toUpperCase();
    if (up === '2101') return m74Hex;
    return 'OK';
  });
  const vazM74 = new VazExtendedProtocol(elmM74, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
  vazM74.delay = async () => {};
  await vazM74.initEcu();
  assert.strictEqual(vazM74.detectedFamily.id, 'vaz_m74');
  const m74Data = await vazM74.pollCycle();
  assert.strictEqual(m74Data.voltage, 14.1);
  assert.strictEqual(m74Data.temp, 90);
  assert.strictEqual(m74Data.rpm, 840);
  assert.strictEqual(m74Data.speed, 80);
  assert.strictEqual(m74Data.spark, 12.0);
  assert.strictEqual(m74Data.injTime, 3.8);
  assert.strictEqual(m74Data.throttle, 12.5);
  assert.strictEqual(m74Data.maf, 11.0);
  assert.strictEqual(m74Data.fuelRate, 0.86);
  assert.strictEqual(m74Data.intakeTemp, 24);
  assert.strictEqual(m74Data.flags.idle, true);
  assert.strictEqual(m74Data.flags.fuelPump, true);
  assert.strictEqual(m74Data.flags.lambda, true);

  // 4) УАЗ ME17.9.7 K-Line (KWP2000, `hf.java`/`lg.java`/`ah.java`)
  const me17 = new Uint8Array(118);
  me17[0] = 0x61; me17[1] = 0x01;
  me17[2] = 0x0E; me17[3] = 0x10; // rpm = 3600*0.25 = 900
  me17[4] = 0x0D; me17[5] = 0x48; // idleTarget = 3400*0.25 = 850
  me17[8] = 0x00; me17[9] = 188;  // temp = 188*0.75 - 48 = 93.0 C
  me17[10] = 80;  // tempAtStart = 12.0 C
  me17[11] = 104; // intakeTemp = 30.0 C
  me17[13] = 14;  // spark = 14*0.75 = 10.5 deg
  me17[19] = 0x00; me17[20] = 0x78; // maf = 120/10 = 12.0 kg/h
  me17[25] = 0x01; me17[26] = 0x00; // throttle = 256*100/4096 = 6.25%
  me17[27] = 0x01; me17[28] = 0xF4; // injTime = 500*0.0064 = 3.20 ms
  me17[39] = 65;  // o2Volt = 0.65 V
  me17[41] = 128; // lambdaCorr = 1.000
  me17[49] = 142; // voltage = 14.2 V
  me17[106] = 1;  // dtcCount = 1
  me17[107] = 0x08; // idle flag (bit 3)
  me17[108] = 0x2D; me17[109] = 0x00; // speed = 11520/128 = 90 km/h
  me17[110] = 0x01; me17[111] = 0x90; // fuelRate = 400*0.00215 = 0.86 l/h
  me17[116] = 0x03; // fuelPump + fan1
  const me17Hex = toHex(me17);
  const elmMe17 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('VM35B292').toString('hex').toUpperCase();
    if (up === '2101') return me17Hex;
    return 'OK';
  });
  const vazMe17 = new VazExtendedProtocol(elmMe17, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
  vazMe17.delay = async () => {};
  await vazMe17.initEcu();
  assert.strictEqual(vazMe17.detectedFamily.id, 'uaz_me1797_et');
  const me17Data = await vazMe17.pollCycle();
  assert.strictEqual(me17Data.rpm, 900);
  assert.strictEqual(me17Data.idleTarget, 850);
  assert.strictEqual(me17Data.temp, 93);
  assert.strictEqual(me17Data.intakeTemp, 30);
  assert.strictEqual(me17Data.spark, 10.5);
  assert.strictEqual(me17Data.maf, 12.0);
  assert.strictEqual(me17Data.throttle, 6.25);
  assert.strictEqual(me17Data.injTime, 3.2);
  assert.strictEqual(me17Data.o2Volt, 0.65);
  assert.strictEqual(me17Data.voltage, 14.2);
  assert.strictEqual(me17Data.speed, 90);
  assert.strictEqual(me17Data.fuelRate, 0.86);
  assert.strictEqual(me17Data.dtcCount, 1);
  assert.strictEqual(me17Data.flags.idle, true);
  assert.strictEqual(me17Data.flags.fuelPump, true);
  assert.strictEqual(me17Data.flags.fan1, true);

  // 5) Команды идентификации ЭУР в VAZ_BODY_MODULES
  const eps30 = VAZ_BODY_MODULES.find(m => m.radr === '30');
  const eps60 = VAZ_BODY_MODULES.find(m => m.radr === '60');
  const eps04 = VAZ_BODY_MODULES.find(m => m.radr === '04');
  assert.strictEqual(eps30?.identCmd, '2191', 'EPS radr=30 must use identCmd 2191');
  assert.strictEqual(eps60?.identCmd, '2191', 'EPS radr=60 must use identCmd 2191');
  assert.strictEqual(eps04?.identCmd, '2180', 'EPS Mando radr=04 must use identCmd 2180');

  // Проверяем отправку 2191 (radr=60) и 2180 (radr=04) через VazBodyScanner
  const sentIdentByAddr = {};
  let curAddr = '';
  const elmEps = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up.startsWith('ATIIA')) { curAddr = up.slice(5); return 'OK'; }
    if (up === 'ATFI') return (curAddr === '60' || curAddr === '04') ? 'BUS INIT: OK' : 'BUS INIT: ERROR';
    if (up === '2191' || up === '2180') {
      sentIdentByAddr[curAddr] = up;
      return `61${up.slice(2)}` + Buffer.from(`EPS_${curAddr}`).toString('hex').toUpperCase();
    }
    if (up === '1800FF00') return '5800';
    return 'OK';
  });
  const res60 = await VazBodyScanner.readBodyModuleDtc(elmEps, 'eps_60');
  const res04 = await VazBodyScanner.readBodyModuleDtc(elmEps, 'eps_04');
  assert.strictEqual(sentIdentByAddr['60'], '2191');
  assert.strictEqual(sentIdentByAddr['04'], '2180');
  assert.strictEqual(res60.ident, 'EPS_60');
  assert.strictEqual(res04.ident, 'EPS_04');
});

// 82. Этап 1: Делегация vaz_auto -> ItelmaM73Protocol (capabilities, 2101/2103/2105/30/1101 и стыковка с SessionController)
test('Stage 1 vaz_auto delegation: M73/B7.9.7+ exposes full M73 capabilities, delegates ADC/actuators/regulators/recorder/reset, and integrates with SessionController', async () => {
  const sample2101 = buildSample6101Hex();
  const adcBuf = new Uint8Array(22);
  adcBuf[0] = 0x61; adcBuf[1] = 0x03;
  adcBuf[2] = 0x03; adcBuf[3] = 0x20; // volt = 800*0.0176 = 14.08 V
  adcBuf[5] = 0x00; adcBuf[6] = 0xCD; // maf = 205*1.25/256 ≈ 1.001 V
  const sample2103 = Array.from(adcBuf).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');

  const recBuf = new Uint8Array(82);
  recBuf[0] = 0x61; recBuf[1] = 0x05;
  Buffer.from('XTA21703090123456').copy(recBuf, 2);
  Buffer.from('21126     ').copy(recBuf, 19);
  Buffer.from('I373DA0').copy(recBuf, 29);
  recBuf[43] = 0x39; recBuf[44] = 0x30; recBuf[45] = 0x00; recBuf[46] = 0x00; // 1234.5 km (LE)
  const sample2105 = Array.from(recBuf).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');

  const sentCmds = [];
  const elmM73Auto = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    sentCmds.push(up);
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('I373DA02').toString('hex').toUpperCase();
    if (up === '2101' || up === '21011') return sample2101;
    if (up === '2103' || up === '21031') return sample2103;
    if (up === '2105') return sample2105;
    if (up.startsWith('30')) return `70${up.slice(2, 4)}01`;
    if (up === '1101') return '5101';
    if (up === '1190') return '5190';
    if (up === '3E') return '7E';
    return 'OK';
  });

  // 1) Standalone VazExtendedProtocol (vaz_auto -> M73)
  const vazAuto = new VazExtendedProtocol(elmM73Auto, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
  vazAuto.delay = async () => {};
  await vazAuto.initEcu();
  assert.strictEqual(vazAuto.detectedFamily.id, 'vaz_m73');
  assert.ok(vazAuto._m73Delegate instanceof ItelmaM73Protocol, 'vaz_auto detecting M73 must delegate to ItelmaM73Protocol');
  assert.strictEqual(vazAuto.capabilities.adc, true);
  assert.strictEqual(vazAuto.capabilities.actuators, true);
  assert.strictEqual(vazAuto.capabilities.regulators, true);
  assert.strictEqual(vazAuto.capabilities.resetWithInit, true);
  assert.strictEqual(vazAuto.capabilities.recorder2105, true);
  assert.strictEqual(vazAuto.capabilities.vazBodyScan, true);
  assert.strictEqual(vazAuto.capabilities.obd2, false);

  const frame2101 = await vazAuto.pollCycle();
  assert.strictEqual(frame2101.temp, 90);
  const frame2103 = await vazAuto.readConfiguredCycle('2103');
  assert.ok(Math.abs(frame2103.adc.maf - 1.001) < 0.01);
  const rec = await vazAuto.readRecorder2105();
  assert.strictEqual(rec.vin, 'XTA21703090123456');
  const setOk = await vazAuto.setActuatorSetpoint('16', 100);
  assert.strictEqual(setOk, true);
  const relOk = await vazAuto.releaseActuatorControl('16');
  assert.strictEqual(relOk, true);
  const origFanDuration = ItelmaM73Protocol.ACTUATOR_MAP.fan1_on.duration;
  ItelmaM73Protocol.ACTUATOR_MAP.fan1_on.duration = 20;
  let actOk = false;
  try {
    actOk = await vazAuto.runActuatorTest('fan1_on');
  } finally {
    ItelmaM73Protocol.ACTUATOR_MAP.fan1_on.duration = origFanDuration;
  }
  assert.strictEqual(actOk, true);
  assert.ok(sentCmds.includes('300A06FF'), 'Delegated runActuatorTest must send KWP2000 30 0A 06 FF');
  const ctrlResetRes = await vazAuto.resetController();
  assert.strictEqual(ctrlResetRes, 'ok');
  assert.ok(sentCmds.includes('1101'), 'Delegated resetController must send KWP2000 11 01');
  const resetRes = await vazAuto.resetWithInit();
  assert.strictEqual(resetRes, 'ok');
  assert.ok(sentCmds.includes('1190'), 'Delegated resetWithInit must send KWP2000 11 90');

  // 1b) Standalone VazExtendedProtocol (vaz_auto -> B7.9.7+): также получает полные capabilities M73
  const elmB797Auto = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('B174DR03').toString('hex').toUpperCase();
    if (up === '2101' || up === '21011') return sample2101;
    if (up === '2103' || up === '21031') return sample2103;
    return 'OK';
  });
  const vazB797Auto = new VazExtendedProtocol(elmB797Auto, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
  vazB797Auto.delay = async () => {};
  await vazB797Auto.initEcu();
  assert.strictEqual(vazB797Auto.detectedFamily.id, 'vaz_b797');
  assert.ok(vazB797Auto._m73Delegate instanceof ItelmaM73Protocol, 'vaz_auto detecting B7.9.7+ must delegate to ItelmaM73Protocol');
  assert.strictEqual(vazB797Auto.capabilities.adc, true);
  assert.strictEqual(vazB797Auto.capabilities.actuators, true);
  assert.strictEqual(vazB797Auto.capabilities.regulators, true);
  assert.strictEqual(vazB797Auto.capabilities.resetWithInit, true);
  assert.strictEqual(vazB797Auto.capabilities.recorder2105, true);
  assert.strictEqual(vazB797Auto.capabilities.obd2, false);

  // 2) Интеграция с SessionController (vaz_auto -> M73: isObd2Mode=false, capabilities в UI и опрос АЦП 21 03)
  const { ctx, app } = makeTestApp();
  await app.selectVehicleProfile('vaz_auto');
  assert.strictEqual(app.isObd2Mode(), false, 'vaz_auto is native VAZ protocol, not pure OBD-II');
  assert.strictEqual(app.session.usesM73Pipeline(), false, 'Before initEcu, vaz_auto has not delegated to M73 yet');
  let adcDispatched = null;
  const origOnAdc = app.session.callbacks.onAdcFrame;
  app.session.callbacks.onAdcFrame = (data) => {
    adcDispatched = data;
    app.isPolling = false;
    origOnAdc?.(data);
  };
  const elmSession = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('I373DA02').toString('hex').toUpperCase();
    if (up === '2101' || up === '21011') return sample2101;
    if (up === '2103' || up === '21031') return sample2103;
    return 'OK';
  });
  elmSession.requestAndConnect = async () => { elmSession.isConnected = true; };
  elmSession.disconnect = async () => { elmSession.isConnected = false; };
  elmSession.isConnected = false;
  app.elm = elmSession;
  app.m73.elm = elmSession;
  app.m73.delay = async () => {};
  app.protocol.elm = elmSession;
  app.protocol.delay = async () => {};
  app.currentTab = 'tab-adc';

  await app.toggleConnection();
  if (app.session.pollPromise) await app.session.pollPromise;
  assert.strictEqual(app.isObd2Mode(), false, 'SessionController must exit OBD-II mode after vaz_auto detects M73');
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.adc, true);
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.actuators, true);
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.regulators, true);
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.resetWithInit, true);
  assert.strictEqual(ctx.CarLabState.session.capabilities.value.recorder2105, true);
  assert.ok(adcDispatched && Math.abs(adcDispatched.adc.maf - 1.001) < 0.01, 'SessionController poll loop must poll ADC 21 03 when vaz_auto detects M73');
});

// 83. Этап 2А: Декларативный реестр прошивок ВАЗ/ГАЗ/УАЗ/ЗАЗ (30+ серийных ПО и каталожных номеров) + Паспорт ЭБУ
test('Stage 2A firmware registry: identifies 30+ VAZ/GAZ/UAZ/ZAZ firmwares, catalog hardware IDs, bus hints, and passport metadata', async () => {
  const firmwareCases = [
    // ВАЗ K-Line
    { sw: 'M1V13O54', busHint: 'KLINE', familyId: 'vaz_m154', brand: 'vaz', bus: 'KLINE', euroClass: 'R83', throttle: 'mechanical' },
    { sw: 'M1V05F05', busHint: 'KLINE', familyId: 'vaz_m154', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'M7V03E65', busHint: 'KLINE', familyId: 'vaz_mp70', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'M7N20V33', busHint: 'KLINE', familyId: 'vaz_mp70', brand: 'vaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'J5V13I02', busHint: 'KLINE', familyId: 'vaz_j5', brand: 'vaz', bus: 'KLINE', euroClass: 'R83', throttle: 'mechanical' },
    { sw: 'A5V03L25', busHint: 'KLINE', familyId: 'vaz_j5', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'V5V13K03', busHint: 'KLINE', familyId: 'vaz_vs51', brand: 'vaz', bus: 'KLINE', euroClass: 'R83', throttle: 'mechanical' },
    { sw: 'I204DO57', busHint: 'KLINE', familyId: 'vaz_j72', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'A205DM53', busHint: 'KLINE', familyId: 'vaz_j72', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'I206DA02', busHint: 'KLINE', familyId: 'vaz_j72', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'B103EQ09', busHint: 'KLINE', familyId: 'vaz_b797', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'B174DR03', busHint: 'KLINE', familyId: 'vaz_b797', brand: 'vaz', bus: 'KLINE', euroClass: 'E3/E4', throttle: 'mechanical' },
    { sw: '22XC052S', busHint: 'KLINE', familyId: 'vaz_b797', brand: 'vaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: '22YB072S', busHint: 'KLINE', familyId: 'vaz_b797', brand: 'vaz', bus: 'KLINE', euroClass: 'E3/E4', throttle: 'mechanical' },
    { sw: 'I373DA02', busHint: 'KLINE', familyId: 'vaz_m73', brand: 'vaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'A302DB04', busHint: 'KLINE', familyId: 'vaz_m73', brand: 'vaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'I414DC03', busHint: 'KLINE', familyId: 'vaz_m74', brand: 'vaz', bus: 'KLINE', euroClass: 'E3', throttle: 'electronic' },
    { sw: 'I444CE06', busHint: 'KLINE', familyId: 'vaz_m74', brand: 'vaz', bus: 'KLINE', euroClass: 'E4', throttle: 'electronic' },
    { sw: 'I484DE06', busHint: 'KLINE', familyId: 'vaz_m74', brand: 'vaz', bus: 'KLINE', euroClass: 'E4', throttle: 'electronic' },
    { sw: 'I428RF09', busHint: 'KLINE', familyId: 'vaz_m74k', brand: 'vaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'I429RF02', busHint: 'KLINE', familyId: 'vaz_m74k', brand: 'vaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'I574DD02', busHint: 'KLINE', familyId: 'vaz_m75', brand: 'vaz', bus: 'KLINE', euroClass: 'E4', throttle: 'electronic' },
    { sw: 'B574DB03', busHint: 'KLINE', familyId: 'vaz_me1797', brand: 'vaz', bus: 'KLINE', euroClass: 'E4', throttle: 'electronic' },
    // ВАЗ CAN
    { sw: 'I444GG02', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz', bus: 'CAN', euroClass: 'E4', throttle: 'electronic' },
    { sw: 'I484GR15', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz', bus: 'CAN', euroClass: 'E4/E5', throttle: 'electronic' },
    { sw: 'I427DC03', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz', bus: 'CAN', euroClass: 'E4', throttle: 'electronic' },
    { sw: 'I475GBK4', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz', bus: 'CAN', euroClass: 'E4/E5', throttle: 'electronic' },
    { sw: 'I532GU03', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'I612GB02', busHint: 'CAN', familyId: 'vaz_m74_8', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'I812GA01', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'I975GA02', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'I674DC02', busHint: 'CAN', familyId: 'vaz_m75', brand: 'vaz', bus: 'CAN', euroClass: 'E4', throttle: 'electronic' },
    { sw: 'I765BH03', busHint: 'CAN', familyId: 'vaz_m86', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'I765GBA1', busHint: 'CAN', familyId: 'vaz_m86', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'I785VAA1', busHint: 'CAN', familyId: 'vaz_m86', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: '2123B4744S', busHint: 'CAN', familyId: 'vaz_me1797_can', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: '10SW005072', busHint: 'CAN', familyId: 'vaz_me1797_can', brand: 'vaz', bus: 'CAN', euroClass: 'E5', throttle: 'electronic' },
    { sw: 'EMS3120', busHint: 'CAN', familyId: 'vaz_ems31xx', brand: 'vaz', bus: 'CAN', euroClass: 'E4/E5', throttle: 'electronic' },
    { sw: 'S110140025A', busHint: 'CAN', familyId: 'vaz_ems31xx', brand: 'vaz', bus: 'CAN', euroClass: 'E3/E4', throttle: 'mechanical' },
    // ГАЗ / УАЗ / ЗАЗ
    { sw: 'V09NSS130020', busHint: 'KLINE', familyId: 'zaz_mikas76', brand: 'zaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'M114151GN293060', busHint: 'KLINE', familyId: 'mikas_10_3', brand: 'gaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'M114151SK133037', busHint: 'KLINE', familyId: 'mikas_10_3', brand: 'zaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: 'AEC 02.33.151', busHint: 'KLINE', familyId: 'mikas_10_3', brand: 'gaz', bus: 'KLINE', euroClass: 'E3', throttle: 'mechanical' },
    { sw: '0799_52', busHint: 'KLINE', familyId: 'mikas_11', brand: 'gaz', bus: 'KLINE', euroClass: 'E3', throttle: 'electronic' },
    { sw: '0800_07', busHint: 'KLINE', familyId: 'mikas_11', brand: 'gaz', bus: 'KLINE', euroClass: 'E2/E3', throttle: 'mechanical' },
    { sw: '822.3763000-01', busHint: 'KLINE', familyId: 'mikas_11', brand: 'uaz', bus: 'KLINE', euroClass: 'E2/E3', throttle: 'mechanical' },
    { sw: 'M11MT_061', busHint: 'KLINE', familyId: 'mikas_11', brand: 'gaz', bus: 'KLINE', euroClass: 'E2', throttle: 'mechanical' },
    { sw: 'VM35B292', busHint: 'KLINE', familyId: 'uaz_me1797_et', brand: 'uaz', bus: 'KLINE', euroClass: 'E3/E4', throttle: 'electronic' },
    // Старые Микас 5.4 / 7.1 / 7.2 / СОАТЭ -> KLINE_9600_RAW
    { sw: 'E0000580', busHint: 'KLINE', familyId: 'mikas_7_raw', brand: 'gaz', bus: 'KLINE_9600_RAW', euroClass: 'R83/E2', throttle: 'mechanical' },
    { sw: 'E0000629', busHint: 'KLINE', familyId: 'mikas_7_raw', brand: 'uaz', bus: 'KLINE_9600_RAW', euroClass: 'R83/E2', throttle: 'mechanical' },
    { sw: 'UWZDA442', busHint: 'KLINE', familyId: 'mikas_7_raw', brand: 'gaz', bus: 'KLINE_9600_RAW', euroClass: 'R83/E2', throttle: 'mechanical' },
    { sw: 'G2Z52Q10', busHint: 'KLINE', familyId: 'mikas_7_raw', brand: 'gaz', bus: 'KLINE_9600_RAW', euroClass: 'R83/E2', throttle: 'mechanical' }
  ];

  for (const c of firmwareCases) {
    const res = identifyEcuFirmware({ softwareId: c.sw, busHint: c.busHint });
    assert.ok(res, `Must identify softwareId ${c.sw}`);
    assert.strictEqual(res.familyId, c.familyId, `${c.sw}: familyId mismatch`);
    assert.strictEqual(res.brand, c.brand, `${c.sw}: brand mismatch`);
    assert.strictEqual(res.bus, c.bus, `${c.sw}: bus mismatch`);
    assert.strictEqual(res.euroClass, c.euroClass, `${c.sw}: euroClass mismatch`);
    assert.strictEqual(res.throttleType, c.throttle, `${c.sw}: throttleType mismatch`);
    assert.strictEqual(res.confidence, 'high', `${c.sw}: expected high confidence`);
  }

  // Уровень 2: каталожные номера ЭБУ (hardwareId) с confidence === 'medium'
  const hardwareCases = [
    { hw: '2111-1411020-61', familyId: 'vaz_j5', brand: 'vaz' },
    { hw: '2111-1411020-81', familyId: 'vaz_j72', brand: 'vaz' },
    { hw: '21114-1411020-12', familyId: 'vaz_m73', brand: 'vaz' },
    { hw: '21124-1411020-30', familyId: 'vaz_b797', brand: 'vaz' },
    { hw: '21126-1411020-31', familyId: 'vaz_m73', brand: 'vaz' },
    { hw: '11183-1411020-52', familyId: 'vaz_m74', brand: 'vaz' },
    { hw: '11186-1411020-22', familyId: 'vaz_m74_can', brand: 'vaz' },
    { hw: '21127-1411020-12', familyId: 'vaz_m74_can', brand: 'vaz' },
    { hw: '8450032583', familyId: 'vaz_m86', brand: 'vaz' },
    { hw: '241.3763000-31', familyId: 'mikas_7_raw', brand: 'gaz' }
  ];

  for (const h of hardwareCases) {
    const res = identifyEcuFirmware({ softwareId: 'CUSTOM_TUNED', hardwareId: h.hw });
    assert.ok(res, `Must identify hardwareId ${h.hw}`);
    assert.strictEqual(res.familyId, h.familyId, `${h.hw}: familyId mismatch`);
    assert.strictEqual(res.brand, h.brand, `${h.hw}: brand mismatch`);
    assert.strictEqual(res.confidence, 'medium', `${h.hw}: expected medium confidence`);
  }

  // Уровень 3: fallback по подсказке шины (confidence === 'low') и отсутствие ложных совпадений без fallback
  assert.strictEqual(identifyEcuFirmware({ softwareId: 'UNKNOWN_XYZ' }), null);
  const lowCan = identifyEcuFirmware({ softwareId: 'UNKNOWN_XYZ', busHint: 'CAN', fallbackByBus: true });
  assert.strictEqual(lowCan.familyId, 'vaz_m86');
  assert.strictEqual(lowCan.confidence, 'low');

  // Паспорт ЭБУ отображает метаданные распознанного блока из реестра
  const m86Match = identifyEcuFirmware({ softwareId: 'I765BH03', busHint: 'CAN' });
  const sections = buildEcuInfoSections({
    protocol: 'Итэлма М86 (CAN)',
    bus: 'CAN 11-bit (500 кбод)',
    vin: 'XTAGFL110J1234567',
    calibrationId: 'I765BH03',
    hardwareId: '8450032583',
    ecuName: m86Match.name,
    ecuMeta: m86Match
  });
  const classSec = sections.find((s) => s.title.includes('Определение блока управления'));
  assert.ok(classSec, 'Passport sections must include registry classification section');
  const flatRows = Object.fromEntries(classSec.rows);
  assert.strictEqual(flatRows['Марка'], 'ВАЗ / LADA');
  assert.strictEqual(flatRows['Экокласс'], 'Евро-5');
  assert.strictEqual(flatRows['Привод дросселя'], 'Электронная педаль газа');
});

// 84. Этап 2А: Модульный каталог DTC + декодер симптомов ISO 14229-1 (FTB 00..9F) + обратная совместимость
test('Stage 2A DTC catalog & ISO 14229-1 FTB decoder: context lookup, lazy SAE chunk, UDS FTB parsing, and backward compatibility', async () => {
  // 1) FTB декодер ISO 14229-1 Annex D (00..9F)
  assert.strictEqual(lookupFtbSymptom('00'), 'Без уточнения подтипа неисправности');
  assert.strictEqual(lookupFtbSymptom('11'), 'Короткое замыкание цепи на массу');
  assert.strictEqual(lookupFtbSymptom('12'), 'Короткое замыкание цепи на +12В (АКБ)');
  assert.strictEqual(lookupFtbSymptom('13'), 'Обрыв цепи');
  assert.strictEqual(lookupFtbSymptom('1C'), 'Напряжение цепи вне допустимого диапазона');
  assert.strictEqual(lookupFtbSymptom('0x29'), 'Недостоверное значение сигнала');
  assert.strictEqual(lookupFtbSymptom(0x41), 'Общая ошибка контрольной суммы (КС)');
  assert.strictEqual(lookupFtbSymptom('71'), 'Заклинивание исполнительного механизма');
  assert.strictEqual(lookupFtbSymptom('87'), 'Отсутствует сообщение на шине (тайм-аут)');
  assert.strictEqual(lookupFtbSymptom('98'), 'Перегрев компонента или системы');
  assert.strictEqual(lookupFtbSymptom('9F'), 'Нестабильная работа компонента');
  // Резервный подкод в 00..9F возвращает категорийный fallback; > 9F или мусор -> null
  assert.ok(lookupFtbSymptom('10')?.includes('ISO 14229-1'));
  assert.strictEqual(lookupFtbSymptom('FF'), null);
  assert.strictEqual(lookupFtbSymptom('ZZ'), null);

  // 2) Форматирование кода с симптомом FTB
  const formatted = formatDtcWithSymptom('P0102', '13', { system: 'engine', brand: 'vaz' });
  assert.ok(formatted.includes('ДМРВ') && formatted.includes('Обрыв цепи'), `Got: ${formatted}`);
  const formattedInline = lookupDtc('P0102-11', { system: 'engine', brand: 'vaz' });
  assert.ok(formattedInline.includes('Короткое замыкание цепи на массу'), `Got: ${formattedInline}`);

  // 3) Контекстный поиск по подсистемам (B1000 в SRS vs BCM, EPS, ABS, Climate, AMT, GAZ/Mikas)
  assert.ok(lookupDtc('B1000', { system: 'srs', brand: 'vaz' }).startsWith('SRS:'));
  assert.ok(lookupDtc('B1000', { system: 'bcm', brand: 'vaz' }).startsWith('ЦБКЭ:'));
  assert.ok(lookupDtc('C1002', { system: 'eps', brand: 'vaz' }).startsWith('ЭУР:'));
  assert.ok(lookupDtc('C0035', { system: 'abs', brand: 'vaz' }).startsWith('АБС:'));
  assert.ok(lookupDtc('B1210', { system: 'climate', brand: 'vaz' }).startsWith('Климат:'));
  assert.ok(lookupDtc('P0810', { system: 'amt', brand: 'vaz' }).startsWith('АМТ:'));
  assert.ok(lookupDtc('P1140', { system: 'engine', brand: 'gaz' }).includes('Микас'));

  // 4) Ленивая подгрузка расширенного SAE чанка (ensureDtcCatalogLoaded)
  const beforeLazy = lookupDtcDetail('P2279', { brand: 'generic' });
  assert.strictEqual(isExtendedDtcCatalogLoaded(), false);
  assert.strictEqual(beforeLazy.found, false);
  await ensureDtcCatalogLoaded();
  assert.strictEqual(isExtendedDtcCatalogLoaded(), true);
  const afterLazy = lookupDtcDetail('P2279', { brand: 'generic' });
  assert.strictEqual(afterLazy.found, true);
  assert.strictEqual(afterLazy.source, 'sae_extended');
  assert.ok(afterLazy.description.includes('подсос воздуха'), `Got: ${afterLazy.description}`);

  // 5) Обратная совместимость экспортов словарей
  assert.ok(ItelmaM73Protocol.DTC_DICTIONARY.P0300);
  assert.ok(OBD2_DTC_DICTIONARY.P0420);
  assert.ok(Obd2Protocol.OBD2_DTC_DICTIONARY.U0100);
  assert.ok(VAZ_BODY_DTC_DICT.C1001);

  // 6) Декодирование UDS 19 02 с FTB в Obd2Protocol.readUdsDtcs()
  const elmUds = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === '190209') {
      // 59 02 FF | 01 02 13 09 (P0102-13, active+confirmed)
      return '7E8 07 59 02 FF 01 02 13 09';
    }
    return 'OK';
  });
  const obd = new Obd2Protocol(elmUds, {
    id: 'vaz_m86',
    name: 'Итэлма М86',
    enableUdsScan: true,
    udsEcus: [{ tx: '7E0', rx: '7E8', name: 'Двигатель ВАЗ (М86)' }]
  });
  obd.busFormat = 'CAN_11BIT';
  const udsDtcs = await obd.readUdsDtcs();
  assert.strictEqual(udsDtcs.length, 1);
  assert.strictEqual(udsDtcs[0].code, 'P0102-13');
  assert.strictEqual(udsDtcs[0].ftbHex, '13');
  assert.strictEqual(udsDtcs[0].ftbSymptom, 'Обрыв цепи');
  assert.ok(udsDtcs[0].desc.includes('Обрыв цепи'), `Got: ${udsDtcs[0].desc}`);
});

// 86. Этап 2Б: Валидация 5 модулей оффлайн-базы DTC, поиск по всем модулям и разрешение коллизий C1xxx/B1xxx
test('Stage 2B DTC catalog: key integrity across all 5 modules, multi-module lookup, and collision resolution', async () => {
  await ensureDtcCatalogLoaded();
  assert.strictEqual(isExtendedDtcCatalogLoaded(), true);

  const [vazPowertrain, vazBodyChassis, saeP0, saeP2P3, saeCbu] = await Promise.all([
    import('../src/core/dtc-catalog/vaz-powertrain.ts'),
    import('../src/core/dtc-catalog/vaz-body-chassis.ts'),
    import('../src/core/dtc-catalog/sae-p0.ts'),
    import('../src/core/dtc-catalog/sae-p2-p3.ts'),
    import('../src/core/dtc-catalog/sae-c-b-u.ts')
  ]);

  const DTC_KEY_RE = /^[PCBU][0-3][0-9A-F]{3}$/;
  const namedDicts = [
    ['M73_DTC_DICTIONARY', vazPowertrain.M73_DTC_DICTIONARY],
    ['VAZ_ENGINE_EXTRA_DTC_DICT', vazPowertrain.VAZ_ENGINE_EXTRA_DTC_DICT],
    ['VAZ_POWERTRAIN_DTC_DICT', vazPowertrain.VAZ_POWERTRAIN_DTC_DICT],
    ['GAZ_UAZ_ZAZ_DTC_DICT', vazPowertrain.GAZ_UAZ_ZAZ_DTC_DICT],
    ['VAZ_ABS_DTC_DICT', vazBodyChassis.VAZ_ABS_DTC_DICT],
    ['VAZ_EPS_DTC_DICT', vazBodyChassis.VAZ_EPS_DTC_DICT],
    ['VAZ_SRS_DTC_DICT', vazBodyChassis.VAZ_SRS_DTC_DICT],
    ['VAZ_BCM_DTC_DICT', vazBodyChassis.VAZ_BCM_DTC_DICT],
    ['VAZ_BCM_CAN_DTC_DICT', vazBodyChassis.VAZ_BCM_CAN_DTC_DICT],
    ['VAZ_CLIMATE_DTC_DICT', vazBodyChassis.VAZ_CLIMATE_DTC_DICT],
    ['VAZ_AMT_DTC_DICT', vazBodyChassis.VAZ_AMT_DTC_DICT],
    ['VAZ_BODY_DTC_DICT', vazBodyChassis.VAZ_BODY_DTC_DICT],
    ['SAE_P0_DTC_DICT', saeP0.SAE_P0_DTC_DICT],
    ['SAE_P2_P3_DTC_DICT', saeP2P3.SAE_P2_P3_DTC_DICT],
    ['SAE_C_B_U_DTC_DICT', saeCbu.SAE_C_B_U_DTC_DICT]
  ];

  // 1) Проверка целостности ключей и непустых описаний во всех 5 модулях
  for (const [name, dict] of namedDicts) {
    const entries = Object.entries(dict);
    assert.ok(entries.length > 0, `Dictionary ${name} must not be empty`);
    for (const [key, val] of entries) {
      assert.match(key, DTC_KEY_RE, `Invalid DTC key "${key}" in ${name}`);
      assert.strictEqual(typeof val, 'string', `Non-string description for ${key} in ${name}`);
      assert.ok(val.trim().length >= 8, `Too short/empty description for ${key} in ${name}: "${val}"`);
      assert.strictEqual(val, val.trim(), `Leading/trailing whitespace for ${key} in ${name}`);
    }
  }

  // 2) Поиск кодов из всех 5 модулей
  // Модуль 1: vaz-powertrain.ts (ВАЗ P11xx-P17xx + Микас)
  for (const code of ['P1102', 'P1301', 'P1425', 'P1509', 'P1578', 'P1602', 'P1640', 'P1700']) {
    const res = lookupDtcDetail(code, { system: 'engine', brand: 'vaz' });
    assert.strictEqual(res.found, true, `Expected VAZ powertrain code ${code} to be found`);
    assert.strictEqual(res.source, 'vaz_engine');
  }
  const mikasRes = lookupDtcDetail('P1630', { system: 'engine', brand: 'gaz' });
  assert.strictEqual(mikasRes.found, true);
  assert.strictEqual(mikasRes.source, 'brand');
  assert.ok(mikasRes.description.includes('Микас'), `Got: ${mikasRes.description}`);

  // Модуль 2: vaz-body-chassis.ts (все подсистемы)
  assert.strictEqual(lookupDtcDetail('C1095', { system: 'abs', brand: 'vaz' }).source, 'system');
  assert.strictEqual(lookupDtcDetail('C1604', { system: 'eps', brand: 'vaz' }).source, 'system');
  assert.strictEqual(lookupDtcDetail('B1004', { system: 'srs', brand: 'vaz' }).source, 'system');
  assert.strictEqual(lookupDtcDetail('B1075', { system: 'bcm', brand: 'vaz' }).source, 'system');
  assert.strictEqual(lookupDtcDetail('B1310', { system: 'climate', brand: 'vaz' }).source, 'system');
  assert.strictEqual(lookupDtcDetail('P0949', { system: 'amt', brand: 'vaz' }).source, 'system');

  // Модуль 3: sae-p0.ts (P00xx-P09xx)
  for (const code of ['P0001', 'P0125', 'P0298', 'P0315', 'P0496', 'P0597', 'P0688', 'P0780', 'P0868', 'P0944']) {
    const res = lookupDtcDetail(code, { brand: 'generic' });
    assert.strictEqual(res.found, true, `Expected SAE P0 code ${code} to be found`);
    assert.strictEqual(res.source, 'sae_extended');
  }

  // Модуль 4: sae-p2-p3.ts (P2000-P2999, P3000-P3499)
  for (const code of ['P2002', 'P2111', 'P2279', 'P2300', 'P242F', 'P2563', 'P2600', 'P2714', 'P3000', 'P3401']) {
    const res = lookupDtcDetail(code, { brand: 'generic' });
    assert.strictEqual(res.found, true, `Expected SAE P2/P3 code ${code} to be found`);
    assert.strictEqual(res.source, 'sae_extended');
  }

  // Модуль 5: sae-c-b-u.ts (C0xxx, B0xxx, U0xxx, U1xxx)
  for (const code of ['C0077', 'C0750', 'B00D2', 'B0126', 'U0009', 'U0131', 'U0415', 'U1004', 'U1008', 'U1702']) {
    const res = lookupDtcDetail(code, { brand: 'generic' });
    assert.strictEqual(res.found, true, `Expected SAE C/B/U code ${code} to be found`);
    assert.strictEqual(res.source, 'sae_extended');
  }

  // 3) Контекстное разрешение коллизий: один и тот же C1xxx / B1xxx в разных блоках
  for (const code of ['C1001', 'C1002', 'C1011', 'C1021', 'C1050']) {
    const absText = lookupDtc(code, { system: 'abs', brand: 'vaz' });
    const epsText = lookupDtc(code, { system: 'eps', brand: 'vaz' });
    assert.ok(absText.startsWith('АБС:'), `Expected ABS prefix for ${code}, got: ${absText}`);
    assert.ok(epsText.startsWith('ЭУР:'), `Expected EPS prefix for ${code}, got: ${epsText}`);
    assert.notStrictEqual(absText, epsText);
  }

  for (const code of ['B1000', 'B1001', 'B1002']) {
    const srsText = lookupDtc(code, { system: 'srs', brand: 'vaz' });
    const bcmText = lookupDtc(code, { system: 'bcm', brand: 'vaz' });
    const climateText = lookupDtc(code, { system: 'climate', brand: 'vaz' });
    assert.ok(srsText.startsWith('SRS:'), `Expected SRS prefix for ${code}, got: ${srsText}`);
    assert.ok(bcmText.startsWith('ЦБКЭ:'), `Expected BCM prefix for ${code}, got: ${bcmText}`);
    assert.ok(climateText.startsWith('Климат:'), `Expected Climate prefix for ${code}, got: ${climateText}`);
  }

  for (const code of ['B1010', 'B1015', 'B1020']) {
    const srsText = lookupDtc(code, { system: 'srs', brand: 'vaz' });
    const bcmText = lookupDtc(code, { system: 'bcm', brand: 'vaz' });
    assert.ok(srsText.startsWith('SRS:'), `Expected SRS prefix for ${code}, got: ${srsText}`);
    assert.ok(bcmText.startsWith('ЦБКЭ:'), `Expected BCM prefix for ${code}, got: ${bcmText}`);
    assert.notStrictEqual(srsText, bcmText);
  }

  // Изоляция подсистем: код, существующий только в ЭУР (C1055), не подмешивается в АБС
  const isolatedAbs = lookupDtcDetail('C1055', { system: 'abs', brand: 'vaz' });
  assert.strictEqual(isolatedAbs.found, false);
  assert.strictEqual(isolatedAbs.source, 'fallback');
  assert.ok(!isolatedAbs.description.startsWith('ЭУР:'));
});

// Этап 3: VazExtendedProtocol — авто-фолбэк AT H1, <DATA ERROR, STOPPED, AT BI и опции связи
test('Stage 3: VazExtendedProtocol supports AT H1 fallback, KWP checksum validation, STOPPED retry, and ELM options (AT BI / AT S1 / AT ST)', async () => {
  const buildHeadered = (payloadHex, { longHeader = false, leadingFf = false, corruptCs = false, dataError = false } = {}) => {
    const bytes = new Uint8Array(payloadHex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Number.parseInt(payloadHex.slice(i * 2, i * 2 + 2), 16);
    }
    const hdr = longHeader ? [0x80, 0xf1, 0x10, bytes.length] : [0x80 + bytes.length, 0xf1, 0x10];
    const body = new Uint8Array(hdr.length + bytes.length);
    body.set(hdr, 0);
    body.set(bytes, hdr.length);
    let cs = computeKwpChecksum(body);
    if (corruptCs) cs = (cs ^ 0x55) & 0xff;
    const out = new Uint8Array((leadingFf ? 1 : 0) + body.length + 1);
    let off = 0;
    if (leadingFf) out[off++] = 0xff;
    out.set(body, off);
    out[off + body.length] = cs;
    const hex = Array.from(out, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    return dataError ? `${hex} <DATA ERROR` : hex;
  };

  // Эталонный 38-байтный payload кадра 61 01 Январь 7.2
  const j72Bytes = new Array(38).fill(0);
  j72Bytes[0] = 0x61;
  j72Bytes[1] = 0x01;
  j72Bytes[10] = 128; // temp = 88°C
  j72Bytes[13] = 22;  // rpm = 880
  j72Bytes[20] = 176; // voltage = 5.2 + 176*0.05 = 14.0V
  const j72PayloadHex = j72Bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

  try {
    setActiveElmOptions({
      atstMode: '96',
      adaptiveTiming: false,
      spacesInResponse: true,
      interCommandDelayMs: 0,
      bypassKlineInit: true
    });

    const sent = [];
    const logs = [];
    let pollStep = 0;
    let dtcStep = 0;

    const elm = makeFakeElm((cmd) => {
      sent.push(cmd);
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATBI') return 'OK';
      if (up === '81') return 'C1 EF 8F';
      if (up === '1A91') return `5A91${Buffer.from('I204DO57').toString('hex').toUpperCase()}`;
      if (up === '2101') {
        pollStep++;
        if (pollStep <= 2) return '99 AA BB CC DD'; // 2 рассинхрона подряд -> AT H1
        if (pollStep === 3) {
          return buildHeadered(j72PayloadHex, { longHeader: false, leadingFf: true, dataError: true });
        }
        return buildHeadered(j72PayloadHex, { longHeader: false, corruptCs: true });
      }
      if (up === '1800FF00') {
        dtcStep++;
        if (dtcStep === 1) return 'STOPPED';
        return buildHeadered('5801030260', { longHeader: false, leadingFf: true });
      }
      return 'OK';
    });
    elm.onLog = (type, msg, meta) => logs.push({ type, msg, meta });

    const vaz = new VazExtendedProtocol(elm, { id: 'vaz_j72', ecuFamily: 'vaz_j72' });
    vaz.delay = async () => {};
    await vaz.initEcu();

    assert.ok(sent.includes('AT S1'), 'VazExtendedProtocol must honor spacesInResponse=true (AT S1)');
    assert.ok(sent.includes('AT BI') && sent.includes('81'), 'VazExtendedProtocol must use AT BI + 81 when bypassKlineInit=true');
    assert.ok(!sent.includes('AT FI'), 'VazExtendedProtocol must not send AT FI when bypassKlineInit=true');
    assert.ok(sent.includes('AT AT 0') && sent.includes('AT ST 96'), 'VazExtendedProtocol must apply AT AT 0 + AT ST 96');

    // 2 рассинхрона подряд -> AT H1 + запись KWP_ATH1_FALLBACK
    assert.strictEqual(await vaz.pollCycle(), null);
    assert.strictEqual(vaz._headersFallbackActive, false);
    assert.strictEqual(await vaz.pollCycle(), null);
    assert.strictEqual(vaz._headersFallbackActive, true);
    assert.ok(sent.includes('AT H1'), 'VazExtendedProtocol must enable AT H1 after 2 desync responses');
    assert.ok(logs.some((e) => e.msg.includes('KWP_ATH1_FALLBACK')));

    // 3-й опрос: валидный кадр с заголовком 8x + FF + <DATA ERROR -> успешный парсинг
    const goodData = await vaz.pollCycle();
    assert.ok(goodData, 'Headered J7.2 frame with valid checksum must parse');
    assert.strictEqual(goodData.rpm, 880);
    assert.strictEqual(goodData.temp, 88);

    // 4-й опрос: битая КС -> null
    assert.strictEqual(await vaz.pollCycle(), null, 'Corrupted checksum frame must be rejected');

    // readDtcCodes: мягкий повтор после STOPPED + сохранение AT H1 в restoreBusConfig
    sent.length = 0;
    const dtcs = await vaz.readDtcCodes();
    assert.strictEqual(dtcStep, 2, 'VazExtendedProtocol readDtcCodes must retry after STOPPED');
    assert.strictEqual(dtcs.length, 1);
    assert.strictEqual(dtcs[0].code, 'P0302');
    assert.ok(sent.includes('AT H1'), 'restoreBusConfig after readDtcCodes must keep AT H1');
    assert.ok(sent.includes('AT AT 0') && sent.includes('AT ST 96'), 'restoreBusConfig must preserve custom AT AT/AT ST');
  } finally {
    resetActiveElmOptions();
  }
});

/** Вспомогательный упаковщик произвольного UDS payload в многокадровый CAN 11-bit ISO-TP (AT H1, 7E8). */
function encodeCan11IsoTp(payloadBytes, canId = '7E8') {
  const bytes = Array.from(payloadBytes, (b) => b & 0xff);
  const toHex = (arr) => arr.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  if (bytes.length <= 7) {
    return `${canId} ${toHex([bytes.length, ...bytes])}`;
  }
  const len = bytes.length;
  const lines = [];
  const ff0 = 0x10 | ((len >> 8) & 0x0f);
  const ff1 = len & 0xff;
  lines.push(`${canId} ${toHex([ff0, ff1, ...bytes.slice(0, 6)])}`);
  let pos = 6;
  let seq = 1;
  while (pos < len) {
    const chunk = bytes.slice(pos, pos + 7);
    lines.push(`${canId} ${toHex([0x20 | (seq & 0x0f), ...chunk])}`);
    pos += 7;
    seq = (seq + 1) & 0x0f;
  }
  return lines.join('\r\n');
}

/** Собирает эталонный кадр 62 00 01 (67 байт: 62 00 01 + 64 байт данных М74 CAN / MAP). */
function buildSample620001Bytes({ rpm = 840, speed = 0, mapKpa = 99.5, baroKpa = 100.0 } = {}) {
  // bytes[0] = 0x62; p = bytes.subarray(1) -> p[0]=0x00, p[1]=0x01, p[2..65]=данные
  const bytes = new Uint8Array(67);
  bytes[0] = 0x62;
  bytes[1] = 0x00;
  bytes[2] = 0x01;
  const p = bytes.subarray(1);
  p[2] = 2; // dtcCount = 2
  p[3] = 141; // voltage = 14.1 V
  const rawTemp = Math.round((90 + 48) / 0.75); // 184 -> 90.0 C
  p[4] = (rawTemp >> 8) & 0xff;
  p[5] = rawTemp & 0xff;
  const rawRpm = Math.round(rpm / 0.25);
  p[6] = (rawRpm >> 8) & 0xff;
  p[7] = rawRpm & 0xff;
  p[8] = Math.round(speed / 1.25);
  p[9] = 16; // spark = 12.0 deg
  p[10] = 0x02;
  p[11] = 0x58; // injTime = 600 * 0.00634 = 3.80 ms
  const rawThr = Math.round((4.5 * 4096) / 100);
  p[12] = (rawThr >> 8) & 0xff;
  p[13] = rawThr & 0xff;
  const rawPedal = Math.round((12.5 * 65536) / 100);
  p[14] = (rawPedal >> 8) & 0xff;
  p[15] = rawPedal & 0xff;
  p[18] = 0x00;
  p[19] = 0x69; // maf = 105 / 10 = 10.5 kg/h (OpenDiag param_129)
  p[20] = 128; // targetLambda = 1.000
  p[21] = 90; // o2Volt = 0.45 V
  p[23] = 130; // o2Volt2 = 0.65 V
  p[24] = 0x80;
  p[25] = 0x00; // lambdaCorr = 1.000
  p[29] = 0x80;
  p[30] = 0x00; // multAdapt = 1.000
  p[33] = 0x01;
  p[34] = 0x90; // fuelRate = 400 * 0.00215 = 0.86 l/h
  p[35] = 96; // intakeTemp = 96 * 0.75 - 48 = 24.0 C
  p[40] = 4; // sparkRetard = 3.0 deg
  p[41] = 84; // idleTarget = 840 rpm
  p[44] = 0x00;
  p[45] = 0x69; // throttleAirLeak = 10.5 kg/h (OpenDiag param_220)
  p[53] = 0x41; // fuelPump (0x01) + fan1 (0x40)
  p[54] = 0x19; // idle (0x01) + o2Ready (0x08) + lambda (0x10)
  const rawMap = Math.round(mapKpa * 16);
  p[62] = (rawMap >> 8) & 0xff;
  p[63] = rawMap & 0xff;
  const rawBaro = Math.round(baroKpa * 16);
  p[64] = (rawBaro >> 8) & 0xff;
  p[65] = rawBaro & 0xff;
  return bytes;
}

// Этап 4: Нативный ВАЗ CAN UDS (22 00 01/02/03/05/07, 19 02 FF с FTB, 14 FF FF FF, fallback на Obd2Protocol, ИМ и safety-блокировки)
test('Stage 4: VazCanUdsProtocol multi-frame ISO-TP 62 00 01/02/03/05/07, ADC evaluation without HFM5 false danger, UDS 59 02 FTB, fallback to OBD2, IM & safety locks', async () => {
  // 1) Профиль M74 CAN (MAP) присутствует в BUILTIN_PROFILES
  assert.ok(
    BUILTIN_PROFILES.some((p) => p.id === 'vaz_m74_can_map' && p.ecuFamily === 'vaz_m74_can_map'),
    'BUILTIN_PROFILES must include explicit vaz_m74_can_map profile'
  );

  // 2) Многокадровые ISO-TP ответы для 22 00 01 (MAP), 22 00 02 (пропуски), 22 00 03 (АЦП), 22 00 05 (регистратор), 22 00 07 (е-газ/отскоки), 19 02 FF (FTB)
  const frame01Idle = encodeCan11IsoTp(buildSample620001Bytes({ rpm: 840, speed: 0, mapKpa: 36.5, baroKpa: 100.0 }));
  const frame01Stopped = encodeCan11IsoTp(buildSample620001Bytes({ rpm: 0, speed: 0, mapKpa: 99.5, baroKpa: 100.0 }));
  const frame01Moving = encodeCan11IsoTp(buildSample620001Bytes({ rpm: 2400, speed: 45, mapKpa: 65.0, baroKpa: 100.0 }));

  const bytes02 = new Uint8Array(55);
  bytes02[0] = 0x62; bytes02[1] = 0x00; bytes02[2] = 0x02;
  const p02 = bytes02.subarray(1);
  p02[35] = 2; // cyl1 = 2
  p02[37] = 5; // cyl2 = 5
  p02[39] = 0; // cyl3 = 0
  p02[41] = 1; // cyl4 = 1
  p02[43] = 8; // total = 8
  const frame02 = encodeCan11IsoTp(bytes02);

  const bytes03 = new Uint8Array(26);
  bytes03[0] = 0x62; bytes03[1] = 0x00; bytes03[2] = 0x03;
  const p03 = bytes03.subarray(1);
  p03[2] = Math.round(12.6 * 10.616); // АКБ ~12.6 В
  p03[3] = Math.round((2.4 * 256) / 5); // ДТОЖ 2.4 В
  p03[4] = Math.round((2.6 * 256) / 5); // ДТВ 2.6 В
  const rawMapAdc = Math.round((4.0 * 1023) / 5); // ДАД в покое 4.00 В! (HFM5 М73 дал бы danger!)
  p03[5] = (rawMapAdc >> 8) & 0xff;
  p03[6] = rawMapAdc & 0xff;
  const rawTps1 = Math.round((0.72 * 1024) / 1.25); // E-Gas 0.72 В (тросовый М73 дал бы warn!)
  p03[7] = (rawTps1 >> 8) & 0xff;
  p03[8] = rawTps1 & 0xff;
  const rawTps2 = Math.round((4.28 * 1024) / 1.25);
  p03[9] = (rawTps2 >> 8) & 0xff;
  p03[10] = rawTps2 & 0xff;
  const rawPedal1 = Math.round(0.75 * 310.3);
  p03[11] = (rawPedal1 >> 8) & 0xff;
  p03[12] = rawPedal1 & 0xff;
  const rawPedal2 = Math.round(0.38 * 310.3);
  p03[13] = (rawPedal2 >> 8) & 0xff;
  p03[14] = rawPedal2 & 0xff;
  p03[15] = Math.round(0.45 / 0.025); // ДК1 = 0.45 В
  p03[17] = 6; // o2Resist1 = 12 Ом
  p03[18] = Math.round(0.45 / 0.025); // ДК2 = 0.45 В
  p03[20] = 7; // o2Resist2 = 14 Ом
  const rawKnock = Math.round(2.5 * 13107);
  p03[21] = (rawKnock >> 8) & 0xff;
  p03[22] = rawKnock & 0xff;
  p03[23] = Math.round(12.2 / 0.0942); // adcFanMidpointV
  const frame03 = encodeCan11IsoTp(bytes03);

  // Регистратор 62 00 05 (OpenDiag j72 schema: 19..28 manufactureDate, 29..35 sparePartCode, 36..42 engineSerial)
  const bytes05 = new Uint8Array(83);
  bytes05[0] = 0x62; bytes05[1] = 0x00; bytes05[2] = 0x05;
  const p05 = bytes05.subarray(1);
  Buffer.from('XTA219010E0123456').copy(Buffer.from(p05.buffer, p05.byteOffset + 2, 17));
  Buffer.from('2015-04-10').copy(Buffer.from(p05.buffer, p05.byteOffset + 19, 10));
  Buffer.from('I445GBK').copy(Buffer.from(p05.buffer, p05.byteOffset + 29, 7));
  Buffer.from('11186  ').copy(Buffer.from(p05.buffer, p05.byteOffset + 36, 7));
  // totalMileage = 12345.6 km -> raw 123456 = 0x0001E240 (LE: 40 E2 01 00)
  p05[43] = 0x40; p05[44] = 0xe2; p05[45] = 0x01; p05[46] = 0x00;
  // totalFuel = 987.65 L -> raw 98765 = 0x000181CD (LE: CD 81 01 00)
  p05[47] = 0xcd; p05[48] = 0x81; p05[49] = 0x01; p05[50] = 0x00;
  // totalEngineTime = 5000 min -> 0x00001388 (LE: 88 13 00 00)
  p05[51] = 0x88; p05[52] = 0x13; p05[53] = 0x00; p05[54] = 0x00;
  p05[55] = 0x03; p05[56] = 0x00; // overheat = 3 min
  p05[61] = 0x20; p05[62] = 0x03; // engineStarts = 800
  p05[81] = 0x01; // recorderActive = true
  const frame05 = encodeCan11IsoTp(bytes05);

  // Кадр 62 00 07 (каналы е-газ + отскоки УОЗ)
  const bytes07 = new Uint8Array(33);
  bytes07[0] = 0x62; bytes07[1] = 0x00; bytes07[2] = 0x07;
  const p07 = bytes07.subarray(1);
  const eg1 = Math.round(0.75 * 13107);
  p07[18] = (eg1 >> 8) & 0xff; p07[19] = eg1 & 0xff;
  p07[26] = 2; // 1.5 deg
  p07[27] = 6; // 4.5 deg
  const frame07 = encodeCan11IsoTp(bytes07);

  // UDS DTC 59 02 FF: P0102-13 (активная, MIL 0x89) и P0302-00 (подтверждённая 0x08)
  const dtcPayload = new Uint8Array([0x59, 0x02, 0xff, 0x01, 0x02, 0x13, 0x89, 0x03, 0x02, 0x00, 0x08]);
  const frame5902 = encodeCan11IsoTp(dtcPayload);

  const sent = [];
  let mode01State = 'idle'; // 'idle' | 'stopped' | 'moving'
  let reject2F = false;
  const elmCan = makeFakeElm((cmd) => {
    sent.push(cmd);
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === '220091') return encodeCan11IsoTp(new Uint8Array([0x62, 0x00, 0x91, ...Buffer.from('I445GBK2')]));
    if (up === '220001') {
      if (mode01State === 'stopped') return frame01Stopped;
      if (mode01State === 'moving') return frame01Moving;
      return frame01Idle;
    }
    if (up === '220002') return frame02;
    if (up === '220003') return frame03;
    if (up === '220005') return frame05;
    if (up === '220007') return frame07;
    if (up === '1902FF') return frame5902;
    if (up === '14FFFFFF') return '7E8 01 54';
    if (up === '3E00') return '7E8 02 7E 00';
    if (up === '1101') return '7E8 02 51 01';
    if (up === '1190') return '7E8 02 51 90';
    if (up.startsWith('2F00')) {
      if (reject2F) return '7E8 03 7F 2F 11';
      return `7E8 04 6F 00 ${up.slice(4, 6)} ${up.slice(6, 8)}`;
    }
    if (up.startsWith('30')) {
      return `7E8 03 70 ${up.slice(2, 4)} ${up.slice(4, 6)}`;
    }
    return 'OK';
  });

  const vaz = new VazExtendedProtocol(elmCan, {
    id: 'vaz_m74_can',
    name: 'Итэлма М74 CAN / М74.5',
    ecuFamily: 'vaz_m74_can'
  });
  vaz.delay = async () => {};
  await vaz.initEcu();

  // Проверка явного Flow Control и активации нативного UDS + автодетекта MAP
  assert.ok(sent.includes('AT SP 6') && sent.includes('AT D0'));
  assert.ok(sent.includes('AT FCSH 7E0') && sent.includes('AT FCSD 30 00 01') && sent.includes('AT FCSM 1'));
  assert.ok(sent.includes('AT CRA 7E8') && sent.includes('AT CAF 1'));
  assert.strictEqual(vaz._canDelegate.nativeUdsActive, true);
  assert.strictEqual(vaz._canDelegate.isMapVariant, true, 'Must autodetect MAP variant from 62 00 01 bytes 62..63');
  assert.strictEqual(vaz.capabilities.adc, true);
  assert.strictEqual(vaz.capabilities.actuators, true);
  assert.strictEqual(vaz.capabilities.regulators, true);
  assert.strictEqual(vaz.capabilities.resetWithInit, true);
  assert.strictEqual(vaz.capabilities.recorder2105, true);

  // Проверка телеметрии 62 00 01 + 62 00 02 (на 4-м цикле) + 62 00 07 (на 6-м цикле)
  let d = await vaz.pollCycle();
  assert.strictEqual(d.rpm, 840);
  assert.strictEqual(d.temp, 90);
  assert.strictEqual(d.voltage, 14.1);
  assert.strictEqual(d.spark, 12);
  assert.strictEqual(d.injTime, 3.8);
  assert.strictEqual(d.mapKpa, 36.5);
  assert.strictEqual(d.baroKpa, 100);
  assert.strictEqual(d.boostKpa, -63.5);
  assert.strictEqual(d.o2Volt, 0.45);
  assert.strictEqual(d.o2Volt2, 0.65);
  assert.strictEqual(d.flags.idle, true);
  assert.strictEqual(d.flags.fuelPump, true);
  assert.strictEqual(d.flags.fan1, true);
  assert.strictEqual(d.flags.lambda, true);
  assert.strictEqual(d.flags.o2Ready, true);
  assert.strictEqual(d.customSensors.pedalPos, 12.5);

  for (let i = 0; i < 5; i++) d = await vaz.pollCycle();
  assert.strictEqual(d.misfires.cyl1, 2);
  assert.strictEqual(d.misfires.cyl2, 5);
  assert.strictEqual(d.misfires.cyl4, 1);
  assert.strictEqual(d.misfires.total, 8);
  assert.strictEqual(d.customSensors.sparkRetardCyl2, 4.5);

  // Проверка АЦП 62 00 03 + отсутствие ложных вердиктов от evaluator HFM5 М73
  mode01State = 'stopped';
  await vaz.pollCycle();
  const adcFrame = await vaz.pollAdcCycle();
  assert.ok(adcFrame);
  assert.ok(Math.abs(adcFrame.adc.maf - 4.0) < 0.02, `Expected MAP ADC ~4.0V, got ${adcFrame.adc.maf}`);
  assert.ok(Math.abs(adcFrame.adc.tps - 0.72) < 0.02, `Expected E-Gas TPS1 ~0.72V, got ${adcFrame.adc.tps}`);
  assert.strictEqual(adcFrame.adc.o2Resist1, 12);

  const canEval = evaluateAdcHealth({
    adc: adcFrame.adc,
    latestData: adcFrame,
    lastFrame2101At: Date.now(),
    adcProfile: vaz.getAdcProfile()
  });
  assert.strictEqual(canEval.channels.maf.status, 'ok', 'MAP 4.0V at rest must be OK (no HFM5 false danger)');
  assert.strictEqual(canEval.channels.tps.status, 'ok', 'E-Gas 0.72V must be OK (no cable throttle false warn)');
  assert.strictEqual(canEval.summary.countDanger, 0);

  // Для контраста: тот же кадр через HFM5 М73 выдал бы danger по maf
  const m73Eval = evaluateAdcHealth({
    adc: adcFrame.adc,
    latestData: adcFrame,
    lastFrame2101At: Date.now(),
    adcProfile: 'm73_hfm5'
  });
  assert.strictEqual(m73Eval.channels.maf.status, 'danger');

  // Проверка регистратора 62 00 05 -> паспорт ЭБУ
  const ecuInfo = await vaz.readEcuInfo();
  assert.strictEqual(ecuInfo.vin, 'XTA219010E0123456');
  assert.strictEqual(ecuInfo.recorder.engineCode, '11186');
  assert.strictEqual(ecuInfo.recorder.totalMileageKm, 12345.6);
  assert.strictEqual(ecuInfo.recorder.totalFuelLiters, 987.65);
  assert.strictEqual(ecuInfo.recorder.totalEngineTimeMin, 5000);
  assert.strictEqual(ecuInfo.recorder.engineStartsCount, 800);
  assert.strictEqual(ecuInfo.recorder.recorderActive, true);
  const passportSections = buildEcuInfoSections(ecuInfo);
  assert.ok(passportSections.some((s) => /Бортовой регистратор/i.test(s.title)));

  // Проверка UDS DTC 19 02 FF -> 59 02 с FTB-симптомом и сброс 14 FF FF FF
  const dtcs = await vaz.readDtcCodes();
  assert.strictEqual(dtcs.length, 2);
  assert.strictEqual(dtcs[0].code, 'P0102-13');
  assert.strictEqual(dtcs[0].ftbHex, '13');
  assert.ok(dtcs[0].ftbSymptom && /обрыв/i.test(dtcs[0].ftbSymptom));
  assert.strictEqual(dtcs[0].isActive, true);
  assert.strictEqual(dtcs[1].code, 'P0302');
  assert.strictEqual(await vaz.clearDtcCodes(), true);

  // Проверка safety-блокировок ИМ и сбросов при speed > 0 и rpm > 0
  mode01State = 'moving';
  await assert.rejects(() => vaz.runActuatorTest('fan1_on'), /движении|скорость/i);
  await assert.rejects(() => vaz.setActuatorSetpoint('42', 90), /движении|скорость/i);
  await assert.rejects(() => vaz.resetController(), /заблокирован|0 км\/ч/i);
  await assert.rejects(() => vaz.resetWithInit(), /заблокирован|0 км\/ч/i);

  mode01State = 'idle'; // rpm = 840, speed = 0
  await assert.rejects(() => vaz.runActuatorTest('pump_on'), /двигатель работает|заглушен/i);
  await assert.rejects(() => vaz.resetController(), /0 об\/мин|заглушен/i);
  await assert.rejects(() => vaz.resetWithInit(), /0 об\/мин|заглушен/i);

  // На заведённом на стоянке вентилятор разрешён!
  assert.strictEqual(await vaz.runActuatorTest('fan1_on'), true);

  // На заглушенном на стоянке (speed===0 && rpm===0) разрешены бензонасос, раздельные сбросы 11 01 и 11 90
  mode01State = 'stopped';
  sent.length = 0;
  assert.strictEqual(await vaz.runActuatorTest('pump_on'), true);
  assert.ok(sent.includes('2F000906FF') && sent.includes('2F00090600') && sent.includes('2F000900'));

  sent.length = 0;
  assert.strictEqual(await vaz.resetController(), 'ok');
  assert.ok(sent.includes('1101') && !sent.includes('1190'));

  sent.length = 0;
  assert.strictEqual(await vaz.resetWithInit(), 'ok');
  assert.ok(sent.includes('1190') && !sent.includes('1101'));

  // Авто-fallback IOControl с 2F 00 на 30 <ID> при 7F 2F 11
  reject2F = true;
  const uds30 = new VazCanUdsProtocol(elmCan, { ecuFamily: 'vaz_m74_can' });
  uds30.delay = async () => {};
  await uds30.initEcu();
  sent.length = 0;
  assert.strictEqual(await uds30.setActuatorSetpoint('42', 90), true);
  assert.strictEqual(uds30.ioControlPrefix, '30');
  assert.ok(sent.includes('3042075A'));

  // Каталоги ИМ по семействам (М73 vs М74 CAN vs ВАЗ ME17.9.7 CAN vs УАЗ ME17.9.71 CAN)
  const catM73 = getActuatorCatalogForFamily('vaz_m73');
  const catM74 = getActuatorCatalogForFamily('vaz_m74_can_map');
  const catVazMe17 = getActuatorCatalogForFamily('vaz_me1797', { bus: 'CAN' });
  const catUazMe17 = getActuatorCatalogForFamily('uaz_me1797', { bus: 'CAN' });
  assert.ok(catM73.regulators.some((r) => r.key === 'rxx') && catM73.hasSeparateControllerReset);
  assert.ok(!catM74.regulators.some((r) => r.key === 'rxx') && catM74.hasSeparateControllerReset);
  assert.ok(
    !catVazMe17.regulators.some((r) => r.key === 'throttleOpen') &&
      catVazMe17.relays.some((r) => r.id === 'starter_on')
  );
  assert.ok(
    catUazMe17.regulators.some((r) => r.key === 'throttleOpen') &&
      !catUazMe17.relays.some((r) => r.id === 'starter_on')
  );

  // Проверка прямого парсинга компактного кадра УАЗ ME17.9.71 CAN (`wf.java`, 1-байтная температура p[4])
  const me17Bytes = new Uint8Array(60);
  me17Bytes[0] = 0x62;
  me17Bytes[1] = 0x00;
  me17Bytes[2] = 0x01;
  const mp = me17Bytes.subarray(1);
  mp[3] = 142; // 14.2 V
  mp[4] = 184; // 90.0 C (u8 * 0.75 - 48)
  mp[5] = 0x0d;
  mp[6] = 0x48; // 3400 * 0.25 = 850 rpm
  mp[7] = 48; // 60 km/h
  mp[17] = 0x00;
  mp[18] = 0x6e; // 11.0 kg/h (OpenDiag wf.java param_129)
  const me17Parsed = VazCanFrameParsers.parseFrame220001(me17Bytes, null, {
    familyId: 'uaz_me1797'
  });
  assert.ok(me17Parsed);
  assert.strictEqual(me17Parsed.voltage, 14.2);
  assert.strictEqual(me17Parsed.temp, 90);
  assert.strictEqual(me17Parsed.rpm, 850);
  assert.strictEqual(me17Parsed.speed, 60);
  assert.strictEqual(me17Parsed.maf, 11);

  // Прозрачный fallback на Obd2Protocol при 7F 22 31 на зондировании 22 00 01
  const elmFallback = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === '220001') return '7E8 03 7F 22 31';
    if (up === '0100' || up === '01001') return '7E8 06 41 00 BE 3F A8 13';
    if (up === '0120' || up === '01201') return '7E8 06 41 20 80 00 00 00';
    if (up === '010C' || up === '010C1') return '7E8 04 41 0C 0D 48'; // 850 rpm
    if (up === '0105' || up === '01051') return '7E8 03 41 05 82'; // 90 C
    if (up === 'ATDPN') return 'A6';
    if (up.startsWith('AT')) return 'OK';
    return 'NO DATA';
  });
  const udsFallback = new VazCanUdsProtocol(elmFallback, { ecuFamily: 'vaz_m86' });
  udsFallback.delay = async () => {};
  await udsFallback.initEcu();
  assert.strictEqual(udsFallback.nativeUdsActive, false, 'Must fallback to Obd2Protocol on 7F 22');
  assert.strictEqual(udsFallback.capabilities.adc, false);
  assert.strictEqual(udsFallback.capabilities.actuators, false);
  assert.strictEqual(udsFallback.capabilities.resetWithInit, false);
  assert.strictEqual(udsFallback.capabilities.obd2, true);
  const obdData = await udsFallback.pollCycle(['rpm', 'temp']);
  assert.ok(obdData && obdData.rpm === 850 && obdData.temp === 90);
});

// 86. Этап 6: Полное покрытие кузовных блоков K-Line (АБС / SRS / ЭУР / Климат / ЦБКЭ), парсеры и ИМ
test('Stage 6: K-Line body modules registry, ABS/EPS/Climate/BCM live param parsers, and safe actuator commands', async () => {
  // 1) Реестр групп и адресов RADR/TADR/SDS/TP
  assert.deepStrictEqual(Array.from(VAZ_BODY_GROUPS), [
    'АБС',
    'ЭУР',
    'SRS',
    'КПП / Трансмиссия',
    'Климат / САУО',
    'Электропакет / ЦБКЭ',
    'Приборная панель',
    'Шлюз / Питание',
    'Мультимедиа / Ассистенты'
  ]);
  const byGroup = VazBodyScanner.getModulesByGroup();
  assert.ok(byGroup['АБС'].length >= 6, 'Must include K-Line (8.0/5.3/8.1/9.0) and CAN (9.0/9.1, Vesta) ABS');
  assert.strictEqual(byGroup['ЭУР'].length, 8, 'Must include 6 K-Line + 2 CAN (Vesta/XRay) EPS modules');
  assert.strictEqual(byGroup['SRS'].length, 4, 'Must include K-Line (ACU3, Largus) and CAN (Takata, Vesta/XRay) SRS');
  assert.strictEqual(byGroup['КПП / Трансмиссия'].length, 2, 'Must include AMT ZF and Jatco AY-K3 CAN');
  assert.strictEqual(byGroup['Климат / САУО'].length, 8, 'Must include 5 K-Line + 3 CAN (Visteon Lux/SuperLux, Vesta) climate modules');
  assert.strictEqual(byGroup['Электропакет / ЦБКЭ'].length, 3, 'Must include Priora, Kalina Norma (K-Line) and Granta/Priora 2 CAN BCM');

  const ccsUaz = VazBodyScanner.getModuleById('ccs_uaz');
  assert.ok(ccsUaz && ccsUaz.radr === '28' && ccsUaz.tadr === 'F0' && ccsUaz.tp === '3E01');
  const srsLargus = VazBodyScanner.getModuleById('srs_largus');
  assert.ok(srsLargus && srsLargus.radr === '2C' && srsLargus.sds === '10C0' && srsLargus.actuators.length === 0);
  const absB90 = VazBodyScanner.getModuleById('abs_b90');
  assert.ok(absB90 && absB90.radr === '22' && absB90.sds === '1083');
  assert.ok(absB90.actuators.every((a) => a.requiresDoubleParkingWarning === true));

  const toHex = (arr) =>
    Array.from(arr)
      .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'))
      .join('');

  // 2) Парсинг параметров АБС Bosch 8.0, Bosch 8.1 и Bosch 9.0 (KWP2000)
  const abs80C0 = new Uint8Array(12);
  abs80C0[0] = 0x61; abs80C0[1] = 0xc0;
  abs80C0[2] = 0x17; abs80C0[3] = 0x70; // 6000 * 0.01 = 60.00 km/h
  abs80C0[4] = 0x17; abs80C0[5] = 0x70;
  abs80C0[6] = 0x17; abs80C0[7] = 0x0c; // 59.00 km/h
  abs80C0[8] = 0x17; abs80C0[9] = 0x0c;
  abs80C0[10] = 0x17; abs80C0[11] = 0x3e; // 59.50 km/h
  const abs80C2 = new Uint8Array([0x61, 0xc2, 175, 0x00, 0x80]); // 175*0.08 = 14.00V, brake ON (0x80)
  const pAbs80 = VazBodyFrameParsers.parseAbsB80({ '21C0': toHex(abs80C0), '21C2': toHex(abs80C2) });
  assert.strictEqual(pAbs80.find((p) => p.id === 'wheel_fl')?.numericValue, 60);
  assert.strictEqual(pAbs80.find((p) => p.id === 'voltage')?.numericValue, 14);
  assert.strictEqual(pAbs80.find((p) => p.id === 'brake_pedal')?.value, 'Вкл');

  const abs81_02 = new Uint8Array([0x61, 0x02, 0x03, 0x20, 0x03, 0x20, 0x03, 0x20, 0x03, 0x20]); // 800 * 0.05625 = 45.00
  const abs81_03 = new Uint8Array([0x61, 0x03, 160, 0x00, 0x00]); // 160 * 0.0796875 = 12.75V
  const abs81_04 = new Uint8Array([0x61, 0x04, 0x00, 0x03, 0xe0]); // brake(0x20) + pump(0x40) + relay(0x80)
  const pAbs81 = VazBodyFrameParsers.parseAbsB81({
    '2102': toHex(abs81_02),
    '2103': toHex(abs81_03),
    '2104': toHex(abs81_04),
    '21BF': '61BF00'
  });
  assert.strictEqual(pAbs81.find((p) => p.id === 'wheel_fl')?.numericValue, 45);
  assert.strictEqual(pAbs81.find((p) => p.id === 'voltage')?.numericValue, 12.75);
  assert.strictEqual(pAbs81.find((p) => p.id === 'brake_pedal')?.value, 'Да');
  assert.strictEqual(pAbs81.find((p) => p.id === 'pump_motor')?.value, 'Да');
  assert.strictEqual(pAbs81.find((p) => p.id === 'valve_relay')?.value, 'Да');

  const abs90_02 = new Uint8Array([0x61, 0x02, 0x03, 0x20, 0x03, 0x20, 0x03, 0x20, 0x03, 0x20, 0x03, 0x20]); // 800/16 = 50.0
  const pAbs90 = VazBodyFrameParsers.parseAbsB90({
    '2102': toHex(abs90_02),
    '2103': '610301AF', // pwrOn=1, 175*0.08=14.00V
    '2104': '61040000C0', // pump+relay
    '21C0': '61C00101'
  });
  assert.strictEqual(pAbs90.find((p) => p.id === 'wheel_fl')?.numericValue, 50);
  assert.strictEqual(pAbs90.find((p) => p.id === 'voltage')?.numericValue, 14);
  assert.strictEqual(pAbs90.find((p) => p.id === 'brake_pedal')?.value, 'Вкл');

  // 3) Парсинг параметров ЭУР: КЭМЗ, Север и Mando
  const epsKemz = new Uint8Array(28);
  epsKemz[0] = 0x61; epsKemz[1] = 0x01;
  epsKemz[2] = 0x03; epsKemz[3] = 0xb0; // 47200 / 945 ≈ 50 km/h
  epsKemz[4] = 0x09; epsKemz[5] = 0x60; // 2400000 / 2401 ≈ 1000 rpm
  epsKemz[6] = 148; // 148 / 10.56 = 14.0 V
  epsKemz[9] = 0x03; epsKemz[10] = 0xe8; // 9.0 - 1000*0.0044 = 4.6 Nm
  epsKemz[17] = 0x00; epsKemz[18] = 0x40; // 64*100/256 = 25.0 A
  epsKemz[23] = 100; // 105 - 56.87 = 48.1 C
  epsKemz[27] = 0x02; // Компенсация
  const pKemz = VazBodyFrameParsers.parseEpsKemz(toHex(epsKemz));
  assert.strictEqual(pKemz.find((p) => p.id === 'eps_speed')?.numericValue, 50);
  assert.strictEqual(pKemz.find((p) => p.id === 'eps_rpm')?.numericValue, 1000);
  assert.strictEqual(pKemz.find((p) => p.id === 'eps_volt')?.numericValue, 14);
  assert.strictEqual(pKemz.find((p) => p.id === 'eps_torque')?.numericValue, 4.6);
  assert.strictEqual(pKemz.find((p) => p.id === 'eps_temp')?.numericValue, 48.1);

  const epsMando = new Uint8Array([0x61, 0xc2, 118, 138, 30, 42, 45, 25]); // 13.9V, +2.8Nm, 9.0A, 42km/h, 900rpm, 7.5A
  const pMando = VazBodyFrameParsers.parseEpsMando(toHex(epsMando));
  assert.strictEqual(pMando.find((p) => p.id === 'eps_volt')?.numericValue, 13.9);
  assert.strictEqual(pMando.find((p) => p.id === 'eps_torque')?.numericValue, 2.8);
  assert.strictEqual(pMando.find((p) => p.id === 'eps_speed')?.numericValue, 42);
  assert.strictEqual(pMando.find((p) => p.id === 'eps_rpm')?.numericValue, 900);
  assert.strictEqual(pMando.find((p) => p.id === 'eps_current')?.numericValue, 7.5);

  // 4) Парсинг параметров Климата: Panasonic и УАЗ (KWP2000)
  const ccsPana = new Uint8Array(36);
  ccsPana[0] = 0x61; ccsPana[1] = 0x01;
  ccsPana[8] = 0x3c; ccsPana[9] = 0x00; // evap 6.0 C (LE)
  ccsPana[10] = 0x01; // AC clutch ON
  ccsPana[17] = 0xe6; ccsPana[18] = 0x00; // cabin 23.0 C (LE)
  ccsPana[19] = 0x2c; ccsPana[20] = 0x01; // outside 30.0 C (LE)
  ccsPana[30] = 3; // fan level 3
  ccsPana[33] = 120; // flap 60 deg
  ccsPana[34] = 95; // fan 9.5 V
  const pPana = VazBodyFrameParsers.parseCcsPanasonic(toHex(ccsPana));
  assert.strictEqual(pPana.find((p) => p.id === 'cabin_temp')?.numericValue, 23);
  assert.strictEqual(pPana.find((p) => p.id === 'outside_temp')?.numericValue, 30);
  assert.strictEqual(pPana.find((p) => p.id === 'evap_temp')?.numericValue, 6);
  assert.strictEqual(pPana.find((p) => p.id === 'flap_pos')?.numericValue, 60);
  assert.strictEqual(pPana.find((p) => p.id === 'fan_speed')?.numericValue, 3);
  assert.strictEqual(pPana.find((p) => p.id === 'ac_clutch')?.value, 'Вкл');

  const ccsUazFrame = new Uint8Array(25);
  ccsUazFrame[0] = 0x61; ccsUazFrame[1] = 0x01;
  ccsUazFrame[2] = 138; // 13.8V
  ccsUazFrame[5] = 45; // flap mix
  ccsUazFrame[10] = 4; // fan level
  ccsUazFrame[11] = 128; // ~50% PWM
  ccsUazFrame[12] = 0x80; // AC ON
  ccsUazFrame[15] = 68; // evap 8 C
  ccsUazFrame[16] = 82; // cabin 22 C
  ccsUazFrame[20] = 2; // Auto
  const pUaz = VazBodyFrameParsers.parseCcsUaz(toHex(ccsUazFrame));
  assert.strictEqual(pUaz.find((p) => p.id === 'cabin_temp')?.numericValue, 22);
  assert.strictEqual(pUaz.find((p) => p.id === 'evap_temp')?.numericValue, 8);
  assert.strictEqual(pUaz.find((p) => p.id === 'ac_clutch')?.value, 'Вкл');
  assert.strictEqual(pUaz.find((p) => p.id === 'ccs_mode')?.value, 'Auto');

  // 5) Парсинг параметров ЦБКЭ Приора и Калина НОРМА (KWP2000)
  const bcmPr = new Uint8Array(18);
  bcmPr[0] = 0x61; bcmPr[1] = 0x01;
  bcmPr[2] = 0x23; // ign(0x01) + doorDrv(0x02) + trunk(0x20)
  bcmPr[3] = 0x08; // winFr Up (bits 2..3 = 2)
  bcmPr[4] = 0x03; // markers + lowBeam
  bcmPr[6] = 0x01; // winFl MDV Down
  bcmPr[16] = 176; // 176/20 + 5.2 = 14.0 V
  const pBcmPr = VazBodyFrameParsers.parseBcmPriora(toHex(bcmPr));
  assert.strictEqual(pBcmPr.find((p) => p.id === 'bcm_volt')?.numericValue, 14);
  assert.strictEqual(pBcmPr.find((p) => p.id === 'door_driver')?.value, 'Открыта');
  assert.strictEqual(pBcmPr.find((p) => p.id === 'trunk')?.value, 'Открыта');
  assert.strictEqual(pBcmPr.find((p) => p.id === 'hood')?.value, 'Закрыта');
  assert.ok(pBcmPr.find((p) => p.id === 'win_buttons')?.value.includes('Вниз / Вверх'));

  const pBcmKalina = VazBodyFrameParsers.parseBcmKalinaNorma({
    '3110': '7110890105AF', // d0=0x89 (ign+doorDrv+hood), d1=0x01 (drvLock), d2=5A, d3=175*0.08=14.00V
    '2130': '61300100000014AF0000'
  });
  assert.strictEqual(pBcmKalina.find((p) => p.id === 'bcm_volt')?.numericValue, 14);
  assert.strictEqual(pBcmKalina.find((p) => p.id === 'door_driver')?.value, 'Открыта');
  assert.strictEqual(pBcmKalina.find((p) => p.id === 'hood')?.value, 'Открыта');
  assert.strictEqual(pBcmKalina.find((p) => p.id === 'guard_mode')?.value, 'Да');

  // 6) ИМ ЦБКЭ Приора, ЦБКЭ Калина НОРМА, Климат и жёсткая блокировка по speed > 0
  const sentHeaders = [];
  const elmAct = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up.startsWith('ATSH')) { sentHeaders.push(up); return 'OK'; }
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up.startsWith('31')) return `71${up.slice(2, 4)}`;
    if (up.startsWith('32')) return `72${up.slice(2, 4)}`;
    if (up.startsWith('3B')) return `7B${up.slice(2, 4)}`;
    if (up.startsWith('30')) return `70${up.slice(2, 4)}`;
    if (up === '3E') return '7E';
    return 'OK';
  });

  const prRes = await VazBodyScanner.runBodyModuleActuator(elmAct, 'bcm_41', 'bcm_priora_turn_left', {
    speed: 0,
    holdMs: 0,
    delayFn: async () => {}
  });
  assert.strictEqual(prRes.ok, true);
  assert.deepStrictEqual(prRes.sentCommands, ['31020201', '3202']);

  const knRes = await VazBodyScanner.runBodyModuleActuator(elmAct, 'bcm_kalina_norma', 'bcm_kalina_siren', {
    speed: 0,
    holdMs: 0,
    delayFn: async () => {}
  });
  assert.strictEqual(knRes.ok, true);
  assert.deepStrictEqual(knRes.sentCommands, ['3E', '3B310F', '3E', '3B31F0']);

  const ccsRes = await VazBodyScanner.runBodyModuleActuator(elmAct, 'ccs_kalina', 'climate_kalina_mmp_plus', {
    speed: 0,
    holdMs: 0,
    delayFn: async () => {}
  });
  assert.strictEqual(ccsRes.ok, true);
  assert.deepStrictEqual(ccsRes.sentCommands, ['300201', '30020601', '30020600', '300200']);

  sentHeaders.length = 0;
  const absRes = await VazBodyScanner.runBodyModuleActuator(elmAct, 'abs_b81_90', 'abs81_fl_in', {
    speed: 0,
    holdMs: 0,
    delayFn: async () => {}
  });
  assert.strictEqual(absRes.ok, true);
  assert.ok(
    sentHeaders.includes('ATSH8022F1'),
    'Long KWP2000 ABS actuator command (>7 bytes) must use format byte 0x80 (AT SH 80 22 F1)'
  );

  await assert.rejects(
    () =>
      VazBodyScanner.runBodyModuleActuator(elmAct, 'bcm_41', 'bcm_priora_lock_driver', {
        speed: 15,
        holdMs: 0,
        delayFn: async () => {}
      }),
    /0 км\/ч/
  );
});

// 87. Полная матрица capabilities АЦП и ИМ по всем BUILTIN_PROFILES + K-Line М74 / ME17.9.7 АЦП/ИМ/сброс
test('ADC and Actuator capabilities matrix across all BUILTIN_PROFILES + K-Line M74 & ME17.9.7 ADC/IOControl/Reset', async () => {
  const { ctx, app } = makeTestApp();
  const expectedEnabledIds = new Set([
    'vaz_auto',
    'vaz_m73',
    'vaz_j72',
    'vaz_b797',
    'vaz_m74',
    'vaz_m74_can',
    'vaz_m74_can_map',
    'vaz_m75',
    'vaz_m86',
    'vaz_me1797',
    'vaz_me1797_can',
    'uaz_me1797_mt',
    'uaz_me1797_et',
    'uaz_me1797_map',
    'uaz_me17971_map',
    'uaz_me17971_can_vs35',
    'uaz_me17971_can_vs36',
    'vaz_j5',
    'vaz_mp70',
    'mikas_auto',
    'zaz_mikas76',
    'mikas_10_3',
    'mikas_11_e2',
    'mikas_11_cr',
    'mikas_11_mt',
    'mikas_11_et',
    'mikas_12',
    'mikas_12_cng',
    'mikas_12_3',
    'mikas_12_3_v8',
    'mikas_12_48'
  ]);
  const expectedDisabledIds = new Set([
    'obd2_auto',
    'obd2_uds_can11',
    'obd2_can29',
    'obd2_kwp_iso',
    'vag_tp20'
  ]);

  for (const prof of BUILTIN_PROFILES) {
    await app.selectVehicleProfile(prof.id);
    if (expectedEnabledIds.has(prof.id)) {
      assert.strictEqual(
        ctx.CarLabFeatures.adc.supportsAdc.value,
        true,
        `${prof.id} must enable ADC tab immediately upon selection`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsActuators.value,
        true,
        `${prof.id} must enable Actuators tab immediately upon selection`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsRegulators.value,
        true,
        `${prof.id} must enable Regulators immediately upon selection`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsResetWithInit.value,
        true,
        `${prof.id} must enable ResetWithInit immediately upon selection`
      );
    } else if (prof.id === 'vaz_ems31xx') {
      assert.strictEqual(
        ctx.CarLabFeatures.adc.supportsAdc.value,
        false,
        `${prof.id} must keep ADC tab disabled`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsActuators.value,
        true,
        `${prof.id} must enable Actuators tab immediately upon selection`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsRegulators.value,
        false,
        `${prof.id} must keep Regulators disabled (discrete Renault IOControl only)`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsResetWithInit.value,
        false,
        `${prof.id} must keep Itelma ResetWithInit disabled`
      );
    } else if (expectedDisabledIds.has(prof.id)) {
      assert.strictEqual(
        ctx.CarLabFeatures.adc.supportsAdc.value,
        false,
        `${prof.id} must keep ADC tab disabled`
      );
      assert.strictEqual(
        ctx.CarLabFeatures.actuators.supportsAnyActuatorFeature.value,
        false,
        `${prof.id} must keep Actuators tab disabled`
      );
    } else {
      assert.fail(`Unexpected builtin profile not classified in ADC/Actuators matrix: ${prof.id}`);
    }
  }

  // Каталоги ИМ для K-Line М74 (е-газ, без РХХ), М74K (мех. дроссель, с РХХ), ME17.9.7 / УАЗ ME17.9.7 и М75 (CAN vs K-Line)
  const catM74Kline = getActuatorCatalogForFamily('vaz_m74');
  assert.strictEqual(catM74Kline.isCanUds, false);
  assert.strictEqual(catM74Kline.hasSeparateControllerReset, true);
  assert.ok(!catM74Kline.regulators.some((r) => r.key === 'rxx'));
  assert.ok(catM74Kline.regulators.some((r) => r.key === 'idleRpm'));
  const catM74k = getActuatorCatalogForFamily('vaz_m74k');
  assert.ok(catM74k.regulators.some((r) => r.key === 'rxx'));
  const catMe17Kline = getActuatorCatalogForFamily('vaz_me1797', { bus: 'KLINE' });
  assert.strictEqual(catMe17Kline.isCanUds, false);
  assert.ok(catMe17Kline.familyLabel.includes('K-Line'));
  const catMe17Can = getActuatorCatalogForFamily('vaz_me1797', { bus: 'CAN' });
  assert.strictEqual(catMe17Can.isCanUds, true);
  assert.ok(catMe17Can.familyLabel.includes('CAN'));
  const catUazMe17Kline = getActuatorCatalogForFamily('uaz_me1797', { bus: 'KLINE' });
  assert.strictEqual(catUazMe17Kline.isCanUds, false);
  assert.ok(catUazMe17Kline.familyLabel.includes('УАЗ'));
  assert.ok(!catUazMe17Kline.relays.some((r) => r.id === 'starter_on'));
  const catM75Kline = getActuatorCatalogForFamily('vaz_m75', { bus: 'KLINE' });
  assert.strictEqual(catM75Kline.isCanUds, false);

  // Согласованность начального флага recorder2105 до initEcu
  const preAuto = new VazExtendedProtocol(makeFakeElm(() => 'OK'), { id: 'vaz_auto', ecuFamily: 'auto' });
  assert.strictEqual(preAuto.capabilities.recorder2105, false, 'vaz_auto must not advertise recorder2105 before initEcu');
  const preMe17 = new VazExtendedProtocol(makeFakeElm(() => 'OK'), { id: 'vaz_me1797', ecuFamily: 'vaz_me1797' });
  assert.strictEqual(preMe17.capabilities.recorder2105, false, 'vaz_me1797 must not advertise recorder2105 before initEcu');
  const preM75 = new VazExtendedProtocol(makeFakeElm(() => 'OK'), { id: 'vaz_m75', ecuFamily: 'vaz_m75' });
  assert.strictEqual(preM75.capabilities.recorder2105, false, 'vaz_m75 must not advertise recorder2105 before initEcu');
  const preB797 = new VazExtendedProtocol(makeFakeElm(() => 'OK'), { id: 'vaz_b797', ecuFamily: 'vaz_b797' });
  assert.strictEqual(preB797.capabilities.recorder2105, true, 'vaz_b797 keeps recorder2105 before initEcu');
  const preM86 = new VazExtendedProtocol(makeFakeElm(() => 'OK'), { id: 'vaz_m86', ecuFamily: 'vaz_m86' });
  assert.strictEqual(preM86.capabilities.recorder2105, true, 'vaz_m86 (CAN) keeps recorder2105 before initEcu');

  // Хелперы сборки K-Line кадров 61 01 для M74 и ME17.9.7 (для safety-проверок и маршрутизации УАЗ)
  const buildM74Kline2101Hex = ({ rpm = 0, speed = 0, idle = false } = {}) => {
    const b = new Uint8Array(58);
    b[0] = 0x61;
    b[1] = 0x01;
    b[3] = 138; // 13.8 V
    const rawRpm = Math.round(rpm * 4);
    b[6] = (rawRpm >> 8) & 0xff;
    b[7] = rawRpm & 0xff;
    b[8] = Math.round(speed / 1.25);
    if (idle) b[54] = 0x01;
    return Array.from(b).map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join('');
  };
  const buildMe17Kline2101Hex = ({ rpm = 0, speed = 0, temp = 90, idle = false } = {}) => {
    const b = new Uint8Array(118);
    b[0] = 0x61;
    b[1] = 0x01;
    const rawRpm = Math.round(rpm * 4);
    b[2] = (rawRpm >> 8) & 0xff;
    b[3] = rawRpm & 0xff;
    const rawTemp = Math.round((temp + 48) / 0.75);
    b[8] = (rawTemp >> 8) & 0xff;
    b[9] = rawTemp & 0xff;
    b[49] = 140; // 14.0 V
    if (idle) b[107] = 0x08;
    const rawSpd = Math.round(speed * 128);
    b[108] = (rawSpd >> 8) & 0xff;
    b[109] = rawSpd & 0xff;
    return Array.from(b).map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join('');
  };

  // K-Line М74: initEcu, АЦП 21 03 -> 61 03, тесты ИМ 30, регуляторы 30 xx 07/00, сброс 11 90 с fallback на 11 01
  const m74AdcBytes = new Uint8Array(25);
  m74AdcBytes[0] = 0x61;
  m74AdcBytes[1] = 0x03;
  m74AdcBytes[2] = Math.round(13.8 * 10.616);
  m74AdcBytes[3] = Math.round((1.5 * 256) / 5);
  m74AdcBytes[4] = Math.round((2.4 * 256) / 5);
  const rawMaf = Math.round((1.01 * 1023) / 5);
  m74AdcBytes[5] = (rawMaf >> 8) & 0xff;
  m74AdcBytes[6] = rawMaf & 0xff;
  const rawTps1 = Math.round((0.74 * 1024) / 1.25);
  m74AdcBytes[7] = (rawTps1 >> 8) & 0xff;
  m74AdcBytes[8] = rawTps1 & 0xff;
  const rawTps2 = Math.round((4.26 * 1024) / 1.25);
  m74AdcBytes[9] = (rawTps2 >> 8) & 0xff;
  m74AdcBytes[10] = rawTps2 & 0xff;
  const rawPedal1 = Math.round(0.75 * 310.3);
  m74AdcBytes[11] = (rawPedal1 >> 8) & 0xff;
  m74AdcBytes[12] = rawPedal1 & 0xff;
  const rawPedal2 = Math.round(0.38 * 310.3);
  m74AdcBytes[13] = (rawPedal2 >> 8) & 0xff;
  m74AdcBytes[14] = rawPedal2 & 0xff;
  m74AdcBytes[15] = Math.round(0.45 / 0.025);
  m74AdcBytes[17] = 6; // o2Resist1 = 12 Ohm
  m74AdcBytes[18] = Math.round(0.45 / 0.025);
  m74AdcBytes[20] = 7; // o2Resist2 = 14 Ohm
  m74AdcBytes[21] = 128; // adcKnockBg = 2.5 V
  m74AdcBytes[23] = Math.round(12.0 / 0.0942);
  const m74AdcHex = Array.from(m74AdcBytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');

  const m74Sent = [];
  let reject1190 = true;
  let m74SafetyState = { rpm: 0, speed: 0, idle: false };
  const elmM74Kline = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    m74Sent.push(up);
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('I444CE06').toString('hex').toUpperCase();
    if (up === '2101') return buildM74Kline2101Hex(m74SafetyState);
    if (up === '2103') return m74AdcHex;
    if (up.startsWith('30')) return `70${up.slice(2, 4)}01`;
    if (up === '1190') return reject1190 ? '7F1112' : '5190';
    if (up === '1101') return '5101';
    return 'OK';
  });

  const m74Proto = new VazExtendedProtocol(elmM74Kline, {
    id: 'vaz_m74',
    name: 'Итэлма М74 (е-газ)',
    ecuFamily: 'vaz_m74'
  });
  m74Proto.delay = async () => {};
  await m74Proto.initEcu();
  assert.strictEqual(m74Proto.detectedBus, 'KLINE');
  assert.strictEqual(m74Proto.detectedFamily.id, 'vaz_m74');
  assert.strictEqual(m74Proto.capabilities.adc, true);
  assert.strictEqual(m74Proto.capabilities.actuators, true);
  assert.strictEqual(m74Proto.capabilities.regulators, true);
  assert.strictEqual(m74Proto.capabilities.resetWithInit, true);
  assert.strictEqual(m74Proto.getAdcProfile(), 'vaz_can_freq_maf');

  const adcData = await m74Proto.pollAdcCycle();
  assert.ok(adcData);
  assert.ok(Math.abs(adcData.adc.volt - 13.8) < 0.15);
  assert.ok(Math.abs(adcData.adc.tps - 0.74) < 0.02);
  assert.strictEqual(adcData.adc.o2Resist1, 12);

  m74Sent.length = 0;
  assert.strictEqual(await m74Proto.runActuatorTest('pump_on', { durationMs: 10 }), true);
  assert.ok(m74Sent.includes('ATSH8310F1') && m74Sent.includes('300901'));
  assert.ok(m74Sent.includes('ATSH8410F1') && m74Sent.includes('300906FF'));
  assert.ok(m74Sent.includes('30090600') && m74Sent.includes('300900'));

  m74Sent.length = 0;
  assert.strictEqual(await m74Proto.setActuatorSetpoint('42', 90), true);
  assert.ok(m74Sent.includes('3042075A'));
  assert.strictEqual(await m74Proto.releaseActuatorControl('42'), true);
  assert.ok(m74Sent.includes('304200'));

  // Внутренняя safety-проверка K-Line ветки (speed === 0 и rpm === 0 для опасных ИМ / дросселя 55)
  m74SafetyState = { rpm: 0, speed: 30, idle: false };
  await assert.rejects(() => m74Proto.runActuatorTest('fan1_on', { durationMs: 10 }), /в движении/);
  await assert.rejects(() => m74Proto.setActuatorSetpoint('42', 90), /в движении/);

  m74SafetyState = { rpm: 840, speed: 0, idle: true };
  await assert.rejects(() => m74Proto.runActuatorTest('coil1_test', { durationMs: 10 }), /двигатель работает/);
  await assert.rejects(() => m74Proto.runActuatorTest('inj1_test', { durationMs: 10 }), /двигатель работает/);
  await assert.rejects(() => m74Proto.setActuatorSetpoint('55', 50), /заглушенном ДВС/);
  assert.strictEqual(await m74Proto.runActuatorTest('fan1_on', { durationMs: 10 }), true);
  assert.strictEqual(
    await m74Proto.runActuatorTest('inj1_test', { durationMs: 10, allowIdleCylinderBalance: true }),
    true
  );
  m74SafetyState = { rpm: 2000, speed: 0, idle: false };
  await assert.rejects(
    () => m74Proto.runActuatorTest('inj1_test', { durationMs: 10, allowIdleCylinderBalance: true }),
    /диапазона ХХ/
  );
  m74SafetyState = { rpm: 0, speed: 0, idle: false };

  // Сброс с инициализацией на K-Line М74: 11 90 -> 7F 11 12 -> автоматический fallback на 11 01
  m74Sent.length = 0;
  assert.strictEqual(await m74Proto.resetWithInit(), 'ok');
  assert.ok(m74Sent.includes('1190') && m74Sent.includes('1101'));

  reject1190 = false;
  m74Proto.isInitialized = true;
  m74Sent.length = 0;
  assert.strictEqual(await m74Proto.resetWithInit(), 'ok');
  assert.ok(m74Sent.includes('1190') && !m74Sent.includes('1101'));

  // K-Line ВАЗ Bosch ME17.9.7(1) (`kl.java` + `m74_im_menu.xml`): порядок цилиндров 1-2-3-4 (inj3_test -> ID 03), 21 01 по карте M74 и АЦП 21 03
  const meSent = [];
  const elmMeKline = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    meSent.push(up);
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('B574DB03').toString('hex').toUpperCase();
    if (up === '2101') return buildM74Kline2101Hex({ rpm: 0, speed: 0 });
    if (up === '2103') return m74AdcHex;
    if (up.startsWith('30')) return `70${up.slice(2, 4)}01`;
    return 'OK';
  });
  const meProto = new VazExtendedProtocol(elmMeKline, {
    id: 'vaz_me1797',
    name: 'Bosch ME17.9.7',
    ecuFamily: 'vaz_me1797'
  });
  meProto.delay = async () => {};
  await meProto.initEcu();
  assert.strictEqual(meProto.detectedBus, 'KLINE');
  assert.strictEqual(meProto.capabilities.adc, true);
  assert.strictEqual(meProto.capabilities.actuators, true);
  assert.strictEqual(meProto.capabilities.recorder2105, true);
  assert.strictEqual(await meProto.runActuatorTest('inj3_test', { durationMs: 10 }), true);
  assert.ok(meSent.includes('300306FF'), 'VAZ ME17.9.7 K-Line inj3_test must use 1-2-3-4 order ID 03');
  assert.strictEqual(await meProto.runActuatorTest('starter_on', { durationMs: 10 }), true);
  assert.ok(meSent.includes('300E06FF'), 'VAZ ME17.9.7 K-Line must support starter_on ID 0E');

  // K-Line М74K: профиль АЦП синхронизирован с parseM74KlineFrame2103 ('vaz_can_uds')
  const elmM74k = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('I428RF09').toString('hex').toUpperCase();
    if (up === '2103') return m74AdcHex;
    return 'OK';
  });
  const m74kProto = new VazExtendedProtocol(elmM74k, {
    id: 'vaz_auto',
    name: 'ВАЗ Авто',
    ecuFamily: 'auto'
  });
  m74kProto.delay = async () => {};
  await m74kProto.initEcu();
  assert.strictEqual(m74kProto.detectedFamily.id, 'vaz_m74k');
  assert.strictEqual(m74kProto.getAdcProfile(), 'vaz_can_uds');

  // K-Line УАЗ Bosch ME17.9.7 (`b18_im_menu.xml`): парсер ME17.9.7, встроенный АЦП в 21 01 (без 21 03) и ИМ 1-2-3-4 (inj3_test -> ID 03, без 0E)
  const uazSent = [];
  let uazRpm = 880;
  const elmUazMe17 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    uazSent.push(up);
    if (up === 'ATFI') return 'BUS INIT: OK';
    if (up === '1A91') return '5A91' + Buffer.from('VM35B292').toString('hex').toUpperCase();
    if (up === '2101') return buildMe17Kline2101Hex({ rpm: uazRpm, speed: 0, temp: 87, idle: uazRpm > 0 });
    if (up === '2103') return m74AdcHex;
    if (up.startsWith('30')) return `70${up.slice(2, 4)}01`;
    return 'OK';
  });
  const uazProto = new VazExtendedProtocol(elmUazMe17, {
    id: 'vaz_auto',
    name: 'ВАЗ Авто',
    ecuFamily: 'auto'
  });
  uazProto.delay = async () => {};
  await uazProto.initEcu();
  assert.strictEqual(uazProto.detectedFamily.id, 'uaz_me1797_et');
  assert.strictEqual(uazProto.detectedBus, 'KLINE');
  assert.strictEqual(uazProto.getAdcProfile(), 'vaz_can_uds');
  const uazData = await uazProto.pollCycle();
  assert.ok(uazData && uazData.rpm === 880 && uazData.temp === 87, 'uaz_me1797 K-Line must use ME17.9.7 parser');
  uazSent.length = 0;
  const uazAdc = await uazProto.pollAdcCycle();
  assert.ok(uazAdc && uazAdc.adc.volt === 14, 'uaz_me1797 K-Line pollAdcCycle must extract ADC from 2101');
  assert.ok(!uazSent.includes('2103'), 'uaz_me1797 K-Line pollAdcCycle must not send 2103');
  uazRpm = 0;
  uazSent.length = 0;
  assert.strictEqual(await uazProto.runActuatorTest('inj3_test', { durationMs: 10 }), true);
  assert.ok(uazSent.includes('300306FF'), 'uaz_me1797 K-Line inj3_test must use 1-2-3-4 order ID 03');
  await assert.rejects(() => uazProto.runActuatorTest('starter_on', { durationMs: 10 }), /не поддерживается/);
});

// K-Line регистратор 21 05 (M74/M74K/M75/ME17.9.7), 7F 21 xx fallback, и периодические пропуски 21 02 / 61 01
test('K-Line VAZ M74/M75/ME17.9.7: recorder 21 05, 7F 21 xx fallback, and periodic 21 02 / 61 01 misfires', async () => {
  const { VazExtendedProtocol, VazFrameParsers } = await import('../src/core/protocols/vaz.ts');
  const { buildM73Frame2105, MockElm327Adapter } = await import('../src/transports/mock-elm.ts');
  const { buildEcuInfoSections } = await import('../src/features/passport/sections.ts');

  const toHex = (arr) => Array.from(arr).map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const writeU16BE = (buf, off, val) => {
    buf[off] = (val >> 8) & 0xff;
    buf[off + 1] = val & 0xff;
  };

  // Кадр 61 01 для M74 K-Line
  const m74Frame01 = new Uint8Array(60);
  m74Frame01[0] = 0x61; m74Frame01[1] = 0x01;
  m74Frame01[3] = 141; // 14.1 V
  writeU16BE(m74Frame01, 4, 184); // 90°C
  writeU16BE(m74Frame01, 6, 3360); // 840 RPM
  const m74Frame01Hex = toHex(m74Frame01);

  // Кадр 61 02 для M74 K-Line (пропуски и неравномерность вращения)
  const m74Frame02 = new Uint8Array(54);
  m74Frame02[0] = 0x61; m74Frame02[1] = 0x02;
  writeU16BE(m74Frame02, 18, 35000); // roughCyl1 ≈ 0.192
  writeU16BE(m74Frame02, 22, 32768); // roughCyl2 ≈ 0.000
  writeU16BE(m74Frame02, 26, 36000); // roughCyl3 ≈ 0.277
  writeU16BE(m74Frame02, 30, 31000); // roughCyl4 ≈ -0.152
  writeU16BE(m74Frame02, 34, 4);  // cyl1
  writeU16BE(m74Frame02, 36, 1);  // cyl2
  writeU16BE(m74Frame02, 38, 7);  // cyl3
  writeU16BE(m74Frame02, 40, 0);  // cyl4
  writeU16BE(m74Frame02, 42, 12); // total
  writeU16BE(m74Frame02, 46, 2);  // trip cyl1
  writeU16BE(m74Frame02, 48, 0);  // trip cyl2
  writeU16BE(m74Frame02, 50, 3);  // trip cyl3
  writeU16BE(m74Frame02, 52, 0);  // trip cyl4
  const m74Frame02Hex = toHex(m74Frame02);

  // 1) M74 K-Line с поддержкой 21 05 (OpenDiag j72 schema) и 21 02 на базе MockElm327Adapter
  const recBytes = new Uint8Array(82);
  recBytes[0] = 0x61;
  recBytes[1] = 0x05;
  Buffer.from('XTA211440B5001122').copy(Buffer.from(recBytes.buffer, 2, 17));
  Buffer.from('2011-08-15').copy(Buffer.from(recBytes.buffer, 19, 10)); // manufactureDate
  Buffer.from('I414DE0').copy(Buffer.from(recBytes.buffer, 29, 7)); // sparePartCode / firmwareId
  Buffer.from('11183  ').copy(Buffer.from(recBytes.buffer, 36, 7)); // engineSerial / engineCode
  const writeU32LE = (buf, off, val) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
    buf[off + 2] = (val >> 16) & 0xff;
    buf[off + 3] = (val >>> 24) & 0xff;
  };
  const writeU16LE = (buf, off, val) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
  };
  writeU32LE(recBytes, 43, 845123); // 84512.3 km
  writeU32LE(recBytes, 47, 612345); // 6123.45 L
  writeU32LE(recBytes, 51, 3150); // 3150 min
  writeU16LE(recBytes, 55, 5); // overheatTimeSec
  writeU16LE(recBytes, 57, 18); // knockTimeMin
  writeU16LE(recBytes, 59, 2500); // startAttemptsCount
  writeU16LE(recBytes, 61, 2450); // engineStartsCount
  writeU16LE(recBytes, 63, 2); // overRevTimeMin
  writeU16LE(recBytes, 79, 14); // milTimeMin (j72 offset 79..80!)
  recBytes[81] = 1; // recorderActive
  const recHex = toHex(recBytes);

  const m74Sent = [];
  const mockM74 = new MockElm327Adapter({
    handler: (cmd) => {
      m74Sent.push(cmd);
      if (cmd === 'ATFI') return 'BUS INIT: OK';
      if (cmd === '1A91') return '5A91' + Buffer.from('I414DE07').toString('hex').toUpperCase();
      if (cmd === '2101') return m74Frame01Hex;
      if (cmd === '2102') return m74Frame02Hex;
      if (cmd === '2105') return recHex;
      return undefined;
    }
  });

  const m74 = new VazExtendedProtocol(mockM74, { id: 'vaz_auto', ecuFamily: 'auto' });
  m74.delay = async () => {};
  await m74.initEcu();
  assert.strictEqual(m74.detectedFamily.id, 'vaz_m74');
  assert.strictEqual(m74.detectedBus, 'KLINE');
  assert.strictEqual(m74.capabilities.recorder2105, true);

  // Чтение регистратора 21 05 и паспорта ЭБУ
  const rec = await m74.readRecorder2105();
  assert.strictEqual(rec.schema, 'j72');
  assert.strictEqual(rec.vin, 'XTA211440B5001122');
  assert.strictEqual(rec.engineCode, '11183');
  assert.strictEqual(rec.firmwareId, 'I414DE0');
  assert.strictEqual(rec.programDate, '2011-08-15');
  assert.strictEqual(rec.totalMileageKm, 84512.3);
  assert.strictEqual(rec.totalFuelLiters, 6123.45);
  assert.strictEqual(rec.totalEngineTimeMin, 3150);
  assert.strictEqual(rec.overheatTimeSec, 5);
  assert.strictEqual(rec.knockTimeMin, 18);
  assert.strictEqual(rec.startAttemptsCount, 2500);
  assert.strictEqual(rec.engineStartsCount, 2450);
  assert.strictEqual(rec.overRevTimeMin, 2);
  assert.strictEqual(rec.milTimeMin, 14);
  assert.strictEqual(rec.recorderActive, true);

  const info = await m74.readEcuInfo();
  assert.strictEqual(info.vin, 'XTA211440B5001122');
  assert.ok(info.recorder && info.recorder.totalMileageKm === 84512.3);
  const sections = buildEcuInfoSections(info);
  assert.ok(
    sections.some((s) => s.title === 'Бортовой регистратор'),
    'K-Line M74 passport must show generic recorder title'
  );

  // Периодический опрос 21 02: циклы 1..3 не шлют 2102, цикл 4 шлёт 2102
  m74Sent.length = 0;
  for (let i = 0; i < 3; i++) {
    await m74.pollCycle();
  }
  assert.ok(!m74Sent.includes('2102'), 'Cycles 1..3 must not poll 2102 to preserve FPS');
  const d4 = await m74.pollCycle();
  assert.ok(m74Sent.includes('2102'), '4th cycle must poll 2102');
  assert.strictEqual(d4.misfires.cyl1, 4);
  assert.strictEqual(d4.misfires.cyl2, 1);
  assert.strictEqual(d4.misfires.cyl3, 7);
  assert.strictEqual(d4.misfires.cyl4, 0);
  assert.strictEqual(d4.misfires.cylSum, 12);
  assert.strictEqual(d4.misfires.total, 12);
  assert.strictEqual(d4.misfires.cycle, 5);
  assert.ok(Math.abs(d4.customSensors.roughCyl1 - 0.192) < 0.002);
  assert.ok(Math.abs(d4.customSensors.roughCyl2 - 0) < 0.002);
  assert.ok(Math.abs(d4.customSensors.roughCyl3 - 0.277) < 0.002);
  assert.ok(Math.abs(d4.customSensors.roughCyl4 - (-0.152)) < 0.002);

  // 2) Автоотключение 21 02 при ответе 7F 21 12
  const m75Sent = [];
  const mockM75Reject = new MockElm327Adapter({
    handler: (cmd) => {
      m75Sent.push(cmd);
      if (cmd === 'ATFI') return 'BUS INIT: OK';
      if (cmd === '1A91') return '5A91' + Buffer.from('I674DC02').toString('hex').toUpperCase();
      if (cmd === '2101') return m74Frame01Hex;
      if (cmd === '2102') return '7F 21 12';
      if (cmd === '2105') return '7F 21 12';
      return undefined;
    }
  });
  const m75 = new VazExtendedProtocol(mockM75Reject, { id: 'vaz_m75', ecuFamily: 'vaz_m75' });
  m75.delay = async () => {};
  await m75.initEcu();
  await assert.rejects(() => m75.readRecorder2105(), /7F2112/);
  const m75Info = await m75.readEcuInfo();
  assert.strictEqual(m75Info.recorder, undefined, 'readEcuInfo must gracefully omit recorder on 7F 21 12');

  m75Sent.length = 0;
  for (let i = 0; i < 8; i++) {
    await m75.pollCycle();
  }
  const count2102 = m75Sent.filter((c) => c === '2102').length;
  assert.strictEqual(count2102, 1, 'After 7F 21 12 rejection, 2102 must be disabled on subsequent cycles');

  // 3) Bosch ME17.9.7 K-Line: пропуски из 61 01 (байты 66..77) + 7F 21 12 на 21 05
  const me17Frame = new Uint8Array(118);
  me17Frame[0] = 0x61; me17Frame[1] = 0x01;
  writeU16BE(me17Frame, 2, 3400); // 850 RPM
  writeU16BE(me17Frame, 8, 184);  // 90°C
  writeU16BE(me17Frame, 66, 3);   // cyl1
  writeU16BE(me17Frame, 68, 0);   // cyl2
  writeU16BE(me17Frame, 70, 5);   // cyl3
  writeU16BE(me17Frame, 72, 2);   // cyl4
  me17Frame[74] = 1; me17Frame[75] = 0; me17Frame[76] = 2; me17Frame[77] = 1; // cycle = 4
  const parsedMe17 = VazFrameParsers.parseMe1797KlineFrame2101(toHex(me17Frame));
  assert.ok(parsedMe17);
  assert.strictEqual(parsedMe17.misfires.cyl1, 3);
  assert.strictEqual(parsedMe17.misfires.cyl2, 0);
  assert.strictEqual(parsedMe17.misfires.cyl3, 5);
  assert.strictEqual(parsedMe17.misfires.cyl4, 2);
  assert.strictEqual(parsedMe17.misfires.cylSum, 10);
  assert.strictEqual(parsedMe17.misfires.cycle, 4);
});

test('Firmware registry sync: M74.8/M74.9/M74M/M86 CNG/ME17.9.7/SoftwareNum/Hardware rules and smart CAN/BUS INIT skipping', async () => {
  // 1) Тестовые прошивки для проверки правил автоопределения
  const firmwareSyncCases = [
    // M74.8 / M74.8+
    { sw: 'I612NA01', busHint: 'CAN', familyId: 'vaz_m74_8', brand: 'vaz' },
    { sw: 'I612TB06', busHint: 'CAN', familyId: 'vaz_m74_8', brand: 'vaz' },
    { sw: 'I812NL05', busHint: 'CAN', familyId: 'vaz_m74_8', brand: 'vaz' },
    { sw: 'I812TL05', busHint: 'CAN', familyId: 'vaz_m74_8', brand: 'vaz' },
    // M74.9 (ВАЗ + кириллические омоглифы + ГАЗ)
    { sw: 'I812NA01', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I815TВ02', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I835GС02', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I872GA01', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I876AQA1', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I885ВА01', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I925TA01', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I935GN02', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: 'I965LGB2', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { sw: '08007_10', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'gaz' },
    { sw: '19017_29', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'gaz' },
    { sw: '157006_03', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'gaz' },
    // M74M
    { sw: 'I532GU03', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz' },
    { sw: 'I535GL01', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz' },
    { sw: 'I545GDC1', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz' },
    { sw: 'I565AH06', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz' },
    { sw: 'I575GL00', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz' },
    // M74 CAN и K-Line перекрытия
    { sw: 'I465AGK4', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz' },
    { sw: 'I466AIK2', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz' },
    { sw: 'I485GJ06', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz' },
    { sw: 'I486GS09', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz' },
    { sw: 'L464AF06', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz' },
    { sw: 'I474DD05', busHint: 'KLINE', familyId: 'vaz_m74', brand: 'vaz' },
    { sw: 'I484GS16', busHint: 'KLINE', familyId: 'vaz_m74', brand: 'vaz' },
    // M86 CNG (ВАЗ) и M86 (УАЗ)
    { sw: 'I765LGC3', busHint: 'CAN', familyId: 'vaz_m86', brand: 'vaz', nameIncludes: 'CNG' },
    { sw: 'I765LGD4', busHint: 'CAN', familyId: 'vaz_m86', brand: 'vaz', nameIncludes: 'CNG' },
    { sw: 'ZU03001_02', busHint: 'CAN', familyId: 'uaz_m86', brand: 'uaz' },
    { sw: '23008_12', busHint: 'CAN', familyId: 'uaz_m86', brand: 'uaz' },
    // Bosch ME17.9.7 / 17.9.71 (ВАЗ vs УАЗ)
    { sw: 'B515HC02', busHint: 'KLINE', familyId: 'vaz_me1797', brand: 'vaz' },
    { sw: 'B515HJ04', busHint: 'CAN', familyId: 'vaz_me1797_can', brand: 'vaz' },
    { sw: 'B563CA01', busHint: 'KLINE', familyId: 'vaz_me1797', brand: 'vaz' },
    { sw: 'VS35В571', busHint: 'CAN', familyId: 'uaz_me17971_can_vs35', brand: 'uaz' },
    // Bosch M7.9.7 и Январь 7.2
    { sw: '33XCO305', busHint: 'KLINE', familyId: 'vaz_b797', brand: 'vaz' },
    { sw: 'B11KSS01', busHint: 'KLINE', familyId: 'vaz_b797', brand: 'vaz' },
    { sw: 'I233LO10', busHint: 'KLINE', familyId: 'vaz_j72', brand: 'vaz' }
  ];

  for (const c of firmwareSyncCases) {
    const res = identifyEcuFirmware({ softwareId: c.sw, busHint: c.busHint });
    assert.ok(res, `Must identify ${c.sw}`);
    assert.strictEqual(res.familyId, c.familyId, `${c.sw}: familyId mismatch`);
    assert.strictEqual(res.brand, c.brand, `${c.sw}: brand mismatch`);
    if (c.nameIncludes) {
      assert.ok(res.name.includes(c.nameIncludes), `${c.sw}: expected name to include ${c.nameIncludes}, got ${res.name}`);
    }
  }

  // 2) Поддержка SoftwareNum (когда ЭБУ отдаёт Bosch SoftwareNum вместо SoftwareID) + уточнение УАЗ по Hardware
  const uazByNum1 = identifyEcuFirmware({
    softwareNum: '1037393797',
    hardwareId: '3163-00-3763013-02',
    busHint: 'KLINE'
  });
  assert.ok(uazByNum1);
  assert.strictEqual(uazByNum1.familyId, 'uaz_me1797_et');
  assert.strictEqual(uazByNum1.brand, 'uaz');
  assert.strictEqual(uazByNum1.confidence, 'high');

  const uazByNum2 = identifyEcuFirmware({
    softwareId: '10SW005072',
    hardwareId: '3163-3763015-00',
    busHint: 'CAN'
  });
  assert.ok(uazByNum2);
  assert.strictEqual(uazByNum2.familyId, 'uaz_me17971_can_vs35');
  assert.strictEqual(uazByNum2.brand, 'uaz');

  const vazByNum = identifyEcuFirmware({
    softwareNum: '1037514437',
    hardwareId: '21126-1411020-50',
    busHint: 'KLINE'
  });
  assert.ok(vazByNum);
  assert.strictEqual(vazByNum.familyId, 'vaz_me1797');
  assert.strictEqual(vazByNum.brand, 'vaz');

  // 3) Новые каталожные номера Hardware
  const hwCases = [
    { hw: '8450086619', busHint: 'CAN', familyId: 'vaz_m74_8', brand: 'vaz' },
    { hw: '8450106847', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz' },
    { hw: '8450086873', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'vaz' },
    { hw: '259.3765.004-11', busHint: 'CAN', familyId: 'vaz_m74_9', brand: 'gaz' },
    { hw: '236021-3763015-00', busHint: 'CAN', familyId: 'uaz_m86', brand: 'uaz' },
    { hw: '3163-3763015-00', busHint: 'CAN', familyId: 'uaz_me17971_can_vs35', brand: 'uaz' },
    { hw: '21126-1411020-70', busHint: 'KLINE', familyId: 'vaz_me1797', brand: 'vaz' },
    { hw: '21126-1411020-42', busHint: 'KLINE', familyId: 'vaz_m75', brand: 'vaz' },
    { hw: '21126-1411020-90', busHint: 'CAN', familyId: 'vaz_m74_can', brand: 'vaz' },
    { hw: '2111-1411020-40', busHint: 'KLINE', familyId: 'vaz_mp70', brand: 'vaz' }
  ];
  for (const h of hwCases) {
    const res = identifyEcuFirmware({ hardwareId: h.hw, busHint: h.busHint });
    assert.ok(res, `Must identify hardwareId ${h.hw}`);
    assert.strictEqual(res.familyId, h.familyId, `${h.hw}: familyId mismatch`);
    assert.strictEqual(res.brand, h.brand, `${h.hw}: brand mismatch`);
    assert.strictEqual(res.confidence, 'medium');
  }

  // 4) Умный пропуск в VazExtendedProtocol._tryCanIdent(): CAN ERROR мгновенно прерывает оставшиеся CAN-запросы
  const canErrSent = [];
  const elmCanErr = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    canErrSent.push(up);
    if (up === '220091') return 'CAN ERROR';
    return 'OK';
  });
  const protoCanErr = new VazExtendedProtocol(elmCanErr, { id: 'vaz_auto', ecuFamily: 'auto' });
  protoCanErr.delay = async () => {};
  const canRes = await protoCanErr._tryCanIdent();
  assert.strictEqual(canRes, null, '_tryCanIdent must return null immediately on CAN ERROR');
  assert.ok(canErrSent.includes('220091'), 'Must send initial 220091 probe');
  assert.ok(!canErrSent.includes('22009A'), 'Must skip 22009A after CAN ERROR');
  assert.ok(!canErrSent.includes('0904'), 'Must skip 0904 after CAN ERROR');

  // 5) Умный пропуск в VazExtendedProtocol._tryKlineIdent() + initEcu():
  // при BUS INIT: ERROR на 1A91 (ленивый клон, вернувший OK на AT FI) не шлёт 1A9A/1A80/2180 и сразу переходит к CAN
  const klErrSent = [];
  let curProto = '';
  const elmKlErrToCan = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    klErrSent.push(up);
    if (up.startsWith('ATSP')) {
      curProto = up.slice(4);
      return 'OK';
    }
    if (up === 'ATFI') return 'OK';
    if (up === '1A91') return 'BUS INIT: ERROR';
    if (up === '220091' && curProto === '6') {
      const payload = [0x62, 0x00, 0x91, ...Buffer.from('I812NA01')];
      return encodeCan11IsoTp(payload, '7E8');
    }
    if (up === '220001' && curProto === '6') {
      return encodeCan11IsoTp(buildSample620001Bytes(), '7E8');
    }
    return 'OK';
  });
  const protoAutoSkip = new VazExtendedProtocol(elmKlErrToCan, { id: 'vaz_auto', ecuFamily: 'auto' });
  protoAutoSkip.delay = async () => {};
  await protoAutoSkip.initEcu();
  assert.strictEqual(protoAutoSkip.detectedBus, 'CAN', 'Must fall through from dead K-Line to CAN');
  assert.strictEqual(protoAutoSkip.detectedFamily.id, 'vaz_m74_9', 'Must identify I812NA01 as vaz_m74_9');
  assert.ok(!klErrSent.includes('1A9A'), 'Must NOT send 1A9A after BUS INIT: ERROR on 1A91');
  assert.ok(!klErrSent.includes('1A80'), 'Must NOT send 1A80 after BUS INIT: ERROR on 1A91');
  assert.ok(!klErrSent.includes('2180'), 'Must NOT send 2180 after BUS INIT: ERROR on 1A91');
});

test('Modern VAZ CAN subfamilies: M86/CNG (22 00 0B, extra DIDs, 22 00 04/0C, 11 C1), M74.8/M74.9 (2F A8, 0F/10, purge subcmd 03), ME17.9.71 (22 00 04/06/0B, adapt_throttle 50)', async () => {
  // 1) M86 / M86 CNG: кадр износа катализатора 22 00 0B, доп. DID по запросу, CNG 22 00 04 / 22 00 0C и сброс конфигурации 11 C1
  const bytes0B = new Uint8Array(23);
  bytes0B[0] = 0x62; bytes0B[1] = 0x00; bytes0B[2] = 0x0b;
  const p0B = bytes0B.subarray(1);
  // oscRatio1 = 32768 / 65535 ~= 0.500, oscRatio2 = 16384 / 65535 ~= 0.250
  p0B[2] = 0x80; p0B[3] = 0x00;
  p0B[4] = 0x40; p0B[5] = 0x00;
  // wearIndex = 7550 / 100 = 75.50
  p0B[20] = (7550 >> 8) & 0xff;
  p0B[21] = 7550 & 0xff;
  const frame0B = encodeCan11IsoTp(bytes0B);

  // M86 CNG 22 00 0C (27 bytes total: 62 00 0C + 24 bytes -> p[0..25])
  const bytes0C = new Uint8Array(27);
  bytes0C[0] = 0x62; bytes0C[1] = 0x00; bytes0C[2] = 0x0c;
  const p0C = bytes0C.subarray(1);
  p0C[2] = 138; // 13.8V
  p0C[3] = (3400 >> 8) & 0xff; p0C[4] = 3400 & 0xff; // 850 rpm
  p0C[7] = 104; // gasTemp = 104*0.75 - 48 = 30.0 C
  p0C[8] = (8000 >> 8) & 0xff; p0C[9] = 8000 & 0xff; // 2000 mbar
  p0C[11] = 0x96; p0C[12] = 0x00; // tankPress = 150.0 Bar
  p0C[13] = 160; // gasLevel = 80.0%
  p0C[14] = 90; // petrolLevel = 45.0%
  p0C[18] = (1000 >> 8) & 0xff; p0C[19] = 1000 & 0xff; // gasInjTime = 6.40 ms
  p0C[25] = 144; // reducerTemp = 144*0.75 - 48 = 60.0 C
  const frame0C = encodeCan11IsoTp(bytes0C);

  // M86 CNG ADC 22 00 04 (10 bytes: 62 00 04 + 7 bytes)
  const bytes04Cng = new Uint8Array([0x62, 0x00, 0x04, 128, 102, 200, 150, 180, 220, 96]);
  const frame04Cng = encodeCan11IsoTp(bytes04Cng);

  // M86 aux 22 20 0D
  const frame200D = encodeCan11IsoTp(new Uint8Array([0x62, 0x20, 0x0d, 0x01, 0x2c]));

  const sentM86 = [];
  let m86Rpm = 0;
  const elmM86 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    sentM86.push(up);
    if (up === '220001') {
      return encodeCan11IsoTp(buildSample620001Bytes({ rpm: m86Rpm, speed: 0, mapKpa: 99.5, baroKpa: 100.0 }));
    }
    if (up === '22000B') return frame0B;
    if (up === '22000C') return frame0C;
    if (up === '220004') return frame04Cng;
    if (up === '220003') {
      const b03 = new Uint8Array(26);
      b03[0] = 0x62; b03[1] = 0x00; b03[2] = 0x03;
      return encodeCan11IsoTp(b03);
    }
    if (up === '22200D') return frame200D;
    if (up === '222035') return encodeCan11IsoTp(new Uint8Array([0x62, 0x20, 0x35, 0x07]));
    if (up === '222039') return encodeCan11IsoTp(new Uint8Array([0x62, 0x20, 0x39, 0x09, 0xc4])); // 2.500 V
    if (up === '222093') return encodeCan11IsoTp(new Uint8Array([0x62, 0x20, 0x93, 0x02])); // OK
    if (up === '22222A') return encodeCan11IsoTp(new Uint8Array([0x62, 0x22, 0x2a, 0x01, 0x90])); // 40.0
    if (up === '222A01') return encodeCan11IsoTp(new Uint8Array([0x62, 0x2a, 0x01, 0x01])); // true
    if (up === '1191') return '7E8 02 51 91';
    return 'OK';
  });

  const m86Cng = new VazCanUdsProtocol(elmM86, {
    id: 'vaz_m86',
    ecuFamily: 'vaz_m86',
    firmwareId: 'I765G542'
  });
  m86Cng.delay = async () => {};
  await m86Cng.initEcu();
  assert.strictEqual(m86Cng.isM86, true);
  assert.strictEqual(m86Cng.isM86Cng, true);

  // Основной цикл pollCycle НЕ должен опрашивать тяжёлые доп. DID 2035..2A01 или 22 00 0B
  await m86Cng.pollCycle();
  await m86Cng.pollCycle();
  const cngData = await m86Cng.pollCycle(); // 3-й тик: подмешивает 22 00 0C
  assert.ok(!sentM86.includes('222035'), 'Main pollCycle must not poll optional M86 extra DIDs');
  assert.ok(!sentM86.includes('22000B'), 'Main pollCycle must not poll 22 00 0B');
  assert.strictEqual(cngData.customSensors.cngTankPressBar, 150);
  assert.strictEqual(cngData.customSensors.cngGasLevelPct, 80);
  assert.strictEqual(cngData.customSensors.cngLowPressMbar, 2000);
  assert.strictEqual(cngData.customSensors.cngReducerTemp, 60);

  // ADC цикл M86 CNG читает 22 00 03 + 22 00 04 + 22 20 0D
  const adcCng = await m86Cng.pollAdcCycle();
  assert.strictEqual(adcCng.customSensors.cngAdcGasTemp, 2.5);
  assert.strictEqual(adcCng.customSensors.m86Aux200D, 300);

  // Чтение катализатора 22 00 0B и доп. DID по запросу
  const cw = await m86Cng.readCatalyst22000B();
  assert.strictEqual(cw.wearIndex, 75.5);
  assert.strictEqual(cw.oscRatios[0], 0.5);
  assert.strictEqual(cw.oscRatios[1], 0.25);

  const extraDids = await m86Cng.readM86ExtraDids(['2035', '2039', '2093', '222A', '2A01']);
  assert.strictEqual(extraDids['DID 2035 (статус/режим)'], 7);
  assert.strictEqual(extraDids['DID 2039 (напряжение/канал, В)'], 2.5);
  assert.strictEqual(extraDids['DID 2093 (статус обучения)'], 'OK');
  assert.strictEqual(extraDids['DID 222A (параметр, ×0.1)'], 40);
  assert.strictEqual(extraDids['DID 2A01 (флаг 9)'], true);

  // Секция паспорта для износа катализатора и доп. DID
  const passportSections = buildEcuInfoSections({
    protocol: 'ВАЗ CAN UDS',
    bus: 'CAN 11-bit',
    catalystWear: cw,
    m86ExtraDids: extraDids
  });
  assert.ok(passportSections.some((s) => s.title.includes('Состояние катализатора')));
  assert.ok(passportSections.some((s) => s.title.includes('M86')));

  // Сброс конфигурации ЭБУ M86 (11 91 по OpenDiag l1.java): запрет при rpm > 0, успех при rpm === 0
  m86Rpm = 850;
  await assert.rejects(() => m86Cng.resetConfiguration(), /0 об\/мин/);
  m86Rpm = 0;
  assert.strictEqual(await m86Cng.resetConfiguration(), 'ok');
  assert.ok(sentM86.includes('1191'));
  assert.strictEqual(getActuatorCatalogForFamily('vaz_m86').hasConfigReset, true);

  // 2) M74.8 / M74.9 CAN: префикс 2F A8, доп. ИМ 0F (клапан впуска) и 10 (блокировка рычага), адсорбер 43 с subcmd=03
  const sentM749 = [];
  const elmM749 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    sentM749.push(up);
    if (up === '220001') {
      return encodeCan11IsoTp(buildSample620001Bytes({ rpm: 0, speed: 0 }));
    }
    if (up.startsWith('22A8')) return `7E8 04 62 A8 ${up.slice(4, 6)} 00`;
    if (up.startsWith('2FA8')) return `7E8 04 6F A8 ${up.slice(4, 6)} ${up.slice(6, 8)}`;
    return 'OK';
  });
  const m749 = new VazCanUdsProtocol(elmM749, { id: 'vaz_m74_9', ecuFamily: 'vaz_m74_9' });
  m749.delay = async () => {};
  await m749.initEcu();
  assert.strictEqual(m749.isM7489, true);
  assert.strictEqual(m749.ioControlPrefix, '2FA8');

  assert.strictEqual(await m749.runActuatorTest('intake_valve_on', { durationMs: 100 }), true);
  assert.ok(sentM749.includes('22A80F'), 'M74.9 must read status via 22 A8 0F');
  assert.ok(sentM749.includes('2FA80F03FF'), 'M74.9 must activate intake_valve via 2F A8 0F 03 FF');
  assert.ok(sentM749.includes('2FA80F0300'), 'M74.9 must deactivate intake_valve via 2F A8 0F 03 00');
  assert.ok(sentM749.includes('2FA80F00'), 'M74.9 must release intake_valve via 2F A8 0F 00');

  assert.strictEqual(await m749.runActuatorTest('lever_lock_on', { durationMs: 100 }), true);
  assert.ok(sentM749.includes('2FA81003FF'), 'M74.9 must activate lever_lock via 2F A8 10 03 FF');

  const catM749 = getActuatorCatalogForFamily('vaz_m74_9');
  assert.ok(catM749.relays.some((r) => r.id === 'intake_valve_on'));
  assert.ok(catM749.relays.some((r) => r.id === 'lever_lock_on'));
  const purgeM749 = catM749.regulators.find((r) => r.key === 'purge');
  assert.strictEqual(purgeM749.toRaw(50), 128, 'M74.8/M74.9 purge 50% must scale to 128 (0..255)');
  assert.strictEqual(await m749.setActuatorSetpoint('43', purgeM749.toRaw(50)), true);
  assert.ok(sentM749.includes('2FA8430380'), 'M74.9 purge must use subcmd=03: 2F A8 43 03 80');

  // 3) УАЗ Bosch ME17.9.71 CAN (`wf.java`): кадры 22 00 04/06/0B, дроссель 55 и адаптация дросселя 50 (строго 0 об/мин)
  const sentMe17 = [];
  let me17Rpm = 0;
  const buildUazMe17620001Bytes = ({ rpm = 0, speed = 0 } = {}) => {
    const b = new Uint8Array(64);
    b[0] = 0x62;
    b[1] = 0x00;
    b[2] = 0x01;
    const p = b.subarray(1);
    p[3] = 140;
    p[4] = 184; // 90 C (u8)
    const rawRpm = Math.round(rpm * 4);
    p[5] = (rawRpm >> 8) & 0xff;
    p[6] = rawRpm & 0xff;
    p[7] = Math.round(speed / 1.25);
    return b;
  };
  const elmMe17 = makeFakeElm((cmd) => {
    const up = cmd.replace(/\s+/g, '').toUpperCase();
    sentMe17.push(up);
    if (up === '220001') {
      return encodeCan11IsoTp(buildUazMe17620001Bytes({ rpm: me17Rpm, speed: 0 }));
    }
    if (up === '220006') {
      const b06 = new Uint8Array([0x62, 0x00, 0x06, 0x03, 0x01, 0xf4, 0x02, 204, 0x05, 0x00, 0x04, 0x00]);
      return encodeCan11IsoTp(b06);
    }
    if (up === '22000B') {
      // ME17 22 00 0B compact (8 bytes): p[2]=0x05, p[3]=0x02, p[4]=12, p[5..6]=32768 (~0.000)
      const b0b = new Uint8Array([0x62, 0x00, 0x0b, 0x05, 0x02, 12, 0x80, 0x00]);
      return encodeCan11IsoTp(b0b);
    }
    if (up.startsWith('2F00')) return `7E8 04 6F 00 ${up.slice(4, 6)} ${up.slice(6, 8)}`;
    return 'OK';
  });
  const me17 = new VazCanUdsProtocol(elmMe17, { id: 'uaz_me1797', ecuFamily: 'uaz_me1797' });
  me17.delay = async () => {};
  await me17.initEcu();
  const me17Cat = await me17.readCatalyst22000B();
  assert.strictEqual(me17Cat.me17StatusFlags, 0x05);
  assert.strictEqual(me17Cat.me17Counter, 12);
  assert.ok(Math.abs(me17Cat.me17CatDelta) < 0.01);

  const me17Parsed06 = VazCanFrameParsers.parseFrame220006Me17(
    new Uint8Array([0x62, 0x00, 0x06, 0x03, 0x01, 0xf4, 0x02, 204, 0x05, 0x00, 0x04, 0x00])
  );
  assert.strictEqual(me17Parsed06.customSensors.me17Gear, 2);
  assert.strictEqual(me17Parsed06.customSensors.me17BatteryChargePct, 80);

  const me17Parsed04 = VazCanFrameParsers.parseFrame220004Me17(
    new Uint8Array([0x62, 0x00, 0x04, 0, 0, 0, 0, 0, 0, 0x05, 0x00, 0x0a, 0x00, 0x14])
  );
  assert.strictEqual(me17Parsed04.customSensors.me17Frame04Flag, 5);
  assert.strictEqual(me17Parsed04.customSensors.me17Counter1, 10);
  assert.strictEqual(me17Parsed04.customSensors.me17Counter2, 20);

  const catUazMe17Can = getActuatorCatalogForFamily('uaz_me1797', { bus: 'CAN' });
  assert.ok(catUazMe17Can.relays.some((r) => r.id === 'adapt_throttle'));
  assert.ok(catUazMe17Can.regulators.some((r) => r.idHex === '55'));

  // Адаптация дросселя 50 блокируется при rpm > 0 и выполняется при rpm === 0
  me17Rpm = 900;
  await assert.rejects(() => me17.runActuatorTest('adapt_throttle', { durationMs: 100 }), /заглушенном ДВС/);
  me17Rpm = 0;
  assert.strictEqual(await me17.runActuatorTest('adapt_throttle', { durationMs: 100 }), true);
  assert.ok(sentMe17.includes('2F005006FF'), 'UAZ ME17.9.71 CAN must activate adapt_throttle via 2F 00 50 06 FF');
});

test('Expanded DTC catalog & firmware registry: extended VAZ body/chassis/powertrain, lazy SAE J2012, text hygiene, and Mikas 12 / M74M MAP', async () => {
  await ensureDtcCatalogLoaded();

  // 1) Новые заводские коды ДВС ВАЗ (Е-газ мониторинг и АМТ на ЭСУД)
  for (const code of ['P1120', 'P1388', 'P1389', 'P1390', 'P1391', 'P1733', 'P1734', 'P173D', 'P1740', 'P1799']) {
    const res = lookupDtcDetail(code, { system: 'engine', brand: 'vaz' });
    assert.strictEqual(res.found, true, `Expected VAZ engine code ${code}`);
    assert.strictEqual(res.source, 'vaz_engine');
  }

  // 2) Расширенные коды кузовных и шасси подсистем
  const subsystemChecks = [
    ['C0001', 'abs', 'АБС:'],
    ['C1152', 'abs', 'АБС:'],
    ['C1A60', 'abs', 'АБС:'],
    ['U1701', 'abs', 'АБС:'],
    ['C1121', 'eps', 'ЭУР:'],
    ['C1631', 'eps', 'ЭУР:'],
    ['U122C', 'eps', 'ЭУР:'],
    ['B0092', 'srs', 'SRS:'],
    ['B1014', 'srs', 'SRS:'],
    ['B10B5', 'srs', 'SRS:'],
    ['B0001', 'bcm', 'ЦБКЭ:'],
    ['B1029', 'bcm', 'ЦБКЭ:'],
    ['U1047', 'bcm', 'ЦБКЭ:'],
    ['B1103', 'climate', 'Климат:'],
    ['B1311', 'climate', 'Климат:'],
    ['B1331', 'climate', 'Климат:'],
    ['P062F', 'amt', 'АМТ / АКПП:'],
    ['P0731', 'amt', 'АМТ / АКПП:'],
    ['P17A0', 'amt', 'АМТ / АКПП:'],
    ['U1117', 'amt', 'АМТ / АКПП:']
  ];
  for (const [code, system, prefix] of subsystemChecks) {
    const res = lookupDtcDetail(code, { system, brand: 'vaz' });
    assert.strictEqual(res.found, true, `Expected ${system} code ${code}`);
    assert.strictEqual(res.source, 'system', `Expected system source for ${system} ${code}`);
    assert.ok(res.description.startsWith(prefix), `Expected "${prefix}" for ${system} ${code}, got: ${res.description}`);
  }

  // Коллизия B0001: в SRS -> подушка водителя, в BCM -> указатель поворотов, в сводном VAZ_BODY_DTC_DICT -> SRS
  assert.ok(lookupDtc('B0001', { system: 'srs', brand: 'vaz' }).startsWith('SRS:'));
  assert.ok(lookupDtc('B0001', { system: 'bcm', brand: 'vaz' }).startsWith('ЦБКЭ:'));
  assert.ok(VAZ_BODY_DTC_DICT.B0001.startsWith('SRS:'));

  // 3) Расширенные ленивые чанки SAE J2012 (P0/P2/P3/C0/B0/U0/U3) + чистота текстов
  for (const code of ['P000A', 'P003A', 'P200C', 'P3405', 'C0012', 'B0003', 'U0003', 'U3003']) {
    const res = lookupDtcDetail(code, { brand: 'generic' });
    assert.strictEqual(res.found, true, `Expected extended SAE code ${code}`);
    assert.strictEqual(res.source, 'sae_extended');
  }

  const [vazPowertrain, vazBodyChassis, saeP0, saeP2P3, saeCbu] = await Promise.all([
    import('../src/core/dtc-catalog/vaz-powertrain.ts'),
    import('../src/core/dtc-catalog/vaz-body-chassis.ts'),
    import('../src/core/dtc-catalog/sae-p0.ts'),
    import('../src/core/dtc-catalog/sae-p2-p3.ts'),
    import('../src/core/dtc-catalog/sae-c-b-u.ts')
  ]);

  assert.ok(Object.keys(saeP0.SAE_P0_DTC_DICT).length >= 1800, 'Expected expanded SAE P0 dictionary');
  assert.ok(Object.keys(saeP2P3.SAE_P2_P3_DTC_DICT).length >= 1100, 'Expected expanded SAE P2/P3 dictionary');
  assert.ok(Object.keys(saeCbu.SAE_C_B_U_DTC_DICT).length >= 1100, 'Expected expanded SAE C/B/U dictionary');

  // Проверка гигиены описаний: без XML-сущностей, без смешанных кириллица+латиница омоглифов внутри слов
  const allDicts = [
    vazPowertrain.VAZ_ENGINE_EXTRA_DTC_DICT,
    vazBodyChassis.VAZ_ABS_DTC_DICT,
    vazBodyChassis.VAZ_EPS_DTC_DICT,
    vazBodyChassis.VAZ_SRS_DTC_DICT,
    vazBodyChassis.VAZ_BCM_DTC_DICT,
    vazBodyChassis.VAZ_BCM_CAN_DTC_DICT,
    vazBodyChassis.VAZ_CLIMATE_DTC_DICT,
    vazBodyChassis.VAZ_AMT_DTC_DICT,
    saeP0.SAE_P0_DTC_DICT,
    saeP2P3.SAE_P2_P3_DTC_DICT,
    saeCbu.SAE_C_B_U_DTC_DICT
  ];
  for (const dict of allDicts) {
    for (const [k, v] of Object.entries(dict)) {
      assert.ok(!/&(?:gt|lt|quot|amp);|\\'|\(Subfault\)/i.test(v), `Dirty entity in ${k}: ${v}`);
      for (const tok of v.split(/[^A-Za-zА-Яа-яЁё]+/)) {
        assert.ok(
          !(/[А-Яа-яЁё]/.test(tok) && /[A-Za-z]/.test(tok)),
          `Mixed-script token "${tok}" in ${k}: ${v}`
        );
      }
    }
  }

  // 4) Новые правила реестра прошивок: Микас 12 / 12.3 / 12.48 и М74М (CAN, MAP)
  const mikas12Cases = [
    { sw: 'UE09002_05', busHint: 'KLINE', familyId: 'mikas_12', brand: 'gaz', nameIncludes: 'Микас 12' },
    { sw: 'UE2014_12', busHint: 'KLINE', familyId: 'mikas_12', brand: 'gaz', nameIncludes: 'Микас 12' },
    { sw: 'M12448', busHint: 'KLINE', familyId: 'mikas_12', brand: 'gaz', nameIncludes: '12.48' },
    { sw: 'M124152GA294060', busHint: 'KLINE', familyId: 'mikas_12', brand: 'gaz', nameIncludes: '12.3' },
    { sw: 'I545GDC1', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz', nameIncludes: 'MAP' },
    { sw: 'I565AH06', busHint: 'CAN', familyId: 'vaz_m74m', brand: 'vaz', nameIncludes: 'MAP' }
  ];
  for (const c of mikas12Cases) {
    const res = identifyEcuFirmware({ softwareId: c.sw, busHint: c.busHint });
    assert.ok(res, `Must identify ${c.sw}`);
    assert.strictEqual(res.familyId, c.familyId);
    assert.strictEqual(res.brand, c.brand);
    assert.ok(res.name.includes(c.nameIncludes), `Expected "${c.nameIncludes}" in "${res.name}"`);
    assert.strictEqual(res.confidence, 'high');
  }

  for (const hw of ['9815.3763001-01', '9867.3763004-01', '9865.3763001-01', '42164.3763000-01']) {
    const res = identifyEcuFirmware({ hardwareId: hw, busHint: 'KLINE' });
    assert.ok(res, `Must identify hardwareId ${hw}`);
    assert.strictEqual(res.familyId, 'mikas_12');
    assert.strictEqual(res.brand, 'gaz');
    assert.strictEqual(res.confidence, 'medium');
  }

  const m74mMapHw = identifyEcuFirmware({ hardwareId: '8450106850', busHint: 'CAN' });
  assert.ok(m74mMapHw);
  assert.strictEqual(m74mMapHw.familyId, 'vaz_m74m');
  assert.ok(m74mMapHw.name.includes('MAP'));
});

test('VAG TP 2.0: getExtraSupportedSensorIds() and pollCycle(activeSensorIds) filtering for vag_tp20_ext, vag_tp20_dsg, and targetField', async () => {
  const vagExt = await loadCatalogProfile('vag_tp20_ext');
  const vagDsg = await loadCatalogProfile('vag_tp20_dsg');
  assert.ok(vagExt && vagDsg, 'Catalog profiles vag_tp20_ext and vag_tp20_dsg must load');

  // 1) Базовый vag_tp20 без measuringGroups не открывает extra-датчики
  const baseProto = new VagTp20Protocol(makeFakeElm(() => 'OK'), {
    id: 'vag_tp20',
    name: 'VAG TP 2.0',
    moduleAddr: 0x01
  });
  assert.deepStrictEqual(baseProto.getExtraSupportedSensorIds(), []);

  // Хелпер для сборки фейкового ELM под TP 2.0 с ответами по номеру группы
  const makeTp20Elm = (moduleAddr, groupResponses, queriedGroups) => {
    let curSh = '';
    const destHex = moduleAddr.toString(16).toUpperCase().padStart(2, '0');
    const setupRxHex = (0x200 + moduleAddr).toString(16).toUpperCase().padStart(3, '0');
    return makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up.startsWith('ATSH')) {
        curSh = up.slice(4);
        return 'OK';
      }
      if (curSh === '200' && up === `${destHex}C00010000301`) {
        return `${setupRxHex} 00 D0 00 03 40 07 01`;
      }
      if (curSh === '740' && up.startsWith('A0')) return '300 A1 0F 8A FF 32 FF';
      if (curSh === '740' && up.endsWith('00021089')) return '300 10 00 02 50 89';
      if (curSh === '740' && up.endsWith('00021A9B')) return '300 11 00 06 5A 9B 31 32 33 34';
      if (curSh === '740' && /^B[0-9A-F]0?$/.test(up)) return 'NO DATA';
      const m = up.match(/000221([0-9A-F]{2})$/);
      if (curSh === '740' && m) {
        const grp = Number.parseInt(m[1], 16);
        queriedGroups.push(grp);
        return groupResponses[grp] || 'NO DATA';
      }
      return 'NO DATA';
    });
  };

  // 2) vag_tp20_ext: 13 датчиков, getExtraSupportedSensorIds() -> ['ltft'], фильтрация pollCycle по activeSensorIds
  const extQueried = [];
  const extResponses = {
    1: '300 12 00 05 61 01 01 14 D2', // RPM=840
    15: ['300 23 00 0B 61 0F 5F 01 02', '300 14 5F 01 01 5F 01 00'].join('\r\n'), // mis c1=2, c2=1, c3=0
    16: '300 12 00 05 61 10 5F 01 03', // mis c4=3
    20: [
      '300 23 00 0E 61 14 03 0A FA',
      '300 24 03 0A C8 03 0A 96 03',
      '300 15 0A 64'
    ].join('\r\n'), // kr c1..c4
    32: ['300 23 00 08 61 20 14 0A 8A', '300 14 14 0A 90'].join('\r\n'), // ltft idle + part
    93: [
      '300 23 00 0B 61 5D 01 0A 0A',
      '300 14 02 0A 0A 04 0A 78'
    ].join('\r\n'), // cam phase cell 2
    115: [
      '300 25 00 0E 61 73 01 0A 0A',
      '300 26 02 0A 0A 12 FA 64 12',
      '300 17 FA 78'
    ].join('\r\n') // boost req=1000, act=1200
  };
  const protoExt = new VagTp20Protocol(makeTp20Elm(0x01, extResponses, extQueried), vagExt);
  protoExt.delay = async () => {};
  await protoExt.initEcu();
  assert.strictEqual(protoExt.customPids.length, 13);
  assert.deepStrictEqual(protoExt.getExtraSupportedSensorIds(), ['ltft']);

  // cycle 0 опрашивает все группы
  const extFrame0 = await protoExt.pollCycle();
  assert.ok(extFrame0);
  assert.strictEqual(extFrame0.customSensors.vag_tp20_mis_c1, 2);
  assert.strictEqual(extFrame0.customSensors.vag_tp20_mis_c4, 3);
  assert.strictEqual(extFrame0.customSensors.vag_tp20_boost_act, 1200);
  assert.ok(Math.abs(extFrame0.ltft - 1.3) < 0.15);

  // Пропускаем cycle 1; на cycle 2 период группы 115 = 2: без виджета 115 не опрашивается
  await protoExt.pollCycle(['rpm', 'temp']);
  extQueried.length = 0;
  const idleIds = collectActiveObdSensorIds({
    visibleWidgetIds: ['hero-gauges', 'temp'],
    oscChannelId: 'rpm',
    isOscModalOpen: false,
    isSpeedTestActiveOrOpen: false
  });
  await protoExt.pollCycle(idleIds); // cycle 2
  assert.strictEqual(extQueried.includes(115), false, 'Group 115 must be skipped when no boost widget is active');

  // cycle 3: период 3 для групп 15/16/20 -> добавляем custom:vag_tp20_mis_c1 и custom:vag_tp20_kr_c2 через collectActiveObdSensorIds
  extQueried.length = 0;
  const misAndKrIds = collectActiveObdSensorIds({
    visibleWidgetIds: ['hero-gauges', 'custom:vag_tp20_mis_c1', 'custom:vag_tp20_kr_c2'],
    oscChannelId: 'rpm',
    isOscModalOpen: false,
    isSpeedTestActiveOrOpen: false
  });
  await protoExt.pollCycle(misAndKrIds); // cycle 3
  assert.strictEqual(extQueried.includes(15), true, 'Group 15 must be polled when custom:vag_tp20_mis_c1 is active');
  assert.strictEqual(extQueried.includes(20), true, 'Group 20 must be polled when custom:vag_tp20_kr_c2 is active');
  assert.strictEqual(extQueried.includes(16), false, 'Group 16 must stay skipped when custom:vag_tp20_mis_c4 is inactive');

  // cycle 4: период 2 для 115 -> работает и прямой префикс custom:
  extQueried.length = 0;
  await protoExt.pollCycle(['custom:vag_tp20_boost_act']); // cycle 4
  assert.strictEqual(extQueried.includes(115), true, 'Group 115 must accept custom:-prefixed activeSensorIds');

  // cycle 5, 6 -> cycle 7 (период 7 для групп 32 и 93): extra-ltft включает группу 32, custom:vag_tp20_cam_phase включает группу 93
  await protoExt.pollCycle(['rpm']); // cycle 5
  await protoExt.pollCycle(['rpm']); // cycle 6
  extQueried.length = 0;
  const ltftAndCamIds = collectActiveObdSensorIds({
    visibleWidgetIds: ['hero-gauges', 'extra-ltft', 'custom:vag_tp20_cam_phase'],
    oscChannelId: 'rpm',
    isOscModalOpen: false,
    isSpeedTestActiveOrOpen: false
  });
  await protoExt.pollCycle(ltftAndCamIds); // cycle 7
  assert.strictEqual(extQueried.includes(32), true, 'Group 32 must be polled when extra-ltft (ltft) is active');
  assert.strictEqual(extQueried.includes(93), true, 'Group 93 must be polled when custom:vag_tp20_cam_phase is active');

  // 3) vag_tp20_dsg (0x02): 6 датчиков, oilTemp в getExtraSupportedSensorIds(), фильтрация групп 004 и 019
  const dsgQueried = [];
  const dsgResponses = {
    1: '300 12 00 05 61 01 01 14 D2', // RPM=840
    4: ['300 23 00 0B 61 04 5F 01 03', '300 14 5F 01 00 0E 64 28'].join('\r\n'), // gear=3, press=0.005*100*40=20 bar
    19: [
      '300 23 00 0E 61 13 05 0A B4',
      '300 24 05 0A B9 05 0A BE 05',
      '300 15 0A C3'
    ].join('\r\n') // oil=80C, mech=85C, c1=90C, c2=95C
  };
  const protoDsg = new VagTp20Protocol(makeTp20Elm(0x02, dsgResponses, dsgQueried), vagDsg);
  protoDsg.delay = async () => {};
  await protoDsg.initEcu();
  assert.strictEqual(protoDsg.customPids.length, 6);
  assert.deepStrictEqual(protoDsg.getExtraSupportedSensorIds(), ['oilTemp']);

  const dsgFrame0 = await protoDsg.pollCycle();
  assert.ok(dsgFrame0);
  assert.strictEqual(dsgFrame0.customSensors.vag_dsg_tp20_gear, 3);
  assert.strictEqual(dsgFrame0.customSensors.vag_dsg_tp20_press, 20);
  assert.strictEqual(dsgFrame0.customSensors.vag_dsg_tp20_t_oil, 80);
  assert.strictEqual(dsgFrame0.customSensors.vag_dsg_tp20_t_mech, 85);
  assert.strictEqual(dsgFrame0.customSensors.vag_dsg_tp20_t_c1, 90);
  assert.strictEqual(dsgFrame0.customSensors.vag_dsg_tp20_t_c2, 95);
  assert.strictEqual(dsgFrame0.oilTemp, 80);

  // cycle 1 пропустит 004 (период 2) и 019 (период 5); на cycle 2 проверяем 004 с custom:vag_dsg_tp20_gear
  await protoDsg.pollCycle(['rpm']); // cycle 1
  dsgQueried.length = 0;
  const dsgGearIds = collectActiveObdSensorIds({
    visibleWidgetIds: ['hero-gauges', 'custom:vag_dsg_tp20_gear'],
    oscChannelId: 'rpm',
    isOscModalOpen: false,
    isSpeedTestActiveOrOpen: false
  });
  await protoDsg.pollCycle(dsgGearIds); // cycle 2
  assert.strictEqual(dsgQueried.includes(4), true, 'DSG group 004 must be polled when custom:vag_dsg_tp20_gear is active');
  assert.strictEqual(dsgQueried.includes(19), false);

  // На cycle 5 проверяем группу 019 через extra-oil-temp (targetField: oilTemp)
  await protoDsg.pollCycle(['rpm']); // cycle 3
  await protoDsg.pollCycle(['rpm']); // cycle 4
  dsgQueried.length = 0;
  const dsgOilIds = collectActiveObdSensorIds({
    visibleWidgetIds: ['hero-gauges', 'extra-oil-temp'],
    oscChannelId: 'rpm',
    isOscModalOpen: false,
    isSpeedTestActiveOrOpen: false
  });
  await protoDsg.pollCycle(dsgOilIds); // cycle 5
  assert.strictEqual(dsgQueried.includes(19), true, 'DSG group 019 must be polled when extra-oil-temp (oilTemp) is active');

  // 4) Все три targetField (ltft, boostKpa, oilTemp) и исключение неподдерживаемой группы после cycle 0
  const allTargetsProfile = {
    id: 'vag_tp20_targets_test',
    name: 'VAG TP 2.0 Targets',
    protocolType: 'vag_tp20',
    moduleAddr: 0x01,
    vagMeasuringGroups: [
      {
        group: 32,
        title: 'LTFT',
        skipCyclesTarget: 0,
        cells: [{ cellIndex: 0, id: 't_ltft', title: 'LTFT', unit: '%', decimals: 1, targetField: 'ltft' }]
      },
      {
        group: 115,
        title: 'Boost',
        skipCyclesTarget: 0,
        cells: [{ cellIndex: 0, id: 't_boost', title: 'Boost', unit: 'кПа', decimals: 1, targetField: 'boostKpa' }]
      },
      {
        group: 134,
        title: 'Oil',
        skipCyclesTarget: 0,
        cells: [{ cellIndex: 0, id: 't_oil', title: 'Oil', unit: '°C', decimals: 1, targetField: 'oilTemp' }]
      }
    ]
  };
  const targetsQueried = [];
  const targetsProto = new VagTp20Protocol(
    makeTp20Elm(
      0x01,
      {
        1: '300 12 00 05 61 01 01 14 D2',
        32: '300 12 00 05 61 20 14 0A 90',
        115: '300 12 00 05 61 73 08 0A 78'
        // группа 134 намеренно отсутствует -> NO DATA
      },
      targetsQueried
    ),
    allTargetsProfile
  );
  targetsProto.delay = async () => {};
  await targetsProto.initEcu();
  assert.deepStrictEqual(
    targetsProto.getExtraSupportedSensorIds(),
    ['ltft', 'boostKpa', 'oilTemp'],
    'getExtraSupportedSensorIds must expose all three targetFields before cycle 0'
  );
  await targetsProto.pollCycle();
  assert.deepStrictEqual(
    targetsProto.getExtraSupportedSensorIds(),
    ['ltft', 'boostKpa'],
    'Unsupported group 134 must be excluded from getExtraSupportedSensorIds after cycle 0'
  );
});
