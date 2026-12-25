/**
 * Реактивный стор профилей автомобиля, импорта OBDb/Torque,
 * единиц измерения (`carlab_units_v1`) и параметров ДВС (`carlab_engine_params_v1`).
 */

import { batch, signal } from '@preact/signals';
import { UnitConverter } from '../../core/formula-engine';
import type { EngineParams } from '../../core/session-types';
import type {
  ElmStateSummary,
  ProfileCategory,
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
  getAdapterSummary(): ElmStateSummary | null;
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
        return {
          displacementL: Number(p.displacementL) > 0 ? Number(p.displacementL) : 1.6,
          volumetricEfficiency:
            Number(p.volumetricEfficiency) > 0 ? Number(p.volumetricEfficiency) : 0.85
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { displacementL: 1.6, volumetricEfficiency: 0.85 };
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

export const selectedProfileCategory = signal<ProfileCategory>('vaz');
export const profilesVersion = signal<number>(0);
export const unitPreferences = signal<UnitPreferences>(UnitConverter.getPreferences());
export const engineParamsSignal = signal<EngineParams>(loadEngineParams());
export const profileImportName = signal<string>('');
export const profileImportText = signal<string>('');

export function openVehicleProfileModal(): void {
  selectedProfileCategory.value = getProfileCategory(activeProfile.value);
  profilesVersion.value += 1;
  openModal('vehicleProfile');
}

export function closeVehicleProfileModal(): void {
  closeModal('vehicleProfile');
}

export function setSelectedProfileCategory(cat: ProfileCategory): void {
  selectedProfileCategory.value = cat;
}

export async function selectVehicleProfileAction(
  host: ProfilesHost,
  profileId: string
): Promise<void> {
  await host.selectProfile(profileId);
  profilesVersion.value += 1;
  closeVehicleProfileModal();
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
  const d = Math.max(0.4, Math.min(12.0, Number(next.displacementL) || 1.6));
  const v = Math.max(0.3, Math.min(1.5, Number(next.volumetricEfficiency) || 0.85));
  const saved: EngineParams = { displacementL: d, volumetricEfficiency: v };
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
    const backup = exportSettingsBackup();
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
    profilesVersion.value = 0;
    unitPreferences.value = UnitConverter.getPreferences();
    engineParamsSignal.value = loadEngineParams();
    profileImportName.value = '';
    profileImportText.value = '';
  });
}
