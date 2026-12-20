/**
 * Публичная точка входа вертикального среза «Ошибки двигателя (DTC)».
 */

import { h, render } from 'preact';
import { BodyModulesPanel, type BodyModulesPanelProps } from './BodyModulesPanel';
import { DtcTab, type DtcTabProps } from './DtcTab';
import {
  bodyActiveModuleId,
  bodyLiveBusy,
  bodyLiveData,
  bodyLiveError,
  bodyRunningActuatorId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodySelectedGroup,
  bodySelectedModuleId,
  clearBodyModuleDtcAction,
  clearDtcAction,
  closeBodyModuleDetailsAction,
  connectSingleBodyModuleAction,
  type DtcHost,
  type DtcProtocolLike,
  type DtcViewMode,
  dtcCleanSubtitle,
  dtcCleanTitle,
  dtcClearMuted,
  dtcCodes,
  dtcErrorMessage,
  dtcIdleMessage,
  dtcPanelSubtitle,
  dtcStore,
  dtcViewMode,
  openBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  readDtcAction,
  resetDtcErrorToIdle,
  resetDtcFeatureState,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyGroupAction,
  selectBodyModuleAction
} from './store';

export interface MountedDtcFeature {
  unmount(): void;
}

export function mountDtcTab(
  container: HTMLElement | null | undefined,
  host: DtcHost
): MountedDtcFeature {
  if (!container || typeof container.insertBefore !== 'function') {
    return { unmount() {} };
  }
  render(h(DtcTab, { host }), container);
  return {
    unmount() {
      render(null, container);
    }
  };
}

export type { BodyModulesPanelProps, DtcHost, DtcProtocolLike, DtcTabProps, DtcViewMode };
export {
  BodyModulesPanel,
  bodyActiveModuleId,
  bodyLiveBusy,
  bodyLiveData,
  bodyLiveError,
  bodyRunningActuatorId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodySelectedGroup,
  bodySelectedModuleId,
  clearBodyModuleDtcAction,
  clearDtcAction,
  closeBodyModuleDetailsAction,
  connectSingleBodyModuleAction,
  DtcTab,
  dtcCleanSubtitle,
  dtcCleanTitle,
  dtcClearMuted,
  dtcCodes,
  dtcErrorMessage,
  dtcIdleMessage,
  dtcPanelSubtitle,
  dtcStore,
  dtcViewMode,
  openBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  readDtcAction,
  resetDtcErrorToIdle,
  resetDtcFeatureState,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyGroupAction,
  selectBodyModuleAction
};
