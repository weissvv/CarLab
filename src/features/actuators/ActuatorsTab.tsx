/**
 * Вкладка «Тесты механизмов и управление М73»:
 * - регуляторы ХХ / РХХ / КПА с виброустойчивым тапом;
 * - 14 тестов ИМ (6 реле/индикация + 4 форсунки + 4 катушки);
 * - сброс с инициализацией (11 01).
 */

import { useEffect, useMemo } from 'preact/hooks';
import { activeProfile, connectionState } from '../../state/session';
import {
  formatDeltaRpm,
  formatRcoValue,
  formatRegulatorValue,
  getActuatorCatalogForFamily,
  type InjectorActuatorTestId,
  type RegulatorKey,
  type RelayActuatorTestId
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

function RegulatorIcon({ regKey }: { regKey: RegulatorKey }) {
  if (regKey === 'idleRpm') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 2a10 10 0 1 0 10 10" />
        <path d="m12 12 4-4" />
        <circle cx="12" cy="12" r="2" />
      </svg>
    );
  }
  if (regKey === 'rxx' || regKey === 'throttleOpen') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="6" width="8" height="12" rx="2" fill="currentColor" fillOpacity="0.18" />
        <path d="M11 10h5l4 2-4 2h-5" />
        <path d="M20 7v10" strokeOpacity="0.45" />
        <path d="M6 9.5h2M6 12h2M6 14.5h2" />
      </svg>
    );
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 8v8l8-4-8-4z" fill="currentColor" fillOpacity="0.18" />
      <path d="M20 8v8l-8-4 8-4z" fill="currentColor" fillOpacity="0.18" />
      <line x1="12" y1="12" x2="12" y2="6" />
      <rect x="8.5" y="3" width="7" height="3.5" rx="1" />
    </svg>
  );
}

