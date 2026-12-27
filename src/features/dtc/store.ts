/**
 * Реактивный стор и фасад вкладки «Ошибки двигателя (DTC)».
 * Двигательный DTC живёт здесь; подсистемы кузовных блоков, трансмиссий и ЦБКЭ
 * разнесены в `body-store.ts`, `transmission-store.ts` и `bcm-config-store.ts`.
 */

import { batch, computed, signal } from '@preact/signals';
import { ensureDtcCatalogLoaded } from '../../core/dtc-catalog';
import { isBcmConfigSupported } from '../../core/protocols/vaz-bcm-config';
import { VazBodyScanner } from '../../core/protocols/vaz-body-modules';
import type { DtcCode } from '../../core/types';
import { activeProfile, capabilities, isConnected } from '../../state/session';
import { dtcCount } from '../../state/telemetry';
import { getBcmConfigBackup } from './bcm-config-backup';
import {
  bcmConfigBackup,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigError,
  bcmConfigLastVerified,
  bcmConfigModuleId,
  bcmConfigOriginalRaw,
  bcmConfigReadAt,
  bcmConfigStatus,
  bcmConfigWriting,
  readBcmConfigAction,
  resetBcmConfigDraftAction,
  resetBcmConfigState,
  restoreBcmConfigBackupAction,
  setBcmConfigDraftValueAction,
  writeBcmConfigAction
} from './bcm-config-store';
import {
  BODY_LIVE_POLL_INTERVAL_MS,
  bodyActiveModuleId,
  bodyBusManuallyChosen,
  bodyLiveData,
  bodyLiveError,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyParamGroupId,
  bodyRunningActuatorId,
  bodyScanResults,
  bodyScanStatus,
  bodySelectedBus,
  bodySelectedGroup,
  bodySelectedModuleId,
  clearBodyModuleDtcAction,
  connectSingleBodyModuleAction,
  detectActiveEngineBus,
  filterBodyModules,
  readBodyModuleParamsAction,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyBusAction,
  selectBodyGroupAction,
  selectBodyModuleAction,
  selectBodyParamGroupAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction,
  syncBodyBusWithActiveEngine,
  toggleBodyModuleLivePollAction
} from './body-store';
import {
  bcmConfigBusy,
  bodyLiveBusy,
  bodyScanBusy,
  type DtcHost,
  type DtcProtocolLike,
  type DtcViewMode,
  transServiceBusy
} from './shared';
import {
  abortTransmissionServiceAction,
  amtCheckResult,
  checkAmtKissPointPreconditionsAction,
  jatcoOilBefore,
  readJatcoOilAgingCounterAction,
  resetTransmissionServiceState,
  runAmtKissPointAdaptationAction,
  runJatcoOilAgingResetAction,
  transServiceSnapshot
} from './transmission-store';

export type { DtcHost, DtcProtocolLike, DtcViewMode };

export {
  abortTransmissionServiceAction,
  amtCheckResult,
  BODY_LIVE_POLL_INTERVAL_MS,
  bcmConfigBackup,
  bcmConfigBusy,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigError,
  bcmConfigLastVerified,
  bcmConfigModuleId,
  bcmConfigOriginalRaw,
  bcmConfigReadAt,
  bcmConfigStatus,
  bcmConfigWriting,
  bodyActiveModuleId,
  bodyBusManuallyChosen,
  bodyLiveBusy,
  bodyLiveData,
  bodyLiveError,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyParamGroupId,
  bodyRunningActuatorId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodySelectedBus,
  bodySelectedGroup,
  bodySelectedModuleId,
  checkAmtKissPointPreconditionsAction,
  clearBodyModuleDtcAction,
  connectSingleBodyModuleAction,
  detectActiveEngineBus,
  filterBodyModules,
  jatcoOilBefore,
  readBcmConfigAction,
  readBodyModuleParamsAction,
  readJatcoOilAgingCounterAction,
  resetBcmConfigDraftAction,
  resetBcmConfigState,
  resetTransmissionServiceState,
  restoreBcmConfigBackupAction,
  runAmtKissPointAdaptationAction,
  runBodyModuleActuatorAction,
  runJatcoOilAgingResetAction,
  scanBodyModulesAction,
  selectBodyBusAction,
  selectBodyGroupAction,
  selectBodyModuleAction,
  selectBodyParamGroupAction,
  setBcmConfigDraftValueAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction,
  syncBodyBusWithActiveEngine,
  toggleBodyModuleLivePollAction,
  transServiceBusy,
  transServiceSnapshot,
  writeBcmConfigAction
};

