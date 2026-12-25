import { h, render } from 'preact';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type PrioraMdvState,
  VazBodyFrameParsers,
  VazBodyScanner
} from '../src/core/protocols/vaz-body-modules';
import {
  bodyActiveModuleId,
  bodyLiveData,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  closeBodyModuleDetailsAction,
  type DtcHost,
  PrioraBcmVisualPanel,
  resetDtcFeatureState,
  runBodyModuleActuatorAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction
} from '../src/features/dtc/index';
import { activeTab, setActiveTab, setConnectionState } from '../src/state/session';

function makePriora2101Hex(overrides: Partial<Record<number, number>> = {}): string {
  const frame = new Uint8Array(18);
  frame[0] = 0x61;
  frame[1] = 0x01;
  frame[16] = 176; // d[14] = 176 -> 14.0 V
  for (const [idxStr, val] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    if (Number.isInteger(idx) && idx >= 0 && idx < 16 && typeof val === 'number') {
      frame[idx + 2] = val & 0xff;
    }
  }
  return Array.from(frame, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
}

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
  dispatchEvent(type: string, payload?: Record<string, unknown>): void;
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
        } else {
          this.childNodes = [];
          if (v) this.appendChild(createTextNode(String(v)));
        }
      },
      setAttribute(name: string, value: string) {
        this.attributes[name] = String(value);
      },
      getAttribute(name: string) {
        return name in this.attributes ? this.attributes[name] : null;
      },
      removeAttribute(name: string) {
        delete this.attributes[name];
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (!this.listeners[type]) this.listeners[type] = new Set();
        this.listeners[type].add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        this.listeners[type]?.delete(fn);
      },
      appendChild(child: MiniNode) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      },
      insertBefore(child: MiniNode, ref: MiniNode | null) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        if (!ref) {
          this.childNodes.push(child);
          return child;
        }
        const idx = this.childNodes.indexOf(ref);
        if (idx === -1) this.childNodes.push(child);
        else this.childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child: MiniNode) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.removeChild(this);
        }
      },
      dispatchEvent(type: string, payload: Record<string, unknown> = {}) {
        const ev = {
          type,
          target: this,
          currentTarget: this,
          preventDefault: () => {},
          ...payload
        };
        for (const fn of this.listeners[type] || []) {
          fn.call(this, ev);
        }
      },
      querySelectorAll(predicate: (n: MiniNode) => boolean) {
        const found: MiniNode[] = [];
        const walk = (cur: MiniNode) => {
          for (const child of cur.childNodes) {
            if (predicate(child)) found.push(child);
            walk(child);
          }
        };
        walk(this);
        return found;
      }
    };
    return node;
  };

  const createTextNode = (text: string): MiniNode => {
    const n = makeNode(3);
    n.data = text;
    return n;
  };

  const doc = {
    createElement: (tag: string) => makeNode(1, tag.toUpperCase()),
    createElementNS: (ns: string, tag: string) => makeNode(1, tag.toUpperCase(), ns),
    createTextNode
  };

  return { doc, root: doc.createElement('div') };
}

function makeMockDtcHost(opts?: {
  onSend?: (cmd: string) => Promise<string> | string;
  confirmResult?: boolean;
}) {
  let busy = false;
  const elm = {
    isConnected: true,
    log: () => {},
    send: async (cmd: string) => {
      if (opts?.onSend) return await opts.onSend(cmd);
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === 'ATFI') return 'BUS INIT: OK';
      if (up === '2101') return makePriora2101Hex({ 0: 0x01, 4: 0x02 });
      if (up.startsWith('31')) return `71${up.slice(2, 4)}`;
      if (up.startsWith('32')) return `72${up.slice(2, 4)}`;
      return 'OK';
    }
  };
  const host = {
    getElm: () => elm,
    getActiveProtocol: () => ({
      initEcu: async () => true,
      readDtcCodes: async () => [],
      clearDtcCodes: async () => true
    }),
    isEcuChannelReady: () => true,
    isActuatorBusy: () => busy,
    isDisconnectingOrReconnecting: () => false,
    isPollingOrShouldBeConnected: () => false,
    beginBusyOperation: () => {
      busy = true;
    },
    stopPolling: async () => {},
    finishBusy: async () => {
      busy = false;
    },
    readFresh2101ForSafety: async () => ({ speed: 0, rpm: 0 }),
    updateDockDtcBadge: () => {},
    openEcuPassportModal: () => {},
    logSys: () => {},
    showToast: () => {},
    showConfirm: async () => opts?.confirmResult ?? true,
    showAlert: () => {}
  } as unknown as DtcHost;

  return { host, elm };
}

