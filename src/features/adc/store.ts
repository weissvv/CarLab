/**
 * Реактивный стор и бизнес-логика вкладки «Проверка датчиков (АЦП)» поверх src/core/adc-evaluator.ts.
 */

import { batch, computed, signal } from '@preact/signals';
import {
  type AdcEvaluationOptions,
  type AdcEvaluationResult,
  type AdcFrame2101Snapshot,
  type AdcProfileKind,
  type AdcRawInput,
  type AdcWindowState,
  evaluateAdcHealth
} from '../../core/adc-evaluator';
import type { KeyValueStorage, TelemetryData } from '../../core/types';
import { closeModal, openModal, openModals } from '../../state/modals';
import { capabilities } from '../../state/session';
import {
  adcData,
  adcHealth,
  hasAdcFrame,
  isEuro2Mode,
  resetAdcFrame,
  setAdcHealth,
  setEuro2Mode,
  updateAdc
} from '../../state/telemetry';

export interface AdcHost {
  getLatestFrame2101(): {
    latestData: AdcFrame2101Snapshot | null;
    lastFrame2101At: number | null;
    latestAdc?: AdcRawInput | null;
  };
  getAdcProfile?(): AdcProfileKind;
  isCanAdcBus?(): boolean;
  getStorage?(): KeyValueStorage | null;
  openEcuPassportModal(): void;
  openVehicleProfileModal(): void;
  onEuro2ModeChanged?(enabled: boolean): void;
}

const EURO2_STORAGE_KEY = 'm73_euro2_mode';

let adcWindowState: AdcWindowState = {
  o2AdcWindow: [],
  o2OutSince: 0,
  o2_2OutSince: 0
};

export const adcPendingAwaitingFrame = signal<boolean>(false);

/** Опора на protocol.capabilities.adc вместо isObd2Mode() */
export const supportsAdc = computed<boolean>(() => Boolean(capabilities.value.adc));

export const isAdcReferenceModalOpen = computed<boolean>(() =>
  openModals.value.includes('adcReference')
);

function resolveStorage(storage?: KeyValueStorage | null): KeyValueStorage | null {
  if (storage) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function resetAdcWindowState(): void {
  adcWindowState = {
    o2AdcWindow: [],
    o2OutSince: 0,
    o2_2OutSince: 0
  };
}

export function initEuro2Mode(storage?: KeyValueStorage | null): boolean {
  let enabled = false;
  try {
    const kv = resolveStorage(storage);
    enabled = kv ? kv.getItem(EURO2_STORAGE_KEY) === 'true' : false;
  } catch {
    enabled = false;
  }
  setEuro2Mode(enabled);
  return enabled;
}

export function evaluateAndStoreAdcHealth(
  input: Partial<TelemetryData> | { adc?: AdcRawInput | null } | null | undefined,
  context?: {
    latestData?: AdcFrame2101Snapshot | null;
    lastFrame2101At?: number | null;
    adcProfile?: AdcProfileKind;
    skipSignalUpdate?: boolean;
  } | null,
  options?: AdcEvaluationOptions | null
): AdcEvaluationResult | null {
  const rawAdc = input && 'adc' in input ? input.adc : null;
  if (!rawAdc) return null;

  const result = evaluateAdcHealth({
    adc: rawAdc,
    latestData: context?.latestData ?? null,
    lastFrame2101At: context?.lastFrame2101At ?? null,
    isEuro2Mode: isEuro2Mode.value,
    adcProfile: context?.adcProfile,
    state: adcWindowState,
    options: options ?? null
  });
  if (!result) return null;

  adcWindowState = result.nextState;

  batch(() => {
    if (context?.skipSignalUpdate) {
      setAdcHealth(result);
    } else {
      updateAdc(input as Partial<TelemetryData>, result);
    }
    adcPendingAwaitingFrame.value = false;
  });

  return result;
}

export function toggleEuro2Mode(enabled: boolean, host?: AdcHost | null): void {
  const next = Boolean(enabled);
  setEuro2Mode(next);
  try {
    const kv = resolveStorage(host?.getStorage?.());
    kv?.setItem(EURO2_STORAGE_KEY, String(next));
  } catch {
    // ignore storage failures
  }

  host?.onEuro2ModeChanged?.(next);

  if (hasAdcFrame.value) {
    const frameCtx = host?.getLatestFrame2101?.();
    const rawAdc = frameCtx?.latestAdc ?? adcData.value;
    evaluateAndStoreAdcHealth(
      { adc: rawAdc },
      {
        latestData: frameCtx?.latestData ?? null,
        lastFrame2101At: frameCtx?.lastFrame2101At ?? null,
        adcProfile: host?.getAdcProfile?.(),
        skipSignalUpdate: true
      },
      { skipWindowPush: true }
    );
  }
}

export function resetAdcPending(): void {
  resetAdcWindowState();
  batch(() => {
    resetAdcFrame();
    adcPendingAwaitingFrame.value = true;
  });
}

export function openAdcReferenceModal(): void {
  openModal('adcReference');
}

export function closeAdcReferenceModal(): void {
  closeModal('adcReference');
}

export function resetAdcFeatureState(): void {
  resetAdcWindowState();
  batch(() => {
    adcPendingAwaitingFrame.value = false;
    adcHealth.value = null;
  });
}

export const adcStore = {
  adcPendingAwaitingFrame,
  supportsAdc,
  isAdcReferenceModalOpen,
  resetAdcWindowState,
  initEuro2Mode,
  evaluateAndStoreAdcHealth,
  toggleEuro2Mode,
  resetAdcPending,
  openAdcReferenceModal,
  closeAdcReferenceModal,
  resetAdcFeatureState
};
