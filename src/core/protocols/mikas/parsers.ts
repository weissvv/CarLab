/**
 * Агрегатор парсеров кадров ЭБУ Микас (`MikasFrameParsers`).
 */

import { detectKwpSecurityAccessDenied } from './codec';
import {
  parseMikas11Frame2101,
  parseMikas11Frame2103,
  parseMikas103Frame2101,
  parseMikas103FrameAdc
} from './parsers-legacy';
import {
  parseMikas12Frame2103,
  parseMikas12Frame2104,
  parseMikas12Frame2107,
  parseMikas12Frame2109,
  parseMikas12GasData,
  parseMikas123Frame21E1,
  parseMikas123FrameAdc
} from './parsers-m12';

export const MikasFrameParsers = {
  parseMikas103Frame2101,
  parseMikas103FrameAdc,
  parseMikas11Frame2101,
  parseMikas11Frame2103,
  parseMikas12Frame2107,
  parseMikas12Frame2109,
  parseMikas12GasData,
  parseMikas12Frame2103,
  parseMikas12Frame2104,
  parseMikas123Frame21E1,
  parseMikas123FrameAdc,
  detectKwpSecurityAccessDenied
};

export {
  detectKwpSecurityAccessDenied,
  parseMikas11Frame2101,
  parseMikas11Frame2103,
  parseMikas12Frame2103,
  parseMikas12Frame2104,
  parseMikas12Frame2107,
  parseMikas12Frame2109,
  parseMikas12GasData,
  parseMikas103Frame2101,
  parseMikas103FrameAdc,
  parseMikas123Frame21E1,
  parseMikas123FrameAdc
};
