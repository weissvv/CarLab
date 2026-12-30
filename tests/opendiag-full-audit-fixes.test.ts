import { afterEach, describe, expect, test, vi } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker';
import { VazExtendedProtocol, VazFrameParsers } from '../src/core/protocols/vaz';
import { VazBodyFrameParsers, VazBodyScanner } from '../src/core/protocols/vaz-body-modules';
import { VazCanFrameParsers, VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds';
import { VazEms31xxProtocol } from '../src/core/protocols/vaz-ems31xx';
import { identifyEcuFirmware } from '../src/core/protocols/vaz-firmware-registry';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline';
import { parseRecorder2105Bytes } from '../src/core/protocols/vaz-recorder';
import { checkAmtKissPointPreconditions } from '../src/core/protocols/vaz-transmission-service';
import type { ElmTransportLike } from '../src/core/types';
import { getActuatorCatalogForFamily } from '../src/features/actuators/catalog';
import {
  bodyLivePollingActive,
  type DtcHost,
  readBcmConfigAction,
  readDtcAction,
  resetDtcFeatureState,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction
} from '../src/features/dtc/index';
import { setActiveTab, setConnectionState } from '../src/state/session';

function asciiHex(text: string): string {
  return Buffer.from(text, 'ascii').toString('hex').toUpperCase();
}

function makeScriptedElm(handler: (cmd: string, norm: string) => string | Promise<string>) {
  const sent: string[] = [];
  const elm: ElmTransportLike & { sent: string[]; state: ElmBusTracker } = {
    isConnected: true,
    sent,
    state: new ElmBusTracker(),
    log: () => {},
    send: async (cmd: string) => {
      const norm = cmd.replace(/\s+/g, '').toUpperCase();
      sent.push(norm);
      return await handler(cmd, norm);
    }
  };
  return elm;
}

afterEach(() => {
  stopBodyModuleLivePollAction();
  resetDtcFeatureState();
  setConnectionState('disconnected');
  setActiveTab('tab-dashboard');
  vi.useRealTimers();
});

describe('OpenDiag 2.17.27 full audit regression fixes (P0 + P1 + P2)', () => {
  test('P0-1 / P0-6 / P0-7 / P1-6 / P1-7: ABS Bosch 5.3, ABS Largus 8.0, BCM Kalina Norma EEPROM guard, EPS 0x30', async () => {
    // P0-1: BCM Kalina Norma must NOT expose 3B EEPROM writes as actuators
    const bcmKalina = VazBodyScanner.getModuleById('bcm_kalina_norma');
    expect(bcmKalina?.actuators).toHaveLength(0);

    // P1-7: ABS/ESP Vesta draft actuators disabled; K-Line ABS long KWP commands marked
    const absVesta = VazBodyScanner.getModuleById('abs_esp_vesta_can');
    expect(absVesta?.actuators).toHaveLength(0);
    const abs81 = VazBodyScanner.getModuleById('abs_b81_90');
    expect(abs81?.actuators.every((a) => a.requiresLongKwpTx)).toBe(true);

    // P0-6: ABS Bosch 5.3 uses 2101 (bh.java) and has no actuators
    const abs53 = VazBodyScanner.getModuleById('abs_b53');
    expect(abs53?.paramCmds).toEqual(['2101']);
    expect(abs53?.parserKind).toBe('abs_b53');
    expect(abs53?.actuators).toHaveLength(0);

    const b53 = new Uint8Array(24);
    b53[0] = 0x61;
    b53[1] = 0x01;
    // Wheel FL = 320 / 16 = 20.0 km/h at b[9..10]
    b53[9] = 0x01;
    b53[10] = 0x40;
    b53[17] = 0x01; // brake pressed
    b53[18] = 0x02; // valve relay on
    b53[19] = 0x03; // 2 active valves
    b53[21] = 250; // 5.00 V sensor voltage
    b53[22] = 200; // 14.20 V supply
    const p53 = VazBodyFrameParsers.parseAbsB53({
      '2101': Buffer.from(b53).toString('hex').toUpperCase()
    });
    expect(p53.find((p) => p.id === 'wheel_fl')?.numericValue).toBe(20);
    expect(p53.find((p) => p.id === 'voltage')?.numericValue).toBe(14.2);
    expect(p53.find((p) => p.id === 'sensor_voltage')?.numericValue).toBe(5);
    expect(p53.find((p) => p.id === 'valves_mask')?.numericValue).toBe(2);

    // P0-7: ABS Bosch 8.0 Largus uses 17FF00/17FFFF (renault17) and 2180/2181 ident
    const abs80 = VazBodyScanner.getModuleById('abs_b80');
    expect(abs80?.dtcProtocol).toBe('renault17');
    expect(abs80?.dtcCmds[0]).toBe('17FF00');
    expect(abs80?.identCmds).toEqual(['1A80', '2180', '2181']);

    // P2: ABS Bosch 9.0 K-Line parses 21BF; ABS 9.0 CAN does not poll UAZ 220102/220103
    const p90 = VazBodyFrameParsers.parseAbsB90({ '21BF': '61BFAA' });
    expect(p90.find((p) => p.id === 'hydro_fill')?.numericValue).toBe(0xaa);
    const abs90c = VazBodyScanner.getModuleById('abs_b90_can');
    expect(abs90c?.paramCmds).toEqual(['22FD00', '22FD01', '22FD02', '22FD03', '22FD04']);

    // P1-6: EPS 0x30 must NOT be remapped to eps_04 (0x04)
    const elmEps = makeScriptedElm((_cmd, norm) => {
      if (norm === 'ATFI') return 'BUS INIT: OK';
      if (norm === '2191') return `6191${asciiHex('11186-3450008-04')}`;
      if (norm === '1800FF00') return '5800';
      return 'OK';
    });
    const epsRes = await VazBodyScanner.readBodyModuleDtc(elmEps, 'eps_30');
    expect(epsRes.module.id).toBe('eps_30');
    expect(epsRes.module.radr).toBe('30');
    expect(elmEps.sent).not.toContain('13FF00');
  });

  test('P0-8 & P1-3: live body poll does not block readDtcAction / readBcmConfigAction, and BCM config closes engine K-Line (82)', async () => {
    vi.useFakeTimers();
    setConnectionState('connected');
    setActiveTab('tab-dtc');

    let busy = false;
    let readDtcCalls = 0;
    const sent: string[] = [];
    const elm = makeScriptedElm((_cmd, norm) => {
      sent.push(norm);
      if (norm === 'ATFI') return 'BUS INIT: OK';
      if (norm === '2101') {
        return '61010003300248000001FB00B7015E00000002000000002C1F00003B02CAA135DE';
      }
      return 'OK';
    });

    const host = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        isNativeKline: () => true,
        detectedBus: 'K-Line',
        initEcu: async () => true,
        readDtcCodes: async () => {
          readDtcCalls += 1;
          return [];
        },
        clearDtcCodes: async () => true
      }),
      isEcuChannelReady: () => true,
      isActuatorBusy: () => busy,
      isDisconnectingOrReconnecting: () => false,
      isPollingOrShouldBeConnected: () => true,
      beginBusyOperation: () => {
        busy = true;
      },
      stopPolling: async () => {},
      finishBusy: async () => {
        busy = false;
      },
      updateDockDtcBadge: () => {},
      openEcuPassportModal: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => true,
      showAlert: () => {}
    } as unknown as DtcHost;

    // Start live body poll — it acquires busy session
    expect(startBodyModuleLivePollAction(host, 'eps_avtel', { intervalMs: 300 })).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(bodyLivePollingActive.value).toBe(true);
    expect(busy).toBe(true);

    // Calling readDtcAction while live poll is active MUST succeed (not rejected as busy)
    await readDtcAction(host);
    expect(readDtcCalls).toBe(1);
    expect(bodyLivePollingActive.value).toBe(false);
    expect(busy).toBe(false);

    // readBcmConfigAction on K-Line Priora must send StopCommunication `82` before `AT FI`
    sent.length = 0;
    await readBcmConfigAction(host, 'bcm_41', { delayFn: async () => {} });
    const idx82 = sent.indexOf('82');
    const idxFi = sent.indexOf('ATFI');
    expect(idx82).toBeGreaterThan(-1);
    expect(idxFi).toBeGreaterThan(idx82);
  });

  test('P0-2 / P0-9 / P1-5 / P1-10 / P1-12 / P1-13: M74K->M73, recorder schema, J72 IAC/flags, J5 R83 catalog, MP7.0 timing & passport, M75 setpoint byte 4', async () => {
    // P0-9: Recorder default schema 'm73' uses OpenDiag param_875..895 layout
    const recBuf = new Uint8Array(82).fill(0);
    recBuf[0] = 0x61;
    recBuf[1] = 0x05;
    Buffer.from('15-09-2010').copy(recBuf, 19);
    Buffer.from('2112600').copy(recBuf, 29);
    Buffer.from('9876543').copy(recBuf, 36);
    recBuf[59] = 10; // startAttemptsCount = 10
    recBuf[63] = 5; // overRevTimeMin = 5
    recBuf[73] = 3; // misfireTimeMin = 3
    recBuf[79] = 7; // milTimeMin = 7
    const rec = parseRecorder2105Bytes(recBuf, recBuf.length, 'm73');
    expect(rec?.manufactureDate).toBe('15-09-2010');
    expect(rec?.sparePartCode).toBe('2112600');
    expect(rec?.engineSerial).toBe('9876543');
    expect(rec?.startAttemptsCount).toBe(10);
    expect(rec?.overRevTimeMin).toBe(5);
    expect(rec?.misfireTimeMin).toBe(3);
    expect(rec?.milTimeMin).toBe(7);

    // P1-13: VazFrameParsers.parseJ72Frame2101 uses b[16] for iacSteps and ignores b[5] as relays
    const j72 = new Uint8Array(38);
    j72[0] = 0x61;
    j72[1] = 0x01;
    j72[5] = 0xff;
    j72[15] = 88;
    j72[16] = 44;
    const j72Parsed = VazFrameParsers.parseJ72Frame2101(
      Buffer.from(j72).toString('hex').toUpperCase()
    );
    expect(j72Parsed?.iacSteps).toBe(44);
    expect(j72Parsed?.flags.fuelPump).toBe(false);
    expect(j72Parsed?.flags.fan1).toBe(false);

    // P1-5: J5 R83 actuator catalog has 1 simultaneous injector group and no purge valve
    const r83Cat = getActuatorCatalogForFamily('vaz_j5', { ecuVariant: 'r83' });
    expect(r83Cat.injectors).toHaveLength(1);
    expect(r83Cat.relays.some((r) => r.id === 'purge_valve_on')).toBe(false);

    // P1-10: Bosch MP7.0 sends 83030050011400 before actuator and reads passport via 21 91..99
    const elmMp = makeScriptedElm((_cmd, norm) => {
      if (norm === '83030050011400') return 'C3';
      if (norm === '311003FFFF') return '711003';
      if (norm === '321003FFFF') return '721003';
      if (norm === '2191') return `6191${asciiHex('2111-1411020-40')}`;
      if (norm === '2194') return `6194${asciiHex('M7V03E65')}`;
      if (norm === '14FF00') return '7F1412';
      if (norm === '140000') return '54';
      return 'OK';
    });
    const mp70 = new VazLegacyKlineProtocol(elmMp, { id: 'vaz_mp70', ecuFamily: 'vaz_mp70' });
    mp70.delay = async () => {};
    await mp70.runActuatorTest('pump_on', { durationMs: 0 });
    expect(elmMp.sent).toContain('83030050011400');
    const mpInfo = await mp70.readEcuInfo();
    expect(mpInfo.hardwareId).toBe('2111-1411020-40');
    expect(mpInfo.calibrationId).toBe('M7V03E65');
    expect(await mp70.clearDtcCodes()).toBe(true);
    expect(elmMp.sent).toContain('140000');

    // P1-12: M75 K-Line readActuatorSetpoint reads byte 4 for idle RPM (42)
    const elmM75 = makeScriptedElm((_cmd, norm) => {
      if (norm === '304201') return '704201005A'; // b[3]=0x00, b[4]=0x5A (90 -> 900 rpm)
      return 'OK';
    });
    const m75 = new VazExtendedProtocol(elmM75, { id: 'vaz_m75', ecuFamily: 'vaz_m75' });
    m75.detectedBus = 'KLINE';
    expect(await m75.readActuatorSetpoint('42')).toBe(0x5a);
  });

  test('P0-3 / P0-4 / P1-11: EMS3132 4-byte IOControl + bitmap DTC 21A0 + 11FF reset; EMS3120 10C0 session + 7F307F retry + 2181 VIN + 1902AF', async () => {
    // EMS3132 K-Line
    const elm3132 = makeScriptedElm((_cmd, norm) => {
      if (norm === 'ATSI') return 'BUS INIT: ...OK';
      if (norm === '10C0') return '50C0';
      if (norm === '2180') return `6180${asciiHex('S110140025A')}`;
      if (norm === '21A5') return '61A500000000000000000000000000000000';
      if (norm === '21A9') return '61A90000000000000000';
      if (norm === '17FF00' || norm === '1800FF00') return '7F1711';
      if (norm === '21A0') return '61A080000000000000'; // bit 7 -> EMS0001 -> P0001
      if (norm === '21A1' || norm === '21AC' || norm === '21AD') return '7F2112';
      if (norm === '3080000A') return '708001';
      if (norm === '3080010A') return '708002';
      if (norm === '30801100') return '708011';
      if (norm === '11FF') return '51';
      return 'OK';
    });
    const ems3132 = new VazEms31xxProtocol(elm3132, { variant: 'ems3132' });
    ems3132.delay = async () => {};
    await ems3132.initEcu();
    const bmDtcs = await ems3132.readDtcCodes();
    expect(bmDtcs.map((d) => d.code)).toEqual(['EMS0001']);
    expect(bmDtcs[0]?.desc).toBe('Сброс питания');
    expect(await ems3132.runActuatorTest('pump_on', { durationMs: 0, skipSafetyRead: true })).toBe(
      true
    );
    expect(elm3132.sent).toContain('3080000A');
    expect(elm3132.sent).toContain('30801100');
    ems3132.latestData.speed = 0;
    ems3132.latestData.rpm = 0;
    expect(await ems3132.resetController()).toBe('ok');
    expect(elm3132.sent).toContain('11FF');

    // EMS3120 CAN: init in 1081, VIN via 2181, DTC via 1902AF, actuator opens 10C0 & recovers 7F307F
    let actCalls = 0;
    const elm3120 = makeScriptedElm((_cmd, norm) => {
      if (norm === '1081') return '7E8 02 50 81';
      if (norm === '10C0') return '7E8 02 50 C0';
      if (norm === '2180') return `7E8 07 61 80 ${asciiHex('HW431')}`;
      if (norm === '222002') return '7E8 05 62 20 02 00 00';
      if (norm === '222001') return '7E8 05 62 20 01 0D E0';
      if (norm === '222005') return '7E8 05 62 20 05 05 78';
      if (norm.startsWith('22')) return '7E8 03 7F 22 31';
      if (norm === '2181') {
        const vinHex = asciiHex('XTAFL1100K1234567');
        return `7E8 10 13 61 81 ${vinHex.slice(0, 8)}\r7E8 21 ${vinHex.slice(8, 22)}\r7E8 22 ${vinHex.slice(22, 34)} 00`;
      }
      if (norm === '1902FF') return '7E8 03 7F 19 12';
      if (norm === '1902AF') return '7E8 07 59 02 AF 01 15 13 09';
      if (norm === '300200') {
        actCalls += 1;
        return actCalls === 1 ? '7E8 03 7F 30 7F' : '7E8 03 70 02 01';
      }
      if (norm === '300211') return '7E8 03 70 02 11';
      return 'OK';
    });
    const ems3120 = new VazEms31xxProtocol(elm3120, { variant: 'ems3120' });
    ems3120.delay = async () => {};
    await ems3120.initEcu();
    const info3120 = await ems3120.readEcuInfo();
    expect(info3120.vin).toBe('XTAFL1100K1234567');
    const dtcs3120 = await ems3120.readDtcCodes();
    expect(dtcs3120[0]?.code).toBe('P0115-13');
    expect(dtcs3120[0]?.statusFormat).toBe('uds');
    expect(await ems3120.runActuatorTest('pump_on', { durationMs: 0, skipSafetyRead: true })).toBe(
      true
    );
    expect(actCalls).toBe(2);
    expect(elm3120.sent).toContain('10C0');
  });

  test('P0-5 / P1-1 / P1-8 / P1-9 / P2: CAN 2FA8<->30 tail adaptation, M74M extended DIDs, 22200D strict length, firmware registry, AMT brake 2026 fallback', async () => {
    // P1-1: firmware registry exact families
    expect(identifyEcuFirmware({ softwareId: 'I765LGC3', busHint: 'CAN' })?.familyId).toBe(
      'vaz_m86_cng'
    );
    expect(identifyEcuFirmware({ softwareId: 'I674DC02', busHint: 'CAN' })?.familyId).toBe(
      'vaz_m75_can'
    );
    expect(identifyEcuFirmware({ softwareId: 'I835GC02', busHint: 'CAN' })?.familyId).toBe(
      'vaz_m74_9'
    );
    expect(identifyEcuFirmware({ softwareId: '08007_10', busHint: 'CAN' })).toBeNull();

    // P2: 22 20 0D rejects truncated 1-byte response
    expect(VazCanFrameParsers.parseFrame22200D('7E8 04 62 20 0D 55')).toBeNull();
    expect(
      VazCanFrameParsers.parseFrame22200D('7E8 05 62 20 0D 04 D2')?.customSensors.adcAux200D
    ).toBe(12.34);

    // P0-5: when 2FA8 is rejected with 7F 2F 11, fallback to 30 MUST send 06FF/0600, never 03FF
    const elmCan = makeScriptedElm((_cmd, norm) => {
      if (norm.startsWith('2FA8') || norm.startsWith('2F00')) return '7E8 03 7F 2F 11';
      if (norm === '300906FF') return '7E8 03 70 09 06';
      if (norm === '30090600') return '7E8 03 70 09 06';
      if (norm === '300900') return '7E8 03 70 09 00';
      return 'OK';
    });
    const m749 = new VazCanUdsProtocol(elmCan, { ecuFamily: 'vaz_m74_9' });
    m749.nativeUdsActive = true;
    m749.delay = async () => {};
    expect(await m749.runActuatorTest('pump_on', { durationMs: 0, skipSafetyRead: true })).toBe(
      true
    );
    expect(elmCan.sent).toContain('300906FF');
    expect(elmCan.sent).toContain('30090600');
    expect(elmCan.sent).not.toContain('300903FF');

    // P1-8: M74M supports M86 extended DIDs
    const m74m = new VazCanUdsProtocol(elmCan, { ecuFamily: 'vaz_m74m' });
    expect(m74m.supportsM86ExtendedDids).toBe(true);

    // P1-9: AMT brake precondition passes via 22 2026 fallback even if 2C8A bits 4..5 are 0
    const elmAmt = makeScriptedElm((_cmd, norm) => {
      if (norm === '10C0') return '7E9 02 50 C0';
      if (norm === '222E1D') return '7E9 04 62 2E 1D 00'; // Neutral
      if (norm === '222E2F') return '7E9 04 62 2E 2F 02'; // Selector N
      if (norm === '222C8A') return '7E9 04 62 2C 8A 02'; // handbrake ON, brake bits 4..5 = 0
      if (norm === '222026') return '7E9 04 62 20 26 02'; // stop lamp active
      if (norm === '222E0C') return '7E9 05 62 2E 0C 01 00';
      return 'OK';
    });
    const amtCheck = await checkAmtKissPointPreconditions(elmAmt, {
      engineSpeedKmh: 0,
      engineRpm: 840
    });
    expect(amtCheck.checks.find((c) => c.id === 'brake_pedal')?.status).toBe('pass');
  });
});
