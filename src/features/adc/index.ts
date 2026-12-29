/**
 * Публичная точка входа вертикального среза «Проверка датчиков (АЦП)».
 */

export { AdcTab } from './AdcTab';
export {
  ADC_CHANNELS,
  CNG_ADC_CHANNELS,
  EXTENDED_ADC_CHANNELS,
  formatAdcChannelValue,
  formatExtendedAdcValue
} from './channels';
export {
  type AdcHost,
  closeAdcReferenceModal,
  evaluateAndStoreAdcHealth,
  isAdcReferenceModalOpen,
  openAdcReferenceModal,
  resetAdcFeatureState,
  resetAdcPending,
  resetAdcWindowState,
  supportsAdc
} from './store';
