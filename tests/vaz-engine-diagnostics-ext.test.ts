import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItelmaM73Protocol } from '../src/core/protocols/m73';
import {
  VAZ_M74_KLINE_2102_CUSTOM_PIDS,
  VAZ_M74_KLINE_2107_CUSTOM_PIDS,
  VAZ_M74_KLINE_EXTRA_FLAG_KEYS,
  VAZ_M74_KLINE_EXTRA_SENSOR_IDS,
  VAZ_ME1797_KLINE_EXTRA_FLAG_KEYS,
  VAZ_ME1797_KLINE_EXTRA_SENSOR_IDS,
  VazExtendedProtocol,
  VazFrameParsers
} from '../src/core/protocols/vaz';
import {
  M86_EXTRA_DIDS,
  VAZ_CAN_22000C_CNG_CUSTOM_PIDS,
  VAZ_CAN_220001_CUSTOM_PIDS,
  VAZ_CAN_220002_CUSTOM_PIDS,
  VAZ_CAN_220006_ME17_CUSTOM_PIDS,
  VAZ_CAN_220007_CUSTOM_PIDS,
  VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS,
  VazCanFrameParsers,
  VazCanUdsProtocol
} from '../src/core/protocols/vaz-can-uds';
import { VAZ_ECU_FAMILIES } from '../src/core/protocols/vaz-firmware-registry';
import {
  decodeRcoByte,
  encodeRcoByte,
  MP70_RAM_CHANNELS,
  parseMp70ReadMemoryChannel,
  VazLegacyKlineProtocol,
  validateRcoValue
} from '../src/core/protocols/vaz-legacy-kline';
import type { ElmTransportLike } from '../src/core/types';
import {
  adjustRcoAction,
  encodeRcoRawByte,
  formatRcoValue,
  getActuatorCatalogForFamily,
  rcoValue,
  resetActuatorsFeatureState,
  saveRcoToEcuAction,
  setRcoValueAction,
  validateRcoRange
} from '../src/features/actuators/index';
import {
  ADC_CHANNELS,
  CNG_ADC_CHANNELS,
  EXTENDED_ADC_CHANNELS,
  formatExtendedAdcValue
} from '../src/features/adc/index';
import { customSensors, resetTelemetryState, updateAdc } from '../src/state/telemetry';

function toHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes, (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join('');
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
  const firstChunk = Array.from(payload.subarray(0, 6), (b) =>
    b.toString(16).toUpperCase().padStart(2, '0')
  ).join(' ');
  lines.push(`7E8 1${lenHi} ${lenLo} ${firstChunk}`);
  let idx = 6;
  let seq = 1;
  while (idx < payload.length) {
    const slice = payload.subarray(idx, idx + 7);
    const body = Array.from(slice, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    lines.push(`7E8 2${(seq & 0x0f).toString(16).toUpperCase()} ${body}`);
    idx += 7;
    seq += 1;
  }
  return lines.join('\r');
}

function makeFakeElm(handler: (cmd: string) => string): ElmTransportLike {
  return {
    isConnected: true,
    send: async (cmd: string) => handler(cmd),
    log: () => {},
    state: {
      getSummary: () => ({
        chipName: 'ELM327 v1.5',
        isClone: false,
        protocol: '6'
      })
    }
  } as unknown as ElmTransportLike;
}

function buildSample620001(opts?: { rpm?: number; speed?: number }): Uint8Array {
  const b = new Uint8Array(67);
  b[0] = 0x62;
  b[1] = 0x00;
  b[2] = 0x01;
  b[4] = 140; // 14.0V
  b[5] = 0x00;
  b[6] = 184; // 90°C
  const rpmRaw = Math.round((opts?.rpm ?? 840) * 4);
  b[7] = (rpmRaw >> 8) & 0xff;
  b[8] = rpmRaw & 0xff;
  b[9] = Math.round((opts?.speed ?? 0) / 1.25);
  b[63] = 0x02;
  b[64] = 0x40; // MAP 36 kPa
  b[65] = 0x06;
  b[66] = 0x55; // Baro ~101.3 kPa
  return b;
}

describe('M86 extra DIDs (22 2035..2A01) and rare polling', () => {
  it('parses all M86 extra DIDs and writes numeric values into customSensors', () => {
    const target = VazCanFrameParsers.parseFrame220001(buildSample620001());
    expect(target).not.toBeNull();

    const p2035 = VazCanFrameParsers.parseM86ExtraDid(
      new Uint8Array([0x62, 0x20, 0x35, 0x09]),
      target
    );
    expect(p2035?.value).toBe(9);
    expect(p2035?.sensorKey).toBe('m86Did2035');
    expect(target?.customSensors.m86Did2035).toBe(9);

    const p2039 = VazCanFrameParsers.parseM86ExtraDid(
      new Uint8Array([0x62, 0x20, 0x39, 0x0d, 0xac]),
      target
    );
    expect(p2039?.value).toBe(3.5);
    expect(target?.customSensors.m86Did2039).toBe(3.5);

    const p2093 = VazCanFrameParsers.parseM86ExtraDid(
      new Uint8Array([0x62, 0x20, 0x93, 0x02]),
      target
    );
    expect(p2093?.value).toBe('OK');
    expect(target?.customSensors.m86Did2093).toBe(2);

    const p222a = VazCanFrameParsers.parseM86ExtraDid(
      new Uint8Array([0x62, 0x22, 0x2a, 0x01, 0xf4]),
      target
    );
    expect(p222a?.value).toBe(50);
    expect(target?.customSensors.m86Did222A).toBe(50);

    const p2a01 = VazCanFrameParsers.parseM86ExtraDid(
      new Uint8Array([0x62, 0x2a, 0x01, 0x01]),
      target
    );
    expect(p2a01?.value).toBe(true);
    expect(target?.customSensors.m86Did2A01).toBe(1);
    expect(M86_EXTRA_DIDS).toHaveLength(14);
  });

  it('polls M86 extra DIDs only on rare cycles (tick 12, 24) and auto-disables NRC DIDs', async () => {
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '220001') return encodeCan11IsoTp(buildSample620001());
      if (up === '220002' || up === '220007') return '7E8 03 7F 22 31';
      if (up === '222035') return '7E8 04 62 20 35 07';
      if (up === '222039') return '7E8 03 7F 22 31'; // unsupported -> auto-disable
      if (up === '22203A') return '7E8 04 62 20 3A 01';
      if (up === '22203B') return '7E8 04 62 20 3B 00';
      return 'OK';
    });

    const proto = new VazCanUdsProtocol(elm, { id: 'vaz_m86', ecuFamily: 'vaz_m86' });
    proto.delay = async () => {};
    await proto.initEcu();

    // Ticks 1..11 must NOT poll extra DIDs
    for (let i = 0; i < 11; i++) {
      await proto.pollCycle();
    }
    expect(sent.some((c) => c === '222035')).toBe(false);

    // Tick 12 polls first 2 DIDs: 2035 (OK) and 2039 (NRC -> disabled)
    await proto.pollCycle();
    expect(sent.filter((c) => c === '222035')).toHaveLength(1);
    expect(sent.filter((c) => c === '222039')).toHaveLength(1);
    expect(proto.latestData.customSensors.m86Did2035).toBe(7);

    // Next rare tick (tick 24) advances round-robin to 203A and 203B
    for (let i = 0; i < 12; i++) {
      await proto.pollCycle();
    }
    expect(sent.filter((c) => c === '22203A')).toHaveLength(1);
    expect(sent.filter((c) => c === '22203B')).toHaveLength(1);

    // On-demand read skips already NRC-disabled 2039
    const before2039Count = sent.filter((c) => c === '222039').length;
    await proto.readM86ExtraDids(['2035', '2039']);
    expect(sent.filter((c) => c === '222039')).toHaveLength(before2039Count);
  });
});

