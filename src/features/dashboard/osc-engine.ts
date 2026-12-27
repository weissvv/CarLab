/**
 * Движок живого Canvas-осциллографа CarLab:
 *  - Управление каналами под активный профиль (М73 / ВАЗ K-Line / VAG / OBD-II / custom:*)
 *  - Адаптивный FPS: ~20 FPS на мини-плитке, 60 FPS в полноэкранном модале
 *  - Совместимые ключи localStorage: `carlab_osc_channel`, `carlab_osc_points`, `carlab_osc_autoscale`
 */

import { batch, computed, effect, signal, untracked } from '@preact/signals';
import { UnitConverter } from '../../core/formula-engine';
import { OSC_CHANNELS } from '../../core/sensors';
import type {
  OscChannelDefinition,
  TelemetryData,
  UnitPreferences,
  VehicleProfile
} from '../../core/types';
import { closeModal, isModalOpen, openModal } from '../../state/modals';
import { activeTab } from '../../state/session';
import {
  buildChannelsForProfile,
  computeOscHud,
  type OscHudValues,
  type OscProtocolHint,
  readStoredOscConfig,
  resolveOscTileColor
} from './osc-channels';
import { OscCanvasRenderer } from './osc-renderer';

export type { OscHudValues, OscProtocolHint } from './osc-channels';

export class OscilloscopeEngine {
  oscChannels: Record<string, OscChannelDefinition> = { ...OSC_CHANNELS };
  oscHistory: number[] = [];
  maxOscPoints: 45 | 90 | 180 = 90;
  isOscPaused = false;
  isOscAutoScale = true;
  oscChannel = 'o2Volt';
  _savedOscChannel = 'o2Volt';
  _lastPointTime = 0;
  _pointInterval = 120;
  _oscAnimId: number | null = null;
  lastOscRender = 0;

  private _tileCanvas: HTMLCanvasElement | null = null;
  private _tileCtx: CanvasRenderingContext2D | null = null;
  private _modalCanvas: HTMLCanvasElement | null = null;
  private _modalCtx: CanvasRenderingContext2D | null = null;
  private _renderer = new OscCanvasRenderer();
  private _getUnitPrefs: () => UnitPreferences;
  private _disposeModalEffect: (() => void) | null = null;
  private _wasModalOpen = false;

  readonly channelsSignal = signal<Record<string, OscChannelDefinition>>({ ...OSC_CHANNELS });
  readonly activeChannelIdSignal = signal<string>('o2Volt');
  readonly maxPointsSignal = signal<45 | 90 | 180>(90);
  readonly isPausedSignal = signal<boolean>(false);
  readonly isAutoScaleSignal = signal<boolean>(true);
  readonly hudSignal = signal<OscHudValues>({
    curr: '0.000',
    min: '0.000',
    max: '0.000',
    delta: '0.000',
    tileColor: ''
  });
  readonly unitVersionSignal = signal<number>(0);
  readonly isModalOpenSignal = computed<boolean>(() => isModalOpen('oscilloscope'));

  constructor(getUnitPrefs?: () => UnitPreferences) {
    this._getUnitPrefs = getUnitPrefs ?? (() => UnitConverter.getPreferences());
    const stored = readStoredOscConfig();
    this._savedOscChannel = stored.channel;
    this.oscChannel = this.oscChannels[stored.channel] ? stored.channel : 'o2Volt';
    this.maxOscPoints = stored.points;
    this.isOscAutoScale = stored.autoScale;
    this.activeChannelIdSignal.value = this.oscChannel;
    this.maxPointsSignal.value = this.maxOscPoints;
    this.isAutoScaleSignal.value = this.isOscAutoScale;
    this._resetHudDisplays();
    this._wasModalOpen = this.isModalOpenSignal.peek();
    this._disposeModalEffect = effect(() => {
      const open = this.isModalOpenSignal.value;
      const wasOpen = this._wasModalOpen;
      this._wasModalOpen = open;
      if (wasOpen && !open) {
        untracked(() => {
          this.drawOscilloscope();
        });
      }
    });
  }

  setUnitPrefsProvider(fn: () => UnitPreferences): void {
    this._getUnitPrefs = fn;
  }

  reloadFromStorage(): void {
    const stored = readStoredOscConfig();
    this._savedOscChannel = stored.channel;
    this.oscChannel = this.oscChannels[stored.channel] ? stored.channel : 'o2Volt';
    this.maxOscPoints = stored.points;
    this.isOscAutoScale = stored.autoScale;
    this.activeChannelIdSignal.value = this.oscChannel;
    this.maxPointsSignal.value = this.maxOscPoints;
    this.isAutoScaleSignal.value = this.isOscAutoScale;
    this.drawOscilloscope();
  }

  attachCanvas(role: 'tile' | 'modal', canvas: HTMLCanvasElement | null): void {
    if (role === 'tile') {
      this._tileCanvas = canvas;
      this._tileCtx = canvas ? canvas.getContext('2d') : null;
    } else {
      this._modalCanvas = canvas;
      this._modalCtx = canvas ? canvas.getContext('2d') : null;
    }
    this._renderer.resetRole(role);
    if (canvas) {
      this.drawOscilloscope();
    }
  }