afterEach(() => {
  stopBodyModuleLivePollAction();
  resetDtcFeatureState();
  setConnectionState('disconnected');
  setActiveTab('tab-dashboard');
  vi.useRealTimers();
});

describe('Priora BCM (bcm_41) MDV parser & actuators', () => {
  test('parseBcmPrioraMdvButtons decodes every single bit of all 16 MDV buttons and door switches', () => {
    const bitCases: ReadonlyArray<{
      byteIdx: number;
      mask: number;
      key: keyof PrioraMdvState;
    }> = [
      // d[5]: mirror joystick (0..3) + L/R selector (4..5)
      { byteIdx: 5, mask: 0x40, key: 'mirrorLeft' },
      { byteIdx: 5, mask: 0x80, key: 'mirrorRight' },
      { byteIdx: 5, mask: 0x10, key: 'mirrorUp' },
      { byteIdx: 5, mask: 0x20, key: 'mirrorDown' },
      { byteIdx: 5, mask: 0x01, key: 'mirrorSelectLeft' },
      { byteIdx: 5, mask: 0x02, key: 'mirrorSelectRight' },
      // d[4]: 4 dual window switches (6..13)
      { byteIdx: 4, mask: 0x02, key: 'winFlUp' },
      { byteIdx: 4, mask: 0x01, key: 'winFlDown' },
      { byteIdx: 4, mask: 0x08, key: 'winFrUp' },
      { byteIdx: 4, mask: 0x04, key: 'winFrDown' },
      { byteIdx: 4, mask: 0x20, key: 'winRlUp' },
      { byteIdx: 4, mask: 0x10, key: 'winRlDown' },
      { byteIdx: 4, mask: 0x80, key: 'winRrUp' },
      { byteIdx: 4, mask: 0x40, key: 'winRrDown' },
      // d[3]: central lock (14) + rear window lock (15)
      { byteIdx: 3, mask: 0x04, key: 'centralLock' },
      { byteIdx: 3, mask: 0x08, key: 'rearWindowLock' },
      // d[0]: ignition, doors, hood, trunk, driver lock
      { byteIdx: 0, mask: 0x01, key: 'ignition' },
      { byteIdx: 0, mask: 0x02, key: 'doorDriver' },
      { byteIdx: 0, mask: 0x04, key: 'doorPass' },
      { byteIdx: 0, mask: 0x08, key: 'doorRear' },
      { byteIdx: 0, mask: 0x10, key: 'hood' },
      { byteIdx: 0, mask: 0x20, key: 'trunk' },
      { byteIdx: 0, mask: 0x80, key: 'driverLockUnlocked' }
    ];

    const empty = VazBodyFrameParsers.parseBcmPrioraMdvButtons(makePriora2101Hex());
    expect(empty).not.toBeNull();
    for (const c of bitCases) {
      expect(empty?.[c.key]).toBe(false);
    }

    for (const c of bitCases) {
      const parsed = VazBodyFrameParsers.parseBcmPrioraMdvButtons(
        makePriora2101Hex({ [c.byteIdx]: c.mask })
      );
      expect(parsed).not.toBeNull();
      for (const other of bitCases) {
        expect(parsed?.[other.key]).toBe(other.key === c.key);
      }
    }
  });

  test('parseBcmPrioraMdvButtons returns null on short, empty, or corrupted frames and accepts minimal 8-byte payload', () => {
    expect(VazBodyFrameParsers.parseBcmPrioraMdvButtons('')).toBeNull();
    expect(VazBodyFrameParsers.parseBcmPrioraMdvButtons('NO DATA')).toBeNull();
    expect(VazBodyFrameParsers.parseBcmPrioraMdvButtons('7F2112')).toBeNull();
    // 7 bytes total (only 5 data bytes after 61 01 -> missing d[5])
    expect(VazBodyFrameParsers.parseBcmPrioraMdvButtons('61 01 01 00 00 04 02')).toBeNull();
    // Exact minimal 8 bytes (61 01 + d[0]..d[5]) with spaces and lowercase
    const minimal = VazBodyFrameParsers.parseBcmPrioraMdvButtons('61 01 23 00 00 0c a5 f3');
    expect(minimal).not.toBeNull();
    expect(minimal?.ignition).toBe(true);
    expect(minimal?.doorDriver).toBe(true);
    expect(minimal?.trunk).toBe(true);
    expect(minimal?.centralLock).toBe(true);
    expect(minimal?.rearWindowLock).toBe(true);
    expect(minimal?.mirrorSelectLeft).toBe(true);
    expect(minimal?.mirrorSelectRight).toBe(true);
    expect(minimal?.mirrorLeft).toBe(true);
    expect(minimal?.mirrorRight).toBe(true);
  });

  test('bcm_41 catalog includes rear windows and siren and readBodyModuleParams attaches prioraMdv', async () => {
    const mod = VazBodyScanner.getModuleById('bcm_41');
    expect(mod).toBeDefined();
    const ids = new Set(mod?.actuators.map((a) => a.id));
    expect(ids.has('bcm_priora_win_rl_up')).toBe(true);
    expect(ids.has('bcm_priora_win_rl_down')).toBe(true);
    expect(ids.has('bcm_priora_win_rr_up')).toBe(true);
    expect(ids.has('bcm_priora_win_rr_down')).toBe(true);
    expect(ids.has('bcm_priora_siren')).toBe(true);

    const { elm } = makeMockDtcHost({
      onSend: (cmd) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up === 'ATFI') return 'BUS INIT: OK';
        if (up === '2101') return makePriora2101Hex({ 0: 0x03, 3: 0x04, 4: 0x20, 5: 0x41 });
        return 'OK';
      }
    });
    const live = await VazBodyScanner.readBodyModuleParams(elm, 'bcm_41');
    expect(live.prioraMdv).toBeDefined();
    expect(live.prioraMdv?.ignition).toBe(true);
    expect(live.prioraMdv?.doorDriver).toBe(true);
    expect(live.prioraMdv?.centralLock).toBe(true);
    expect(live.prioraMdv?.winRlUp).toBe(true);
    expect(live.prioraMdv?.mirrorLeft).toBe(true);
    expect(live.prioraMdv?.mirrorSelectLeft).toBe(true);
  });
});

