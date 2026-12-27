import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { h, render } from 'preact';
import { afterEach, describe, expect, test } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import {
  bytesToAscii,
  bytesToHex,
  cleanElmHex,
  extractUdsNrcFromText,
  formatDtc2Bytes,
  hexToBytes,
  s16beBytes,
  s16leBytes
} from '../src/core/protocols/hex-utils.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { _parseKwpDtcs } from '../src/core/protocols/vaz-body/codec.ts';
import { resumeFromNativeBackground } from '../src/core/session-native-bg.ts';
import type { SessionInternalContext } from '../src/core/session-types.ts';
import { AdcTab } from '../src/features/adc/AdcTab.tsx';
import type { AdcHost } from '../src/features/adc/store.ts';
import { NavbarHeader } from '../src/features/connection/NavbarHeader.tsx';
import type { ConnectionHost } from '../src/features/connection/store.ts';
import {
  allSensorsVisibleIds,
  setAllSensorsVisibleIds,
  setWidgetGalleryTab
} from '../src/features/dashboard/all-sensors-store.ts';
import { OscilloscopeModal } from '../src/features/dashboard/OscilloscopeModal.tsx';
import { oscEngine } from '../src/features/dashboard/osc-engine.ts';
import { WidgetGalleryModal } from '../src/features/dashboard/WidgetGalleryModal.tsx';
import { SpeedTestModal } from '../src/features/speed-test/SpeedTestModal.tsx';
import { closeAllModals, openModal } from '../src/state/modals.ts';
import { pollHzText, setActiveTab, setCapabilities, setPollHz } from '../src/state/session.ts';
import {
  customSensors,
  resetTelemetryState,
  updateAdc,
  updateTelemetry
} from '../src/state/telemetry.ts';
import { IndexedDbClient } from '../src/storage/indexed-db.ts';
import { makeFakeElm } from './helpers/test-env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

interface MiniNode {
  nodeType: number;
  tagName?: string;
  namespaceURI?: string;
  data?: string;
  parentNode: MiniNode | null;
  childNodes: MiniNode[];
  attributes: Record<string, string>;
  listeners: Record<string, Set<(ev: unknown) => void>>;
  style: Record<string, string>;
  className: string;
  firstChild: MiniNode | null;
  nextSibling: MiniNode | null;
  textContent: string;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  appendChild(child: MiniNode): MiniNode;
  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode;
  removeChild(child: MiniNode): MiniNode;
  remove(): void;
  querySelectorAll(predicate: (n: MiniNode) => boolean): MiniNode[];
}

function createMiniDom() {
  const makeNode = (nodeType: number, tagName?: string, namespaceURI?: string): MiniNode => {
    const node: MiniNode = {
      nodeType,
      tagName,
      namespaceURI,
      data: nodeType === 3 ? '' : undefined,
      parentNode: null,
      childNodes: [],
      attributes: {},
      listeners: {},
      style: {},
      get className() {
        return this.attributes.class || '';
      },
      set className(v: string) {
        this.attributes.class = String(v ?? '');
      },
      get firstChild() {
        return this.childNodes[0] ?? null;
      },
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
      },
      get textContent() {
        if (this.nodeType === 3) return this.data || '';
        return this.childNodes.map((c) => c.textContent).join('');
      },
      set textContent(v: string) {
        if (this.nodeType === 3) {
          this.data = String(v ?? '');
          return;
        }
        this.childNodes = [];
        if (v) this.appendChild(makeText(String(v)));
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return name in this.attributes ? this.attributes[name] : null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = new Set();
        this.listeners[type].add(fn);
      },
      removeEventListener(type, fn) {
        this.listeners[type]?.delete(fn);
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        if (!ref) {
          this.childNodes.push(child);
          return child;
        }
        const idx = this.childNodes.indexOf(ref);
        if (idx < 0) this.childNodes.push(child);
        else this.childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      querySelectorAll(predicate) {
        const out: MiniNode[] = [];
        const walk = (n: MiniNode) => {
          if (predicate(n)) out.push(n);
          for (const c of n.childNodes) walk(c);
        };
        walk(this);
        return out;
      }
    };
    return node;
  };

  const makeText = (txt: string): MiniNode => {
    const t = makeNode(3);
    t.data = String(txt ?? '');
    return t;
  };

  const doc = {
    createElement: (tag: string) => makeNode(1, tag.toUpperCase()),
    createElementNS: (ns: string, tag: string) => makeNode(1, tag, ns),
    createTextNode: (txt: string) => makeText(txt),
    createComment: (txt: string) => {
      const c = makeNode(8);
      c.data = txt;
      return c;
    }
  };
  const root = makeNode(1, 'DIV');
  return { doc, root };
}

