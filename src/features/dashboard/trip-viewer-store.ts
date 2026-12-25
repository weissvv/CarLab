/**
 * Реактивный стор встроенного просмотрщика графиков сохранённых поездок.
 */

import { batch, signal } from '@preact/signals';
import { closeModal, openModal } from '../../state/modals';
import type { TripData } from '../../storage/trip-logger';
import type { DashboardLoggerHost } from './logger-store';
import { type ParsedTripData, parseTripForViewer, resolvePresetColumns } from './trip-viewer-data';

export const TRIP_VIEWER_MAX_CHANNELS = 4;
export const TRIP_VIEWER_ZOOM_LEVELS: readonly number[] = Object.freeze([1, 2, 4, 8, 16]);

export const tripViewerData = signal<ParsedTripData | null>(null);
export const tripViewerLoading = signal<boolean>(false);
export const tripViewerError = signal<string>('');
export const tripViewerSelectedCols = signal<number[]>([]);
export const tripViewerZoom = signal<number>(1);
export const tripViewerOffsetRatio = signal<number>(0);
export const tripViewerCursorIdx = signal<number | null>(null);

let activeRawTrip: TripData | null = null;
let loadSeq = 0;

export async function openTripViewerAction(
  host: DashboardLoggerHost,
  tripId: number
): Promise<void> {
  const seq = ++loadSeq;
  batch(() => {
    tripViewerLoading.value = true;
    tripViewerError.value = '';
    tripViewerData.value = null;
    tripViewerSelectedCols.value = [];
    tripViewerZoom.value = 1;
    tripViewerOffsetRatio.value = 0;
    tripViewerCursorIdx.value = null;
  });
  activeRawTrip = null;
  openModal('tripViewer');

  try {
    const trip = await host.getLogger().storage.getTrip(tripId);
    if (seq !== loadSeq) return;
    if (!trip || !Array.isArray(trip.records) || trip.records.length === 0) {
      batch(() => {
        tripViewerLoading.value = false;
        tripViewerError.value = 'Поездка не содержит точек для отображения графика.';
      });
      return;
    }
    activeRawTrip = trip;
    const parsed = parseTripForViewer(trip);
    const defaultCols = resolvePresetColumns(parsed.channels, 'main');
    batch(() => {
      tripViewerData.value = parsed;
      tripViewerSelectedCols.value = defaultCols;
      tripViewerLoading.value = false;
      tripViewerError.value = '';
    });
  } catch (err) {
    if (seq !== loadSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      tripViewerLoading.value = false;
      tripViewerError.value = `Не удалось загрузить поездку: ${msg}`;
    });
  }
}

export function closeTripViewerAction(): void {
  loadSeq += 1;
  activeRawTrip = null;
  closeModal('tripViewer');
  batch(() => {
    tripViewerData.value = null;
    tripViewerLoading.value = false;
    tripViewerError.value = '';
    tripViewerCursorIdx.value = null;
  });
}

export function toggleTripViewerChannel(colIndex: number): void {
  const current = tripViewerSelectedCols.value;
  if (current.includes(colIndex)) {
    if (current.length <= 1) return;
    tripViewerSelectedCols.value = current.filter((c) => c !== colIndex);
    return;
  }
  if (current.length >= TRIP_VIEWER_MAX_CHANNELS) {
    tripViewerSelectedCols.value = [...current.slice(1), colIndex];
  } else {
    tripViewerSelectedCols.value = [...current, colIndex];
  }
}

export function applyTripViewerPreset(presetId: string): void {
  const parsed = tripViewerData.value;
  if (!parsed) return;
  const cols = resolvePresetColumns(parsed.channels, presetId);
  if (cols.length > 0) {
    tripViewerSelectedCols.value = cols;
  }
}

export function setTripViewerZoom(zoom: number): void {
  const safe = Math.max(1, Math.min(16, Number(zoom) || 1));
  batch(() => {
    tripViewerZoom.value = safe;
    if (safe <= 1) {
      tripViewerOffsetRatio.value = 0;
    }
  });
}

export function setTripViewerOffset(offsetRatio: number): void {
  const clamped = Math.max(0, Math.min(1, Number(offsetRatio) || 0));
  tripViewerOffsetRatio.value = clamped;
}

export function setTripViewerCursor(idx: number | null): void {
  tripViewerCursorIdx.value = idx;
}

export async function exportViewingTripCsvAction(host: DashboardLoggerHost): Promise<void> {
  if (!activeRawTrip?.records) return;
  try {
    await host
      .getLogger()
      .exportToCsv(
        activeRawTrip.records,
        activeRawTrip.fileName,
        activeRawTrip.columns,
        activeRawTrip.flagRange
      );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка экспорта: ${msg}`, { title: 'Экспорт CSV' });
  }
}

export function resetTripViewerState(): void {
  loadSeq += 1;
  activeRawTrip = null;
  batch(() => {
    tripViewerData.value = null;
    tripViewerLoading.value = false;
    tripViewerError.value = '';
    tripViewerSelectedCols.value = [];
    tripViewerZoom.value = 1;
    tripViewerOffsetRatio.value = 0;
    tripViewerCursorIdx.value = null;
  });
}
