import { afterEach, describe, expect, test, vi } from 'vitest';
import { isBusyRepeatRequest21, sendWithBusyRetry } from '../src/core/protocols/kwp-frame.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { MikasKwpProtocol } from '../src/core/protocols/mikas-kwp.ts';
import { IsoTpParser, Obd2Protocol } from '../src/core/protocols/obd2.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import { VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds.ts';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline.ts';
import { SessionController } from '../src/core/session-controller.ts';
import {
  handlePollLoopError,
  type PollLoopMutableState
} from '../src/core/session-poll-recovery.ts';
import { runPollLoop } from '../src/core/session-polling.ts';
import type { SessionInternalContext } from '../src/core/session-types.ts';
import { VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import { RawCommandLogger } from '../src/storage/raw-logger.ts';
import { TripLogger } from '../src/storage/trip-logger.ts';
import { createMockElm } from '../src/transports/mock-elm.ts';
import {
  isOnlyPending78Response,
  RESPONSE_PENDING_STATUS_TEXT
} from '../src/transports/pending78.ts';
import { Elm327BLE } from '../src/transports/web-ble.ts';

function encodeChunk(text: string): DataView {
  const bytes = new TextEncoder().encode(text);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function makeFakeBleTransport() {
  const ble = new Elm327BLE();
  const writes: string[] = [];
  ble.isConnected = true;
  ble.txCharacteristic = {
    properties: { writeWithoutResponse: true, write: true },
    writeValueWithoutResponse: async (data: BufferSource) => {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      writes.push(new TextDecoder().decode(view));
    }
  };
  ble.rxCharacteristic = {
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const emitRx = (text: string) => {
    ble._onDataReceived({
      target: { value: encodeChunk(text) }
    } as unknown as Event);
  };
  return { ble, writes, emitRx };
}

async function makeTestSession(profileId: string) {
  const elm = createMockElm({ profile: 'auto' });
  const m73 = new ItelmaM73Protocol(elm);
  m73.delay = async () => {};
  const profileManager = new VehicleProfileManager();
  profileManager.setActiveProfileId(profileId);
  const statuses: Array<{ text: string; level?: string }> = [];
  const session = new SessionController({
    elm,
    m73,
    profileManager,
    logger: new TripLogger(),
    rawLogger: new RawCommandLogger(),
    wakeLockMgr: { request() {}, release() {}, reapplyIfNeeded() {} },
    bgKeeper: { start() {}, stop() {}, resumeIfNeeded() {} },
    delay: async () => {},
    callbacks: {
      onStatusBanner: (text, level) => {
        statuses.push({ text, level });
      }
    }
  });
  await session.ensureProtocolReady();
  return { elm, m73, session, statuses };
}

describe('1. Transport 7F xx 78 (Response Pending) handling', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('isOnlyPending78Response distinguishes standalone 7F xx 78 from concatenated payload', () => {
    expect(isOnlyPending78Response('7F 21 78')).toBe(true);
    expect(isOnlyPending78Response('7F2178')).toBe(true);
    expect(isOnlyPending78Response('7F 22 78\r\n7F 22 78')).toBe(true);
    expect(isOnlyPending78Response('7E8 03 7F 22 78 00 00 00 00')).toBe(true);
    expect(isOnlyPending78Response('83 F1 10 7F 21 78 9C')).toBe(true);

    // Склеенные ответы и иные NRC не считаются одиночным 7F xx 78
    expect(isOnlyPending78Response('7F 21 78\r\n61 01 12 34')).toBe(false);
    expect(isOnlyPending78Response('7F217861011234')).toBe(false);
    expect(isOnlyPending78Response('7E8 03 7F 22 78\r\n7E8 04 62 00 01 AA')).toBe(false);
    expect(isOnlyPending78Response('7F 21 21')).toBe(false);
    expect(isOnlyPending78Response('NO DATA')).toBe(false);
  });

  test('Web BLE extends timeout to 5000ms on standalone 7F xx 78 after > and notifies UI', async () => {
    vi.useFakeTimers();
    const { ble, emitRx } = makeFakeBleTransport();
    const statusEvents: Array<{ text: string; level?: string }> = [];
    ble.onStatus = (text, level) => statusEvents.push({ text, level });

    const promise = ble.send('2101', 1200);
    await Promise.resolve();

    // Через 100 мс приходит одиночный кадр 7F 21 78 с промптом '>'
    await vi.advanceTimersByTimeAsync(100);
    emitRx('7F 21 78\r>');

    expect(statusEvents).toEqual([{ text: RESPONSE_PENDING_STATUS_TEXT, level: 'info' }]);

    // Через 2500 мс (больше исходных 1200 мс, но в пределах 5000 мс) приходит финальный ответ
    await vi.advanceTimersByTimeAsync(2500);
    emitRx('61 01 AA BB\r>');

    const resp = await promise;
    expect(resp).toBe('61 01 AA BB');
  });

  test('Web BLE extends timeout on 7F xx 78 arriving before > and preserves concatenated format', async () => {
    vi.useFakeTimers();
    const { ble, emitRx } = makeFakeBleTransport();
    const statusEvents: string[] = [];
    ble.onStatus = (text) => statusEvents.push(text);

    const promise = ble.send('2101', 1000);
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(100);
    emitRx('7F 21 78\r');
    expect(statusEvents).toEqual([RESPONSE_PENDING_STATUS_TEXT]);

    await vi.advanceTimersByTimeAsync(2200);
    emitRx('61 01 CC DD\r>');

    const resp = await promise;
    expect(resp).toBe('7F 21 78\r61 01 CC DD');
  });

  test('Web BLE resolves concatenated 7F xx 78 + payload immediately without waiting', async () => {
    const { ble, emitRx } = makeFakeBleTransport();
    const statusEvents: string[] = [];
    ble.onStatus = (text) => statusEvents.push(text);

    const promise = ble.send('2101', 1200);
    await Promise.resolve();
    emitRx('7F 21 78\r61 01 EE FF\r>');

    const resp = await promise;
    expect(resp).toBe('7F 21 78\r61 01 EE FF');
    expect(statusEvents).toHaveLength(0);
  });

  test('Web BLE does not hang if disconnect happens during 5000ms pending78 wait', async () => {
    vi.useFakeTimers();
    const { ble, emitRx } = makeFakeBleTransport();

    const promise = ble.send('2101', 1200);
    await Promise.resolve();
    emitRx('7F 21 78\r>');

    await vi.advanceTimersByTimeAsync(500);
    void ble.disconnect();

    await expect(promise).rejects.toThrow(/разорвано|не подключен/i);
  });

  test('MockElm327Adapter supports both concatenated and standalone pending78 with onStatus', async () => {
    const elm = createMockElm({ profile: 'm73' });
    const statuses: string[] = [];
    elm.onStatus = (text) => statuses.push(text);

    // 1. Обратная совместимость: склеенный ответ
    elm.queuePending78('2101', { finalResponse: '61 01 11 22' });
    const concatResp = await elm.send('2101');
    expect(concatResp).toContain('7F 21 78');
    expect(concatResp).toContain('61 01 11 22');
    expect(statuses).toHaveLength(0);

    // 2. Одиночный 7F xx 78 с ожиданием и коллбеком UI
    elm.queuePending78('2101', {
      standalone: true,
      delayMs: 5,
      finalResponse: '61 01 33 44'
    });
    const standaloneResp = await elm.send('2101');
    expect(standaloneResp).toBe('61 01 33 44');
    expect(statuses).toEqual([RESPONSE_PENDING_STATUS_TEXT]);
  });
});

describe('2. Soft retry on NRC 0x21 (BusyRepeatRequest)', () => {
  test('isBusyRepeatRequest21 detects plain, KWP headered, and CAN SF busy responses', () => {
    expect(isBusyRepeatRequest21('7F 21 21', '21')).toBe(true);
    expect(isBusyRepeatRequest21('7F2221', '22')).toBe(true);
    expect(isBusyRepeatRequest21('83 F1 10 7F 21 21 45', '21')).toBe(true);
    expect(isBusyRepeatRequest21('7E8 03 7F 22 21 00 00 00 00', '22')).toBe(true);
    expect(isBusyRepeatRequest21('7F 21 78', '21')).toBe(false);
    expect(isBusyRepeatRequest21('7F 22 21', '21')).toBe(false);
    expect(isBusyRepeatRequest21('61 01 12 34', '21')).toBe(false);
  });

  test('sendWithBusyRetry retries up to 2 times with ~180ms pause and succeeds', async () => {
    const elm = createMockElm({ profile: 'm73' });
    elm.enqueueResponse('2101', '7F 21 21', '7F 21 21', '61 01 AA BB');
    const delays: number[] = [];

    const resp = await sendWithBusyRetry(elm, '2101', 1200, {
      delayFn: async (ms) => {
        delays.push(ms);
      }
    });

    expect(resp).toBe('61 01 AA BB');
    expect(delays).toEqual([180, 180]);
    expect(elm.sent.filter((s) => s.normalized === '2101')).toHaveLength(3);
  });

  test('ItelmaM73Protocol and VazCanUdsProtocol recover from single 7F xx 21 automatically', async () => {
    const elmM73 = createMockElm({ profile: 'm73' });
    const m73 = new ItelmaM73Protocol(elmM73);
    m73.delay = async () => {};
    elmM73.enqueueResponse('3E', '7F 3E 21', '7E');
    expect(await m73.checkEcuAlive()).toBe(true);
    expect(elmM73.sent.filter((s) => s.normalized === '3E')).toHaveLength(2);

    const elmCan = createMockElm({ profile: 'obd2' });
    const uds = new VazCanUdsProtocol(elmCan, { id: 'vaz_m86', name: 'Итэлма М86' });
    uds.delay = async () => {};
    uds.nativeUdsActive = true;
    elmCan.enqueueResponse('3E00', '7E8 03 7F 3E 21', '7E8 02 7E 00');
    expect(await uds.checkEcuAlive()).toBe(true);
    expect(elmCan.sent.filter((s) => s.normalized === '3E00')).toHaveLength(2);
  });
});

describe('3. ISO-TP truncated multi-frame protection for truncated CAN ISO-TP responses', () => {
  test('IsoTpParser adjusts CAN_RAW multi-frame length when tail is truncated and warns', () => {
    // FF заявляет длину 0x014 (20 байт), но приходит только FF (6 байт) + CF1 (7 байт) = 13 байт
    const truncatedCanRaw = ['7E8 10 14 62 00 01 11 22 33', '7E8 21 44 55 66 77 88 99 AA'].join(
      '\r\n'
    );

    const warnings: string[] = [];
    const parsed = IsoTpParser.parse(truncatedCanRaw, 'CAN_11BIT', '22', (msg) =>
      warnings.push(msg)
    );

    const payload = parsed.get('7E8');
    expect(payload).toBeDefined();
    expect(payload?.length).toBe(13);
    expect(payload?.[0]).toBe(0x62);
    expect(payload?.[12]).toBe(0xaa);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('ISO-TP truncated multi-frame');
    expect(warnings[0]).toContain('20');
    expect(warnings[0]).toContain('13');
  });

  test('IsoTpParser adjusts ELM_SEQ multi-frame length when tail is truncated and warns', () => {
    const truncatedElmSeq = ['014', '0: 49 02 01 57 56 57', '1: 5A 5A 5A'].join('\r\n');

    const warnings: string[] = [];
    const parsed = IsoTpParser.parse(truncatedElmSeq, 'CAN_11BIT', '09', (msg) =>
      warnings.push(msg)
    );

    const payload = parsed.get('DEFAULT');
    expect(payload).toBeDefined();
    expect(payload?.length).toBe(9);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('ISO-TP truncated multi-frame');
    expect(warnings[0]).toContain('20');
    expect(warnings[0]).toContain('9');
  });

  test('VazCanUdsProtocol logs ISO-TP truncated multi-frame warning via elm.log when receiving truncated UDS frame', async () => {
    const elm = createMockElm({ profile: 'obd2' });
    const uds = new VazCanUdsProtocol(elm, { id: 'vaz_m86', name: 'Итэлма М86' });
    uds.delay = async () => {};
    uds.nativeUdsActive = true;

    elm.enqueueResponse(
      '220001',
      ['7E8 10 30 62 00 01 11 22 33', '7E8 21 44 55 66 77 88 99 AA'].join('\r\n')
    );

    await uds.pollCycle();
    expect(
      elm.logs.some(
        (entry) => entry.type === 'warn' && entry.msg.includes('ISO-TP truncated multi-frame')
      )
    ).toBe(true);
  });
});

describe('4. Decoupling isObd2Mode() from native VAZ/Mikas K-Line and CAN UDS', () => {
  test('Pure OBD-II vs native VAZ/Mikas K-Line and CAN UDS classification, keep-alive and status text', async () => {
    // 1. Чистый OBD-II
    const obd = await makeTestSession('obd2_auto');
    expect(obd.session.getActiveProtocol()).toBeInstanceOf(Obd2Protocol);
    expect(obd.session.isObd2Mode()).toBe(true);
    expect(obd.session.isKlineProtocol()).toBe(false);
    expect(obd.session.usesM73Pipeline()).toBe(false);
    expect(obd.session.getKeepAliveLabel()).toBe('01 00');

    // 2. Микас K-Line
    const mikas = await makeTestSession('mikas_auto');
    expect(mikas.session.getActiveProtocol()).toBeInstanceOf(MikasKwpProtocol);
    expect(mikas.session.isObd2Mode()).toBe(false);
    expect(mikas.session.isKlineProtocol()).toBe(true);
    expect(mikas.session.usesM73Pipeline()).toBe(false);
    expect(mikas.session.getKeepAliveLabel()).toBe('3E01');
    expect(mikas.session.getConnectedStatusText()).toContain('Микас');

    // 3. Ранний ВАЗ K-Line (MP7.0 RADR=0x11 через делегат VazLegacyKlineProtocol)
    const legacy = await makeTestSession('vaz_mp70');
    const legacyHost = legacy.session.getActiveProtocol() as unknown as VazExtendedProtocol;
    const mp70Delegate = new VazLegacyKlineProtocol(legacy.elm, { ecuFamily: 'vaz_mp70' });
    legacyHost._legacyDelegate = mp70Delegate;
    expect(legacy.session.isObd2Mode()).toBe(false);
    expect(legacy.session.isKlineProtocol()).toBe(true);
    expect(legacy.session.getKeepAliveLabel()).toBe('3E');
    expect(legacyHost.getKlineReinitConfig()).toEqual({
      iiaCmd: 'AT IIA 11',
      initHeader: 'AT SH 81 11 F1'
    });
    expect(legacy.session.getConnectedStatusText()).toContain('MP7.0');

    // 4. ВАЗ CAN UDS (нативный UDS vs fallback на OBD-II)
    const vaz = await makeTestSession('vaz_auto');
    const vazProto = vaz.session.getActiveProtocol() as unknown as VazExtendedProtocol;
    expect(vazProto).toBeInstanceOf(VazExtendedProtocol);
    const canDelegate = new VazCanUdsProtocol(vaz.elm, {
      id: 'vaz_m86',
      name: 'Итэлма М86',
      ecuFamily: 'vaz_m86'
    });
    canDelegate.nativeUdsActive = true;
    vazProto._canDelegate = canDelegate;
    vazProto.detectedBus = 'CAN';
    expect(vaz.session.isObd2Mode()).toBe(false);
    expect(vaz.session.isKlineProtocol()).toBe(false);
    expect(vaz.session.getKeepAliveLabel()).toBe('3E00');
    expect(vaz.session.getConnectedStatusText()).toContain('М86');

    // При fallback на OBD-II CAN -> isObd2Mode становится true, keep-alive = 01 00
    canDelegate._obdFallback = new Obd2Protocol(vaz.elm);
    canDelegate.nativeUdsActive = false;
    expect(vaz.session.isObd2Mode()).toBe(true);
    expect(vaz.session.getKeepAliveLabel()).toBe('01 00');
  });

  test('K-Line Mikas uses fast tryFastKlineReinit on bus loss instead of full AT Z initEcu', async () => {
    let fastReinitCalls = 0;
    let fullInitCalls = 0;
    const elm = createMockElm({ profile: 'm73' });
    const mikas = new MikasKwpProtocol(elm);
    mikas.initEcu = async () => {
      fullInitCalls++;
      return true;
    };

    const ctx = {
      elm,
      m73: new ItelmaM73Protocol(elm),
      protocol: mikas,
      activeProfile: { id: 'gaz_uaz_mikas', name: 'Микас', shortBadge: 'Микас' },
      logger: { isRecording: false, records: [], resetCadence() {} },
      currentTab: 'tab-dtc',
      isPolling: true,
      shouldBeConnected: true,
      userExplicitDisconnect: false,
      _disconnecting: false,
      _resumeBgRecoveryPending: false,
      callbacks: {},
      getVisibilityState: () => 'visible',
      delay: async () => {},
      getActiveProtocol: () => mikas,
      isObd2Mode: () => false,
      isKlineProtocol: () => true,
      usesM73Pipeline: () => false,
      getKeepAliveLabel: () => '3E01',
      getConnectedStatusText: () => 'Подключено (Микас 10.3)',
      logSys: () => {},
      setConnectionStatus: () => {},
      setLinkHealth: () => {},
      saveRawLogSnapshot: async () => null,
      verifyBleChipAlive: async () => true,
      applyProtocolCapabilities: () => {},
      tryFastKlineReinit: async () => {
        fastReinitCalls++;
        return { fastOk: true, fiResp: 'BUS INIT: OK', data: null, bleDead: false };
      }
    } as unknown as SessionInternalContext;

    const state: PollLoopMutableState = {
      failures: 2,
      recoveryAttempts: 0,
      nextRecoveryAt: 0,
      lastTesterPresent: Date.now(),
      bgPaused: false,
      healthyBeforeBg: false,
      zombieReconnectNeeded: false
    };

    const outcome = await handlePollLoopError(
      ctx,
      new Error('Нет ответа ЭБУ на TesterPresent (3E01)'),
      state,
      () => {}
    );

    expect(outcome).toBe('continue');
    expect(fastReinitCalls).toBe(1);
    expect(fullInitCalls).toBe(0);
  });

  test('Service-tab keep-alive error reports real TesterPresent command (3E01), not OBD-II (01 00)', async () => {
    const { elm, session } = await makeTestSession('mikas_auto');
    const mikas = session.getActiveProtocol();
    mikas.checkEcuAlive = async () => false;

    const loggedErrors: string[] = [];
    session.currentTab = 'tab-dtc';
    session.isPolling = true;
    const origLogSys = session.logSys.bind(session);
    session.logSys = (type, msg, meta) => {
      if (type === 'warn' && msg.includes('POLL_FAIL')) {
        loggedErrors.push(msg);
        session.isPolling = false;
      }
      origLogSys(type, msg, meta);
    };

    // Подменяем Date.now, чтобы проверка keep-alive сработала сразу на первой итерации
    const realNow = Date.now;
    let tick = realNow();
    vi.spyOn(Date, 'now').mockImplementation(() => {
      tick += 2500;
      return tick;
    });

    try {
      await runPollLoop(session as unknown as SessionInternalContext);
    } finally {
      vi.restoreAllMocks();
      elm.isConnected = true;
    }

    expect(loggedErrors.length).toBeGreaterThan(0);
    expect(loggedErrors[0]).toContain('TesterPresent (3E01)');
    expect(loggedErrors[0]).not.toContain('OBD-II keep-alive');
  });
});
