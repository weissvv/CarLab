/**
 * Точка входа CarLab (Preact + Signals):
 *  - Инициализирует рантайм, сохраняет фасад `window.M73App` для нативного моста и логгеров
 *  - Подключает `virtual:pwa-register` вне `__CAPACITOR_BUILD__`
 *  - Монтирует `<App />` в `#app`
 */

import './styles.css';
import { registerSW } from 'virtual:pwa-register';
import { render } from 'preact';
import { App } from './App';
import { createCarLabRuntime, type M73AppFacade } from './app-runtime';
import { ItelmaM73Protocol } from './core/protocols/m73';
import { APP_VERSION } from './core/session-types';
import { M73Native } from './transports/native-bridge';

interface CarLabWindow extends Window {
  M73_APP_VERSION?: string;
  M73Native?: typeof M73Native;
  M73App?: M73AppFacade;
}

ItelmaM73Protocol.bgFrozenChecker = () => {
  if (M73Native.isNative()) return false;
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
};

function bootCarLab(): void {
  const win = typeof window !== 'undefined' ? (window as CarLabWindow) : null;
  if (win) {
    win.M73_APP_VERSION = APP_VERSION;
    win.M73Native = M73Native;
  }

  const runtime = createCarLabRuntime();

  if (win) {
    win.M73App = runtime.facade;
  }

  if (!__CAPACITOR_BUILD__) {
    runtime.facade.initPwaUpdater(registerSW);
  }

  const rootEl = typeof document !== 'undefined' ? document.getElementById('app') : null;
  if (rootEl) {
    render(<App runtime={runtime} />, rootEl);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootCarLab, { once: true });
  } else {
    bootCarLab();
  }
}
