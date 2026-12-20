/**
 * Реактивный стор приборной панели CarLab:
 *  - Раскладки виджетов по группам профилей (`carlab_dashboard_layout_*`)
 *  - Режим редактирования (Jiggle Mode), галерея виджетов, единицы измерения
 *  - Сбор активных OBD-II датчиков для оптимизатора очереди
 */

import { batch, signal } from '@preact/signals';
import { UnitConverter } from '../../core/formula-engine';
import { resolveProfileGroup } from '../../core/sensors';
import type {
  ObdPidPredicate,
  ProfileGroup,
  UnitPreferences,
  VehicleProfile
} from '../../core/types';
import { closeModal, isModalOpen, openModal } from '../../state/modals';
import {
  collectActiveObdSensorIds,
  type DashboardLayoutEntry,
  type DashboardWidgetMeta,
  DEFAULT_GROUP_LAYOUTS,
  EXTRA_SENSORS_CATALOG,
  STANDARD_WIDGETS_CATALOG
} from './catalog';
import { reloadFlagsLayoutFromStorage } from './flags-store';
import {
  getStorageKeyForGroup,
  loadRemovedCustomIds,
  readSavedLayoutForGroup,
  saveRemovedCustomIds,
  writeSavedLayoutForGroup
} from './layout-storage';
import { getObdSource, type OscProtocolHint } from './osc-channels';
import { oscEngine } from './osc-engine';

export interface DashboardProtocolHint extends OscProtocolHint {}
export { getStorageKeyForGroup };

