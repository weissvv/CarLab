/**
 * Реактивный стор экрана «Все датчики» (AllSensorsModal):
 *  - Полный список поддерживаемых автомобилем / профилем датчиков (SAE J1979 130+ PID, расчётные и custom UDS PID)
 *  - Режим `UpdateOnlyVisible` (включён по умолчанию): передаёт в планировщик опроса только видимые в viewport PID
 *    с debounce ~300 мс через `VisibleSensorTracker`
 *  - Live-поиск и экспорт снимка всех датчиков в текст
 */

import { batch, signal } from '@preact/signals';
import { parseValueMap, UnitConverter } from '../../core/formula-engine';
import { FUEL_METHOD_LABELS, type FuelCalcMethod } from '../../core/fuel-calculator';
import { STANDARD_MODE01_PIDS } from '../../core/protocols/obd2-pid-catalog';
import {
  getProtocolCustomPids,
  getProtocolExtraSensorIds,
  getSensorById,
  obdHasFuelRate,
  resolveProfileGroup,
  SENSOR_DEFINITIONS
} from '../../core/sensors';
import type {
  PidValueMap,
  SensorCategory,
  TelemetryData,
  UnitPreferences,
  VehicleProfile
} from '../../core/types';
import { closeModal, isModalOpen, openModal, showToast } from '../../state/modals';
import { getObdSource, type OscProtocolHint } from './osc-channels';

export const ALL_SENSORS_UPDATE_ONLY_VISIBLE_KEY = 'carlab_all_sensors_update_only_visible_v1';
export const ALL_SENSORS_DEBOUNCE_MS = 300;
const INITIAL_VISIBLE_FALLBACK_COUNT = 12;

export interface AllSensorRowItem {
  id: string;
  pollId: string;
  widgetId?: string | null;
  title: string;
  codeBadge: string;
  unit: string;
  decimals: number;
  category: SensorCategory;
  targetField?: string | null;
  isCustom?: boolean;
  valueMap?: PidValueMap | null;
  rawValue: number | null;
  displayValue: string;
  displayUnit: string;
}

export interface AllSensorsProtocolHint extends OscProtocolHint {
  obdOnUdsActive?: boolean;
  detectedProtocolName?: string;
  detectedBus?: string;
  activeFuelCalcMethod?: FuelCalcMethod;
  _canDelegate?: AllSensorsProtocolHint | null;
  _ems31xxDelegate?: AllSensorsProtocolHint | null;
  _legacyDelegate?: AllSensorsProtocolHint | null;
  _m73Delegate?: AllSensorsProtocolHint | null;
}

export interface VisibilitySampleEntry {
  id: string;
  isIntersecting: boolean;
}

/**
 * Контроллер отслеживания видимых в viewport строк датчиков с debounce (по умолчанию 300 мс).
 * Платформо-независим и легко тестируется без реального DOM / с fake timers.
 */
export class VisibleSensorTracker {
  private _visibleSet = new Set<string>();
  private _orderedIds: string[] = [];
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _debounceMs: number;
  private _onVisibleChange: (ids: string[]) => void;

  constructor(onVisibleChange: (ids: string[]) => void, debounceMs = ALL_SENSORS_DEBOUNCE_MS) {
    this._onVisibleChange = onVisibleChange;
    this._debounceMs = Math.max(0, Number(debounceMs) || 0);
  }

  setOrder(orderedIds: readonly string[]): void {
    this._orderedIds = orderedIds.slice();
    const valid = new Set(orderedIds);
    for (const id of Array.from(this._visibleSet)) {
      if (!valid.has(id)) {
        this._visibleSet.delete(id);
      }
    }
  }

