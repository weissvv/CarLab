/**
 * Единая точка входа слоя реактивного состояния CarLab (`src/state/`).
 */

import { modalsStore, resetModalsState } from './modals';
import { resetSessionState, sessionStore } from './session';
import { resetTelemetryState, telemetryStore } from './telemetry';

export * from './modals';
export * from './session';
export * from './telemetry';

export function resetAllState(): void {
  resetSessionState();
  resetTelemetryState();
  resetModalsState();
}

export const CarLabState = {
  session: sessionStore,
  telemetry: telemetryStore,
  modals: modalsStore,
  resetAll: resetAllState
};
