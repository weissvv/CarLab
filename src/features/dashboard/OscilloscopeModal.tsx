/**
 * Полноэкранное модальное окно живого осциллографа (Canvas Waveform Pro).
 */

import { isModalOpen } from '../../state/modals';
import { OscilloscopeCanvas } from './OscilloscopeCanvas';
import { type OscilloscopeEngine, oscEngine } from './osc-engine';

export interface OscilloscopeModalProps {
  engine?: OscilloscopeEngine;
}

const BUFFER_OPTIONS: readonly (45 | 90 | 180)[] = [45, 90, 180];

function OscModalHudGrid({
  engine,
  displayUnit
}: {
  engine: OscilloscopeEngine;
  displayUnit: string;
}) {
  const hud = engine.hudSignal.value;
  return (
    <div class="osc-hud-grid">
      <div class="osc-hud-tile hud-curr">
        <span class="hud-label">
          Текущее,{' '}
          <span class="hud-unit" id="oscHudUnit">
            {displayUnit}
          </span>
        </span>
        <span class="hud-value" id="oscHudCurr">
          {hud.curr}
        </span>
      </div>
      <div class="osc-hud-tile">
        <span class="hud-label">Минимум</span>
        <span class="hud-value" id="oscHudMin">
          {hud.min}
        </span>
      </div>
      <div class="osc-hud-tile">
        <span class="hud-label">Максимум</span>
        <span class="hud-value" id="oscHudMax">
          {hud.max}
        </span>
      </div>
      <div class="osc-hud-tile">
        <span class="hud-label">Размах</span>
        <span class="hud-value" id="oscHudDelta">
          {hud.delta}
        </span>
      </div>
    </div>
  );
}

function OscilloscopeModalContent({ engine }: { engine: OscilloscopeEngine }) {
  const channels = engine.channelsSignal.value;
  const activeChannelId = engine.activeChannelIdSignal.value;
  const maxPoints = engine.maxPointsSignal.value;
  const isPaused = engine.isPausedSignal.value;
  const isAutoScale = engine.isAutoScaleSignal.value;
  // Подписка на смену единиц измерения
  const _unitVer = engine.unitVersionSignal.value;
  void _unitVer;

  const ch = engine.getActiveChannel();
  const displayUnit = engine.getDisplayUnit(ch);
  const channelEntries = Object.entries(channels);

  return (
    <div class="glass-modal oscilloscope-modal-sheet">
      <div class="modal-header osc-modal-header">
        <div class="osc-header-left">
          <div class="modal-title" id="oscModalTitle">
            График датчика
          </div>
          <div class="osc-active-channel-name" id="oscModalActiveTitle">
            {ch.title}
          </div>
        </div>
        <div class="osc-header-actions">
          <button
            id="btnCloseOscModal"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => engine.closeModal()}
          >
            &times;
          </button>
        </div>
      </div>

      <div class="osc-channel-bar">
        <label class="osc-channel-label" for="oscChannelSelect">
          Датчик:
        </label>
        <select
          id="oscChannelSelect"
          class="osc-select-input"
          value={activeChannelId}
          onChange={(e) => engine.setChannel(e.currentTarget.value)}
        >
          {channelEntries.map(([id, item]) => {
            const u = engine.getDisplayUnit(item);
            return (
              <option key={id} value={id}>
                {item.title}
                {u ? ` — (${u})` : ''}
              </option>
            );
          })}
        </select>
      </div>

      <OscModalHudGrid engine={engine} displayUnit={displayUnit} />

      <div class="osc-modal-canvas-wrap">
        <OscilloscopeCanvas
          variant="modal"
          id="canvasOscModal"
          className="osc-modal-canvas"
          engine={engine}
        />
      </div>

      <div class="osc-controls-bar">
        <div class="osc-ctrl-group">
          <button
            id="btnOscPause"
            class={
              isPaused
                ? 'glass-btn osc-btn osc-btn-pause is-paused'
                : 'glass-btn osc-btn osc-btn-pause'
            }
            type="button"
            onClick={() => engine.togglePause()}
          >
            <span id="btnOscPauseIcon">
              {isPaused ? (
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <polygon points="6,4 20,12 6,20" />
                </svg>
              ) : (
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <rect x="6" y="4" width="4" height="16" rx="1" />
                  <rect x="14" y="4" width="4" height="16" rx="1" />
                </svg>
              )}
            </span>
            <span id="btnOscPauseText">{isPaused ? 'Старт' : 'Пауза'}</span>
          </button>
          <button
            id="btnOscClear"
            class="glass-btn osc-btn"
            type="button"
            title="Очистить график"
            onClick={() => engine.clearHistory()}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            <span>Сброс</span>
          </button>
        </div>

        <div class="osc-ctrl-group">
          <div class="osc-segmented-pill" id="oscBufferPill">
            {BUFFER_OPTIONS.map((pts) => (
              <button
                key={pts}
                class={maxPoints === pts ? 'seg-btn active' : 'seg-btn'}
                type="button"
                data-pts={pts}
                title={`Показать последние ${pts} измерений`}
                onClick={() => engine.setMaxPoints(pts)}
              >
                {pts}
              </button>
            ))}
          </div>
          <button
            id="btnOscAutoScale"
            class={
              isAutoScale
                ? 'glass-btn osc-btn osc-btn-scale active'
                : 'glass-btn osc-btn osc-btn-scale'
            }
            type="button"
            title="Переключить масштаб графика"
            onClick={() => engine.toggleAutoScale()}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m7 15 5 5 5-5" />
              <path d="m7 9 5-5 5 5" />
            </svg>
            <span>{isAutoScale ? 'Авто' : 'Фикс. шкала'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function OscilloscopeModal({ engine = oscEngine }: OscilloscopeModalProps) {
  const isOpen = isModalOpen('oscilloscope');
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="modalOscilloscope"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="oscModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) engine.closeModal();
      }}
    >
      {isOpen ? <OscilloscopeModalContent engine={engine} /> : null}
    </div>
  );
}