  handleEntries(entries: readonly VisibilitySampleEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      if (!entry.id) continue;
      if (entry.isIntersecting) {
        if (!this._visibleSet.has(entry.id)) {
          this._visibleSet.add(entry.id);
          changed = true;
        }
      } else if (this._visibleSet.has(entry.id)) {
        this._visibleSet.delete(entry.id);
        changed = true;
      }
    }
    if (!changed) return;
    this._scheduleFlush();
  }

  getVisibleIds(): string[] {
    if (this._orderedIds.length === 0) {
      return Array.from(this._visibleSet);
    }
    const out: string[] = [];
    for (const id of this._orderedIds) {
      if (this._visibleSet.has(id)) out.push(id);
    }
    return out;
  }

  flushNow(): void {
    this._clearTimer();
    this._onVisibleChange(this.getVisibleIds());
  }

  reset(): void {
    this._clearTimer();
    this._visibleSet.clear();
  }

  destroy(): void {
    this._clearTimer();
    this._visibleSet.clear();
    this._orderedIds = [];
  }

  private _clearTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  private _scheduleFlush(): void {
    this._clearTimer();
    if (this._debounceMs === 0) {
      this._onVisibleChange(this.getVisibleIds());
      return;
    }
    this._timer = setTimeout(() => {
      this._timer = null;
      this._onVisibleChange(this.getVisibleIds());
    }, this._debounceMs);
  }
}

function loadUpdateOnlyVisiblePref(): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(ALL_SENSORS_UPDATE_ONLY_VISIBLE_KEY);
      if (raw === 'false' || raw === '0') return false;
      if (raw === 'true' || raw === '1') return true;
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

export type WidgetGalleryTab = 'widgets' | 'sensors';

export const allSensorsSearchQuery = signal<string>('');
export const allSensorsUpdateOnlyVisible = signal<boolean>(loadUpdateOnlyVisiblePref());
export const allSensorsVisibleIds = signal<string[]>([]);
export const allSensorsFilteredIds = signal<string[]>([]);
export const widgetGalleryTab = signal<WidgetGalleryTab>('widgets');

export function setWidgetGalleryTab(tab: WidgetGalleryTab): void {
  if (widgetGalleryTab.value === tab) return;
  batch(() => {
    widgetGalleryTab.value = tab;
    if (tab !== 'sensors') {
      allSensorsVisibleIds.value = [];
    }
  });
}

export function openAllSensorsModal(): void {
  batch(() => {
    allSensorsSearchQuery.value = '';
    allSensorsVisibleIds.value = [];
    widgetGalleryTab.value = 'sensors';
  });
  openModal('widgetGallery');
}

export function closeAllSensorsModal(): void {
  closeModal('widgetGallery');
  closeModal('allSensors');
  allSensorsVisibleIds.value = [];
}

export function setAllSensorsUpdateOnlyVisible(enabled: boolean): void {
  const val = Boolean(enabled);
  allSensorsUpdateOnlyVisible.value = val;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ALL_SENSORS_UPDATE_ONLY_VISIBLE_KEY, String(val));
    }
  } catch {
    // ignore storage errors
  }
}

export function setAllSensorsVisibleIds(ids: readonly string[]): void {
  const next = ids.slice();
  const prev = allSensorsVisibleIds.value;
  if (prev.length === next.length && prev.every((v, i) => v === next[i])) {
    return;
  }
  allSensorsVisibleIds.value = next;
}

export function setAllSensorsFilteredIds(ids: readonly string[]): void {
  const next = ids.slice();
  const prev = allSensorsFilteredIds.value;
  if (prev.length === next.length && prev.every((v, i) => v === next[i])) {
    return;
  }
  allSensorsFilteredIds.value = next;
}

/**
 * Вычисляет список ID датчиков для планировщика опроса при открытом окне «Все датчики».
 * Возвращает:
 *  - `undefined` — окно закрыто, использовать стандартный список виджетов приборной панели;
 *  - `null` — опрашивать все поддерживаемые датчики профиля («Опрашивать все» без фильтра);
 *  - `string[]` — строго ограниченный список видимых (при `UpdateOnlyVisible`) или отфильтрованных датчиков.
 */
export function resolveAllSensorsPollIds(params: {
  isOpen: boolean;
  updateOnlyVisible: boolean;
  visibleSensorIds: readonly string[];
  filteredSensorIds: readonly string[];
  hasSearchQuery: boolean;
}): string[] | null | undefined {
  if (!params.isOpen) return undefined;

  if (!params.updateOnlyVisible) {
    // Переключатель «Опрашивать все» включён
    if (!params.hasSearchQuery) return null;
    return params.filteredSensorIds.slice();
  }

  // Режим UpdateOnlyVisible: опрашиваем только видимые в viewport датчики
  if (params.filteredSensorIds.length === 0) {
    return [];
  }
  const filteredSet = new Set(params.filteredSensorIds);
  const visibleInFilter = params.visibleSensorIds.filter((id) => filteredSet.has(id));
  if (visibleInFilter.length > 0) {
    return visibleInFilter;
  }
  return params.filteredSensorIds.slice(0, INITIAL_VISIBLE_FALLBACK_COUNT);
}

