/**
 * Нативный мост Capacitor (`M73Native`) и транспорт (`NativeElm327BLE`) для iOS (.ipa) и Android (.apk).
 * Использует `Capacitor.registerPlugin('M73Ble')` с безопасным fallback для PWA и модульных тестов.
 */

import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { ElmBusTracker } from '../core/elm-bus-tracker';
import {
  isOnlyPending78Response,
  MAX_PENDING78_EXTENSIONS,
  RESPONSE_PENDING_STATUS_TEXT,
  RESPONSE_PENDING_TIMEOUT_MS
} from './pending78';
import type {
  ElmBgHandoffError,
  ElmCancelledError,
  ElmDeviceInfo,
  ElmLogHandler,
  ElmLogLevel,
  ElmLogMeta,
  ElmStatusHandler,
  ElmTransport,
  TransportBusTrackerLike
} from './types';

const LAST_DEVICE_STORAGE_KEY = 'm73_last_ble_device';

export type NativeTransportKind = 'ble' | 'spp' | 'wifi';

export interface NativeSavedDevice {
  id: string;
  name: string;
  transport: NativeTransportKind;
  host: string;
  port: number;
}

export interface NativeConnectTarget {
  id?: string;
  name?: string;
  transport?: NativeTransportKind;
  host?: string;
  port?: number;
}

export interface NativeConnectResult {
  id?: string;
  name?: string;
  transport?: NativeTransportKind;
  host?: string;
  port?: number;
}

export interface NativeSendResult {
  response?: string;
  rttMs?: number;
  zeroRxTimeouts?: number;
}

export interface NativePollFrameEvent {
  response?: string;
  rttMs?: number;
  [key: string]: unknown;
}

export interface NativePollErrorEvent {
  code?: string;
  message?: string;
  rawResponse?: string;
  rttMs?: number;
  zeroRxTimeouts?: number;
  [key: string]: unknown;
}

export interface NativeDisconnectEvent {
  explicit?: boolean;
  transport?: string;
}

export interface NativeLogEvent {
  type?: string;
  msg?: string;
}

export interface NativeFileExportResult {
  path?: string;
  savedToDownloads?: boolean;
  publicPath?: string;
}

export interface M73BlePlugin {
  startScan(options: { showAll: boolean }): Promise<unknown>;
  stopScan(): Promise<void>;
  connect(options: { deviceId: string; timeoutMs: number }): Promise<NativeConnectResult>;
  listBondedSppDevices?(): Promise<{ supported: boolean; devices: unknown[] }>;
  connectSpp?(options: { address: string; timeoutMs: number }): Promise<NativeConnectResult>;
  connectWifi?(options: {
    host: string;
    port: number;
    timeoutMs: number;
  }): Promise<NativeConnectResult>;
  disconnect(): Promise<void>;
  isConnected?(): Promise<{ connected?: boolean; transport?: string }>;
  send(options: { cmd: string; timeoutMs: number }): Promise<NativeSendResult>;
  waitResponse?(options: { timeoutMs: number }): Promise<NativeSendResult>;
  startPollingStream?(config: Record<string, unknown>): Promise<unknown>;
  stopPollingStream?(): Promise<void>;
  setKeepScreenOn(options: { enabled: boolean }): Promise<void>;
  setAudioKeepAlive(options: { enabled: boolean }): Promise<void>;
  configureBackgroundPolling(config: Record<string, unknown>): Promise<void>;
  startBackgroundPolling(): Promise<void>;
  stopBackgroundPolling(options?: { maxInlineFrames?: number }): Promise<unknown>;
  getPendingBackgroundLog(options?: {
    sessionFile?: string;
    offset?: number;
    limit?: number;
  }): Promise<unknown>;
  clearPendingBackgroundLog(options: { sessionFile?: string }): Promise<void>;
  saveAndShareFile(options: {
    fileName: string;
    base64Data: string;
    mimeType: string;
  }): Promise<NativeFileExportResult>;
  beginFileExport?(options: {
    fileName: string;
    mimeType: string;
  }): Promise<{ handle?: string } | null>;
  appendFileChunk?(options: { handle: string; base64Chunk: string }): Promise<void>;
  finishFileExport?(options: { handle: string }): Promise<NativeFileExportResult>;
  abortFileExport?(options: { handle: string }): Promise<void>;
  getAppInfo(): Promise<unknown>;
  addListener?(
    eventName: string,
    listenerFunc: (event: Record<string, unknown>) => void
  ): Promise<PluginListenerHandle>;
}

