/**
 * Реактивный стор логгера поездок, автозаписи, iOS фонового аудио и истории поездок.
 * Сохраняет ключи localStorage: `m73_autorecord`, `m73_native_bg_audio`.
 */

import { batch, signal } from '@preact/signals';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import { closeModal, openModal } from '../../state/modals';
import type { TripLogger, TripMeta } from '../../storage/trip-logger';

export const AUTO_RECORD_STORAGE_KEY = 'm73_autorecord';
export const NATIVE_BG_AUDIO_STORAGE_KEY = 'm73_native_bg_audio';

export interface TripBannerState {
  visible: boolean;
  unsaved: boolean;
  title: string;
  details: string;
}

export interface DashboardLoggerHost {
  getLogger(): TripLogger;
  isConnected(): boolean;
  isReconnectingOrPaused(): boolean;
  getCurrentTab(): string;
  getPeakRpm(): number;
  resetPeakRpm(): void;
  isNativeApp(): boolean;
  getNativePlatform(): string;
  setNativeAudioKeepAlive(enabled: boolean): Promise<void>;
  syncNativeBgConfig(): void;
  startLogging?(): void;
  stopLogging?(): Promise<TripMeta | null>;
  toggleLogging?(): Promise<void>;
  isStoppingLogging?(): boolean;
  getLastAutoSavedTrip?(): TripMeta | null;
  clearLastAutoSavedTrip?(): void;
  retrySaveUnsavedTrip?(): Promise<void>;
  exportLastAutoSavedTrip?(): Promise<void>;
  logSys(type: string, msg: string): void;
  showToast(message: string, durationMs?: number): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
}

function readBoolStorage(key: string, defaultVal: boolean): boolean {
  try {
    if (typeof localStorage === 'undefined') return defaultVal;
    const val = localStorage.getItem(key);
    if (val === null) return defaultVal;
    return val !== 'false';
  } catch {
    return defaultVal;
  }
}

export const autoRecordEnabled = signal<boolean>(readBoolStorage(AUTO_RECORD_STORAGE_KEY, true));
export const nativeBgAudioEnabled = signal<boolean>(
  readBoolStorage(NATIVE_BG_AUDIO_STORAGE_KEY, true)
);
export const isRecording = signal<boolean>(false);
export const loggerStatsText = signal<string>('Запись не ведётся • 0 точек');
export const canExportCsv = signal<boolean>(false);
export const historyCount = signal<number>(0);
export const historyTrips = signal<TripMeta[]>([]);
export const historyError = signal<string>('');
export const tripBanner = signal<TripBannerState>({
  visible: false,
  unsaved: false,
  title: 'Поездка сохранена в память',
  details: '0 точек'
});

let lastAutoSavedTrip: TripMeta | null = null;
let stoppingLog = false;
let retryingUnsavedTrip = false;

export function getLastAutoSavedTrip(host?: DashboardLoggerHost): TripMeta | null {
  return lastAutoSavedTrip ?? host?.getLastAutoSavedTrip?.() ?? null;
}

export function setLastAutoSavedTrip(trip: TripMeta | null): void {
  lastAutoSavedTrip = trip;
}

export function setAutoRecordEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  autoRecordEnabled.value = next;
  try {
    localStorage.setItem(AUTO_RECORD_STORAGE_KEY, String(next));
  } catch {
    // ignore
  }
}

export function reloadLoggerPrefsFromStorage(): void {
  batch(() => {
    autoRecordEnabled.value = readBoolStorage(AUTO_RECORD_STORAGE_KEY, true);
    nativeBgAudioEnabled.value = readBoolStorage(NATIVE_BG_AUDIO_STORAGE_KEY, true);
  });
}

export async function setNativeBgAudioEnabled(
  enabled: boolean,
  host: DashboardLoggerHost
): Promise<void> {
  const next = Boolean(enabled);
  nativeBgAudioEnabled.value = next;
  try {
    localStorage.setItem(NATIVE_BG_AUDIO_STORAGE_KEY, String(next));
  } catch {
    // ignore
  }
  if (host.isNativeApp()) {
    await host.setNativeAudioKeepAlive(next);
    host.showToast(
      next
        ? 'Фоновый аудио-режим включён (для длительных пауз K-Line)'
        : 'Фоновый аудио-режим отключён (звук BT-магнитолы свободен)'
    );
  }
}

export function syncLoggerUiFromLogger(logger: TripLogger, currentTab: string): void {
  const count = logger.records.length;
  const recording = Boolean(logger.isRecording);
  batch(() => {
    isRecording.value = recording;
    canExportCsv.value = !recording && count > 0;
    if (recording) {
      const hz = Number(logger.currentHz || 0).toFixed(1);
      loggerStatsText.value =
        currentTab === 'tab-dashboard'
          ? `Идёт запись • ${count} точек (${hz} Гц)`
          : `Запись на паузе (откройте «Панель») • ${count} точек`;
    } else if (count > 0) {
      loggerStatsText.value = `Запись завершена • ${count} точек`;
    } else {
      loggerStatsText.value = 'Запись не ведётся • 0 точек';
    }
  });
}

