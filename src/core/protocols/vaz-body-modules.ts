/**
 * Фасад диагностики кузовных, шасси и трансмиссионных блоков ВАЗ / LADA.
 * Реализация разнесена по доменам в `src/core/protocols/vaz-body/`.
 */

export { VazBodyFrameParsers } from './vaz-body/parsers';
export { VAZ_BODY_MODULES, VazBodyScanner } from './vaz-body/scanner';
export {
  type PrioraMdvState,
  VAZ_BODY_GROUPS,
  type VazBodyBus,
  type VazBodyBusFilter,
  type VazBodyGroup,
  type VazBodyLiveData,
  type VazBodyModule,
  type VazBodyParamItem,
  type VazBodyScanResult
} from './vaz-body/types';
