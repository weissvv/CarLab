/**
 * Хранилище телеметрии поездок (`CarLab_Logs` v3) и скоростной CSV-логгер (`TripLogger`).
 * Стандартный CSV-формат телеметрии CarLab (66 каналов, разделитель ';', десятичная запятая ',').
 */

import { IndexedDbClient } from './indexed-db';

export type TripCell = number | string | boolean | null | undefined;
export type TripTuple = TripCell[];
export type TripLegacyRecord = Record<string, TripCell>;
export type TripRecordRow = TripTuple | TripLegacyRecord;

export interface TripExtraColumn {
  key: string;
  title: string;
  isCustom?: boolean;
}

export interface TripMeta {
  id: number;
  dateStr: string;
  fileName: string;
  pointCount: number;
  maxRpm: number;
  schemaVersion?: number;
}

export interface TripHeader extends TripMeta {
  chunked: boolean;
  chunkCount: number;
  columns?: string[];
  flagRange?: [number, number];
}

export interface TripChunk {
  tripId: number;
  chunkIndex: number;
  rows: TripRecordRow[];
}

export interface TripData extends TripHeader {
  records?: TripRecordRow[];
}

export interface TripStats {
  count: number;
  hz: number;
  ms: number;
}

export interface TripAddPointOptions {
  timestampMs?: number;
  intervalMs?: number;
  skipCadence?: boolean;
  skipCheckpoint?: boolean;
}

export interface TripTelemetryFlags {
  idle?: boolean;
  fullLoad?: boolean;
  knock?: boolean;
  fuelCut?: boolean;
  lambda?: boolean;
  o2Ready?: boolean;
  o2_2_loop?: boolean;
  o2_2_ready?: boolean;
  fuelPump?: boolean;
  fan1?: boolean;
  fan2?: boolean;
  mil?: boolean;
  acRequest?: boolean;
  acAllowed?: boolean;
  purgeActive?: boolean;
  roughRoadFlag?: boolean;
}

export interface TripTelemetryMisfires {
  cyl1?: number;
  cyl2?: number;
  cyl3?: number;
  cyl4?: number;
  total?: number;
  cylSum?: number;
}

export interface TripTelemetryParams {
  rpm?: number;
  speed?: number;
  throttle?: number;
  frlLoad?: number;
  calcLoad?: number;
  altitudeFactor?: number;
  maf?: number;
  cycleAir?: number;
  injTime?: number;
  dutyCycle?: number;
  fuelRate?: number;
  spark?: number;
  sparkRetard?: number;
  knockVolt?: number;
  temp?: number;
  tempAtStart?: number;
  intakeTemp?: number;
  voltage?: number;
  idleTarget?: number;
  idleRpm?: number;
  iacSteps?: number;
  airTargetIdle?: number;
  idleAdapt?: number;
  idleTorqueI?: number;
  idleTorquePD?: number;
  o2Volt?: number;
  o2Volt2?: number;
  lambdaCorr?: number;
  targetLambda?: number;
  multAdapt?: number;
  addAdapt?: number;
  o2Period?: number;
  o2_2_integralDelay?: number;
  purgeRate?: number;
  roughRoad?: number;
  unbalanceRpm?: number;
  damperAdapt?: number;
  enginePower?: number;
  engineTorque?: number;
  timeSinceReset?: number;
  timeSinceResetHours?: number;
  dtcCount?: number;
  flags?: TripTelemetryFlags;
  misfires?: TripTelemetryMisfires;
  customSensors?: Record<string, unknown>;
  [key: string]: unknown;
}

