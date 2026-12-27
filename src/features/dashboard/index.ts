/**
 * Публичная точка входа вертикального среза «Приборная панель, осциллограф и логгер».
 */

export { AllSensorsPanel } from './AllSensorsModal';
export {
  allSensorsVisibleIds,
  buildAllSensorsRows,
  closeAllSensorsModal,
  filterAllSensorRows,
  formatAllSensorsSnapshotText,
  openAllSensorsModal,
  reloadAllSensorsPrefsFromStorage,
  resetAllSensorsState,
  resolveAllSensorsPollIds,
  setAllSensorsFilteredIds,
  setAllSensorsUpdateOnlyVisible,
  setAllSensorsVisibleIds,
  setWidgetGalleryTab,
  VisibleSensorTracker,
  type WidgetGalleryTab,
  widgetGalleryTab
} from './all-sensors-store';
export {
  collectActiveObdSensorIds,
  EXTENDED_MODE01_WIDGETS_CATALOG,
  FLAGS_CATALOG
} from './catalog';
export { DashboardTab } from './DashboardTab';
export { FlagsEditorModal } from './FlagsEditorModal';
export {
  flagsLayout,
  getSupportedFlagsCatalog,
  moveFlag,
  reloadFlagsLayoutFromStorage,
  resetFlagsLayout,
  setFlagEnabled
} from './flags-store';
export { LoggerCardWidget } from './LoggerCardWidget';
export {
  autoRecordEnabled,
  clearAllHistoryAction,
  type DashboardLoggerHost,
  getLastAutoSavedTrip,
  hideTripBanner,
  nativeBgAudioEnabled,
  refreshHistoryCountAction,
  reloadLoggerPrefsFromStorage,
  resetLoggerFeatureState,
  setNativeBgAudioEnabled,
  showTripSavedBanner,
  showTripUnsavedBanner,
  syncLoggerUiFromLogger,
  toggleLoggingAction
} from './logger-store';
export { OscilloscopeModal } from './OscilloscopeModal';
export { OscilloscopeEngine, type OscProtocolHint, oscEngine } from './osc-engine';
export { attachPointerDnd } from './pointer-dnd';
export {
  activeEmsPollPreset,
  activeProfileGroup,
  addWidget,
  applyProfileContext,
  customWidgetsCatalog,
  type DashboardProtocolHint,
  dashboardLayout,
  emsPollPresets,
  getActiveObdSensorIds,
  getStorageKeyForGroup,
  getSupportedWidgetsCatalog,
  getWidgetMeta,
  isEditMode,
  isWidgetSupported,
  refreshDashboardUnits,
  reloadRemovedCustomIdsFromStorage,
  removeWidget,
  resetDashboardFeatureState,
  resetDashboardLayout,
  selectEmsPollPreset,
  toggleEditMode,
  toggleWidgetSize
} from './store';
export { TripHistoryModal } from './TripHistoryModal';
export { TripViewerModal } from './TripViewerModal';
export { WidgetGalleryModal } from './WidgetGalleryModal';
