/**
 * Менеджер резервных снимков исходной конфигурации модулей ЦБКЭ:
 *  - хранит первый считанный снимок в памяти сессии и дублирует в localStorage
 *    с привязкой к ID модуля и дате сохранения;
 *  - перед первой записью автоматически фиксирует исходные байты и НЕ перезаписывает
 *    существующий снимок последующими записями (гарантия отката к исходному состоянию).
 */

import {
  type BcmConfigModuleId,
  type BcmConfigValues,
  isBcmConfigSupported,
  rawSlotsToHexMap
} from '../../core/protocols/vaz-bcm-config';

export const BCM_CONFIG_BACKUP_STORAGE_KEY = 'carlab_bcm_config_backups_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface BcmConfigBackupSnapshot {
  moduleId: BcmConfigModuleId;
  moduleName: string;
  savedAt: number;
  savedAtIso: string;
  rawHexSlots: Record<string, string>;
  values: BcmConfigValues;
}

type BackupRecordMap = Partial<Record<BcmConfigModuleId, BcmConfigBackupSnapshot>>;

const _sessionBackups = new Map<BcmConfigModuleId, BcmConfigBackupSnapshot>();

function getDefaultStorage(): StorageLike | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Приватный режим или отсутствие localStorage
  }
  return null;
}

function cloneSnapshot(snap: BcmConfigBackupSnapshot): BcmConfigBackupSnapshot {
  return {
    moduleId: snap.moduleId,
    moduleName: snap.moduleName,
    savedAt: snap.savedAt,
    savedAtIso: snap.savedAtIso,
    rawHexSlots: { ...snap.rawHexSlots },
    values: { ...snap.values }
  };
}

function isValidSnapshot(raw: unknown): raw is BcmConfigBackupSnapshot {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.moduleId !== 'string' || !isBcmConfigSupported(obj.moduleId)) return false;
  if (typeof obj.moduleName !== 'string') return false;
  if (typeof obj.savedAt !== 'number' || !Number.isFinite(obj.savedAt)) return false;
  if (typeof obj.savedAtIso !== 'string') return false;
  if (!obj.rawHexSlots || typeof obj.rawHexSlots !== 'object') return false;
  if (!obj.values || typeof obj.values !== 'object') return false;
  return true;
}

function readAllFromStorage(storage: StorageLike | null): BackupRecordMap {
  if (!storage) return {};
  try {
    const text = storage.getItem(BCM_CONFIG_BACKUP_STORAGE_KEY);
    if (!text) return {};
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: BackupRecordMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isBcmConfigSupported(k) && isValidSnapshot(v)) {
        out[k] = cloneSnapshot(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllToStorage(storage: StorageLike | null, map: BackupRecordMap): void {
  if (!storage) return;
  try {
    storage.setItem(BCM_CONFIG_BACKUP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // QuotaExceededError или заблокированный storage — снимок остаётся в памяти сессии
  }
}

/**
 * Возвращает сохранённый исходный снимок конфигурации модуля (из памяти сессии или localStorage).
 */
export function getBcmConfigBackup(
  moduleId: BcmConfigModuleId,
  storage: StorageLike | null = getDefaultStorage()
): BcmConfigBackupSnapshot | null {
  const fromSession = _sessionBackups.get(moduleId);
  if (fromSession) {
    return cloneSnapshot(fromSession);
  }
  const stored = readAllFromStorage(storage);
  const fromStorage = stored[moduleId];
  if (fromStorage) {
    _sessionBackups.set(moduleId, cloneSnapshot(fromStorage));
    return cloneSnapshot(fromStorage);
  }
  return null;
}

/**
 * Сохраняет снимок исходных байтов перед первой записью, если для данного moduleId
 * снимок ещё не был создан. Если снимок уже существует — возвращает существующий
 * без перезаписи (гарантия отката к первому исходному состоянию).
 */
export function ensureInitialBcmConfigBackup(
  params: {
    moduleId: BcmConfigModuleId;
    moduleName: string;
    rawSlots: Record<string, Uint8Array>;
    values: BcmConfigValues;
    now?: number;
  },
  storage: StorageLike | null = getDefaultStorage()
): { snapshot: BcmConfigBackupSnapshot; created: boolean } {
  const existing = getBcmConfigBackup(params.moduleId, storage);
  if (existing) {
    return { snapshot: existing, created: false };
  }

  const savedAt = params.now ?? Date.now();
  const snapshot: BcmConfigBackupSnapshot = {
    moduleId: params.moduleId,
    moduleName: params.moduleName,
    savedAt,
    savedAtIso: new Date(savedAt).toISOString(),
    rawHexSlots: rawSlotsToHexMap(params.rawSlots),
    values: { ...params.values }
  };

  _sessionBackups.set(params.moduleId, cloneSnapshot(snapshot));
  const all = readAllFromStorage(storage);
  all[params.moduleId] = cloneSnapshot(snapshot);
  writeAllToStorage(storage, all);

  return { snapshot: cloneSnapshot(snapshot), created: true };
}

/**
 * Очистка снимков (в основном для unit-тестов).
 */
export function clearBcmConfigBackups(
  moduleId?: BcmConfigModuleId,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (moduleId) {
    _sessionBackups.delete(moduleId);
    const all = readAllFromStorage(storage);
    delete all[moduleId];
    writeAllToStorage(storage, all);
  } else {
    _sessionBackups.clear();
    if (storage?.removeItem) {
      try {
        storage.removeItem(BCM_CONFIG_BACKUP_STORAGE_KEY);
      } catch {
        // ignore
      }
    } else {
      writeAllToStorage(storage, {});
    }
  }
}

export function formatBackupDateRu(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return new Date(timestamp).toISOString();
  }
}