export function showTripSavedBanner(trip: TripMeta): void {
  lastAutoSavedTrip = trip;
  tripBanner.value = {
    visible: true,
    unsaved: false,
    title: 'Поездка сохранена в память',
    details: `${trip.pointCount} точек • ${trip.dateStr} (Пик: ${trip.maxRpm || 0} об/мин)`
  };
}

export function showTripUnsavedBanner(count: number, errMsg = ''): void {
  const reason = errMsg ? ` • ${errMsg}` : '';
  tripBanner.value = {
    visible: true,
    unsaved: true,
    title: 'Не сохранено в память (данные в ОЗУ)',
    details: `${count} точек — скачайте CSV или повторите сохранение${reason}`
  };
}

export function hideTripBanner(): void {
  if (tripBanner.value.visible) {
    tripBanner.value = { ...tripBanner.value, visible: false };
  }
}

export function startLoggingAction(host: DashboardLoggerHost): void {
  if (typeof host.startLogging === 'function') {
    host.startLogging();
    return;
  }
  const logger = host.getLogger();
  host.resetPeakRpm();
  logger.start();
  host.logSys('sys', `TRIP_REC_START tripId=${logger.currentTripId}`);
  batch(() => {
    isRecording.value = true;
    canExportCsv.value = false;
    loggerStatsText.value =
      host.getCurrentTab() === 'tab-dashboard'
        ? 'Идёт запись • 0 точек (0.0 Гц)'
        : 'Запись на паузе (откройте «Панель») • 0 точек';
    tripBanner.value = { ...tripBanner.value, visible: false };
  });
  if (host.isNativeApp()) host.syncNativeBgConfig();
}

export async function stopLoggingAction(host: DashboardLoggerHost): Promise<TripMeta | null> {
  if (typeof host.stopLogging === 'function') {
    return host.stopLogging();
  }
  if (stoppingLog) return null;
  stoppingLog = true;
  try {
    const logger = host.getLogger();
    const saved = await logger.stop(host.getPeakRpm() || 0);
    if (host.isNativeApp()) host.syncNativeBgConfig();
    host.logSys('sys', `TRIP_REC_STOP points=${logger.records.length} saved=${saved ? 1 : 0}`);
    batch(() => {
      isRecording.value = false;
      loggerStatsText.value = `Запись завершена • ${logger.records.length} точек`;
      canExportCsv.value = logger.records.length > 0;
    });
    if (saved) {
      showTripSavedBanner(saved);
      void refreshHistoryCountAction(host);
    }
    return saved;
  } finally {
    stoppingLog = false;
  }
}

export async function toggleLoggingAction(host: DashboardLoggerHost): Promise<void> {
  if (typeof host.toggleLogging === 'function') {
    await host.toggleLogging();
    return;
  }
  if (host.isStoppingLogging?.() || stoppingLog) return;
  const logger = host.getLogger();
  if (!logger.isRecording) {
    if (!host.isConnected() || host.isReconnectingOrPaused()) {
      host.showToast('Сначала подключитесь к адаптеру');
      return;
    }
    if (logger.records && logger.records.length > 0) {
      const unsavedWarn = logger.hasUnsavedTrip
        ? `ВНИМАНИЕ! Предыдущая поездка (${logger.records.length} точек) НЕ сохранена в память устройства и хранится только в ОЗУ.\n\nЕсли начать новую запись сейчас, старые данные будут безвозвратно удалены. Продолжить?`
        : `Предыдущая сессия содержит ${logger.records.length} точек. Начать новую запись? Предыдущий буфер будет очищен.`;
      const ok = await host.showConfirm(unsavedWarn, {
        title: logger.hasUnsavedTrip ? 'Несохранённая поездка' : 'Новая запись поездки',
        confirmText: logger.hasUnsavedTrip ? 'Удалить и начать' : 'Начать заново',
        danger: true
      });
      if (!ok) return;
      if (logger.isRecording || !host.isConnected() || host.isReconnectingOrPaused()) return;
    }
    startLoggingAction(host);
  } else {
    await stopLoggingAction(host);
  }
}

