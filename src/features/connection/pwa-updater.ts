/**
 * Контроллер обновлений PWA (virtual:pwa-register) и информационных диалогов шапки.
 */

import { signal } from '@preact/signals';
import { APP_VERSION } from '../../core/session-types';
import { openAlert, openConfirm } from '../../state/modals';
import { M73Native } from '../../transports/native-bridge';
import type { RegisterSwFn } from './platform-keepers';

export interface ConnectionHost {
  isNativeApp(): boolean;
  getNativePlatform(): string;
  isNativeBgAudioEnabled(): boolean;
  isConnected(): boolean;
  isConnectingOrTransitioning(): boolean;
  isRecordingOrUnsaved(): boolean;
  isObd2Mode(): boolean;
  getActiveProfileName(): string;
  getActiveProfileBadge(): string;
  getTransportLabel(): string;
  getObdBusSummary(): { bus: string; pidCount: number };
  getM73SuffixSupported(): boolean | null;
  toggleConnection(): Promise<void>;
  switchTab(tabId: string): void;
  openVehicleProfileModal(): void;
  openSpeedTestModal(): void;
  toggleDashboardEditMode(): void;
  isDashboardEditMode(): boolean;
}

export const pwaUpdateReady = signal<boolean>(false);

let pwaUpdaterInitialized = false;
let swUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let reloadingForSwUpdate = false;
let checkingSwUpdate = false;
let lastVisibilityUpdateCheckMs = 0;
let visibilityChangeHandler: (() => void) | null = null;

const SW_VISIBILITY_CHECK_COOLDOWN_MS = 60_000;

export function markSwUpdateReady(): void {
  pwaUpdateReady.value = true;
}

export function resetPwaUpdaterState(): void {
  if (visibilityChangeHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityChangeHandler);
  }
  visibilityChangeHandler = null;
  lastVisibilityUpdateCheckMs = 0;
  pwaUpdateReady.value = false;
  pwaUpdaterInitialized = false;
  swUpdateFn = null;
  swRegistration = null;
  reloadingForSwUpdate = false;
  checkingSwUpdate = false;
}

export function initPwaUpdater(registerSWFn?: RegisterSwFn | null): void {
  if (pwaUpdaterInitialized) return;
  if (M73Native.isNative()) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (typeof registerSWFn !== 'function') return;

  pwaUpdaterInitialized = true;
  const hadController = Boolean(navigator.serviceWorker.controller);

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    visibilityChangeHandler = () => {
      if (document.visibilityState !== 'visible' || !swRegistration) return;
      const now = Date.now();
      if (now - lastVisibilityUpdateCheckMs < SW_VISIBILITY_CHECK_COOLDOWN_MS) return;
      lastVisibilityUpdateCheckMs = now;
      swRegistration.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', visibilityChangeHandler);
  }

  swUpdateFn = registerSWFn({
    immediate: true,
    onNeedRefresh: () => {
      markSwUpdateReady();
    },
    onNeedReload: () => {
      if (reloadingForSwUpdate) {
        window.location.reload();
      } else if (hadController || navigator.serviceWorker.controller) {
        markSwUpdateReady();
      }
    },
    onRegisteredSW: (_swUrl, reg) => {
      swRegistration = reg || null;
      if (!reg) return;
      if (reg.waiting && (hadController || navigator.serviceWorker.controller)) {
        markSwUpdateReady();
      }
      reg.update().catch(() => {});
    },
    onRegisterError: () => {
      // ignore offline SW registration note
    }
  });
}