describe('Body module live polling lifecycle in features/dtc/store', () => {
  test('starts polling without overlapping requests, auto-pauses during actuator test, and resumes afterwards', async () => {
    vi.useFakeTimers();
    setConnectionState('connected');
    setActiveTab('tab-dtc');

    let inFlight2101 = 0;
    let maxConcurrent2101 = 0;
    let pollCount = 0;
    let actuatorSent = 0;
    let sawPausedDuringActuator = false;

    const { host } = makeMockDtcHost({
      onSend: async (cmd) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up === 'ATFI') return 'BUS INIT: OK';
        if (up === '2101') {
          inFlight2101 += 1;
          maxConcurrent2101 = Math.max(maxConcurrent2101, inFlight2101);
          pollCount += 1;
          await Promise.resolve();
          inFlight2101 -= 1;
          return makePriora2101Hex({ 0: 0x01, 4: pollCount % 2 === 0 ? 0x02 : 0x01 });
        }
        if (up.startsWith('31')) {
          actuatorSent += 1;
          sawPausedDuringActuator = bodyLivePollingPaused.value;
          return `71${up.slice(2, 4)}`;
        }
        if (up.startsWith('32')) return `72${up.slice(2, 4)}`;
        return 'OK';
      }
    });

    const started = startBodyModuleLivePollAction(host, 'bcm_41', { intervalMs: 400 });
    expect(started).toBe(true);
    expect(bodyLivePollingActive.value).toBe(true);
    expect(bodyLivePollingPaused.value).toBe(false);

    // Flush immediate first tick + 2 scheduled ticks
    await vi.advanceTimersByTimeAsync(900);
    expect(pollCount).toBeGreaterThanOrEqual(3);
    expect(maxConcurrent2101).toBe(1);
    expect(bodyLiveData.value?.prioraMdv).toBeDefined();

    // Run actuator while live polling is active: must auto-pause, run cleanly, then auto-resume
    const pollsBeforeAct = pollCount;
    const actPromise = runBodyModuleActuatorAction(host, 'bcm_41', 'bcm_priora_win_fl_up');
    await vi.advanceTimersByTimeAsync(1200);
    const actOk = await actPromise;
    expect(actOk).toBe(true);
    expect(actuatorSent).toBe(1);
    expect(sawPausedDuringActuator).toBe(true);
    expect(bodyLivePollingActive.value).toBe(true);
    expect(bodyLivePollingPaused.value).toBe(false);

    // Live polling resumes automatically after actuator finishes
    await vi.advanceTimersByTimeAsync(500);
    expect(pollCount).toBeGreaterThan(pollsBeforeAct);

    // Closing workbench must auto-stop polling
    closeBodyModuleDetailsAction();
    expect(bodyLivePollingActive.value).toBe(false);
    expect(bodyActiveModuleId.value).toBeNull();
    const countAfterClose = pollCount;
    await vi.advanceTimersByTimeAsync(1000);
    expect(pollCount).toBe(countAfterClose);
  });

  test('auto-stops live polling on tab switch and on disconnect', async () => {
    vi.useFakeTimers();
    setConnectionState('connected');
    setActiveTab('tab-dtc');

    const { host, elm } = makeMockDtcHost();
    expect(startBodyModuleLivePollAction(host, 'bcm_41', { intervalMs: 400 })).toBe(true);
    expect(bodyLivePollingActive.value).toBe(true);

    // Switching tab must auto-stop
    setActiveTab('tab-dashboard');
    expect(activeTab.value).toBe('tab-dashboard');
    expect(bodyLivePollingActive.value).toBe(false);

    // Restart on tab-dtc and simulate disconnect
    setActiveTab('tab-dtc');
    expect(startBodyModuleLivePollAction(host, 'bcm_41', { intervalMs: 400 })).toBe(true);
    expect(bodyLivePollingActive.value).toBe(true);

    elm.isConnected = false;
    setConnectionState('disconnected');
    expect(bodyLivePollingActive.value).toBe(false);
  });
});

