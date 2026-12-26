/**
 * Драйвер скоростной связи с адаптером ELM327 по Bluetooth Low Energy (Web Bluetooth).
 * Полностью адаптирован под iOS (браузер Bluefy) и адаптер "OBD BLE" (PIC18F25K80 BT 5.1).
 */

import { ElmBusTracker } from '../core/elm-bus-tracker';
import {
  isOnlyPending78Response,
  MAX_PENDING78_EXTENSIONS,
  RESPONSE_PENDING_STATUS_TEXT,
  RESPONSE_PENDING_TIMEOUT_MS
} from './pending78';
import type {
  ElmCancelledError,
  ElmLogHandler,
  ElmLogLevel,
  ElmLogMeta,
  ElmStatusHandler,
  ElmTransport,
  TransportBusTrackerLike
} from './types';

/**
 * Безопасный размер фрагмента записи BLE (17 байт): предотвращает переполнение
 * приёмного UART-буфера недорогих адаптеров, сохраняя отправку коротких команд за 1 пакет.
 */
export const BLE_SAFE_WRITE_CHUNK_BYTES = 17;
export const BLE_WRITE_CHUNK_DELAY_MS = 15;

export function splitBleWriteChunks(
  data: Uint8Array,
  maxChunkBytes = BLE_SAFE_WRITE_CHUNK_BYTES
): Uint8Array[] {
  const limit = Math.max(1, Math.floor(maxChunkBytes));
  if (data.length <= limit) {
    return [data];
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < data.length; offset += limit) {
    chunks.push(data.subarray(offset, Math.min(offset + limit, data.length)));
  }
  return chunks;
}

export interface WebBleCandidateService {
  name: string;
  service: string;
  tx: string;
  rx: string;
}

export interface WebBluetoothCharacteristicProperties {
  write?: boolean;
  writeWithoutResponse?: boolean;
  notify?: boolean;
  indicate?: boolean;
}

export interface WebBluetoothCharacteristic {
  uuid?: string;
  value?: DataView | null;
  properties: WebBluetoothCharacteristicProperties;
  startNotifications(): Promise<WebBluetoothCharacteristic>;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValue?(value: BufferSource): Promise<void>;
}

export interface WebBluetoothService {
  uuid: string;
  getCharacteristic(uuid: string): Promise<WebBluetoothCharacteristic>;
  getCharacteristics(): Promise<WebBluetoothCharacteristic[]>;
}

export interface WebBluetoothGattServer {
  connected: boolean;
  connect(): Promise<WebBluetoothGattServer>;
  disconnect(): void | Promise<void>;
  getPrimaryService(uuid: string): Promise<WebBluetoothService>;
  getPrimaryServices(): Promise<WebBluetoothService[]>;
}

export interface WebBluetoothDevice {
  id?: string;
  name?: string | null;
  gatt?: WebBluetoothGattServer | null;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

interface WebBluetoothApi {
  requestDevice(options: {
    filters: Array<{ name?: string; namePrefix?: string }>;
    optionalServices?: string[];
  }): Promise<WebBluetoothDevice>;
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: WebBluetoothApi;
}

function getNavigatorBluetooth(): WebBluetoothApi | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as NavigatorWithBluetooth).bluetooth;
}

function createCancelError(message: string): ElmCancelledError {
  const err: ElmCancelledError = new Error(message);
  err.isCancelled = true;
  return err;
}

export class Elm327BLE implements ElmTransport {
  private static _CANDIDATE_SERVICES: WebBleCandidateService[] | null = null;

  device: WebBluetoothDevice | null = null;
  server: WebBluetoothGattServer | null = null;
  service: WebBluetoothService | null = null;
  txCharacteristic: WebBluetoothCharacteristic | null = null;
  rxCharacteristic: WebBluetoothCharacteristic | null = null;

  transportType: 'ble' = 'ble';
  isConnected = false;
  rxBuffer = '';
  activeResolver: ((resp: string) => void) | null = null;
  activeRejecter: ((err: unknown) => void) | null = null;
  commandTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  _needsResync = false;
  _lastUnsolicitedRxAt = 0;
  consecutiveZeroRxTimeouts = 0;
  interCommandDelayMs = 0;
  _lastCmdCompletedAt = 0;
  _connGen = 0;
  _userCancelled = false;
  _forceWriteWithResponse = false;
  _writeNoRespFailures = 0;
  _activeWritePromise: Promise<void> | null = null;
  _queue: Promise<unknown> = Promise.resolve(); // Последовательная очередь команд (Mutex)
  _queueDepth = 0;
  _lastWireCmd: string | null = null;

  _rxHandler: (event: Event) => void;
  _gattHandler: () => void;

  onLog: ElmLogHandler | null = null;
  onStatus: ElmStatusHandler | null = null;
  onDisconnect: (() => void) | null = null;
  _pending78Count = 0;
  _pending78Extended = false;
  _pending78SeenLen = 0;
  _activeTimeoutCallback: (() => void) | null = null;
  _activeCmdTimeoutMs = 1200;

  _decoder: TextDecoder;
  _encoder: TextEncoder;
  _encodedCmdCache: Map<string, Uint8Array>;
  state: TransportBusTrackerLike | null;

