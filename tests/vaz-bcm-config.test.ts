import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  applyBitMaskRmw,
  buildBcmConfigConfirmText,
  buildPrioraWriteByteFrom2101,
  bytesToHexUpper,
  computeBcmConfigDiff,
  decodeBcmConfig,
  encodeBcmConfigRmw,
  getBcmConfigSchema,
  isBcmConfigSupported,
  readBcmConfig,
  validateBcmConfigValues,
  writeBcmConfig
} from '../src/core/protocols/vaz-bcm-config';
import type { ElmTransportLike } from '../src/core/types';
import {
  BCM_CONFIG_BACKUP_STORAGE_KEY,
  clearBcmConfigBackups,
  ensureInitialBcmConfigBackup,
  getBcmConfigBackup,
  type StorageLike
} from '../src/features/dtc/bcm-config-backup';
import {
  bcmConfigBackup,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigLastVerified,
  bcmConfigOriginalRaw,
  type DtcHost,
  readBcmConfigAction,
  resetDtcFeatureState,
  restoreBcmConfigBackupAction,
  setBcmConfigDraftValueAction,
  writeBcmConfigAction
} from '../src/features/dtc/store';

function makeMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    }
  };
}

function makePriora2101Response(statusByte9: number): string {
  const d = new Uint8Array(18);
  d[9] = statusByte9 & 0xff;
  d[14] = 172; // ~13.8 В
  return `6101${bytesToHexUpper(d)}`;
}

function makeKalina2130Response(byte0: number, byte9: number): string {
  const d = new Uint8Array(10);
  d[0] = byte0 & 0xff;
  d[1] = 0x11;
  d[2] = 0x22;
  d[3] = 0x33;
  d[4] = 0x44;
  d[5] = 0x55;
  d[6] = 0x66;
  d[7] = 0x77;
  d[8] = 0x88;
  d[9] = byte9 & 0xff;
  return `6130${bytesToHexUpper(d)}`;
}

function makeCanFrame(rxId: string, payloadHex: string): string {
  const clean = payloadHex.replace(/\s+/g, '').toUpperCase();
  const len = clean.length / 2;
  const lenHex = len.toString(16).toUpperCase().padStart(2, '0');
  return `${rxId} ${lenHex}${clean}`;
}

function makeMockElm(handler: (cmd: string) => string): ElmTransportLike & { sent: string[] } {
  const sent: string[] = [];
  return {
    isConnected: true,
    sent,
    log: () => {},
    async send(cmd: string): Promise<string> {
      const normalized = cmd.trim().toUpperCase();
      sent.push(normalized);
      if (normalized.startsWith('AT')) return 'OK';
      return handler(normalized);
    }
  };
}

function makeMockHost(
  elm: ElmTransportLike,
  confirmResult = true,
  safetyReader: DtcHost['readFresh2101ForSafety'] | null = async () => ({ speed: 0, rpm: 0 })
): {
  host: DtcHost;
  confirmCalls: Array<{ message: string; title?: string }>;
  toasts: string[];
  alerts: string[];
} {
  const confirmCalls: Array<{ message: string; title?: string }> = [];
  const toasts: string[] = [];
  const alerts: string[] = [];
  const host: DtcHost = {
    getElm: () => elm,
    getActiveProtocol: () => ({
      isInitialized: true,
      detectedBus: 'KLINE',
      async readDtcCodes() {
        return [];
      },
      async clearDtcCodes() {
        return true;
      }
    }),
    isEcuChannelReady: () => true,
    isActuatorBusy: () => false,
    isPollingOrShouldBeConnected: () => false,
    beginBusyOperation: () => {},
    stopPolling: async () => {},
    finishBusy: async () => {},
    ...(safetyReader ? { readFresh2101ForSafety: safetyReader } : {}),
    updateDockDtcBadge: () => {},
    openEcuPassportModal: () => {},
    logSys: () => {},
    showToast: (msg: string) => {
      toasts.push(msg);
    },
    showConfirm: async (message: string, options) => {
      confirmCalls.push({ message, title: options?.title });
      return confirmResult;
    },
    showAlert: (message: string) => {
      alerts.push(message);
    }
  };
  return { host, confirmCalls, toasts, alerts };
}

