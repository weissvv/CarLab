/**
 * Реактивный стор среза подключения: выбор нативного адаптера (BLE / BT Classic SPP / Wi-Fi TCP),
 * бейдж ошибок на доке и автоскрытие дока.
 */

import { batch, computed, signal } from '@preact/signals';
import {
  classifyBluetoothDevice,
  getDeviceSortRank,
  runAdapterAutoDetect
} from '../../core/adapter-detector';
import {
  DEFAULT_ELM_OPTIONS,
  type ElmConnectionOptions,
  loadElmOptions,
  normalizeElmOptions,
  resetActiveElmOptions,
  saveElmOptions,
  setActiveElmOptions
} from '../../core/elm-options';
import { closeModal, isModalOpen, openConfirm, openModal, showToast } from '../../state/modals';
import {
  activeTab,
  connectionState,
  isConnected,
  isNativeApp,
  linkHealth,
  resolveActiveTransport,
  setActiveTransport,
  statusBanner
} from '../../state/session';
import {
  M73Native,
  type NativeConnectTarget,
  type NativeTransportKind
} from '../../transports/native-bridge';
import { type ConnectionHost, resetPwaUpdaterState } from './pwa-updater';

export type { ConnectionHost };

const WIFI_ADDR_STORAGE_KEY = 'carlab_wifi_elm_addr';

export interface ScannedBleDevice {
  id: string;
  name: string;
  rssi: number;
  matchedService: boolean;
}

export interface BondedSppDevice {
  id: string;
  name: string;
  transport: 'spp';
}

export const pickerTransport = signal<NativeTransportKind>('ble');
export const pickerShowAllBle = signal<boolean>(false);
export const pickerScanning = signal<boolean>(false);
export const pickerAutoDetecting = signal<boolean>(false);
export const pickerStatusText = signal<string>('Поиск адаптеров Bluetooth...');
export const scannedBleDevices = signal<ScannedBleDevice[]>([]);
export const bondedSppDevices = signal<BondedSppDevice[]>([]);
export const wifiHost = signal<string>('192.168.0.10');
export const wifiPort = signal<string>('35000');
export const pickerErrorText = signal<string>('');

export const dockDtcBadgeCount = signal<number>(0);
export const dockHidden = signal<boolean>(false);
export const elmOptions = signal<ElmConnectionOptions>({ ...DEFAULT_ELM_OPTIONS });
export const elmOptionsExpanded = signal<boolean>(false);

export const isAdapterPickerOpen = computed<boolean>(() => isModalOpen('bleDevice'));

export const connectButtonLabel = computed<string>(() => {
  const st = connectionState.value;
  if (st === 'connected') return 'Отключить';
  if (st === 'connecting' || st === 'reconnecting' || st === 'paused_bg') return 'Отмена';
  return 'Подключить';
});

export const ECU_SILENT_STATUS_TEXT = 'Нет ответа от автомобиля (проверьте зажигание)';
export const ADAPTER_SILENT_STATUS_TEXT = 'Адаптер ELM327 не отвечает (проверьте подключение)';

export type ConnectionLinkStatusKind =
  'disconnected' | 'reconnecting' | 'ok' | 'ecu_silent' | 'adapter_silent';

export interface ConnectionLinkStatusView {
  kind: ConnectionLinkStatusKind;
  indicatorClass: string;
  indicatorTitle: string;
  statusText: string;
  bannerLevel: 'normal' | 'info' | 'warn' | 'danger';
  bannerVisible: boolean;
  bannerText: string;
}

