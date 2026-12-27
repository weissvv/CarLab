/**
 * Реактивный стор профилей автомобиля, импорта OBDb/Torque,
 * единиц измерения (`carlab_units_v1`) и параметров ДВС (`carlab_engine_params_v1`).
 */

import { batch, signal } from '@preact/signals';
import { UnitConverter } from '../../core/formula-engine';
import { normalizeFuelCalcConfig } from '../../core/fuel-calculator';
import { APP_VERSION, type EngineParams } from '../../core/session-types';
import type {
  AdapterDiagnosticsSummary,
  ProfileCategory,
  ProfileUiTab,
  UnitPreferences,
  VehicleProfile
} from '../../core/types';
import type { VehicleProfileManager } from '../../core/vehicle-profiles';
import { type AlertOptions, type ConfirmOptions, closeModal, openModal } from '../../state/modals';
import { activeProfile } from '../../state/session';
import {
  downloadSettingsBackupFile,
  exportSettingsBackup,
  parseSettingsBackup,
  restoreSettingsBackup
} from '../../storage/settings-backup';

export const ENGINE_PARAMS_STORAGE_KEY = 'carlab_engine_params_v1';

export interface ProfilesHost {
  getProfileManager(): VehicleProfileManager | null;
  isConnected(): boolean;
  getAdapterSummary(): AdapterDiagnosticsSummary | null;
  selectProfile(profileId: string): Promise<void>;
  onUnitsChanged(prefs: UnitPreferences): void;
  onEngineParamsChanged(params: EngineParams): void;
  onSettingsBackupRestored?(): Promise<void> | void;
  showToast(message: string, durationMs?: number): void;
  showConfirm?(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
}

export function loadEngineParams(): EngineParams {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(ENGINE_PARAMS_STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw) as Partial<EngineParams>;
        const norm = normalizeFuelCalcConfig({
          displacementL: p.displacementL,
          volumetricEfficiency: p.volumetricEfficiency,
          veMap: p.veMap,
          fuelType: p.fuelType,
          scheme: p.fuelCalcScheme,
          cylinders: p.cylinders,
          injectorFlowCcMin: p.injectorFlowCcMin,
          correctionFactor: p.correctionFactor,
          detectFuelCut: p.detectFuelCut
        });
        return {
          displacementL: norm.displacementL,
          volumetricEfficiency: norm.volumetricEfficiency,
          veMap: norm.veMap ? [...norm.veMap] : undefined,
          fuelType: norm.fuelType,
          fuelCalcScheme: norm.scheme,
          cylinders: norm.cylinders,
          injectorFlowCcMin: norm.injectorFlowCcMin,
          correctionFactor: norm.correctionFactor,
          detectFuelCut: norm.detectFuelCut
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  const def = normalizeFuelCalcConfig();
  return {
    displacementL: def.displacementL,
    volumetricEfficiency: def.volumetricEfficiency,
    veMap: def.veMap ? [...def.veMap] : undefined,
    fuelType: def.fuelType,
    fuelCalcScheme: def.scheme,
    cylinders: def.cylinders,
    injectorFlowCcMin: def.injectorFlowCcMin,
    correctionFactor: def.correctionFactor,
    detectFuelCut: def.detectFuelCut
  };
}

export function getProfileCategory(prof?: Partial<VehicleProfile> | null): ProfileCategory {
  if (!prof) return 'vaz';
  if (
    prof.category === 'vaz' ||
    prof.category === 'gaz' ||
    prof.category === 'foreign' ||
    prof.category === 'vag'
  ) {
    return prof.category;
  }
  if (prof.protocolType === 'mikas_kwp') return 'gaz';
  if (prof.protocolType === 'm73' || prof.protocolType === 'vaz_ext') return 'vaz';
  if (prof.protocolType === 'vag_tp20') return 'vag';
  return 'foreign';
}

export function getProfileUiTab(prof?: Partial<VehicleProfile> | null): ProfileUiTab {
  if (!prof) return 'domestic';
  if (prof.builtin === false) return 'custom';
  const cat = getProfileCategory(prof);
  if (cat === 'vaz' || cat === 'gaz') return 'domestic';
  return 'foreign';
}

export const selectedProfileCategory = signal<ProfileCategory>('vaz');
export const selectedProfileTab = signal<ProfileUiTab>('domestic');
export const selectedForeignBrand = signal<string>('all');
export const profileSearchQuery = signal<string>('');
export const loadingCatalogProfileId = signal<string | null>(null);
export const profilesVersion = signal<number>(0);
export const unitPreferences = signal<UnitPreferences>(UnitConverter.getPreferences());
export const engineParamsSignal = signal<EngineParams>(loadEngineParams());
export const profileImportName = signal<string>('');
export const profileImportText = signal<string>('');

export function openVehicleProfileModal(): void {
  batch(() => {
    selectedProfileCategory.value = getProfileCategory(activeProfile.value);
    selectedProfileTab.value = getProfileUiTab(activeProfile.value);
    selectedForeignBrand.value = 'all';
    profileSearchQuery.value = '';
    profilesVersion.value += 1;
  });
  openModal('vehicleProfile');
}

export function closeVehicleProfileModal(): void {
  closeModal('vehicleProfile');
}

export function setSelectedProfileCategory(cat: ProfileCategory): void {
  batch(() => {
    selectedProfileCategory.value = cat;
    selectedProfileTab.value = cat === 'vaz' || cat === 'gaz' ? 'domestic' : 'foreign';
  });
}

export function setSelectedProfileTab(tab: ProfileUiTab): void {
  batch(() => {
    selectedProfileTab.value = tab;
    if (tab === 'domestic') {
      if (selectedProfileCategory.value !== 'vaz' && selectedProfileCategory.value !== 'gaz') {
        selectedProfileCategory.value = 'vaz';
      }
    } else if (tab === 'foreign') {
      selectedProfileCategory.value = 'foreign';
    }
  });
}

export function setSelectedForeignBrand(brand: string): void {
  selectedForeignBrand.value = brand || 'all';
}

export function setProfileSearchQuery(query: string): void {
  profileSearchQuery.value = query;
}

export async function selectVehicleProfileAction(
  host: ProfilesHost,
  profileId: string
): Promise<void> {
  if (loadingCatalogProfileId.value) return;
  loadingCatalogProfileId.value = profileId;
  try {
    await host.selectProfile(profileId);
    profilesVersion.value += 1;
    closeVehicleProfileModal();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Не удалось загрузить профиль: ${msg}`, { title: 'Выбор автомобиля' });
  } finally {
    loadingCatalogProfileId.value = null;
  }
}

export async function deleteCustomProfileAction(
  host: ProfilesHost,
  profileId: string
): Promise<void> {
  const mgr = host.getProfileManager();
  if (!mgr) return;
  mgr.deleteCustomProfile(profileId);
  profilesVersion.value += 1;
  if (activeProfile.value.id === profileId) {
    await host.selectProfile('vaz_m73');
  }
  host.showToast('Профиль удалён');
}

export function importVehicleProfileAction(
  host: ProfilesHost,
  rawText: string,
  customName = ''
): void {
  const mgr = host.getProfileManager();
  if (!mgr) return;
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    host.showToast('Вставьте OBDb JSON или Torque CSV для импорта');
    return;
  }
  try {
    const imported =
      trimmed.startsWith('{') || trimmed.startsWith('[')
        ? mgr.importObdbJson(trimmed, customName)
        : mgr.importTorqueCsv(trimmed, customName);
    batch(() => {
      profileImportInputReset();
      selectedProfileTab.value = 'custom';
      profilesVersion.value += 1;
    });
    host.showToast(`Импортирован профиль: ${imported.name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(msg, { title: 'Ошибка импорта профиля' });
  }
}

function profileImportInputReset(): void {
  profileImportName.value = '';
  profileImportText.value = '';
}

export function setUnitPreferencesAction(
  host: ProfilesHost,
  next: Partial<UnitPreferences>
): UnitPreferences {
  const saved = UnitConverter.savePreferences({ ...unitPreferences.value, ...next });
  unitPreferences.value = saved;
  host.onUnitsChanged(saved);
  return saved;
}

export function setEngineParamsAction(
  host: ProfilesHost,
  next: Partial<EngineParams>
): EngineParams {
  const prev = engineParamsSignal.value;
  const veExplicit = next.veMap !== undefined;
  const veScalarChanged =
    next.volumetricEfficiency !== undefined &&
    next.volumetricEfficiency !== prev.volumetricEfficiency &&
    !veExplicit;
  const norm = normalizeFuelCalcConfig({
    displacementL: next.displacementL ?? prev.displacementL,
    volumetricEfficiency: next.volumetricEfficiency ?? prev.volumetricEfficiency,
    veMap: veExplicit ? next.veMap : veScalarChanged ? undefined : prev.veMap,
    fuelType: next.fuelType ?? prev.fuelType,
    scheme: next.fuelCalcScheme ?? prev.fuelCalcScheme,
    cylinders: next.cylinders ?? prev.cylinders,
    injectorFlowCcMin: next.injectorFlowCcMin ?? prev.injectorFlowCcMin,
    correctionFactor: next.correctionFactor ?? prev.correctionFactor,
    detectFuelCut: next.detectFuelCut ?? prev.detectFuelCut
  });
  const saved: EngineParams = {
    displacementL: norm.displacementL,
    volumetricEfficiency: norm.volumetricEfficiency,
    veMap: norm.veMap ? [...norm.veMap] : undefined,
    fuelType: norm.fuelType,
    fuelCalcScheme: norm.scheme,
    cylinders: norm.cylinders,
    injectorFlowCcMin: norm.injectorFlowCcMin,
    correctionFactor: norm.correctionFactor,
    detectFuelCut: norm.detectFuelCut
  };
  engineParamsSignal.value = saved;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ENGINE_PARAMS_STORAGE_KEY, JSON.stringify(saved));
    }
  } catch {
    // ignore
  }
  host.onEngineParamsChanged(saved);
  return saved;
}