describe('BCM config schemas, RMW bitmasks & validation', () => {
  test('supports all 3 target BCM modules and rejects unrelated modules', () => {
    expect(isBcmConfigSupported('bcm_41')).toBe(true);
    expect(isBcmConfigSupported('bcm_kalina_norma')).toBe(true);
    expect(isBcmConfigSupported('bcm_granta_can')).toBe(true);
    expect(isBcmConfigSupported('abs_b90')).toBe(false);
    expect(getBcmConfigSchema('bcm_41')?.params).toHaveLength(7);
    expect(getBcmConfigSchema('bcm_kalina_norma')?.params).toHaveLength(3);
    expect(getBcmConfigSchema('bcm_granta_can')?.params).toHaveLength(7);
  });

  test('applyBitMaskRmw preserves all reserved bits outside mask', () => {
    // Reserved bits 0xFE stay intact when toggling bit 0
    expect(applyBitMaskRmw(0xaa, 0x01, 0x01)).toBe(0xab);
    expect(applyBitMaskRmw(0xab, 0x01, 0x00)).toBe(0xaa);
    // Multi-bit enum mask 0xC0 preserves low 6 bits 0x35
    expect(applyBitMaskRmw(0x75, 0xc0, 0x80)).toBe(0xb5);
    expect(applyBitMaskRmw(0xb5, 0xc0, 0x40)).toBe(0x75);
  });

  test('bcm_granta_can RMW preserves reserved high bits and trailing bytes in slots', () => {
    const baseSlots: Record<string, Uint8Array> = {
      r01: new Uint8Array([0x50, 0xee]), // 0.80s + trailing reserved byte 0xEE
      r02: new Uint8Array([0xa4, 0xc3]), // bit0=0, reserved bits 0xA4 + trailing byte 0xC3
      r03: new Uint8Array([0xb8, 0x0b, 0x77]), // 30.0s (3000 = 0x0BB8 LE) + trailing 0x77
      r04: new Uint8Array([0x30, 0x75]), // 5.0 min (30000 = 0x7530 LE)
      r05: new Uint8Array([0xfe]), // bit0=0, reserved bits 0xFE
      r06: new Uint8Array([0x5b]), // bit0=1, reserved bits 0x5A
      r07: new Uint8Array([0x90]) // bit0=0, reserved bits 0x90
    };

    const decoded = decodeBcmConfig('bcm_granta_can', baseSlots);
    expect(decoded).toEqual({
      wiper_washer_delay: 0.8,
      dome_light_ign_off: false,
      dome_light_off_delay: 30,
      power_save_delay: 5,
      step_unlock: false,
      auto_unlock_ign_off: true,
      auto_windows: false
    });

    const target = {
      ...decoded,
      wiper_washer_delay: 1.25,
      dome_light_ign_off: true,
      dome_light_off_delay: 60,
      power_save_delay: 10,
      step_unlock: true,
      auto_unlock_ign_off: false
    };

    const encoded = encodeBcmConfigRmw('bcm_granta_can', baseSlots, target);
    expect(encoded.validationErrors).toEqual({});

    // Check RMW: reserved bits & trailing bytes preserved verbatim!
    expect(Array.from(encoded.nextRawSlots.r01)).toEqual([0x7d, 0xee]); // 125 = 0x7D, 0xEE intact
    expect(Array.from(encoded.nextRawSlots.r02)).toEqual([0xa5, 0xc3]); // 0xA4 | 0x01 = 0xA5, 0xC3 intact
    expect(Array.from(encoded.nextRawSlots.r03)).toEqual([0x70, 0x17, 0x77]); // 6000 = 0x1770 LE, 0x77 intact
    expect(Array.from(encoded.nextRawSlots.r04)).toEqual([0x60, 0xea]); // 60000 = 0xEA60 LE
    expect(Array.from(encoded.nextRawSlots.r05)).toEqual([0xff]); // 0xFE | 0x01 = 0xFF
    expect(Array.from(encoded.nextRawSlots.r06)).toEqual([0x5a]); // 0x5B & ~0x01 = 0x5A
    expect(Array.from(encoded.nextRawSlots.r07)).toEqual([0x90]); // untouched
    expect(encoded.changedSlotKeys).not.toContain('r07');

    // Original baseSlots must not be mutated
    expect(baseSlots.r02[0]).toBe(0xa4);
  });

  test('bcm_kalina_norma RMW preserves unrelated status bits in frame_2130', () => {
    const baseFrame = new Uint8Array([0xcf, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0xf7]);
    const baseSlots = { frame_2130: baseFrame };
    const decoded = decodeBcmConfig('bcm_kalina_norma', baseSlots);
    expect(decoded).toEqual({
      siren_enabled: false,
      step_unlock: false,
      auto_relock: false
    });

    const encoded = encodeBcmConfigRmw('bcm_kalina_norma', baseSlots, {
      siren_enabled: true,
      step_unlock: true,
      auto_relock: false
    });
    expect(encoded.validationErrors).toEqual({});
    // byte0: 0xCF | 0x10 = 0xDF (bits 0,1,2,3,6,7 untouched, bit5 stays 0)
    expect(encoded.nextRawSlots.frame_2130[0]).toBe(0xdf);
    // byte9: 0xF7 | 0x08 = 0xFF (bits 0,1,2,4,5,6,7 untouched)
    expect(encoded.nextRawSlots.frame_2130[9]).toBe(0xff);
    // middle bytes untouched
    expect(Array.from(encoded.nextRawSlots.frame_2130.subarray(1, 9))).toEqual([
      0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88
    ]);
  });

  test('bcm_41 maps d[9] bits (skipping read-only bits 3..4) into write_cfg byte with trim_level', () => {
    const d2101 = new Uint8Array(18);
    // bit0=auto_arm(1), bit1=auto_unlock(0), bit2=siren(1), bit3=immo_status(1), bit4=guard_status(1),
    // bit5=alarm_disabled(1), bit6=siren_monotone(0), bit7=step_unlock(1)
    d2101[9] = 0x01 | 0x04 | 0x08 | 0x10 | 0x20 | 0x80; // 0xBD
    const writeByte = buildPrioraWriteByteFrom2101(d2101, 0x40);
    // Expected write_cfg: 0x40 (norma) | 0x01 (auto_arm) | 0x04 (siren) | 0x08 (alarm_disabled) | 0x20 (step_unlock) = 0x6D
    expect(writeByte).toBe(0x6d);

    const baseSlots = {
      frame_2101: d2101,
      write_cfg: new Uint8Array([writeByte])
    };
    const decoded = decodeBcmConfig('bcm_41', baseSlots);
    expect(decoded).toEqual({
      auto_arm: true,
      auto_unlock_ign_off: false,
      siren_enabled: true,
      alarm_disabled: true,
      siren_monotone: false,
      step_unlock: true,
      trim_level: 'norma'
    });

    // Switch trim_level to lux and toggle auto_unlock_ign_off -> true
    const encoded = encodeBcmConfigRmw('bcm_41', baseSlots, {
      ...decoded,
      auto_unlock_ign_off: true,
      trim_level: 'lux'
    });
    expect(encoded.validationErrors).toEqual({});
    // 0x80 (lux) | 0x01 | 0x02 | 0x04 | 0x08 | 0x20 = 0xAF
    expect(encoded.nextRawSlots.write_cfg[0]).toBe(0xaf);
  });

  test('validates numeric timer bounds (including uint8 overflow guard at 2.56s) and enum options', () => {
    const errsCan = validateBcmConfigValues('bcm_granta_can', {
      wiper_washer_delay: 2.56, // must fail to prevent 256 & 0xFF === 0 overflow
      dome_light_ign_off: true,
      dome_light_off_delay: 60.5,
      power_save_delay: -0.5,
      step_unlock: false,
      auto_unlock_ign_off: false,
      auto_windows: true
    });
    expect(errsCan.wiper_washer_delay).toBeTruthy();
    expect(errsCan.dome_light_off_delay).toBeTruthy();
    expect(errsCan.power_save_delay).toBeTruthy();

    const validBoundary = validateBcmConfigValues('bcm_granta_can', {
      wiper_washer_delay: 2.55,
      dome_light_ign_off: false,
      dome_light_off_delay: 60,
      power_save_delay: 10,
      step_unlock: false,
      auto_unlock_ign_off: false,
      auto_windows: false
    });
    expect(validBoundary).toEqual({});

    const errsPriora = validateBcmConfigValues('bcm_41', {
      auto_arm: true,
      auto_unlock_ign_off: false,
      siren_enabled: true,
      alarm_disabled: false,
      siren_monotone: false,
      step_unlock: false,
      trim_level: 'invalid_trim'
    });
    expect(errsPriora.trim_level).toBeTruthy();
  });

  test('computeBcmConfigDiff & buildBcmConfigConfirmText produce clear Before -> After diff', () => {
    const beforeRaw = { write_cfg: new Uint8Array([0x44]), frame_2101: new Uint8Array(18) };
    beforeRaw.frame_2101[9] = 0x04;
    const beforeVals = decodeBcmConfig('bcm_41', beforeRaw);
    const afterVals = { ...beforeVals, step_unlock: true, trim_level: 'lux' };
    const encoded = encodeBcmConfigRmw('bcm_41', beforeRaw, afterVals);
    const diff = computeBcmConfigDiff(
      'bcm_41',
      beforeVals,
      afterVals,
      beforeRaw,
      encoded.nextRawSlots
    );
    expect(diff).toHaveLength(2);
    expect(diff[0].beforeFormatted).toBe('Нет');
    expect(diff[0].afterFormatted).toBe('Да');
    expect(diff[1].beforeFormatted).toBe('Норма');
    expect(diff[1].afterFormatted).toBe('Люкс');

    const text = buildBcmConfigConfirmText('ЦБКЭ Приора', diff, 'write');
    expect(text).toContain('Было → Станет');
    expect(text).toContain('Нет → Да');
    expect(text).toContain('Норма → Люкс');
  });
});

