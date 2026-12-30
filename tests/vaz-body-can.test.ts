import { beforeEach, describe, expect, test } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import {
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  VazBodyFrameParsers,
  VazBodyScanner
} from '../src/core/protocols/vaz-body-modules.ts';
import {
  bodyScanResults,
  bodySelectedBus,
  bodySelectedGroup,
  connectSingleBodyModuleAction,
  type DtcHost,
  resetDtcFeatureState,
  scanBodyModulesAction,
  selectBodyBusAction,
  selectBodyGroupAction
} from '../src/features/dtc/store.ts';
import { resetAllState } from '../src/state/index.ts';
import { setConnectionState } from '../src/state/session.ts';
import { createMockElm } from '../src/transports/mock-elm.ts';

function asciiToHex(str: string): string {
  return Array.from(str)
    .map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
    .join('');
}

describe('VAZ CAN 11-bit body / chassis / transmission modules', () => {
  beforeEach(() => {
    resetAllState();
    resetDtcFeatureState();
  });

  test('Registry contains КПП / Трансмиссия group and all 6 verified CAN modules with strict SRS safety', () => {
    expect(VAZ_BODY_GROUPS).toContain('КПП / Трансмиссия');
    const byGroup = VazBodyScanner.getModulesByGroup();
    expect(byGroup['КПП / Трансмиссия'].map((m) => m.id)).toEqual(['amt_zf_can', 'at_jatco_can']);

    const abs90c = VazBodyScanner.getModuleById('abs_b90_can');
    expect(abs90c).toBeDefined();
    expect(abs90c?.bus).toBe('CAN');
    expect(abs90c?.txId).toBe('7E3');
    expect(abs90c?.rxId).toBe('7EB');
    expect(abs90c?.sds).toBe('1003');
    expect(abs90c?.identCmds).toEqual(['22F187', '22F196', '22F197']);
    expect(abs90c?.actuators.length).toBe(15);
    expect(abs90c?.actuators.every((a) => a.requiresDoubleParkingWarning)).toBe(true);

    const absVesta = VazBodyScanner.getModuleById('abs_esp_vesta_can');
    expect(absVesta?.bus).toBe('CAN');
    expect(absVesta?.txId).toBe('740');
    expect(absVesta?.rxId).toBe('760');
    expect(absVesta?.sds).toBe('10C0');
    expect(absVesta?.identCmd).toBe('2184');
    // В OpenDiag rh.java:752 меню ИМ не подключено — неподтверждённые черновиковые ИМ отключены
    expect(absVesta?.actuators.length).toBe(0);

    const srsModules = VAZ_BODY_MODULES.filter((m) => m.group === 'SRS');
    expect(srsModules.length).toBe(5);
    for (const srs of srsModules) {
      expect(srs.actuators).toHaveLength(0);
    }

    const amt = VazBodyScanner.getModuleById('amt_zf_can');
    expect(amt?.txId).toBe('7E1');
    expect(amt?.rxId).toBe('7E9');
    expect(amt?.sds).toBe('10C0');
    expect(amt?.identCmd).toBe('2180');
    expect(amt?.tp).toBe('3E01');

    const jatco = VazBodyScanner.getModuleById('at_jatco_can');
    expect(jatco?.txId).toBe('7E1');
    expect(jatco?.rxId).toBe('7E9');
    expect(jatco?.sds).toBe('10C0');
    expect(jatco?.identCmd).toBe('2183');
    expect(jatco?.tp).toBe('3E01');
  });

  test('_initCanTarget configures CAN 11-bit ISO-TP, parses multi-frame UDS DTC with FTB symptoms, and cleans up bus', async () => {
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '1003') return '7EB 02 50 03';
        // 22F187 rejected -> fallback to 22F196
        if (norm === '22F187') return '7EB 03 7F 22 31';
        if (norm === '22F196') {
          return `7EB 10 0B 62 F1 96 ${asciiToHex('B90C')}\r7EB 21 ${asciiToHex('AN01')} 00 00 00`;
        }
        // Multi-frame ISO-TP 59 02 FF + 2 DTC:
        //  - C0035 (0x40 0x35), FTB 0x13 (Обрыв цепи), status 0x09 (Active+Confirmed)
        //  - C0040 (0x40 0x40), FTB 0x11 (КЗ на массу), status 0x08 (Confirmed)
        if (norm === '1902FF') {
          return '7EB 10 0B 59 02 FF 40 35 13\r7EB 21 09 40 40 11 08 00 00';
        }
        if (norm === '14FFFFFF') return '7EB 01 54';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'abs_b90_can');
    expect(res.online).toBe(true);
    expect(res.ident).toBe('B90CAN01');
    expect(res.dtcs).toHaveLength(2);
    expect(res.dtcs[0].code).toBe('C0035-13');
    expect(res.dtcs[0].ftbHex).toBe('13');
    expect(res.dtcs[0].ftbSymptom).toBe('Обрыв цепи');
    expect(res.dtcs[0].desc).toContain('Обрыв цепи');
    expect(res.dtcs[0].isActive).toBe(true);
    expect(res.dtcs[1].code).toBe('C0040-11');
    expect(res.dtcs[1].ftbSymptom).toContain('массу');

    const sent = elm.sent.map((s) => s.normalized);
    expect(sent).toContain('ATSP6');
    expect(sent).toContain('ATAL');
    expect(sent).toContain('ATD0');
    expect(sent).toContain('ATSH7E3');
    expect(sent).toContain('ATCRA7EB');
    expect(sent).toContain('ATFCSH7E3');
    expect(sent).toContain('ATFCSD300001');
    expect(sent).toContain('ATFCSM1');
    expect(sent).toContain('ATCAF1');
    expect(sent).toContain('ATSW00');
    expect(sent).toContain('1003');
    // Cleanup restores filter & flow control and closes protocol
    const tail = sent.slice(-3);
    expect(tail).toEqual(['ATCRA', 'ATFCSM0', 'ATPC']);

    // Clear DTC via 14 FF FF FF
    const cleared = await VazBodyScanner.clearBodyModuleDtc(elm, 'abs_b90_can');
    expect(cleared).toBe(true);
    expect(elm.sent.some((s) => s.normalized === '14FFFFFF')).toBe(true);
  });

  test('SRS Takata CAN Vesta/XRay falls back from 10 03 to 10 C0 and strictly blocks all actuators', async () => {
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '1003') return '772 03 7F 10 12';
        if (norm === '10C0') return '772 02 50 C0';
        if (norm === '22E305') return `772 07 62 E3 05 ${asciiToHex('TKT2')}`;
        if (norm === '1902FF') return '772 07 59 02 FF 90 10 13 09'; // B1010-13
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'srs_takata_vesta_can');
    expect(res.online).toBe(true);
    expect(res.ident).toBe('TKT2');
    expect(res.dtcs).toHaveLength(1);
    expect(res.dtcs[0].code).toBe('B1010-13');
    expect(res.dtcs[0].ftbSymptom).toBe('Обрыв цепи');

    const countBefore = elm.sent.length;
    await expect(
      VazBodyScanner.runBodyModuleActuator(elm, 'srs_takata_can', 'any_test', {
        speed: 0,
        holdMs: 0,
        delayFn: async () => {}
      })
    ).rejects.toThrow(/не поддерживается/i);
    await expect(
      VazBodyScanner.runBodyModuleActuator(elm, 'srs_takata_vesta_can', 'any_test', {
        speed: 0,
        holdMs: 0,
        delayFn: async () => {}
      })
    ).rejects.toThrow(/не поддерживается/i);
    // No bus traffic should have been sent for rejected SRS actuators
    expect(elm.sent.length).toBe(countBefore);
  });

  test('AMT ZF and Jatco AY-K3 support KWP-over-CAN (18 02 FF 00 / 17 FF 00) DTC fallback and 14 FF 00 clear', async () => {
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '2180') return `7E9 07 61 80 ${asciiToHex('ZFAMT')}`;
        if (norm === '2183') return `7E9 07 61 83 ${asciiToHex('JATCO')}`;
        if (norm === '1902FF' || norm === '1902AF') return '7E9 03 7F 19 11';
        if (norm === '1802FF00') return '7E9 05 58 01 07 15 60'; // P0715 active KWP-CAN
        if (norm === '14FFFFFF') return '7E9 03 7F 14 13';
        if (norm === '14FF00') return '7E9 01 54';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const amtRes = await VazBodyScanner.readBodyModuleDtc(elm, 'amt_zf_can');
    expect(amtRes.online).toBe(true);
    expect(amtRes.ident).toBe('ZFAMT');
    expect(amtRes.dtcs).toHaveLength(1);
    expect(amtRes.dtcs[0].code).toBe('P0715');
    expect(amtRes.dtcs[0].statusText).toContain('KWP-CAN');

    const cleared = await VazBodyScanner.clearBodyModuleDtc(elm, 'amt_zf_can');
    expect(cleared).toBe(true);

    // Jatco ident 2183
    const jatcoRes = await VazBodyScanner.readBodyModuleDtc(elm, 'at_jatco_can');
    expect(jatcoRes.online).toBe(true);
    expect(jatcoRes.ident).toBe('JATCO');
    expect(jatcoRes.dtcs[0].code).toBe('P0715');
  });

  test('ABS/ESP Vesta CAN parses Renault 17 FF 00 fallback, live wheel speeds, and CAN actuators', async () => {
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '760 02 50 C0';
        if (norm === '2184') return `760 07 61 84 ${asciiToHex('ESP9V')}`;
        if (norm === '1902FF' || norm === '1902AF') return '760 03 7F 19 11';
        if (norm === '17FF00') return '760 05 57 01 40 35 60'; // C0035 Renault 17/57
        if (norm === '224B00') return '760 05 62 4B 00 17 70'; // 60.0 km/h
        if (norm === '224B01') return '760 05 62 4B 01 17 70';
        if (norm === '224B02') return '760 05 62 4B 02 17 0C'; // 59.0 km/h
        if (norm === '224B03') return '760 05 62 4B 03 17 0C';
        if (norm === '224B04') return '760 05 62 4B 04 17 3E'; // 59.5 km/h
        if (norm === '22012F') return '760 04 62 01 2F 8C'; // 140 * 0.1 = 14.0 V
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const dtcRes = await VazBodyScanner.readBodyModuleDtc(elm, 'abs_esp_vesta_can');
    expect(dtcRes.online).toBe(true);
    expect(dtcRes.ident).toBe('ESP9V');
    expect(dtcRes.dtcs[0].code).toBe('C0035');
    expect(dtcRes.dtcs[0].statusText).toContain('Renault');

    const live = await VazBodyScanner.readBodyModuleParams(elm, 'abs_esp_vesta_can');
    expect(live.params.find((p) => p.id === 'wheel_fl')?.numericValue).toBe(60);
    expect(live.params.find((p) => p.id === 'veh_speed')?.numericValue).toBe(59.5);
    expect(live.params.find((p) => p.id === 'voltage')?.numericValue).toBe(14);

    // Bosch 9.0 / 9.1 CAN live parser (both 22FD00 and 220102)
    const p90 = VazBodyFrameParsers.parseAbsB90Can({
      '22FD00': '7EB 10 0D 62 FD 00 03 20 03\r7EB 21 20 03 20 03 20 03 20',
      '22FD01': '7EB 04 62 FD 01 AF'
    });
    expect(p90.find((p) => p.id === 'veh_speed')?.numericValue).toBe(45);
    expect(p90.find((p) => p.id === 'wheel_fl')?.numericValue).toBe(45);
    expect(p90.find((p) => p.id === 'voltage')?.numericValue).toBe(14);

    // CAN actuator execution on abs_b90_can + speed > 0 guard
    const elmAct = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '1003') return '7EB 02 50 03';
        if (norm.startsWith('3101F004')) return '7EB 05 71 01 F0 04 01';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elmAct.requestAndConnect();
    const actRes = await VazBodyScanner.runBodyModuleActuator(
      elmAct,
      'abs_b90_can',
      'abs90c_fl_in',
      {
        speed: 0,
        holdMs: 0,
        delayFn: async () => {}
      }
    );
    expect(actRes.ok).toBe(true);
    expect(actRes.sentCommands).toEqual([
      '3101F004FFFF00300000000000640000000000000000',
      '3101F004000000300000000000640000000000000000'
    ]);
    await expect(
      VazBodyScanner.runBodyModuleActuator(elmAct, 'abs_b90_can', 'abs90c_fl_in', {
        speed: 5,
        holdMs: 0,
        delayFn: async () => {}
      })
    ).rejects.toThrow(/0 км\/ч/);
  });

  test('scanAllBodyModules filters by bus without wasting timeouts on the inactive bus and restores engine protocol', async () => {
    let curHeader = '';
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm.startsWith('ATSH')) {
          curHeader = norm.slice(4);
          return 'OK';
        }
        if (norm === 'ATFI') return 'BUS INIT: ERROR';
        if (norm === '1003' && curHeader === '7E3') return '7EB 02 50 03';
        if (norm === '22F187' && curHeader === '7E3')
          return `7EB 07 62 F1 87 ${asciiToHex('ABS9')}`;
        if (norm === '1902FF' && curHeader === '7E3') return '7EB 03 59 02 FF';
        if (norm === '10C0' && curHeader === '7E1') return '7E9 02 50 C0';
        if (norm === '2180' && curHeader === '7E1') return `7E9 07 61 80 ${asciiToHex('AMT1')}`;
        if (norm === '1902FF' && curHeader === '7E1') return '7E9 03 59 02 FF';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    // 1) K-Line-only scan must NEVER switch to AT SP 6
    const klineFound = await VazBodyScanner.scanAllBodyModules(elm, { bus: 'KLINE' });
    expect(klineFound).toHaveLength(0);
    expect(elm.sent.some((s) => s.normalized === 'ATSP6')).toBe(false);
    expect(elm.sent.some((s) => s.normalized === 'ATSP5')).toBe(true);

    // 2) CAN-only scan must NEVER switch to AT SP 5 / AT FI and must find ABS + AMT
    elm.sent.length = 0;
    const canFound = await VazBodyScanner.scanAllBodyModules(elm, { bus: 'CAN' });
    expect(canFound.map((r) => r.module.id)).toEqual(['abs_b90_can', 'amt_zf_can']);
    expect(elm.sent.some((s) => s.normalized === 'ATSP5' || s.normalized === 'ATFI')).toBe(false);

    // 3) Store scanBodyModulesAction respects active CAN engine bus & calls proto.initEcu() to restore engine channel
    setConnectionState('connected');
    let engineRestoreCount = 0;
    const host = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        detectedBus: 'CAN 11-bit (500 кбод)',
        capabilities: { canScan: true, udsScan: true, vazBodyScan: true },
        initEcu: async () => {
          engineRestoreCount += 1;
          return true;
        },
        readDtcCodes: async () => [],
        clearDtcCodes: async () => true
      }),
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isDisconnectingOrReconnecting: () => false,
      isPollingOrShouldBeConnected: () => false,
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      updateDockDtcBadge: () => {},
      openEcuPassportModal: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => true,
      showAlert: () => {}
    } as unknown as DtcHost;

    elm.sent.length = 0;
    await scanBodyModulesAction(host);
    expect(bodyScanResults.value.map((r) => r.module.id)).toEqual(['abs_b90_can', 'amt_zf_can']);
    expect(elm.sent.some((s) => s.normalized === 'ATSP5')).toBe(false);
    expect(engineRestoreCount).toBe(1);

    // 4) Switching bus filter to CAN & group to КПП / Трансмиссия works cleanly
    selectBodyBusAction('CAN');
    expect(bodySelectedBus.value).toBe('CAN');
    selectBodyGroupAction('КПП / Трансмиссия');
    expect(bodySelectedGroup.value).toBe('КПП / Трансмиссия');
    const singleAmt = await connectSingleBodyModuleAction(host, 'amt_zf_can');
    expect(singleAmt?.online).toBe(true);
    expect(engineRestoreCount).toBe(2);
  });

  test('Registry contains CAN EPS (Vesta/XRay), Climate (Visteon Lux/SuperLux, Vesta), BCM CAN and 6 Vesta/NG/XRay CAN modules with 15 unique CAN scan addresses', () => {
    const canModules = VAZ_BODY_MODULES.filter((m) => m.bus === 'CAN');
    expect(canModules.length).toBe(19);
    const canScanReps = canModules.filter((m) => m.scanRepresentative);
    expect(canScanReps.map((m) => `${m.txId}/${m.rxId}`)).toEqual([
      '742/762',
      '7E3/7EB',
      '740/760',
      '7E5/7ED',
      '752/772',
      '7E1/7E9',
      '7E4/7EC',
      '744/764',
      '7E7/7EF',
      '743/763',
      '710/730',
      '74D/76D',
      '7CA/7DA',
      '712/732',
      '74E/76E'
    ]);

    const epsVesta = VazBodyScanner.getModuleById('eps_vesta_can');
    expect(epsVesta).toMatchObject({
      bus: 'CAN',
      txId: '742',
      rxId: '762',
      sds: '10C0',
      identCmd: '2180',
      tp: '3E01'
    });
    const epsXray = VazBodyScanner.getModuleById('eps_xray_can');
    expect(epsXray).toMatchObject({
      bus: 'CAN',
      txId: '742',
      rxId: '762',
      sds: '10C0',
      identCmd: '2180',
      tp: '3E01'
    });

    const visteonLux = VazBodyScanner.getModuleById('ccs_visteon_lux_can');
    expect(visteonLux).toMatchObject({
      bus: 'CAN',
      txId: '7E4',
      rxId: '7EC',
      sds: '1003',
      identCmd: '220002',
      tp: '3E00'
    });
    expect(visteonLux?.actuators.length).toBe(3);

    const visteonSl = VazBodyScanner.getModuleById('ccs_visteon_superlux_can');
    expect(visteonSl).toMatchObject({
      bus: 'CAN',
      txId: '7E4',
      rxId: '7EC',
      sds: '1003',
      identCmd: '220002',
      tp: '3E00'
    });
    expect(visteonSl?.actuators.length).toBe(9);

    const ccsVesta = VazBodyScanner.getModuleById('ccs_vesta_can');
    expect(ccsVesta).toMatchObject({
      bus: 'CAN',
      txId: '744',
      rxId: '764',
      sds: '10C0',
      identCmd: '2180',
      tp: '3E01'
    });
    expect(ccsVesta?.actuators.length).toBe(7);

    const bcmCan = VazBodyScanner.getModuleById('bcm_granta_can');
    expect(bcmCan).toMatchObject({
      bus: 'CAN',
      txId: '7E7',
      rxId: '7EF',
      sds: '1003',
      identCmd: '220091',
      tp: '3E00'
    });
    expect(bcmCan?.actuators.length).toBe(9);
  });

  test('EPS CAN Vesta & XRay initialize on 742/762 (10 C0, 21 80), parse UDS/Renault DTC, clear, and parse live EPS Vesta status DIDs', async () => {
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '762 02 50 C0';
        if (norm === '2180') return `762 07 61 80 ${asciiToHex('EPSVT')}`;
        // C1604 (0x56 0x04) FTB 0x13 (Обрыв цепи), status 0x09 (Active+Confirmed)
        if (norm === '1902FF') return '762 07 59 02 FF 56 04 13 09';
        // Renault 17 FF 00 for XRay: 1 DTC U1000 (0xD0 0x00) active
        if (norm === '17FF00') return '762 05 57 01 D0 00 60';
        if (norm === '14FFFFFF' || norm === '14FF00') return '762 01 54';
        if (norm === '220119') return '762 04 62 01 19 03'; // Нормальный режим усиления
        if (norm === '22011A') return '762 04 62 01 1A 00'; // Нет серьёзных неисправностей
        if (norm === '2201BE') return '762 04 62 01 BE 02'; // Откалибровано
        if (norm === '220501') return '762 04 62 05 01 02'; // Холостой ход
        if (norm === '220166') return '762 04 62 01 66 00'; // Нет ошибок
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const vestaRes = await VazBodyScanner.readBodyModuleDtc(elm, 'eps_vesta_can');
    expect(vestaRes.online).toBe(true);
    expect(vestaRes.ident).toBe('EPSVT');
    expect(vestaRes.dtcs).toHaveLength(1);
    expect(vestaRes.dtcs[0].code).toBe('C1604-13');
    expect(vestaRes.dtcs[0].desc).toContain('крутящего момента');
    expect(vestaRes.dtcs[0].desc).toContain('Обрыв цепи');

    const sent = elm.sent.map((s) => s.normalized);
    expect(sent).toContain('ATSH742');
    expect(sent).toContain('ATCRA762');
    expect(sent).toContain('10C0');
    expect(sent).toContain('2180');

    expect(await VazBodyScanner.clearBodyModuleDtc(elm, 'eps_vesta_can')).toBe(true);

    const live = await VazBodyScanner.readBodyModuleParams(elm, 'eps_vesta_can');
    expect(live.params.find((p) => p.id === 'eps_mode')?.value).toContain('Нормальный');
    expect(live.params.find((p) => p.id === 'eps_fault_state')?.status).toBe('ok');
    expect(live.params.find((p) => p.id === 'eps_sas_cal')?.value).toBe('Откалибровано');
    expect(live.params.find((p) => p.id === 'eps_engine_state')?.value).toBe('Холостой ход');
    expect(live.params.find((p) => p.id === 'eps_auth_state')?.value).toBe('Нет ошибок');

    const xrayRes = await VazBodyScanner.readBodyModuleDtc(elm, 'eps_xray_can');
    expect(xrayRes.online).toBe(true);
    expect(xrayRes.ident).toBe('EPSVT');
    expect(xrayRes.dtcs[0].code).toBe('U1000');
    expect(xrayRes.dtcs[0].statusText).toContain('Renault');
  });

  test('Climate CAN Visteon Lux/SuperLux (7E4/7EC) and Vesta (744/764) parse ident, DTC, live params and release actuators in finally', async () => {
    const elmVisteon = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '1003') return '7EC 02 50 03';
        if (norm === '220002') return `7EC 07 62 00 02 ${asciiToHex('VIST')}`;
        if (norm === '1902FF') return '7EC 07 59 02 FF 91 04 13 09'; // B1104-13
        if (norm === '14FFFFFF') return '7EC 01 54';
        if (norm === '220001') {
          // 62 00 01 + 14 data bytes (total 17 bytes):
          // p[8]=0x03 (Mix), p[9]=0x01 (REC), p[10]=0x01 (Auto), p[15]=0x03 (Скорость 2)
          return (
            '7EC 10 11 62 00 01 70 70 70\r' +
            '7EC 21 50 10 03 01 01 10 40\r' +
            '7EC 22 50 50 03 01 00 00 00'
          );
        }
        if (norm.startsWith('2F00')) return `7EC 04 6F 00 ${norm.slice(4, 6)} ${norm.slice(6, 8)}`;
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elmVisteon.requestAndConnect();

    const luxRes = await VazBodyScanner.readBodyModuleDtc(elmVisteon, 'ccs_visteon_lux_can');
    expect(luxRes.online).toBe(true);
    expect(luxRes.ident).toBe('VIST');
    expect(luxRes.dtcs[0].code).toBe('B1104-13');
    expect(luxRes.dtcs[0].desc).toContain('испарителя');
    expect(await VazBodyScanner.clearBodyModuleDtc(elmVisteon, 'ccs_visteon_lux_can')).toBe(true);

    // SuperLux live parameters
    const slLive = await VazBodyScanner.readBodyModuleParams(
      elmVisteon,
      'ccs_visteon_superlux_can'
    );
    expect(slLive.params.find((p) => p.id === 'ccs_air_dist')?.value).toContain('Ноги и стекло');
    expect(slLive.params.find((p) => p.id === 'ccs_recirc')?.value).toContain('рециркуляция');
    expect(slLive.params.find((p) => p.id === 'ccs_blower_req')?.value).toBe('Авто');
    expect(slLive.params.find((p) => p.id === 'ccs_blower_act')?.value).toBe('Скорость 2');

    // Visteon SuperLux blower actuator: enter -> on -> off -> release
    const slAct = await VazBodyScanner.runBodyModuleActuator(
      elmVisteon,
      'ccs_visteon_superlux_can',
      'visteon_sl_blower_1',
      { speed: 0, holdMs: 0, delayFn: async () => {} }
    );
    expect(slAct.ok).toBe(true);
    expect(slAct.sentCommands).toEqual(['2F000502', '2F00050302', '2F00050300', '2F000500']);

    // Visteon Lux flap actuator releases control even if hold timer throws
    elmVisteon.sent.length = 0;
    await expect(
      VazBodyScanner.runBodyModuleActuator(
        elmVisteon,
        'ccs_visteon_lux_can',
        'visteon_lux_mix_warm',
        {
          speed: 0,
          holdMs: 100,
          delayFn: async () => {
            throw new Error('aborted');
          }
        }
      )
    ).rejects.toThrow('aborted');
    expect(elmVisteon.sent.map((s) => s.normalized)).toContain('2F000100');
    expect(elmVisteon.sent.slice(-3).map((s) => s.normalized)).toEqual([
      'ATCRA',
      'ATFCSM0',
      'ATPC'
    ]);

    // Climate Vesta CAN (744/764, 10 C0, 21 80, 3E 01)
    const elmVesta = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '764 02 50 C0';
        if (norm === '2180') return `764 07 61 80 ${asciiToHex('CCSVE')}`;
        if (norm === '1902FF') return '764 07 59 02 FF 91 60 11 08'; // B1160-11
        if (norm === '14FFFFFF') return '764 01 54';
        if (norm === '2104') return '764 03 61 04 09'; // 900 / 1000 Вт
        if (norm === '2106') return '764 03 61 06 02'; // Левое
        if (norm === '2107') return '764 03 61 07 01'; // Внешнее упр. + муфта
        if (norm === '217D') return '764 03 61 7D 02'; // Панель + дисплей
        if (norm.startsWith('30')) return `764 03 70 ${norm.slice(2, 4)} ${norm.slice(4, 6)}`;
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elmVesta.requestAndConnect();

    const ccsVestaRes = await VazBodyScanner.readBodyModuleDtc(elmVesta, 'ccs_vesta_can');
    expect(ccsVestaRes.online).toBe(true);
    expect(ccsVestaRes.ident).toBe('CCSVE');
    expect(ccsVestaRes.dtcs[0].code).toBe('B1160-11');
    expect(ccsVestaRes.dtcs[0].desc).toContain('рециркулятора');

    const ccsVestaLive = await VazBodyScanner.readBodyModuleParams(elmVesta, 'ccs_vesta_can');
    expect(ccsVestaLive.params.find((p) => p.id === 'ccs_vesta_ptc')?.value).toBe('900 / 1000 Вт');
    expect(ccsVestaLive.params.find((p) => p.id === 'ccs_vesta_drive_side')?.value).toBe('Левое');
    expect(ccsVestaLive.params.find((p) => p.id === 'ccs_vesta_panel_type')?.value).toBe(
      'Панель + дисплей'
    );

    const ccsVestaAct = await VazBodyScanner.runBodyModuleActuator(
      elmVesta,
      'ccs_vesta_can',
      'ccs_vesta_dist',
      { speed: 0, holdMs: 0, delayFn: async () => {} }
    );
    expect(ccsVestaAct.ok).toBe(true);
    expect(ccsVestaAct.sentCommands).toEqual(['300101', '30010001', '30010002', '300111']);
  });

  test('BCM CAN Granta / Priora 2 (7E7/7EF) uses VAZ_BCM_CAN_DTC_DICT, parses 220001 telemetry, and guarantees actuator auto-off + 2F000000 release in finally', async () => {
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '1003') return '7EF 02 50 03';
        if (norm === '220091') {
          return `7EF 10 0D 62 00 91 ${asciiToHex('2190')}\r7EF 21 ${asciiToHex('384008')} 00`;
        }
        // B1001-11 (0x90 0x01 0x11 0x09) + B1017-00 (0x90 0x17 0x00 0x08) + U1044-00 (0xD0 0x44 0x00 0x08)
        if (norm === '1902FF') {
          return (
            '7EF 10 0F 59 02 FF 90 01 11\r' +
            '7EF 21 09 90 17 00 08 D0 44\r' +
            '7EF 22 00 08 00 00 00 00 00'
          );
        }
        if (norm === '14FFFFFF') return '7EF 01 54';
        if (norm === '220001') {
          // 62 00 01 + d[0..15]:
          // d[3]=0x01 (ign ON), d[5]=0xF0 (locked 0x80 + all 3 switches closed 0x70),
          // d[9]=0x01 (outputs active), d[11..12]=0x0258 (600 * 0.0234 = 14.04 -> 14.0 В)
          return (
            '7EF 10 13 62 00 01 00 00 00\r' +
            '7EF 21 01 00 F0 00 00 00 01\r' +
            '7EF 22 00 02 58 00 00 00 00'
          );
        }
        if (norm.startsWith('2F00')) return `7EF 04 6F 00 ${norm.slice(4, 6)} ${norm.slice(6, 8)}`;
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const dtcRes = await VazBodyScanner.readBodyModuleDtc(elm, 'bcm_granta_can');
    expect(dtcRes.online).toBe(true);
    expect(dtcRes.ident).toBe('2190384008');
    expect(dtcRes.dtcs).toHaveLength(3);
    // ЦБКЭ CAN specific descriptions (must NOT fall back to generic K-Line "пониженное напряжение")
    expect(dtcRes.dtcs[0].code).toBe('B1001-11');
    expect(dtcRes.dtcs[0].desc).toContain('замком водителя');
    expect(dtcRes.dtcs[1].code).toBe('B1017');
    expect(dtcRes.dtcs[1].desc).toContain('Внутренняя неисправность');
    expect(dtcRes.dtcs[2].code).toBe('U1044');
    expect(dtcRes.dtcs[2].desc).toContain('МДВ');

    expect(await VazBodyScanner.clearBodyModuleDtc(elm, 'bcm_granta_can')).toBe(true);

    const live = await VazBodyScanner.readBodyModuleParams(elm, 'bcm_granta_can');
    expect(live.params.find((p) => p.id === 'bcm_volt')?.numericValue).toBe(14);
    expect(live.params.find((p) => p.id === 'bcm_ign')?.value).toBe('Вкл');
    expect(live.params.find((p) => p.id === 'bcm_door_lock')?.value).toBe('Заблокированы');
    expect(live.params.find((p) => p.id === 'bcm_switches')?.value).toBe('Все закрыты');
    expect(live.params.find((p) => p.id === 'bcm_power')?.value).toBe('Активно');

    // Normal actuator run with timer hold -> offCmd -> 2F000000 release
    let waitedMs = 0;
    const actRes = await VazBodyScanner.runBodyModuleActuator(
      elm,
      'bcm_granta_can',
      'bcm_can_turn_left',
      {
        speed: 0,
        delayFn: async (ms) => {
          waitedMs = ms;
        }
      }
    );
    expect(actRes.ok).toBe(true);
    expect(waitedMs).toBe(2000);
    expect(actRes.sentCommands).toEqual(['2F00130601', '2F00130600', '2F000000']);

    // Fault during hold timer MUST still send offCmd + releaseCmd 2F000000 + CAN cleanup in finally
    elm.sent.length = 0;
    await expect(
      VazBodyScanner.runBodyModuleActuator(elm, 'bcm_granta_can', 'bcm_can_rear_heat', {
        speed: 0,
        holdMs: 500,
        delayFn: async () => {
          throw new Error('timer interrupted');
        }
      })
    ).rejects.toThrow('timer interrupted');
    const afterAbort = elm.sent.map((s) => s.normalized);
    expect(afterAbort).toContain('2F00120601');
    expect(afterAbort).toContain('2F00120600');
    expect(afterAbort).toContain('2F000000');
    expect(afterAbort.slice(-3)).toEqual(['ATCRA', 'ATFCSM0', 'ATPC']);

    // Speed > 0 guard
    await expect(
      VazBodyScanner.runBodyModuleActuator(elm, 'bcm_granta_can', 'bcm_can_trunk', {
        speed: 10,
        holdMs: 0,
        delayFn: async () => {}
      })
    ).rejects.toThrow(/0 км\/ч/);
  });

  test('scanAllBodyModules discovers new CAN groups (ЭУР, Климат / САУО, Электропакет / ЦБКЭ) on CAN bus', async () => {
    let curHeader = '';
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm.startsWith('ATSH')) {
          curHeader = norm.slice(4);
          return 'OK';
        }
        if (norm === '10C0' && curHeader === '742') return '762 02 50 C0';
        if (norm === '2180' && curHeader === '742') return `762 07 61 80 ${asciiToHex('EPSV')}`;
        if (norm === '1902FF' && curHeader === '742') return '762 03 59 02 FF';

        if (norm === '1003' && curHeader === '7E4') return '7EC 02 50 03';
        if (norm === '220002' && curHeader === '7E4')
          return `7EC 07 62 00 02 ${asciiToHex('CLIM')}`;
        if (norm === '1902FF' && curHeader === '7E4') return '7EC 03 59 02 FF';

        if (norm === '10C0' && curHeader === '744') return '764 02 50 C0';
        if (norm === '2280' && curHeader === '744') return `764 07 62 80 ${asciiToHex('VEST')}`;
        if (norm === '1902FF' && curHeader === '744') return '764 03 59 02 FF';

        if (norm === '1003' && curHeader === '7E7') return '7EF 02 50 03';
        if (norm === '220091' && curHeader === '7E7')
          return `7EF 07 62 00 91 ${asciiToHex('CBKE')}`;
        if (norm === '1902FF' && curHeader === '7E7') return '7EF 03 59 02 FF';

        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const foundAllCan = await VazBodyScanner.scanAllBodyModules(elm, { bus: 'CAN' });
    expect(foundAllCan.map((r) => r.module.id)).toEqual([
      'eps_vesta_can',
      'ccs_visteon_lux_can',
      'ccs_vesta_can',
      'bcm_granta_can'
    ]);

    const foundClimateCan = await VazBodyScanner.scanAllBodyModules(elm, {
      bus: 'CAN',
      group: 'Климат / САУО'
    });
    expect(foundClimateCan.map((r) => r.module.id)).toEqual([
      'ccs_visteon_lux_can',
      'ccs_vesta_can'
    ]);
  });

  test('Registry registers all 6 additional Vesta / Vesta NG / XRay CAN modules with exact TX/RX pairs, groups, UDS idents and fast-scan timeouts', () => {
    expect(VAZ_BODY_GROUPS).toContain('Приборная панель');
    expect(VAZ_BODY_GROUPS).toContain('Шлюз / Питание');
    expect(VAZ_BODY_GROUPS).toContain('Мультимедиа / Ассистенты');

    const expectedSpecs = [
      {
        id: 'cluster_vesta_can',
        group: 'Приборная панель',
        txId: '743',
        rxId: '763'
      },
      {
        id: 'gateway_vesta_can',
        group: 'Шлюз / Питание',
        txId: '710',
        rxId: '730'
      },
      {
        id: 'ipdm_vesta_can',
        group: 'Шлюз / Питание',
        txId: '74D',
        rxId: '76D'
      },
      {
        id: 'era_glonass_can',
        group: 'Мультимедиа / Ассистенты',
        txId: '7CA',
        rxId: '7DA'
      },
      {
        id: 'multimedia_vesta_can',
        group: 'Мультимедиа / Ассистенты',
        txId: '712',
        rxId: '732'
      },
      {
        id: 'parktronic_vesta_can',
        group: 'Мультимедиа / Ассистенты',
        txId: '74E',
        rxId: '76E'
      }
    ] as const;

    for (const spec of expectedSpecs) {
      const mod = VazBodyScanner.getModuleById(spec.id);
      expect(mod).toMatchObject({
        id: spec.id,
        group: spec.group,
        bus: 'CAN',
        txId: spec.txId,
        rxId: spec.rxId,
        radr: spec.txId,
        tadr: spec.rxId,
        sds: '1003',
        sdsFallbacks: ['10C0'],
        dtcProtocol: 'uds19',
        identCmd: '22F187',
        identCmds: ['22F187', '22F190', '22F194', '22F195'],
        collectAllIdents: true,
        fastScanAtSt: '14',
        scanRepresentative: true,
        parserKind: 'uds_ident_can'
      });
      expect(mod?.dtcCmds.slice(0, 2)).toEqual(['1902AF', '1902FF']);
      expect(mod?.clearCmds[0]).toBe('14FFFFFF');
      expect(mod?.actuators).toHaveLength(0);
    }
  });

  test('All 6 new Vesta / Vesta NG / XRay CAN modules configure Flow Control, collect UDS idents with graceful skip, parse UDS DTC+FTB, and clear via 14FFFFFF', async () => {
    const cases = [
      {
        id: 'cluster_vesta_can',
        txId: '743',
        rxId: '763',
        sessionMode: '1003' as const,
        partNo: '84500325',
        vin: 'XTAGFL110KY123456',
        swNum: 'IPC04',
        swVer: 'V2',
        dtcCmd: '1902AF' as const,
        // B1004 (0x90 0x04) FTB 0x13 (Обрыв цепи) + status 0x09
        dtcBytes: '90 04 13 09',
        expectedCode: 'B1004-13',
        expectedDescPart: 'уровня топлива'
      },
      {
        id: 'gateway_vesta_can',
        txId: '710',
        rxId: '730',
        sessionMode: '10C0' as const,
        partNo: '84500401',
        vin: '',
        swNum: 'CGW02',
        swVer: '11',
        dtcCmd: '1902AF' as const,
        // U0155 (0xC1 0x55) FTB 0x87 (Отсутствует сообщение) + status 0x09
        dtcBytes: 'C1 55 87 09',
        expectedCode: 'U0155-87',
        expectedDescPart: 'приборной панелью'
      },
      {
        id: 'ipdm_vesta_can',
        txId: '74D',
        rxId: '76D',
        sessionMode: '10C0' as const,
        partNo: '284B7888',
        vin: '',
        swNum: 'IPDM1',
        swVer: '',
        dtcCmd: '1902FF' as const,
        // B2040 (0xA0 0x40) FTB 0x11 (КЗ на массу) + status 0x08
        dtcBytes: 'A0 40 11 08',
        expectedCode: 'B2040-11',
        expectedDescPart: 'генератором'
      },
      {
        id: 'era_glonass_can',
        txId: '7CA',
        rxId: '7DA',
        sessionMode: '1003' as const,
        partNo: '84500399',
        vin: 'XTAGFL110KY123456',
        swNum: 'ERA31',
        swVer: '3.4',
        dtcCmd: '1902AF' as const,
        // B1401 (0x94 0x01) FTB 0x13 (Обрыв цепи) + status 0x09
        dtcBytes: '94 01 13 09',
        expectedCode: 'B1401-13',
        expectedDescPart: 'ГЛОНАСС / GPS'
      },
      {
        id: 'multimedia_vesta_can',
        txId: '712',
        rxId: '732',
        sessionMode: '1003' as const,
        partNo: '84500377',
        vin: '',
        swNum: 'MMC10',
        swVer: '2.0',
        dtcCmd: '1902FF' as const,
        // B1204 (0x92 0x04) FTB 0x13 (Обрыв цепи) + status 0x09
        dtcBytes: '92 04 13 09',
        expectedCode: 'B1204-13',
        expectedDescPart: 'радиоантенны'
      },
      {
        id: 'parktronic_vesta_can',
        txId: '74E',
        rxId: '76E',
        sessionMode: '10C0' as const,
        partNo: '84500366',
        vin: '',
        swNum: 'PAM05',
        swVer: '1.2',
        dtcCmd: '1902AF' as const,
        // B1280 (0x92 0x80) FTB 0x11 (КЗ на массу) + status 0x09
        dtcBytes: '92 80 11 09',
        expectedCode: 'B1280-11',
        expectedDescPart: 'Задний левый наружный датчик'
      }
    ];

    for (const c of cases) {
      const elm = createMockElm({
        profile: 'obd2',
        state: new ElmBusTracker(),
        handler: (_cmd, norm) => {
          if (norm === '1003') {
            return c.sessionMode === '1003' ? `${c.rxId} 02 50 03` : `${c.rxId} 03 7F 10 12`;
          }
          if (norm === '10C0') {
            return `${c.rxId} 02 50 C0`;
          }
          if (norm === '22F187') {
            const hex = asciiToHex(c.partNo);
            // Multi-frame ISO-TP: 3 header bytes (62 F1 87) + 8 ASCII bytes = 11 (0x0B)
            return `${c.rxId} 10 0B 62 F1 87 ${hex.slice(0, 6)}\r${c.rxId} 21 ${hex.slice(6)} 00 00`;
          }
          if (norm === '22F190') {
            if (!c.vin) return `${c.rxId} 03 7F 22 31`;
            const hex = asciiToHex(c.vin); // 17 bytes -> total 20 (0x14)
            return (
              `${c.rxId} 10 14 62 F1 90 ${hex.slice(0, 6)}\r` +
              `${c.rxId} 21 ${hex.slice(6, 20)}\r` +
              `${c.rxId} 22 ${hex.slice(20, 34)}`
            );
          }
          if (norm === '22F194') {
            const hex = asciiToHex(c.swNum); // 5 bytes -> total 8 (0x08)
            return `${c.rxId} 10 08 62 F1 94 ${hex.slice(0, 6)}\r${c.rxId} 21 ${hex.slice(6)} 00 00 00 00 00`;
          }
          if (norm === '22F195') {
            if (!c.swVer) return `${c.rxId} 07 62 F1 95 FF FF FF FF`; // unprogrammed FF must be skipped
            const hex = asciiToHex(c.swVer);
            const len = (3 + c.swVer.length).toString(16).toUpperCase().padStart(2, '0');
            return `${c.rxId} ${len} 62 F1 95 ${hex}`;
          }
          if (norm === '22F18A') {
            return `${c.rxId} 06 62 F1 8A ${asciiToHex('VAZ')}`;
          }
          if (norm === '1902AF') {
            if (c.dtcCmd === '1902AF') return `${c.rxId} 07 59 02 AF ${c.dtcBytes}`;
            return `${c.rxId} 03 7F 19 12`;
          }
          if (norm === '1902FF') {
            return `${c.rxId} 07 59 02 FF ${c.dtcBytes}`;
          }
          if (norm === '14FFFFFF') return `${c.rxId} 01 54`;
          if (norm.startsWith('AT')) return 'OK';
          return 'NO DATA';
        }
      });
      await elm.requestAndConnect();

      const res = await VazBodyScanner.readBodyModuleDtc(elm, c.id);
      expect(res.online).toBe(true);
      expect(res.identDetails?.['22F187']).toBe(c.partNo);
      expect(res.identDetails?.['22F194']).toBe(c.swNum);
      if (c.vin) {
        expect(res.identDetails?.['22F190']).toBe(c.vin);
        expect(res.ident).toContain(c.vin);
      } else {
        expect(res.identDetails?.['22F190']).toBeUndefined();
      }
      if (c.swVer) {
        expect(res.identDetails?.['22F195']).toBe(c.swVer);
      } else {
        expect(res.identDetails?.['22F195']).toBeUndefined();
      }
      expect(res.dtcs).toHaveLength(1);
      expect(res.dtcs[0].code).toBe(c.expectedCode);
      expect(res.dtcs[0].ftbSymptom).toBeDefined();
      expect(res.dtcs[0].desc).toContain(c.expectedDescPart);
      expect(res.dtcs[0].desc).toContain(res.dtcs[0].ftbSymptom as string);

      const sent = elm.sent.map((s) => s.normalized);
      expect(sent).toContain(`ATSH${c.txId}`);
      expect(sent).toContain(`ATCRA${c.rxId}`);
      expect(sent).toContain(`ATFCSH${c.txId}`);
      expect(sent).toContain('ATFCSD300001');
      expect(sent).toContain('ATFCSM1');
      expect(sent.slice(-3)).toEqual(['ATCRA', 'ATFCSM0', 'ATPC']);

      // Clear DTC via 14 FF FF FF
      expect(await VazBodyScanner.clearBodyModuleDtc(elm, c.id)).toBe(true);
      expect(elm.sent.some((s) => s.normalized === '14FFFFFF')).toBe(true);

      // Safe standard UDS live passport params (skips unsupported/FF DIDs gracefully)
      const live = await VazBodyScanner.readBodyModuleParams(elm, c.id);
      expect(live.params.find((p) => p.id === 'uds_part_number')?.value).toBe(c.partNo);
      expect(live.params.find((p) => p.id === 'uds_sw_number')?.value).toBe(c.swNum);
      expect(live.params.find((p) => p.id === 'uds_supplier')?.value).toBe('VAZ');
      if (!c.vin) {
        expect(live.params.find((p) => p.id === 'uds_vin')).toBeUndefined();
      }
      if (!c.swVer) {
        expect(live.params.find((p) => p.id === 'uds_sw_version')).toBeUndefined();
      }
    }
  });

  test('Fast CAN scan discovers all 6 new Vesta/NG/XRay modules, uses short AT ST 14 timeout, skips absent modules on first NO DATA, and restores AT ST 40 when online', async () => {
    let curHeader = '';
    const sdsSentByHeader: Record<string, string[]> = {};
    const atStByHeader: Record<string, string[]> = {};
    let lastAtSt = '';

    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm.startsWith('ATST')) {
          lastAtSt = norm;
          if (curHeader) {
            atStByHeader[curHeader] = atStByHeader[curHeader] || [];
            atStByHeader[curHeader].push(norm);
          }
          return 'OK';
        }
        if (norm.startsWith('ATSH')) {
          curHeader = norm.slice(4);
          atStByHeader[curHeader] = atStByHeader[curHeader] || [];
          atStByHeader[curHeader].push(lastAtSt);
          return 'OK';
        }
        if (norm === '1003' || norm === '10C0') {
          sdsSentByHeader[curHeader] = sdsSentByHeader[curHeader] || [];
          sdsSentByHeader[curHeader].push(norm);
        }

        // Online: cluster (743, 1003), gateway (710, 10C0 fallback), era_glonass (7CA, 1003)
        // Offline: ipdm (74D), multimedia (712), parktronic (74E) -> NO DATA
        if (curHeader === '743') {
          if (norm === '1003') return '763 02 50 03';
          if (norm === '22F187') return `763 07 62 F1 87 ${asciiToHex('CLST')}`;
          if (norm === '1902AF') return '763 03 59 02 AF';
        }
        if (curHeader === '710') {
          if (norm === '1003') return '730 03 7F 10 12';
          if (norm === '10C0') return '730 02 50 C0';
          if (norm === '22F194') return `730 07 62 F1 94 ${asciiToHex('GW01')}`;
          if (norm === '1902AF') return '730 03 59 02 AF';
        }
        if (curHeader === '7CA') {
          if (norm === '1003') return '7DA 02 50 03';
          if (norm === '2180') return `7DA 07 61 80 ${asciiToHex('GLON')}`;
          if (norm === '1902AF') return '7DA 03 59 02 AF';
        }
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const found = await VazBodyScanner.scanAllBodyModules(elm, { bus: 'CAN' });
    expect(found.map((r) => r.module.id)).toEqual([
      'cluster_vesta_can',
      'gateway_vesta_can',
      'era_glonass_can'
    ]);
    // 21 80 fallback worked when all 22 F1xx returned NO DATA on era_glonass_can
    expect(found[2].ident).toBe('GLON');

    // Absent modules with fastScanAtSt='14' must NOT retry 10C0 after initial NO DATA on 1003
    expect(sdsSentByHeader['74D']).toEqual(['1003']);
    expect(sdsSentByHeader['712']).toEqual(['1003']);
    expect(sdsSentByHeader['74E']).toEqual(['1003']);
    expect(atStByHeader['74D']).toContain('ATST14');
    expect(atStByHeader['712']).toContain('ATST14');
    expect(atStByHeader['74E']).toContain('ATST14');

    // Online module that replied with 7F 10 12 MUST proceed to 10C0 and restore AT ST 40
    expect(sdsSentByHeader['710']).toEqual(['1003', '10C0']);
    expect(atStByHeader['710']).toContain('ATST14');
    expect(atStByHeader['710']).toContain('ATST40');

    // Group filter works for each new group and automatically switches bus when needed
    selectBodyBusAction('KLINE');
    selectBodyGroupAction('Шлюз / Питание');
    expect(bodySelectedGroup.value).toBe('Шлюз / Питание');
    expect(bodySelectedBus.value).toBe('ALL');

    const gwOnly = await VazBodyScanner.scanAllBodyModules(elm, {
      bus: 'CAN',
      group: 'Шлюз / Питание'
    });
    expect(gwOnly.map((r) => r.module.id)).toEqual(['gateway_vesta_can']);
  });

  test('Auto-resolves shared CAN body subtypes by OpenDiag Main.a2(): Jatco vs AMT on 7E1, EPS XRay vs Vesta on 742, Visteon SuperLux on 7E4', async () => {
    let curHeader = '';
    const dtcCmdsByHeader: Record<string, string[]> = {};
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm.startsWith('ATSH')) {
          curHeader = norm.slice(4);
          return 'OK';
        }
        if (norm === '17FF00' || norm === '1902FF' || norm === '1902AF') {
          dtcCmdsByHeader[curHeader] = dtcCmdsByHeader[curHeader] || [];
          dtcCmdsByHeader[curHeader].push(norm);
        }
        // 7E1: АКПП Jatco AY-K3 — не отвечает на 2180/2181/2184, отвечает на 2183 строкой 3NX1A
        if (curHeader === '7E1') {
          if (norm === '10C0') return '7E9 02 50 C0';
          if (norm === '2180' || norm === '2181' || norm === '2184') return '7E9 03 7F 21 11';
          if (norm === '2183') return `7E9 07 61 83 ${asciiToHex('3NX1A')}`;
          if (norm === '1902FF') return '7E9 03 59 02 FF';
        }
        // 742: ЭУР XRay — отвечает на 2180 строкой 7881R, DTC через 17FF00 (Renault)
        if (curHeader === '742') {
          if (norm === '10C0') return '762 02 50 C0';
          if (norm === '2180') return `762 07 61 80 ${asciiToHex('7881R')}`;
          if (norm === '17FF00') return '762 02 57 00';
        }
        // 7E4: Климат Visteon SuperLux
        if (curHeader === '7E4') {
          if (norm === '1003') return '7EC 02 50 03';
          if (norm === '220002') {
            return '7EC 10 0B 62 00 02 53 55 50\n7EC 21 45 52 4C 55 58 00 00';
          }
          if (norm === '1902FF') return '7EC 03 59 02 FF';
        }
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const found = await VazBodyScanner.scanAllBodyModules(elm, { bus: 'CAN' });
    expect(found.map((r) => r.module.id)).toEqual([
      'eps_xray_can',
      'at_jatco_can',
      'ccs_visteon_superlux_can'
    ]);
    expect(found[0].ident).toBe('7881R');
    expect(found[1].ident).toBe('3NX1A');
    // После переключения на eps_xray_can первым запросом DTC должен идти 17FF00, а не 1902FF
    expect(dtcCmdsByHeader['742']).toEqual(['17FF00']);
  });
});
