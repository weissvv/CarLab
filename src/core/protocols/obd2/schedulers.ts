/**
 * Планировщики опроса OBD-II / UDS:
 *  - `PollSkipScheduler`: разнесение быстрых / средних / медленных каналов по циклам;
 *  - `PollBatchScheduler`: сборка Multi-PID (Mode 01 / Mode 22) пачек и кэш длин UDS DID.
 */

import type { BusFormat } from '../../types';
import type { ObdPollBatch, ObdPollRequest } from './types';

export const UDS_DID_LENGTHS_STORAGE_KEY = 'carlab_uds_did_lengths_v1';
const LEGACY_DID_LENGTHS_STORAGE_KEY = 'carlab_obd_mode22_lengths_v1';

export interface SkipSchedulerChannelState {
  skippedCycles: number;
  polledCount: number;
  skipCyclesTarget: number;
}

export interface SkipSelectionResult<T extends ObdPollRequest = ObdPollRequest> {
  due: T[];
  skipped: T[];
}

export function resolveSkipCyclesTarget(req: {
  skipCyclesTarget?: number;
  priority?: number;
}): number {
  if (
    typeof req.skipCyclesTarget === 'number' &&
    Number.isFinite(req.skipCyclesTarget) &&
    req.skipCyclesTarget >= 0
  ) {
    return Math.floor(req.skipCyclesTarget);
  }
  const prio =
    typeof req.priority === 'number' && Number.isFinite(req.priority) && req.priority >= 1
      ? Math.floor(req.priority)
      : 1;
  return Math.max(0, prio - 1);
}

export function getPollRequestKey(req: ObdPollRequest): string {
  const hdr = req.header || 'DEFAULT';
  const rx = req.rxFilter || '';
  if (req.isStandardMode01 && req.pidHex) {
    return `M01|${hdr}|${rx}|${req.pidHex}`;
  }
  if (req.customPid?.id) {
    return `CUS|${hdr}|${rx}|${req.customPid.id}`;
  }
  return `RAW|${hdr}|${rx}|${req.cmd}`;
}

/**
 * Планировщик приоритетов и прореживания опроса (SkipCyclesTarget):
 * - В первом цикле сессии (или при появлении нового канала) опрашивает все активные каналы.
 * - Высокоприоритетные датчики (`skipCyclesTarget === 0`) опрашиваются каждый цикл.
 * - Медленные датчики (`skipCyclesTarget = N > 0`) пропускают N циклов и опрашиваются раз в N+1 циклов,
 *   оставаясь в пуле `skipped` для бесплатной упаковки в недозаполненные CAN Multi-PID пачки.
 * - При единственном активном канале или когда все каналы попали в пропуск, гарантирует непустой такт.
 * - Метод `select()` не мутирует состояние; счётчики обновляются только в `commit()`.
 */
export class PollSkipScheduler {
  private channelState = new Map<string, SkipSchedulerChannelState>();
  private cycleIndex = 0;

  reset(): void {
    this.channelState.clear();
    this.cycleIndex = 0;
  }

  getCycleIndex(): number {
    return this.cycleIndex;
  }

  getChannelState(key: string): SkipSchedulerChannelState | undefined {
    const st = this.channelState.get(key);
    return st ? { ...st } : undefined;
  }