describe('Factory CNG (vaz_m86_cng / uaz_m86)', () => {
  it('registers vaz_m86_cng in firmware registry and parses 22 00 0C + 22 00 04 with gas corrections and imbalance', () => {
    expect(VAZ_ECU_FAMILIES.vaz_m86_cng).toBeDefined();
    expect(VAZ_ECU_FAMILIES.vaz_m86_cng.bus).toBe('CAN');

    // Extended 62 00 0C frame (39 bytes total: 0x62 + p[0..37])
    const cng0c = new Uint8Array(39);
    cng0c[0] = 0x62;
    cng0c[1] = 0x00;
    cng0c[2] = 0x0c;
    cng0c[3] = 141; // 14.1 V
    cng0c[4] = 0x0d;
    cng0c[5] = 0x20; // 840 RPM (3360 * 0.25)
    cng0c[6] = 0x00;
    cng0c[7] = 184; // 90°C coolant
    cng0c[8] = 112; // 36°C gas temp (112*0.75-48)
    cng0c[9] = 0x1d;
    cng0c[10] = 0x4c; // 1875 mbar low pressure (7500*0.25)
    cng0c[11] = 104; // 30°C intake
    cng0c[12] = 0xb4;
    cng0c[13] = 0x00; // 180.0 bar tank pressure (46080/256)
    cng0c[14] = 160; // 80% gas level
    cng0c[15] = 100; // 50% petrol level
    cng0c[16] = 1; // gas mode
    cng0c[17] = 0x05;
    cng0c[18] = 0x00; // 10.0 mg/cycle
    cng0c[19] = 0x02;
    cng0c[20] = 0xee; // 4.80 ms gas inj time (750 * 0.0064)
    cng0c[21] = 0x04;
    cng0c[22] = 0x00; // 24.0% rel air fill
    cng0c[23] = 200; // 100% gas mix
    cng0c[24] = 1; // reducer valve open
    cng0c[25] = 1; // shutoff valve open
    cng0c[26] = 164; // 75°C reducer temp (164*0.75-48)
    // Extended tail: p[26..27] = cng0c[27..28] gas add adapt (+500 -> +0.200)
    cng0c[27] = 0x01;
    cng0c[28] = 0xf4;
    // p[28..29] = cng0c[29..30] gas mult adapt (34406 / 32768 = 1.050)
    cng0c[29] = 0x86;
    cng0c[30] = 0x66;
    // p[30..37] = cng0c[31..38] gas cylinder imbalance cyl1..4
    cng0c[31] = 0x06;
    cng0c[32] = 0x66; // +0.050
    cng0c[33] = 0xf9;
    cng0c[34] = 0x9a; // -0.050
    cng0c[35] = 0x00;
    cng0c[36] = 0x00; // 0
    cng0c[37] = 0x0c;
    cng0c[38] = 0xcc; // +0.100

    const parsed = VazCanFrameParsers.parseFrame22000CCng(cng0c);
    expect(parsed).not.toBeNull();
    expect(parsed?.customSensors.cngTankPressBar).toBe(180);
    expect(parsed?.customSensors.cngLowPressMbar).toBe(1875);
    expect(parsed?.customSensors.cngGasTemp).toBe(36);
    expect(parsed?.customSensors.cngReducerTemp).toBe(75);
    expect(parsed?.customSensors.cngGasInjTimeMs).toBe(4.8);
    expect(parsed?.customSensors.cngActiveFuelMode).toBe(1);
    expect(parsed?.customSensors.cngGasAddAdapt).toBe(0.2);
    expect(parsed?.customSensors.cngGasMultAdapt).toBe(1.05);
    expect(parsed?.customSensors.cngGasImbalanceCyl1).toBe(0.05);
    expect(parsed?.customSensors.cngGasImbalanceCyl2).toBe(-0.05);
    expect(parsed?.customSensors.cngGasImbalanceCyl3).toBe(0);
    expect(parsed?.customSensors.cngGasImbalanceCyl4).toBe(0.1);

    // 62 00 04 CNG ADC frame (including optional refuel switch byte)
    const cng04 = new Uint8Array([0x62, 0x00, 0x04, 128, 102, 64, 150, 180, 204, 110, 250]);
    const adc = VazCanFrameParsers.parseFrame220004Cng(cng04);
    expect(adc?.customSensors.cngAdcGasTemp).toBe(2.5);
    expect(adc?.customSensors.cngAdcHighPress).toBeCloseTo(3.984, 3);
    expect(adc?.customSensors.cngAdcReducerTemp).toBeCloseTo(2.148, 3);
    expect(adc?.customSensors.cngAdcRefuelSwitch).toBeCloseTo(4.883, 3);
  });

  it('probes CNG frames on uaz_m86 and auto-disables them on NRC for gasoline-only ECU', async () => {
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '220001') return encodeCan11IsoTp(buildSample620001());
      if (up === '220003') {
        const b = new Uint8Array(24);
        b[0] = 0x62;
        b[1] = 0x00;
        b[2] = 0x03;
        b[3] = 148;
        return encodeCan11IsoTp(b);
      }
      if (up === '22000C' || up === '220004' || up === '220007' || up === '22200D') {
        return '7E8 03 7F 22 31';
      }
      return 'OK';
    });

    const uaz = new VazCanUdsProtocol(elm, { id: 'uaz_m86', ecuFamily: 'uaz_m86' });
    uaz.delay = async () => {};
    await uaz.initEcu();
    expect(uaz.isCngCandidate).toBe(true);

    // Tick 3 probes 22000C once, receives NRC 31 -> tick 6 skips 22000C
    for (let i = 0; i < 6; i++) {
      await uaz.pollCycle();
    }
    expect(sent.filter((c) => c === '22000C')).toHaveLength(1);

    // First ADC cycle probes 220004 once -> NRC disables it for subsequent ADC cycles
    await uaz.pollAdcCycle();
    await uaz.pollAdcCycle();
    expect(sent.filter((c) => c === '220004')).toHaveLength(1);
  });
});

