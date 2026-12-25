/**
 * Публичная точка входа вертикального среза «Профили авто, единицы измерения и параметры ДВС».
 */

export {
  closeVehicleProfileModal,
  deleteCustomProfileAction,
  ENGINE_PARAMS_STORAGE_KEY,
  engineParamsSignal,
  exportSettingsBackupAction,
  getProfileCategory,
  importSettingsBackupAction,
  importVehicleProfileAction,
  loadEngineParams,
  openVehicleProfileModal,
  type ProfilesHost,
  profileImportName,
  profileImportText,
  profilesVersion,
  resetProfilesFeatureState,
  selectedProfileCategory,
  selectVehicleProfileAction,
  setEngineParamsAction,
  setSelectedProfileCategory,
  setUnitPreferencesAction,
  unitPreferences
} from './store';
export { VehicleProfileModal, type VehicleProfileModalProps } from './VehicleProfileModal';
