import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import {
  DEFAULT_ELM_OPTIONS,
  isDefaultElmOptions,
  normalizeElmOptions,
  resetActiveElmOptions,
  setActiveElmOptions
} from '../src/core/elm-options.ts';
import {
  getPollRequestKey,
  Obd2Protocol,
  type ObdPollRequest,
  PollSkipScheduler,
  resolveSkipCyclesTarget,
  STANDARD_MODE01_PIDS
} from '../src/core/protocols/obd2.ts';
import { runPollLoop } from '../src/core/session-polling.ts';
import type { SessionInternalContext } from '../src/core/session-types.ts';
import type { ElmTransportLike, TelemetryData } from '../src/core/types.ts';
import {
  BLE_SAFE_WRITE_CHUNK_BYTES,
  BLE_WRITE_CHUNK_DELAY_MS,
  Elm327BLE,
  splitBleWriteChunks
} from '../src/transports/web-ble.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function encodeRx(text: string): DataView {
  const bytes = new TextEncoder().encode(text);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function createFakeElm(
  responder: (cmd: string) => string,
  state = new ElmBusTracker()
): ElmTransportLike & { sent: string[]; logs: Array<{ type: string; msg: string }> } {
  const sent: string[] = [];
  const logs: Array<{ type: string; msg: string }> = [];
  return {
    isConnected: true,
    state,
    sent,
    logs,
    log(type: string, msg: string) {
      logs.push({ type, msg });
    },
    async send(command: string) {
      const trimmed = command.trim();
      sent.push(trimmed);
      const resp = responder(trimmed);
      state.updateFromCommand(trimmed, resp);
      return resp;
    }
  };
}

