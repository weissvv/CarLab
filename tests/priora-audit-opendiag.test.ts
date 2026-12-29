import { afterEach, describe, expect, test, vi } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker';
import { ItelmaM73Protocol, parseKwp1A80Payload } from '../src/core/protocols/m73';
import { parseCcsPriora } from '../src/core/protocols/vaz-body/parsers-climate';
import { VazBodyFrameParsers, VazBodyScanner } from '../src/core/protocols/vaz-body-modules';
import type { ElmTransportLike } from '../src/core/types';
import {
  bodyLiveData,
  bodyLivePollingActive,
  type DtcHost,
  resetDtcFeatureState,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction
} from '../src/features/dtc/index';
import { buildEcuInfoSections, buildVazBodySections } from '../src/features/passport/sections';
import { setActiveTab, setConnectionState } from '../src/state/session';

// Реальные кадры из лога поездки Приоры М73 (CarLab_RawLog_2026-12-29_16-25-12.txt)
const REAL_M73_6105 =
  '610554554E204532FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
const REAL_M73_5A80_PAYLOAD =
  '54554E204532FFFFFFFFFFFFFFFFFFFFFF32313132362D313431313032302D31323032363132303439393930383439FFFFFFFFFFFF323131323620312C364C2031365620FFFFFFFFFFFFFF30322D30382D323031304933373344423034FFFF';
const REAL_ABS81_5A80 =
  '7F1A78\r\n5A8031313138333533383031302020414253382E3102658005433632303637303130313030303001';
const REAL_SRS_6180 = '61802170382411009945001113410100010611007003040004FF';
const REAL_SRS_57 = '5702904252904042';
const REAL_EPS_6191 = '6191323137322D333435303030382D303220';
const REAL_EPS_6101 = '61010003300248000001FB00B7015E00000002000000002C1F00003B02CAA135DE';
const REAL_CLIMATE_5A80 = '5A800000000905049F0F32313730332D3831323130323020202020';
const REAL_BCM_5A80 =
  '5A8020202020202020202020202020202020202020323137305F2D333736333034302D303042323137304932322020202020202031342D30342D32303036';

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

