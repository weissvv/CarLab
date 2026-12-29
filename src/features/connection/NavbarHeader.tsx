/**
 * Верхняя стеклянная панель навигации CarLab + статусный баннер связи.
 */

import { APP_VERSION } from '../../core/session-types';
import {
  activeProfile,
  isConnected,
  isObd2Mode,
  linkHealth,
  pollHzText
} from '../../state/session';
import { handleVersionBadgeClick, pwaUpdateReady, showCadenceInfo } from './pwa-updater';
import {
  type ConnectionHost,
  connectButtonLabel,
  connectionLinkStatus,
  isDashboardTabActive
} from './store';

export interface NavbarHeaderProps {
  host: ConnectionHost;
  isEditMode: boolean;
}

function PollHzPill({ host }: { host: ConnectionHost }) {
  const hzText = pollHzText.value;
  return (
    <button
      type="button"
      class="cadence-pill"
      title={`Частота обновления данных (${APP_VERSION})`}
      onClick={() => showCadenceInfo(host)}
    >
      <span class="cadence-dot" aria-hidden="true" />
      <span class="cadence-num" id="hzValue">
        {hzText}
      </span>
      <span class="cadence-lbl">Гц</span>
    </button>
  );
}

export function NavbarHeader({ host, isEditMode }: NavbarHeaderProps) {
  const health = linkHealth.value;
  const connected = isConnected.value;
  const profile = activeProfile.value;
  const obd2 = isObd2Mode.value;
  const linkView = connectionLinkStatus.value;
  const showCustomize = isDashboardTabActive.value;
  const hasUpdate = pwaUpdateReady.value;
  const btnLabel = connectButtonLabel.value;

  const indicatorClass = linkView.indicatorClass;
  const indicatorTitle = linkView.indicatorTitle;
  const profileBadgeText = profile.shortBadge || (obd2 ? 'OBD-II' : 'М73');
  const statusText = linkView.statusText;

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
              title="Выбор автомобиля (ВАЗ / LADA, иномарки)"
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
          <PollHzPill host={host} />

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
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="13.5" r="7.8" fill="currentColor" fillOpacity="0.14" />
              <path d="M9.5 2.5h5M12 2.5v3.2M18 6.2l1.6 1.6" />
              <path d="M12 13.5l3.2-3.2" strokeWidth="2.2" />
              <circle cx="12" cy="13.5" r="1.3" fill="currentColor" stroke="none" />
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
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect
                x="3"
                y="3"
                width="7.5"
                height="7.5"
                rx="2"
                fill="currentColor"
                fillOpacity="0.16"
              />
              <rect
                x="3"
                y="13.5"
                width="7.5"
                height="7.5"
                rx="2"
                fill="currentColor"
                fillOpacity="0.16"
              />
              <rect
                x="13.5"
                y="13.5"
                width="7.5"
                height="7.5"
                rx="2"
                fill="currentColor"
                fillOpacity="0.16"
              />
              <rect
                x="14"
                y="3"
                width="7"
                height="7"
                rx="2"
                transform="rotate(10 17.5 6.5)"
                fill="currentColor"
                fillOpacity="0.34"
              />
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
        class={
          linkView.bannerVisible
            ? `conn-alert-banner level-${linkView.bannerLevel}`
            : 'conn-alert-banner'
        }
        data-link-status={linkView.kind}
        role="status"
        aria-live="polite"
        style={{ display: linkView.bannerVisible ? 'flex' : 'none' }}
      >
        {linkView.bannerVisible ? linkView.bannerText : ''}
      </div>
    </>
  );
}