export function getAllSensorsActivePollIds(): string[] | null | undefined {
  const isSensorsViewOpen =
    isModalOpen('allSensors') ||
    (isModalOpen('widgetGallery') && widgetGalleryTab.value === 'sensors');
  return resolveAllSensorsPollIds({
    isOpen: isSensorsViewOpen,
    updateOnlyVisible: allSensorsUpdateOnlyVisible.value,
    visibleSensorIds: allSensorsVisibleIds.value,
    filteredSensorIds: allSensorsFilteredIds.value,
    hasSearchQuery: allSensorsSearchQuery.value.trim().length > 0
  });
}

function readSensorNumericValue(
  data: Partial<TelemetryData> | null | undefined,
  id: string,
  targetField?: string | null,
  isCustom?: boolean
): number | null {
  if (!data) return null;
  if (isCustom || !targetField) {
    const cv = data.customSensors?.[id];
    if (typeof cv === 'number' && Number.isFinite(cv)) return cv;
  }
  if (targetField && !targetField.includes('.')) {
    const val = (data as unknown as Record<string, unknown>)[targetField];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  const fallback = (data as unknown as Record<string, unknown>)[id];
  if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
  return null;
}

function formatSensorDisplay(
  rawValue: number | null,
  unit: string,
  decimals: number,
  prefs: UnitPreferences,
  valueMap?: PidValueMap | null
): { displayValue: string; displayUnit: string } {
  const displayUnit = unit ? UnitConverter.getDisplayUnit(unit, prefs) : '';
  if (rawValue === null || !Number.isFinite(rawValue)) {
    return { displayValue: '—', displayUnit };
  }
  if (valueMap) {
    const mapped = valueMap[String(Math.round(rawValue))] ?? valueMap[String(rawValue)];
    if (mapped) {
      return { displayValue: mapped, displayUnit: '' };
    }
  }
  const converted = unit ? UnitConverter.convertForDisplay(rawValue, unit, prefs) : rawValue;
  const displayDecimals = unit ? UnitConverter.getDisplayDecimals(unit, decimals, prefs) : decimals;
  return {
    displayValue: converted.toFixed(Math.max(0, Math.min(4, displayDecimals))),
    displayUnit
  };
}

interface DerivedSensorSpec {
  id: string;
  targetField: keyof TelemetryData;
  title: string;
  unit: string;
  decimals: number;
  category: SensorCategory;
  check: (supported: ReadonlySet<string>) => boolean;
}

const OBD_DERIVED_SPECS: readonly DerivedSensorSpec[] = [
  {
    id: 'boostKpa',
    targetField: 'boostKpa',
    title: 'Давление наддува',
    unit: 'кПа',
    decimals: 1,
    category: 'air',
    check: (s) => s.has('0B')
  },
  {
    id: 'maf',
    targetField: 'maf',
    title: 'Расход воздуха (расчётный)',
    unit: 'кг/ч',
    decimals: 1,
    category: 'air',
    check: (s) => !s.has('10') && !s.has('66') && s.has('0B') && s.has('0C')
  },
  {
    id: 'fuelRate',
    targetField: 'fuelRate',
    title: 'Мгновенный расход топлива (расчётный)',
    unit: 'л/ч',
    decimals: 2,
    category: 'fuel',
    check: (s) =>
      !s.has('5E') &&
      (s.has('9D') ||
        (s.has('A2') && s.has('0C')) ||
        s.has('10') ||
        s.has('66') ||
        (s.has('0B') && s.has('0C')) ||
        (s.has('43') && s.has('0C')))
  },
  {
    id: 'fuelInst100',
    targetField: 'fuelInst100',
    title: 'Мгновенный расход на 100 км',
    unit: 'л/100км',
    decimals: 1,
    category: 'fuel',
    check: (s) =>
      s.has('0D') &&
      (s.has('5E') ||
        s.has('9D') ||
        (s.has('A2') && s.has('0C')) ||
        s.has('10') ||
        s.has('66') ||
        (s.has('0B') && s.has('0C')) ||
        (s.has('43') && s.has('0C')))
  },
  {
    id: 'fuelAvg100',
    targetField: 'fuelAvg100',
    title: 'Средний расход за поездку',
    unit: 'л/100км',
    decimals: 1,
    category: 'fuel',
    check: (s) =>
      s.has('0D') &&
      (s.has('5E') ||
        s.has('9D') ||
        (s.has('A2') && s.has('0C')) ||
        s.has('10') ||
        s.has('66') ||
        (s.has('0B') && s.has('0C')) ||
        (s.has('43') && s.has('0C')))
  },
  {
    id: 'cycleAir',
    targetField: 'cycleAir',
    title: 'Цикловой воздух',
    unit: 'мг/такт',
    decimals: 1,
    category: 'air',
    check: (s) => s.has('0C') && (s.has('10') || s.has('66') || s.has('0B'))
  },
  {
    id: 'enginePower',
    targetField: 'enginePower',
    title: 'Расчётная мощность двигателя',
    unit: 'л.с.',
    decimals: 1,
    category: 'dynamics',
    check: (s) => s.has('0C') && (s.has('10') || s.has('66') || s.has('0B'))
  },
  {
    id: 'engineTorque',
    targetField: 'engineTorque',
    title: 'Расчётный крутящий момент',
    unit: 'Н·м',
    decimals: 1,
    category: 'dynamics',
    check: (s) => s.has('0C') && (s.has('10') || s.has('66') || s.has('0B'))
  },
  {
    id: 'tripDistanceKm',
    targetField: 'tripDistanceKm',
    title: 'Пробег поездки',
    unit: 'км',
    decimals: 2,
    category: 'dynamics',
    check: (s) => s.has('0D')
  },
  {
    id: 'tripFuelLiters',
    targetField: 'tripFuelLiters',
    title: 'Расход топлива за поездку',
    unit: 'л',
    decimals: 2,
    category: 'fuel',
    check: (s) => obdHasFuelRate((pid) => s.has(pid))
  }
];

/**
 * Собирает полный список поддержанных датчиков для текущего профиля, протокола и кадра телеметрии.
 */
export function buildAllSensorsRows(params: {
  profile?: Partial<VehicleProfile> | null;
  protocol?: AllSensorsProtocolHint | null;
  data?: Partial<TelemetryData> | null;
  prefs?: UnitPreferences;
  hasLiveFrame?: boolean;
}): AllSensorRowItem[] {
  const { profile, protocol, data, hasLiveFrame = false } = params;
  const prefs = params.prefs || UnitConverter.getPreferences();
  const group = resolveProfileGroup(profile, protocol);
  const obdSrc = getObdSource(protocol) as AllSensorsProtocolHint | null;
  const extraSensorIds = getProtocolExtraSensorIds(protocol);
  const rows: AllSensorRowItem[] = [];
  const seen = new Set<string>();

  const pushCustomPids = (): void => {
    const customList = getProtocolCustomPids(protocol, profile);
    for (const cp of customList) {
      if (!cp?.id || cp.supported === false || seen.has(cp.id)) continue;
      seen.add(cp.id);
      const vmap = parseValueMap(cp.valueMap);
      const raw = hasLiveFrame ? readSensorNumericValue(data, cp.id, null, true) : null;
      const fmt = formatSensorDisplay(raw, cp.unit || '', cp.decimals ?? 2, prefs, vmap);
      const cmdClean = String(cp.cmd || '')
        .replace(/\s+/g, '')
        .toUpperCase();
      const codeBadge =
        group === 'vag' && /^21[0-9A-F]{2}$/.test(cmdClean)
          ? `Группа ${String(Number.parseInt(cmdClean.slice(2), 16)).padStart(3, '0')}`
          : 'Профиль';
      rows.push({
        id: cp.id,
        pollId: cp.id,
        widgetId: `custom:${cp.id}`,
        title: String(cp.title || cp.shortTitle || cp.id),
        codeBadge,
        unit: String(cp.unit || ''),
        decimals: Number.isFinite(cp.decimals) ? Number(cp.decimals) : 2,
        category: 'custom',
        isCustom: true,
        valueMap: vmap,
        rawValue: raw,
        displayValue: fmt.displayValue,
        displayUnit: fmt.displayUnit
      });
    }
  };

  if (group === 'obd2') {
    const supported =
      obdSrc?.isInitialized && obdSrc.supportedMode01Pids && obdSrc.supportedMode01Pids.size > 0
        ? obdSrc.supportedMode01Pids
        : null;
    const prefix = obdSrc?.obdOnUdsActive ? '22 F4' : '01';

    for (const p of STANDARD_MODE01_PIDS) {
      if (supported && !supported.has(p.pid)) continue;
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const raw = hasLiveFrame
        ? readSensorNumericValue(data, p.id, p.targetField ?? null, !p.targetField)
        : null;
      const fmt = formatSensorDisplay(raw, p.unit, p.decimals, prefs, p.valueMap ?? null);
      const widgetId = p.targetField
        ? (getSensorById(p.id)?.widgetId ?? getSensorById(p.targetField)?.widgetId ?? null)
        : `obd:${p.id}`;
      rows.push({
        id: p.id,
        pollId: p.id,
        widgetId,
        title: p.title,
        codeBadge: `${prefix} ${p.pid}`,
        unit: p.unit,
        decimals: p.decimals,
        category: p.category || 'obd2',
        targetField: p.targetField ?? null,
        isCustom: !p.targetField,
        valueMap: p.valueMap ?? null,
        rawValue: raw,
        displayValue: fmt.displayValue,
        displayUnit: fmt.displayUnit
      });
    }

    for (const drv of OBD_DERIVED_SPECS) {
      if (seen.has(drv.id)) continue;
      if (supported && !drv.check(supported)) continue;
      seen.add(drv.id);
      const raw = hasLiveFrame
        ? readSensorNumericValue(data, drv.id, String(drv.targetField), false)
        : null;
      const fmt = formatSensorDisplay(raw, drv.unit, drv.decimals, prefs, null);
      rows.push({
        id: drv.id,
        pollId: drv.id,
        widgetId: getSensorById(drv.id)?.widgetId ?? null,
        title: drv.title,
        codeBadge: 'Расчёт',
        unit: drv.unit,
        decimals: drv.decimals,
        category: drv.category,
        targetField: String(drv.targetField),
        rawValue: raw,
        displayValue: fmt.displayValue,
        displayUnit: fmt.displayUnit
      });
    }

    if (extraSensorIds.size > 0) {
      for (const def of SENSOR_DEFINITIONS) {
        if (!extraSensorIds.has(def.id) || seen.has(def.id)) continue;
        seen.add(def.id);
        const field = def.field || def.id;
        const raw = hasLiveFrame ? readSensorNumericValue(data, def.id, field, false) : null;
        const fmt = formatSensorDisplay(raw, def.unit, def.decimals, prefs, def.valueMap ?? null);
        rows.push({
          id: def.id,
          pollId: def.id,
          widgetId: def.widgetId ?? null,
          title: def.title,
          codeBadge: def.obdPid ? `01 ${def.obdPid}` : 'Авто',
          unit: def.unit,
          decimals: def.decimals,
          category: def.category,
          targetField: field,
          valueMap: def.valueMap ?? null,
          rawValue: raw,
          displayValue: fmt.displayValue,
          displayUnit: fmt.displayUnit
        });
      }
    }

    pushCustomPids();
    return rows;
  }

  // Не-OBD профили (ВАЗ М73 / K-Line / Микас / VAG TP 2.0)
  for (const def of SENSOR_DEFINITIONS) {
    const allowedByGroup = !def.groups || def.groups.includes(group);
    const allowedByExtra = extraSensorIds.has(def.id);
    if (!allowedByGroup && !allowedByExtra) continue;
    if (seen.has(def.id)) continue;
    seen.add(def.id);
    const field = def.field || def.id;
    const raw = hasLiveFrame ? readSensorNumericValue(data, def.id, field, false) : null;
    const fmt = formatSensorDisplay(raw, def.unit, def.decimals, prefs, def.valueMap ?? null);
    rows.push({
      id: def.id,
      pollId: def.id,
      widgetId: def.widgetId ?? null,
      title: def.title,
      codeBadge: def.obdPid ? `01 ${def.obdPid}` : 'Авто',
      unit: def.unit,
      decimals: def.decimals,
      category: def.category,
      targetField: field,
      valueMap: def.valueMap ?? null,
      rawValue: raw,
      displayValue: fmt.displayValue,
      displayUnit: fmt.displayUnit
    });
  }

  pushCustomPids();
  return rows;
}

export function filterAllSensorRows(
  rows: readonly AllSensorRowItem[],
  query: string
): AllSensorRowItem[] {
  const q = String(query || '')
    .toLowerCase()
    .trim();
  if (!q) return rows.slice();
  return rows.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      item.codeBadge.toLowerCase().includes(q) ||
      item.unit.toLowerCase().includes(q)
  );
}

