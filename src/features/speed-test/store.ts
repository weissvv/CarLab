/**
 * Реактивный стор модуля замера динамики и торможения на базе `SpeedTestEngine`.
 * Сохраняет историю замеров в `carlab_speedtest_history_v1`.
 */

import { signal } from '@preact/signals';
import { SpeedTestEngine, type SpeedTestMode, type SpeedTestSnapshot } from '../../core/speed-test';
import { registerLazyFeatureHooks } from '../../state/feature-hooks';
import { closeModal, isModalOpen, openModal } from '../../state/modals';

export const speedTestEngine = new SpeedTestEngine();
export const speedTestSnapshot = signal<SpeedTestSnapshot>(speedTestEngine.getSnapshot());

function syncSnapshot(): SpeedTestSnapshot {
  const snap = speedTestEngine.getSnapshot();
  speedTestSnapshot.value = snap;
  return snap;
}

export function openSpeedTestModal(): void {
  syncSnapshot();
  openModal('speedTest');
}

export function closeSpeedTestModal(): void {
  closeModal('speedTest');
}

export function setSpeedTestMode(mode: SpeedTestMode): void {
  speedTestEngine.setMode(mode);
  syncSnapshot();
}

export function toggleSpeedTestStart(): void {
  if (speedTestEngine.isActive()) {
    speedTestEngine.stop();
  } else {
    speedTestEngine.arm();
  }
  syncSnapshot();
}

export function resetSpeedTestRun(): void {
  speedTestEngine.resetRun(true);
  syncSnapshot();
}

export function clearSpeedTestHistory(): void {
  speedTestEngine.clearHistory();
  syncSnapshot();
}

export function feedSpeedTestSample(speedKmh: number, nowMs?: number): SpeedTestSnapshot {
  const ts = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const snap = speedTestEngine.feedSample(speedKmh, ts);
  if (isModalOpen('speedTest') || speedTestEngine.isActive()) {
    speedTestSnapshot.value = snap;
  }
  return snap;
}

export function isSpeedTestActiveOrOpen(): boolean {
  return speedTestEngine.isActive() || isModalOpen('speedTest');
}

export function resetSpeedTestFeatureState(): void {
  speedTestEngine.resetRun(true);
  syncSnapshot();
}

registerLazyFeatureHooks({
  feedSpeedTestSample: (speedKmh) => {
    feedSpeedTestSample(speedKmh);
  },
  isSpeedTestActiveOrOpen,
  openSpeedTestModal,
  reloadSpeedTestFromStorage: () => {
    speedTestEngine.reloadFromStorage();
    syncSnapshot();
  },
  resetSpeedTestSession: resetSpeedTestFeatureState
});
