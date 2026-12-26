/**
 * Панель безопасных сервисных процедур трансмиссий CAN 7E1/7E9:
 *  - АМТ ZF (`amt_zf_can`): пошаговый мастер адаптации точки касания сцепления
 *  - CVT / АКПП Jatco (`at_jatco_can`): сброс счётчика старения масла с чтением до и после
 */

import { useEffect, useState } from 'preact/hooks';
import type { VazBodyModule } from '../../core/protocols/vaz-body-modules';
import type { PreconditionStatus } from '../../core/protocols/vaz-transmission-service';
import {
  abortTransmissionServiceAction,
  amtCheckResult,
  checkAmtKissPointPreconditionsAction,
  type DtcHost,
  jatcoOilBefore,
  readJatcoOilAgingCounterAction,
  runAmtKissPointAdaptationAction,
  runJatcoOilAgingResetAction,
  transServiceBusy,
  transServiceSnapshot
} from './store';

export interface TransmissionServicePanelProps {
  host: DtcHost;
  module: VazBodyModule;
  connected: boolean;
  disabledByOtherOp: boolean;
}

function checkBadgeClass(status: PreconditionStatus): string {
  if (status === 'pass') return 'trans-check-badge trans-check-pass';
  if (status === 'warn') return 'trans-check-badge trans-check-warn';
  return 'trans-check-badge trans-check-fail';
}

function checkBadgeSymbol(status: PreconditionStatus): string {
  if (status === 'pass') return 'OK';
  if (status === 'warn') return '!';
  return 'НЕТ';
}

