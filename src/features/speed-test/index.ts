/**
 * Публичная точка входа вертикального среза «Замер динамики и торможения (SpeedTest)».
 */

export { SpeedTestModal } from './SpeedTestModal';
export {
  clearSpeedTestHistory,
  closeSpeedTestModal,
  feedSpeedTestSample,
  isSpeedTestActiveOrOpen,
  openSpeedTestModal,
  resetSpeedTestFeatureState,
  resetSpeedTestRun,
  setSpeedTestMode,
  speedTestEngine,
  speedTestSnapshot,
  toggleSpeedTestStart
} from './store';
