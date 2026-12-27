/**
 * Фасад диагностики кузовных, шасси и трансмиссионных блоков ВАЗ / ГАЗ / УАЗ.
 * Реализация разнесена по доменам в `src/core/protocols/vaz-body/`.
 */

export { VazBodyFrameParsers } from './vaz-body/parsers';
export { VAZ_BODY_MODULES, VazBodyScanner } from './vaz-body/scanner';
export {
  type PrioraMdvState,
  VAZ_BODY_GROUPS,
  type VazBodyActuatorAction,
  type VazBodyActuatorRunOptions,
  type VazBodyActuatorRunResult,
  type VazBodyBrand,
  type VazBodyBus,
  type VazBodyBusFilter,
  type VazBodyDtcProtocol,
  type VazBodyGroup,
  type VazBodyLiveData,
  type VazBodyModule,
  type VazBodyParamGroup,
  type VazBodyParamItem,
  type VazBodyParserKind,
  type VazBodyScanResult
} from './vaz-body/types';