function createFakeWebBle() {
  const ble = new Elm327BLE();
  const writtenChunks: Uint8Array[] = [];
  ble.isConnected = true;
  ble.txCharacteristic = {
    properties: { writeWithoutResponse: true, write: true },
    writeValueWithoutResponse: async (data: BufferSource) => {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      writtenChunks.push(view.slice());
    }
  };
  ble.rxCharacteristic = {
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const emitRx = (text: string) => {
    ble._onDataReceived({
      target: { value: encodeRx(text) }
    } as unknown as Event);
  };
  return { ble, writtenChunks, emitRx };
}

afterEach(() => {
  resetActiveElmOptions();
  vi.useRealTimers();
});

describe('1. Safe 17-byte write chunking (Web BLE & native transport contracts)', () => {
  test('splitBleWriteChunks preserves <=17B payloads without copying and splits >17B into <=17B chunks', () => {
    expect(BLE_SAFE_WRITE_CHUNK_BYTES).toBe(17);

    const shortData = new TextEncoder().encode('010C0D1104100B\r'); // 15 bytes
    const shortChunks = splitBleWriteChunks(shortData);
    expect(shortChunks).toHaveLength(1);
    expect(shortChunks[0]).toBe(shortData);

    const exactData = new Uint8Array(17).fill(0x41);
    const exactChunks = splitBleWriteChunks(exactData);
    expect(exactChunks).toHaveLength(1);
    expect(exactChunks[0].length).toBe(17);

    const longData = new TextEncoder().encode('010C0D1104100B0E140607050F42\r'); // 29 bytes
    const longChunks = splitBleWriteChunks(longData);
    expect(longChunks.map((c) => c.length)).toEqual([17, 12]);
    const reassembled = new TextDecoder().decode(
      new Uint8Array([...longChunks[0], ...longChunks[1]])
    );
    expect(reassembled).toBe('010C0D1104100B0E140607050F42\r');
  });

  test('Elm327BLE sends <=17B commands synchronously in one write without delay', async () => {
    const { ble, writtenChunks, emitRx } = createFakeWebBle();
    const cmd = '010C0D1104100B'; // 14 + '\r' = 15 bytes <= 17
    const sendPromise = ble.send(cmd, 1200);

    expect(writtenChunks).toHaveLength(1);
    expect(new TextDecoder().decode(writtenChunks[0])).toBe(`${cmd}\r`);

    emitRx('7E8 04 41 0C 0E 10\r>');
    expect(await sendPromise).toBe('7E8 04 41 0C 0E 10');
  });

  test('Elm327BLE fragments >17B commands into sequential <=17B chunks', async () => {
    vi.useFakeTimers();
    const { ble, writtenChunks, emitRx } = createFakeWebBle();
    // 36 chars + '\r' = 37 bytes -> 17 + 17 + 3
    const longCmd = '010C0D1104100B0E140607050F42332F5C46';
    const sendPromise = ble.send(longCmd, 2000);

    // First chunk is sent immediately
    await Promise.resolve();
    expect(writtenChunks).toHaveLength(1);
    expect(writtenChunks[0].length).toBe(17);

    // Advance timer for chunk 2 and chunk 3
    await vi.advanceTimersByTimeAsync(BLE_WRITE_CHUNK_DELAY_MS);
    expect(writtenChunks).toHaveLength(2);
    expect(writtenChunks[1].length).toBe(17);

    await vi.advanceTimersByTimeAsync(BLE_WRITE_CHUNK_DELAY_MS);
    expect(writtenChunks).toHaveLength(3);
    expect(writtenChunks[2].length).toBe(3);

    const combined = writtenChunks.map((c) => new TextDecoder().decode(c)).join('');
    expect(combined).toBe(`${longCmd}\r`);

    emitRx('OK\r>');
    expect(await sendPromise).toBe('OK');
  });

  test('Elm327BLE stops sending remaining chunks if disconnected mid-transfer', async () => {
    vi.useFakeTimers();
    const { ble, writtenChunks } = createFakeWebBle();
    const longCmd = '22F40DF405F40CF411F410F40B'; // 26 + 1 = 27 bytes -> 17 + 10
    const sendPromise = ble.send(longCmd, 2000);

    await Promise.resolve();
    expect(writtenChunks).toHaveLength(1);

    void ble.disconnect();
    await vi.advanceTimersByTimeAsync(BLE_WRITE_CHUNK_DELAY_MS * 3);

    await expect(sendPromise).rejects.toThrow(/разорвано|отменена|не подключен/i);
    expect(writtenChunks).toHaveLength(1);
  });

  test('Native Android/iOS transport sources implement Wi-Fi bindSocket and 17-byte chunking', () => {
    const wifiKt = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/WifiTcpTransportManager.kt'
      ),
      'utf8'
    );
    const sppKt = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BluetoothSppTransportManager.kt'
      ),
      'utf8'
    );
    const bleKt = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BleTransportManager.kt'
      ),
      'utf8'
    );
    const bleSwift = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BleTransportManager.swift'),
      'utf8'
    );

    expect(wifiKt).toContain('NetworkCapabilities.TRANSPORT_WIFI');
    expect(wifiKt).toContain('targetNetwork.bindSocket(sock)');
    expect(wifiKt).toContain('findWifiNetworks');

    expect(sppKt).toContain('MAX_WRITE_CHUNK_BYTES = 17');
    expect(sppKt).toContain('writePayloadChunked');
    expect(sppKt).toContain('createDirectRfcommSocket');

    expect(bleKt).toContain('SAFE_WRITE_CHUNK_BYTES = 17');
    expect(bleSwift).toContain('safeWriteChunkBytes = 17');
  });
});