export interface SnapshotExportMeta {
  profileName: string;
  protocolName?: string;
  fuelMethod?: FuelCalcMethod;
  updateOnlyVisible: boolean;
  searchQuery?: string;
  timestamp?: Date;
}

export function formatAllSensorsSnapshotText(
  rows: readonly AllSensorRowItem[],
  meta: SnapshotExportMeta
): string {
  const ts = (meta.timestamp || new Date()).toISOString().replace('T', ' ').slice(0, 19);
  const lines: string[] = [
    'CarLab — Снимок всех датчиков',
    `Время: ${ts}`,
    `Профиль: ${meta.profileName || '—'}`
  ];
  if (meta.protocolName) {
    lines.push(`Протокол: ${meta.protocolName}`);
  }
  if (meta.fuelMethod && meta.fuelMethod !== 'none') {
    lines.push(`Метод расчёта расхода: ${FUEL_METHOD_LABELS[meta.fuelMethod]}`);
  }
  lines.push(`Режим опроса: ${meta.updateOnlyVisible ? 'Только видимые' : 'Все датчики'}`);
  if (meta.searchQuery?.trim()) {
    lines.push(`Фильтр: ${meta.searchQuery.trim()}`);
  }
  lines.push(`Всего датчиков в снимке: ${rows.length}`);
  lines.push('----------------------------------------');

  for (const row of rows) {
    const valPart = row.displayUnit ? `${row.displayValue} ${row.displayUnit}` : row.displayValue;
    lines.push(`[${row.codeBadge}] ${row.title}: ${valPart}`);
  }
  return lines.join('\n');
}

