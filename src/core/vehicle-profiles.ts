/**
 * VehicleProfileManager — управление встроенными и каталожными профилями автомобилей
 * (ВАЗ / LADA + иномарки OBD-II / CAN / UDS) и хранение активного профиля.
 */

import { BUILTIN_PROFILES } from './builtin-vehicle-profiles';
import { FormulaEngine } from './formula-engine';
import {
  buildCatalogStubProfile,
  getCachedCatalogProfile,
  getCatalogEntryById,
  getCatalogIndex,
  isCatalogProfileId,
  loadCatalogProfile,
  type ProfileCatalogIndexEntry
} from './profiles-catalog';
import type { BaseProtocol } from './protocols/base';
import { ItelmaM73Protocol, type M73ProtocolOptions } from './protocols/m73';
import type { CustomPidDef, ElmTransportLike, KeyValueStorage, VehicleProfile } from './types';

const STORAGE_ACTIVE_PROFILE = 'carlab_active_profile_id_v1';
const STORAGE_PROFILE_USER_PIDS = 'carlab_profile_user_pids_v1';

/** Совместимость со старыми объединёнными ID профилей ВАЗ из localStorage/бэкапов. */
const LEGACY_PROFILE_ID_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  vaz_j5: 'vaz_j5_e2',
  vaz_mp70: 'vaz_mp70_e2',
  vaz_b797: 'vaz_b797_e3',
  vaz_ems31xx: 'vaz_ems3120'
});

export const READ_ONLY_DIAG_SIDS: ReadonlySet<string> = new Set([
  '01',
  '02',
  '05',
  '06',
  '09',
  '1A',
  '21',
  '22',
  '23'
]);

export { BUILTIN_PROFILES };

export interface VehicleProfileManagerOptions {
  storage?: KeyValueStorage | null;
  storageProvider?: () => KeyValueStorage | null;
  m73Options?: M73ProtocolOptions | null;
}

function getGlobalStorage(): KeyValueStorage | null {
  const g = globalThis as { localStorage?: KeyValueStorage };
  return g.localStorage ?? null;
}

export class VehicleProfileManager {
  static BUILTIN_PROFILES = BUILTIN_PROFILES;

  userPidsByProfile: Record<string, CustomPidDef[]>;
  activeProfileId: string;
  private _storageProvider: () => KeyValueStorage | null;
  private _m73Options: M73ProtocolOptions | null;

  constructor(options: VehicleProfileManagerOptions | null = null) {
    if (options?.storageProvider) {
      this._storageProvider = options.storageProvider;
    } else if (options && 'storage' in options) {
      const fixed = options.storage ?? null;
      this._storageProvider = () => fixed;
    } else {
      this._storageProvider = getGlobalStorage;
    }
    this._m73Options = options?.m73Options ?? null;
    this.userPidsByProfile = this._loadUserPidsByProfile();
    this.activeProfileId = this._loadActiveProfileId();
  }

  private _getStorage(): KeyValueStorage | null {
    return this._storageProvider();
  }

  _loadActiveProfileId(): string {
    try {
      const storage = this._getStorage();
      if (storage) {
        const saved = storage.getItem(STORAGE_ACTIVE_PROFILE);
        if (saved) {
          const resolved = this.getProfileById(saved);
          if (resolved) return resolved.id;
        }
      }
    } catch {
      // ignore storage errors
    }
    return 'vaz_m73';
  }

