/**
 * Панель кузовных, шасси и трансмиссионных блоков ВАЗ / ГАЗ / УАЗ (K-Line + CAN 11-bit):
 *  - фильтр по шине (Все / K-Line / CAN) и группам (АБС, ЭУР, SRS, КПП / Трансмиссия, Климат / САУО, ЦБКЭ);
 *  - автосканирование уникальных физических адресов или быстрое одиночное подключение;
 *  - просмотр и сброс DTC блока (KWP2000 18/17 и UDS 19 02 с FTB-симптомами);
 *  - кнопка «Параметры / ИМ блока» с живыми параметрами и безопасными ИМ.
 */

import { useEffect, useState } from 'preact/hooks';
import {
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  type VazBodyBusFilter,
  type VazBodyGroup,
  type VazBodyModule,
  VazBodyScanner
} from '../../core/protocols/vaz-body-modules';
import { activeProfile, activeTab, capabilities, isConnected } from '../../state/session';
import { PrioraBcmVisualPanel } from './PrioraBcmVisualPanel';
import {
  bodyActiveModuleId,
  bodyLiveBusy,
  bodyLiveData,
  bodyLiveError,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyRunningActuatorId,
  bodyScanBusy,
  bodyScanResults,
  bodyScanStatus,
  bodySelectedBus,
  bodySelectedGroup,
  bodySelectedModuleId,
  clearBodyModuleDtcAction,
  closeBodyModuleDetailsAction,
  connectSingleBodyModuleAction,
  type DtcHost,
  filterBodyModules,
  openBodyModuleDetailsAction,
  readBodyModuleParamsAction,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyBusAction,
  selectBodyGroupAction,
  selectBodyModuleAction,
  stopBodyModuleLivePollAction,
  syncBodyBusWithActiveEngine,
  toggleBodyModuleLivePollAction
} from './store';

export interface BodyModulesPanelProps {
  host: DtcHost;
}

function formatModuleAddress(mod: VazBodyModule): string {
  if (mod.bus === 'CAN') {
    const tx = (mod.txId || mod.radr).toUpperCase();
    const rx = (mod.rxId || mod.tadr).toUpperCase();
    return `${tx} → ${rx}`;
  }
  return `0x${mod.radr}${mod.tadr !== 'F1' ? `/0x${mod.tadr}` : '/F1'}`;
}

function BusBadge({ bus }: { bus: VazBodyModule['bus'] }) {
  return (
    <span
      class={
        bus === 'CAN' ? 'body-bus-badge body-bus-badge-can' : 'body-bus-badge body-bus-badge-kline'
      }
    >
      {bus === 'CAN' ? 'CAN' : 'K-Line'}
    </span>
  );
}

const BUS_FILTER_OPTIONS: ReadonlyArray<{ id: VazBodyBusFilter; label: string }> = [
  { id: 'ALL', label: 'Все' },
  { id: 'KLINE', label: 'K-Line' },
  { id: 'CAN', label: 'CAN' }
];

