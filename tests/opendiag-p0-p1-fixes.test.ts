import { describe, expect, test, vi } from 'vitest';
import { classifyBluetoothDevice, runAdapterAutoDetect } from '../src/core/adapter-detector.ts';
import {
  ensureDtcCatalogLoaded,
  lookupDtc as lookupCatalogDtc,
  lookupDtcDetail
} from '../src/core/dtc-catalog/index.ts';
import {
  calculateInstantFuelRate,
  getFuelProperties,
  selectFuelCalcMethod
} from '../src/core/fuel-calculator.ts';
import { bytesToMacCyrillic } from '../src/core/protocols/hex-utils.ts';
import {
  computeKwpChecksum,
  isBusyRepeatRequest21,
  isDesyncResponseForRequest,
  parseKwpFrame
} from '../src/core/protocols/kwp-frame.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { IsoTpParser } from '../src/core/protocols/obd2/framing.ts';
import {
  PollBatchScheduler,
  UDS_DID_LENGTHS_STORAGE_KEY
} from '../src/core/protocols/obd2/schedulers.ts';
import { VazExtendedProtocol, VazFrameParsers } from '../src/core/protocols/vaz.ts';
import { _parseKwpCanDtcs, _parseKwpDtcs } from '../src/core/protocols/vaz-body/codec.ts';
import {
  VAZ_BODY_MODULES,
  VazBodyFrameParsers,
  VazBodyScanner
} from '../src/core/protocols/vaz-body-modules.ts';
import { VazCanFrameParsers, VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds.ts';
import { Ems31xxFrameParsers, VazEms31xxProtocol } from '../src/core/protocols/vaz-ems31xx.ts';
import { parseEms3132KwpBlock } from '../src/core/protocols/vaz-ems31xx-params.ts';
import { identifyEcuFirmware } from '../src/core/protocols/vaz-firmware-registry.ts';
import { _extractPayload, _hasPositiveSid } from '../src/core/protocols/vaz-legacy/codec.ts';
import {
  parseMp70Frame2101,
  parseMp70Frame2103
} from '../src/core/protocols/vaz-legacy/parsers.ts';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline.ts';
import { tryFastKlineReinit } from '../src/core/session-kline-recovery.ts';
import {
  getActuatorCatalogForFamily,
  PURGE_M7489_REGULATOR_DEF
} from '../src/features/actuators/catalog.ts';
import {
  BODY_TESTER_PRESENT_INTERVAL_MS,
  bodyActiveModuleId,
  bodyLivePollingActive,
  runBodyModuleActuatorAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction
} from '../src/features/dtc/body-store.ts';
import type { DtcHost } from '../src/features/dtc/shared.ts';
import { setActiveTab, setConnectionState } from '../src/state/session.ts';
import { isOnlyPending78Response } from '../src/transports/pending78.ts';

function buildKwpFrameHex(dst: number, src: number, payload: number[], includeCs = true): string {
  const bytes =
    payload.length <= 63
      ? [0x80 | payload.length, dst, src, ...payload]
      : [0x80, dst, src, payload.length, ...payload];
  if (includeCs) {
    bytes.push(computeKwpChecksum(new Uint8Array(bytes), 0, bytes.length));
  }
  return bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

describe('Phase 1: KWP framing, BUS INIT regex, checksum hardening & KWP DTC masks', () => {
  test('strips BUS INIT: OK and BUS INIT: ...OK with spaces before parsing KWP/pending78/busy21', () => {
    expect(isOnlyPending78Response('BUS INIT: OK\r\n7F 21 78')).toBe(true);
    expect(isOnlyPending78Response('BUS INIT: ...OK\r\n83 F1 10 7F 21 78 9C')).toBe(true);
    expect(isBusyRepeatRequest21('BUS INIT: OK\r\n7F 21 21', '21')).toBe(true);
    expect(isDesyncResponseForRequest('BUS INIT: OK\r\n61 01 00', '21')).toBe(false);
    expect(isDesyncResponseForRequest('BUS INIT: ...OK\r\n58 00', '21')).toBe(true);

    const frameHex = buildKwpFrameHex(0xf1, 0x10, [0x61, 0x01, 0xaa, 0xbb]);
    const parsed = parseKwpFrame(`BUS INIT: ...OK\r\n${frameHex}`);
    expect(parsed.ok).toBe(true);
    expect(parsed.payloadHex).toBe('6101AABB');
    expect(parsed.checksumValid).toBe(true);
  });

  test('rejects truncated frame without checksum when <DATA ERROR> is present', () => {
    const noCsFrame = buildKwpFrameHex(0xf1, 0x10, [0x61, 0x01, 0x12, 0x34], false);
    const bad = parseKwpFrame(`${noCsFrame} <DATA ERROR`);
    expect(bad.ok).toBe(false);
    expect(bad.hadDataError).toBe(true);
    expect(bad.error).toBe('TRUNCATED');

    // Valid checksum even with trailing <DATA ERROR stays accepted
    const goodCsFrame = buildKwpFrameHex(0xf1, 0x10, [0x61, 0x01, 0x12, 0x34], true);
    const ok = parseKwpFrame(`${goodCsFrame} <DATA ERROR`);
    expect(ok.ok).toBe(true);
    expect(ok.checksumValid).toBe(true);
  });

  test('decodes KWP DTC status bits per OpenDiag (0x40 active, 0x20 stored, 0x80 MIL, 57 5-bit symptom)', () => {
    // 58 04: P0101(0x20 stored), P0102(0x40 active), P0103(0xC0 active+MIL), P0104(0xA0 stored+MIL)
    const raw58 = '58 04 01 01 20 01 02 40 01 03 C0 01 04 A0';
    const dtcs = _parseKwpDtcs(raw58, 'ECU', (c) => c);
    expect(dtcs).toHaveLength(4);
    expect(dtcs?.[0]).toMatchObject({
      code: 'P0101',
      isActive: false,
      isStored: true,
      isMil: false,
      statusFormat: 'kwp'
    });
    expect(dtcs?.[1]).toMatchObject({
      code: 'P0102',
      isActive: true,
      isStored: false,
      isMil: false
    });
    expect(dtcs?.[2]).toMatchObject({
      code: 'P0103',
      isActive: true,
      isStored: false,
      isMil: true
    });
    expect(dtcs?.[2].statusText).toContain('MIL');
    expect(dtcs?.[3]).toMatchObject({
      code: 'P0104',
      isActive: false,
      isStored: true,
      isMil: true
    });

    // 57 (17FF00 Renault/Largus): bit 0x01..0x1F is 5-bit symptom, NOT active!
    const raw57 = '57 02 50 01 21 50 02 45';
    const dtcs57 = _parseKwpDtcs(raw57, 'ABS', (c) => c);
    expect(dtcs57).toHaveLength(2);
    expect(dtcs57?.[0]).toMatchObject({
      code: 'C1001',
      isActive: false,
      isStored: true,
      kwpSymptom: 0x01
    });
    expect(dtcs57?.[1]).toMatchObject({
      code: 'C1002',
      isActive: true,
      isStored: false,
      kwpSymptom: 0x05
    });

    // 2-byte fallback consistency (vaz-body & vaz.ts)
    const can2b = _parseKwpCanDtcs('760 04 57 01 05 00', '17', 'SRS', (c) => c);
    expect(can2b?.[0]).toMatchObject({
      code: 'P0500',
      isActive: false,
      isStored: true,
      statusByte: 0x20
    });

    // EMS31xx KWP parser also uses exact 0x40/0x20/0x80 mask
    const ems57 = Ems31xxFrameParsers.parseRenaultDtcs57(
      '57 01 01 15 21',
      'EMS3132',
      'KLINE',
      false
    );
    expect(ems57?.[0]).toMatchObject({
      code: 'P0115',
      isActive: false,
      isStored: true,
      kwpSymptom: 0x01
    });

    // VazExtendedProtocol readDtcCodes uses same exact KWP bitmask
    const vazProto = new VazExtendedProtocol(
      {
        send: async (cmd: string) =>
          cmd.replace(/\s+/g, '') === '1800FF00' ? '58 02 01 02 21 01 03 40' : 'OK',
        log: () => {}
      },
      { ecuFamily: 'vaz_m74' }
    );
    return vazProto.readDtcCodes().then((res) => {
      expect(res).toHaveLength(2);
      expect(res[0]).toMatchObject({ code: 'P0102', isActive: false, isStored: true });
      expect(res[1]).toMatchObject({ code: 'P0103', isActive: true });
    });
  });
});

describe('Phase 1: ISO-TP >16 frames, SF NRC priority & per-profile UDS DID cache', () => {
  test('reassembles >16 ELM multiline frames (AT H0 wrap-around F: -> 0:) in one bucket', () => {
    // 18 lines × 7 bytes = 126 bytes (0x07E), line 0 has 6 bytes + 17 lines × 7 bytes = 125 bytes (0x07D)
    const lines: string[] = ['07D'];
    const expectedBytes: number[] = [];
    for (let i = 0; i < 18; i++) {
      const seqHex = (i & 0x0f).toString(16).toUpperCase();
      const chunkLen = i === 0 ? 6 : 7;
      const chunk: number[] = [];
      for (let j = 0; j < chunkLen; j++) {
        const val = (i * 10 + j) & 0xff;
        chunk.push(val);
        expectedBytes.push(val);
      }
      const hex = chunk.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      lines.push(`${seqHex}: ${hex}`);
    }
    const assembled = IsoTpParser.parse(lines.join('\r\n'), 'CAN_11BIT', '62');
    expect(assembled.size).toBe(1);
    const buf = assembled.get('DEFAULT');
    expect(buf).toBeDefined();
    expect(buf?.length).toBe(125);
    expect(Array.from(buf || [])).toEqual(expectedBytes);
  });

  test('prioritizes positive Single Frame over trailing 7F NRC from same ECU', () => {
    const raw = '7E8 04 62 00 01 42\r\n7E8 03 7F 22 31';
    const assembled = IsoTpParser.parse(raw, 'CAN_11BIT', '22');
    const buf = assembled.get('7E8');
    expect(buf).toBeDefined();
    expect(Array.from(buf || [])).toEqual([0x62, 0x00, 0x01, 0x42]);
  });

  test('isolates carlab_uds_did_lengths_v1 cache by profileId and ignores legacy global keys', () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k)
      }
    });

    try {
      // Seed legacy global key without profileId
      store.set(UDS_DID_LENGTHS_STORAGE_KEY, JSON.stringify({ '7E0|22F40D': 4 }));
      const schedA = new PollBatchScheduler('car_a');
      expect(schedA.getMode22Length('7E0', '22F40D')).toBeNull();

      schedA.recordMode22Length('7E0', '22F40D', 2, true);
      expect(schedA.getMode22Length('7E0', '22F40D')).toBe(2);

      const schedB = new PollBatchScheduler('car_b');
      expect(schedB.getMode22Length('7E0', '22F40D')).toBeNull();
      schedB.recordMode22Length('7E0', '22F40D', 4, true);

      const schedAReload = new PollBatchScheduler('car_a');
      expect(schedAReload.getMode22Length('7E0', '22F40D')).toBe(2);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage
      });
    }
  });
});

