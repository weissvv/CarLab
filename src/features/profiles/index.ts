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
  getProfileUiTab,
  importSettingsBackupAction,
  importVehicleProfileAction,
  loadEngineParams,
  loadingCatalogProfileId,
  openVehicleProfileModal,
  type ProfilesHost,
  profileImportName,
  profileImportText,
  profileSearchQuery,
  profilesVersion,
  resetProfilesFeatureState,
  selectedForeignBrand,
  selectedProfileCategory,
  selectedProfileTab,
  selectVehicleProfileAction,
  setEngineParamsAction,
  setProfileSearchQuery,
  setSelectedForeignBrand,
  setSelectedProfileCategory,
  setSelectedProfileTab,
  setUnitPreferencesAction,
  unitPreferences
} from './store';
export { VehicleProfileModal, type VehicleProfileModalProps } from './VehicleProfileModal';
