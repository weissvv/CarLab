/**
 * Единый контроллер Drag & Drop и долгого нажатия приборной панели на Pointer Events:
 *  - Долгое нажатие вне Jiggle Mode (700 мс touch/pen) -> вход в Jiggle Mode
 *  - Удержание в Jiggle Mode: 500 мс (touch/pen), 350 мс (mouse)
 *  - Автоскролл у верхнего/нижнего края, подсветка `.is-drop-target` и прямой swap двух виджетов
 */

export const POINTER_DND_TOUCH_HOLD_MS = 500;
export const POINTER_DND_MOUSE_HOLD_MS = 350;
export const POINTER_DND_ENTER_EDIT_HOLD_MS = 700;

export interface PointerDndOptions {
  container: HTMLElement;
  isEditMode: () => boolean;
  isDashboardActive: () => boolean;
  onEnterEditMode: () => void;
  onSwap: (sourceWidgetId: string, targetWidgetId: string) => void;
}

export interface PointerDndController {
  cleanup(): void;
  destroy(): void;
}

function vibrateSafe(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore vibration errors
  }
}

export function attachPointerDnd(options: PointerDndOptions): PointerDndController {
  const { container, isEditMode, isDashboardActive, onEnterEditMode, onSwap } = options;

  let activePointerId: number | null = null;
  let activePointerType = 'mouse';
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;
  let autoScrollTimer: ReturnType<typeof setInterval> | null = null;

  let candidateEl: HTMLElement | null = null;
  let draggedEl: HTMLElement | null = null;
  let currentDropTarget: HTMLElement | null = null;
  let isDragging = false;
  let startX = 0;
  let startY = 0;
  let lastClientX = 0;
  let lastClientY = 0;
  const activeTouchPointers = new Set<number>();

  const stopAutoScroll = (): void => {
    if (autoScrollTimer !== null) {
      clearInterval(autoScrollTimer);
      autoScrollTimer = null;
    }
  };

  const clearTimers = (): void => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  let touchScrollBlockerAttached = false;

  const onTouchMovePreventScroll = (e: TouchEvent): void => {
    if (isDragging && e.cancelable) {
      e.preventDefault();
    }
  };

  const attachTouchScrollBlocker = (): void => {
    if (touchScrollBlockerAttached) return;
    touchScrollBlockerAttached = true;
    container.addEventListener('touchmove', onTouchMovePreventScroll, { passive: false });
  };

  const detachTouchScrollBlocker = (): void => {
    if (!touchScrollBlockerAttached) return;
    touchScrollBlockerAttached = false;
    container.removeEventListener('touchmove', onTouchMovePreventScroll);
  };

  const cleanup = (clearTouches = false): void => {
    detachTouchScrollBlocker();
    stopAutoScroll();
    clearTimers();
    if (clearTouches) activeTouchPointers.clear();
    if (currentDropTarget) {
      currentDropTarget.classList.remove('is-drop-target');
      currentDropTarget = null;
    }
    if (draggedEl) {
      draggedEl.classList.remove('is-dragging');
      draggedEl.style.transform = '';
      draggedEl.style.zIndex = '';
      draggedEl.style.pointerEvents = '';
      if (activePointerId !== null) {
        try {
          if (draggedEl.hasPointerCapture?.(activePointerId)) {
            draggedEl.releasePointerCapture(activePointerId);
          }
        } catch {
          // ignore
        }
      }
      draggedEl = null;
    }
    candidateEl = null;
    activePointerId = null;
    isDragging = false;
  };

  const startAutoScrollIfNeeded = (): void => {
    const scrollView =
      container.closest('.app-scroll-view') || document.querySelector('.app-scroll-view');
    if (!scrollView) return;

    const stepScroll = (): void => {
      if (!draggedEl || !isEditMode()) {
        stopAutoScroll();
        return;
      }
      let deltaY = 0;
      if (lastClientY > window.innerHeight - 115) deltaY = 10;
      else if (lastClientY < 115) deltaY = -10;
      if (deltaY === 0) {
        stopAutoScroll();
        return;
      }
      const prevTop = scrollView.scrollTop;
      scrollView.scrollBy({ top: deltaY, behavior: 'auto' });
      const scrolled = scrollView.scrollTop - prevTop;
      if (scrolled !== 0) {
        startY -= scrolled;
        draggedEl.style.transform = `translate3d(${lastClientX - startX}px, ${lastClientY - startY}px, 0) scale(1.06)`;
      }
    };

    if (lastClientY > window.innerHeight - 115 || lastClientY < 115) {
      if (autoScrollTimer === null) {
        autoScrollTimer = setInterval(stepScroll, 24);
      }
    } else {
      stopAutoScroll();
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      activeTouchPointers.add(e.pointerId);
      if (activeTouchPointers.size > 1) {
        if (!isDragging) cleanup();
        return;
      }
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // 1. Вне Jiggle Mode — долгое удержание (700 мс) для входа в режим редактирования
    if (!isEditMode()) {
      if (e.pointerType === 'mouse') return;
      if (target.closest('button, input, a, select')) return;
      cleanup();
      activePointerId = e.pointerId;
      activePointerType = e.pointerType;
      startX = e.clientX;
      startY = e.clientY;
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (!isDashboardActive() || isEditMode()) return;
        vibrateSafe(50);
        onEnterEditMode();
      }, POINTER_DND_ENTER_EDIT_HOLD_MS);
      return;
    }

    // 2. Внутри Jiggle Mode — захват виджета для перетаскивания
    const widget = target.closest('.dashboard-widget') as HTMLElement | null;
    if (!widget || target.closest('.widget-action-btn, .flags-edit-btn')) return;

    cleanup();
    activePointerId = e.pointerId;
    activePointerType = e.pointerType || 'mouse';
    candidateEl = widget;
    startX = e.clientX;
    startY = e.clientY;
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    isDragging = false;

    const holdDelayMs =
      activePointerType === 'mouse' ? POINTER_DND_MOUSE_HOLD_MS : POINTER_DND_TOUCH_HOLD_MS;

    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (!isEditMode() || !candidateEl) return;
      isDragging = true;
      attachTouchScrollBlocker();
      draggedEl = candidateEl;
      draggedEl.classList.add('is-dragging');
      draggedEl.style.transform = 'translate3d(0, 0, 0) scale(1.06)';
      if (activePointerId !== null) {
        try {
          draggedEl.setPointerCapture?.(activePointerId);
        } catch {
          // ignore capture error
        }
      }
      if (activePointerType !== 'mouse') {
        vibrateSafe([40, 30, 40]);
      }
    }, holdDelayMs);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const dist = Math.hypot(dx, dy);

    if (longPressTimer !== null) {
      if (dist > 10) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
        activePointerId = null;
      }
      return;
    }

    if (!isEditMode() || !candidateEl) return;

    if (!isDragging) {
      const cancelThreshold = activePointerType === 'mouse' ? 8 : 12;
      if (dist > cancelThreshold) {
        cleanup();
      }
      return;
    }

    if (draggedEl) {
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      draggedEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.06)`;
      startAutoScrollIfNeeded();

      const elemBelow = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const targetWidget = elemBelow?.closest('.dashboard-widget') as HTMLElement | null;
      if (targetWidget && targetWidget !== draggedEl && targetWidget.parentNode === container) {
        if (currentDropTarget !== targetWidget) {
          currentDropTarget?.classList.remove('is-drop-target');
          currentDropTarget = targetWidget;
          currentDropTarget.classList.add('is-drop-target');
          if (activePointerType !== 'mouse') vibrateSafe(12);
        }
      } else if (currentDropTarget) {
        currentDropTarget.classList.remove('is-drop-target');
        currentDropTarget = null;
      }
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') activeTouchPointers.delete(e.pointerId);
    if (activePointerId === null || e.pointerId !== activePointerId) return;

    if (isDragging && draggedEl && currentDropTarget && currentDropTarget !== draggedEl) {
      const fromId = draggedEl.getAttribute('data-widget-id');
      const toId = currentDropTarget.getAttribute('data-widget-id');
      if (fromId && toId && fromId !== toId) {
        vibrateSafe(40);
        onSwap(fromId, toId);
      }
    }
    cleanup();
  };

  const onPointerCancel = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') activeTouchPointers.delete(e.pointerId);
    if (activePointerId !== null && e.pointerId === activePointerId) {
      cleanup();
    }
  };

  const onContextMenu = (): void => {
    if (isDragging) cleanup();
  };

  const onWindowBlur = (): void => {
    cleanup(true);
  };

  container.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('contextmenu', onContextMenu);

  return {
    cleanup: () => cleanup(),
    destroy() {
      cleanup(true);
      container.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      detachTouchScrollBlocker();
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('contextmenu', onContextMenu);
    }
  };
}