describe('Phase 1: Firmware registry GAZ/UAZ guards, adapter detector & fuel calculator', () => {
  test('does not match GAZ M86/M74.9 (ECU=92) or UAZ ME17.9.7 (VM3*/VS3*) as VAZ', () => {
    expect(identifyEcuFirmware({ softwareId: '08007_10', busHint: 'CAN' })).toBeNull();
    expect(identifyEcuFirmware({ softwareId: '08008_12', busHint: 'CAN' })).toBeNull();
    expect(identifyEcuFirmware({ softwareId: '19015_25', busHint: 'CAN' })).toBeNull();
    expect(identifyEcuFirmware({ softwareId: '157006_03', busHint: 'CAN' })).toBeNull();
    expect(identifyEcuFirmware({ hardwareId: '259.3765.004-01', busHint: 'CAN' })).toBeNull();

    // UAZ ME17.9.7 / ME17.9.71 with shared Bosch 1037*/10SW* softwareNum
    expect(
      identifyEcuFirmware({
        softwareId: 'VM31B124',
        softwareNum: '1037516412',
        busHint: 'KLINE'
      })
    ).toBeNull();
    expect(
      identifyEcuFirmware({
        softwareId: 'VS35B473',
        softwareNum: '10SW005072',
        busHint: 'CAN'
      })
    ).toBeNull();

    // Real VAZ firmwares continue matching
    expect(identifyEcuFirmware({ softwareId: 'I835GC02', busHint: 'CAN' })?.familyId).toBe(
      'vaz_m74_9'
    );
    expect(
      identifyEcuFirmware({
        softwareId: 'B574DB03',
        softwareNum: '1037514437',
        busHint: 'KLINE'
      })?.familyId
    ).toBe('vaz_me1797');
  });

  test('matches OBDII_BT, OBD2_1234 and popular SPP adapters; does not auto-select Wi-Fi when multiple adapters exist', async () => {
    for (const name of [
      'OBDII_BT',
      'OBD2_1234',
      'ELS27',
      'Scanmatik 2 Pro',
      'BAFX Products',
      'TONWON',
      'KINGBOLEN Ediag',
      'NEXAS NexLink',
      'MUCAR BT200'
    ]) {
      expect(classifyBluetoothDevice(name).isValidObd, `Expected valid OBD for ${name}`).toBe(true);
    }

    const res = await runAdapterAutoDetect({
      platform: 'android',
      probeWifi: async (ep) => ep.host === '192.168.0.10',
      listBondedSpp: async () => [{ id: 'AA:BB:CC:DD:EE:FF', name: 'OBDII_BT' }],
      scanBle: async () => [],
      bleScanDurationMs: 5
    });
    expect(res.found).toBe(true);
    expect(res.candidates).toHaveLength(2);
    expect(res.selected).toBeNull();
  });

  test('fuel-calculator falls back when manual scheme is unavailable and uses m3/h units for CNG', () => {
    const avail = {
      hasFuelRate5E: false,
      hasCycleFuel: false,
      hasHardwareMaf: true,
      hasMap: false,
      hasRpm: true,
      hasLoadAbs: false,
      hasInjector: false
    };
    // Manual map_sd unavailable -> falls back to maf_lambda
    expect(selectFuelCalcMethod(avail, 'map_sd')).toBe('maf_lambda');

    const cngProps = getFuelProperties('cng');
    expect(cngProps.rateUnit).toBe('м³/ч');
    expect(cngProps.consumptionUnit).toBe('м³/100 км');

    const calc = calculateInstantFuelRate(
      { rpm: 2000, hardwareMafKgh: 36, availability: avail },
      { fuelType: 'cng', scheme: 'map_sd' }
    );
    expect(calc.method).toBe('maf_lambda');
    expect(calc.rateUnit).toBe('м³/ч');
    expect(calc.consumptionUnit).toBe('м³/100 км');
    expect(calc.fuelRateLph).toBeGreaterThan(0);
  });
});

