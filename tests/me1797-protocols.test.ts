/**
 * Эталонные unit-тесты для всех 4 вариантов Bosch ME17.9.7 / ME17.9.71 (ВАЗ и УАЗ, K-Line и CAN),
 * сверенные по декомпиляции OpenDiag 2.17.27 (`kl.java`, `se.java`, `wf.java`, `hf.java`, `lg.java`, `ah.java`).
 */

import { describe, expect, it } from 'vitest';
import { VazExtendedProtocol, VazFrameParsers } from '../src/core/protocols/vaz';
import { VazCanFrameParsers, VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds';
import { identifyEcuFirmware, VAZ_ECU_FAMILIES } from '../src/core/protocols/vaz-firmware-registry';
import type { ElmTransportLike } from '../src/core/types';
import { getActuatorCatalogForFamily } from '../src/features/actuators/catalog';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
}

function writeU16BE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = (val >>> 8) & 0xff;
  buf[off + 1] = val & 0xff;
}

function writeS16BE(buf: Uint8Array, off: number, val: number): void {
  writeU16BE(buf, off, val & 0xffff);
}

function encodeCan11IsoTp(payload: Uint8Array): string {
  if (payload.length <= 7) {
    const pci = payload.length.toString(16).toUpperCase().padStart(2, '0');
    const body = Array.from(payload, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(
      ' '
    );
    return `7E8 ${pci} ${body}`;
  }
  const lenHi = ((payload.length >> 8) & 0x0f).toString(16).toUpperCase();
  const lenLo = (payload.length & 0xff).toString(16).toUpperCase().padStart(2, '0');
  const lines: string[] = [];
  lines.push(
    `7E8 1${lenHi} ${lenLo} ${Array.from(payload.subarray(0, 6), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`
  );
  let idx = 6;
  let seq = 1;
  while (idx < payload.length) {
    const slice = payload.subarray(idx, idx + 7);
    lines.push(
      `7E8 2${(seq & 0x0f).toString(16).toUpperCase()} ${Array.from(slice, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`
    );
    idx += 7;
    seq += 1;
  }
  return lines.join('\r');
}

function makeFakeElm(handler: (cmd: string) => string): ElmTransportLike {
  return {
    isConnected: true,
    log: () => {},
    send: async (cmd: string) => handler(cmd)
  };
}

describe('Bosch ME17.9.7 / ME17.9.71 OpenDiag 2.17.27 reference vectors', () => {
  it('1) VAZ ME17.9.7(1) K-Line (kl.java): 61 01/02/03/07, 1-byte roughRoad, MAF scale, and 1-2-3-4 IM + starter 0E', async () => {
    // 61 01 (M74/ME17 K-Line, OpenDiag kl.java G1)
    const b01 = new Uint8Array(61);
    b01[0] = 0x61;
    b01[1] = 0x01;
    b01[2] = 2; // dtcCount
    b01[3] = 141; // 14.1 V
    writeU16BE(b01, 4, 184); // 90.0 C
    writeU16BE(b01, 6, 3400); // 850 rpm
    b01[8] = 40; // 50 km/h
    b01[9] = 16; // 12.0 deg
    writeU16BE(b01, 10, 500); // 3.17 ms
    writeU16BE(b01, 12, 205); // ~5.0 %
    writeU16BE(b01, 14, 16384); // pedalPos = 25.0 %
    writeU16BE(b01, 16, 1280); // frlLoad = 30.0 %
    writeU16BE(b01, 18, 110); // maf = 11.0 kg/h (param_129)
    b01[20] = 128; // targetLambda = 1.000 (param_205)
    b01[21] = 150; // o2Volt = 0.75 V
    b01[22] = 45; // o2Period = 0.45 s
    b01[23] = 120; // o2Volt2 = 0.60 V
    writeU16BE(b01, 24, 32768); // lambdaCorr = 1.000 / stft = 0% (param_209)
    b01[26] = 64; // altitudeFactor = 1.000
    writeS16BE(b01, 27, -250); // addAdapt = -0.100
    writeU16BE(b01, 29, 32768); // multAdapt = 1.000 / ltft = 0% (param_211)
    b01[31] = 0xf0; // o2RegI = -16 / 4096 = -0.004 (param_212)
    b01[32] = 64; // catAgingFactor = 64 / 256 = 0.250 (param_213)
    writeU16BE(b01, 33, 400); // fuelRate = 0.86 l/h
    b01[35] = 104; // intakeTemp = 30.0 C
    writeU16BE(b01, 36, 32768); // purgeRate = 50.0 %
    writeU16BE(b01, 38, 4096); // purgeFuelConc = 4096 / 16384 = 0.250 (param_217)
    b01[44] = 0x00;
    b01[45] = 0x69; // throttleAirLeak = 10.5 kg/h (param_220)
    b01[53] = 0x41; // fuelPump (0x01) + fan1 (0x40)
    b01[54] = 0x79; // idle (0x01) + o2Ready (0x08) + lambda (0x10) + o2_2_ready (0x20) + o2_2_loop (0x40)
    b01[55] = 0x98; // misfirePaused (0x08) + roughRoadFlag (0x10) + mil (0x80)
    b01[60] = 0xff; // trailing byte must NOT overwrite flags

    const parsed01 = VazFrameParsers.parseM74KlineFrame2101(toHex(b01));
    expect(parsed01).not.toBeNull();
    expect(parsed01?.customSensors.pedalPos).toBe(25);
    expect(parsed01?.maf).toBe(11);
    expect(parsed01?.targetLambda).toBe(1);
    expect(parsed01?.lambdaCorr).toBe(1);
    expect(parsed01?.stft).toBe(0);
    expect(parsed01?.multAdapt).toBe(1);
    expect(parsed01?.ltft).toBe(0);
    expect(parsed01?.o2Period).toBe(0.45);
    expect(parsed01?.addAdapt).toBe(-0.1);
    expect(parsed01?.customSensors.o2RegI).toBe(-0.004);
    expect(parsed01?.customSensors.catAgingFactor).toBe(0.25);
    expect(parsed01?.purgeRate).toBe(50);
    expect(parsed01?.customSensors.purgeFuelConc).toBe(0.25);
    expect(parsed01?.customSensors.throttleAirLeak).toBe(10.5);
    expect(parsed01?.flags.fuelPump).toBe(true);
    expect(parsed01?.flags.fan1).toBe(true);
    expect(parsed01?.flags.idle).toBe(true);
    expect(parsed01?.flags.o2Ready).toBe(true);
    expect(parsed01?.flags.lambda).toBe(true);
    expect(parsed01?.flags.misfirePaused).toBe(true);
    expect(parsed01?.flags.roughRoadFlag).toBe(true);
    expect(parsed01?.flags.o2_2_loop).toBe(true);
    expect(parsed01?.flags.o2_2_ready).toBe(true);
    expect(parsed01?.flags.mil).toBe(true);

    // 61 03: MAF voltage for vaz_me1797/vaz_m74k vs period / 10 for vaz_m74/vaz_m75 (even when raw <= 1023!)
    // TPS1/2 at b[7..10], Pedal1/2 at b[11..14], O2_1 at b[15], O2_2 at b[18], KnockBg at b[21] (no roughRoad!)
    const b03 = new Uint8Array(26);
    b03[0] = 0x61;
    b03[1] = 0x03;
    b03[2] = 148;
    writeU16BE(b03, 5, 205); // raw <= 1023: ~1.002 V on ME17/M74K, 20.5 on M74/M75
    writeU16BE(b03, 7, Math.round((0.75 * 1024) / 1.25)); // TPS1 = 0.75 V
    writeU16BE(b03, 11, Math.round(0.95 * 310.3)); // Pedal1 = 0.95 V
    b03[15] = 18; // O2_1 = 0.45 V
    b03[18] = 24; // O2_2 = 0.60 V
    b03[21] = 128; // adcKnockBg = 128 * 5 / 256 = 2.500 V (1-byte K-Line!)
    b03[22] = 0xff;
    b03[23] = 128; // adcFanMidpointV (only M74/M75, NOT VAZ ME17 K-Line kl.java ID 14)
    b03[24] = 42; // adcAltSignal (only M74/M75)

    const adcMe17 = VazFrameParsers.parseM74KlineFrame2103(toHex(b03), null, {
      familyId: 'vaz_me1797'
    });
    expect(adcMe17?.adc.maf).toBeCloseTo(1.002, 3);
    expect(adcMe17?.adc.tps).toBeCloseTo(0.75, 2);
    expect(adcMe17?.customSensors.adcPedal1).toBeCloseTo(0.95, 2);
    expect(adcMe17?.adc.o2).toBe(0.45);
    expect(adcMe17?.adc.o2_2).toBe(0.6);
    expect(adcMe17?.customSensors.adcKnockBg).toBe(2.5);
    expect(adcMe17?.adc.roughRoad).toBeNull();
    expect(adcMe17?.customSensors.adcFanMidpointV).toBeUndefined();
    expect(adcMe17?.customSensors.adcAltSignal).toBeUndefined();

    const adcM74 = VazFrameParsers.parseM74KlineFrame2103(toHex(b03), null, {
      familyId: 'vaz_m74'
    });
    expect(adcM74?.adc.maf).toBe(20.5);
    expect(adcM74?.customSensors.adcKnockBg).toBe(2.5);
    expect(adcM74?.adc.roughRoad).toBeNull();
    expect(adcM74?.customSensors.adcFanMidpointV).toBeCloseTo(12.058, 2);
    expect(adcM74?.customSensors.adcAltSignal).toBe(42);

    // Polling 21 01 + 21 02 (tick 4) + 21 07 (tick 6) and IM 1-2-3-4 + 0E on vaz_me1797 K-Line
    const b02 = new Uint8Array(46);
    b02[0] = 0x61;
    b02[1] = 0x02;
    writeU16BE(b02, 34, 3); // cyl1 = 3
    writeU16BE(b02, 42, 3); // total = 3

    const b07 = new Uint8Array(32);
    b07[0] = 0x61;
    b07[1] = 0x07;
    writeU16BE(b07, 18, 13107); // 1.000 V
    b07[26] = 4; // 3.0 deg

    const sent: string[] = [];
    const b01ZeroRpm = new Uint8Array(b01);
    writeU16BE(b01ZeroRpm, 6, 0);
    b01ZeroRpm[8] = 0;

    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '2101') return toHex(b01ZeroRpm);
      if (up === '2102') return toHex(b02);
      if (up === '2107') return toHex(b07);
      if (up.startsWith('30')) return `70${up.slice(2, 4)}01`;
      return 'OK';
    });

    const proto = new VazExtendedProtocol(elm, { id: 'vaz_me1797', ecuFamily: 'vaz_me1797' });
    proto.delay = async () => {};
    proto.detectedFamily = VAZ_ECU_FAMILIES.vaz_me1797;
    proto.detectedBus = 'KLINE';
    proto.isInitialized = true;

    for (let i = 0; i < 6; i++) {
      await proto.pollCycle();
    }
    expect(sent).toContain('2102');
    expect(sent).toContain('2107');
    expect(proto.latestData.misfires.cyl1).toBe(3);
    expect(proto.latestData.customSensors.knockLevelCyl1).toBe(1);

    sent.length = 0;
    expect(await proto.runActuatorTest('inj2_test', { durationMs: 10 })).toBe(true);
    expect(sent).toContain('300206FF'); // 1-2-3-4 order: cyl 2 -> ID 02
    expect(await proto.runActuatorTest('starter_on', { durationMs: 10 })).toBe(true);
    expect(sent).toContain('300E06FF');
    await expect(proto.runActuatorTest('adapt_throttle', { durationMs: 10 })).rejects.toThrow(
      /не поддерживается/
    );
  });

  it('2) VAZ ME17.9.7(1) CAN (se.java): no shift even if p[4]!=0, signed 220002 roughCyl, 220003 MAF /10 & switches in p[26], 1-2-3-4 IM', async () => {
    // 62 00 01 with p[4] = 0x01 (non-zero high byte of 2-byte temp = 256*0.75 - 48 = 144 C), plus decoy p[62..63]
    const b01 = new Uint8Array(67);
    b01.set([0x62, 0x00, 0x01], 0);
    const p1 = b01.subarray(1);
    p1[2] = 1; // dtcCount
    p1[3] = 142; // 14.2 V
    p1[4] = 0x01;
    p1[5] = 0x00; // 256 * 0.75 - 48 = 144.0 C (NOT shifted!)
    writeU16BE(p1, 6, 3600); // 900 rpm
    p1[8] = 0; // 0 km/h
    writeU16BE(p1, 62, 1600); // decoy 100 kPa — must NOT trigger MAP for vaz_me1797!

    expect(VazCanFrameParsers.detectMapFrom220001(b01, { familyId: 'vaz_me1797' })).toBe(false);
    const parsed01 = VazCanFrameParsers.parseFrame220001(b01, null, { familyId: 'vaz_me1797' });
    expect(parsed01?.temp).toBe(144);
    expect(parsed01?.rpm).toBe(900);
    expect(parsed01?.dtcCount).toBe(1);
    expect(parsed01?.mapKpa).toBe(0);

    // 62 00 02: signed _s16be roughCyl for vaz_me1797 vs unsigned _u16be for vaz_m74_can
    const b02 = new Uint8Array(55);
    b02.set([0x62, 0x00, 0x02], 0);
    const p2 = b02.subarray(1);
    writeS16BE(p2, 18, -1000); // signed: -1000 * 8.583069e-5 - 2.8125 = -2.898; unsigned: 64536 * 8.583069e-5 - 2.8125 = 2.727
    const parsed02VazMe17 = VazCanFrameParsers.parseFrame220002(b02, null, {
      familyId: 'vaz_me1797'
    });
    const parsed02M74 = VazCanFrameParsers.parseFrame220002(b02, null, {
      familyId: 'vaz_m74_can'
    });
    expect(parsed02VazMe17?.customSensors.roughCyl1).toBe(-2.898);
    expect(parsed02M74?.customSensors.roughCyl1).toBe(2.727);

    // 62 00 03: MAF always / 10 (even when raw <= 1023), switches in p[26] (NOT p[25])
    const b03 = new Uint8Array(28);
    b03.set([0x62, 0x00, 0x03], 0);
    const p3 = b03.subarray(1);
    writeU16BE(p3, 5, 250); // 25.0 kg/h (raw <= 1023!)
    p3[25] = 0x00; // NOT switches on se.java
    p3[26] = 0x05; // brake1 (bit 0) + clutch (bit 2)
    const parsed03 = VazCanFrameParsers.parseFrame220003(b03, null, { familyId: 'vaz_me1797' });
    expect(parsed03?.adc.maf).toBe(25);
    expect(parsed03?.customSensors.adcBrakeSwitch1).toBe(1);
    expect(parsed03?.customSensors.adcBrakeSwitch2).toBe(0);
    expect(parsed03?.customSensors.adcClutchSwitch).toBe(1);
    expect(parsed03?.customSensors.adcAcSwitch).toBe(0);
    expect(parsed03?.customSensors.adcAcPressureV).toBeUndefined();

    // IM: 1-2-3-4 + starter 0E, no 220006/22000B requests
    const sent: string[] = [];
    writeU16BE(p1, 6, 0); // rpm = 0 for IM
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '220001') return encodeCan11IsoTp(b01);
      if (up.startsWith('2F00')) return `7E8 04 6F 00 ${up.slice(4, 6)} ${up.slice(6, 8)}`;
      return 'OK';
    });
    const proto = new VazCanUdsProtocol(elm, { id: 'vaz_me1797_can', ecuFamily: 'vaz_me1797_can' });
    proto.delay = async () => {};
    await proto.initEcu();
    expect(proto.isMapVariant).toBe(false);
    expect(proto.getAdcProfile()).toBe('vaz_can_freq_maf');
    for (let i = 0; i < 8; i++) await proto.pollCycle();
    expect(sent).not.toContain('220006');
    await proto.readEcuInfo();
    expect(sent).not.toContain('22000B');

    // CAN 22 00 05: j72 schema + starterDriveBefore5KmSec / starterDriveAfter5KmSec (BE bytes 82..85)
    const b05 = new Uint8Array(87);
    b05.set([0x62, 0x00, 0x05], 0);
    const p5 = b05.subarray(1);
    p5.set(Buffer.from('XTA212140G0000001'), 2);
    p5.set(Buffer.from('2016-05-12'), 19);
    p5.set(Buffer.from('B515HJ4'), 29);
    p5.set(Buffer.from('2121401'), 36);
    p5[43] = 0x10; // mileage = 1.6 km
    writeU16BE(p5, 82, 45); // starterDriveBefore5KmSec = 45 s (BE)
    writeU16BE(p5, 84, 120); // starterDriveAfter5KmSec = 120 s (BE)
    const rec05 = VazCanFrameParsers.parseFrame220005(b05);
    expect(rec05?.schema).toBe('j72');
    expect(rec05?.manufactureDate).toBe('2016-05-12');
    expect(rec05?.sparePartCode).toBe('B515HJ4');
    expect(rec05?.engineSerial).toBe('2121401');
    expect(rec05?.starterDriveBefore5KmSec).toBe(45);
    expect(rec05?.starterDriveAfter5KmSec).toBe(120);

    sent.length = 0;
    expect(await proto.runActuatorTest('inj3_test', { durationMs: 10 })).toBe(true);
    expect(sent).toContain('2F000306FF'); // 1-2-3-4 order: cyl 3 -> ID 03
    expect(await proto.runActuatorTest('starter_on', { durationMs: 10 })).toBe(true);
    expect(sent).toContain('2F000E06FF');
    await expect(proto.runActuatorTest('adapt_throttle', { durationMs: 10 })).rejects.toThrow(
      /не поддерживается/
    );
  });

  it('3) UAZ ME17.9.71 CAN (wf.java): VS35 vs VS36, MAP p[62..63]/256, 220002/03/04/06/07/0B, and 1-3-4-2 IM', async () => {
    // 62 00 01 (wf.java): p[4]=0 still uses UAZ layout, no dtcCount from p[2], flags at p[52..54], MAP p[62..63]/256
    const b01 = new Uint8Array(67);
    b01.set([0x62, 0x00, 0x01], 0);
    const p1 = b01.subarray(1);
    p1[2] = 99; // NOT dtcCount in wf.java!
    p1[3] = 140; // 14.0 V
    p1[4] = 0; // -48.0 C — must STILL use wf.java layout!
    writeU16BE(p1, 5, 3200); // 800 rpm
    p1[7] = 0; // 0 km/h
    writeU16BE(p1, 17, 115); // maf = 11.5 kg/h (param_129)
    p1[19] = 128; // targetLambda = 1.000
    writeU16BE(p1, 25, 32768); // lambdaCorr = 1.000 / stft = 0%
    writeU16BE(p1, 30, 32768); // multAdapt = 1.000 / ltft = 0%
    p1[32] = 0x10; // o2RegI = 16 / 4096 = 0.004 (param_212)
    p1[33] = 128; // catAgingFactor = 128 / 256 = 0.500 (param_213)
    writeS16BE(p1, 39, -4096); // purgeFuelConc = -4096 / 16384 = -0.250 (param_217)
    writeU16BE(p1, 44, 120); // throttleAirLeak = 12.0 kg/h (param_220)
    p1[51] = 0x61; // cat + o2 + o2Heater
    p1[52] = 0x49; // fuelPump (0x01) + acRequest (0x08) + fan1 (0x40)
    p1[53] = 0x1d; // idle (0x01) + purgeActive (0x04) + o2Ready (0x08) + lambda (0x10)
    p1[54] = 0x82; // knock (0x02) + mil (0x80)
    writeU16BE(p1, 55, 100); // timeSinceReset = 600 min, hours = 10.0
    writeU16BE(p1, 57, 0xabcd); // ecuChecksum = 0xABCD
    p1[60] = 0xff; // NOT f60 flags!
    writeU16BE(p1, 62, 25600); // mapKpa = 25600 / 256 = 100.0 kPa (wf.java case 66!)

    expect(VazCanFrameParsers.detectMapFrom220001(b01, { familyId: 'uaz_me17971_can_vs36' })).toBe(
      true
    );
    const d01 = VazCanFrameParsers.parseFrame220001(b01, null, {
      familyId: 'uaz_me17971_can_vs36'
    });
    expect(d01?.dtcCount).toBe(0);
    expect(d01?.temp).toBe(-48);
    expect(d01?.rpm).toBe(800);
    expect(d01?.maf).toBe(11.5);
    expect(d01?.targetLambda).toBe(1);
    expect(d01?.lambdaCorr).toBe(1);
    expect(d01?.multAdapt).toBe(1);
    expect(d01?.customSensors.o2RegI).toBe(0.004);
    expect(d01?.customSensors.catAgingFactor).toBe(0.5);
    expect(d01?.customSensors.purgeFuelConc).toBe(-0.25);
    expect(d01?.customSensors.throttleAirLeak).toBe(12);
    expect(d01?.readiness.cat).toBe(true);
    expect(d01?.readiness.o2).toBe(true);
    expect(d01?.readiness.o2Heater).toBe(true);
    expect(d01?.flags.idle).toBe(true);
    expect(d01?.flags.acRequest).toBe(true);
    expect(d01?.flags.fuelPump).toBe(true);
    expect(d01?.flags.fan1).toBe(true);
    expect(d01?.flags.mil).toBe(true);
    expect(d01?.flags.knock).toBe(true);
    expect(d01?.flags.lambda).toBe(true);
    expect(d01?.flags.o2Ready).toBe(true);
    expect(d01?.flags.purgeActive).toBe(true);
    expect(d01?.flags.misfirePaused).toBe(false);
    expect(d01?.timeSinceReset).toBe(600);
    expect(d01?.timeSinceResetHours).toBe(10);
    expect(d01?.ecuChecksum).toBe(0xabcd);
    expect(d01?.mapKpa).toBe(100);
    expect(d01?.boostKpa).toBe(-1.3);

    // 62 00 02 (wf.java J1): offsets 17..45
    const b02 = new Uint8Array(47);
    b02.set([0x62, 0x00, 0x02], 0);
    const p2 = b02.subarray(1);
    writeS16BE(p2, 17, 0); // roughRef = Math.round(-2.8125 * 1000) / 1000 = -2.812
    writeS16BE(p2, 19, 100); // roughCyl1 = 0.711
    writeS16BE(p2, 21, -100); // roughCyl2 = -0.711
    writeS16BE(p2, 23, 200); // roughCyl3 = 1.421
    writeS16BE(p2, 25, -200); // roughCyl4 = -1.421
    writeU16BE(p2, 27, 1);
    writeU16BE(p2, 29, 2);
    writeU16BE(p2, 31, 3);
    writeU16BE(p2, 33, 4);
    writeU16BE(p2, 35, 10);
    writeU16BE(p2, 38, 5);
    writeU16BE(p2, 40, 6);
    writeU16BE(p2, 42, 7);
    writeU16BE(p2, 44, 8);
    const d02 = VazCanFrameParsers.parseFrame220002(b02, null, {
      familyId: 'uaz_me17971_can_vs36'
    });
    expect(d02?.customSensors.roughRef).toBe(-2.812);
    expect(d02?.customSensors.roughCyl1).toBe(0.711);
    expect(d02?.customSensors.roughCyl2).toBe(-0.711);
    expect(d02?.misfires.cyl1).toBe(1);
    expect(d02?.misfires.cyl4).toBe(4);
    expect(d02?.misfires.total).toBe(10);
    expect(d02?.misfires.cycle).toBe(26);

    // 62 00 03 (wf.java K1): TPS1/2 p[7..10], Pedal1/2 p[11..14], O2_1/2 p[15..16]/p[19..20], KnockBg p[23..24] (no roughRoad!)
    const b03 = new Uint8Array(28);
    b03.set([0x62, 0x00, 0x03], 0);
    const p3 = b03.subarray(1);
    writeU16BE(p3, 5, 512); // MAP ADC = 512 * 5 / 1024 = 2.500 V
    writeU16BE(p3, 7, Math.round((0.7 * 1024) / 1.25)); // tps1 = 0.700 V
    writeU16BE(p3, 11, Math.round(1.0 * 310.3)); // adcPedal1 = 1.000 V
    writeU16BE(p3, 13, Math.round(0.5 * 310.3)); // adcPedal2 = 0.500 V
    writeU16BE(p3, 15, 100); // o2 = 0.500 V
    writeU16BE(p3, 17, 10); // o2Resist1 = 20 Ohm
    writeU16BE(p3, 19, 140); // o2_2 = 0.700 V
    writeU16BE(p3, 21, 12); // o2Resist2 = 24 Ohm
    writeU16BE(p3, 23, 4096); // adcKnockBg = 4096 * 5 / 8192 = 2.500 V
    writeU16BE(p3, 25, 256); // adcHumidityV = 256 * 5 / 1024 = 1.250 V
    const d03 = VazCanFrameParsers.parseFrame220003(b03, null, {
      familyId: 'uaz_me17971_can_vs36'
    });
    expect(d03?.adc.maf).toBe(2.5);
    expect(d03?.adc.tps).toBeCloseTo(0.7, 2);
    expect(d03?.customSensors.adcPedal1).toBeCloseTo(1, 2);
    expect(d03?.customSensors.adcPedal2).toBeCloseTo(0.5, 2);
    expect(d03?.adc.o2).toBe(0.5);
    expect(d03?.adc.o2Resist1).toBe(20);
    expect(d03?.adc.o2_2).toBe(0.7);
    expect(d03?.adc.o2Resist2).toBe(24);
    expect(d03?.customSensors.adcKnockBg).toBe(2.5);
    expect(d03?.adc.roughRoad).toBeNull();
    expect(d03?.customSensors.adcHumidityV).toBe(1.25);
    expect(d03?.customSensors.adcBrakeSwitch1).toBeUndefined();

    // 62 00 06 (wf.java M1): VS35 (ID 39) omits p[6..10], VS36 (ID 41) includes them + me17TransferCaseMode
    const b06 = new Uint8Array([
      0x62, 0x00, 0x06, 0x33, 0x01, 0xf4, 0x02, 204, 0x05, 0x00, 0x04, 0x00
    ]);
    const d06Vs35 = VazCanFrameParsers.parseFrame220006Me17(b06, null, {
      familyId: 'uaz_me17971_can_vs35'
    });
    const d06Vs36 = VazCanFrameParsers.parseFrame220006Me17(b06, null, {
      familyId: 'uaz_me17971_can_vs36'
    });
    expect(d06Vs35?.customSensors.me17TransferCaseMode).toBe(3); // (0x33 >> 4) & 7
    expect(d06Vs35?.customSensors.me17Gear).toBe(2);
    expect(d06Vs35?.customSensors.me17BatteryChargePct).toBeUndefined();
    expect(d06Vs36?.customSensors.me17TransferCaseMode).toBe(3);
    expect(d06Vs36?.customSensors.me17BatteryChargePct).toBe(80);
    expect(d06Vs36?.customSensors.me17AirTargetIdle).toBeCloseTo(2, 1);

    // 62 00 0B (wf.java O1): cruise-control / speed-limiter state in p[3]
    const b0b = new Uint8Array([0x62, 0x00, 0x0b, 0x05, 0x1b, 12, 0x80, 0x00]); // p[3]=0x1B: state=3, mode=2, flag=true
    const cat0b = VazCanFrameParsers.parseFrame22000B(b0b, null, {
      familyId: 'uaz_me17971_can_vs36'
    });
    expect(cat0b?.me17CruiseMode).toBe(2);
    expect(cat0b?.me17CruiseState).toBe(3);
    expect(cat0b?.me17CruiseFlag).toBe(true);

    // 62 00 07 (wf.java N1): p[17..24] * 5 / 8192, p[25..30] * 0.75
    const b07 = new Uint8Array(32);
    b07.set([0x62, 0x00, 0x07], 0);
    const p7 = b07.subarray(1);
    writeU16BE(p7, 17, 4096); // 2.500 V
    writeU16BE(p7, 19, 2048); // 1.250 V
    writeU16BE(p7, 21, 2048); // 1.250 V
    writeU16BE(p7, 23, 4096); // 2.500 V
    p7[25] = 2; // 1.50 deg
    p7[26] = 4; // 3.00 deg
    p7[27] = 6; // 4.50 deg
    p7[28] = 8; // 6.00 deg
    p7[29] = 10; // 7.50 deg
    p7[30] = 12; // 9.00 deg
    const d07 = VazCanFrameParsers.parseFrame220007(b07, null, {
      familyId: 'uaz_me17971_can_vs36'
    });
    expect(d07?.customSensors.knockLevelCyl1).toBe(2.5);
    expect(d07?.customSensors.knockLevelCyl2).toBe(1.25);
    expect(d07?.customSensors.sparkRetardCyl1).toBe(1.5);
    expect(d07?.customSensors.sparkRetardCyl4).toBe(6);
    expect(d07?.customSensors.knockRetardBase).toBe(7.5);
    expect(d07?.customSensors.knockRetardMax).toBe(9);

    // 62 00 04 (wf.java L1): u32be p[2..5], p[6..7]*6, p[8], 12 words p[9..32], p[33]
    const b04 = new Uint8Array(35);
    b04.set([0x62, 0x00, 0x04], 0);
    const p4 = b04.subarray(1);
    p4[2] = 0x00;
    p4[3] = 0x01;
    p4[4] = 0x86;
    p4[5] = 0xa0; // 100000
    writeU16BE(p4, 6, 50); // 300
    p4[8] = 7;
    for (let i = 0; i < 12; i++) writeU16BE(p4, 9 + i * 2, 100 + i);
    p4[33] = 42;
    const d04 = VazCanFrameParsers.parseFrame220004Me17(b04);
    expect(d04?.customSensors.me17Frame04Total).toBe(100000);
    expect(d04?.customSensors.me17Frame04Time).toBe(300);
    expect(d04?.customSensors.me17Frame04Flag).toBe(7);
    expect(d04?.customSensors.me17Counter1).toBe(100);
    expect(d04?.customSensors.me17Counter12).toBe(111);
    expect(d04?.customSensors.me17Frame04Tail).toBe(42);

    // readEcuInfo uses 220004 (NOT 220005), IM uses 1-3-4-2 (inj3 -> ID 02), _tryCanIdent reads both SW & HW
    writeU16BE(p1, 5, 0); // rpm = 0 for IM
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '220091') {
        return encodeCan11IsoTp(
          new Uint8Array([0x62, 0x00, 0x91, ...Buffer.from('316300-3763015-00')])
        );
      }
      if (up === '22009A') {
        return encodeCan11IsoTp(new Uint8Array([0x62, 0x00, 0x9a, ...Buffer.from('10SW005072')]));
      }
      if (up === '220001') return encodeCan11IsoTp(b01);
      if (up === '220004') return encodeCan11IsoTp(b04);
      if (up.startsWith('2F00')) return `7E8 04 6F 00 ${up.slice(4, 6)} ${up.slice(6, 8)}`;
      return 'OK';
    });
    const autoProto = new VazExtendedProtocol(elm, { id: 'vaz_auto', ecuFamily: 'auto' });
    autoProto.delay = async () => {};
    const ident = await autoProto._tryCanIdent();
    expect(ident?.firmware).toBe('10SW005072');
    expect(ident?.hardwareId).toBe('316300-3763015-00');
    const identMatch = identifyEcuFirmware({
      softwareId: ident?.firmware,
      hardwareId: ident?.hardwareId,
      busHint: 'CAN'
    });
    expect(identMatch?.familyId).toBe('uaz_me17971_can_vs35');
    expect(identMatch?.brand).toBe('uaz');

    const proto = new VazCanUdsProtocol(elm, {
      id: 'uaz_me17971_can_vs35',
      ecuFamily: 'uaz_me17971_can_vs35'
    });
    proto.delay = async () => {};
    await proto.initEcu();
    expect(proto.getAdcProfile()).toBe('vaz_can_map');
    expect(proto.customPids.some((p) => p.id === 'me17BatteryChargePct')).toBe(false);
    const info = await proto.readEcuInfo();
    expect(sent).toContain('220004');
    expect(sent).not.toContain('220005');
    expect(info.hardwareId).toBe('316300-3763015-00');
    expect(info.calibrationId).toBe('10SW005072');
    expect(info.me17Service04?.counters[11]).toBe(111);
    expect(proto.latestData.customSensors.me17Counter12).toBe(111);

    sent.length = 0;
    expect(await proto.runActuatorTest('inj3_test', { durationMs: 10 })).toBe(true);
    expect(sent).toContain('2F000206FF'); // 1-3-4-2 order: cyl 3 -> ID 02
  });

  it('4) UAZ ME17.9.7 / ME17.9.71 K-Line (hf/lg/ah.java): MT/ET/MAP/ME17.9.71 MAP, v1=0 & v1=2, 2104 recorder, and registry', async () => {
    // Registry check: 316300-3763015 -> uaz_me17971_map (K-Line) / uaz_me17971_can_vs35 (CAN)
    expect(identifyEcuFirmware({ hardwareId: '316300-3763015-00' })?.familyId).toBe(
      'uaz_me17971_map'
    );
    expect(identifyEcuFirmware({ hardwareId: '316300-3763015-00', busHint: 'CAN' })?.familyId).toBe(
      'uaz_me17971_can_vs35'
    );
    expect(identifyEcuFirmware({ softwareId: 'VM32B187', busHint: 'KLINE' })?.familyId).toBe(
      'uaz_me1797_mt'
    );
    expect(identifyEcuFirmware({ softwareId: 'VM35B292', busHint: 'KLINE' })?.familyId).toBe(
      'uaz_me1797_et'
    );
    expect(identifyEcuFirmware({ softwareId: 'VM36B390', busHint: 'KLINE' })?.familyId).toBe(
      'uaz_me1797_map'
    );
    expect(identifyEcuFirmware({ softwareId: 'VS35B571', busHint: 'KLINE' })?.familyId).toBe(
      'uaz_me17971_map'
    );
    expect(identifyEcuFirmware({ softwareId: 'VS36B580', busHint: 'CAN' })?.familyId).toBe(
      'uaz_me17971_can_vs36'
    );

    // K-Line 61 01 with v1 = 0 (ME17.9.7 MT/ET/MAP)
    const b0 = new Uint8Array(120);
    b0[0] = 0x61;
    b0[1] = 0x01;
    writeU16BE(b0, 2, 3400); // 850 rpm
    writeU16BE(b0, 23, 32768); // pedalPos = floor(32768 * 100 / 65536) = 50
    writeU16BE(b0, 46, 6400); // airTargetIdle = 10.0 kg/h
    b0[48] = 0x03; // lambda + o2Ready
    b0[49] = 141; // 14.1 V
    writeU16BE(b0, 50, 205); // maf ADC = 1.001 V
    writeU16BE(b0, 52, 200); // tps1 = 0.645 V
    writeU16BE(b0, 54, 1300); // tps2 = 4.195 V
    writeU16BE(b0, 56, 300); // pedal1 = 0.968 V
    writeU16BE(b0, 58, 150); // pedal2 = 0.484 V
    b0[60] = 90; // o2 = 0.450 V
    b0[61] = 120; // o2_2 = 0.600 V
    b0[62] = 64; // adcKnockBg = 0.250 V
    b0[63] = 125; // adcHumidityV = 1.250 V
    writeU16BE(b0, 66, 5); // misfires cyl1 = 5
    b0[106] = 2; // dtcCount = 2
    b0[107] = 0x08; // idle
    writeU16BE(b0, 108, 7680); // speed = 60 km/h
    b0[116] = 0x01; // fuelPump

    const d0 = VazFrameParsers.parseMe1797KlineFrame2101(toHex(b0));
    expect(d0?.customSensors.pedalPos).toBe(50);
    expect(d0?.airTargetIdle).toBe(10);
    expect(d0?.voltage).toBe(14.1);
    expect(d0?.adc.volt).toBe(14.1);
    expect(d0?.adc.maf).toBeCloseTo(1.001, 3);
    expect(d0?.adc.tps).toBe(0.645);
    expect(d0?.customSensors.adcTps2).toBe(4.195);
    expect(d0?.customSensors.adcPedal1).toBe(0.968);
    expect(d0?.customSensors.adcPedal2).toBe(0.484);
    expect(d0?.adc.o2).toBe(0.45);
    expect(d0?.adc.o2_2).toBe(0.6);
    expect(d0?.customSensors.adcKnockBg).toBe(0.25);
    expect(d0?.misfires.cyl1).toBe(5);
    expect(d0?.speed).toBe(60);

    // MT (hf.java ID 35) skips pedalPos & adcPedal1..2
    const d0Mt = VazFrameParsers.parseMe1797KlineFrame2101(toHex(b0), null, {
      familyId: 'uaz_me1797_mt'
    });
    expect(d0Mt?.customSensors.pedalPos).toBeUndefined();
    expect(d0Mt?.customSensors.adcPedal1).toBeUndefined();
    expect(d0Mt?.customSensors.adcPedal2).toBeUndefined();
    expect(d0Mt?.adc.maf).toBeCloseTo(1.001, 3);

    // K-Line 61 01 with v1 = 2 (UAZ ME17.9.71 MAP, ID 38, ah.java) — MAP tail b[v1+127..130]
    const b2 = new Uint8Array(133);
    b2[0] = 0x61;
    b2[1] = 0x01;
    writeU16BE(b2, 2, 3600); // 900 rpm
    writeU16BE(b2, 48, 7680); // v1+46: airTargetIdle = 12.0 kg/h
    b2[50] = 0x03; // v1+48: lambda + o2Ready
    b2[51] = 138; // v1+49: 13.8 V
    writeU16BE(b2, 52, 999); // v1+50: decoy MAF word — skipped on MAP!
    writeU16BE(b2, 54, 250); // v1+52: tps1 = 0.807 V
    b2[62] = 100; // v1+60: o2 = 0.500 V
    writeU16BE(b2, 68, 7); // v1+66: misfires cyl1 = 7
    b2[108] = 3; // v1+106: dtcCount = 3
    b2[109] = 0x08; // v1+107: idle
    writeU16BE(b2, 110, 10240); // v1+108: speed = 80 km/h
    b2[118] = 0x09; // v1+116: fuelPump + mil
    writeU16BE(b2, 129, 819); // v1+127: MAP ADC = 819 * 5 / 1024 = 3.999 V
    writeU16BE(b2, 131, 25088); // v1+129: mapKpa = 25088 / 256 = 98.0 kPa

    const d2ByLen = VazFrameParsers.parseMe1797KlineFrame2101(toHex(b2), null, {
      familyId: 'uaz_me17971_map'
    });
    expect(d2ByLen?.airTargetIdle).toBe(12);
    expect(d2ByLen?.voltage).toBe(13.8);
    expect(d2ByLen?.adc.maf).toBeCloseTo(3.999, 2);
    expect(d2ByLen?.mapKpa).toBe(98);
    expect(d2ByLen?.adc.tps).toBe(0.807);
    expect(d2ByLen?.adc.o2).toBe(0.5);
    expect(d2ByLen?.misfires.cyl1).toBe(7);
    expect(d2ByLen?.dtcCount).toBe(3);
    expect(d2ByLen?.speed).toBe(80);
    expect(d2ByLen?.flags.fuelPump).toBe(true);
    expect(d2ByLen?.flags.mil).toBe(true);

    // Same v1=2 shift triggered by hardwareId on shorter frame (< 133 bytes)
    const d2ByHw = VazFrameParsers.parseMe1797KlineFrame2101(toHex(b2.subarray(0, 122)), null, {
      hardwareId: '316300-3763015'
    });
    expect(d2ByHw?.voltage).toBe(13.8);
    expect(d2ByHw?.speed).toBe(80);

    // K-Line 21 04 service recorder (34 bytes BE, no v1 shift)
    const b04Kline = new Uint8Array(34);
    b04Kline[0] = 0x61;
    b04Kline[1] = 0x04;
    b04Kline[2] = 0x00;
    b04Kline[3] = 0x01;
    b04Kline[4] = 0x86;
    b04Kline[5] = 0xa0; // 100000
    writeU16BE(b04Kline, 6, 50); // 300
    b04Kline[8] = 3;
    for (let i = 0; i < 12; i++) writeU16BE(b04Kline, 9 + i * 2, 200 + i);
    b04Kline[33] = 19;
    const rec04Kline = VazFrameParsers.parseMe1797KlineFrame2104(toHex(b04Kline));
    expect(rec04Kline?.total).toBe(100000);
    expect(rec04Kline?.time).toBe(5);
    expect(rec04Kline?.flag).toBe(3);
    expect(rec04Kline?.counters[0]).toBe(20);
    expect(rec04Kline?.counters[11]).toBe(21);
    expect(rec04Kline?.tail).toBe(19);

    const klineSent: string[] = [];
    const klineElm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      klineSent.push(up);
      if (up === '2104') return toHex(b04Kline);
      return 'OK';
    });
    const klineMapProto = new VazExtendedProtocol(klineElm, {
      id: 'uaz_me17971_map',
      ecuFamily: 'uaz_me17971_map'
    });
    klineMapProto.delay = async () => {};
    klineMapProto.detectedBus = 'KLINE';
    klineMapProto.detectedFamily = VAZ_ECU_FAMILIES.uaz_me17971_map;
    klineMapProto.isInitialized = true;
    expect(klineMapProto.getAdcProfile()).toBe('vaz_can_map');
    expect(klineMapProto.capabilities.recorder2105).toBe(false);
    const klineInfo = await klineMapProto.readEcuInfo();
    expect(klineSent).toContain('2104');
    expect(klineSent).not.toContain('2105');
    expect(klineInfo.me17Service04?.counters[11]).toBe(21);

    // Actuator catalog for UAZ ME17.9.7 K-Line (b18_im_menu.xml): no 0E, no 50, no 55, no 60
    const catUazKline = getActuatorCatalogForFamily('uaz_me1797_et', { bus: 'KLINE' });
    expect(catUazKline.relays.some((r) => r.id === 'starter_on')).toBe(false);
    expect(catUazKline.relays.some((r) => r.id === 'adapt_throttle')).toBe(false);
    expect(catUazKline.relays.some((r) => r.id === 'diff_lock_on')).toBe(false);
    expect(catUazKline.regulators.some((r) => r.key === 'throttleOpen')).toBe(false);
  });
});
