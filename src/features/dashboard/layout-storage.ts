/**
 * Персистентность раскладок приборной панели по группам профилей
 * (`carlab_dashboard_layout_*`) и удалённых custom PID (`carlab_dashboard_removed_custom_v1`).
 */

import type { ProfileGroup } from '../../core/types';
import {
  type DashboardLayoutEntry,
  type DashboardWidgetMeta,
  PROFILE_GROUP_STORAGE_KEYS,
  REMOVED_CUSTOM_STORAGE_KEY
} from './catalog';

export function getStorageKeyForGroup(group: ProfileGroup): string {
  return PROFILE_GROUP_STORAGE_KEYS[group] || PROFILE_GROUP_STORAGE_KEYS.m73;
}

export function loadRemovedCustomIds(): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const raw = localStorage.getItem(REMOVED_CUSTOM_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((x): x is string => typeof x === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

export function saveRemovedCustomIds(ids: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(REMOVED_CUSTOM_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore
  }
}

export function readSavedLayoutForGroup(
  group: ProfileGroup,
  getWidgetMeta: (id: string) => DashboardWidgetMeta | null,
  extraSupportedWidgetIds?: ReadonlySet<string>
): DashboardLayoutEntry[] | null {
  const key = getStorageKeyForGroup(group);
  let saved: unknown = null;
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    saved = JSON.parse(raw);
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
  if (!Array.isArray(saved) || saved.length === 0) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }

  const hasAddAdaptInSaved = saved.some(
    (item) => item && typeof item === 'object' && (item as { id?: unknown }).id === 'add-adapt'
  );
  const seenIds = new Set<string>();
  const cleaned: DashboardLayoutEntry[] = [];

  for (const item of saved) {
    if (!item || typeof item !== 'object' || typeof (item as { id?: unknown }).id !== 'string') {
      continue;
    }
    let targetId = (item as { id: string }).id;
    if (group === 'm73' && targetId === 'extra-idle-air-offset') {
      if (hasAddAdaptInSaved) continue;
      targetId = 'add-adapt';
    }
    if (seenIds.has(targetId)) continue;
    const isCustomId = targetId.startsWith('custom:');
    const meta = getWidgetMeta(targetId);
    if (!meta && !isCustomId) continue;
    if (
      meta &&
      !meta.isCustom &&
      !extraSupportedWidgetIds?.has(targetId) &&
      Array.isArray(meta.groups) &&
      !meta.groups.includes(group)
    ) {
      continue;
    }
    seenIds.add(targetId);
    cleaned.push({
      id: targetId,
      size: (item as { size?: unknown }).size === 'wide' ? 'wide' : 'compact'
    });
  }

  if (cleaned.length === 0) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
  return cleaned;
}

export function writeSavedLayoutForGroup(
  group: ProfileGroup,
  visible: readonly DashboardLayoutEntry[],
  hiddenByCapability: readonly DashboardLayoutEntry[]
): void {
  const key = getStorageKeyForGroup(group);
  const layout: DashboardLayoutEntry[] = visible.map((w) => ({
    id: w.id,
    size: w.size === 'wide' ? 'wide' : 'compact'
  }));
  if (hiddenByCapability.length > 0) {
    const present = new Set(layout.map((x) => x.id));
    for (const hidden of hiddenByCapability) {
      if (hidden?.id && !present.has(hidden.id)) {
        layout.push({ id: hidden.id, size: hidden.size === 'wide' ? 'wide' : 'compact' });
        present.add(hidden.id);
      }
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(layout));
    }
  } catch {
    // ignore
  }
}
