/**
 * Панель кузовных и вспомогательных блоков ВАЗ / ГАЗ / УАЗ (K-Line):
 *  - фильтр по группам (АБС, ЭУР, SRS, Климат / САУО, Электропакет / ЦБКЭ);
 *  - автосканирование уникальных K-Line адресов или быстрое одиночное подключение;
 *  - просмотр и сброс DTC блока;
 *  - кнопка «Параметры / ИМ блока» с живыми параметрами и безопасными ИМ.
 */

import {
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  type VazBodyGroup,
  VazBodyScanner
} from '../../core/protocols/vaz-body-modules';
import { isConnected } from '../../state/session';
import {
  bodyActiveModuleId,
  bodyLiveBusy,
  bodyLiveData,
  bodyLiveError,
  bodyRunningActuatorId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodySelectedGroup,
  bodySelectedModuleId,
  clearBodyModuleDtcAction,
  closeBodyModuleDetailsAction,
  connectSingleBodyModuleAction,
  type DtcHost,
  openBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyGroupAction,
  selectBodyModuleAction
} from './store';

export interface BodyModulesPanelProps {
  host: DtcHost;
}

export function BodyModulesPanel({ host }: BodyModulesPanelProps) {
  const connected = isConnected.value;
  const group = bodySelectedGroup.value;
  const selectedId = bodySelectedModuleId.value;
  const scanBusy = bodyScanBusy.value;
  const results = bodyScanResults.value;
  const statusText = bodyScanStatus.value;
  const activeId = bodyActiveModuleId.value;
  const live = bodyLiveData.value;
  const liveBusy = bodyLiveBusy.value;
  const liveError = bodyLiveError.value;
  const runningAct = bodyRunningActuatorId.value;

  const visibleModules =
    group === 'ALL' ? VAZ_BODY_MODULES : VAZ_BODY_MODULES.filter((m) => m.group === group);
  const selectedModule = VazBodyScanner.getModuleById(selectedId) || visibleModules[0];
  const activeModule = activeId ? VazBodyScanner.getModuleById(activeId) : null;

  return (
    <div class="glass-card body-modules-card" id="bodyModulesPanel">
      <div class="panel-header dtc-panel-header">
        <div class="panel-header-text">
          <h2 class="panel-heading">Кузовные блоки (K-Line)</h2>
          <p class="panel-sub">АБС, ЭУР, SRS, Климат / САУО, ЦБКЭ — ВАЗ / ГАЗ / УАЗ через ELM327</p>
        </div>
        <div class="panel-btns">
          <button
            id="btnScanBodyAll"
            class="glass-btn btn-primary-glass"
            type="button"
            disabled={!connected || scanBusy}
            onClick={() => {
              void scanBodyModulesAction(host, group === 'ALL' ? undefined : group);
            }}
          >
            {scanBusy
              ? 'Сканирование...'
              : group === 'ALL'
                ? 'Сканировать все (9 адресов)'
                : `Сканировать: ${group}`}
          </button>
          <button
            id="btnConnectSingleBody"
            class="glass-btn btn-glass-secondary"
            type="button"
            disabled={!connected || scanBusy || !selectedModule}
            onClick={() => {
              if (selectedModule) {
                void connectSingleBodyModuleAction(host, selectedModule.id);
              }
            }}
          >
            Подключить выбранный
          </button>
        </div>
      </div>

      {/* Группы блоков */}
      <div class="body-group-pills" role="tablist" aria-label="Группы кузовных блоков">
        <button
          type="button"
          class={group === 'ALL' ? 'body-group-pill active' : 'body-group-pill'}
          onClick={() => selectBodyGroupAction('ALL')}
        >
          Все ({VAZ_BODY_MODULES.length})
        </button>
        {VAZ_BODY_GROUPS.map((g: VazBodyGroup) => (
          <button
            key={g}
            type="button"
            class={group === g ? 'body-group-pill active' : 'body-group-pill'}
            onClick={() => selectBodyGroupAction(g)}
          >
            {g}
          </button>
        ))}
      </div>

      {/* Быстрый одиночный выбор блока без сканирования 15 адресов */}
      <div class="body-single-picker">
        <label class="body-picker-label" htmlFor="bodySingleModuleSelect">
          Одиночный выбор блока (быстрое подключение без полного скана):
        </label>
        <div class="body-picker-row">
          <select
            id="bodySingleModuleSelect"
            class="body-select"
            value={selectedModule?.id || ''}
            onChange={(e) => selectBodyModuleAction((e.currentTarget as HTMLSelectElement).value)}
          >
            {visibleModules.map((m) => (
              <option key={m.id} value={m.id}>
                {`${m.group} • ${m.name} (0x${m.radr}${m.tadr !== 'F1' ? `/0x${m.tadr}` : ''})`}
              </option>
            ))}
          </select>
          {selectedModule ? (
            <button
              type="button"
              class="glass-btn btn-glass-secondary btn-sm"
              disabled={!connected || scanBusy || liveBusy}
              onClick={() => openBodyModuleDetailsAction(host, selectedModule.id)}
            >
              Параметры / ИМ блока
            </button>
          ) : null}
        </div>
      </div>

      {statusText ? <div class="body-scan-status">{statusText}</div> : null}

      {/* Результаты сканирования / подключения */}
      {results.length > 0 ? (
        <div class="body-results-list">
          {results.map((item) => (
            <div key={item.module.id} class="body-module-result-card">
              <div class="body-module-result-head">
                <div>
                  <div class="body-module-title">{item.module.name}</div>
                  <div class="body-module-meta">
                    <span>{`Группа: ${item.module.group}`}</span>
                    <span>{`K-Line 0x${item.module.radr}/${item.module.tadr}`}</span>
                    {item.ident ? <span>{`ID: ${item.ident}`}</span> : null}
                  </div>
                </div>
                <span
                  class={`badge-health ${item.dtcs.length > 0 ? 'badge-health-warn' : 'badge-health-ok'}`}
                >
                  {item.dtcs.length > 0 ? `DTC: ${item.dtcs.length}` : 'Ошибок нет'}
                </span>
              </div>

              {item.dtcs.length > 0 ? (
                <div class="body-module-dtcs">
                  {item.dtcs.map((dtc, i) => (
                    <div key={`${dtc.code}-${i}`} class="body-module-dtc-row">
                      <strong class="body-module-dtc-code">{dtc.code}</strong>
                      <span class="body-module-dtc-desc">{dtc.desc}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              <div class="body-module-actions">
                <button
                  type="button"
                  class="glass-btn btn-primary-glass btn-sm"
                  data-body-inspect={item.module.id}
                  disabled={!connected || scanBusy || liveBusy}
                  onClick={() => openBodyModuleDetailsAction(host, item.module.id)}
                >
                  Параметры / ИМ блока
                </button>
                {item.dtcs.length > 0 ? (
                  <button
                    type="button"
                    class="glass-btn btn-glass-danger btn-sm"
                    disabled={!connected || scanBusy}
                    onClick={() => {
                      void clearBodyModuleDtcAction(host, item.module.id);
                    }}
                  >
                    Сбросить DTC
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Встроенная панель «Параметры / ИМ блока» */}
      {activeModule ? (
        <div class="body-workbench" id="bodyModuleWorkbench">
          <div class="body-workbench-head">
            <div>
              <div class="body-workbench-title">{activeModule.name}</div>
              <div class="body-module-meta">
                <span>{`Адрес: 0x${activeModule.radr} → 0x${activeModule.tadr}`}</span>
                {activeModule.sds ? <span>{`SDS: ${activeModule.sds}`}</span> : null}
                <span>{`TP: ${activeModule.tp}`}</span>
              </div>
            </div>
            <div class="body-workbench-head-btns">
              {activeModule.paramCmds.length > 0 ? (
                <button
                  type="button"
                  class="glass-btn btn-primary-glass btn-sm"
                  disabled={!connected || liveBusy || Boolean(runningAct)}
                  onClick={() => {
                    void readBodyModuleParamsAction(host, activeModule.id);
                  }}
                >
                  {liveBusy ? 'Чтение...' : 'Обновить параметры'}
                </button>
              ) : null}
              <button
                type="button"
                class="glass-btn btn-glass-secondary btn-sm"
                onClick={() => closeBodyModuleDetailsAction()}
              >
                Закрыть
              </button>
            </div>
          </div>

          {/* Живые параметры */}
          {activeModule.paramCmds.length > 0 ? (
            <div class="body-workbench-section">
              <div class="body-section-title">Живые параметры блока</div>
              {liveBusy && (!live || live.moduleId !== activeModule.id) ? (
                <div class="body-scan-status">Чтение кадра параметров...</div>
              ) : liveError ? (
                <div class="body-scan-status" style={{ color: 'var(--apple-rose)' }}>
                  {liveError}
                </div>
              ) : live && live.moduleId === activeModule.id && live.params.length > 0 ? (
                <div class="body-params-grid">
                  {live.params.map((p) => (
                    <div key={p.id} class="body-param-tile">
                      <span class="body-param-label">{p.label}</span>
                      <strong
                        class={
                          p.status === 'warn'
                            ? 'body-param-val val-warn'
                            : p.status === 'ok'
                              ? 'body-param-val val-ok'
                              : 'body-param-val'
                        }
                      >
                        {p.value}
                      </strong>
                    </div>
                  ))}
                </div>
              ) : (
                <div class="body-scan-status">
                  Нажмите «Обновить параметры» для чтения телеметрии блока.
                </div>
              )}
            </div>
          ) : (
            <div class="body-scan-status">
              Для блока SRS поддерживаются идентификация, чтение и сброс DTC (ИМ заблокированы ради
              безопасности).
            </div>
          )}

          {/* Безопасные ИМ блока */}
          {activeModule.actuators.length > 0 ? (
            <div class="body-workbench-section">
              <div class="body-section-title">
                {activeModule.group === 'АБС'
                  ? 'Исполнительные механизмы АБС (двойное предупреждение о стоянке!)'
                  : 'Исполнительные механизмы блока (строго при 0 км/ч)'}
              </div>
              <div class="body-actuators-grid">
                {activeModule.actuators.map((act) => {
                  const isRunning = runningAct === act.id;
                  return (
                    <div key={act.id} class="body-actuator-row">
                      <div class="body-actuator-info">
                        <strong>{act.label}</strong>
                        <span>{act.description}</span>
                      </div>
                      <button
                        type="button"
                        class={
                          act.requiresDoubleParkingWarning
                            ? 'glass-btn btn-glass-danger btn-sm'
                            : 'glass-btn btn-glass-secondary btn-sm'
                        }
                        disabled={!connected || liveBusy || Boolean(runningAct)}
                        onClick={() => {
                          void runBodyModuleActuatorAction(host, activeModule.id, act.id);
                        }}
                      >
                        {isRunning ? 'Тест...' : 'Тест'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
