import { afterEach, describe, expect, test } from 'vitest';
import {
  classifyBluetoothDevice,
  getDeviceSortRank,
  runAdapterAutoDetect
} from '../src/core/adapter-detector.ts';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import {
  DEFAULT_ELM_OPTIONS,
  isDefaultElmOptions,
  normalizeElmOptions,
  resetActiveElmOptions,
  setActiveElmOptions
} from '../src/core/elm-options.ts';
import {
  Obd2Protocol,
  type ObdPollRequest,
  PollBatchScheduler
} from '../src/core/protocols/obd2.ts';
import type { ElmTransportLike, KeyValueStorage, VehicleProfile } from '../src/core/types.ts';
import {
  computeChannelRangeStats,
  downsampleMinMax,
  formatTripTime,
  parseTripForViewer,
  resolvePresetColumns
} from '../src/features/dashboard/trip-viewer-data.ts';
import { buildEcuInfoSections } from '../src/features/passport/sections.ts';
import {
  CARLAB_BACKUP_KEYS,
  exportSettingsBackup,
  parseSettingsBackup,
  restoreSettingsBackup,
  SETTINGS_BACKUP_FORMAT,
  serializeSettingsBackup
} from '../src/storage/settings-backup.ts';
import { type TripData, TripLogger } from '../src/storage/trip-logger.ts';

function createMemoryStorage(initial: Record<string, string> = {}): KeyValueStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    }
  };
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

afterEach(() => {
  resetActiveElmOptions();
});

describe('ElmBusTracker extended commands, vLinker VTFCTRA & quality counters', () => {
  test('tracks ATCEA, ATCP, ATCM/ATCF, ATAR, ATCFC, ATIB and VTFCTRA', async () => {
    const state = new ElmBusTracker();
    state.supportsVT = true;
    state.supportsST = false;

    const elm = createFakeElm(() => 'OK', state);

    await state.sendIfChanged(elm, 'AT CEA 55');
    expect(state.canExtendedAddress).toBe('55');
    expect(state.isAlreadySet('AT CEA 55')).toBe(true);

    await state.sendIfChanged(elm, 'AT CP 18');
    expect(state.can29Priority).toBe('18');
    expect(state.isAlreadySet('AT CP 18')).toBe(true);

    await state.sendIfChanged(elm, 'AT CRA 7E8');
    expect(state.rxFilter).toBe('7E8');
    await state.sendIfChanged(elm, 'AT CM 7FF');
    expect(state.canMask).toBe('7FF');
    expect(state.rxFilter).toBeUndefined();

    await state.sendIfChanged(elm, 'AT AR');
    expect(state.rxFilter).toBe('');
    expect(state.canMask).toBeNull();
    expect(state.canFilter).toBeNull();

    await state.sendIfChanged(elm, 'AT IB 96');
    expect(state.kwpBaudRate).toBe('9600');
    await state.sendIfChanged(elm, 'AT CFC 0');
    expect(state.canFlowControl).toBe(false);

    const okFc = await state.configureFlowControl(elm, '7E0', '7E8');
    expect(okFc).toBe(true);
    expect(elm.sent).toContain('VTFCTRA 7E0,7E8');

    // Second call uses cached vLinker FC pair without resending
    const countBefore = elm.sent.length;
    await state.configureFlowControl(elm, '7E0', '7E8');
    expect(elm.sent.length).toBe(countBefore);

    state.recordTruncatedMultiFrame(2);
    state.inspectRawFrame('7E803410C00\r\n');
    const summary = state.getSummary();
    expect(summary.truncatedMultiFrames).toBe(2);
    expect(summary.promptFramingErrors).toBe(1);

    const sections = buildEcuInfoSections({
      protocol: 'OBD-II',
      adapter: summary
    });
    const adapterSec = sections.find((s) => s.title.includes('Адаптер'));
    expect(adapterSec).toBeDefined();
    const qualityRow = adapterSec?.rows.find((r) => r[0] === 'Качество связи адаптера');
    expect(String(qualityRow?.[1])).toContain('неполных CAN-кадров: 2');
    expect(String(qualityRow?.[1])).toContain('сбоев кадрирования: 1');
  });
});

describe('ElmConnectionOptions new flags', () => {
  test('normalizes manualCanFlowControl and mode22MultiPid defaults', () => {
    expect(DEFAULT_ELM_OPTIONS.manualCanFlowControl).toBe(false);
    expect(DEFAULT_ELM_OPTIONS.mode22MultiPid).toBe(true);
    expect(isDefaultElmOptions(DEFAULT_ELM_OPTIONS)).toBe(true);

    const custom = normalizeElmOptions({ manualCanFlowControl: true, mode22MultiPid: false });
    expect(custom.manualCanFlowControl).toBe(true);
    expect(custom.mode22MultiPid).toBe(false);
    expect(isDefaultElmOptions(custom)).toBe(false);
  });
});

