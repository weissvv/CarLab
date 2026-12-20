/**
 * Реактивный стор диагностической сессии CarLab (@preact/signals).
 * Управляет состоянием подключения, активным транспортом, профилем авто,
 * capabilities протокола, частотой опроса (Гц), статусным баннером и активной вкладкой.
 */

import { batch, computed, signal } from '@preact/signals';
import { createDefaultCapabilities } from '../core/protocols/base';
import type { ProtocolCapabilities, VehicleProfile } from '../core/types';

export type ConnectionState =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'paused_bg';

export type LinkHealth = 'ok' | 'ecu_silent' | 'adapter_silent';

export type ActiveTransport = 'ble' | 'spp' | 'wifi' | 'web-ble' | 'mock';

export type AppTabId = 'tab-dashboard' | 'tab-dtc' | 'tab-adc' | 'tab-actuators' | 'tab-terminal';

export type StatusBannerLevel = 'normal' | 'info' | 'warn' | 'danger';

export interface StatusBannerState {
  text: string;
  level: StatusBannerLevel;
  visible: boolean;
}

export interface SessionDeviceInfo {
  id?: string;
  name?: string | null;
  transport?: ActiveTransport;
}

export const DEFAULT_PROFILE: Readonly<VehicleProfile> = Object.freeze({
  id: 'vaz_m73',
  name: 'ВАЗ / LADA — Итэлма / Автэл М73',
  shortBadge: 'М73',
  protocolType: 'm73'
});

const KNOWN_TABS = new Set<string>([
  'tab-dashboard',
  'tab-dtc',
  'tab-adc',
  'tab-actuators',
  'tab-terminal'
]);

const BANNER_LEVELS = new Set<string>(['normal', 'info', 'warn', 'danger']);
const LINK_HEALTH_VALUES = new Set<string>(['ok', 'ecu_silent', 'adapter_silent']);

export const connectionState = signal<ConnectionState>('disconnected');
export const linkHealth = signal<LinkHealth>('ok');
export const activeTransport = signal<ActiveTransport>('web-ble');
export const connectedDevice = signal<SessionDeviceInfo | null>(null);
export const activeProfile = signal<VehicleProfile>({ ...DEFAULT_PROFILE });
export const capabilities = signal<ProtocolCapabilities>(createDefaultCapabilities());
export const pollHz = signal<number>(0);
export const statusBanner = signal<StatusBannerState>({
  text: 'Не подключено',
  level: 'normal',
  visible: false
});
export const activeTab = signal<AppTabId>('tab-dashboard');
export const isPolling = signal<boolean>(false);
export const isNativeApp = signal<boolean>(false);

export const isConnected = computed<boolean>(() => connectionState.value === 'connected');
export const isConnecting = computed<boolean>(
  () => connectionState.value === 'connecting' || connectionState.value === 'reconnecting'
);
export const isObd2Mode = computed<boolean>(() => Boolean(capabilities.value.obd2));
export const pollHzText = computed<string>(() => pollHz.value.toFixed(1));

export function resolveActiveTransport(
  nativeApp: boolean,
  transportType?: string | null
): ActiveTransport {
  const normalized = typeof transportType === 'string' ? transportType.toLowerCase() : '';
  if (normalized === 'mock') return 'mock';
  if (normalized === 'wifi') return 'wifi';
  if (normalized === 'spp') return 'spp';
  if (normalized === 'web-ble') return 'web-ble';
  if (normalized === 'ble') return nativeApp ? 'ble' : 'web-ble';
  return nativeApp ? 'ble' : 'web-ble';
}

function areCapabilitiesEqual(a: ProtocolCapabilities, b: ProtocolCapabilities): boolean {
  return (
    a.adc === b.adc &&
    a.actuators === b.actuators &&
    a.regulators === b.regulators &&
    a.resetWithInit === b.resetWithInit &&
    a.recorder2105 === b.recorder2105 &&
    a.freezeFrame === b.freezeFrame &&
    a.readiness === b.readiness &&
    a.mode06 === b.mode06 &&
    a.canScan === b.canScan &&
    a.obd2 === b.obd2 &&
    a.udsScan === b.udsScan &&
    a.vazBodyScan === b.vazBodyScan &&
    a.vagTp20 === b.vagTp20
  );
}