describe('Knock frames (K-Line 21 07 & CAN 22 00 07) and extended ADC (up to 24 channels)', () => {
  beforeEach(() => {
    resetTelemetryState();
  });

  it('parses CAN 22 00 07 knock background noise and per-cylinder spark retards', () => {
    const f07 = new Uint8Array(33);
    f07[0] = 0x62;
    f07[1] = 0x00;
    f07[2] = 0x07;
    // p[18..25] = f07[19..26]
    const writeBe = (idx: number, val: number) => {
      f07[idx] = (val >> 8) & 0xff;
      f07[idx + 1] = val & 0xff;
    };
    writeBe(19, 13107); // 1.000 V
    writeBe(21, 19661); // 1.500 V
    writeBe(23, 26214); // 2.000 V
    writeBe(25, 13107); // 1.000 V
    // p[26..31] = f07[27..32]
    f07[27] = 4; // 3.00 deg
    f07[28] = 0; // 0.00 deg
    f07[29] = 8; // 6.00 deg
    f07[30] = 2; // 1.50 deg
    f07[31] = 10; // 7.50 deg base
    f07[32] = 12; // 9.00 deg max

    const res = VazCanFrameParsers.parseFrame220007(f07);
    expect(res).not.toBeNull();
    expect(res?.customSensors.knockLevelCyl1).toBe(1);
    expect(res?.customSensors.knockLevelCyl2).toBe(1.5);
    expect(res?.customSensors.knockLevelCyl3).toBe(2);
    expect(res?.customSensors.knockLevelCyl4).toBe(1);
    expect(res?.customSensors.knockNoiseAvg).toBe(1.375);
    expect(res?.customSensors.adcKnockBg).toBe(1.375);
    expect(res?.knockVolt).toBe(1.375);
    expect(res?.customSensors.sparkRetardCyl1).toBe(3);
    expect(res?.customSensors.sparkRetardCyl3).toBe(6);
    expect(res?.sparkRetard).toBe(6);
    expect(res?.customSensors.knockRetardBase).toBe(7.5);
    expect(res?.customSensors.knockRetardMax).toBe(9);
  });

  it('parses K-Line M74 21 07 knock frame and auto-disables on NRC in pollCycle', async () => {
    const f2107 = new Uint8Array(32);
    f2107[0] = 0x61;
    f2107[1] = 0x07;
    f2107[18] = 0x33;
    f2107[19] = 0x33; // 13107 -> 1.000 V
    f2107[20] = 0x33;
    f2107[21] = 0x33;
    f2107[22] = 0x66;
    f2107[23] = 0x66; // 26214 -> 2.000 V
    f2107[24] = 0x66;
    f2107[25] = 0x66;
    f2107[26] = 2; // 1.50°
    f2107[27] = 6; // 4.50°
    f2107[28] = 0;
    f2107[29] = 4; // 3.00°
    f2107[30] = 8; // 6.00°
    f2107[31] = 10; // 7.50°

    const parsed = VazFrameParsers.parseM74KlineFrame2107(toHex(f2107));
    expect(parsed).not.toBeNull();
    expect(parsed?.customSensors.knockNoiseAvg).toBe(1.5);
    expect(parsed?.customSensors.sparkRetardCyl2).toBe(4.5);
    expect(parsed?.customSensors.knockRetardMax).toBe(7.5);
    expect(parsed?.sparkRetard).toBe(4.5);

    // Verify periodic K-Line M74 pollCycle reads 2107 on tick 6 and disables on NRC
    const sent: string[] = [];
    const m74Frame = new Uint8Array(60);
    m74Frame[0] = 0x61;
    m74Frame[1] = 0x01;
    m74Frame[3] = 140;
    m74Frame[6] = 0x0d;
    m74Frame[7] = 0x20;
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '1A91') return `5A91${Buffer.from('I444CE06').toString('hex').toUpperCase()}`;
      if (up === '2101') return toHex(m74Frame);
      if (up === '2102') return '7F2112';
      if (up === '2107') return '7F2112';
      return 'OK';
    });

    const vaz = new VazExtendedProtocol(elm, {
      id: 'vaz_m74',
      name: 'М74',
      ecuFamily: 'vaz_m74'
    });
    vaz.delay = async () => {};
    await vaz.initEcu();
    for (let i = 0; i < 12; i++) {
      await vaz.pollCycle();
    }
    expect(sent.filter((c) => c === '2107')).toHaveLength(1);
  });

  it('parses extended CAN ADC channels up to 31 and preserves 11-channel core ADC_CHANNELS', () => {
    expect(ADC_CHANNELS).toHaveLength(11);
    expect(EXTENDED_ADC_CHANNELS).toHaveLength(20);
    expect(ADC_CHANNELS.length + EXTENDED_ADC_CHANNELS.length).toBe(31);
    expect(CNG_ADC_CHANNELS).toHaveLength(8);
    expect(CNG_ADC_CHANNELS.some((c) => c.key === 'cngAdcRefuelSwitch')).toBe(true);

    const b03 = new Uint8Array(32);
    b03[0] = 0x62;
    b03[1] = 0x00;
    b03[2] = 0x03;
    b03[3] = 148; // volt
    b03[4] = 51; // temp
    b03[5] = 128; // airTemp
    b03[6] = 0x01;
    b03[7] = 0x00; // maf/map
    b03[8] = 0x02;
    b03[9] = 0x50; // tps1
    b03[10] = 0x0d;
    b03[11] = 0x80; // tps2
    b03[12] = 0x00;
    b03[13] = 155; // pedal1
    b03[14] = 0x00;
    b03[15] = 78; // pedal2
    b03[16] = 18; // o2 = 0.45 V
    b03[19] = 24; // o2_2 = 0.60 V
    b03[24] = 128; // p[23] = adcFanMidpointV (~12.058 V)
    b03[25] = 0x05; // p[24] = adcAltSignal
    b03[26] = 0x3d; // p[25] = brake1(1) + clutch(4) + ac(8) + diagFlag4(16) + diagFlag5(32)
    b03[27] = 128; // p[26] = adcAcPressureV = 2.500 V
    b03[28] = 125; // p[27] = adcAcPressureBar = 12.50 bar
    b03[29] = 65; // p[28] = 25°C
    b03[30] = 21; // p[29] = 840 rpm
    b03[31] = 64; // p[30] = adcHumidityV = 1.250 V

    const parsed = VazCanFrameParsers.parseFrame220003(b03, null, { familyId: 'vaz_m86' });
    expect(parsed).not.toBeNull();
    expect(parsed?.customSensors.adcFanMidpointV).toBeCloseTo(12.058, 2);
    expect(parsed?.customSensors.adcAltSignal).toBe(5);
    expect(parsed?.customSensors.adcBrakeSwitch1).toBe(1);
    expect(parsed?.customSensors.adcBrakeSwitch2).toBe(0);
    expect(parsed?.customSensors.adcClutchSwitch).toBe(1);
    expect(parsed?.customSensors.adcAcSwitch).toBe(1);
    expect(parsed?.customSensors.adcDiagFlag4).toBe(1);
    expect(parsed?.customSensors.adcDiagFlag5).toBe(1);
    expect(parsed?.customSensors.adcAcPressureV).toBe(2.5);
    expect(parsed?.customSensors.adcAcPressureBar).toBe(12.5);
    expect(parsed?.customSensors.adcExtraTemp).toBe(25);
    expect(parsed?.customSensors.adcExtraRpm).toBe(840);
    expect(parsed?.customSensors.adcHumidityV).toBe(1.25);

    updateAdc(parsed);
    expect(customSensors.value.adcAcPressureBar).toBe(12.5);
    expect(customSensors.value.adcClutchSwitch).toBe(1);
    expect(customSensors.value.adcExtraTemp).toBe(25);
    expect(customSensors.value.adcExtraRpm).toBe(840);

    const brakeMeta = EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcBrakeSwitch1');
    expect(brakeMeta && formatExtendedAdcValue(brakeMeta, 1)).toBe('Вкл');
    expect(brakeMeta && formatExtendedAdcValue(brakeMeta, 0)).toBe('Выкл');

    const ignMeta = EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcIgnDiag');
    const flag4Meta = EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcDiagFlag4');
    const flag5Meta = EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcDiagFlag5');
    const extraTempMeta = EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcExtraTemp');
    const extraRpmMeta = EXTENDED_ADC_CHANNELS.find((c) => c.key === 'adcExtraRpm');
    const refuelMeta = CNG_ADC_CHANNELS.find((c) => c.key === 'cngAdcRefuelSwitch');
    expect(ignMeta && formatExtendedAdcValue(ignMeta, 5)).toBe('5');
    expect(flag4Meta && formatExtendedAdcValue(flag4Meta, 1)).toBe('Вкл');
    expect(flag5Meta && formatExtendedAdcValue(flag5Meta, 0)).toBe('Выкл');
    expect(extraTempMeta && formatExtendedAdcValue(extraTempMeta, 25)).toBe('25 °C');
    expect(extraRpmMeta && formatExtendedAdcValue(extraRpmMeta, 840)).toBe('840 об/мин');
    expect(refuelMeta && formatExtendedAdcValue(refuelMeta, 4.883)).toBe('4.883 В');
  });
});

