/**
 * Публичная точка входа вертикального среза «Ошибки двигателя (DTC)».
 */

export { BodyModulesPanel } from './BodyModulesPanel';
export { DtcTab } from './DtcTab';
export { PrioraBcmVisualPanel } from './PrioraBcmVisualPanel';
export {
  bcmConfigBackup,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigLastVerified,
  bcmConfigOriginalRaw,
  bodyActiveModuleId,
  bodyLiveData,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyScanResults,
  bodySelectedBus,
  bodySelectedGroup,
  clearDtcAction,
  closeBodyModuleDetailsAction,
  connectSingleBodyModuleAction,
  type DtcHost,
  type DtcProtocolLike,
  dtcCleanSubtitle,
  dtcCleanTitle,
  dtcClearMuted,
  dtcCodes,
  dtcIdleMessage,
  dtcPanelSubtitle,
  dtcViewMode,
  readBcmConfigAction,
  readBodyModuleParamsAction,
  readDtcAction,
  resetDtcErrorToIdle,
  resetDtcFeatureState,
  restoreBcmConfigBackupAction,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyBusAction,
  selectBodyGroupAction,
  setBcmConfigDraftValueAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction,
  writeBcmConfigAction
} from './store';
