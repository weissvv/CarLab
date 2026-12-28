/**
 * Модальное окно выбора профиля автомобиля:
 * - поиск по маркам, моделям, годам и шинам;
 * - группировка по разделам («Отечественные», «Иномарки», «Пользовательские») и маркам;
 * - превью состава профиля (ECU и расширенные PID) из лёгкого синхронного индекса;
 * - ручной импорт OBDb JSON и Torque Pro CSV;
 * - настройка единиц измерения (`UnitConverter`) и параметров ДВС.
 */

import { useEffect, useRef } from 'preact/hooks';
import {
  buildUniformVeMap,
  FUEL_METHOD_LABELS,
  FUEL_TYPE_LABELS,
  type FuelCalcSchemeSetting,
  type FuelType,
  normalizeVeMap,
  VE_RPM_NODES
} from '../../core/fuel-calculator';
import type { ProfileCatalogIndexEntry } from '../../core/profiles-catalog';
import type {
  MafUnitPref,
  PressureUnitPref,
  ProfileUiTab,
  TempUnitPref,
  VehicleProfile
} from '../../core/types';
import { isModalOpen } from '../../state/modals';
import { activeProfile, isConnected } from '../../state/session';
import { fuelCalcMethod } from '../../state/telemetry';
import {
  closeVehicleProfileModal,
  deleteCustomProfileAction,
  engineParamsSignal,
  exportSettingsBackupAction,
  getProfileCategory,
  getProfileUiTab,
  importSettingsBackupAction,
  importVehicleProfileAction,
  loadingCatalogProfileId,
  type ProfilesHost,
  profileImportName,
  profileImportText,
  profileSearchQuery,
  profilesVersion,
  selectedForeignBrand,
  selectedProfileTab,
  selectVehicleProfileAction,
  setEngineParamsAction,
  setProfileSearchQuery,
  setSelectedForeignBrand,
  setSelectedProfileTab,
  setUnitPreferencesAction,
  unitPreferences
} from './store';

export interface VehicleProfileModalProps {
  host: ProfilesHost;
}

interface ProfilePreviewMeta {
  busLabel?: string;
  years?: string;
  ecuCount: number;
  pidCount: number;
  ecuPreview: readonly string[];
  highlights: readonly string[];
}

const LEGACY_VAZ_PROFILE_IDS = new Set(['vaz_j5', 'vaz_mp70']);
const UNIVERSAL_BRAND_KEY = '__universal__';

function matchesQuery(
  query: string,
  parts: Array<string | readonly string[] | undefined>
): boolean {
  if (!query) return true;
  const hay = parts
    .flatMap((p) => (Array.isArray(p) ? p : p ? [p] : []))
    .join(' ')
    .toLowerCase();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every((t) => hay.includes(t));
}

function buildProfilePreviewFromVehicle(prof: VehicleProfile): ProfilePreviewMeta | null {
  const ecuList = Array.isArray(prof.udsEcus) ? prof.udsEcus : [];
  const pidList = Array.isArray(prof.customPids) ? prof.customPids : [];
  if (ecuList.length === 0 && pidList.length === 0 && !prof.busLabel) return null;
  return {
    busLabel: prof.busLabel,
    years: prof.years,
    ecuCount: ecuList.length,
    pidCount: pidList.length,
    ecuPreview: ecuList.slice(0, 6).map((e) => e.name.replace(/\s*\([^)]*\)/g, '').trim()),
    highlights: []
  };
}

function buildProfilePreviewFromCatalog(entry: ProfileCatalogIndexEntry): ProfilePreviewMeta {
  return {
    busLabel: entry.busLabel,
    years: entry.years,
    ecuCount: entry.ecuCount,
    pidCount: entry.pidCount,
    ecuPreview: entry.ecuPreview,
    highlights: entry.highlights
  };
}

