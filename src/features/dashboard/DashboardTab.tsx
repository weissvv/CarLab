/**
 * Вкладка «Панель» (DashboardTab):
 *  - Плавающая панель Jiggle Mode (Добавить / Сброс / Готово)
 *  - Адаптивная сетка виджетов `#dashboardGrid` с Pointer Events Drag & Drop
 *  - Кнопки изменения ширины (compact ↔ wide) и удаления (кроме системного `logger-card`)
 */

import { useEffect, useRef } from 'preact/hooks';
import { activeTab } from '../../state/session';
import type { DashboardLoggerHost } from './logger-store';
import { attachPointerDnd, type PointerDndController } from './pointer-dnd';
import {
  activeEmsPollPreset,
  dashboardLayout,
  emsPollPresets,
  enterEditMode,
  exitEditMode,
  getWidgetMeta,
  isEditMode,
  openWidgetGallery,
  removeWidget,
  resetDashboardLayout,
  selectEmsPollPreset,
  swapWidgets,
  toggleWidgetSize
} from './store';
import { DashboardWidgetContent } from './widgets';

export interface DashboardTabProps {
  loggerHost: DashboardLoggerHost;
}

function DashboardTabContent({ loggerHost }: DashboardTabProps) {
  const editMode = isEditMode.value;
  const layout = dashboardLayout.value;
  const pollPresets = emsPollPresets.value;
  const currentPreset = activeEmsPollPreset.value;
  const gridRef = useRef<HTMLDivElement | null>(null);
  const dndRef = useRef<PointerDndController | null>(null);

  useEffect(() => {
    const container = gridRef.current;
    if (!container) return;
    const ctrl = attachPointerDnd({
      container,
      isEditMode: () => isEditMode.value,
      isDashboardActive: () => activeTab.value === 'tab-dashboard',
      onEnterEditMode: () => enterEditMode(),
      onSwap: (fromId, toId) => swapWidgets(fromId, toId)
    });
    dndRef.current = ctrl;
    return () => {
      ctrl.destroy();
      dndRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!editMode) {
      dndRef.current?.cleanup();
    }
  }, [editMode]);

  return (
    <>
      <div
        id="dashboardEditBar"
        class="dashboard-edit-floating-bar"
        style={{ display: editMode ? 'flex' : 'none' }}
      >
        <button
          id="btnAddWidget"
          class="glass-btn btn-compact btn-primary-glass"
          type="button"
          onClick={() => openWidgetGallery()}
        >
          <span>＋ Добавить</span>
        </button>
        <button
          id="btnResetDashboard"
          class="glass-btn btn-compact btn-glass-secondary"
          type="button"
          onClick={() => resetDashboardLayout()}
        >
          <span>↺ Сброс</span>
        </button>
        <button
          id="btnDoneDashboard"
          class="glass-btn btn-compact btn-done"
          type="button"
          onClick={() => exitEditMode()}
        >
          <span>Готово</span>
        </button>
      </div>

      {pollPresets.length > 0 && (
        <div
          id="emsPollPresetsBar"
          class="ems-poll-presets-bar"
          role="tablist"
          aria-label="Группы параметров"
        >
          {pollPresets.map((preset) => {
            const selected = preset.id === currentPreset;
            return (
              <button
                key={preset.id}
                type="button"
                role="tab"
                aria-selected={selected}
                title={preset.description || preset.label}
                class={selected ? 'ems-poll-preset-pill active' : 'ems-poll-preset-pill'}
                onClick={() => selectEmsPollPreset(preset.id)}
              >
                {preset.shortLabel}
              </button>
            );
          })}
        </div>
      )}

      <div
        ref={gridRef}
        id="dashboardGrid"
        class={editMode ? 'dashboard-grid edit-mode' : 'dashboard-grid'}
      >
        {layout.map((entry) => {
          const meta = getWidgetMeta(entry.id);
          const title = meta?.title || entry.id;
          const isSystem = entry.id === 'logger-card';
          return (
            <div
              key={entry.id}
              class={`dashboard-widget ${entry.size === 'wide' ? 'widget-wide' : 'widget-compact'}`}
              data-widget-id={entry.id}
              data-title={title}
            >
              <DashboardWidgetContent widgetId={entry.id} loggerHost={loggerHost} />

              {!isSystem && (
                <button
                  class="widget-action-btn widget-btn-remove"
                  type="button"
                  aria-label="Скрыть виджет"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeWidget(entry.id);
                  }}
                >
                  ✕
                </button>
              )}

              <button
                class="widget-action-btn widget-btn-resize"
                type="button"
                aria-label="Изменить размер"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleWidgetSize(entry.id);
                }}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M14.5 3.5h6v6M20.5 3.5l-6 6" />
                  <path d="M9.5 20.5h-6v-6M3.5 20.5l6-6" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function DashboardTab({ loggerHost }: DashboardTabProps) {
  const isActive = activeTab.value === 'tab-dashboard';
  return (
    <section id="tab-dashboard" class={isActive ? 'tab-pane active' : 'tab-pane'}>
      {isActive ? <DashboardTabContent loggerHost={loggerHost} /> : null}
    </section>
  );
}
