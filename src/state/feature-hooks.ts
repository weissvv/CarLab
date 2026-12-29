/**
 * Лёгкий реестр хуков лениво загружаемых вертикальных срезов.
 * Позволяет `app-runtime.ts` вызывать сбросы и подписки только для уже загруженных фич
 * без статического импорта их модулей (и их тяжёлых протокольных зависимостей) на старте.
 */

export interface LazyFeatureHooks {
  resetDtcFeatureState?: () => void;
  resetDtcErrorToIdle?: () => void;
  isBodyLiveSessionAcquired?: () => boolean;
  stopBodyLivePollAndWait?: () => Promise<void>;
  resetActuatorsFeatureState?: () => void;
  syncActiveRegulatorKey?: (key: string | null) => void;
  releaseRegulator?: (host: unknown, key: string) => Promise<void> | void;
  releaseRcoIfActive?: (host: unknown) => Promise<void> | void;
  resetPassportFeatureState?: () => void;
  feedSpeedTestSample?: (speedKmh: number) => void;
  isSpeedTestActiveOrOpen?: () => boolean;
  reloadSpeedTestFromStorage?: () => void;
  resetSpeedTestSession?: () => void;
  openVehicleProfileModal?: () => void;
  openSpeedTestModal?: () => void;
}

const hooks: LazyFeatureHooks = {};

export function registerLazyFeatureHooks(partial: Partial<LazyFeatureHooks>): void {
  Object.assign(hooks, partial);
}

export function getLazyFeatureHooks(): Readonly<LazyFeatureHooks> {
  return hooks;
}
