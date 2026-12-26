/**
 * Модальное окно «Все датчики» с режимом `UpdateOnlyVisible`:
 *  - Показывает все поддержанные автомобилем / профилем датчики в реальном времени
 *  - Live-поиск по названию, ID и коду PID
 *  - Экспорт снимка всех датчиков в текст (.txt + буфер обмена)
 *  - По умолчанию активен `UpdateOnlyVisible` через `IntersectionObserver` (+ debounce 300 мс)
 *    с переключателем «Опрашивать все»
 */

import { useEffect, useMemo, useRef } from 'preact/hooks';
import { FUEL_METHOD_LABELS } from '../../core/fuel-calculator';
import { isModalOpen } from '../../state/modals';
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
  closeAllSensorsModal,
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

export function AllSensorsModal() {
  const isOpen = isModalOpen('allSensors');
  const profile = activeProfile.value;
  const connected = isConnected.value;
  const query = allSensorsSearchQuery.value;
  const updateOnlyVisible = allSensorsUpdateOnlyVisible.value;
  const visibleIds = allSensorsVisibleIds.value;
  const prefs = unitPrefs.value;
  const activeFuelMethod = fuelCalcMethod.value;
  const hasFrame = hasTelemetryFrame.value;
  const snapshot = telemetryData.value;

  // Реактивные подписки на новые кадры, смену группы/протокола и custom PID
  void telemetryFrameSeq.value;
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
    [profile, protocol, protoSeq, snapshot, prefs, hasFrame]
  );

  const filteredRows = useMemo(() => filterAllSensorRows(allRows, query), [allRows, query]);
  const filteredPollIds = useMemo(() => filteredRows.map((r) => r.pollId), [filteredRows]);
  const filteredIdsKey = filteredPollIds.join(',');

  // Синхронизируем отфильтрованный список ID в стор для планировщика опроса
  useEffect(() => {
    if (!isOpen) return;
    setAllSensorsFilteredIds(filteredPollIds);
  }, [isOpen, filteredIdsKey]);

  // Отслеживаем видимые в viewport строки через IntersectionObserver + debounce 300 мс
  useEffect(() => {
    if (!isOpen) {
      trackerRef.current?.destroy();
      trackerRef.current = null;
      return;
    }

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
    };
  }, [isOpen, updateOnlyVisible, filteredIdsKey]);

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
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="modalAllSensors"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="allSensorsModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeAllSensorsModal();
      }}
    >
      <div class="glass-modal all-sensors-modal-sheet">
        <div class="modal-header">
          <div class="all-sensors-title-wrap">
            <div class="modal-title" id="allSensorsModalTitle">
              Все датчики
            </div>
            <div class="all-sensors-subtitle" id="allSensorsCountLabel">
              {statusSummary}
            </div>
          </div>
          <div class="all-sensors-header-actions">
            <button
              id="btnExportAllSensors"
              class="glass-btn btn-glass-secondary btn-compact"
              type="button"
              title="Экспортировать снимок датчиков в текст"
              onClick={handleExport}
            >
              Снимок
            </button>
            <button
              id="btnCloseAllSensors"
              class="modal-close-btn"
              type="button"
              aria-label="Закрыть"
              onClick={() => closeAllSensorsModal()}
            >
              &times;
            </button>
          </div>
        </div>

        <div class="all-sensors-toolbar">
          <input
            type="text"
            id="allSensorsSearchInput"
            class="gallery-search-input"
            placeholder="Поиск по названию или PID (например 5C, EGR, DPF)..."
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
              Нет активного подключения — показан доступный каталог профиля ({allRows.length}{' '}
              датчиков). После подключения останутся только поддержанные ЭБУ параметры.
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
                      <span class="all-sensor-id-text">{item.id}</span>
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
      </div>
    </div>
  );
}
