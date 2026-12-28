/**
 * Резервное копирование и перенос всех пользовательских настроек CarLab одним JSON-файлом:
 *  - активный и импортированные профили автомобилей
 *  - раскладки приборной панели (для всех групп профилей) и настройки флагов ЭБУ
 *  - продвинутые опции ELM327, Wi-Fi адрес, кэш длин UDS Mode 22
 *  - единицы измерения, параметры ДВС, история замеров динамики
 *  - настройки осциллографа, автозаписи, фонового аудио и режима Евро-2
 *
 * Чистый модуль (не зависит от UI и Capacitor).
 */

import type { KeyValueStorage } from '../core/types';

export const SETTINGS_BACKUP_FORMAT = 'carlab-settings-backup' as const;
export const SETTINGS_BACKUP_SCHEMA_VERSION = 1 as const;
const MAX_BACKUP_TEXT_BYTES = 5 * 1024 * 1024;

/** Полный белый список ключей настроек CarLab в localStorage. */
export const CARLAB_BACKUP_KEYS: readonly string[] = Object.freeze([
  'carlab_active_profile_id_v1',
  'carlab_custom_profiles_v1',
  'carlab_profile_user_pids_v1',
  'carlab_elm_options_v1',
  'carlab_unit_prefs_v1',
  'carlab_engine_params_v1',
  'carlab_dashboard_layout_v2',
  'carlab_dashboard_layout_v3_vaz_kline',
  'carlab_dashboard_layout_v3_vag',
  'carlab_dashboard_layout_v3_obd2',
  'carlab_dashboard_removed_custom_v1',
  'carlab_all_sensors_update_only_visible_v1',
  'carlab_flags_layout_v1',
  'carlab_speedtest_history_v1',
  'carlab_wifi_elm_addr',
  'carlab_osc_channel',
  'carlab_osc_points',
  'carlab_osc_autoscale',
  'carlab_uds_did_lengths_v1',
  'carlab_bcm_config_backups_v1',
  'm73_autorecord',
  'm73_native_bg_audio',
  'm73_euro2_mode'
]);

const ALLOWED_BACKUP_KEY_SET = new Set<string>(CARLAB_BACKUP_KEYS);

// Ключи, которые не должны удаляться при восстановлении старого бэкапа без них (заводские снимки отката ЦБКЭ)
const PRESERVE_WHEN_MISSING_KEYS = new Set<string>(['carlab_bcm_config_backups_v1']);

const JSON_ENCODED_KEYS = new Set<string>([
  'carlab_custom_profiles_v1',
  'carlab_profile_user_pids_v1',
  'carlab_elm_options_v1',
  'carlab_unit_prefs_v1',
  'carlab_engine_params_v1',
  'carlab_dashboard_layout_v2',
  'carlab_dashboard_layout_v3_vaz_kline',
  'carlab_dashboard_layout_v3_vag',
  'carlab_dashboard_layout_v3_obd2',
  'carlab_dashboard_removed_custom_v1',
  'carlab_flags_layout_v1',
  'carlab_speedtest_history_v1',
  'carlab_wifi_elm_addr',
  'carlab_uds_did_lengths_v1',
  'carlab_bcm_config_backups_v1'
]);

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export interface CarLabSettingsBackup {
  format: typeof SETTINGS_BACKUP_FORMAT;
  schemaVersion: typeof SETTINGS_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  appVersion: string;
  entries: Record<string, string>;
}

export interface RestoreBackupResult {
  restoredKeys: string[];
  skippedKeys: string[];
}

interface NativeShareWindowBridge {
  M73Native?: {
    isNative(): boolean;
    saveAndShareBlob(
      fileName: string,
      blob: Blob,
      mimeType?: string
    ): Promise<{ savedToDownloads?: boolean; publicPath?: string } | null | undefined>;
  };
}

function resolveStorage(storage?: KeyValueStorage | null): KeyValueStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Собирает снимок всех присутствующих пользовательских настроек CarLab.
 */
export function exportSettingsBackup(
  storage?: KeyValueStorage | null,
  appVersion = '70.2.0'
): CarLabSettingsBackup {
  const st = resolveStorage(storage);
  const entries: Record<string, string> = {};
  if (st) {
    for (const key of CARLAB_BACKUP_KEYS) {
      try {
        const val = st.getItem(key);
        if (typeof val === 'string') {
          entries[key] = val;
        }
      } catch {
        // ignore per-key storage read errors
      }
    }
  }
  return {
    format: SETTINGS_BACKUP_FORMAT,
    schemaVersion: SETTINGS_BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion,
    entries
  };
}