describe('VazCanUdsProtocol & VazExtendedProtocol: extra standard sensors and dynamic customPids', () => {
  it('exposes getExtraSupportedSensorIds() and frame-aware customPids in native UDS mode and hides them on OBD fallback or NRC', async () => {
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '220001') return encodeCan11IsoTp(buildSample620001());
      if (up === '220002' || up === '220007' || up === '22000C' || up === '220006') {
        return '7E8 03 7F 22 31';
      }
      return 'OK';
    });

    // 1) M74 CAN: before init -> empty; after native init -> 5 extra standard + 220001/02/07 customPids (no egasCh1..4)
    const m74 = new VazCanUdsProtocol(elm, { id: 'vaz_m74_can', ecuFamily: 'vaz_m74_can' });
    m74.delay = async () => {};
    expect(m74.getExtraSupportedSensorIds()).toEqual([]);
    expect(m74.customPids).toEqual([]);

    await m74.initEcu();
    expect(m74.nativeUdsActive).toBe(true);
    expect(m74.getExtraSupportedSensorIds()).toEqual([...VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS]);

    const m74Ids = m74.customPids.map((p) => p.id);
    for (const def of [
      ...VAZ_CAN_220001_CUSTOM_PIDS,
      ...VAZ_CAN_220002_CUSTOM_PIDS,
      ...VAZ_CAN_220007_CUSTOM_PIDS
    ]) {
      expect(m74Ids).toContain(def.id);
    }
    expect(m74Ids).not.toContain('egasCh1');
    expect(m74Ids).not.toContain('cngActiveFuelMode');
    expect(m74Ids).not.toContain('me17Gear');

    // NRC on 220002 (tick 4) and 220007 (tick 6) dynamically hides those groups from customPids
    for (let i = 0; i < 6; i++) {
      await m74.pollCycle();
    }
    const m74AfterNrcIds = m74.customPids.map((p) => p.id);
    expect(m74AfterNrcIds).toContain('pedalPos');
    expect(m74AfterNrcIds).not.toContain('roughCyl1');
    expect(m74AfterNrcIds).not.toContain('knockLevelCyl1');
    expect(m74AfterNrcIds).not.toContain('sparkRetardCyl1');

    // 2) M86 CNG / UAZ M86: exposes 22000C CNG PIDs with valueMaps and drops them on NRC
    const cng = new VazCanUdsProtocol(elm, { id: 'uaz_m86', ecuFamily: 'uaz_m86' });
    cng.delay = async () => {};
    await cng.initEcu();
    const cngIds = cng.customPids.map((p) => p.id);
    for (const def of VAZ_CAN_22000C_CNG_CUSTOM_PIDS) {
      expect(cngIds).toContain(def.id);
    }
    const fuelModeDef = cng.customPids.find((p) => p.id === 'cngActiveFuelMode');
    expect(fuelModeDef?.valueMap).toEqual({ '0': 'Бензин', '1': 'Газ' });
    for (let i = 0; i < 3; i++) {
      await cng.pollCycle();
    }
    expect(cng.customPids.map((p) => p.id)).not.toContain('cngActiveFuelMode');

    // 3) УАЗ ME17.9.71 CAN: exposes 220006 ME17 PIDs and drops them on NRC; ВАЗ ME17.9.7 CAN does not expose 220006
    const uazMe17 = new VazCanUdsProtocol(elm, { id: 'uaz_me1797', ecuFamily: 'uaz_me1797' });
    uazMe17.delay = async () => {};
    await uazMe17.initEcu();
    const uazMe17Ids = uazMe17.customPids.map((p) => p.id);
    for (const def of VAZ_CAN_220006_ME17_CUSTOM_PIDS) {
      expect(uazMe17Ids).toContain(def.id);
    }
    expect(uazMe17Ids).toContain('roughRef');
    for (let i = 0; i < 8; i++) {
      await uazMe17.pollCycle();
    }
    expect(uazMe17.customPids.map((p) => p.id)).not.toContain('me17Gear');

    const vazMe17 = new VazCanUdsProtocol(elm, { id: 'vaz_me1797', ecuFamily: 'vaz_me1797' });
    vazMe17.delay = async () => {};
    await vazMe17.initEcu();
    expect(vazMe17.customPids.map((p) => p.id)).not.toContain('me17Gear');
    expect(vazMe17.customPids.map((p) => p.id)).not.toContain('roughRef');

    // 4) OBD-II fallback: getExtraSupportedSensorIds() -> [] and no native CAN customPids
    const fallbackElm = {
      isConnected: true,
      send: async (cmd: string) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up === '220001') return '7E8 03 7F 22 31';
        if (up === '0100' || up === '01001') return '7E8 06 41 00 BE 3E B8 13';
        if (up === 'ATDPN') return 'A6';
        return 'OK';
      },
      log: () => {},
      state: null
    } as unknown as ElmTransportLike;
    const fb = new VazCanUdsProtocol(fallbackElm, { id: 'vaz_m86', ecuFamily: 'vaz_m86' });
    fb.delay = async () => {};
    await fb.initEcu();
    expect(fb.nativeUdsActive).toBe(false);
    expect(fb.getExtraSupportedSensorIds()).toEqual([]);
    expect(fb.customPids.map((p) => p.id)).not.toContain('pedalPos');

    // 5) VazExtendedProtocol forwards getExtraSupportedSensorIds() and customPids to _canDelegate
    const vaz = new VazExtendedProtocol(elm, {
      id: 'vaz_m86_cng',
      name: 'М86 CNG',
      ecuFamily: 'vaz_m86_cng'
    });
    vaz.delay = async () => {};
    const delegate = new VazCanUdsProtocol(elm, {
      id: 'vaz_m86_cng',
      ecuFamily: 'vaz_m86_cng'
    });
    delegate.delay = async () => {};
    await delegate.initEcu();
    vaz._canDelegate = delegate;
    vaz.isInitialized = true;
    vaz.detectedBus = 'CAN';

    expect(vaz.getExtraSupportedSensorIds()).toEqual([...VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS]);
    expect(vaz.customPids.map((p) => p.id)).toContain('cngActiveFuelMode');
    expect(vaz.customPids.map((p) => p.id)).toContain('pedalPos');
    for (let i = 0; i < 3; i++) {
      await vaz.pollCycle();
    }
    expect(vaz.customPids.map((p) => p.id)).not.toContain('cngActiveFuelMode');
  });
});