describe('PrioraBcmVisualPanel SVG rendering and click-to-actuator', () => {
  test('renders 16 MDV live indicators, triggers actuator on SVG zone click, and blocks double click while running', async () => {
    vi.useFakeTimers();
    const prevDocument = globalThis.document;
    const { doc, root } = createMiniDom();
    Object.defineProperty(globalThis, 'document', {
      value: doc,
      configurable: true,
      writable: true
    });

    try {
      const mod = VazBodyScanner.getModuleById('bcm_41');
      if (!mod) throw new Error('bcm_41 module must exist');
      const { host } = makeMockDtcHost();
      const mdv = VazBodyFrameParsers.parseBcmPrioraMdvButtons(
        makePriora2101Hex({ 0: 0x23, 3: 0x0c, 4: 0x82, 5: 0x51 })
      );
      if (!mdv) throw new Error('mdv state must parse');

      const live = {
        moduleId: 'bcm_41',
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params: VazBodyFrameParsers.parseBcmPriora(makePriora2101Hex({ 0: 0x23 })),
        rawFrames: {},
        prioraMdv: mdv
      };

      const triggered: string[] = [];
      render(
        h(PrioraBcmVisualPanel, {
          host,
          module: mod,
          live,
          connected: true,
          liveBusy: false,
          liveError: '',
          livePollingActive: true,
          livePollingPaused: false,
          runningAct: null,
          onRunActuator: (id: string) => {
            triggered.push(id);
          }
        }),
        root as unknown as Element
      );

      // Verify all 16 MDV indicator nodes exist and match live pressed states
      const mdvNodes = root.querySelectorAll((n) => n.getAttribute('data-mdv-key') !== null);
      expect(mdvNodes).toHaveLength(16);
      const activeMdvKeys = mdvNodes
        .filter((n) => n.getAttribute('data-mdv-active') === 'true')
        .map((n) => n.getAttribute('data-mdv-key'))
        .sort();
      expect(activeMdvKeys).toEqual([
        'centralLock',
        'mirrorLeft',
        'mirrorSelectLeft',
        'mirrorUp',
        'rearWindowLock',
        'winFlUp',
        'winRrUp'
      ]);

      // Click left turn signal zone on car SVG and FL window up on MDV SVG
      const turnLeftZone = root.querySelectorAll(
        (n) => n.getAttribute('data-actuator-id') === 'bcm_priora_turn_left'
      )[0];
      const winFlUpZone = root.querySelectorAll(
        (n) => n.getAttribute('data-actuator-id') === 'bcm_priora_win_fl_up'
      )[0];
      expect(turnLeftZone).toBeDefined();
      expect(winFlUpZone).toBeDefined();

      turnLeftZone.dispatchEvent('click');
      winFlUpZone.dispatchEvent('click');
      expect(triggered).toEqual(['bcm_priora_turn_left', 'bcm_priora_win_fl_up']);

      // Re-render with runningAct set -> double click must be ignored and active zone highlighted
      render(
        h(PrioraBcmVisualPanel, {
          host,
          module: mod,
          live,
          connected: true,
          liveBusy: false,
          liveError: '',
          livePollingActive: true,
          livePollingPaused: true,
          runningAct: 'bcm_priora_turn_left',
          onRunActuator: (id: string) => {
            triggered.push(id);
          }
        }),
        root as unknown as Element
      );

      const runningZone = root.querySelectorAll(
        (n) => n.getAttribute('data-actuator-id') === 'bcm_priora_turn_left'
      )[0];
      expect(runningZone.getAttribute('class') || '').toContain('is-running');
      runningZone.dispatchEvent('click');
      expect(triggered).toEqual(['bcm_priora_turn_left', 'bcm_priora_win_fl_up']);

      render(null, root as unknown as Element);

      // End-to-end check without onRunActuator override: SVG click invokes real runBodyModuleActuatorAction
      const sentCmds: string[] = [];
      const { host: realHost } = makeMockDtcHost({
        onSend: (cmd) => {
          const up = cmd.replace(/\s+/g, '').toUpperCase();
          sentCmds.push(up);
          if (up === 'ATFI') return 'BUS INIT: OK';
          if (up.startsWith('31')) return `71${up.slice(2, 4)}`;
          if (up.startsWith('32')) return `72${up.slice(2, 4)}`;
          return 'OK';
        }
      });

      render(
        h(PrioraBcmVisualPanel, {
          host: realHost,
          module: mod,
          live,
          connected: true,
          liveBusy: false,
          liveError: '',
          livePollingActive: false,
          livePollingPaused: false,
          runningAct: null
        }),
        root as unknown as Element
      );

      const trunkZone = root.querySelectorAll(
        (n) => n.getAttribute('data-actuator-id') === 'bcm_priora_trunk'
      )[0];
      expect(trunkZone).toBeDefined();
      trunkZone.dispatchEvent('click');
      await vi.advanceTimersByTimeAsync(1200);

      expect(sentCmds).toContain('31010200100000');
      expect(sentCmds).toContain('31010200000000');

      render(null, root as unknown as Element);
    } finally {
      Object.defineProperty(globalThis, 'document', {
        value: prevDocument,
        configurable: true,
        writable: true
      });
    }
  });
});
