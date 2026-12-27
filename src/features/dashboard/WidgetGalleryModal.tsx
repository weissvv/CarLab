/**
 * Модальное окно галереи виджетов приборной панели (iOS style)
 * с встроенной вкладкой «Все датчики» (живой список PID, UpdateOnlyVisible и снимок).
 */

import { useEffect } from 'preact/hooks';
import { isModalOpen } from '../../state/modals';
import { AllSensorsPanel } from './AllSensorsModal';
import {
  allSensorsVisibleIds,
  setAllSensorsVisibleIds,
  setWidgetGalleryTab,
  widgetGalleryTab
} from './all-sensors-store';
import {
  activeProfileGroup,
  addWidget,
  closeWidgetGallery,
  customWidgetsCatalog,
  dashboardLayout,
  gallerySearchQuery,
  getSupportedWidgetsCatalog,
  protocolContextSeq,
  removeWidget
} from './store';

function WidgetGalleryList() {
  const query = gallerySearchQuery.value;
  const activeIds = new Set(dashboardLayout.value.map((w) => w.id));
  // Реактивные подписки на смену профиля, протокола и custom PID
  void activeProfileGroup.value;
  void protocolContextSeq.value;
  void customWidgetsCatalog.value;

  const allItems = getSupportedWidgetsCatalog();
  const normalizedQ = query.toLowerCase().trim();
  const visibleItems = normalizedQ
    ? allItems.filter(
        (item) =>
          item.title.toLowerCase().includes(normalizedQ) ||
          item.desc.toLowerCase().includes(normalizedQ) ||
          Boolean(item.customId?.toLowerCase().includes(normalizedQ)) ||
          Boolean(item.obdPid?.toLowerCase().includes(normalizedQ))
      )
    : allItems;

  return (
    <>
      <div class="gallery-search-bar">
        <input
          type="text"
          id="gallerySearchInput"
          class="gallery-search-input"
          placeholder="Поиск виджета или датчика..."
          autoComplete="off"
          aria-label="Поиск виджета или датчика"
          value={query}
          onInput={(e) => {
            gallerySearchQuery.value = e.currentTarget.value;
          }}
        />
      </div>
      <div class="modal-body gallery-modal-body" id="galleryList">
        {visibleItems.map((item) => {
          const isAdded = activeIds.has(item.id);
          const isSystem = item.id === 'logger-card';
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: карточка галереи содержит вложенную кнопку действия
            // biome-ignore lint/a11y/useKeyWithClickEvents: действие доступно через встроенную кнопку строки
            <div
              key={item.id}
              class={isAdded ? 'gallery-item item-added' : 'gallery-item'}
              data-id={item.id}
              data-title={item.title.toLowerCase()}
              style={{ cursor: isSystem ? 'default' : 'pointer' }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (isSystem) return;
                if (isAdded) removeWidget(item.id);
                else addWidget(item.id);
              }}
            >
              <div class="gallery-info">
                <div class="gallery-title">{item.title}</div>
                <div class="gallery-sub">
                  {item.desc || `Показание датчика${item.unit ? ` (${item.unit})` : ''}`}
                </div>
              </div>
              <div class="gallery-action">
                {isSystem ? (
                  <span class="badge-system">Системный</span>
                ) : (
                  <button
                    type="button"
                    class={
                      isAdded
                        ? 'glass-btn btn-compact btn-gallery-remove'
                        : 'glass-btn btn-compact btn-gallery-add'
                    }
                  >
                    {isAdded ? '✕ Удалить' : '＋ Добавить'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function WidgetGalleryModalContent({ activeTab }: { activeTab: 'widgets' | 'sensors' }) {
  return (
    <div class="glass-modal gallery-modal-sheet">
      <div class="modal-header">
        <div class="modal-title" id="galleryModalTitle">
          Виджеты и датчики
        </div>
        <button
          id="btnCloseGallery"
          class="modal-close-btn"
          type="button"
          aria-label="Закрыть"
          onClick={() => closeWidgetGallery()}
        >
          &times;
        </button>
      </div>
      <div class="gallery-mode-tabs-wrap">
        <div class="gallery-mode-tabs" role="tablist" aria-label="Режим каталога">
          <button
            id="btnGalleryTabWidgets"
            type="button"
            role="tab"
            aria-selected={activeTab === 'widgets'}
            class={activeTab === 'widgets' ? 'gallery-mode-tab active' : 'gallery-mode-tab'}
            onClick={() => setWidgetGalleryTab('widgets')}
          >
            Виджеты
          </button>
          <button
            id="btnGalleryTabSensors"
            type="button"
            role="tab"
            aria-selected={activeTab === 'sensors'}
            class={activeTab === 'sensors' ? 'gallery-mode-tab active' : 'gallery-mode-tab'}
            onClick={() => setWidgetGalleryTab('sensors')}
          >
            Все датчики
          </button>
        </div>
      </div>
      {activeTab === 'sensors' ? <AllSensorsPanel /> : <WidgetGalleryList />}
    </div>
  );
}

export function WidgetGalleryModal() {
  const isOpen = isModalOpen('widgetGallery');
  const activeTab = widgetGalleryTab.value;
  useEffect(() => {
    if (!isOpen && allSensorsVisibleIds.peek().length > 0) {
      setAllSensorsVisibleIds([]);
    }
  }, [isOpen]);
  useEffect(() => {
    return () => {
      if (allSensorsVisibleIds.peek().length > 0) {
        setAllSensorsVisibleIds([]);
      }
    };
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="modalWidgetGallery"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="galleryModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeWidgetGallery();
      }}
    >
      {isOpen ? <WidgetGalleryModalContent activeTab={activeTab} /> : null}
    </div>
  );
}