export const connectionLinkStatus = computed<ConnectionLinkStatusView>(() => {
  const conn = connectionState.value;
  const health = linkHealth.value;
  const connected = isConnected.value;
  const banner = statusBanner.value;

  const isAdapterSilent = connected && (health === 'adapter_silent' || banner.level === 'danger');
  const isEcuSilent =
    !isAdapterSilent && connected && (health === 'ecu_silent' || banner.level === 'warn');

  if (isAdapterSilent) {
    const text = banner.text || ADAPTER_SILENT_STATUS_TEXT;
    return {
      kind: 'adapter_silent',
      indicatorClass: 'status-pulse adapter-silent',
      indicatorTitle: ADAPTER_SILENT_STATUS_TEXT,
      statusText: text,
      bannerLevel: 'danger',
      bannerVisible: true,
      bannerText: banner.visible && banner.text ? banner.text : ADAPTER_SILENT_STATUS_TEXT
    };
  }

  if (isEcuSilent) {
    const text = banner.text || ECU_SILENT_STATUS_TEXT;
    return {
      kind: 'ecu_silent',
      indicatorClass: 'status-pulse ecu-silent',
      indicatorTitle: ECU_SILENT_STATUS_TEXT,
      statusText: text,
      bannerLevel: 'warn',
      bannerVisible: true,
      bannerText: banner.visible && banner.text ? banner.text : ECU_SILENT_STATUS_TEXT
    };
  }

  if (conn === 'connected') {
    return {
      kind: 'ok',
      indicatorClass: banner.level === 'normal' ? 'status-pulse connected' : 'status-pulse',
      indicatorTitle: 'Связь с автомобилем активна',
      statusText: banner.text || 'Подключено к автомобилю',
      bannerLevel: banner.level,
      bannerVisible: banner.visible,
      bannerText: banner.visible ? banner.text : ''
    };
  }

  if (conn === 'reconnecting' || conn === 'paused_bg') {
    return {
      kind: 'reconnecting',
      indicatorClass: 'status-pulse reconnecting',
      indicatorTitle: 'Восстановление связи...',
      statusText: banner.text || 'Восстановление связи...',
      bannerLevel: banner.level,
      bannerVisible: banner.visible,
      bannerText: banner.visible ? banner.text : ''
    };
  }

  return {
    kind: 'disconnected',
    indicatorClass: 'status-pulse',
    indicatorTitle: 'Не подключено',
    statusText: banner.text || 'Не подключено',
    bannerLevel: banner.level,
    bannerVisible: banner.visible,
    bannerText: banner.visible ? banner.text : ''
  };
});

export const isDashboardTabActive = computed<boolean>(() => activeTab.value === 'tab-dashboard');

const scannedMap = new Map<string, ScannedBleDevice>();
let pendingPicker: {
  resolve: (device: NativeConnectTarget) => void;
  reject: (err: Error & { isCancelled?: boolean }) => void;
} | null = null;

export function setDockDtcBadgeCount(count: number): void {
  dockDtcBadgeCount.value = Math.max(0, Number(count) || 0);
}

export function initElmConnectionOptions(): ElmConnectionOptions {
  const loaded = loadElmOptions();
  elmOptions.value = loaded;
  return setActiveElmOptions(loaded);
}

export function updateElmOptions(patch: Partial<ElmConnectionOptions>): ElmConnectionOptions {
  const merged = normalizeElmOptions({
    ...elmOptions.value,
    ...patch
  });
  elmOptions.value = merged;
  saveElmOptions(merged);
  return setActiveElmOptions(merged);
}

export function resetElmOptions(): ElmConnectionOptions {
  const defaults = { ...DEFAULT_ELM_OPTIONS };
  elmOptions.value = defaults;
  saveElmOptions(defaults);
  return resetActiveElmOptions();
}

function syncBleListSignal(): void {
  const lastDev = M73Native.getLastSavedDevice();
  const lastId = lastDev?.id ?? null;
  scannedBleDevices.value = Array.from(scannedMap.values()).sort((a, b) => {
    if (lastId && a.id === lastId) return -1;
    if (lastId && b.id === lastId) return 1;
    const rankDiff = getDeviceSortRank(a.name) - getDeviceSortRank(b.name);
    if (rankDiff !== 0) return rankDiff;
    if (a.matchedService !== b.matchedService) return a.matchedService ? -1 : 1;
    return b.rssi - a.rssi;
  });
}