  select<T extends ObdPollRequest>(allRequests: T[]): SkipSelectionResult<T> {
    if (allRequests.length === 0) {
      return { due: [], skipped: [] };
    }
    if (this.cycleIndex === 0 || allRequests.length <= 1) {
      return { due: [...allRequests], skipped: [] };
    }

    const due: T[] = [];
    const skipped: T[] = [];

    for (const req of allRequests) {
      const target = resolveSkipCyclesTarget(req);
      const key = getPollRequestKey(req);
      const entry = this.channelState.get(key);

      if (target <= 0 || !entry || entry.polledCount === 0 || entry.skippedCycles === 0) {
        due.push(req);
      } else {
        skipped.push(req);
      }
    }

    // Если активны только медленные датчики и все попали в пропуск — продвигаем наиболее «созревший»
    if (due.length === 0 && skipped.length > 0) {
      let bestIdx = 0;
      let bestRatio = -1;
      let bestTarget = Number.POSITIVE_INFINITY;
      for (let i = 0; i < skipped.length; i++) {
        const req = skipped[i];
        const target = Math.max(1, resolveSkipCyclesTarget(req));
        const st = this.channelState.get(getPollRequestKey(req));
        const ratio = (st?.skippedCycles ?? 0) / target;
        if (ratio > bestRatio || (ratio === bestRatio && target < bestTarget)) {
          bestRatio = ratio;
          bestTarget = target;
          bestIdx = i;
        }
      }
      const [promoted] = skipped.splice(bestIdx, 1);
      due.push(promoted);
    }

    return { due, skipped };
  }

  commit(
    allRequests: ObdPollRequest[],
    polledRequests: ObdPollRequest[],
    successfulKeys?: Set<string> | null
  ): void {
    const polledSet = new Set<string>();
    for (const r of polledRequests) {
      polledSet.add(getPollRequestKey(r));
    }

    for (const req of allRequests) {
      const key = getPollRequestKey(req);
      const target = resolveSkipCyclesTarget(req);
      let entry = this.channelState.get(key);
      if (!entry) {
        entry = { skippedCycles: 0, polledCount: 0, skipCyclesTarget: target };
        this.channelState.set(key, entry);
      }
      entry.skipCyclesTarget = target;

      if (polledSet.has(key)) {
        const succeeded = successfulKeys ? successfulKeys.has(key) : true;
        if (succeeded) {
          entry.polledCount += 1;
          entry.skippedCycles = target > 0 ? 1 : 0;
        } else if (entry.polledCount === 0) {
          // Ещё ни разу не получили валидное значение — повторим в следующем цикле
          entry.skippedCycles = 0;
        } else {
          entry.skippedCycles = target > 0 ? 1 : 0;
        }
      } else if (target <= 0) {
        entry.skippedCycles = 0;
      } else {
        entry.skippedCycles += 1;
        if (entry.skippedCycles > target) {
          entry.skippedCycles = 0;
        }
      }
    }

    this.cycleIndex += 1;
  }
}

/**
 * Планировщик пакетных запросов CAN/ISO-TP (PollBatchScheduler):
 * - Группирует до 6 Mode 01 PID (1 байт SID + 6×1 байт PID = 7 байт CAN Single Frame ISO 15765-2;
 *   при активной TX-сегментации STN `STCSEGT1` — до 10 PID).
 * - Кэширует длины полезных данных UDS Mode 22 и объединяет до 3 DID (1 байт SID + 3×2 байт DID = 7 байт
 *   CAN Single Frame; при STN-сегментации — до 6 DID) в один запрос `22 <DID1><DID2>...`.
 * - Дополняет недозаполненные пачки низкоприоритетными датчиками без генерации лишних CAN-транзакций.
 * - Автоматически откатывает пакетный режим при отказе ЭБУ и обучается числу строк ответа (суффикс ELM 1..9).
 */
export class PollBatchScheduler {
  multiPidEnabled = true;
  mode22MultiPidEnabled = true;
  maxBatchSize = 6;
  maxMode22BatchSize = 3;
  stnSegmentationActive = false;
  disabledMultiHeaders = new Set<string>();
  disabledMode22Headers = new Set<string>();
  expectedFrames = new Map<string, number>();
  disabledSuffixCmds = new Set<string>();
  mode22DataLengths = new Map<string, number>();
  suffixSupported: boolean | null = null;
  profileId = 'default';

  constructor(profileId?: string | null) {
    this.profileId = this._normalizeProfileId(profileId);
    this.reset();
    this._loadDidLengths();
  }

