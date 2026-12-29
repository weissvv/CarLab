/**
 * Виброустойчивый tap-обработчик для кнопок регуляторов на iOS WebKit / Bluefy.
 * При работающем двигателе микродвижение пальца (5–15 px) внутри scroll-контейнера
 * отменяет синтетический click; pointerdown/pointerup с допуском <= 18 px,
 * проверкой scrollTop <= 8 px и дедупликацией click гарантирует срабатывание с 1-го тапа.
 */

export const VIBRO_MAX_POINTER_DRIFT_PX = 18;
export const VIBRO_MAX_SCROLL_DELTA_PX = 8;
export const VIBRO_MAX_TAP_DURATION_MS = 800;
export const VIBRO_CLICK_DEDUP_MS = 550;

export interface VibroTapGeometry {
  distPx: number;
  scrollDeltaPx: number;
  elapsedMs: number;
}

export function isVibroTapValid(g: VibroTapGeometry): boolean {
  return (
    g.distPx <= VIBRO_MAX_POINTER_DRIFT_PX &&
    g.scrollDeltaPx <= VIBRO_MAX_SCROLL_DELTA_PX &&
    g.elapsedMs >= 0 &&
    g.elapsedMs < VIBRO_MAX_TAP_DURATION_MS
  );
}

interface TouchPressState {
  btn: HTMLButtonElement;
  pointerId: number;
  x: number;
  y: number;
  scrollTop: number;
  at: number;
}

export interface VibroTapHandlers {
  onPointerDown(e: PointerEvent): void;
  onPointerUp(e: PointerEvent): void;
  onPointerCancel(): void;
  onClick(e: MouseEvent): void;
  reset(): void;
}

function findRegulatorButton(target: EventTarget | null): HTMLButtonElement | null {
  if (!target || typeof (target as Element).closest !== 'function') return null;
  const el = (target as Element).closest(
    'button[data-reg-release], button[data-reg-apply], button[data-reg-adjust], button[data-reg-read]'
  );
  return el as HTMLButtonElement | null;
}

function getScrollTop(): number {
  if (typeof document === 'undefined') return 0;
  const scrollEl = document.querySelector('.app-scroll-view');
  return scrollEl ? scrollEl.scrollTop || 0 : 0;
}

export function createVibroTapController(
  dispatchButton: (btn: HTMLButtonElement) => void
): VibroTapHandlers {
  let activePress: TouchPressState | null = null;
  const lastTouchTapMap = new WeakMap<HTMLButtonElement, number>();

  return {
    onPointerDown(e: PointerEvent) {
      if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
      const btn = findRegulatorButton(e.target);
      if (!btn || btn.disabled) {
        activePress = null;
        return;
      }
      activePress = {
        btn,
        pointerId: e.pointerId,
        x: e.clientX || 0,
        y: e.clientY || 0,
        scrollTop: getScrollTop(),
        at: performance.now()
      };
    },

    onPointerUp(e: PointerEvent) {
      if (!activePress || e.pointerId !== activePress.pointerId) return;
      const press = activePress;
      activePress = null;

      const scrollDeltaPx = Math.abs(getScrollTop() - press.scrollTop);
      const distPx = Math.hypot((e.clientX || 0) - press.x, (e.clientY || 0) - press.y);
      const elapsedMs = performance.now() - press.at;

      if (
        press.btn.isConnected &&
        !press.btn.disabled &&
        isVibroTapValid({ distPx, scrollDeltaPx, elapsedMs }) &&
        findRegulatorButton(e.target) === press.btn
      ) {
        lastTouchTapMap.set(press.btn, performance.now());
        dispatchButton(press.btn);
      }
    },

    onPointerCancel() {
      activePress = null;
    },

    onClick(e: MouseEvent) {
      const btn = findRegulatorButton(e.target);
      if (!btn || btn.disabled) return;
      const lastTap = lastTouchTapMap.get(btn);
      if (lastTap !== undefined && performance.now() - lastTap < VIBRO_CLICK_DEDUP_MS) {
        return;
      }
      dispatchButton(btn);
    },

    reset() {
      activePress = null;
    }
  };
}