describe('2. STN / vLinker segmentation, Flow Control pairs & ATCRA -> ATCM000 optimization', () => {
  test('ElmConnectionOptions normalizes stnSegmentation and optimizeAtcraWithAtcm flags', () => {
    expect(DEFAULT_ELM_OPTIONS.stnSegmentation).toBe(true);
    expect(DEFAULT_ELM_OPTIONS.optimizeAtcraWithAtcm).toBe(false);
    expect(isDefaultElmOptions(DEFAULT_ELM_OPTIONS)).toBe(true);

    const custom = normalizeElmOptions({
      stnSegmentation: false,
      optimizeAtcraWithAtcm: true
    });
    expect(custom.stnSegmentation).toBe(false);
    expect(custom.optimizeAtcraWithAtcm).toBe(true);
    expect(isDefaultElmOptions(custom)).toBe(false);
  });

  test('activates STCSEGR1 / STCSEGT1 on confirmed STN/vLinker adapter and caches state', async () => {
    const state = new ElmBusTracker();
    state.supportsST = true;
    const elm = createFakeElm(() => 'OK', state);

    const res1 = await state.configureCanSegmentation(elm);
    expect(res1).toEqual({
      rxEnabled: true,
      txEnabled: true,
      active: true,
      fallbackToIsoTp: false
    });
    expect(elm.sent).toEqual(['STCSEGR1', 'STCSEGT1']);

    // Repeated call hits cache without extra bus traffic
    const res2 = await state.configureCanSegmentation(elm);
    expect(res2.txEnabled).toBe(true);
    expect(elm.sent).toEqual(['STCSEGR1', 'STCSEGT1']);
  });

  test('falls back to standard ISO-TP when adapter rejects STCSEGT1 / STCSEGR1 with "?"', async () => {
    const state = new ElmBusTracker();
    state.supportsST = true;
    const elm = createFakeElm((cmd) => {
      if (cmd === 'STCSEGR1' || cmd === 'STCSEGT1') return '?';
      return 'OK';
    }, state);

    const res1 = await state.configureCanSegmentation(elm);
    expect(res1.rxEnabled).toBe(false);
    expect(res1.txEnabled).toBe(false);
    expect(res1.fallbackToIsoTp).toBe(true);
    expect(state.stnRxSegUnsupported).toBe(true);
    expect(state.stnTxSegUnsupported).toBe(true);
    expect(state.rejectedAtCmds.has('STCSEGR')).toBe(true);
    expect(state.rejectedAtCmds.has('STCSEGT')).toBe(true);

    // Next call remembers "?" rejection and does not resend STCSEGR1 / STCSEGT1
    const sentCount = elm.sent.length;
    const res2 = await state.configureCanSegmentation(elm);
    expect(res2.fallbackToIsoTp).toBe(true);
    expect(elm.sent.length).toBe(sentCount);
  });

  test('Obd2Protocol.initEcu disables STN batch expansion when STCSEGT1 returns "?"', async () => {
    const state = new ElmBusTracker();
    const elm = createFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATI') return 'ELM327 v1.5';
      if (up === 'STI') return 'STN1110 v4.0.1';
      if (up === 'VTI') return '?';
      if (up === 'STCSEGT1' || up === 'STCSEGR1') return '?';
      if (up === 'ATDPN') return 'A6';
      if (up === '0100') return '7E8 06 41 00 98 18 00 00';
      return 'OK';
    }, state);

    const obd = new Obd2Protocol(elm, {
      id: 'obd2_stn_fallback',
      name: 'STN Fallback Test',
      protocolCode: '6',
      defaultHeader: '7DF'
    });
    await obd.initEcu();

    expect(state.supportsST).toBe(true);
    expect(state.stnTxSeg).toBe(false);
    expect(obd.optimizer.stnSegmentationActive).toBe(false);
    expect(obd.optimizer.getEffectiveMode01BatchSize()).toBe(6);
  });

  test('Flow Control pairs fall back STCFCPA -> VTFCTRA -> standard ELM AT FCSH/FCSD/FCSM on "?"', async () => {
    // 1) STCFCPA fails with "?" -> vLinker VTFCTRA succeeds and is cached
    const vtState = new ElmBusTracker();
    vtState.supportsST = true;
    vtState.supportsVT = true;
    const vtElm = createFakeElm((cmd) => {
      if (cmd.startsWith('STCFCPA') || cmd.startsWith('STCSEG')) return '?';
      return 'OK';
    }, vtState);

    expect(await vtState.configureFlowControl(vtElm, '7E0', '7E8')).toBe(true);
    expect(vtElm.sent).toContain('VTFCTRA 7E0,7E8');
    expect(vtState.hasFlowControlPair('7E0', '7E8')).toBe(true);
    expect(vtState.isAlreadySet('VTFCTRA 7E0,7E8')).toBe(true);
    expect(vtState.stFcPairsUnsupported).toBe(true);

    const lenAfterVt = vtElm.sent.length;
    expect(await vtState.configureFlowControl(vtElm, '7E0', '7E8')).toBe(true);
    expect(vtElm.sent.length).toBe(lenAfterVt);

    // 2) Both STCFCPA and VTFCTRA return "?" -> standard ELM AT FCSH / AT FCSD / AT FCSM 1
    const elmState = new ElmBusTracker();
    elmState.supportsST = true;
    elmState.supportsVT = true;
    const fallbackElm = createFakeElm((cmd) => {
      if (cmd.startsWith('ST') || cmd.startsWith('VT')) return '?';
      return 'OK';
    }, elmState);

    expect(await elmState.configureFlowControl(fallbackElm, '7E1', '7E9')).toBe(true);
    expect(fallbackElm.sent).toContain('AT FCSH 7E1');
    expect(fallbackElm.sent).toContain('AT FCSD 300000');
    expect(fallbackElm.sent).toContain('AT FCSM 1');
  });

  test('ATCRA -> diagnostic ATCM/ATCF optimization caches mask, avoids AT CM 000, and falls back on "?"', async () => {
    setActiveElmOptions({ optimizeAtcraWithAtcm: true });

    const state = new ElmBusTracker();
    const elm = createFakeElm(() => 'OK', state);

    // 11-bit CAN OBD-II (7E8..7EF): sends diagnostic pair AT CM 7F8 + AT CF 7E8 once
    await state.applyRxFilter(elm, '7E8', { is29Bit: false });
    expect(elm.sent).toEqual(['AT CM 7F8', 'AT CF 7E8']);
    expect(state.hasDiagnosticCanMask('7E8', false)).toBe(true);
    expect(state.isOpenCanMask()).toBe(false);

    // Subsequent OBD-II ECU switches and filter clears are served from cache (0 bus commands)
    await state.applyRxFilter(elm, '7E9', { is29Bit: false });
    await state.applyRxFilter(elm, '', { is29Bit: false });
    expect(elm.sent).toEqual(['AT CM 7F8', 'AT CF 7E8']);

    // Non-OBD 7xx UDS module widens to 700/700 without opening broadcast 000..6FF
    await state.applyRxFilter(elm, '728', { is29Bit: false });
    expect(elm.sent).toEqual(['AT CM 7F8', 'AT CF 7E8', 'AT CM 700', 'AT CF 700']);
    // Non-diagnostic 11-bit ID (e.g. BMW 6F1) uses AT CRA instead of AT CM 000
    await state.applyRxFilter(elm, '6F1', { is29Bit: false });
    expect(elm.sent[elm.sent.length - 1]).toBe('AT CRA 6F1');
    expect(elm.sent).not.toContain('AT CM 000');

    // 29-bit CAN uses diagnostic AT CM 1FFFFF00 + AT CF 18DAF100
    state.resetBusState();
    elm.sent.length = 0;
    await state.applyRxFilter(elm, '18DAF110', { is29Bit: true });
    expect(elm.sent).toEqual(['AT CM 1FFFFF00', 'AT CF 18DAF100']);
    expect(state.hasDiagnosticCanMask('18DAF118', true)).toBe(true);
    await state.applyRxFilter(elm, '18DAF118', { is29Bit: true });
    expect(elm.sent).toEqual(['AT CM 1FFFFF00', 'AT CF 18DAF100']);
    expect(elm.sent).not.toContain('AT CM 00000000');

    // Adapter rejecting AT CM with "?" falls back to AT CRA cleanly
    const cloneState = new ElmBusTracker();
    const cloneElm = createFakeElm((cmd) => (cmd.startsWith('AT CM') ? '?' : 'OK'), cloneState);
    await cloneState.applyRxFilter(cloneElm, '7E8', { is29Bit: false });
    expect(cloneElm.sent).toEqual(['AT CM 7F8', 'AT CRA 7E8']);
    expect(cloneState.canMaskOptUnsupported).toBe(true);
    expect(cloneState.rxFilter).toBe('7E8');
  });

  test('Obd2Protocol._ensureBusTarget uses diagnostic AT CM 7F8 + AT CF 7E8 once when optimizeAtcraWithAtcm is enabled', async () => {
    setActiveElmOptions({ optimizeAtcraWithAtcm: true });
    const state = new ElmBusTracker();
    state.supportsST = true;
    const elm = createFakeElm(() => 'OK', state);
    const obd = new Obd2Protocol(elm, {
      id: 'obd2_atcm',
      name: 'ATCM Opt',
      protocolCode: '6',
      defaultHeader: '7DF'
    });
    obd.busFormat = 'CAN_11BIT';

    await obd._ensureBusTarget('7E0', '7E8');
    await obd._ensureBusTarget('7E1', '7E9');
    await obd._ensureBusTarget('7DF', '');

    expect(elm.sent.filter((c) => c.startsWith('AT CM'))).toEqual(['AT CM 7F8']);
    expect(elm.sent.filter((c) => c.startsWith('AT CF'))).toEqual(['AT CF 7E8']);
    expect(elm.sent.filter((c) => c.startsWith('AT CRA'))).toEqual([]);
    expect(elm.sent).toContain('STCFCPA 7E0,7E8');
    expect(elm.sent).toContain('STCFCPA 7E1,7E9');
  });
});

