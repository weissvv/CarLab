/**
 * Модальное окно выбора профиля автомобиля, импорта OBDb JSON / Torque CSV,
 * настройки единиц измерения (`UnitConverter`) и параметров ДВС.
 */

import { useRef } from 'preact/hooks';
import type {
  MafUnitPref,
  PressureUnitPref,
  ProfileCategory,
  TempUnitPref,
  VehicleProfile
} from '../../core/types';
import { isModalOpen } from '../../state/modals';
import { activeProfile, isConnected } from '../../state/session';
import {
  closeVehicleProfileModal,
  deleteCustomProfileAction,
  engineParamsSignal,
  exportSettingsBackupAction,
  getProfileCategory,
  importSettingsBackupAction,
  importVehicleProfileAction,
  type ProfilesHost,
  profileImportName,
  profileImportText,
  profilesVersion,
  selectedProfileCategory,
  selectVehicleProfileAction,
  setEngineParamsAction,
  setSelectedProfileCategory,
  setUnitPreferencesAction,
  unitPreferences
} from './store';

export interface VehicleProfileModalProps {
  host: ProfilesHost;
}

const CATEGORIES: readonly { id: ProfileCategory; title: string; sub: string }[] = [
  { id: 'vaz', title: 'ВАЗ / LADA', sub: 'Priora, Granta, Vesta…' },
  { id: 'gaz', title: 'ГАЗ / УАЗ / ЗАЗ', sub: 'Микас 7.6, 10.3, 11…' },
  { id: 'foreign', title: 'Иномарки', sub: 'Toyota, Kia, Ford…' },
  { id: 'vag', title: 'VAG', sub: 'VW, Audi, Skoda…' }
];

const LEGACY_VAZ_PROFILE_IDS = new Set(['vaz_j5', 'vaz_mp70']);

