import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { ensureDtcCatalogLoaded, lookupDtc } from '../src/core/dtc-catalog/index.ts';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import { FormulaEngine } from '../src/core/formula-engine.ts';
import { extractCanNegativeResponse, extractCanPayload } from '../src/core/protocols/can-codec.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import {
  _extractNegativeNrc,
  detectKwpSecurityAccessDenied
} from '../src/core/protocols/mikas/codec.ts';
import { MikasKwpProtocol } from '../src/core/protocols/mikas-kwp.ts';
import { extractStandardObdDtcs } from '../src/core/protocols/obd2/decoders.ts';
import { IsoTpParser } from '../src/core/protocols/obd2/framing.ts';
import { Obd2Protocol } from '../src/core/protocols/obd2.ts';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20.ts';
import { VazExtendedProtocol } from '../src/core/protocols/vaz.ts';
import { _extractCanNegativeResponse } from '../src/core/protocols/vaz-body/codec.ts';
import {
  parseCcsHalla,
  parseCcsKalina,
  parseCcsPriora
} from '../src/core/protocols/vaz-body/parsers-climate.ts';
import { VAZ_BODY_MODULES, VazBodyScanner } from '../src/core/protocols/vaz-body-modules.ts';
import { _extractNegativeResponse } from '../src/core/protocols/vaz-can/codec.ts';
import { parseFrame220002 } from '../src/core/protocols/vaz-can/parsers-core.ts';
import { VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds.ts';
import { _checkNegativeResponse } from '../src/core/protocols/vaz-legacy/codec.ts';
import { VazLegacyKlineProtocol } from '../src/core/protocols/vaz-legacy-kline.ts';
import { parseRecorder2105Frame } from '../src/core/protocols/vaz-recorder.ts';
import { resumeFromNativeBackground } from '../src/core/session-native-bg.ts';
import { canUseNativeStream } from '../src/core/session-native-stream.ts';
import type { SessionInternalContext } from '../src/core/session-types.ts';
import { SpeedTestEngine } from '../src/core/speed-test.ts';
import type { ElmTransportLike } from '../src/core/types.ts';
import { VehicleProfileManager } from '../src/core/vehicle-profiles.ts';
import {
  runMikasThrottleStep1Action,
  runMikasThrottleStep2Action
} from '../src/features/actuators/mikas-store.ts';
import type { ActuatorsHost } from '../src/features/actuators/shared.ts';
import { evaluateAndStoreAdcHealth } from '../src/features/adc/store.ts';
import {
  clearAllHistoryAction,
  type DashboardLoggerHost,
  toggleLoggingAction
} from '../src/features/dashboard/logger-store.ts';
import { attachPointerDnd } from '../src/features/dashboard/pointer-dnd.ts';
import {
  openTripViewerAction,
  tripViewerData,
  tripViewerLoading
} from '../src/features/dashboard/trip-viewer-store.ts';
import {
  amtCheckResult,
  type DtcHost,
  runAmtKissPointAdaptationAction,
  runJatcoOilAgingResetAction
} from '../src/features/dtc/store.ts';
import {
  type PassportHost,
  passportSections,
  refreshEcuPassportAction,
  resetPassportFeatureState
} from '../src/features/passport/store.ts';
import { classifyManualCommand } from '../src/features/terminal/safety.ts';
import { closeModal } from '../src/state/modals.ts';
import { activeProfile, setActiveProfile } from '../src/state/session.ts';
import { customSensors } from '../src/state/telemetry.ts';
import {
  exportSettingsBackup,
  parseSettingsBackup,
  restoreSettingsBackup,
  SETTINGS_BACKUP_FORMAT
} from '../src/storage/settings-backup.ts';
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

  test('Wave 1 H1: VazCanUdsProtocol.setActuatorSetpoint enforces forceSafetyRead while regulator bus is active', async () => {
    let speedKmh = 0;
    let rpmVal = 0;
    const encodeIsoTp = (payload: Uint8Array): string => {
      const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
      const len = payload.length;
      const lines: string[] = [];
      const first = [0x10 | ((len >> 8) & 0x0f), len & 0xff, ...payload.slice(0, 6)];
      lines.push(`7E8 ${first.map(hex).join('')}`);
      let offset = 6;
      let seq = 1;
      while (offset < len) {
        const chunk = Array.from(payload.slice(offset, offset + 7));
        while (chunk.length < 7) chunk.push(0x00);
        lines.push(`7E8 ${[0x20 | (seq & 0x0f), ...chunk].map(hex).join('')}`);
        offset += 7;
        seq = (seq + 1) & 0x0f;
      }
      return lines.join('\r');
    };
    const build220001 = (): string => {
      const b = new Uint8Array(67);
      b[0] = 0x62;
      b[1] = 0x00;
      b[2] = 0x01;
      b[4] = 140;
      b[6] = 184;
      const rpmRaw = Math.round(rpmVal * 4);
      b[7] = (rpmRaw >> 8) & 0xff;
      b[8] = rpmRaw & 0xff;
      b[9] = Math.round(speedKmh / 1.25);
      return encodeIsoTp(b);
    };
    const elm = makeScriptedElm((cmd) => {
      if (cmd.startsWith('AT')) return 'OK';
      if (cmd === '220001') return build220001();
      if (cmd.startsWith('2F00')) return `7E8 046F00${cmd.slice(4, 6)}07`;
      return 'OK';
    });
    const proto = new VazCanUdsProtocol(elm);
    proto.nativeUdsActive = true;
    proto.delay = async () => {};

    expect(await proto.setActuatorSetpoint('55', 20, { keepBusConfig: true })).toBe(true);

    // Пока forceSafetyRead не передан, повторный такт удержания проходит без 220001
    const sendsBefore = elm.sent.filter((c) => c === '220001').length;
    expect(await proto.setActuatorSetpoint('55', 25, { keepBusConfig: true })).toBe(true);
    expect(elm.sent.filter((c) => c === '220001').length).toBe(sendsBefore);

    // На периодическом safety-тике с forceSafetyRead: true движение или запуск ДВС блокирует удержание
    rpmVal = 1000;
    await expect(
      proto.setActuatorSetpoint('55', 25, { keepBusConfig: true, forceSafetyRead: true })
    ).rejects.toThrow(/0 об\/мин/);

    rpmVal = 0;
    speedKmh = 20;
    await expect(
      proto.setActuatorSetpoint('42', 100, { keepBusConfig: true, forceSafetyRead: true })
    ).rejects.toThrow(/движении/);
  });

  test('Wave 1 H3: Mikas throttle calibration steps require fresh 0 km/h and 0 rpm and release active regulator', async () => {
    let step1Called = 0;
    let step2Called = 0;
    let releasedId: string | null = null;
    let freshSample: { speed: number; rpm: number } | null = { speed: 12, rpm: 0 };
    let activeReg: { key: 'idleRpm'; idHex: '42'; rawByte: number } | null = {
      key: 'idleRpm',
      idHex: '42',
      rawByte: 100
    };

    const host = {
      getElm: () => ({ isConnected: true, log: () => {} }),
      getActiveProtocol: () => ({
        startThrottleCalibrationStep1: async () => {
          step1Called += 1;
          return { phase: 'awaiting_pedal_cycle', stepIndex: 2, message: 'ok' };
        },
        finishThrottleCalibrationStep2: async () => {
          step2Called += 1;
          return { phase: 'completed', stepIndex: 3, message: 'done' };
        },
        releaseActuatorControl: async (id: string) => {
          releasedId = id;
          return true;
        }
      }),
      getM73Protocol: () => null,
      getCurrentTab: () => 'tab-actuators',
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isPollingOrShouldBeConnected: () => false,
      isOperationAborted: () => false,
      getActiveRegulator: () => activeReg,
      setActiveRegulator: (r: typeof activeReg) => {
        activeReg = r;
      },
      resetRegHoldFailCount: () => {},
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      readFresh2101ForSafety: async () => freshSample,
      showToast: () => {},
      showConfirm: async () => true
    } as unknown as ActuatorsHost;

    // 1) При движении (12 км/ч) шаг 1 заблокирован, но активный регулятор возвращён ЭБУ
    const blocked1 = await runMikasThrottleStep1Action(host);
    expect(blocked1?.phase).toBe('preconditions_failed');
    expect(step1Called).toBe(0);
    expect(releasedId).toBe('42');

    // 2) При запущенном ДВС (900 об/мин) шаг 2 заблокирован
    freshSample = { speed: 0, rpm: 900 };
    const blocked2 = await runMikasThrottleStep2Action(host);
    expect(blocked2?.phase).toBe('preconditions_failed');
    expect(step2Called).toBe(0);

    // 3) При свежих 0 км/ч и 0 об/мин оба шага разрешены
    freshSample = { speed: 0, rpm: 0 };
    const ok1 = await runMikasThrottleStep1Action(host);
    expect(ok1?.phase).toBe('awaiting_pedal_cycle');
    expect(step1Called).toBe(1);
    const ok2 = await runMikasThrottleStep2Action(host);
    expect(ok2?.phase).toBe('completed');
    expect(step2Called).toBe(1);
  });

  test('Wave 1 H4: AMT & Jatco transmission actions fail-closed when readFresh2101ForSafety fails or is missing', async () => {
    const elm = makeScriptedElm(() => 'OK');
    const alerts: string[] = [];
    amtCheckResult.value = {
      ok: true,
      canProceed: true,
      checks: [{ id: 'vehicle_stopped', label: 'Скорость', status: 'pass', detail: '0 км/ч' }],
      initialKissPoint: 12.5,
      sentCommands: []
    };

    const hostFailedRead = {
      getElm: () => elm,
      getActiveProtocol: () => ({ isInitialized: true, initEcu: async () => true }),
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isPollingOrShouldBeConnected: () => false,
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      readFresh2101ForSafety: async () => null,
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => true,
      showAlert: (m: string) => {
        alerts.push(m);
      }
    } as unknown as DtcHost;

    expect(await runAmtKissPointAdaptationAction(hostFailedRead)).toBeNull();
    expect(alerts[0]).toMatch(/0 км\/ч/i);

    const hostNoSafetyFn = {
      ...hostFailedRead,
      readFresh2101ForSafety: undefined
    } as unknown as DtcHost;
    expect(await runJatcoOilAgingResetAction(hostNoSafetyFn)).toBeNull();
    expect(alerts[1]).toMatch(/Невозможно проверить скорость/i);
    amtCheckResult.value = null;
  });

  test('Wave 1 H5: canUseNativeStream returns false once _nativeStreamUnsupported is latched', () => {
    const ctx = {
      isNativeApp: true,
      _nativeStreamUnsupported: false,
      elm: { supportsPollingStream: () => true },
      m73: {
        singleFrameSuffixSupported: true,
        _headersFallbackActive: false,
        _busConfigDirty: false,
        _regulatorBusActive: false
      },
      protocol: null,
      _needsAtSt10Restore: false,
      isActuatorBusy: false,
      _nativeBgActive: false,
      currentTab: 'tab-dashboard',
      getVisibilityState: () => 'visible',
      isObd2Mode: () => false,
      usesM73Pipeline: () => true
    } as unknown as SessionInternalContext;

    expect(canUseNativeStream(ctx)).toBe(true);
    ctx._nativeStreamUnsupported = true;
    expect(canUseNativeStream(ctx)).toBe(false);
  });

  test('Wave 1 H7: _extractNegativeResponse ignores 7F xx 78 and readRecorder220005 accepts glued 7F 22 78 + 62 00 05', async () => {
    expect(_extractNegativeResponse('7E8 03 7F 22 78', '22')).toBeNull();
    const realNeg = _extractNegativeResponse('7E8 03 7F 2F 78\r\n7E8 03 7F 2F 22', '2F');
    expect(realNeg?.nrc).toBe(0x22);

    const recorderBody = '00'.repeat(160);
    const elm = makeScriptedElm((cmd) => {
      if (cmd === '220005') return `7E8 03 7F 22 78\r\n620005${recorderBody}`;
      return 'OK';
    });
    const proto = new VazCanUdsProtocol(elm);
    proto.nativeUdsActive = true;
    const rec = await proto.readRecorder220005();
    expect(rec).toBeTruthy();
  });

  test('Wave 1 H8: evaluateAndStoreAdcHealth preserves customSensors and app-runtime passes customSensors in onAdcFrame', () => {
    const runtimeSrc = fs.readFileSync(path.join(ROOT, 'src/app-runtime.ts'), 'utf8');
    expect(runtimeSrc).toContain('{ adc: data.adc, customSensors: data.customSensors }');

    const res = evaluateAndStoreAdcHealth({
      adc: { volt: 13.8, temp: 1.2, maf: 1.0, tps: 0.5, o2: 0.45 },
      customSensors: { adcPedal1V: 0.74, adcCngRailPressV: 2.15 }
    });
    expect(res).not.toBeNull();
    expect(customSensors.value.adcPedal1V).toBe(0.74);
    expect(customSensors.value.adcCngRailPressV).toBe(2.15);
  });

  test('Wave 1 C1, C2, H10-H13: pages.yml checks and native iOS/Android concurrency invariants', () => {
    const pagesYml = fs.readFileSync(path.join(ROOT, '.github/workflows/pages.yml'), 'utf8');
    expect(pagesYml).toContain('run: npm run check');

    const swiftPlugin = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/M73BlePlugin.swift'),
      'utf8'
    );
    expect(swiftPlugin).toContain('private final class LifecycleGate');
    expect(swiftPlugin).toContain('private final class HandoffBackgroundTask');
    expect(swiftPlugin).toContain('gate.isStillBackground(myGen)');
    expect(swiftPlugin).toContain('gate.isStillForeground(myGen)');

    const ktPlugin = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/M73BlePlugin.kt'
      ),
      'utf8'
    );
    const onStopBlock = ktPlugin.slice(
      ktPlugin.indexOf('override fun handleOnStop()'),
      ktPlugin.indexOf('override fun handleOnStart()')
    );
    expect(onStopBlock).not.toContain('stopWithoutCollect()');

    const ktBle = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BleTransportManager.kt'
      ),
      'utf8'
    );
    expect(ktBle).toContain('staleNoResponseCallbacksExpected');
    expect(ktBle).toContain('writeCmdRef != null && writeCmdRef === current');

    const ktFgs = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/M73ForegroundService.kt'
      ),
      'utf8'
    );
    expect(ktFgs).toContain('private var serviceGen: Long = 0L');
    expect(ktFgs).toContain('nm?.cancel(NOTIFICATION_ID)');

    const ktPoller = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BackgroundPoller.kt'
      ),
      'utf8'
    );
    expect(ktPoller).toContain('if (shouldCloseOrphan)');
  });

  test('Wave 2 M2 & M3: parseFrame220002 requires >= 45 bytes and climate parsers decode negative evapTemp', () => {
    const tooShort = new Uint8Array(44);
    tooShort[0] = 0x62;
    tooShort[1] = 0x00;
    tooShort[2] = 0x02;
    expect(parseFrame220002(tooShort)).toBeNull();

    const valid45 = new Uint8Array(45);
    valid45[0] = 0x62;
    valid45[1] = 0x00;
    valid45[2] = 0x02;
    valid45[43] = 0x01;
    valid45[44] = 0x02; // total = 0x0102 = 258
    const parsed = parseFrame220002(valid45);
    expect(parsed?.misfires.total).toBe(258);

    // -10.0°C = -100 = 0xFF9C -> little-endian 9C FF at offset 8
    const makeClimateHex = (len: number): string => {
      const b = new Uint8Array(len);
      b[0] = 0x61;
      b[1] = 0x01;
      b[8] = 0x9c;
      b[9] = 0xff;
      return Array.from(b, (x) => x.toString(16).toUpperCase().padStart(2, '0')).join('');
    };
    const kalinaEvap = parseCcsKalina(makeClimateHex(11)).find((p) => p.id === 'evap_temp');
    const prioraEvap = parseCcsPriora(makeClimateHex(12)).find((p) => p.id === 'evap_temp');
    const hallaEvap = parseCcsHalla(makeClimateHex(34)).find((p) => p.id === 'evap_temp');
    expect(kalinaEvap?.numericValue).toBe(-10);
    expect(prioraEvap?.numericValue).toBe(-10);
    expect(hallaEvap?.numericValue).toBe(-10);
  });

  test('Wave 2 H9: _sendCanSoftwareFlowControl switches to physical TX header per ECU on 7DF and restores 7DF', async () => {
    let currentHdr = '7DF';
    const elm = makeScriptedElm((cmd) => {
      if (cmd.startsWith('AT SH ')) {
        currentHdr = cmd.slice(6).trim();
        return 'OK';
      }
      if (cmd.startsWith('AT')) return 'OK';
      if (cmd === '0103') {
        return '7E8100A430201020304\r7E9100A430205060708';
      }
      if (cmd === '300000') {
        if (currentHdr === '7E0') return '7E8210A0B0C0D000000';
        if (currentHdr === '7E1') return '7E9210E0F1011000000';
      }
      return 'NO DATA';
    });
    const proto = new Obd2Protocol(elm);
    proto.busFormat = 'CAN_11BIT';
    const raw = await proto._sendCanSoftwareFlowControl('03', 1500);
    expect(elm.sent).toContain('AT SH 7E0');
    expect(elm.sent).toContain('AT SH 7E1');
    expect(elm.sent).toContain('AT SH 7DF');
    expect(raw).toContain('7E8210A0B0C0D000000');
    expect(raw).toContain('7E9210E0F1011000000');
  });

  test('Wave 2 M7: settings-backup validates carlab_uds_did_lengths_v1 JSON and clears missing keys on restore', () => {
    const parsed = parseSettingsBackup(
      JSON.stringify({
        format: SETTINGS_BACKUP_FORMAT,
        schemaVersion: 1,
        entries: {
          carlab_active_profile_id_v1: 'vaz_m86',
          carlab_uds_did_lengths_v1: '{invalid-json'
        }
      })
    );
    expect(parsed.entries.carlab_uds_did_lengths_v1).toBeUndefined();
    expect(parsed.entries.carlab_active_profile_id_v1).toBe('vaz_m86');

    const map = new Map<string, string>([
      ['m73_euro2_mode', 'true'],
      ['unrelated_key', 'keep_me']
    ]);
    const mem = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      }
    };
    restoreSettingsBackup(parsed, mem);
    expect(map.get('carlab_active_profile_id_v1')).toBe('vaz_m86');
    expect(map.has('m73_euro2_mode')).toBe(false);
    expect(map.get('unrelated_key')).toBe('keep_me');
  });

  test('Wave 2 M9: terminal safety blocks AT CAF0 / AT CFC0 and raw framed dangerous SIDs without breaking OBD-II reads', () => {
    expect(classifyManualCommand('AT CAF0').isDangerousKwp).toBe(true);
    expect(classifyManualCommand('AT CFC 0').isDangerousKwp).toBe(true);
    expect(classifyManualCommand('AT CAF0').needsReinitAfter).toBe(true);
    expect(classifyManualCommand('03 2E F1 90').isDangerousKwp).toBe(true);
    expect(classifyManualCommand('81 10 F1 11 01').isDangerousKwp).toBe(true);

    // Обычные OBD-II / KWP чтения не должны попадать в опасные
    expect(classifyManualCommand('0104').isDangerousKwp).toBe(false);
    expect(classifyManualCommand('0110').isDangerousKwp).toBe(false);
    expect(classifyManualCommand('0111').isDangerousKwp).toBe(false);
    expect(classifyManualCommand('021101').isDangerousKwp).toBe(false);
    expect(classifyManualCommand('03').isDangerousKwp).toBe(false);
    expect(classifyManualCommand('2101').isDangerousKwp).toBe(false);
  });

  test('Wave 2 H14, H17, H18, H19: iOS connect gate, version prefix, CSP/privacy, and release.yml checks', () => {
    const swiftPlugin = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/M73BlePlugin.swift'),
      'utf8'
    );
    expect(
      swiftPlugin.match(/guard gate\.isCurrent\(myGen\) else/g)?.length ?? 0
    ).toBeGreaterThanOrEqual(4);

    const pwaUpdater = fs.readFileSync(
      path.join(ROOT, 'src/features/connection/pwa-updater.ts'),
      'utf8'
    );
    expect(pwaUpdater).toContain(".replace(/^v/i, '')");

    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain("connect-src 'self';");
    expect(indexHtml).toContain("form-action 'none';");

    const privacyHtml = fs.readFileSync(path.join(ROOT, 'public/privacy.html'), 'utf8');
    expect(privacyHtml).toContain('Content-Security-Policy');
    expect(privacyHtml).toContain('WRITE_EXTERNAL_STORAGE');

    const releaseYml = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
    expect(releaseYml).toContain('if [[ "$EVENT_NAME" == "push" || "$PUBLISH" == "true" ]]; then');
    expect(releaseYml).toContain('src/storage/settings-backup.ts');
    expect(releaseYml).toContain('scripts/trapeze.yaml');
    expect(releaseYml).toContain('git pull --rebase origin main');
  });

  test('Wave 3 C3, H16, L2, M20: symmetric NaN in MIN/MAX, codeSplitting config, and isolated modal render', () => {
    const fe = new FormulaEngine();
    expect(fe.evaluate('MIN(10, A / 0)', [5])).toBeNull();
    expect(fe.evaluate('MIN(A / 0, 10)', [5])).toBeNull();
    expect(fe.evaluate('MAX(10, A / 0)', [5])).toBeNull();
    expect(fe.evaluate('MAX(A / 0, 10)', [5])).toBeNull();
    expect(fe.evaluate('MIN(10, A)', [4])).toBe(4);
    expect(fe.evaluate('MAX(10, A)', [14])).toBe(14);

    const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
    expect(viteCfg).toContain('codeSplitting');
    expect(viteCfg).toContain('maximumFileSizeToCacheInBytes');
    expect(viteCfg).toContain("mode !== 'test'");

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.type).toBe('module');
    expect(pkg.scripts['build:native']).toBe('vite build --mode native');
  });

  test('P0 C-1: 29-bit CAN headers use AT CP <hi2> + AT SH <lo6> without failing ElmBusTracker', async () => {
    const tracker = new ElmBusTracker();
    const sent: string[] = [];
    const elm = makeScriptedElm((cmd) => {
      sent.push(cmd);
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      // Реальный ELM327 отвергает 8-символьный AT SH вопросительным знаком
      const resp = up.startsWith('ATSH') && up.slice(4).length > 6 ? '?' : 'OK';
      tracker.updateFromCommand(cmd, resp);
      return resp;
    });
    elm.state = tracker;

    const obd = new Obd2Protocol(elm, {
      id: 'can29_test',
      name: 'CAN 29-bit Test',
      protocolCode: '7',
      defaultHeader: '18DB33F1'
    });
    obd.busFormat = 'CAN_29BIT';

    await obd._ensureBusTarget('18DB33F1', '');
    await obd._ensureBusTarget('18DA10F1', '18DAF110');
    await obd._ensureBusTarget('18DA18F1', '18DAF118');

    expect(sent).toContain('AT CP 18');
    expect(sent).toContain('AT SH DB33F1');
    expect(sent).toContain('AT SH DA10F1');
    expect(sent).toContain('AT SH DA18F1');
    // Повторный AT CP 18 не шлётся зря благодаря кэшу ElmBusTracker
    expect(sent.filter((c) => c === 'AT CP 18')).toHaveLength(1);
    expect(sent.some((c) => /^AT SH [0-9A-F]{8}$/i.test(c))).toBe(false);
    expect(tracker.failedCriticalAtCmds.has('ATSH')).toBe(false);
  });

  test('P0 C-2: multi-frame KWP/ISO9141 Mode 03/07/0A DTC strips repeated SID bytes without shifting codes', () => {
    const rawMode03 = '43 01 33 03 00 04 20\r\n43 01 71 01 72 00 00';
    const parsed03 = IsoTpParser.parse(rawMode03, 'KWP', '03');
    const dtcs03 = extractStandardObdDtcs(parsed03, 'KWP', 0x43, 'Активная', true, (c) => c);
    expect(dtcs03.map((d) => d.code)).toEqual(['P0133', 'P0300', 'P0420', 'P0171', 'P0172']);

    const rawMode07 = '47 03 01 03 02 03 03\r\n47 03 04 00 00 00 00';
    const parsed07 = IsoTpParser.parse(rawMode07, 'ISO9141', '07');
    const dtcs07 = extractStandardObdDtcs(parsed07, 'ISO9141', 0x47, 'Ожидающая', false, (c) => c);
    expect(dtcs07.map((d) => d.code)).toEqual(['P0301', 'P0302', 'P0303', 'P0304']);
  });

  test('P0 H-1: positive CAN/KWP payloads containing 7F <SID> xx never trigger false NRC or MikasSecurityAccessError', () => {
    // CAN UDS 59 02 FF (DTC list) со статус-байтом 0x7F перед кодом 19 01 -> даёт байты 7F 19 01 внутри payload
    const dtcPositiveCan = '7E8 10 0B 59 02 FF 01 02 00\r\n7E8 21 7F 19 01 00 08 00 00';
    expect(_extractCanNegativeResponse(dtcPositiveCan, '19')).toBeNull();
    expect(_extractNegativeResponse(dtcPositiveCan, '19')).toBeNull();

    // CAN IOControl 6F с данными 7F 2F 22 внутри положительного кадра
    const ioPositiveCan = '7E8 06 6F 01 03 7F 2F 22';
    expect(_extractCanNegativeResponse(ioPositiveCan, '2F')).toBeNull();
    // А реальный отказ CAN 7F 2F 22 (в т.ч. после 7F 2F 78) по-прежнему распознаётся
    expect(_extractCanNegativeResponse('7E8 03 7F 2F 78\r\n7E8 03 7F 2F 22', '2F')?.nrc).toBe(0x22);

    // Микас 61 07 (100+ байт телеметрии), внутри которой случайно оказались байты 7F 21 33
    const mikasTelemetry = `6107${'00'.repeat(12)}7F2133${'00'.repeat(30)}`;
    expect(detectKwpSecurityAccessDenied(mikasTelemetry)).toBeNull();
    expect(_extractNegativeNrc(mikasTelemetry, '21')).toBeNull();
    // Реальные 7F 21 33 и 7F 21 78 + 7F 21 33 по-прежнему распознаются
    expect(detectKwpSecurityAccessDenied('7F 21 33')?.nrcHex).toBe('33');
    expect(detectKwpSecurityAccessDenied('7F 21 78 7F 21 33')?.nrcHex).toBe('33');
    expect(_extractNegativeNrc('7F 21 78 7F 21 22', '21')).toBe('22');

    // ВАЗ Legacy K-Line: положительный кадр с 7F 21 22 внутри игнорируется, а 7F 30 78 + 7F 30 22 возвращает '22'
    expect(
      _checkNegativeResponse(`6101${'00'.repeat(10)}7F2122${'00'.repeat(10)}`, '21')
    ).toBeNull();
    expect(_checkNegativeResponse('7F 30 78 7F 30 22', '30')).toBe('22');
    expect(_checkNegativeResponse('7F 30 78', '30')).toBeNull();
  });

  test('P0 H-2: resumeFromNativeBackground preserves JSONL file when page 2+ fetch fails even if page 1 checkpoint succeeds', async () => {
    const elm = makeFakeElm();
    const m73 = new ItelmaM73Protocol(elm);
    const frameBody = `6101${'00'.repeat(65)}`;
    const clearedFiles: string[] = [];
    const savedCheckpoints: number[] = [];
    const records: Array<unknown[]> = [];

    const ctx = {
      elm,
      m73,
      protocol: m73,
      isNativeApp: true,
      shouldBeConnected: true,
      _nativeBgActive: true,
      _nativeBgPendingResume: false,
      _nativeBgResumingPromise: null,
      _resumeBgRecoveryPending: false,
      peakRpm: 0,
      lastAutoSavedTrip: null,
      logger: {
        isRecording: true,
        currentTripId: 77,
        startWallTime: 1_700_000_000_000,
        records,
        lastFrameTime: 0,
        addPoint: (_p: unknown, opts: { timestampMs: number }) => {
          records.push([(opts.timestampMs - 1_700_000_000_000) / 1000]);
        },
        saveCheckpoint: async () => {
          savedCheckpoints.push(records.length);
          return { id: 77 };
        }
      },
      nativeBridge: {
        isNative: () => true,
        getPlatform: () => 'ios',
        stopBackgroundPolling: async () => ({
          sessionFile: 'bg_session_77.jsonl',
          tripId: 77,
          tripStartedAt: 1_700_000_000_000,
          hasMore: true,
          nextOffset: 1,
          frames: [{ hex: frameBody, timestampMs: 1_700_000_001_000, rttMs: 40 }],
          events: [],
          transportConnected: true
        }),
        getPendingBackgroundLog: async () => {
          throw new Error('Disk read error on page 2');
        },
        clearPendingBackgroundLog: async (file: string) => {
          clearedFiles.push(file);
        }
      },
      getActiveM73Protocol: () => m73,
      callbacks: {},
      logSys: () => {},
      delay: async () => {},
      wakeBgPause: () => {},
      dispatchDashboardFrame: () => {}
    } as unknown as SessionInternalContext;

    await resumeFromNativeBackground(ctx, { trigger: 'test_page2_fail' });

    // 1-я страница сохранена в чекпоинт, но файл НЕ удалён из-за ошибки чтения 2-й страницы
    expect(savedCheckpoints).toEqual([1]);
    expect(clearedFiles).toEqual([]);
  });

  test('P1 H-4, H-6, H-7: activeProfile updates on customPids/catalogStub, TripViewer drops closed load, passport drops stale async', async () => {
    // H-4: обновление activeProfile при изменении catalogStub / customPids без смены id/name
    setActiveProfile({
      id: 'toyota_test',
      name: 'Toyota Test',
      shortBadge: 'TOY',
      protocolType: 'obd2',
      catalogStub: true,
      customPids: []
    });
    expect(activeProfile.value.catalogStub).toBe(true);
    setActiveProfile({
      id: 'toyota_test',
      name: 'Toyota Test',
      shortBadge: 'TOY',
      protocolType: 'obd2',
      catalogStub: false,
      customPids: [{ id: 'pid1', title: 'PID 1', cmd: '2201', formula: 'A' }]
    });
    expect(activeProfile.value.catalogStub).toBe(false);
    expect(activeProfile.value.customPids?.length).toBe(1);

    // H-6: закрытие TripViewer до завершения getTrip не оставляет данные поездки в сигнале
    let resolveTrip!: (t: unknown) => void;
    const tripPromise = new Promise((r) => {
      resolveTrip = r;
    });
    const viewerHost = {
      getLogger: () => ({
        storage: {
          getTrip: () => tripPromise
        }
      })
    } as unknown as DashboardLoggerHost;
    const openP = openTripViewerAction(viewerHost, 42);
    expect(tripViewerLoading.value).toBe(true);
    closeModal('tripViewer');
    resolveTrip({
      id: 42,
      records: [
        [0, 800, 0],
        [1, 900, 10]
      ]
    });
    await openP;
    expect(tripViewerData.value).toBeNull();

    // H-7: resetPassportFeatureState отбрасывает устаревший ответ readEcuInfo
    let resolveInfo!: (v: unknown) => void;
    const infoPromise = new Promise((r) => {
      resolveInfo = r;
    });
    const passportHost: PassportHost = {
      getElm: () => null,
      getActiveProtocol: () => ({
        readEcuInfo: () => infoPromise as Promise<import('../src/core/types.ts').EcuInfo>
      }),
      isObd2Mode: () => false,
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isDisconnectingOrReconnecting: () => false,
      isPollingOrShouldBeConnected: () => false,
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      showToast: () => {},
      showConfirm: async () => false
    };
    const refreshP = refreshEcuPassportAction(passportHost);
    resetPassportFeatureState();
    resolveInfo({ firmware: 'OLD_ECU_FW' });
    await refreshP;
    expect(passportSections.value).toEqual([]);
  });

  test('P1 H-8..H-14: native iOS/Android concurrency fixes and SHA-pinned GitHub Actions', () => {
    const swiftPlugin = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/M73BlePlugin.swift'),
      'utf8'
    );
    expect(swiftPlugin).toContain('private let streamExecutor = SerialTaskExecutor()');
    expect(swiftPlugin).toContain('private let streamGate = ConnectCancellationGate()');
    expect(swiftPlugin).toContain('guard streamGate.isCurrent(myStreamGen)');

    const swiftBle = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BleTransportManager.swift'),
      'utf8'
    );
    expect(swiftBle).toContain('var waitReadyRetries: Int = 0');
    expect(swiftBle).toContain('if state.waitReadyRetries < 12');
    expect(swiftBle).toContain('state.writeType = .withResponse');

    const ktPoller = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BackgroundPoller.kt'
      ),
      'utf8'
    );
    expect(ktPoller).toContain(
      'private suspend fun canContinue(token: Long, transport: ElmTransport)'
    );
    expect(ktPoller).toContain('allowBackgroundStart = (reason != "app_background")');

    const ktBle = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BleTransportManager.kt'
      ),
      'utf8'
    );
    expect(
      ktBle.match(/staleNoResponseCallbacksExpected = \(staleNoResponseCallbacksExpected \+ 1\)/g)
        ?.length ?? 0
    ).toBeGreaterThanOrEqual(2);

    const ktPlugin = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/M73BlePlugin.kt'
      ),
      'utf8'
    );
    expect(ktPlugin).toContain('transport.disconnect(null)');
    expect(ktPlugin).toContain('sppTransport.disconnect(null)');
    expect(ktPlugin).toContain('wifiTransport.disconnect(null)');

    const ktFgs = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/M73ForegroundService.kt'
      ),
      'utf8'
    );
    expect(ktFgs).toContain(
      'shouldCancelNotification = wasActiveInstance && !startRequested && !isServiceRunning'
    );
    expect(ktFgs).toContain('allowBackgroundStart: Boolean = true');

    // H-14: все uses: в release.yml и pages.yml закреплены на 40-символьный commit SHA
    for (const wf of ['.github/workflows/release.yml', '.github/workflows/pages.yml']) {
      const content = fs.readFileSync(path.join(ROOT, wf), 'utf8');
      const usesLines = content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('uses:'));
      expect(usesLines.length).toBeGreaterThan(0);
      for (const line of usesLines) {
        expect(line, `${wf}: ${line}`).toMatch(/^uses:\s+[^@\s]+@[0-9a-f]{40}\b/);
      }
    }
  });

  test('P2 M-1..M-5: protocol safety guards, multi-ECU AT H0 framing, and VAG TP 2.0 seq/mask hardening', async () => {
    // M-1: MikasKwpProtocol.resetWithInit блокируется при RPM > 0 и для Микас 11 (не только Микас 12)
    const mikasElm = makeScriptedElm(() => 'OK');
    const mikas = new MikasKwpProtocol(mikasElm, {
      id: 'mikas_11',
      name: 'Микас 11',
      ecuFamily: 'mikas_11'
    });
    mikas.latestData.rpm = 850;
    await expect(mikas.resetWithInit()).rejects.toThrow(/заблокирован/i);

    // M-4: два ЭБУ при AT H0 с ELM_SEQ не смешиваются в одном ключе DEFAULT
    const multiEcuAtH0 = '00A\r0:490201313233\r1:343536373839\r00A\r0:490201414243\r1:444546474849';
    const parsedMulti = IsoTpParser.parse(multiEcuAtH0, 'CAN_11BIT', '09');
    expect(parsedMulti.size).toBe(2);

    // M-4: плоский 8-байтный кадр AT H0 при CAN_29BIT не обрезается как 29-bit CAN ID
    const flatCan29 = '06 41 00 BE 3F A8 13 00';
    const parsedFlat29 = IsoTpParser.parse(flatCan29, 'CAN_29BIT', '01');
    expect(parsedFlat29.get('DEFAULT')?.length).toBe(8);
    expect(parsedFlat29.get('DEFAULT')?.[1]).toBe(0x41);

    // M-5: VAG TP 2.0 отклоняет бит невалидного ID (0x10) и маскирует 11-bit CAN ID (& 0x07)
    const badVagElm = makeScriptedElm((cmd) => {
      if (cmd.startsWith('01C0')) return '201 00 D0 00 13 40 07 01';
      return 'OK';
    });
    const badVag = new VagTp20Protocol(badVagElm);
    await expect(badVag.openChannel(0x01)).rejects.toThrow(/невалидный CAN ID/i);

    // M-5: VAG TP 2.0 игнорирует ретрансляцию дубля кадра с тем же seq
    const dupVagElm = makeScriptedElm((cmd) => {
      if (cmd === '1000022101') {
        // Два кадра с одинаковым seq=0 (дубль ретрансмиссии)
        return '300 10 00 04 61 01 AA BB\r\n300 10 00 04 61 01 AA BB';
      }
      return 'OK';
    });
    const dupVag = new VagTp20Protocol(dupVagElm);
    dupVag.channelOpen = true;
    const kwpResp = await dupVag.sendKwpRequest('2101');
    expect(kwpResp ? Array.from(kwpResp) : []).toEqual([0x61, 0x01, 0xaa, 0xbb]);
  });

  test('P2 M-6..M-23 & O-2..O-5: BCM backup preservation, safe-area CSS, passive scroll, native streaming and CI', () => {
    // M-10: экспорт включает carlab_bcm_config_backups_v1, а старый бэкап без него не затирает локальный снимок
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      }
    };
    mem.set('carlab_bcm_config_backups_v1', JSON.stringify({ bcm_41: { savedAt: 1 } }));
    const exported = exportSettingsBackup(storage, 'v70.2');
    expect(exported.entries.carlab_bcm_config_backups_v1).toBeDefined();

    // Восстанавливаем старый бэкап без ключа ЦБКЭ — локальный снимок ЦБКЭ должен сохраниться
    restoreSettingsBackup(
      {
        format: SETTINGS_BACKUP_FORMAT,
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        appVersion: 'v61.8',
        entries: { m73_autorecord: '1' }
      },
      storage,
      { clearMissing: true }
    );
    expect(mem.get('carlab_bcm_config_backups_v1')).toBeDefined();
    expect(mem.get('m73_autorecord')).toBe('1');

    // M-8, M-9, O-3
    const dockCss = fs.readFileSync(path.join(ROOT, 'src/styles/dock-and-responsive.css'), 'utf8');
    expect(dockCss).not.toMatch(/env\(safe-area-inset-bottom\)/);
    const tripsCss = fs.readFileSync(path.join(ROOT, 'src/styles/trips-history.css'), 'utf8');
    expect(tripsCss).toContain('max-height: 80dvh');
    const dndTs = fs.readFileSync(path.join(ROOT, 'src/features/dashboard/pointer-dnd.ts'), 'utf8');
    expect(dndTs).toContain(
      "window.addEventListener('pointermove', onPointerMove, { passive: true })"
    );
    expect(dndTs).toContain('attachTouchScrollBlocker');

    // M-13, M-18, M-19, M-20, M-22, M-23
    const storeSwift = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BackgroundLogStore.swift'),
      'utf8'
    );
    expect(storeSwift).toContain('countExistingLinesLocked');
    expect(storeSwift).toContain('frameTypeMarker');

    const storeKt = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BackgroundLogStore.kt'
      ),
      'utf8'
    );
    expect(storeKt).toContain('val inWindow = totalFramesSeen >= safeOffset');

    const audioSwift = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/SilentAudioKeeper.swift'),
      'utf8'
    );
    expect(audioSwift).toContain('guard shouldBeActive, !isInterrupted else');
    expect(audioSwift).toContain('AVAudioSessionRouteChangeReasonKey');

    const shareSwift = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/FileShareHelper.swift'),
      'utf8'
    );
    expect(shareSwift).not.toContain('DispatchQueue.global(qos: .userInitiated).async');

    const sppKt = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BluetoothSppTransportManager.kt'
      ),
      'utf8'
    );
    expect(sppKt).toContain('b == 0x3E.toByte()');

    const wifiKt = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/WifiTcpTransportManager.kt'
      ),
      'utf8'
    );
    expect(wifiKt).toContain('parseNumericIpv4');

    const releaseYml = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
    expect(releaseYml).toContain('PlistBuddy');
    expect(releaseYml).toMatch(
      /ANDROID_KEYSTORE_BASE64:-.*&&.*ANDROID_KEYSTORE_PASSWORD:-.*&&.*ANDROID_KEY_ALIAS:-/
    );
  });

  test('O-1..O-5: lazy splitting, unified CAN codec, fast CAN init cache, iOS single main hop, CI SPM cache & maskable PWA icon', async () => {
    // O-1: vaz.ts не тянет VazBodyScanner, App.tsx использует createLazyComponent
    const vazSrc = fs.readFileSync(path.join(ROOT, 'src/core/protocols/vaz.ts'), 'utf8');
    expect(vazSrc).not.toContain("from './vaz-body-modules'");
    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('createLazyComponent');
    expect(appSrc).toContain("import('./features/dtc/DtcTab')");

    // O-2: DashboardTab размонтирует контент вне активной вкладки, AllSensorsModal троттлит обновления
    const dashSrc = fs.readFileSync(
      path.join(ROOT, 'src/features/dashboard/DashboardTab.tsx'),
      'utf8'
    );
    expect(dashSrc).toContain('isActive ? <DashboardTabContent');
    const allSensorsSrc = fs.readFileSync(
      path.join(ROOT, 'src/features/dashboard/AllSensorsModal.tsx'),
      'utf8'
    );
    expect(allSensorsSrc).toContain('ALL_SENSORS_RENDER_THROTTLE_MS');

    // O-4: Единый CAN кодек (extractCanPayload / extractCanNegativeResponse)
    const p = extractCanPayload('7E8 05 62 00 91 49 34', '22', 0x62, {
      sub1: 0x00,
      sub2: 0x91,
      preferredRxId: '7E8'
    });
    expect(p).not.toBeNull();
    expect(Array.from(p ?? [])).toEqual([0x62, 0x00, 0x91, 0x49, 0x34]);
    expect(extractCanNegativeResponse('7E8 03 7F 22 31', '22')?.nrc).toBe(0x31);
    expect(extractCanNegativeResponse('7E8 06 62 00 01 7F 22 31', '22')).toBeNull();

    // O-4: Ускорение CAN-подключения ВАЗ — VazCanUdsProtocol не дублирует AT SP 6 / AT FCSH после _tryCanIdent()
    const sentCmds: string[] = [];
    const canElm = makeScriptedElm((cmd) => {
      const norm = cmd.replace(/\s+/g, '').toUpperCase();
      sentCmds.push(norm);
      if (norm === '220091') {
        // I765BH03 (М86 CAN)
        return '7E8 10 0B 62 00 91 49 37 36\n7E8 21 35 42 48 30 33 00 00';
      }
      if (norm === '220001') {
        return [
          '7E8 10 24 62 00 01 00 00 00',
          '7E8 21 00 00 00 00 00 00 00',
          '7E8 22 00 00 00 00 00 00 00',
          '7E8 23 00 00 00 00 00 00 00',
          '7E8 24 00 00 00 00 00 00 00',
          '7E8 25 00 00 00 00 00 00 00'
        ].join('\n');
      }
      return 'OK';
    });
    const vaz = new VazExtendedProtocol(canElm, {
      id: 'vaz_m86',
      name: 'ВАЗ М86',
      ecuFamily: 'vaz_m86'
    });
    vaz.delay = async () => {};
    await vaz.initEcu();
    expect(sentCmds.filter((c) => c === 'ATSP6').length).toBe(1);
    expect(sentCmds.filter((c) => c === 'ATFCSH7E0').length).toBe(1);

    // O-5: Устранён двойной DispatchQueue.main.async в BleTransportManager.swift, добавлен SwiftPM cache и maskable иконка PWA
    const bleSwift = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BleTransportManager.swift'),
      'utf8'
    );
    expect(bleSwift).not.toContain('DispatchQueue.main.async');
    const releaseYmlSrc = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
    expect(releaseYmlSrc).toContain('-clonedSourcePackagesDirPath build/SourcePackages');
    expect(releaseYmlSrc).toContain('ios-spm-');
    const manifestJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public/manifest.json'), 'utf8')
    ) as { icons: Array<{ src: string; purpose?: string }> };
    const maskableIcon = manifestJson.icons.find((i) => i.purpose === 'maskable');
    expect(maskableIcon).toBeDefined();
    expect(fs.existsSync(path.join(ROOT, 'public', maskableIcon?.src || ''))).toBe(true);
  });
});
