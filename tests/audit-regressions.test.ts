import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { ensureDtcCatalogLoaded, lookupDtc } from '../src/core/dtc-catalog/index.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { MikasKwpProtocol } from '../src/core/protocols/mikas-kwp.ts';
import { Obd2Protocol } from '../src/core/protocols/obd2.ts';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import { VAZ_BODY_MODULES, VazBodyScanner } from '../src/core/protocols/vaz-body-modules.ts';
import { VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds.ts';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline.ts';
import { parseRecorder2105Frame } from '../src/core/protocols/vaz-recorder.ts';
import { SpeedTestEngine } from '../src/core/speed-test.ts';
import type { ElmTransportLike } from '../src/core/types.ts';
import { VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import {
  clearAllHistoryAction,
  type DashboardLoggerHost,
  toggleLoggingAction
} from '../src/features/dashboard/logger-store.ts';
import { attachPointerDnd } from '../src/features/dashboard/pointer-dnd.ts';
import { classifyManualCommand } from '../src/features/terminal/safety.ts';
import { M73Native, NativeElm327BLE } from '../src/transports/native-bridge.ts';
import { Elm327BLE } from '../src/transports/web-ble.ts';
import { makeFakeElm } from './helpers/test-env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeScriptedElm(
  handler: (cmd: string, timeoutMs?: number) => string | Promise<string>
): ElmTransportLike & { sent: string[] } {
  const sent: string[] = [];
  const base = makeFakeElm();
  return {
    ...base,
    sent,
    isConnected: true,
    async send(cmd: string, timeoutMs?: number): Promise<string> {
      sent.push(cmd);
      return handler(cmd, timeoutMs);
    }
  };
}

describe('Audit regressions: Critical & High fixes', () => {
  test('C-1 & C-4 & H-1..H-3 & M-2 & M-12 & M-15: native Swift/Kotlin/scripts static invariants', () => {
    const swiftPoller = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BackgroundPoller.swift'),
      'utf8'
    );
    expect(swiftPoller).not.toContain('let try4ByteReleaseFallback: () async -> Bool');
    expect(swiftPoller).toContain('private func try4ByteReleaseFallback(');
    expect(swiftPoller).toContain('compactUpper(cmd).hasPrefix("ATSH")');
    expect(swiftPoller).toContain('logStoreBox.value.closeActiveSession()');

    const swiftBle = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BleTransportManager.swift'),
      'utf8'
    );
    expect(swiftBle).toContain('clearPendingPowerOnAction()');
    expect(swiftBle).toContain('Self.maxPending78Extensions * Self.responsePendingTimeoutMs');

    const swiftAudio = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/SilentAudioKeeper.swift'),
      'utf8'
    );
    expect(swiftAudio).toContain('isInterrupted');

    const ktPlugin = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/M73BlePlugin.kt'
      ),
      'utf8'
    );
    expect(ktPlugin).toContain('activityStopped');
    expect(ktPlugin).toContain('lifecycleGen');
    expect(ktPlugin).toContain('put("started", false)');

    const ktWifi = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/WifiTcpTransportManager.kt'
      ),
      'utf8'
    );
    expect(ktWifi).toContain('removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)');

    const updateSourceJs = fs.readFileSync(
      path.join(ROOT, 'scripts/update-source-json.mjs'),
      'utf8'
    );
    expect(updateSourceJs).toContain("minOSVersion: '15.0'");

    const releaseYml = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
    expect(releaseYml).toContain('run: npm run check');
  });

  test('C-2: ItelmaM73Protocol enables vazBodyScan capability for BodyModulesPanel', () => {
    const m73 = new ItelmaM73Protocol(makeFakeElm());
    expect(m73.capabilities.vazBodyScan).toBe(true);
  });

  test('C-3: attachPointerDnd preserves first touch pointer and cancels long-press on multi-touch', () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map<string, (e: Event) => void>();
      const container = {
        addEventListener: (type: string, fn: (e: Event) => void) => listeners.set(type, fn),
        removeEventListener: (type: string) => listeners.delete(type),
        closest: () => null,
        querySelectorAll: () => []
      } as unknown as HTMLElement;

      const winListeners = new Map<string, (e: Event) => void>();
      const prevWin = globalThis.window;
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          innerHeight: 800,
          addEventListener: (type: string, fn: (e: Event) => void) => winListeners.set(type, fn),
          removeEventListener: (type: string) => winListeners.delete(type)
        }
      });

      const onEnterEditMode = vi.fn();
      const ctrl = attachPointerDnd({
        container,
        isEditMode: () => false,
        isDashboardActive: () => true,
        onEnterEditMode,
        onReorder: vi.fn()
      });

      const target = { closest: () => null };
      const onPointerDown = listeners.get('pointerdown');
      expect(onPointerDown).toBeTypeOf('function');

      onPointerDown?.({
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        clientX: 100,
        clientY: 100,
        target
      } as unknown as PointerEvent);

      onPointerDown?.({
        pointerId: 2,
        pointerType: 'touch',
        button: 0,
        clientX: 140,
        clientY: 120,
        target
      } as unknown as PointerEvent);

      vi.advanceTimersByTime(1000);
      expect(onEnterEditMode).not.toHaveBeenCalled();

      ctrl.destroy();
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWin });
    } finally {
      vi.useRealTimers();
    }
  });

  test('C-5: terminal safety classifier blocks 04 suffix, UDS 28/85, OBD 08, STPX, AT PP, ATSH7E0, multiline injection', () => {
    for (const cmd of [
      '04',
      '04 1',
      '04 00',
      '08 01',
      '28 03 01',
      '85 02',
      'STPX d:1101',
      'AT PP 01 SV 00',
      '21 01\r11 01',
      '21 01\n14 FF 00'
    ]) {
      const cls = classifyManualCommand(cmd);
      expect(cls.isDangerousKwp, `expected dangerous: ${cmd}`).toBe(true);
      expect(cls.requiresEngineOff, `expected engineOff: ${cmd}`).toBe(true);
    }

    expect(classifyManualCommand('ATSH7E0').isSetHeaderCmd).toBe(true);
    expect(classifyManualCommand('AT SH 84 10 F1').isSetHeaderCmd).toBe(true);
    expect(classifyManualCommand('AT CRA 7E8').needsReinitAfter).toBe(true);
    expect(classifyManualCommand('STPX d:1101').needsReinitAfter).toBe(true);
    expect(classifyManualCommand('21 01').isDangerousKwp).toBe(false);
  });

  test('H-4: VazCanUdsProtocol.runActuatorTest with onSample does not run AT SP 6 / restoreBusConfig mid-test', async () => {
    const elm = makeScriptedElm((cmd) => {
      if (cmd.startsWith('AT')) return 'OK';
      if (cmd === '220001') return `62 00 01 ${'00 '.repeat(60).trim()}`;
      if (cmd.startsWith('2F')) return `6F${cmd.slice(2)}`;
      return 'OK';
    });
    const proto = new VazCanUdsProtocol(elm);
    proto.isInitialized = true;
    proto.nativeUdsActive = true;
    proto.delay = async () => {};

    const samples: unknown[] = [];
    const ok = await proto.runActuatorTest('fan1_on', {
      durationMs: 900,
      onSample: (s) => {
        samples.push(s);
        return true;
      }
    });

    expect(ok).toBe(true);
    expect(samples.length).toBeGreaterThanOrEqual(1);
    const sp6Index = elm.sent.indexOf('AT SP 6');
    const first2FIndex = elm.sent.findIndex((c) => c.startsWith('2F'));
    const last2FIndex = elm.sent.findLastIndex((c) => c.startsWith('2F'));
    if (sp6Index >= 0) {
      expect(sp6Index > last2FIndex || sp6Index < first2FIndex).toBe(true);
    }
  });

  test('H-5: VagTp20Protocol resets needAckSeq when 7F xx 78 and next 0x30/0x20 frame arrive in one window', async () => {
    let callIdx = 0;
    const elm = makeScriptedElm((cmd) => {
      if (cmd.startsWith('10')) {
        callIdx += 1;
        // 10 00 03 7F 18 78 (needs ACK 1), followed immediately by 31 00 04 58 01 05 00 (0x30 = last frame, no ACK)
        return '300 10 00 03 7F 18 78\r\n300 31 00 04 58 01 05 00';
      }
      return 'NO DATA';
    });
    const proto = new VagTp20Protocol(elm);
    proto.delay = async () => {};
    proto.channelOpen = true;
    proto.rxCanId = 0x300;
    proto.txSeq = 0;

    const res = await proto.sendKwpRequest('18 00 FF 00', 1200);
    expect(callIdx).toBe(1);
    expect(res).not.toBeNull();
    expect(res?.[0]).toBe(0x58);
    expect(elm.sent).not.toContain('B1');
    expect(elm.sent).not.toContain('B10');
  });

  test('H-6: MikasKwpProtocol and VazLegacyKlineProtocol handle 7F 11 78 and catch as uncertain with isInitialized=false', async () => {
    const elmPending = makeScriptedElm((cmd) => (cmd === '1101' ? '7F 11 78' : 'OK'));
    const mikas = new MikasKwpProtocol(elmPending);
    mikas.isInitialized = true;
    expect(await mikas.resetWithInit()).toBe('uncertain');
    expect(mikas.isInitialized).toBe(false);

    const legacy = new VazLegacyKlineProtocol(elmPending);
    legacy.isInitialized = true;
    expect(await legacy.resetWithInit()).toBe('uncertain');
    expect(legacy.isInitialized).toBe(false);

    const elmErr = makeScriptedElm((cmd) => {
      if (cmd === '1101') throw new Error('timeout');
      return 'OK';
    });
    const mikas2 = new MikasKwpProtocol(elmErr);
    mikas2.isInitialized = true;
    expect(await mikas2.resetWithInit()).toBe('uncertain');
    expect(mikas2.isInitialized).toBe(false);
  });

  test('H-7: VehicleProfileManager & Obd2Protocol reject non-read-only diagnostic SIDs', () => {
    const storage = new Map<string, string>();
    const mgr = new VehicleProfileManager({
      storage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v)
      }
    });

    const obdbProf = mgr.importObdbJson(
      JSON.stringify({
        commands: [
          { cmd: { '22': '0100' }, signals: [{ id: 'safe_sig', name: 'Safe', fmt: { len: 8 } }] },
          {
            cmd: { '11': '01' },
            signals: [{ id: 'reset_ecu', name: 'DangerReset', fmt: { len: 8 } }]
          },
          {
            cmd: { '2F': '1203FF' },
            signals: [{ id: 'io_ctrl', name: 'DangerIO', fmt: { len: 8 } }]
          }
        ]
      }),
      'SafetyTest'
    );
    expect(obdbProf.customPids.map((p) => p.cmd)).toEqual(['220100']);

    const torqueProf = mgr.importTorqueCsv(
      [
        'Name,ShortName,ModeAndPID,Equation,Min Value,Max Value,Units,Header',
        'SafeTemp,TMP,220102,A-40,-40,215,°C,7E0',
        'EvilReset,RST,1101,A,0,255,,7E0',
        'EvilClear,CLR,14FFFFFF,A,0,255,,7E0',
        'EvilWrite,WRT,2E1234,A,0,255,,7E0'
      ].join('\n'),
      'TorqueSafety'
    );
    expect(torqueProf.customPids.map((p) => p.cmd)).toEqual(['220102']);

    const obd = new Obd2Protocol(makeFakeElm(), {
      id: 'evil',
      name: 'Evil',
      protocolType: 'obd2',
      customPids: [
        { id: 'ok1', name: 'OK', cmd: '220100', formula: 'A', unit: '' },
        { id: 'bad1', name: 'Bad', cmd: '1101', formula: 'A', unit: '' }
      ]
    });
    const plan = obd.buildPollPlan(['ok1', 'bad1']);
    expect(plan.some((p) => p.cmd === '1101')).toBe(false);
  });

  test('H-8: VazExtendedProtocol.pollCycle syncs _lastFrame2101At from _m73Delegate', async () => {
    const elm = makeFakeElm();
    const vaz = new VazExtendedProtocol(elm);
    const fakeM73 = new ItelmaM73Protocol(elm);
    fakeM73._lastFrame2101At = 123456789;
    fakeM73.pollCycle = async () => fakeM73.latestData;
    vaz._m73Delegate = fakeM73;

    await vaz.pollCycle();
    expect(vaz._lastFrame2101At).toBe(123456789);
  });

  test('H-10: logger-store delegates toggleLoggingAction and clearAllHistoryAction to host', async () => {
    const toggleLogging = vi.fn(async () => {});
    const clearLastAutoSavedTrip = vi.fn();
    const mockStorage = {
      listTrips: async () => [],
      getTrip: async () => null,
      deleteTrip: async () => {},
      clearAll: async () => {}
    };
    const host: DashboardLoggerHost = {
      isConnected: () => true,
      getLogger: () => ({
        isRecording: false,
        _lastSavedRecordCount: 0,
        lastSavedTrip: null,
        storage: mockStorage,
        bumpStorageEpoch: () => {},
        start: () => {},
        stop: async () => null,
        getRecordsCount: () => 0,
        getTripStats: () => ({
          durationSec: 0,
          maxRpm: 0,
          maxSpeed: 0,
          maxCoolant: null,
          maxVoltage: null,
          minVoltage: null
        }),
        exportToCsv: () => '',
        saveTrip: async () => ({
          id: 1,
          name: 't',
          date: '',
          count: 0,
          durationSec: 0,
          maxRpm: 0,
          maxSpeed: 0
        })
      }),
      getTripStorage: () => mockStorage,
      getRawStorage: () => null,
      getRawLogger: () => null,
      showToast: () => {},
      showAlert: async () => {},
      showConfirm: async () => true,
      exportCsvText: async () => {},
      onLogStatusChange: () => {},
      syncNativeBgConfig: async () => {},
      toggleLogging,
      clearLastAutoSavedTrip
    };

    await toggleLoggingAction(host);
    expect(toggleLogging).toHaveBeenCalledTimes(1);

    await clearAllHistoryAction(host);
    expect(clearLastAutoSavedTrip).toHaveBeenCalledTimes(1);
  });

  test('M-2 & M-3: M73Native.startPollingStream honors { started: false } and NativeElm327BLE caches UNIMPLEMENTED waitResponse', async () => {
    const prevCap = (globalThis as Record<string, unknown>).Capacitor;
    const waitResponse = vi.fn(async () => {
      throw Object.assign(new Error('UNIMPLEMENTED'), { code: 'UNIMPLEMENTED' });
    });
    const send = vi.fn(async () => ({ response: '7F 21 78' }));
    (globalThis as Record<string, unknown>).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        M73Ble: {
          startPollingStream: async () => ({ started: false }),
          stopPollingStream: async () => {},
          send,
          waitResponse
        }
      }
    };

    try {
      expect(await M73Native.startPollingStream({ commands: ['2101'] })).toBe(false);

      const transport = new NativeElm327BLE();
      transport.isConnected = true;
      const statusSpy = vi.fn();
      transport.onStatus = statusSpy;

      await transport._sendImmediate('2101', 1200, transport._connGen);
      await transport._sendImmediate('2101', 1200, transport._connGen);

      expect(waitResponse).toHaveBeenCalledTimes(1);
      expect(statusSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as Record<string, unknown>).Capacitor = prevCap;
    }
  });

  test('M-6: Elm327BLE caps unbounded rxBuffer on large streams', () => {
    const ble = new Elm327BLE();
    ble.activeResolver = () => {};
    ble.currentTimeoutMs = 1200;
    const chunk = new TextEncoder().encode('A'.repeat(20000));
    const ev = { target: { value: new DataView(chunk.buffer) } } as unknown as Event;
    for (let i = 0; i < 5; i++) {
      ble._onDataReceived(ev);
    }
    expect(ble.rxBuffer.length).toBeLessThanOrEqual(65536);
  });

  test('M-7: SpeedTestEngine aborts braking on gradual 10-15 Hz re-acceleration via _brakeMinSpeed', () => {
    const engine = new SpeedTestEngine();
    engine.setMode('brake');
    engine.arm();
    const speeds = [102, 98, 85, 70, 50, 51.5, 53.0, 54.5, 56.0];
    let t = 1000;
    for (const v of speeds) {
      engine.feedSample(v, t);
      t += 80;
    }
    expect(engine.getSnapshot().state).toBe('armed');
  });

  test('M-8: VazBodyScanner.readBodyModuleDtc parses DTCs after leading 7F 18 78', async () => {
    const absMod = VAZ_BODY_MODULES.find((m) => m.bus === 'KLINE' && m.group === 'АБС');
    expect(absMod).toBeDefined();
    const elm = makeScriptedElm((cmd) => {
      if (cmd.startsWith('AT')) return 'OK';
      if (cmd === '81') return 'C1 E9 8F';
      if (cmd.startsWith('18')) return '7F 18 78\r\n58 01 05 00 40';
      if (cmd.startsWith('19')) return '7F 19 78\r\n59 02 FF 05 00 00 09';
      return 'NO DATA';
    });
    const res = await VazBodyScanner.readBodyModuleDtc(elm, absMod?.id || '');
    expect(res.online).toBe(true);
    expect(res.dtcs.some((d) => d.code === 'P0500')).toBe(true);
  });

  test('M-10: parseRecorder2105Frame strips ELM327 NO DATA / FB ERROR noise without nibble shift', () => {
    const payload = `6105${'00'.repeat(160)}`;
    const parsed = parseRecorder2105Frame(`ELM327 v1.5\r\nNO DATA\r\nFB ERROR\r\n${payload}`);
    expect(parsed).not.toBeNull();
  });

  test('M-13: KWP clearDtcCodes accepts valid 1-byte positive response 54', async () => {
    const elm = makeScriptedElm((cmd) => (cmd === '14FF00' || cmd === '140000' ? '54' : 'OK'));
    const mikas = new MikasKwpProtocol(elm);
    expect(await mikas.clearDtcCodes()).toBe(true);

    const legacy = new VazLegacyKlineProtocol(elm);
    expect(await legacy.clearDtcCodes()).toBe(true);
  });

  test('M-14: generic DTC lookup does not return VAZ/Mikas descriptions', async () => {
    await ensureDtcCatalogLoaded();
    const desc = lookupDtc('P1570', { brand: 'generic' });
    expect(desc).not.toContain('Иммобилайзер');
    expect(desc).not.toContain('АПС');
    expect(desc).not.toContain('Микас');
  });
});