function vibrateSafe(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

export const activeProfileGroup = signal<ProfileGroup>('m73');
export const dashboardLayout = signal<DashboardLayoutEntry[]>(
  DEFAULT_GROUP_LAYOUTS.m73.map((e) => ({ ...e }))
);
export const customWidgetsCatalog = signal<DashboardWidgetMeta[]>([]);
export const isEditMode = signal<boolean>(false);
export const gallerySearchQuery = signal<string>('');
export const unitPrefs = signal<UnitPreferences>(UnitConverter.getPreferences());

let activeProfileRef: Partial<VehicleProfile> | null = null;
let activeProtocolRef: DashboardProtocolHint | null = null;
let hiddenByCapability: DashboardLayoutEntry[] = [];
let removedCustomIds = loadRemovedCustomIds();

function getObdFilterPredicate(
  group: ProfileGroup,
  protocol?: DashboardProtocolHint | null
): (ObdPidPredicate extends (fn: infer F) => boolean ? F : never) | null {
  if (group !== 'obd2') return null;
  const obdProto = getObdSource(protocol);
  if (
    obdProto?.isInitialized &&
    obdProto.supportedMode01Pids &&
    obdProto.supportedMode01Pids.size > 0
  ) {
    const pids = obdProto.supportedMode01Pids;
    return (hex: string) => pids.has(hex);
  }
  return null;
}

function rebuildCustomWidgetsCatalog(
  profile?: Partial<VehicleProfile> | null,
  protocol?: DashboardProtocolHint | null
): DashboardWidgetMeta[] {
  const group = resolveProfileGroup(profile, protocol);
  if (group !== 'obd2') {
    customWidgetsCatalog.value = [];
    return [];
  }
  const obdProto = getObdSource(protocol);
  const customList = Array.isArray(obdProto?.customPids)
    ? obdProto.customPids
    : Array.isArray(profile?.customPids)
      ? profile.customPids
      : [];

  const out: DashboardWidgetMeta[] = [];
  const seen = new Set<string>();
  for (const cp of customList) {
    if (!cp?.id || seen.has(cp.id)) continue;
    seen.add(cp.id);
    out.push({
      id: `custom:${cp.id}`,
      customId: cp.id,
      title: String(cp.shortTitle || cp.title || cp.id),
      desc: String(cp.title || `Пользовательский датчик${cp.unit ? ` (${cp.unit})` : ''}`),
      unit: String(cp.unit || ''),
      decimals: Number.isFinite(cp.decimals) ? Number(cp.decimals) : 2,
      category: 'custom',
      groups: ['obd2'],
      isCustom: true,
      supported: cp.supported !== false
    });
  }
  customWidgetsCatalog.value = out;
  return out;
}

export function getWidgetMeta(widgetId: string): DashboardWidgetMeta | null {
  if (!widgetId) return null;
  return (
    STANDARD_WIDGETS_CATALOG.find((w) => w.id === widgetId) ||
    EXTRA_SENSORS_CATALOG.find((w) => w.id === widgetId) ||
    customWidgetsCatalog.value.find((w) => w.id === widgetId) ||
    null
  );
}

export function isWidgetSupported(
  widgetId: string,
  profile: Partial<VehicleProfile> | null = activeProfileRef,
  protocol: DashboardProtocolHint | null = activeProtocolRef
): boolean {
  const group = resolveProfileGroup(profile, protocol);
  const meta = getWidgetMeta(widgetId);
  if (!meta) return false;
  if (meta.isCustom) return group === 'obd2' && meta.supported !== false;
  if (Array.isArray(meta.groups) && !meta.groups.includes(group)) return false;
  if (group === 'obd2' && typeof meta.obdCheck === 'function') {
    const hasPid = getObdFilterPredicate(group, protocol);
    if (hasPid && !meta.obdCheck(hasPid)) return false;
  }
  return true;
}

export function getSupportedWidgetsCatalog(
  profile: Partial<VehicleProfile> | null = activeProfileRef,
  protocol: DashboardProtocolHint | null = activeProtocolRef
): DashboardWidgetMeta[] {
  return [
    ...STANDARD_WIDGETS_CATALOG,
    ...EXTRA_SENSORS_CATALOG,
    ...customWidgetsCatalog.value
  ].filter((item) => isWidgetSupported(item.id, profile, protocol));
}

export function saveCurrentLayout(): void {
  writeSavedLayoutForGroup(activeProfileGroup.value, dashboardLayout.value, hiddenByCapability);
}

export function applyProfileContext(
  profile?: Partial<VehicleProfile> | null,
  protocol?: DashboardProtocolHint | null,
  options?: { forceDefault?: boolean } | null
): void {
  activeProfileRef = profile ?? activeProfileRef;
  activeProtocolRef = protocol ?? activeProtocolRef;
  const group = resolveProfileGroup(activeProfileRef, activeProtocolRef);

  const customList = rebuildCustomWidgetsCatalog(activeProfileRef, activeProtocolRef);
  const saved = options?.forceDefault ? null : readSavedLayoutForGroup(group, getWidgetMeta);
  const baseLayout: DashboardLayoutEntry[] = saved
    ? saved.map((x) => ({ id: x.id, size: x.size }))
    : (DEFAULT_GROUP_LAYOUTS[group] || DEFAULT_GROUP_LAYOUTS.m73).map((x) => ({
        id: x.id,
        size: x.size
      }));

  if (!baseLayout.some((x) => x.id === 'logger-card')) {
    baseLayout.push({ id: 'logger-card', size: 'wide' });
  }

  if (group === 'obd2' && customList.length > 0) {
    const presentIds = new Set(baseLayout.map((x) => x.id));
    const toInsert: DashboardLayoutEntry[] = [];
    for (const cw of customList) {
      if (cw.supported === false) continue;
      if (!presentIds.has(cw.id) && !removedCustomIds.has(cw.id)) {
        toInsert.push({ id: cw.id, size: 'compact' });
        presentIds.add(cw.id);
      }
    }
    if (toInsert.length > 0) {
      let insertIdx = baseLayout.findIndex((x) => x.id === 'o2-volt' || x.id === 'logger-card');
      if (insertIdx < 0) insertIdx = baseLayout.length;
      baseLayout.splice(insertIdx, 0, ...toInsert);
    }
  }

  const visibleItems: DashboardLayoutEntry[] = [];
  const hiddenItems: DashboardLayoutEntry[] = [];
  for (const entry of baseLayout) {
    if (isWidgetSupported(entry.id, activeProfileRef, activeProtocolRef)) {
      visibleItems.push(entry);
    } else {
      hiddenItems.push({ id: entry.id, size: entry.size });
    }
  }
  hiddenByCapability = hiddenItems;

  batch(() => {
    activeProfileGroup.value = group;
    dashboardLayout.value = visibleItems;
  });

  oscEngine.syncChannelsForProfile(activeProfileRef, activeProtocolRef);
}

export function enterEditMode(): void {
  isEditMode.value = true;
}

export function exitEditMode(): void {
  isEditMode.value = false;
  saveCurrentLayout();
}

export function toggleEditMode(): void {
  if (isEditMode.value) exitEditMode();
  else enterEditMode();
}

export function toggleWidgetSize(widgetId: string): void {
  dashboardLayout.value = dashboardLayout.value.map((entry) =>
    entry.id === widgetId ? { ...entry, size: entry.size === 'wide' ? 'compact' : 'wide' } : entry
  );
  vibrateSafe(20);
  saveCurrentLayout();
  if (widgetId === 'o2-volt') {
    oscEngine.invalidateLayoutCache();
    setTimeout(() => {
      oscEngine.invalidateLayoutCache();
      oscEngine.drawOscilloscope();
    }, 50);
  }
}

export function swapWidgets(fromId: string, toId: string): void {
  if (!fromId || !toId || fromId === toId) return;
  const list = dashboardLayout.value.slice();
  const idxA = list.findIndex((x) => x.id === fromId);
  const idxB = list.findIndex((x) => x.id === toId);
  if (idxA < 0 || idxB < 0) return;
  [list[idxA], list[idxB]] = [list[idxB], list[idxA]];
  dashboardLayout.value = list;
  saveCurrentLayout();
}

export function removeWidget(widgetId: string): void {
  if (!widgetId || widgetId === 'logger-card') return;
  if (widgetId.startsWith('custom:')) {
    removedCustomIds.add(widgetId);
    saveRemovedCustomIds(removedCustomIds);
  }
  dashboardLayout.value = dashboardLayout.value.filter((x) => x.id !== widgetId);
  saveCurrentLayout();
  vibrateSafe(30);
}

export function addWidget(widgetId: string): void {
  if (!widgetId || dashboardLayout.value.some((x) => x.id === widgetId)) return;
  if (widgetId.startsWith('custom:') && removedCustomIds.has(widgetId)) {
    removedCustomIds.delete(widgetId);
    saveRemovedCustomIds(removedCustomIds);
  }
  const meta = getWidgetMeta(widgetId);
  dashboardLayout.value = [
    ...dashboardLayout.value,
    { id: widgetId, size: meta?.defaultSize || 'compact' }
  ];
  saveCurrentLayout();
  if (widgetId === 'o2-volt') {
    oscEngine.invalidateLayoutCache();
    setTimeout(() => {
      oscEngine.invalidateLayoutCache();
      oscEngine.drawOscilloscope();
    }, 50);
  }
  vibrateSafe(40);
}

export function resetDashboardLayout(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(getStorageKeyForGroup(activeProfileGroup.value));
    }
  } catch {
    // ignore
  }
  if (activeProfileGroup.value === 'obd2') {
    removedCustomIds.clear();
    saveRemovedCustomIds(removedCustomIds);
  }
  applyProfileContext(activeProfileRef, activeProtocolRef, { forceDefault: true });
  oscEngine.drawOscilloscope();
  vibrateSafe(25);
}