describe('Block 1: M73 passport parsing (OpenDiag i9 / m8 / t8)', () => {
  test('parseKwp1A80Payload distinguishes 95-byte M73 frame from 38-byte Bosch ABS t8 frame and decodes MacCyrillic', () => {
    const m73 = parseKwp1A80Payload(REAL_M73_5A80_PAYLOAD);
    expect(m73.layout).toBe('m73');
    expect(m73.passport?.vehicleModel).toBe('TUN E2');
    expect(m73.passport?.hardwareId).toBe('21126-1411020-12');
    expect(m73.passport?.supplierCode).toBe('0261204999');
    expect(m73.passport?.softwareCode).toBe('0849');
    expect(m73.passport?.engineType).toBe('21126 1,6L 16V');
    expect(m73.passport?.programDate).toBe('02-08-2010');
    expect(m73.passport?.diagDataId).toBe('I373DB04');

    // Короткий кадр АБС Bosch 8.1 (38 Б / 76 hex) -> раскладка t8
    const absPayload = REAL_ABS81_5A80.split('5A80')[1];
    const abs = parseKwp1A80Payload(absPayload);
    expect(abs.layout).toBe('t8');
    expect(abs.passport?.hardwareId).toBe('11183538010');
    expect(abs.passport?.engineType).toBe('ABS8.1');
    expect(abs.passport?.supplierCode).toBe('0265800543');
    expect(abs.passport?.softwareCode).toBe('62067');
    expect(abs.passport?.softwareVersion).toBe('01010000');
    expect(abs.passport?.approvalNumber).toBe('01');

    // MacCyrillic: "ИТЭЛМА" = 88 92 9D 8B 8C 80, с отбрасыванием 00 и FF
    const cyr = parseKwp1A80Payload('0088929D8B8C80FFFF');
    expect(cyr.ascii).toBe('ИТЭЛМА');
  });

  test('M73 readEcuInfo parses real Priora 6105 (FF) + 5A80 (95B), separates VIN vs vehicleModel and identifies I373DB04 with high confidence', async () => {
    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm === '2105') return REAL_M73_6105;
      if (norm === '1A80') return `5A80${REAL_M73_5A80_PAYLOAD}`;
      if (norm.startsWith('1A') || norm.startsWith('21A')) return '7F1A12';
      return 'OK';
    });
    const proto = new ItelmaM73Protocol(elm);
    const info = await proto.readEcuInfo();

    expect(info.vin).toBe('—');
    expect(info.passport1A80?.vehicleModel).toBe('TUN E2');
    expect(info.hardwareId).toBe('21126-1411020-12');
    expect(info.calibrationId).toBe('I373DB04');
    expect(info.engineCode).toBe('21126 1,6L 16V');
    expect(info.programDate).toBe('02-08-2010');
    expect(info.ecuMeta?.confidence).toBe('high');
    expect(info.ecuMeta?.name).toMatch(/М73/i);
  });

  test('M73 readEcuInfo reads 1A90..1A9A and 21A0..21A3, never truncates firmware to 7 chars, and renders passport sections cleanly', async () => {
    // 2105 с обрезанным 7-символьным firmwareId 'I373DB0' и невалидным VIN 'TUN E2'
    const recBytes = new Uint8Array(82).fill(0xff);
    recBytes[0] = 0x61;
    recBytes[1] = 0x05;
    Buffer.from('TUN E2').copy(recBytes, 2);
    Buffer.from('I373DB0').copy(recBytes, 29);
    const recHex = Buffer.from(recBytes).toString('hex').toUpperCase();

    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm === '2105') return recHex;
      if (norm === '1A80') return '7F1A12';
      if (norm === '1A90') return `5A90${asciiHex('LADA PRIORA')}`;
      if (norm === '1A91') return `5A91${asciiHex('21126-1411020-12')}`;
      if (norm === '1A92') return `5A92${asciiHex('0261204999')}`;
      if (norm === '1A94') return `5A94${asciiHex('0849')}`;
      if (norm === '1A97') return `5A97${asciiHex('21126 1,6L 16V')}`;
      if (norm === '1A98') return `5A98${asciiHex('21126-1411020')}`;
      if (norm === '1A99') return `5A99${asciiHex('02-08-2010')}`;
      if (norm === '1A9A') return `5A9A${asciiHex('I373DB04')}`;
      if (norm === '21A0') return '61A0A1B2C3D4';
      if (norm === '21A1') return `61A1${asciiHex('XTA217030A0123456')}`;
      if (norm === '21A2') return `61A2${asciiHex('21126-9876543')}`;
      if (norm === '21A3') return `61A3${asciiHex('15-09-2010')}`;
      return 'OK';
    });

    const proto = new ItelmaM73Protocol(elm);
    const info = await proto.readEcuInfo();

    expect(info.calibrationId).toBe('I373DB04');
    expect(info.hardwareId).toBe('21126-1411020-12');
    expect(info.vin).toBe('XTA217030A0123456');
    expect(info.engineCode).toBe('21126 1,6L 16V');
    expect(info.programDate).toBe('02-08-2010');
    expect(info.passport1A80?.vehicleModel).toBe('LADA PRIORA');
    expect(info.passport1A80?.sparePartCode).toBe('21126-1411020');
    expect(info.passport1A80?.immoRecord).toBe('A1B2C3D4');
    expect(info.passport1A80?.bodySerial).toBe('XTA217030A0123456');
    expect(info.passport1A80?.engineSerial).toBe('21126-9876543');
    expect(info.passport1A80?.manufactureDate).toBe('15-09-2010');

    const sections = buildEcuInfoSections(info);
    const ident = sections.find((s) => /1A 80/i.test(s.title));
    expect(ident).toBeDefined();
    const identMap = new Map(ident?.rows);
    expect(identMap.get('Модель автомобиля')).toBe('LADA PRIORA');
    expect(identMap.get('Код для запасных частей')).toBe('21126-1411020');
    expect(identMap.get('Дата подготовки прошивки ПЗУ')).toBe('02-08-2010');
    expect(identMap.get('Запись иммобилайзера')).toBe('A1B2C3D4');
    expect(identMap.get('Серийный № двигателя')).toBe('21126-9876543');
    expect(identMap.get('Дата изготовления автомобиля')).toBe('15-09-2010');
    // Дубликаты bodySerial===vin и diagDataId===calibrationId не выводятся повторно
    expect(identMap.has('Серийный № кузова')).toBe(false);
    expect(identMap.has('Идентификатор диагн. данных')).toBe(false);
  });
});

