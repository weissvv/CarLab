/**
 * Общие типы транспортов ELM327 (PWA Web Bluetooth, Native Capacitor BLE/SPP/Wi-Fi, Mock).
 */

export type ElmTransportKind = 'ble' | 'spp' | 'wifi' | 'mock';

export type ElmLogLevel = 'tx' | 'rx' | 'info' | 'warn' | 'err' | 'sys' | (string & {});

export type ElmLogMeta = Record<string, unknown>;

export type ElmLogHandler = (type: ElmLogLevel, msg: string, meta?: ElmLogMeta | null) => void;

export type ElmStatusLevel = 'normal' | 'info' | 'warn' | 'danger';

export type ElmStatusHandler = (text: string, level?: ElmStatusLevel) => void;

export interface TransportBusTrackerLike {
  adapterResets?: number;
  shouldSkipAtFi?(): boolean;
  reset(clearIdentity?: boolean): void;
  resetBusState?(): void;
  updateFromCommand(cmd: string, resp: string): unknown;
  isUnexpectedResetResponse?(cmd: string, resp: string): boolean;
}

export interface ElmDeviceInfo {
  id?: string;
  name?: string | null;
  transport?: ElmTransportKind;
  host?: string;
  port?: number;
  gatt?: { connected: boolean } | null;
}

export interface ElmCancelledError extends Error {
  isCancelled?: boolean;
}

export interface ElmBgHandoffError extends Error {
  isBgHandoff?: boolean;
}

export interface ElmTransport {
  isConnected: boolean;
  device: ElmDeviceInfo | null;
  transportType?: ElmTransportKind;
  onLog: ElmLogHandler | null;
  onStatus?: ElmStatusHandler | null;
  onDisconnect: (() => void) | null;
  consecutiveZeroRxTimeouts: number;
  interCommandDelayMs?: number;
  state: TransportBusTrackerLike | null;
  log(type: ElmLogLevel, msg: string, meta?: ElmLogMeta | null): void;
  requestAndConnect(): Promise<void>;
  silentReconnect(): Promise<boolean>;
  send(command: string, timeoutMs?: number): Promise<string>;
  disconnect(): Promise<void>;
}
