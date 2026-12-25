/**
 * Изолированное хранилище сырых диагностических логов ELM327 / K-Line (IndexedDB `CarLab_RawLogs` v1)
 * и высокоскоростной «чёрный ящик» (`RawCommandLogger`) на 45 000 записей.
 */

import { IndexedDbClient } from './indexed-db';

export interface RawLogStats {
  tx: number;
  rx: number;
  info: number;
  warn: number;
  err: number;
  sys: number;
  timeout: number;
  nak7f: number;
  reconnect: number;
}

export interface RawLogEntry {
  seq: number;
  ts: number;
  dt: number;
  rtt: number | null;
  tab: string;
  type: string;
  msg: string;
  text: string | null;
}

export type RawLogCompactTuple = [number, number, number, number | null, string, string, string];

export interface RawLogMeta {
  id: number;
  dateStr: string;
  fileName: string;
  appVersion: string;
  deviceName: string;
  entryCount: number;
  droppedCount: number;
  errorCount: number;
  timeoutCount: number;
  nak7fCount: number;
  reason: string;
  updatedAt: number;
}

export interface RawLogSessionSnapshot {
  id: number;
  startedAt: number;
  connectedAt: number | null;
  tripStartedAt: number | null;
  exportedAt: number;
  dateStr: string;
  fileName: string;
  appVersion: string;
  deviceName: string;
  suffixSupported?: boolean;
  activeTab: string;
  stateSummary: string;
  userAgent: string;
  droppedCount: number;
  reason: string;
  stats: RawLogStats;
  entries: RawLogCompactTuple[];
}

export interface RawLogRecordMeta {
  rttMs?: number;
  timeoutMs?: number;
  writeMode?: string;
  ts?: number;
  isTimeout?: boolean;
  timeout?: boolean;
  [key: string]: unknown;
}

export interface RawLogContext {
  connectedAt?: number | null;
  tripStartedAt?: number | null;
  deviceName?: string;
  suffixSupported?: boolean;
  activeTab?: string;
  stateSummary?: string;
}

export interface RawLogPersistOptions {
  minEntries?: number;
  force?: boolean;
  minIntervalMs?: number;
  maxEntries?: number;
  strictMaxEntries?: boolean;
}

interface LegacyWindowBridge {
  M73_APP_VERSION?: string;
  M73Native?: {
    isNative(): boolean;
    saveAndShareBlob(
      fileName: string,
      blob: Blob,
      mimeType?: string
    ): Promise<{ savedToDownloads?: boolean; publicPath?: string } | null | undefined>;
  };
  M73App?: {
    showAlert?: (msg: string, opts?: { title?: string }) => unknown;
    showToast?: (msg: string, durationMs?: number) => unknown;
  };
}

function getWindowBridge(): LegacyWindowBridge | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as LegacyWindowBridge;
}

function getEventError(event: Event | null | undefined): unknown {
  const target = event?.target as { error?: unknown } | null | undefined;
  return target?.error;
}

function isQuotaError(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null;
  if (!e) return false;
  return (
    e.name === 'QuotaExceededError' || (typeof e.message === 'string' && /quota/i.test(e.message))
  );
}

/**
 * Изолированное хранилище сырых диагностических логов ELM327 / K-Line (IndexedDB `CarLab_RawLogs` v1).
 * Хранит до 5 последних сессий/инцидентов без пересечения с базой телеметрии поездок.
 */
export class RawLogStorage extends IndexedDbClient {
  storeName = 'raw_logs';
  metaStoreName = 'raw_logs_meta';

  constructor() {
    super('CarLab_RawLogs', 1, { blockedErrorMessage: 'IndexedDB raw logs open blocked' });
  }

  protected _onUpgradeNeeded(db: IDBDatabase): void {
    if (!db.objectStoreNames.contains(this.storeName)) {
      db.createObjectStore(this.storeName, { keyPath: 'id' });
    }
    if (!db.objectStoreNames.contains(this.metaStoreName)) {
      db.createObjectStore(this.metaStoreName, { keyPath: 'id' });
    }
  }