export function handleNativeScanResult(dev: Record<string, unknown>): void {
  if (!pendingPicker || !dev || typeof dev.id !== 'string' || !dev.id) return;
  scannedMap.set(dev.id, {
    id: dev.id,
    name: typeof dev.name === 'string' && dev.name ? dev.name : 'Адаптер ELM327',
    rssi: typeof dev.rssi === 'number' ? dev.rssi : -99,
    matchedService: Boolean(dev.matchedService)
  });
  syncBleListSignal();
}

let pickerAutoDetectSeq = 0;
let pickerTransportSwitchSeq = 0;

export async function switchNativePickerTransport(kind: NativeTransportKind): Promise<void> {
  const mySeq = ++pickerTransportSwitchSeq;
  const platform = M73Native.getPlatform();
  const allowed: NativeTransportKind = kind === 'spp' && platform !== 'android' ? 'ble' : kind;
  pickerTransport.value = allowed;
  setActiveTransport(resolveActiveTransport(isNativeApp.value, allowed));
  pickerErrorText.value = '';
  await M73Native.stopScan();
  if (mySeq !== pickerTransportSwitchSeq || !pendingPicker) return;

  if (allowed === 'wifi') {
    pickerScanning.value = false;
    return;
  }

  if (allowed === 'spp') {
    pickerScanning.value = false;
    pickerStatusText.value = 'Сопряжённые устройства Bluetooth Classic:';
    try {
      const res = await M73Native.listBondedSppDevices();
      if (mySeq !== pickerTransportSwitchSeq || !pendingPicker) return;
      const rawList = Array.isArray(res?.devices) ? res.devices : [];
      const lastDev = M73Native.getLastSavedDevice();
      const lastSppId = lastDev?.transport === 'spp' ? lastDev.id : null;
      bondedSppDevices.value = rawList
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => ({
          id: String(d.id || ''),
          name: String(d.name || d.id || 'Bluetooth'),
          transport: 'spp' as const
        }))
        .filter((d) => Boolean(d.id))
        .sort((a, b) => {
          if (lastSppId && a.id === lastSppId) return -1;
          if (lastSppId && b.id === lastSppId) return 1;
          return getDeviceSortRank(a.name) - getDeviceSortRank(b.name);
        });
    } catch (err) {
      if (mySeq !== pickerTransportSwitchSeq || !pendingPicker) return;
      pickerStatusText.value =
        err instanceof Error ? err.message : 'Ошибка чтения списка Bluetooth';
      bondedSppDevices.value = [];
    }
    return;
  }

  scannedMap.clear();
  scannedBleDevices.value = [];
  pickerStatusText.value = pickerShowAllBle.value
    ? 'Поиск всех устройств Bluetooth...'
    : 'Поиск адаптеров Bluetooth...';
  pickerScanning.value = true;
  M73Native.startScan(pickerShowAllBle.value).catch((err) => {
    if (mySeq !== pickerTransportSwitchSeq || !pendingPicker) return;
    const msg = err instanceof Error ? err.message : 'Ошибка поиска Bluetooth';
    pickerScanning.value = false;
    pickerStatusText.value = msg;
    pickerErrorText.value = msg || 'Не удалось запустить поиск Bluetooth';
  });
}

