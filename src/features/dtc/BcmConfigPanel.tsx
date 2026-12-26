/**
 * Редактор конфигурации модулей ЦБКЭ / электропакета ВАЗ (Preact + Signals + Liquid Glass):
 *  - Приора (bcm_41, K-Line 0x41)
 *  - Калина НОРМА (bcm_kalina_norma, K-Line 0x41)
 *  - Granta / Priora 2 (bcm_granta_can, CAN 7E7/7EF)
 *
 * Поддерживает переключатели флагов, селекты комплектации, слайдеры и числовой ввод
 * таймеров с проверкой границ, предпросмотр диффа «Было → Станет», автосохранение
 * исходного снимка перед первой записью и кнопку отката к исходной конфигурации.
 */

import { useMemo } from 'preact/hooks';
import {
  areBcmConfigValuesEqual,
  type BcmConfigModuleId,
  type BcmConfigParamSpec,
  computeBcmConfigDiff,
  encodeBcmConfigRmw,
  formatBcmConfigValue,
  getBcmConfigSchema,
  rawSlotsToHexMap,
  validateBcmConfigValues
} from '../../core/protocols/vaz-bcm-config';
import type { VazBodyModule } from '../../core/protocols/vaz-body-modules';
import { formatBackupDateRu } from './bcm-config-backup';
import {
  bcmConfigBackup,
  bcmConfigBusy,
  bcmConfigCurrentValues,
  bcmConfigDraftValues,
  bcmConfigError,
  bcmConfigLastVerified,
  bcmConfigModuleId,
  bcmConfigOriginalRaw,
  bcmConfigStatus,
  bcmConfigWriting,
  type DtcHost,
  readBcmConfigAction,
  resetBcmConfigDraftAction,
  restoreBcmConfigBackupAction,
  setBcmConfigDraftValueAction,
  writeBcmConfigAction
} from './store';

export interface BcmConfigPanelProps {
  host: DtcHost;
  module: VazBodyModule;
  moduleId: BcmConfigModuleId;
  connected: boolean;
  disabledByOtherOp: boolean;
}

function groupConfigParams(
  params: readonly BcmConfigParamSpec[]
): Array<{ section: string; items: BcmConfigParamSpec[] }> {
  const map = new Map<string, BcmConfigParamSpec[]>();
  for (const param of params) {
    const arr = map.get(param.section);
    if (arr) {
      arr.push(param);
    } else {
      map.set(param.section, [param]);
    }
  }
  return Array.from(map.entries()).map(([section, items]) => ({ section, items }));
}