describe('UAZ Bosch ME17.9.71 CAN actuators (diff lock ID 60 & throttle ID 55)', () => {
  it('exposes diff_lock_on and throttleOpen for uaz_me1797 CAN and enforces safety checks', async () => {
    const uazCat = getActuatorCatalogForFamily('uaz_me1797', { bus: 'CAN' });
    expect(uazCat.relays.some((r) => r.id === 'diff_lock_on')).toBe(true);
    expect(uazCat.relays.some((r) => r.id === 'adapt_throttle')).toBe(true);
    expect(uazCat.regulators.some((r) => r.key === 'throttleOpen' && r.idHex === '55')).toBe(true);

    const vazCat = getActuatorCatalogForFamily('vaz_me1797', { bus: 'CAN' });
    expect(vazCat.relays.some((r) => r.id === 'diff_lock_on')).toBe(false);
    expect(vazCat.relays.some((r) => r.id === 'adapt_throttle')).toBe(false);
    expect(vazCat.relays.some((r) => r.id === 'starter_on')).toBe(true);
    expect(vazCat.regulators.some((r) => r.key === 'throttleOpen')).toBe(false);

    let rpm = 850;
    const sent: string[] = [];
    const buildUazMe17620001 = (r: number, spd: number): Uint8Array => {
      const b = new Uint8Array(64);
      b[0] = 0x62;
      b[1] = 0x00;
      b[2] = 0x01;
      const p = b.subarray(1);
      p[3] = 140;
      p[4] = 184; // 90 C (1-byte temp in wf.java)
      const rawRpm = Math.round(r * 4);
      p[5] = (rawRpm >> 8) & 0xff;
      p[6] = rawRpm & 0xff;
      p[7] = Math.round(spd / 1.25);
      return b;
    };
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '220001') return encodeCan11IsoTp(buildUazMe17620001(rpm, 0));
      if (up.startsWith('2F00')) return `7E8 04 6F 00 ${up.slice(4, 6)} ${up.slice(6, 8)}`;
      return 'OK';
    });

    const proto = new VazCanUdsProtocol(elm, { id: 'uaz_me1797', ecuFamily: 'uaz_me1797' });
    proto.delay = async () => {};
    await proto.initEcu();

    // Blocked when engine is running
    await expect(proto.runActuatorTest('diff_lock_on', { durationMs: 80 })).rejects.toThrow(
      /заглушенном ДВС/
    );
    await expect(proto.setActuatorSetpoint('55', 30)).rejects.toThrow(/0 об\/мин/);

    // Allowed when parked & engine off
    rpm = 0;
    expect(await proto.runActuatorTest('diff_lock_on', { durationMs: 80 })).toBe(true);
    expect(sent).toContain('2F006006FF');
    expect(sent).toContain('2F00600600');
    expect(sent).toContain('2F006000');

    expect(await proto.setActuatorSetpoint('55', 25)).toBe(true);
    expect(sent).toContain('2F00550719');
  });
});