  async saveSession(
    sessionPayload: RawLogSessionSnapshot | null | undefined,
    maxCount = 5
  ): Promise<RawLogMeta | null> {
    if (!sessionPayload?.entries || sessionPayload.entries.length === 0) {
      return null;
    }
    const task = async (): Promise<RawLogMeta> => {
      const meta: RawLogMeta = {
        id: sessionPayload.id,
        dateStr: sessionPayload.dateStr,
        fileName: sessionPayload.fileName,
        appVersion: sessionPayload.appVersion || '',
        deviceName: sessionPayload.deviceName || '—',
        entryCount: sessionPayload.entries.length,
        droppedCount: sessionPayload.droppedCount || 0,
        errorCount: sessionPayload.stats ? sessionPayload.stats.err : 0,
        timeoutCount: sessionPayload.stats ? sessionPayload.stats.timeout : 0,
        nak7fCount: sessionPayload.stats ? sessionPayload.stats.nak7f : 0,
        reason: sessionPayload.reason || 'сессия',
        updatedAt: Date.now()
      };

      const writeTx = () =>
        this._withDb(
          (db) =>
            new Promise<RawLogMeta>((resolve, reject) => {
              const tx = db.transaction([this.storeName, this.metaStoreName], 'readwrite');
              tx.objectStore(this.storeName).put(sessionPayload);
              tx.objectStore(this.metaStoreName).put(meta);
              tx.oncomplete = () => resolve(meta);
              tx.onerror = (e) =>
                reject(getEventError(e) || tx.error || new Error('IndexedDB raw log write error'));
              tx.onabort = (e) =>
                reject(tx.error || getEventError(e) || new Error('IndexedDB raw log tx aborted'));
            })
        );

      try {
        await writeTx();
      } catch (err) {
        if (!isQuotaError(err)) throw err;
        await this._pruneOldLogs(1, sessionPayload.id);
        await writeTx();
      }

      try {
        await this._pruneOldLogs(maxCount, sessionPayload.id);
      } catch {
        // ignore prune failures
      }
      return meta;
    };

    return this._enqueueWrite(task);
  }

  async _pruneOldLogs(maxCount = 5, keepId: number | null = null): Promise<boolean | undefined> {
    const list = await this.getAllMeta();
    const candidates = keepId !== null ? list.filter((i) => i.id !== keepId) : list;
    const allowedOthers = keepId !== null ? Math.max(0, maxCount - 1) : maxCount;
    if (candidates.length > allowedOthers) {
      candidates.sort((a, b) => b.id - a.id);
      const toDelete = candidates.slice(allowedOthers);
      return this._withDb(
        (db) =>
          new Promise<boolean>((resolve) => {
            const tx = db.transaction([this.storeName, this.metaStoreName], 'readwrite');
            const store = tx.objectStore(this.storeName);
            const metaStore = tx.objectStore(this.metaStoreName);
            for (const item of toDelete) {
              store.delete(item.id);
              metaStore.delete(item.id);
            }
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
          })
      );
    }
  }

  async getAllMeta(): Promise<RawLogMeta[]> {
    return this._withDb(
      (db) =>
        new Promise<RawLogMeta[]>((resolve, reject) => {
          const tx = db.transaction(this.metaStoreName, 'readonly');
          tx.onabort = (e) =>
            reject(
              tx.error || getEventError(e) || new Error('IndexedDB raw logs readonly tx aborted')
            );
          tx.onerror = (e) =>
            reject(
              tx.error || getEventError(e) || new Error('IndexedDB raw logs readonly tx error')
            );
          const req = tx.objectStore(this.metaStoreName).getAll();
          req.onsuccess = (e) => {
            try {
              const target = e.target as IDBRequest<RawLogMeta[]> | null;
              const meta = target?.result ? target.result.slice() : [];
              meta.sort((a, b) => b.id - a.id);
              resolve(meta);
            } catch (err) {
              reject(err);
            }
          };
          req.onerror = (e) => reject(getEventError(e) || req.error);
        })
    );
  }