describe('PollBatchScheduler: Mode 22 DID length cache, STN batching & low-priority slot packing', () => {
  test('batches learned Mode 22 DIDs and expands batch limits on STN segmentation', () => {
    const opt = new PollBatchScheduler();
    opt.clearMode22Lengths(false);

    const makeMode22Req = (did: string): ObdPollRequest => ({
      isStandardMode01: false,
      pidHex: null,
      cmd: `22${did}`,
      header: '7E0',
      rxFilter: '7E8',
      customPid: {
        id: `pid_${did}`,
        title: did,
        shortTitle: did,
        cmd: `22${did}`,
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        fmt: null,
        unit: '',
        decimals: 0,
        priority: 1,
        targetField: null,
        responsePrefix: null,
        supported: true
      }
    });

    const reqs = ['F40D', 'F405', 'F40C', 'F411'].map(makeMode22Req);

    // Before learning lengths: sent individually
    const before = opt.buildBatches(reqs, 'CAN_11BIT');
    expect(before.length).toBe(4);
    expect(before.every((b) => !b.isMulti)).toBe(true);

    // Learn lengths
    opt.recordMode22Length('7E0', '22F40D', 1, false);
    opt.recordMode22Length('7E0', '22F405', 1, false);
    opt.recordMode22Length('7E0', '22F40C', 2, false);
    opt.recordMode22Length('7E0', '22F411', 1, false);

    // Plain ELM: batches by 3 Mode 22 DIDs -> 1 batch of 3 + 1 single
    const plain = opt.buildBatches(reqs, 'CAN_11BIT');
    expect(plain.length).toBe(2);
    expect(plain[0].isMulti).toBe(true);
    expect(plain[0].multiKind).toBe('mode22');
    expect(plain[0].cmd).toBe('22F40DF405F40C');
    expect(plain[1].isMulti).toBe(false);
    expect(plain[1].cmd).toBe('22F411');

    // STN segmentation active: all 4 fit into a single Mode 22 batch (limit 6)
    opt.stnSegmentationActive = true;
    const stn = opt.buildBatches(reqs, 'CAN_11BIT');
    expect(stn.length).toBe(1);
    expect(stn[0].isMulti).toBe(true);
    expect(stn[0].cmd).toBe('22F40DF405F40CF411');
  });

  test('packs low-priority PIDs into underfilled batches without adding extra CAN frames', () => {
    const opt = new PollBatchScheduler();
    const fast: ObdPollRequest[] = ['0C', '0D'].map((pid) => ({
      isStandardMode01: true,
      pidHex: pid,
      cmd: `01${pid}`,
      header: '7DF',
      rxFilter: '',
      priority: 1
    }));
    const slowPool: ObdPollRequest[] = ['05', '0F', '42', '2F', '46'].map((pid) => ({
      isStandardMode01: true,
      pidHex: pid,
      cmd: `01${pid}`,
      header: '7DF',
      rxFilter: '',
      priority: 5
    }));

    const batches = opt.buildBatches(fast, 'CAN_11BIT', slowPool);
    // 2 fast + 4 free slots from pool = 6 PIDs in 1 batch (5th pool PID stays out to avoid creating a 2nd batch)
    expect(batches.length).toBe(1);
    expect(batches[0].isMulti).toBe(true);
    expect(batches[0].items.length).toBe(6);
    expect(batches[0].cmd).toBe('010C0D050F422F');
  });

  test('Obd2Protocol learns Mode 22 lengths on cycle 0 and executes multi-Mode 22 on cycle 1', async () => {
    const profile: VehicleProfile = {
      id: 'test_uds',
      name: 'Test UDS',
      protocolType: 'obd2',
      protocolCode: '6',
      defaultHeader: '7DF',
      customPids: [
        {
          id: 'oil_temp',
          title: 'Oil Temp',
          cmd: '22F45C',
          header: '7E0',
          rxFilter: '7E8',
          formula: 'A-40',
          priority: 1
        },
        {
          id: 'coolant_uds',
          title: 'Coolant UDS',
          cmd: '22F405',
          header: '7E0',
          rxFilter: '7E8',
          formula: 'A-40',
          priority: 1
        }
      ]
    };

    const elm = createFakeElm((cmd) => {
      if (cmd.startsWith('AT')) return 'OK';
      if (cmd === '22F45C' || cmd === '22F45C1') return '7E80462F45C82';
      if (cmd === '22F405' || cmd === '22F4051') return '7E80462F40578';
      if (cmd === '22F45CF405' || cmd === '22F45CF4051') return '7E80762F45C84F4057A';
      return 'NO DATA';
    });

    const proto = new Obd2Protocol(elm, profile);
    proto.busFormat = 'CAN_11BIT';
    proto.optimizer.clearMode22Lengths(false);
    proto.optimizer.suffixSupported = false;

    // Cycle 0: single reads + length learning
    const d0 = await proto.pollCycle();
    expect(d0?.customSensors?.oil_temp).toBe(90); // 0x82 - 40 = 90
    expect(d0?.customSensors?.coolant_uds).toBe(80); // 0x78 - 40 = 80
    expect(proto.optimizer.getMode22Length('7E0', '22F45C')).toBe(1);
    expect(proto.optimizer.getMode22Length('7E0', '22F405')).toBe(1);

    // Cycle 1: batched Mode 22 command!
    elm.sent.length = 0;
    const d1 = await proto.pollCycle();
    expect(elm.sent).toContain('22F45CF405');
    expect(d1?.customSensors?.oil_temp).toBe(92); // 0x84 - 40 = 92
    expect(d1?.customSensors?.coolant_uds).toBe(82); // 0x7A - 40 = 82
  });

  test('Obd2Protocol performs software ISO 15765-2 Flow Control (CTS 300000) when enabled', async () => {
    setActiveElmOptions({ manualCanFlowControl: true });
    let fcRound = 0;
    const elm = createFakeElm((cmd) => {
      if (cmd.startsWith('AT')) return 'OK';
      if (cmd === '0103') {
        // First Frame: total 16 bytes (0x10), 6 payload bytes in FF
        return '7E81010430401020304';
      }
      if (cmd === '300000') {
        fcRound += 1;
        // Split across 2 rounds to verify SN tracking (0x21 then 0x22)
        if (fcRound === 1) return '7E82105060708090A0B';
        return '7E8220C0D0E00000000';
      }
      return 'NO DATA';
    });

    const proto = new Obd2Protocol(elm, {
      id: 'test_fc',
      name: 'Test FC',
      protocolType: 'obd2',
      protocolCode: '6'
    });
    proto.busFormat = 'CAN_11BIT';

    const raw = await proto._sendCanSoftwareFlowControl('03', 1500);
    expect(elm.sent).toContain('AT CAF 0');
    expect(elm.sent).toContain('AT CFC 0');
    expect(elm.sent).toContain('0103');
    expect(elm.sent).toContain('300000');
    expect(elm.sent).toContain('AT CAF 1');
    expect(elm.sent).toContain('AT CFC 1');
    expect(raw).toContain('7E81010430401020304');
    expect(raw).toContain('7E82105060708090A0B');
    expect(raw).toContain('7E8220C0D0E00000000');
  });
});