describe('Phase 2: Bosch MP7.0, RCO, Legacy K-Line codec/passports & M7.9.7 E2 ADC', () => {
  test('parses Bosch MP7.0 E2 and E3 2101 flags and channels strictly per OpenDiag yn.java', () => {
    const toHex = (arr: Uint8Array) =>
      Array.from(arr)
        .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
        .join('');

    // E2 frame (length 40 < 47)
    const e2 = new Uint8Array(40);
    e2[0] = 0x61;
    e2[1] = 0x01;
    e2[25] = 40; // airTargetIdle = 10.0
    e2[26] = 48; // maf = 12.0
    e2[28] = 128; // E2 lambdaCorr
    e2[30] = 120; // E2 multAdapt
    e2[32] = 0x80 | 0x20 | 0x04 | 0x01; // fan1(E2=0x80) + acRequest(0x20) + fuelPump(0x04) + fullLoad(0x01)
    e2[33] = 0x40 | 0x02 | 0x01; // acAllowed + knock + mil
    e2[34] = 0x40; // lambda E2 (0x40)
    e2[36] = 200; // catalyst aging, MUST NOT overwrite knockVolt
    e2[37] = 0x20; // o2Ready E2 (0x20)

    const pE2 = parseMp70Frame2101(toHex(e2), { variant: 'e2' });
    expect(pE2).not.toBeNull();
    expect(pE2?.airTargetIdle).toBe(10);
    expect(pE2?.maf).toBe(12);
    expect(pE2?.knockVolt).toBe(0);
    expect(pE2?.flags.fullLoad).toBe(true);
    expect(pE2?.flags.fuelPump).toBe(true);
    expect(pE2?.flags.acRequest).toBe(true);
    expect(pE2?.flags.fan1).toBe(true);
    expect(pE2?.flags.mil).toBe(true);
    expect(pE2?.flags.knock).toBe(true);
    expect(pE2?.flags.acAllowed).toBe(true);
    expect(pE2?.flags.lambda).toBe(true);
    expect(pE2?.flags.o2Ready).toBe(true);
    expect(pE2?.flags.fuelCut).toBe(false);

    // E3 frame (length 85)
    const e3 = new Uint8Array(85);
    e3[0] = 0x61;
    e3[1] = 0x01;
    e3[25] = 36; // airTargetIdle = 9.0
    e3[26] = 44; // maf = 11.0 (NOT overwritten by b[41..42]!)
    e3[28] = 128;
    e3[38] = 0; // lambdaCorr = 1.0
    e3[30] = 132;
    e3[40] = 0; // multAdapt = 1.031
    e3[32] = 0x42; // fan1(E3=0x40) + idle(0x02)
    e3[34] = 0x20; // lambda E3 (0x20)
    e3[41] = 1;
    e3[42] = 50; // timeSinceResetHours = 25.6 + 5.0 = 30.6
    e3[49] = 128; // altitudeFactor = 1.0
    e3[66] = 128; // warmup factor, MUST NOT overwrite altitudeFactor
    e3[84] = 0x12; // o2Ready(0x10) + fuelCut(0x02)

    const pE3 = parseMp70Frame2101(toHex(e3), { variant: 'e3' });
    expect(pE3?.maf).toBe(11);
    expect(pE3?.airTargetIdle).toBe(9);
    expect(pE3?.timeSinceResetHours).toBe(30.6);
    expect(pE3?.lambdaCorr).toBe(1);
    expect(pE3?.multAdapt).toBe(1.031);
    expect(pE3?.altitudeFactor).toBe(1);
    expect(pE3?.flags.fan1).toBe(true);
    expect(pE3?.flags.idle).toBe(true);
    expect(pE3?.flags.lambda).toBe(true);
    expect(pE3?.flags.o2Ready).toBe(true);
    expect(pE3?.flags.fuelCut).toBe(true);

    // 2103 order: volt, temp, maf, tps, o2, o2_2, knock, roughRoad
    const adc = parseMp70Frame2103('61 03 94 28 33 18 19 1A 40 20');
    expect(adc?.adc.volt).toBe(13.96);
    expect(adc?.adc.maf).toBe(0.996);
    expect(adc?.adc.tps).toBe(0.469);
    expect(adc?.knockVolt).toBe(1.25);
    expect(adc?.adc.roughRoad).toBe(0.625);
  });

  test('RCO hides on J5/VS5.1/M1.5.4 E2, reads 30 61 01 and writes 30 61 08', async () => {
    expect(getActuatorCatalogForFamily('vaz_j5', { ecuVariant: 'e2' }).rco).toBeUndefined();
    expect(getActuatorCatalogForFamily('vaz_vs51', { ecuVariant: 'e2' }).rco).toBeUndefined();
    expect(getActuatorCatalogForFamily('vaz_m154', { ecuVariant: 'e2' }).rco).toBeUndefined();
    expect(getActuatorCatalogForFamily('vaz_j5', { ecuVariant: 'r83' }).rco).toBeDefined();
    expect(getActuatorCatalogForFamily('vaz_j72', { ecuVariant: 'e2' }).rco).toBeDefined();

    const sent: string[] = [];
    const elm = {
      isConnected: true,
      send: async (cmd: string) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        sent.push(up);
        if (up === '306101') return '70 61 01 E0'; // -32 / 255 = -0.125
        if (up.startsWith('306108')) return `70 ${up.slice(2)}`;
        return 'OK';
      },
      log: () => {}
    };

    const j5E2 = new VazLegacyKlineProtocol(elm, { ecuFamily: 'vaz_j5', variant: 'e2' });
    expect(j5E2.supportsRcoControl()).toBe(false);
    expect(await j5E2.readRcoValue()).toBeNull();
    await expect(j5E2.setRcoTemporary(0.1)).rejects.toThrow();

    const j5R83 = new VazLegacyKlineProtocol(elm, { ecuFamily: 'vaz_j5', variant: 'r83' });
    j5R83.delay = async () => {};
    expect(await j5R83.readRcoValue()).toBe(-0.125);
    expect(await j5R83.setRcoTemporary(0.1)).toBe(0.102);
    expect(sent).toContain('306101');
    expect(sent.some((c) => c.startsWith('306108'))).toBe(true);
    expect(sent.some((c) => c.startsWith('306107'))).toBe(false);
  });

  test('legacy codec rejects desynced 6101 containing stray 70/51/54 bytes', () => {
    const desync6101 = `61 01 ${'00 '.repeat(14)}70 51 54 00 00`;
    expect(_hasPositiveSid(desync6101, '30', '70', false)).toBe(false);
    expect(_hasPositiveSid(desync6101, '11', '51', false)).toBe(false);
    expect(_hasPositiveSid(desync6101, '14', '54', false)).toBe(false);
    expect(_extractPayload(desync6101, 0x70, false)).toBeNull();

    // Valid responses at start (with or without short header) still match
    expect(_hasPositiveSid('70 09 06 01', '30', '70', false)).toBe(true);
    expect(_hasPositiveSid('84 F1 10 70 09 06 01 00', '30', '70', false)).toBe(true);
  });

  test('decodes MacCyrillic strings and structured e9.java 6180 passport + MP7.0 3E×2+83', async () => {
    // MacCyrillic: 'ВАЗ' = 0x82 0x80 0x87
    expect(bytesToMacCyrillic(new Uint8Array([0x82, 0x80, 0x87, 0x00, 0xff]))).toBe('ВАЗ');

    // Structured e9.java 61 80 response (38 bytes) + 61 90 (6 bytes)
    const p80 = new Uint8Array(38);
    p80[0] = 0x61;
    p80[1] = 0x80;
    p80.set(Buffer.from('2111-1411020-71 '), 2); // 16 bytes -> hardwareId
    p80.set(Buffer.from('ITELMA '), 19); // 7 bytes -> supplier
    p80.set(Buffer.from('J5V13I02'), 26); // 8 bytes -> swCode
    p80[34] = 0x01;
    p80[35] = 0x02; // swVer = 0102
    p80[36] = 0x03;
    p80[37] = 0x04; // calVer = 0304
    const p80Hex = Array.from(p80)
      .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
      .join('');
    const p90Hex = `6190${Buffer.from('CAL1').toString('hex').toUpperCase()}`;

    const elmJ5 = {
      isConnected: true,
      send: async (cmd: string) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up === '2180') return p80Hex;
        if (up === '2190') return p90Hex;
        if (up.startsWith('1A')) return '7F1A11';
        return 'OK';
      },
      log: () => {}
    };
    const j5 = new VazLegacyKlineProtocol(elmJ5, { ecuFamily: 'vaz_j5', variant: 'r83' });
    const info = await j5.readEcuInfo();
    expect(info.hardwareId).toBe('2111-1411020-71');
    expect(info.passport1A80?.supplierCode).toBe('ITELMA');
    expect(info.passport1A80?.softwareCode).toBe('J5V13I02');
    expect(info.passport1A80?.softwareVersion).toBe('0304');
    expect(info.passport1A80?.diagDataId).toBe('CAL1');
    expect(info.calibrationId).toBe('CAL1');

    // MP7.0 sends 3E × 2 + 83030050011400 before regulator setpoint
    const mpSent: string[] = [];
    const elmMp = {
      isConnected: true,
      send: async (cmd: string) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        mpSent.push(up);
        if (up === '3E') return '7E';
        if (up === '83030050011400') return 'C303';
        if (up.startsWith('303106')) return '7031065A';
        return 'OK';
      },
      log: () => {}
    };
    const mp = new VazLegacyKlineProtocol(elmMp, { ecuFamily: 'vaz_mp70', variant: 'e3' });
    expect(await mp.setActuatorSetpoint('42', 90)).toBe(true);
    expect(mpSent.filter((c) => c === '3E')).toHaveLength(2);
    expect(mpSent).toContain('83030050011400');
  });

  test('M7.9.7 E2 accepts short 12-byte 61 03 ADC frame without O2_2 / roughRoad', () => {
    const m73 = new ItelmaM73Protocol({ send: async () => 'OK', log: () => {} });
    // 12 bytes: 61 03 | 03 18 (volt=13.94) | 30 (temp) | 00 CC (maf) | 18 00 (tps) | 00 50 (o2) | 40 (airTemp)
    const parsed = m73.parseFrame2103('61 03 03 18 30 00 CC 18 00 00 50 40');
    expect(parsed).not.toBeNull();
    expect(parsed?.adc.volt).toBeCloseTo(13.94, 1);
    expect(parsed?.adc.temp).toBeGreaterThan(0);
    expect(parsed?.adc.maf).toBeCloseTo(0.996, 2);
    expect(parsed?.adc.o2_2).toBeNull();
    expect(parsed?.adc.o2Resist1).toBeNull();
    expect(parsed?.adc.roughRoad).toBeNull();
    expect(parsed?.adc.valvePurge).toBeNull();
  });
});

