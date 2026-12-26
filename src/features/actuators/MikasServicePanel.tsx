/**
 * Панель калибровок (УОЗ, октан-корректор, RCOD/RCOK) и сервисных процедур ЭБУ Микас:
 *  - Интерактивный пошаговый мастер калибровки электронного дросселя (Микас 11ET/12/10.3+/12.3);
 *  - Тест нейтрализатора и тест старения ДК;
 *  - Раздельный сброс адаптаций (Л-регулятор/детонация, СО/октан-корректор, моточасы, максимумы).
 */

import { useState } from 'preact/hooks';
import {
  formatMikasCalibrationValue,
  type MikasCalibrationSpec,
  type MikasPreconditionStatus,
  type MikasServiceProcedureDef
} from '../../core/protocols/mikas-service';
import { isConnected } from '../../state/session';
import {
  type ActuatorsHost,
  adjustMikasCalibrationAction,
  checkMikasThrottlePreconditionsAction,
  mikasCalibrationBusy,
  mikasCalibrationValues,
  mikasServiceBusy,
  mikasServiceLastResult,
  mikasThrottleWizard,
  readMikasCalibrationAction,
  releaseMikasCalibrationAction,
  resetMikasThrottleWizardAction,
  runMikasServiceProcedureAction,
  runMikasThrottleStep1Action,
  runMikasThrottleStep2Action,
  runningActuatorTest,
  writeMikasCalibrationAction
} from './store';

export interface MikasServicePanelProps {
  host: ActuatorsHost;
  familyId: string;
  familyLabel: string;
  calibrations: readonly MikasCalibrationSpec[];
  procedures: readonly MikasServiceProcedureDef[];
}

function checkBadgeClass(status: MikasPreconditionStatus): string {
  if (status === 'pass') return 'trans-check-badge trans-check-pass';
  if (status === 'warn') return 'trans-check-badge trans-check-warn';
  return 'trans-check-badge trans-check-fail';
}

function checkBadgeText(status: MikasPreconditionStatus): string {
  if (status === 'pass') return 'OK';
  if (status === 'warn') return '!';
  return 'НЕТ';
}

