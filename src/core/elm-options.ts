/**
 * Конфигурация опций связи с адаптером ELM327 (K-Line / CAN).
 * Платформо-независимый модуль (0 зависимостей от DOM, UI, Capacitor).
 *
 * При дефолтных значениях сохраняется штатный турбо-режим CarLab без замедлений.
 */

import type { KeyValueStorage } from './types';

export type ElmAtstMode = 'auto' | '32' | '64' | '96' | 'C8';

export interface ElmConnectionOptions {
  /** Таймаут ожидания ответа ELM327 (`AT ST`): auto (турбо CarLab) | 32 (200мс) | 64 (400мс) | 96 (600мс) | C8 (800мс) */
  atstMode: ElmAtstMode;
  /** Адаптивный тайминг (`AT AT`). При false принудительно `AT AT 0` с выбранным `AT ST`. */
  adaptiveTiming: boolean;
  /** Пробелы в ответах ELM327: false -> `AT S0`, true -> `AT S1` для капризных клонов. */
  spacesInResponse: boolean;
  /** Принудительная пауза между командами (0..500 мс, по умолчанию 0). */
  interCommandDelayMs: number;
  /** Крайний режим K-Line: при true вместо `AT FI` пробует `AT BI` + `81`. */
  bypassKlineInit: boolean;
  /** Программный (ручной) ISO-TP Flow Control (`AT CAF 0` + `AT CFC 0` + `30 00 00`) для клонов, теряющих длинные CAN-ответы. */
  manualCanFlowControl: boolean;
  /** Самообучаемый пакетный опрос UDS Mode 22 (склейка DID в один CAN-запрос). */
  mode22MultiPid: boolean;
  /** Аппаратная сегментация длинных CAN-кадров на адаптерах STN / vLinker (`STCSEGT1` / `STCSEGR1`) с откатом на ISO-TP при `?`. */
  stnSegmentation: boolean;
  /** Оптимизация CAN-фильтра: замена повторяющихся `AT CRA <ID>` / `AT AR` на диагностическую маску `AT CM`/`AT CF` (`7F8`/`7E8`, `700`/`700`, `1FFFFF00`/`18DAF100`). */
  optimizeAtcraWithAtcm: boolean;
}

export interface ElmTimingResolution {
  atCmd: string;
  stCmd: string;
  customTiming: boolean;
}

export const ELM_OPTIONS_STORAGE_KEY = 'carlab_elm_options_v1';

export const ELM_ATST_VALUES: readonly ElmAtstMode[] = Object.freeze([
  'auto',
  '32',
  '64',
  '96',
  'C8'
]);

export const DEFAULT_ELM_OPTIONS: Readonly<ElmConnectionOptions> = Object.freeze({
  atstMode: 'auto',
  adaptiveTiming: true,
  spacesInResponse: false,
  interCommandDelayMs: 0,
  bypassKlineInit: false,
  manualCanFlowControl: false,
  mode22MultiPid: true,
  stnSegmentation: true,
  optimizeAtcraWithAtcm: false
});

const VALID_ATST_MODES = new Set<string>(ELM_ATST_VALUES);

let activeElmOptions: ElmConnectionOptions = { ...DEFAULT_ELM_OPTIONS };
const listeners = new Set<(opts: ElmConnectionOptions) => void>();

export function normalizeElmOptions(
  input?: Partial<ElmConnectionOptions> | Record<string, unknown> | null
): ElmConnectionOptions {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_ELM_OPTIONS };
  }
  const rawAtst = typeof input.atstMode === 'string' ? input.atstMode.trim() : 'auto';
  const normalizedAtst = rawAtst.toLowerCase() === 'auto' ? 'auto' : rawAtst.toUpperCase();
  const atstMode: ElmAtstMode = VALID_ATST_MODES.has(normalizedAtst)
    ? (normalizedAtst as ElmAtstMode)
    : 'auto';

  const adaptiveTiming =
    typeof input.adaptiveTiming === 'boolean'
      ? input.adaptiveTiming
      : DEFAULT_ELM_OPTIONS.adaptiveTiming;

  const spacesInResponse =
    typeof input.spacesInResponse === 'boolean'
      ? input.spacesInResponse
      : DEFAULT_ELM_OPTIONS.spacesInResponse;

  const rawDelay = Number(input.interCommandDelayMs);
  const interCommandDelayMs = Number.isFinite(rawDelay)
    ? Math.max(0, Math.min(500, Math.round(rawDelay)))
    : DEFAULT_ELM_OPTIONS.interCommandDelayMs;

  const bypassKlineInit =
    typeof input.bypassKlineInit === 'boolean'
      ? input.bypassKlineInit
      : DEFAULT_ELM_OPTIONS.bypassKlineInit;

  const manualCanFlowControl =
    typeof input.manualCanFlowControl === 'boolean'
      ? input.manualCanFlowControl
      : DEFAULT_ELM_OPTIONS.manualCanFlowControl;

  const mode22MultiPid =
    typeof input.mode22MultiPid === 'boolean'
      ? input.mode22MultiPid
      : DEFAULT_ELM_OPTIONS.mode22MultiPid;

  const stnSegmentation =
    typeof input.stnSegmentation === 'boolean'
      ? input.stnSegmentation
      : DEFAULT_ELM_OPTIONS.stnSegmentation;

  const optimizeAtcraWithAtcm =
    typeof input.optimizeAtcraWithAtcm === 'boolean'
      ? input.optimizeAtcraWithAtcm
      : DEFAULT_ELM_OPTIONS.optimizeAtcraWithAtcm;

  return {
    atstMode,
    adaptiveTiming,
    spacesInResponse,
    interCommandDelayMs,
    bypassKlineInit,
    manualCanFlowControl,
    mode22MultiPid,
    stnSegmentation,
    optimizeAtcraWithAtcm
  };
}

