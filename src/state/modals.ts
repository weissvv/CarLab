/**
 * Реактивный стор модальных окон, всплывающих тостов и неблокирующих
 * диалогов confirm/alert (сохраняет активность K-Line 3E и таймеров).
 */

import { batch, computed, signal } from '@preact/signals';

export type ModalId =
  | 'history'
  | 'widgetGallery'
  | 'adcReference'
  | 'oscilloscope'
  | 'flagsEditor'
  | 'rawLogHistory'
  | 'bleDevice'
  | 'vehicleProfile'
  | 'speedTest'
  | 'ecuPassport'
  | (string & {});

export type ToastLevel = 'info' | 'success' | 'warn' | 'error';

export interface ToastState {
  id: number;
  message: string;
  level: ToastLevel;
  durationMs: number;
  visible: boolean;
}

export type DialogMode = 'confirm' | 'alert';

export interface ConfirmOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  returnDetail?: boolean;
  deferIfAlertOpen?: boolean;
}

export interface AlertOptions {
  title?: string;
  confirmText?: string;
  danger?: boolean;
  monoText?: string;
}

export interface ConfirmDetailResult {
  confirmed: boolean;
  explicitCancel: boolean;
  busy: boolean;
}

export interface ActiveDialogState {
  mode: DialogMode;
  title: string;
  message: string;
  monoText: string;
  confirmText: string;
  cancelText: string;
  danger: boolean;
}

interface QueuedAlertEntry {
  message: string;
  options: AlertOptions;
  resolve: () => void;
}

type PendingDialogResolver = (result: boolean | ConfirmDetailResult) => void;

export const openModals = signal<ModalId[]>([]);
export const activeToast = signal<ToastState | null>(null);
export const activeDialog = signal<ActiveDialogState | null>(null);
export const queuedAlertCount = signal<number>(0);

export const topModal = computed<ModalId | null>(() => {
  const stack = openModals.value;
  return stack.length > 0 ? stack[stack.length - 1] : null;
});

export const hasOpenOverlay = computed<boolean>(
  () => activeDialog.value !== null || openModals.value.length > 0
);

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDialogResolve: PendingDialogResolver | null = null;
let pendingDialogMode: DialogMode | null = null;
let pendingReturnDetail = false;
const alertQueue: QueuedAlertEntry[] = [];

function clearToastTimer(): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function makeConfirmResult(
  returnDetail: boolean,
  confirmed: boolean,
  explicitCancel = false,
  busy = false
): boolean | ConfirmDetailResult {
  return returnDetail
    ? {
        confirmed: Boolean(confirmed),
        explicitCancel: Boolean(explicitCancel),
        busy: Boolean(busy)
      }
    : Boolean(confirmed);
}

export function isModalOpen(id: ModalId): boolean {
  return openModals.value.includes(id);
}

export function openModal(id: ModalId): void {
  if (!id) return;
  const current = openModals.value;
  if (current[current.length - 1] === id) return;
  const filtered = current.filter((item) => item !== id);
  openModals.value = [...filtered, id];
}

export function closeModal(id: ModalId): void {
  if (!id) return;
  const current = openModals.value;
  if (!current.includes(id)) return;
  openModals.value = current.filter((item) => item !== id);
}

export function closeTopModal(): ModalId | null {
  const current = openModals.value;
  if (current.length === 0) return null;
  const closed = current[current.length - 1];
  openModals.value = current.slice(0, -1);
  return closed;
}

export function closeAllModals(): void {
  if (openModals.value.length > 0) {
    openModals.value = [];
  }
}

export function showToast(
  message: string,
  durationMs = 2500,
  level: ToastLevel = 'info',
  options?: { autoDismiss?: boolean }
): number {
  const text = String(message || '');
  if (!text) return toastSeq;

  clearToastTimer();
  const safeDuration = Math.max(800, Number(durationMs) || 2500);
  const id = ++toastSeq;

  activeToast.value = {
    id,
    message: text,
    level,
    durationMs: safeDuration,
    visible: true
  };

  if (options?.autoDismiss !== false) {
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (activeToast.value && activeToast.value.id === id) {
        activeToast.value = { ...activeToast.value, visible: false };
      }
    }, safeDuration);
  }

  return id;
}

export function dismissToast(): void {
  clearToastTimer();
  if (activeToast.value?.visible) {
    activeToast.value = { ...activeToast.value, visible: false };
  }
}

