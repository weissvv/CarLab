/**
 * Публичная точка входа вертикального среза «Подключение, шапка и Liquid Dock».
 */

export { AdapterPickerModal } from './AdapterPickerModal';
export { GlobalDialogs } from './GlobalDialogs';
export { LiquidDock } from './LiquidDock';
export { NavbarHeader } from './NavbarHeader';
export {
  BackgroundKeeper,
  type RegisterSwFn,
  WakeLockManager
} from './platform-keepers';
export {
  handleVersionBadgeClick,
  initPwaUpdater,
  pwaUpdateReady,
  resetPwaUpdaterState
} from './pwa-updater';
export {
  type ConnectionHost,
  connectButtonLabel,
  elmOptions,
  handleNativeScanResult,
  initElmConnectionOptions,
  pickerShowAllBle,
  pickNativeBleDevice,
  resetConnectionFeatureState,
  resetElmOptions,
  setDockDtcBadgeCount,
  updateElmOptions
} from './store';