export async function handleVersionBadgeClick(host: ConnectionHost): Promise<void> {
  if (host.isNativeApp()) {
    const info = ((await M73Native.getAppInfo()) || {}) as Record<string, string>;
    const platform = info.platform || host.getNativePlatform() || 'ios';
    const ver = (info.version || APP_VERSION).replace(/^v/i, '');
    const build = info.build || '1';
    const bundleId = info.bundleId || 'io.github.weissvv.carlab';
    if (platform === 'android') {
      await openAlert(
        `Приложение CarLab для Android\n` +
          `Версия: v${ver} (сборка ${build})\n` +
          `Фоновая запись поездок: поддерживается`,
        { title: `CarLab — ${APP_VERSION}`, monoText: `ID приложения: ${bundleId}` }
      );
      return;
    }
    const audioMode = host.isNativeBgAudioEnabled()
      ? 'включена (удержание связи в фоне)'
      : 'стандартная (без удержания звука)';
    await openAlert(
      `Приложение CarLab для iOS\n` +
        `Версия: v${ver} (сборка ${build})\n` +
        `Фоновая запись поездок: ${audioMode}`,
      { title: `CarLab — ${APP_VERSION}`, monoText: `ID приложения: ${bundleId}` }
    );
    return;
  }

  if (checkingSwUpdate) return;
  checkingSwUpdate = true;
  let swReg: ServiceWorkerRegistration | null = null;
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !M73Native.isNative()) {
      swReg = swRegistration || (await navigator.serviceWorker.getRegistration()) || null;
      if (swReg) {
        swRegistration = swReg;
        await swReg.update();
        if (!swReg.waiting && swReg.installing) {
          const installing = swReg.installing;
          if (installing.state !== 'installed' && installing.state !== 'redundant') {
            await new Promise<void>((resolve) => {
              let done = false;
              const finish = (): void => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                installing.removeEventListener('statechange', onState);
                resolve();
              };
              const onState = (): void => {
                if (installing.state === 'installed' || installing.state === 'redundant') finish();
              };
              const timer = setTimeout(finish, 4000);
              installing.addEventListener('statechange', onState);
            });
          }
        }
        if (swReg.waiting) markSwUpdateReady();
      }
    }
  } catch {
    // ignore SW update check errors
  } finally {
    checkingSwUpdate = false;
  }

  const canReloadNow = (): boolean =>
    Boolean(
      !host.isConnected() && !host.isConnectingOrTransitioning() && !host.isRecordingOrUnsaved()
    );

  if (pwaUpdateReady.value && canReloadNow()) {
    const ok = await openConfirm(
      'Доступна обновлённая версия приложения. Перезагрузить страницу сейчас?',
      { title: 'Доступно обновление', confirmText: 'Перезагрузить' }
    );
    if (ok) {
      if (!canReloadNow()) {
        await openAlert('Обновление отложено: завершите активную сессию или сохраните поездку.', {
          title: 'Обновление отложено'
        });
        return;
      }
      pwaUpdateReady.value = false;
      reloadingForSwUpdate = true;
      if (typeof swUpdateFn === 'function') {
        await swUpdateFn(true).catch(() => {});
        setTimeout(() => window.location.reload(), 1500);
      } else if (swReg?.waiting) {
        swReg.waiting.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(() => window.location.reload(), 1500);
      } else {
        window.location.reload();
      }
      return;
    }
  }

  let swStatus = 'Не поддерживается';
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !M73Native.isNative()) {
    swStatus = navigator.serviceWorker.controller
      ? 'Готово к работе без интернета'
      : 'Обновите страницу при наличии интернета';
  }
  const updatePendingNote =
    pwaUpdateReady.value && !canReloadNow()
      ? 'Доступно обновление приложения: отключитесь от автомобиля (и сохраните поездку, если она не сохранена), затем нажмите на версию ещё раз.\n\n'
      : '';
  const summaryText =
    `${updatePendingNote}Автономный режим: ${swStatus}\n\n` +
    `CarLab ${APP_VERSION} — диагностика автомобиля и бортовой компьютер.`;

  if (!canReloadNow()) {
    await openAlert(summaryText, { title: `CarLab — ${APP_VERSION}` });
    return;
  }

  const shouldForceRefresh = await openConfirm(
    `${summaryText}\n\nЕсли отображается устаревшая версия, можно принудительно обновить приложение при наличии интернета.`,
    {
      title: `CarLab — ${APP_VERSION}`,
      confirmText: 'Обновить кэш',
      cancelText: 'Закрыть'
    }
  );
  if (!shouldForceRefresh) return;
  if (!canReloadNow()) {
    await openAlert('Обновление отложено: завершите активную сессию или сохраните поездку.', {
      title: 'Обновление отложено'
    });
    return;
  }

  const hasNetwork = await checkNetworkForPwaReload();
  if (!hasNetwork) {
    await openAlert('Нет подключения к серверу. Оффлайн-кэш сохранён без изменений.', {
      title: 'Нет сети'
    });
    return;
  }

  try {
    if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key).catch(() => false)));
    }
  } catch {
    // ignore cache clear errors
  }

  try {
    const reg =
      swReg ||
      (typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? await navigator.serviceWorker.getRegistration()
        : null);
    if (reg) {
      await reg.unregister().catch(() => false);
    }
  } catch {
    // ignore SW unregister errors
  }

  window.location.reload();
}

async function checkNetworkForPwaReload(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (typeof fetch !== 'function') return true;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
  try {
    const resp = await fetch(`./index.html?sw_refresh=${Date.now()}`, {
      cache: 'no-store',
      signal: controller?.signal
    });
    return Boolean(resp?.ok);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function showCadenceInfo(host: ConnectionHost): void {
  if (host.isObd2Mode()) {
    const { bus, pidCount } = host.getObdBusSummary();
    void openAlert(
      `Профиль: ${host.getActiveProfileName()} (${APP_VERSION})\n\n` +
        `• Подключение: ${host.getTransportLabel()}\n` +
        `• Тип связи: ${bus}\n` +
        `• Доступных датчиков: ${pidCount || 'по профилю'}\n` +
        `• Умный опрос: запрашиваются только открытые виджеты и выбранный график\n` +
        `• Пакетное чтение: автоматическая подстройка под автомобиль`,
      { title: `Скорость обновления (${host.getActiveProfileBadge()})` }
    );
    return;
  }
  const suffix = host.getM73SuffixSupported();
  const suffixInfo =
    suffix === true
      ? 'Включено (максимальная скорость)'
      : suffix === false
        ? 'Отключено адаптером'
        : 'Определяется...';
  void openAlert(
    `Режим обновления данных: Быстрый (${APP_VERSION})\n\n` +
      `• Подключение: ${host.getTransportLabel()}\n` +
      `• Автоподстройка скорости обмена: активна\n` +
      `• Ускоренное чтение: ${suffixInfo}\n` +
      `• Плавное обновление: запросы к автомобилю идут параллельно с отрисовкой экрана`,
    { title: 'Скорость обновления данных' }
  );
}