export function TransmissionServicePanel({
  host,
  module,
  connected,
  disabledByOtherOp
}: TransmissionServicePanelProps) {
  const busy = transServiceBusy.value;
  const snap = transServiceSnapshot.value;
  const checkRes = amtCheckResult.value;
  const jatcoRead = jatcoOilBefore.value;

  const [amtConfirmChecked, setAmtConfirmChecked] = useState(false);
  const [jatcoConfirmChecked, setJatcoConfirmChecked] = useState(false);

  useEffect(() => {
    setAmtConfirmChecked(false);
    setJatcoConfirmChecked(false);
  }, [module.id]);

  const procedures = module.serviceProcedures || [];
  if (procedures.length === 0) return null;

  const hasAmtKissPoint = procedures.includes('amt_kiss_point_adaptation');
  const hasJatcoOilReset = procedures.includes('jatco_oil_aging_reset');

  return (
    <div class="body-workbench-section trans-service-panel" id="transmissionServicePanel">
      <div class="body-section-title">Сервисные процедуры трансмиссии (строго на стоянке)</div>

      {hasAmtKissPoint ? (
        <div class="trans-service-card" data-service-id="amt_kiss_point_adaptation">
          <div class="trans-service-head">
            <div>
              <strong class="trans-service-title">Адаптация точки касания сцепления АМТ ZF</strong>
              <p class="trans-service-desc">
                Измеряет и сохраняет положение актуатора сцепления в точке начала передачи момента
                (~15 с). Требуется: авто неподвижно (0 км/ч), ручник затянут, КПП в N, двигатель
                работает на ХХ, педаль тормоза удерживается до окончания процедуры.
              </p>
            </div>
          </div>

          {/* Шаг 1: Проверка условий */}
          <div class="trans-service-step">
            <div class="trans-step-label">
              Шаг 1. Проверка условий безопасности и чтение точки касания
            </div>
            <div class="trans-step-actions">
              <button
                type="button"
                id="btnAmtCheckPreconditions"
                class="glass-btn btn-glass-secondary btn-sm"
                disabled={!connected || busy || disabledByOtherOp}
                onClick={() => {
                  setAmtConfirmChecked(false);
                  void checkAmtKissPointPreconditionsAction(host);
                }}
              >
                {busy && snap?.phase === 'checking_preconditions'
                  ? 'Проверка условий...'
                  : 'Проверить условия'}
              </button>
              {checkRes?.initialKissPoint ? (
                <span class="trans-metric-pill">
                  {`Текущая точка касания: ${checkRes.initialKissPoint.rawInc} inc (${checkRes.initialKissPoint.index.toFixed(2)})`}
                </span>
              ) : null}
            </div>

            {checkRes ? (
              <div class="trans-check-list">
                {checkRes.checks.map((item) => (
                  <div key={item.id} class="trans-check-row">
                    <span class={checkBadgeClass(item.status)}>
                      {checkBadgeSymbol(item.status)}
                    </span>
                    <div class="trans-check-body">
                      <div class="trans-check-main">
                        <span class="trans-check-label">{item.label}</span>
                        <strong class="trans-check-val">{item.value}</strong>
                      </div>
                      {item.detail ? <span class="trans-check-detail">{item.detail}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Шаг 2: Явное подтверждение и запуск */}
          <div class="trans-service-step">
            <div class="trans-step-label">Шаг 2. Подтверждение и запуск обучения</div>
            <label class="trans-confirm-checkbox">
              <input
                type="checkbox"
                checked={amtConfirmChecked}
                disabled={busy || !checkRes?.canProceed}
                onChange={(e) =>
                  setAmtConfirmChecked((e.currentTarget as HTMLInputElement).checked)
                }
              />
              <span>
                Подтверждаю: автомобиль стоит (0 км/ч), ручник затянут, КПП в нейтрали N, педаль
                тормоза нажата и будет удерживаться до окончания адаптации.
              </span>
            </label>
            <div class="trans-step-actions">
              <button
                type="button"
                id="btnAmtRunKissPoint"
                class="glass-btn btn-glass-danger btn-sm"
                disabled={
                  !connected ||
                  busy ||
                  disabledByOtherOp ||
                  !checkRes?.canProceed ||
                  !amtConfirmChecked
                }
                onClick={() => {
                  void runAmtKissPointAdaptationAction(host);
                }}
              >
                {busy && (snap?.phase === 'running' || snap?.phase === 'finishing')
                  ? 'Выполняется адаптация...'
                  : 'Запустить адаптацию (31 19)'}
              </button>
              {busy &&
              snap?.procedureId === 'amt_kiss_point_adaptation' &&
              snap.phase === 'running' ? (
                <button
                  type="button"
                  id="btnAmtAbortKissPoint"
                  class="glass-btn btn-glass-secondary btn-sm"
                  onClick={() => abortTransmissionServiceAction()}
                >
                  Прервать (32 19)
                </button>
              ) : null}
            </div>
          </div>

          {/* Прогресс, статус и ошибки NRC */}
          {snap && snap.procedureId === 'amt_kiss_point_adaptation' ? (
            <div
              class={`trans-status-box trans-status-${
                snap.phase === 'completed'
                  ? 'ok'
                  : snap.phase === 'error' || snap.phase === 'preconditions_failed'
                    ? 'error'
                    : snap.phase === 'aborted'
                      ? 'warn'
                      : 'info'
              }`}
            >
              {snap.phase === 'running' || snap.phase === 'finishing' ? (
                <div
                  class="trans-progress-bar"
                  role="progressbar"
                  aria-valuenow={snap.progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div class="trans-progress-fill" style={{ width: `${snap.progress}%` }} />
                </div>
              ) : null}
              <div class="trans-status-msg">{snap.message}</div>
              {snap.rawErrorHex || snap.nrcHex ? (
                <div class="trans-status-nrc">
                  {`Код ответа ЭБУ: ${snap.rawErrorHex || `NRC 0x${snap.nrcHex}`}`}
                </div>
              ) : null}
              {snap.beforeLabel || snap.afterLabel ? (
                <div class="trans-before-after">
                  {snap.beforeLabel ? <span>{`До: ${snap.beforeLabel}`}</span> : null}
                  {snap.afterLabel ? <span>{`После: ${snap.afterLabel}`}</span> : null}
                </div>
              ) : null}
              {snap.postNotice ? <div class="trans-post-notice">{snap.postNotice}</div> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {hasJatcoOilReset ? (
        <div class="trans-service-card" data-service-id="jatco_oil_aging_reset">
          <div class="trans-service-head">
            <div>
              <strong class="trans-service-title">
                Сброс счётчика старения масла CVT / АКПП Jatco
              </strong>
              <p class="trans-service-desc">
                Чтение счётчика деградации трансмиссионной жидкости (`21 03`) до и после сброса (`3B
                02 00 00 00 00`). Условия: автомобиль неподвижен (0 км/ч), зажигание ВКЛ, двигатель
                ЗАГЛУШЁН. Выполнять только после замены масла.
              </p>
            </div>
          </div>

          {/* Шаг 1: Чтение счётчика до сброса */}
          <div class="trans-service-step">
            <div class="trans-step-label">Шаг 1. Чтение текущего счётчика старения масла</div>
            <div class="trans-step-actions">
              <button
                type="button"
                id="btnJatcoReadOilCounter"
                class="glass-btn btn-glass-secondary btn-sm"
                disabled={!connected || busy || disabledByOtherOp}
                onClick={() => {
                  void readJatcoOilAgingCounterAction(host);
                }}
              >
                {busy && snap?.phase === 'reading_before'
                  ? 'Чтение счётчика...'
                  : 'Считать счётчик (21 03)'}
              </button>
              {jatcoRead?.ok && jatcoRead.counter !== null ? (
                <span class="trans-metric-pill">{`Счётчик старения: ${jatcoRead.counter}`}</span>
              ) : null}
            </div>
          </div>

          {/* Шаг 2: Подтверждение и сброс */}
          <div class="trans-service-step">
            <div class="trans-step-label">Шаг 2. Подтверждение и сброс счётчика</div>
            <label class="trans-confirm-checkbox">
              <input
                type="checkbox"
                checked={jatcoConfirmChecked}
                disabled={busy}
                onChange={(e) =>
                  setJatcoConfirmChecked((e.currentTarget as HTMLInputElement).checked)
                }
              />
              <span>
                Подтверждаю: автомобиль неподвижен (0 км/ч), зажигание включено, двигатель заглушён,
                трансмиссионная жидкость заменена.
              </span>
            </label>
            <div class="trans-step-actions">
              <button
                type="button"
                id="btnJatcoResetOilCounter"
                class="glass-btn btn-glass-danger btn-sm"
                disabled={!connected || busy || disabledByOtherOp || !jatcoConfirmChecked}
                onClick={() => {
                  void runJatcoOilAgingResetAction(host);
                }}
              >
                {busy && (snap?.phase === 'running' || snap?.phase === 'reading_after')
                  ? 'Сброс и проверка...'
                  : 'Сбросить счётчик масла (3B 02)'}
              </button>
            </div>
          </div>

          {/* Статус и результат До -> После */}
          {snap && snap.procedureId === 'jatco_oil_aging_reset' ? (
            <div
              class={`trans-status-box trans-status-${
                snap.phase === 'completed' ? 'ok' : snap.phase === 'error' ? 'error' : 'info'
              }`}
            >
              {snap.phase === 'reading_before' ||
              snap.phase === 'running' ||
              snap.phase === 'reading_after' ? (
                <div
                  class="trans-progress-bar"
                  role="progressbar"
                  aria-valuenow={snap.progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div class="trans-progress-fill" style={{ width: `${snap.progress}%` }} />
                </div>
              ) : null}
              <div class="trans-status-msg">{snap.message}</div>
              {snap.rawErrorHex || snap.nrcHex ? (
                <div class="trans-status-nrc">
                  {`Код ответа ЭБУ: ${snap.rawErrorHex || `NRC 0x${snap.nrcHex}`}`}
                </div>
              ) : null}
              {snap.beforeLabel || snap.afterLabel ? (
                <div class="trans-before-after">
                  {snap.beforeLabel ? <span>{`До сброса: ${snap.beforeLabel}`}</span> : null}
                  {snap.afterLabel ? <span>{`После сброса: ${snap.afterLabel}`}</span> : null}
                </div>
              ) : null}
              {snap.postNotice ? <div class="trans-post-notice">{snap.postNotice}</div> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
