/**
 * Регрессионные тесты протоколов ВАЗ (J7.2 / Bosch 7.9.7 / M86 / K-Line) и VAG TP 2.0.
 */

import assert from 'node:assert';
import { test } from 'vitest';
import { ElmState } from '../src/core/elm-state.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20.ts';
import { VazBodyScanner, VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import { makeFakeElm } from './helpers/test-env.js';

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
  const vazProto = new VazExtendedProtocol(elmJ72, { id: 'vaz_auto', name: 'ВАЗ Авто', ecuFamily: 'auto' });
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
    state: new ElmState(),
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
  const vazB797 = new VazExtendedProtocol(elmB797, { id: 'vaz_b797', name: 'Bosch 7.9.7+', ecuFamily: 'vaz_b797' });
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
  const vazCan = new VazExtendedProtocol(elmVazCan, { id: 'vaz_m86', name: 'M86', ecuFamily: 'vaz_m86' });
  vazCan.delay = async () => {};
  await vazCan.initEcu();
  const lastAtz = canCmds.lastIndexOf('ATZ');
  const lastFc = Math.max(canCmds.lastIndexOf('ATFCSM1'), canCmds.lastIndexOf('ATFCSH7E0'));
  assert.ok(lastFc > lastAtz, 'VAZ CAN Flow Control must be configured AFTER _canDelegate.initEcu() AT Z');
});
