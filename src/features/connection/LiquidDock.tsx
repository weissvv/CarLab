/**
 * Нижний парящий стеклянный док (Apple Floating Liquid Dock) с Liquid Glider,
 * бейджем ошибок DTC, интеллектуальным автоскрытием и мини-хэндлом возврата.
 */

import { useEffect, useRef } from 'preact/hooks';
import { hasOpenOverlay } from '../../state/modals';
import { type AppTabId, activeTab } from '../../state/session';
import { type ConnectionHost, dockDtcBadgeCount, dockHidden } from './store';

const TAB_ORDER: readonly AppTabId[] = [
  'tab-dashboard',
  'tab-dtc',
  'tab-adc',
  'tab-actuators',
  'tab-terminal'
];

const INACTIVITY_MS = 4000;

function isEditableTarget(el: EventTarget | null): boolean {
  if (!el || !(el instanceof Element)) return false;
  return el.matches(
    'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"])'
  );
}

export interface LiquidDockProps {
  host: ConnectionHost;
}

export function LiquidDock({ host }: LiquidDockProps) {
  const currentTab = activeTab.value;
  const dtcCount = dockDtcBadgeCount.value;
  const hidden = dockHidden.value;
  const activeIndex = Math.max(0, TAB_ORDER.indexOf(currentTab));
  const resetTimerRef = useRef<((ev?: Event) => void) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let dockShowRaf = 0;
    let lastScrollTop = 0;
    let isInputFocused = false;

    const showDock = (): void => {
      if (isInputFocused || !dockHidden.value || dockShowRaf) return;
      const run = (): void => {
        dockShowRaf = 0;
        if (!isInputFocused) dockHidden.value = false;
      };
      if (typeof requestAnimationFrame === 'function') {
        dockShowRaf = requestAnimationFrame(run);
      } else {
        run();
      }
    };

    const hideDock = (): void => {
      if (host.isDashboardEditMode()) return;
      if (hasOpenOverlay.value && !isInputFocused) return;
      if (dockShowRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dockShowRaf);
        dockShowRaf = 0;
      }
      dockHidden.value = true;
    };

    const resetTimer = (ev?: Event): void => {
      if (isInputFocused || (ev && isEditableTarget(ev.target))) return;
      showDock();
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(hideDock, INACTIVITY_MS);
    };

    resetTimerRef.current = resetTimer;

    let disposed = false;
    let focusOutTimer: ReturnType<typeof setTimeout> | null = null;

    const onFocusIn = (e: FocusEvent): void => {
      if (isEditableTarget(e.target)) {
        if (focusOutTimer) {
          clearTimeout(focusOutTimer);
          focusOutTimer = null;
        }
        isInputFocused = true;
        if (hideTimer) clearTimeout(hideTimer);
        dockHidden.value = true;
        document.body?.classList.add('keyboard-open');
      }
    };

    const onFocusOut = (): void => {
      if (focusOutTimer) clearTimeout(focusOutTimer);
      focusOutTimer = setTimeout(() => {
        focusOutTimer = null;
        if (disposed) return;
        if (!isEditableTarget(document.activeElement)) {
          isInputFocused = false;
          document.body?.classList.remove('keyboard-open');
          resetTimer();
        }
      }, 80);
    };

    const scrollView = document.querySelector('.app-scroll-view');
    const onScroll = (): void => {
      const st = scrollView ? scrollView.scrollTop || 0 : 0;
      if (st > lastScrollTop + 12 && st > 48) {
        if (hideTimer) clearTimeout(hideTimer);
        hideDock();
      } else if (st < lastScrollTop - 8 || st <= 20) {
        resetTimer();
      }
      lastScrollTop = Math.max(0, st);
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('pointerdown', resetTimer, { passive: true, capture: true });
    window.addEventListener('keydown', resetTimer, { passive: true, capture: true });
    scrollView?.addEventListener('scroll', onScroll, { passive: true });
    resetTimer();

    return () => {
      disposed = true;
      resetTimerRef.current = null;
      if (hideTimer) clearTimeout(hideTimer);
      if (focusOutTimer) clearTimeout(focusOutTimer);
      if (dockShowRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dockShowRaf);
      }
      document.body?.classList.remove('keyboard-open');
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('pointerdown', resetTimer, true);
      window.removeEventListener('keydown', resetTimer, true);
      scrollView?.removeEventListener('scroll', onScroll);
    };
  }, [host]);

  const onTabClick = (tabId: AppTabId): void => {
    host.switchTab(tabId);
    dockHidden.value = false;
    resetTimerRef.current?.();
  };

  return (
    <>
      <nav
        class={hidden ? 'liquid-dock dock-hidden' : 'liquid-dock'}
        aria-label="Основная навигация"
        style={{ '--dock-active-index': String(activeIndex) } as Record<string, string>}
        onMouseEnter={() => {
          dockHidden.value = false;
        }}
        onMouseLeave={() => {
          resetTimerRef.current?.();
        }}
      >
        <div class="dock-glider" id="dockGlider" aria-hidden="true" />

        <button
          class={currentTab === 'tab-dashboard' ? 'dock-item active' : 'dock-item'}
          data-tab="tab-dashboard"
          type="button"
          onClick={() => onTabClick('tab-dashboard')}
        >
          <span class="dock-icon">
            <svg
              class="dock-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path
                class="svg-duotone"
                d="M5.2 18.4a9.2 9.2 0 1 1 13.6 0H5.2Z"
                fill="currentColor"
                stroke="none"
              />
              <path d="M4.9 18.4A9.6 9.6 0 1 1 19.1 18.4" />
              <path d="M17.2 7.6A6.8 6.8 0 0 1 18.8 13" strokeOpacity="0.5" strokeWidth="2.1" />
              <path
                d="M12 5.4v1.4M6.7 7.7l1 1M5.4 13h1.4"
                strokeWidth="1.55"
                strokeOpacity="0.65"
              />
              <path class="dock-needle" d="M12 13l4.4-4.4" strokeWidth="2.15" />
              <circle cx="12" cy="13" r="2.1" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <span class="dock-label">Панель</span>
        </button>

        <button
          class={currentTab === 'tab-dtc' ? 'dock-item active' : 'dock-item'}
          data-tab="tab-dtc"
          type="button"
          onClick={() => onTabClick('tab-dtc')}
        >
          <span class="dock-icon">
            <svg
              class="dock-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path
                class="svg-duotone"
                d="M6 9.5h3l1.5-2h5l1.5 2h1.5a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H16l-1.5 1.5h-5L8 17.5H6a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 6 9.5Z"
                fill="currentColor"
                stroke="none"
              />
              <path d="M6 9.5h3l1.5-2h5l1.5 2h1.5a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H16l-1.5 1.5h-5L8 17.5H6a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 6 9.5Z" />
              <path d="M2.5 11v4.5M4.5 13.2h-2M10.5 5.5h5M13 5.5v2" />
              <path d="M13.2 10.8l-1.7 2.5h2.2l-1.5 2.6" strokeWidth="1.75" />
            </svg>
            <span
              class="dock-badge"
              id="dockDtcBadge"
              style={{ display: dtcCount > 0 ? 'inline-block' : 'none' }}
            >
              {dtcCount}
            </span>
          </span>
          <span class="dock-label">Ошибки</span>
        </button>

        <button
          class={currentTab === 'tab-adc' ? 'dock-item active' : 'dock-item'}
          data-tab="tab-adc"
          type="button"
          onClick={() => onTabClick('tab-adc')}
        >
          <span class="dock-icon">
            <svg
              class="dock-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect
                class="svg-duotone"
                x="3"
                y="4.5"
                width="18"
                height="15"
                rx="3.5"
                fill="currentColor"
                stroke="none"
              />
              <rect x="3" y="4.5" width="18" height="15" rx="3.5" />
              <path d="M5.5 12h2.3l1.9-4.2 2.8 8.4 2.3-5.6 1.6 1.4h2.1" strokeWidth="1.9" />
              <circle cx="9.7" cy="7.8" r="1.15" fill="currentColor" stroke="none" />
              <circle cx="14.8" cy="10.6" r="1.15" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <span class="dock-label">АЦП</span>
        </button>

        <button
          class={currentTab === 'tab-actuators' ? 'dock-item active' : 'dock-item'}
          data-tab="tab-actuators"
          type="button"
          onClick={() => onTabClick('tab-actuators')}
        >
          <span class="dock-icon">
            <svg
              class="dock-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle
                class="svg-duotone"
                cx="12"
                cy="12"
                r="7.4"
                fill="currentColor"
                stroke="none"
              />
              <path
                d="M12 3.2v1.9M12 18.9v1.9M3.2 12h1.9M18.9 12h1.9M5.8 5.8l1.35 1.35M16.85 16.85l1.35 1.35M18.2 5.8l-1.35 1.35M7.15 16.85L5.8 18.2"
                strokeWidth="2"
              />
              <circle cx="12" cy="12" r="6.8" />
              <path
                d="M12.7 8.4L9.8 12.4h2.5l-.9 3.2 3-4h-2.5l.8-3.2Z"
                fill="currentColor"
                stroke="none"
              />
            </svg>
          </span>
          <span class="dock-label">Тесты</span>
        </button>

        <button
          class={currentTab === 'tab-terminal' ? 'dock-item active' : 'dock-item'}
          data-tab="tab-terminal"
          type="button"
          onClick={() => onTabClick('tab-terminal')}
        >
          <span class="dock-icon">
            <svg
              class="dock-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect
                class="svg-duotone"
                x="2.5"
                y="4.5"
                width="19"
                height="15"
                rx="3.5"
                fill="currentColor"
                stroke="none"
              />
              <rect x="2.5" y="4.5" width="19" height="15" rx="3.5" />
              <path d="M7 9.5l3 2.5-3 2.5" strokeWidth="2.1" />
              <line x1="12.5" y1="14.5" x2="16.8" y2="14.5" strokeWidth="2.1" />
            </svg>
          </span>
          <span class="dock-label">Терминал</span>
        </button>
      </nav>

      <button
        id="dockPeekHandle"
        class="dock-peek-handle"
        type="button"
        aria-label="Показать панель навигации"
        title="Показать меню"
        onClick={(e) => {
          e.stopPropagation();
          dockHidden.value = false;
          resetTimerRef.current?.();
        }}
      >
        <span class="dock-peek-bar" />
      </button>
    </>
  );
}
