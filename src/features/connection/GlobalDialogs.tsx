/**
 * Глобальные неблокирующие диалоги (Confirm/Alert), всплывающий Toast и единый обработчик Escape.
 */

import { useEffect } from 'preact/hooks';
import {
  activeDialog,
  activeToast,
  closeTopModal,
  resolveDialog,
  topModal
} from '../../state/modals';
import { closeNativeBlePicker } from './store';

export function GlobalDialogs() {
  const dialog = activeDialog.value;
  const toast = activeToast.value;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (activeDialog.value) {
        resolveDialog(false, { explicitCancel: false });
        return;
      }
      const currentTop = topModal.value;
      if (!currentTop) return;
      if (currentTop === 'bleDevice') {
        closeNativeBlePicker(null);
      } else {
        closeTopModal();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const isAlert = dialog?.mode === 'alert';
  const modalClass = dialog
    ? isAlert
      ? 'modal-backdrop is-alert-mode open'
      : 'modal-backdrop open'
    : 'modal-backdrop';

  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается глобально */}
      <div
        id="modalConfirmDialog"
        class={modalClass}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirmDialogTitle"
        onClick={(e) => {
          if (e.target === e.currentTarget && dialog) {
            resolveDialog(false, { explicitCancel: false });
          }
        }}
      >
        <div class="glass-modal confirm-modal-sheet">
          <div class="modal-header">
            <div class="modal-title" id="confirmDialogTitle">
              {dialog?.title || 'Подтверждение'}
            </div>
            <button
              id="btnCloseConfirmDialog"
              class="modal-close-btn"
              type="button"
              aria-label="Отмена"
              onClick={() => resolveDialog(false, { explicitCancel: false })}
            >
              &times;
            </button>
          </div>
          <div class="modal-body confirm-modal-body">
            <p id="confirmDialogMessage" class="confirm-modal-msg">
              {dialog?.message || ''}
            </p>
            <div id="confirmDialogMono" class="confirm-modal-mono" hidden={!dialog?.monoText}>
              {dialog?.monoText || ''}
            </div>
          </div>
          <div class="modal-footer confirm-modal-footer">
            {!isAlert ? (
              <button
                id="btnConfirmCancel"
                class="glass-btn btn-glass-secondary btn-compact"
                type="button"
                onClick={() => resolveDialog(false, { explicitCancel: true })}
              >
                {dialog?.cancelText || 'Отмена'}
              </button>
            ) : null}
            <button
              id="btnConfirmOk"
              class={
                dialog?.danger
                  ? 'glass-btn btn-glass-danger btn-compact'
                  : 'glass-btn btn-primary-glass btn-compact'
              }
              type="button"
              onClick={() => resolveDialog(true, { explicitCancel: false })}
            >
              {dialog?.confirmText || (isAlert ? 'Понятно' : 'Продолжить')}
            </button>
          </div>
        </div>
      </div>

      <div
        id="appToast"
        class={toast?.visible ? 'app-toast visible' : 'app-toast'}
        role="status"
        aria-live="polite"
      >
        {toast?.message || ''}
      </div>
    </>
  );
}
