/**
 * Верхняя стеклянная панель навигации CarLab + статусный баннер связи.
 */

import { APP_VERSION } from '../../core/session-types';
import {
  activeProfile,
  connectionState,
  isConnected,
  isObd2Mode,
  linkHealth,
  pollHzText,
  statusBanner
} from '../../state/session';
import { handleVersionBadgeClick, pwaUpdateReady, showCadenceInfo } from './pwa-updater';
import {
  type ConnectionHost,
  connectActionDisabled,
  connectButtonLabel,
  isDashboardTabActive
} from './store';

export interface NavbarHeaderProps {
  host: ConnectionHost;
  isEditMode: boolean;
}

export function NavbarHeader({ host, isEditMode }: NavbarHeaderProps) {
  const conn = connectionState.value;
  const health = linkHealth.value;
  const connected = isConnected.value;
  const profile = activeProfile.value;
  const obd2 = isObd2Mode.value;
  const banner = statusBanner.value;
  const hzText = pollHzText.value;
  const showCustomize = isDashboardTabActive.value;
  const hasUpdate = pwaUpdateReady.value;
  const btnLabel = connectButtonLabel.value;
  const btnDisabled = connectActionDisabled.value;

  const isAdapterSilent = connected && (health === 'adapter_silent' || banner.level === 'danger');
  const isEcuSilent =
    !isAdapterSilent && connected && (health === 'ecu_silent' || banner.level === 'warn');

  const indicatorClass = isAdapterSilent
    ? 'status-pulse adapter-silent'
    : isEcuSilent
      ? 'status-pulse ecu-silent'
      : conn === 'connected' && banner.level === 'normal'
        ? 'status-pulse connected'
        : conn === 'reconnecting' || conn === 'paused_bg'
          ? 'status-pulse reconnecting'
          : 'status-pulse';

  const indicatorTitle = isAdapterSilent
    ? 'Адаптер ELM327 не отвечает (таймаут приёма)'
    : isEcuSilent
      ? 'Адаптер на связи, но ЭБУ не отвечает (проверьте зажигание)'
      : conn === 'connected'
        ? 'Связь с ЭБУ активна'
        : conn === 'reconnecting' || conn === 'paused_bg'
          ? 'Восстановление связи...'
          : 'Не подключено';

  const profileBadgeText = profile.shortBadge || (obd2 ? 'OBD-II' : 'М73');
  const statusText = banner.text || (connected ? 'Подключено к ЭБУ' : 'Не подключено');

  return (
    <>
      <header class="glass-navbar">
        <div class="navbar-brand">
          <span
            class={indicatorClass}
            id="connIndicator"
            role="img"
            data-link-health={connected ? health : 'disconnected'}
            title={indicatorTitle}
            aria-label={indicatorTitle}
          />
          <div class="brand-title-row">
            <button
              type="button"
              class={hasUpdate ? 'brand-version-trigger has-update' : 'brand-version-trigger'}
              id="appVersionBadge"
              title={
                hasUpdate
                  ? 'Доступно обновление — нажмите для перезагрузки'
                  : 'Нажмите для проверки обновлений'
              }
              onClick={() => {
                void handleVersionBadgeClick(host);
              }}
            >
              <span class="brand-name">CarLab</span>
              <span class={hasUpdate ? 'app-version-badge has-update' : 'app-version-badge'}>
                {APP_VERSION}
              </span>
            </button>
            <button
              id="btnVehicleProfile"
              class={obd2 ? 'profile-pill-btn profile-obd2' : 'profile-pill-btn'}
              type="button"
              title="Выбор автомобиля (ВАЗ / Иномарки / VAG)"
              onClick={() => host.openVehicleProfileModal()}
            >
              <span id="vehicleProfileBadge">{profileBadgeText}</span>
            </button>
          </div>
          <span class="status-text" id="connStateText">
            {statusText}
          </span>
        </div>

        <div class="navbar-right">
          <button
            type="button"
            class="cadence-pill"
            title={`Частота опроса K-Line: Турбо + Конвейер ${APP_VERSION}`}
            style={{ border: 'none' }}
            onClick={() => showCadenceInfo(host)}
          >
            <span class="cadence-dot" aria-hidden="true" />
            <span class="cadence-num" id="hzValue">
              {hzText}
            </span>
            <span class="cadence-lbl">Гц</span>
          </button>

          <button
            id="btnSpeedTest"
            class="glass-nav-icon-btn"
            type="button"
            title="Замер динамики (0–100 / 402 м / 100–0)"
            aria-label="Замер динамики"
            onClick={() => host.openSpeedTestModal()}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="13" r="8" />
              <path d="M12 9v4l2.5 1.5" />
              <path d="M9 2h6" />
              <path d="M12 2v3" />
            </svg>
          </button>

          <button
            id="btnCustomizeDash"
            class={isEditMode ? 'glass-nav-icon-btn active' : 'glass-nav-icon-btn'}
            type="button"
            title="Настроить виджеты"
            aria-label="Настроить виджеты"
            style={{ display: showCustomize ? 'inline-flex' : 'none' }}
            onClick={() => host.toggleDashboardEditMode()}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
            </svg>
          </button>

          <button
            id="btnConnect"
            class={
              connected
                ? 'glass-btn btn-connect-compact connected'
                : 'glass-btn btn-connect-compact'
            }
            type="button"
            disabled={btnDisabled}
            onClick={() => {
              void host.toggleConnection();
            }}
          >
            <span id="btnConnectText">{btnLabel}</span>
          </button>
        </div>
      </header>

      <div
        id="connAlertBanner"
        class={banner.visible ? `conn-alert-banner level-${banner.level}` : 'conn-alert-banner'}
        role="status"
        aria-live="polite"
        style={{ display: banner.visible ? 'flex' : 'none' }}
      >
        {banner.visible ? banner.text : ''}
      </div>
    </>
  );
}
