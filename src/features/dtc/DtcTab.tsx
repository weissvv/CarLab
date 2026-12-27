/**
 * Вкладка «Ошибки двигателя (DTC)»: чтение/сброс кодов неисправностей и переход к паспорту авто.
 */

import { useEffect } from 'preact/hooks';
import { ensureDtcCatalogLoaded, lookupFtbSymptom, splitDtcCode } from '../../core/dtc-catalog';
import { isMikasFamilyId } from '../../core/protocols/mikas-service';
import { activeProfile, activeTab, capabilities, isConnected } from '../../state/session';
import { BodyModulesPanel } from './BodyModulesPanel';
import {
  clearDtcAction,
  type DtcHost,
  dtcCleanSubtitle,
  dtcCleanTitle,
  dtcClearMuted,
  dtcCodes,
  dtcErrorMessage,
  dtcIdleMessage,
  dtcPanelSubtitle,
  dtcViewMode,
  readDtcAction
} from './store';

export interface DtcTabProps {
  host: DtcHost;
}

export function DtcTab({ host }: DtcTabProps) {
  const mode = dtcViewMode.value;
  const codes = dtcCodes.value;
  const clearMuted = dtcClearMuted.value;
  const subtitle = dtcPanelSubtitle.value;
  const connected = isConnected.value;
  const isTabOpen = activeTab.value === 'tab-dtc';
  const canScanBody = Boolean(capabilities.value.vazBodyScan);
  const profile = activeProfile.value;
  const isMikasProfile =
    profile.protocolType === 'mikas_kwp' || isMikasFamilyId(profile.ecuFamily || profile.id);

  useEffect(() => {
    if (isTabOpen) {
      void ensureDtcCatalogLoaded();
    }
  }, [isTabOpen]);

  return (
    <div class="dtc-tab-stack">
      <div class="glass-card">
        <div class="panel-header dtc-panel-header">
          <div class="panel-header-text">
            <h2 class="panel-heading">Ошибки двигателя</h2>
            <p class="panel-sub" id="dtcPanelSubtitle">
              {subtitle}
            </p>
          </div>
          <div class="panel-btns">
            <button
              id="btnEcuPassport"
              class="glass-btn btn-glass-secondary"
              type="button"
              title="Паспорт автомобиля, VIN, проверка систем и блоков"
              onClick={() => host.openEcuPassportModal()}
            >
              Паспорт авто
            </button>
            <button
              id="btnReadDtc"
              class="glass-btn btn-primary-glass"
              type="button"
              onClick={() => {
                void readDtcAction(host);
              }}
            >
              Считать
            </button>
            <button
              id="btnClearDtc"
              class={
                clearMuted
                  ? 'glass-btn btn-glass-danger btn-danger-muted'
                  : 'glass-btn btn-glass-danger'
              }
              type="button"
              onClick={() => {
                void clearDtcAction(host);
              }}
            >
              Сбросить
            </button>
          </div>
        </div>

        <div class="dtc-scroll-list" id="dtcList">
          {mode === 'loading' ? (
            <div class="empty-state-card">Опрос памяти ошибок ЭБУ...</div>
          ) : mode === 'error' ? (
            <div class="empty-state-card" style={{ color: 'var(--apple-rose)' }}>
              {dtcErrorMessage.value}
            </div>
          ) : mode === 'clean' ? (
            <div class="dtc-clean-card">
              <div class="dtc-clean-shield" aria-hidden="true">
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </div>
              <div class="dtc-clean-body">
                <strong>{dtcCleanTitle.value}</strong>
                <span>{dtcCleanSubtitle.value}</span>
              </div>
            </div>
          ) : mode === 'list' && codes.length > 0 ? (
            codes.map((item, idx) => {
              const badgeClass = item.isActive ? 'badge-health-danger' : 'badge-health-warn';
              const itemClass = item.isActive
                ? 'dtc-item dtc-item-active'
                : 'dtc-item dtc-item-stored';
              const statusLabel = item.statusText || 'Сохранённая';
              const hexByte =
                typeof item.statusByte === 'number'
                  ? `0x${item.statusByte.toString(16).toUpperCase().padStart(2, '0')}`
                  : '';
              const hasMil = typeof item.statusByte === 'number' && (item.statusByte & 0x80) !== 0;
              const parsedCode = splitDtcCode(item.code);
              const ftbHex = item.ftbHex || parsedCode.ftbHex;
              const ftbSymptom =
                item.ftbSymptom || (ftbHex && ftbHex !== '00' ? lookupFtbSymptom(ftbHex) : null);
              const rawDesc = String(item.desc || '');
              const displayDesc =
                ftbSymptom && rawDesc.endsWith(` — ${ftbSymptom}`)
                  ? rawDesc.slice(0, -(ftbSymptom.length + 3))
                  : rawDesc;

              return (
                <div key={`${item.code}-${item.ecu || ''}-${idx}`} class={itemClass}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      marginBottom: '4px',
                      flexWrap: 'wrap'
                    }}
                  >
                    <div class="dtc-code" style={{ marginBottom: '0' }}>
                      {String(item.code || '')}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap'
                      }}
                    >
                      {item.ecu ? (
                        <span class="badge-health badge-health-info">{String(item.ecu)}</span>
                      ) : null}
                      {ftbHex && ftbSymptom ? (
                        <span
                          class="badge-health badge-health-neutral"
                          title={`ISO 14229-1 FTB 0x${ftbHex}: ${ftbSymptom}`}
                        >
                          {`FTB ${ftbHex}`}
                        </span>
                      ) : null}
                      {hasMil ? (
                        <span
                          class="badge-health badge-health-danger"
                          title="Запрос лампы Check Engine (бит 0x80)"
                        >
                          MIL
                        </span>
                      ) : null}
                      <span
                        class={`badge-health ${badgeClass}`}
                        title={hexByte ? `statusOfDTC: ${hexByte}` : undefined}
                      >
                        {`${statusLabel}${hexByte ? ` (${hexByte})` : ''}`}
                      </span>
                    </div>
                  </div>
                  <div class="dtc-desc">{displayDesc}</div>
                  {ftbHex && ftbSymptom ? (
                    <div class="dtc-ftb">{`Симптом (0x${ftbHex}): ${ftbSymptom}`}</div>
                  ) : null}
                </div>
              );
            })
          ) : (
            <div class="empty-state-card">
              {connected ? (
                <svg
                  class="empty-state-icon"
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="M9.5 12.2 11.3 14l3.5-4" />
                </svg>
              ) : (
                <svg
                  class="empty-state-icon"
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="M12 8v4" />
                  <path d="M12 16h.01" />
                </svg>
              )}
              <span class="empty-state-text">{dtcIdleMessage.value}</span>
            </div>
          )}
        </div>
      </div>

      {isMikasProfile ? (
        <div class="glass-card" id="dtcMikasServiceShortcut">
          <div class="panel-header">
            <div class="panel-header-text">
              <h2 class="panel-heading">Сервисные процедуры и калибровки Микас</h2>
              <p class="panel-sub">
                Калибровка электронного дросселя, тесты нейтрализатора и ДК, раздельный сброс
                адаптаций, моточасов и калибровки УОЗ/RCOD/RCOK доступны во вкладке «Тесты и
                сервис».
              </p>
            </div>
            <div class="panel-btns">
              <button
                type="button"
                class="glass-btn btn-glass-secondary"
                onClick={() => {
                  if (host.switchTab) {
                    host.switchTab('tab-actuators');
                  } else {
                    activeTab.value = 'tab-actuators';
                  }
                }}
              >
                Открыть сервис
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {canScanBody ? <BodyModulesPanel host={host} /> : null}
    </div>
  );
}