describe('CarLab Bluetooth adapter classifier & auto-detect', () => {
  test('classifies valid OBD adapters, audio gadgets, and car headunits', () => {
    expect(classifyBluetoothDevice('Vgate iCar Pro BLE').kind).toBe('valid_obd');
    expect(classifyBluetoothDevice('vLinker MC-IOS').kind).toBe('valid_obd');
    expect(classifyBluetoothDevice('KONNWEI KW902').kind).toBe('valid_obd');
    expect(classifyBluetoothDevice('OBDII').kind).toBe('valid_obd');

    expect(classifyBluetoothDevice('LADA VESTA').kind).toBe('wrong_car_headunit');
    expect(classifyBluetoothDevice('Hyundai Solaris').kind).toBe('wrong_car_headunit');
    expect(classifyBluetoothDevice('Ford SYNC').kind).toBe('wrong_car_headunit');
    expect(classifyBluetoothDevice('JBL Charge 5').kind).toBe('wrong_car_headunit');
    expect(classifyBluetoothDevice('KIA MEDIA').kind).toBe('wrong_car_headunit');

    expect(getDeviceSortRank('OBDII')).toBeLessThan(getDeviceSortRank('Unknown BT'));
    expect(getDeviceSortRank('Unknown BT')).toBeLessThan(getDeviceSortRank('LADA VESTA'));
  });

  test('auto-detects valid OBD adapter and ignores headunits', async () => {
    const res = await runAdapterAutoDetect({
      platform: 'android',
      probeWifi: async () => false,
      listBondedSpp: async () => [
        { id: 'AA:BB', name: 'VESTA' },
        { id: 'CC:DD', name: 'OBDII' }
      ],
      scanBle: async () => [{ id: 'EE:FF', name: 'JBL Flip', rssi: -50, matchedService: false }],
      bleScanDurationMs: 10
    });

    expect(res.found).toBe(true);
    expect(res.selected?.id).toBe('CC:DD');
    expect(res.selected?.transport).toBe('spp');
  });
});

