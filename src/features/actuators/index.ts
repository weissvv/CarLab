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
  CYLINDER_BALANCE_HOLD_MS,
  CYLINDER_BALANCE_MAX_RPM,
  CYLINDER_BALANCE_MAX_THROTTLE_PCT,
  CYLINDER_BALANCE_MIN_RPM,
  type CylinderBalanceSafetyCheck,
  type CylinderBalanceSafetySample,
  evaluateCylinderBalanceLiveAbort,
  evaluateCylinderBalanceSafety,
  type FamilyActuatorCatalog,
  formatDeltaRpm,
  formatRegulatorValue,
  getActuatorCatalogForFamily,
  INJECTOR_ACTUATOR_TESTS,
  INJECTOR_TEST_IDS,
  type InjectorActuatorTestId,
  isInjectorTestId,
  M7489_EXTRA_RELAY_TESTS,
  ME17_ADAPT_THROTTLE_TEST,
  PURGE_M7489_REGULATOR_DEF,
  REGULATOR_DEF_MAP,
  REGULATOR_DEFS,
  RELAY_ACTUATOR_TESTS,
  type RegulatorDef,
  type RegulatorKey,
  type RelayActuatorDef,
  type RelayActuatorTestId,
  THROTTLE_REGULATOR_DEF
} from './catalog';
import {
  type ActiveRegulatorState,
  type ActuatorsHost,
  type ActuatorsProtocolLike,
  activeRegulatorKey,
  actuatorsStore,
  adjustRegulatorAction,
  applyRegulatorAction,
  type CylinderBalanceResult,
  clearCylinderBalanceResultsAction,
  cylinderBalanceMode,
  cylinderBalanceResults,
  type RegulatorValues,
  regulatorValues,
  releaseRegulatorAction,
  resetActuatorsFeatureState,
  resetConfigurationAction,
  resetControllerAction,
  resetWithInitAction,
  runningActuatorTest,
  saveRegulatorToEepromAction,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  syncActiveRegulatorKey,
  testActuatorAction,
  toggleCylinderBalanceModeAction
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
  CylinderBalanceResult,
  CylinderBalanceSafetyCheck,
  CylinderBalanceSafetySample,
  FamilyActuatorCatalog,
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
  CYLINDER_BALANCE_HOLD_MS,
  CYLINDER_BALANCE_MAX_RPM,
  CYLINDER_BALANCE_MAX_THROTTLE_PCT,
  CYLINDER_BALANCE_MIN_RPM,
  clearCylinderBalanceResultsAction,
  createVibroTapController,
  cylinderBalanceMode,
  cylinderBalanceResults,
  evaluateCylinderBalanceLiveAbort,
  evaluateCylinderBalanceSafety,
  formatDeltaRpm,
  formatRegulatorValue,
  getActuatorCatalogForFamily,
  INJECTOR_ACTUATOR_TESTS,
  INJECTOR_TEST_IDS,
  isInjectorTestId,
  isVibroTapValid,
  M7489_EXTRA_RELAY_TESTS,
  ME17_ADAPT_THROTTLE_TEST,
  PURGE_M7489_REGULATOR_DEF,
  REGULATOR_DEF_MAP,
  REGULATOR_DEFS,
  RELAY_ACTUATOR_TESTS,
  regulatorValues,
  releaseRegulatorAction,
  resetActuatorsFeatureState,
  resetConfigurationAction,
  resetControllerAction,
  resetWithInitAction,
  runningActuatorTest,
  saveRegulatorToEepromAction,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  syncActiveRegulatorKey,
  THROTTLE_REGULATOR_DEF,
  testActuatorAction,
  toggleCylinderBalanceModeAction,
  VIBRO_CLICK_DEDUP_MS,
  VIBRO_MAX_POINTER_DRIFT_PX,
  VIBRO_MAX_SCROLL_DELTA_PX,
  VIBRO_MAX_TAP_DURATION_MS
};