  async getSession(id: number): Promise<RawLogSessionSnapshot | undefined> {
    return this._withDb(
      (db) =>
        new Promise<RawLogSessionSnapshot | undefined>((resolve, reject) => {
          const tx = db.transaction(this.storeName, 'readonly');
          tx.onabort = (e) =>
            reject(
              tx.error || getEventError(e) || new Error('IndexedDB raw log getSession aborted')
            );
          tx.onerror = (e) =>
            reject(tx.error || getEventError(e) || new Error('IndexedDB raw log getSession error'));
          const req = tx.objectStore(this.storeName).get(id);
          req.onsuccess = () => resolve(req.result as RawLogSessionSnapshot | undefined);
          req.onerror = (e) => reject(getEventError(e) || req.error);
        })
    );
  }

  async deleteSession(id: number): Promise<boolean> {
    return this._enqueueWrite(() =>
      this._withDb(
        (db) =>
          new Promise<boolean>((resolve, reject) => {
            const tx = db.transaction([this.storeName, this.metaStoreName], 'readwrite');
            tx.objectStore(this.storeName).delete(id);
            tx.objectStore(this.metaStoreName).delete(id);
            tx.oncomplete = () => resolve(true);
            tx.onerror = (e) => reject(getEventError(e) || tx.error);
            tx.onabort = (e) =>
              reject(tx.error || getEventError(e) || new Error('IndexedDB raw log delete aborted'));
          })
      )
    );
  }

  async clearAll(): Promise<boolean> {
    return this._enqueueWrite(() =>
      this._withDb(
        (db) =>
          new Promise<boolean>((resolve, reject) => {
            const tx = db.transaction([this.storeName, this.metaStoreName], 'readwrite');
            tx.objectStore(this.storeName).clear();
            tx.objectStore(this.metaStoreName).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = (e) => reject(getEventError(e) || tx.error);
            tx.onabort = (e) =>
              reject(tx.error || getEventError(e) || new Error('IndexedDB raw log clear aborted'));
          })
      )
    );
  }
}

/**
 * Высокоскоростной «чёрный ящик» (Flight Recorder) сырого обмена ELM327 / K-Line.
 * Кольцевой буфер O(1) на 45 000 записей без форматирования строк и DOM-операций в горячем цикле опроса.
 */
export class RawCommandLogger {
  capacity: number;
  storage: RawLogStorage;
  appVersion: string;

  _ring: Array<RawLogEntry | undefined> = [];
  _writePos = 0;
  _count = 0;
  _dropped = 0;
  _seq = 0;
  _lastMono = 0;
  _lastSavedSeq = 0;
  _lastSavedEntryCount = 0;
  _lastAutoSaveAt = -Infinity;
  _saveInFlight = 0;
  sessionId = 0;
  startedAt = 0;
  stats: RawLogStats = {
    tx: 0,
    rx: 0,
    info: 0,
    warn: 0,
    err: 0,
    sys: 0,
    timeout: 0,
    nak7f: 0,
    reconnect: 0
  };

  constructor(capacity = 45000) {
    this.capacity = capacity;
    this.storage = new RawLogStorage();
    const win = getWindowBridge();
    this.appVersion = win?.M73_APP_VERSION ? win.M73_APP_VERSION : 'v61.7';
    this._resetRing();
  }

  _resetRing(): void {
    this._ring = new Array<RawLogEntry | undefined>(this.capacity);
    this._writePos = 0;
    this._count = 0;
    this._dropped = 0;
    this._seq = 0;
    this._lastMono = 0;
    this._lastSavedSeq = 0;
    this._lastSavedEntryCount = 0;
    this._lastAutoSaveAt = -Infinity;
    this._saveInFlight = 0;
    this.sessionId = Date.now();
    this.startedAt = this.sessionId;
    this.stats = {
      tx: 0,
      rx: 0,
      info: 0,
      warn: 0,
      err: 0,
      sys: 0,
      timeout: 0,
      nak7f: 0,
      reconnect: 0
    };
  }