describe('Phase 3: Sirius EMS31xx, Late K-Line M74/M75/ME17.9.7 & CAN Engines', () => {
  test('EMS3132 isolates bitmap DTCs (EMS0001 != P0001), reads VIN 2181, sends AT SW 00 & adjusts throttle by b[12]', async () => {
    const asciiHex = (s: string) =>
      Array.from(s)
        .map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
        .join('');
    const sent: string[] = [];
    const elm = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        sent.push(norm);
        if (norm === 'ATSI') return 'BUS INIT: ...OK';
        if (norm === '10C0') return '50C0';
        if (norm === '2180') {
          // 26-байтный бинарный паспорт Renault: 61 80 + partNumber[2..6] + vdiag[7] + supplier[8..10] + hw[11..15] + sw[16..17] + ver[18..19] + cal[20..21]
          const p = new Uint8Array(26);
          p[0] = 0x61;
          p[1] = 0x80;
          p.set([0x82, 0x01, 0x16, 0x00, 0x01], 2);
          p[7] = 0x34; // vdiag = '34'
          p.set(Buffer.from('213'), 8); // supplierCode = '213'
          p.set([0x82, 0x00, 0x59, 0x83, 0x93], 11);
          p.set([0x01, 0x40], 16);
          p.set([0x02, 0x5a], 18);
          p.set([0x00, 0x25], 20);
          return Array.from(p)
            .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
            .join('');
        }
        if (norm === '2181') return `6181${asciiHex('XTAKS0Y5LJ1234567')}00`;
        if (norm === '21A5') return '61A500000000000000000000000000000000';
        if (norm === '17FF00' || norm === '1800FF00') return '7F1711';
        if (norm === '21A0') return '61A080000000000000';
        if (norm === '21A1' || norm === '21AC' || norm === '21AD') return '7F2112';
        return 'OK';
      },
      log: () => {}
    };

    const ems = new VazEms31xxProtocol(elm, { variant: 'ems3132' });
    ems.delay = async () => {};
    await ems.initEcu();
    expect(sent).toContain('ATSW00');

    const dtcs = await ems.readDtcCodes();
    expect(dtcs).toHaveLength(1);
    expect(dtcs[0].code).toBe('EMS0001');
    expect(dtcs[0].desc).toBe('Сброс питания');

    const info = await ems.readEcuInfo();
    expect(info.vin).toBe('XTAKS0Y5LJ1234567');
    expect(info.passport1A80?.supplierCode).toBe('213');
    expect(info.passport1A80?.vdiag).toBe('34');

    // Throttle b[6]=35 with learned idle b[12]=35 => 0% instead of ~13.7%
    const a9 = new Uint8Array(16);
    a9[0] = 0x61;
    a9[1] = 0xa9;
    a9[5] = 60;
    a9[6] = 35;
    a9[7] = 200;
    a9[12] = 35;
    a9[13] = 10;
    const parsedA9 = parseEms3132KwpBlock('A9', a9);
    expect(parsedA9?.throttle).toBe(0);
    a9[6] = 255;
    expect(parseEms3132KwpBlock('A9', a9)?.throttle).toBe(100);
  });

  test('tryFastKlineReinit supports EMS3132 Slow Init (AT SP 4 / AT SI + 10C0) and generalizes radr=7A', async () => {
    const m73 = new ItelmaM73Protocol({ send: async () => 'OK', log: () => {} });
    expect(m73.isFastInitResponseOk('81 7A F1', '7A')).toBe(true);

    const sent: string[] = [];
    const elm = {
      isConnected: true,
      consecutiveZeroRxTimeouts: 0,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        sent.push(norm);
        if (norm === 'ATSI') return 'BUS INIT: ...OK';
        if (norm === '10C0') return '50C0';
        return 'OK';
      },
      log: () => {}
    };
    const ems = new VazEms31xxProtocol(elm, { variant: 'ems3132' });
    ems.detectedBus = 'KLINE';
    const reinitCfg = ems.getKlineReinitConfig();
    expect(reinitCfg).toMatchObject({
      protocolCode: '4',
      initCmd: 'AT SI',
      postInitCmd: '10C0',
      radr: '7A'
    });

    ems.pollCycle = async () => ems.latestData;
    const ctx = {
      elm,
      m73,
      protocol: ems,
      isPolling: true,
      _disconnecting: false,
      userExplicitDisconnect: false,
      getVisibilityState: () => 'visible',
      getActiveProtocol: () => ems,
      usesM73Pipeline: () => false,
      isObd2Mode: () => false,
      delay: async () => {}
    } as unknown as Parameters<typeof tryFastKlineReinit>[0];

    const res = await tryFastKlineReinit(ctx, '#1');
    expect(res.fastOk).toBe(true);
    expect(sent).toContain('ATSP4');
    expect(sent).toContain('ATSI');
    expect(sent).toContain('10C0');
    expect(sent).not.toContain('ATFI');
  });

  test('EMS3120 tries 1902AF first and filters out status 0x50 ((status & 0xAF) === 0)', async () => {
    const dtcs = Ems31xxFrameParsers.parseUdsDtcs5902(
      '7E8 10 0B 59 02 AF 01 15 13 50\r\n7E8 21 01 18 15 09 00 00 00'
    );
    expect(dtcs).toHaveLength(1);
    expect(dtcs?.[0].code).toBe('P0118-15');

    const sent: string[] = [];
    const elm = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        sent.push(norm);
        if (norm === '1902AF') return '7E8 07 59 02 AF 01 18 15 09';
        return 'OK';
      },
      log: () => {}
    };
    const ems3120 = new VazEms31xxProtocol(elm, { variant: 'ems3120' });
    ems3120.detectedBus = 'CAN';
    ems3120.delay = async () => {};
    const read = await ems3120.readDtcCodes();
    expect(read).toHaveLength(1);
    expect(sent.indexOf('1902AF')).toBeGreaterThanOrEqual(0);
    expect(sent).not.toContain('1902FF');
  });

  test('Late K-Line: knockVolt updates on consecutive 2107, ME17.9.7 uses vaz_can_freq_maf ADC, 7F 21 33 throws isSecurityAccessDenied', async () => {
    const f1 = new Uint8Array(32);
    f1[0] = 0x61;
    f1[1] = 0x07;
    f1[18] = 0x33;
    f1[19] = 0x33;
    f1[20] = 0x33;
    f1[21] = 0x33;
    f1[22] = 0x33;
    f1[23] = 0x33;
    f1[24] = 0x33;
    f1[25] = 0x33;
    const toHex = (a: Uint8Array) =>
      Array.from(a)
        .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
        .join('');

    const d = VazFrameParsers.parseM74KlineFrame2107(toHex(f1));
    expect(d?.knockVolt).toBeCloseTo(1.0, 2);
    f1[18] = 0x66;
    f1[20] = 0x66;
    f1[22] = 0x66;
    f1[24] = 0x66;
    const d2 = VazFrameParsers.parseM74KlineFrame2107(toHex(f1), d);
    expect(d2?.knockVolt).toBeCloseTo(2.0, 1);

    const me17 = new VazExtendedProtocol(
      { send: async () => '7F 21 33', log: () => {} },
      { ecuFamily: 'vaz_me1797' }
    );
    expect(me17.getAdcProfile()).toBe('vaz_can_freq_maf');

    let caughtErr: (Error & { isSecurityAccessDenied?: boolean }) | null = null;
    try {
      await me17.pollCycle();
    } catch (e) {
      caughtErr = e as Error & { isSecurityAccessDenied?: boolean };
    }
    expect(caughtErr?.isSecurityAccessDenied).toBe(true);
  });

  test('CAN UDS: M74.8/9 dynamic 2F00->2FA8 keep-alive, passport DIDs 96/98/9C/9D, high-confidence MAP guard & purge fromRaw', async () => {
    const asciiHex = (s: string) =>
      Array.from(s)
        .map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
        .join('');

    // 1) Dynamic 2F00 -> 2FA8 fallback updates keep-alive to 22A809 and off command to 2FA8090300
    const sentAct: string[] = [];
    const elmAct = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        sentAct.push(norm);
        if (norm.startsWith('2F00')) return '7E8 03 7F 2F 11';
        if (norm === '2FA80901') return '7E8 04 6F A8 09 01';
        if (norm === '2FA80903FF') return '7E8 04 6F A8 09 03';
        if (norm === '22A809') return '7E8 04 62 A8 09 01';
        if (norm === '2FA8090300') return '7E8 04 6F A8 09 03';
        if (norm === '2FA80900') return '7E8 04 6F A8 09 00';
        return 'OK';
      },
      log: () => {}
    };
    const canProto = new VazCanUdsProtocol(elmAct, { ecuFamily: 'vaz_m86' });
    canProto.nativeUdsActive = true;
    canProto.delay = async () => {};
    expect(
      await canProto.runActuatorTest('pump_on', { durationMs: 1400, skipSafetyRead: true })
    ).toBe(true);
    expect(sentAct).toContain('2FA80903FF');
    expect(sentAct).toContain('22A809');
    expect(sentAct).toContain('2FA8090300');

    // 2) CAN passport DIDs 96/98/9C/9D and recorder.firmwareId NOT overwriting calibrationId
    const makeDidSf = (didHex: string, text: string) => {
      const hex = asciiHex(text);
      const len = 3 + text.length;
      return `7E8 ${len.toString(16).toUpperCase().padStart(2, '0')} 62 ${didHex.slice(0, 2)} ${didHex.slice(2)} ${hex}`;
    };
    const elmInfo = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        if (norm === '220005') return '7E8 03 7F 22 31';
        if (norm === '220096') return makeDidSf('0096', 'AP1');
        if (norm === '220098') return makeDidSf('0098', 'TST1');
        if (norm === '22009C') return makeDidSf('009C', 'DV1');
        if (norm === '22009D') return makeDidSf('009D', 'SV1');
        if (norm === '22009A') return makeDidSf('009A', 'I765');
        return 'NO DATA';
      },
      log: () => {}
    };
    const canInfoProto = new VazCanUdsProtocol(elmInfo, { ecuFamily: 'vaz_m86' });
    canInfoProto.readRecorder220005 = async () =>
      ({
        vin: 'XTAGFL110K1234567',
        firmwareId: 'PART77',
        sparePartCode: 'PART77',
        engineCode: '',
        programDate: '',
        totalMileageKm: 100,
        totalFuelLiters: 10,
        totalEngineTimeMin: 60,
        overheatTimeSec: 0,
        knockTimeMin: 0,
        overRevCount: null,
        engineStartsCount: 5,
        milTimeMin: 0,
        misfireTimeMin: 0,
        o2FaultTimeMin: 0,
        auxFaultTimeMin: 0,
        batteryDisconnects: 0,
        highRpmTimeMin: 0,
        fullLoadTimeMin: null,
        criticalOverheatMin: null,
        criticalMisfireMin: null,
        recorderActive: false,
        rawLength: 82,
        timestamp: Date.now()
      }) as Awaited<ReturnType<VazCanUdsProtocol['readRecorder220005']>>;
    const info = await canInfoProto.readEcuInfo();
    expect(info.calibrationId).toBe('I765');
    expect(info.passport1A80?.sparePartCode).toBe('PART77');
    expect(info.passport1A80?.approvalNumber).toBe('AP1');
    expect(info.passport1A80?.testerCode).toBe('TST1');
    expect(info.passport1A80?.dataVersion).toBe('DV1');
    expect(info.passport1A80?.softwareVersion).toBe('SV1');

    // 3) High-confidence MAF family is NOT reclassified to MAP by detectMapFrom220001
    const prevDetect = VazCanFrameParsers.detectMapFrom220001;
    const prevParse = VazCanFrameParsers.parseFrame220001;
    try {
      VazCanFrameParsers.parseFrame220001 = (_raw, target) => target || null;
      VazCanFrameParsers.detectMapFrom220001 = () => true;
      const m74mHigh = new VazCanUdsProtocol(
        {
          isConnected: true,
          send: async () => 'OK',
          log: () => {}
        },
        {
          ecuFamily: 'vaz_m74m',
          detectedMatch: {
            familyId: 'vaz_m74m',
            brand: 'vaz',
            name: 'Итэлма М74М (CAN)',
            bus: 'CAN',
            euroClass: 'E5',
            throttleType: 'electronic',
            confidence: 'high',
            matchedBy: 'softwareId'
          }
        }
      );
      m74mHigh.delay = async () => {};
      await m74mHigh.initEcu({ skipBusConfig: true });
      expect(m74mHigh.ecuFamily).toBe('vaz_m74m');
      expect(m74mHigh.isMapVariant).toBe(false);
    } finally {
      VazCanFrameParsers.detectMapFrom220001 = prevDetect;
      VazCanFrameParsers.parseFrame220001 = prevParse;
    }

    // 4) PURGE_M7489_REGULATOR_DEF converts 0..255 <-> 0..100% symmetrically
    expect(PURGE_M7489_REGULATOR_DEF.toRaw(50)).toBe(128);
    expect(PURGE_M7489_REGULATOR_DEF.fromRaw?.(128)).toBe(50);
    expect(PURGE_M7489_REGULATOR_DEF.fromRaw?.(255)).toBe(100);
  });
});