export async function restartNativeScan(): Promise<void> {
  if (!pendingPicker) return;
  if (pickerTransport.value === 'spp') {
    await switchNativePickerTransport('spp');
    return;
  }
  if (pickerTransport.value === 'wifi') return;
  const mySeq = ++pickerTransportSwitchSeq;
  scannedMap.clear();
  scannedBleDevices.value = [];
  pickerErrorText.value = '';
  pickerStatusText.value = pickerShowAllBle.value
    ? 'Поиск всех устройств Bluetooth...'
    : 'Поиск адаптеров Bluetooth...';
  pickerScanning.value = true;
  await M73Native.stopScan();
  if (mySeq !== pickerTransportSwitchSeq || !pendingPicker || pickerTransport.value !== 'ble') {
    return;
  }
  M73Native.startScan(pickerShowAllBle.value).catch((err) => {
    if (mySeq !== pickerTransportSwitchSeq || !pendingPicker || pickerTransport.value !== 'ble') {
      return;
    }
    const msg = err instanceof Error ? err.message : 'Ошибка поиска Bluetooth';
    pickerScanning.value = false;
    pickerStatusText.value = msg;
    pickerErrorText.value = msg;
  });
}

export function pickNativeBleDevice(): Promise<NativeConnectTarget> {
  if (!M73Native.isNative()) {
    return Promise.reject(new Error('Диалог выбора адаптера недоступен'));
  }
  if (pendingPicker) {
    closeNativeBlePicker(null);
  }
  scannedMap.clear();
  scannedBleDevices.value = [];
  pickerErrorText.value = '';
  try {
    const raw =
      typeof localStorage !== 'undefined' ? localStorage.getItem(WIFI_ADDR_STORAGE_KEY) : null;
    if (raw) {
      const saved = JSON.parse(raw) as { host?: string; port?: number };
      if (saved?.host) wifiHost.value = String(saved.host);
      if (saved?.port) wifiPort.value = String(saved.port);
    }
  } catch {
    // ignore storage error
  }
  openModal('bleDevice');
  return new Promise((resolve, reject) => {
    pendingPicker = { resolve, reject };
    void switchNativePickerTransport(pickerTransport.value || 'ble');
  });
}

export function submitWifiConnect(): void {
  const host = wifiHost.value.trim() || '192.168.0.10';
  const rawPort = wifiPort.value.trim() || '35000';
  const port = Number(rawPort);
  if (!host || /\s/.test(host) || host.length > 253) {
    showToast('Некорректный IP-адрес Wi-Fi адаптера');
    return;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    showToast('Порт Wi-Fi ELM327 должен быть от 1 до 65535 (обычно 35000)');
    return;
  }
  try {
    localStorage.setItem(WIFI_ADDR_STORAGE_KEY, JSON.stringify({ host, port }));
  } catch {
    // ignore storage error
  }
  closeNativeBlePicker({
    transport: 'wifi',
    id: `wifi:${host}:${port}`,
    name: `Wi-Fi ELM327 (${host}:${port})`,
    host,
    port
  });
}

export async function selectPickerDeviceWithCheck(target: NativeConnectTarget): Promise<void> {
  if (target.transport !== 'wifi') {
    const cls = classifyBluetoothDevice(target.name);
    if (cls.isWrongDevice) {
      const proceed = await openConfirm(
        `${cls.warningText || 'Выбранное устройство не похоже на адаптер ELM327.'}\n\nВсё равно попытаться подключиться?`,
        {
          title: 'Возможно, выбрана магнитола',
          confirmText: 'Подключиться всё равно',
          cancelText: 'Выбрать другой',
          danger: true
        }
      );
      if (!proceed) return;
    }
  }
  closeNativeBlePicker(target);
}

