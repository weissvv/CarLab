/**
 * Единый декларативный реестр датчиков CarLab.
 * Содержит метаданные, поддерживаемые группы профилей, параметры осциллографа и CSV-заголовки
 * в одном источнике правды для протокольного слоя, UI и логгера.
 */

import {
  obdHasFuelPer100,
  obdHasFuelRate,
  obdHasMafOrSd,
  readNumField,
  SENSOR_DEFINITIONS
} from './sensor-definitions';
import type {
  CsvExtraColumnDef,
  CustomPidDef,
  EcuFlagKey,
  OscChannelDefinition,
  ProfileGroup,
  ProtocolSensorHints,
  SensorCategory,
  SensorDefinition,
  VagTp20MeasuringGroupSpec,
  VehicleProfile
} from './types';

export { obdHasFuelPer100, obdHasFuelRate, obdHasMafOrSd, SENSOR_DEFINITIONS };

export const SENSORS_BY_ID: ReadonlyMap<string, SensorDefinition> = new Map(
  SENSOR_DEFINITIONS.map((def) => [def.id, def])
);

export function getSensorById(id: string): SensorDefinition | null {
  return SENSORS_BY_ID.get(id) ?? null;
}

export function getSensorsForGroup(group: ProfileGroup): SensorDefinition[] {
  return SENSOR_DEFINITIONS.filter((def) => !def.groups || def.groups.includes(group));
}

export function getCsvHeaderForSensor(id: string): string | null {
  const def = SENSORS_BY_ID.get(id);
  return def?.csvHeader ?? null;
}

/**
 * Формирует словарь каналов осциллографа напрямую из декларативного реестра датчиков.
 */
export function buildOscChannelsMap(
  defs: readonly SensorDefinition[] = SENSOR_DEFINITIONS
): Record<string, OscChannelDefinition> {
  const out: Record<string, OscChannelDefinition> = {};
  for (const def of defs) {
    if (!def.osc) continue;
    const fieldName = def.field || def.id;
    const osc = def.osc;
    out[osc.channelId] = {
      id: osc.channelId,
      title: def.title,
      shortTitle: osc.shortTitle,
      unit: def.unit,
      decimals: def.decimals,
      color: osc.color,
      min: osc.min,
      max: osc.max,
      refLine: osc.refLine,
      refLabel: osc.refLabel,
      ...(osc.obdExtended ? { obdExtended: true } : {}),
      groups: def.groups ? [...def.groups] : ['m73', 'vaz_kline', 'vag', 'obd2'],
      ...(def.obdCheck ? { obdCheck: def.obdCheck } : {}),
      extract: osc.extract ?? ((d) => readNumField(d, fieldName))
    };
  }
  return out;
}

export const OSC_CHANNELS: Record<string, OscChannelDefinition> = buildOscChannelsMap();

/**
 * Расширенная схема CSV-колонок для OBD-II профилей (строится из единого реестра датчиков).
 */
export function getObdExtraCsvSchema(
  defs: readonly SensorDefinition[] = SENSOR_DEFINITIONS
): CsvExtraColumnDef[] {
  const schema: CsvExtraColumnDef[] = [];
  for (const def of defs) {
    if (!def.csvExtraObd) continue;
    schema.push({
      key: def.field || def.id,
      title: def.csvHeader || (def.unit ? `${def.title} (${def.unit})` : def.title),
      isCustom: false
    });
  }
  return schema;
}

export interface ProfileGroupProtocolHint {
  isInitialized?: boolean;
  detectedFamily?: { id?: string } | null;
  detectedBus?: string;
  _canDelegate?: unknown;
  _ems31xxDelegate?: unknown;
  _legacyDelegate?: unknown;
  _m73Delegate?: unknown;
  nativeUdsActive?: boolean;
}

export interface ProtocolHintSource extends ProfileGroupProtocolHint, ProtocolSensorHints {
  _canDelegate?: ProtocolHintSource | null;
  _ems31xxDelegate?: ProtocolHintSource | null;
  _legacyDelegate?: ProtocolHintSource | null;
  _m73Delegate?: ProtocolHintSource | null;
}

/**
 * Возвращает активный внутренний делегат протокола (EMS31xx / CAN UDS / Legacy K-Line / M73)
 * или сам протокол, если делегатов нет.
 */
export function getActiveProtocolDelegate<T extends ProtocolHintSource>(
  protocol?: T | null
): T | null {
  if (!protocol) return null;
  const delegate = (protocol._ems31xxDelegate ||
    protocol._canDelegate ||
    protocol._legacyDelegate ||
    protocol._m73Delegate) as T | null | undefined;
  return delegate || protocol;
}

/**
 * Строит список `CustomPidDef` из групп измерений VAG TP 2.0 (`vagMeasuringGroups`).
 */
export function buildVagMeasuringGroupCustomPids(
  groups?: readonly VagTp20MeasuringGroupSpec[] | null
): CustomPidDef[] {
  if (!Array.isArray(groups) || groups.length === 0) return [];
  const defs: CustomPidDef[] = [];
  for (const grp of groups) {
    if (!grp || !Array.isArray(grp.cells)) continue;
    const grpHex = (grp.group & 0xff).toString(16).toUpperCase().padStart(2, '0');
    for (const cell of grp.cells) {
      if (!cell?.id) continue;
      defs.push({
        id: cell.id,
        title: cell.title,
        shortTitle: cell.shortTitle || cell.title,
        cmd: `21${grpHex}`,
        unit: cell.unit || '',
        decimals: cell.decimals ?? 1,
        skipCyclesTarget: grp.skipCyclesTarget,
        targetField: cell.targetField ?? null,
        supported: true
      });
    }
  }
  return defs;
}

/**
 * Единообразно считывает список `customPids` с активного делегата, самого протокола или профиля.
 */