describe('Bosch MP7.0 ReadMemoryByAddress (23 40000001..0D01) with NRC auto-disable', () => {
  it('parses RAM channels and disables individual NRC-rejected addresses without aborting others', async () => {
    expect(MP70_RAM_CHANNELS.some((c) => c.cmd === '2340000D01')).toBe(true);
    expect(MP70_RAM_CHANNELS.some((c) => c.cmd === '2340000101')).toBe(true);

    const chVolt = parseMp70ReadMemoryChannel('2340000401', '6394');
    expect(chVolt?.value).toBe(13.96);
    const chKnock = parseMp70ReadMemoryChannel('2340000D01', '6380');
    expect(chKnock?.value).toBe(2.5);

    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '2340000001') return '6333'; // MAF 0.996V
      if (up === '2340000101') return '7F2331'; // unsupported RAM address -> auto-disable
      if (up === '2340000201') return '6328'; // Temp 0.781V
      if (up === '2340000301') return '6318'; // TPS 0.469V
      if (up === '2340000401') return '6394'; // Volt 13.96V
      if (up === '2340000501') return '6319'; // O2 0.488V
      if (up === '2340000D01') return '6340'; // Knock RAM 0D -> 1.250V
      return 'OK';
    });

    const mp = new VazLegacyKlineProtocol(elm, {
      id: 'vaz_mp70',
      ecuFamily: 'vaz_mp70',
      variant: 'e2'
    });
    mp.delay = async () => {};

    const first = await mp.pollAdcCycle();
    expect(first).not.toBeNull();
    expect(first?.adc.maf).toBe(0.996);
    expect(first?.adc.volt).toBe(13.96);
    expect(first?.knockVolt).toBe(1.25);
    expect(first?.customSensors.mp70Ram0D).toBe(1.25);
    expect(mp._mp70UnsupportedRamCmds.has('2340000101')).toBe(true);

    // Second cycle must skip 2340000101 while still reading supported addresses
    await mp.pollAdcCycle();
    expect(sent.filter((c) => c === '2340000101')).toHaveLength(1);
    expect(sent.filter((c) => c === '2340000D01')).toHaveLength(2);
  });

  it('falls back to 21 03 when service 23 returns NRC 11 (ServiceNotSupported)', async () => {
    const sent: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up.startsWith('23')) return '7F2311';
      if (up === '2103') return '61033328189419';
      return 'OK';
    });

    const mp = new VazLegacyKlineProtocol(elm, { id: 'vaz_mp70', ecuFamily: 'vaz_mp70' });
    mp.delay = async () => {};
    const res = await mp.pollAdcCycle();
    expect(res).not.toBeNull();
    expect(mp._mp70UseReadMemoryAdc).toBe(false);
    expect(sent).toContain('2103');
  });
});

