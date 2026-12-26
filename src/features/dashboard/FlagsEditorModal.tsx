/**
 * Модальное окно настройки порядка и состава флагов ЭБУ (`carlab_flags_layout_v1`).
 */

import { isModalOpen } from '../../state/modals';
import {
  closeFlagsModal,
  flagsLayout,
  getSupportedFlagsCatalog,
  moveFlag,
  resetFlagsLayout,
  setFlagEnabled
} from './flags-store';
import { activeProfileGroup, getActiveProtocolRef, protocolContextSeq } from './store';

export function FlagsEditorModal() {
  const isOpen = isModalOpen('flagsEditor');
  const group = activeProfileGroup.value;
  void protocolContextSeq.value;
  const protocol = getActiveProtocolRef();
  const layout = flagsLayout.value;
  const catalogMap = new Map(getSupportedFlagsCatalog(group, protocol).map((f) => [f.id, f]));

  const enabled = layout.filter((x) => x.enabled && catalogMap.has(x.id));
  const disabled = layout.filter((x) => !x.enabled && catalogMap.has(x.id));

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="modalFlagsEditor"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="flagsModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeFlagsModal();
      }}
    >
      <div class="glass-modal gallery-modal-sheet">
        <div class="modal-header">
          <div class="modal-title" id="flagsModalTitle">
            Флаги и режимы ЭБУ
          </div>
          <button
            id="btnCloseFlagsModal"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeFlagsModal()}
          >
            &times;
          </button>
        </div>

        <div class="modal-body gallery-modal-body" id="flagsEditorList">
          <div class="flags-editor-section-lbl">Отображаемые флаги ({enabled.length})</div>
          {enabled.length === 0 ? (
            <div class="flags-empty-hint">Нет активных флагов. Верните нужные из списка ниже.</div>
          ) : (
            enabled.map((item, idx) => {
              const meta = catalogMap.get(item.id);
              if (!meta) return null;
              return (
                <div class="flags-editor-row" key={item.id}>
                  <span class="flags-editor-name">{meta.label}</span>
                  <div class="flags-editor-controls">
                    <button
                      type="button"
                      class="flag-ctrl-btn"
                      data-action="up"
                      data-flag-id={item.id}
                      title="Поднять выше"
                      disabled={idx === 0}
                      onClick={() => moveFlag(item.id, -1, group, protocol)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      class="flag-ctrl-btn"
                      data-action="down"
                      data-flag-id={item.id}
                      title="Опустить ниже"
                      disabled={idx === enabled.length - 1}
                      onClick={() => moveFlag(item.id, 1, group, protocol)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      class="flag-ctrl-btn flag-ctrl-remove"
                      data-action="remove"
                      data-flag-id={item.id}
                      title="Удалить с панели"
                      onClick={() => setFlagEnabled(item.id, false)}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })
          )}

          {disabled.length > 0 && (
            <>
              <div class="flags-editor-section-lbl">Скрытые ({disabled.length})</div>
              {disabled.map((item) => {
                const meta = catalogMap.get(item.id);
                if (!meta) return null;
                return (
                  <div class="flags-editor-row is-hidden-flag" key={item.id}>
                    <span class="flags-editor-name">{meta.label}</span>
                    <div class="flags-editor-controls">
                      <button
                        type="button"
                        class="flag-ctrl-btn flag-ctrl-add"
                        data-action="add"
                        data-flag-id={item.id}
                        title="Вернуть на панель"
                        onClick={() => setFlagEnabled(item.id, true)}
                      >
                        ＋
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        <div class="modal-footer flags-modal-footer">
          <button
            id="btnResetFlagsLayout"
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            onClick={() => resetFlagsLayout()}
          >
            ↺ По умолчанию
          </button>
          <button
            id="btnDoneFlagsModal"
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            onClick={() => closeFlagsModal()}
          >
            Готово
          </button>
        </div>
      </div>
    </div>
  );
}