export function getProtocolCustomPids(
  protocol?: ProtocolHintSource | null,
  profile?: Partial<VehicleProfile> | null
): readonly CustomPidDef[] {
  const delegate = getActiveProtocolDelegate(protocol);
  if (Array.isArray(delegate?.customPids)) {
    return delegate.customPids;
  }
  if (delegate !== protocol && Array.isArray(protocol?.customPids)) {
    return protocol.customPids;
  }
  if (Array.isArray(profile?.customPids) && profile.customPids.length > 0) {
    return profile.customPids;
  }
  if (Array.isArray(profile?.vagMeasuringGroups) && profile.vagMeasuringGroups.length > 0) {
    return buildVagMeasuringGroupCustomPids(profile.vagMeasuringGroups);
  }
  if (Array.isArray(profile?.customPids)) {
    return profile.customPids;
  }
  return [];
}

/**
 * Собирает дополнительные стандартные ID датчиков (`SENSOR_DEFINITIONS` и `'misfires'`),
 * которые протокол или его активный делегат отдаёт сверх базовой `ProfileGroup`.
 */
export function getProtocolExtraSensorIds(
  protocol?: ProtocolHintSource | null
): ReadonlySet<string> {
  const out = new Set<string>();
  if (!protocol) return out;
  const delegate = getActiveProtocolDelegate(protocol);
  const sources = delegate && delegate !== protocol ? [delegate, protocol] : [protocol];
  for (const src of sources) {
    if (typeof src.getExtraSupportedSensorIds !== 'function') continue;
    const ids = src.getExtraSupportedSensorIds();
    if (!Array.isArray(ids)) continue;
    for (const id of ids) {
      if (typeof id === 'string' && id) out.add(id);
    }
  }
  return out;
}

/**
 * Собирает дополнительные ключи флагов (`EcuFlagKey`), которые протокол или его активный делегат
 * заполняет сверх базовой `ProfileGroup`.
 */
export function getProtocolExtraFlagKeys(
  protocol?: ProtocolHintSource | null
): ReadonlySet<EcuFlagKey> {
  const out = new Set<EcuFlagKey>();
  if (!protocol) return out;
  const delegate = getActiveProtocolDelegate(protocol);
  const sources = delegate && delegate !== protocol ? [delegate, protocol] : [protocol];
  for (const src of sources) {
    if (typeof src.getExtraSupportedFlagKeys !== 'function') continue;
    const keys = src.getExtraSupportedFlagKeys();
    if (!Array.isArray(keys)) continue;
    for (const key of keys) {
      if (key) out.add(key);
    }
  }
  return out;
}

export function resolveProfileGroup(
  profile?: Partial<VehicleProfile> | null,
  protocol?: ProfileGroupProtocolHint | null
): ProfileGroup {
  const pType = profile?.protocolType || 'm73';
  if (pType === 'm73') return 'm73';
  if (pType === 'vag_tp20') return 'vag';
  if (pType === 'mikas_kwp') return 'vaz_kline';
  if (pType === 'vaz_ext') {
    if (protocol?.isInitialized) {
      const famId = protocol.detectedFamily?.id;
      if (famId === 'vaz_m73' || famId === 'vaz_b797') return 'm73';
      const emsDelegate = protocol._ems31xxDelegate as
        | { telemetryMode?: string; detectedBus?: string }
        | null
        | undefined;
      if (emsDelegate) {
        return emsDelegate.telemetryMode === 'obd2_fallback' ? 'obd2' : 'vaz_kline';
      }
      const canDelegate = protocol._canDelegate as { nativeUdsActive?: boolean } | null | undefined;
      const isNativeCanUds = Boolean(protocol.nativeUdsActive || canDelegate?.nativeUdsActive);
      if (isNativeCanUds) return 'm73';
      if (protocol.detectedBus === 'CAN' || protocol._canDelegate) return 'obd2';
      return 'vaz_kline';
    }
    const fam = profile?.ecuFamily || 'auto';
    if (fam === 'vaz_b797') return 'm73';
    if (
      fam === 'vaz_m74_can' ||
      fam === 'vaz_m74_can_map' ||
      fam === 'vaz_m75' ||
      fam === 'vaz_m86' ||
      fam === 'vaz_ems31xx'
    ) {
      return 'obd2';
    }
    return 'vaz_kline';
  }
  return 'obd2';
}

/**
 * Реестр метаданных датчиков для активного профиля ЭБУ.
 */
export class SensorRegistry {
  private _byId = new Map<string, SensorDefinition>();

  constructor(defs: readonly SensorDefinition[] = []) {
    this.setDefinitions(defs);
  }

  setDefinitions(defs: readonly SensorDefinition[] | null | undefined): void {
    this._byId.clear();
    if (!Array.isArray(defs)) return;
    for (const d of defs) {
      if (d?.id) {
        this._byId.set(d.id, d);
      }
    }
  }

  register(def: SensorDefinition | null | undefined): void {
    if (def?.id) {
      this._byId.set(def.id, def);
    }
  }

  get(id: string): SensorDefinition | null {
    return this._byId.get(id) ?? null;
  }

  getAll(): SensorDefinition[] {
    return Array.from(this._byId.values());
  }

  getByCategory(category: SensorCategory): SensorDefinition[] {
    return this.getAll().filter((d) => d.category === category);
  }

  getByGroup(group: ProfileGroup): SensorDefinition[] {
    return this.getAll().filter((d) => !d.groups || d.groups.includes(group));
  }

  getOscChannels(): Record<string, OscChannelDefinition> {
    return buildOscChannelsMap(this.getAll());
  }

  getObdExtraCsvSchema(): CsvExtraColumnDef[] {
    return getObdExtraCsvSchema(this.getAll());
  }
}