  static shortTab(tabId?: string): string {
    if (tabId === 'tab-dashboard') return 'dash';
    if (tabId === 'tab-dtc') return 'dtc';
    if (tabId === 'tab-adc') return 'adc';
    if (tabId === 'tab-actuators') return 'act';
    if (tabId === 'tab-terminal') return 'term';
    return tabId ? String(tabId).slice(0, 6) : '-';
  }

  /**
   * Запись одного события за O(1) без аллокации Date и без форматирования строк.
   */
  record(
    type: string,
    msg: unknown,
    tabId = '',
    meta: RawLogRecordMeta | null = null
  ): RawLogEntry {
    const mono = performance.now();
    const dt = this._lastMono > 0 ? Math.max(0, Math.round(mono - this._lastMono)) : 0;
    this._lastMono = mono;

    const seq = ++this._seq;
    const textMsg =
      typeof msg === 'string' ? msg : String(msg === undefined || msg === null ? '' : msg);
    const rtt = meta && typeof meta.rttMs === 'number' ? meta.rttMs : null;
    const extra =
      meta && type === 'tx' && meta.timeoutMs
        ? ` [to=${meta.timeoutMs}ms wr=${meta.writeMode || '?'}]`
        : '';
    const customTs =
      meta && typeof meta.ts === 'number' && Number.isFinite(meta.ts) && meta.ts > 0
        ? meta.ts
        : null;
    const entry: RawLogEntry = {
      seq,
      ts: customTs !== null ? customTs : Date.now(),
      dt: customTs !== null ? 0 : dt,
      rtt,
      tab: RawCommandLogger.shortTab(tabId),
      type: type || 'info',
      msg: extra ? textMsg + extra : textMsg,
      text: null
    };

    this._ring[this._writePos] = entry;
    this._writePos = (this._writePos + 1) % this.capacity;
    if (this._count < this.capacity) {
      this._count++;
    } else {
      this._dropped++;
    }

    if (type === 'tx') this.stats.tx++;
    else if (type === 'rx') {
      this.stats.rx++;
      // Отрицательный ответ KWP2000/UDS (7F <SID> <NRC>) короткий; длинные кадры 6101/6103 отсекаются за O(1)
      if (textMsg.length <= 40 && /7F/i.test(textMsg)) {
        const cleanRx = textMsg.replace(/[\s\r\n>]+/g, '').toUpperCase();
        if (
          /^(?:(?:[0-7][0-9A-F]{2}|[01][0-9A-F]{7})?03|(?:FF)*(?:83|80[0-9A-F]{2})[0-9A-F]{4})?7F[0-9A-F]{4}/.test(
            cleanRx
          ) ||
          /(?:^|[\s↵])7F\s*[0-9A-F]{2}\s*[0-9A-F]{2}/i.test(textMsg)
        ) {
          this.stats.nak7f++;
        }
      }
    } else if (type === 'err') {
      this.stats.err++;
      if (meta && (meta.isTimeout || meta.timeout)) this.stats.timeout++;
    } else if (type === 'warn') this.stats.warn++;
    else if (type === 'sys') {
      this.stats.sys++;
      if (textMsg.startsWith('RECONNECT_START')) this.stats.reconnect++;
    } else {
      this.stats.info++;
    }

    return entry;
  }

  get count(): number {
    return this._count;
  }

  get dropped(): number {
    return this._dropped;
  }

  get totalSeq(): number {
    return this._seq;
  }

  clear(): void {
    this._resetRing();
  }

  /**
   * Возвращает последние limit записей в хронологическом порядке (для быстрого рендера DOM-терминала).
   */
  getTail(limit = 300): RawLogEntry[] {
    const n = Math.min(limit, this._count);
    if (n <= 0) return [];
    const out = new Array<RawLogEntry>(n);
    let idx = (this._writePos - n + this.capacity) % this.capacity;
    for (let i = 0; i < n; i++) {
      out[i] = this._ring[idx] as RawLogEntry;
      idx = (idx + 1) % this.capacity;
    }
    return out;
  }

