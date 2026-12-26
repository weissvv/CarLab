/**
 * Модальное окно галереи виджетов приборной панели (iOS style).
 */

import { isModalOpen } from '../../state/modals';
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

export function WidgetGalleryModal() {
  const isOpen = isModalOpen('widgetGallery');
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
      <div class="glass-modal gallery-modal-sheet">
        <div class="modal-header">
          <div class="modal-title" id="galleryModalTitle">
            Галерея виджетов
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
        <div class="gallery-search-bar">
          <input
            type="text"
            id="gallerySearchInput"
            class="gallery-search-input"
            placeholder="Поиск датчика..."
            autoComplete="off"
            aria-label="Поиск датчика"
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
                  <div class="gallery-sub">{item.desc || `Канал ЭБУ: ${item.unit || ''}`}</div>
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
      </div>
    </div>
  );
}