  invalidateLayoutCache(): void {
    this._renderer.invalidateAll();
  }

  getActiveChannel(): OscChannelDefinition {
    return (
      this.oscChannels[this.oscChannel] ||
      this.oscChannels.rpm ||
      Object.values(this.oscChannels)[0] ||
      OSC_CHANNELS.rpm
    );
  }

  getDisplayUnit(ch: OscChannelDefinition): string {
    if (!ch?.unit) return '';
    return UnitConverter.getDisplayUnit(ch.unit, this._getUnitPrefs());
  }

  getDisplayDecimals(ch: OscChannelDefinition): number {
    if (!ch) return 2;
    return UnitConverter.getDisplayDecimals(ch.unit, ch.decimals, this._getUnitPrefs());
  }

  convertValue(ch: OscChannelDefinition, rawVal: number): number {
    return Number(UnitConverter.convertForDisplay(rawVal, ch.unit, this._getUnitPrefs()));
  }

  syncChannelsForProfile(
    profile?: Partial<VehicleProfile> | null,
    protocol?: OscProtocolHint | null
  ): void {
    const prevChannel = this.oscChannel;
    const nextChannels = buildChannelsForProfile(profile, protocol);

    this.oscChannels = nextChannels;
    if (this._savedOscChannel && this.oscChannels[this._savedOscChannel]) {
      this.oscChannel = this._savedOscChannel;
    }
    if (!this.oscChannels[this.oscChannel]) {
      this.oscChannel = this.oscChannels.rpm ? 'rpm' : Object.keys(this.oscChannels)[0];
    }

    const changed = this.oscChannel !== prevChannel;
    if (changed) {
      this.oscHistory = [];
      this._lastPointTime = 0;
    }

    batch(() => {
      this.channelsSignal.value = { ...nextChannels };
      this.activeChannelIdSignal.value = this.oscChannel;
    });

    if (changed) {
      this._resetHudDisplays();
      this.drawOscilloscope();
    }
  }

  setChannel(chId: string): void {
    if (!this.oscChannels[chId]) return;
    this.oscChannel = chId;
    this._savedOscChannel = chId;
    try {
      localStorage.setItem('carlab_osc_channel', chId);
    } catch {
      // ignore storage error
    }
    this.oscHistory = [];
    this._lastPointTime = 0;
    if (this.isOscPaused) this.togglePause();
    this.activeChannelIdSignal.value = chId;
    this._resetHudDisplays();
    this.drawOscilloscope();
  }

  setMaxPoints(pts: 45 | 90 | 180): void {
    if (pts !== 45 && pts !== 90 && pts !== 180) return;
    this.maxOscPoints = pts;
    this.maxPointsSignal.value = pts;
    try {
      localStorage.setItem('carlab_osc_points', String(pts));
    } catch {
      // ignore
    }
    while (this.oscHistory.length > this.maxOscPoints) this.oscHistory.shift();
    this._syncHudFromHistory();
    this.drawOscilloscope();
  }

  togglePause(): void {
    this.isOscPaused = !this.isOscPaused;
    if (!this.isOscPaused) {
      this._lastPointTime = 0;
    }
    this.isPausedSignal.value = this.isOscPaused;
    this.drawOscilloscope();
    if (!this.isOscPaused) {
      this.ensureOscLoop();
    }
  }

  clearHistory(): void {
    this.oscHistory = [];
    this._lastPointTime = 0;
    if (this.isOscPaused) this.togglePause();
    this._resetHudDisplays();
    this.drawOscilloscope();
  }

  clearHistoryOnUnitChange(): void {
    this.oscHistory = [];
    this._lastPointTime = 0;
    this.unitVersionSignal.value = this.unitVersionSignal.value + 1;
    this._resetHudDisplays();
    this.drawOscilloscope();
  }

  toggleAutoScale(): void {
    this.isOscAutoScale = !this.isOscAutoScale;
    this.isAutoScaleSignal.value = this.isOscAutoScale;
    try {
      localStorage.setItem('carlab_osc_autoscale', String(this.isOscAutoScale));
    } catch {
      // ignore
    }
    this.drawOscilloscope();
  }

