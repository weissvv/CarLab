/**
 * Панель кузовных, шасси и трансмиссионных блоков ВАЗ / ГАЗ / УАЗ (K-Line + CAN 11-bit):
 *  - фильтр по шине (Все / K-Line / CAN) и группам (АБС, ЭУР, SRS, КПП, Климат, ЦБКЭ, Приборная панель,
 *    Шлюз / Питание, Мультимедиа / Ассистенты);
 *  - автосканирование уникальных физических адресов или быстрое одиночное подключение;
 *  - просмотр и сброс DTC блока (KWP2000 18/17 и UDS 19 02 с FTB-симптомами);
 *  - кнопка «Параметры / ИМ блока» с живыми параметрами и безопасными ИМ.
 */

import { useEffect, useState } from 'preact/hooks';
import { computeBcmConfigDiff, isBcmConfigSupported } from '../../core/protocols/vaz-bcm-config';
import {
  VAZ_BODY_GROUPS,
  VAZ_BODY_MODULES,
  type VazBodyBusFilter,
  type VazBodyGroup,
  type VazBodyModule,
  type VazBodyParamItem,
  VazBodyScanner
} from '../../core/protocols/vaz-body-modules';
import { activeProfile, activeTab, capabilities, isConnected } from '../../state/session';
import { BcmConfigPanel } from './BcmConfigPanel';
import { PrioraBcmVisualPanel } from './PrioraBcmVisualPanel';
import {
  bcmConfigBusy,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigModuleId,
  bodyActiveModuleId,
  bodyLiveBusy,
  bodyLiveData,
  bodyLiveError,
  bodyLivePollingActive,
  bodyLivePollingPaused,
  bodyParamGroupId,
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
  readBcmConfigAction,
  readBodyModuleParamsAction,
  runBodyModuleActuatorAction,
  scanBodyModulesAction,
  selectBodyBusAction,
  selectBodyGroupAction,
  selectBodyModuleAction,
  selectBodyParamGroupAction,
  stopBodyModuleLivePollAction,
  syncBodyBusWithActiveEngine,
  toggleBodyModuleLivePollAction,
  transServiceBusy
} from './store';
import { TransmissionServicePanel } from './TransmissionServicePanel';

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

