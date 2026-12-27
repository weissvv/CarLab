/**
 * Общие типы, сигнал активного регулятора и хелперы протокольного хоста
 * для подсторов вертикального среза `src/features/actuators/`.
 */

import { signal } from '@preact/signals';
import type {
  MikasCalibrationKey,
  MikasServiceProcedureId,
  MikasServiceRunResult,
  MikasThrottleWizardSnapshot
} from '../../core/protocols/mikas-service';
import type { ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import type { CylinderBalanceSafetySample, InjectorActuatorTestId, RegulatorKey } from './catalog';

export interface RegulatorValues {
  idleRpm: number;
  rxx: number;
  purge: number;
  throttleOpen: number;
  gasReducerValve: number;
}

export interface ActiveRegulatorState {
  key: RegulatorKey;
  idHex: '41' | '42' | '43' | '55' | '82';
  rawByte: number;
}

export interface CylinderBalanceResult {
  cylinder: InjectorActuatorTestId;
  baselineRpm: number;
  minRpm: number;
  deltaRpm: number;
  abortedReason?: string;
  timestamp: number;
}

export interface ActuatorsProtocolLike {
  capabilities?: Partial<ProtocolCapabilities> | null;
  _abortActuatorTest?: boolean;
  readActuatorSetpoint?(idHex: string): Promise<number | null>;
  setActuatorSetpoint?(
    idHex: string,
    rawByte: number,
    options?: { keepBusConfig?: boolean; isCancelled?: () => boolean }
  ): Promise<boolean | undefined>;
  releaseActuatorControl?(idHex: string): Promise<boolean | undefined>;
  restoreRegulatorBusConfig?(): Promise<unknown>;
  runActuatorTest?(
    testType: string,
    options?: {
      allowIdleCylinderBalance?: boolean;
      durationMs?: number;
      onSample?: (sample: CylinderBalanceSafetySample) => boolean | undefined;
    } | null
  ): Promise<unknown>;
  resetController?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
  resetWithInit?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
  resetConfiguration?(): Promise<'ok' | 'uncertain' | 'failed' | string>;
  readRcoValue?(): Promise<number | null>;
  setRcoTemporary?(value: number): Promise<number>;
  saveRcoToEcu?(value: number, options?: { skipSafetyRead?: boolean } | null): Promise<number>;
  releaseRcoControl?(): Promise<boolean>;
  isBifuelActive?(): boolean;
  getCylinderCount?(): 4 | 8;
  setCylinderCount?(count: 4 | 8): void;
  readMikasCalibration?(key: MikasCalibrationKey): Promise<number | null>;
  writeMikasCalibration?(
    key: MikasCalibrationKey,
    value: number,
    options?: { skipSafetyCheck?: boolean } | null
  ): Promise<number>;
  releaseMikasCalibration?(key: MikasCalibrationKey): Promise<boolean>;
  checkThrottleCalibrationPreconditions?(options?: {
    readFresh?: boolean;
  }): Promise<MikasThrottleWizardSnapshot>;
  startThrottleCalibrationStep1?(): Promise<MikasThrottleWizardSnapshot>;
  finishThrottleCalibrationStep2?(): Promise<MikasThrottleWizardSnapshot>;
  runMikasServiceProcedure?(
    procedureId: Exclude<MikasServiceProcedureId, 'throttle_calibration'>
  ): Promise<MikasServiceRunResult>;
}

export interface ActuatorsHost {
  getElm(): (ElmTransportLike & { disconnect?: () => Promise<void> }) | null | undefined;
  getActiveProtocol(): ActuatorsProtocolLike | null | undefined;
  getM73Protocol(): ActuatorsProtocolLike | null | undefined;
  getActiveEcuFamily?(): string;
  isCanActuatorBus?(): boolean;
  getCurrentTab(): string;
  isEcuChannelReady(): boolean;
  isActuatorBusy(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  isOperationAborted(startTab: string): boolean;
  getActiveRegulator(): ActiveRegulatorState | null;
  setActiveRegulator(reg: ActiveRegulatorState | null): void;
  setForceRegulatorSend(flag: boolean): void;
  setCancelRegulatorRequested(flag: boolean): void;
  resetRegHoldFailCount(): void;
  addPendingRelease(idHex: string): void;
  clearPendingReleases(): void;
  beginBusyOperation(resetCancelAndAbort?: boolean): void;
  endBusyAfterDisconnect(): void;
  setResettingEcu(flag: boolean): void;
  disconnectAfterEcuReset(): Promise<void>;
  stopPolling(): Promise<void>;
  finishBusy(prevPolling: boolean): Promise<void>;
  readFresh2101ForSafety(opts?: {
    checkRegCancel?: boolean;
  }): Promise<CylinderBalanceSafetySample | null>;
  delay(ms: number): Promise<void>;
  syncNativeBgConfig(): void;
  setConnectionStatus(text: string, level?: string): void;
  restoreConnectedStatusIfReady(): void;
  saveRawLogSnapshot(reason: string, opts?: { minIntervalMs?: number }): void;
  logSys(type: string, msg: string): void;
  showToast(message: string, durationMs?: number): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
  openEcuPassportModal(): void;
  openVehicleProfileModal(): void;
}

export const activeRegulatorKey = signal<RegulatorKey | null>(null);

export function resolveActuatorProto(
  host: ActuatorsHost,
  methodName:
    | 'readActuatorSetpoint'
    | 'setActuatorSetpoint'
    | 'releaseActuatorControl'
    | 'runActuatorTest'
    | 'resetWithInit'
    | 'resetController'
    | 'resetConfiguration'
    | 'readRcoValue'
    | 'setRcoTemporary'
    | 'saveRcoToEcu'
    | 'releaseRcoControl'
    | 'readMikasCalibration'
    | 'writeMikasCalibration'
    | 'releaseMikasCalibration'
    | 'checkThrottleCalibrationPreconditions'
    | 'startThrottleCalibrationStep1'
    | 'finishThrottleCalibrationStep2'
    | 'runMikasServiceProcedure'
): ActuatorsProtocolLike | null | undefined {
  const active = host.getActiveProtocol();
  if (active) {
    return typeof active[methodName] === 'function' ? active : null;
  }
  const fallback = host.getM73Protocol();
  return fallback && typeof fallback[methodName] === 'function' ? fallback : null;
}

export async function releasePreviousActiveRegulator(host: ActuatorsHost): Promise<void> {
  const activeReg = host.getActiveRegulator();
  if (!activeReg) return;
  const prevIdHex = activeReg.idHex;
  host.resetRegHoldFailCount();
  host.setActiveRegulator(null);
  activeRegulatorKey.value = null;
  try {
    const proto = resolveActuatorProto(host, 'releaseActuatorControl');
    const prevOk = proto?.releaseActuatorControl
      ? await proto.releaseActuatorControl(prevIdHex)
      : undefined;
    if (prevOk === false) {
      host
        .getElm()
        ?.log(
          'warn',
          'Возврат управления регулятором не подтверждён ЭБУ (контроллер снимет удержание автоматически по таймауту).'
        );
    }
  } catch {
    // ignore release error during transition
  }
}
