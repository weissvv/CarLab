import { beforeEach, describe, expect, test } from 'vitest';
import {
  ElmBusTracker,
  evaluateElmCloneCompatibility,
  parseElmVersionNumber
} from '../src/core/elm-bus-tracker.ts';
import {
  KLINE_IGNITION_HINT,
  KLINE_TRAFFIC_HINT,
  probeKlineBusActivity,
  tryNonstandardKwpFallback
} from '../src/core/protocols/kline-helpers.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import { VazBodyScanner } from '../src/core/protocols/vaz-body-modules.ts';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline.ts';
import {
  classifyPollErrorFromRaw,
  handlePollLoopError,
  type PollLoopMutableState
} from '../src/core/session-poll-recovery.ts';
import type { SessionInternalContext } from '../src/core/session-types.ts';
import {
  ADAPTER_SILENT_STATUS_TEXT,
  connectionLinkStatus,
  ECU_SILENT_STATUS_TEXT
} from '../src/features/connection/store.ts';
import { resetAllState } from '../src/state/index.ts';
import { setConnectionState, setLinkHealth, setStatusBanner } from '../src/state/session.ts';
import { createMockElm } from '../src/transports/mock-elm.ts';

function asciiToHex(str: string): string {
  return Array.from(str)
    .map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
    .join('');
}

