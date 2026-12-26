/**
 * Конфигурация и фильтрация каналов осциллографа под активный профиль автомобиля
 * и поддерживаемые PID ЭБУ (М73 / ВАЗ K-Line / VAG / OBD-II / custom:*).
 */

import { STANDARD_MODE01_PIDS } from '../../core/protocols/obd2-pid-catalog';
import {
  getActiveProtocolDelegate,
  getProtocolCustomPids,
  getProtocolExtraSensorIds,
  getSensorById,
  OSC_CHANNELS,
  type ProtocolHintSource,
  resolveProfileGroup
} from '../../core/sensors';
import type {
  CustomPidDef,
  EcuFlagKey,
  ObdPidPredicate,
  OscChannelDefinition,
  VehicleProfile
} from '../../core/types';
import { CUSTOM_OSC_PALETTE } from './catalog';

export interface OscProtocolHint extends ProtocolHintSource {
  isInitialized?: boolean;
  detectedFamily?: { id?: string } | null;
  detectedBus?: string;
  _canDelegate?: OscProtocolHint | null;
  _ems31xxDelegate?: OscProtocolHint | null;
  _legacyDelegate?: OscProtocolHint | null;
  _m73Delegate?: OscProtocolHint | null;
  nativeTelemetryActive?: boolean;
  telemetryMode?: string;
  variant?: string;
  supportedMode01Pids?: Set<string>;
  customPids?: readonly CustomPidDef[];
  getExtraSupportedSensorIds?: () => readonly string[];
  getExtraSupportedFlagKeys?: () => readonly EcuFlagKey[];
  getPollPresets?: () => readonly {
    id: string;
    label: string;
    shortLabel: string;
    description?: string;
  }[];
  getActivePollPreset?: () => string;
  setActivePollPreset?: (presetId: string) => boolean;
}

export function getObdSource(proto?: OscProtocolHint | null): OscProtocolHint | null {
  return getActiveProtocolDelegate(proto);
}

export function readStoredOscConfig(): {
  channel: string;
  points: 45 | 90 | 180;
  autoScale: boolean;
} {
  let channel = 'o2Volt';
  let points: 45 | 90 | 180 = 90;
  let autoScale = true;
  try {
    if (typeof localStorage !== 'undefined') {
      channel = localStorage.getItem('carlab_osc_channel') || 'o2Volt';
      if (!OSC_CHANNELS[channel] && !channel.startsWith('custom:') && !channel.startsWith('obd:')) {
        channel = 'o2Volt';
        localStorage.setItem('carlab_osc_channel', channel);
      }
      const parsedPts = Number.parseInt(localStorage.getItem('carlab_osc_points') || '90', 10);
      points = parsedPts === 45 || parsedPts === 90 || parsedPts === 180 ? parsedPts : 90;
      autoScale = localStorage.getItem('carlab_osc_autoscale') !== 'false';
    }
  } catch {
    // ignore storage errors
  }
  return { channel, points, autoScale };
}

export interface OscHudValues {
  curr: string;
  min: string;
  max: string;
  delta: string;
  tileColor: string;
}

export function resolveOscTileColor(oscChannel: string, val: number): string {
  if (oscChannel !== 'o2Volt') return 'var(--text-primary)';
  if (val >= 0.6) return 'var(--apple-green)';
  if (val <= 0.3) return 'var(--apple-blue)';
  return 'var(--text-primary)';
}