export const dtcViewMode = signal<DtcViewMode>('idle');
export const dtcCodes = signal<DtcCode[]>([]);
export const dtcCleanTitle = signal<string>('Ошибок в ЭБУ не обнаружено');
export const dtcCleanSubtitle = signal<string>('Память неисправностей чиста, все цепи исправны');
export const dtcErrorMessage = signal<string>('');

export const dtcPanelSubtitle = computed<string>(() => {
  if (capabilities.value.obd2) {
    return `Ошибки двигателя и блоков — ${activeProfile.value.name}`;
  }
  return 'Ошибки двигателя (ВАЗ / LADA М73)';
});

export const dtcClearMuted = computed<boolean>(
  () => !isConnected.value || dtcViewMode.value !== 'list' || dtcCodes.value.length === 0
);

export const dtcIdleMessage = computed<string>(() =>
  isConnected.value
    ? 'Нажмите «Считать ошибки» для опроса памяти ЭБУ'
    : 'Подключитесь к адаптеру для чтения ошибок'
);

export function resetDtcErrorToIdle(): void {
  if (dtcViewMode.value === 'error') {
    batch(() => {
      dtcViewMode.value = 'idle';
      dtcErrorMessage.value = '';
    });
  }
}

export async function readDtcAction(host: DtcHost): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Шина K-Line занята завершением предыдущей команды, подождите');
    return;
  }

  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  host.logSys('sys', 'ACTION readDtc()');
  dtcViewMode.value = 'loading';

  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const activeProto = host.getActiveProtocol();
    if (!activeProto) {
      throw new Error('Активный протокол ЭБУ не инициализирован');
    }
    await ensureDtcCatalogLoaded();
    const errors = await activeProto.readDtcCodes();
    host.updateDockDtcBadge(errors.length);
    dtcCount.value = errors.length;

    if (errors.length === 0) {
      const caps = activeProto.capabilities || capabilities.value;
      const isPureObd =
        typeof activeProto.isPureObd2 === 'function'
          ? activeProto.isPureObd2()
          : Boolean(caps.obd2);
      const hrsVal = activeProto.latestData?.timeSinceResetHours;
      const hrs =
        !isPureObd && hrsVal !== undefined
          ? `Время наработки после сброса: ${Number(hrsVal).toFixed(1)} ч`
          : 'Память неисправностей чиста, все цепи исправны';
      batch(() => {
        dtcCodes.value = [];
        dtcCleanTitle.value = 'Ошибок в ЭБУ не обнаружено';
        dtcCleanSubtitle.value = hrs;
        dtcErrorMessage.value = '';
        dtcViewMode.value = 'clean';
      });
    } else {
      batch(() => {
        dtcCodes.value = errors.slice();
        dtcErrorMessage.value = '';
        dtcViewMode.value = 'list';
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    batch(() => {
      dtcErrorMessage.value = `Ошибка чтения: ${message}`;
      dtcViewMode.value = 'error';
    });
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function clearDtcAction(host: DtcHost): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Шина K-Line занята завершением предыдущей команды, подождите');
    return;
  }

  const confirmed = await host.showConfirm(
    'Вы действительно хотите сбросить ошибки в контроллере?',
    {
      title: 'Сброс ошибок ЭБУ',
      confirmText: 'Сбросить',
      danger: true
    }
  );
  if (!confirmed) return;
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;

  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  host.logSys('sys', 'ACTION clearDtc()');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let clearedOk = false;
  let pendingAlert: string | null = null;
  try {
    const activeProto = host.getActiveProtocol();
    if (!activeProto) {
      throw new Error('Активный протокол ЭБУ не инициализирован');
    }
    const ok = await activeProto.clearDtcCodes();
    if (ok) {
      clearedOk = true;
      host.updateDockDtcBadge(0);
      batch(() => {
        dtcCount.value = 0;
        dtcCodes.value = [];
      });
    } else {
      pendingAlert = 'Контроллер отклонил команду сброса';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pendingAlert = `Ошибка сброса: ${message}`;
  } finally {
    await host.finishBusy(prevPolling && !clearedOk);
  }

  if (pendingAlert) {
    host.showAlert(pendingAlert, { title: 'Сброс ошибок ЭБУ' });
  } else if (clearedOk && host.isEcuChannelReady()) {
    await readDtcAction(host);
    if (dtcViewMode.value === 'clean') {
      dtcCleanTitle.value = 'Ошибки ЭБУ успешно сброшены';
      elm.log('info', 'Ошибки ЭБУ успешно сброшены');
    } else {
      elm.log(
        'warn',
        'Команда сброса принята ЭБУ, но после повторного чтения остались активные ошибки'
      );
    }
  }
}

export function openBodyModuleDetailsAction(host: DtcHost, moduleId: string): void {
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return;
  const switching = bodyActiveModuleId.value !== moduleId;
  if (switching) {
    stopBodyModuleLivePollAction();
    resetTransmissionServiceState();
    resetBcmConfigState();
  }
  const defaultGroup = mod.defaultParamGroupId ?? mod.paramGroups?.[0]?.id ?? null;
  batch(() => {
    bodyActiveModuleId.value = moduleId;
    if (switching || !bodyParamGroupId.value) {
      bodyParamGroupId.value = defaultGroup;
    }
    bodyLiveError.value = '';
    if (bodyLiveData.value?.moduleId !== moduleId) {
      bodyLiveData.value = null;
    }
    if (isBcmConfigSupported(moduleId)) {
      bcmConfigBackup.value = getBcmConfigBackup(moduleId);
    }
  });
  if (host.getElm()?.isConnected && host.isEcuChannelReady() && mod.paramCmds.length > 0) {
    void readBodyModuleParamsAction(host, moduleId);
  }
}

export function closeBodyModuleDetailsAction(): void {
  stopBodyModuleLivePollAction();
  resetTransmissionServiceState();
  resetBcmConfigState();
  batch(() => {
    bodyActiveModuleId.value = null;
    bodyParamGroupId.value = null;
    bodyLiveError.value = '';
  });
}

export function resetDtcFeatureState(): void {
  stopBodyModuleLivePollAction();
  resetTransmissionServiceState();
  resetBcmConfigState();
  batch(() => {
    dtcViewMode.value = 'idle';
    dtcCodes.value = [];
    dtcCleanTitle.value = 'Ошибок в ЭБУ не обнаружено';
    dtcCleanSubtitle.value = 'Память неисправностей чиста, все цепи исправны';
    dtcErrorMessage.value = '';
    bodySelectedBus.value = 'ALL';
    bodyBusManuallyChosen.value = false;
    bodyScanBusy.value = false;
    bodyScanResults.value = [];
    bodyScanStatus.value = '';
    bodyActiveModuleId.value = null;
    bodyParamGroupId.value = null;
    bodyLiveData.value = null;
    bodyLiveBusy.value = false;
    bodyLiveError.value = '';
    bodyLivePollingActive.value = false;
    bodyLivePollingPaused.value = false;
    bodyRunningActuatorId.value = null;
  });
}

export const dtcStore = {
  dtcViewMode,
  dtcCodes,
  dtcCleanTitle,
  dtcCleanSubtitle,
  dtcErrorMessage,
  dtcPanelSubtitle,
  dtcClearMuted,
  dtcIdleMessage,
  bodySelectedGroup,
  bodySelectedBus,
  bodyBusManuallyChosen,
  bodySelectedModuleId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodyActiveModuleId,
  bodyParamGroupId,
  bodyLiveData,
  bodyLiveBusy,
  bodyLiveError,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyRunningActuatorId,
  transServiceBusy,
  transServiceSnapshot,
  amtCheckResult,
  jatcoOilBefore,
  bcmConfigBusy,
  bcmConfigWriting,
  bcmConfigModuleId,
  bcmConfigOriginalRaw,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigBackup,
  bcmConfigReadAt,
  bcmConfigError,
  bcmConfigStatus,
  bcmConfigLastVerified,
  resetDtcErrorToIdle,
  readDtcAction,
  clearDtcAction,
  filterBodyModules,
  detectActiveEngineBus,
  syncBodyBusWithActiveEngine,
  selectBodyGroupAction,
  selectBodyBusAction,
  selectBodyModuleAction,
  selectBodyParamGroupAction,
  scanBodyModulesAction,
  connectSingleBodyModuleAction,
  clearBodyModuleDtcAction,
  openBodyModuleDetailsAction,
  closeBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  startBodyModuleLivePollAction,
  stopBodyModuleLivePollAction,
  toggleBodyModuleLivePollAction,
  runBodyModuleActuatorAction,
  checkAmtKissPointPreconditionsAction,
  runAmtKissPointAdaptationAction,
  readJatcoOilAgingCounterAction,
  runJatcoOilAgingResetAction,
  abortTransmissionServiceAction,
  resetTransmissionServiceState,
  readBcmConfigAction,
  setBcmConfigDraftValueAction,
  resetBcmConfigDraftAction,
  writeBcmConfigAction,
  restoreBcmConfigBackupAction,
  resetBcmConfigState,
  resetDtcFeatureState
};
