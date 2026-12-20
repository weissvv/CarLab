/**
 * Контроллер обновлений PWA (virtual:pwa-register) и информационных диалогов шапки.
 */

import { signal } from '@preact/signals';
import { APP_VERSION } from '../../core/session-types';
import { openAlert, openConfirm } from '../../state/modals';
import { M73Native } from '../../transports/native-bridge';
import type { RegisterSwFn } from './platform-keepers';
import type { ConnectionHost } from './store';

export const pwaUpdateReady = signal<boolean>(false);

let pwaUpdaterInitialized = false;
let swUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let reloadingForSwUpdate = false;
let checkingSwUpdate = false;

export function markSwUpdateReady(): void {
  pwaUpdateReady.value = true;
}

export function resetPwaUpdaterState(): void {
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
    const ver = info.version || APP_VERSION;
    const build = info.build || '1';
    const bundleId = info.bundleId || 'io.github.weissvv.carlab';
    if (platform === 'android') {
      await openAlert(
        `Нативное приложение Android (Capacitor)\n` +
          `Версия сборки: v${ver} (build ${build})\n` +
          `Фоновая запись: Android Foreground Service (BLE)\n\n` +
          `Сборка .apk выполняется через Gradle / GitHub Actions.`,
        { title: `CarLab — ${APP_VERSION}`, monoText: `Application ID: ${bundleId}` }
      );
      return;
    }
    const audioMode = host.isNativeBgAudioEnabled()
      ? 'включена (CoreBluetooth + тихое аудио)'
      : 'только CoreBluetooth (без аудио)';
    await openAlert(
      `Нативное приложение iOS (Capacitor)\n` +
        `Версия сборки: v${ver} (build ${build})\n` +
        `Фоновая запись: ${audioMode}\n\n` +
        `Обновления .ipa и продление 7-дневной подписи выполняются через SideStore по source.json.`,
      { title: `CarLab — ${APP_VERSION}`, monoText: `Bundle ID: ${bundleId}` }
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
      ? 'Активен (оффлайн готов)'
      : 'Не активен (обновите страницу с интернетом)';
  }
  const updatePendingNote =
    pwaUpdateReady.value && !canReloadNow()
      ? 'Доступно обновление приложения: отключитесь от ЭБУ (и сохраните поездку, если есть несохранённая) и нажмите на бейдж версии ещё раз.\n\n'
      : '';
  await openAlert(
    `${updatePendingNote}Service Worker: ${swStatus}\n\n` +
      `CarLab ${APP_VERSION} — мультипротокольный сканер (Preact + Signals, iOS SideStore / Android APK / PWA).`,
    { title: `CarLab — ${APP_VERSION}` }
  );
}

export function showCadenceInfo(host: ConnectionHost): void {
  if (host.isObd2Mode()) {
    const { bus, pidCount } = host.getObdBusSummary();
    void openAlert(
      `Режим опроса: ${host.getActiveProfileName()} (Релиз ${APP_VERSION})\n\n` +
        `• Транспорт: ${host.getTransportLabel()}\n` +
        `• Шина / протокол: ${bus}\n` +
        `• Поддерживаемые PID (Mode 01): ${pidCount || 'по профилю'}\n` +
        `• Умный опрос: активны только видимые виджеты + выбранный канал осциллографа\n` +
        `• Multi-PID + адаптивный суффикс CAN: автоматическая подстройка под ЭБУ`,
      { title: `Режим опроса (${host.getActiveProfileBadge()})` }
    );
    return;
  }
  const suffix = host.getM73SuffixSupported();
  const suffixInfo =
    suffix === true
      ? 'Включен (21011 / 21031, закрытие кадра 0 мс)'
      : suffix === false
        ? 'Отключен адаптером (стандартный 2101)'
        : 'Определяется...';
  void openAlert(
    `Режим опроса: Турбо + Конвейер (Релиз ${APP_VERSION})\n\n` +
      `• Адаптивный тайминг: AT AT 2\n` +
      `• Таймаут шины: AT ST 10 (~64 мс, на сервисных операциях временно AT ST 40)\n` +
      `• Турбо-суффикс кадра: ${suffixInfo}\n` +
      `• Конвейер (Request Pipelining): Активен (BLE-запрос параллельно с рендером CPU)\n` +
      `• Главная панель (21011, 79 байт): до 4.1–4.5 Гц (~225–245 мс)\n` +
      `• Вкладка АЦП (21031 + синхронизация 2101 раз в ~3 с): ~5.0–5.3 Гц`,
    { title: 'Режим опроса K-Line' }
  );
}