export function computeOscHud(
  history: readonly number[],
  oscChannel: string,
  dec: number
): OscHudValues {
  let minVal = history[0];
  let maxVal = history[0];
  for (let i = 1; i < history.length; i++) {
    const v = history[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const curVal = history[history.length - 1];
  return {
    curr: curVal.toFixed(dec),
    min: minVal.toFixed(dec),
    max: maxVal.toFixed(dec),
    delta: (maxVal - minVal).toFixed(dec),
    tileColor: resolveOscTileColor(oscChannel, curVal)
  };
}

export function buildChannelsForProfile(
  profile?: Partial<VehicleProfile> | null,
  protocol?: OscProtocolHint | null
): Record<string, OscChannelDefinition> {
  const group = resolveProfileGroup(profile, protocol);
  const obdSrc = group === 'obd2' ? getObdSource(protocol) : null;
  const hasPid: ObdPidPredicate extends (fn: infer F) => boolean ? F | null : never =
    group === 'obd2' &&
    obdSrc?.isInitialized &&
    obdSrc.supportedMode01Pids &&
    obdSrc.supportedMode01Pids.size > 0
      ? (hex: string) => Boolean(obdSrc.supportedMode01Pids?.has(hex))
      : null;

  const extraSensorIds = getProtocolExtraSensorIds(protocol);
  const extraOscChannelIds = new Set<string>();
  for (const sid of extraSensorIds) {
    extraOscChannelIds.add(sid);
    const def = getSensorById(sid);
    if (def?.osc?.channelId) {
      extraOscChannelIds.add(def.osc.channelId);
    }
  }

  const nextChannels: Record<string, OscChannelDefinition> = {};

  for (const [id, ch] of Object.entries(OSC_CHANNELS)) {
    const allowedByGroup = !Array.isArray(ch.groups) || ch.groups.includes(group);
    const allowedByExtra = extraOscChannelIds.has(id);
    if (!allowedByGroup && !allowedByExtra) continue;
    if (
      !allowedByExtra &&
      group === 'obd2' &&
      hasPid &&
      typeof ch.obdCheck === 'function' &&
      !ch.obdCheck(hasPid)
    ) {
      continue;
    }
    nextChannels[id] = ch;
  }

  let colorIdx = 0;

  if (group === 'obd2') {
    for (const p of STANDARD_MODE01_PIDS) {
      if (p.targetField) continue;
      if (hasPid && !hasPid(p.pid)) continue;
      const key = `obd:${p.id}`;
      if (nextChannels[key]) continue;
      const col = CUSTOM_OSC_PALETTE[colorIdx % CUSTOM_OSC_PALETTE.length];
      colorIdx += 1;
      const pidId = p.id;
      const pidHex = p.pid;
      nextChannels[key] = {
        id: key,
        title: p.title,
        shortTitle: p.title.slice(0, 14),
        unit: p.unit || '',
        decimals: Number.isFinite(p.decimals) ? Number(p.decimals) : 2,
        color: col,
        min: 0,
        max: 100,
        refLine: 0,
        refLabel: '',
        obdExtended: true,
        groups: ['obd2'],
        obdCheck: (fn) => fn(pidHex),
        extract: (d) =>
          d?.customSensors && d.customSensors[pidId] !== undefined ? d.customSensors[pidId] : null
      };
    }
  }

  const customList = getProtocolCustomPids(protocol, profile);
  for (const cp of customList) {
    if (!cp?.id || cp.supported === false) continue;
    const key = `custom:${cp.id}`;
    if (nextChannels[key]) continue;
    const col = CUSTOM_OSC_PALETTE[colorIdx % CUSTOM_OSC_PALETTE.length];
    colorIdx += 1;
    const cid = cp.id;
    nextChannels[key] = {
      id: key,
      title: cp.title || cp.shortTitle || cid,
      shortTitle: (cp.shortTitle || cp.title || cid).slice(0, 14),
      unit: cp.unit || '',
      decimals: Number.isFinite(cp.decimals) ? Number(cp.decimals) : 2,
      color: col,
      min: 0,
      max: 100,
      refLine: 0,
      refLabel: '',
      groups: [group],
      extract: (d) =>
        d?.customSensors && d.customSensors[cid] !== undefined ? d.customSensors[cid] : null
    };
  }

  if (Object.keys(nextChannels).length === 0) {
    nextChannels.rpm = OSC_CHANNELS.rpm;
  }

  return nextChannels;
}