function groupParamsByCategory(
  params: readonly VazBodyParamItem[]
): Array<{ category: string | null; items: VazBodyParamItem[] }> {
  const categories = new Set(params.map((p) => p.category || ''));
  if (categories.size <= 1) {
    return [{ category: null, items: Array.from(params) }];
  }
  const map = new Map<string, VazBodyParamItem[]>();
  for (const p of params) {
    const key = p.category || 'Прочее';
    const arr = map.get(key);
    if (arr) {
      arr.push(p);
    } else {
      map.set(key, [p]);
    }
  }
  return Array.from(map.entries()).map(([category, items]) => ({ category, items }));
}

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
  const activeParamGroupId = bodyParamGroupId.value;
  const live = bodyLiveData.value;
  const liveBusy = bodyLiveBusy.value;
  const liveError = bodyLiveError.value;
  const livePollingActive = bodyLivePollingActive.value;
  const livePollingPaused = bodyLivePollingPaused.value;
  const runningAct = bodyRunningActuatorId.value;
  const serviceBusy = transServiceBusy.value;
  const configBusy = bcmConfigBusy.value;
  const loadedConfigId = bcmConfigModuleId.value;
  const configCurrent = bcmConfigCurrentValues.value;
  const configDraft = bcmConfigDraftValues.value;
  const [bcmView, setBcmView] = useState<'visual' | 'list' | 'config'>('visual');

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
      setBcmView('visual');
    } else {
      setBcmView('list');
    }
  }, [activeId]);

  const visibleModules = filterBodyModules(group, bus);
  const selectedModule =
    visibleModules.find((m) => m.id === selectedId) || visibleModules[0] || null;
  const activeModule = activeId ? VazBodyScanner.getModuleById(activeId) : null;
  const activeSupportsConfig = activeModule ? isBcmConfigSupported(activeModule.id) : false;
  const unsavedConfigCount =
    activeModule &&
    isBcmConfigSupported(activeModule.id) &&
    loadedConfigId === activeModule.id &&
    configCurrent &&
    configDraft
      ? computeBcmConfigDiff(activeModule.id, configCurrent, configDraft).length
      : 0;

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
            АБС/ESP, ЭУР, SRS, КПП, Климат, ЦБКЭ, Приборка, Шлюз/IPDM, ГЛОНАСС, Мультимедиа,
            Парктроник — K-Line и CAN 11-bit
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
            data-body-group={g}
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
                    disabled={!connected || Boolean(runningAct) || serviceBusy || configBusy}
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
                    disabled={
                      !connected ||
                      liveBusy ||
                      livePollingActive ||
                      Boolean(runningAct) ||
                      serviceBusy ||
                      configBusy
                    }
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

          {activeSupportsConfig && isBcmConfigSupported(activeModule.id) ? (
            <div
              class="body-view-switcher"
              role="tablist"
              aria-label={`Режим отображения ${activeModule.shortName}`}
            >
              {activeModule.id === 'bcm_41' ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={bcmView === 'visual'}
                  data-bcm-view="visual"
                  class={bcmView === 'visual' ? 'body-group-pill active' : 'body-group-pill'}
                  onClick={() => setBcmView('visual')}
                >
                  Интерактивная схема
                </button>
              ) : null}
              <button
                type="button"
                role="tab"
                aria-selected={bcmView === 'list'}
                data-bcm-view="list"
                class={bcmView === 'list' ? 'body-group-pill active' : 'body-group-pill'}
                onClick={() => setBcmView('list')}
              >
                {activeModule.id === 'bcm_41' ? 'Список параметров и ИМ' : 'Параметры и ИМ'}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={bcmView === 'config'}
                data-bcm-view="config"
                class={bcmView === 'config' ? 'body-group-pill active' : 'body-group-pill'}
                onClick={() => {
                  stopBodyModuleLivePollAction();
                  setBcmView('config');
                  if (connected && !configBusy && !liveBusy && loadedConfigId !== activeModule.id) {
                    void readBcmConfigAction(host, activeModule.id);
                  }
                }}
              >
                {unsavedConfigCount > 0 ? `Конфигурация • ${unsavedConfigCount}` : 'Конфигурация'}
              </button>
            </div>
          ) : null}

          {activeSupportsConfig && isBcmConfigSupported(activeModule.id) && bcmView === 'config' ? (
            <BcmConfigPanel
              host={host}
              module={activeModule}
              moduleId={activeModule.id}
              connected={connected}
              disabledByOtherOp={liveBusy || Boolean(runningAct) || serviceBusy}
            />
          ) : activeModule.id === 'bcm_41' && bcmView === 'visual' ? (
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
                  {activeModule.paramGroups && activeModule.paramGroups.length > 0 ? (
                    <div
                      class="body-param-group-pills"
                      role="tablist"
                      aria-label="Группы параметров блока"
                    >
                      {activeModule.paramGroups.map((pg) => {
                        const isSelected =
                          (activeParamGroupId ||
                            activeModule.defaultParamGroupId ||
                            activeModule.paramGroups?.[0]?.id) === pg.id;
                        const showCmdCount = activeModule.parserKind === 'amt_zf_can';
                        return (
                          <button
                            key={pg.id}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            data-param-group={pg.id}
                            class={isSelected ? 'body-group-pill active' : 'body-group-pill'}
                            disabled={serviceBusy}
                            onClick={() => selectBodyParamGroupAction(host, activeModule.id, pg.id)}
                          >
                            {showCmdCount
                              ? `${pg.shortLabel} (${pg.paramCmds.length})`
                              : pg.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  {liveBusy && (!live || live.moduleId !== activeModule.id) ? (
                    <div class="body-scan-status">Чтение кадра параметров...</div>
                  ) : liveError ? (
                    <div class="body-scan-status" style={{ color: 'var(--apple-rose)' }}>
                      {liveError}
                    </div>
                  ) : live && live.moduleId === activeModule.id && live.params.length > 0 ? (
                    <div class="body-params-groups-wrap">
                      {groupParamsByCategory(live.params).map((section) => (
                        <div key={section.category || 'default'} class="body-params-category-block">
                          {section.category ? (
                            <div class="body-params-category-title">{section.category}</div>
                          ) : null}
                          <div class="body-params-grid">
                            {section.items.map((p) => (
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

              {/* Безопасные сервисные процедуры трансмиссии (АМТ ZF / Jatco) */}
              {activeModule.serviceProcedures && activeModule.serviceProcedures.length > 0 ? (
                <TransmissionServicePanel
                  host={host}
                  module={activeModule}
                  connected={connected}
                  disabledByOtherOp={liveBusy || Boolean(runningAct)}
                />
              ) : null}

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
                              !connected ||
                              (liveBusy && !livePollingActive) ||
                              Boolean(runningAct) ||
                              configBusy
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