  openModal(channelId?: string): void {
    if (channelId && this.oscChannels[channelId]) {
      this.setChannel(channelId);
    }
    openModal('oscilloscope');
    this.invalidateLayoutCache();
    this._syncHudFromHistory();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => this.drawOscilloscope());
    }
    setTimeout(() => {
      this.invalidateLayoutCache();
      this.drawOscilloscope();
    }, 60);
  }

  closeModal(): void {
    const wasOpen = this.isModalOpenSignal.peek();
    closeModal('oscilloscope');
    if (wasOpen && !this._disposeModalEffect) {
      this.drawOscilloscope();
    }
  }

  destroy(): void {
    this.stopOscLoop();
    if (this._disposeModalEffect) {
      this._disposeModalEffect();
      this._disposeModalEffect = null;
    }
    this._tileCanvas = null;
    this._tileCtx = null;
    this._modalCanvas = null;
    this._modalCtx = null;
  }

  feed(data: Partial<TelemetryData> & Record<string, unknown>): void {
    if (!data || this.isOscPaused) return;
    const ch = this.getActiveChannel();
    const rawVal = ch.extract(data);
    if (rawVal === undefined || rawVal === null) return;
    const numRaw = Number(rawVal);
    if (!Number.isFinite(numRaw)) return;
    const num = this.convertValue(ch, numRaw);
    if (!Number.isFinite(num)) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._lastPointTime > 0) {
      const delta = now - this._lastPointTime;
      this._pointInterval = Math.max(60, Math.min(600, delta));
    }
    this._lastPointTime = now;

    this.oscHistory.push(num);
    if (this.oscHistory.length > this.maxOscPoints) {
      this.oscHistory.shift();
    }

    const dec = this.getDisplayDecimals(ch);
    const sCur = num.toFixed(dec);
    const tileColor = resolveOscTileColor(this.oscChannel, num);

    if (this.isModalOpenSignal.value && this.oscHistory.length > 0) {
      this._commitHud(computeOscHud(this.oscHistory, this.oscChannel, dec));
    } else {
      const prev = this.hudSignal.value;
      if (prev.curr !== sCur || prev.tileColor !== tileColor) {
        this.hudSignal.value = { ...prev, curr: sCur, tileColor };
      }
    }

    this.ensureOscLoop();
  }

  ensureOscLoop(): void {
    if (this._oscAnimId !== null || typeof requestAnimationFrame !== 'function') return;
    const animate = (ts: number): void => {
      const isDashActive = activeTab.value === 'tab-dashboard';
      const isModalVisible = this.isModalOpenSignal.value;
      const hasVisibleCanvas =
        (isDashActive && Boolean(this._tileCanvas?.isConnected)) || isModalVisible;

      if (hasVisibleCanvas && this.oscHistory.length >= 2 && !this.isOscPaused) {
        const minFrameInterval = isModalVisible ? 16 : 50;
        const nowTs = ts || (typeof performance !== 'undefined' ? performance.now() : Date.now());
        if (!this.lastOscRender || nowTs - this.lastOscRender >= minFrameInterval) {
          this.lastOscRender = nowTs;
          this.drawOscilloscope();
        }
        if (this._lastPointTime <= 0) {
          this._oscAnimId = null;
          return;
        }
        const elapsed =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
          this._lastPointTime;
        const maxInterval = (this._pointInterval || 240) + 25;
        if (elapsed <= maxInterval) {
          this._oscAnimId = requestAnimationFrame(animate);
        } else {
          this._oscAnimId = null;
        }
      } else {
        this._oscAnimId = null;
      }
    };
    this._oscAnimId = requestAnimationFrame(animate);
  }

  stopOscLoop(): void {
    if (this._oscAnimId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._oscAnimId);
      }
      this._oscAnimId = null;
    }
  }

  drawOscilloscope(): void {
    const ch = this.getActiveChannel();
    const shared = {
      channel: ch,
      history: this.oscHistory,
      maxPoints: this.maxOscPoints,
      isPaused: this.isOscPaused,
      isAutoScale: this.isOscAutoScale,
      lastPointTime: this._lastPointTime,
      pointInterval: this._pointInterval,
      displayDecimals: this.getDisplayDecimals(ch),
      displayUnit: this.getDisplayUnit(ch),
      convertValue: (c: OscChannelDefinition, rawVal: number) => this.convertValue(c, rawVal)
    };
    if (
      !this.isModalOpenSignal.value &&
      activeTab.value === 'tab-dashboard' &&
      this._tileCanvas?.isConnected &&
      this._tileCtx
    ) {
      this._renderer.drawWave({
        ...shared,
        canvas: this._tileCanvas,
        ctx: this._tileCtx,
        isModal: false
      });
    }
    if (this.isModalOpenSignal.value && this._modalCanvas && this._modalCtx) {
      this._renderer.drawWave({
        ...shared,
        canvas: this._modalCanvas,
        ctx: this._modalCtx,
        isModal: true
      });
    }
  }

  private _commitHud(nextHud: OscHudValues): void {
    const prev = this.hudSignal.value;
    if (
      prev.curr !== nextHud.curr ||
      prev.min !== nextHud.min ||
      prev.max !== nextHud.max ||
      prev.delta !== nextHud.delta ||
      prev.tileColor !== nextHud.tileColor
    ) {
      this.hudSignal.value = nextHud;
    }
  }

  private _resetHudDisplays(): void {
    const zeroText = (0).toFixed(this.getDisplayDecimals(this.getActiveChannel()));
    this.hudSignal.value = {
      curr: zeroText,
      min: zeroText,
      max: zeroText,
      delta: zeroText,
      tileColor: ''
    };
  }

  private _syncHudFromHistory(): void {
    if (this.oscHistory.length === 0) {
      this._resetHudDisplays();
      return;
    }
    this._commitHud(
      computeOscHud(
        this.oscHistory,
        this.oscChannel,
        this.getDisplayDecimals(this.getActiveChannel())
      )
    );
  }
}

export const oscEngine = new OscilloscopeEngine();
