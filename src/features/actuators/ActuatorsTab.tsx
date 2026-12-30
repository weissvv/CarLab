/**
 * Вкладка «Тесты механизмов и управление М73»:
 * - регуляторы ХХ / РХХ / КПА с виброустойчивым тапом;
 * - 14 тестов ИМ (6 реле/индикация + 4 форсунки + 4 катушки);
 * - сброс с инициализацией (11 01).
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { activeProfile, connectionState } from '../../state/session';
import { RegulatorIcon, RelayIcon } from './ActuatorIcons';
import {
  formatDeltaRpm,
  formatRcoValue,
  getActuatorCatalogForFamily,
  type InjectorActuatorTestId,
  type RegulatorDef,
  type RegulatorKey
} from './catalog';
import {
  type ActuatorsHost,
  activeRegulatorKey,
  adjustRcoAction,
  adjustRegulatorAction,
  applyRcoTemporaryAction,
  applyRegulatorAction,
  clearCylinderBalanceResultsAction,
  cylinderBalanceMode,
  cylinderBalanceResults,
  rcoActive,
  rcoSaving,
  rcoValue,
  readRcoValueAction,
  readRegulatorSetpointAction,
  regulatorValues,
  releaseRcoAction,
  releaseRegulatorAction,
  resetConfigurationAction,
  resetControllerAction,
  resetWithInitAction,
  runningActuatorTest,
  saveRcoToEcuAction,
  setRcoValueAction,
  setRegulatorValueAction,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  testActuatorAction,
  toggleCylinderBalanceModeAction
} from './store';
import { createVibroTapController } from './vibroTap';

export interface ActuatorsTabProps {
  host: ActuatorsHost;
}

export function ActuatorsTab({ host }: ActuatorsTabProps) {
  const hasAny = supportsAnyActuatorFeature.value;
  const canRegulate = supportsRegulators.value;
  const canTestActuators = supportsActuators.value;
  const canResetInit = supportsResetWithInit.value;

  const regVals = regulatorValues.value;
  const activeKey = activeRegulatorKey.value;
  const curRco = rcoValue.value;
  const isRcoActive = rcoActive.value;
  const isRcoSaving = rcoSaving.value;
  const runningTest = runningActuatorTest.value;
  const balanceMode = cylinderBalanceMode.value;
  const balanceMap = cylinderBalanceResults.value;
  const hasBalanceResults = Object.keys(balanceMap).length > 0;
  const profile = activeProfile.value;
  // Подписка на connectionState гарантирует обновление каталога после автоопределения ЭБУ (vaz_auto)
  const connState = connectionState.value;
  const activeProto = host.getActiveProtocol();
  const canReadSetpoint = typeof activeProto?.readActuatorSetpoint === 'function';
  const canReadRco = typeof activeProto?.readRcoValue === 'function';
  const activeFamily = host.getActiveEcuFamily?.() || profile.ecuFamily || profile.id || 'vaz_m73';
  const activeBus: 'CAN' | 'KLINE' = host.isCanActuatorBus
    ? host.isCanActuatorBus()
      ? 'CAN'
      : 'KLINE'
    : profile.protocolCode === '6'
      ? 'CAN'
      : 'KLINE';
  const liveVariant =
    activeProto?.variant && activeProto.variant !== 'auto'
      ? activeProto.variant
      : (profile.ecuVariant ?? null);
  const catalog = useMemo(
    () =>
      getActuatorCatalogForFamily(activeFamily, {
        bus: activeBus,
        ecuVariant: liveVariant
      }),
    [activeFamily, activeBus, liveVariant]
  );

  const rcoAutoReadKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!catalog.rco || !canReadRco || connState !== 'connected') {
      if (connState !== 'connected') rcoAutoReadKeyRef.current = null;
      return;
    }
    const readKey = `${activeFamily}:${liveVariant || 'auto'}`;
    if (rcoAutoReadKeyRef.current === readKey) return;
    if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;
    rcoAutoReadKeyRef.current = readKey;
    void readRcoValueAction(host, { silent: true });
  }, [catalog.rco, canReadRco, connState, activeFamily, liveVariant, host]);

  const [regDrafts, setRegDrafts] = useState<Partial<Record<RegulatorKey, string>>>({});
  const [rcoDraft, setRcoDraft] = useState<string | null>(null);

  const clearRegDraft = (key: RegulatorKey) => {
    setRegDrafts((prev) => {
      if (prev[key] === undefined) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const parseNumericInput = (raw: string): number =>
    Number(raw.trim().replace(/−/g, '-').replace(',', '.'));

  const commitRegDraft = (reg: RegulatorDef, raw: string) => {
    const parsed = parseNumericInput(raw);
    if (Number.isFinite(parsed)) {
      setRegulatorValueAction(host, reg.key, parsed);
    }
    clearRegDraft(reg.key);
  };

  const vibroTap = useMemo(
    () =>
      createVibroTapController((btn) => {
        const adj = btn.getAttribute('data-reg-adjust') as RegulatorKey | null;
        if (adj) {
          clearRegDraft(adj);
          adjustRegulatorAction(host, adj, Number(btn.getAttribute('data-reg-delta')));
          return;
        }
        const apply = btn.getAttribute('data-reg-apply') as RegulatorKey | null;
        if (apply) {
          void applyRegulatorAction(host, apply);
          return;
        }
        const release = btn.getAttribute('data-reg-release') as RegulatorKey | null;
        if (release) {
          void releaseRegulatorAction(host, release);
          return;
        }
        const readKey = btn.getAttribute('data-reg-read') as RegulatorKey | null;
        if (readKey) {
          clearRegDraft(readKey);
          void readRegulatorSetpointAction(host, readKey);
        }
      }),
    [host]
  );

  useEffect(() => {
    return () => vibroTap.reset();
  }, [vibroTap]);

  if (!hasAny) {
    return (
      <div id="obdActuatorsNotice" class="glass-card obd-mode-notice">
        <h2 class="panel-heading">Тесты механизмов недоступны для этого авто</h2>
        <p class="panel-sub">
          Ручное управление вентиляторами, форсунками, регуляторами и сбросами работает на
          поддерживаемых автомобилях ВАЗ / LADA и отключено для остальных авто в целях безопасности.
        </p>
        <div class="obd-notice-actions">
          <button
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            onClick={() => host.openEcuPassportModal()}
          >
            Паспорт авто / VIN
          </button>
          <button
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            onClick={() => host.openVehicleProfileModal()}
          >
            Сменить авто
          </button>
        </div>
      </div>
    );
  }

  return (
    <div id="m73ActuatorsContent">
      {/* БЛОК 1: ПЛАВНОЕ УПРАВЛЕНИЕ УСТАВКАМИ (ХХ, РХХ, КПА) */}
      {canRegulate ? (
        <div class="glass-card mb-3">
          <div class="panel-header">
            <div>
              <h2 class="panel-heading">Ручная регулировка</h2>
              <p class="panel-sub">
                {catalog.isCanUds
                  ? `Временное ручное управление (${catalog.familyLabel})`
                  : 'Временное управление оборотами, холостым ходом и продувкой'}
              </p>
            </div>
          </div>

          {/* biome-ignore lint/a11y/useKeyWithClickEvents: клики делегируются на вложенные нативные <button> */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: виброустойчивый делегированный контейнер для кнопок */}
          <div
            class="regulators-container"
            onPointerDown={(e) => vibroTap.onPointerDown(e as unknown as PointerEvent)}
            onPointerUp={(e) => vibroTap.onPointerUp(e as unknown as PointerEvent)}
            onPointerCancel={() => vibroTap.onPointerCancel()}
            onClick={(e) => vibroTap.onClick(e as unknown as MouseEvent)}
          >
            {catalog.regulators.map((reg) => {
              const isActive = activeKey === reg.key;
              return (
                <div
                  key={reg.key}
                  class={isActive ? 'regulator-card regulator-active' : 'regulator-card'}
                  id={reg.cardId}
                >
                  <div class="regulator-header">
                    <div class="regulator-title-group">
                      <div class={`act-icon-box ${reg.iconClass}`} title={reg.iconTitle}>
                        <RegulatorIcon regKey={reg.key} />
                      </div>
                      <div>
                        <div class="regulator-title">{reg.title}</div>
                        <div class="regulator-sub">{reg.subtitle}</div>
                      </div>
                    </div>
                    <span
                      class={`badge-health ${isActive ? 'badge-health-ok' : 'badge-health-neutral'}`}
                      id={reg.statusId}
                    >
                      <span class="badge-dot" />
                      {isActive ? 'Удерживается' : 'Авто (штатно)'}
                    </span>
                  </div>

                  <div class="regulator-body">
                    <div class="regulator-controls-row">
                      <button
                        class="glass-btn reg-step-btn"
                        type="button"
                        data-reg-adjust={reg.key}
                        data-reg-delta={String(-reg.step)}
                      >
                        {reg.decLabel}
                      </button>
                      <div class="reg-value-display" id={reg.valId}>
                        <input
                          type="text"
                          inputMode="numeric"
                          class="reg-value-input"
                          aria-label={`${reg.title} (${reg.min}–${reg.max} ${reg.unit})`}
                          title={`Введите значение от ${reg.min} до ${reg.max}`}
                          value={regDrafts[reg.key] ?? String(regVals[reg.key])}
                          onFocus={(e) => {
                            const strVal = String(regVals[reg.key]);
                            setRegDrafts((prev) => ({ ...prev, [reg.key]: strVal }));
                            e.currentTarget.select();
                          }}
                          onInput={(e) => {
                            const raw = e.currentTarget.value;
                            setRegDrafts((prev) => ({ ...prev, [reg.key]: raw }));
                            const parsed = parseNumericInput(raw);
                            if (
                              raw.trim() !== '' &&
                              Number.isFinite(parsed) &&
                              parsed >= reg.min &&
                              parsed <= reg.max
                            ) {
                              setRegulatorValueAction(host, reg.key, parsed);
                            }
                          }}
                          onBlur={(e) => {
                            commitRegDraft(reg, e.currentTarget.value);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitRegDraft(reg, e.currentTarget.value);
                              e.currentTarget.blur();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              clearRegDraft(reg.key);
                              e.currentTarget.blur();
                            }
                          }}
                        />
                        <span class="reg-value-unit">{reg.unit}</span>
                      </div>
                      <button
                        class="glass-btn reg-step-btn"
                        type="button"
                        data-reg-adjust={reg.key}
                        data-reg-delta={String(reg.step)}
                      >
                        {reg.incLabel}
                      </button>
                    </div>
                    <div class="regulator-actions-row">
                      {canReadSetpoint ? (
                        <button
                          class="glass-btn btn-glass-secondary reg-action-btn"
                          type="button"
                          data-reg-read={reg.key}
                          title="Считать текущее фактическое значение из ЭБУ (30 ID 01)"
                        >
                          Считать
                        </button>
                      ) : null}
                      <button
                        class="glass-btn btn-primary-glass reg-action-btn"
                        type="button"
                        data-reg-apply={reg.key}
                      >
                        Установить
                      </button>
                      <button
                        class="glass-btn btn-glass-secondary reg-action-btn"
                        type="button"
                        data-reg-release={reg.key}
                        title="Вернуть штатное управление ЭБУ"
                      >
                        Штатно
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}

            {catalog.rco
              ? (() => {
                  const rco = catalog.rco;
                  return (
                    <div
                      class={isRcoActive ? 'regulator-card regulator-active' : 'regulator-card'}
                      id="regCardRco"
                    >
                      <div class="regulator-header">
                        <div class="regulator-title-group">
                          <div
                            class="act-icon-box act-icon-purge"
                            title="Коррекция топливной смеси (CO)"
                          >
                            <RegulatorIcon regKey="rco" />
                          </div>
                          <div>
                            <div class="regulator-title">{rco.title}</div>
                            <div class="regulator-sub">{rco.subtitle}</div>
                          </div>
                        </div>
                        <span
                          class={`badge-health ${isRcoActive ? 'badge-health-ok' : 'badge-health-neutral'}`}
                          id="regStatusRco"
                        >
                          <span class="badge-dot" />
                          {isRcoSaving
                            ? 'Запись...'
                            : isRcoActive
                              ? 'Временно изменено'
                              : 'Авто (штатно)'}
                        </span>
                      </div>

                      <div class="regulator-body">
                        <div class="regulator-controls-row" style={{ gap: '6px' }}>
                          <button
                            class="glass-btn reg-step-btn"
                            type="button"
                            disabled={isRcoSaving}
                            onClick={() => adjustRcoAction(-rco.coarseStep)}
                          >
                            −0.02
                          </button>
                          <button
                            class="glass-btn reg-step-btn"
                            type="button"
                            disabled={isRcoSaving}
                            onClick={() => adjustRcoAction(-rco.step)}
                          >
                            −0.004
                          </button>
                          <div class="reg-value-display" id="regValRco">
                            <input
                              type="text"
                              inputMode="decimal"
                              class="reg-value-input reg-value-input-rco"
                              aria-label={`${rco.title} (${rco.min}..+${rco.max})`}
                              title={`Введите значение от ${rco.min} до +${rco.max}`}
                              disabled={isRcoSaving}
                              value={rcoDraft ?? formatRcoValue(curRco)}
                              onFocus={(e) => {
                                const strVal = curRco.toFixed(3);
                                setRcoDraft(strVal);
                                e.currentTarget.select();
                              }}
                              onInput={(e) => {
                                const raw = e.currentTarget.value;
                                setRcoDraft(raw);
                                const parsed = parseNumericInput(raw);
                                if (
                                  raw.trim() !== '' &&
                                  Number.isFinite(parsed) &&
                                  parsed >= rco.min &&
                                  parsed <= rco.max
                                ) {
                                  setRcoValueAction(parsed);
                                }
                              }}
                              onBlur={(e) => {
                                const parsed = parseNumericInput(e.currentTarget.value);
                                if (Number.isFinite(parsed)) {
                                  const clamped = Math.max(rco.min, Math.min(rco.max, parsed));
                                  setRcoValueAction(clamped);
                                }
                                setRcoDraft(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  const parsed = parseNumericInput(e.currentTarget.value);
                                  if (Number.isFinite(parsed)) {
                                    const clamped = Math.max(rco.min, Math.min(rco.max, parsed));
                                    setRcoValueAction(clamped);
                                  }
                                  setRcoDraft(null);
                                  e.currentTarget.blur();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setRcoDraft(null);
                                  e.currentTarget.blur();
                                }
                              }}
                            />
                          </div>
                          <button
                            class="glass-btn reg-step-btn"
                            type="button"
                            disabled={isRcoSaving}
                            onClick={() => adjustRcoAction(rco.step)}
                          >
                            +0.004
                          </button>
                          <button
                            class="glass-btn reg-step-btn"
                            type="button"
                            disabled={isRcoSaving}
                            onClick={() => adjustRcoAction(rco.coarseStep)}
                          >
                            +0.02
                          </button>
                        </div>
                        <div class="regulator-actions-row">
                          {canReadRco ? (
                            <button
                              class="glass-btn btn-glass-secondary reg-action-btn"
                              type="button"
                              data-rco-read="true"
                              title="Считать текущее значение коррекции СО из ЭБУ (30 61 01)"
                              disabled={isRcoSaving}
                              onClick={() => {
                                setRcoDraft(null);
                                void readRcoValueAction(host);
                              }}
                            >
                              Считать
                            </button>
                          ) : null}
                          <button
                            class="glass-btn btn-primary-glass reg-action-btn"
                            type="button"
                            data-rco-apply="true"
                            disabled={isRcoSaving}
                            onClick={() => {
                              void applyRcoTemporaryAction(host);
                            }}
                          >
                            Применить
                          </button>
                          <button
                            class="glass-btn btn-glass-secondary reg-action-btn"
                            type="button"
                            data-rco-release="true"
                            title="Вернуть штатное управление ЭБУ"
                            disabled={isRcoSaving}
                            onClick={() => {
                              void releaseRcoAction(host);
                            }}
                          >
                            Штатно
                          </button>
                        </div>
                        <div class="regulator-actions-row" style={{ marginTop: '6px' }}>
                          <button
                            class="glass-btn btn-glass-danger reg-action-btn"
                            type="button"
                            data-rco-save="true"
                            disabled={isRcoSaving}
                            onClick={() => {
                              void saveRcoToEcuAction(host);
                            }}
                          >
                            {isRcoSaving ? 'Сохранение в блок...' : 'Сохранить навсегда'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()
              : null}
          </div>
        </div>
      ) : null}

      {/* БЛОК 2: РЕЛЕ И ИНДИКАЦИЯ (6 МЕХАНИЗМОВ) */}
      {canTestActuators ? (
        <div class="glass-card mb-3">
          <div class="panel-header">
            <div>
              <h2 class="panel-heading">Реле и индикация</h2>
              <p class="panel-sub">
                Вентиляторы и лампа Check Engine доступны на заведённом моторе (на стоянке)
              </p>
            </div>
          </div>

          <div class="actuator-list">
            {catalog.relays.map((item) => {
              const isRunning = runningTest === item.id;
              return (
                <div
                  key={item.id}
                  class={
                    isRunning ? 'actuator-item-glass actuator-item-running' : 'actuator-item-glass'
                  }
                >
                  <div class="act-item-left">
                    <div class={`act-icon-box ${item.iconClass}`} title={item.iconTitle}>
                      <RelayIcon id={item.id} />
                    </div>
                    <div class="act-details">
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </div>
                  </div>
                  <button
                    class={
                      isRunning
                        ? 'glass-btn btn-glass-secondary actuator-btn-running'
                        : 'glass-btn btn-glass-secondary'
                    }
                    type="button"
                    data-actuator-test={item.id}
                    disabled={isRunning}
                    onClick={() => {
                      void testActuatorAction(host, item.id);
                    }}
                  >
                    {isRunning ? (
                      <>
                        <span class="act-spinner" />
                        Активно...
                      </>
                    ) : (
                      'Тест'
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* БЛОК 3: ФОРСУНКИ И КАТУШКИ ЗАЖИГАНИЯ */}
      {canTestActuators && (catalog.injectors.length > 0 || catalog.coils.length > 0) ? (
        <div class="glass-card mb-3">
          <div class="panel-header">
            <div>
              <h2 class="panel-heading">Цепи форсунок и зажигания</h2>
              <p class="panel-sub">
                {balanceMode
                  ? 'Проверка вклада цилиндров: отключение форсунки на 3 с на холостом ходу (0 км/ч, 500–1500 об/мин)'
                  : 'Проводить на заглушенном двигателе при включённом зажигании'}
              </p>
            </div>
          </div>

          <div class={balanceMode ? 'cyl-balance-box cyl-balance-box-active' : 'cyl-balance-box'}>
            <label class="auto-rec-label cyl-balance-toggle" htmlFor="chkCylinderBalanceMode">
              <input
                id="chkCylinderBalanceMode"
                type="checkbox"
                checked={balanceMode}
                disabled={Boolean(runningTest)}
                onChange={(e) => {
                  const target = e.currentTarget as HTMLInputElement;
                  const next = target.checked;
                  target.checked = balanceMode;
                  void toggleCylinderBalanceModeAction(host, next);
                }}
              />
              <span class="switch-slider" />
              <span class="cyl-balance-label-text">
                Проверка баланса цилиндров (на холостом ходу)
              </span>
            </label>
            {balanceMode ? (
              <div class="cyl-balance-warning">
                Кратковременное отключение форсунки на 3 с (автовозврат). Условия: стоянка 0 км/ч,
                холостой ход, 500–1500 об/мин. При нажатии газа или движении тест мгновенно
                прерывается.
              </div>
            ) : null}
            {hasBalanceResults ? (
              <div class="cyl-balance-actions-row">
                <span class="cyl-balance-hint">
                  Чем меньше падение оборотов, тем слабее работает цилиндр
                </span>
                <button
                  type="button"
                  class="glass-btn btn-glass-secondary btn-sm"
                  onClick={() => clearCylinderBalanceResultsAction()}
                >
                  Сбросить замеры
                </button>
              </div>
            ) : null}
          </div>

          <div class="actuator-grid-2col">
            <div class="actuator-group-label">
              <span class="act-group-icon act-icon-inj" aria-hidden="true">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path
                    d="M8.5 2.5h7v4.3l-1.7 2.2v4.5h-3.6V9L8.5 6.8V2.5Z"
                    fill="currentColor"
                    fillOpacity="0.24"
                  />
                  <path d="M6 5.5h2.5" />
                  <path d="M12 16v5M8.6 16.4 6 20.6M15.4 16.4 18 20.6" />
                </svg>
              </span>
              <span>Топливные форсунки</span>
            </div>

            {catalog.injectors.map((item) => {
              const isRunning = runningTest === item.id;
              const bal = balanceMap[item.id as InjectorActuatorTestId];
              const deltaBadgeClass = bal
                ? bal.abortedReason
                  ? 'badge-health-danger'
                  : bal.deltaRpm <= -80
                    ? 'badge-health-ok'
                    : 'badge-health-warn'
                : '';
              return (
                <div
                  key={item.id}
                  class={
                    isRunning
                      ? 'actuator-card-compact actuator-item-running'
                      : 'actuator-card-compact'
                  }
                >
                  <div class="act-compact-info">
                    <strong>{item.title}</strong>
                    <span>{balanceMode ? 'Откл. на 3\u00A0сек' : item.subtitle}</span>
                    {bal ? (
                      <span
                        class={`badge-health cyl-delta-badge ${deltaBadgeClass}`}
                        title={`Обороты: ${bal.baselineRpm} → мин. ${bal.minRpm} об/мин`}
                      >
                        {bal.abortedReason ? 'Прерван' : formatDeltaRpm(bal.deltaRpm)}
                      </span>
                    ) : null}
                  </div>
                  <button
                    class={
                      isRunning
                        ? 'glass-btn btn-glass-secondary btn-sm actuator-btn-running'
                        : balanceMode
                          ? 'glass-btn btn-glass-danger btn-sm'
                          : 'glass-btn btn-glass-secondary btn-sm'
                    }
                    type="button"
                    data-actuator-test={item.id}
                    disabled={isRunning}
                    onClick={() => {
                      void testActuatorAction(host, item.id);
                    }}
                  >
                    {isRunning ? (
                      <span class="act-spinner" style={{ margin: 0 }} />
                    ) : balanceMode ? (
                      'Откл.'
                    ) : (
                      'Тест'
                    )}
                  </button>
                </div>
              );
            })}

            <div class="actuator-group-label" style={{ marginTop: '4px' }}>
              <span class="act-group-icon act-icon-coil" aria-hidden="true">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 2.5v3.5" />
                  <path d="M8 6h8l-1.3 5.2H9.3L8 6Z" fill="currentColor" fillOpacity="0.26" />
                  <path
                    d="M12.4 11.2 9.2 16h3.2l-1.2 5.2 4.2-6h-3.2l.2-4Z"
                    fill="currentColor"
                    stroke="none"
                  />
                </svg>
              </span>
              <span>Катушки зажигания</span>
            </div>

            {catalog.coils.map((item) => {
              const isRunning = runningTest === item.id;
              return (
                <div
                  key={item.id}
                  class={
                    isRunning
                      ? 'actuator-card-compact actuator-item-running'
                      : 'actuator-card-compact'
                  }
                >
                  <div class="act-compact-info">
                    <strong>{item.title}</strong>
                    <span>{item.subtitle}</span>
                  </div>
                  <button
                    class={
                      isRunning
                        ? 'glass-btn btn-glass-secondary btn-sm actuator-btn-running'
                        : 'glass-btn btn-glass-secondary btn-sm'
                    }
                    type="button"
                    data-actuator-test={item.id}
                    disabled={isRunning}
                    onClick={() => {
                      void testActuatorAction(host, item.id);
                    }}
                  >
                    {isRunning ? <span class="act-spinner" style={{ margin: 0 }} /> : 'Тест'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* БЛОК 4: СЕРВИСНЫЕ СБРОСЫ ЭБУ */}
      {canResetInit ? (
        <div class="glass-danger-zone" style={{ marginTop: 0 }}>
          <div class="danger-heading">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ marginRight: '6px', verticalAlign: '-3px', color: 'var(--apple-rose)' }}
              aria-hidden="true"
            >
              <rect
                x="6"
                y="6"
                width="12"
                height="12"
                rx="2.4"
                fill="currentColor"
                fillOpacity="0.16"
              />
              <path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3" />
              <path d="M14.7 10.7a3 3 0 1 0 .2 3.1" strokeWidth="1.75" />
              <path d="M15 8.7v2.3h-2.3" strokeWidth="1.75" />
            </svg>
            <span>
              {catalog.hasSeparateControllerReset
                ? 'Сбросы ЭБУ'
                : 'Сброс адаптаций блока двигателя'}
            </span>
          </div>
          <p class="danger-text">
            {catalog.hasSeparateControllerReset
              ? 'Перезапуск перезагружает блок без стирания обучения. Сброс с обучением обнуляет накопленные настройки топлива, дросселя и зажигания. Проводить строго на стоянке при заглушенном двигателе.'
              : 'Очищает таблицы самообучения топлива и зажигания к заводским значениям. Проводить строго при включённом зажигании и заглушенном двигателе.'}
          </p>
          {catalog.hasSeparateControllerReset ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                class="glass-btn btn-glass-secondary"
                type="button"
                data-ecu-reset="controller"
                onClick={() => {
                  void resetControllerAction(host);
                }}
              >
                Сброс ЭБУ
              </button>
              <button
                class="glass-btn btn-danger-fluid"
                type="button"
                data-ecu-reset="init"
                onClick={() => {
                  void resetWithInitAction(host);
                }}
              >
                Сброс ЭБУ с Инициализацией
              </button>
              {catalog.hasConfigReset ? (
                <button
                  class="glass-btn btn-glass-danger"
                  type="button"
                  data-ecu-reset="config"
                  onClick={() => {
                    void resetConfigurationAction(host);
                  }}
                >
                  Сброс комплектации блока
                </button>
              ) : null}
            </div>
          ) : (
            <button
              class="glass-btn btn-danger-fluid"
              type="button"
              onClick={() => {
                void resetWithInitAction(host);
              }}
            >
              Выполнить сброс адаптаций
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