describe('Block 2: VAZ body modules (real trip frames, OpenDiag alignment, K-Line switching)', () => {
  test('ABS 0x22 decodes 7F1A78 + 5A80 (t8), selects exact profile, and sends StopCommunication 82 before AT PC', async () => {
    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm === 'ATFI') return 'BUS INIT: OK';
      if (norm === '1083') return '5083';
      if (norm === '1A80') return REAL_ABS81_5A80;
      if (norm === '1800FF00') return '5800';
      if (norm === '82') return 'C2';
      return 'OK';
    });

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'abs_b81_90', { fastScan: true });
    expect(res.online).toBe(true);
    expect(res.module.id).toBe('abs_b81_90');
    expect(res.ident).toBe('11183538010 • ABS8.1 • ПО 62067 • v01010000');
    expect(res.dtcs).toHaveLength(0);
    expect(res.dtcError).toBeUndefined();

    const idx82 = elm.sent.lastIndexOf('82');
    const idxPc = elm.sent.lastIndexOf('ATPC');
    expect(idx82).toBeGreaterThan(-1);
    expect(idxPc).toBeGreaterThan(idx82);
  });

  test('SRS ACU3 decodes BCD 6180, reads DTC via 17FF00 first, clears via 148000, and retries AT FI on BUS INIT: ERROR', async () => {
    let fiAttempts = 0;
    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm === 'ATFI') {
        fiAttempts += 1;
        return fiAttempts === 1 ? 'BUS INIT: ERROR' : 'BUS INIT: OK';
      }
      if (norm === '2180') return REAL_SRS_6180;
      if (norm === '17FF00') return REAL_SRS_57;
      if (norm === '148000') return '54';
      return 'OK';
    });

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'srs_acu3');
    expect(res.online).toBe(true);
    expect(fiAttempts).toBe(2);
    expect(res.ident).toBe('2170382411 • HW 111341 • SW 0106');
    expect(res.dtcs.map((d) => d.code)).toEqual(['B1042', 'B1040']);
    // 17FF00 идёт первым — 1800FF00 не отправляется зря
    expect(elm.sent.includes('17FF00')).toBe(true);
    expect(elm.sent.includes('1800FF00')).toBe(false);

    const cleared = await VazBodyScanner.clearBodyModuleDtc(elm, 'srs_acu3');
    expect(cleared).toBe(true);
    expect(elm.sent.includes('148000')).toBe(true);
  });

  test('EPS 0x30 auto-selects eps_avtel from 2172-3450008-02 and parses real 6101 frame as 0 km/h, 816 rpm, 14.4 V', async () => {
    let curAddr = '';
    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm.startsWith('ATIIA')) {
        curAddr = norm.slice(5);
        return 'OK';
      }
      if (norm === 'ATFI') return curAddr === '30' ? 'BUS INIT: OK' : 'BUS INIT: ERROR';
      if (norm === '2191') return REAL_EPS_6191;
      if (norm === '1800FF00') return '5800';
      return 'OK';
    });

    const found = await VazBodyScanner.scanAllBodyModules(elm, { group: 'ЭУР', bus: 'KLINE' });
    expect(found).toHaveLength(1);
    expect(found[0].module.id).toBe('eps_avtel');
    expect(found[0].ident).toBe('2172-3450008-02');

    const params = VazBodyFrameParsers.parseForModule(found[0].module, { '2101': REAL_EPS_6101 });
    const byId = new Map(params.map((p) => [p.id, p]));
    expect(byId.get('eps_speed')?.numericValue).toBe(0);
    expect(byId.get('eps_rpm')?.numericValue).toBe(816);
    expect(byId.get('eps_volt')?.numericValue).toBe(14.4);
  });

  test('Climate 0xB1 decodes 5A80 (x8), selects Priora profile, stays visible on 7F1822, and parseCcsPriora uses gi.java:127 formula', async () => {
    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm === 'ATFI') return 'BUS INIT: OK';
      if (norm === '1A80') return REAL_CLIMATE_5A80;
      if (norm === '1800FF00' || norm === '1802FF00') return '7F1822';
      return 'OK';
    });

    const found = await VazBodyScanner.scanAllBodyModules(elm, {
      group: 'Климат / САУО',
      bus: 'KLINE'
    });
    expect(found).toHaveLength(1);
    expect(found[0].online).toBe(true);
    expect(found[0].module.id).toBe('ccs_halla');
    expect(found[0].ident).toBe('21703-8121020 • ПО 04 • КС 9F0F');
    expect(found[0].dtcError).toMatch(/7F1822/);
    expect(found[0].dtcError).toMatch(/заглушите ДВС/i);

    const sections = buildVazBodySections(found);
    expect(new Map(sections[0].rows).get('Ошибки')).toBe(found[0].dtcError);

    // parseCcsPriora: OpenDiag gi.java:127 -> (((b[5] & 0x7f) << 7) | (b[4] & 0x7f)) - 50
    const ccsBytes = new Uint8Array(12);
    ccsBytes[0] = 0x61;
    ccsBytes[1] = 0x01;
    ccsBytes[4] = 72; // 72 - 50 = 22 °C
    ccsBytes[5] = 0;
    const ccsHex = Buffer.from(ccsBytes).toString('hex').toUpperCase();
    const cabin = parseCcsPriora(ccsHex).find((p) => p.id === 'cabin_temp');
    expect(cabin?.numericValue).toBe(22);
    expect(cabin?.value).toBe('22 °C');
  });

  test('BCM 0x41 decodes 5A80 (q9) + 1AE0, reads DTC via 138000 -> 53 (2 bytes/code), and clears via 148000', async () => {
    const elm = makeScriptedElm((_cmd, norm) => {
      if (norm === 'ATFI') return 'BUS INIT: OK';
      if (norm === '1A80') return REAL_BCM_5A80;
      if (norm === '1AE0') return `5AE0${asciiHex('MDV1')}`;
      if (norm === '138000') return '530290109020';
      if (norm === '148000') return '54';
      return 'OK';
    });

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'bcm_41', { fastScan: true });
    expect(res.online).toBe(true);
    expect(res.ident).toBe('2170_-3763040-00 • B2170I22 • 14-04-2006 • МДВ MDV1');
    expect(res.dtcs.map((d) => d.code)).toEqual(['B1010', 'B1020']);
    expect(res.dtcError).toBeUndefined();

    const cleared = await VazBodyScanner.clearBodyModuleDtc(elm, 'bcm_41');
    expect(cleared).toBe(true);
    expect(elm.sent.includes('148000')).toBe(true);
  });

  test('startBodyModuleLivePollAction holds a single body session across ticks and restores engine channel exactly once on stop', async () => {
    vi.useFakeTimers();
    setConnectionState('connected');
    setActiveTab('tab-dtc');

    let atFiCount = 0;
    let poll2101Count = 0;
    let engineRestoreCount = 0;
    let busy = false;
    const sent: string[] = [];

    const elm = {
      isConnected: true,
      log: () => {},
      send: async (cmd: string) => {
        const norm = cmd.replace(/\s+/g, '').toUpperCase();
        sent.push(norm);
        if (norm === 'ATFI') {
          atFiCount += 1;
          return 'BUS INIT: OK';
        }
        if (norm === '2101') {
          poll2101Count += 1;
          return REAL_EPS_6101;
        }
        return 'OK';
      }
    };

    const host = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        isNativeKline: () => true,
        detectedBus: 'K-Line',
        initEcu: async () => {
          engineRestoreCount += 1;
          return true;
        },
        readDtcCodes: async () => [],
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

    expect(startBodyModuleLivePollAction(host, 'eps_avtel', { intervalMs: 300 })).toBe(true);
    expect(bodyLivePollingActive.value).toBe(true);

    // 4 тика: 0ms, 300ms, 600ms, 900ms
    await vi.advanceTimersByTimeAsync(950);
    expect(poll2101Count).toBe(4);
    expect(atFiCount).toBe(1);
    expect(engineRestoreCount).toBe(0);
    expect(bodyLiveData.value?.params.find((p) => p.id === 'eps_rpm')?.numericValue).toBe(816);

    // Остановка: ровно 1 закрытие сессии (82 + AT PC) и ровно 1 восстановление канала ДВС
    stopBodyModuleLivePollAction();
    await vi.advanceTimersByTimeAsync(50);

    expect(bodyLivePollingActive.value).toBe(false);
    expect(engineRestoreCount).toBe(1);
    expect(busy).toBe(false);
    // StopCommunication 82 отправлен и при уходе с ДВС (до AT FI), и при закрытии ЭУР (после 2101)
    const firstFiIdx = sent.indexOf('ATFI');
    const last2101Idx = sent.lastIndexOf('2101');
    expect(sent.slice(0, firstFiIdx)).toContain('82');
    expect(sent.slice(last2101Idx)).toContain('82');
    expect(sent.slice(last2101Idx)).toContain('ATPC');
  });
});