  getAllEntries(maxEntries = this.capacity): RawLogEntry[] {
    return this.getTail(Math.min(maxEntries, this._count));
  }

  static formatTimeMs(ts?: number): string {
    const d = new Date(ts || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
  }

  static formatDateTime(ts?: number): string {
    const d = new Date(ts || Date.now());
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mo}.${yyyy} ${hh}:${mm}`;
  }

  static formatDateTimeMs(ts?: number): string {
    const d = new Date(ts || Date.now());
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}.${mo}.${yyyy} ${RawCommandLogger.formatTimeMs(d.getTime())}`;
  }

  static sanitizeMsg(msg: unknown): string {
    return String(msg === undefined || msg === null ? '' : msg)
      .replace(/\r\n/g, ' ↵ ')
      .replace(/[\r\n]/g, ' ↵ ')
      .trim();
  }

  /**
   * Компактная строка для отображения внутри вкладки «Терминал».
   */
  static formatTerminalLine(entry: RawLogEntry): string {
    if (entry.text) return entry.text;
    const t = RawCommandLogger.formatTimeMs(entry.ts);
    const rttPart = entry.rtt !== null && entry.rtt !== undefined ? ` ${entry.rtt}ms` : '';
    const dtPart = entry.dt > 0 ? ` +${entry.dt}ms` : '';
    const tag = String(entry.type || 'info').toUpperCase();
    entry.text = `[${t}${dtPart}${rttPart}] ${tag}: ${RawCommandLogger.sanitizeMsg(entry.msg)}`;
    return entry.text;
  }

  buildSessionSnapshot(
    context: RawLogContext = {},
    reason = 'manual',
    maxEntries = this.capacity
  ): RawLogSessionSnapshot {
    const entries = this.getAllEntries(maxEntries);
    const id = this.sessionId;
    const now = new Date(id);
    const fileDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;

    // Компактные кортежи [seq, ts, dt, rtt, tab, type, msg] для быстрого structured clone в IndexedDB
    const compact = new Array<RawLogCompactTuple>(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      compact[i] = [e.seq, e.ts, e.dt, e.rtt, e.tab, e.type, e.msg];
    }

    return {
      id,
      startedAt: this.startedAt,
      connectedAt: context.connectedAt || null,
      tripStartedAt: context.tripStartedAt || null,
      exportedAt: Date.now(),
      dateStr: RawCommandLogger.formatDateTime(id),
      fileName: `CarLab_RawLog_${fileDateStr}.txt`,
      appVersion: this.appVersion,
      deviceName: context.deviceName || '—',
      suffixSupported: context.suffixSupported,
      activeTab: context.activeTab || '-',
      stateSummary: context.stateSummary || '',
      userAgent: typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '',
      droppedCount: this._dropped,
      reason,
      stats: { ...this.stats },
      entries: compact
    };
  }

