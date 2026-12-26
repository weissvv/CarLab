/**
 * Публичная точка входа вертикального среза «Проверка датчиков (АЦП)».
 */

import { AdcReferenceModal } from './AdcReferenceModal';
import { AdcTab, type AdcTabProps } from './AdcTab';
import {
  ADC_CHANNELS,
  type AdcChannelKey,
  type AdcChannelMeta,
  CNG_ADC_CHANNELS,
  EXTENDED_ADC_CHANNELS,
  type ExtendedAdcChannelMeta,
  type ExtendedAdcUnit,
  formatAdcChannelValue,
  formatExtendedAdcValue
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

export type {
  AdcChannelKey,
  AdcChannelMeta,
  AdcHost,
  AdcTabProps,
  ExtendedAdcChannelMeta,
  ExtendedAdcUnit
};
export {
  ADC_CHANNELS,
  AdcReferenceModal,
  AdcTab,
  adcPendingAwaitingFrame,
  adcStore,
  CNG_ADC_CHANNELS,
  closeAdcReferenceModal,
  EXTENDED_ADC_CHANNELS,
  evaluateAndStoreAdcHealth,
  formatAdcChannelValue,
  formatExtendedAdcValue,
  initEuro2Mode,
  isAdcReferenceModalOpen,
  openAdcReferenceModal,
  resetAdcFeatureState,
  resetAdcPending,
  resetAdcWindowState,
  supportsAdc,
  toggleEuro2Mode
};