export function MikasServicePanel({
  host,
  familyId,
  familyLabel,
  calibrations,
  procedures
}: MikasServicePanelProps) {
  const connected = isConnected.value;
  const calVals = mikasCalibrationValues.value;
  const calBusy = mikasCalibrationBusy.value;
  const wizard = mikasThrottleWizard.value;
  const serviceBusy = mikasServiceBusy.value;
  const lastServiceRes = mikasServiceLastResult.value;
  const otherOpBusy = Boolean(runningActuatorTest.value) || Boolean(calBusy);

  const [pedalConfirmed, setPedalConfirmed] = useState(false);

  const throttleProc = procedures.find((p) => p.id === 'throttle_calibration') || null;
  const diagnosticTests = procedures.filter((p) => p.category === 'diagnostic_test');
  const adaptationResets = procedures.filter((p) => p.category === 'adaptation_reset');

  if (calibrations.length === 0 && procedures.length === 0) {
    return null;
  }

  return (
    <div id="mikasServiceAndCalibrations">
      {/* КАЛИБРОВКИ МИКАС: УОЗ, ОКТАН-КОРРЕКТОР, RCOD / RCOK */}
      {calibrations.length > 0 ? (
        <div class="glass-card mb-3" id="mikasCalibrationsCard">
          <div class="panel-header">
            <div>
              <h2 class="panel-heading">Калибровки и коррекции ЭБУ</h2>
              <p class="panel-sub">
                {`${familyLabel} • строгий контроль диапазонов, запись с подтверждением при 0 км/ч`}
              </p>
            </div>
          </div>

          <div class="regulators-container">
            {calibrations.map((spec) => {
              const curVal = calVals[spec.key] ?? spec.defaultValue;
              const isBusy = calBusy === spec.key;
              return (
                <div
                  key={spec.key}
                  class="regulator-card"
                  id={`mikasCalCard_${spec.key}`}
                  data-mikas-cal={spec.key}
                >
                  <div class="regulator-header">
                    <div class="regulator-title-group">
                      <div class="act-icon-box act-icon-purge" title={spec.title}>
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
                          <path d="M12 20V10" />
                          <path d="M18 20V4" />
                          <path d="M6 20v-4" />
                        </svg>
                      </div>
                      <div>
                        <div class="regulator-title">{spec.title}</div>
                        <div class="regulator-sub">{spec.subtitle}</div>
                      </div>
                    </div>
                    <span class="badge-health badge-health-neutral">
                      {isBusy ? 'Обмен...' : spec.isPersistent ? 'EEPROM' : 'ОЗУ'}
                    </span>
                  </div>

                  <div class="regulator-body">
                    <div class="regulator-controls-row" style={{ gap: '6px' }}>
                      <button
                        class="glass-btn reg-step-btn"
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          adjustMikasCalibrationAction(familyId, spec.key, -spec.coarseStep)
                        }
                      >
                        {`−${spec.coarseStep}`}
                      </button>
                      <button
                        class="glass-btn reg-step-btn"
                        type="button"
                        disabled={isBusy}
                        onClick={() => adjustMikasCalibrationAction(familyId, spec.key, -spec.step)}
                      >
                        {`−${spec.step}`}
                      </button>
                      <div class="reg-value-display" id={`mikasCalVal_${spec.key}`}>
                        {formatMikasCalibrationValue(spec, curVal)}
                      </div>
                      <button
                        class="glass-btn reg-step-btn"
                        type="button"
                        disabled={isBusy}
                        onClick={() => adjustMikasCalibrationAction(familyId, spec.key, spec.step)}
                      >
                        {`+${spec.step}`}
                      </button>
                      <button
                        class="glass-btn reg-step-btn"
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          adjustMikasCalibrationAction(familyId, spec.key, spec.coarseStep)
                        }
                      >
                        {`+${spec.coarseStep}`}
                      </button>
                    </div>
                    <div class="regulator-actions-row">
                      <button
                        class="glass-btn btn-glass-secondary reg-action-btn"
                        type="button"
                        disabled={!connected || isBusy || serviceBusy}
                        onClick={() => {
                          void readMikasCalibrationAction(host, spec.key);
                        }}
                      >
                        Считать
                      </button>
                      <button
                        class={
                          spec.isPersistent
                            ? 'glass-btn btn-glass-danger reg-action-btn'
                            : 'glass-btn btn-primary-glass reg-action-btn'
                        }
                        type="button"
                        data-mikas-cal-write={spec.key}
                        disabled={!connected || isBusy || serviceBusy}
                        onClick={() => {
                          void writeMikasCalibrationAction(host, familyId, spec.key);
                        }}
                      >
                        {spec.isPersistent ? 'Сохранить в ЭБУ' : 'Применить'}
                      </button>
                      <button
                        class="glass-btn btn-glass-secondary reg-action-btn"
                        type="button"
                        disabled={!connected || isBusy || serviceBusy}
                        onClick={() => {
                          void releaseMikasCalibrationAction(host, spec.key);
                        }}
                      >
                        Штатно
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* ИНТЕРАКТИВНЫЙ МАСТЕР КАЛИБРОВКИ ДРОССЕЛЯ И СЕРВИСНЫЕ ПРОЦЕДУРЫ МИКАС */}
      {procedures.length > 0 ? (
        <div class="glass-card mb-3" id="mikasServiceProceduresCard">
          <div class="panel-header">
            <div>
              <h2 class="panel-heading">Сервисные процедуры Микас</h2>
              <p class="panel-sub">
                {`${familyLabel} • пошаговые проверки безопасности и раздельные сбросы`}
              </p>
            </div>
          </div>

          {throttleProc ? (
            <div
              class="trans-service-card"
              id="mikasThrottleWizardCard"
              style={{ marginBottom: '12px' }}
            >
              <div class="trans-service-head">
                <div>
                  <strong class="trans-service-title">{throttleProc.title}</strong>
                  <p class="trans-service-desc">
                    {`${throttleProc.subtitle}. Выполнять строго при 0 км/ч, включённом зажигании и заглушенном двигателе (0 об/мин).`}
                  </p>
                </div>
              </div>

              {/* Шаг 1: проверка условий */}
              <div class="trans-service-step">
                <div class="trans-step-label">
                  Шаг 1. Проверка зажигания, нулевых оборотов (0 об/мин) и АКБ
                </div>
                <div class="trans-step-actions">
                  <button
                    type="button"
                    id="btnMikasThrottleCheck"
                    class="glass-btn btn-glass-secondary btn-sm"
                    disabled={!connected || serviceBusy || otherOpBusy}
                    onClick={() => {
                      setPedalConfirmed(false);
                      void checkMikasThrottlePreconditionsAction(host);
                    }}
                  >
                    {serviceBusy && wizard.phase === 'checking_preconditions'
                      ? 'Проверка...'
                      : 'Проверить условия'}
                  </button>
                  {wizard.phase !== 'idle' ? (
                    <button
                      type="button"
                      class="glass-btn btn-glass-secondary btn-sm"
                      disabled={serviceBusy}
                      onClick={() => {
                        setPedalConfirmed(false);
                        resetMikasThrottleWizardAction();
                      }}
                    >
                      Сбросить мастер
                    </button>
                  ) : null}
                </div>

                {wizard.preconditions && wizard.preconditions.checks.length > 0 ? (
                  <div class="trans-check-list">
                    {wizard.preconditions.checks.map((item) => (
                      <div key={item.id} class="trans-check-row">
                        <span class={checkBadgeClass(item.status)}>
                          {checkBadgeText(item.status)}
                        </span>
                        <div class="trans-check-body">
                          <div class="trans-check-main">
                            <span class="trans-check-label">{item.label}</span>
                            <strong class="trans-check-val">{item.value}</strong>
                          </div>
                          {item.detail ? (
                            <span class="trans-check-detail">{item.detail}</span>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Шаг 2: запуск routine шага 1 */}
              <div class="trans-service-step">
                <div class="trans-step-label">
                  {`Шаг 2. Обучение нулевого упора (команда ${throttleProc.commandHex})`}
                </div>
                <div class="trans-step-actions">
                  <button
                    type="button"
                    id="btnMikasThrottleStep1"
                    class="glass-btn btn-glass-danger btn-sm"
                    disabled={
                      !connected || serviceBusy || otherOpBusy || wizard.phase !== 'ready_step1'
                    }
                    onClick={() => {
                      setPedalConfirmed(false);
                      void runMikasThrottleStep1Action(host);
                    }}
                  >
                    {serviceBusy && wizard.phase === 'running_step1'
                      ? 'Выполняется шаг 1...'
                      : `Запустить шаг 1 (${throttleProc.commandHex})`}
                  </button>
                </div>
              </div>

              {/* Шаг 3: ход педали и завершение routine шага 2 */}
              <div class="trans-service-step">
                <div class="trans-step-label">
                  {`Шаг 3. Полный ход педали газа и завершение (${throttleProc.step2CommandHex || '3111'})`}
                </div>
                <label class="trans-confirm-checkbox">
                  <input
                    type="checkbox"
                    checked={pedalConfirmed}
                    disabled={serviceBusy || wizard.phase !== 'awaiting_pedal_cycle'}
                    onChange={(e) =>
                      setPedalConfirmed((e.currentTarget as HTMLInputElement).checked)
                    }
                  />
                  <span>
                    Подтверждаю: педаль газа плавно нажата до упора в пол на 1–2 сек и полностью
                    отпущена.
                  </span>
                </label>
                <div class="trans-step-actions">
                  <button
                    type="button"
                    id="btnMikasThrottleStep2"
                    class="glass-btn btn-primary-glass btn-sm"
                    disabled={
                      !connected ||
                      serviceBusy ||
                      otherOpBusy ||
                      wizard.phase !== 'awaiting_pedal_cycle' ||
                      !pedalConfirmed
                    }
                    onClick={() => {
                      void runMikasThrottleStep2Action(host);
                    }}
                  >
                    {serviceBusy && wizard.phase === 'running_step2'
                      ? 'Завершение и чтение статуса...'
                      : `Завершить калибровку (${throttleProc.step2CommandHex || '3111'})`}
                  </button>
                </div>
              </div>

              {wizard.message ? (
                <div
                  class={`trans-status-box trans-status-${
                    wizard.phase === 'completed'
                      ? 'ok'
                      : wizard.phase === 'error' || wizard.phase === 'preconditions_failed'
                        ? 'error'
                        : 'info'
                  }`}
                >
                  <div class="trans-status-msg">{wizard.message}</div>
                  {wizard.instruction ? (
                    <div class="trans-post-notice">{wizard.instruction}</div>
                  ) : null}
                  {typeof wizard.throttleBeforePct === 'number' ||
                  typeof wizard.throttleAfterPct === 'number' ? (
                    <div class="trans-before-after">
                      {typeof wizard.throttleBeforePct === 'number' ? (
                        <span>{`Дроссель до: ${wizard.throttleBeforePct.toFixed(1)}%`}</span>
                      ) : null}
                      {typeof wizard.throttleAfterPct === 'number' ? (
                        <span>{`Дроссель после: ${wizard.throttleAfterPct.toFixed(1)}%`}</span>
                      ) : null}
                    </div>
                  ) : null}
                  {wizard.nrcHex ? (
                    <div class="trans-status-nrc">{`Код ответа ЭБУ: NRC 0x${wizard.nrcHex}`}</div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Диагностические тесты: нейтрализатор / старение ДК */}
          {diagnosticTests.length > 0 ? (
            <div
              class="actuator-list"
              style={{ marginBottom: adaptationResets.length > 0 ? '12px' : 0 }}
            >
              {diagnosticTests.map((proc) => (
                <div key={proc.id} class="actuator-item-glass" data-mikas-service={proc.id}>
                  <div class="act-item-left">
                    <div class="act-icon-box act-icon-mil" title={proc.title}>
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
                        <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
                      </svg>
                    </div>
                    <div class="act-details">
                      <strong>{proc.title}</strong>
                      <span>{proc.subtitle}</span>
                    </div>
                  </div>
                  <button
                    class="glass-btn btn-glass-secondary"
                    type="button"
                    disabled={!connected || serviceBusy || otherOpBusy}
                    onClick={() => {
                      void runMikasServiceProcedureAction(host, proc);
                    }}
                  >
                    {serviceBusy ? 'Выполняется...' : 'Запуск'}
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {/* Раздельные сбросы адаптаций, СО/октан-корректора, моточасов и максимумов */}
          {adaptationResets.length > 0 ? (
            <div class="actuator-list">
              {adaptationResets.map((proc) => (
                <div key={proc.id} class="actuator-item-glass" data-mikas-service={proc.id}>
                  <div class="act-item-left">
                    <div class="act-icon-box act-icon-starter" title={proc.title}>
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
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                        <path d="M3 3v5h5" />
                      </svg>
                    </div>
                    <div class="act-details">
                      <strong>{proc.title}</strong>
                      <span>{proc.subtitle}</span>
                    </div>
                  </div>
                  <button
                    class="glass-btn btn-glass-danger"
                    type="button"
                    disabled={!connected || serviceBusy || otherOpBusy}
                    onClick={() => {
                      void runMikasServiceProcedureAction(host, proc);
                    }}
                  >
                    {serviceBusy ? 'Сброс...' : 'Сбросить'}
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {lastServiceRes ? (
            <div
              class={`trans-status-box trans-status-${lastServiceRes.ok ? 'ok' : 'error'}`}
              style={{ marginTop: '10px' }}
            >
              <div class="trans-status-msg">{lastServiceRes.message}</div>
              {lastServiceRes.nrcHex ? (
                <div class="trans-status-nrc">{`Код ответа ЭБУ: NRC 0x${lastServiceRes.nrcHex}`}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