describe('RCO (Janvar 5.1 / 7.2 R83): range validation, encoding, save to ECU & UI catalog', () => {
  beforeEach(() => {
    resetActuatorsFeatureState();
  });

  it('validates RCO range strictly within -0.5..+0.5 and encodes signed bytes accurately', () => {
    expect(validateRcoValue(-0.5).valid).toBe(true);
    expect(validateRcoValue(0).valid).toBe(true);
    expect(validateRcoValue(0.5).valid).toBe(true);
    expect(validateRcoValue(-0.501).valid).toBe(false);
    expect(validateRcoValue(0.501).valid).toBe(false);
    expect(validateRcoValue(Number.NaN).valid).toBe(false);
    expect(validateRcoValue(Number.POSITIVE_INFINITY).valid).toBe(false);

    expect(validateRcoRange(-0.5).valid).toBe(true);
    expect(validateRcoRange(0.6).valid).toBe(false);

    expect(encodeRcoByte(-0.5, 'vaz_j72')).toBe(0x80);
    expect(encodeRcoByte(0, 'vaz_j72')).toBe(0x00);
    expect(encodeRcoByte(0.25, 'vaz_j72')).toBe(0x40);
    expect(encodeRcoByte(-0.25, 'vaz_j72')).toBe(0xc0);
    expect(encodeRcoByte(0.5, 'vaz_j72')).toBe(0x7f);
    expect(decodeRcoByte(0x80, 'vaz_j72')).toBe(-0.5);
    expect(decodeRcoByte(0x40, 'vaz_j72')).toBe(0.25);

    expect(encodeRcoRawByte(-0.5, 'vaz_j5')).toBe(0x81); // round(-0.5 * 255) = -127 -> 0x81
    expect(() => encodeRcoByte(0.75, 'vaz_j5')).toThrow();
    expect(() => setRcoValueAction(-0.8)).toThrow();
    expect(formatRcoValue(-0.125)).toBe('−0.125');
    expect(formatRcoValue(0.125)).toBe('+0.125');
    expect(formatRcoValue(0)).toBe('0.000');

    // Clamp via UI step action
    adjustRcoAction(-1.0);
    expect(rcoValue.value).toBe(-0.5);
    adjustRcoAction(2.0);
    expect(rcoValue.value).toBe(0.5);
  });

  it('exposes RCO catalog only for compatible R83/E2 families', () => {
    for (const fam of ['vaz_j5', 'vaz_vs51', 'vaz_m154', 'vaz_j72']) {
      const cat = getActuatorCatalogForFamily(fam);
      expect(cat.rco).toBeDefined();
      expect(cat.rco?.min).toBe(-0.5);
      expect(cat.rco?.max).toBe(0.5);
      expect(cat.rco?.idHex).toBe('61');
    }
    for (const fam of ['vaz_mp70', 'vaz_m73', 'vaz_m86', 'uaz_me1797', 'mikas_11']) {
      const cat = getActuatorCatalogForFamily(fam);
      expect(cat.rco).toBeUndefined();
    }
  });

  it('sends 30 61 07 for temporary RCO and 30 61 08 for permanent save with speed=0 and confirmation', async () => {
    const sent: string[] = [];
    const j72Frame = new Uint8Array(36);
    j72Frame[0] = 0x61;
    j72Frame[1] = 0x01;
    j72Frame[19] = 0; // speed 0 km/h

    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(up);
      if (up === '2101') return toHex(j72Frame);
      if (up.startsWith('3061')) return `70${up.slice(2)}`;
      return 'OK';
    });

    const j72 = new VazLegacyKlineProtocol(elm, {
      id: 'vaz_j72',
      ecuFamily: 'vaz_j72',
      variant: 'r83'
    });
    j72.delay = async () => {};

    const tmp = await j72.setRcoTemporary(-0.125);
    expect(tmp).toBe(-0.125);
    expect(sent).toContain('306107E0'); // -32 -> 0xE0

    const saved = await j72.saveRcoToEcu(0.125);
    expect(saved).toBe(0.125);
    expect(sent).toContain('30610820'); // +32 -> 0x20
    expect(sent).toContain('306100');

    // Moving vehicle blocks permanent write
    j72Frame[19] = 20;
    await expect(j72.saveRcoToEcu(0.05)).rejects.toThrow(/в движении/);

    // Store action requires explicit user confirmation before writing
    setRcoValueAction(-0.062);
    const confirmMock = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const host = {
      getElm: () => elm,
      getActiveProtocol: () => j72,
      getM73Protocol: () => j72,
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
      readFresh2101ForSafety: async () => ({ speed: 0, rpm: 840 }),
      delay: async () => {},
      syncNativeBgConfig: () => {},
      setConnectionStatus: () => {},
      restoreConnectedStatusIfReady: () => {},
      saveRawLogSnapshot: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: confirmMock,
      showAlert: () => {},
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    };

    const prevSaveCalls = sent.filter((c) => c.startsWith('306108')).length;
    expect(await saveRcoToEcuAction(host)).toBe(false);
    expect(sent.filter((c) => c.startsWith('306108'))).toHaveLength(prevSaveCalls);

    expect(await saveRcoToEcuAction(host)).toBe(true);
    expect(sent.filter((c) => c.startsWith('306108'))).toHaveLength(prevSaveCalls + 1);
    expect(confirmMock).toHaveBeenCalledTimes(2);
  });
});