  private _normalizeProfileId(profileId?: string | null): string {
    const raw = String(profileId || 'default')
      .trim()
      .replace(/[|\s]+/g, '_')
      .toUpperCase();
    return raw || 'DEFAULT';
  }

  setProfileId(profileId?: string | null): void {
    this.profileId = this._normalizeProfileId(profileId);
  }

  reset(clearLearnedMode22 = false): void {
    this.multiPidEnabled = true;
    this.mode22MultiPidEnabled = true;
    this.maxBatchSize = 6;
    this.maxMode22BatchSize = 3;
    this.stnSegmentationActive = false;
    this.disabledMultiHeaders = new Set();
    this.disabledMode22Headers = new Set();
    this.expectedFrames = new Map();
    this.disabledSuffixCmds = new Set();
    this.suffixSupported = null;
    if (clearLearnedMode22) {
      this.mode22DataLengths.clear();
    }
  }

  private _mode22Key(headerKey: string | null | undefined, cmd: string): string {
    const prof = this._normalizeProfileId(this.profileId);
    const hdr = String(headerKey || 'DEFAULT')
      .replace(/\s+/g, '')
      .toUpperCase();
    const normCmd = String(cmd || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    return `${prof}|${hdr}|${normCmd}`;
  }

  private _loadDidLengths(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw =
        localStorage.getItem(UDS_DID_LENGTHS_STORAGE_KEY) ||
        localStorage.getItem(LEGACY_DID_LENGTHS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      for (const [k, v] of Object.entries(parsed)) {
        const len = Number(v);
        const parts = k.split('|');
        // Принимаем только ключи нового формата `${profileId}|${hdr}|22xxxx`, безопасно игнорируя старые глобальные записи
        if (
          parts.length === 3 &&
          parts[0].length > 0 &&
          parts[1].length > 0 &&
          /^22[0-9A-F]{4}$/.test(parts[2]) &&
          Number.isInteger(len) &&
          len >= 1 &&
          len <= 64
        ) {
          this.mode22DataLengths.set(k, len);
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  private _saveDidLengths(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const obj: Record<string, number> = {};
      let count = 0;
      for (const [k, v] of this.mode22DataLengths.entries()) {
        obj[k] = v;
        count += 1;
        if (count >= 250) break;
      }
      localStorage.setItem(UDS_DID_LENGTHS_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // ignore storage errors
    }
  }

  getEffectiveMode01BatchSize(): number {
    return this.stnSegmentationActive ? Math.max(this.maxBatchSize, 10) : this.maxBatchSize;
  }

  getEffectiveMode22BatchSize(): number {
    return this.stnSegmentationActive
      ? Math.max(this.maxMode22BatchSize, 6)
      : this.maxMode22BatchSize;
  }

  isMultiPidAllowed(headerKey: string | null | undefined, busFormat: BusFormat): boolean {
    if (!this.multiPidEnabled) return false;
    if (busFormat !== 'CAN_11BIT' && busFormat !== 'CAN_29BIT') return false;
    return !this.disabledMultiHeaders.has(headerKey || 'DEFAULT');
  }

  isMode22MultiAllowed(headerKey: string | null | undefined, busFormat: BusFormat): boolean {
    if (!this.multiPidEnabled || !this.mode22MultiPidEnabled) return false;
    if (busFormat !== 'CAN_11BIT' && busFormat !== 'CAN_29BIT') return false;
    return !this.disabledMode22Headers.has(headerKey || 'DEFAULT');
  }

  disableMultiPidForHeader(headerKey: string | null | undefined): void {
    this.disabledMultiHeaders.add(headerKey || 'DEFAULT');
  }

  disableMode22MultiForHeader(headerKey: string | null | undefined): void {
    this.disabledMode22Headers.add(headerKey || 'DEFAULT');
  }

  recordMode22Length(
    headerKey: string | null | undefined,
    cmd: string,
    dataByteLen: number,
    persist = true
  ): void {
    const normCmd = String(cmd || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    if (!/^22[0-9A-F]{4}$/.test(normCmd)) return;
    if (!Number.isInteger(dataByteLen) || dataByteLen < 1 || dataByteLen > 64) return;
    const key = this._mode22Key(headerKey, normCmd);
    if (this.mode22DataLengths.get(key) === dataByteLen) return;
    this.mode22DataLengths.set(key, dataByteLen);
    if (persist) this._saveDidLengths();
  }

  getMode22Length(headerKey: string | null | undefined, cmd: string): number | null {
    const key = this._mode22Key(headerKey, cmd);
    const len = this.mode22DataLengths.get(key);
    return typeof len === 'number' && len > 0 ? len : null;
  }

  clearMode22Lengths(persist = true): void {
    this.mode22DataLengths.clear();
    if (persist) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(UDS_DID_LENGTHS_STORAGE_KEY);
          localStorage.removeItem(LEGACY_DID_LENGTHS_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  disableSuffix(): void {
    this.suffixSupported = false;
    this.expectedFrames.clear();
  }

  disableSuffixForCmd(baseCmd: string | null | undefined): void {
    if (baseCmd) {
      this.disabledSuffixCmds.add(baseCmd);
      this.expectedFrames.delete(baseCmd);
    }
  }

  recordLineCount(cmd: string, lineCount: number): void {
    if (!cmd || !Number.isFinite(lineCount) || lineCount < 1 || lineCount > 9) return;
    if (this.disabledSuffixCmds.has(cmd)) return;
    this.expectedFrames.set(cmd, lineCount);
  }

  private _isLearnedMode22Request(req: ObdPollRequest, headerKey: string): boolean {
    if (req.isStandardMode01 || !req.customPid) return false;
    if (!/^22[0-9A-F]{4}$/.test(req.cmd)) return false;
    if (req.customPid.responsePrefix) return false;
    return this.getMode22Length(headerKey, req.cmd) !== null;
  }

  buildBatches(
    requests: ObdPollRequest[],
    busFormat: BusFormat,
    lowPriorityPool: ObdPollRequest[] = []
  ): ObdPollBatch[] {
    // Группируем по (header || 'DEFAULT', rxFilter || '') чтобы минимизировать переключения AT SH / AT CRA
    const groups = new Map<
      string,
      { header: string | null; rxFilter: string | null; items: ObdPollRequest[] }
    >();
    const scheduledKeys = new Set<string>();

    for (const req of requests) {
      const hdr = req.header || 'DEFAULT';
      const rx = req.rxFilter || '';
      const key = `${hdr}|${rx}`;
      scheduledKeys.add(`${key}|${req.cmd}`);
      let grp = groups.get(key);
      if (!grp) {
        grp = { header: req.header || null, rxFilter: req.rxFilter || null, items: [] };
        groups.set(key, grp);
      }
      grp.items.push(req);
    }

    // Группируем резервных «попутчиков» (редкие PID с priority > 1) по той же паре header|rx
    const poolByGroup = new Map<string, ObdPollRequest[]>();
    for (const cand of lowPriorityPool) {
      const hdr = cand.header || 'DEFAULT';
      const rx = cand.rxFilter || '';
      const key = `${hdr}|${rx}`;
      if (!groups.has(key) || scheduledKeys.has(`${key}|${cand.cmd}`)) continue;
      let list = poolByGroup.get(key);
      if (!list) {
        list = [];
        poolByGroup.set(key, list);
      }
      list.push(cand);
    }

    const mode01Limit = this.getEffectiveMode01BatchSize();
    const mode22Limit = this.getEffectiveMode22BatchSize();
    const batches: ObdPollBatch[] = [];

    for (const [groupKey, grp] of groups.entries()) {
      const hdrKey = grp.header || 'DEFAULT';
      const canMulti01 = this.isMultiPidAllowed(hdrKey, busFormat);
      const canMulti22 = this.isMode22MultiAllowed(hdrKey, busFormat);
      const mode01Items: ObdPollRequest[] = [];
      const obdUdsItems: ObdPollRequest[] = [];
      const mode22Items: ObdPollRequest[] = [];
      const otherItems: ObdPollRequest[] = [];

      for (const item of grp.items) {
        if (
          item.isStandardMode01 &&
          item.pidHex &&
          /^[0-9A-F]{2}$/.test(item.pidHex) &&
          item.cmd.startsWith('22F4')
        ) {
          if (canMulti22) {
            obdUdsItems.push(item);
          } else {
            otherItems.push(item);
          }
        } else if (
          canMulti01 &&
          item.isStandardMode01 &&
          item.pidHex &&
          /^[0-9A-F]{2}$/.test(item.pidHex)
        ) {
          mode01Items.push(item);
        } else if (canMulti22 && this._isLearnedMode22Request(item, hdrKey)) {
          mode22Items.push(item);
        } else {
          otherItems.push(item);
        }
      }

      const groupPool = poolByGroup.get(groupKey) || [];

      // Упаковка редких Mode 01 PID в свободные слоты недозаполненной пачки (без новых CAN-кадров)
      if (canMulti01 && mode01Items.length > 0 && mode01Items.length % mode01Limit !== 0) {
        const freeSlots = mode01Limit - (mode01Items.length % mode01Limit);
        const existingPids = new Set(mode01Items.map((it) => it.pidHex));
        let added = 0;
        for (const cand of groupPool) {
          if (added >= freeSlots) break;
          if (
            cand.isStandardMode01 &&
            cand.pidHex &&
            /^[0-9A-F]{2}$/.test(cand.pidHex) &&
            !cand.cmd.startsWith('22F4') &&
            !existingPids.has(cand.pidHex)
          ) {
            mode01Items.push(cand);
            existingPids.add(cand.pidHex);
            added += 1;
          }
        }
      }

      // Формируем пачки Mode 01 по mode01Limit (до 6 PID на CAN, до 10 при STN STCSEGT1)
      for (let i = 0; i < mode01Items.length; i += mode01Limit) {
        const slice = mode01Items.slice(i, i + mode01Limit);
        if (slice.length > 1) {
          batches.push({
            isMulti: true,
            multiKind: 'mode01',
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `01${slice.map((s) => s.pidHex).join('')}`,
            items: slice
          });
        } else {
          batches.push({
            isMulti: false,
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `01${slice[0].pidHex}`,
            items: slice
          });
        }
      }

      // Упаковка стандартных OBD-on-UDS (22 F4 xx) в мульти-DID пачки по mode22Limit
      if (canMulti22 && obdUdsItems.length > 0 && obdUdsItems.length % mode22Limit !== 0) {
        const freeSlots = mode22Limit - (obdUdsItems.length % mode22Limit);
        const existingPids = new Set(obdUdsItems.map((it) => it.pidHex));
        let added = 0;
        for (const cand of groupPool) {
          if (added >= freeSlots) break;
          if (
            cand.isStandardMode01 &&
            cand.pidHex &&
            /^[0-9A-F]{2}$/.test(cand.pidHex) &&
            cand.cmd.startsWith('22F4') &&
            !existingPids.has(cand.pidHex)
          ) {
            obdUdsItems.push(cand);
            existingPids.add(cand.pidHex);
            added += 1;
          }
        }
      }

      for (let i = 0; i < obdUdsItems.length; i += mode22Limit) {
        const slice = obdUdsItems.slice(i, i + mode22Limit);
        if (slice.length > 1) {
          batches.push({
            isMulti: true,
            multiKind: 'mode22',
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `22${slice.map((s) => `F4${s.pidHex}`).join('')}`,
            items: slice
          });
        } else {
          batches.push({
            isMulti: false,
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `22F4${slice[0].pidHex}`,
            items: slice
          });
        }
      }

      // Дедупликация Mode 22 по команде DID и упаковка редких обученных Mode 22 PID в свободные слоты
      const mode22ByCmd = new Map<string, ObdPollRequest[]>();
      for (const item of mode22Items) {
        const list = mode22ByCmd.get(item.cmd) || [];
        list.push(item);
        mode22ByCmd.set(item.cmd, list);
      }
      if (canMulti22 && mode22ByCmd.size > 0 && mode22ByCmd.size % mode22Limit !== 0) {
        const freeSlots = mode22Limit - (mode22ByCmd.size % mode22Limit);
        let added = 0;
        for (const cand of groupPool) {
          if (added >= freeSlots) break;
          if (!mode22ByCmd.has(cand.cmd) && this._isLearnedMode22Request(cand, hdrKey)) {
            mode22ByCmd.set(cand.cmd, [cand]);
            added += 1;
          }
        }
      }

      const uniqueMode22Cmds = Array.from(mode22ByCmd.keys());
      for (let i = 0; i < uniqueMode22Cmds.length; i += mode22Limit) {
        const cmdSlice = uniqueMode22Cmds.slice(i, i + mode22Limit);
        const sliceItems: ObdPollRequest[] = [];
        for (const c of cmdSlice) {
          const grouped = mode22ByCmd.get(c);
          if (grouped) sliceItems.push(...grouped);
        }
        if (cmdSlice.length > 1) {
          const didsHex = cmdSlice.map((c) => c.slice(2, 6)).join('');
          batches.push({
            isMulti: true,
            multiKind: 'mode22',
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `22${didsHex}`,
            items: sliceItems
          });
        } else {
          batches.push({
            isMulti: false,
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: cmdSlice[0],
            items: sliceItems
          });
        }
      }

      const otherByCmd = new Map<string, ObdPollRequest[]>();
      const otherSingles: ObdPollRequest[] = [];
      for (const item of otherItems) {
        if (!item.isStandardMode01 && item.cmd) {
          const list = otherByCmd.get(item.cmd) || [];
          list.push(item);
          otherByCmd.set(item.cmd, list);
        } else {
          otherSingles.push(item);
        }
      }
      for (const [cmd, grouped] of otherByCmd.entries()) {
        batches.push({
          isMulti: false,
          header: grp.header,
          rxFilter: grp.rxFilter,
          cmd,
          items: grouped
        });
      }
      for (const item of otherSingles) {
        batches.push({
          isMulti: false,
          header: grp.header,
          rxFilter: grp.rxFilter,
          cmd: item.cmd,
          items: [item]
        });
      }
    }
    return batches;
  }

  getOptimizedWireCmd(baseCmd: string): string {
    if (this.suffixSupported === false) return baseCmd;
    if (this.disabledSuffixCmds.has(baseCmd)) return baseCmd;
    const lines = this.expectedFrames.get(baseCmd);
    if (lines && lines >= 1 && lines <= 9 && /^[0-9A-F]{4,26}$/.test(baseCmd)) {
      // Если suffixSupported === true — применяем суффикс постоянно;
      // если null (ещё не проверяли) — пробуем автозонд суффикса на первой команде с известным числом строк
      if (this.suffixSupported === true || this.suffixSupported === null) {
        return baseCmd + String(lines);
      }
    }
    return baseCmd;
  }

  confirmSuffixSuccess(): void {
    if (this.suffixSupported === null) {
      this.suffixSupported = true;
    }
  }

  hasSuffixApplied(baseCmd: string, wireCmd: string): boolean {
    return Boolean(
      baseCmd && wireCmd && wireCmd.length === baseCmd.length + 1 && wireCmd.startsWith(baseCmd)
    );
  }
}

// Зависимости расчётных/производных датчиков для умного планировщика pollCycle(activeSensorIds)
