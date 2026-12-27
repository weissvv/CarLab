/**
 * Вкладка «Все датчики» внутри галереи виджетов с режимом `UpdateOnlyVisible`:
 *  - Показывает все поддержанные автомобилем / профилем датчики в реальном времени
 *  - Live-поиск по названию, ID и коду PID
 *  - Экспорт снимка всех датчиков в текст (.txt + буфер обмена)
 *  - По умолчанию активен `UpdateOnlyVisible` через `IntersectionObserver` (+ debounce 300 мс)
 *    с переключателем «Опрашивать все»
 */

import { effect } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FUEL_METHOD_LABELS } from '../../core/fuel-calculator';
import { activeProfile, isConnected } from '../../state/session';
import {
  fuelCalcMethod,
  hasTelemetryFrame,
  telemetryData,
  telemetryFrameSeq
} from '../../state/telemetry';
import {
  ALL_SENSORS_DEBOUNCE_MS,
  allSensorsSearchQuery,
  allSensorsUpdateOnlyVisible,
  allSensorsVisibleIds,
  buildAllSensorsRows,
  exportAllSensorsSnapshotAction,
  filterAllSensorRows,
  setAllSensorsFilteredIds,
  setAllSensorsUpdateOnlyVisible,
  setAllSensorsVisibleIds,
  VisibleSensorTracker
} from './all-sensors-store';
import {
  activeProfileGroup,
  addWidget,
  customWidgetsCatalog,
  dashboardLayout,
  getActiveProtocolRef,
  getSupportedWidgetsCatalog,
  protocolContextSeq,
  removeWidget,
  unitPrefs
} from './store';

const ALL_SENSORS_RENDER_THROTTLE_MS = 220;

const SENSOR_CATEGORY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  main: 'Основные',
  air: 'Воздух и впуск',
  fuel: 'Топливо и смесь',
  ignition: 'Зажигание и температура',
  dynamics: 'Динамика и поездка',
  obd2: 'Стандартные датчики',
  custom: 'Профиль автомобиля'
});