describe('VAZ K-Line M74/M75/ME17.9.7 extra sensors, flags, customPids & readiness monitors', () => {
  function buildSampleM74Kline6101(opts?: {
    readinessByte?: number;
    f1?: number;
    dtcCount?: number;
  }): string {
    const b = new Uint8Array(60);
    b[0] = 0x61;
    b[1] = 0x01;
    b[2] = opts?.dtcCount ?? 1;
    b[3] = 141; // 14.1V
    b[4] = 0x00;
    b[5] = 184; // 90°C
    b[6] = 0x0d;
    b[7] = 0x20; // 840 rpm
    const defaultReadiness = 0x01 | 0x04 | 0x20; // cat, purge, o2 ready; o2Heater incomplete
    b[51] = opts?.readinessByte ?? defaultReadiness;
    b[54] = opts?.f1 ?? 0x81; // idle + mil
    b[55] = 0xe8; // lambda + o2Ready + baseAdapt + purgeActive
    return toHex(b);
  }

  it('exposes M74/M75 and ME17.9.7 K-Line extra sensors, flags, customPids, and dynamically hides NRC frames', async () => {
    const frame2101 = buildSampleM74Kline6101();
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '2101') return frame2101;
      if (up === '2102' || up === '2107') return '7F 21 12';
      return 'OK';
    });

    // 1) M74 / M75 / ВАЗ ME17.9.7 K-Line: M74 extra sensors, flags, pedalPos + 2102 + 2107 customPids
    for (const fam of ['vaz_m74', 'vaz_m75', 'vaz_me1797'] as const) {
      const proto = new VazExtendedProtocol(elm, { id: fam, ecuFamily: fam });
      proto.delay = async () => {};
      proto.detectedBus = 'KLINE';
      proto.detectedFamily = VAZ_ECU_FAMILIES[fam];
      proto.isInitialized = true;

      expect(proto.getExtraSupportedSensorIds()).toEqual([
        'misfires',
        ...VAZ_M74_KLINE_EXTRA_SENSOR_IDS
      ]);
      expect(proto.getExtraSupportedFlagKeys()).toEqual([...VAZ_M74_KLINE_EXTRA_FLAG_KEYS]);

      const pidIds = proto.customPids.map((p) => p.id);
      expect(pidIds).toContain('pedalPos');
      for (const def of [...VAZ_M74_KLINE_2102_CUSTOM_PIDS, ...VAZ_M74_KLINE_2107_CUSTOM_PIDS]) {
        expect(pidIds).toContain(def.id);
      }
      expect(pidIds).not.toContain('egasCh1');

      // 6 cycles: tick 4 -> 2102 NRC, tick 6 -> 2107 NRC
      for (let i = 0; i < 6; i++) {
        await proto.pollCycle();
      }
      expect(proto.getExtraSupportedSensorIds()).not.toContain('misfires');
      expect(proto.customPids.map((p) => p.id)).not.toContain('roughCyl1');
      expect(proto.customPids.map((p) => p.id)).not.toContain('knockLevelCyl1');
      expect(proto.customPids.map((p) => p.id)).not.toContain('sparkRetardCyl1');
    }

    // 2) УАЗ Bosch ME17.9.7 K-Line: extra sensors, o2Ready flag, pedalPos + встроенные каналы детонации из 21 01
    const uazMe17 = new VazExtendedProtocol(elm, {
      id: 'uaz_me1797_et',
      ecuFamily: 'uaz_me1797_et'
    });
    uazMe17.detectedBus = 'KLINE';
    uazMe17.detectedFamily = VAZ_ECU_FAMILIES.uaz_me1797_et;
    uazMe17.isInitialized = true;
    expect(uazMe17.getExtraSupportedSensorIds()).toEqual([...VAZ_ME1797_KLINE_EXTRA_SENSOR_IDS]);
    expect(uazMe17.getExtraSupportedFlagKeys()).toEqual([...VAZ_ME1797_KLINE_EXTRA_FLAG_KEYS]);
    expect(uazMe17.customPids.map((p) => p.id)).toEqual([
      'pedalPos',
      'knockLevelCyl1',
      'knockLevelCyl2',
      'knockLevelCyl3',
      'knockLevelCyl4',
      'knockNoiseAvg',
      'sparkRetardCyl1',
      'sparkRetardCyl2',
      'sparkRetardCyl3',
      'sparkRetardCyl4'
    ]);
    // УАЗ ME17.9.7 MT (механический дроссель): без pedalPos
    const uazMe17Mt = new VazExtendedProtocol(elm, {
      id: 'uaz_me1797_mt',
      ecuFamily: 'uaz_me1797_mt'
    });
    uazMe17Mt.detectedBus = 'KLINE';
    uazMe17Mt.detectedFamily = VAZ_ECU_FAMILIES.uaz_me1797_mt;
    uazMe17Mt.isInitialized = true;
    expect(uazMe17Mt.customPids.map((p) => p.id)).not.toContain('pedalPos');
  });

  it('implements K-Line readReadinessMonitors() for M74/M75 K-Line and forwards M73/B797 via _m73Delegate', async () => {
    let m74Polls = 0;
    const elmM74 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '2101') {
        m74Polls += 1;
        return buildSampleM74Kline6101({
          dtcCount: 3,
          readinessByte: 0x01 | 0x04 | 0x20,
          f1: 0x81
        });
      }
      return 'OK';
    });

    const m74 = new VazExtendedProtocol(elmM74, { id: 'vaz_m74', ecuFamily: 'vaz_m74' });
    m74.delay = async () => {};
    m74.detectedFamily = VAZ_ECU_FAMILIES.vaz_m74;
    m74.detectedBus = 'KLINE';
    expect(m74.capabilities.readiness).toBe(true);

    const rdM74 = await m74.readReadinessMonitors();
    expect(m74Polls).toBe(1);
    expect(rdM74.milOn).toBe(true);
    expect(rdM74.dtcCount).toBe(3);
    expect(rdM74.isDiesel).toBe(false);
    expect(rdM74.monitors).toHaveLength(4);
    expect(rdM74.monitors.find((m) => m.id === 'catalyst')?.ready).toBe(true);
    expect(rdM74.monitors.find((m) => m.id === 'evap')?.ready).toBe(true);
    expect(rdM74.monitors.find((m) => m.id === 'o2Sensor')?.ready).toBe(true);
    expect(rdM74.monitors.find((m) => m.id === 'o2Heater')?.ready).toBe(false);

    // Fresh frame cached -> no second 2101 request
    await m74.readReadinessMonitors();
    expect(m74Polls).toBe(1);

    // Bosch M7.9.7+ via _m73Delegate
    const m73Payload = new Uint8Array(74);
    m73Payload[0] = 0x61;
    m73Payload[1] = 0x01;
    m73Payload[2 + 0] = 0;
    m73Payload[2 + 52] = 0x01 | 0x04 | 0x20 | 0x40;
    m73Payload[2 + 62] = 0x01; // idle, MIL OFF
    const elmB797 = makeFakeElm((cmd) =>
      cmd.replace(/\s+/g, '').toUpperCase().startsWith('2101') ? toHex(m73Payload) : 'OK'
    );
    const b797 = new VazExtendedProtocol(elmB797, { id: 'vaz_b797', ecuFamily: 'vaz_b797' });
    const m73Delegate = new ItelmaM73Protocol(elmB797);
    m73Delegate.delay = async () => {};
    b797._m73Delegate = m73Delegate;
    b797.detectedFamily = VAZ_ECU_FAMILIES.vaz_b797;
    expect(b797.capabilities.readiness).toBe(true);

    const rdB797 = await b797.readReadinessMonitors();
    expect(rdB797.milOn).toBe(false);
    expect(rdB797.dtcCount).toBe(0);
    expect(rdB797.monitors.every((m) => m.ready)).toBe(true);

    // УАЗ ME17.9.7 K-Line does not support K-Line readiness; ВАЗ ME17.9.7 K-Line (`kl.java`) supports readiness
    const uazMe17 = new VazExtendedProtocol(elmM74, { id: 'uaz_me1797', ecuFamily: 'uaz_me1797' });
    expect(uazMe17.capabilities.readiness).toBe(false);
    await expect(uazMe17.readReadinessMonitors()).rejects.toThrow(/Мониторы готовности/);

    const vazMe17 = new VazExtendedProtocol(elmM74, { id: 'vaz_me1797', ecuFamily: 'vaz_me1797' });
    vazMe17.delay = async () => {};
    vazMe17.detectedFamily = VAZ_ECU_FAMILIES.vaz_me1797;
    vazMe17.detectedBus = 'KLINE';
    expect(vazMe17.capabilities.readiness).toBe(true);
    const rdVazMe17 = await vazMe17.readReadinessMonitors();
    expect(rdVazMe17.monitors).toHaveLength(4);
  });
});
