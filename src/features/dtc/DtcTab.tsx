/**
 * Вкладка «Ошибки двигателя (DTC)»: чтение/сброс кодов неисправностей и переход к паспорту авто.
 */

import { useEffect } from 'preact/hooks';
import { ensureDtcCatalogLoaded, lookupFtbSymptom, splitDtcCode } from '../../core/dtc-catalog';
import { activeTab, capabilities, isConnected } from '../../state/session';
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
  const canFreezeFrame = Boolean(capabilities.value.freezeFrame);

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
            {canFreezeFrame ? (
              <button
                id="btnDtcFreezeFrame"
                class="glass-btn btn-glass-secondary"
                type="button"
                disabled={!connected}
                title="Параметры двигателя в момент фиксации ошибки (стоп-кадр)"
                onClick={() => {
                  if (host.openFreezeFrameModal) {
                    host.openFreezeFrameModal();
                  } else {
                    host.openEcuPassportModal();
                  }
                }}
              >
                Стоп-кадр
              </button>
            ) : null}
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
            <div class="empty-state-card">Чтение ошибок автомобиля...</div>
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
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path
                    d="M12 2.8 4.8 5.6v5.8c0 5.1 3.2 8.7 7.2 10.1 4-1.4 7.2-5 7.2-10.1V5.6L12 2.8Z"
                    fill="currentColor"
                    fillOpacity="0.18"
                  />
                  <path d="M8.7 12.2l2.3 2.3 4.6-4.8" strokeWidth="2.2" />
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
              const statusFormat =
                item.statusFormat ||
                (/\(UDS\)/i.test(statusLabel) ? 'uds' : /\(OBD/i.test(statusLabel) ? 'obd' : 'kwp');
              const hasMil =
                statusFormat !== 'obd' &&
                typeof item.statusByte === 'number' &&
                (item.statusByte & 0x80) !== 0;
              // KWP2000 ISO 14230-3: бит 6 (0x40) = текущая, бит 5 (0x20) = сохранённая;
              // UDS ISO 14229-1 (19 02): бит 0 (0x01) = testFailed (текущая), бит 3 (0x08) = confirmedDTC (сохранённая)
              const hasStoredAlongActive = Boolean(
                item.isActive &&
                  typeof item.statusByte === 'number' &&
                  (statusFormat === 'uds'
                    ? (item.statusByte & 0x01) !== 0 && (item.statusByte & 0x08) !== 0
                    : statusFormat === 'kwp'
                      ? (item.statusByte & 0x40) !== 0 && (item.statusByte & 0x20) !== 0
                      : false)
              );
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
                      {hasMil ? (
                        <span
                          class="badge-health badge-health-danger"
                          title="Горит лампа Check Engine на приборной панели"
                        >
                          Check Engine
                        </span>
                      ) : null}
                      <span class={`badge-health ${badgeClass}`}>{statusLabel}</span>
                      {hasStoredAlongActive ? (
                        <span
                          class="badge-health badge-health-warn"
                          title="Ошибка также зафиксирована в энергонезависимой памяти ЭБУ (бит 0x20)"
                        >
                          Сохранённая
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div class="dtc-desc">{displayDesc}</div>
                  {ftbHex && ftbSymptom ? (
                    <div class="dtc-ftb">{`Уточнение: ${ftbSymptom}`}</div>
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
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="10.8" cy="10.8" r="6.8" fill="currentColor" fillOpacity="0.14" />
                  <path d="M15.8 15.8l4.4 4.4" strokeWidth="2.1" />
                  <path d="M7.2 11h1.5l1.1-2.5 1.7 4.8 1.3-2.3h1.5" strokeWidth="1.65" />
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
                  <path
                    d="M9 7.5h6l1.8 4.2a2.5 2.5 0 0 1-2.3 3.5h-5a2.5 2.5 0 0 1-2.3-3.5L9 7.5Z"
                    fill="currentColor"
                    fillOpacity="0.14"
                  />
                  <path d="M10.2 10.6h3.6M10.8 12.8h2.4" strokeOpacity="0.7" />
                  <path d="M12 15.2v5.3" />
                  <path d="M7.8 4.8a6.2 6.2 0 0 1 8.4 0" strokeOpacity="0.65" />
                  <path d="M10.2 6.5a2.8 2.8 0 0 1 3.6 0" strokeOpacity="0.85" />
                </svg>
              )}
              <span class="empty-state-text">{dtcIdleMessage.value}</span>
            </div>
          )}
        </div>
      </div>

      {canScanBody ? <BodyModulesPanel host={host} /> : null}
    </div>
  );
}
