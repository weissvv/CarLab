/**
 * Агрегатор парсеров CAN UDS кадров ЭБУ ВАЗ (`VazCanFrameParsers`).
 */

import {
  detectMapFrom220001,
  parseFrame220001,
  parseFrame220002,
  parseFrame220003,
  parseFrame220005,
  parseFrame220007
} from './parsers-core';
import {
  parseFrame22000B,
  parseFrame22000CCng,
  parseFrame22200D,
  parseFrame220004Cng,
  parseFrame220004Me17,
  parseFrame220006Me17,
  parseM86ExtraDid,
  parseUdsDtcs5902
} from './parsers-ext';

export const VazCanFrameParsers = {
  detectMapFrom220001,
  parseFrame220001,
  parseFrame220002,
  parseFrame220003,
  parseFrame220005,
  parseFrame220007,
  parseFrame22000B,
  parseFrame220004Cng,
  parseFrame22000CCng,
  parseFrame220006Me17,
  parseFrame220004Me17,
  parseFrame22200D,
  parseM86ExtraDid,
  parseUdsDtcs5902
};