describe('BCM config protocol read / write / verify flows', () => {
  const noDelay = async () => {};

  test('bcm_41 reads 2101, writes 3E + 31040000 + 310400<byte> and verifies via re-read', async () => {
    let currentD9 = 0x04; // siren_enabled = true
    const elm = makeMockElm((cmd) => {
      if (cmd === '81') return 'C1EF8F';
      if (cmd === '2101') return makePriora2101Response(currentD9);
      if (cmd === '3E') return '7E';
      if (cmd === '31040000') return '710400';
      if (cmd.startsWith('310400')) {
        const b = Number.parseInt(cmd.slice(6, 8), 16);
        let d9 = 0x18; // keep unrelated read-only status bits 3 & 4
        if (b & 0x01) d9 |= 0x01;
        if (b & 0x02) d9 |= 0x02;
        if (b & 0x04) d9 |= 0x04;
        if (b & 0x08) d9 |= 0x20;
        if (b & 0x10) d9 |= 0x40;
        if (b & 0x20) d9 |= 0x80;
        currentD9 = d9;
        return '710400';
      }
      return 'NO DATA';
    });

    const readRes = await readBcmConfig(elm, 'bcm_41', { delayFn: noDelay });
    expect(readRes.values.siren_enabled).toBe(true);
    expect(readRes.values.step_unlock).toBe(false);
    expect(readRes.values.trim_level).toBe('norma');

    const writeRes = await writeBcmConfig(
      elm,
      'bcm_41',
      readRes.rawSlots,
      { ...readRes.values, auto_unlock_ign_off: true, step_unlock: true, trim_level: 'lux' },
      { delayFn: noDelay, verifyDelayMs: 0 }
    );

    expect(writeRes.ok).toBe(true);
    expect(writeRes.verified).toBe(true);
    expect(writeRes.mismatches).toEqual([]);
    // 0x80 (lux) | 0x02 (auto_unlock) | 0x04 (siren) | 0x20 (step_unlock) = 0xA6
    expect(writeRes.sentCommands).toEqual(['3E', '31040000', '310400A6', '2101']);
    expect(writeRes.verifiedValues?.auto_unlock_ign_off).toBe(true);
    expect(writeRes.verifiedValues?.step_unlock).toBe(true);
    expect(writeRes.verifiedValues?.trim_level).toBe('lux');
  });

  test('bcm_41 reports verification mismatch if ECU did not persist written bit', async () => {
    const elm = makeMockElm((cmd) => {
      if (cmd === '81') return 'C1EF8F';
      if (cmd === '2101') return makePriora2101Response(0x04); // stays unchanged
      if (cmd === '3E') return '7E';
      if (cmd.startsWith('3104')) return '710400';
      return 'NO DATA';
    });

    const readRes = await readBcmConfig(elm, 'bcm_41', { delayFn: noDelay });
    const writeRes = await writeBcmConfig(
      elm,
      'bcm_41',
      readRes.rawSlots,
      { ...readRes.values, auto_arm: true },
      { delayFn: noDelay, verifyDelayMs: 0 }
    );

    expect(writeRes.ok).toBe(true);
    expect(writeRes.verified).toBe(false);
    expect(writeRes.mismatches).toHaveLength(1);
    expect(writeRes.mismatches[0].paramId).toBe('auto_arm');
  });

  test('bcm_kalina_norma writes only changed flags (3E + 3B31/36/37 0F|F0) and verifies via 2130', async () => {
    let b0 = 0x81; // unrelated bits 0x81 active; step_unlock(0x10)=0, auto_relock(0x20)=0
    let b9 = 0x08; // siren_enabled(0x08)=1
    const elm = makeMockElm((cmd) => {
      if (cmd === '81') return 'C1EF8F';
      if (cmd === '2130') return makeKalina2130Response(b0, b9);
      if (cmd === '3E') return '7E';
      if (cmd === '3B31F0') {
        b9 &= ~0x08;
        return '7B31';
      }
      if (cmd === '3B360F') {
        b0 |= 0x10;
        return '7B36';
      }
      return '7F3B22';
    });

    const readRes = await readBcmConfig(elm, 'bcm_kalina_norma', { delayFn: noDelay });
    expect(readRes.values).toEqual({
      siren_enabled: true,
      step_unlock: false,
      auto_relock: false
    });

    const writeRes = await writeBcmConfig(
      elm,
      'bcm_kalina_norma',
      readRes.rawSlots,
      { siren_enabled: false, step_unlock: true, auto_relock: false },
      { delayFn: noDelay, verifyDelayMs: 0 }
    );

    expect(writeRes.ok).toBe(true);
    expect(writeRes.verified).toBe(true);
    // Only siren_enabled (3B31F0) and step_unlock (3B360F) sent; auto_relock untouched!
    expect(writeRes.sentCommands).toEqual(['3E', '3B31F0', '3E', '3B360F', '2130']);
    expect(writeRes.verifiedRawSlots?.frame_2130[0]).toBe(0x91); // 0x81 | 0x10
    expect(writeRes.verifiedRawSlots?.frame_2130[9]).toBe(0x00);
  });

  test('bcm_granta_can reads 31030001..07, writes changed slots via RMW 3101000N and verifies', async () => {
    const canState: Record<string, string> = {
      '0001': '32', // 0.50 s
      '0002': 'A0', // bit0=0, reserved bits 0xA0
      '0003': 'DC05', // 15.0 s (1500 = 0x05DC LE)
      '0004': '7017', // 1.0 min (6000 = 0x1770 LE)
      '0005': '41', // bit0=1, reserved bits 0x40
      '0006': '00', // bit0=0
      '0007': '81' // bit0=1, reserved bits 0x80
    };

    const elm = makeMockElm((cmd) => {
      if (cmd === '1003') return makeCanFrame('7EF', '5003');
      if (cmd.startsWith('3103')) {
        const rid = cmd.slice(4, 8);
        return makeCanFrame('7EF', `7103${rid}${canState[rid]}`);
      }
      if (cmd.startsWith('3101')) {
        const rid = cmd.slice(4, 8);
        const data = cmd.slice(8);
        canState[rid] = data;
        return makeCanFrame('7EF', `7101${rid}`);
      }
      return 'NO DATA';
    });

    const readRes = await readBcmConfig(elm, 'bcm_granta_can', { delayFn: noDelay });
    expect(readRes.values).toEqual({
      wiper_washer_delay: 0.5,
      dome_light_ign_off: false,
      dome_light_off_delay: 15,
      power_save_delay: 1,
      step_unlock: true,
      auto_unlock_ign_off: false,
      auto_windows: true
    });

    // Reject out-of-range write before sending any command to bus
    const sentBeforeInvalid = elm.sent.length;
    await expect(
      writeBcmConfig(
        elm,
        'bcm_granta_can',
        readRes.rawSlots,
        { ...readRes.values, wiper_washer_delay: 3.0 },
        { delayFn: noDelay }
      )
    ).rejects.toThrow(/вне диапазона/i);
    expect(elm.sent.length).toBe(sentBeforeInvalid);

    // Valid RMW write
    const writeRes = await writeBcmConfig(
      elm,
      'bcm_granta_can',
      readRes.rawSlots,
      {
        ...readRes.values,
        dome_light_ign_off: true, // r02: 0xA0 -> 0xA1 (reserved 0xA0 preserved!)
        dome_light_off_delay: 45, // r03: 4500 = 0x1194 -> LE 9411
        step_unlock: false // r05: 0x41 -> 0x40 (reserved 0x40 preserved!)
      },
      { delayFn: noDelay, verifyDelayMs: 0 }
    );

    expect(writeRes.ok).toBe(true);
    expect(writeRes.verified).toBe(true);
    expect(writeRes.mismatches).toEqual([]);
    expect(writeRes.sentCommands.slice(0, 3)).toEqual(['31010002A1', '310100039411', '3101000540']);
    expect(canState['0002']).toBe('A1');
    expect(canState['0003']).toBe('9411');
    expect(canState['0005']).toBe('40');
    expect(canState['0007']).toBe('81'); // untouched
  });
});