export function isDefaultElmOptions(opts?: Partial<ElmConnectionOptions> | null): boolean {
  const n = normalizeElmOptions(opts);
  return (
    n.atstMode === DEFAULT_ELM_OPTIONS.atstMode &&
    n.adaptiveTiming === DEFAULT_ELM_OPTIONS.adaptiveTiming &&
    n.spacesInResponse === DEFAULT_ELM_OPTIONS.spacesInResponse &&
    n.interCommandDelayMs === DEFAULT_ELM_OPTIONS.interCommandDelayMs &&
    n.bypassKlineInit === DEFAULT_ELM_OPTIONS.bypassKlineInit &&
    n.manualCanFlowControl === DEFAULT_ELM_OPTIONS.manualCanFlowControl &&
    n.mode22MultiPid === DEFAULT_ELM_OPTIONS.mode22MultiPid &&
    n.stnSegmentation === DEFAULT_ELM_OPTIONS.stnSegmentation &&
    n.optimizeAtcraWithAtcm === DEFAULT_ELM_OPTIONS.optimizeAtcraWithAtcm
  );
}

function resolveStorage(storage?: KeyValueStorage | null): KeyValueStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadElmOptions(storage?: KeyValueStorage | null): ElmConnectionOptions {
  const st = resolveStorage(storage);
  if (!st) return { ...DEFAULT_ELM_OPTIONS };
  try {
    const raw = st.getItem(ELM_OPTIONS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ELM_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<ElmConnectionOptions>;
    return normalizeElmOptions(parsed);
  } catch {
    return { ...DEFAULT_ELM_OPTIONS };
  }
}

export function saveElmOptions(
  opts: Partial<ElmConnectionOptions>,
  storage?: KeyValueStorage | null
): ElmConnectionOptions {
  const normalized = normalizeElmOptions(opts);
  const st = resolveStorage(storage);
  if (st) {
    try {
      st.setItem(ELM_OPTIONS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore storage quota/security errors
    }
  }
  return normalized;
}

export function getActiveElmOptions(): ElmConnectionOptions {
  return { ...activeElmOptions };
}

export function setActiveElmOptions(
  patchOrFull: Partial<ElmConnectionOptions>
): ElmConnectionOptions {
  const next = normalizeElmOptions({
    ...activeElmOptions,
    ...patchOrFull
  });
  activeElmOptions = next;
  for (const listener of listeners) {
    try {
      listener({ ...next });
    } catch {
      // ignore subscriber error
    }
  }
  return { ...next };
}

export function resetActiveElmOptions(): ElmConnectionOptions {
  activeElmOptions = { ...DEFAULT_ELM_OPTIONS };
  for (const listener of listeners) {
    try {
      listener({ ...activeElmOptions });
    } catch {
      // ignore subscriber error
    }
  }
  return { ...activeElmOptions };
}

export function subscribeElmOptions(listener: (opts: ElmConnectionOptions) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSpacesAtCommand(opts?: Partial<ElmConnectionOptions> | null): 'AT S0' | 'AT S1' {
  const n = opts ? normalizeElmOptions(opts) : activeElmOptions;
  return n.spacesInResponse ? 'AT S1' : 'AT S0';
}

/**
 * Вычисляет пару команд `AT AT` и `AT ST` для рабочего опроса.
 * При дефолтных настройках (`atstMode: 'auto'`, `adaptiveTiming: true`) возвращает `defaults` без изменений.
 */
export function resolveElmPollingTiming(
  opts: Partial<ElmConnectionOptions> | null | undefined,
  defaults: { atCmd: string; stCmd: string; fixedAutoStCmd?: string }
): ElmTimingResolution {
  const n = opts ? normalizeElmOptions(opts) : activeElmOptions;
  if (n.atstMode === 'auto' && n.adaptiveTiming) {
    return {
      atCmd: defaults.atCmd,
      stCmd: defaults.stCmd,
      customTiming: false
    };
  }
  const stCmd =
    n.atstMode !== 'auto' ? `AT ST ${n.atstMode}` : defaults.fixedAutoStCmd || defaults.stCmd;
  const atCmd = n.adaptiveTiming ? 'AT AT 1' : 'AT AT 0';
  return {
    atCmd,
    stCmd,
    customTiming: true
  };
}