export function BcmConfigPanel({
  host,
  module,
  moduleId,
  connected,
  disabledByOtherOp
}: BcmConfigPanelProps) {
  const schema = getBcmConfigSchema(moduleId);
  const busy = bcmConfigBusy.value;
  const writing = bcmConfigWriting.value;
  const loadedModuleId = bcmConfigModuleId.value;
  const originalRaw = loadedModuleId === moduleId ? bcmConfigOriginalRaw.value : null;
  const currentValues = loadedModuleId === moduleId ? bcmConfigCurrentValues.value : null;
  const draftValues = loadedModuleId === moduleId ? bcmConfigDraftValues.value : null;
  const backup = bcmConfigBackup.value?.moduleId === moduleId ? bcmConfigBackup.value : null;
  const errorText = bcmConfigError.value;
  const statusText = bcmConfigStatus.value;
  const lastVerified = bcmConfigLastVerified.value;

  const isLoaded = Boolean(originalRaw && currentValues && draftValues);

  const sections = useMemo(() => (schema ? groupConfigParams(schema.params) : []), [schema]);

  const validationErrors = useMemo(() => {
    if (!draftValues) return {};
    return validateBcmConfigValues(moduleId, draftValues);
  }, [moduleId, draftValues]);

  const hasValidationErrors = Object.keys(validationErrors).length > 0;

  const previewEncoded = useMemo(() => {
    if (!originalRaw || !draftValues || hasValidationErrors) return null;
    try {
      return encodeBcmConfigRmw(moduleId, originalRaw, draftValues);
    } catch {
      return null;
    }
  }, [moduleId, originalRaw, draftValues, hasValidationErrors]);

  const diff = useMemo(() => {
    if (!currentValues || !draftValues) return [];
    return computeBcmConfigDiff(
      moduleId,
      currentValues,
      draftValues,
      originalRaw,
      previewEncoded?.nextRawSlots ?? null
    );
  }, [moduleId, currentValues, draftValues, originalRaw, previewEncoded]);

  const currentHexSlots = useMemo(
    () => (originalRaw ? rawSlotsToHexMap(originalRaw) : null),
    [originalRaw]
  );

  const nextHexSlots = useMemo(
    () => (previewEncoded ? rawSlotsToHexMap(previewEncoded.nextRawSlots) : null),
    [previewEncoded]
  );

  if (!schema) return null;

  const actionsDisabled = !connected || busy || disabledByOtherOp;

  return (
    <div class="body-workbench-section bcm-config-panel" id="bcmConfigPanel">
      <div class="bcm-config-head">
        <div class="bcm-config-head-info">
          <div class="body-section-title">{schema.title}</div>
          <div class="bcm-config-badges">
            {diff.length > 0 ? (
              <span class="bcm-config-pill is-dirty" data-bcm-unsaved-count={diff.length}>
                {`Несохранённые изменения: ${diff.length}`}
              </span>
            ) : isLoaded ? (
              <span class="bcm-config-pill is-clean">Без изменений</span>
            ) : null}
            {lastVerified === true ? (
              <span class="bcm-config-pill is-ok">Верифицировано</span>
            ) : lastVerified === false ? (
              <span class="bcm-config-pill is-error">Требует проверки</span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          id="btnReadBcmConfig"
          class="glass-btn btn-glass-secondary btn-sm"
          disabled={actionsDisabled}
          onClick={() => {
            void readBcmConfigAction(host, moduleId);
          }}
        >
          {busy && !writing ? 'Чтение...' : isLoaded ? 'Перечитать блок' : 'Считать конфигурацию'}
        </button>
      </div>

      {/* Снимок исходных байтов и откат */}
      <div class="bcm-config-backup-bar">
        <div class="bcm-config-backup-info">
          <strong>Резервный снимок (откат)</strong>
          <span>
            {backup
              ? `Сохранён исходный снимок от ${formatBackupDateRu(backup.savedAt)}`
              : 'Перед первой записью автоматически сохраняется снимок исходных байтов блока'}
          </span>
        </div>
        {backup ? (
          <button
            type="button"
            id="btnRestoreBcmBackup"
            class="glass-btn btn-glass-danger btn-sm"
            disabled={actionsDisabled}
            onClick={() => {
              void restoreBcmConfigBackupAction(host, moduleId);
            }}
          >
            Восстановить исходную конфигурацию
          </button>
        ) : null}
      </div>

      {schema.notice ? <div class="bcm-config-notice">{schema.notice}</div> : null}

      {statusText ? <div class="body-scan-status">{statusText}</div> : null}

      {errorText ? (
        <div class="bcm-config-error-banner" role="alert">
          {errorText}
        </div>
      ) : null}

      {!originalRaw || !currentValues || !draftValues ? (
        <div class="bcm-config-empty">
          <p>
            Нажмите «Считать конфигурацию», чтобы загрузить текущие байты из «{module.shortName}».
            Запись выполняется по принципу read-modify-write без затрагивания зарезервированных
            битов.
          </p>
        </div>
      ) : (
        <>
          <div class="bcm-config-sections">
            {sections.map((group) => (
              <div key={group.section} class="bcm-config-section-card">
                <div class="bcm-config-section-title">{group.section}</div>
                <div class="bcm-config-rows">
                  {group.items.map((param) => {
                    const draftVal = draftValues[param.id];
                    const currentVal = currentValues[param.id];
                    const isModified = !areBcmConfigValuesEqual(param, currentVal, draftVal);
                    const fieldError = validationErrors[param.id];

                    return (
                      <div
                        key={param.id}
                        data-bcm-param={param.id}
                        class={`bcm-config-row${isModified ? ' is-modified' : ''}${fieldError ? ' has-error' : ''}`}
                      >
                        <div class="bcm-config-row-top">
                          <div class="bcm-config-row-text">
                            <div class="bcm-config-label-line">
                              <strong class="bcm-config-param-label">{param.label}</strong>
                              {isModified ? (
                                <span class="bcm-config-dirty-dot">изменено</span>
                              ) : null}
                            </div>
                            <span class="bcm-config-param-desc">{param.description}</span>
                          </div>

                          {param.kind === 'boolean' ? (
                            <label class="bcm-switch-wrap">
                              <input
                                type="checkbox"
                                class="bcm-switch-input"
                                checked={Boolean(draftVal)}
                                disabled={busy}
                                onChange={(e) => {
                                  setBcmConfigDraftValueAction(
                                    param.id,
                                    (e.currentTarget as HTMLInputElement).checked
                                  );
                                }}
                              />
                              <span class="bcm-switch-track" aria-hidden="true">
                                <span class="bcm-switch-thumb" />
                              </span>
                              <span class="bcm-switch-text">
                                {formatBcmConfigValue(param, draftVal)}
                              </span>
                            </label>
                          ) : param.kind === 'enum' ? (
                            <select
                              class="body-select bcm-config-select"
                              value={String(draftVal ?? param.defaultValue)}
                              disabled={busy}
                              onChange={(e) => {
                                setBcmConfigDraftValueAction(
                                  param.id,
                                  (e.currentTarget as HTMLSelectElement).value
                                );
                              }}
                            >
                              {param.options.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <div class="bcm-config-num-val">
                              {formatBcmConfigValue(param, draftVal)}
                            </div>
                          )}
                        </div>

                        {param.kind === 'number' ? (
                          <div class="bcm-config-slider-row">
                            <input
                              type="range"
                              class="bcm-config-range"
                              min={param.min}
                              max={param.max}
                              step={param.step}
                              value={
                                typeof draftVal === 'number' && Number.isFinite(draftVal)
                                  ? Math.min(param.max, Math.max(param.min, draftVal))
                                  : param.min
                              }
                              disabled={busy}
                              onInput={(e) => {
                                const parsed = Number.parseFloat(
                                  (e.currentTarget as HTMLInputElement).value
                                );
                                if (Number.isFinite(parsed)) {
                                  setBcmConfigDraftValueAction(param.id, parsed);
                                }
                              }}
                            />
                            <div class="bcm-config-num-input-wrap">
                              <input
                                type="number"
                                class="bcm-config-num-input"
                                min={param.min}
                                max={param.max}
                                step={param.decimals >= 2 ? 0.01 : 0.1}
                                value={
                                  typeof draftVal === 'number' && Number.isFinite(draftVal)
                                    ? draftVal
                                    : ''
                                }
                                disabled={busy}
                                onInput={(e) => {
                                  const rawStr = (e.currentTarget as HTMLInputElement).value
                                    .replace(',', '.')
                                    .trim();
                                  const parsed = rawStr === '' ? Number.NaN : Number(rawStr);
                                  setBcmConfigDraftValueAction(param.id, parsed);
                                }}
                              />
                              <span class="bcm-config-unit">{param.unit}</span>
                            </div>
                            <span class="bcm-config-range-hint">
                              {`${param.min}–${param.max} ${param.unit}`}
                            </span>
                          </div>
                        ) : null}

                        {fieldError ? <div class="bcm-config-field-error">{fieldError}</div> : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Предпросмотр диффа перед записью */}
          {diff.length > 0 ? (
            <div class="bcm-config-diff-card" id="bcmConfigDiffPreview">
              <div class="bcm-config-diff-title">Подготовленные изменения (Было → Станет)</div>
              <div class="bcm-config-diff-list">
                {diff.map((item) => (
                  <div key={item.paramId} class="bcm-config-diff-row">
                    <span class="bcm-config-diff-label">{item.label}</span>
                    <span class="bcm-config-diff-values">
                      <span class="bcm-diff-before">{item.beforeFormatted}</span>
                      <span class="bcm-diff-arrow">→</span>
                      <span class="bcm-diff-after">{item.afterFormatted}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* Кнопки записи и сброса правок */}
          <div class="bcm-config-footer-actions">
            <button
              type="button"
              id="btnWriteBcmConfig"
              class="glass-btn btn-primary-glass btn-sm"
              disabled={actionsDisabled || diff.length === 0 || hasValidationErrors}
              onClick={() => {
                void writeBcmConfigAction(host, moduleId);
              }}
            >
              {writing
                ? 'Запись и верификация...'
                : diff.length > 0
                  ? `Записать в блок (${diff.length})`
                  : 'Записать в блок'}
            </button>
            <button
              type="button"
              id="btnResetBcmDraft"
              class="glass-btn btn-glass-secondary btn-sm"
              disabled={busy || diff.length === 0}
              onClick={() => resetBcmConfigDraftAction()}
            >
              Отменить правки
            </button>
          </div>

          {/* Сырые байты конфигурации */}
          {currentHexSlots ? (
            <details class="bcm-config-raw-details">
              <summary>Сырые байты конфигурации (read-modify-write)</summary>
              <div class="bcm-config-raw-grid">
                {Object.entries(currentHexSlots).map(([slot, curHex]) => {
                  const nextHex = nextHexSlots?.[slot];
                  const slotChanged = Boolean(nextHex && nextHex !== curHex);
                  return (
                    <div key={slot} class="bcm-config-raw-row">
                      <span class="bcm-config-raw-slot">{slot}</span>
                      <code class="bcm-config-raw-hex">
                        {slotChanged ? `${curHex} → ${nextHex}` : curHex}
                      </code>
                    </div>
                  );
                })}
              </div>
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}