export function serializeSettingsBackup(backup: CarLabSettingsBackup): string {
  return JSON.stringify(backup, null, 2);
}

/**
 * Проверяет и разбирает JSON-файл резервной копии настроек CarLab.
 * Отклоняет файлы чужого формата, повреждённый JSON и ключи вне белого списка.
 */
export function parseSettingsBackup(rawText: string): CarLabSettingsBackup {
  const text = String(rawText || '').trim();
  if (!text) {
    throw new Error('Файл резервной копии пуст.');
  }
  if (text.length > MAX_BACKUP_TEXT_BYTES) {
    throw new Error('Файл резервной копии слишком большой (максимум 5 МБ).');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Некорректный JSON: файл резервной копии повреждён.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Неверная структура файла резервной копии.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.format !== SETTINGS_BACKUP_FORMAT) {
    throw new Error('Этот файл не является резервной копией настроек CarLab.');
  }
  if (obj.schemaVersion !== SETTINGS_BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `Неподдерживаемая версия файла резервной копии: ${String(obj.schemaVersion ?? '—')}.`
    );
  }
  if (!obj.entries || typeof obj.entries !== 'object' || Array.isArray(obj.entries)) {
    throw new Error('Файл резервной копии повреждён (нет данных настроек).');
  }

  const cleanEntries: Record<string, string> = {};
  for (const [key, val] of Object.entries(obj.entries as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_BACKUP_KEY_SET.has(key)) continue;
    if (typeof val !== 'string') continue;
    if (JSON_ENCODED_KEYS.has(key)) {
      try {
        JSON.parse(val);
      } catch {
        continue;
      }
    }
    cleanEntries[key] = val;
  }

  return {
    format: SETTINGS_BACKUP_FORMAT,
    schemaVersion: SETTINGS_BACKUP_SCHEMA_VERSION,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : '',
    entries: cleanEntries
  };
}

/**
 * Применяет валидированный бэкап настроек в хранилище (localStorage).
 */
export function restoreSettingsBackup(
  backup: CarLabSettingsBackup,
  storage?: KeyValueStorage | null,
  options?: { clearMissing?: boolean } | null
): RestoreBackupResult {
  const st = resolveStorage(storage);
  if (!st) {
    throw new Error('Локальное хранилище настроек недоступно.');
  }
  const restoredKeys: string[] = [];
  const skippedKeys: string[] = [];
  const restoredSet = new Set<string>();

  for (const [key, val] of Object.entries(backup.entries || {})) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_BACKUP_KEY_SET.has(key) || typeof val !== 'string') {
      skippedKeys.push(key);
      continue;
    }
    if (JSON_ENCODED_KEYS.has(key)) {
      try {
        JSON.parse(val);
      } catch {
        skippedKeys.push(key);
        continue;
      }
    }
    try {
      st.setItem(key, val);
      restoredKeys.push(key);
      restoredSet.add(key);
    } catch {
      skippedKeys.push(key);
    }
  }

  if (options?.clearMissing !== false && typeof st.removeItem === 'function') {
    for (const key of CARLAB_BACKUP_KEYS) {
      if (!restoredSet.has(key) && !PRESERVE_WHEN_MISSING_KEYS.has(key)) {
        try {
          st.removeItem(key);
        } catch {
          // ignore per-key remove errors
        }
      }
    }
  }

  return { restoredKeys, skippedKeys };
}

/**
 * Сохраняет JSON резервной копии в файл (через нативный Share/Downloads на iOS/Android или загрузку в браузере).
 */
export async function downloadSettingsBackupFile(
  backup: CarLabSettingsBackup
): Promise<{ fileName: string; publicPath?: string }> {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
  const fileName = `CarLab_Settings_${stamp}.json`;
  const jsonText = serializeSettingsBackup(backup);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8;' });

  const win = typeof window !== 'undefined' ? (window as unknown as NativeShareWindowBridge) : null;
  if (win?.M73Native?.isNative()) {
    const res = await win.M73Native.saveAndShareBlob(fileName, blob, 'application/json');
    return { fileName, publicPath: res?.publicPath };
  }

  let file: File | null = null;
  let canShareFile = false;
  try {
    file = new File([blob], fileName, { type: 'application/json' });
    canShareFile = Boolean(navigator.canShare?.({ files: [file] }));
  } catch {
    // ignore Web Share unavailability
  }

  if (canShareFile && file) {
    try {
      await navigator.share({ files: [file] });
      return { fileName };
    } catch (err) {
      const errObj = err as { name?: unknown } | null;
      if (errObj?.name === 'AbortError') {
        return { fileName };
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
  return { fileName };
}
