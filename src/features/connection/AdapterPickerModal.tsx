/**
 * Модальное окно выбора нативного адаптера ELM327 (BLE / BT Classic SPP на Android / Wi-Fi TCP).
 */

import { M73Native } from '../../transports/native-bridge';
import {
  bondedSppDevices,
  closeNativeBlePicker,
  isAdapterPickerOpen,
  pickerErrorText,
  pickerScanning,
  pickerShowAllBle,
  pickerStatusText,
  pickerTransport,
  restartNativeScan,
  scannedBleDevices,
  submitWifiConnect,
  switchNativePickerTransport,
  wifiHost,
  wifiPort
} from './store';

export function AdapterPickerModal() {
  const isOpen = isAdapterPickerOpen.value;
  const transport = pickerTransport.value;
  const isAndroid = M73Native.getPlatform() === 'android';
  const showAll = pickerShowAllBle.value;
  const scanning = pickerScanning.value;
  const statusText = pickerStatusText.value;
  const bleItems = scannedBleDevices.value;
  const sppItems = bondedSppDevices.value;
  const errorText = pickerErrorText.value;
  const lastDev = M73Native.getLastSavedDevice();

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="bleDeviceModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="bleModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeNativeBlePicker(null);
      }}
    >
      <div class="glass-modal gallery-modal-sheet">
        <div class="modal-header">
          <div class="modal-title" id="bleModalTitle">
            Выбор адаптера ELM327
          </div>
          <button
            id="btnCloseBleModal"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeNativeBlePicker(null)}
          >
            &times;
          </button>
        </div>

        <div class="transport-tabs-row" id="nativeTransportTabs">
          <button
            id="transportTabBle"
            class={
              transport === 'ble'
                ? 'glass-btn btn-primary-glass btn-compact transport-tab-btn active'
                : 'glass-btn btn-glass-secondary btn-compact transport-tab-btn'
            }
            type="button"
            onClick={() => {
              void switchNativePickerTransport('ble');
            }}
          >
            Bluetooth LE
          </button>
          {isAndroid ? (
            <button
              id="transportTabSpp"
              class={
                transport === 'spp'
                  ? 'glass-btn btn-primary-glass btn-compact transport-tab-btn active'
                  : 'glass-btn btn-glass-secondary btn-compact transport-tab-btn'
              }
              type="button"
              onClick={() => {
                void switchNativePickerTransport('spp');
              }}
            >
              Bluetooth Classic
            </button>
          ) : null}
          <button
            id="transportTabWifi"
            class={
              transport === 'wifi'
                ? 'glass-btn btn-primary-glass btn-compact transport-tab-btn active'
                : 'glass-btn btn-glass-secondary btn-compact transport-tab-btn'
            }
            type="button"
            onClick={() => {
              void switchNativePickerTransport('wifi');
            }}
          >
            Wi-Fi
          </button>
        </div>

        {transport === 'wifi' ? (
          <div id="wifiConnectPane" class="wifi-connect-pane" style={{ display: 'flex' }}>
            <div class="units-grid units-grid-2">
              <label class="unit-field">
                <span>IP-адрес адаптера</span>
                <input
                  type="text"
                  id="wifiHostInput"
                  class="glass-input unit-select"
                  value={wifiHost.value}
                  placeholder="192.168.0.10"
                  autocomplete="off"
                  onInput={(e) => {
                    wifiHost.value = (e.currentTarget as HTMLInputElement).value;
                  }}
                />
              </label>
              <label class="unit-field">
                <span>Порт</span>
                <input
                  type="number"
                  id="wifiPortInput"
                  class="glass-input unit-select"
                  value={wifiPort.value}
                  min={1}
                  max={65535}
                  onInput={(e) => {
                    wifiPort.value = (e.currentTarget as HTMLInputElement).value;
                  }}
                />
              </label>
            </div>
            <button
              id="btnConnectWifi"
              class="glass-btn btn-primary-glass btn-compact wifi-connect-btn"
              type="button"
              onClick={() => submitWifiConnect()}
            >
              Подключить по Wi-Fi
            </button>
          </div>
        ) : (
          <>
            <div class="ble-scan-bar" id="bleScanBar">
              <div class="ble-scan-status-wrap">
                <span
                  class={scanning ? 'ble-scan-spinner' : 'ble-scan-spinner is-hidden'}
                  id="bleScanSpinner"
                  aria-hidden="true"
                />
                <span class="ble-scan-status" id="bleScanStatus">
                  {statusText}
                </span>
              </div>
              {transport === 'ble' ? (
                <label class="auto-rec-label ble-showall-label" htmlFor="chkBleShowAll">
                  <input
                    type="checkbox"
                    id="chkBleShowAll"
                    checked={showAll}
                    onChange={(e) => {
                      pickerShowAllBle.value = (e.currentTarget as HTMLInputElement).checked;
                      void restartNativeScan();
                    }}
                  />
                  <span class="switch-slider" />
                  <span class="auto-rec-text">Все BLE</span>
                </label>
              ) : null}
            </div>

            <div class="modal-body ble-device-list" id="bleDeviceList">
              {errorText ? (
                <div class="empty-state-card">{errorText}</div>
              ) : transport === 'spp' ? (
                sppItems.length === 0 ? (
                  <div class="empty-state-card">
                    Нет сопряжённых BT Classic устройств. Сначала выполните сопряжение ELM327 в
                    настройках Bluetooth Android (PIN 1234 / 0000).
                  </div>
                ) : (
                  sppItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      class="ble-device-row"
                      data-ble-id={item.id}
                      data-ble-name={item.name}
                      data-transport="spp"
                      onClick={() =>
                        closeNativeBlePicker({
                          id: item.id,
                          name: item.name,
                          transport: 'spp'
                        })
                      }
                    >
                      <div class="ble-device-main">
                        <div class="ble-device-name">{item.name}</div>
                        <div class="ble-device-sub">{`SPP • ${item.id}`}</div>
                      </div>
                      <div class="ble-device-badges">
                        {lastDev?.transport === 'spp' && lastDev.id === item.id ? (
                          <span class="ble-last-badge">Последний</span>
                        ) : null}
                        <span class="ble-rssi-badge">BT SPP</span>
                      </div>
                    </button>
                  ))
                )
              ) : bleItems.length === 0 ? (
                <div class="empty-state-card">
                  {showAll
                    ? 'Устройства BLE пока не обнаружены...'
                    : 'OBD адаптеры пока не найдены. Включите «Все BLE» при нестандартном имени.'}
                </div>
              ) : (
                bleItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class="ble-device-row"
                    data-ble-id={item.id}
                    data-ble-name={item.name}
                    onClick={() =>
                      closeNativeBlePicker({
                        id: item.id,
                        name: item.name,
                        transport: 'ble'
                      })
                    }
                  >
                    <div class="ble-device-main">
                      <div class="ble-device-name">{item.name}</div>
                      <div class="ble-device-sub">{item.id}</div>
                    </div>
                    <div class="ble-device-badges">
                      {lastDev?.id === item.id ? (
                        <span class="ble-last-badge">Последний</span>
                      ) : null}
                      <span class="ble-rssi-badge">{`${item.rssi} dBm`}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </>
        )}

        <div class="modal-footer flags-modal-footer">
          <button
            id="btnCancelBleScan"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            onClick={() => closeNativeBlePicker(null)}
          >
            Отмена
          </button>
          {transport !== 'wifi' ? (
            <button
              id="btnRescanBle"
              class="glass-btn btn-primary-glass btn-compact"
              type="button"
              onClick={() => {
                void restartNativeScan();
              }}
            >
              Обновить поиск
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