export interface BlobLike {
  size?: number;
  slice?: (start?: number, end?: number) => BlobLike;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  textContent?: string;
}

interface GlobalCapacitorLike {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: {
    M73Ble?: M73BlePlugin;
  };
}

interface GlobalBridgeContext {
  Capacitor?: GlobalCapacitorLike;
  localStorage?: Storage;
  M73App?: {
    pickNativeBleDevice?: (transport: NativeElm327BLE) => Promise<NativeConnectTarget | null>;
  };
}

function getGlobalContext(): GlobalBridgeContext {
  if (typeof window !== 'undefined') {
    return window as unknown as GlobalBridgeContext;
  }
  return globalThis as unknown as GlobalBridgeContext;
}

const registeredM73BlePlugin: M73BlePlugin | null = (() => {
  try {
    if (typeof Capacitor !== 'undefined' && typeof Capacitor.registerPlugin === 'function') {
      return Capacitor.registerPlugin<M73BlePlugin>('M73Ble');
    }
  } catch {
    // Безопасный fallback для PWA и Node/Vitest окружений без инициализированного Capacitor
  }
  return null;
})();

function getPlugin(): M73BlePlugin | null {
  const globalCap = getGlobalContext().Capacitor;
  if (
    globalCap &&
    typeof globalCap.isNativePlatform === 'function' &&
    globalCap.isNativePlatform()
  ) {
    if (globalCap.Plugins?.M73Ble) {
      return globalCap.Plugins.M73Ble;
    }
    if (registeredM73BlePlugin) {
      return registeredM73BlePlugin;
    }
  }

  if (
    typeof Capacitor !== 'undefined' &&
    typeof Capacitor.isNativePlatform === 'function' &&
    Capacitor.isNativePlatform()
  ) {
    if (registeredM73BlePlugin) {
      return registeredM73BlePlugin;
    }
  }

  return null;
}

function createCancelError(message: string): ElmCancelledError {
  const err: ElmCancelledError = new Error(message);
  err.isCancelled = true;
  return err;
}

