/**
 * Публичная точка входа вертикального среза «Подключение, шапка и Liquid Dock».
 */

export { AdapterPickerModal } from './AdapterPickerModal';
export { GlobalDialogs } from './GlobalDialogs';
export { LiquidDock, type LiquidDockProps } from './LiquidDock';
export { NavbarHeader, type NavbarHeaderProps } from './NavbarHeader';
export {
  BackgroundKeeper,
  type RegisterSwFn,
  WakeLockManager
} from './platform-keepers';
export {
  handleVersionBadgeClick,
  initPwaUpdater,
  markSwUpdateReady,
  pwaUpdateReady,
  resetPwaUpdaterState,
  showCadenceInfo
} from './pwa-updater';
export {
  type BondedSppDevice,
  bondedSppDevices,
  type ConnectionHost,
  closeNativeBlePicker,
  connectActionDisabled,
  connectButtonLabel,
  dockDtcBadgeCount,
  dockHidden,
  elmOptions,
  elmOptionsExpanded,
  handleNativeScanResult,
  initElmConnectionOptions,
  isAdapterPickerOpen,
  isDashboardTabActive,
  pickerErrorText,
  pickerScanning,
  pickerShowAllBle,
  pickerStatusText,
  pickerTransport,
  pickNativeBleDevice,
  resetConnectionFeatureState,
  resetElmOptions,
  restartNativeScan,
  type ScannedBleDevice,
  scannedBleDevices,
  setDockDtcBadgeCount,
  submitWifiConnect,
  switchNativePickerTransport,
  updateElmOptions,
  wifiHost,
  wifiPort
} from './store';