  constructor() {
    // Единые ссылки на обработчики: повторная регистрация одной и той же функции
    // браузером игнорируется, поэтому после переподключения пакеты не задваиваются
    this._rxHandler = (e) => this._onDataReceived(e);
    this._gattHandler = () => this._onGattDisconnected();

    // Реиспользуемые декодер/энкодер и кэш бинарных команд (Uint8Array) для устранения GC-пауз и микро-задержек TX/RX (v55.2)
    this._decoder = new TextDecoder('utf-8');
    this._encoder = new TextEncoder();
    this._encodedCmdCache = new Map<string, Uint8Array>();
    this.state = new ElmBusTracker();
  }

  _resetActiveState(rejectMsg: string | null, resetQueue = false): void {
    this._connGen++;
    this.isConnected = false;
    if (this.rxCharacteristic) {
      try {
        this.rxCharacteristic.removeEventListener('characteristicvaluechanged', this._rxHandler);
      } catch {
        // ignore listener removal errors
      }
    }
    this.service = null;
    this.txCharacteristic = null;
    this.rxCharacteristic = null;
    this.server = null;

    if (this.commandTimeoutTimer !== null) {
      clearTimeout(this.commandTimeoutTimer);
      this.commandTimeoutTimer = null;
    }
    const pendingReject = this.activeRejecter;
    this.activeResolver = null;
    this.activeRejecter = null;
    this._activeTimeoutCallback = null;
    this._pending78Count = 0;
    this._pending78Extended = false;
    this._pending78SeenLen = 0;
    this.rxBuffer = '';
    this._needsResync = false;
    this._lastUnsolicitedRxAt = 0;
    this.consecutiveZeroRxTimeouts = 0;
    this._forceWriteWithResponse = false;
    this._writeNoRespFailures = 0;
    this._activeWritePromise = null;
    this._lastWireCmd = null;
    if (this.state) this.state.reset(true);
    if (this._decoder) this._decoder.decode();
    if (pendingReject) {
      try {
        pendingReject(new Error(rejectMsg || 'Состояние BLE сброшено'));
      } catch {
        // ignore reject callback errors
      }
    }
    if (resetQueue) {
      this._queue = Promise.resolve();
      this._queueDepth = 0;
    }
  }

  _safeCloseGatt(device: WebBluetoothDevice | null): void {
    if (!device) return;
    try {
      device.removeEventListener('gattserverdisconnected', this._gattHandler);
    } catch {
      // ignore listener removal errors
    }
    try {
      if (device.gatt?.connected) {
        device.gatt.disconnect();
      }
    } catch {
      // ignore gatt disconnect errors
    }
  }

  _onGattDisconnected(): void {
    // Немедленно очищаем характеристики и отклоняем зависшую команду при обрыве GATT
    this._resetActiveState('Связь с адаптером потеряна', true);
    this.log('err', 'Связь с Bluetooth адаптером разорвана');
    if (this.onDisconnect) this.onDisconnect();
  }

  // 128-битные строковые UUID (строго требуется для iOS WebKit / Bluefy)
  static get CANDIDATE_SERVICES(): WebBleCandidateService[] {
    if (!Elm327BLE._CANDIDATE_SERVICES) {
      Elm327BLE._CANDIDATE_SERVICES = [
        // 1. Стандартный чип BLE (Vgate, Viecar, OBD BLE, PIC18F25K80)
        {
          name: 'FFF0 (Стандартный SPP BLE)',
          service: '0000fff0-0000-1000-8000-00805f9b34fb',
          tx: '0000fff2-0000-1000-8000-00805f9b34fb',
          rx: '0000fff1-0000-1000-8000-00805f9b34fb'
        },
        // 2. Альтернативный чип CC2541 / HM-10 (FFE0)
        {
          name: 'FFE0 (HM-10 / CC2541)',
          service: '0000ffe0-0000-1000-8000-00805f9b34fb',
          tx: '0000ffe1-0000-1000-8000-00805f9b34fb',
          rx: '0000ffe1-0000-1000-8000-00805f9b34fb'
        },
        // 3. Nordic UART Service
        {
          name: 'Nordic UART',
          service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
          tx: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
          rx: '6e400003-b5a3-f393-e0a9-e50e24dcca9e'
        },
        // 4. OBDLink / Carista
        {
          name: '18F0 (OBDLink)',
          service: '000018f0-0000-1000-8000-00805f9b34fb',
          tx: '00002af0-0000-1000-8000-00805f9b34fb',
          rx: '00002af1-0000-1000-8000-00805f9b34fb'
        }
      ];
    }
    return Elm327BLE._CANDIDATE_SERVICES;
  }

  log(type: ElmLogLevel, msg: string, meta: ElmLogMeta | null = null): void {
    if (this.onLog) this.onLog(type, msg, meta);
  }