export async function exportSettingsBackupAction(host: ProfilesHost): Promise<void> {
  try {
    const backup = exportSettingsBackup(undefined, APP_VERSION);
    const count = Object.keys(backup.entries).length;
    const res = await downloadSettingsBackupFile(backup);
    host.showToast(
      res.publicPath
        ? `Бэкап (${count} разделов) сохранён: ${res.publicPath}`
        : `Бэкап настроек экспортирован (${count} разделов)`,
      3500
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Не удалось экспортировать настройки: ${msg}`, {
      title: 'Резервная копия настроек'
    });
  }
}

export async function importSettingsBackupAction(
  host: ProfilesHost,
  rawText: string
): Promise<void> {
  let backup: ReturnType<typeof parseSettingsBackup>;
  try {
    backup = parseSettingsBackup(rawText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(msg, { title: 'Ошибка файла резервной копии' });
    return;
  }

  const keyCount = Object.keys(backup.entries).length;
  if (keyCount === 0) {
    host.showAlert('В выбранном файле не найдено поддерживаемых настроек CarLab.', {
      title: 'Резервная копия пуста'
    });
    return;
  }

  const dateLabel = backup.exportedAt ? backup.exportedAt.replace('T', ' ').slice(0, 16) : '—';
  if (typeof host.showConfirm === 'function') {
    const ok = await host.showConfirm(
      `Найдено разделов настроек: ${keyCount}\nДата копии: ${dateLabel}\n\nТекущие настройки, раскладки панели и загруженные профили будут заменены данными из файла. Продолжить?`,
      {
        title: 'Восстановление настроек',
        confirmText: 'Восстановить',
        cancelText: 'Отмена'
      }
    );
    if (!ok) return;
  }

  try {
    const res = restoreSettingsBackup(backup);
    batch(() => {
      unitPreferences.value = UnitConverter.getPreferences();
      engineParamsSignal.value = loadEngineParams();
      profilesVersion.value += 1;
    });
    if (typeof host.onSettingsBackupRestored === 'function') {
      await host.onSettingsBackupRestored();
    }
    host.showToast(`Настройки восстановлены (${res.restoredKeys.length} разделов)`, 3500);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка восстановления настроек: ${msg}`, {
      title: 'Резервная копия настроек'
    });
  }
}

export function resetProfilesFeatureState(): void {
  batch(() => {
    selectedProfileCategory.value = 'vaz';
    selectedProfileTab.value = 'domestic';
    selectedForeignBrand.value = 'all';
    profileSearchQuery.value = '';
    loadingCatalogProfileId.value = null;
    profilesVersion.value = 0;
    unitPreferences.value = UnitConverter.getPreferences();
    engineParamsSignal.value = loadEngineParams();
    profileImportName.value = '';
    profileImportText.value = '';
  });
}