function RelayIcon({ id }: { id: RelayActuatorTestId }) {
  switch (id) {
    case 'fan1_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9.5" strokeOpacity="0.35" />
          <path d="M10.8 16.4a6 6 0 0 1-8.6-7l5.4 1.4a6 6 0 0 1 7-8.6l-1.4 5.4a6 6 0 0 1 8.6 7l-5.4-1.4a6 6 0 0 1-7 8.6l1.4-5.4Z" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" />
        </svg>
      );
    case 'fan2_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2a10 10 0 0 1 9.5 7" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M12 22a10 10 0 0 1-9.5-7" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M10.8 16.4a6 6 0 0 1-8.6-7l5.4 1.4a6 6 0 0 1 7-8.6l-1.4 5.4a6 6 0 0 1 8.6 7l-5.4-1.4a6 6 0 0 1-7 8.6l1.4-5.4Z" />
          <circle cx="12" cy="12" r="1.8" fill="currentColor" />
          <path d="M22 8l-.5-3.5-3.5.5" strokeWidth="1.5" />
          <path d="M2 16l.5 3.5 3.5-.5" strokeWidth="1.5" />
        </svg>
      );
    case 'pump_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 22v-17a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v17" />
          <path d="M7 8h4" />
          <path d="M15 9h2a2 2 0 0 1 2 2v3a1.5 1.5 0 0 0 3 0V9l-2-2" />
          <circle cx="18" cy="18" r="0.5" />
        </svg>
      );
    case 'ac_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="12" y1="2" x2="12" y2="22" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="m20 16-4-4 4-4" />
          <path d="m4 8 4 4-4 4" />
          <path d="m16 4-4 4-4-4" />
          <path d="m8 20 4-4 4 4" />
        </svg>
      );
    case 'mil_test':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="6" y="9" width="12" height="9" rx="2" />
          <path d="M2 13h4M18 13h4M9 6v3M15 6v3M6 18v2M18 18v2M10 6h4" />
        </svg>
      );
    case 'starter_on':
    case 'lever_lock_on':
    case 'diff_lock_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
        </svg>
      );
    case 'intake_valve_on':
    case 'purge_valve_on':
    case 'gas_valve1_on':
    case 'gas_valve2_on':
    case 'gas_valve3_on':
    case 'gas_reducer_valve_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 8v8l8-4-8-4z" fill="currentColor" fillOpacity="0.18" />
          <path d="M20 8v8l-8-4 8-4z" fill="currentColor" fillOpacity="0.18" />
          <line x1="12" y1="12" x2="12" y2="6" />
          <rect x="8.5" y="3" width="7" height="3.5" rx="1" />
        </svg>
      );
    case 'gas_switch_gas':
    case 'gas_switch_petrol':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 3l4 4-4 4" />
          <path d="M20 7H4" />
          <path d="M8 21l-4-4 4-4" />
          <path d="M4 17h16" />
        </svg>
      );
    case 'o2_heater1_on':
    case 'o2_heater2_on':
    case 'overheat_lamp_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" />
        </svg>
      );
    case 'adapt_throttle':
    case 'iac_valve_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="8" />
          <path d="M8 12h8" />
          <path d="M12 8v8" strokeOpacity="0.45" />
        </svg>
      );
  }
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
        <h2 class="panel-heading">Тесты механизмов недоступны для этого ЭБУ</h2>
        <p class="panel-sub">
          Ручное управление вентиляторами, форсунками, регуляторами и сбросами работает на
          поддерживаемых ЭБУ ВАЗ / LADA (Январь 5.1 / 7.2, VS5.1, M1.5.4, MP7.0, М73, Bosch 7.9.7+,
          М74 / М75 / М86 / ME17.9.7) и ГАЗ / УАЗ / ЗАЗ (Микас 7.6 / 10.3 / 11 / 12 / 12.3 / 12.48)
          и отключено для остальных авто в целях безопасности.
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
                  ? `Временное управление уставками (${catalog.familyLabel})`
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
                      {isActive ? 'Удерживается' : 'Штатно (ЭБУ)'}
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
                        Штатно (ЭБУ)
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
                            title="Коэффициент коррекции СО (RCO)"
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
                              ? 'Изменён (ОЗУ)'
                              : 'Штатно (ЭБУ)'}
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
                            Штатно (ЭБУ)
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
                            {isRcoSaving ? 'Сохранение в ЭБУ...' : 'Сохранить в ЭБУ'}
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
                Вентиляторы 1/2 и Check доступны на заведённом моторе (на стоянке)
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
              <h2 class="panel-heading">Газовая система ГБО (Микас 12 CNG / LPG)</h2>
              <p class="panel-sub">
                Газовые форсунки 1–4, запорные клапаны 1–3, клапан редуктора и переключение
                Газ/Бензин (строго 0 км/ч, 0 об/мин)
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
                  ? 'Эксперт-режим ХХ: отключение форсунки на 3 с при 0 км/ч, ХХ и 500–1500 об/мин'
                  : 'Проводить на заглушенном двигателе при включенном зажигании'}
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
              <span class="cyl-balance-label-text">Режим проверки баланса цилиндров (на ХХ)</span>
            </label>
            {balanceMode ? (
              <div class="cyl-balance-warning">
                Кратковременное отключение форсунки на 3 с (автоотмена). Допуск: 0 км/ч, признак ХХ,
                500–1500 об/мин. При нажатии газа или движении тест мгновенно прерывается.
              </div>
            ) : null}
            {hasBalanceResults ? (
              <div class="cyl-balance-actions-row">
                <span class="cyl-balance-hint">
                  Чем меньше падение ΔRPM, тем слабее вклад цилиндра
                </span>
                <button
                  type="button"
                  class="glass-btn btn-glass-secondary btn-sm"
                  onClick={() => clearCylinderBalanceResultsAction()}
                >
                  Сбросить ΔRPM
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
                    <span>{balanceMode ? 'Откл. на ХХ (3\u00A0сек)' : item.subtitle}</span>
                    {bal ? (
                      <span
                        class={`badge-health cyl-delta-badge ${deltaBadgeClass}`}
                        title={`ХХ: ${bal.baselineRpm} → мин. ${bal.minRpm} об/мин`}
                      >
                        {bal.abortedReason ? 'Прерван' : `ΔRPM ${formatDeltaRpm(bal.deltaRpm)}`}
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
                ? catalog.isCanUds
                  ? 'Сервисные сбросы ЭБУ (UDS)'
                  : 'Сервисные сбросы ЭБУ'
                : 'Сброс с инициализацией (сброс адаптаций)'}
            </span>
          </div>
          <p class="danger-text">
            {catalog.hasSeparateControllerReset
              ? 'Сброс контроллера перезапускает ЭБУ без очистки адаптаций. Сброс с инициализацией обнуляет таблицы самообучения топлива, дросселя и УОЗ. Проводить строго при 0 км/ч и 0 об/мин.'
              : 'Очищает таблицы самообучения топлива и угла опережения зажигания к заводским значениям. Проводить строго при включенном зажигании и заглушенном моторе.'}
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
                Сброс контроллера (11 01)
              </button>
              <button
                class="glass-btn btn-danger-fluid"
                type="button"
                data-ecu-reset="init"
                onClick={() => {
                  void resetWithInitAction(host);
                }}
              >
                Сброс с инициализацией обучения (11 90)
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
                  Сброс конфигурации ЭБУ (11 C1)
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
              Выполнить сброс с инициализацией
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