  _loadUserPidsByProfile(): Record<string, CustomPidDef[]> {
    const out: Record<string, CustomPidDef[]> = Object.create(null);
    try {
      const storage = this._getStorage();
      if (!storage) return out;
      const raw = storage.getItem(STORAGE_PROFILE_USER_PIDS);
      if (!raw) return out;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
      for (const [profileId, list] of Object.entries(parsed as Record<string, unknown>)) {
        if (
          !profileId ||
          profileId === '__proto__' ||
          profileId === 'constructor' ||
          profileId === 'prototype' ||
          !Array.isArray(list)
        ) {
          continue;
        }
        const valid = list.filter(
          (item): item is CustomPidDef =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as CustomPidDef).id === 'string' &&
            typeof (item as CustomPidDef).title === 'string'
        );
        if (valid.length > 0) {
          out[profileId] = valid;
        }
      }
      return out;
    } catch {
      return out;
    }
  }

  _saveUserPidsByProfile(): void {
    const storage = this._getStorage();
    if (!storage) return;
    try {
      storage.setItem(STORAGE_PROFILE_USER_PIDS, JSON.stringify(this.userPidsByProfile));
    } catch (e) {
      const errObj = e as { name?: unknown; message?: unknown } | null;
      const msg =
        errObj?.name === 'QuotaExceededError'
          ? 'Недостаточно памяти localStorage для сохранения датчика профиля.'
          : `Не удалось сохранить датчик профиля: ${typeof errObj?.message === 'string' ? errObj.message : String(e)}`;
      throw new Error(msg);
    }
  }

  private _withMergedUserPids(profile: VehicleProfile): VehicleProfile {
    if (!profile.builtin) return profile;
    const extra = Object.hasOwn(this.userPidsByProfile, profile.id)
      ? this.userPidsByProfile[profile.id]
      : null;
    if (!extra || extra.length === 0) return profile;
    const merged: CustomPidDef[] = Array.isArray(profile.customPids)
      ? profile.customPids.map((p) => ({ ...p }))
      : [];
    for (const pid of extra) {
      const idx = merged.findIndex((p) => p.id === pid.id);
      if (idx >= 0) merged[idx] = { ...pid };
      else merged.push({ ...pid });
    }
    return {
      ...profile,
      customPids: merged
    };
  }

  reloadFromStorage(): VehicleProfile {
    this.userPidsByProfile = this._loadUserPidsByProfile();
    this.activeProfileId = this._loadActiveProfileId();
    return this.getActiveProfile();
  }

  getCatalogIndex(): readonly ProfileCatalogIndexEntry[] {
    return getCatalogIndex();
  }

  getAllProfiles(): VehicleProfile[] {
    return BUILTIN_PROFILES.map((p) => this._withMergedUserPids(p));
  }

  getProfileById(id: string): VehicleProfile | null {
    const canonicalId = Object.hasOwn(LEGACY_PROFILE_ID_ALIASES, id)
      ? LEGACY_PROFILE_ID_ALIASES[id]
      : id;
    const direct = this.getAllProfiles().find((p) => p.id === canonicalId);
    if (direct) return direct;
    const cachedCatalog = getCachedCatalogProfile(canonicalId);
    if (cachedCatalog) return this._withMergedUserPids(cachedCatalog);
    const catalogEntry = getCatalogEntryById(canonicalId);
    if (catalogEntry) return this._withMergedUserPids(buildCatalogStubProfile(catalogEntry));
    return null;
  }

  async loadProfileById(id: string): Promise<VehicleProfile | null> {
    if (isCatalogProfileId(id)) {
      const loaded = await loadCatalogProfile(id);
      if (loaded) return this._withMergedUserPids(loaded);
    }
    return this.getProfileById(id);
  }

  async ensureActiveProfileLoaded(): Promise<VehicleProfile> {
    const loaded = await this.loadProfileById(this.activeProfileId);
    return loaded || this.getActiveProfile();
  }

  getActiveProfile(): VehicleProfile {
    return (
      this.getProfileById(this.activeProfileId) ||
      this.getProfileById('vaz_m73') ||
      BUILTIN_PROFILES[0]
    );
  }

  setActiveProfileId(id: string): VehicleProfile | null {
    const found = this.getProfileById(id);
    if (!found) return null;
    this.activeProfileId = found.id;
    try {
      const storage = this._getStorage();
      if (storage) {
        storage.setItem(STORAGE_ACTIVE_PROFILE, found.id);
      }
    } catch {
      // ignore storage errors
    }
    return found;
  }

  /**
   * Добавляет или обновляет дополнительный PID (например, из бортового теста Mode 06)
   * в указанном встроенном или каталожном профиле.
   */
  addCustomPidToProfile(
    profileId: string,
    pid: CustomPidDef
  ): { profile: VehicleProfile; pid: CustomPidDef; alreadyExists: boolean } {
    const id = String(pid?.id || '').trim();
    const title = String(pid?.title || pid?.name || '').trim();
    if (!id || !title) {
      throw new Error('Некорректный пользовательский датчик: требуются id и title');
    }
    const cleanCmd = pid.cmd
      ? String(pid.cmd)
          .replace(/[^0-9A-Fa-f]/g, '')
          .toUpperCase()
      : '';
    if (cleanCmd) {
      if (cleanCmd.length < 4 || cleanCmd.length % 2 !== 0) {
        throw new Error(`Некорректная hex-команда датчика: ${cleanCmd}`);
      }
      const sid = cleanCmd.slice(0, 2);
      if (!READ_ONLY_DIAG_SIDS.has(sid)) {
        throw new Error(`Команда с SID 0x${sid} не входит в безопасный read-only список`);
      }
    }
    const formula =
      typeof pid.formula === 'string' && pid.formula.trim() ? pid.formula.trim() : null;
    if (formula) {
      new FormulaEngine().compile(formula);
    }
    if (!cleanCmd && !formula) {
      throw new Error('Датчик должен содержать команду OBD/UDS или вычисляемую формулу');
    }

    const cleanPid: CustomPidDef = {
      ...pid,
      id,
      title,
      shortTitle: String(pid.shortTitle || title),
      ...(cleanCmd ? { cmd: cleanCmd } : {}),
      ...(formula !== null ? { formula } : {})
    };

    const builtin =
      BUILTIN_PROFILES.find((p) => p.id === profileId) ||
      getCachedCatalogProfile(profileId) ||
      (getCatalogEntryById(profileId)
        ? buildCatalogStubProfile(getCatalogEntryById(profileId) as ProfileCatalogIndexEntry)
        : null);
    if (!builtin) {
      throw new Error(`Профиль "${profileId}" не найден`);
    }
    const prevList = Object.hasOwn(this.userPidsByProfile, builtin.id)
      ? this.userPidsByProfile[builtin.id].slice()
      : [];
    const nextList = prevList.slice();
    const pidIdx = nextList.findIndex((p) => p.id === cleanPid.id);
    const alreadyExists =
      pidIdx >= 0 || Boolean(builtin.customPids?.some((p) => p.id === cleanPid.id));
    if (pidIdx >= 0) nextList[pidIdx] = cleanPid;
    else nextList.push(cleanPid);

    this.userPidsByProfile[builtin.id] = nextList;
    try {
      this._saveUserPidsByProfile();
    } catch (err) {
      if (prevList.length > 0) this.userPidsByProfile[builtin.id] = prevList;
      else delete this.userPidsByProfile[builtin.id];
      throw err;
    }
    return {
      profile: this._withMergedUserPids(builtin),
      pid: cleanPid,
      alreadyExists
    };
  }

  addCustomPidToActiveProfile(pid: CustomPidDef): {
    profile: VehicleProfile;
    pid: CustomPidDef;
    alreadyExists: boolean;
  } {
    return this.addCustomPidToProfile(this.getActiveProfile().id, pid);
  }

  async createProtocolInstance(
    elm: ElmTransportLike,
    profile: Partial<VehicleProfile> | null = null
  ): Promise<BaseProtocol> {
    const target = profile || this.getActiveProfile();
    if (target.protocolType === 'm73') {
      return new ItelmaM73Protocol(elm, this._m73Options);
    }
    if (target.protocolType === 'vaz_ext') {
      const { VazExtendedProtocol } = await import('./protocols/vaz');
      return new VazExtendedProtocol(elm, target);
    }
    if (target.protocolType === 'vag_tp20') {
      const { VagTp20Protocol } = await import('./protocols/vag-tp20');
      return new VagTp20Protocol(elm, target);
    }
    const { Obd2Protocol } = await import('./protocols/obd2');
    return new Obd2Protocol(elm, target);
  }
}