  /**
   * Сборка человекочитаемого инженерного .log файла с шапкой, статистикой и миллисекундными таймингами.
   */
  static formatLogFileText(snapshot: RawLogSessionSnapshot): string {
    const lines: string[] = [];
    const st = snapshot.stats || ({} as Partial<RawLogStats>);
    const suffixText =
      snapshot.suffixSupported === true
        ? 'true (21011 / 21031)'
        : snapshot.suffixSupported === false
          ? 'false (2101 / 2103)'
          : 'unknown';
    const win = getWindowBridge();

    lines.push('================================================================================');
    lines.push('CARLAB — RAW DIAGNOSTIC FLIGHT LOG');
    lines.push('================================================================================');
    lines.push(`App Version:    ${snapshot.appVersion || win?.M73_APP_VERSION || 'v61.7'}`);
    lines.push(`Session ID:     ${snapshot.id}`);
    lines.push(
      `Started At:     ${RawCommandLogger.formatDateTimeMs(snapshot.startedAt || snapshot.id)} (${new Date(snapshot.startedAt || snapshot.id).toISOString()})`
    );
    if (snapshot.connectedAt) {
      lines.push(
        `Connected At:   ${RawCommandLogger.formatDateTimeMs(snapshot.connectedAt)} (${new Date(snapshot.connectedAt).toISOString()})`
      );
    }
    if (snapshot.tripStartedAt) {
      lines.push(
        `Trip Started:   ${RawCommandLogger.formatDateTimeMs(snapshot.tripStartedAt)} (${new Date(snapshot.tripStartedAt).toISOString()})`
      );
    }
    lines.push(
      `Saved/Exported: ${RawCommandLogger.formatDateTimeMs(snapshot.exportedAt || Date.now())} (${new Date(snapshot.exportedAt || Date.now()).toISOString()})`
    );
    lines.push(`Trigger Reason: ${snapshot.reason || 'manual'}`);
    lines.push(`Device:         ${snapshot.deviceName || '—'}`);
    lines.push(`ECU Suffix '1': ${suffixText}`);
    lines.push(`Active Tab:     ${snapshot.activeTab || '-'}`);
    if (snapshot.stateSummary) {
      lines.push(`App State:      ${snapshot.stateSummary}`);
    }
    lines.push(`User-Agent:     ${snapshot.userAgent || '-'}`);
    lines.push(
      `Entries:        ${snapshot.entries ? snapshot.entries.length : 0} (dropped by ring: ${snapshot.droppedCount || 0})`
    );
    lines.push(
      `Stats:          TX=${st.tx || 0} | RX=${st.rx || 0} | INFO=${st.info || 0} | WARN=${st.warn || 0} | ERR=${st.err || 0} | SYS=${st.sys || 0} | TIMEOUT=${st.timeout || 0} | 7F=${st.nak7f || 0} | RECONNECT=${st.reconnect || 0}`
    );
    lines.push('================================================================================');
    lines.push('SEQ    TIME           +DELTA   RTT     TAB   TYPE  MESSAGE');
    lines.push('--------------------------------------------------------------------------------');

    const entries = snapshot.entries || [];
    for (let i = 0; i < entries.length; i++) {
      const row = entries[i];
      const seq = String(row[0]).padStart(6, '0');
      const timeStr = RawCommandLogger.formatTimeMs(row[1]);
      const dtStr = `+${row[2]}ms`.padStart(8, ' ');
      const rttStr =
        row[3] !== null && row[3] !== undefined ? `${row[3]}ms`.padStart(6, ' ') : '     -';
      const tabStr = String(row[4] || '-').padEnd(5, ' ');
      const typeStr = String(row[5] || 'info')
        .toUpperCase()
        .padEnd(5, ' ');
      const msgStr = RawCommandLogger.sanitizeMsg(row[6]);
      lines.push(`${seq} ${timeStr} ${dtStr} ${rttStr}  ${tabStr} ${typeStr} ${msgStr}`);
    }

    lines.push('================================================================================');
    return lines.join('\r\n');
  }