describe('Phase 4: Body/Chassis/SRS P0 fixes, TesterPresent & P1 live parsers', () => {
  test('abs_b80 merges both 17FF00 and 17FFFF DTC banks with deduplication and skips 1800FF00', async () => {
    const sent: string[] = [];
    const elm = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        sent.push(norm);
        if (norm === 'ATFI') return 'BUS INIT: OK';
        if (norm === '1A80') return '5A 80 41 42 53 38 30';
        if (norm === '17FF00') return '57 02 40 35 61 40 40 20'; // C0035 + C0040
        if (norm === '17FFFF') return '57 02 40 40 20 40 45 40'; // C0040 (dup) + C0045
        return 'OK';
      },
      log: () => {}
    };

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'abs_b80');
    expect(res.online).toBe(true);
    expect(sent).toContain('17FF00');
    expect(sent).toContain('17FFFF');
    expect(sent).not.toContain('1800FF00');
    expect(res.dtcs.map((d) => d.code)).toEqual(['C0035', 'C0040', 'C0045']);
  });

  test('ccs_vesta_can uses 2180 (not 2280), srs_acu3 queries 18008000 first, and srs_xray_largus2_can is discovered in fastScan', async () => {
    const ccsVesta = VazBodyScanner.getModuleById('ccs_vesta_can');
    expect(ccsVesta?.identCmd).toBe('2180');
    expect(ccsVesta?.identCmds).not.toContain('2280');

    const acu3 = VazBodyScanner.getModuleById('srs_acu3');
    expect(acu3?.dtcCmds[0]).toBe('18008000');

    const xrayMod = VazBodyScanner.getModuleById('srs_xray_largus2_can');
    expect(xrayMod).toMatchObject({
      bus: 'CAN',
      txId: '752',
      rxId: '772',
      sds: '10C0',
      identCmd: '2180',
      parserKind: 'srs_xray_largus2_can'
    });
    expect(xrayMod?.actuators).toEqual([]);

    // fastScan on 752/772 when XRay/Largus 2 SRS ignores 1003 (NO DATA) and only replies to 10C0 + 2180 + 17FF00
    let curHeader = '';
    const sent752: string[] = [];
    const elm = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        if (norm.startsWith('ATSH')) {
          curHeader = norm.slice(4);
          return 'OK';
        }
        if (curHeader === '752') {
          sent752.push(norm);
          if (norm === '1003') return 'NO DATA';
          if (norm === '10C0') return '772 02 50 C0';
          if (norm === '22E305') return '772 03 7F 22 11';
          if (norm === '2180') return '772 07 61 80 58 52 41 59 32'; // XRAY2
          if (norm === '17FF00') return '772 05 57 01 90 12 40'; // B1012
        }
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      },
      log: () => {}
    };

    const found = await VazBodyScanner.scanAllBodyModules(elm, { bus: 'CAN', group: 'SRS' });
    expect(found).toHaveLength(1);
    expect(found[0].module.id).toBe('srs_xray_largus2_can');
    expect(found[0].ident).toBe('XRAY2');
    expect(found[0].dtcs.map((d) => d.code)).toEqual(['B1012']);
    expect(sent752).toContain('1003');
    expect(sent752).toContain('10C0');
    expect(sent752).toContain('17FF00');

    // All SRS modules strictly disallow actuators
    for (const m of VAZ_BODY_MODULES.filter((x) => x.group === 'SRS')) {
      expect(m.actuators).toHaveLength(0);
    }
  });

  test('body-store sends TesterPresent (mod.tp) during long poll intervals and paused actuator confirmation dialog', async () => {
    vi.useFakeTimers();
    try {
      setConnectionState('connected');
      setActiveTab('tab-dtc');

      const sent: string[] = [];
      let resolveConfirm: ((v: boolean) => void) | null = null;
      const elm = {
        isConnected: true,
        send: async (cmd: string) => {
          const norm = cmd.replace(/\s+/g, '').toUpperCase();
          sent.push(norm);
          if (norm === '1003') return '7EC 02 50 03';
          if (norm === '3E00') return '7EC 01 7E';
          if (norm === '220001') {
            return (
              '7EC 10 11 62 00 01 78 6E 5A\r' +
              '7EC 21 80 04 02 01 03 3C 82\r' +
              '7EC 22 66 99 04 01 00 00 00'
            );
          }
          if (norm.startsWith('AT')) return 'OK';
          return 'NO DATA';
        },
        log: () => {}
      };

      const host = {
        getElm: () => elm,
        getActiveProtocol: () => null,
        isEcuChannelReady: () => true,
        isActuatorBusy: () => false,
        isPollingOrShouldBeConnected: () => false,
        isDisconnectingOrReconnecting: () => false,
        beginBusyOperation: () => {},
        stopPolling: async () => {},
        finishBusy: async () => {},
        logSys: () => {},
        showToast: () => {},
        showAlert: () => {},
        showConfirm: async () =>
          new Promise<boolean>((resolve) => {
            resolveConfirm = resolve;
          }),
        readFresh2101ForSafety: async () => ({ speed: 0 })
      } as unknown as DtcHost;

      // 1) Long poll interval (4000ms > 1500ms) sends 3E00 while waiting between ticks
      expect(startBodyModuleLivePollAction(host, 'ccs_visteon_lux_can', { intervalMs: 4000 })).toBe(
        true
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(sent.filter((c) => c === '220001')).toHaveLength(1);
      const tpBeforeWait = sent.filter((c) => c === '3E00').length;
      await vi.advanceTimersByTimeAsync(BODY_TESTER_PRESENT_INTERVAL_MS * 2 + 200);
      expect(sent.filter((c) => c === '3E00').length).toBeGreaterThanOrEqual(tpBeforeWait + 2);

      // 2) Opening actuator confirm dialog pauses polling and keeps sending 3E00; cancel resumes cleanly
      const tpBeforePause = sent.filter((c) => c === '3E00').length;
      const actPromise = runBodyModuleActuatorAction(
        host,
        'ccs_visteon_lux_can',
        'visteon_lux_ac_comp'
      );
      await vi.advanceTimersByTimeAsync(BODY_TESTER_PRESENT_INTERVAL_MS + 200);
      expect(sent.filter((c) => c === '3E00').length).toBeGreaterThan(tpBeforePause);
      expect(resolveConfirm).not.toBeNull();
      (resolveConfirm as unknown as (v: boolean) => void)(false);
      expect(await actPromise).toBe(false);
      expect(bodyLivePollingActive.value).toBe(true);
      expect(bodyActiveModuleId.value).toBe('ccs_visteon_lux_can');
    } finally {
      stopBodyModuleLivePollAction();
      vi.useRealTimers();
    }
  });

  test('parses P1 Climate CAN frames: Visteon SuperLux (14 params, ti.java), Visteon Lux (8 params, mi.java) and Vesta (2121/2143, li.java)', () => {
    // 62 00 01 + 14 bytes:
    // p[3]=0x78 (20.0C), p[4]=0x6E (15.0C), p[5]=0x5A (5.0C), p[6]=0x66 (2.00V),
    // p[7]=0x04, p[8]=0x02 (В ноги), p[9]=0x01 (REC), p[10]=0x03 (Скорость 2),
    // p[11]=0x3C (60 км/ч), p[12]=0x82 (90.0C), p[13]=0x66 (2.00V), p[14]=0x99 (3.00V),
    // p[15]=0x04 (Скорость 3), p[16]=0x01 (A/C Вкл)
    const raw220001 =
      '7EC 10 11 62 00 01 78 6E 5A\r' +
      '7EC 21 66 04 02 01 03 3C 82\r' +
      '7EC 22 66 99 04 01 00 00 00';

    const sl = VazBodyFrameParsers.parseCcsVisteonSuperluxCan({ '220001': raw220001 });
    expect(sl).toHaveLength(14);
    expect(sl.find((p) => p.id === 'cabin_temp')?.numericValue).toBe(20);
    expect(sl.find((p) => p.id === 'outside_temp')?.numericValue).toBe(15);
    expect(sl.find((p) => p.id === 'evap_temp')?.numericValue).toBe(5);
    expect(sl.find((p) => p.id === 'ccs_sun_sensor')?.numericValue).toBe(2);
    expect(sl.find((p) => p.id === 'ccs_veh_speed')?.numericValue).toBe(60);
    expect(sl.find((p) => p.id === 'ccs_coolant_temp')?.numericValue).toBe(90);
    expect(sl.find((p) => p.id === 'ccs_mix_flap_volt')?.numericValue).toBe(2);
    expect(sl.find((p) => p.id === 'ccs_dist_flap_volt')?.numericValue).toBe(3);
    expect(sl.find((p) => p.id === 'ac_clutch')?.value).toBe('Вкл');

    const lux = VazBodyFrameParsers.parseCcsVisteonLuxCan({ '220001': raw220001 });
    expect(lux).toHaveLength(8);
    expect(lux.find((p) => p.id === 'cabin_temp')?.numericValue).toBe(20);
    expect(lux.find((p) => p.id === 'ccs_coolant_temp')?.numericValue).toBe(90);
    expect(lux.find((p) => p.id === 'ac_clutch')?.value).toBe('Вкл');

    // Vesta CAN 2121 (61 21 + 4 bytes):
    // evap: raw=450 (5.0C) << 6 = 0x7080 -> p[2]=0x70, p[3]=0x80 | high bits of cabin
    // cabin: raw=620 (22.0C) -> (raw << 4) = 0x26C0 -> p[3]=0xA6 (0x80|0x26), p[4]=0xC0 | high bits of humidity
    // humidity: raw=100 (50.0%) -> (raw << 4) = 0x0640 -> p[4]=0xC6, p[5]=0x40
    const raw2121 = '764 06 61 21 70 A6 C6 40';
    // Vesta CAN 2143 (61 43 + 16 bytes -> len 18):
    // p[13..14]: outside temp raw=65 (25.0C) << 2 = 0x0104 -> p[13]=0x01, p[14]=0x04
    // p[16..17]: pressure raw=125 (12.5 bar) << 1 = 0x00FA -> p[16]=0x00, p[17]=0xFA
    const raw2143 =
      '764 10 12 61 43 00 00 00 00\r' +
      '764 21 00 00 00 00 00 00 00\r' +
      '764 22 01 04 00 00 FA 00 00';
    const vesta = VazBodyFrameParsers.parseCcsVestaCan({ '2121': raw2121, '2143': raw2143 });
    expect(vesta.find((p) => p.id === 'evap_temp')?.numericValue).toBe(5);
    expect(vesta.find((p) => p.id === 'cabin_temp')?.numericValue).toBe(22);
    expect(vesta.find((p) => p.id === 'ccs_humidity')?.numericValue).toBe(50);
    expect(vesta.find((p) => p.id === 'outside_temp')?.numericValue).toBe(25);
    expect(vesta.find((p) => p.id === 'ccs_ac_pressure')?.numericValue).toBe(12.5);
  });

  test('parses P1 ABS Bosch 9.0 CAN (22FD01..22FD04, nh.java) and EPS Vesta CAN live DIDs (oj.java)', () => {
    const absParams = VazBodyFrameParsers.parseAbsB90Can({
      // voltage=14.00V (0xAF), brake=1, park=0
      '22FD01': '7EB 06 62 FD 01 AF 01 00',
      // valveRelay=1, pump=1, valves=0x05 (FL_IN+FR_IN), espValves=0x03 (USV1+USV2), decel=20*5=100ms
      '22FD02': '7EB 10 09 62 FD 02 01 01 05\r7EB 21 03 00 14 00 00 00 00',
      // pressure=1000*0.0153=15.3 bar, steer=-450/10=-45.0 deg, yaw=100*0.00213=0.21 rad/s, long=100*0.02712=2.7, lat=-100*0.02712=-2.7
      '22FD03': '7EB 10 0D 62 FD 03 03 E8 FE\r7EB 21 3E 00 64 00 64 FF 9C',
      // EBD=1, ABS=0, ESP=1
      '22FD04': '7EB 06 62 FD 04 01 00 01'
    });
    expect(absParams.find((p) => p.id === 'brake_pedal')?.value).toBe('Вкл');
    expect(absParams.find((p) => p.id === 'parking_brake')?.value).toBe('Выкл');
    expect(absParams.find((p) => p.id === 'valve_relay')?.value).toBe('Вкл');
    expect(absParams.find((p) => p.id === 'pump_motor')?.value).toBe('Да');
    expect(absParams.find((p) => p.id === 'valve_fl_in')?.value).toBe('Вкл');
    expect(absParams.find((p) => p.id === 'valve_fl_out')?.value).toBe('Выкл');
    expect(absParams.find((p) => p.id === 'valve_fr_in')?.value).toBe('Вкл');
    expect(absParams.find((p) => p.id === 'valve_usv1')?.value).toBe('Да');
    expect(absParams.find((p) => p.id === 'pump_decel_ms')?.numericValue).toBe(100);
    expect(absParams.find((p) => p.id === 'brake_pressure')?.numericValue).toBe(15.3);
    expect(absParams.find((p) => p.id === 'steering_angle')?.numericValue).toBe(-45);
    expect(absParams.find((p) => p.id === 'yaw_rate')?.numericValue).toBe(0.21);
    expect(absParams.find((p) => p.id === 'long_accel')?.numericValue).toBe(2.7);
    expect(absParams.find((p) => p.id === 'lat_accel')?.numericValue).toBe(-2.7);
    expect(absParams.find((p) => p.id === 'ebd_status')?.value).toBe('Вкл');
    expect(absParams.find((p) => p.id === 'abs_status')?.value).toBe('Нет');
    expect(absParams.find((p) => p.id === 'vdc_esp_status')?.value).toBe('Вкл');

    const epsParams = VazBodyFrameParsers.parseEpsVestaCan({
      '220100': '762 05 62 01 00 80 31', // (32817 / 10) - 3276.7 = +5.0 deg
      '220101': '762 05 62 01 01 7F E5', // (32741 / 10) - 3276.7 = -2.6 deg/s
      '220104': '762 05 62 01 04 7F FF', // 0.0 deg
      '220112': '762 05 62 01 12 00 E1', // (225 / 10) - 20 = 2.5 Nm
      '220113': '762 04 62 01 13 89', // 137 - 127 = +10 A
      '22012C': '762 04 62 01 2C 75', // 117 - 127 = -10 A
      '22012D': '762 04 62 01 2D 32', // 50*2 - 50 = 50 C
      '22012E': '762 04 62 01 2E 2D', // 45*2 - 50 = 40 C
      '22012F': '762 05 62 01 2F 0E 00', // 3584 / 256 = 14.0 V
      '220204': '762 05 62 02 04 17 70' // 6000 / 100 = 60.0 km/h
    });
    expect(epsParams.find((p) => p.id === 'eps_steering_angle')?.numericValue).toBe(5);
    expect(epsParams.find((p) => p.id === 'eps_steering_rate')?.numericValue).toBe(-2.6);
    expect(epsParams.find((p) => p.id === 'eps_abs_angle')?.numericValue).toBe(0);
    expect(epsParams.find((p) => p.id === 'eps_input_torque')?.numericValue).toBe(2.5);
    expect(epsParams.find((p) => p.id === 'eps_target_current')?.numericValue).toBe(10);
    expect(epsParams.find((p) => p.id === 'eps_motor_current')?.numericValue).toBe(-10);
    expect(epsParams.find((p) => p.id === 'eps_motor_temp')?.numericValue).toBe(50);
    expect(epsParams.find((p) => p.id === 'eps_ecu_temp')?.numericValue).toBe(40);
    expect(epsParams.find((p) => p.id === 'voltage')?.numericValue).toBe(14);
    expect(epsParams.find((p) => p.id === 'veh_speed')?.numericValue).toBe(60);
  });

  test('parses all 4 read-only SRS live parsers (ACU3 xd.java, Largus ck.java, Takata kr.java, XRay/Largus2 or.java)', () => {
    // 1) SRS Autoliv ACU3 (xd.java)
    const p8aBytes = new Array(26).fill(0);
    p8aBytes[0] = 0x61;
    p8aBytes[1] = 0x8a;
    p8aBytes[2] = 1; // perm dtc
    p8aBytes[3] = 2; // temp dtc
    p8aBytes[7] = 0x10; // diag lamp
    p8aBytes[9] = 1; // crash count
    p8aBytes[17] = 0x04; // fire driver airbag
    p8aBytes[25] = 0x00; // pass airbag enabled (bit 1 == 0)
    const acu3 = VazBodyFrameParsers.parseSrsAcu3({
      '2185': '61 85 1F 20 21 22', // ~2.2..2.4 Ohm
      '218A': p8aBytes.map((b) => b.toString(16).padStart(2, '0')).join(' '),
      '2189': '61 89 00 00 00'
    });
    expect(acu3.find((p) => p.id === 'srs_res_ab_drv')?.numericValue).toBe(2.3);
    expect(acu3.find((p) => p.id === 'srs_crash_count')?.numericValue).toBe(1);
    expect(acu3.find((p) => p.id === 'srs_diag_lamp')?.value).toBe('Да');
    expect(acu3.find((p) => p.id === 'srs_fire_ab_drv')?.value).toBe('Да');
    expect(acu3.find((p) => p.id === 'srs_pass_ab_state')?.value).toBe('Вкл');
    expect(acu3.find((p) => p.id === 'srs_ign_config')?.value).toBe('Да');

    // 2) SRS Largus (ck.java) — verifies true bitmasks (0x08/0x10/0x04/0x08) instead of OpenDiag's &1 bug
    const c4 = new Array(21).fill(0);
    c4[0] = 0x61;
    c4[1] = 0xc4;
    c4[6] = 23; // 2.30 Ohm
    c4[8] = 25; // 2.50 Ohm
    c4[19] = 22; // 2.20 Ohm
    const c2 = [0x61, 0xc2, 0x08, 0x18, 0x00, 0xff]; // locked(0x08), passLocked(0x10), faultLamp(0x08), lockType=255
    const c6 = new Array(23).fill(0);
    c6[0] = 0x61;
    c6[1] = 0xc6;
    c6[15] = 40; // 400 Ohm
    c6[22] = 141; // 14.1 V
    const largus = VazBodyFrameParsers.parseSrsLargus({
      '21C4': c4.map((b) => b.toString(16).padStart(2, '0')).join(' '),
      '21C2': c2.map((b) => b.toString(16).padStart(2, '0')).join(' '),
      '21C6': c6.map((b) => b.toString(16).padStart(2, '0')).join(' ')
    });
    expect(largus.find((p) => p.id === 'srs_res_ab_drv')?.numericValue).toBe(2.5);
    expect(largus.find((p) => p.id === 'srs_ecu_locked')?.value).toBe('Да');
    expect(largus.find((p) => p.id === 'srs_pass_ab_locked')?.value).toBe('Да');
    expect(largus.find((p) => p.id === 'srs_pass_ab_lamp')?.value).toBe('Нет');
    expect(largus.find((p) => p.id === 'srs_fault_lamp')?.value).toBe('Да');
    expect(largus.find((p) => p.id === 'voltage')?.numericValue).toBe(14.1);

    // 3) SRS Takata CAN (kr.java)
    const takata = VazBodyFrameParsers.parseSrsTakataCan(
      {
        '225910': '772 05 62 59 10 00 E6', // 230 * 0.01 = 2.30 Ohm
        '22D100': '772 04 62 D1 00 5A', // 0x5A factory lock
        '22C957': '772 04 62 C9 57 01', // buckled
        '22C953': '772 05 62 C9 53 02 3F', // 575 * 0.02433 = 13.99 V
        '22C991': '772 05 62 C9 91 01 F4' // 500 cycles
      },
      '772'
    );
    expect(takata.find((p) => p.id === 'srs_res_ab_drv')?.numericValue).toBe(2.3);
    expect(takata.find((p) => p.id === 'srs_ecu_mode')?.status).toBe('warn');
    expect(takata.find((p) => p.id === 'srs_drv_buckle')?.value).toBe('Пристёгнут');
    expect(takata.find((p) => p.id === 'voltage')?.numericValue).toBe(13.99);
    expect(takata.find((p) => p.id === 'srs_ign_cycles')?.numericValue).toBe(500);

    // 4) SRS XRay / Largus 2 CAN (or.java)
    const p04 = new Array(32).fill(0);
    p04[0] = 0x61;
    p04[1] = 0x04;
    p04[4] = 60; // 2.40 Ohm (line 3)
    p04[6] = 55; // 2.20 Ohm (line 1)
    const hex04 = p04.map((b) => b.toString(16).toUpperCase().padStart(2, '0'));
    const raw04 = [
      `772 10 20 ${hex04.slice(0, 6).join(' ')}`,
      `772 21 ${hex04.slice(6, 13).join(' ')}`,
      `772 22 ${hex04.slice(13, 20).join(' ')}`,
      `772 23 ${hex04.slice(20, 27).join(' ')}`,
      `772 24 ${hex04.slice(27, 32).join(' ')} 00 00`
    ].join('\r');
    // 2102: p[2]=0x04 (crashDetected), p[3]=0x0A (ecuReplace 0x02 + faultLamp 0x08), p[11]=0x5A (LHD), p[13]=0x20 (closed), p[14]=0x29 (rl=1, rc=2, rr=2)
    const raw02 =
      '772 10 0F 61 02 04 0A 00 00\r' +
      '772 21 00 00 00 00 00 5A 00\r' +
      '772 22 20 29 00 00 00 00 00';
    // 2106: p[9]=138 (13.8V), p[12]=12 (300 Ohm)
    const raw06 =
      '772 10 0E 61 06 00 00 00 00\r' +
      '772 21 00 00 00 8A 01 02 0C\r' +
      '772 22 10 00 00 00 00 00 00';

    const xray = VazBodyFrameParsers.parseSrsXrayLargus2Can({
      '2104': raw04,
      '2102': raw02,
      '2106': raw06
    });
    expect(xray.find((p) => p.id === 'srs_line_3')?.numericValue).toBe(2.4);
    expect(xray.find((p) => p.id === 'srs_line_1')?.numericValue).toBe(2.2);
    expect(xray.find((p) => p.id === 'srs_crash_detected')?.value).toBe('Да');
    expect(xray.find((p) => p.id === 'srs_ecu_replace')?.value).toBe('Да');
    expect(xray.find((p) => p.id === 'srs_fault_lamp')?.value).toBe('Вкл');
    expect(xray.find((p) => p.id === 'srs_drive_side')?.value).toBe('Левый руль');
    expect(xray.find((p) => p.id === 'srs_belt_rc')?.value).toBe('Закрыто');
    expect(xray.find((p) => p.id === 'voltage')?.numericValue).toBe(13.8);
    expect(xray.find((p) => p.id === 'srs_pass_sensor_res')?.numericValue).toBe(300);
  });
});