export async function retrySaveUnsavedTripAction(host: DashboardLoggerHost): Promise<void> {
  if (typeof host.retrySaveUnsavedTrip === 'function') {
    await host.retrySaveUnsavedTrip();
    return;
  }
  if (retryingUnsavedTrip) return;
  retryingUnsavedTrip = true;
  try {
    const logger = host.getLogger();
    const saved = await logger.retrySaveUnsaved(host.getPeakRpm() || 0);
    if (saved) {
      showTripSavedBanner(saved);
      void refreshHistoryCountAction(host);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(
      `Повторное сохранение не удалось: ${msg}\n\nВы можете выгрузить поездку из ОЗУ кнопкой CSV.`,
      { title: 'Ошибка памяти' }
    );
  } finally {
    retryingUnsavedTrip = false;
  }
}

export async function exportCurrentCsvAction(host: DashboardLoggerHost): Promise<void> {
  try {
    await host.getLogger().exportToCsv();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка экспорта поездки: ${msg}`, { title: 'Экспорт лога' });
  }
}

export async function exportLastAutoSavedTripAction(host: DashboardLoggerHost): Promise<void> {
  if (typeof host.exportLastAutoSavedTrip === 'function') {
    await host.exportLastAutoSavedTrip();
    return;
  }
  try {
    const logger = host.getLogger();
    const meta = lastAutoSavedTrip ?? host.getLastAutoSavedTrip?.() ?? null;
    if (meta?.id && !logger.hasUnsavedTrip) {
      const sameLive =
        logger.currentTripId === meta.id &&
        logger.records.length >= (meta.pointCount || 0) &&
        logger.records.length > 0;
      if (!sameLive) {
        const trip = await logger.storage.getTrip(meta.id);
        if (!trip?.records || trip.records.length === 0) {
          host.showAlert(
            'Поездка не найдена в памяти устройства (возможно, была удалена из истории).',
            { title: 'Экспорт лога' }
          );
          return;
        }
        await logger.exportToCsv(trip.records, trip.fileName, trip.columns, trip.flagRange);
        return;
      }
    }
    await logger.exportToCsv();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка экспорта поездки: ${msg}`, { title: 'Экспорт лога' });
  }
}

export async function refreshHistoryCountAction(host: DashboardLoggerHost): Promise<void> {
  try {
    const trips = await host.getLogger().storage.getAllTripsMeta();
    historyCount.value = trips.length;
  } catch {
    // ignore storage errors
  }
}

export async function refreshHistoryAction(host: DashboardLoggerHost): Promise<void> {
  try {
    const trips = await host.getLogger().storage.getAllTripsMeta();
    batch(() => {
      historyCount.value = trips.length;
      historyTrips.value = trips;
      historyError.value = '';
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    historyError.value = `Ошибка: ${msg}`;
  }
}

export async function openHistoryModalAction(host: DashboardLoggerHost): Promise<void> {
  openModal('history');
  await refreshHistoryAction(host);
}

export function closeHistoryModalAction(): void {
  closeModal('history');
}

export async function exportHistoryTripAction(
  host: DashboardLoggerHost,
  id: number
): Promise<void> {
  try {
    const logger = host.getLogger();
    const trip = await logger.storage.getTrip(id);
    if (trip?.records) {
      await logger.exportToCsv(trip.records, trip.fileName, trip.columns, trip.flagRange);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка экспорта: ${msg}`, { title: 'Ошибка экспорта' });
  }
}

export async function deleteHistoryTripAction(
  host: DashboardLoggerHost,
  id: number
): Promise<void> {
  const confirmed = await host.showConfirm('Удалить эту поездку из памяти?', {
    title: 'Удаление поездки',
    confirmText: 'Удалить',
    danger: true
  });
  if (!confirmed) return;
  try {
    const logger = host.getLogger();
    if (logger.currentTripId === id) {
      logger._lastSavedRecordCount = 0;
      logger.lastSavedTrip = null;
      logger.bumpStorageEpoch();
    }
    await logger.storage.deleteTrip(id);
    if (lastAutoSavedTrip?.id === id) {
      lastAutoSavedTrip = null;
      hideTripBanner();
    }
    if (host.getLastAutoSavedTrip?.()?.id === id) {
      host.clearLastAutoSavedTrip?.();
      hideTripBanner();
    }
    await refreshHistoryAction(host);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка удаления поездки: ${msg}`, { title: 'История поездок' });
  }
}

export async function clearAllHistoryAction(host: DashboardLoggerHost): Promise<void> {
  const confirmed = await host.showConfirm(
    'Удалить все сохранённые поездки из памяти устройства?',
    {
      title: 'Очистка истории поездок',
      confirmText: 'Удалить всё',
      danger: true
    }
  );
  if (!confirmed) return;
  try {
    const logger = host.getLogger();
    logger._lastSavedRecordCount = 0;
    logger.lastSavedTrip = null;
    logger.bumpStorageEpoch();
    await logger.storage.clearAll();
    lastAutoSavedTrip = null;
    host.clearLastAutoSavedTrip?.();
    hideTripBanner();
    await refreshHistoryAction(host);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка очистки истории: ${msg}`, { title: 'История поездок' });
  }
}

export function resetLoggerFeatureState(): void {
  lastAutoSavedTrip = null;
  stoppingLog = false;
  retryingUnsavedTrip = false;
  batch(() => {
    isRecording.value = false;
    loggerStatsText.value = 'Запись не ведётся • 0 точек';
    canExportCsv.value = false;
    historyCount.value = 0;
    historyTrips.value = [];
    historyError.value = '';
    tripBanner.value = {
      visible: false,
      unsaved: false,
      title: 'Поездка сохранена в память',
      details: '0 точек'
    };
  });
}
