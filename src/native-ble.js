/**
 * Нативный мост Capacitor и транспорт BLE (`NativeElm327BLE`) для iOS (.ipa) и будущего Android (.apk).
 * В обычном браузерном режиме (PWA на GitHub Pages) модуль не перехватывает работу `Elm327BLE`.
 */
(function (global) {
  'use strict';

  const LAST_DEVICE_STORAGE_KEY = 'm73_last_ble_device';

  function getPlugin() {
    if (
      typeof global.Capacitor === 'object' &&
      global.Capacitor &&
      typeof global.Capacitor.isNativePlatform === 'function' &&
      global.Capacitor.isNativePlatform() &&
      global.Capacitor.Plugins &&
      global.Capacitor.Plugins.M73Ble
    ) {
      return global.Capacitor.Plugins.M73Ble;
    }
    return null;
  }

  const M73Native = {
    isNative() {
      return Boolean(getPlugin());
    },

    getPlatform() {
      if (!this.isNative()) return 'web';
      if (typeof global.Capacitor.getPlatform === 'function') {
        return global.Capacitor.getPlatform() || 'ios';
      }
      return 'ios';
    },

    getPlugin,

    async startScan(showAll = false) {
      const p = getPlugin();
      if (!p) throw new Error('Нативный BLE плагин недоступен');
      return p.startScan({ showAll: Boolean(showAll) });
    },

    async stopScan() {
      const p = getPlugin();
      if (!p) return;
      return p.stopScan().catch(() => {});
    },

    async connect(deviceId, timeoutMs = 12000) {
      const p = getPlugin();
      if (!p) throw new Error('Нативный BLE плагин недоступен');
      return p.connect({ deviceId, timeoutMs });
    },

    async listBondedSppDevices() {
      const p = getPlugin();
      if (!p || typeof p.listBondedSppDevices !== 'function') {
        return { supported: false, devices: [] };
      }
      return p.listBondedSppDevices();
    },

    async connectSpp(address, timeoutMs = 12000) {
      const p = getPlugin();
      if (!p || typeof p.connectSpp !== 'function') {
        throw new Error('Нативный транспорт Bluetooth Classic SPP недоступен');
      }
      return p.connectSpp({ address, timeoutMs });
    },

    async connectWifi(host = '192.168.0.10', port = 35000, timeoutMs = 8000) {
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

    getSupportedTransports() {
      const plat = this.getPlatform();
      return {
        ble: true,
        spp: plat === 'android',
        wifi: this.isNative()
      };
    },

    async disconnect() {
      const p = getPlugin();
      if (!p) return;
      return p.disconnect().catch(() => {});
    },

    async send(cmd, timeoutMs = 1200) {
      const p = getPlugin();
      if (!p) throw new Error('Нативный BLE плагин недоступен');
      return p.send({ cmd, timeoutMs });
    },

    supportsPollingStream() {
      const p = getPlugin();
      return Boolean(p && typeof p.startPollingStream === 'function' && typeof p.stopPollingStream === 'function');
    },

    async startPollingStream(config) {
      const p = getPlugin();
      if (!p || typeof p.startPollingStream !== 'function') return false;
      await p.startPollingStream(config || {});
      return true;
    },

    async stopPollingStream() {
      const p = getPlugin();
      if (!p || typeof p.stopPollingStream !== 'function') return;
      return p.stopPollingStream().catch(() => {});
    },

    async setKeepScreenOn(enabled) {
      const p = getPlugin();
      if (!p) return;
      return p.setKeepScreenOn({ enabled: Boolean(enabled) }).catch(() => {});
    },

    async setAudioKeepAlive(enabled) {
      const p = getPlugin();
      if (!p) return;
      return p.setAudioKeepAlive({ enabled: Boolean(enabled) }).catch(() => {});
    },

    async configureBackgroundPolling(config) {
      const p = getPlugin();
      if (!p) return;
      return p.configureBackgroundPolling(config || {}).catch(() => {});
    },

    async startBackgroundPolling() {
      const p = getPlugin();
      if (!p) return;
      return p.startBackgroundPolling().catch(() => {});
    },

    async stopBackgroundPolling() {
      const p = getPlugin();
      if (!p) return null;
      return p.stopBackgroundPolling();
    },

    async getPendingBackgroundLog() {
      const p = getPlugin();
      if (!p) return { hasPending: false };
      return p.getPendingBackgroundLog();
    },

    async clearPendingBackgroundLog(sessionFile = null) {
      const p = getPlugin();
      if (!p) return;
      return p.clearPendingBackgroundLog(sessionFile ? { sessionFile } : {}).catch(() => {});
    },

    async saveAndShareFile(fileName, base64Data, mimeType = 'application/octet-stream') {
      const p = getPlugin();
      if (!p) throw new Error('Нативный экспорт недоступен');
      return p.saveAndShareFile({ fileName, base64Data, mimeType });
    },

    async getAppInfo() {
      const p = getPlugin();
      if (!p) return null;
      return p.getAppInfo().catch(() => null);
    },

    addListener(eventName, fn) {
      const p = getPlugin();
      if (!p || typeof p.addListener !== 'function') return Promise.resolve(null);
      return p.addListener(eventName, fn);
    },

    getLastSavedDevice() {
      try {
        const raw = global.localStorage && global.localStorage.getItem(LAST_DEVICE_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.id === 'string' && parsed.id) {
          return {
            id: parsed.id,
            name: parsed.name || 'ELM327',
            transport: parsed.transport || 'ble',
            host: parsed.host || '',
            port: Number(parsed.port) || 0
          };
        }
      } catch (e) {}
      return null;
    },

    setLastSavedDevice(dev) {
      try {
        if (!global.localStorage || !dev || !dev.id) return;
        global.localStorage.setItem(LAST_DEVICE_STORAGE_KEY, JSON.stringify({
          id: String(dev.id),
          name: String(dev.name || 'ELM327 BLE'),
          transport: String(dev.transport || 'ble'),
          host: dev.host ? String(dev.host) : '',
          port: dev.port ? Number(dev.port) : 0
        }));
      } catch (e) {}
    },

    bytesToBase64(uint8Array) {
      const chunkSize = 0x4000;
      let binary = '';
      for (let i = 0; i < uint8Array.length; i += chunkSize) {
        const slice = uint8Array.subarray(i, Math.min(i + chunkSize, uint8Array.length));
        binary += String.fromCharCode.apply(null, slice);
      }
      return btoa(binary);
    },

    async blobToBase64(blob) {
      if (blob && typeof blob.arrayBuffer === 'function') {
        const buf = await blob.arrayBuffer();
        return this.bytesToBase64(new Uint8Array(buf));
      }
      if (blob && typeof blob.textContent === 'string' && typeof TextEncoder !== 'undefined') {
        return this.bytesToBase64(new TextEncoder().encode(blob.textContent));
      }
      throw new Error('Невозможно прочитать содержимое файла для экспорта');
    }
  };

  /**
   * Нативная реализация транспорта ELM327 с тем же публичным контрактом, что у Elm327BLE.
   */
  class NativeElm327BLE {
    constructor() {
      this.isConnected = false;
      this.device = null;
      this.transportType = 'ble'; // 'ble' | 'spp' | 'wifi'
      this.onLog = null;
      this.onDisconnect = null;
      this.onStreamFrame = null;
      this.onStreamError = null;
      this.consecutiveZeroRxTimeouts = 0;
      this._userCancelled = false;
      this._connGen = 0;
      this._connectingGen = 0;
      this._listenersReady = false;
      this._listenerGen = 0;
      this._listenerHandles = [];
      this._sendQueue = Promise.resolve();
      this.state = (typeof global !== 'undefined' && global.ElmState) ? new global.ElmState() : null;
      this._ensurePluginListeners();
    }

    log(type, msg, meta = null) {
      if (this.onLog) this.onLog(type, msg, meta);
    }

    _ensurePluginListeners() {
      if (this._listenersReady || !M73Native.isNative()) return;
      this._listenersReady = true;
      const myListenerGen = ++this._listenerGen;

      const register = (eventName, fn) => {
        const handlePromise = M73Native.addListener(eventName, fn);
        if (handlePromise && typeof handlePromise.then === 'function') {
          handlePromise.then((h) => {
            if (!h) return;
            if (myListenerGen !== this._listenerGen) {
              if (typeof h.remove === 'function') {
                try { h.remove(); } catch (e) {}
              }
              return;
            }
            this._listenerHandles.push(h);
          }).catch(() => {});
        }
      };

      register('log', (ev) => {
        if (ev && ev.msg) {
          this.log(ev.type || 'info', ev.msg);
        }
      });

      register('disconnected', (ev) => {
        const explicit = Boolean(ev && ev.explicit);
        const evTransport = ev && ev.transport ? String(ev.transport) : '';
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
        if (this.state) this.state.reset(true);
        if (this.device && this.device.gatt) {
          this.device.gatt.connected = false;
        }
        if (!explicit && this.onDisconnect) {
          this.onDisconnect();
        }
      });

      register('pollFrame', (ev) => {
        if (!ev || !this.isConnected) return;
        this.consecutiveZeroRxTimeouts = 0;
        const resp = typeof ev.response === 'string' ? ev.response : '';
        const rttMs = typeof ev.rttMs === 'number' ? ev.rttMs : undefined;
        if (this.state && resp && this.state.isUnexpectedResetResponse('', resp)) {
          this.state.unexpectedResetCount += 1;
          this.state.resetBusState();
        }
        if (this.onStreamFrame) {
          this.onStreamFrame(ev);
        }
        this.log('rx', resp || '<пустой ответ>', rttMs !== undefined ? { rttMs, stream: true } : { stream: true });
      });

      register('pollError', (ev) => {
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
          this.log('rx', ev.rawResponse, typeof ev.rttMs === 'number' ? { rttMs: ev.rttMs, stream: true } : { stream: true });
        } else {
          this.log('warn', msg, { stream: true });
        }
        if (this.onStreamError) {
          this.onStreamError(ev);
        }
      });
    }

    destroyListeners() {
      this._listenerGen += 1;
      const handles = this._listenerHandles.slice();
      this._listenerHandles = [];
      this._listenersReady = false;
      for (const h of handles) {
        if (h && typeof h.remove === 'function') {
          try { h.remove(); } catch (e) {}
        }
      }
    }

    supportsPollingStream() {
      return this.transportType === 'ble' && M73Native.supportsPollingStream();
    }

    async startPollingStream(config) {
      if (!this.isConnected || this.transportType !== 'ble') return false;
      this._ensurePluginListeners();
      return M73Native.startPollingStream(config);
    }

    async stopPollingStream() {
      return M73Native.stopPollingStream();
    }

    async requestAndConnect() {
      this._ensurePluginListeners();
      this._userCancelled = false;
      const prevGen = this._connGen;

      if (!global.M73App || typeof global.M73App.pickNativeBleDevice !== 'function') {
        throw new Error('Диалог выбора нативного BLE-адаптера не инициализирован');
      }

      const selected = await global.M73App.pickNativeBleDevice(this);
      if (this._userCancelled || prevGen !== this._connGen) {
        const cancelErr = new Error('Подключение отменено пользователем');
        cancelErr.isCancelled = true;
        throw cancelErr;
      }
      if (!selected || (!selected.id && selected.transport !== 'wifi')) {
        const cancelErr = new Error('Поиск устройства отменен пользователем');
        cancelErr.isCancelled = true;
        throw cancelErr;
      }

      return this._connectTarget(selected, 12000);
    }

    async silentReconnect() {
      this._ensurePluginListeners();
      const target = (this.device && this.device.id)
        ? {
            id: this.device.id,
            name: this.device.name || 'OBD',
            transport: this.device.transport || this.transportType || 'ble',
            host: this.device.host || '',
            port: this.device.port || 0
          }
        : M73Native.getLastSavedDevice();

      if (!target || (!target.id && target.transport !== 'wifi')) {
        throw new Error('Адаптер ранее не выбирался, тихое подключение невозможно');
      }

      this._userCancelled = false;
      this.log('info', `Тихое переподключение (${(target.transport || 'ble').toUpperCase()}) к "${target.name}"...`);
      await this._connectTarget(target, 10000);
      return true;
    }

    async _connectById(deviceId, deviceName, timeoutMs) {
      return this._connectTarget({ transport: 'ble', id: deviceId, name: deviceName }, timeoutMs);
    }

    async _connectTarget(target, timeoutMs = 12000) {
      const kind = (target && (target.transport === 'spp' || target.transport === 'wifi')) ? target.transport : 'ble';
      const deviceId = (target && target.id) || (kind === 'wifi' ? `wifi:${target.host || '192.168.0.10'}:${target.port || 35000}` : '');
      const deviceName = (target && target.name) || (kind === 'wifi' ? `Wi-Fi ELM327 (${target.host || '192.168.0.10'})` : (kind === 'spp' ? 'ELM327 BT SPP' : 'ELM327 BLE'));

      const myGen = ++this._connGen;
      this._connectingGen = myGen;
      // Синхронно сбрасываем статус подключения ДО нативного connect() (нативный слой сразу закрывает старый порт)
      this.isConnected = false;
      this.transportType = kind;
      this.consecutiveZeroRxTimeouts = 0;
      if (this.state) this.state.reset(true);
      if (this.device && this.device.gatt) {
        this.device.gatt.connected = false;
      }
      if (kind === 'wifi') {
        this.log('info', `Подключение к Wi-Fi ELM327 (${target.host || '192.168.0.10'}:${target.port || 35000})...`);
      } else if (kind === 'spp') {
        this.log('info', `Подключение к BT Classic SPP "${deviceName}" (${deviceId})...`);
      } else {
        this.log('info', `Подключение к GATT серверу адаптера "${deviceName}"...`);
      }

      let info;
      try {
        if (kind === 'wifi') {
          info = await M73Native.connectWifi(target.host || '192.168.0.10', target.port || 35000, Math.min(timeoutMs, 10000));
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
          const cancelErr = new Error('Подключение отменено пользователем');
          cancelErr.isCancelled = true;
          throw cancelErr;
        }
        // Если не стартовала более новая попытка подключения и нет уже установленного нового соединения,
        // закрываем «осиротевший» нативный канал
        if (this._connectingGen === 0 && !this.isConnected) {
          await M73Native.disconnect();
        }
        throw new Error('Соединение разорвано во время подключения');
      }
      const finalId = (info && info.id) || deviceId;
      const finalName = (info && info.name) || deviceName;
      const finalHost = (info && info.host) || (target && target.host) || '';
      const finalPort = (info && info.port) || (target && target.port) || 0;
      this.transportType = (info && info.transport) || kind;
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

    send(command, timeoutMs = 1200) {
      const sendGen = this._connGen;
      if (!this.isConnected) {
        return Promise.reject(new Error('Адаптер не подключен'));
      }
      const run = () => this._sendImmediate(command, timeoutMs, sendGen);
      const task = this._sendQueue.then(run, run);
      this._sendQueue = task.catch(() => {});
      return task;
    }

    async _sendImmediate(command, timeoutMs, sendGen) {
      if (!this.isConnected || sendGen !== this._connGen) {
        throw new Error('Адаптер не подключен');
      }
      const trimmed = (command === null || command === undefined) ? '' : String(command).trim();
      this.log('tx', trimmed || '<CR>', { timeoutMs, writeMode: 'native' });
      try {
        const res = await M73Native.send(trimmed, timeoutMs);
        const resp = (res && typeof res.response === 'string') ? res.response : '';
        const rttMs = (res && typeof res.rttMs === 'number') ? res.rttMs : undefined;
        if (sendGen === this._connGen) {
          this.consecutiveZeroRxTimeouts = (res && typeof res.zeroRxTimeouts === 'number') ? res.zeroRxTimeouts : 0;
          if (this.state && trimmed) {
            this.state.updateFromCommand(trimmed, resp);
          }
        }
        // RawCommandLogger лениво экранирует переносы строк при отображении/экспорте —
        // избегаем regex-замены на каждом 150-символьном кадре горячего пути
        this.log('rx', resp || '<пустой ответ>', rttMs !== undefined ? { rttMs } : null);
        return resp;
      } catch (err) {
        const msg = (err && (err.message || err.code)) ? String(err.message || err.code) : String(err);
        const errCode = (err && err.code) ? String(err.code) : '';
        if (msg === 'BG_HANDOFF' || msg.includes('BG_HANDOFF') || errCode === 'BG_HANDOFF') {
          if (this.state && sendGen === this._connGen) {
            this.state.resetBusState();
          }
          const handoffErr = new Error('BG_HANDOFF');
          handoffErr.isBgHandoff = true;
          throw handoffErr;
        }
        const timeoutCodeMatch = errCode.match(/^TIMEOUT_(\d+)$/);
        if (timeoutCodeMatch || /Таймаут/i.test(msg)) {
          if (sendGen === this._connGen) {
            if (timeoutCodeMatch) {
              this.consecutiveZeroRxTimeouts = parseInt(timeoutCodeMatch[1], 10);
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

    async disconnect() {
      this._userCancelled = true;
      this._connectingGen = 0;
      this._connGen += 1;
      this.isConnected = false;
      this.consecutiveZeroRxTimeouts = 0;
      this._sendQueue = Promise.resolve();
      if (this.state) this.state.reset(true);
      if (this.device && this.device.gatt) {
        this.device.gatt.connected = false;
      }
      await M73Native.disconnect();
      this.log('info', 'Отключено от адаптера ELM327');
    }
  }

  global.M73Native = M73Native;
  global.NativeElm327BLE = NativeElm327BLE;
})(typeof window !== 'undefined' ? window : globalThis);