export async function autoDetectNativeAdapter(): Promise<void> {
  if (!pendingPicker || pickerAutoDetecting.value) return;
  pickerAutoDetecting.value = true;
  pickerErrorText.value = '';
  pickerScanning.value = true;
  pickerStatusText.value = 'Автопоиск адаптера (Wi-Fi / Bluetooth)...';
  await M73Native.stopScan();

  const myDetectSeq = ++pickerAutoDetectSeq;
  try {
    const platform = M73Native.getPlatform();
    const lastDev = M73Native.getLastSavedDevice();

    const result = await runAdapterAutoDetect({
      platform,
      lastSavedId: lastDev?.id ?? null,
      probeWifi: async (ep) => {
        if (myDetectSeq !== pickerAutoDetectSeq || !pendingPicker) return false;
        try {
          await M73Native.connectWifi(ep.host, ep.port, 1200);
          await M73Native.disconnect().catch(() => {});
          return true;
        } catch {
          return false;
        }
      },
      listBondedSpp:
        platform === 'android'
          ? async () => {
              if (myDetectSeq !== pickerAutoDetectSeq || !pendingPicker) return [];
              const res = await M73Native.listBondedSppDevices();
              const rawList = Array.isArray(res?.devices) ? res.devices : [];
              return rawList
                .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
                .map((d) => ({
                  id: String(d.id || ''),
                  name: String(d.name || d.id || 'Bluetooth')
                }))
                .filter((d) => Boolean(d.id));
            }
          : undefined,
      scanBle: async (durationMs) => {
        if (myDetectSeq !== pickerAutoDetectSeq || !pendingPicker) return [];
        scannedMap.clear();
        scannedBleDevices.value = [];
        try {
          await M73Native.startScan(false);
          await new Promise((r) => setTimeout(r, durationMs));
        } finally {
          await M73Native.stopScan();
        }
        return Array.from(scannedMap.values());
      },
      bleScanDurationMs: 2200
    });

    if (myDetectSeq !== pickerAutoDetectSeq || !pendingPicker) return;

    if (result.selected) {
      const sel = result.selected;
      showToast(`Найден адаптер: ${sel.name}`, 2600, 'success');
      if (sel.transport === 'wifi' && sel.host && sel.port) {
        wifiHost.value = sel.host;
        wifiPort.value = String(sel.port);
      }
      closeNativeBlePicker({
        transport: sel.transport,
        id: sel.id,
        name: sel.name,
        host: sel.host,
        port: sel.port
      });
      return;
    }

    if (result.candidates.length > 0) {
      const firstTransport = result.candidates[0].transport;
      pickerStatusText.value = result.reason;
      showToast(result.reason, 3000, 'info');
      await switchNativePickerTransport(firstTransport);
    } else {
      pickerStatusText.value = 'Адаптеры не найдены. Проверьте питание адаптера и Bluetooth.';
      showToast(result.reason, 3200, 'warn');
    }
  } finally {
    if (myDetectSeq === pickerAutoDetectSeq) {
      pickerAutoDetecting.value = false;
      pickerScanning.value = false;
    }
  }
}

export function closeNativeBlePicker(selected: NativeConnectTarget | null): void {
  pickerAutoDetectSeq += 1;
  pickerTransportSwitchSeq += 1;
  pickerScanning.value = false;
  pickerAutoDetecting.value = false;
  closeModal('bleDevice');
  void M73Native.stopScan();
  const pending = pendingPicker;
  pendingPicker = null;
  if (!pending) return;
  if (selected?.id) {
    pending.resolve(selected);
  } else {
    const cancelErr: Error & { isCancelled?: boolean } = new Error(
      'Поиск устройства отменен пользователем'
    );
    cancelErr.isCancelled = true;
    pending.reject(cancelErr);
  }
}

export function resetConnectionFeatureState(): void {
  pickerAutoDetectSeq += 1;
  pickerTransportSwitchSeq += 1;
  batch(() => {
    pickerTransport.value = 'ble';
    pickerShowAllBle.value = false;
    pickerScanning.value = false;
    pickerAutoDetecting.value = false;
    pickerStatusText.value = 'Поиск адаптеров Bluetooth...';
    scannedBleDevices.value = [];
    bondedSppDevices.value = [];
    pickerErrorText.value = '';
    dockDtcBadgeCount.value = 0;
    dockHidden.value = false;
    elmOptions.value = { ...DEFAULT_ELM_OPTIONS };
    elmOptionsExpanded.value = false;
  });
  resetActiveElmOptions();
  scannedMap.clear();
  pendingPicker = null;
  resetPwaUpdaterState();
}
