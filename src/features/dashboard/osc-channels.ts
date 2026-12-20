/**
 * Конфигурация и фильтрация каналов осциллографа под активный профиль автомобиля
 * и поддерживаемые PID ЭБУ (М73 / ВАЗ K-Line / VAG / OBD-II / custom:*).
 */

import { OSC_CHANNELS, resolveProfileGroup } from '../../core/sensors';
import type {
  CustomPidDef,
  ObdPidPredicate,
  OscChannelDefinition,
  VehicleProfile
} from '../../core/types';
import { CUSTOM_OSC_PALETTE } from './catalog';

export interface OscProtocolHint {
  isInitialized?: boolean;
  detectedFamily?: { id?: string } | null;
  detectedBus?: string;
  _canDelegate?: OscProtocolHint | null;
  supportedMode01Pids?: Set<string>;
  customPids?: CustomPidDef[];
}

export function getObdSource(proto?: OscProtocolHint | null): OscProtocolHint | null {
  if (!proto) return null;
  return proto._canDelegate || proto;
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
      if (channel === 'knockVolt') {
        channel = 'sparkRetard';
        localStorage.setItem('carlab_osc_channel', channel);
      } else if (!OSC_CHANNELS[channel] && !channel.startsWith('custom:')) {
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
    obdSrc?.isInitialized && obdSrc.supportedMode01Pids && obdSrc.supportedMode01Pids.size > 0
      ? (hex: string) => Boolean(obdSrc.supportedMode01Pids?.has(hex))
      : null;

  const nextChannels: Record<string, OscChannelDefinition> = {};

  for (const [id, ch] of Object.entries(OSC_CHANNELS)) {
    if (Array.isArray(ch.groups) && !ch.groups.includes(group)) continue;
    if (group === 'obd2' && hasPid && typeof ch.obdCheck === 'function' && !ch.obdCheck(hasPid)) {
      continue;
    }
    nextChannels[id] = ch;
  }

  if (group === 'obd2') {
    const customList = Array.isArray(obdSrc?.customPids)
      ? obdSrc.customPids
      : Array.isArray(profile?.customPids)
        ? profile.customPids
        : [];
    let colorIdx = 0;
    for (const cp of customList) {
      if (!cp?.id || cp.supported === false) continue;
      const key = `custom:${cp.id}`;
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
        groups: ['obd2'],
        extract: (d) =>
          d?.customSensors && d.customSensors[cid] !== undefined ? d.customSensors[cid] : null
      };
    }
  }

  if (Object.keys(nextChannels).length === 0) {
    nextChannels.rpm = OSC_CHANNELS.rpm;
  }

  return nextChannels;
}