export function VehicleProfileModal({ host }: VehicleProfileModalProps) {
  const isOpen = isModalOpen('vehicleProfile');
  const activeProf = activeProfile.value;
  const connected = isConnected.value;
  const activeCat = selectedProfileCategory.value;
  const units = unitPreferences.value;
  const eng = engineParamsSignal.value;
  const importName = profileImportName.value;
  const importText = profileImportText.value;
  // Подписка на изменения списка профилей
  void profilesVersion.value;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const mgr = host.getProfileManager();
  const allProfiles = mgr ? mgr.getAllProfiles() : [];
  const builtinProfiles = allProfiles.filter((p) => p.builtin);
  const customProfiles = allProfiles.filter((p) => !p.builtin);
  const catProfiles = builtinProfiles.filter((p) => getProfileCategory(p) === activeCat);
  const primaryCatProfiles =
    activeCat === 'vaz'
      ? catProfiles.filter((p) => !LEGACY_VAZ_PROFILE_IDS.has(p.id))
      : catProfiles;
  const legacyVazProfiles =
    activeCat === 'vaz' ? catProfiles.filter((p) => LEGACY_VAZ_PROFILE_IDS.has(p.id)) : [];
  const vag2013Profile =
    activeCat === 'vag' ? builtinProfiles.find((p) => p.id === 'obd2_uds_can11') : null;

  const adapterSummary = (() => {
    const st = host.getAdapterSummary();
    if (connected && st) {
      const chip = st.vlinkerVersion || st.stnVersion || st.elmVersion || 'ELM327';
      return `Подключён адаптер: ${chip}. При смене автомобиля связь аккуратно переподключится.`;
    }
    return 'Выберите марку автомобиля ниже. Если не знаете тип блока — выбирайте верхний пункт «Автоопределение».';
  })();

  const renderCard = (
    prof: VehicleProfile,
    overrideTitle?: string,
    overrideDesc?: string,
    overrideBadge?: string,
    keySuffix = ''
  ) => {
    const isActive = activeProf.id === prof.id;
    return (
      // biome-ignore lint/a11y/useSemanticElements: карточка профиля содержит вложенную кнопку удаления
      <div
        key={`${prof.id}${keySuffix}`}
        class={isActive ? 'profile-item-card profile-item-active' : 'profile-item-card'}
        role="button"
        tabIndex={0}
        onClick={() => {
          void selectVehicleProfileAction(host, prof.id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void selectVehicleProfileAction(host, prof.id);
          }
        }}
      >
        <div class="profile-item-info">
          <div class="profile-item-title-row">
            <span class="profile-item-title">{overrideTitle || prof.name}</span>
            <span
              class={
                prof.recommended ? 'badge-health badge-health-ok' : 'badge-health badge-health-info'
              }
            >
              {overrideBadge || (prof.recommended ? 'Авто' : prof.shortBadge || 'Блок')}
            </span>
          </div>
          <div class="profile-item-desc">{overrideDesc || prof.description || ''}</div>
        </div>
        <div class="profile-item-actions">
          {!prof.builtin && (
            <button
              type="button"
              class="glass-btn btn-glass-danger btn-compact"
              title="Удалить загруженный профиль"
              onClick={(ev) => {
                ev.stopPropagation();
                void deleteCustomProfileAction(host, prof.id);
              }}
            >
              &times;
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape обрабатывается централизованно в GlobalDialogs
    <div
      id="vehicleProfileModal"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="vehicleProfileModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeVehicleProfileModal();
      }}
    >
      <div class="glass-modal gallery-modal-sheet">
        <div class="modal-header">
          <div class="modal-title" id="vehicleProfileModalTitle">
            Выбор автомобиля
          </div>
          <button
            id="btnCloseVehicleProfile"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeVehicleProfileModal()}
          >
            &times;
          </button>
        </div>

        <div class="modal-body gallery-modal-body">
          <div id="profileAdapterSummary" class="profile-adapter-box">
            {adapterSummary}
          </div>

          <div id="vehicleProfileList" class="profile-list">
            <div class="profile-cat-tabs">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  class={activeCat === cat.id ? 'profile-cat-tab active' : 'profile-cat-tab'}
                  onClick={() => setSelectedProfileCategory(cat.id)}
                >
                  <span class="profile-cat-title">{cat.title}</span>
                  <span class="profile-cat-sub">{cat.sub}</span>
                </button>
              ))}
            </div>

            <div class="profile-cat-list">
              {primaryCatProfiles.map((prof) => renderCard(prof))}
              {vag2013Profile &&
                renderCard(
                  vag2013Profile,
                  'VAG 2013+ (новые VW / Audi / Skoda / SEAT)',
                  'Современные модели с 2013 года: диагностика двигателя, АКПП и расширенное чтение ошибок.',
                  '2013+',
                  '-vag2013'
                )}
            </div>

            {legacyVazProfiles.length > 0 && (
              <>
                <div class="profile-section-label">Ранние ЭБУ ВАЗ (K-Line 1997–2005)</div>
                <div class="profile-cat-list">
                  {legacyVazProfiles.map((prof) => renderCard(prof))}
                </div>
              </>
            )}

            {customProfiles.length > 0 && (
              <>
                <div class="profile-section-label">Мои загруженные профили</div>
                <div class="profile-cat-list">{customProfiles.map((prof) => renderCard(prof))}</div>
              </>
            )}
          </div>

          <details class="profile-advanced-details">
            <summary class="profile-advanced-summary">
              Загрузить свой файл датчиков (для опытных)
            </summary>
            <div class="profile-import-card">
              <p class="profile-import-hint">
                Поддерживаются файлы датчиков <strong>OBDb</strong> (JSON) и таблицы{' '}
                <strong>Torque Pro</strong> (CSV).
              </p>
              <input
                type="text"
                id="profileImportName"
                class="glass-input profile-import-name"
                placeholder="Название (например, Toyota Camry)"
                autoComplete="off"
                value={importName}
                onInput={(e) => {
                  profileImportName.value = e.currentTarget.value;
                }}
              />
              <textarea
                id="profileImportInput"
                class="glass-input profile-import-textarea"
                rows={3}
                placeholder="Вставьте текст JSON / CSV или загрузите файл ниже…"
                value={importText}
                onInput={(e) => {
                  profileImportText.value = e.currentTarget.value;
                }}
              />
              <input
                ref={fileInputRef}
                type="file"
                id="profileImportFile"
                accept=".json,.csv,.txt"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const input = e.currentTarget;
                  const file = input.files?.[0];
                  if (!file) return;
                  if (file.size > 2 * 1024 * 1024) {
                    host.showToast('Файл профиля слишком большой (максимум 2 МБ)');
                    input.value = '';
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => {
                    const text = String(reader.result || '');
                    const suggested =
                      profileImportName.value.trim() || file.name.replace(/\.(json|csv|txt)$/i, '');
                    importVehicleProfileAction(host, text, suggested);
                  };
                  reader.readAsText(file, 'utf-8');
                  input.value = '';
                }}
              />
              <div class="profile-import-actions">
                <button
                  id="btnImportProfileFile"
                  class="glass-btn btn-glass-secondary btn-compact"
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Загрузить файл
                </button>
                <button
                  id="btnImportProfileText"
                  class="glass-btn btn-primary-glass btn-compact"
                  type="button"
                  onClick={() =>
                    importVehicleProfileAction(
                      host,
                      profileImportText.value,
                      profileImportName.value.trim()
                    )
                  }
                >
                  Импортировать
                </button>
              </div>
            </div>
          </details>

          <div class="profile-units-card">
            <div class="profile-import-title">Единицы измерения и объём двигателя</div>
            <div class="units-grid">
              <label class="unit-field">
                <span>Давление</span>
                <select
                  id="unitPressureSelect"
                  class="glass-input unit-select"
                  value={units.pressure}
                  onChange={(e) =>
                    setUnitPreferencesAction(host, {
                      pressure: e.currentTarget.value as PressureUnitPref
                    })
                  }
                >
                  <option value="kPa">кПа</option>
                  <option value="bar">бар</option>
                  <option value="psi">psi</option>
                </select>
              </label>
              <label class="unit-field">
                <span>Расход воздуха</span>
                <select
                  id="unitMafSelect"
                  class="glass-input unit-select"
                  value={units.maf}
                  onChange={(e) =>
                    setUnitPreferencesAction(host, {
                      maf: e.currentTarget.value as MafUnitPref
                    })
                  }
                >
                  <option value="kg/h">кг/ч</option>
                  <option value="g/s">г/с</option>
                </select>
              </label>
              <label class="unit-field">
                <span>Температура</span>
                <select
                  id="unitTempSelect"
                  class="glass-input unit-select"
                  value={units.temp}
                  onChange={(e) =>
                    setUnitPreferencesAction(host, {
                      temp: e.currentTarget.value as TempUnitPref
                    })
                  }
                >
                  <option value="C">°C</option>
                  <option value="F">°F</option>
                </select>
              </label>
            </div>
            <div class="units-grid units-grid-2">
              <label class="unit-field">
                <span>Объём двигателя (л)</span>
                <input
                  type="number"
                  id="engineDisplacementInput"
                  class="glass-input unit-select"
                  step="0.1"
                  min="0.5"
                  max="10.0"
                  value={String(eng.displacementL)}
                  onChange={(e) => {
                    const disp = Number.parseFloat(e.currentTarget.value);
                    setEngineParamsAction(host, {
                      displacementL: Number.isFinite(disp) ? disp : 1.6,
                      volumetricEfficiency: engineParamsSignal.value.volumetricEfficiency
                    });
                  }}
                />
              </label>
              <label class="unit-field">
                <span>Наполнение (%)</span>
                <input
                  type="number"
                  id="engineVeInput"
                  class="glass-input unit-select"
                  step="1"
                  min="40"
                  max="130"
                  value={String(Math.round(eng.volumetricEfficiency * 100))}
                  onChange={(e) => {
                    const vePct = Number.parseFloat(e.currentTarget.value);
                    setEngineParamsAction(host, {
                      displacementL: engineParamsSignal.value.displacementL,
                      volumetricEfficiency: Number.isFinite(vePct) ? vePct / 100 : 0.85
                    });
                  }}
                />
              </label>
            </div>
          </div>

          <div class="profile-units-card profile-backup-card">
            <div class="profile-import-title">Резервная копия и перенос настроек</div>
            <p class="profile-import-hint">
              Сохраняет все раскладки панели, флаги, загруженные профили, опции ELM327, единицы
              измерения и историю замеров в один JSON-файл.
            </p>
            <input
              ref={backupFileInputRef}
              type="file"
              id="settingsBackupFileInput"
              accept=".json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                if (!file) return;
                if (file.size > 5 * 1024 * 1024) {
                  host.showToast('Файл бэкапа слишком большой (максимум 5 МБ)');
                  input.value = '';
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  const text = String(reader.result || '');
                  void importSettingsBackupAction(host, text);
                };
                reader.readAsText(file, 'utf-8');
                input.value = '';
              }}
            />
            <div class="profile-import-actions profile-backup-actions">
              <button
                id="btnExportSettingsBackup"
                class="glass-btn btn-primary-glass btn-compact"
                type="button"
                onClick={() => {
                  void exportSettingsBackupAction(host);
                }}
              >
                Экспорт JSON
              </button>
              <button
                id="btnImportSettingsBackup"
                class="glass-btn btn-glass-secondary btn-compact"
                type="button"
                onClick={() => backupFileInputRef.current?.click()}
              >
                Восстановить из файла
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