function VehicleProfileModalContent({ host }: VehicleProfileModalProps) {
  useEffect(() => {
    setSelectedProfileTab(getProfileUiTab(activeProfile.peek()));
    setSelectedForeignBrand('all');
    profileSearchQuery.value = '';
    profilesVersion.value += 1;
  }, []);

  const activeProf = activeProfile.value;
  const connected = isConnected.value;
  const activeTab = selectedProfileTab.value;
  const activeBrand = selectedForeignBrand.value;
  const searchRaw = profileSearchQuery.value;
  const searchTrimmed = searchRaw.trim();
  const loadingId = loadingCatalogProfileId.value;
  const units = unitPreferences.value;
  const eng = engineParamsSignal.value;
  const activeFuelMethod = fuelCalcMethod.value;
  const activeVeMap = normalizeVeMap(eng.veMap, eng.volumetricEfficiency);
  const importName = profileImportName.value;
  const importText = profileImportText.value;
  // Подписка на изменения списка профилей
  void profilesVersion.value;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const mgr = host.getProfileManager();
  const allProfiles = mgr ? mgr.getAllProfiles() : [];
  const catalogIndex =
    mgr && typeof mgr.getCatalogIndex === 'function' ? mgr.getCatalogIndex() : [];

  const builtinProfiles = allProfiles.filter((p) => p.builtin);
  const customProfiles = allProfiles.filter((p) => !p.builtin);

  const vazProfiles = builtinProfiles.filter(
    (p) => getProfileCategory(p) === 'vaz' && !LEGACY_VAZ_PROFILE_IDS.has(p.id)
  );
  const legacyVazProfiles = builtinProfiles.filter(
    (p) => getProfileCategory(p) === 'vaz' && LEGACY_VAZ_PROFILE_IDS.has(p.id)
  );
  const gazProfiles = builtinProfiles.filter((p) => getProfileCategory(p) === 'gaz');
  const gazMe17Profiles = gazProfiles.filter((p) => p.protocolType === 'vaz_ext');
  const gazMikasProfiles = gazProfiles.filter((p) => p.protocolType !== 'vaz_ext');
  const universalForeignProfiles = builtinProfiles.filter(
    (p) => getProfileCategory(p) === 'foreign'
  );
  const baseVagTp20Profile = builtinProfiles.find((p) => p.id === 'vag_tp20') ?? null;

  const domesticTotal = vazProfiles.length + legacyVazProfiles.length + gazProfiles.length;
  const foreignTotal =
    universalForeignProfiles.length + catalogIndex.length + (baseVagTp20Profile ? 1 : 0);

  // Уникальный упорядоченный список марок каталога иномарок
  const catalogBrands: string[] = [];
  const seenBrands = new Set<string>();
  for (const entry of catalogIndex) {
    if (!seenBrands.has(entry.brand)) {
      seenBrands.add(entry.brand);
      catalogBrands.push(entry.brand);
    }
  }

  const tabs: readonly { id: ProfileUiTab; title: string; sub: string }[] = [
    { id: 'domestic', title: 'Отечественные', sub: `ВАЗ, ГАЗ, УАЗ (${domesticTotal})` },
    { id: 'foreign', title: 'Иномарки', sub: `15 марок (${foreignTotal})` },
    {
      id: 'custom',
      title: 'Свои',
      sub: customProfiles.length > 0 ? `Загружено: ${customProfiles.length}` : 'Из файла'
    }
  ];

  const adapterSummary = (() => {
    const st = host.getAdapterSummary();
    if (connected && st) {
      const chip = st.vlinkerVersion || st.stnVersion || st.elmVersion || 'ELM327';
      return `Подключён адаптер: ${chip}. При смене автомобиля связь переподключится автоматически.`;
    }
    return 'Выберите марку автомобиля или воспользуйтесь поиском. Профили иномарок загружаются по требованию.';
  })();

  const renderCard = (opts: {
    id: string;
    name: string;
    description?: string;
    badge?: string;
    recommended?: boolean;
    builtin?: boolean;
    preview?: ProfilePreviewMeta | null;
    keySuffix?: string;
  }) => {
    const isActive = activeProf.id === opts.id;
    const isLoading = loadingId === opts.id;
    const preview = opts.preview ?? null;

    return (
      // biome-ignore lint/a11y/useSemanticElements: карточка профиля содержит вложенную кнопку удаления
      <div
        key={`${opts.id}${opts.keySuffix || ''}`}
        class={
          isActive
            ? 'profile-item-card profile-item-active'
            : isLoading
              ? 'profile-item-card profile-item-loading'
              : 'profile-item-card'
        }
        role="button"
        tabIndex={0}
        onClick={() => {
          void selectVehicleProfileAction(host, opts.id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void selectVehicleProfileAction(host, opts.id);
          }
        }}
      >
        <div class="profile-item-info">
          <div class="profile-item-title-row">
            <span class="profile-item-title">{opts.name}</span>
            <span
              class={
                isLoading
                  ? 'badge-health badge-health-warn'
                  : opts.recommended
                    ? 'badge-health badge-health-ok'
                    : 'badge-health badge-health-info'
              }
            >
              {isLoading ? 'Загрузка…' : opts.badge || (opts.recommended ? 'Авто' : 'Блок')}
            </span>
          </div>
          <div class="profile-item-desc">{opts.description || ''}</div>
          {preview && (
            <div class="profile-preview-box">
              <div class="profile-preview-stats">
                {preview.busLabel && <span class="profile-meta-pill">{preview.busLabel}</span>}
                {preview.years && <span class="profile-meta-pill">{preview.years}</span>}
                {preview.ecuCount > 0 && (
                  <span class="profile-meta-pill profile-meta-ecu">Блоков: {preview.ecuCount}</span>
                )}
                {preview.pidCount > 0 && (
                  <span class="profile-meta-pill profile-meta-pid">
                    Датчиков: {preview.pidCount}
                  </span>
                )}
              </div>
              {preview.ecuPreview.length > 0 && (
                <div class="profile-preview-ecus">Блоки: {preview.ecuPreview.join(' · ')}</div>
              )}
              {preview.highlights.length > 0 && (
                <div class="profile-preview-highlights">{preview.highlights.join(' • ')}</div>
              )}
            </div>
          )}
        </div>
        <div class="profile-item-actions">
          {opts.builtin === false && (
            <button
              type="button"
              class="glass-btn btn-glass-danger btn-compact"
              title="Удалить загруженный профиль"
              onClick={(ev) => {
                ev.stopPropagation();
                void deleteCustomProfileAction(host, opts.id);
              }}
            >
              &times;
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderVehicleCard = (prof: VehicleProfile, keySuffix = '') =>
    renderCard({
      id: prof.id,
      name: prof.name,
      description: prof.description,
      badge: prof.recommended ? 'Авто' : prof.shortBadge || 'Блок',
      recommended: prof.recommended,
      builtin: prof.builtin,
      preview: buildProfilePreviewFromVehicle(prof),
      keySuffix
    });

  const renderCatalogCard = (entry: ProfileCatalogIndexEntry, keySuffix = '') =>
    renderCard({
      id: entry.id,
      name: entry.name,
      description: entry.description,
      badge: entry.shortBadge,
      recommended: entry.recommended,
      builtin: true,
      preview: buildProfilePreviewFromCatalog(entry),
      keySuffix
    });

  // Глобальный поиск по всем разделам, если пользователь ввёл запрос
  const searchResults = (() => {
    if (!searchTrimmed) return null;
    const matchedDomestic = [...vazProfiles, ...legacyVazProfiles, ...gazProfiles].filter((p) =>
      matchesQuery(searchTrimmed, [p.name, p.shortBadge, p.group, p.description])
    );
    const matchedUniversal = [
      ...universalForeignProfiles,
      ...(baseVagTp20Profile ? [baseVagTp20Profile] : [])
    ].filter((p) => matchesQuery(searchTrimmed, [p.name, p.shortBadge, p.group, p.description]));
    const matchedCatalog = catalogIndex.filter((e) =>
      matchesQuery(searchTrimmed, [
        e.name,
        e.shortBadge,
        e.brand,
        e.models,
        e.years,
        e.busLabel,
        e.description,
        e.ecuPreview,
        e.highlights
      ])
    );
    const matchedCustom = customProfiles.filter((p) =>
      matchesQuery(searchTrimmed, [p.name, p.shortBadge, p.group, p.description])
    );
    return {
      domestic: matchedDomestic,
      universal: matchedUniversal,
      catalog: matchedCatalog,
      custom: matchedCustom,
      total:
        matchedDomestic.length +
        matchedUniversal.length +
        matchedCatalog.length +
        matchedCustom.length
    };
  })();

  const renderImportCard = () => (
    <div class="profile-import-card">
      <p class="profile-import-hint">
        Поддерживаются файлы датчиков <strong>OBDb</strong> и таблицы <strong>Torque Pro</strong>.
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
        placeholder="Вставьте содержимое файла или загрузите его ниже…"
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
          reader.onerror = () => {
            host.showToast('Не удалось прочитать выбранный файл профиля');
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
  );

  return (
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

        <div class="profile-search-row">
          <input
            type="search"
            id="profileSearchInput"
            class="glass-input profile-search-input"
            placeholder="Поиск по марке, модели или коробке (Solaris, вариатор, DSG, Приора…)"
            autoComplete="off"
            value={searchRaw}
            onInput={(e) => setProfileSearchQuery(e.currentTarget.value)}
          />
          {searchRaw && (
            <button
              type="button"
              class="glass-btn btn-glass-secondary btn-compact profile-search-clear"
              aria-label="Очистить поиск"
              onClick={() => setProfileSearchQuery('')}
            >
              &times;
            </button>
          )}
        </div>

        <div id="vehicleProfileList" class="profile-list">
          {searchResults ? (
            <>
              <div class="profile-section-label">Найдено профилей: {searchResults.total}</div>
              {searchResults.total === 0 ? (
                <div class="profile-empty-box">
                  Ничего не найдено по запросу «{searchTrimmed}». Попробуйте ввести марку (Toyota,
                  Kia, Chery, Volkswagen) или тип коробки (АКПП, вариатор, DSG).
                </div>
              ) : (
                <>
                  {searchResults.catalog.length > 0 && (
                    <>
                      <div class="profile-section-label">Иномарки (расширенные профили)</div>
                      <div class="profile-cat-list">
                        {searchResults.catalog.map((entry) => renderCatalogCard(entry, '-search'))}
                      </div>
                    </>
                  )}
                  {searchResults.domestic.length > 0 && (
                    <>
                      <div class="profile-section-label">Отечественные</div>
                      <div class="profile-cat-list">
                        {searchResults.domestic.map((prof) => renderVehicleCard(prof, '-search'))}
                      </div>
                    </>
                  )}
                  {searchResults.universal.length > 0 && (
                    <>
                      <div class="profile-section-label">Универсальные профили</div>
                      <div class="profile-cat-list">
                        {searchResults.universal.map((prof) => renderVehicleCard(prof, '-search'))}
                      </div>
                    </>
                  )}
                  {searchResults.custom.length > 0 && (
                    <>
                      <div class="profile-section-label">Пользовательские</div>
                      <div class="profile-cat-list">
                        {searchResults.custom.map((prof) => renderVehicleCard(prof, '-search'))}
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <div class="profile-cat-tabs profile-cat-tabs-3">
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    class={activeTab === tab.id ? 'profile-cat-tab active' : 'profile-cat-tab'}
                    onClick={() => setSelectedProfileTab(tab.id)}
                  >
                    <span class="profile-cat-title">{tab.title}</span>
                    <span class="profile-cat-sub">{tab.sub}</span>
                  </button>
                ))}
              </div>

              {activeTab === 'domestic' && (
                <>
                  <div class="profile-section-label">ВАЗ / LADA</div>
                  <div class="profile-cat-list">
                    {vazProfiles.map((prof) => renderVehicleCard(prof))}
                  </div>

                  {legacyVazProfiles.length > 0 && (
                    <>
                      <div class="profile-section-label">Классические ВАЗ (1997–2005)</div>
                      <div class="profile-cat-list">
                        {legacyVazProfiles.map((prof) => renderVehicleCard(prof))}
                      </div>
                    </>
                  )}

                  {gazMe17Profiles.length > 0 && (
                    <>
                      <div class="profile-section-label">
                        ГАЗ / УАЗ (Bosch ME17.9.7 / ME17.9.71)
                      </div>
                      <div class="profile-cat-list">
                        {gazMe17Profiles.map((prof) => renderVehicleCard(prof))}
                      </div>
                    </>
                  )}

                  {gazMikasProfiles.length > 0 && (
                    <>
                      <div class="profile-section-label">ГАЗ / УАЗ / ЗАЗ (Микас)</div>
                      <div class="profile-cat-list">
                        {gazMikasProfiles.map((prof) => renderVehicleCard(prof))}
                      </div>
                    </>
                  )}
                </>
              )}

              {activeTab === 'foreign' && (
                <>
                  <div class="profile-brand-chips" role="tablist" aria-label="Фильтр по маркам">
                    <button
                      type="button"
                      class={
                        activeBrand === 'all' ? 'profile-brand-chip active' : 'profile-brand-chip'
                      }
                      onClick={() => setSelectedForeignBrand('all')}
                    >
                      Все марки
                    </button>
                    <button
                      type="button"
                      class={
                        activeBrand === UNIVERSAL_BRAND_KEY
                          ? 'profile-brand-chip active'
                          : 'profile-brand-chip'
                      }
                      onClick={() => setSelectedForeignBrand(UNIVERSAL_BRAND_KEY)}
                    >
                      Универсальные (OBD-II)
                    </button>
                    {catalogBrands.map((brand) => (
                      <button
                        key={brand}
                        type="button"
                        class={
                          activeBrand === brand ? 'profile-brand-chip active' : 'profile-brand-chip'
                        }
                        onClick={() => setSelectedForeignBrand(brand)}
                      >
                        {brand}
                      </button>
                    ))}
                  </div>

                  {(activeBrand === 'all' || activeBrand === UNIVERSAL_BRAND_KEY) && (
                    <>
                      <div class="profile-section-label">Универсальные профили (OBD-II)</div>
                      <div class="profile-cat-list">
                        {universalForeignProfiles.map((prof) => renderVehicleCard(prof))}
                      </div>
                    </>
                  )}

                  {catalogBrands
                    .filter((brand) => activeBrand === 'all' || activeBrand === brand)
                    .map((brand) => {
                      const entries = catalogIndex.filter((e) => e.brand === brand);
                      const isVagBrand = brand.startsWith('VAG');
                      return (
                        <div key={brand} class="profile-brand-group">
                          <div class="profile-section-label">{brand}</div>
                          <div class="profile-cat-list">
                            {entries.map((entry) => renderCatalogCard(entry))}
                            {isVagBrand &&
                              baseVagTp20Profile &&
                              renderVehicleCard(baseVagTp20Profile)}
                          </div>
                        </div>
                      );
                    })}
                </>
              )}

              {activeTab === 'custom' && (
                <>
                  {customProfiles.length > 0 ? (
                    <>
                      <div class="profile-section-label">
                        Мои загруженные профили ({customProfiles.length})
                      </div>
                      <div class="profile-cat-list">
                        {customProfiles.map((prof) => renderVehicleCard(prof))}
                      </div>
                    </>
                  ) : (
                    <div class="profile-empty-box">
                      Пользовательских профилей пока нет. Загрузите свой файл датчиков{' '}
                      <strong>OBDb</strong> или таблицу <strong>Torque Pro</strong> ниже.
                    </div>
                  )}

                  <div class="profile-section-label">Загрузка файла датчиков</div>
                  {renderImportCard()}
                </>
              )}
            </>
          )}
        </div>

        {activeTab !== 'custom' && (
          <details class="profile-advanced-details">
            <summary class="profile-advanced-summary">
              Загрузить свой файл датчиков (OBDb / Torque)
            </summary>
            {renderImportCard()}
          </details>
        )}

        <div class="profile-units-card">
          <div class="profile-import-title">Единицы измерения и расчёт расхода топлива</div>
          <div class="fuel-method-status-pill" id="activeFuelCalcMethodBadge">
            <span class="fuel-method-label">Активный метод расхода:</span>
            <strong class="fuel-method-val">
              {activeFuelMethod !== 'none'
                ? FUEL_METHOD_LABELS[activeFuelMethod]
                : 'Автоматический выбор (ожидание данных)'}
            </strong>
          </div>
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
                    displacementL: Number.isFinite(disp) ? disp : 1.6
                  });
                }}
              />
            </label>
            <label class="unit-field">
              <span>Наполнение цилиндров (%)</span>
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
                    volumetricEfficiency: Number.isFinite(vePct) ? vePct / 100 : 0.85
                  });
                }}
              />
            </label>
          </div>
          <div class="units-grid units-grid-2">
            <label class="unit-field">
              <span>Топливо</span>
              <select
                id="engineFuelTypeSelect"
                class="glass-input unit-select"
                value={eng.fuelType || 'gasoline'}
                onChange={(e) =>
                  setEngineParamsAction(host, {
                    fuelType: e.currentTarget.value as FuelType
                  })
                }
              >
                {(Object.keys(FUEL_TYPE_LABELS) as FuelType[]).map((ft) => (
                  <option key={ft} value={ft}>
                    {FUEL_TYPE_LABELS[ft]}
                  </option>
                ))}
              </select>
            </label>
            <label class="unit-field">
              <span>Метод расчёта</span>
              <select
                id="engineFuelSchemeSelect"
                class="glass-input unit-select"
                value={eng.fuelCalcScheme || 'auto'}
                onChange={(e) =>
                  setEngineParamsAction(host, {
                    fuelCalcScheme: e.currentTarget.value as FuelCalcSchemeSetting
                  })
                }
              >
                <option value="auto">Авто (лучший доступный способ)</option>
                <option value="fuel_rate_5e">{FUEL_METHOD_LABELS.fuel_rate_5e}</option>
                <option value="cycle_fuel">{FUEL_METHOD_LABELS.cycle_fuel}</option>
                <option value="maf_lambda">{FUEL_METHOD_LABELS.maf_lambda}</option>
                <option value="map_sd">{FUEL_METHOD_LABELS.map_sd}</option>
                <option value="load_abs">{FUEL_METHOD_LABELS.load_abs}</option>
                <option value="injector">{FUEL_METHOD_LABELS.injector}</option>
              </select>
            </label>
          </div>
          <details class="profile-advanced-details ve-map-details">
            <summary class="profile-advanced-summary">
              Точная настройка наполнения (по оборотам) и форсунок
            </summary>
            <div class="ve-map-body">
              <div class="ve-map-grid">
                {VE_RPM_NODES.map((rpmNode, idx) => (
                  <label key={rpmNode} class="unit-field ve-cell">
                    <span>{rpmNode}</span>
                    <input
                      type="number"
                      class="glass-input unit-select ve-cell-input"
                      min="30"
                      max="150"
                      step="1"
                      aria-label={`Наполнение при ${rpmNode} об/мин (%)`}
                      value={String(activeVeMap[idx])}
                      onChange={(e) => {
                        const val = Number.parseFloat(e.currentTarget.value);
                        const nextMap = [...activeVeMap];
                        nextMap[idx] = Number.isFinite(val)
                          ? Math.max(30, Math.min(150, Math.round(val)))
                          : activeVeMap[idx];
                        setEngineParamsAction(host, { veMap: nextMap });
                      }}
                    />
                  </label>
                ))}
              </div>
              <div class="units-grid units-grid-2" style={{ marginTop: '8px' }}>
                <label class="unit-field">
                  <span>Цилиндров</span>
                  <input
                    type="number"
                    id="engineCylindersInput"
                    class="glass-input unit-select"
                    min="1"
                    max="16"
                    step="1"
                    value={String(eng.cylinders ?? 4)}
                    onChange={(e) => {
                      const c = Number.parseInt(e.currentTarget.value, 10);
                      setEngineParamsAction(host, {
                        cylinders: Number.isFinite(c) ? c : 4
                      });
                    }}
                  />
                </label>
                <label class="unit-field">
                  <span>Форсунка (см³/мин)</span>
                  <input
                    type="number"
                    id="engineInjectorFlowInput"
                    class="glass-input unit-select"
                    min="20"
                    max="2000"
                    step="5"
                    value={String(eng.injectorFlowCcMin ?? 150)}
                    onChange={(e) => {
                      const f = Number.parseFloat(e.currentTarget.value);
                      setEngineParamsAction(host, {
                        injectorFlowCcMin: Number.isFinite(f) ? f : 150
                      });
                    }}
                  />
                </label>
              </div>
              <div class="ve-map-footer">
                <label class="ve-toggle-label">
                  <input
                    type="checkbox"
                    checked={eng.detectFuelCut !== false}
                    onChange={(e) =>
                      setEngineParamsAction(host, {
                        detectFuelCut: e.currentTarget.checked
                      })
                    }
                  />
                  <span>Учитывать отсечку топлива при торможении двигателем</span>
                </label>
                <button
                  type="button"
                  class="glass-btn btn-glass-secondary btn-compact"
                  onClick={() =>
                    setEngineParamsAction(host, {
                      veMap: buildUniformVeMap(eng.volumetricEfficiency)
                    })
                  }
                >
                  Сбросить таблицу
                </button>
              </div>
            </div>
          </details>
        </div>

        <div class="profile-units-card profile-backup-card">
          <div class="profile-import-title">Резервная копия и перенос настроек</div>
          <p class="profile-import-hint">
            Сохраняет все раскладки панели, индикаторы, загруженные профили, настройки адаптера,
            единицы измерения и историю замеров в один файл.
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
                host.showToast('Файл резервной копии слишком большой (максимум 5 МБ)');
                input.value = '';
                return;
              }
              const reader = new FileReader();
              reader.onload = () => {
                const text = String(reader.result || '');
                void importSettingsBackupAction(host, text);
              };
              reader.onerror = () => {
                host.showToast('Не удалось прочитать выбранный файл резервной копии');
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
              Сохранить копию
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
  );
}

export function VehicleProfileModal({ host }: VehicleProfileModalProps) {
  const isOpen = isModalOpen('vehicleProfile');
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
      {isOpen ? <VehicleProfileModalContent host={host} /> : null}
    </div>
  );
}
