/**
 * Публичная точка входа вертикального среза «Приборная панель, осциллограф и логгер».
 */

export { AllSensorsModal } from './AllSensorsModal';
export {
  ALL_SENSORS_DEBOUNCE_MS,
  ALL_SENSORS_UPDATE_ONLY_VISIBLE_KEY,
  type AllSensorRowItem,
  type AllSensorsProtocolHint,
  allSensorsFilteredIds,
  allSensorsSearchQuery,
  allSensorsUpdateOnlyVisible,
  allSensorsVisibleIds,
  buildAllSensorsRows,
  closeAllSensorsModal,
  exportAllSensorsSnapshotAction,
  filterAllSensorRows,
  formatAllSensorsSnapshotText,
  getAllSensorsActivePollIds,
  openAllSensorsModal,
  reloadAllSensorsPrefsFromStorage,
  resetAllSensorsState,
  resolveAllSensorsPollIds,
  type SnapshotExportMeta,
  setAllSensorsFilteredIds,
  setAllSensorsUpdateOnlyVisible,
  setAllSensorsVisibleIds,
  type VisibilitySampleEntry,
  VisibleSensorTracker
} from './all-sensors-store';
export {
  CUSTOM_OSC_PALETTE,
  collectActiveObdSensorIds,
  type DashboardLayoutEntry,
  type DashboardWidgetMeta,
  DEFAULT_GROUP_LAYOUTS,
  type EcuFlagMeta,
  EXTENDED_MODE01_WIDGETS_CATALOG,
  EXTRA_SENSORS_CATALOG,
  FLAGS_CATALOG,
  FLAGS_STORAGE_KEY,
  type FlagLayoutEntry,
  PROFILE_GROUP_STORAGE_KEYS,
  REMOVED_CUSTOM_STORAGE_KEY,
  STANDARD_WIDGETS_CATALOG,
  type WidgetSize
} from './catalog';
export { DashboardTab, type DashboardTabProps } from './DashboardTab';
export { FlagsEditorModal } from './FlagsEditorModal';
export {
  closeFlagsModal,
  flagsLayout,
  getSupportedFlagsCatalog,
  moveFlag,
  openFlagsModal,
  reloadFlagsLayoutFromStorage,
  resetFlagsLayout,
  setFlagEnabled
} from './flags-store';
export { LoggerCardWidget, type LoggerCardWidgetProps } from './LoggerCardWidget';
export {
  AUTO_RECORD_STORAGE_KEY,
  autoRecordEnabled,
  canExportCsv,
  clearAllHistoryAction,
  closeHistoryModalAction,
  type DashboardLoggerHost,
  deleteHistoryTripAction,
  exportCurrentCsvAction,
  exportHistoryTripAction,
  exportLastAutoSavedTripAction,
  getLastAutoSavedTrip,
  hideTripBanner,
  historyCount,
  historyError,
  historyTrips,
  isRecording,
  loggerStatsText,
  NATIVE_BG_AUDIO_STORAGE_KEY,
  nativeBgAudioEnabled,
  openHistoryModalAction,
  refreshHistoryAction,
  refreshHistoryCountAction,
  reloadLoggerPrefsFromStorage,
  resetLoggerFeatureState,
  retrySaveUnsavedTripAction,
  setAutoRecordEnabled,
  setLastAutoSavedTrip,
  setNativeBgAudioEnabled,
  showTripSavedBanner,
  showTripUnsavedBanner,
  startLoggingAction,
  stopLoggingAction,
  syncLoggerUiFromLogger,
  type TripBannerState,
  toggleLoggingAction,
  tripBanner
} from './logger-store';
export { OscilloscopeCanvas, type OscilloscopeCanvasProps } from './OscilloscopeCanvas';
export { OscilloscopeModal, type OscilloscopeModalProps } from './OscilloscopeModal';
export {
  type OscHudValues,
  OscilloscopeEngine,
  type OscProtocolHint,
  oscEngine
} from './osc-engine';
export {
  attachPointerDnd,
  POINTER_DND_ENTER_EDIT_HOLD_MS,
  POINTER_DND_MOUSE_HOLD_MS,
  POINTER_DND_TOUCH_HOLD_MS,
  type PointerDndController,
  type PointerDndOptions
} from './pointer-dnd';
export {
  activeEmsPollPreset,
  activeProfileGroup,
  addWidget,
  applyProfileContext,
  closeWidgetGallery,
  customWidgetsCatalog,
  type DashboardProtocolHint,
  dashboardLayout,
  type EmsPollPresetOption,
  emsPollPresets,
  enterEditMode,
  exitEditMode,
  gallerySearchQuery,
  getActiveObdSensorIds,
  getActiveProtocolRef,
  getStorageKeyForGroup,
  getSupportedWidgetsCatalog,
  getWidgetMeta,
  isEditMode,
  isWidgetSupported,
  openWidgetGallery,
  protocolContextSeq,
  refreshDashboardUnits,
  reloadRemovedCustomIdsFromStorage,
  removeWidget,
  resetDashboardFeatureState,
  resetDashboardLayout,
  saveCurrentLayout,
  selectEmsPollPreset,
  swapWidgets,
  toggleEditMode,
  toggleWidgetSize,
  unitPrefs
} from './store';
export { TripHistoryModal, type TripHistoryModalProps } from './TripHistoryModal';
export { TripViewerModal, type TripViewerModalProps } from './TripViewerModal';
export {
  closeTripViewerAction,
  openTripViewerAction,
  resetTripViewerState
} from './trip-viewer-store';
export { WidgetGalleryModal } from './WidgetGalleryModal';
export { DashboardWidgetContent, type DashboardWidgetContentProps } from './widgets';