describe('3. SkipCyclesTarget polling prioritization & value cache preservation', () => {
  test('STANDARD_MODE01_PIDS assigns high priority (0 skip) to dynamic sensors and slow skip targets to slow sensors', () => {
    const byId = new Map(STANDARD_MODE01_PIDS.map((p) => [p.id, p]));

    for (const fastId of ['rpm', 'speed', 'maf', 'mapKpa', 'throttle', 'o2Volt', 'spark']) {
      const def = byId.get(fastId);
      expect(def, `Missing fast PID ${fastId}`).toBeDefined();
      expect(def?.skipCyclesTarget).toBe(0);
      expect(def?.priority).toBe(1);
    }

    for (const slowId of ['temp', 'intakeTemp', 'voltage', 'baroKpa', 'fuelLevel', 'oilTemp']) {
      const def = byId.get(slowId);
      expect(def, `Missing slow PID ${slowId}`).toBeDefined();
      expect(def?.skipCyclesTarget ?? 0).toBeGreaterThanOrEqual(5);
    }
  });

  test('PollSkipScheduler polls all channels on cycle 0, skips slow channels for N cycles, and is pure on select()', () => {
    const scheduler = new PollSkipScheduler();
    const fastReq: ObdPollRequest = {
      isStandardMode01: true,
      pidHex: '0C',
      cmd: '010C',
      header: '7DF',
      rxFilter: '',
      priority: 1,
      skipCyclesTarget: 0
    };
    const slowReq: ObdPollRequest = {
      isStandardMode01: true,
      pidHex: '05',
      cmd: '0105',
      header: '7DF',
      rxFilter: '',
      priority: 6,
      skipCyclesTarget: 3
    };
    const all = [fastReq, slowReq];

    expect(resolveSkipCyclesTarget({ priority: 6 })).toBe(5);
    expect(resolveSkipCyclesTarget({ priority: 6, skipCyclesTarget: 3 })).toBe(3);

    // Pure peek before commit does not advance state
    const peek1 = scheduler.select(all);
    const peek2 = scheduler.select(all);
    expect(peek1.due.map((r) => r.pidHex)).toEqual(['0C', '05']);
    expect(peek2.due.map((r) => r.pidHex)).toEqual(['0C', '05']);

    const slowPolledOnCycles: number[] = [];
    for (let cycle = 0; cycle <= 8; cycle++) {
      const { due } = scheduler.select(all);
      const pids = due.map((r) => r.pidHex);
      expect(pids).toContain('0C');
      if (pids.includes('05')) {
        slowPolledOnCycles.push(cycle);
      }
      const okKeys = new Set(due.map(getPollRequestKey));
      scheduler.commit(all, due, okKeys);
    }

    // skipCyclesTarget = 3 -> polled on cycle 0, skipped cycles 1,2,3 -> polled on cycle 4 -> skipped 5,6,7 -> polled on cycle 8
    expect(slowPolledOnCycles).toEqual([0, 4, 8]);
  });

  test('PollSkipScheduler never stalls when only slow sensors are active', () => {
    const scheduler = new PollSkipScheduler();
    const slowA: ObdPollRequest = {
      isStandardMode01: true,
      pidHex: '05',
      cmd: '0105',
      header: '7DF',
      rxFilter: '',
      skipCyclesTarget: 5
    };
    const slowB: ObdPollRequest = {
      isStandardMode01: true,
      pidHex: '5C',
      cmd: '015C',
      header: '7DF',
      rxFilter: '',
      skipCyclesTarget: 7
    };
    const all = [slowA, slowB];

    // Cycle 0: both due
    const c0 = scheduler.select(all);
    expect(c0.due).toHaveLength(2);
    scheduler.commit(all, c0.due);

    // Cycle 1: at least one sensor is promoted so poll loop does not stall empty
    const c1 = scheduler.select(all);
    expect(c1.due.length).toBeGreaterThanOrEqual(1);
  });

  test('Obd2Protocol polls all channels in cycle 0, throttles slow sensors, and preserves cached values between skips', async () => {
    let rpmRaw = 0x0fa0; // 1000 rpm
    let tempRaw = 0x82; // 90 C
    let oilRaw = 0x87; // 95 C
    let fuelRaw = 0x80; // ~50.2%
    const queriedPids: string[] = [];

    const elm = createFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up.startsWith('01') && up.length === 4) {
        queriedPids.push(up.slice(2));
      }
      if (up === '010C') {
        const hi = ((rpmRaw >> 8) & 0xff).toString(16).padStart(2, '0');
        const lo = (rpmRaw & 0xff).toString(16).padStart(2, '0');
        return `7E8 04 41 0C ${hi} ${lo}`;
      }
      if (up === '0114') return '7E8 04 41 14 5A FF'; // 0.45 V O2
      if (up === '0105') {
        return `7E8 03 41 05 ${tempRaw.toString(16).padStart(2, '0')}`;
      }
      if (up === '015C') {
        return `7E8 03 41 5C ${oilRaw.toString(16).padStart(2, '0')}`;
      }
      if (up === '012F') {
        return `7E8 03 41 2F ${fuelRaw.toString(16).padStart(2, '0')}`;
      }
      return 'OK';
    });

    const obd = new Obd2Protocol(elm, {
      id: 'obd2_skip_test',
      name: 'OBD Skip Test',
      protocolCode: '6',
      defaultHeader: '7DF'
    });
    // Disable Multi-PID packing here to observe exact per-channel SkipCyclesTarget schedule
    obd.busFormat = 'CAN_11BIT';
    obd.optimizer.multiPidEnabled = false;
    obd.optimizer.suffixSupported = false;
    obd.supportedMode01Pids = new Set(['0C', '14', '05', '5C', '2F', '42']);

    const sensors = ['rpm', 'o2Volt', 'temp', 'oilTemp', 'fuelLevel'];

    // Cycle 0: ALL channels (fast + slow) are polled on session start
    const d0 = await obd.pollCycle(sensors);
    expect(d0?.rpm).toBe(1000);
    expect(d0?.o2Volt).toBe(0.45);
    expect(d0?.temp).toBe(90);
    expect(d0?.oilTemp).toBe(95);
    expect(d0?.fuelLevel).toBeCloseTo(50.2, 1);
    expect(queriedPids).toEqual(['0C', '14', '05', '2F', '5C']);

    // Cycles 1..5: only fast sensors (0C, 14) are polled; slow cached values remain intact!
    rpmRaw = 0x1770; // 1500 rpm
    tempRaw = 0x8c; // 100 C (will be picked up on cycle 6)
    oilRaw = 0x91; // 105 C (will be picked up on cycle 8)
    fuelRaw = 0x66; // ~40.0% (will be picked up on cycle 8)

    for (let c = 1; c <= 5; c++) {
      queriedPids.length = 0;
      const dc = await obd.pollCycle(sensors);
      expect(queriedPids).toEqual(['0C', '14']);
      expect(dc?.rpm).toBe(1500);
      expect(dc?.o2Volt).toBe(0.45);
      // Cached values from cycle 0 are preserved during skipped cycles
      expect(dc?.temp).toBe(90);
      expect(dc?.oilTemp).toBe(95);
      expect(dc?.fuelLevel).toBeCloseTo(50.2, 1);
    }

    // Cycle 6: temp (skipCyclesTarget=5 -> every 6th cycle) refreshes to 100 C, while oilTemp/fuelLevel stay cached
    queriedPids.length = 0;
    const d6 = await obd.pollCycle(sensors);
    expect(queriedPids).toEqual(['0C', '14', '05']);
    expect(d6?.temp).toBe(100);
    expect(d6?.oilTemp).toBe(95);

    // Cycle 7: only fast sensors
    queriedPids.length = 0;
    await obd.pollCycle(sensors);
    expect(queriedPids).toEqual(['0C', '14']);

    // Cycle 8: oilTemp & fuelLevel (skipCyclesTarget=7 -> every 8th cycle) refresh!
    queriedPids.length = 0;
    const d8 = await obd.pollCycle(sensors);
    expect(queriedPids).toEqual(['0C', '14', '2F', '5C']);
    expect(d8?.oilTemp).toBe(105);
    expect(d8?.fuelLevel).toBeCloseTo(40.0, 1);
  });

  test('runPollLoop resets poll scheduler on session start so all channels poll on first cycle', async () => {
    let resetCalls = 0;
    let pollCalls = 0;
    const frames: TelemetryData[] = [];

    const ctx = {
      _connectSeq: 1,
      isPolling: true,
      elm: { isConnected: true, transportType: 'ble', log() {} },
      currentTab: 'tab-dashboard',
      activeProfile: { shortBadge: 'OBD-II' },
      isObd2Mode: () => true,
      usesM73Pipeline: () => false,
      getVisibilityState: () => 'visible',
      getActiveObdSensorIds: () => ['rpm', 'temp'],
      getActiveProtocol: () => ctx.protocol,
      setLinkHealth() {},
      setConnectionStatus() {},
      logSys() {},
      delay: async () => {},
      dispatchDashboardFrame(data: TelemetryData) {
        frames.push(data);
        ctx.isPolling = false;
      },
      logger: { addPoint() {} },
      callbacks: {},
      protocol: {
        isInitialized: true,
        capabilities: {},
        resetPollScheduler() {
          resetCalls += 1;
        },
        async pollCycle() {
          pollCalls += 1;
          return { rpm: 850, temp: 88 } as TelemetryData;
        }
      }
    } as unknown as SessionInternalContext;

    await runPollLoop(ctx);
    expect(resetCalls).toBe(1);
    expect(pollCalls).toBe(1);
    expect(frames).toHaveLength(1);
    expect(frames[0].temp).toBe(88);
  });
});