export function AllSensorsPanel() {
  const profile = activeProfile.value;
  const connected = isConnected.value;
  const query = allSensorsSearchQuery.value;
  const updateOnlyVisible = allSensorsUpdateOnlyVisible.value;
  const visibleIds = allSensorsVisibleIds.value;
  const prefs = unitPrefs.value;
  const activeFuelMethod = fuelCalcMethod.value;
  const hasFrame = hasTelemetryFrame.value;

  // Троттлинг обновлений телеметрии (~4.5 Гц) снижает нагрузку перерисовки длинного списка при 10–20 Гц опросе,
  // не задерживая поиск, переключение фильтров и закрепление виджетов.
  const [telemetryTick, setTelemetryTick] = useState<number>(() => telemetryFrameSeq.peek());
  useEffect(() => {
    let lastEmitAt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let firstRun = true;
    const flush = (): void => {
      timer = null;
      lastEmitAt = Date.now();
      setTelemetryTick(telemetryFrameSeq.peek());
    };
    const dispose = effect(() => {
      void telemetryFrameSeq.value;
      if (firstRun) {
        firstRun = false;
        return;
      }
      const now = Date.now();
      const elapsed = now - lastEmitAt;
      if (elapsed >= ALL_SENSORS_RENDER_THROTTLE_MS) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        flush();
      } else if (timer === null) {
        timer = setTimeout(flush, ALL_SENSORS_RENDER_THROTTLE_MS - elapsed);
      }
    });
    return () => {
      dispose();
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }, []);

  const snapshot = telemetryData.peek();
  void activeProfileGroup.value;
  const protoSeq = protocolContextSeq.value;
  const customCatalog = customWidgetsCatalog.value;
  const activeWidgetIds = new Set(dashboardLayout.value.map((w) => w.id));

  const listRef = useRef<HTMLDivElement | null>(null);
  const trackerRef = useRef<VisibleSensorTracker | null>(null);

  const protocol = getActiveProtocolRef();

  const supportedWidgetIds = useMemo(
    () => new Set(getSupportedWidgetsCatalog(profile, protocol).map((w) => w.id)),
    [profile, protocol, protoSeq, customCatalog]
  );

  const allRows = useMemo(
    () =>
      buildAllSensorsRows({
        profile,
        protocol,
        data: snapshot,
        prefs,
        hasLiveFrame: hasFrame
      }),
    [profile, protocol, protoSeq, snapshot, prefs, hasFrame, telemetryTick]
  );

  const filteredRows = useMemo(() => filterAllSensorRows(allRows, query), [allRows, query]);
  const filteredPollIds = useMemo(() => filteredRows.map((r) => r.pollId), [filteredRows]);
  const filteredIdsKey = filteredPollIds.join(',');

  // Синхронизируем отфильтрованный список ID в стор для планировщика опроса
  useEffect(() => {
    setAllSensorsFilteredIds(filteredPollIds);
  }, [filteredIdsKey]);

  // Отслеживаем видимые в viewport строки через IntersectionObserver + debounce 300 мс
  useEffect(() => {
    const container = listRef.current;
    if (!container) return;

    const tracker = new VisibleSensorTracker(
      (ids) => setAllSensorsVisibleIds(ids),
      ALL_SENSORS_DEBOUNCE_MS
    );
    tracker.setOrder(filteredPollIds);
    trackerRef.current = tracker;

    if (!updateOnlyVisible || typeof IntersectionObserver === 'undefined') {
      return () => {
        tracker.destroy();
        if (trackerRef.current === tracker) trackerRef.current = null;
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const samples = entries.map((entry) => ({
          id: (entry.target as HTMLElement).dataset.sensorId || '',
          isIntersecting: entry.isIntersecting
        }));
        tracker.handleEntries(samples);
      },
      {
        root: container,
        rootMargin: '40px 0px',
        threshold: 0.05
      }
    );

    const rowNodes = container.querySelectorAll<HTMLElement>('[data-sensor-id]');
    for (const node of Array.from(rowNodes)) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      tracker.destroy();
      if (trackerRef.current === tracker) trackerRef.current = null;
      setAllSensorsVisibleIds([]);
    };
  }, [updateOnlyVisible, filteredIdsKey]);

  const visibleCount = updateOnlyVisible
    ? visibleIds.length > 0
      ? visibleIds.length
      : Math.min(filteredRows.length, 12)
    : filteredRows.length;

  const statusSummary = updateOnlyVisible
    ? `Только видимые (${visibleCount} из ${filteredRows.length})`
    : `Опрашиваются все (${filteredRows.length})`;

  const handleExport = () => {
    void exportAllSensorsSnapshotAction(filteredRows, {
      profileName: profile.name,
      protocolName: protocol?.detectedProtocolName || undefined,
      fuelMethod: activeFuelMethod,
      updateOnlyVisible,
      searchQuery: query
    });
  };

  return (
    <>
      <div class="all-sensors-toolbar">
        <div class="all-sensors-status-bar">
          <div class="all-sensors-subtitle" id="allSensorsCountLabel">
            {statusSummary}
          </div>
          <button
            id="btnExportAllSensors"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            title="Экспортировать снимок датчиков в текст"
            onClick={handleExport}
          >
            Снимок
          </button>
        </div>
        <input
          type="text"
          id="allSensorsSearchInput"
          class="gallery-search-input"
          placeholder="Поиск по названию датчика (например: масло, нагрузка, давление)..."
          autoComplete="off"
          aria-label="Поиск датчиков"
          value={query}
          onInput={(e) => {
            allSensorsSearchQuery.value = e.currentTarget.value;
          }}
        />
        <div class="all-sensors-controls-row">
          <label class="all-sensors-poll-toggle" htmlFor="chkPollAllSensors">
            <input
              id="chkPollAllSensors"
              type="checkbox"
              checked={!updateOnlyVisible}
              onChange={(e) => {
                setAllSensorsUpdateOnlyVisible(!e.currentTarget.checked);
              }}
            />
            <span>Опрашивать все</span>
          </label>
          {activeFuelMethod !== 'none' && (
            <span class="all-sensors-fuel-chip" title="Активный метод расчёта расхода топлива">
              Расход: {FUEL_METHOD_LABELS[activeFuelMethod]}
            </span>
          )}
        </div>
      </div>

      <div ref={listRef} class="modal-body all-sensors-list" id="allSensorsList">
        {!connected && (
          <div class="all-sensors-hint">
            Нет подключения к автомобилю — показан список датчиков профиля ({allRows.length}). После
            подключения останутся только доступные в вашем автомобиле параметры.
          </div>
        )}
        {filteredRows.length === 0 ? (
          <div class="empty-state-card">Датчики по запросу «{query}» не найдены.</div>
        ) : (
          filteredRows.map((item) => {
            const isPolledNow =
              !updateOnlyVisible || visibleIds.length === 0 || visibleIds.includes(item.pollId);
            const wid = item.widgetId ?? null;
            const isOnDashboard = Boolean(wid && activeWidgetIds.has(wid));
            const canToggleDashboard = Boolean(
              wid && wid !== 'logger-card' && (isOnDashboard || supportedWidgetIds.has(wid))
            );
            return (
              <div
                key={item.id}
                class={
                  isPolledNow
                    ? 'all-sensor-row all-sensor-row-active'
                    : 'all-sensor-row all-sensor-row-idle'
                }
                data-sensor-id={item.pollId}
              >
                <div class="all-sensor-meta">
                  <div class="all-sensor-title">{item.title}</div>
                  <div class="all-sensor-sub">
                    <span class="all-sensor-pid-badge">{item.codeBadge}</span>
                    <span class="all-sensor-id-text">
                      {SENSOR_CATEGORY_LABELS[item.category] || 'Датчик'}
                    </span>
                  </div>
                </div>
                <div class="all-sensor-right">
                  <div class="all-sensor-val-wrap">
                    <span class="all-sensor-val">{item.displayValue}</span>
                    {item.displayUnit && <span class="all-sensor-unit">{item.displayUnit}</span>}
                  </div>
                  {canToggleDashboard && wid && (
                    <button
                      type="button"
                      class={
                        isOnDashboard
                          ? 'glass-btn btn-compact all-sensor-pin-btn is-pinned'
                          : 'glass-btn btn-compact all-sensor-pin-btn'
                      }
                      data-widget-id={wid}
                      aria-pressed={isOnDashboard}
                      title={
                        isOnDashboard
                          ? 'Убрать датчик с приборной панели'
                          : 'Вынести датчик на приборную панель'
                      }
                      onClick={() => {
                        if (isOnDashboard) removeWidget(wid);
                        else addWidget(wid);
                      }}
                    >
                      {isOnDashboard ? '✓ На панели' : '＋ На панель'}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );
}
