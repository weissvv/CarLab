/**
 * Платформенные хранители активности для PWA и нативных сборок:
 *  - WakeLockManager (Screen Wake Lock API / нативный setKeepScreenOn)
 *  - BackgroundKeeper (Ambient Audio Session + Silent WAV/WebAudio для iOS WebKit PWA)
 *  - PwaUpdaterController (обёртка вокруг virtual:pwa-register)
 */

import type { BgKeeperAdapter, WakeLockAdapter } from '../../core/session-types';
import { M73Native } from '../../transports/native-bridge';

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(event: string, listener: () => void): void;
}

interface NavigatorWithAudioSession {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
  audioSession?: {
    type: string;
  };
}

interface WindowWithWebkitAudio {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

export class WakeLockManager implements WakeLockAdapter {
  wakeLock: WakeLockSentinelLike | null = null;
  isEnabled = false;

  async request(): Promise<void> {
    this.isEnabled = true;
    if (M73Native.isNative()) {
      await M73Native.setKeepScreenOn(true);
      return;
    }
    const nav =
      typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithAudioSession) : null;
    if (!nav?.wakeLock) return;
    try {
      if (this.wakeLock && !this.wakeLock.released) return;
      const lock = await nav.wakeLock.request('screen');
      if (!this.isEnabled) {
        await lock.release().catch(() => {});
        return;
      }
      this.wakeLock = lock;
      this.wakeLock.addEventListener('release', () => {
        if (this.wakeLock === lock) this.wakeLock = null;
      });
    } catch {
      // Игнорируем ограничения батареи или неактивного экрана
    }
  }

  async release(): Promise<void> {
    this.isEnabled = false;
    if (M73Native.isNative()) {
      await M73Native.setKeepScreenOn(false);
      return;
    }
    if (this.wakeLock) {
      await this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
  }

  async reapplyIfNeeded(): Promise<void> {
    if (M73Native.isNative()) {
      if (this.isEnabled) await this.request();
      return;
    }
    if (this.isEnabled && (!this.wakeLock || this.wakeLock.released)) {
      await this.request();
    }
  }
}

export class BackgroundKeeper implements BgKeeperAdapter {
  audioElement: HTMLAudioElement | null = null;
  audioCtx: AudioContext | null = null;
  bufferSource: AudioBufferSourceNode | null = null;
  isActive = false;
  private _blobUrl: string | null = null;

  private _initAmbientAudioSession(): void {
    const nav =
      typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithAudioSession) : null;
    if (nav && 'audioSession' in nav && nav.audioSession) {
      try {
        nav.audioSession.type = 'ambient';
      } catch {
        // ignore unsupported audioSession
      }
    }
  }

  private _createSilentAudioBlobUrl(): string {
    if (this._blobUrl) return this._blobUrl;
    const sampleRate = 8000;
    const durationSec = 2;
    const numSamples = sampleRate * durationSec;
    const buffer = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buffer);

    view.setUint32(0, 0x52494646, false);
    view.setUint32(4, 36 + numSamples, true);
    view.setUint32(8, 0x57415645, false);
    view.setUint32(12, 0x666d7420, false);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    view.setUint32(36, 0x64617461, false);
    view.setUint32(40, numSamples, true);

    const pcm = new Uint8Array(buffer, 44, numSamples);
    pcm.fill(128);

    const blob = new Blob([buffer], { type: 'audio/wav' });
    this._blobUrl = URL.createObjectURL(blob);
    return this._blobUrl;
  }

  start(): void {
    if (M73Native.isNative() || this.isActive) return;
    this.isActive = true;
    this._initAmbientAudioSession();

    try {
      const win =
        typeof window !== 'undefined' ? (window as unknown as WindowWithWebkitAudio) : null;
      const AudioContextClass = win?.AudioContext || win?.webkitAudioContext;
      if (AudioContextClass) {
        if (!this.audioCtx) {
          this.audioCtx = new AudioContextClass();
        }
        const ctx = this.audioCtx;
        if (ctx.state !== 'running') {
          ctx.resume().catch(() => {});
        }
        if (!this.bufferSource) {
          const silentBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
          this.bufferSource = ctx.createBufferSource();
          this.bufferSource.buffer = silentBuffer;
          this.bufferSource.loop = true;
          this.bufferSource.connect(ctx.destination);
          this.bufferSource.start();
        }
      }
    } catch {
      // ignore WebAudio restrictions
    }

    try {
      if (!this.audioElement && typeof Audio !== 'undefined') {
        this.audioElement = new Audio();
        this.audioElement.src = this._createSilentAudioBlobUrl();
        this.audioElement.loop = true;
        this.audioElement.volume = 0.01;
        this.audioElement.setAttribute('playsinline', '');
        this.audioElement.setAttribute('webkit-playsinline', '');
      }
      this.audioElement?.play().catch(() => {});
    } catch {
      // ignore HTML5 audio autoplay restrictions
    }
  }

  stop(): void {
    this.isActive = false;
    if (this.audioElement) {
      try {
        this.audioElement.pause();
      } catch {
        // ignore
      }
    }
    if (this.bufferSource) {
      try {
        this.bufferSource.stop();
        this.bufferSource.disconnect();
      } catch {
        // ignore
      }
      this.bufferSource = null;
    }
    if (this.audioCtx) {
      this.audioCtx.suspend().catch(() => {});
    }
  }

  resumeIfNeeded(): void {
    if (M73Native.isNative() || !this.isActive) return;
    this._initAmbientAudioSession();
    if (this.audioCtx && this.audioCtx.state !== 'running') {
      this.audioCtx.resume().catch(() => {});
    }
    if (this.audioElement?.paused) {
      this.audioElement.play().catch(() => {});
    }
  }
}

export type RegisterSwFn = (options: {
  immediate?: boolean;
  onNeedRefresh?: () => void;
  onNeedReload?: () => void;
  onOfflineReady?: () => void;
  onRegisteredSW?: (swUrl: string, reg?: ServiceWorkerRegistration) => void;
  onRegisterError?: (err: unknown) => void;
}) => (reloadPage?: boolean) => Promise<void>;