  _connectGattWithTimeout(
    device: WebBluetoothDevice,
    timeoutMs = 9000,
    expectedGen = this._connGen
  ): Promise<WebBluetoothGattServer> {
    if (!device.gatt) {
      return Promise.reject(new Error('GATT недоступен на выбранном устройстве'));
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    const connectPromise = device.gatt.connect();
    // Защита от «зомби-подключения»: закрываем поздний gatt.connect(), если это всё ещё то же поколение,
    // устройство сменилось или пользователь явно отменил подключение
    connectPromise
      .then(() => {
        if (
          timedOut &&
          (expectedGen === this._connGen || device !== this.device || this._userCancelled)
        ) {
          this._safeCloseGatt(device);
        }
      })
      .catch(() => {});
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        if (expectedGen === this._connGen) {
          this._safeCloseGatt(device);
        }
        reject(
          new Error(`Таймаут подключения к GATT адаптера (${Math.round(timeoutMs / 1000)} с)`)
        );
      }, timeoutMs);
    });
    return Promise.race([connectPromise, timeoutPromise]).finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  _discoverSerialPortWithTimeout(
    server: WebBluetoothGattServer,
    timeoutMs = 8000,
    expectedGen = this._connGen
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    const discoverPromise = this._discoverSerialPort(server, expectedGen);
    discoverPromise
      .then(() => {
        if (timedOut && expectedGen === this._connGen) {
          this._resetActiveState('Таймаут открытия BLE-порта', true);
          this._safeCloseGatt(this.device);
        }
      })
      .catch(() => {});
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        if (expectedGen === this._connGen) {
          this._resetActiveState('Таймаут открытия BLE-порта', true);
          this._safeCloseGatt(this.device);
        }
        reject(
          new Error(`Таймаут открытия BLE-порта адаптера (${Math.round(timeoutMs / 1000)} с)`)
        );
      }, timeoutMs);
    });
    return Promise.race([discoverPromise, timeoutPromise]).finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  async _writePayload(
    txChar: WebBluetoothCharacteristic,
    data: Uint8Array,
    sendGen: number,
    trimmed: string,
    isSettled: (() => boolean) | null = null
  ): Promise<void> {
    const isAborted = (): boolean =>
      Boolean(
        isSettled?.() ||
          sendGen !== this._connGen ||
          !this.isConnected ||
          this.txCharacteristic !== txChar
      );
    const props = txChar.properties;
    const supportsWriteWithResp = Boolean(
      (!props || props.write) &&
        (typeof txChar.writeValueWithResponse === 'function' ||
          typeof txChar.writeValue === 'function')
    );
    const canWriteNoResp =
      !this._forceWriteWithResponse &&
      Boolean(props?.writeWithoutResponse && txChar.writeValueWithoutResponse);
    const writeWithResp = (chunk: Uint8Array): Promise<void> => {
      if (typeof txChar.writeValueWithResponse === 'function') {
        return txChar.writeValueWithResponse(chunk as BufferSource);
      }
      if (typeof txChar.writeValue === 'function') {
        return txChar.writeValue(chunk as BufferSource);
      }
      return Promise.reject(new Error('Характеристика TX не поддерживает запись'));
    };
    const writeChunk = (chunk: Uint8Array): Promise<void> => {
      if (isAborted()) {
        return Promise.reject(new Error('Команда отменена или адаптер не подключен'));
      }
      if (canWriteNoResp && !this._forceWriteWithResponse && txChar.writeValueWithoutResponse) {
        return txChar.writeValueWithoutResponse(chunk as BufferSource).then(
          () => {
            this._writeNoRespFailures = 0;
          },
          (err: unknown) => {
            if (isAborted()) {
              return Promise.reject(new Error('Команда отменена или адаптер не подключен'));
            }
            if (!supportsWriteWithResp) {
              // Характеристика поддерживает только writeWithoutResponse — fallback на writeWithResponse сломает TX
              return Promise.reject(err);
            }
            const errObj = err as { name?: unknown } | null;
            const errName = typeof errObj?.name === 'string' ? errObj.name : '';
            const permanentUnsupported =
              errName === 'NotSupportedError' ||
              errName === 'NotAllowedError' ||
              errName === 'TypeError';
            this._writeNoRespFailures++;
            if (permanentUnsupported || this._writeNoRespFailures >= 3) {
              // Кэшируем переключение на writeWithResponse только при неподдерживаемости или 3 сбоях подряд
              this._forceWriteWithResponse = true;
              this.log(
                'warn',
                `Переключение на writeWithResponse (кэшировано для сессии, ${permanentUnsupported ? errName : `сбоев: ${this._writeNoRespFailures}`}) на команде ${trimmed}`,
                { cmd: trimmed, gen: sendGen }
              );
            } else {
              this.log(
                'warn',
                `Разовый сбой writeWithoutResponse (#${this._writeNoRespFailures}) на ${trimmed}, fallback writeWithResponse`,
                { cmd: trimmed, gen: sendGen }
              );
            }
            return writeWithResp(chunk);
          }
        );
      }
      return writeWithResp(chunk);
    };

    // Быстрый путь без накладных расходов для всех штатных коротких команд (<= 17 байт)
    if (data.length <= BLE_SAFE_WRITE_CHUNK_BYTES) {
      return writeChunk(data);
    }

    // Последовательная фрагментация длинных команд (> 17 байт) для защиты буфера адаптера
    const chunks = splitBleWriteChunks(data, BLE_SAFE_WRITE_CHUNK_BYTES);
    for (let i = 0; i < chunks.length; i++) {
      if (isAborted()) {
        throw new Error('Команда отменена или адаптер не подключен');
      }
      await writeChunk(chunks[i]);
      if (i + 1 < chunks.length) {
        await new Promise<void>((r) => setTimeout(r, BLE_WRITE_CHUNK_DELAY_MS));
        if (isAborted()) {
          throw new Error('Команда отменена или адаптер не подключен');
        }
      }
    }
  }

  /**
   * Запуск системного окна iOS для подключения к "OBD BLE"
   */
  async requestAndConnect(): Promise<void> {
    const bluetooth = getNavigatorBluetooth();
    if (!bluetooth) {
      throw new Error(
        'Web Bluetooth не поддерживается. Откройте страницу в приложении Bluefy на iOS!'
      );
    }

    this._userCancelled = false;
    const prevGen = this._connGen;
    this.log('info', 'Поиск адаптера "OBD BLE"...');

    // Только строковые 128-битные UUID (исправляет ошибку Bluefy: "Request payload could not be parsed")
    const optionalServices = Elm327BLE.CANDIDATE_SERVICES.map((c) => c.service);

    let selectedDevice: WebBluetoothDevice | null = null;
    try {
      // Ищем адаптер "OBD BLE" или любые устройства с диагностическими префиксами
      selectedDevice = await bluetooth.requestDevice({
        filters: [
          { name: 'OBD BLE' },
          { namePrefix: 'OBD' },
          { namePrefix: 'OBDII' },
          { namePrefix: 'IOS' },
          { namePrefix: 'Viecar' },
          { namePrefix: 'VIECAR' },
          { namePrefix: 'V-LINK' },
          { namePrefix: 'vLinker' },
          { namePrefix: 'VLINKER' },
          { namePrefix: 'Veepeak' },
          { namePrefix: 'VEEPEAK' },
          { namePrefix: 'Vgate' },
          { namePrefix: 'VGATE' },
          { namePrefix: 'ELM' },
          { namePrefix: 'iCar' },
          { namePrefix: 'ICAR' },
          { namePrefix: 'KONNWEI' },
          { namePrefix: 'CARISTA' },
          { namePrefix: 'Android' },
          { namePrefix: 'ANDROID' },
          { namePrefix: 'K-Line' },
          { namePrefix: 'K-LINE' },
          { namePrefix: 'BT05' },
          { namePrefix: 'MLT-BT05' },
          { namePrefix: 'JDY-' },
          { namePrefix: 'AT-09' },
          { namePrefix: 'BLE' },
          { namePrefix: 'V1.5' }
        ],
        optionalServices
      });
    } catch (err) {
      const errObj = err as { name?: unknown; message?: unknown } | null;
      const msg = typeof errObj?.message === 'string' ? errObj.message : '';
      const isUserCancel =
        !err ||
        errObj?.name === 'NotFoundError' ||
        errObj?.name === 'AbortError' ||
        /cancel|dismiss|closed|user|chosen/i.test(msg);
      if (isUserCancel) {
        this.log('info', 'Окно выбора адаптера закрыто');
        throw createCancelError('Поиск устройства отменен пользователем');
      }
      this.log('err', `Ошибка Bluetooth: ${msg || String(err)}`);
      throw err;
    }

    if (this._userCancelled || prevGen !== this._connGen) {
      try {
        if (selectedDevice?.gatt?.connected) {
          await selectedDevice.gatt.disconnect();
        }
      } catch {
        // ignore disconnect errors
      }
      throw createCancelError('Подключение отменено пользователем');
    }

    if (!selectedDevice) {
      throw createCancelError('Адаптер не выбран');
    }

    if (this.device && this.device !== selectedDevice) {
      try {
        this.device.removeEventListener('gattserverdisconnected', this._gattHandler);
      } catch {
        // ignore listener removal errors
      }
      this._safeCloseGatt(this.device);
    }
    this._resetActiveState(null, true);
    const connectGen = this._connGen;
    this.device = selectedDevice;

    this.log('info', `Выбран адаптер: ${this.device.name || 'Безымянный'}`);

    this.device.addEventListener('gattserverdisconnected', this._gattHandler);

    this.log('info', 'Подключение к GATT серверу адаптера...');
    const server = await this._connectGattWithTimeout(this.device, 9000, connectGen);

    if (connectGen !== this._connGen) {
      if (selectedDevice !== this.device || this._userCancelled) {
        this._safeCloseGatt(selectedDevice);
      }
      if (this._userCancelled) {
        throw createCancelError('Подключение отменено пользователем');
      }
      throw new Error('Разрыв Bluetooth соединения при подключении к адаптеру');
    }
    this.server = server;

    try {
      await this._discoverSerialPortWithTimeout(server, 8000, connectGen);
    } catch (discErr) {
      if (connectGen === this._connGen) {
        this._resetActiveState('Ошибка открытия BLE-порта', true);
        this._safeCloseGatt(this.device);
      }
      throw discErr;
    }

    if (connectGen !== this._connGen) {
      if (selectedDevice !== this.device || this._userCancelled) {
        this._safeCloseGatt(selectedDevice);
      }
      if (this._userCancelled) {
        throw createCancelError('Подключение отменено пользователем');
      }
      throw new Error('Разрыв Bluetooth соединения во время открытия BLE-порта');
    }

    this.isConnected = true;
    this.log('info', 'Порт BLE успешно открыт и готов к работе!');
  }

  /**
   * Тихое переподключение к уже авторизованному адаптеру без показа окна выбора устройства iOS.
   * Позволяет мгновенно восстанавливать связь после сворачивания браузера (музыка, навигатор).
   */
  async silentReconnect(): Promise<boolean> {
    if (!this.device) {
      throw new Error('Адаптер ранее не выбирался, тихое подключение невозможно');
    }

    this._userCancelled = false;
    this.log('info', `Тихое переподключение к "${this.device.name || 'OBD BLE'}"...`);

    // Немедленно блокируем отправку новых команд, повышаем поколение соединения и очищаем очередь
    this._resetActiveState('Переподключение', true);
    const reconnectGen = this._connGen;

    // Отключаем обработчик обрыва до принудительного закрытия GATT, чтобы не плодить ложные события
    try {
      this.device.removeEventListener('gattserverdisconnected', this._gattHandler);
    } catch {
      // ignore listener removal errors
    }

    // Если GATT числился подключенным, производим аккуратный дисконнект и даём чипу BLE паузу 250 мс на рекламу
    try {
      if (this.device.gatt?.connected) {
        await this.device.gatt.disconnect();
        await new Promise<void>((r) => setTimeout(r, 250));
      }
    } catch {
      // ignore gatt disconnect errors
    }

    if (reconnectGen !== this._connGen) {
      throw new Error('Переподключение прервано');
    }

    // Гарантируем регистрацию обработчика разрыва связи для нового соединения
    this.device.addEventListener('gattserverdisconnected', this._gattHandler);

    this.log('info', 'Подключение к GATT серверу адаптера...');
    const targetDevice = this.device;
    const server = await this._connectGattWithTimeout(targetDevice, 9000, reconnectGen);

    if (reconnectGen !== this._connGen) {
      if (this._userCancelled || targetDevice !== this.device) {
        this._safeCloseGatt(targetDevice);
      }
      throw new Error('Переподключение прервано');
    }
    this.server = server;

    try {
      await this._discoverSerialPortWithTimeout(server, 8000, reconnectGen);
    } catch (discErr) {
      if (reconnectGen === this._connGen) {
        this._resetActiveState('Ошибка открытия BLE-порта', true);
        this._safeCloseGatt(targetDevice);
      }
      throw discErr;
    }

    if (reconnectGen !== this._connGen) {
      if (this._userCancelled || targetDevice !== this.device) {
        this._safeCloseGatt(targetDevice);
      }
      throw new Error('Переподключение прервано');
    }

    this.isConnected = true;
    this.log('info', 'Порт BLE успешно переподключен!');
    return true;
  }

  /**
   * Перебор профилей BLE для нахождения портов TX/RX (строго по локальному server и expectedGen)
   */
  async _discoverSerialPort(
    server: WebBluetoothGattServer | null = this.server,
    expectedGen = this._connGen
  ): Promise<void> {
    const ensureCurrent = (): WebBluetoothGattServer => {
      if (expectedGen !== this._connGen || !server) {
        throw new Error('Соединение устарело');
      }
      return server;
    };
    const activeServer = ensureCurrent();

    for (const candidate of Elm327BLE.CANDIDATE_SERVICES) {
      ensureCurrent();
      try {
        const service = await activeServer.getPrimaryService(candidate.service);
        ensureCurrent();
        const rxChar = await service.getCharacteristic(candidate.rx);
        ensureCurrent();
        const txChar =
          candidate.tx === candidate.rx ? rxChar : await service.getCharacteristic(candidate.tx);
        ensureCurrent();

        // Включаем уведомления от ELM до фиксации ссылок характеристик
        await rxChar.startNotifications();
        ensureCurrent();
        rxChar.addEventListener('characteristicvaluechanged', this._rxHandler);

        this.service = service;
        this.rxCharacteristic = rxChar;
        this.txCharacteristic = txChar;

        this.log('info', `Определен тип порта: ${candidate.name}`);
        return;
      } catch (e) {
        if (expectedGen !== this._connGen) throw e;
        // Пробуем следующий сервис
      }
    }

    // Если стандартные не подошли, пробуем получить все сервисы устройства
    // (пропускаем системные профили 1800/1801/180a/180f и изолируем ошибки каждого сервиса)
    const IGNORED_SERVICE_PREFIXES = ['00001800', '00001801', '0000180a', '0000180f'];
    try {
      ensureCurrent();
      const services = await activeServer.getPrimaryServices();
      ensureCurrent();
      for (const s of services) {
        ensureCurrent();
        const uuidLower = String(s.uuid || '').toLowerCase();
        if (IGNORED_SERVICE_PREFIXES.some((p) => uuidLower.startsWith(p))) continue;
        try {
          const chars = await s.getCharacteristics();
          ensureCurrent();
          let rx: WebBluetoothCharacteristic | null = null;
          let tx: WebBluetoothCharacteristic | null = null;
          for (const c of chars) {
            if (!rx && (c.properties.notify || c.properties.indicate)) rx = c;
            if (!tx && (c.properties.write || c.properties.writeWithoutResponse)) tx = c;
          }
          if (rx && tx) {
            await rx.startNotifications();
            ensureCurrent();
            rx.addEventListener('characteristicvaluechanged', this._rxHandler);
            this.service = s;
            this.rxCharacteristic = rx;
            this.txCharacteristic = tx;
            this.log('info', `Автоматически подобран порт в сервисе ${s.uuid}`);
            return;
          }
        } catch (serviceErr) {
          if (expectedGen !== this._connGen) throw serviceErr;
          // Пропускаем неподходящий сервис и пробуем следующий
        }
      }
    } catch (e) {
      if (expectedGen !== this._connGen) throw e;
    }

    throw new Error('Не удалось найти последовательный порт (SPP/UART) на адаптере');
  }

  _extendTimeoutForPending78(reason: 'before_prompt' | 'after_prompt'): boolean {
    if (!this._activeTimeoutCallback || this._pending78Count >= MAX_PENDING78_EXTENSIONS) {
      return false;
    }
    this._pending78Count++;
    this._pending78Extended = true;
    this._activeCmdTimeoutMs = RESPONSE_PENDING_TIMEOUT_MS;
    if (this.commandTimeoutTimer !== null) {
      clearTimeout(this.commandTimeoutTimer);
    }
    this.commandTimeoutTimer = setTimeout(this._activeTimeoutCallback, RESPONSE_PENDING_TIMEOUT_MS);
    this.log(
      'info',
      `ЭБУ принял запрос (7F xx 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс (${reason === 'after_prompt' ? 'после >' : 'до >'})...`,
      { gen: this._connGen, pending78: true }
    );
    this.onStatus?.(RESPONSE_PENDING_STATUS_TEXT, 'info');
    return true;
  }

  _onDataReceived(event: Event): void {
    const target = event?.target as WebBluetoothCharacteristic | null | undefined;
    if (this.rxCharacteristic && target && target !== this.rxCharacteristic && 'uuid' in target) {
      return;
    }
    this.consecutiveZeroRxTimeouts = 0;
    const value = target?.value;
    if (!value) return;
    if (!this.activeResolver) {
      this._lastUnsolicitedRxAt = performance.now();
      this.rxBuffer = '';
      try {
        const stray = this._decoder
          .decode(value)
          .replace(/[\r\n]+/g, ' ↵ ')
          .trim();
        if (stray) {
          this.log('warn', `UNSOLICITED_RX: ${stray}`, { gen: this._connGen, unsolicited: true });
        }
      } catch {
        // ignore decode errors on unsolicited RX
      }
      return;
    }
    const chunk = this._decoder.decode(value, { stream: true });

    this.rxBuffer += chunk;
    if (this.rxBuffer.length > 65536) {
      this.rxBuffer = this.rxBuffer.slice(-32768);
    }

    if (this.rxBuffer.indexOf('>') === -1) {
      if (this.rxBuffer.length <= 256) {
        const compactLen = this.rxBuffer.replace(/[\s\r\n]/g, '').length;
        if (compactLen > this._pending78SeenLen && isOnlyPending78Response(this.rxBuffer)) {
          if (this._extendTimeoutForPending78('before_prompt')) {
            this._pending78SeenLen = compactLen;
          }
        }
      }
      return;
    }

    while (this.rxBuffer.indexOf('>') !== -1) {
      const firstGt = this.rxBuffer.indexOf('>');
      const fullResponse = this.rxBuffer.slice(0, firstGt).trim();
      const remainder = this.rxBuffer.slice(firstGt + 1);

      // Если ELM вернул отдельный кадр 7F xx 78 без финальных данных — продлеваем ожидание до 5000 мс
      if (isOnlyPending78Response(fullResponse)) {
        let extended = false;
        if (this._pending78Extended) {
          if (this._activeTimeoutCallback) {
            if (this.commandTimeoutTimer !== null) {
              clearTimeout(this.commandTimeoutTimer);
            }
            this._activeCmdTimeoutMs = RESPONSE_PENDING_TIMEOUT_MS;
            this.commandTimeoutTimer = setTimeout(
              this._activeTimeoutCallback,
              RESPONSE_PENDING_TIMEOUT_MS
            );
          }
          extended = true;
        } else {
          extended = this._extendTimeoutForPending78('after_prompt');
        }
        if (extended) {
          this._pending78Extended = false;
          this._pending78SeenLen = 0;
          this.rxBuffer = remainder;
          continue;
        }
      }

      if (this.commandTimeoutTimer !== null) {
        clearTimeout(this.commandTimeoutTimer);
        this.commandTimeoutTimer = null;
      }

      this.rxBuffer = '';
      if (this._decoder) this._decoder.decode();

      if (this.activeResolver) {
        const resolve = this.activeResolver;
        this.activeResolver = null;
        this.activeRejecter = null;
        this._activeTimeoutCallback = null;
        this._pending78Count = 0;
        this._pending78Extended = false;
        this._pending78SeenLen = 0;
        resolve(fullResponse);
      }
      return;
    }
  }

  _dispatchCommandNow(command: unknown, timeoutMs: number, sendGen: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const txChar = this.txCharacteristic;
      if (sendGen !== this._connGen || !this.isConnected || !txChar) {
        reject(new Error('Адаптер не подключен'));
        return;
      }

      this.rxBuffer = '';
      if (this._decoder) this._decoder.decode();

      const trimmed =
        command === null || command === undefined
          ? ''
          : typeof command === 'string'
            ? command.trim()
            : String(command).trim();
      const cacheKey = trimmed;
      let data = this._encodedCmdCache.get(cacheKey);
      if (!data) {
        data = this._encoder.encode(`${trimmed}\r`);
        if (this._encodedCmdCache.size < 64) {
          this._encodedCmdCache.set(cacheKey, data);
        }
      }

      const txMono = performance.now();
      let settled = false;
      this._pending78Count = 0;
      this._pending78Extended = false;
      this._pending78SeenLen = 0;
      this._activeCmdTimeoutMs = timeoutMs;
      this.activeResolver = (resp: string) => {
        if (settled) return;
        settled = true;
        this._activeTimeoutCallback = null;
        this._pending78Count = 0;
        this._pending78Extended = false;
        this._pending78SeenLen = 0;
        this._lastCmdCompletedAt = performance.now();
        const rttMs = Math.round(this._lastCmdCompletedAt - txMono);
        if (this.state && trimmed) {
          this.state.updateFromCommand(trimmed, resp);
        }
        // Сначала пробуждаем конвейер опроса (Request Pipelining), затем логируем в терминал
        resolve(resp);
        this.log('rx', resp, { cmd: trimmed || '<CR>', rttMs, gen: sendGen });
      };
      this.activeRejecter = (err: unknown) => {
        if (settled) return;
        settled = true;
        this._activeTimeoutCallback = null;
        this._pending78Count = 0;
        this._pending78Extended = false;
        this._pending78SeenLen = 0;
        reject(err);
      };

      const onTimeout = () => {
        if (settled) return;
        settled = true;
        const effectiveTimeoutMs = this._activeCmdTimeoutMs;
        const rttMs = Math.round(performance.now() - txMono);
        const partial = this.rxBuffer;
        this.rxBuffer = '';
        this._needsResync = true;
        this._lastWireCmd = null;
        if (this._decoder) this._decoder.decode();
        this.activeResolver = null;
        this.activeRejecter = null;
        this._activeTimeoutCallback = null;
        this._pending78Count = 0;
        this._pending78Extended = false;
        this._pending78SeenLen = 0;
        const partialNote = partial ? ` | partial=${JSON.stringify(partial)}` : '';
        const isBgHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (isBgHidden) {
          this.log(
            'warn',
            `Кадр ${trimmed || '<CR>'} прерван уходом в фон (${effectiveTimeoutMs}мс)${partialNote}`,
            {
              cmd: trimmed || '<CR>',
              rttMs,
              timeoutMs: effectiveTimeoutMs,
              gen: sendGen,
              bgInterrupted: true
            }
          );
        } else {
          if (!partial) {
            this.consecutiveZeroRxTimeouts++;
          } else {
            this.consecutiveZeroRxTimeouts = 0;
          }
          this.log(
            'err',
            `Таймаут команды ${trimmed || '<CR>'} (${effectiveTimeoutMs}мс)${partialNote}`,
            {
              cmd: trimmed || '<CR>',
              rttMs,
              timeoutMs: effectiveTimeoutMs,
              gen: sendGen,
              isTimeout: true
            }
          );
        }
        reject(new Error(`Timeout: ${trimmed || '<CR>'}. Ответ: ${partial}`));
      };
      this._activeTimeoutCallback = onTimeout;
      this.commandTimeoutTimer = setTimeout(onTimeout, timeoutMs);

      if (trimmed) {
        this._lastWireCmd = trimmed;
      }

      // Проверяем РЕАЛЬНУЮ поддержку writeWithoutResponse характеристикой GATT,
      // с безопасной фрагментацией длинных команд (>17 байт) и приоритетом writeValueWithResponse.
      const props = txChar.properties;
      const canWriteNoResp =
        !this._forceWriteWithResponse &&
        Boolean(props?.writeWithoutResponse && txChar.writeValueWithoutResponse);
      const writePromise = this._writePayload(
        txChar,
        data,
        sendGen,
        trimmed || '<CR>',
        () => settled
      );
      const trackedWrite = writePromise
        .catch(() => {})
        .finally(() => {
          if (this._activeWritePromise === trackedWrite) {
            this._activeWritePromise = null;
          }
        });
      this._activeWritePromise = trackedWrite;

      this.log('tx', trimmed || '<CR>', {
        timeoutMs,
        writeMode: canWriteNoResp ? 'noResp' : 'resp',
        gen: sendGen
      });

      writePromise.catch((err: unknown) => {
        if (settled) return;
        settled = true;
        if (this.commandTimeoutTimer !== null) {
          clearTimeout(this.commandTimeoutTimer);
          this.commandTimeoutTimer = null;
        }
        this.rxBuffer = '';
        if (this._decoder) this._decoder.decode();
        this._needsResync = true;
        this._lastWireCmd = null;
        this.activeResolver = null;
        this.activeRejecter = null;
        this._activeTimeoutCallback = null;
        this._pending78Count = 0;
        this._pending78Extended = false;
        this._pending78SeenLen = 0;
        const rttMs = Math.round(performance.now() - txMono);
        const errObj = err as { message?: unknown } | null;
        this.log(
          'err',
          `Ошибка BLE записи ${trimmed || '<CR>'}: ${typeof errObj?.message === 'string' ? errObj.message : String(err)}`,
          { cmd: trimmed || '<CR>', rttMs, gen: sendGen }
        );
        reject(err);
      });
    });
  }

  send(command: string, timeoutMs = 1200): Promise<string> {
    if (!this.isConnected || !this.txCharacteristic) {
      return Promise.reject(new Error('Адаптер не подключен'));
    }

    const sendGen = this._connGen;

    // Fast-path без лишних микротасков очереди, когда шина BLE свободна и resync/пауза не требуются
    if (
      this._queueDepth === 0 &&
      !this._activeWritePromise &&
      !this._needsResync &&
      !(this.interCommandDelayMs > 0)
    ) {
      this._queueDepth = 1;
      const taskPromise = this._dispatchCommandNow(command, timeoutMs, sendGen);
      const tail = taskPromise.then(
        () => {
          if (sendGen === this._connGen && this._queueDepth > 0) this._queueDepth--;
        },
        () => {
          if (sendGen === this._connGen && this._queueDepth > 0) this._queueDepth--;
        }
      );
      this._queue = tail;
      return taskPromise;
    }

    // Последовательная очередь (Mutex) при занятой шине или активном resync
    const run = async (): Promise<string> => {
      if (sendGen !== this._connGen || !this.isConnected || !this.txCharacteristic) {
        throw new Error('Адаптер не подключен');
      }

      // Не допускаем параллельной BLE-записи, если предыдущая команда истекла по таймауту, пока writePromise ещё в полёте
      if (this._activeWritePromise) {
        let waitTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            this._activeWritePromise,
            new Promise<void>((r) => {
              waitTimer = setTimeout(r, 800);
            })
          ]);
        } finally {
          if (waitTimer !== null) clearTimeout(waitTimer);
        }
        if (sendGen !== this._connGen || !this.isConnected || !this.txCharacteristic) {
          throw new Error('Адаптер не подключен');
        }
      }

      // Если предыдущая команда завершилась по таймауту или сбою записи —
      // выдерживаем адаптивную паузу тишины (220 мс, с продлением до 450 мс при поступающих хвостах RX)
      // при закрытом activeResolver, чтобы запоздавшие пакеты BLE от старой команды не сдвинули очередь
      if (this._needsResync) {
        this._needsResync = false;
        this._lastWireCmd = null;
        this.rxBuffer = '';
        if (this._decoder) this._decoder.decode();
        const resyncStart = performance.now();
        this.log('warn', 'BLE resync pause 220ms (сброс запоздавших пакетов)', {
          gen: sendGen,
          resync: true
        });
        await new Promise<void>((r) => setTimeout(r, 220));
        while (
          sendGen === this._connGen &&
          this.isConnected &&
          this._lastUnsolicitedRxAt > resyncStart &&
          performance.now() - this._lastUnsolicitedRxAt < 100 &&
          performance.now() - resyncStart < 450
        ) {
          await new Promise<void>((r) => setTimeout(r, 60));
        }
        if (sendGen !== this._connGen || !this.isConnected || !this.txCharacteristic) {
          throw new Error('Адаптер не подключен');
        }
        this.rxBuffer = '';
        if (this._decoder) this._decoder.decode();
      }

      if (this.interCommandDelayMs > 0 && this._lastCmdCompletedAt > 0) {
        const remainingDelay =
          this.interCommandDelayMs - (performance.now() - this._lastCmdCompletedAt);
        if (remainingDelay > 0) {
          await new Promise<void>((r) => setTimeout(r, remainingDelay));
          if (sendGen !== this._connGen || !this.isConnected || !this.txCharacteristic) {
            throw new Error('Адаптер не подключен');
          }
        }
      }

      return this._dispatchCommandNow(command, timeoutMs, sendGen);
    };

    this._queueDepth++;
    const taskPromise = this._queue.then(run, run);
    this._queue = taskPromise.then(
      () => {
        if (sendGen === this._connGen && this._queueDepth > 0) this._queueDepth--;
      },
      () => {
        if (sendGen === this._connGen && this._queueDepth > 0) this._queueDepth--;
      }
    );
    return taskPromise;
  }

  async disconnect(): Promise<void> {
    // Сбрасываем статус и поколение соединения до асинхронного disconnect(),
    // чтобы ни один ожидающий send() не проскочил поверх закрытия/нового коннекта
    this._userCancelled = true;
    this._resetActiveState('Соединение с адаптером разорвано', true);

    if (this.device) {
      try {
        this.device.removeEventListener('gattserverdisconnected', this._gattHandler);
      } catch {
        // ignore listener removal errors
      }
      if (this.device.gatt?.connected) {
        try {
          await this.device.gatt.disconnect();
        } catch {
          // ignore gatt disconnect errors
        }
      }
    }
  }
}