  /**
   * Асинхронное сохранение снимка в IndexedDB с троттлингом (никогда не вызывается в цикле кадров).
   */
  async persistSnapshot(
    context: RawLogContext = {},
    reason = 'auto',
    options: RawLogPersistOptions = {}
  ): Promise<RawLogMeta | null> {
    if (this._count < (options.minEntries || 3)) return null;
    if (!options.force && this._seq === this._lastSavedSeq) return null;
    const nowWall = Date.now();
    const minIntervalMs = options.minIntervalMs || 0;
    const elapsedWall = nowWall - this._lastAutoSaveAt;
    if (!options.force && minIntervalMs > 0 && elapsedWall >= 0 && elapsedWall < minIntervalMs) {
      return null;
    }
    if (this._saveInFlight > 0 && !options.force) return null;

    this._saveInFlight++;
    const seqAtStart = this._seq;
    const sessionAtStart = this.sessionId;
    try {
      const requestedMax = options.maxEntries || this.capacity;
      // Не перезаписываем более полный уже сохранённый снимок сессии урезанным хвостом на pagehide
      if (
        options.strictMaxEntries &&
        this._lastSavedEntryCount > 0 &&
        requestedMax < this._lastSavedEntryCount
      ) {
        return null;
      }
      const effectiveMax = options.strictMaxEntries
        ? Math.min(this.capacity, requestedMax)
        : Math.min(this.capacity, Math.max(requestedMax, this._lastSavedEntryCount || 0));
      const snapshot = this.buildSessionSnapshot(context, reason, effectiveMax);
      const savedMeta = await this.storage.saveSession(snapshot, 5);
      if (savedMeta && this.sessionId === sessionAtStart) {
        this._lastAutoSaveAt = nowWall;
        this._lastSavedSeq = Math.max(this._lastSavedSeq, seqAtStart);
        this._lastSavedEntryCount = Math.max(this._lastSavedEntryCount, snapshot.entries.length);
      }
      return savedMeta;
    } catch {
      return null;
    } finally {
      if (this.sessionId === sessionAtStart) {
        this._saveInFlight = Math.max(0, this._saveInFlight - 1);
      }
    }
  }

  async shareOrDownloadText(content: string, fileName: string): Promise<boolean> {
    const blob = new Blob([`\uFEFF${content}`], { type: 'text/plain;charset=utf-8;' });

    const win = getWindowBridge();
    if (win?.M73Native?.isNative()) {
      const res = await win.M73Native.saveAndShareBlob(fileName, blob, 'text/plain');
      if (
        res?.savedToDownloads &&
        res.publicPath &&
        win.M73App &&
        typeof win.M73App.showToast === 'function'
      ) {
        win.M73App.showToast(`Сохранено: ${res.publicPath}`, 3500);
      }
      return true;
    }

    let file: File | null = null;
    let canShareText = false;
    try {
      file = new File([blob], fileName, { type: 'text/plain' });
      canShareText = Boolean(navigator.canShare?.({ files: [file] }));
    } catch {
      // ignore File/canShare unavailability
    }

    if (canShareText && file) {
      try {
        await navigator.share({ files: [file] });
        return true;
      } catch (err) {
        const errObj = err as { name?: unknown } | null;
        if (errObj?.name === 'AbortError') return false;
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
  }

  async exportCurrentLog(context: RawLogContext = {}): Promise<boolean> {
    if (this._count === 0) {
      const win = getWindowBridge();
      if (win?.M73App && typeof win.M73App.showAlert === 'function') {
        win.M73App.showAlert('В буфере терминала пока нет записей для экспорта.', {
          title: 'Экспорт сырого лога'
        });
      } else if (typeof alert === 'function') {
        alert('В буфере терминала пока нет записей для экспорта.');
      }
      return false;
    }
    const snapshot = this.buildSessionSnapshot(context, 'manual_export', this.capacity);
    const text = RawCommandLogger.formatLogFileText(snapshot);
    return this.shareOrDownloadText(text, snapshot.fileName);
  }

  async exportSavedSession(id: number): Promise<boolean> {
    const snapshot = await this.storage.getSession(id);
    if (!snapshot?.entries || snapshot.entries.length === 0) {
      const win = getWindowBridge();
      if (win?.M73App && typeof win.M73App.showAlert === 'function') {
        win.M73App.showAlert('Сохранённый сырой лог не найден или пуст.', { title: 'Архив логов' });
      }
      return false;
    }
    const text = RawCommandLogger.formatLogFileText(snapshot);
    const rawName = snapshot.fileName || `CarLab_RawLog_${id}.txt`;
    const fileName = rawName.toLowerCase().endsWith('.txt')
      ? rawName
      : `${rawName.replace(/\.[^/.]+$/, '')}.txt`;
    return this.shareOrDownloadText(text, fileName);
  }
}
