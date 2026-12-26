/**
 * Реактивный стор порядка и видимости флагов состояния ЭБУ (`carlab_flags_layout_v1`).
 */

import { signal } from '@preact/signals';
import { getProtocolExtraFlagKeys, type ProtocolHintSource } from '../../core/sensors';
import type { ProfileGroup } from '../../core/types';
import { closeModal, openModal } from '../../state/modals';
import {
  type EcuFlagMeta,
  FLAGS_CATALOG,
  FLAGS_STORAGE_KEY,
  type FlagLayoutEntry
} from './catalog';

function vibrateSafe(pattern: number): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

export function defaultFlagsLayout(): FlagLayoutEntry[] {
  const enabled: FlagLayoutEntry[] = [];
  const disabled: FlagLayoutEntry[] = [];
  for (const f of FLAGS_CATALOG) {
    if (f.defaultHidden) disabled.push({ id: f.id, enabled: false });
    else enabled.push({ id: f.id, enabled: true });
  }
  return [...enabled, ...disabled];
}

export function normalizeFlagsLayout(rawList: unknown): FlagLayoutEntry[] {
  const knownMap = new Map(FLAGS_CATALOG.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const enabled: FlagLayoutEntry[] = [];
  const disabled: FlagLayoutEntry[] = [];

  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || typeof item !== 'object' || typeof (item as { id?: unknown }).id !== 'string') {
        continue;
      }
      const id = (item as { id: string }).id;
      if (!knownMap.has(id) || seen.has(id)) continue;
      seen.add(id);
      const entry: FlagLayoutEntry = {
        id,
        enabled: (item as { enabled?: unknown }).enabled !== false
      };
      if (entry.enabled) enabled.push(entry);
      else disabled.push(entry);
    }
  }

  for (const f of FLAGS_CATALOG) {
    if (!seen.has(f.id)) {
      if (f.defaultHidden) disabled.push({ id: f.id, enabled: false });
      else enabled.push({ id: f.id, enabled: true });
    }
  }
  return [...enabled, ...disabled];
}

export function loadFlagsLayout(): FlagLayoutEntry[] {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(FLAGS_STORAGE_KEY);
      if (raw) return normalizeFlagsLayout(JSON.parse(raw));
    }
  } catch {
    // ignore
  }
  return defaultFlagsLayout();
}

function saveFlagsLayout(layout: FlagLayoutEntry[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FLAGS_STORAGE_KEY, JSON.stringify(layout));
    }
  } catch {
    // ignore
  }
}

export const flagsLayout = signal<FlagLayoutEntry[]>(loadFlagsLayout());

export function getSupportedFlagsCatalog(
  group: ProfileGroup,
  protocol?: ProtocolHintSource | null
): EcuFlagMeta[] {
  const extraFlagKeys = getProtocolExtraFlagKeys(protocol);
  return FLAGS_CATALOG.filter(
    (f) => !Array.isArray(f.groups) || f.groups.includes(group) || extraFlagKeys.has(f.flagKey)
  );
}

export function openFlagsModal(): void {
  openModal('flagsEditor');
}

export function closeFlagsModal(): void {
  closeModal('flagsEditor');
}

export function moveFlag(
  flagId: string,
  delta: -1 | 1,
  group?: ProfileGroup,
  protocol?: ProtocolHintSource | null
): void {
  const current = flagsLayout.value;
  const enabled = current.filter((x) => x.enabled);
  const disabled = current.filter((x) => !x.enabled);
  const idx = enabled.findIndex((x) => x.id === flagId);
  if (idx === -1) return;

  const allowedIds = group
    ? new Set(getSupportedFlagsCatalog(group, protocol).map((f) => f.id))
    : null;
  let targetIdx = idx + delta;
  while (
    allowedIds &&
    targetIdx >= 0 &&
    targetIdx < enabled.length &&
    !allowedIds.has(enabled[targetIdx].id)
  ) {
    targetIdx += delta;
  }
  if (targetIdx < 0 || targetIdx >= enabled.length) return;

  [enabled[idx], enabled[targetIdx]] = [enabled[targetIdx], enabled[idx]];
  const next = [...enabled, ...disabled];
  flagsLayout.value = next;
  saveFlagsLayout(next);
  vibrateSafe(10);
}

export function setFlagEnabled(flagId: string, enabledState: boolean): void {
  const current = flagsLayout.value;
  if (!current.some((x) => x.id === flagId)) return;
  const enabled = current.filter((x) => x.enabled && x.id !== flagId);
  const disabled = current.filter((x) => !x.enabled && x.id !== flagId);
  if (enabledState) enabled.push({ id: flagId, enabled: true });
  else disabled.push({ id: flagId, enabled: false });
  const next = [...enabled, ...disabled];
  flagsLayout.value = next;
  saveFlagsLayout(next);
  vibrateSafe(15);
}

export function resetFlagsLayout(): void {
  const next = defaultFlagsLayout();
  flagsLayout.value = next;
  saveFlagsLayout(next);
  vibrateSafe(25);
}

export function reloadFlagsLayoutFromStorage(): void {
  flagsLayout.value = loadFlagsLayout();
}
