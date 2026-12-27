/**
 * Реактивный стор приборной панели CarLab:
 *  - Раскладки виджетов по группам профилей (`carlab_dashboard_layout_*`)
 *  - Режим редактирования (Jiggle Mode), галерея виджетов, единицы измерения
 *  - Сбор активных OBD-II датчиков для оптимизатора очереди
 */

import { batch, signal } from '@preact/signals';
import { parseValueMap, UnitConverter } from '../../core/formula-engine';
import {
  getProtocolCustomPids,
  getProtocolExtraFlagKeys,
  getProtocolExtraSensorIds,
  getSensorById,
  resolveProfileGroup
} from '../../core/sensors';
import type {
  ObdPidPredicate,
  ProfileGroup,
  UnitPreferences,
  VehicleProfile
} from '../../core/types';
import { closeModal, isModalOpen, openModal } from '../../state/modals';
import {
  type AllSensorsProtocolHint,
  allSensorsSearchQuery,
  getAllSensorsActivePollIds,
  resetAllSensorsState,
  setAllSensorsVisibleIds,
  setWidgetGalleryTab
} from './all-sensors-store';
import {
  collectActiveObdSensorIds,
  type DashboardLayoutEntry,
  type DashboardWidgetMeta,
  DEFAULT_GROUP_LAYOUTS,
  EXTENDED_MODE01_WIDGETS_CATALOG,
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
import { getObdSource } from './osc-channels';
import { oscEngine } from './osc-engine';

export interface DashboardProtocolHint extends AllSensorsProtocolHint {}
export { getStorageKeyForGroup };

export function getActiveProtocolRef(): DashboardProtocolHint | null {
  return activeProtocolRef;
}

function vibrateSafe(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

export interface EmsPollPresetOption {
  id: string;
  label: string;
  shortLabel: string;
  description?: string;
}

export const activeProfileGroup = signal<ProfileGroup>('m73');
export const protocolContextSeq = signal<number>(0);
export const dashboardLayout = signal<DashboardLayoutEntry[]>(
  DEFAULT_GROUP_LAYOUTS.m73.map((e) => ({ ...e }))
);
export const customWidgetsCatalog = signal<DashboardWidgetMeta[]>([]);
export const emsPollPresets = signal<EmsPollPresetOption[]>([]);
export const activeEmsPollPreset = signal<string>('');
export const isEditMode = signal<boolean>(false);
export const gallerySearchQuery = signal<string>('');
export const unitPrefs = signal<UnitPreferences>(UnitConverter.getPreferences());

let activeProfileRef: Partial<VehicleProfile> | null = null;
let activeProtocolRef: DashboardProtocolHint | null = null;
let hiddenByCapability: DashboardLayoutEntry[] = [];
let removedCustomIds = loadRemovedCustomIds();

export function reloadRemovedCustomIdsFromStorage(): void {
  removedCustomIds = loadRemovedCustomIds();
}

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

function collectExtraSupportedWidgetIds(protocol?: DashboardProtocolHint | null): Set<string> {
  const sensorIds = getProtocolExtraSensorIds(protocol);
  const widgetIds = new Set<string>();
  for (const sid of sensorIds) {
    widgetIds.add(sid);
    const def = getSensorById(sid);
    if (def?.widgetId) {
      widgetIds.add(def.widgetId);
    }
  }
  return widgetIds;
}

function rebuildCustomWidgetsCatalog(
  profile?: Partial<VehicleProfile> | null,
  protocol?: DashboardProtocolHint | null
): DashboardWidgetMeta[] {
  const group = resolveProfileGroup(profile, protocol);
  const customList = getProtocolCustomPids(protocol, profile);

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
      valueMap: parseValueMap(cp.valueMap),
      category: 'custom',
      groups: [group],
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
    EXTENDED_MODE01_WIDGETS_CATALOG.find((w) => w.id === widgetId) ||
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
  if (meta.isCustom) {
    if (meta.supported === false) return false;
    const customList = getProtocolCustomPids(protocol, profile);
    const match = customList.find((cp) => cp?.id === meta.customId);
    return Boolean(match && match.supported !== false);
  }
  const extraWidgetIds = collectExtraSupportedWidgetIds(protocol);
  if (extraWidgetIds.has(meta.id)) {
    return true;
  }
  if (meta.id === 'ecu-flags' && getProtocolExtraFlagKeys(protocol).size > 0) {
    return true;
  }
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
    ...EXTENDED_MODE01_WIDGETS_CATALOG,
    ...customWidgetsCatalog.value
  ].filter((item) => isWidgetSupported(item.id, profile, protocol));
}

export function saveCurrentLayout(): void {
  writeSavedLayoutForGroup(activeProfileGroup.value, dashboardLayout.value, hiddenByCapability);
}

function isVagTp20DsgContext(
  profile?: Partial<VehicleProfile> | null,
  protocol?: DashboardProtocolHint | null
): boolean {
  if (profile?.protocolType !== 'vag_tp20') return false;
  const protoAddr = (protocol as { moduleAddr?: unknown } | null)?.moduleAddr;
  const addr = Number.isFinite(protoAddr)
    ? Number(protoAddr)
    : Number.isFinite(profile.moduleAddr)
      ? Number(profile.moduleAddr)
      : 0x01;
  return addr === 0x02;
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
  const extraSupportedWidgetIds = collectExtraSupportedWidgetIds(activeProtocolRef);
  const saved = options?.forceDefault
    ? null
    : readSavedLayoutForGroup(group, getWidgetMeta, extraSupportedWidgetIds);
  const baseLayout: DashboardLayoutEntry[] = saved
    ? saved.map((x) => ({ id: x.id, size: x.size }))
    : (DEFAULT_GROUP_LAYOUTS[group] || DEFAULT_GROUP_LAYOUTS.m73).map((x) => ({
        id: x.id,
        size: x.size
      }));

  if (!baseLayout.some((x) => x.id === 'logger-card')) {
    baseLayout.push({ id: 'logger-card', size: 'wide' });
  }

  const isVagDsg = isVagTp20DsgContext(activeProfileRef, activeProtocolRef);
  if ((group === 'obd2' || isVagDsg) && customList.length > 0) {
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
      let insertIdx = isVagDsg
        ? baseLayout.findIndex((x) => x.id === 'hero-gauges') + 1
        : baseLayout.findIndex((x) => x.id === 'o2-volt' || x.id === 'logger-card');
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

  const protoSrc = getObdSource(activeProtocolRef);
  const nextPresets =
    typeof protoSrc?.getPollPresets === 'function'
      ? protoSrc.getPollPresets().map((p) => ({
          id: p.id,
          label: p.label,
          shortLabel: p.shortLabel,
          description: p.description
        }))
      : [];
  const nextActivePreset =
    nextPresets.length > 0 && typeof protoSrc?.getActivePollPreset === 'function'
      ? protoSrc.getActivePollPreset()
      : '';

  batch(() => {
    activeProfileGroup.value = group;
    protocolContextSeq.value += 1;
    dashboardLayout.value = visibleItems;
    emsPollPresets.value = nextPresets;
    activeEmsPollPreset.value = nextActivePreset;
  });

  oscEngine.syncChannelsForProfile(activeProfileRef, activeProtocolRef);
}

export function selectEmsPollPreset(presetId: string): boolean {
  const protoSrc = getObdSource(activeProtocolRef);
  if (!protoSrc || typeof protoSrc.setActivePollPreset !== 'function') return false;
  const ok = protoSrc.setActivePollPreset(presetId);
  if (!ok) return false;
  activeEmsPollPreset.value = presetId;
  protocolContextSeq.value += 1;
  rebuildCustomWidgetsCatalog(activeProfileRef, activeProtocolRef);
  oscEngine.syncChannelsForProfile(activeProfileRef, activeProtocolRef);
  return true;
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
  if (
    activeProfileGroup.value === 'obd2' ||
    isVagTp20DsgContext(activeProfileRef, activeProtocolRef)
  ) {
    removedCustomIds.clear();
    saveRemovedCustomIds(removedCustomIds);
  }
  applyProfileContext(activeProfileRef, activeProtocolRef, { forceDefault: true });
  oscEngine.drawOscilloscope();
  vibrateSafe(25);
}

export function openWidgetGallery(initialTab: 'widgets' | 'sensors' = 'widgets'): void {
  gallerySearchQuery.value = '';
  allSensorsSearchQuery.value = '';
  setAllSensorsVisibleIds([]);
  setWidgetGalleryTab(initialTab);
  openModal('widgetGallery');
}

export function closeWidgetGallery(): void {
  closeModal('widgetGallery');
  setAllSensorsVisibleIds([]);
}

export function refreshDashboardUnits(nextPrefs?: UnitPreferences): void {
  unitPrefs.value = nextPrefs ? { ...nextPrefs } : UnitConverter.getPreferences();
  oscEngine.setUnitPrefsProvider(() => unitPrefs.value);
  oscEngine.clearHistoryOnUnitChange();
}

export function getActiveObdSensorIds(isSpeedTestActiveOrOpen = false): string[] | null {
  const allSensorsIds = getAllSensorsActivePollIds();
  if (allSensorsIds !== undefined) {
    return allSensorsIds;
  }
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
    protocolContextSeq.value = 0;
    dashboardLayout.value = DEFAULT_GROUP_LAYOUTS.m73.map((e) => ({ ...e }));
    customWidgetsCatalog.value = [];
    emsPollPresets.value = [];
    activeEmsPollPreset.value = '';
    isEditMode.value = false;
    gallerySearchQuery.value = '';
    unitPrefs.value = UnitConverter.getPreferences();
  });
  reloadFlagsLayoutFromStorage();
  resetAllSensorsState();
}
