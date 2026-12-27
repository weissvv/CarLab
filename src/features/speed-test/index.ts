/**
 * Публичная точка входа вертикального среза «Замер динамики и торможения (SpeedTest)».
 */

export { SpeedTestModal } from './SpeedTestModal';
export {
  closeSpeedTestModal,
  feedSpeedTestSample,
  isSpeedTestActiveOrOpen,
  openSpeedTestModal,
  resetSpeedTestFeatureState,
  speedTestEngine,
  speedTestSnapshot
} from './store';
