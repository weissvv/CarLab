/**
 * Публичная точка входа вертикального среза «Проверка датчиков (АЦП)».
 */

import { h, render } from 'preact';
import { AdcReferenceModal } from './AdcReferenceModal';
import { AdcTab, type AdcTabProps } from './AdcTab';
import {
  ADC_CHANNELS,
  type AdcChannelKey,
  type AdcChannelMeta,
  formatAdcChannelValue
} from './channels';
import {
  type AdcHost,
  adcPendingAwaitingFrame,
  adcStore,
  closeAdcReferenceModal,
  evaluateAndStoreAdcHealth,
  initEuro2Mode,
  isAdcReferenceModalOpen,
  openAdcReferenceModal,
  resetAdcFeatureState,
  resetAdcPending,
  resetAdcWindowState,
  supportsAdc,
  toggleEuro2Mode
} from './store';

export interface MountedAdcFeature {
  unmount(): void;
}

export function mountAdcTab(
  container: HTMLElement | null | undefined,
  host: AdcHost
): MountedAdcFeature {
  if (!container || typeof container.insertBefore !== 'function') {
    return { unmount() {} };
  }
  render(h(AdcTab, { host }), container);
  return {
    unmount() {
      render(null, container);
    }
  };
}

export type { AdcChannelKey, AdcChannelMeta, AdcHost, AdcTabProps };
export {
  ADC_CHANNELS,
  AdcReferenceModal,
  AdcTab,
  adcPendingAwaitingFrame,
  adcStore,
  closeAdcReferenceModal,
  evaluateAndStoreAdcHealth,
  formatAdcChannelValue,
  initEuro2Mode,
  isAdcReferenceModalOpen,
  openAdcReferenceModal,
  resetAdcFeatureState,
  resetAdcPending,
  resetAdcWindowState,
  supportsAdc,
  toggleEuro2Mode
};