export function setPlatformContext(nativeApp: boolean, transportType?: string | null): void {
  batch(() => {
    isNativeApp.value = Boolean(nativeApp);
    activeTransport.value = resolveActiveTransport(Boolean(nativeApp), transportType);
  });
}

export function setActiveTransport(transport: ActiveTransport): void {
  activeTransport.value = transport;
}

export function setConnectionState(
  nextState: ConnectionState,
  device?: SessionDeviceInfo | null
): void {
  batch(() => {
    connectionState.value = nextState;
    if (device !== undefined) {
      connectedDevice.value = device;
    } else if (nextState === 'disconnected') {
      connectedDevice.value = null;
    }
    if (nextState === 'disconnected') {
      isPolling.value = false;
      pollHz.value = 0;
      linkHealth.value = 'ok';
    } else if (nextState === 'connecting') {
      linkHealth.value = 'ok';
    }
  });
}

export function setLinkHealth(next: LinkHealth | string): void {
  const safe: LinkHealth = LINK_HEALTH_VALUES.has(next) ? (next as LinkHealth) : 'ok';
  if (linkHealth.value !== safe) {
    linkHealth.value = safe;
  }
}

export function setCapabilities(caps?: Partial<ProtocolCapabilities> | null): void {
  const next = createDefaultCapabilities(caps || undefined);
  if (!areCapabilitiesEqual(capabilities.value, next)) {
    capabilities.value = next;
  }
}

export function setActiveProfile(
  profile?: VehicleProfile | null,
  caps?: Partial<ProtocolCapabilities> | null
): void {
  batch(() => {
    if (profile) {
      const prev = activeProfile.value;
      if (
        prev.id !== profile.id ||
        prev.name !== profile.name ||
        prev.shortBadge !== profile.shortBadge ||
        prev.protocolType !== profile.protocolType
      ) {
        activeProfile.value = { ...profile };
      }
    }
    if (caps !== undefined) {
      setCapabilities(caps);
    }
  });
}

export function setPollHz(hz: number): void {
  const numeric = Number(hz);
  const safe = Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 10) / 10 : 0;
  pollHz.value = safe;
}

export function setStatusBanner(text: string, level: StatusBannerLevel | string = 'normal'): void {
  const safeLevel: StatusBannerLevel = BANNER_LEVELS.has(level)
    ? (level as StatusBannerLevel)
    : 'normal';
  const safeText = String(text || '');
  const visible = safeLevel === 'warn' || safeLevel === 'info' || safeLevel === 'danger';
  const prev = statusBanner.value;
  if (prev.text === safeText && prev.level === safeLevel && prev.visible === visible) {
    return;
  }
  statusBanner.value = {
    text: safeText,
    level: safeLevel,
    visible
  };
}

export function setActiveTab(tabId: AppTabId | string): void {
  if (!KNOWN_TABS.has(tabId)) return;
  activeTab.value = tabId as AppTabId;
}

export function setIsPolling(polling: boolean): void {
  isPolling.value = Boolean(polling);
}

export function resetSessionState(): void {
  batch(() => {
    connectionState.value = 'disconnected';
    linkHealth.value = 'ok';
    activeTransport.value = isNativeApp.value ? 'ble' : 'web-ble';
    connectedDevice.value = null;
    activeProfile.value = { ...DEFAULT_PROFILE };
    capabilities.value = createDefaultCapabilities();
    pollHz.value = 0;
    statusBanner.value = {
      text: 'Не подключено',
      level: 'normal',
      visible: false
    };
    activeTab.value = 'tab-dashboard';
    isPolling.value = false;
  });
}

export const sessionStore = {
  connectionState,
  linkHealth,
  activeTransport,
  connectedDevice,
  activeProfile,
  capabilities,
  pollHz,
  statusBanner,
  activeTab,
  isPolling,
  isNativeApp,
  isConnected,
  isConnecting,
  isObd2Mode,
  pollHzText,
  resolveActiveTransport,
  setPlatformContext,
  setActiveTransport,
  setConnectionState,
  setLinkHealth,
  setCapabilities,
  setActiveProfile,
  setPollHz,
  setStatusBanner,
  setActiveTab,
  setIsPolling,
  resetSessionState
};
