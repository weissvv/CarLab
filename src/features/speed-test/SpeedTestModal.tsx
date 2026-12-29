/**
 * Модальное окно замера динамики и торможения (0–60, 0–100, 60–100, 80–120, 402 м, 100–0).
 */

import { useEffect } from 'preact/hooks';
import { isModalOpen } from '../../state/modals';
import {
  clearSpeedTestHistory,
  closeSpeedTestModal,
  resetSpeedTestRun,
  setSpeedTestMode,
  speedTestEngine,
  speedTestSnapshot,
  toggleSpeedTestStart
} from './store';

function fmtSec(val: number | null | undefined): string {
  return val !== null && val !== undefined ? `${Number(val).toFixed(2)} с` : '—';
}

function SpeedTestModalContent() {
  useEffect(() => {
    speedTestSnapshot.value = speedTestEngine.getSnapshot();
  }, []);
  const snap = speedTestSnapshot.value;
  const r = snap.results;
  const isActive = snap.state === 'armed' || snap.state === 'running' || snap.state === 'braking';
  const history = Array.isArray(snap.history) ? snap.history.slice(0, 8) : [];

  return (
    <div class="glass-modal gallery-modal-sheet">
      <div class="modal-header">
        <div class="modal-title" id="speedTestModalTitle">
          Замер динамики и торможения
        </div>
        <button
          id="btnCloseSpeedTest"
          class="modal-close-btn"
          type="button"
          aria-label="Закрыть"
          onClick={() => closeSpeedTestModal()}
        >
          &times;
        </button>
      </div>

      <div class="modal-body gallery-modal-body">
        <div class="speedtest-mode-row">
          <button
            id="speedTestModeAccel"
            class={
              snap.mode === 'accel'
                ? 'glass-btn btn-primary-glass btn-compact speedtest-mode-btn active'
                : 'glass-btn btn-glass-secondary btn-compact speedtest-mode-btn'
            }
            type="button"
            title="Разгон 0–100 км/ч и 402 м"
            onClick={() => setSpeedTestMode('accel')}
          >
            {'Разгон (0\u2011100)'}
          </button>
          <button
            id="speedTestModeBrake"
            class={
              snap.mode === 'brake'
                ? 'glass-btn btn-primary-glass btn-compact speedtest-mode-btn active'
                : 'glass-btn btn-glass-secondary btn-compact speedtest-mode-btn'
            }
            type="button"
            title="Торможение 100–0 км/ч"
            onClick={() => setSpeedTestMode('brake')}
          >
            {'Торможение (100\u20110)'}
          </button>
        </div>

        <div class="speedtest-hero">
          <div class="speedtest-speed-val">
            <span id="speedTestLiveSpeed">{Math.round(snap.currentSpeed || 0)}</span>{' '}
            <span class="speedtest-speed-unit">км/ч</span>
          </div>
          <div class="speedtest-status" id="speedTestStatus">
            {snap.statusText || 'Нажмите «Старт» — замер начнётся сам при трогании с места'}
          </div>
        </div>

        <div class="speedtest-grid">
          <div class="speedtest-tile">
            <span class="speedtest-lbl">0–60 км/ч</span>
            <span class="speedtest-num" id="st0_60">
              {fmtSec(r.s0_60)}
            </span>
          </div>
          <div class="speedtest-tile">
            <span class="speedtest-lbl">0–100 км/ч</span>
            <span class="speedtest-num" id="st0_100">
              {fmtSec(r.s0_100)}
            </span>
          </div>
          <div class="speedtest-tile">
            <span class="speedtest-lbl">60–100 км/ч</span>
            <span class="speedtest-num" id="st60_100">
              {fmtSec(r.s60_100)}
            </span>
          </div>
          <div class="speedtest-tile">
            <span class="speedtest-lbl">80–120 км/ч</span>
            <span class="speedtest-num" id="st80_120">
              {fmtSec(r.s80_120)}
            </span>
          </div>
          <div class="speedtest-tile">
            <span class="speedtest-lbl">402 м (1/4 мили)</span>
            <span class="speedtest-num" id="st402">
              {r.d402Time !== null ? `${r.d402Time.toFixed(2)} с (${r.d402TrapKmh} км/ч)` : '—'}
            </span>
          </div>
          <div class="speedtest-tile">
            <span class="speedtest-lbl">{'Торможение 100\u20110'}</span>
            <span class="speedtest-num" id="stBrake100_0">
              {r.brake100_0Time !== null
                ? `${r.brake100_0Time.toFixed(2)} с (${r.brake100_0DistM} м)`
                : '—'}
            </span>
          </div>
        </div>

        <div class="speedtest-actions">
          <button
            id="btnSpeedTestStart"
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            onClick={() => toggleSpeedTestStart()}
          >
            {isActive ? 'Стоп' : 'Старт'}
          </button>
          <button
            id="btnSpeedTestReset"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            onClick={() => resetSpeedTestRun()}
          >
            Сброс
          </button>
          <button
            id="btnClearSpeedTestHistory"
            class="glass-btn btn-glass-danger btn-compact"
            type="button"
            onClick={() => clearSpeedTestHistory()}
          >
            Очистить историю
          </button>
        </div>

        <div class="passport-section-title">История замеров</div>
        <div id="speedTestHistoryList" class="speedtest-history-list">
          {history.length === 0 ? (
            <div class="empty-state-card">Замеров пока нет</div>
          ) : (
            history.map((h) => {
              const parts: string[] = [];
              if (h.s0_60 !== null) parts.push(`0–60: ${h.s0_60.toFixed(2)}с`);
              if (h.s0_100 !== null) parts.push(`0–100: ${h.s0_100.toFixed(2)}с`);
              if (h.s60_100 !== null) parts.push(`60–100: ${h.s60_100.toFixed(2)}с`);
              if (h.s80_120 !== null) parts.push(`80–120: ${h.s80_120.toFixed(2)}с`);
              if (h.d402Time !== null) parts.push(`402м: ${h.d402Time.toFixed(2)}с`);
              if (h.brake100_0Time !== null) {
                parts.push(`100–0: ${h.brake100_0Time.toFixed(2)}с / ${h.brake100_0DistM}м`);
              }
              return (
                <div class="speedtest-history-row" key={h.id}>
                  <span class="passport-key">
                    {h.mode === 'brake' ? 'Торможение 100–0' : 'Разгон'}
                  </span>
                  <span class="passport-val">{parts.join(' • ') || `Макс ${h.maxSpeed} км/ч`}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export function SpeedTestModal() {
  const isOpen = isModalOpen('speedTest');
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="speedTestModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="speedTestModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSpeedTestModal();
      }}
    >
      {isOpen ? <SpeedTestModalContent /> : null}
    </div>
  );
}
