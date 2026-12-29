/**
 * Эталонные unit-тесты для ВАЗ Bosch ME17.9.7 / ME17.9.71 (K-Line и CAN),
 * сверенные по декомпиляции OpenDiag 2.17.27 (`kl.java`, `se.java`).
 */

import { describe, expect, it } from 'vitest';
import { VazExtendedProtocol, VazFrameParsers } from '../src/core/protocols/vaz';
import { VazCanFrameParsers, VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds';
import { VAZ_ECU_FAMILIES } from '../src/core/protocols/vaz-firmware-registry';
import type { ElmTransportLike } from '../src/core/types';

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
    await expect(proto.runActuatorTest('unknown_actuator', { durationMs: 10 })).rejects.toThrow(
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
    await expect(proto.runActuatorTest('unknown_actuator', { durationMs: 10 })).rejects.toThrow(
      /не поддерживается/
    );
  });
});