export function BodyModulesPanel({ host }: BodyModulesPanelProps) {
  const connected = isConnected.value;
  const currentTab = activeTab.value;
  const profileId = activeProfile.value.id;
  const canCap = capabilities.value.canScan || capabilities.value.udsScan;
  const group = bodySelectedGroup.value;
  const bus = bodySelectedBus.value;
  const selectedId = bodySelectedModuleId.value;
  const scanBusy = bodyScanBusy.value;
  const results = bodyScanResults.value;
  const statusText = bodyScanStatus.value;
  const activeId = bodyActiveModuleId.value;
  const live = bodyLiveData.value;
  const liveBusy = bodyLiveBusy.value;
  const liveError = bodyLiveError.value;
  const livePollingActive = bodyLivePollingActive.value;
  const livePollingPaused = bodyLivePollingPaused.value;
  const runningAct = bodyRunningActuatorId.value;
  const [prioraView, setPrioraView] = useState<'visual' | 'list'>('visual');

  // Автовыбор активной шины ДВС при подключении (если пользователь не переопределил фильтр вручную)
  useEffect(() => {
    if (connected) {
      syncBodyBusWithActiveEngine(host);
    }
  }, [connected, profileId, canCap, host]);

  // Автоостановка живого опроса блока при разрыве связи, смене вкладки или закрытии панели
  useEffect(() => {
    if (!connected || currentTab !== 'tab-dtc' || !activeId) {
      stopBodyModuleLivePollAction();
    }
  }, [connected, currentTab, activeId]);

  useEffect(() => () => stopBodyModuleLivePollAction(), []);

  useEffect(() => {
    if (activeId === 'bcm_41') {
      setPrioraView('visual');
    }
  }, [activeId]);

  const visibleModules = filterBodyModules(group, bus);
  const selectedModule =
    visibleModules.find((m) => m.id === selectedId) || visibleModules[0] || null;
  const activeModule = activeId ? VazBodyScanner.getModuleById(activeId) : null;

  const scanCandidateCount = visibleModules.filter((m) => Boolean(m.scanRepresentative)).length;
  const klineCount = VAZ_BODY_MODULES.filter((m) => m.bus === 'KLINE').length;
  const canCount = VAZ_BODY_MODULES.filter((m) => m.bus === 'CAN').length;

  const scanBtnLabel = scanBusy
    ? 'Сканирование...'
    : group === 'ALL'
      ? bus === 'ALL'
        ? `Сканировать все (${scanCandidateCount} адр.)`
        : `Сканировать ${bus === 'CAN' ? 'CAN' : 'K-Line'} (${scanCandidateCount} адр.)`
      : `Сканировать: ${group}`;

  return (
    <div class="glass-card body-modules-card" id="bodyModulesPanel">
      <div class="panel-header dtc-panel-header">
        <div class="panel-header-text">
          <h2 class="panel-heading">Кузовные и CAN-блоки</h2>
          <p class="panel-sub">
            АБС/ESP, ЭУР, SRS, КПП (АМТ/Jatco), Климат / САУО, ЦБКЭ — K-Line и CAN 11-bit
          </p>
        </div>
        <div class="panel-btns">
          <button
            id="btnScanBodyAll"
            class="glass-btn btn-primary-glass"
            type="button"
            disabled={!connected || scanBusy || scanCandidateCount === 0}
            onClick={() => {
              void scanBodyModulesAction(host, group === 'ALL' ? undefined : group, bus);
            }}
          >
            {scanBtnLabel}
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

      {/* Фильтр шины (Все / K-Line / CAN) */}
      <div class="body-bus-pills" role="tablist" aria-label="Фильтр шины кузовных блоков">
        <span class="body-bus-pills-label">Шина:</span>
        {BUS_FILTER_OPTIONS.map((opt) => {
          const count =
            opt.id === 'ALL' ? VAZ_BODY_MODULES.length : opt.id === 'CAN' ? canCount : klineCount;
          return (
            <button
              key={opt.id}
              type="button"
              data-body-bus={opt.id}
              class={bus === opt.id ? 'body-group-pill active' : 'body-group-pill'}
              onClick={() => selectBodyBusAction(opt.id)}
            >
              {`${opt.label} (${count})`}
            </button>
          );
        })}
      </div>

      {/* Группы блоков */}
      <div class="body-group-pills" role="tablist" aria-label="Группы кузовных блоков">
        <button
          type="button"
          class={group === 'ALL' ? 'body-group-pill active' : 'body-group-pill'}
          onClick={() => selectBodyGroupAction('ALL')}
        >
          Все ({filterBodyModules('ALL', bus).length})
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

      {/* Быстрый одиночный выбор блока */}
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
                {`[${m.bus === 'CAN' ? 'CAN' : 'K-Line'} ${formatModuleAddress(m)}] ${m.group} • ${m.name}`}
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
                  <div class="body-module-title-row">
                    <BusBadge bus={item.module.bus} />
                    <span class="body-module-title">{item.module.name}</span>
                  </div>
                  <div class="body-module-meta">
                    <span>{`Группа: ${item.module.group}`}</span>
                    <span>
                      {item.module.bus === 'CAN'
                        ? `TX/RX: ${formatModuleAddress(item.module)}`
                        : `K-Line ${formatModuleAddress(item.module)}`}
                    </span>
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
              <div class="body-module-title-row">
                <BusBadge bus={activeModule.bus} />
                <span class="body-workbench-title">{activeModule.name}</span>
              </div>
              <div class="body-module-meta">
                <span>
                  {activeModule.bus === 'CAN'
                    ? `CAN TX/RX: ${formatModuleAddress(activeModule)}`
                    : `Адрес: 0x${activeModule.radr} → 0x${activeModule.tadr}`}
                </span>
                {activeModule.sds ? <span>{`SDS: ${activeModule.sds}`}</span> : null}
                <span>{`TP: ${activeModule.tp}`}</span>
              </div>
            </div>
            <div class="body-workbench-head-btns">
              {activeModule.paramCmds.length > 0 ? (
                <>
                  <button
                    type="button"
                    id="btnToggleBodyLivePoll"
                    class={
                      livePollingActive
                        ? 'glass-btn btn-glass-live-active btn-sm'
                        : 'glass-btn btn-glass-secondary btn-sm'
                    }
                    disabled={!connected || Boolean(runningAct)}
                    onClick={() => {
                      toggleBodyModuleLivePollAction(host, activeModule.id);
                    }}
                  >
                    {livePollingActive
                      ? livePollingPaused
                        ? 'Пауза (ИМ)'
                        : 'Стоп опрос'
                      : 'Живой опрос'}
                  </button>
                  <button
                    type="button"
                    class="glass-btn btn-primary-glass btn-sm"
                    disabled={!connected || liveBusy || livePollingActive || Boolean(runningAct)}
                    onClick={() => {
                      void readBodyModuleParamsAction(host, activeModule.id);
                    }}
                  >
                    {liveBusy ? 'Чтение...' : 'Обновить параметры'}
                  </button>
                </>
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

          {activeModule.id === 'bcm_41' ? (
            <div
              class="body-view-switcher"
              role="tablist"
              aria-label="Режим отображения ЦБКЭ Приора"
            >
              <button
                type="button"
                role="tab"
                aria-selected={prioraView === 'visual'}
                data-bcm-view="visual"
                class={prioraView === 'visual' ? 'body-group-pill active' : 'body-group-pill'}
                onClick={() => setPrioraView('visual')}
              >
                Интерактивная схема
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={prioraView === 'list'}
                data-bcm-view="list"
                class={prioraView === 'list' ? 'body-group-pill active' : 'body-group-pill'}
                onClick={() => setPrioraView('list')}
              >
                Список параметров и ИМ
              </button>
            </div>
          ) : null}

          {activeModule.id === 'bcm_41' && prioraView === 'visual' ? (
            <PrioraBcmVisualPanel
              host={host}
              module={activeModule}
              live={live && live.moduleId === activeModule.id ? live : null}
              connected={connected}
              liveBusy={liveBusy}
              liveError={liveError}
              livePollingActive={livePollingActive}
              livePollingPaused={livePollingPaused}
              runningAct={runningAct}
            />
          ) : (
            <>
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
                  {activeModule.paramsNote ||
                    'Для данного блока поддерживаются идентификация, чтение и сброс DTC.'}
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
                            disabled={
                              !connected || (liveBusy && !livePollingActive) || Boolean(runningAct)
                            }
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
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
