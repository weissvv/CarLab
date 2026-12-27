/**
 * Системный виджет записи поездки (CSV), автозаписи, iOS фонового аудио и баннера автосохранения.
 */

import { isConnected } from '../../state/session';
import {
  autoRecordEnabled,
  canExportCsv,
  type DashboardLoggerHost,
  exportCurrentCsvAction,
  exportLastAutoSavedTripAction,
  historyCount,
  isRecording,
  loggerStatsText,
  nativeBgAudioEnabled,
  openHistoryModalAction,
  retrySaveUnsavedTripAction,
  setAutoRecordEnabled,
  setNativeBgAudioEnabled,
  toggleLoggingAction,
  tripBanner
} from './logger-store';

export interface LoggerCardWidgetProps {
  host: DashboardLoggerHost;
}

export function LoggerCardWidget({ host }: LoggerCardWidgetProps) {
  const connected = isConnected.value;
  const recording = isRecording.value;
  const stats = loggerStatsText.value;
  const exportEnabled = canExportCsv.value;
  const autoRec = autoRecordEnabled.value;
  const bgAudio = nativeBgAudioEnabled.value;
  const histCount = historyCount.value;
  const banner = tripBanner.value;
  const showIosBgRow = host.isNativeApp() && host.getNativePlatform() !== 'android';

  return (
    <div class="glass-card control-card">
      <div class="control-top" style={{ marginBottom: 0 }}>
        <div class="control-info">
          <div class="card-title">Запись поездки</div>
          <div class="card-subtitle" id="loggerStatsText">
            {stats}
          </div>
        </div>
        <div class="control-buttons">
          <button
            id="btnToggleLog"
            class={recording ? 'glass-btn btn-rec active' : 'glass-btn btn-rec'}
            type="button"
            disabled={!connected && !recording}
            onClick={() => {
              void toggleLoggingAction(host);
            }}
          >
            <span class="rec-beacon" id="loggerStatusDot" />
            <span id="recBtnLabel">{recording ? 'Стоп' : 'Запись'}</span>
          </button>
          <button
            id="btnExportCsv"
            class="glass-btn btn-primary-glass"
            type="button"
            disabled={!exportEnabled}
            title="Сохранить поездку в таблицу (CSV)"
            onClick={() => {
              void exportCurrentCsvAction(host);
            }}
          >
            Файл
          </button>
        </div>
      </div>

      <div class="auto-rec-row">
        <label class="auto-rec-label">
          <input
            type="checkbox"
            id="chkAutoRecord"
            checked={autoRec}
            onChange={(e) => setAutoRecordEnabled(e.currentTarget.checked)}
          />
          <span class="switch-slider" />
          <span class="auto-rec-text">Автозапись при подключении</span>
        </label>
        <button
          id="btnOpenHistory"
          class="history-link-btn"
          type="button"
          onClick={() => {
            void openHistoryModalAction(host);
          }}
        >
          История (<span id="historyCount">{histCount}</span>)
        </button>
      </div>

      <div
        id="nativeBgAudioRow"
        class="native-bg-audio-row"
        style={{ display: showIosBgRow ? 'flex' : 'none' }}
      >
        <label class="auto-rec-label" for="chkNativeBgAudio">
          <input
            type="checkbox"
            id="chkNativeBgAudio"
            checked={bgAudio}
            onChange={(e) => {
              void setNativeBgAudioEnabled(e.currentTarget.checked, host);
            }}
          />
          <span class="switch-slider" />
          <span class="auto-rec-text">Удержание связи в фоне (iOS)</span>
        </label>
        <div class="native-bg-audio-hint">
          Не даёт iOS прерывать запись поездки при заблокированном экране. Отключите, если мешает
          звуку Bluetooth-магнитолы.
        </div>
      </div>

      <div
        id="tripSavedAlert"
        class={banner.unsaved ? 'trip-saved-alert is-unsaved' : 'trip-saved-alert'}
        style={{ display: banner.visible ? 'flex' : 'none' }}
      >
        <div class="alert-icon" id="tripSavedIcon">
          {banner.unsaved ? '!' : '✓'}
        </div>
        <div class="alert-content">
          <strong id="tripSavedTitle">{banner.title}</strong>
          <span id="tripSavedDetails">{banner.details}</span>
        </div>
        <div class="trip-saved-actions">
          <button
            id="btnRetrySaveTrip"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            style={{ display: banner.unsaved ? 'inline-flex' : 'none' }}
            title="Повторить сохранение в память устройства"
            onClick={() => {
              void retrySaveUnsavedTripAction(host);
            }}
          >
            Повторить
          </button>
          <button
            id="btnQuickExport"
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            title="Сохранить поездку в таблицу (CSV)"
            onClick={() => {
              void exportLastAutoSavedTripAction(host);
            }}
          >
            Файл
          </button>
        </div>
      </div>
    </div>
  );
}