describe('Backup snapshot persistence, confirm dialog & rollback via DTC store', () => {
  let prevLocalStorage: Storage | undefined;
  let memStorage: ReturnType<typeof makeMemoryStorage>;

  beforeEach(() => {
    memStorage = makeMemoryStorage();
    prevLocalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      value: memStorage,
      configurable: true,
      writable: true
    });
    clearBcmConfigBackups(undefined, memStorage);
    resetDtcFeatureState();
  });

  afterEach(() => {
    clearBcmConfigBackups(undefined, memStorage);
    resetDtcFeatureState();
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevLocalStorage,
      configurable: true,
      writable: true
    });
    vi.restoreAllMocks();
  });

  test('ensureInitialBcmConfigBackup persists to localStorage and never overwrites first snapshot', () => {
    const raw1 = { frame_2130: new Uint8Array([0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0x08]) };
    const vals1 = decodeBcmConfig('bcm_kalina_norma', raw1);
    const first = ensureInitialBcmConfigBackup(
      {
        moduleId: 'bcm_kalina_norma',
        moduleName: 'Калина НОРМА',
        rawSlots: raw1,
        values: vals1,
        now: 1735100000000
      },
      memStorage
    );
    expect(first.created).toBe(true);
    expect(memStorage.getItem(BCM_CONFIG_BACKUP_STORAGE_KEY)).toContain('bcm_kalina_norma');

    // Second write must NOT overwrite the first initial snapshot
    const raw2 = { frame_2130: new Uint8Array([0x30, 0, 0, 0, 0, 0, 0, 0, 0, 0x00]) };
    const vals2 = decodeBcmConfig('bcm_kalina_norma', raw2);
    const second = ensureInitialBcmConfigBackup(
      {
        moduleId: 'bcm_kalina_norma',
        moduleName: 'Калина НОРМА',
        rawSlots: raw2,
        values: vals2,
        now: 1735200000000
      },
      memStorage
    );
    expect(second.created).toBe(false);
    expect(second.snapshot.savedAt).toBe(1735100000000);
    expect(second.snapshot.values).toEqual(vals1);
    expect(getBcmConfigBackup('bcm_kalina_norma', memStorage)?.values).toEqual(vals1);
  });

  test('writeBcmConfigAction asks diff confirmation, saves initial backup, and restoreBcmConfigBackupAction rolls back', async () => {
    const noDelay = async () => {};
    let b0 = 0x01; // step_unlock=false, auto_relock=false
    let b9 = 0x08; // siren_enabled=true

    const elm = makeMockElm((cmd) => {
      if (cmd === '81') return 'C1EF8F';
      if (cmd === '2130') return makeKalina2130Response(b0, b9);
      if (cmd === '3E') return '7E';
      if (cmd === '3B310F') {
        b9 |= 0x08;
        return '7B31';
      }
      if (cmd === '3B31F0') {
        b9 &= ~0x08;
        return '7B31';
      }
      if (cmd === '3B360F') {
        b0 |= 0x10;
        return '7B36';
      }
      if (cmd === '3B36F0') {
        b0 &= ~0x10;
        return '7B36';
      }
      if (cmd === '3B370F') {
        b0 |= 0x20;
        return '7B37';
      }
      if (cmd === '3B37F0') {
        b0 &= ~0x20;
        return '7B37';
      }
      return 'NO DATA';
    });

    // 1. Read initial state
    const { host: cancelHost, confirmCalls: cancelConfirms } = makeMockHost(elm, false);
    expect(await readBcmConfigAction(cancelHost, 'bcm_kalina_norma', { delayFn: noDelay })).toBe(
      true
    );
    expect(bcmConfigCurrentValues.value).toEqual({
      siren_enabled: true,
      step_unlock: false,
      auto_relock: false
    });

    // 2. Edit draft and cancel confirmation -> no bus write, no backup created
    setBcmConfigDraftValueAction('siren_enabled', false);
    setBcmConfigDraftValueAction('step_unlock', true);
    const canceled = await writeBcmConfigAction(cancelHost, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(canceled).toBeNull();
    expect(cancelConfirms).toHaveLength(1);
    expect(cancelConfirms[0].message).toContain('Было → Станет');
    expect(cancelConfirms[0].message).toContain('Вкл → Выкл');
    expect(cancelConfirms[0].message).toContain('Выкл → Вкл');
    expect(bcmConfigBackup.value).toBeNull();

    // 3. Confirm first write -> initial backup auto-saved, ECU updated & verified
    const { host: okHost, confirmCalls: okConfirms } = makeMockHost(elm, true);
    const write1 = await writeBcmConfigAction(okHost, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(write1?.verified).toBe(true);
    expect(okConfirms).toHaveLength(1);
    expect(bcmConfigLastVerified.value).toBe(true);
    expect(bcmConfigCurrentValues.value).toEqual({
      siren_enabled: false,
      step_unlock: true,
      auto_relock: false
    });
    expect(bcmConfigBackup.value?.values).toEqual({
      siren_enabled: true,
      step_unlock: false,
      auto_relock: false
    });
    expect(memStorage.getItem(BCM_CONFIG_BACKUP_STORAGE_KEY)).toContain('bcm_kalina_norma');

    // 4. Perform second write -> initial backup must remain from step 1
    setBcmConfigDraftValueAction('auto_relock', true);
    const write2 = await writeBcmConfigAction(okHost, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(write2?.verified).toBe(true);
    expect(bcmConfigCurrentValues.value?.auto_relock).toBe(true);
    expect(bcmConfigBackup.value?.values).toEqual({
      siren_enabled: true,
      step_unlock: false,
      auto_relock: false
    });

    // 5. Rollback to initial snapshot -> diff dialog shown, ECU restored & verified
    const restoreRes = await restoreBcmConfigBackupAction(okHost, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(restoreRes?.verified).toBe(true);
    expect(okConfirms).toHaveLength(3);
    expect(okConfirms[2].message).toContain('Восстановить исходную конфигурацию');
    expect(bcmConfigCurrentValues.value).toEqual({
      siren_enabled: true,
      step_unlock: false,
      auto_relock: false
    });
    expect(bcmConfigDraftValues.value).toEqual({
      siren_enabled: true,
      step_unlock: false,
      auto_relock: false
    });
    expect(bcmConfigOriginalRaw.value?.frame_2130[0]).toBe(0x01);
    expect(bcmConfigOriginalRaw.value?.frame_2130[9]).toBe(0x08);
  });

  test('writeBcmConfigAction and restoreBcmConfigBackupAction block when speed > 0 or safety read unavailable (H2)', async () => {
    const noDelay = async () => {};
    let writeSent = false;
    const elm = makeMockElm((cmd) => {
      if (cmd === '81') return 'C1EF8F';
      if (cmd === '2130') return makeKalina2130Response(0x01, 0x08);
      if (cmd === '3E') return '7E';
      if (cmd.startsWith('3B')) {
        writeSent = true;
        return '7B31';
      }
      return 'NO DATA';
    });

    const { host: readHost } = makeMockHost(elm, true);
    expect(await readBcmConfigAction(readHost, 'bcm_kalina_norma', { delayFn: noDelay })).toBe(
      true
    );
    setBcmConfigDraftValueAction('siren_enabled', false);

    // 1) Скорость > 0 км/ч -> блокировка записи до отправки команд на шину
    const { host: movingHost, alerts: movingAlerts } = makeMockHost(elm, true, async () => ({
      speed: 25,
      rpm: 1800
    }));
    const movingRes = await writeBcmConfigAction(movingHost, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(movingRes).toBeNull();
    expect(writeSent).toBe(false);
    expect(movingAlerts[0]).toMatch(/движении|25 км\/ч/i);

    // 2) Отсутствует readFresh2101ForSafety -> fail-closed блокировка
    const { host: noSafetyHost, alerts: noSafetyAlerts } = makeMockHost(elm, true, null);
    const noSafetyRes = await writeBcmConfigAction(noSafetyHost, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(noSafetyRes).toBeNull();
    expect(writeSent).toBe(false);
    expect(noSafetyAlerts[0]).toMatch(/Невозможно проверить текущую скорость/i);
  });

  test('bcm_granta_can handles 7F 31 78 Response Pending on read (3103) and write (3101) without failing on 7E00 (H6)', async () => {
    const noDelay = async () => {};
    const slotBytes: Record<string, string> = {
      '0001': '05',
      '0002': '01',
      '0003': '0000',
      '0004': '0000',
      '0005': '00',
      '0006': '00',
      '0007': '00'
    };
    let read01PendingCount = 0;
    let write01PendingCount = 0;
    const elm = makeMockElm((cmd) => {
      if (cmd === '1003' || cmd === '1081') return makeCanFrame('7EF', '5003');
      if (cmd === '3E00') return makeCanFrame('7EF', '7E00');
      if (cmd.startsWith('3103')) {
        const rid = cmd.slice(4, 8);
        if (rid === '0001' && read01PendingCount === 0) {
          read01PendingCount += 1;
          return makeCanFrame('7EF', '7F3178');
        }
        return makeCanFrame('7EF', `7103${rid}${slotBytes[rid] || '00'}`);
      }
      if (cmd.startsWith('3101')) {
        const rid = cmd.slice(4, 8);
        const data = cmd.slice(8);
        if (rid === '0001' && write01PendingCount === 0) {
          write01PendingCount += 1;
          return makeCanFrame('7EF', '7F3178');
        }
        slotBytes[rid] = data;
        return makeCanFrame('7EF', `7101${rid}`);
      }
      return 'NO DATA';
    });

    const initial = await readBcmConfig(elm, 'bcm_granta_can', {
      delayFn: noDelay,
      pendingDelayMs: 0
    });
    expect(read01PendingCount).toBe(1);
    expect(initial.rawHexSlots.r01).toBe('05');

    const nextValues = { ...initial.values, wiper_washer_delay: 0.5 };
    const written = await writeBcmConfig(elm, 'bcm_granta_can', initial.rawSlots, nextValues, {
      delayFn: noDelay,
      pendingDelayMs: 0,
      verifyDelayMs: 0
    });
    expect(write01PendingCount).toBe(1);
    expect(written.verified).toBe(true);
    expect(written.verifiedValues?.wiper_washer_delay).toBe(0.5);
  });

  test('restoreBcmConfigBackupAction reads current ECU state first when bcmConfigOriginalRaw is null (M6)', async () => {
    const noDelay = async () => {};
    // ЭБУ сейчас в изменённом состоянии (siren_enabled = false), но в localStorage есть снимок исходного (siren_enabled = true)
    const b0 = 0x01;
    let b9 = 0x00; // siren_enabled = false
    const elm = makeMockElm((cmd) => {
      if (cmd === '81') return 'C1EF8F';
      if (cmd === '2130') return makeKalina2130Response(b0, b9);
      if (cmd === '3E') return '7E';
      if (cmd === '3B310F') {
        b9 |= 0x08;
        return '7B31';
      }
      return 'NO DATA';
    });

    ensureInitialBcmConfigBackup(
      {
        moduleId: 'bcm_kalina_norma',
        moduleName: 'ЦБКЭ Калина НОРМА',
        rawSlots: { frame_2130: new Uint8Array([0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0x08]) },
        values: { siren_enabled: true, step_unlock: false, auto_relock: false }
      },
      memStorage
    );
    resetDtcFeatureState();
    expect(bcmConfigOriginalRaw.value).toBeNull();

    const { host, confirmCalls } = makeMockHost(elm, true);
    const restored = await restoreBcmConfigBackupAction(host, 'bcm_kalina_norma', {
      delayFn: noDelay,
      verifyDelayMs: 0
    });
    expect(restored?.verified).toBe(true);
    expect(confirmCalls).toHaveLength(1);
    expect(bcmConfigCurrentValues.value?.siren_enabled).toBe(true);
    expect(b9 & 0x08).toBe(0x08);
  });
});
