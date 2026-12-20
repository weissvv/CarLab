/**
 * Базовый клиент IndexedDB с защитой от гонок открытия, таймаутом `onblocked`,
 * последовательной очередью записей и автовосстановлением при `InvalidStateError` / `UnknownError` (WebKit).
 */

export interface IndexedDbClientOptions {
  blockedErrorMessage?: string;
  blockedTimeoutMs?: number;
}

export abstract class IndexedDbClient {
  dbName: string;
  version: number;
  db: IDBDatabase | null = null;
  _openPromise: Promise<IDBDatabase> | null = null;
  _writeQueue: Promise<unknown> = Promise.resolve();

  protected readonly _blockedErrorMessage: string;
  protected readonly _blockedTimeoutMs: number;

  constructor(dbName: string, version: number, options: IndexedDbClientOptions = {}) {
    this.dbName = dbName;
    this.version = version;
    this._blockedErrorMessage = options.blockedErrorMessage ?? 'IndexedDB open blocked';
    this._blockedTimeoutMs = options.blockedTimeoutMs ?? 6000;
  }

  protected abstract _onUpgradeNeeded(
    db: IDBDatabase,
    event: IDBVersionChangeEvent,
    tx: IDBTransaction | null
  ): void;

  async _openDb(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    if (this._openPromise) return this._openPromise;

    const openPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      let blockedTimer: ReturnType<typeof setTimeout> | null = null;
      const clearPending = () => {
        if (blockedTimer !== null) {
          clearTimeout(blockedTimer);
          blockedTimer = null;
        }
        if (this._openPromise === openPromise) {
          this._openPromise = null;
        }
      };

      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open(this.dbName, this.version);
      } catch (syncErr) {
        settled = true;
        clearPending();
        reject(syncErr);
        return;
      }

      req.onupgradeneeded = (e: IDBVersionChangeEvent) => {
        const target = e.target as IDBOpenDBRequest | null;
        const db = target?.result ?? req.result;
        const tx = target?.transaction ?? req.transaction;
        this._onUpgradeNeeded(db, e, tx);
      };

      req.onsuccess = (e: Event) => {
        const target = e.target as IDBOpenDBRequest | null;
        const db = target?.result ?? req.result;
        if (settled) {
          try {
            db.close();
          } catch {
            // ignore close errors on stale open
          }
          return;
        }
        settled = true;
        clearPending();
        db.onclose = () => {
          if (this.db === db) this.db = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore close errors on versionchange
          }
          if (this.db === db) this.db = null;
        };
        this.db = db;
        resolve(db);
      };

      req.onerror = (e: Event) => {
        if (settled) return;
        settled = true;
        clearPending();
        const target = e.target as IDBOpenDBRequest | null;
        reject(target?.error ?? req.error ?? new Error('IndexedDB open error'));
      };

      req.onblocked = () => {
        if (settled || blockedTimer !== null) return;
        blockedTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          clearPending();
          reject(new Error(this._blockedErrorMessage));
        }, this._blockedTimeoutMs);
      };
    });

    this._openPromise = openPromise;
    openPromise.catch(() => {
      if (this._openPromise === openPromise) {
        this._openPromise = null;
      }
    });
    return openPromise;
  }

  async _withDb<T>(fn: (db: IDBDatabase) => Promise<T> | T): Promise<T> {
    let db = await this._openDb();
    try {
      return await fn(db);
    } catch (err) {
      const errObj = err as { name?: unknown; message?: unknown } | null;
      const name = typeof errObj?.name === 'string' ? errObj.name : '';
      const msg = typeof errObj?.message === 'string' ? errObj.message : '';
      if (
        name === 'InvalidStateError' ||
        name === 'UnknownError' ||
        /closing|closed|lost|terminated|connection/i.test(msg)
      ) {
        try {
          if (db && typeof db.close === 'function') db.close();
        } catch {
          // ignore close errors on broken connection
        }
        if (this.db === db) this.db = null;
        db = await this._openDb();
        return await fn(db);
      }
      throw err;
    }
  }

  _enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this._writeQueue.catch(() => {}).then(task);
    this._writeQueue = next.catch(() => {});
    return next;
  }
}
