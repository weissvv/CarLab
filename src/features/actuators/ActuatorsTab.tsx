/**
 * Вкладка «Тесты механизмов и управление М73»:
 * - регуляторы ХХ / РХХ / КПА с виброустойчивым тапом;
 * - 14 тестов ИМ (6 реле/индикация + 4 форсунки + 4 катушки);
 * - сброс с инициализацией (11 01).
 */

import { useEffect, useMemo } from 'preact/hooks';
import { activeProfile, connectionState } from '../../state/session';
import { RegulatorIcon, RelayIcon } from './ActuatorIcons';
import {
  formatDeltaRpm,
  formatRcoValue,
  formatRegulatorValue,
  getActuatorCatalogForFamily,
  type InjectorActuatorTestId,
  type RegulatorKey
} from './catalog';
import { MikasServicePanel } from './MikasServicePanel';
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
  mikasV8Enabled,
  rcoActive,
  rcoSaving,
  rcoValue,
  readRegulatorSetpointAction,
  regulatorValues,
  releaseRcoAction,
  releaseRegulatorAction,
  resetConfigurationAction,
  resetControllerAction,
  resetWithInitAction,
  runningActuatorTest,
  saveRcoToEcuAction,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  testActuatorAction,
  toggleCylinderBalanceModeAction,
  toggleMikasV8ModeAction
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
  const v8Toggle = mikasV8Enabled.value;
  const profile = activeProfile.value;
  // Подписка на connectionState гарантирует обновление каталога после автоопределения ЭБУ (vaz_auto / mikas_auto)
  void connectionState.value;
  const activeProto = host.getActiveProtocol();
  const canReadSetpoint = typeof activeProto?.readActuatorSetpoint === 'function';
  const activeFamily = host.getActiveEcuFamily?.() || profile.ecuFamily || profile.id || 'vaz_m73';
  const activeBus: 'CAN' | 'KLINE' = host.isCanActuatorBus
    ? host.isCanActuatorBus()
      ? 'CAN'
      : 'KLINE'
    : profile.protocolCode === '6'
      ? 'CAN'
      : 'KLINE';
  const isBifuel = Boolean(
    activeFamily === 'mikas_12_cng' || profile.bifuel || activeProto?.isBifuelActive?.()
  );
  const effectiveCylinders: 4 | 8 =
    activeFamily === 'mikas_12_3_v8' ||
    profile.cylinderCount === 8 ||
    activeProto?.getCylinderCount?.() === 8 ||
    v8Toggle
      ? 8
      : 4;
  const catalog = useMemo(
    () =>
      getActuatorCatalogForFamily(activeFamily, {
        bus: activeBus,
        bifuel: isBifuel,
        cylinders: effectiveCylinders
      }),
    [activeFamily, activeBus, isBifuel, effectiveCylinders]
  );

  const vibroTap = useMemo(
    () =>
      createVibroTapController((btn) => {
        const adj = btn.getAttribute('data-reg-adjust') as RegulatorKey | null;
        if (adj) {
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
          поддерживаемых автомобилях ВАЗ / LADA, ГАЗ, УАЗ и ЗАЗ и отключено для остальных авто в
          целях безопасности.
        </p>
        <div class="obd-notice-actions">
          <button
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            onClick={() => host.openEcuPassportModal()}
          >
            Паспорт авто / Блоки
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
                        {formatRegulatorValue(reg, regVals[reg.key])}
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
                      >
                        Вернуть штатно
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
                            <RegulatorIcon regKey="purge" />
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
                            {formatRcoValue(curRco)}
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
                            disabled={isRcoSaving}
                            onClick={() => {
                              void releaseRcoAction(host);
                            }}
                          >
                            Вернуть штатно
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

      {/* БЛОК 2Б: ГАЗОВЫЕ ИМ (ТОЛЬКО ПРИ АКТИВНОМ ПРОФИЛЕ МИКАС 12 CNG / БИТОПЛИВО) */}
      {canTestActuators &&
      catalog.isBifuel &&
      ((catalog.gasRelays && catalog.gasRelays.length > 0) ||
        (catalog.gasInjectors && catalog.gasInjectors.length > 0)) ? (
        <div class="glass-card mb-3" id="mikas12GasActuatorsCard">
          <div class="panel-header">
            <div>
              <h2 class="panel-heading">Газовая система ГБО (Микас 12)</h2>
              <p class="panel-sub">
                Газовые форсунки 1–4, запорные клапаны 1–3, клапан редуктора и переключение
                Газ/Бензин (только на стоянке при заглушенном двигателе)
              </p>
            </div>
          </div>

          {catalog.gasRelays && catalog.gasRelays.length > 0 ? (
            <div class="actuator-list" style={{ marginBottom: '12px' }}>
              {catalog.gasRelays.map((item) => {
                const isRunning = runningTest === item.id;
                return (
                  <div
                    key={item.id}
                    class={
                      isRunning
                        ? 'actuator-item-glass actuator-item-running'
                        : 'actuator-item-glass'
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
          ) : null}

          {catalog.gasInjectors && catalog.gasInjectors.length > 0 ? (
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
                    <path d="M9 3h6v4l-1.5 2v5h-3V9L9 7V3z" />
                    <path d="M12 14v3M9 18l-2 3M12 18v3M15 18l2 3" />
                  </svg>
                </span>
                <span>Газовые форсунки 1–4</span>
              </div>
              {catalog.gasInjectors.map((item) => {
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
          ) : null}
        </div>
      ) : null}

      {/* БЛОК 3: ФОРСУНКИ И КАТУШКИ ЗАЖИГАНИЯ (4 ИЛИ 8 ЦИЛИНДРОВ ДЛЯ V8) */}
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

          {catalog.supportsV8Option ? (
            <div class="cyl-balance-box" style={{ marginBottom: '8px' }}>
              <label class="auto-rec-label cyl-balance-toggle" htmlFor="chkMikasV8Mode">
                <input
                  id="chkMikasV8Mode"
                  type="checkbox"
                  checked={effectiveCylinders === 8}
                  disabled={Boolean(runningTest)}
                  onChange={(e) => {
                    toggleMikasV8ModeAction(host, (e.currentTarget as HTMLInputElement).checked);
                  }}
                />
                <span class="switch-slider" />
                <span class="cyl-balance-label-text">
                  Конфигурация V8 (8 форсунок и 8 каналов зажигания)
                </span>
              </label>
            </div>
          ) : null}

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
                  <path d="M9 3h6v4l-1.5 2v5h-3V9L9 7V3z" />
                  <path d="M12 14v3M9 18l-2 3M12 18v3M15 18l2 3" />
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
                  <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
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

      {/* БЛОК 3Б: КАЛИБРОВКИ И СЕРВИСНЫЕ ПРОЦЕДУРЫ МИКАС */}
      {(catalog.mikasCalibrations && catalog.mikasCalibrations.length > 0) ||
      (catalog.mikasServiceProcedures && catalog.mikasServiceProcedures.length > 0) ? (
        <MikasServicePanel
          host={host}
          familyId={catalog.familyId}
          familyLabel={catalog.familyLabel}
          calibrations={catalog.mikasCalibrations || []}
          procedures={catalog.mikasServiceProcedures || []}
        />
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
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ marginRight: '6px', verticalAlign: '-3px', color: 'var(--apple-rose)' }}
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            <span>
              {catalog.hasSeparateControllerReset
                ? 'Сервисные сбросы блока двигателя'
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
                Перезапустить блок двигателя
              </button>
              <button
                class="glass-btn btn-danger-fluid"
                type="button"
                data-ecu-reset="init"
                onClick={() => {
                  void resetWithInitAction(host);
                }}
              >
                Сброс с обнулением обучения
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