class TestIdbClient extends IndexedDbClient {
  upgradeCount = 0;
  protected _onUpgradeNeeded(_db: IDBDatabase): void {
    this.upgradeCount += 1;
  }
}

describe('UI component render & isolation tests (Wave 3 & 4)', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevIndexedDb = (globalThis as Record<string, unknown>).indexedDB;

  afterEach(() => {
    closeAllModals();
    setActiveTab('tab-dashboard');
    resetTelemetryState();
    setAllSensorsVisibleIds([]);
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
    if (prevIndexedDb === undefined) {
      delete (globalThis as Record<string, unknown>).indexedDB;
    } else {
      (globalThis as Record<string, unknown>).indexedDB = prevIndexedDb;
    }
  });

  test('WidgetGalleryModal (with All Sensors tab), OscilloscopeModal, and SpeedTestModal do not render heavy body while closed', async () => {
    const { doc, root } = createMiniDom();
    (globalThis as Record<string, unknown>).document = doc;
    closeAllModals();
    setWidgetGalleryTab('widgets');

    render(
      h('div', null, [
        h(WidgetGalleryModal, null),
        h(OscilloscopeModal, { engine: oscEngine }),
        h(SpeedTestModal, null)
      ]),
      root as unknown as Element
    );

    // Пока модалки закрыты — внутри backdrop нет содержимого .glass-modal
    const closedSheets = root.querySelectorAll((n) => (n.className || '').includes('glass-modal'));
    expect(closedSheets.length).toBe(0);

    // Открываем WidgetGalleryModal на вкладке «Виджеты» — показывается каталог, без живого списка
    openModal('widgetGallery');
    render(h(WidgetGalleryModal, null), root as unknown as Element);
    expect(root.querySelectorAll((n) => n.attributes.id === 'gallerySearchInput').length).toBe(1);
    expect(root.querySelectorAll((n) => n.attributes.id === 'allSensorsSearchInput').length).toBe(
      0
    );

    // Переключаемся на вкладку «Все датчики» — появляется таблица и поиск
    setAllSensorsVisibleIds(['rpm']);
    setWidgetGalleryTab('sensors');
    updateTelemetry({ rpm: 850, temp: 90 });
    render(h(WidgetGalleryModal, null), root as unknown as Element);
    const openSearch = root.querySelectorAll((n) => n.attributes.id === 'allSensorsSearchInput');
    expect(openSearch.length).toBe(1);

    // Закрытие WidgetGalleryModal очищает видимые ID через cleanup эффекта (в Node Preact flush = 100 мс)
    closeAllModals();
    render(h(WidgetGalleryModal, null), root as unknown as Element);
    await new Promise((r) => setTimeout(r, 130));
    expect(allSensorsVisibleIds.value).toEqual([]);
    setWidgetGalleryTab('widgets');

    // Открываем OscilloscopeModal — появляются селект и HUD
    openModal('oscilloscope');
    render(h(OscilloscopeModal, { engine: oscEngine }), root as unknown as Element);
    expect(root.querySelectorAll((n) => n.attributes.id === 'oscChannelSelect').length).toBe(1);
    expect(root.querySelectorAll((n) => n.attributes.id === 'oscHudCurr').length).toBe(1);

    // Открываем SpeedTestModal — появляется живая скорость
    openModal('speedTest');
    render(h(SpeedTestModal, null), root as unknown as Element);
    expect(root.querySelectorAll((n) => n.attributes.id === 'speedTestLiveSpeed').length).toBe(1);
  });

  test('AdcTab renders nothing when inactive and renders ADC + extended channels when active', () => {
    const { doc, root } = createMiniDom();
    (globalThis as Record<string, unknown>).document = doc;
    setCapabilities({ adc: true });

    const host: AdcHost = {
      getLatestFrame2101: () => ({ latestData: null, lastFrame2101At: null, latestAdc: null }),
      getAdcProfile: () => 'vaz_can_uds',
      isCanAdcBus: () => true,
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    };

    // На вкладке dashboard AdcTab не монтирует контент
    setActiveTab('tab-dashboard');
    render(h(AdcTab, { host }), root as unknown as Element);
    expect(root.childNodes.length).toBe(0);

    // На вкладке tab-adc рендерит и обновляет расширенные каналы customSensors
    setActiveTab('tab-adc');
    updateAdc({
      adc: { volt: 14.1, temp: 1.1, maf: 1.02, tps: 0.52, o2: 0.45 },
      customSensors: { adcPedal1V: 0.78 }
    });
    render(h(AdcTab, { host }), root as unknown as Element);
    expect(root.textContent).toContain('0.78');
    expect(customSensors.value.adcPedal1V).toBe(0.78);
  });

  test('NavbarHeader renders brand, APP_VERSION, and live PollHzPill', () => {
    const { doc, root } = createMiniDom();
    (globalThis as Record<string, unknown>).document = doc;

    const host = {
      openVehicleProfileModal: () => {},
      openSpeedTestModal: () => {},
      toggleDashboardEditMode: () => {},
      toggleConnection: async () => {},
      isNativeApp: () => false
    } as unknown as ConnectionHost;

    setPollHz(14.5);
    render(h(NavbarHeader, { host, isEditMode: false }), root as unknown as Element);
    expect(root.textContent).toContain('CarLab');
    const hzEl = root.querySelectorAll((n) => n.attributes.id === 'hzValue')[0];
    expect(hzEl?.textContent).toBe(pollHzText.value);
    expect(hzEl?.textContent).toBe('14.5');
    expect(root.querySelectorAll((n) => n.attributes.id === 'btnAllSensors')).toHaveLength(0);
  });
});

