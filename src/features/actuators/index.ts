/**
 * Публичная точка входа вертикального среза «Исполнительные механизмы и управление М73».
 */

import { h, render } from 'preact';
import { ActuatorsTab, type ActuatorsTabProps } from './ActuatorsTab';
import {
  type ActuatorTestId,
  ALL_ACTUATOR_TEST_IDS,
  ALLOWED_ON_RUNNING_ENGINE,
  COIL_ACTUATOR_TESTS,
  type CoilActuatorTestId,
  type CompactActuatorDef,
  formatRegulatorValue,
  INJECTOR_ACTUATOR_TESTS,
  type InjectorActuatorTestId,
  REGULATOR_DEF_MAP,
  REGULATOR_DEFS,
  RELAY_ACTUATOR_TESTS,
  type RegulatorDef,
  type RegulatorKey,
  type RelayActuatorDef,
  type RelayActuatorTestId
} from './catalog';
import {
  type ActiveRegulatorState,
  type ActuatorsHost,
  type ActuatorsProtocolLike,
  activeRegulatorKey,
  actuatorsStore,
  adjustRegulatorAction,
  applyRegulatorAction,
  type RegulatorValues,
  regulatorValues,
  releaseRegulatorAction,
  resetActuatorsFeatureState,
  resetWithInitAction,
  runningActuatorTest,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  syncActiveRegulatorKey,
  testActuatorAction
} from './store';
import {
  createVibroTapController,
  isVibroTapValid,
  VIBRO_CLICK_DEDUP_MS,
  VIBRO_MAX_POINTER_DRIFT_PX,
  VIBRO_MAX_SCROLL_DELTA_PX,
  VIBRO_MAX_TAP_DURATION_MS,
  type VibroTapGeometry,
  type VibroTapHandlers
} from './vibroTap';

export interface MountedActuatorsFeature {
  unmount(): void;
}

export function mountActuatorsTab(
  container: HTMLElement | null | undefined,
  host: ActuatorsHost
): MountedActuatorsFeature {
  if (!container || typeof container.insertBefore !== 'function') {
    return { unmount() {} };
  }
  render(h(ActuatorsTab, { host }), container);
  return {
    unmount() {
      render(null, container);
    }
  };
}

export type {
  ActiveRegulatorState,
  ActuatorsHost,
  ActuatorsProtocolLike,
  ActuatorsTabProps,
  ActuatorTestId,
  CoilActuatorTestId,
  CompactActuatorDef,
  InjectorActuatorTestId,
  RegulatorDef,
  RegulatorKey,
  RegulatorValues,
  RelayActuatorDef,
  RelayActuatorTestId,
  VibroTapGeometry,
  VibroTapHandlers
};
export {
  ActuatorsTab,
  ALL_ACTUATOR_TEST_IDS,
  ALLOWED_ON_RUNNING_ENGINE,
  activeRegulatorKey,
  actuatorsStore,
  adjustRegulatorAction,
  applyRegulatorAction,
  COIL_ACTUATOR_TESTS,
  createVibroTapController,
  formatRegulatorValue,
  INJECTOR_ACTUATOR_TESTS,
  isVibroTapValid,
  REGULATOR_DEF_MAP,
  REGULATOR_DEFS,
  RELAY_ACTUATOR_TESTS,
  regulatorValues,
  releaseRegulatorAction,
  resetActuatorsFeatureState,
  resetWithInitAction,
  runningActuatorTest,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  syncActiveRegulatorKey,
  testActuatorAction,
  VIBRO_CLICK_DEDUP_MS,
  VIBRO_MAX_POINTER_DRIFT_PX,
  VIBRO_MAX_SCROLL_DELTA_PX,
  VIBRO_MAX_TAP_DURATION_MS
};