export async function exportAllSensorsSnapshotAction(
  rows: readonly AllSensorRowItem[],
  meta: SnapshotExportMeta
): Promise<{ text: string; copied: boolean; downloaded: boolean }> {
  const text = formatAllSensorsSnapshotText(rows, meta);
  let copied = false;
  let downloaded = false;

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    // ignore clipboard restrictions
  }

  try {
    if (
      typeof Blob !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof URL !== 'undefined'
    ) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const fileName = `carlab-sensors-${stamp}.txt`;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const win = window as unknown as {
        M73Native?: {
          isNative(): boolean;
          saveAndShareBlob(name: string, b: Blob, mime?: string): Promise<unknown>;
        };
      };
      if (win.M73Native?.isNative?.()) {
        await win.M73Native.saveAndShareBlob(fileName, blob, 'text/plain;charset=utf-8');
        downloaded = true;
      } else if (typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        downloaded = true;
      }
    }
  } catch {
    // ignore download errors in headless/test environments
  }

  if (copied && downloaded) {
    showToast(`Снимок (${rows.length} датчиков) скопирован и сохранён в .txt`, 3000);
  } else if (copied) {
    showToast(`Снимок (${rows.length} датчиков) скопирован в буфер обмена`, 2800);
  } else if (downloaded) {
    showToast(`Снимок (${rows.length} датчиков) сохранён в .txt`, 2800);
  } else {
    showToast(`Снимок сформирован (${rows.length} датчиков)`, 2500);
  }

  return { text, copied, downloaded };
}

export function reloadAllSensorsPrefsFromStorage(): void {
  allSensorsUpdateOnlyVisible.value = loadUpdateOnlyVisiblePref();
}

export function resetAllSensorsState(): void {
  batch(() => {
    allSensorsSearchQuery.value = '';
    allSensorsUpdateOnlyVisible.value = loadUpdateOnlyVisiblePref();
    allSensorsVisibleIds.value = [];
    allSensorsFilteredIds.value = [];
    widgetGalleryTab.value = 'widgets';
  });
}