describe('IndexedDbClient unit tests (Wave 4)', () => {
  const prevIndexedDb = (globalThis as Record<string, unknown>).indexedDB;

  afterEach(() => {
    if (prevIndexedDb === undefined) {
      delete (globalThis as Record<string, unknown>).indexedDB;
    } else {
      (globalThis as Record<string, unknown>).indexedDB = prevIndexedDb;
    }
  });

  test('handles upgrade, onversionchange close, InvalidStateError auto-retry, onblocked timeout, and serialized writes', async () => {
    let openCalls = 0;
    let shouldBlockNext = false;

    const makeFakeDb = (id: number): IDBDatabase => {
      const fake = {
        id,
        closed: false,
        onclose: null as (() => void) | null,
        onversionchange: null as (() => void) | null,
        close() {
          this.closed = true;
        }
      };
      return fake as unknown as IDBDatabase;
    };

    (globalThis as Record<string, unknown>).indexedDB = {
      open() {
        openCalls += 1;
        const req: Record<string, unknown> = {
          result: null,
          transaction: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null
        };
        queueMicrotask(() => {
          if (shouldBlockNext) {
            (req.onblocked as (() => void) | null)?.();
            return;
          }
          const db = makeFakeDb(openCalls);
          req.result = db;
          if (openCalls === 1) {
            (req.onupgradeneeded as ((e: unknown) => void) | null)?.({ target: req });
          }
          (req.onsuccess as ((e: unknown) => void) | null)?.({ target: req });
        });
        return req;
      }
    };

    const client = new TestIdbClient('test_db', 1, {
      blockedTimeoutMs: 25,
      blockedErrorMessage: 'DB_BLOCKED_TEST'
    });

    // 1) Успешное открытие и кэширование
    const db1 = await client._openDb();
    expect(client.upgradeCount).toBe(1);
    expect(await client._openDb()).toBe(db1);
    expect(openCalls).toBe(1);

    // 2) Авторетрай _withDb при InvalidStateError
    let attempts = 0;
    const res = await client._withDb(async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('connection is closing');
        err.name = 'InvalidStateError';
        throw err;
      }
      return 'recovered';
    });
    expect(res).toBe('recovered');
    expect(attempts).toBe(2);
    expect(openCalls).toBe(2);

    // 3) Закрытие по onversionchange сбрасывает кэш db
    const curDb = client.db as unknown as { onversionchange?: () => void };
    curDb.onversionchange?.();
    expect(client.db).toBeNull();

    // 4) Таймаут onblocked
    shouldBlockNext = true;
    await expect(client._openDb()).rejects.toThrow('DB_BLOCKED_TEST');
    shouldBlockNext = false;

    // 5) Последовательная очередь _enqueueWrite
    const order: number[] = [];
    const p1 = client._enqueueWrite(async () => {
      await new Promise((r) => setTimeout(r, 15));
      order.push(1);
      return 'a';
    });
    const p2 = client._enqueueWrite(async () => {
      order.push(2);
      return 'b';
    });
    expect(await Promise.all([p1, p2])).toEqual(['a', 'b']);
    expect(order).toEqual([1, 2]);
  });
});

