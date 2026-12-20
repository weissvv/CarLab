/**
 * Публичная точка входа вертикального среза «Ошибки двигателя (DTC)».
 */

import { h, render } from 'preact';
import { DtcTab, type DtcTabProps } from './DtcTab';
import {
  clearDtcAction,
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
  readDtcAction,
  resetDtcErrorToIdle,
  resetDtcFeatureState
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

export type { DtcHost, DtcProtocolLike, DtcTabProps, DtcViewMode };
export {
  clearDtcAction,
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
  readDtcAction,
  resetDtcErrorToIdle,
  resetDtcFeatureState
};