describe('Phase 5: DTC catalogs (P0 BCM, P1 SAE J2012 & split VAZ sub-variants)', () => {
  test('P0: 7 missing BCM codes (B0020..B0049) resolve to BCM instead of falling through to SRS', async () => {
    await ensureDtcCatalogLoaded();
    for (const code of ['B0020', 'B0022', 'B0032', 'B0034', 'B0047', 'B0048', 'B0049']) {
      const detail = lookupDtcDetail(code, { system: 'bcm', brand: 'vaz' });
      expect(detail.found).toBe(true);
      expect(detail.source).toBe('system');
      expect(detail.description).toContain('ЦБКЭ');
      expect(detail.description.toLowerCase()).not.toContain('подушк');
    }
    expect(lookupCatalogDtc('B0020', { system: 'bcm' })).toContain('ЦБКЭ');
    // Generic SAE lookup for B0020 still resolves to SRS airbag
    expect(lookupDtcDetail('B0020', { brand: 'generic' }).source).toBe('sae_extended');
  });

  test('P1: added SAE J2012 codes (P000F, P001A, P0Axx, P2xxx, U0xxx, B0xxx) are loaded via lazy chunks without overwriting CarLab entries', async () => {
    await ensureDtcCatalogLoaded();
    const [saeP0, saeP2P3, saeCbu] = await Promise.all([
      import('../src/core/dtc-catalog/sae-p0.ts'),
      import('../src/core/dtc-catalog/sae-p2-p3.ts'),
      import('../src/core/dtc-catalog/sae-c-b-u.ts')
    ]);
    expect(Object.keys(saeP0.SAE_P0_DTC_DICT).length).toBeGreaterThanOrEqual(2500);
    expect(Object.keys(saeP2P3.SAE_P2_P3_DTC_DICT).length).toBeGreaterThanOrEqual(1400);
    expect(Object.keys(saeCbu.SAE_C_B_U_DTC_DICT).length).toBeGreaterThanOrEqual(1250);

    for (const code of ['P000F', 'P001A', 'P0A00', 'P200A', 'U0074', 'B007B']) {
      const res = lookupDtcDetail(code, { brand: 'generic' });
      expect(res.found).toBe(true);
      expect(res.source).toBe('sae_extended');
    }

    // Existing CarLab Russian descriptions remain preserved
    expect(lookupCatalogDtc('P0001', { brand: 'generic' })).toContain('Регулятор расхода топлива');
  });

  test('P1: colliding VAZ SRS/EPS/BCM sub-variant codes resolve distinctly and scanner passes dtcSubSystem', async () => {
    // SRS: B102A differs across Takata vs Largus vs XRay; B1044 differs across Autoliv vs Takata
    const b102aTakata = lookupCatalogDtc('B102A', { system: 'srs', subSystem: 'srs_takata' });
    const b102aLargus = lookupCatalogDtc('B102A', { system: 'srs', subSystem: 'srs_largus' });
    const b102aXray = lookupCatalogDtc('B102A', { system: 'srs', subSystem: 'srs_xray' });
    expect(b102aTakata).toContain('Takata');
    expect(b102aLargus).toContain('Largus');
    expect(b102aXray).toContain('XRay');
    expect(new Set([b102aTakata, b102aLargus, b102aXray]).size).toBe(3);

    const b1044Autoliv = lookupCatalogDtc('B1044', { system: 'srs', subSystem: 'srs_autoliv' });
    const b1044Takata = lookupCatalogDtc('B1044', { system: 'srs', subSystem: 'srs_takata' });
    expect(b1044Autoliv).not.toBe(b1044Takata);

    // EPS: C1070 differs between default EPS and Aviaagregat; C1621 Mando vs C1604 Vesta
    const c1070Kemz = lookupCatalogDtc('C1070', { system: 'eps' });
    const c1070Ag = lookupCatalogDtc('C1070', { system: 'eps', subSystem: 'eps_aviaagr' });
    expect(c1070Ag).toContain('Авиаагрегат');
    expect(c1070Ag).not.toBe(c1070Kemz);
    expect(lookupCatalogDtc('C1621', { system: 'eps', subSystem: 'eps_mando' })).toContain('Mando');
    expect(lookupCatalogDtc('C1604', { system: 'eps', subSystem: 'eps_vesta' })).toContain('Vesta');

    // BCM: B1001 differs across Priora (bcm), Kalina Norma (bcm_kalina_norma) and Granta CAN (bcm_can)
    const b1001Norma = lookupCatalogDtc('B1001', {
      system: 'bcm',
      subSystem: 'bcm_kalina_norma'
    });
    const b1001Can = lookupCatalogDtc('B1001', { system: 'bcm_can' });
    expect(b1001Norma).toContain('Калина НОРМА');
    expect(b1001Can).toContain('замком водителя');
    expect(b1001Norma).not.toBe(b1001Can);

    // Fallback to parent system dict when code is not in sub-variant dict
    const fallbackSrs = lookupDtcDetail('B1000', { subSystem: 'srs_takata' });
    expect(fallbackSrs.found).toBe(true);
    expect(fallbackSrs.description).toContain('SRS:');

    // Scanner forwards module.dtcSubSystem on readBodyModuleDtc
    const elmNorma = {
      isConnected: true,
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        if (norm === 'ATFI') return 'BUS INIT: OK';
        if (norm === '1A80') return '5A 80 31 31 31 38';
        if (norm === '1800') return '58 01 90 01'; // B1001
        return 'OK';
      },
      log: () => {}
    };
    const resNorma = await VazBodyScanner.readBodyModuleDtc(elmNorma, 'bcm_kalina_norma');
    expect(resNorma.dtcs).toHaveLength(1);
    expect(resNorma.dtcs[0].code).toBe('B1001');
    expect(resNorma.dtcs[0].desc).toContain('Калина НОРМА');
  });
});
