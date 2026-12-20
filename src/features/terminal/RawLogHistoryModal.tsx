/**
 * Модальное окно архива сырых диагностических логов ELM327 (Flight Recorder).
 * Рендерится в document.body через портал с сохранением дизайна Liquid Glass.
 */

import { createPortal } from 'preact/compat';
import {
  clearAllRawLogs,
  closeRawLogHistoryModal,
  deleteSavedRawLog,
  exportSavedRawLog,
  formatRawLogMetaLine,
  formatRawLogReason,
  isRawLogModalOpen,
  rawLogArchiveError,
  rawLogArchiveItems,
  type TerminalHost
} from './store';

interface RawLogHistoryModalProps {
  host: TerminalHost;
}

export function RawLogHistoryModal({ host }: RawLogHistoryModalProps) {
  const isOpen = isRawLogModalOpen.value;
  const items = rawLogArchiveItems.value;
  const errorText = rawLogArchiveError.value;

  const modalNode = (
    // biome-ignore lint/a11y/useKeyWithClickEvents: закрытие по Escape обрабатывается централизованно
    <div
      id="rawLogHistoryModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="rawLogModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          closeRawLogHistoryModal();
        }
      }}
    >
      <div class="glass-modal">
        <div class="modal-header">
          <div class="modal-title" id="rawLogModalTitle">
            Архив сырых логов ELM327
          </div>
          <button
            id="btnCloseRawLogHistory"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeRawLogHistoryModal()}
          >
            &times;
          </button>
        </div>

        <div class="modal-body" id="rawLogHistoryList">
          {errorText ? (
            <div class="empty-state-card" style={{ color: 'var(--apple-rose)' }}>
              {errorText}
            </div>
          ) : items.length === 0 ? (
            <div class="empty-state-card">Автосохранённых сырых логов пока нет</div>
          ) : (
            items.map((item) => (
              <div key={item.id} class="history-item">
                <div class="history-info">
                  <span class="history-date">
                    {`${item.dateStr} • ${formatRawLogReason(item.reason)}`}
                  </span>
                  <span class="history-meta">{formatRawLogMetaLine(item)}</span>
                </div>
                <div class="history-actions">
                  <button
                    type="button"
                    class="glass-btn btn-primary-glass btn-compact"
                    data-rawlog-action="export"
                    data-rawlog-id={String(item.id)}
                    title="Скачать или отправить сырой лог (.txt)"
                    onClick={() => {
                      void exportSavedRawLog(host, item.id);
                    }}
                  >
                    .txt
                  </button>
                  <button
                    type="button"
                    class="glass-btn btn-glass-danger btn-compact"
                    data-rawlog-action="delete"
                    data-rawlog-id={String(item.id)}
                    title="Удалить"
                    onClick={() => {
                      void deleteSavedRawLog(host, item.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div class="modal-footer">
          <button
            id="btnClearRawLogHistory"
            class="glass-btn btn-glass-danger btn-compact"
            type="button"
            style={{ display: items.length > 0 && !errorText ? '' : 'none' }}
            onClick={() => {
              void clearAllRawLogs(host);
            }}
          >
            Очистить всё
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
}
