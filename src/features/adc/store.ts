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
import type { TelemetryData } from '../../core/types';
import { closeModal, openModal, openModals } from '../../state/modals';
import { capabilities } from '../../state/session';
import { adcHealth, resetAdcFrame, setAdcHealth, updateAdc } from '../../state/telemetry';

export interface AdcHost {
  getLatestFrame2101(): {
    latestData: AdcFrame2101Snapshot | null;
    lastFrame2101At: number | null;
    latestAdc?: AdcRawInput | null;
  };
  getAdcProfile?(): AdcProfileKind;
  isCanAdcBus?(): boolean;
  openEcuPassportModal(): void;
  openVehicleProfileModal(): void;
}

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

export function resetAdcWindowState(): void {
  adcWindowState = {
    o2AdcWindow: [],
    o2OutSince: 0,
    o2_2OutSince: 0
  };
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