export const M73Native = {
  isNative(): boolean {
    return Boolean(getPlugin());
  },

  getPlatform(): string {
    if (!this.isNative()) return 'web';
    const globalCap = getGlobalContext().Capacitor;
    if (globalCap && typeof globalCap.getPlatform === 'function') {
      return globalCap.getPlatform() || 'ios';
    }
    if (typeof Capacitor !== 'undefined' && typeof Capacitor.getPlatform === 'function') {
      return Capacitor.getPlatform() || 'ios';
    }
    return 'ios';
  },

  getPlugin,

  async startScan(showAll = false): Promise<unknown> {
    const p = getPlugin();
    if (!p) throw new Error('Нативный BLE плагин недоступен');
    return p.startScan({ showAll: Boolean(showAll) });
  },

  async stopScan(): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.stopScan().catch(() => {});
  },

  async connect(deviceId: string, timeoutMs = 12000): Promise<NativeConnectResult> {
    const p = getPlugin();
    if (!p) throw new Error('Нативный BLE плагин недоступен');
    return p.connect({ deviceId, timeoutMs });
  },

  async listBondedSppDevices(): Promise<{ supported: boolean; devices: unknown[] }> {
    const p = getPlugin();
    if (!p || typeof p.listBondedSppDevices !== 'function') {
      return { supported: false, devices: [] };
    }
    return p.listBondedSppDevices();
  },

  async connectSpp(address: string, timeoutMs = 12000): Promise<NativeConnectResult> {
    const p = getPlugin();
    if (!p || typeof p.connectSpp !== 'function') {
      throw new Error('Нативный транспорт Bluetooth Classic SPP недоступен');
    }
    return p.connectSpp({ address, timeoutMs });
  },

  async connectWifi(
    host = '192.168.0.10',
    port: number | string = 35000,
    timeoutMs = 8000
  ): Promise<NativeConnectResult> {
    const p = getPlugin();
    if (!p || typeof p.connectWifi !== 'function') {
      throw new Error('Нативный транспорт Wi-Fi ELM327 недоступен');
    }
    const cleanHost = String(host || '192.168.0.10').trim();
    if (!cleanHost || /\s/.test(cleanHost)) {
      throw new Error('Некорректный IP-адрес или хост Wi-Fi адаптера');
    }
    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      throw new Error('Порт Wi-Fi адаптера должен быть целым числом от 1 до 65535');
    }
    return p.connectWifi({ host: cleanHost, port: parsedPort, timeoutMs });
  },

  getSupportedTransports(): { ble: boolean; spp: boolean; wifi: boolean } {
    const plat = this.getPlatform();
    return {
      ble: true,
      spp: plat === 'android',
      wifi: this.isNative()
    };
  },

  async disconnect(): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.disconnect().catch(() => {});
  },

  async send(cmd: string, timeoutMs = 1200): Promise<NativeSendResult> {
    const p = getPlugin();
    if (!p) throw new Error('Нативный BLE плагин недоступен');
    return p.send({ cmd, timeoutMs });
  },

  supportsPollingStream(): boolean {
    const p = getPlugin();
    return Boolean(
      p && typeof p.startPollingStream === 'function' && typeof p.stopPollingStream === 'function'
    );
  },

  async startPollingStream(config?: Record<string, unknown>): Promise<boolean> {
    const p = getPlugin();
    if (!p || typeof p.startPollingStream !== 'function') return false;
    const res = (await p.startPollingStream(config || {})) as
      | { started?: boolean }
      | null
      | undefined;
    return res?.started !== false;
  },

  async stopPollingStream(): Promise<void> {
    const p = getPlugin();
    if (!p || typeof p.stopPollingStream !== 'function') return;
    return p.stopPollingStream().catch(() => {});
  },

  async setKeepScreenOn(enabled: boolean): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.setKeepScreenOn({ enabled: Boolean(enabled) }).catch(() => {});
  },

  async setAudioKeepAlive(enabled: boolean): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.setAudioKeepAlive({ enabled: Boolean(enabled) }).catch(() => {});
  },

  async configureBackgroundPolling(config?: Record<string, unknown>): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.configureBackgroundPolling(config || {}).catch(() => {});
  },

  async startBackgroundPolling(): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.startBackgroundPolling().catch(() => {});
  },

  async stopBackgroundPolling(options?: { maxInlineFrames?: number }): Promise<unknown> {
    const p = getPlugin();
    if (!p) return null;
    return options ? p.stopBackgroundPolling(options) : p.stopBackgroundPolling();
  },

  async getPendingBackgroundLog(options?: {
    sessionFile?: string;
    offset?: number;
    limit?: number;
  }): Promise<unknown> {
    const p = getPlugin();
    if (!p) return { hasPending: false };
    return options ? p.getPendingBackgroundLog(options) : p.getPendingBackgroundLog();
  },

  async clearPendingBackgroundLog(sessionFile: string | null = null): Promise<void> {
    const p = getPlugin();
    if (!p) return;
    return p.clearPendingBackgroundLog(sessionFile ? { sessionFile } : {}).catch(() => {});
  },

  async saveAndShareFile(
    fileName: string,
    base64Data: string,
    mimeType = 'application/octet-stream'
  ): Promise<NativeFileExportResult> {
    const p = getPlugin();
    if (!p) throw new Error('Нативный экспорт недоступен');
    return p.saveAndShareFile({ fileName, base64Data, mimeType });
  },

  async saveAndShareBlob(
    fileName: string,
    blob: BlobLike | Blob | null | undefined,
    mimeType = 'application/octet-stream'
  ): Promise<NativeFileExportResult> {
    const p = getPlugin();
    if (!p) throw new Error('Нативный экспорт недоступен');
    if (!fileName || typeof fileName !== 'string') {
      throw new Error('Некорректное имя файла для экспорта');
    }
    if (!blob) {
      throw new Error('Не передано содержимое файла для экспорта');
    }

    const supportsChunked =
      typeof p.beginFileExport === 'function' &&
      typeof p.appendFileChunk === 'function' &&
      typeof p.finishFileExport === 'function';

    if (!supportsChunked) {
      const base64Data = await this.blobToBase64(blob);
      return this.saveAndShareFile(fileName, base64Data, mimeType);
    }

    const CHUNK_SIZE = 512 * 1024;
    let handle: string | null = null;
    try {
      const started = await p.beginFileExport?.({ fileName, mimeType });
      handle = started && typeof started.handle === 'string' ? started.handle : '';
      if (!handle) {
        throw new Error('Нативный плагин не вернул handle экспорта');
      }

      if (typeof blob.slice === 'function' && typeof blob.size === 'number') {
        const totalSize = blob.size;
        for (let offset = 0; offset < totalSize; offset += CHUNK_SIZE) {
          const end = Math.min(offset + CHUNK_SIZE, totalSize);
          const slice = blob.slice(offset, end);
          const base64Chunk = await this.blobToBase64(slice);
          await p.appendFileChunk?.({ handle, base64Chunk });
        }
      } else {
        let bytes: Uint8Array | null = null;
        if (typeof blob.arrayBuffer === 'function') {
          bytes = new Uint8Array(await blob.arrayBuffer());
        } else if (
          'textContent' in blob &&
          typeof blob.textContent === 'string' &&
          typeof TextEncoder !== 'undefined'
        ) {
          bytes = new TextEncoder().encode(blob.textContent);
        } else {
          throw new Error('Невозможно прочитать содержимое файла для экспорта');
        }
        for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
          const slice = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.length));
          const base64Chunk = this.bytesToBase64(slice);
          await p.appendFileChunk?.({ handle, base64Chunk });
        }
      }

      const result = (await p.finishFileExport?.({ handle })) ?? {};
      handle = null;
      return result;
    } catch (err) {
      if (handle && typeof p.abortFileExport === 'function') {
        try {
          await p.abortFileExport({ handle });
        } catch {
          // ignore abort errors
        }
      }
      throw err;
    }
  },

  async getAppInfo(): Promise<unknown> {
    const p = getPlugin();
    if (!p) return null;
    return p.getAppInfo().catch(() => null);
  },

  addListener(
    eventName: string,
    fn: (event: Record<string, unknown>) => void
  ): Promise<PluginListenerHandle | null> {
    const p = getPlugin();
    if (!p || typeof p.addListener !== 'function') return Promise.resolve(null);
    return p.addListener(eventName, fn);
  },

  getLastSavedDevice(): NativeSavedDevice | null {
    try {
      const storage = getGlobalContext().localStorage;
      const raw = storage?.getItem(LAST_DEVICE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<NativeSavedDevice> | null;
      if (parsed && typeof parsed.id === 'string' && parsed.id) {
        const transport: NativeTransportKind =
          parsed.transport === 'spp' || parsed.transport === 'wifi' ? parsed.transport : 'ble';
        return {
          id: parsed.id,
          name: parsed.name || 'ELM327',
          transport,
          host: parsed.host || '',
          port: Number(parsed.port) || 0
        };
      }
    } catch {
      // ignore localStorage / JSON parse errors
    }
    return null;
  },

  setLastSavedDevice(dev: NativeConnectTarget | null | undefined): void {
    try {
      const storage = getGlobalContext().localStorage;
      if (!storage || !dev?.id) return;
      storage.setItem(
        LAST_DEVICE_STORAGE_KEY,
        JSON.stringify({
          id: String(dev.id),
          name: String(dev.name || 'ELM327 BLE'),
          transport: String(dev.transport || 'ble'),
          host: dev.host ? String(dev.host) : '',
          port: dev.port ? Number(dev.port) : 0
        })
      );
    } catch {
      // ignore localStorage write errors
    }
  },

  bytesToBase64(uint8Array: Uint8Array): string {
    const chunkSize = 0x4000;
    let binary = '';
    for (let i = 0; i < uint8Array.length; i += chunkSize) {
      const slice = uint8Array.subarray(i, Math.min(i + chunkSize, uint8Array.length));
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  },

  async blobToBase64(blob: BlobLike | Blob | null | undefined): Promise<string> {
    if (blob && typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      return this.bytesToBase64(new Uint8Array(buf));
    }
    if (
      blob &&
      'textContent' in blob &&
      typeof blob.textContent === 'string' &&
      typeof TextEncoder !== 'undefined'
    ) {
      return this.bytesToBase64(new TextEncoder().encode(blob.textContent));
    }
    throw new Error('Невозможно прочитать содержимое файла для экспорта');
  }
};

/**
 * Нативная реализация транспорта ELM327 с тем же публичным контрактом, что у `Elm327BLE`.
 */
export class NativeElm327BLE implements ElmTransport {
  isConnected = false;
  device: ElmDeviceInfo | null = null;
  transportType: NativeTransportKind = 'ble';
  onLog: ElmLogHandler | null = null;
  onStatus: ElmStatusHandler | null = null;
  onDisconnect: (() => void) | null = null;
  onStreamFrame: ((ev: NativePollFrameEvent) => void) | null = null;
  onStreamError: ((ev: NativePollErrorEvent) => void) | null = null;
  consecutiveZeroRxTimeouts = 0;
  interCommandDelayMs = 0;
  _lastCmdCompletedAt = 0;
  _userCancelled = false;
  _connGen = 0;
  _connectingGen = 0;
  _listenersReady = false;
  _listenerGen = 0;
  _listenerHandles: PluginListenerHandle[] = [];
  _sendQueue: Promise<unknown> = Promise.resolve();
  private _waitResponseUnsupported = false;
  state: TransportBusTrackerLike | null;

  constructor() {
    this.state = new ElmBusTracker();
    this._ensurePluginListeners();
  }

  log(type: ElmLogLevel, msg: string, meta: ElmLogMeta | null = null): void {
    if (this.onLog) this.onLog(type, msg, meta);
  }

  _ensurePluginListeners(): void {
    if (this._listenersReady || !M73Native.isNative()) return;
    this._listenersReady = true;
    const myListenerGen = ++this._listenerGen;

    const register = (eventName: string, fn: (ev: Record<string, unknown>) => void): void => {
      const handlePromise = M73Native.addListener(eventName, fn);
      if (handlePromise && typeof handlePromise.then === 'function') {
        handlePromise
          .then((h) => {
            if (!h) return;
            if (myListenerGen !== this._listenerGen) {
              if (typeof h.remove === 'function') {
                try {
                  h.remove();
                } catch {
                  // ignore remove errors
                }
              }
              return;
            }
            this._listenerHandles.push(h);
          })
          .catch(() => {});
      }
    };

    register('log', (rawEv) => {
      const ev = rawEv as NativeLogEvent;
      if (ev?.msg) {
        this.log(ev.type || 'info', ev.msg);
      }
    });

    register('disconnected', (rawEv) => {
      const ev = rawEv as NativeDisconnectEvent;
      const explicit = Boolean(ev?.explicit);
      const evTransport = ev?.transport ? String(ev.transport) : '';
      // Игнорируем событие от другого (уже сменённого) транспорта или запоздалое событие во время фазы _connectTarget()
      if (evTransport && this.transportType && evTransport !== this.transportType) {
        return;
      }
      if (this._connectingGen !== 0 && this._connectingGen === this._connGen) {
        return;
      }
      this._connGen += 1;
      this.isConnected = false;
      this.consecutiveZeroRxTimeouts = 0;
      this._sendQueue = Promise.resolve();
      if (this.state) this.state.reset(true);
      if (this.device?.gatt) {
        this.device.gatt.connected = false;
      }
      if (!explicit && this.onDisconnect) {
        this.onDisconnect();
      }
    });

    register('pollFrame', (rawEv) => {
      const ev = rawEv as NativePollFrameEvent;
      if (!ev || !this.isConnected) return;
      this.consecutiveZeroRxTimeouts = 0;
      const resp = typeof ev.response === 'string' ? ev.response : '';
      const rttMs = typeof ev.rttMs === 'number' ? ev.rttMs : undefined;
      if (
        this.state &&
        resp &&
        typeof this.state.isUnexpectedResetResponse === 'function' &&
        this.state.isUnexpectedResetResponse('', resp)
      ) {
        this.state.adapterResets = (this.state.adapterResets || 0) + 1;
        this.state.resetBusState?.();
      }
      if (this.onStreamFrame) {
        this.onStreamFrame(ev);
      }
      this.log(
        'rx',
        resp || '<пустой ответ>',
        rttMs !== undefined ? { rttMs, stream: true } : { stream: true }
      );
    });

    register('pollError', (rawEv) => {
      const ev = rawEv as NativePollErrorEvent;
      if (!ev || !this.isConnected) return;
      const code = String(ev.code || '');
      const msg = String(ev.message || 'Ошибка потокового опроса');
      if (typeof ev.zeroRxTimeouts === 'number') {
        this.consecutiveZeroRxTimeouts = ev.zeroRxTimeouts;
      }
      const isTimeout = code.startsWith('TIMEOUT_');
      if (isTimeout) {
        this.log('err', msg, { isTimeout: true, stream: true });
      } else if (ev.rawResponse) {
        this.log(
          'rx',
          ev.rawResponse,
          typeof ev.rttMs === 'number' ? { rttMs: ev.rttMs, stream: true } : { stream: true }
        );
      } else {
        this.log('warn', msg, { stream: true });
      }
      if (this.onStreamError) {
        this.onStreamError(ev);
      }
    });
  }

  ensureListeners(): void {
    this._ensurePluginListeners();
  }

  destroyListeners(): void {
    this._listenerGen += 1;
    const handles = this._listenerHandles.slice();
    this._listenerHandles = [];
    this._listenersReady = false;
    for (const h of handles) {
      if (h && typeof h.remove === 'function') {
        try {
          h.remove();
        } catch {
          // ignore remove errors
        }
      }
    }
  }

  supportsPollingStream(): boolean {
    return this.transportType === 'ble' && M73Native.supportsPollingStream();
  }

  async startPollingStream(config?: Record<string, unknown>): Promise<boolean> {
    if (!this.isConnected || this.transportType !== 'ble') return false;
    this._ensurePluginListeners();
    return M73Native.startPollingStream(config);
  }

  async stopPollingStream(): Promise<void> {
    return M73Native.stopPollingStream();
  }

  async requestAndConnect(): Promise<void> {
    this._ensurePluginListeners();
    this._userCancelled = false;
    const prevGen = this._connGen;

    const app = getGlobalContext().M73App;
    if (!app || typeof app.pickNativeBleDevice !== 'function') {
      throw new Error('Диалог выбора нативного BLE-адаптера не инициализирован');
    }

    const selected = await app.pickNativeBleDevice(this);
    if (this._userCancelled || prevGen !== this._connGen) {
      throw createCancelError('Подключение отменено пользователем');
    }
    if (!selected || (!selected.id && selected.transport !== 'wifi')) {
      throw createCancelError('Поиск устройства отменен пользователем');
    }

    return this._connectTarget(selected, 12000);
  }

  async silentReconnect(): Promise<boolean> {
    this._ensurePluginListeners();
    const target: NativeConnectTarget | null = this.device?.id
      ? {
          id: this.device.id,
          name: this.device.name || 'OBD',
          transport:
            this.device.transport === 'spp' || this.device.transport === 'wifi'
              ? this.device.transport
              : this.transportType || 'ble',
          host: this.device.host || '',
          port: this.device.port || 0
        }
      : M73Native.getLastSavedDevice();

    if (!target || (!target.id && target.transport !== 'wifi')) {
      throw new Error('Адаптер ранее не выбирался, тихое подключение невозможно');
    }

    this._userCancelled = false;
    this.log(
      'info',
      `Тихое переподключение (${(target.transport || 'ble').toUpperCase()}) к "${target.name}"...`
    );
    await this._connectTarget(target, 10000);
    return true;
  }

  async _connectById(deviceId: string, deviceName?: string, timeoutMs?: number): Promise<void> {
    return this._connectTarget({ transport: 'ble', id: deviceId, name: deviceName }, timeoutMs);
  }

  async _connectTarget(target: NativeConnectTarget, timeoutMs = 12000): Promise<void> {
    const kind: NativeTransportKind =
      target && (target.transport === 'spp' || target.transport === 'wifi')
        ? target.transport
        : 'ble';
    const deviceId =
      target?.id ||
      (kind === 'wifi' ? `wifi:${target.host || '192.168.0.10'}:${target.port || 35000}` : '');
    const deviceName =
      target?.name ||
      (kind === 'wifi'
        ? `Wi-Fi ELM327 (${target.host || '192.168.0.10'})`
        : kind === 'spp'
          ? 'ELM327 BT SPP'
          : 'ELM327 BLE');

    const myGen = ++this._connGen;
    this._connectingGen = myGen;
    // Синхронно сбрасываем статус подключения ДО нативного connect() (нативный слой сразу закрывает старый порт)
    this.isConnected = false;
    this.transportType = kind;
    this.consecutiveZeroRxTimeouts = 0;
    this._sendQueue = Promise.resolve();
    if (this.state) this.state.reset(true);
    if (this.device?.gatt) {
      this.device.gatt.connected = false;
    }
    if (kind === 'wifi') {
      this.log(
        'info',
        `Подключение к Wi-Fi ELM327 (${target.host || '192.168.0.10'}:${target.port || 35000})...`
      );
    } else if (kind === 'spp') {
      this.log('info', `Подключение к BT Classic SPP "${deviceName}" (${deviceId})...`);
    } else {
      this.log('info', `Подключение к GATT серверу адаптера "${deviceName}"...`);
    }

    let info: NativeConnectResult | undefined;
    try {
      if (kind === 'wifi') {
        info = await M73Native.connectWifi(
          target.host || '192.168.0.10',
          target.port || 35000,
          Math.min(timeoutMs, 10000)
        );
      } else if (kind === 'spp') {
        info = await M73Native.connectSpp(deviceId, timeoutMs);
      } else {
        info = await M73Native.connect(deviceId, timeoutMs);
      }
    } finally {
      if (this._connectingGen === myGen) {
        this._connectingGen = 0;
      }
    }
    if (this._userCancelled || myGen !== this._connGen) {
      if (this._userCancelled) {
        await M73Native.disconnect();
        throw createCancelError('Подключение отменено пользователем');
      }
      // Если не стартовала более новая попытка подключения и нет уже установленного нового соединения,
      // закрываем «осиротевший» нативный канал
      if (this._connectingGen === 0 && !this.isConnected) {
        await M73Native.disconnect();
      }
      throw new Error('Соединение разорвано во время подключения');
    }
    const finalId = info?.id || deviceId;
    const finalName = info?.name || deviceName;
    const finalHost = info?.host || target?.host || '';
    const finalPort = info?.port || target?.port || 0;
    this.transportType = info?.transport || kind;
    this.device = {
      id: finalId,
      name: finalName,
      transport: this.transportType,
      host: finalHost,
      port: finalPort,
      gatt: { connected: true }
    };
    this.isConnected = true;
    this.consecutiveZeroRxTimeouts = 0;
    M73Native.setLastSavedDevice({
      id: finalId,
      name: finalName,
      transport: this.transportType,
      host: finalHost,
      port: finalPort
    });
  }

  send(command: string, timeoutMs = 1200): Promise<string> {
    const sendGen = this._connGen;
    if (!this.isConnected) {
      return Promise.reject(new Error('Адаптер не подключен'));
    }
    const run = () => this._sendImmediate(command, timeoutMs, sendGen);
    const task = this._sendQueue.then(run, run);
    this._sendQueue = task.catch(() => {});
    return task;
  }

  async _sendImmediate(command: unknown, timeoutMs: number, sendGen: number): Promise<string> {
    if (!this.isConnected || sendGen !== this._connGen) {
      throw new Error('Адаптер не подключен');
    }
    if (this.interCommandDelayMs > 0 && this._lastCmdCompletedAt > 0) {
      const remainingDelay =
        this.interCommandDelayMs - (performance.now() - this._lastCmdCompletedAt);
      if (remainingDelay > 0) {
        await new Promise<void>((r) => setTimeout(r, remainingDelay));
        if (!this.isConnected || sendGen !== this._connGen) {
          throw new Error('Адаптер не подключен');
        }
      }
    }
    const trimmed = command === null || command === undefined ? '' : String(command).trim();
    this.log('tx', trimmed || '<CR>', { timeoutMs, writeMode: 'native' });
    try {
      let res = await M73Native.send(trimmed, timeoutMs);
      let resp = res && typeof res.response === 'string' ? res.response : '';
      let rttMs = res && typeof res.rttMs === 'number' ? res.rttMs : undefined;

      // Если нативный плагин вернул отдельный кадр 7F xx 78 без финальных данных —
      // продлеваем ожидание до 5000 мс через waitResponse (без повторной отправки <CR>)
      let pendingExtensions = 0;
      const plugin = getPlugin();
      while (
        !this._waitResponseUnsupported &&
        isOnlyPending78Response(resp) &&
        pendingExtensions < MAX_PENDING78_EXTENSIONS &&
        this.isConnected &&
        sendGen === this._connGen &&
        plugin &&
        typeof plugin.waitResponse === 'function'
      ) {
        pendingExtensions++;
        let waitSettled = false;
        let statusNotified = false;
        const notifyPending = (): void => {
          if (statusNotified) return;
          statusNotified = true;
          this.log(
            'info',
            `ЭБУ принял запрос (7F xx 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс...`,
            { pending78: true }
          );
          this.onStatus?.(RESPONSE_PENDING_STATUS_TEXT, 'info');
        };
        const statusTimer = setTimeout(() => {
          if (!waitSettled && this.isConnected && sendGen === this._connGen) {
            notifyPending();
          }
        }, 80);
        try {
          res = await plugin.waitResponse({ timeoutMs: RESPONSE_PENDING_TIMEOUT_MS });
          waitSettled = true;
          clearTimeout(statusTimer);
        } catch (waitErr) {
          waitSettled = true;
          clearTimeout(statusTimer);
          const waitErrObj = waitErr as { code?: unknown; message?: unknown } | null;
          const waitCode = typeof waitErrObj?.code === 'string' ? waitErrObj.code : '';
          const waitMsg = typeof waitErrObj?.message === 'string' ? waitErrObj.message : '';
          if (waitCode === 'UNIMPLEMENTED' || /not\s+implemented|UNIMPLEMENTED/i.test(waitMsg)) {
            this._waitResponseUnsupported = true;
            break;
          }
          throw waitErr;
        }
        if (!this.isConnected || sendGen !== this._connGen) {
          throw new Error('Адаптер не подключен');
        }
        notifyPending();
        resp = res && typeof res.response === 'string' ? res.response : '';
        if (res && typeof res.rttMs === 'number') {
          rttMs = (rttMs ?? 0) + res.rttMs;
        }
      }

      if (sendGen === this._connGen) {
        this.consecutiveZeroRxTimeouts =
          res && typeof res.zeroRxTimeouts === 'number' ? res.zeroRxTimeouts : 0;
        if (this.state && trimmed) {
          this.state.updateFromCommand(trimmed, resp);
        }
      }
      // RawCommandLogger лениво экранирует переносы строк при отображении/экспорте —
      // избегаем regex-замены на каждом 150-символьном кадре горячего пути
      this._lastCmdCompletedAt = performance.now();
      this.log('rx', resp || '<пустой ответ>', rttMs !== undefined ? { rttMs } : null);
      return resp;
    } catch (err) {
      const errObj = err as { message?: unknown; code?: unknown } | null;
      const msg =
        errObj && (errObj.message || errObj.code)
          ? String(errObj.message || errObj.code)
          : String(err);
      const errCode = errObj?.code ? String(errObj.code) : '';
      if (msg === 'BG_HANDOFF' || msg.includes('BG_HANDOFF') || errCode === 'BG_HANDOFF') {
        if (this.state && sendGen === this._connGen) {
          this.state.resetBusState?.();
        }
        const handoffErr: ElmBgHandoffError = new Error('BG_HANDOFF');
        handoffErr.isBgHandoff = true;
        throw handoffErr;
      }
      const timeoutCodeMatch = errCode.match(/^TIMEOUT_(\d+)$/);
      if (timeoutCodeMatch || /Таймаут/i.test(msg)) {
        if (sendGen === this._connGen) {
          if (timeoutCodeMatch) {
            this.consecutiveZeroRxTimeouts = Number.parseInt(timeoutCodeMatch[1], 10);
          } else {
            this.consecutiveZeroRxTimeouts += 1;
          }
        }
        this.log('err', msg, { isTimeout: true });
      } else {
        this.log('err', msg);
      }
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this._userCancelled = true;
    this._connectingGen = 0;
    this._connGen += 1;
    this.isConnected = false;
    this.consecutiveZeroRxTimeouts = 0;
    this._sendQueue = Promise.resolve();
    if (this.state) this.state.reset(true);
    if (this.device?.gatt) {
      this.device.gatt.connected = false;
    }
    await M73Native.disconnect();
    this.log('info', 'Отключено от адаптера ELM327');
  }
}