export function openWidgetGallery(): void {
  gallerySearchQuery.value = '';
  openModal('widgetGallery');
}

export function closeWidgetGallery(): void {
  closeModal('widgetGallery');
}

export function refreshDashboardUnits(nextPrefs?: UnitPreferences): void {
  unitPrefs.value = nextPrefs ? { ...nextPrefs } : UnitConverter.getPreferences();
  oscEngine.setUnitPrefsProvider(() => unitPrefs.value);
  oscEngine.clearHistoryOnUnitChange();
}

export function getActiveObdSensorIds(isSpeedTestActiveOrOpen = false): string[] | null {
  return collectActiveObdSensorIds({
    visibleWidgetIds: dashboardLayout.value.map((w) => w.id),
    oscChannelId: oscEngine.oscChannel,
    isOscModalOpen: isModalOpen('oscilloscope'),
    isSpeedTestActiveOrOpen
  });
}

export function resetDashboardFeatureState(): void {
  activeProfileRef = null;
  activeProtocolRef = null;
  hiddenByCapability = [];
  removedCustomIds = loadRemovedCustomIds();
  batch(() => {
    activeProfileGroup.value = 'm73';
    dashboardLayout.value = DEFAULT_GROUP_LAYOUTS.m73.map((e) => ({ ...e }));
    customWidgetsCatalog.value = [];
    isEditMode.value = false;
    gallerySearchQuery.value = '';
    unitPrefs.value = UnitConverter.getPreferences();
  });
  reloadFlagsLayoutFromStorage();
}