describe('ELM327 clone handling & K-Line diagnostics', () => {
  beforeEach(() => {
    resetAllState();
  });

  test('ELM v1.3 (< 1.4): parses version from AT Z, skips AT FI and sends 81 directly', async () => {
    expect(parseElmVersionNumber('ELM327 v1.3a')).toBe(1.3);
    expect(parseElmVersionNumber('ELM327 v1.5')).toBe(1.5);
    expect(parseElmVersionNumber('ELM327 v2.1')).toBe(2.1);

    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.3a' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    const m73 = new ItelmaM73Protocol(elm);
    m73.delay = async () => {};

    const ok = await m73.initEcu();
    expect(ok).toBe(true);
    expect(elm.state.elmVersionNumber).toBe(1.3);
    expect(evaluateElmCloneCompatibility(elm.state).skipAtFi).toBe(true);
    expect(elm.sent.some((s) => s.normalized === 'ATFI')).toBe(false);
    expect(elm.sent.some((s) => s.normalized === '81')).toBe(true);
  });

  test('Fake ELM v2.1 clone: collects non-OK critical AT commands and emits clear user warning', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v2.1' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    elm.enqueueResponse('AT AL', '?');
    elm.enqueueResponse('AT SW 00', 'ERROR');

    const m73 = new ItelmaM73Protocol(elm);
    m73.delay = async () => {};
    await m73.initEcu();

    const compat = evaluateElmCloneCompatibility(elm.state);
    expect(compat.versionNumber).toBe(2.1);
    expect(compat.skipAtFi).toBe(false);
    expect(compat.isSuspectedFakeClone).toBe(true);
    expect(compat.failedCommands).toContain('ATAL');
    expect(compat.failedCommands).toContain('ATSW00');
    expect(compat.warningMessage).toContain('урезанный клон ELM327');
    expect(
      elm.logs.some(
        (entry) => entry.type === 'warn' && entry.meta?.event === 'ELM_FAKE_CLONE_WARNING'
      )
    ).toBe(true);
  });

  test('AT MA bus activity probe: detects onboard computer traffic and interrupts monitor with CR', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.5' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    // 3 неудачных BUS INIT: ERROR на AT FI + провал bad-KWP2000 (84) + трафик на AT MA
    elm.enqueueResponse('AT FI', 'BUS INIT: ERROR', 'BUS INIT: ERROR', 'BUS INIT: ERROR');
    elm.enqueueResponse('84', 'BUS INIT: ERROR');
    elm.enqueueResponse('AT MA', '81 10 F1 81 03');

    const m73 = new ItelmaM73Protocol(elm);
    m73.delay = async () => {};

    await expect(m73.initEcu()).rejects.toThrow(KLINE_TRAFFIC_HINT);

    const maIdx = elm.sent.findIndex((s) => s.normalized === 'ATMA');
    expect(maIdx).toBeGreaterThan(-1);
    expect(elm.sent[maIdx].timeoutMs).toBe(1000);
    // Сразу после AT MA отправляется прерывающий \r (нормализованный в '')
    expect(elm.sent[maIdx + 1]?.normalized).toBe('');
  });

  test('AT MA bus activity probe: reports ignition check hint when K-Line is silent (timeout)', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.5' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    elm.queueTimeout('AT MA', '', 1);

    const res = await probeKlineBusActivity(elm);
    expect(res.hasTraffic).toBe(false);
    expect(res.hint).toBe(KLINE_IGNITION_HINT);

    const maIdx = elm.sent.findIndex((s) => s.normalized === 'ATMA');
    expect(maIdx).toBeGreaterThan(-1);
    expect(elm.sent[maIdx + 1]?.normalized).toBe('');
  });

  test('Nonstandard KWP2000 fallback: AT H1 -> AT SH 81 10 83 -> 84 detects FF8383107F84 and reads ident', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.5' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    elm.enqueueResponse('84', 'BUS INIT: OK\rFF 83 83 10 7F 84 <DATA ERROR');
    elm.enqueueResponse('1A91', `80 F1 10 0B 5A 91 ${asciiToHex('I317DB04')} 00`);

    const res = await tryNonstandardKwpFallback(elm, '10');
    expect(res.ok).toBe(true);
    expect(res.nonstandardKwp).toBe(true);
    expect(res.firmware).toContain('I317DB04');
    expect(elm.sent.map((s) => s.normalized)).toContain('ATH1');
    expect(elm.sent.map((s) => s.normalized)).toContain('ATSH811083');
    expect(elm.sent.map((s) => s.normalized)).toContain('ATSH811092');
  });

  test('Bosch ABS 9.0 K-Line: falls back to AT BI + 81 on first BUS INIT: ERROR', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.5' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    elm.enqueueResponse('AT FI', 'BUS INIT: ERROR');
    elm.enqueueResponse('AT BI', 'OK');
    elm.enqueueResponse('81', 'C1 E9 8F');
    elm.enqueueResponse('1083', '50 83');
    elm.enqueueResponse('1A80', `5A 80 ${asciiToHex('ABS90VAZ')}`);
    elm.enqueueResponse('1800FF00', '58 00');

    const res = await VazBodyScanner.readBodyModuleDtc(elm, 'abs_b90');
    expect(res.online).toBe(true);
    expect(res.ident).toContain('ABS90VAZ');
    expect(elm.sent.some((s) => s.normalized === 'ATBI')).toBe(true);
    expect(elm.sent.some((s) => s.normalized === '81')).toBe(true);
  });

  test('stopSession sends final AT Z safely after 82 / AT PC', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.5' });
    elm.state = new ElmBusTracker();
    await elm.requestAndConnect();

    const m73 = new ItelmaM73Protocol(elm);
    m73.isInitialized = true;
    // Даже при таймауте AT Z закрытие не должно выбрасывать ошибку
    elm.queueTimeout('AT Z', '', 1);
    const closed = await m73.stopSession();
    expect(closed).toBe(true);
    const cmds = elm.sent.map((s) => s.normalized);
    expect(cmds.indexOf('82')).toBeGreaterThan(-1);
    expect(cmds.indexOf('ATZ')).toBeGreaterThan(cmds.indexOf('82'));

    // VazLegacyKlineProtocol: AT PC -> AT Z
    elm.sent.length = 0;
    const legacy = new VazLegacyKlineProtocol(elm, { id: 'vaz_j72', ecuFamily: 'vaz_j72' });
    legacy.isInitialized = true;
    await legacy.stopSession();
    const legCmds = elm.sent.map((s) => s.normalized);
    expect(legCmds.indexOf('ATPC')).toBeGreaterThan(-1);
    expect(legCmds.indexOf('ATZ')).toBeGreaterThan(legCmds.indexOf('ATPC'));

    // VazExtendedProtocol (без делегата): AT PC -> AT Z
    elm.sent.length = 0;
    const vaz = new VazExtendedProtocol(elm, { id: 'vaz_m74', ecuFamily: 'vaz_m74' });
    vaz.isInitialized = true;
    await vaz.stopSession();
    const vazCmds = elm.sent.map((s) => s.normalized);
    expect(vazCmds.indexOf('ATPC')).toBeGreaterThan(-1);
    expect(vazCmds.indexOf('ATZ')).toBeGreaterThan(vazCmds.indexOf('ATPC'));
  });

  test('Splits NO DATA (ecu_silent) vs transport timeout (adapter_silent) in recovery and connection UI store', async () => {
    const elm = createMockElm({ profile: 'm73', adapterId: 'ELM327 v1.5' });
    await elm.requestAndConnect();

    const banners: Array<{ text: string; level: string }> = [];
    const linkEvents: string[] = [];

    const fakeCtx = {
      elm,
      currentTab: 'tab-dashboard',
      isPolling: true,
      shouldBeConnected: true,
      userExplicitDisconnect: false,
      _disconnecting: false,
      _resumeBgRecoveryPending: false,
      _hiddenAt: 0,
      _nativeBgActive: false,
      _pollWasInNativeBg: false,
      activeProfile: { shortBadge: 'М73' },
      logger: { isRecording: false, records: [], resetCadence() {} },
      callbacks: { onPollHz() {} },
      logSys() {},
      isObd2Mode: () => false,
      getVisibilityState: () => 'visible',
      setLinkHealth(h: 'ok' | 'ecu_silent' | 'adapter_silent') {
        linkEvents.push(h);
        setLinkHealth(h);
      },
      setConnectionStatus(text: string, level: string) {
        banners.push({ text, level });
        setStatusBanner(text, level);
      },
      saveRawLogSnapshot: async () => {},
      delay: async () => {},
      tryFastKlineReinit: async () => ({ fastOk: false, fiResp: 'NO DATA', bleDead: false }),
      verifyBleChipAlive: async () => true
    } as unknown as SessionInternalContext;

    setConnectionState('connected', { id: 'mock-1', name: 'Mock ELM327', transport: 'mock' });

    // 1. NO DATA -> ecu_silent + warn status
    const ecuState: PollLoopMutableState = {
      failures: 2,
      recoveryAttempts: 0,
      nextRecoveryAt: Date.now() + 60000,
      lastTesterPresent: Date.now(),
      bgPaused: false,
      healthyBeforeBg: false,
      zombieReconnectNeeded: false,
      busWatchdogStartedAt: 0,
      busWatchdogFailures: 0
    };
    const noDataErr = classifyPollErrorFromRaw('NO DATA', new Error('Пустой кадр 21 01'));
    await handlePollLoopError(fakeCtx, noDataErr, ecuState, () => {});

    expect(linkEvents[linkEvents.length - 1]).toBe('ecu_silent');
    expect(banners[banners.length - 1]).toEqual({
      text: ECU_SILENT_STATUS_TEXT,
      level: 'warn'
    });
    expect(connectionLinkStatus.value.kind).toBe('ecu_silent');
    expect(connectionLinkStatus.value.indicatorClass).toBe('status-pulse ecu-silent');
    expect(connectionLinkStatus.value.indicatorTitle).toBe(ECU_SILENT_STATUS_TEXT);

    // 2. Transport timeout -> adapter_silent + danger status
    elm.consecutiveZeroRxTimeouts = 2;
    const adapterState: PollLoopMutableState = {
      failures: 2,
      recoveryAttempts: 0,
      nextRecoveryAt: Date.now() + 60000,
      lastTesterPresent: Date.now(),
      bgPaused: false,
      healthyBeforeBg: false,
      zombieReconnectNeeded: false,
      busWatchdogStartedAt: 0,
      busWatchdogFailures: 0
    };
    await handlePollLoopError(fakeCtx, new Error('Timeout: 2101. Ответ: '), adapterState, () => {});

    expect(linkEvents[linkEvents.length - 1]).toBe('adapter_silent');
    expect(banners[banners.length - 1]).toEqual({
      text: ADAPTER_SILENT_STATUS_TEXT,
      level: 'danger'
    });
    expect(connectionLinkStatus.value.kind).toBe('adapter_silent');
    expect(connectionLinkStatus.value.indicatorClass).toBe('status-pulse adapter-silent');
    expect(connectionLinkStatus.value.indicatorTitle).toBe(ADAPTER_SILENT_STATUS_TEXT);
  });
});
