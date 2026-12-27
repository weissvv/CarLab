/**
 * Модальное окно выбора нативного адаптера ELM327 (BLE / BT Classic SPP на Android / Wi-Fi TCP).
 */

import { classifyBluetoothDevice } from '../../core/adapter-detector';
import { type ElmAtstMode, isDefaultElmOptions } from '../../core/elm-options';
import { M73Native } from '../../transports/native-bridge';
import {
  autoDetectNativeAdapter,
  bondedSppDevices,
  closeNativeBlePicker,
  elmOptions,
  elmOptionsExpanded,
  isAdapterPickerOpen,
  pickerAutoDetecting,
  pickerErrorText,
  pickerScanning,
  pickerShowAllBle,
  pickerStatusText,
  pickerTransport,
  resetElmOptions,
  restartNativeScan,
  scannedBleDevices,
  selectPickerDeviceWithCheck,
  submitWifiConnect,
  switchNativePickerTransport,
  updateElmOptions,
  wifiHost,
  wifiPort
} from './store';

function AdapterPickerModalContent() {
  const transport = pickerTransport.value;
  const isAndroid = M73Native.getPlatform() === 'android';
  const showAll = pickerShowAllBle.value;
  const scanning = pickerScanning.value;
  const autoDetecting = pickerAutoDetecting.value;
  const statusText = pickerStatusText.value;
  const bleItems = scannedBleDevices.value;
  const sppItems = bondedSppDevices.value;
  const errorText = pickerErrorText.value;
  const lastDev = M73Native.getLastSavedDevice();
  const opts = elmOptions.value;
  const optsExpanded = elmOptionsExpanded.value;
  const isDefaultOpts = isDefaultElmOptions(opts);

  return (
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
          Bluetooth (BLE)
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
                <span class="auto-rec-text">Показать все</span>
              </label>
            ) : null}
          </div>

          <div class="modal-body ble-device-list" id="bleDeviceList">
            {errorText ? (
              <div class="empty-state-card">{errorText}</div>
            ) : transport === 'spp' ? (
              sppItems.length === 0 ? (
                <div class="empty-state-card">
                  Нет сопряжённых устройств Bluetooth Classic. Сначала подключите ELM327 в
                  настройках Bluetooth телефона (код 1234 или 0000).
                </div>
              ) : (
                sppItems.map((item) => {
                  const cls = classifyBluetoothDevice(item.name);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      class={
                        cls.isWrongDevice ? 'ble-device-row ble-device-row-wrong' : 'ble-device-row'
                      }
                      data-ble-id={item.id}
                      data-ble-name={item.name}
                      data-transport="spp"
                      onClick={() => {
                        void selectPickerDeviceWithCheck({
                          id: item.id,
                          name: item.name,
                          transport: 'spp'
                        });
                      }}
                    >
                      <div class="ble-device-main">
                        <div class="ble-device-name">{item.name}</div>
                        <div class="ble-device-sub">{`Bluetooth • ${item.id}`}</div>
                      </div>
                      <div class="ble-device-badges">
                        {cls.badgeText ? (
                          <span
                            class={
                              cls.isWrongDevice
                                ? 'ble-warn-badge ble-warn-badge-wrong'
                                : 'ble-warn-badge'
                            }
                          >
                            {cls.badgeText}
                          </span>
                        ) : null}
                        {lastDev?.transport === 'spp' && lastDev.id === item.id ? (
                          <span class="ble-last-badge">Последний</span>
                        ) : null}
                        <span class="ble-rssi-badge">Classic</span>
                      </div>
                    </button>
                  );
                })
              )
            ) : bleItems.length === 0 ? (
              <div class="empty-state-card">
                {showAll
                  ? 'Устройства Bluetooth пока не обнаружены...'
                  : 'Адаптеры пока не найдены. Включите «Показать все», если у адаптера нестандартное имя.'}
              </div>
            ) : (
              bleItems.map((item) => {
                const cls = classifyBluetoothDevice(item.name);
                return (
                  <button
                    key={item.id}
                    type="button"
                    class={
                      cls.isWrongDevice ? 'ble-device-row ble-device-row-wrong' : 'ble-device-row'
                    }
                    data-ble-id={item.id}
                    data-ble-name={item.name}
                    onClick={() => {
                      void selectPickerDeviceWithCheck({
                        id: item.id,
                        name: item.name,
                        transport: 'ble'
                      });
                    }}
                  >
                    <div class="ble-device-main">
                      <div class="ble-device-name">{item.name}</div>
                      <div class="ble-device-sub">{item.id}</div>
                    </div>
                    <div class="ble-device-badges">
                      {cls.badgeText ? (
                        <span
                          class={
                            cls.isWrongDevice
                              ? 'ble-warn-badge ble-warn-badge-wrong'
                              : 'ble-warn-badge'
                          }
                        >
                          {cls.badgeText}
                        </span>
                      ) : null}
                      {lastDev?.id === item.id ? (
                        <span class="ble-last-badge">Последний</span>
                      ) : null}
                      <span class="ble-rssi-badge">
                        {item.rssi >= -65 ? 'Сильный' : item.rssi >= -80 ? 'Средний' : 'Слабый'}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </>
      )}

      <div class="elm-options-section" id="elmAdvancedOptions">
        <button
          type="button"
          id="btnToggleElmOptions"
          class="elm-options-toggle"
          aria-expanded={optsExpanded}
          onClick={() => {
            elmOptionsExpanded.value = !optsExpanded;
          }}
        >
          <span class="elm-options-toggle-title">
            Расширенные настройки адаптера
            {!isDefaultOpts ? <span class="elm-options-badge">изменено</span> : null}
          </span>
          <span class="elm-options-chevron" aria-hidden="true">
            {optsExpanded ? '▲' : '▼'}
          </span>
        </button>

        {optsExpanded ? (
          <div class="elm-options-body" id="elmAdvancedOptionsBody">
            <div class="elm-option-row">
              <label class="unit-field elm-option-field" htmlFor="elmOptAtstMode">
                <span>Время ожидания ответа</span>
                <select
                  id="elmOptAtstMode"
                  class="glass-input unit-select"
                  value={opts.atstMode}
                  onChange={(e) => {
                    updateElmOptions({
                      atstMode: (e.currentTarget as HTMLSelectElement).value as ElmAtstMode
                    });
                  }}
                >
                  <option value="auto">Авто (быстрый режим)</option>
                  <option value="32">200 мс</option>
                  <option value="64">400 мс</option>
                  <option value="96">600 мс</option>
                  <option value="C8">800 мс</option>
                </select>
              </label>
              <div class="elm-option-hint">
                По умолчанию включён быстрый режим. Увеличьте время, если недорогой адаптер часто
                теряет ответы.
              </div>
            </div>

            <div class="elm-option-row">
              <label class="elm-option-switch-row" htmlFor="elmOptAdaptiveTiming">
                <span>Автоподстройка скорости обмена</span>
                <span class="auto-rec-label">
                  <input
                    type="checkbox"
                    id="elmOptAdaptiveTiming"
                    checked={opts.adaptiveTiming}
                    onChange={(e) => {
                      updateElmOptions({
                        adaptiveTiming: (e.currentTarget as HTMLInputElement).checked
                      });
                    }}
                  />
                  <span class="switch-slider" />
                </span>
              </label>
              <div class="elm-option-hint">
                По умолчанию адаптер сам подбирает задержку. Отключите, чтобы строго использовать
                выбранное выше время ожидания.
              </div>
            </div>

            <div class="elm-option-row">
              <label class="elm-option-switch-row" htmlFor="elmOptSpaces">
                <span>Совместимость со старыми адаптерами</span>
                <span class="auto-rec-label">
                  <input
                    type="checkbox"
                    id="elmOptSpaces"
                    checked={opts.spacesInResponse}
                    onChange={(e) => {
                      updateElmOptions({
                        spacesInResponse: (e.currentTarget as HTMLInputElement).checked
                      });
                    }}
                  />
                  <span class="switch-slider" />
                </span>
              </label>
              <div class="elm-option-hint">
                Включите, если старый ELM327 (v1.5 / v2.1) искажает показания или возвращает ошибки
                чтения.
              </div>
            </div>

            <div class="elm-option-row">
              <label class="unit-field elm-option-field" htmlFor="elmOptDelayMs">
                <span>Пауза между запросами (0–500 мс)</span>
                <input
                  type="number"
                  id="elmOptDelayMs"
                  class="glass-input unit-select"
                  min={0}
                  max={500}
                  step={10}
                  value={opts.interCommandDelayMs}
                  onInput={(e) => {
                    const v = Number((e.currentTarget as HTMLInputElement).value);
                    updateElmOptions({
                      interCommandDelayMs: Number.isFinite(v) ? v : 0
                    });
                  }}
                />
              </label>
              <div class="elm-option-hint">
                0 мс — максимальная скорость обновления. Укажите 20–100 мс, если адаптер не успевает
                обрабатывать запросы.
              </div>
            </div>

            <div class="elm-option-row">
              <label class="elm-option-switch-row" htmlFor="elmOptBypassInit">
                <span>Альтернативный запуск связи (старые ВАЗ / ГАЗ)</span>
                <span class="auto-rec-label">
                  <input
                    type="checkbox"
                    id="elmOptBypassInit"
                    checked={opts.bypassKlineInit}
                    onChange={(e) => {
                      updateElmOptions({
                        bypassKlineInit: (e.currentTarget as HTMLInputElement).checked
                      });
                    }}
                  />
                  <span class="switch-slider" />
                </span>
              </label>
              <div class="elm-option-hint">
                Включите, если адаптер не может подключиться к автомобилю стандартным способом.
              </div>
            </div>

            <div class="elm-option-row">
              <label class="elm-option-switch-row" htmlFor="elmOptMode22Multi">
                <span>Ускоренное чтение нескольких датчиков сразу</span>
                <span class="auto-rec-label">
                  <input
                    type="checkbox"
                    id="elmOptMode22Multi"
                    checked={opts.mode22MultiPid}
                    onChange={(e) => {
                      updateElmOptions({
                        mode22MultiPid: (e.currentTarget as HTMLInputElement).checked
                      });
                    }}
                  />
                  <span class="switch-slider" />
                </span>
              </label>
              <div class="elm-option-hint">
                Объединяет запросы датчиков в один пакет, чтобы показания на панели обновлялись
                быстрее.
              </div>
            </div>

            <div class="elm-option-row">
              <label class="elm-option-switch-row" htmlFor="elmOptManualCanFc">
                <span>Совместимость с длинными ответами</span>
                <span class="auto-rec-label">
                  <input
                    type="checkbox"
                    id="elmOptManualCanFc"
                    checked={opts.manualCanFlowControl}
                    onChange={(e) => {
                      updateElmOptions({
                        manualCanFlowControl: (e.currentTarget as HTMLInputElement).checked
                      });
                    }}
                  />
                  <span class="switch-slider" />
                </span>
              </label>
              <div class="elm-option-hint">
                Включите, если адаптер ELM327 теряет длинные ответы (паспорт, ошибки или кузовные
                блоки).
              </div>
            </div>

            <div class="elm-options-actions">
              <button
                type="button"
                id="btnResetElmOptions"
                class="glass-btn btn-glass-secondary btn-compact"
                disabled={isDefaultOpts}
                onClick={() => resetElmOptions()}
              >
                Сбросить по умолчанию
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div class="modal-footer flags-modal-footer">
        <button
          id="btnCancelBleScan"
          class="glass-btn btn-glass-secondary btn-compact"
          type="button"
          onClick={() => closeNativeBlePicker(null)}
        >
          Отмена
        </button>
        <button
          id="btnAutoDetectAdapter"
          class="glass-btn btn-glass-secondary btn-compact"
          type="button"
          disabled={autoDetecting}
          onClick={() => {
            void autoDetectNativeAdapter();
          }}
        >
          {autoDetecting ? 'Поиск…' : 'Автопоиск'}
        </button>
        {transport !== 'wifi' ? (
          <button
            id="btnRescanBle"
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            disabled={autoDetecting}
            onClick={() => {
              void restartNativeScan();
            }}
          >
            Обновить
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function AdapterPickerModal() {
  const isOpen = isAdapterPickerOpen.value;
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
      {isOpen ? <AdapterPickerModalContent /> : null}
    </div>
  );
}