describe('Wave 4 protocol utils, L3/L4 fixes, and paginated BG log import', () => {
  test('hex-utils, L3 2-byte KWP DTC count cap, and L4 11/29-bit open CAN mask', () => {
    expect(cleanElmHex('SEARCHING...\r\n62 00 01 OK >')).toBe('620001');
    expect(bytesToHex(hexToBytes('620001'))).toBe('620001');
    expect(bytesToAscii(new Uint8Array([0x41, 0x42, 0x00, 0x43]))).toBe('ABC');
    expect(s16beBytes(0xff, 0x9c)).toBe(-100);
    expect(s16leBytes(0x9c, 0xff)).toBe(-100);
    expect(formatDtc2Bytes(0x01, 0x02)).toBe('P0102');
    expect(extractUdsNrcFromText('7F 22 78 7F 22 31', '22')?.nrc).toBe(0x31);
    expect(extractUdsNrcFromText('7F 22 78', '22')).toBeNull();

    // L3: 2-байтный fallback KWP DTC не захватывает лишние хвостовые байты сверх count=1
    const dtcs = _parseKwpDtcs('58 01 05 00 03 00', 'ABS', (c) => c);
    expect(dtcs?.length).toBe(1);
    expect(dtcs?.[0].code).toBe('P0500');

    // L4: isOpenCanMask различает 11-bit (000) и 29-bit (00000000)
    const tracker = new ElmBusTracker();
    tracker.updateFromCommand('AT CM 000', 'OK');
    expect(tracker.isOpenCanMask(false)).toBe(true);
    expect(tracker.isOpenCanMask(true)).toBe(false);
    tracker.updateFromCommand('AT CM 00000000', 'OK');
    expect(tracker.isOpenCanMask(true)).toBe(true);
    expect(tracker.isOpenCanMask(false)).toBe(false);
  });

  test('C5: resumeFromNativeBackground imports multi-page background session via getPendingBackgroundLog', async () => {
    const elm = makeFakeElm();
    const m73 = new ItelmaM73Protocol(elm);
    const frameBody = `6101${'00'.repeat(65)}`;
    const pageCalls: Array<Record<string, unknown>> = [];
    const addedPoints: number[] = [];

    const ctx = {
      elm,
      m73,
      protocol: m73,
      isNativeApp: true,
      nativePlatform: 'ios',
      shouldBeConnected: true,
      isReconnecting: false,
      connecting: false,
      userExplicitDisconnect: false,
      isActuatorBusy: false,
      activeRegulator: null,
      _terminalDirtySession: false,
      _nativeBgActive: true,
      _nativeBgPendingResume: true,
      peakRpm: 0,
      lastAutoSavedTrip: null,
      logger: {
        isRecording: true,
        currentTripId: 1001,
        startWallTime: 1000,
        lastFrameTime: 0,
        records: [] as unknown[],
        addPoint: (_p: unknown, opts?: { timestampMs?: number }) => {
          addedPoints.push(opts?.timestampMs ?? 0);
          ctx.logger.records.push([((opts?.timestampMs ?? 1000) - 1000) / 1000]);
        },
        saveCheckpoint: async () => ({ id: 1001, pointCount: ctx.logger.records.length, maxRpm: 0 })
      },
      nativeBridge: {
        isNative: () => true,
        getPlatform: () => 'ios',
        setAudioKeepAlive: async () => {},
        configureBackgroundPolling: async () => {},
        startBackgroundPolling: async () => {},
        stopBackgroundPolling: async () => ({
          sessionFile: 'bg_1001.jsonl',
          tripId: 1001,
          tripStartedAt: 1000,
          frames: [{ timestampMs: 1100, rttMs: 30, hex: frameBody }],
          events: [],
          totalFrames: 2,
          hasMore: true,
          nextOffset: 1,
          transportConnected: true
        }),
        getPendingBackgroundLog: async (opts?: Record<string, unknown>) => {
          pageCalls.push(opts || {});
          return {
            hasPending: true,
            sessionFile: 'bg_1001.jsonl',
            tripId: 1001,
            tripStartedAt: 1000,
            frames: [{ timestampMs: 1200, rttMs: 32, hex: frameBody }],
            events: [],
            totalFrames: 2,
            hasMore: false,
            nextOffset: 2
          };
        },
        clearPendingBackgroundLog: async () => {}
      },
      callbacks: {},
      getVisibilityState: () => 'visible',
      delay: async () => {},
      getActiveProtocol: () => m73,
      isObd2Mode: () => false,
      usesM73Pipeline: () => true,
      logSys: () => {},
      clearActiveRegulatorLocal: () => {},
      dispatchDashboardFrame: () => {},
      syncNativeBgConfig: async () => {},
      wakeBgPause: () => {},
      performSilentReconnect: async () => {}
    } as unknown as SessionInternalContext;

    await resumeFromNativeBackground(ctx);
    expect(pageCalls.length).toBe(1);
    expect(pageCalls[0].sessionFile).toBe('bg_1001.jsonl');
    expect(pageCalls[0].offset).toBe(1);
    expect(addedPoints).toEqual([1100, 1200]);
  });

  test('C5, C6, M11, M13-M15, M17: native Swift & Kotlin pagination, rotation, and transport invariants', () => {
    const swiftStore = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/BackgroundLogStore.swift'),
      'utf8'
    );
    expect(swiftStore).toContain('func readSessionPage(');
    expect(swiftStore).toContain('pruneOldSessionsLocked');
    expect(swiftStore).toContain('tail.first != 0x0A');

    const swiftPlugin = fs.readFileSync(
      path.join(ROOT, 'native/m73-ble-plugin/ios/Sources/M73BlePlugin/M73BlePlugin.swift'),
      'utf8'
    );
    expect(swiftPlugin).toContain('DispatchQueue.main.async');
    expect(swiftPlugin).toContain('maxInlineFrames');

    const swiftWifi = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/ios/Sources/M73BlePlugin/WifiTcpTransportManager.swift'
      ),
      'utf8'
    );
    expect(swiftWifi).toContain('prohibitedInterfaceTypes = [.cellular]');

    const ktStore = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BackgroundLogStore.kt'
      ),
      'utf8'
    );
    expect(ktStore).toContain('fun readSessionPage(');
    expect(ktStore).toContain('pruneOldSessionsLocked');
    expect(ktStore).toContain('needsLeadingNewline');

    const ktSpp = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/BluetoothSppTransportManager.kt'
      ),
      'utf8'
    );
    expect(ktSpp).toContain('if (left <= 0) return 0');

    const ktWifi = fs.readFileSync(
      path.join(
        ROOT,
        'native/m73-ble-plugin/android/src/main/java/io/github/weissvv/carlab/ble/WifiTcpTransportManager.kt'
      ),
      'utf8'
    );
    expect(ktWifi).toContain('targetNetwork.getByName(cleanHost)');
  });
});
