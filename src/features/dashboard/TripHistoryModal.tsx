/**
 * Модальное окно истории сохранённых поездок (IndexedDB).
 */

import { isModalOpen } from '../../state/modals';
import {
  clearAllHistoryAction,
  closeHistoryModalAction,
  type DashboardLoggerHost,
  deleteHistoryTripAction,
  exportHistoryTripAction,
  historyError,
  historyTrips
} from './logger-store';
import { openTripViewerAction } from './trip-viewer-store';

export interface TripHistoryModalProps {
  host: DashboardLoggerHost;
}

export function TripHistoryModal({ host }: TripHistoryModalProps) {
  const isOpen = isModalOpen('history');
  const trips = historyTrips.value;
  const errText = historyError.value;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="historyModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="historyModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeHistoryModalAction();
      }}
    >
      <div class="glass-modal">
        <div class="modal-header">
          <div class="modal-title" id="historyModalTitle">
            Сохранённые поездки
          </div>
          <button
            id="btnCloseHistory"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeHistoryModalAction()}
          >
            &times;
          </button>
        </div>

        <div class="modal-body" id="historyList">
          {errText ? (
            <div class="empty-state-card" style={{ color: 'var(--apple-rose)' }}>
              {errText}
            </div>
          ) : trips.length === 0 ? (
            <div class="empty-state-card">История поездок пуста</div>
          ) : (
            trips.map((t) => (
              <div class="history-item" key={t.id}>
                <div class="history-info">
                  <span class="history-date">{t.dateStr || ''}</span>
                  <span class="history-meta">
                    {t.pointCount || 0} точек • Пик: {t.maxRpm || 0} об/мин
                  </span>
                </div>
                <div class="history-actions">
                  <button
                    type="button"
                    class="glass-btn btn-glass-secondary btn-compact"
                    data-trip-action="view"
                    data-trip-id={String(t.id)}
                    title="Открыть график поездки"
                    onClick={() => {
                      void openTripViewerAction(host, t.id);
                    }}
                  >
                    График
                  </button>
                  <button
                    type="button"
                    class="glass-btn btn-primary-glass btn-compact"
                    data-trip-action="csv"
                    data-trip-id={String(t.id)}
                    title="Скачать компактный CSV"
                    onClick={() => {
                      void exportHistoryTripAction(host, t.id);
                    }}
                  >
                    CSV
                  </button>
                  <button
                    type="button"
                    class="glass-btn btn-glass-danger btn-compact"
                    data-trip-action="delete"
                    data-trip-id={String(t.id)}
                    title="Удалить"
                    onClick={() => {
                      void deleteHistoryTripAction(host, t.id);
                    }}
                  >
                    &times;
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div class="modal-footer">
          <button
            id="btnClearHistory"
            class="glass-btn btn-glass-danger btn-compact"
            type="button"
            style={{ display: trips.length > 0 ? '' : 'none' }}
            onClick={() => {
              void clearAllHistoryAction(host);
            }}
          >
            Очистить всё
          </button>
        </div>
      </div>
    </div>
  );
}
