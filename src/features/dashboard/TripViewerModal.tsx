/**
 * Встроенный оффлайн-просмотрщик графиков сохранённых поездок CarLab:
 *  - До 4 каналов одновременно с автонормализацией по видимому диапазону
 *  - Зум (1x..16x) и плавное панорамирование
 *  - Интерактивный курсор (тап/свайп) с точными значениями каналов и флагами ЭБУ
 *  - Статистика Мин / Средн / Макс по видимому окну
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import { isModalOpen } from '../../state/modals';
import type { DashboardLoggerHost } from './logger-store';
import {
  computeChannelRangeStats,
  downsampleMinMax,
  formatTripMetricValue,
  formatTripTime,
  TRIP_VIEWER_COLORS,
  TRIP_VIEWER_PRESETS,
  type TripChannelSeries
} from './trip-viewer-data';
import {
  applyTripViewerPreset,
  closeTripViewerAction,
  exportViewingTripCsvAction,
  setTripViewerCursor,
  setTripViewerOffset,
  setTripViewerZoom,
  TRIP_VIEWER_ZOOM_LEVELS,
  toggleTripViewerChannel,
  tripViewerCursorIdx,
  tripViewerData,
  tripViewerError,
  tripViewerLoading,
  tripViewerOffsetRatio,
  tripViewerSelectedCols,
  tripViewerZoom
} from './trip-viewer-store';

export interface TripViewerModalProps {
  host: DashboardLoggerHost;
}

function getVisibleWindow(
  pointCount: number,
  zoom: number,
  offsetRatio: number
): { startIdx: number; endIdx: number } {
  if (pointCount <= 1 || zoom <= 1) {
    return { startIdx: 0, endIdx: Math.max(0, pointCount - 1) };
  }
  const visibleLen = Math.max(10, Math.round(pointCount / zoom));
  const maxStart = Math.max(0, pointCount - visibleLen);
  const startIdx = Math.max(0, Math.min(maxStart, Math.round(maxStart * offsetRatio)));
  const endIdx = Math.min(pointCount - 1, startIdx + visibleLen - 1);
  return { startIdx, endIdx };
}

function TripViewerModalContent({ host }: TripViewerModalProps) {
  const parsed = tripViewerData.value;
  const loading = tripViewerLoading.value;
  const errorText = tripViewerError.value;
  const selectedCols = tripViewerSelectedCols.value;
  const zoom = tripViewerZoom.value;
  const offsetRatio = tripViewerOffsetRatio.value;
  const cursorIdx = tripViewerCursorIdx.value;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef<boolean>(false);

  const selectedChannels: TripChannelSeries[] = parsed
    ? selectedCols
        .map((col, idx) => {
          const ch = parsed.channels.find((c) => c.colIndex === col);
          return ch ? { ...ch, color: TRIP_VIEWER_COLORS[idx % TRIP_VIEWER_COLORS.length] } : null;
        })
        .filter((c): c is TripChannelSeries => c !== null)
    : [];

  const { startIdx, endIdx } = getVisibleWindow(parsed?.pointCount || 0, zoom, offsetRatio);

  const rangeStats = selectedChannels.map((ch) => ({
    channel: ch,
    stats: computeChannelRangeStats(ch.values, startIdx, endIdx)
  }));

  const [viewportTick, setViewportTick] = useState(0);

  // Перерисовка графика при повороте смартфона или изменении размеров контейнера
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = canvas?.parentElement;
    if (!container) return;
    const bump = (): void => {
      setViewportTick((n) => n + 1);
    };
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(bump);
      ro.observe(container);
      return () => ro.disconnect();
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', bump);
      return () => window.removeEventListener('resize', bump);
    }
    return undefined;
  }, [parsed]);

  // Перерисовка графика при смене данных, каналов, масштаба, окна, размера экрана или курсора
  useEffect(() => {
    if (!parsed || parsed.pointCount === 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(280, Math.round(rect.width || 320));
    const cssH = Math.max(190, Math.round(rect.height || 230));
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const hasFlags = parsed.flags.length > 0;
    const padL = 44;
    const padR = 12;
    const padT = 12;
    const padB = hasFlags ? 34 : 24;
    const plotW = Math.max(40, cssW - padL - padR);
    const plotH = Math.max(60, cssH - padT - padB);

    // Сетка
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }
    for (let i = 0; i <= 4; i++) {
      const x = padL + (plotW * i) / 4;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }

    // Шкала Y для первого выбранного канала
    if (rangeStats.length > 0) {
      const primary = rangeStats[0];
      const pMin = primary.stats.min;
      const pMax = primary.stats.max;
      const pSpan = pMax - pMin > 1e-6 ? pMax - pMin : 1;
      ctx.fillStyle = primary.channel.color;
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const val = pMax - (pSpan * i) / 4;
        const y = padT + (plotH * i) / 4;
        ctx.fillText(formatTripMetricValue(val), padL - 6, y);
      }
    }

    // Шкала времени (X)
    ctx.fillStyle = 'rgba(235, 235, 245, 0.55)';
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tStart = parsed.timestamps[startIdx] || 0;
    const tEnd = parsed.timestamps[endIdx] || tStart;
    for (let i = 0; i <= 4; i++) {
      const x = padL + (plotW * i) / 4;
      const tVal = tStart + ((tEnd - tStart) * i) / 4;
      ctx.fillText(formatTripTime(tVal), x, padT + plotH + 4);
    }

    // Полоса активных флагов ЭБУ внизу графика
    if (hasFlags) {
      const stripY = cssH - 12;
      const span = Math.max(1, endIdx - startIdx);
      const maxFlagsToDraw = Math.min(parsed.flags.length, 4);
      const step = Math.max(
        1,
        Math.floor((endIdx - startIdx + 1) / Math.max(1, Math.floor(plotW)))
      );
      for (let f = 0; f < maxFlagsToDraw; f++) {
        const flag = parsed.flags[f];
        ctx.fillStyle = flag.color;
        const fy = stripY + f * 2.5;
        for (let i = startIdx; i <= endIdx; i += step) {
          let active = false;
          const lim = Math.min(endIdx, i + step - 1);
          for (let j = i; j <= lim; j++) {
            if (flag.values[j]) {
              active = true;
              break;
            }
          }
          if (active) {
            const x = padL + ((i - startIdx) / span) * plotW;
            ctx.fillRect(x, fy, Math.max(1.5, (step / span) * plotW), 2);
          }
        }
      }
    }

    // Кривые выбранных каналов (с min-max сохранением пиков)
    const maxBuckets = Math.max(60, Math.floor(plotW));
    for (const { channel, stats } of rangeStats) {
      const cMin = stats.min;
      const cMax = stats.max;
      const cSpan = cMax - cMin > 1e-6 ? cMax - cMin : 1;
      const padMin = cMax - cMin > 1e-6 ? cMin - cSpan * 0.04 : cMin - 0.5;
      const padSpan = cMax - cMin > 1e-6 ? cSpan * 1.08 : 1;
      const mapY = (v: number): number =>
        padT + plotH - Math.max(0, Math.min(1, (v - padMin) / padSpan)) * plotH;

      const buckets = downsampleMinMax(channel.values, startIdx, endIdx, maxBuckets);
      if (buckets.length === 0) continue;

      ctx.strokeStyle = channel.color;
      ctx.lineWidth = 1.75;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      for (const b of buckets) {
        const x = padL + b.xRatio * plotW;
        const yMin = mapY(b.minVal);
        const yMax = mapY(b.maxVal);
        const yLast = mapY(b.lastVal);
        if (!started) {
          ctx.moveTo(x, yLast);
          started = true;
        } else if (Math.abs(yMin - yMax) > 1.5) {
          ctx.lineTo(x, yMax);
          ctx.lineTo(x, yMin);
          ctx.lineTo(x, yLast);
        } else {
          ctx.lineTo(x, yLast);
        }
      }
      ctx.stroke();
    }

    // Вертикальный курсор-инспектор
    if (cursorIdx !== null && cursorIdx >= startIdx && cursorIdx <= endIdx) {
      const span = Math.max(1, endIdx - startIdx);
      const cx = padL + ((cursorIdx - startIdx) / span) * plotW;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padT);
      ctx.lineTo(cx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const { channel, stats } of rangeStats) {
        const val = channel.values[cursorIdx];
        if (!Number.isFinite(val)) continue;
        const cMin = stats.min;
        const cMax = stats.max;
        const cSpan = cMax - cMin > 1e-6 ? cMax - cMin : 1;
        const padMin = cMax - cMin > 1e-6 ? cMin - cSpan * 0.04 : cMin - 0.5;
        const padSpan = cMax - cMin > 1e-6 ? cSpan * 1.08 : 1;
        const cy = padT + plotH - Math.max(0, Math.min(1, (val - padMin) / padSpan)) * plotH;
        ctx.fillStyle = channel.color;
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }, [parsed, selectedCols, zoom, offsetRatio, cursorIdx, startIdx, endIdx, viewportTick]);

  const updateCursorFromClientX = (clientX: number): void => {
    const canvas = canvasRef.current;
    if (!canvas || !parsed || parsed.pointCount === 0) return;
    const rect = canvas.getBoundingClientRect();
    const padL = 44;
    const padR = 12;
    const plotW = Math.max(40, rect.width - padL - padR);
    const rel = Math.max(0, Math.min(1, (clientX - rect.left - padL) / plotW));
    const idx = Math.round(startIdx + rel * Math.max(0, endIdx - startIdx));
    setTripViewerCursor(Math.max(startIdx, Math.min(endIdx, idx)));
  };

  const activeFlagsAtCursor =
    parsed && cursorIdx !== null
      ? parsed.flags.filter((f) => f.values[cursorIdx] === 1).map((f) => f.shortTitle)
      : [];

  const availableChannels = parsed
    ? parsed.channels.filter(
        (c) => c.hasVariation || c.nonZeroCount > 0 || selectedCols.includes(c.colIndex)
      )
    : [];

  return (
    <div class="glass-modal gallery-modal-sheet trip-viewer-sheet">
      <div class="modal-header">
        <div>
          <div class="modal-title" id="tripViewerModalTitle">
            График поездки
          </div>
          {parsed ? (
            <div class="trip-viewer-sub">
              {parsed.dateStr} • {parsed.pointCount} точек • {formatTripTime(parsed.durationSec)} •
              Пик {parsed.maxRpm} об/мин
            </div>
          ) : null}
        </div>
        <button
          id="btnCloseTripViewer"
          class="modal-close-btn"
          type="button"
          aria-label="Закрыть"
          onClick={() => closeTripViewerAction()}
        >
          &times;
        </button>
      </div>

      <div class="modal-body trip-viewer-body">
        {loading ? (
          <div class="empty-state-card">Загрузка поездки из памяти…</div>
        ) : errorText ? (
          <div class="empty-state-card" style={{ color: 'var(--apple-rose)' }}>
            {errorText}
          </div>
        ) : parsed ? (
          <>
            <div class="trip-viewer-presets">
              {TRIP_VIEWER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  class="glass-btn btn-glass-secondary btn-compact trip-viewer-preset-btn"
                  onClick={() => applyTripViewerPreset(preset.id)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div class="trip-viewer-canvas-wrap">
              <canvas
                ref={canvasRef}
                id="tripViewerCanvas"
                class="trip-viewer-canvas"
                onPointerDown={(e) => {
                  draggingRef.current = true;
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  updateCursorFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                  if (draggingRef.current) {
                    updateCursorFromClientX(e.clientX);
                  }
                }}
                onPointerUp={() => {
                  draggingRef.current = false;
                }}
                onPointerCancel={() => {
                  draggingRef.current = false;
                }}
              />
            </div>

            <div class="trip-viewer-readout">
              {cursorIdx !== null ? (
                <>
                  <div class="trip-viewer-readout-time">
                    Время: {formatTripTime(parsed.timestamps[cursorIdx] || 0)}
                    {activeFlagsAtCursor.length > 0 ? (
                      <span class="trip-viewer-flag-pills">
                        {' • '}
                        {activeFlagsAtCursor.join(', ')}
                      </span>
                    ) : null}
                  </div>
                  <div class="trip-viewer-readout-values">
                    {selectedChannels.map((ch) => (
                      <span key={ch.colIndex} class="trip-viewer-readout-chip">
                        <span class="trip-viewer-dot" style={{ backgroundColor: ch.color }} />
                        {ch.shortTitle}:{' '}
                        <strong>{formatTripMetricValue(ch.values[cursorIdx])}</strong>
                        {ch.unit ? ` ${ch.unit}` : ''}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div class="trip-viewer-readout-hint">
                  Коснитесь графика или проведите по нему, чтобы посмотреть значения в любой точке
                </div>
              )}
            </div>

            <div class="trip-viewer-zoom-bar">
              <div class="trip-viewer-zoom-btns">
                {TRIP_VIEWER_ZOOM_LEVELS.map((z) => (
                  <button
                    key={z}
                    type="button"
                    class={
                      zoom === z
                        ? 'glass-btn btn-primary-glass btn-compact'
                        : 'glass-btn btn-glass-secondary btn-compact'
                    }
                    onClick={() => setTripViewerZoom(z)}
                  >
                    {z === 1 ? 'Весь' : `${z}×`}
                  </button>
                ))}
              </div>
              {zoom > 1 ? (
                <input
                  type="range"
                  class="trip-viewer-pan-slider"
                  min={0}
                  max={1000}
                  value={Math.round(offsetRatio * 1000)}
                  aria-label="Позиция окна графика"
                  onInput={(e) => {
                    const v = Number((e.currentTarget as HTMLInputElement).value);
                    setTripViewerOffset(v / 1000);
                  }}
                />
              ) : null}
            </div>

            <div class="trip-viewer-stats-grid">
              {rangeStats.map(({ channel, stats }) => (
                <div key={channel.colIndex} class="trip-viewer-stat-row">
                  <span class="trip-viewer-stat-name">
                    <span class="trip-viewer-dot" style={{ backgroundColor: channel.color }} />
                    {channel.shortTitle}
                    {channel.unit ? ` (${channel.unit})` : ''}
                  </span>
                  <span class="trip-viewer-stat-vals">
                    мин {formatTripMetricValue(stats.min)} • ср {formatTripMetricValue(stats.avg)} •
                    макс {formatTripMetricValue(stats.max)}
                  </span>
                </div>
              ))}
            </div>

            <div class="trip-viewer-channels-label">Каналы на графике (до 4 одновременно):</div>
            <div class="trip-viewer-channels-list">
              {availableChannels.map((ch) => {
                const selIdx = selectedCols.indexOf(ch.colIndex);
                const active = selIdx >= 0;
                const dotColor = active
                  ? TRIP_VIEWER_COLORS[selIdx % TRIP_VIEWER_COLORS.length]
                  : 'rgba(255,255,255,0.28)';
                return (
                  <button
                    key={ch.colIndex}
                    type="button"
                    class={active ? 'trip-viewer-ch-chip active' : 'trip-viewer-ch-chip'}
                    title={ch.title}
                    onClick={() => toggleTripViewerChannel(ch.colIndex)}
                  >
                    <span class="trip-viewer-dot" style={{ backgroundColor: dotColor }} />
                    {ch.shortTitle}
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
      </div>

      <div class="modal-footer flags-modal-footer">
        <button
          type="button"
          class="glass-btn btn-glass-secondary btn-compact"
          onClick={() => closeTripViewerAction()}
        >
          Закрыть
        </button>
        {parsed ? (
          <button
            type="button"
            class="glass-btn btn-primary-glass btn-compact"
            onClick={() => {
              void exportViewingTripCsvAction(host);
            }}
          >
            Сохранить таблицу
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function TripViewerModal({ host }: TripViewerModalProps) {
  const isOpen = isModalOpen('tripViewer');

  // При закрытии модалки через Escape/closeTopModal гарантированно освобождаем буфер поездки (~24 МБ),
  // включая случай закрытия до завершения асинхронного чтения IndexedDB
  useEffect(() => {
    if (!isOpen && (tripViewerData.peek() || tripViewerLoading.peek())) {
      closeTripViewerAction();
    }
  }, [isOpen]);
  useEffect(() => {
    return () => {
      if (tripViewerData.peek() || tripViewerLoading.peek()) {
        closeTripViewerAction();
      }
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="tripViewerModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="tripViewerModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeTripViewerAction();
      }}
    >
      {isOpen ? <TripViewerModalContent host={host} /> : null}
    </div>
  );
}
