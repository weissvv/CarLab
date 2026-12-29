/**
 * Общие типы, флаги занятости шины и хелпер восстановления канала ДВС
 * для всех подсторов вертикального среза `src/features/dtc/`.
 */

import { signal } from '@preact/signals';
import type { DtcCode, ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';

export type DtcViewMode = 'idle' | 'loading' | 'clean' | 'list' | 'error';

export interface DtcProtocolLike {
  isInitialized?: boolean;
  detectedBus?: string;
  capabilities?: Partial<ProtocolCapabilities> | null;
  latestData?: {
    timeSinceResetHours?: number;
  } | null;
  isPureObd2?(): boolean;
  isNativeKline?(): boolean;
  initEcu?(options?: unknown): Promise<unknown>;
  readDtcCodes(): Promise<DtcCode[]>;
  clearDtcCodes(): Promise<boolean>;
}

export interface DtcHost {
  getElm(): ElmTransportLike | null | undefined;
  getActiveProtocol(): DtcProtocolLike | null | undefined;
  isEcuChannelReady(): boolean;
  isActuatorBusy(): boolean;
  isDisconnectingOrReconnecting?(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  beginBusyOperation(): void;
  stopPolling(): Promise<void>;
  finishBusy(
    prevPolling: boolean,
    options?: { forceRestartPolling?: boolean } | null
  ): Promise<void>;
  readFresh2101ForSafety?(opts?: {
    checkRegCancel?: boolean;
  }): Promise<{ speed: number; rpm: number } | null>;
  updateDockDtcBadge(count: number): void;
  openEcuPassportModal(): void;
  openFreezeFrameModal?(): void;
  switchTab?(
    tabId: 'tab-dashboard' | 'tab-adc' | 'tab-dtc' | 'tab-actuators' | 'tab-terminal'
  ): void;
  logSys(type: string, msg: string): void;
  showToast(message: string, durationMs?: number): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
}

export const bodyScanBusy = signal<boolean>(false);
export const bodyLiveBusy = signal<boolean>(false);
export const transServiceBusy = signal<boolean>(false);
export const bcmConfigBusy = signal<boolean>(false);

/**
 * Корректно завершает активную K-Line сессию ЭБУ ДВС (KWP2000 StopCommunication `82` до `AT PC`),
 * чтобы ЭБУ двигателя сразу освободил K-Line, не удерживая шину 5 с (P3max) перед переключением на кузовной блок.
 */
export async function closeEngineKlineBeforeBodyOp(host: DtcHost): Promise<void> {
  const elm = host.getElm();
  if (!elm?.isConnected || host.isDisconnectingOrReconnecting?.()) return;
  const proto = host.getActiveProtocol();
  const isKlineEngine =
    proto?.isNativeKline?.() === true || /K[\s-]?LINE/i.test(String(proto?.detectedBus || ''));
  if (!isKlineEngine) return;
  await elm.send('AT SH 81 10 F1', 300).catch(() => {});
  await elm.send('82', 400).catch(() => {});
}

export async function restoreEngineChannelAfterBodyOp(host: DtcHost): Promise<boolean> {
  const elm = host.getElm();
  if (!elm?.isConnected || host.isDisconnectingOrReconnecting?.()) return true;
  const proto = host.getActiveProtocol();
  if (!proto?.initEcu) return true;
  try {
    const res = await proto.initEcu();
    if (res === false) {
      proto.isInitialized = false;
      return false;
    }
    return true;
  } catch {
    proto.isInitialized = false;
    return false;
  }
}