describe('Offline Trip Viewer data parser & downsampler', () => {
  test('parses compact trip tuples, extracts active flags, stats and min-max spikes', () => {
    const rows = Array.from({ length: 120 }, (_, i) => {
      const tuple = new Array(TripLogger.COLUMNS.length).fill(0);
      tuple[0] = Number((i * 0.5).toFixed(1)); // time
      tuple[1] = i === 60 ? 5400 : 850 + i * 10; // RPM spike at index 60
      tuple[2] = i < 10 ? 0 : 40 + (i % 20); // Speed
      tuple[3] = i === 60 ? 85 : 12; // Throttle
      tuple[15] = 88; // Coolant temp
      tuple[51] = i === 60 ? 1 : 0; // Knock flag
      return tuple;
    });

    const trip: TripData = {
      id: 42,
      dateStr: '25.12.2026 11:00',
      fileName: 'CarLab_Trip.csv',
      pointCount: rows.length,
      maxRpm: 5400,
      chunked: false,
      chunkCount: 1,
      records: rows
    };

    const parsed = parseTripForViewer(trip);
    expect(parsed.pointCount).toBe(120);
    expect(parsed.durationSec).toBeCloseTo(59.5, 1);
    expect(parsed.flags.length).toBe(1);
    expect(parsed.flags[0].shortTitle).toBe('Детон.');

    const presetCols = resolvePresetColumns(parsed.channels, 'main');
    expect(presetCols).toContain(1);
    expect(presetCols).toContain(2);

    const rpmChannel = parsed.channels.find((c) => c.colIndex === 1);
    expect(rpmChannel).toBeDefined();
    if (!rpmChannel) return;
    const stats = computeChannelRangeStats(rpmChannel.values, 0, 119);
    expect(stats.max).toBe(5400);
    expect(stats.min).toBe(850);

    // Downsampling to 20 buckets MUST preserve the 5400 RPM spike!
    const buckets = downsampleMinMax(rpmChannel.values, 0, 119, 20);
    expect(buckets.length).toBe(20);
    expect(Math.max(...buckets.map((b) => b.maxVal))).toBe(5400);

    expect(formatTripTime(125.4)).toBe('02:05.4');
  });
});

describe('Settings JSON backup & restore', () => {
  test('round-trips allowed CarLab keys and rejects malformed or foreign backups', () => {
    const srcStorage = createMemoryStorage({
      carlab_active_profile_id_v1: 'vaz_m86',
      carlab_elm_options_v1: JSON.stringify({ atstMode: '64', manualCanFlowControl: true }),
      carlab_unit_prefs_v1: JSON.stringify({ pressure: 'bar', maf: 'g/s', temp: 'C' }),
      m73_euro2_mode: 'true',
      unrelated_key: 'should_not_export'
    });

    const backup = exportSettingsBackup(srcStorage, '61.8.0');
    expect(backup.format).toBe(SETTINGS_BACKUP_FORMAT);
    expect(backup.entries.carlab_active_profile_id_v1).toBe('vaz_m86');
    expect(backup.entries.m73_euro2_mode).toBe('true');
    expect(backup.entries.unrelated_key).toBeUndefined();

    const jsonText = serializeSettingsBackup(backup);
    const parsed = parseSettingsBackup(jsonText);
    expect(Object.keys(parsed.entries).length).toBe(4);

    const dstStorage = createMemoryStorage();
    const restored = restoreSettingsBackup(parsed, dstStorage);
    expect(restored.restoredKeys.length).toBe(4);
    expect(dstStorage.getItem('carlab_active_profile_id_v1')).toBe('vaz_m86');
    expect(dstStorage.getItem('m73_euro2_mode')).toBe('true');

    // Reject foreign format & corrupted JSON
    expect(() => parseSettingsBackup('{"format":"other","schemaVersion":1,"entries":{}}')).toThrow(
      /не является резервной копией/i
    );
    expect(() => parseSettingsBackup('{bad json')).toThrow(/Некорректный JSON/i);

    // Filters out disallowed keys & invalid JSON values for JSON-encoded keys
    const sneaky = parseSettingsBackup(
      JSON.stringify({
        format: SETTINGS_BACKUP_FORMAT,
        schemaVersion: 1,
        entries: {
          carlab_active_profile_id_v1: 'obd2_auto',
          carlab_elm_options_v1: '{broken-json',
          evil_injected_key: 'hacked',
          __proto__: 'polluted'
        }
      })
    );
    expect(Object.keys(sneaky.entries)).toEqual(['carlab_active_profile_id_v1']);
    expect(CARLAB_BACKUP_KEYS).toContain('carlab_uds_did_lengths_v1');
  });
});