export function openConfirm(
  message: string,
  options: ConfirmOptions & { returnDetail: true }
): Promise<ConfirmDetailResult>;
export function openConfirm(
  message: string,
  options?: ConfirmOptions & { returnDetail?: false }
): Promise<boolean>;
export function openConfirm(
  message: string,
  options: ConfirmOptions = {}
): Promise<boolean | ConfirmDetailResult> {
  const returnDetail = Boolean(options.returnDetail);

  if (pendingDialogResolve) {
    if (pendingDialogMode === 'alert' && !options.deferIfAlertOpen) {
      resolveDialog(false, { skipQueue: true });
    } else {
      return Promise.resolve(makeConfirmResult(returnDetail, false, false, true));
    }
  }

  pendingDialogMode = 'confirm';
  pendingReturnDetail = returnDetail;

  activeDialog.value = {
    mode: 'confirm',
    title: options.title || 'Подтверждение',
    message: String(message || ''),
    monoText: '',
    confirmText: options.confirmText || 'Продолжить',
    cancelText: options.cancelText || 'Отмена',
    danger: Boolean(options.danger)
  };

  return new Promise<boolean | ConfirmDetailResult>((resolve) => {
    pendingDialogResolve = resolve;
  });
}

export function openAlert(message: string, options: AlertOptions = {}): Promise<void> {
  if (pendingDialogResolve) {
    return new Promise<void>((resolve) => {
      alertQueue.push({ message: String(message || ''), options, resolve });
      queuedAlertCount.value = alertQueue.length;
    });
  }

  pendingDialogMode = 'alert';
  pendingReturnDetail = false;

  activeDialog.value = {
    mode: 'alert',
    title: options.title || 'Уведомление',
    message: String(message || ''),
    monoText: options.monoText ? String(options.monoText) : '',
    confirmText: options.confirmText || 'Понятно',
    cancelText: '',
    danger: Boolean(options.danger)
  };

  return new Promise<void>((resolve) => {
    pendingDialogResolve = () => resolve();
  });
}

export function resolveDialog(
  confirmed: boolean,
  options: { skipQueue?: boolean; explicitCancel?: boolean } = {}
): void {
  const resolver = pendingDialogResolve;
  const returnDetail = pendingReturnDetail;

  batch(() => {
    pendingDialogResolve = null;
    pendingDialogMode = null;
    pendingReturnDetail = false;
    activeDialog.value = null;
    queuedAlertCount.value = alertQueue.length;
  });

  if (resolver) {
    resolver(makeConfirmResult(returnDetail, confirmed, Boolean(options.explicitCancel), false));
  }

  if (!options.skipQueue && !pendingDialogResolve && alertQueue.length > 0) {
    const next = alertQueue.shift();
    queuedAlertCount.value = alertQueue.length;
    if (next) {
      openAlert(next.message, next.options).then(() => next.resolve());
    }
  }
}

export function cancelPendingConfirm(): void {
  if (pendingDialogResolve && pendingDialogMode === 'confirm') {
    resolveDialog(false, { explicitCancel: false });
  }
}

/**
 * Мост синхронизации состояния диалогов из legacy `src/app.js` (Strangler Fig).
 * Не трогает внутренние Promise-резолверы стора, пока DOM-диалог остаётся в `app.js`.
 */
export function syncDialogState(state: ActiveDialogState | null, queueLength = 0): void {
  batch(() => {
    activeDialog.value = state ? { ...state } : null;
    queuedAlertCount.value = Math.max(0, Number(queueLength) || 0);
  });
}

export function resetModalsState(): void {
  clearToastTimer();
  const resolver = pendingDialogResolve;
  const returnDetail = pendingReturnDetail;
  pendingDialogResolve = null;
  pendingDialogMode = null;
  pendingReturnDetail = false;
  while (alertQueue.length > 0) {
    const item = alertQueue.shift();
    item?.resolve();
  }
  batch(() => {
    openModals.value = [];
    activeToast.value = null;
    activeDialog.value = null;
    queuedAlertCount.value = 0;
  });
  if (resolver) {
    resolver(makeConfirmResult(returnDetail, false, false, false));
  }
}

export const modalsStore = {
  openModals,
  activeToast,
  activeDialog,
  queuedAlertCount,
  topModal,
  hasOpenOverlay,
  isModalOpen,
  openModal,
  closeModal,
  closeTopModal,
  closeAllModals,
  showToast,
  dismissToast,
  openConfirm,
  openAlert,
  resolveDialog,
  cancelPendingConfirm,
  syncDialogState,
  resetModalsState
};