interface LegacyWindowBridge {
  M73Native?: {
    isNative(): boolean;
    saveAndShareBlob(
      fileName: string,
      blob: Blob,
      mimeType?: string
    ): Promise<{ savedToDownloads?: boolean; publicPath?: string } | null | undefined>;
  };
  M73App?: {
    wakeLockMgr?: { request(): unknown; release(): unknown };
    bgKeeper?: { start(): unknown; stop(): unknown };
    elm?: { isConnected?: boolean };
    peakRpm?: number;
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
 * Хранилище логов в энергонезависимой памяти браузера (IndexedDB `CarLab_Logs` v3).
 * Автоматически сохраняет поездки при выключении зажигания и защищает от потери данных.
 */
export class TripStorage extends IndexedDbClient {
  static CHUNK_SIZE = 1000;

  storeName = 'trips';
  metaStoreName = 'trips_meta';
  chunkStoreName = 'trip_chunks';

  constructor() {
    super('CarLab_Logs', 3, { blockedErrorMessage: 'IndexedDB open blocked' });
  }

  protected _onUpgradeNeeded(
    db: IDBDatabase,
    e: IDBVersionChangeEvent,
    tx: IDBTransaction | null
  ): void {
    if (!db.objectStoreNames.contains(this.storeName)) {
      db.createObjectStore(this.storeName, { keyPath: 'id' });
    }
    if (!db.objectStoreNames.contains(this.metaStoreName)) {
      db.createObjectStore(this.metaStoreName, { keyPath: 'id' });
    }
    if (!db.objectStoreNames.contains(this.chunkStoreName)) {
      const chunkStore = db.createObjectStore(this.chunkStoreName, {
        keyPath: ['tripId', 'chunkIndex']
      });
      chunkStore.createIndex('by_trip', 'tripId', { unique: false });
    }
    // Миграция метаданных существующих поездок с v1 без потери логов
    if (e.oldVersion > 0 && e.oldVersion < 2 && tx) {
      const metaStore = tx.objectStore(this.metaStoreName);
      tx.objectStore(this.storeName).openCursor().onsuccess = (ev: Event) => {
        const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null> | null)?.result;
        if (cursor) {
          const t = cursor.value as TripMeta;
          metaStore.put({
            id: t.id,
            dateStr: t.dateStr,
            fileName: t.fileName,
            pointCount: t.pointCount,
            maxRpm: t.maxRpm
          });
          cursor.continue();
        }
      };
    }
  }

  /**
   * Инкрементальное сохранение поездки чанками по 1000 строк (O(1) на чекпоинт независимо от длины поездки).
   * Полностью устраняет фризы structured clone на длинных поездках (1.5–2.5 ч) на iOS.
   */
  async saveTrip(
    records: TripRecordRow[] | null | undefined,
    maxRpm = 0,
    existingId: number | null = null,
    skipPrune = false,
    fromIndex = 0,
    customColumns: string[] | null = null
  ): Promise<TripHeader | null> {
    if (!records || records.length === 0) return null;
    const chunkSize = TripStorage.CHUNK_SIZE;
    const totalCount = records.length;
    const isCompact = Array.isArray(records[0]);
    const safeFrom = Math.max(0, Math.min(fromIndex || 0, totalCount));
    const endChunk = Math.floor((totalCount - 1) / chunkSize);
    const startChunk = safeFrom < totalCount ? Math.floor(safeFrom / chunkSize) : endChunk + 1;

    // Снимаем только незафиксированные чанки и ширину строки прямо сейчас (O(1) памяти и времени) —
    // без удержания ссылки на весь массив records в замыкании _writeQueue
    const firstRowWidth = isCompact ? (records[0] as TripTuple).length : 0;
    const chunksToWrite: TripChunk[] = [];
    for (let c = startChunk; c <= endChunk; c++) {
      const start = c * chunkSize;
      const end = Math.min(totalCount, start + chunkSize);
      chunksToWrite.push({
        tripId: existingId || 0,
        chunkIndex: c,
        rows: records.slice(start, end)
      });
    }

    const task = async (): Promise<TripHeader> => {
      const tripId = existingId || Date.now();
      for (let i = 0; i < chunksToWrite.length; i++) {
        chunksToWrite[i].tripId = tripId;
      }
      const now = new Date(tripId);
      const dateFormatted = `${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.${now.getFullYear()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const fileDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;

      const columns = isCompact
        ? Array.isArray(customColumns) && customColumns.length === firstRowWidth
          ? customColumns.slice()
          : Array.isArray(TripLogger.COLUMNS)
            ? TripLogger.COLUMNS
            : undefined
        : undefined;
      const flagRange: [number, number] | undefined = isCompact
        ? [TripLogger.FLAG_START, TripLogger.FLAG_END]
        : undefined;

      const meta: TripMeta = {
        id: tripId,
        dateStr: dateFormatted,
        fileName: `CarLab_Trip_${fileDateStr}.csv`,
        pointCount: totalCount,
        maxRpm,
        schemaVersion: isCompact ? 3 : 1
      };
      const tripHeader: TripHeader = {
        id: tripId,
        dateStr: dateFormatted,
        fileName: meta.fileName,
        pointCount: totalCount,
        maxRpm,
        schemaVersion: isCompact ? 3 : 1,
        chunked: true,
        chunkCount: endChunk + 1,
        columns,
        flagRange
      };

      const writeTx = () =>
        this._withDb(
          (db) =>
            new Promise<TripHeader>((resolve, reject) => {
              const tx = db.transaction(
                [this.storeName, this.metaStoreName, this.chunkStoreName],
                'readwrite'
              );
              const chunkStore = tx.objectStore(this.chunkStoreName);
              for (let i = 0; i < chunksToWrite.length; i++) {
                chunkStore.put(chunksToWrite[i]);
              }
              tx.objectStore(this.storeName).put(tripHeader);
              tx.objectStore(this.metaStoreName).put(meta);
              tx.oncomplete = () => resolve(tripHeader);
              tx.onerror = (e) =>
                reject(getEventError(e) || tx.error || new Error('IndexedDB write error'));
              tx.onabort = (e) =>
                reject(tx.error || getEventError(e) || new Error('IndexedDB transaction aborted'));
            })
        );

      try {
        await writeTx();
      } catch (err) {
        if (!isQuotaError(err)) throw err;
        // Прогрессивная очистка: сначала оставляем до 3 поездок, при повторном QuotaExceededError — удаляем все старые поездки ради текущей
        await this._pruneOldTrips(3, tripId);
        try {
          await writeTx();
        } catch (err2) {
          if (!isQuotaError(err2)) throw err2;
          await this._pruneOldTrips(1, tripId);
          await writeTx();
        }
      }

      if (!skipPrune) {
        try {
          await this._pruneOldTrips(10, tripId);
        } catch {
          // ignore prune failures
        }
      }
      // Возвращаем только метаданные (без ссылки на живой массив records), чтобы на iOS WebKit
      // старые поездки (до 45 000 кортежей) не удерживались в RAM через lastAutoSavedTrip/lastSavedTrip
      return { ...tripHeader };
    };

    return this._enqueueWrite(task);
  }

  _deleteTripChunksInTx(chunkStore: IDBObjectStore, tripId: number): void {
    const range = IDBKeyRange.bound([tripId, 0], [tripId, Number.MAX_SAFE_INTEGER]);
    chunkStore.delete(range);
  }

  async _pruneOldTrips(
    maxCount = 10,
    keepTripId: number | null = null
  ): Promise<boolean | undefined> {
    const trips = await this.getAllTripsMeta();
    const candidates = keepTripId !== null ? trips.filter((t) => t.id !== keepTripId) : trips;
    const allowedOthers = keepTripId !== null ? Math.max(0, maxCount - 1) : maxCount;
    if (candidates.length > allowedOthers) {
      candidates.sort((a, b) => b.id - a.id);
      const toDelete = candidates.slice(allowedOthers);
      return this._withDb(
        (db) =>
          new Promise<boolean>((resolve) => {
            const tx = db.transaction(
              [this.storeName, this.metaStoreName, this.chunkStoreName],
              'readwrite'
            );
            const store = tx.objectStore(this.storeName);
            const metaStore = tx.objectStore(this.metaStoreName);
            const chunkStore = tx.objectStore(this.chunkStoreName);
            for (const t of toDelete) {
              store.delete(t.id);
              metaStore.delete(t.id);
              this._deleteTripChunksInTx(chunkStore, t.id);
            }
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
          })
      );
    }
  }

  async getAllTripsMeta(): Promise<TripMeta[]> {
    return this._withDb(
      (db) =>
        new Promise<TripMeta[]>((resolve, reject) => {
          const tx = db.transaction(this.metaStoreName, 'readonly');
          tx.onabort = (e) =>
            reject(tx.error || getEventError(e) || new Error('IndexedDB readonly tx aborted'));
          tx.onerror = (e) =>
            reject(tx.error || getEventError(e) || new Error('IndexedDB readonly tx error'));
          const store = tx.objectStore(this.metaStoreName);
          const req = store.getAll();
          req.onsuccess = (e) => {
            try {
              const target = e.target as IDBRequest<TripMeta[]> | null;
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

  async getTrip(id: number): Promise<TripData | undefined> {
    return this._withDb(
      (db) =>
        new Promise<TripData | undefined>((resolve, reject) => {
          const tx = db.transaction([this.storeName, this.chunkStoreName], 'readonly');
          tx.onabort = (e) =>
            reject(tx.error || getEventError(e) || new Error('IndexedDB getTrip tx aborted'));
          tx.onerror = (e) =>
            reject(tx.error || getEventError(e) || new Error('IndexedDB getTrip tx error'));
          const store = tx.objectStore(this.storeName);
          const req = store.get(id);
          req.onsuccess = () => {
            try {
              const trip = req.result as TripData | undefined;
              if (!trip?.chunked) {
                resolve(trip);
                return;
              }
              const chunkStore = tx.objectStore(this.chunkStoreName);
              const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
              const chunksReq = chunkStore.getAll(range);
              chunksReq.onsuccess = () => {
                try {
                  const chunks = (chunksReq.result as TripChunk[] | undefined) || [];
                  chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
                  const merged: TripRecordRow[] = [];
                  for (let i = 0; i < chunks.length; i++) {
                    const rows = chunks[i].rows;
                    if (Array.isArray(rows)) {
                      for (let j = 0; j < rows.length; j++) merged.push(rows[j]);
                    }
                  }
                  trip.records = merged;
                  resolve(trip);
                } catch (err) {
                  reject(err);
                }
              };
              chunksReq.onerror = (e) => reject(getEventError(e) || chunksReq.error);
            } catch (err) {
              reject(err);
            }
          };
          req.onerror = (e) => reject(getEventError(e) || req.error);
        })
    );
  }

  async deleteTrip(id: number): Promise<boolean> {
    return this._enqueueWrite(() =>
      this._withDb(
        (db) =>
          new Promise<boolean>((resolve, reject) => {
            const tx = db.transaction(
              [this.storeName, this.metaStoreName, this.chunkStoreName],
              'readwrite'
            );
            tx.objectStore(this.storeName).delete(id);
            tx.objectStore(this.metaStoreName).delete(id);
            this._deleteTripChunksInTx(tx.objectStore(this.chunkStoreName), id);
            tx.oncomplete = () => resolve(true);
            tx.onerror = (e) => reject(getEventError(e) || tx.error);
            tx.onabort = (e) =>
              reject(tx.error || getEventError(e) || new Error('IndexedDB transaction aborted'));
          })
      )
    );
  }

  async clearAll(): Promise<boolean> {
    return this._enqueueWrite(() =>
      this._withDb(
        (db) =>
          new Promise<boolean>((resolve, reject) => {
            const tx = db.transaction(
              [this.storeName, this.metaStoreName, this.chunkStoreName],
              'readwrite'
            );
            tx.objectStore(this.storeName).clear();
            tx.objectStore(this.metaStoreName).clear();
            tx.objectStore(this.chunkStoreName).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = (e) => reject(getEventError(e) || tx.error);
            tx.onabort = (e) =>
              reject(tx.error || getEventError(e) || new Error('IndexedDB transaction aborted'));
          })
      )
    );
  }
}

/**
 * Модуль скоростного логирования телеметрии и экспорта в формат CSV.
 * Использует стандартный CSV-формат телеметрии CarLab (66 базовых каналов).
 * Включает фоновый режим работы на iOS (Silent Audio Loop), WakeLock и автосохранение.
 */
export class TripLogger {
  static MAX_RECORDS = 45000;
  static FLAG_START = 49;
  static FLAG_END = 64;
  static COLUMNS: string[] = [
    'Время (сек)',
    'Обороты двигателя (об/мин)',
    'Скорость автомобиля (км/ч)',
    'Угол открытия дроссельной заслонки (%)',
    'Параметр нагрузки (%)',
    'Расчётная нагрузка (%)',
    'Фактор высотной коррекции (-)',
    'Массовый расход воздуха (кг/ч)',
    'Цикловой расход воздуха (мг/такт)',
    'Длительность впрыска (мс)',
    'Загрузка форс (%)',
    'Расход топлива (л/ч)',
    'Угол опережения зажигания (°П.К.В)',
    'Величина отскока УОЗ при детонации (°П.К.В)',
    'Сигнал датчика детонации (В)',
    'Температура охлаждающей жидкости (°C)',
    'Температура ОЖ при пуске (°C)',
    'Температура впускного воздуха (°C)',
    'Напряжение питания (В)',
    'Желаемые обороты холостого хода (об/мин)',
    'Обороты холостого хода (об/мин)',
    'Позиция шагового двигателя (шаг)',
    'Желаемый расход воздуха на ХХ (кг/ч)',
    'Параметр адаптации регулировки ХХ (%)',
    'Момент для регулирования ХХ: I-часть (%)',
    'Момент для регулирования ХХ: PD-часть (%)',
    'Сигнал датчика кислорода до нейтрализатора (В)',
    'Сигнал датчика кислорода после нейтрализатора (В)',
    'Текущий коэффициент коррекции впрыска (FR) (-)',
    'Заданное значение лямбда (-)',
    'Мультипликативная составляющая коррекции (FRA) (-)',
    'Аддитивная составляющая коррекции (TRA) (%)',
    'Период сигнала ДК1 (с)',
    'Задержка ОС по второму датчику (с)',
    'Коэффициент продувки адсорбера (%)',
    'Сигнал датчика неровной дороги (g)',
    'Неравномерность вращения коленвала (об/с2)',
    'Адаптация зубьев венца демпфера (об/с2)',
    'Мощность по ДМРВ (л.с.)',
    'Момент по ДМРВ (Н/м)',
    'Пропуски цилиндр 1 (-)',
    'Пропуски цилиндр 2 (-)',
    'Пропуски цилиндр 3 (-)',
    'Пропуски цилиндр 4 (-)',
    'Суммарный счётчик пропусков (влияет на нейтрализатор)',
    'Сумма пропусков по цилиндрам',
    'Время с момента сброса контроллера (мин)',
    'Время с момента сброса контроллера (ч)',
    'Количество ошибок DTC (-)',
    'Флаг холостого хода',
    'Флаг полной нагрузки',
    'Контроль детонации активен',
    'Отсечка топливоподачи',
    'Обратная связь по ДК1',
    'Готовность датчика О2 до катализатора',
    'Обратная связь по ДК2',
    'Готовность датчика О2 после катализатора',
    'Реле бензонасоса',
    'Реле вентилятора 1',
    'Реле вентилятора 2',
    'Лампа Check Engine',
    'Запрос кондиционера',
    'Разрешение кондиционера',
    'Продувка адсорбера активирована',
    'Неровная дорога (блокировка)',
    'Интервал_опроса (мс)'
  ];

  isRecording = false;
  records: TripTuple[] = [];
  startTime: number | null = null;
  currentTripId: number | null = null;
  storage: TripStorage;
  lastSavedTrip: TripHeader | null = null;

  // Метрики частоты опроса (гармоническое среднее по кольцевому окну deltaMs без смещения Йенсена)
  lastFrameTime = 0;
  _deltaWindow = new Float64Array(12);
  _deltaPos = 0;
  _deltaCount = 0;
  _deltaSum = 0;
  currentHz = 0;
  currentMs = 0;

  _maxLimitNotified = false;
  hasUnsavedTrip = false;
  lastSaveError: string | null = null;
  startWallTime: number | null = null;
  tripMaxRpm = 0;
  _storageEpoch = 0;
  _checkpointToken = 0;
  _checkpointFailStreak = 0;
  _lastCheckpointTime = 0;
  _checkpointBusy = false;
  _lastSavedRecordCount = 0;
  _configuredExtraSchema: TripExtraColumn[] = [];
  _extraSchema: TripExtraColumn[] = [];
  activeColumns: string[];
  onStatsUpdate: ((stats: TripStats) => void) | null = null;
  onMaxRecordsReached: ((maxCount: number) => void) | null = null;
  onSaveError: ((errMsg: string, count: number) => void) | null = null;

  constructor() {
    this.storage = new TripStorage();
    this.activeColumns = TripLogger.COLUMNS.slice();
  }

  bumpStorageEpoch(): void {
    this._storageEpoch = (this._storageEpoch || 0) + 1;
  }

  /**
   * Настраивает динамические расширенные колонки (OBD-II MAP/Boost/STFT/LTFT/Масло/Бак/Кат + импортированные OBDb/Torque PID).
   * На профиле М73 схема пустая -> кортеж остаётся ровно 66 базовых колонок телеметрии.
   */
  configureExtraColumns(extraSchema: TripExtraColumn[] = []): void {
    const clean: TripExtraColumn[] = [];
    if (Array.isArray(extraSchema)) {
      const seen = new Set<string>();
      for (const item of extraSchema) {
        if (!item?.key || !item.title || seen.has(item.key)) continue;
        seen.add(item.key);
        clean.push({
          key: String(item.key),
          title: String(item.title),
          isCustom: Boolean(item.isCustom)
        });
      }
    }
    this._configuredExtraSchema = clean;
    // Не перезаписываем activeColumns, если в памяти уже есть записанная поездка —
    // чтобы смена профиля после stop() не обрезала расширенные колонки при экспорте или повторном сохранении
    if (!this.isRecording && (!this.records || this.records.length === 0)) {
      this._extraSchema = clean.slice();
      this.activeColumns = TripLogger.COLUMNS.concat(this._extraSchema.map((s) => s.title));
    }
  }

  getActiveColumns(): string[] {
    return Array.isArray(this.activeColumns) && this.activeColumns.length > 0
      ? this.activeColumns
      : TripLogger.COLUMNS;
  }

  _enableBackgroundMode(): void {
    const win = getWindowBridge();
    if (win?.M73Native?.isNative()) {
      // В нативном Capacitor-приложении звук/фон держит Swift-плагин (SilentAudioKeeper + CoreBluetooth),
      // поэтому не запускаем HTML5 audio и navigator.audioSession в WebKit во избежание конфликта AVAudioSession
      if (win.M73App?.wakeLockMgr) {
        win.M73App.wakeLockMgr.request();
      }
      return;
    }

    if (win?.M73App?.bgKeeper) {
      win.M73App.bgKeeper.start();
      if (win.M73App.wakeLockMgr) {
        win.M73App.wakeLockMgr.request();
      }
    }
  }

  _disableBackgroundMode(): void {
    const win = getWindowBridge();
    if (win?.M73App?.bgKeeper) {
      // Если связь с адаптером всё ещё продолжается, сохраняем фоновый режим и удержание экрана активными для панели
      if (!win.M73App.elm?.isConnected) {
        win.M73App.bgKeeper.stop();
        if (win.M73App.wakeLockMgr) {
          win.M73App.wakeLockMgr.release();
        }
      }
    }
  }

  start(): void {
    this.records = [];
    this.currentTripId = Date.now();
    this.startWallTime = this.currentTripId;
    this.startTime = performance.now();
    this._lastCheckpointTime = performance.now();
    this._checkpointBusy = false;
    this._checkpointToken = (this._checkpointToken || 0) + 1;
    this._checkpointFailStreak = 0;
    this._lastSavedRecordCount = 0;
    this.tripMaxRpm = 0;
    this._maxLimitNotified = false;
    this.hasUnsavedTrip = false;
    this.lastSaveError = null;
    this.isRecording = true;
    this._extraSchema = Array.isArray(this._configuredExtraSchema)
      ? this._configuredExtraSchema.slice()
      : [];
    this.activeColumns = TripLogger.COLUMNS.concat(this._extraSchema.map((s) => s.title));
    this.lastFrameTime = performance.now();
    this._deltaPos = 0;
    this._deltaCount = 0;
    this._deltaSum = 0;
    this._enableBackgroundMode();
  }

  async saveCheckpoint(maxRpm = 0): Promise<TripHeader | null> {
    if (this.records && this.records.length >= 2) {
      if (this._lastSavedRecordCount === this.records.length && this.lastSavedTrip) {
        return this.lastSavedTrip;
      }
      const tripIdAtStart = this.currentTripId;
      const recordsAtStart = this.records;
      const targetCount = recordsAtStart.length;
      const epochAtStart = this._storageEpoch || 0;
      const effectiveMaxRpm = this.tripMaxRpm > 0 ? this.tripMaxRpm : maxRpm || 0;
      try {
        const saved = await this.storage.saveTrip(
          recordsAtStart,
          effectiveMaxRpm,
          tripIdAtStart,
          false,
          this._lastSavedRecordCount || 0,
          this.getActiveColumns()
        );
        if (
          this.currentTripId === tripIdAtStart &&
          this.records === recordsAtStart &&
          (this._storageEpoch || 0) === epochAtStart
        ) {
          this.lastSavedTrip = saved;
          this._lastSavedRecordCount = Math.max(this._lastSavedRecordCount || 0, targetCount);
          this.hasUnsavedTrip = false;
          this.lastSaveError = null;
          this._checkpointFailStreak = 0;
        }
        return saved;
      } catch (err) {
        const errObj = err as { message?: unknown } | null;
        const msg = typeof errObj?.message === 'string' ? errObj.message : String(err);
        if (this.currentTripId === tripIdAtStart && this.records === recordsAtStart) {
          this.lastSaveError = msg;
          this.hasUnsavedTrip = true;
          this._checkpointFailStreak = (this._checkpointFailStreak || 0) + 1;
          if (
            (this._checkpointFailStreak >= 2 || /quota/i.test(msg)) &&
            typeof this.onSaveError === 'function'
          ) {
            this.onSaveError(msg, recordsAtStart.length);
          }
        }
        console.warn('Ошибка контрольной точки лога:', err);
      }
    }
    return null;
  }

  async stop(maxRpm = 0): Promise<TripHeader | null> {
    this.isRecording = false;
    this._disableBackgroundMode();
    if (this.records && this.records.length >= 2) {
      const tripIdAtStart = this.currentTripId;
      const recordsAtStart = this.records;
      const targetCount = recordsAtStart.length;
      const epochAtStart = this._storageEpoch || 0;
      const effectiveMaxRpm = this.tripMaxRpm > 0 ? this.tripMaxRpm : maxRpm || 0;
      try {
        const saved = await this.storage.saveTrip(
          recordsAtStart,
          effectiveMaxRpm,
          tripIdAtStart,
          false,
          this._lastSavedRecordCount || 0,
          this.getActiveColumns()
        );
        if (
          this.currentTripId === tripIdAtStart &&
          this.records === recordsAtStart &&
          (this._storageEpoch || 0) === epochAtStart
        ) {
          this.lastSavedTrip = saved;
          this._lastSavedRecordCount = Math.max(this._lastSavedRecordCount || 0, targetCount);
          this.hasUnsavedTrip = false;
          this.lastSaveError = null;
        }
        return saved;
      } catch (err) {
        const errObj = err as { message?: unknown } | null;
        const msg = typeof errObj?.message === 'string' ? errObj.message : String(err);
        if (this.currentTripId === tripIdAtStart && this.records === recordsAtStart) {
          this.hasUnsavedTrip = true;
          this.lastSaveError = msg;
          if (typeof this.onSaveError === 'function') {
            this.onSaveError(msg, recordsAtStart.length);
          }
        }
        console.warn('Ошибка автосохранения поездки:', err);
      }
    }
    return null;
  }

  async retrySaveUnsaved(maxRpm = 0): Promise<TripHeader | null> {
    if (!this.records || this.records.length < 2) {
      this.hasUnsavedTrip = false;
      this.lastSaveError = null;
      return null;
    }
    const prevTripId = this.currentTripId;
    const tripId = prevTripId || Date.now();
    const recordsAtStart = this.records;
    const epochAtStart = this._storageEpoch || 0;
    const targetCount = recordsAtStart.length;
    // Для несохранённой прошлой поездки берём её собственный tripMaxRpm (если накоплен), чтобы новые кадры не искажали пик
    const effectiveMaxRpm = this.tripMaxRpm && this.tripMaxRpm > 0 ? this.tripMaxRpm : maxRpm || 0;
    const saved = await this.storage.saveTrip(
      recordsAtStart,
      effectiveMaxRpm,
      tripId,
      false,
      0,
      this.getActiveColumns()
    );
    if (
      this.records === recordsAtStart &&
      (this._storageEpoch || 0) === epochAtStart &&
      (this.currentTripId === prevTripId || this.currentTripId === tripId)
    ) {
      this.currentTripId = tripId;
      this.lastSavedTrip = saved;
      this._lastSavedRecordCount = targetCount;
      this.hasUnsavedTrip = false;
      this.lastSaveError = null;
    }
    return saved;
  }

  resetCadence(): void {
    this.lastFrameTime = 0;
    this._deltaPos = 0;
    this._deltaCount = 0;
    this._deltaSum = 0;
    this.currentHz = 0;
    this.currentMs = 0;
  }

  /**
   * Общий расчёт каденса опроса (Гц / мс) с фильтрацией длинных пауз (> 3 с),
   * возникающих при сворачивании приложения, переключении на сервисные вкладки или реконнекте.
   * Использует точное гармоническое среднее N * 1000 / sum(deltaMs) за O(1) без аллокаций и без завышения при джиттере.
   */
  _recordFrameTiming(now: number): void {
    if (this.lastFrameTime > 0) {
      const deltaMs = now - this.lastFrameTime;
      if (deltaMs > 3000) {
        this._deltaPos = 0;
        this._deltaCount = 0;
        this._deltaSum = 0;
        this.currentMs = 0;
      } else {
        const clampedDelta = Math.max(1, deltaMs);
        this.currentMs = Math.round(clampedDelta);
        const cap = this._deltaWindow.length;
        if (this._deltaCount < cap) {
          this._deltaWindow[this._deltaPos] = clampedDelta;
          this._deltaSum += clampedDelta;
          this._deltaCount++;
        } else {
          this._deltaSum += clampedDelta - this._deltaWindow[this._deltaPos];
          this._deltaWindow[this._deltaPos] = clampedDelta;
        }
        this._deltaPos = (this._deltaPos + 1) % cap;
        const avgHz = (this._deltaCount * 1000) / Math.max(1, this._deltaSum);
        this.currentHz = Math.round(avgHz * 10) / 10;
      }
    }
    this.lastFrameTime = now;
  }

  /**
   * Обновление только метрик частоты опроса (Гц и мс) без добавления строки в массив записей лога.
   * Используется на вкладке АЦП (21 03), чтобы индикатор частоты в шапке не замирал во время записи.
   */
  updateCadenceOnly(): void {
    this._recordFrameTiming(performance.now());

    if (this.onStatsUpdate) {
      this.onStatsUpdate({
        count: this.records.length,
        hz: this.currentHz,
        ms: this.currentMs
      });
    }
  }

  buildTuple(
    params: TripTelemetryParams,
    elapsedSec = 0,
    intervalMs = 0,
    baseColumnsOnly = false
  ): TripTuple {
    const f = params.flags || {};
    const mis = params.misfires || {};
    const c1 = mis.cyl1 || 0;
    const c2 = mis.cyl2 || 0;
    const c3 = mis.cyl3 || 0;
    const c4 = mis.cyl4 || 0;

    // Стандартный набор телеметрии CarLab (66 каналов, порядок соответствует TripLogger.COLUMNS)
    const base: TripTuple = [
      elapsedSec,
      params.rpm || 0,
      params.speed || 0,
      params.throttle !== undefined ? params.throttle : 0,
      params.frlLoad !== undefined ? params.frlLoad : 0,
      params.calcLoad !== undefined ? params.calcLoad : 0,
      params.altitudeFactor !== undefined ? params.altitudeFactor : 1.0,
      params.maf || 0,
      params.cycleAir || 0,
      params.injTime || 0,
      params.dutyCycle || 0,
      params.fuelRate || 0,
      params.spark !== undefined ? params.spark : 0,
      params.sparkRetard !== undefined ? params.sparkRetard : 0,
      params.knockVolt !== undefined ? params.knockVolt : 0,
      params.temp !== undefined ? params.temp : 0,
      params.tempAtStart !== undefined ? params.tempAtStart : 0,
      params.intakeTemp !== undefined ? params.intakeTemp : 0,
      params.voltage || 0,
      params.idleTarget || 0,
      params.idleRpm || 0,
      params.iacSteps !== undefined ? params.iacSteps : 0,
      params.airTargetIdle !== undefined ? params.airTargetIdle : 0,
      params.idleAdapt !== undefined ? params.idleAdapt : 0,
      params.idleTorqueI !== undefined ? params.idleTorqueI : 0,
      params.idleTorquePD !== undefined ? params.idleTorquePD : 0,
      params.o2Volt !== undefined ? params.o2Volt : 0,
      params.o2Volt2 !== undefined ? params.o2Volt2 : 0,
      params.lambdaCorr !== undefined ? params.lambdaCorr : 1.0,
      params.targetLambda !== undefined ? params.targetLambda : 1.0,
      params.multAdapt !== undefined ? params.multAdapt : 1.0,
      params.addAdapt !== undefined ? params.addAdapt : 0,
      params.o2Period !== undefined ? params.o2Period : 0,
      params.o2_2_integralDelay !== undefined ? params.o2_2_integralDelay : 0,
      params.purgeRate !== undefined ? params.purgeRate : 0,
      params.roughRoad !== undefined ? params.roughRoad : 0,
      params.unbalanceRpm !== undefined ? params.unbalanceRpm : 0,
      params.damperAdapt !== undefined ? params.damperAdapt : 0,
      params.enginePower !== undefined ? params.enginePower : 0,
      params.engineTorque !== undefined ? params.engineTorque : 0,
      c1,
      c2,
      c3,
      c4,
      mis.total !== undefined ? mis.total : 0,
      mis.cylSum !== undefined ? mis.cylSum : c1 + c2 + c3 + c4,
      params.timeSinceReset !== undefined ? params.timeSinceReset : 0,
      params.timeSinceResetHours !== undefined ? params.timeSinceResetHours : 0,
      params.dtcCount !== undefined ? params.dtcCount : 0,
      // Битовые флаги состояния ЭБУ (индексы 49..64)
      f.idle ? 1 : 0,
      f.fullLoad ? 1 : 0,
      f.knock ? 1 : 0,
      f.fuelCut ? 1 : 0,
      f.lambda ? 1 : 0,
      f.o2Ready ? 1 : 0,
      f.o2_2_loop ? 1 : 0,
      f.o2_2_ready ? 1 : 0,
      f.fuelPump ? 1 : 0,
      f.fan1 ? 1 : 0,
      f.fan2 ? 1 : 0,
      f.mil ? 1 : 0,
      f.acRequest ? 1 : 0,
      f.acAllowed ? 1 : 0,
      f.purgeActive ? 1 : 0,
      f.roughRoadFlag ? 1 : 0,
      intervalMs
    ];
    if (!baseColumnsOnly && Array.isArray(this._extraSchema) && this._extraSchema.length > 0) {
      const customMap = params?.customSensors || {};
      for (let i = 0; i < this._extraSchema.length; i++) {
        const col = this._extraSchema[i];
        const rawV = col.isCustom ? customMap[col.key] : params ? params[col.key] : null;
        const isNumeric =
          rawV !== undefined &&
          rawV !== null &&
          rawV !== '' &&
          typeof rawV !== 'boolean' &&
          Number.isFinite(Number(rawV));
        base.push(isNumeric ? Number(rawV) : '');
      }
    }
    return base;
  }

  /**
   * Добавление точки данных в лог (компактный кортеж из 66 чисел/флагов вместо объекта со строковыми ключами —
   * экономит >80% RAM на iOS и ускоряет контрольные точки IndexedDB в разы).
   * Опции { timestampMs, intervalMs, skipCadence, skipCheckpoint } используются при импорте фоновых кадров.
   */
  addPoint(params: TripTelemetryParams, options: TripAddPointOptions | null = null): void {
    const now = performance.now();
    const skipCadence = Boolean(options?.skipCadence);
    const skipCheckpoint = Boolean(options?.skipCheckpoint);
    const hasCustomTs = Boolean(
      options && typeof options.timestampMs === 'number' && Number.isFinite(options.timestampMs)
    );
    const hasCustomInterval = Boolean(
      options && typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs)
    );

    if (!skipCadence) {
      this._recordFrameTiming(now);
    }

    if (this.isRecording) {
      if (this.records.length >= TripLogger.MAX_RECORDS) {
        if (!this._maxLimitNotified) {
          this._maxLimitNotified = true;
          if (typeof this.onMaxRecordsReached === 'function') {
            this.onMaxRecordsReached(TripLogger.MAX_RECORDS);
          }
        }
      } else {
        // Wall-clock время не замирает при глубоком сне вкладки iOS WebKit в фоне;
        // дополнительно защищаем монотонность от шага назад системных часов (NTP)
        const pointTs =
          hasCustomTs && options?.timestampMs !== undefined ? options.timestampMs : Date.now();
        let elapsedSec = Math.max(0, pointTs - (this.startWallTime || pointTs)) / 1000;
        if (this.records.length > 0) {
          const prevSec = Number(this.records[this.records.length - 1][0]);
          if (Number.isFinite(prevSec) && elapsedSec < prevSec) {
            elapsedSec = prevSec;
          }
        }
        const pointInterval =
          hasCustomInterval && options?.intervalMs !== undefined
            ? Math.max(0, Math.round(options.intervalMs))
            : this.currentMs;
        if (
          params &&
          typeof params.rpm === 'number' &&
          Number.isFinite(params.rpm) &&
          params.rpm > (this.tripMaxRpm || 0)
        ) {
          this.tripMaxRpm = params.rpm;
        }

        const tuple = this.buildTuple(params, elapsedSec, pointInterval);
        this.records.push(tuple);

        if (this.records.length >= TripLogger.MAX_RECORDS && !this._maxLimitNotified) {
          this._maxLimitNotified = true;
          if (typeof this.onMaxRecordsReached === 'function') {
            this.onMaxRecordsReached(TripLogger.MAX_RECORDS);
          }
        }

        // Периодическая контрольная точка в IndexedDB каждые 90 секунд во время поездки
        if (
          !skipCheckpoint &&
          this.records.length >= 10 &&
          !this._checkpointBusy &&
          now - (this._lastCheckpointTime || 0) >= 90000
        ) {
          this._lastCheckpointTime = now;
          this._checkpointBusy = true;
          const cpToken = this._checkpointToken || 0;
          const win = getWindowBridge();
          const maxRpm = this.tripMaxRpm > 0 ? this.tripMaxRpm : win?.M73App?.peakRpm || 0;
          this.saveCheckpoint(maxRpm)
            .catch(() => {})
            .finally(() => {
              if ((this._checkpointToken || 0) === cpToken) {
                this._checkpointBusy = false;
              }
            });
        }
      }
    }

    if (this.onStatsUpdate) {
      this.onStatsUpdate({
        count: this.records.length,
        hz: this.currentHz,
        ms: this.currentMs
      });
    }
  }

  _notify(msg: string, title = 'Экспорт логов'): unknown {
    const win = getWindowBridge();
    if (win?.M73App && typeof win.M73App.showAlert === 'function') {
      return win.M73App.showAlert(msg, { title });
    }
    if (typeof alert === 'function') {
      alert(msg);
    }
    return undefined;
  }

  /**
   * Генерация компактного файла .csv (стандартный CSV-формат телеметрии CarLab / Excel: разделитель ';', десятичная запятая ',').
   * Обратная совместимость как с новыми кортежами v56.4, так и со старыми объектными записями в IndexedDB.
   */
  async exportToCsv(
    recordsToExport: TripRecordRow[] | null = null,
    customFileName: string | null = null,
    customColumns: string[] | null = null,
    customFlagRange: [number, number] | null = null
  ): Promise<void> {
    const data: TripRecordRow[] = recordsToExport || this.records;
    if (!data || data.length === 0) {
      this._notify('Нет записанных данных для сохранения!');
      return;
    }

    const isCompact = Array.isArray(data[0]);
    const activeCols = this.getActiveColumns();
    const headers: string[] = isCompact
      ? Array.isArray(customColumns) && customColumns.length === (data[0] as TripTuple).length
        ? customColumns
        : activeCols.length === (data[0] as TripTuple).length
          ? activeCols
          : TripLogger.COLUMNS.slice(0, (data[0] as TripTuple).length)
      : Object.keys(data[0] as TripLegacyRecord);
    const flagStart =
      Array.isArray(customFlagRange) && customFlagRange.length === 2
        ? customFlagRange[0]
        : TripLogger.FLAG_START;
    const flagEnd =
      Array.isArray(customFlagRange) && customFlagRange.length === 2
        ? customFlagRange[1]
        : TripLogger.FLAG_END;

    const escapeCsv = (val: TripCell, isFlagCol = false): string => {
      if (val === null || val === undefined) return '';
      if (isFlagCol) {
        return val === 1 || val === true || val === 'Да' ? 'Да' : 'Нет';
      }
      // Если число с плавающей точкой — для русской локали Excel заменяем точку на запятую,
      // чтобы русский Excel на ПК не конвертировал значения вроде 22.3 в дату «22.мар»
      if (typeof val === 'number') {
        return Number.isFinite(val) ? String(val).replace('.', ',') : '';
      }
      let str = String(val);
      // Защита от CSV formula injection (включая формулы с ведущими пробелами/управляющими символами)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional check for leading ASCII control chars in CSV cells
      const hasFormulaPrefix = /^[\s\u0000-\u001F]*[=+\-@]|^[\t\r\n]/.test(str);
      if (hasFormulaPrefix && !/^\s*-\d+(?:[.,]\d+)?\s*$/.test(str)) {
        str = `'${str}`;
      }
      if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    // Потоковая сборка Blob чанками по 2000 строк без одновременного удержания массива всех 45 000 строк в RAM
    const blobParts: string[] = ['\uFEFF', headers.map((h) => escapeCsv(h, false)).join(';')];
    const CHUNK_LINES = 2000;
    const colCount = headers.length;
    for (let offset = 0; offset < data.length; offset += CHUNK_LINES) {
      const end = Math.min(data.length, offset + CHUNK_LINES);
      const chunkLines = new Array<string>(end - offset);
      if (isCompact) {
        for (let i = offset; i < end; i++) {
          const row = data[i] as TripTuple;
          const cells = new Array<string>(colCount);
          for (let c = 0; c < colCount; c++) {
            const isFlag = c >= flagStart && c <= flagEnd;
            cells[c] = escapeCsv(row[c], isFlag);
          }
          chunkLines[i - offset] = cells.join(';');
        }
      } else {
        for (let i = offset; i < end; i++) {
          const row = data[i] as TripLegacyRecord;
          chunkLines[i - offset] = headers.map((h) => escapeCsv(row[h], false)).join(';');
        }
      }
      blobParts.push(`\r\n${chunkLines.join('\r\n')}`);
    }
    const blob = new Blob(blobParts, { type: 'text/csv;charset=utf-8;' });

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
    let fileName = customFileName || `CarLab_Trip_${dateStr}.csv`;
    if (!fileName.toLowerCase().endsWith('.csv')) {
      fileName = `${fileName.replace(/\.[^/.]+$/, '')}.csv`;
    }

    const win = getWindowBridge();
    if (win?.M73Native?.isNative()) {
      const res = await win.M73Native.saveAndShareBlob(fileName, blob, 'text/csv');
      if (
        res?.savedToDownloads &&
        res.publicPath &&
        win.M73App &&
        typeof win.M73App.showToast === 'function'
      ) {
        win.M73App.showToast(`Сохранено: ${res.publicPath}`, 3500);
      }
      return;
    }

    let file: File | null = null;
    let canShareFile = false;
    try {
      file = new File([blob], fileName, { type: 'text/csv' });
      canShareFile = Boolean(navigator.canShare?.({ files: [file] }));
    } catch {
      // ignore File/canShare unavailability
    }

    if (canShareFile && file) {
      try {
        await navigator.share({
          files: [file]
        });
        return;
      } catch (err) {
        const errObj = err as { name?: unknown } | null;
        if (errObj?.name !== 'AbortError') {
          console.warn('Share error fallback:', err);
        } else {
          return;
        }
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
  }
}
