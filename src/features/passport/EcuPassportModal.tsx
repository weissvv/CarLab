/**
 * Модальное окно «Паспорт автомобиля»:
 * паспорт ЭБУ, регистратор М73 (21 05), кузовные блоки ВАЗ,
 * Readiness (01 01), Mode 06, Freeze Frame (Mode 02) и CAN/UDS-сканер.
 */

import { isModalOpen } from '../../state/modals';
import { capabilities } from '../../state/session';
import {
  addedMode06SensorIds,
  addMode06TestAsSensorAction,
  clearVazBodyModuleAction,
  closeEcuPassportModalAction,
  type PassportHost,
  passportMessage,
  passportSections,
  passportViewMode,
  refreshEcuPassportAction,
  runCanEcuScanAction,
  runFreezeFrameAction,
  runMode06Action,
  runReadinessAction,
  runVazBodyScanAction
} from './store';

export interface EcuPassportModalProps {
  host: PassportHost;
}

export function EcuPassportModal({ host }: EcuPassportModalProps) {
  const isOpen = isModalOpen('ecuPassport');
  const viewMode = passportViewMode.value;
  const message = passportMessage.value;
  const sections = passportSections.value;
  const addedSensors = addedMode06SensorIds.value;
  const caps = capabilities.value;
  const proto = host.getActiveProtocol();

  const isVazProfile = Boolean(caps.vazBodyScan);
  const showReadiness = Boolean(
    caps.readiness && typeof proto?.readReadinessMonitors === 'function'
  );
  const showMode06 = Boolean(caps.mode06 && typeof proto?.readMode06Tests === 'function');
  const showFreezeFrame = Boolean(caps.freezeFrame && typeof proto?.readFreezeFrame === 'function');
  const showCanScan = Boolean(caps.canScan && typeof proto?.scanSupportedEcus === 'function');

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="ecuPassportModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ecuPassportModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeEcuPassportModalAction();
      }}
    >
      <div class="glass-modal gallery-modal-sheet">
        <div class="modal-header">
          <div class="modal-title" id="ecuPassportModalTitle">
            Паспорт автомобиля
          </div>
          <button
            id="btnCloseEcuPassport"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeEcuPassportModalAction()}
          >
            &times;
          </button>
        </div>

        <div class="modal-body gallery-modal-body" id="ecuPassportBody">
          {viewMode !== 'sections' ? (
            <div class="empty-state-card">{message}</div>
          ) : (
            <div class="passport-grid">
              {sections.map((sec) => {
                if (!sec.rows || sec.rows.length === 0) return null;
                return (
                  <>
                    <div class="passport-section-title" key={`h-${sec.title}`}>
                      {sec.title}
                    </div>
                    {sec.rows.map(([k, v], idx) => {
                      const rowAction = sec.rowActions?.[idx] ?? null;
                      const valText = v === null || v === undefined || v === '' ? '—' : String(v);
                      if (!rowAction) {
                        return (
                          <div class="passport-row" key={`${sec.title}-${idx}`}>
                            <span class="passport-key">{String(k)}</span>
                            <span class="passport-val">{valText}</span>
                          </div>
                        );
                      }
                      const isAdded = Boolean(addedSensors[rowAction.sensorId]);
                      return (
                        <div
                          class="passport-row passport-row-with-action"
                          key={`${sec.title}-${idx}`}
                        >
                          <div class="passport-row-main">
                            <span class="passport-key">{String(k)}</span>
                            <span class="passport-val">{valText}</span>
                          </div>
                          <button
                            type="button"
                            class={
                              isAdded
                                ? 'glass-btn btn-glass-secondary btn-compact passport-row-action-btn'
                                : 'glass-btn btn-primary-glass btn-compact passport-row-action-btn'
                            }
                            onClick={() => {
                              addMode06TestAsSensorAction(host, rowAction.test);
                            }}
                          >
                            {isAdded ? '✓ В профиле' : rowAction.buttonLabel}
                          </button>
                        </div>
                      );
                    })}
                    {sec.clearAction && (
                      <button
                        key={`clr-${sec.clearAction.moduleId}`}
                        type="button"
                        class="glass-btn btn-glass-danger btn-compact"
                        onClick={() => {
                          if (!sec.clearAction) return;
                          void clearVazBodyModuleAction(
                            host,
                            sec.clearAction.moduleId,
                            sec.clearAction.moduleName
                          );
                        }}
                      >
                        {sec.clearAction.buttonLabel}
                      </button>
                    )}
                  </>
                );
              })}
            </div>
          )}
        </div>

        <div class="modal-footer flags-modal-footer passport-footer-wrap">
          <button
            id="btnRunVazBodyScan"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            style={{ display: isVazProfile ? 'inline-flex' : 'none' }}
            onClick={() => {
              void runVazBodyScanAction(host);
            }}
          >
            Кузовные блоки ВАЗ
          </button>
          <button
            id="btnRunReadiness"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            style={{ display: showReadiness ? 'inline-flex' : 'none' }}
            onClick={() => {
              void runReadinessAction(host);
            }}
          >
            Готовность систем
          </button>
          <button
            id="btnRunMode06"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            style={{ display: showMode06 ? 'inline-flex' : 'none' }}
            onClick={() => {
              void runMode06Action(host);
            }}
          >
            Бортовые тесты
          </button>
          <button
            id="btnRunFreezeFrame"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            style={{ display: showFreezeFrame ? 'inline-flex' : 'none' }}
            onClick={() => {
              void runFreezeFrameAction(host);
            }}
          >
            Стоп-кадр ошибки
          </button>
          <button
            id="btnRunEcuScan"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            style={{ display: showCanScan ? 'inline-flex' : 'none' }}
            onClick={() => {
              void runCanEcuScanAction(host);
            }}
          >
            Сканер блоков
          </button>
          <button
            id="btnRefreshEcuPassport"
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            onClick={() => {
              void refreshEcuPassportAction(host);
            }}
          >
            Обновить
          </button>
        </div>
      </div>
    </div>
  );
}
