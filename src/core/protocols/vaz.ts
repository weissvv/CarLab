/**
 * VazExtendedProtocol & VazBodyScanner — поддержка массовых ЭБУ ВАЗ / LADA
 * (автоопределение по идентификатору прошивки, Январь 7.2, Bosch M7.9.7/M7.9.7+,
 * Итэлма М74 / М74 CAN, М75, М86, Bosch ME17.9.7) и диагностика кузовных блоков ВАЗ по K-Line
 * (ЭУР, АБС Bosch 8.0 / 8.1 / 9.0, SRS, Электропакет / ЦБКЭ).
 */

import type {
  DiscoveredEcu,
  DtcCode,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ReadinessResult,
  TelemetryData,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import { ItelmaM73Protocol } from './m73';
import { type EngineParamsInput, IsoTpParser, OBD2_DTC_DICTIONARY, Obd2Protocol } from './obd2';

export type VazBusKind = 'KLINE' | 'CAN' | 'CAN_OR_KLINE';
export type DetectedVazBus = 'KLINE' | 'CAN';

export interface VazEcuFamily {
  id: string;
  name: string;
  shortBadge: string;
  bus: VazBusKind;
  radr?: string;
  tadr?: string;
  txHeader?: string;
  rxHeader?: string;
  protocolCode: string;
  fwPatterns: RegExp[];
}

export interface VazBodyModule {
  id: string;
  name: string;
  group: string;
  bus: 'KLINE';
  radr: string;
  tadr: string;
  sds: string | null;
  tp: string;
  identCmd: string;
  dtcCmds: string[];
  clearCmds: string[];
}

export interface VazBodyScanResult {
  module: VazBodyModule;
  online: boolean;
  ident: string;
  dtcs: DtcCode[];
}

interface VazIdentResult {
  bus: DetectedVazBus;
  firmware: string;
  raw: string;
}

function _round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function _round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function _round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function _s8(b: number): number {
  return b > 127 ? b - 256 : b;
}
function _u16le(lo: number, hi: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}
function _u16be(hi: number, lo: number): number {
  return ((hi & 0xff) << 8) | (lo & 0xff);
}

function _cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/SEARCHING\.\.\./gi, '')
    .replace(/BUS\s*INIT:[^\r\n]*/gi, '')
    .replace(/OK|NO\s*DATA|ERROR|\?|>/gi, '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase();
}

function _hexToBytes(hex: string | null | undefined): Uint8Array {
  const clean = _cleanHex(hex);
  const len = clean.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function _bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let s = '';
  for (let i = start; i < Math.min(bytes.length, end); i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b);
  }
  return s.trim();
}

function _formatDtc2Bytes(b1: number, b2: number): string {
  const prefix = ['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = (b1 & 0x0f).toString(16);
  const d3 = ((b2 >> 4) & 0x0f).toString(16);
  const d4 = (b2 & 0x0f).toString(16);
  return `${prefix}${d1}${d2}${d3}${d4}`.toUpperCase();
}

// Декларативная таблица семейств ЭБУ ВАЗ/LADA и правил автоопределения по прошивке
export const VAZ_ECU_FAMILIES: Record<string, VazEcuFamily> = {
  vaz_m73: {
    id: 'vaz_m73',
    name: 'Итэлма / Автэл М73',
    shortBadge: 'М73',
    bus: 'KLINE',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/^[IA]3(03|08|17|27|73)/i, /M73/i]
  },
  vaz_j72: {
    id: 'vaz_j72',
    name: 'Январь 7.2',
    shortBadge: 'Я7.2',
    bus: 'KLINE',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/^[IA]2(01|03|04|05|26)/i, /J72/i, /JANVAR\s*7\.2/i]
  },
  vaz_b797: {
    id: 'vaz_b797',
    name: 'Bosch M7.9.7 / M7.9.7+',
    shortBadge: 'B797',
    bus: 'KLINE',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/^B1(01|02|03|04|05|08|09|14|20|22|26|3K|73|74)/i, /^22Y[BC]/i, /M7\.9\.7/i]
  },
  vaz_m74: {
    id: 'vaz_m74',
    name: 'Итэлма М74 (K-Line)',
    shortBadge: 'М74',
    bus: 'KLINE',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/^I4(14|44|84)(?!G)/i, /M74K/i]
  },
  vaz_m74_can: {
    id: 'vaz_m74_can',
    name: 'Итэлма М74 CAN',
    shortBadge: 'М74C',
    bus: 'CAN',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/^I4(29|44G|45|64|74|75|84G)/i, /M74\.5/i, /M74C/i]
  },
  vaz_m75: {
    id: 'vaz_m75',
    name: 'Итэлма М75',
    shortBadge: 'М75',
    bus: 'CAN_OR_KLINE',
    radr: '10',
    tadr: 'F1',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/^I(574|614|674)/i, /M75/i]
  },
  vaz_m86: {
    id: 'vaz_m86',
    name: 'Итэлма М86 (CAN)',
    shortBadge: 'М86',
    bus: 'CAN',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/^I7(35|45|55|65|66|75|85|86)/i, /M86/i]
  },
  vaz_me1797: {
    id: 'vaz_me1797',
    name: 'Bosch ME17.9.7 / ME17.9.71',
    shortBadge: 'ME17',
    bus: 'CAN_OR_KLINE',
    radr: '10',
    tadr: 'F1',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '5',
    fwPatterns: [/^B5(14|64|74|75|76)/i, /^10375/i, /^10SW/i, /ME17\.9\.7/i]
  }
};

// Кузовные блоки ВАЗ/LADA по K-Line (адреса сверены со стандартной схемой ISO 14230-4 ВАЗ)
export const VAZ_BODY_MODULES: VazBodyModule[] = [
  {
    id: 'eps_30',
    name: 'ЭУР (КЭМЗ / Автэл / Север / Авиаагрегат 3)',
    group: 'ЭУР',
    bus: 'KLINE',
    radr: '30',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2180',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14']
  },
  {
    id: 'eps_60',
    name: 'ЭУР (Авиаагрегат 6)',
    group: 'ЭУР',
    bus: 'KLINE',
    radr: '60',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2180',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14']
  },
  {
    id: 'eps_04',
    name: 'ЭУР (Mando)',
    group: 'ЭУР',
    bus: 'KLINE',
    radr: '04',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2191',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14']
  },
  {
    id: 'abs_b80',
    name: 'АБС Bosch 8.0',
    group: 'АБС',
    bus: 'KLINE',
    radr: '01',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14']
  },
  {
    id: 'abs_b81_90',
    name: 'АБС Bosch 8.1 / 9.0 (K-Line)',
    group: 'АБС',
    bus: 'KLINE',
    radr: '22',
    tadr: 'F1',
    sds: '1083',
    tp: '3E',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14']
  },
  {
    id: 'srs_acu3',
    name: 'SRS (Подушки безопасности Autoliv ACU3)',
    group: 'SRS',
    bus: 'KLINE',
    radr: '2C',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2180',
    dtcCmds: ['1800FF00', '17FF00'],
    clearCmds: ['14FF00', '14']
  },
  {
    id: 'bcm_41',
    name: 'Электропакет / ЦБКЭ (Норма / Люкс)',
    group: 'Электропакет',
    bus: 'KLINE',
    radr: '41',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14']
  }
];

// Словарь типовых кодов неисправностей кузовных блоков ВАЗ (ЭУР / АБС / SRS / ЦБКЭ)
export const VAZ_BODY_DTC_DICT: Record<string, string> = {
  C1001: 'ЭУР: Неисправность блока управления ЭУР',
  C1002: 'ЭУР: Отсутствует сигнал скорости автомобиля',
  C1003: 'ЭУР: Отсутствует сигнал оборотов двигателя',
  C1011: 'ЭУР: Цепь датчика крутящего момента (основной сигнал)',
  C1012: 'ЭУР: Цепь датчика крутящего момента (контрольный сигнал)',
  C1013: 'ЭУР: Недостоверный сигнал датчика момента',
  C1021: 'ЭУР: Напряжение бортовой сети ниже нормы',
  C1022: 'ЭУР: Напряжение бортовой сети выше нормы',
  C1041: 'ЭУР: Неисправность датчика положения ротора электродвигателя',
  C1050: 'ЭУР: Короткое замыкание / обрыв обмотки электродвигателя',
  C0035: 'АБС: Неисправность цепи датчика скорости переднего левого колеса',
  C0040: 'АБС: Неисправность цепи датчика скорости переднего правого колеса',
  C0045: 'АБС: Неисправность цепи датчика скорости заднего левого колеса',
  C0050: 'АБС: Неисправность цепи датчика скорости заднего правого колеса',
  C0110: 'АБС: Неисправность цепи электродвигателя возвратного насоса',
  C0121: 'АБС: Неисправность реле электромагнитных клапанов',
  C0550: 'АБС: Внутренняя неисправность электронного блока управления',
  B0001: 'SRS: Цепь пиропатрона подушки безопасности водителя (высокое/низкое сопр.)',
  B0002: 'SRS: Цепь пиропатрона подушки безопасности пассажира',
  B0010: 'SRS: Цепь преднатяжителя ремня безопасности водителя',
  B0011: 'SRS: Цепь преднатяжителя ремня безопасности пассажира',
  B1000: 'SRS / ЦБКЭ: Внутренняя ошибка блока управления',
  B1001: 'ЦБКЭ: Низкое напряжение питания блока',
  B1002: 'ЦБКЭ: Высокое напряжение питания блока',
  B1010: 'ЦБКЭ: Неисправность цепи управления приводами замков дверей',
  B1015: 'ЦБКЭ: Неисправность цепи стеклоподъёмников'
};

export function detectVazFamilyByFirmware(
  fwString: string | null | undefined,
  busHint: DetectedVazBus = 'KLINE'
): VazEcuFamily | null {
  const text = String(fwString || '')
    .trim()
    .toUpperCase();
  if (!text) return null;
  for (const fam of Object.values(VAZ_ECU_FAMILIES)) {
    if (fam.fwPatterns.some((re) => re.test(text))) {
      if (fam.id === 'vaz_m74' && busHint === 'CAN') {
        return VAZ_ECU_FAMILIES.vaz_m74_can;
      }
      return fam;
    }
  }
  return null;
}

function _extractKwpPayload(
  rawResp: string | null | undefined,
  positiveSidByte: number
): Uint8Array | null {
  const clean = _cleanHex(rawResp);
  if (!clean || clean.length < 4) return null;
  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  // Ищем SID строго по чётным границам байтов, чтобы шум/префикс на нечётном смещении не давал ложный null
  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      return _hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

function _parseKwpDtcs(
  rawResp: string | null | undefined,
  ecuName: string,
  lookupFn: (code: string) => string
): DtcCode[] {
  const bytes = _extractKwpPayload(rawResp, 0x58) || _extractKwpPayload(rawResp, 0x57);
  if (!bytes || bytes.length < 2) return [];
  const count = bytes[1];
  const dtcs: DtcCode[] = [];
  // Формат KWP2000 58 <count> [HI LO STATUS] × count
  for (let i = 2; i + 2 < bytes.length && dtcs.length < Math.max(count, 16); i += 3) {
    const b1 = bytes[i];
    const b2 = bytes[i + 1];
    const st = bytes[i + 2];
    if (b1 === 0 && b2 === 0) continue;
    const code = _formatDtc2Bytes(b1, b2);
    const isActive = (st & 0x60) !== 0 || (st & 0x01) !== 0;
    dtcs.push({
      code,
      desc: lookupFn(code),
      ecu: ecuName,
      statusByte: st,
      isActive,
      statusText: isActive ? 'Текущая (KWP)' : 'Сохранённая (KWP)'
    });
  }
  // Если формат 2-байтный (без statusByte, например 57 <cnt> [HI LO])
  if (dtcs.length === 0 && count > 0 && bytes.length >= 2 + count * 2) {
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      if (b1 === 0 && b2 === 0) continue;
      const code = _formatDtc2Bytes(b1, b2);
      dtcs.push({
        code,
        desc: lookupFn(code),
        ecu: ecuName,
        statusByte: 0x40,
        isActive: true,
        statusText: 'Сохранённая (KWP)'
      });
    }
  }
  return dtcs;
}

/**
 * Парсеры кадра KWP2000 21 01 для массовых K-Line ЭБУ ВАЗ (Январь 7.2, Bosch M7.9.7+, М74/М75/ME17.9.7).
 */
export const VazFrameParsers = {
  parseJ72Frame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 34 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    d.temp = _round1(b[10] - 40);
    d.throttle = b[12];
    d.rpm = b[13] * 40;
    d.idleRpm = b[14] * 10;
    d.iacSteps = b[15];
    d.speed = b[17];
    d.voltage = _round2(5.2 + b[18] * 0.05);
    d.idleTarget = b[19] * 10;
    d.spark = _round1(_s8(b[23]) / 2);
    d.o2Volt = _round3((b[25] * 1.25) / 256);
    d.injTime = _round2(_u16le(b[26], b[27]) / 125);
    d.maf = _round1(_u16le(b[28], b[29]) / 10);
    d.cycleAir = _round1(_u16le(b[30], b[31]) / 6);
    d.fuelRate = _round2(_u16le(b[32], b[33]) / 50);
    if (b.length > 35) d.sparkRetard = _round1(b[35] * 0.5);
    if (b.length > 37) d.lambdaCorr = _round3((b[37] + 128) / 256);
    if (d.rpm > 100 && d.maf > 0) {
      d.enginePower = _round2(d.maf / 3.49);
      d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
      d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
    } else {
      d.enginePower = 0;
      d.engineTorque = 0;
      d.dutyCycle = 0;
    }
    if (d.flags) {
      const f1 = b[4] || 0;
      const f2 = b[5] || 0;
      d.flags.idle = (f1 & 0x01) !== 0;
      d.flags.fullLoad = (f1 & 0x02) !== 0;
      d.flags.fuelCut = (f1 & 0x04) !== 0;
      d.flags.lambda = (f1 & 0x08) !== 0;
      d.flags.knock = (f1 & 0x10) !== 0;
      d.flags.fuelPump = (f2 & 0x01) !== 0;
      d.flags.fan1 = (f2 & 0x02) !== 0;
      d.flags.mil = (f2 & 0x04) !== 0;
    }
    d.timestamp = Date.now();
    return d;
  },

  parseBosch797Frame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 36 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    d.dtcCount = b[2] || 0;
    // Bosch M7.9.7 / M7.9.7+ использует шкалы Bosch/М73: t = N*0.75 - 48, U = N*0.073765, speed = N*1.25
    d.temp = _round1(b[11] * 0.75 - 48);
    d.throttle = _round1(b[14]);
    d.rpm = b[15] * 40;
    d.idleRpm = b[16] * 10;
    d.iacSteps = b[17];
    d.speed = Math.round(b[20] * 1.25);
    d.voltage = _round2(b[21] * 0.073765);
    d.spark = _round1(_s8(b[26]) / 2);
    d.o2Volt = _round3((b[28] * 1.25) / 256);
    d.injTime = _round2(_u16be(b[29], b[30]) / 125);
    d.maf = _round1(_u16be(b[31], b[32]) / 10);
    d.cycleAir = _round1(_u16be(b[33], b[34]) / 6);
    if (b.length > 36) d.fuelRate = _round2(b[35] / 10);
    if (b.length > 38) d.intakeTemp = _round1(b[37] * 0.75 - 48);
    if (d.rpm > 100 && d.maf > 0) {
      d.enginePower = _round2(d.maf / 3.49);
      d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
      d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
      if (!d.fuelRate) d.fuelRate = _round2(d.maf / 10.95);
    } else {
      d.enginePower = 0;
      d.engineTorque = 0;
      d.dutyCycle = 0;
      if (!d.fuelRate) d.fuelRate = 0;
    }
    if (d.flags) {
      const f1 = b[4] || 0;
      const f2 = b[6] || 0;
      d.flags.idle = (f1 & 0x01) !== 0;
      d.flags.fullLoad = (f1 & 0x02) !== 0;
      d.flags.fuelCut = (f1 & 0x04) !== 0;
      d.flags.lambda = (f1 & 0x10) !== 0;
      d.flags.fuelPump = (f2 & 0x01) !== 0;
      d.flags.fan1 = (f2 & 0x02) !== 0;
      d.flags.fan2 = (f2 & 0x04) !== 0;
      d.flags.mil = (f2 & 0x08) !== 0;
    }
    d.timestamp = Date.now();
    return d;
  },

  parseM74KlineFrame2101(rawResp: string, target?: TelemetryData | null): TelemetryData | null {
    // M74 / M75 / ME17.9.7 K-Line 21 01 (64+ байт; при 74+ байтах совместим с картой М73/М74)
    const b = _extractKwpPayload(rawResp, 0x61);
    if (!b || b.length < 36 || b[1] !== 0x01) return null;
    const d = target || BaseProtocol.createEmptyData();
    d.dtcCount = b[2] || 0;
    d.temp = _round1(b[9] - 40);
    d.throttle = _round1((b[12] * 100) / 255);
    d.rpm = b[13] * 40;
    d.speed = b[17];
    d.voltage = _round2(5.2 + b[18] * 0.05);
    d.spark = _round1(_s8(b[22]) / 2);
    d.o2Volt = _round3((b[24] * 1.25) / 256);
    d.injTime = _round2(_u16be(b[25], b[26]) / 125);
    d.maf = _round1(_u16be(b[27], b[28]) / 10);
    d.cycleAir = _round1(_u16be(b[29], b[30]) / 6);
    d.fuelRate = _round2(_u16be(b[31], b[32]) / 50);
    if (b.length > 35) d.intakeTemp = _round1(b[34] - 40);
    if (d.rpm > 100 && d.maf > 0) {
      d.enginePower = _round2(d.maf / 3.49);
      d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
      d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
    } else {
      d.enginePower = 0;
      d.engineTorque = 0;
      d.dutyCycle = 0;
    }
    if (d.flags) {
      const f1 = b[4] || 0;
      const f2 = b[5] || 0;
      d.flags.idle = (f1 & 0x01) !== 0;
      d.flags.fullLoad = (f1 & 0x02) !== 0;
      d.flags.fuelCut = (f1 & 0x04) !== 0;
      d.flags.lambda = (f1 & 0x08) !== 0;
      d.flags.fuelPump = (f2 & 0x01) !== 0;
      d.flags.fan1 = (f2 & 0x02) !== 0;
      d.flags.fan2 = (f2 & 0x04) !== 0;
      d.flags.mil = (f2 & 0x08) !== 0;
    }
    d.timestamp = Date.now();
    return d;
  }
};

/**
 * Сканер и диагностика кузовных блоков ВАЗ по K-Line (ЭУР, АБС Bosch 8.0/8.1/9.0, SRS, Электропакет/ЦБКЭ).
 */
export const VazBodyScanner = {
  getModules(): VazBodyModule[] {
    return VAZ_BODY_MODULES.slice();
  },

  lookupDtc(code: string): string {
    if (VAZ_BODY_DTC_DICT[code]) return VAZ_BODY_DTC_DICT[code];
    if (OBD2_DTC_DICTIONARY[code]) return OBD2_DTC_DICTIONARY[code];
    if (ItelmaM73Protocol.DTC_DICTIONARY[code]) return ItelmaM73Protocol.DTC_DICTIONARY[code];
    return 'Диагностический код кузовного блока ВАЗ';
  },

  async _setKlineHeaderForCmd(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    cmdHex: string
  ): Promise<void> {
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmtByte = (0x80 | byteLen).toString(16).toUpperCase();
    await elm.send(`AT SH ${fmtByte} ${mod.radr} ${mod.tadr || 'F1'}`, 500).catch(() => '');
  },

  async _initKlineTarget(elm: ElmTransportLike, mod: VazBodyModule): Promise<boolean> {
    await elm.send('AT PC', 400).catch(() => {});
    for (const cmd of [
      'AT E0',
      'AT L0',
      'AT S0',
      'AT H0',
      'AT AL',
      'AT AT 0',
      'AT ST 40',
      'AT SP 5',
      `AT IIA ${mod.radr}`,
      `AT SH 81 ${mod.radr} ${mod.tadr || 'F1'}`
    ]) {
      await elm.send(cmd, 500).catch(() => '');
    }
    const fi = await elm.send('AT FI', 2200);
    const fiUp = String(fi || '').toUpperCase();
    if (!fiUp.includes('OK') || /ERROR|UNABLE|NO\s*DATA/i.test(fiUp)) {
      return false;
    }
    if (mod.sds) {
      await this._setKlineHeaderForCmd(elm, mod, mod.sds);
      await elm.send(mod.sds, 1000).catch(() => '');
    }
    return true;
  },

  async readBodyModuleDtc(elm: ElmTransportLike, moduleId: string): Promise<VazBodyScanResult> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок ВАЗ: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initKlineTarget(elm, mod);
    if (!alive) {
      await elm.send('AT PC', 400).catch(() => {});
      return { module: mod, online: false, ident: '', dtcs: [] };
    }

    try {
      let ident = '';
      if (mod.identCmd) {
        await this._setKlineHeaderForCmd(elm, mod, mod.identCmd);
        const rawId = await elm.send(mod.identCmd, 1200).catch(() => '');
        const b = _hexToBytes(rawId);
        if (b.length > 3 && b[0] !== 0x7f) {
          ident = _bytesToAscii(b, 2);
        }
      }

      let dtcs: DtcCode[] = [];
      for (const cmd of mod.dtcCmds) {
        await this._setKlineHeaderForCmd(elm, mod, cmd);
        const rawDtc = await elm.send(cmd, 1800).catch(() => '');
        const clean = _cleanHex(rawDtc);
        if (!clean || clean.startsWith('7F')) continue;
        dtcs = _parseKwpDtcs(rawDtc, mod.name, (c) => this.lookupDtc(c));
        break;
      }

      return { module: mod, online: true, ident, dtcs };
    } finally {
      await elm.send('AT PC', 400).catch(() => {});
    }
  },

  async clearBodyModuleDtc(elm: ElmTransportLike, moduleId: string): Promise<boolean> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок ВАЗ: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initKlineTarget(elm, mod);
    if (!alive) {
      await elm.send('AT PC', 400).catch(() => {});
      return false;
    }

    try {
      let ok = false;
      for (const cmd of mod.clearCmds) {
        await this._setKlineHeaderForCmd(elm, mod, cmd);
        const raw = await elm.send(cmd, 2000).catch(() => '');
        if (_extractKwpPayload(raw, 0x54) !== null) {
          ok = true;
          break;
        }
      }
      return ok;
    } finally {
      await elm.send('AT PC', 400).catch(() => {});
    }
  },

  async scanAllBodyModules(elm: ElmTransportLike): Promise<VazBodyScanResult[]> {
    const found: VazBodyScanResult[] = [];
    for (const mod of VAZ_BODY_MODULES) {
      try {
        const res = await this.readBodyModuleDtc(elm, mod.id);
        if (res.online) found.push(res);
      } catch {
        // ignore offline module error
      }
    }
    return found;
  }
};

/**
 * Универсальный протокол ЭБУ ВАЗ/LADA (автоопределение + K-Line Я7.2/B797/M74/M75/ME17.9.7 + CAN M74C/M86/M75/ME17).
 */
export class VazExtendedProtocol extends BaseProtocol {
  static VAZ_ECU_FAMILIES = VAZ_ECU_FAMILIES;
  static VAZ_BODY_MODULES = VAZ_BODY_MODULES;
  static detectVazFamilyByFirmware = detectVazFamilyByFirmware;
  static VazFrameParsers = VazFrameParsers;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  ecuFamily: string;
  detectedFamily: VazEcuFamily | null = null;
  detectedFirmware = '';
  detectedBus: DetectedVazBus = 'KLINE';
  _canDelegate: Obd2Protocol | null = null;
  _m73Parser: ItelmaM73Protocol | null = null;

  constructor(elm: ElmTransportLike, profile: Partial<VehicleProfile> | null = null) {
    super(elm, {
      id: profile?.id || 'vaz_auto',
      name: profile?.name || 'ВАЗ / LADA — Автоопределение ЭБУ'
    });
    this.profile = {
      id: profile?.id || 'vaz_auto',
      name: profile?.name || 'ВАЗ / LADA — Автоопределение ЭБУ',
      ecuFamily: profile?.ecuFamily || 'auto',
      ...profile
    };
    this.ecuFamily = this.profile.ecuFamily || 'auto';
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      obd2: true,
      vazBodyScan: true
    });
  }

  async _tryKlineIdent(): Promise<VazIdentResult | null> {
    for (const cmd of [
      'AT E0',
      'AT L0',
      'AT S0',
      'AT H0',
      'AT AL',
      'AT AT 0',
      'AT ST 40',
      'AT SP 5',
      'AT IIA 10',
      'AT SH 81 10 F1'
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    const fi = await this.elm.send('AT FI', 2200).catch(() => '');
    const fiUp = String(fi || '').toUpperCase();
    if (!fiUp.includes('OK') || /ERROR|UNABLE|NO\s*DATA/i.test(fiUp)) {
      return null;
    }
    for (const q of ['1A91', '1A9A', '1A80', '2180']) {
      const resp = await this.elm.send(q, 1200).catch(() => '');
      const b = _hexToBytes(resp);
      if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
        const ascii = _bytesToAscii(b, 2);
        if (ascii.length >= 3) {
          return { bus: 'KLINE', firmware: ascii, raw: resp };
        }
      }
    }
    return { bus: 'KLINE', firmware: '', raw: fi };
  }

  async _tryCanIdent(): Promise<VazIdentResult | null> {
    // Явная настройка CAN Flow Control ВАЗ (избавляет от проблем клонов ELM327 на М74 CAN / М86)
    for (const cmd of [
      'AT E0',
      'AT L0',
      'AT S0',
      'AT H1',
      'AT AL',
      'AT D0',
      'AT SP 6',
      'AT SH 7E0',
      'AT FCSH 7E0',
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CRA 7E8',
      'AT CAF 1'
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    for (const q of ['220091', '22009A', '0904']) {
      const resp = await this.elm.send(q, 1400).catch(() => '');
      if (!resp || /NO\s*DATA|ERROR|UNABLE|\?/i.test(resp)) continue;
      const map = IsoTpParser.parse(resp, 'CAN_11BIT', q.slice(0, 2));
      for (const bytes of map.values()) {
        if (bytes.length > 4 && (bytes[0] === 0x62 || bytes[0] === 0x49)) {
          const ascii = _bytesToAscii(bytes, 3);
          if (ascii.length >= 3) {
            return { bus: 'CAN', firmware: ascii, raw: resp };
          }
        }
      }
    }
    return null;
  }

  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this._canDelegate = null;
    this.detectedFamily = null;
    this.detectedFirmware = '';
    this.latestData = BaseProtocol.createEmptyData();

    await this.elm.send('AT Z', 1500).catch(() => {});
    await this.delay(100);

    const requested =
      this.ecuFamily && this.ecuFamily !== 'auto' ? VAZ_ECU_FAMILIES[this.ecuFamily] : null;

    if (requested && requested.bus === 'CAN') {
      const canId = await this._tryCanIdent();
      this.detectedFamily = requested;
      this.detectedBus = 'CAN';
      this.detectedFirmware = canId?.firmware || '';
    } else if (requested && requested.bus === 'KLINE') {
      const klId = await this._tryKlineIdent();
      if (!klId) throw new Error(`ЭБУ ${requested.name} не ответил по K-Line (AT FI)`);
      this.detectedFamily = requested;
      this.detectedBus = 'KLINE';
      this.detectedFirmware = klId.firmware || '';
    } else {
      // Автоопределение или CAN_OR_KLINE (М75 / ME17.9.7 / Авто ВАЗ)
      const preferCan = Boolean(requested && requested.protocolCode === '6');
      let ident = preferCan ? await this._tryCanIdent() : await this._tryKlineIdent();
      if (!ident) {
        ident = preferCan ? await this._tryKlineIdent() : await this._tryCanIdent();
      }
      if (!ident) {
        throw new Error(
          'ЭБУ ВАЗ/LADA не обнаружен ни по K-Line (10/F1), ни по CAN (7E0/7E8). Проверьте зажигание.'
        );
      }
      this.detectedBus = ident.bus;
      this.detectedFirmware = ident.firmware || '';
      this.detectedFamily =
        detectVazFamilyByFirmware(ident.firmware, ident.bus) ||
        requested ||
        (ident.bus === 'CAN' ? VAZ_ECU_FAMILIES.vaz_m86 : VAZ_ECU_FAMILIES.vaz_m74);
    }

    // Для CAN-блоков ВАЗ (М74 CAN, М86, М75 CAN, ME17.9.7 CAN) поднимаем Obd2Protocol поверх CAN 11-bit
    if (this.detectedBus === 'CAN') {
      this._canDelegate = new Obd2Protocol(this.elm, {
        id: this.detectedFamily.id,
        name: this.detectedFamily.name,
        protocolCode: '6',
        defaultHeader: '7E0',
        enableUdsScan: true,
        udsEcus: [
          { tx: '7E0', rx: '7E8', name: `Двигатель ВАЗ (${this.detectedFamily.name})` },
          { tx: '7E1', rx: '7E9', name: 'АКПП / АМТ ВАЗ' },
          { tx: '7E3', rx: '7EB', name: 'АБС Bosch 9.0 CAN' },
          { tx: '7E5', rx: '7ED', name: 'SRS Takata CAN' }
        ],
        customPids: this.profile.customPids || []
      });
      await this._canDelegate.initEcu();
      // Восстанавливаем явный Flow Control ВАЗ после AT Z / AT SP 6 внутри _canDelegate.initEcu()
      for (const fcCmd of ['AT D0', 'AT FCSH 7E0', 'AT FCSD 30 00 01', 'AT FCSM 1']) {
        await this.elm.send(fcCmd, 500).catch(() => '');
      }
      this.capabilities.freezeFrame = true;
      this.capabilities.readiness = true;
      this.capabilities.mode06 = true;
      this.capabilities.canScan = true;
      this.capabilities.udsScan = true;
    } else {
      this.capabilities.freezeFrame = false;
      this.capabilities.readiness = false;
      this.capabilities.mode06 = false;
      this.capabilities.canScan = false;
      this.capabilities.udsScan = false;
      // K-Line ускоренный тайминг
      await this.elm.send('AT AT 2', 500).catch(() => {});
      await this.elm.send('AT ST 19', 500).catch(() => {});
    }

    this.isInitialized = true;
    this.elm.log(
      'info',
      `ВАЗ ЭБУ определён: ${this.detectedFamily.name} [${this.detectedBus}] прошивка: ${this.detectedFirmware || '—'}`
    );
    return true;
  }

  setEngineParams(params: EngineParamsInput): void {
    if (this._canDelegate) {
      this._canDelegate.setEngineParams(params);
    }
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    if (this._canDelegate) return this._canDelegate.stopSession();
    if (this.elm?.isConnected) {
      await this.elm.send('AT PC', 400).catch(() => {});
    }
    return true;
  }

  async checkEcuAlive(): Promise<boolean> {
    if (this._canDelegate) return this._canDelegate.checkEcuAlive();
    try {
      const r = await this.elm.send('3E', 600);
      return _cleanHex(r).includes('7E');
    } catch {
      return false;
    }
  }

  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    if (this._canDelegate) {
      const d = await this._canDelegate.pollCycle(activeSensorIds);
      if (d) this.latestData = d;
      return d;
    }
    const raw = await this.elm.send('2101', 1200);
    const famId = this.detectedFamily?.id || this.ecuFamily;
    let parsed: TelemetryData | null = null;
    if (famId === 'vaz_j72') {
      parsed = VazFrameParsers.parseJ72Frame2101(raw, this.latestData);
    } else if (famId === 'vaz_b797') {
      parsed = VazFrameParsers.parseBosch797Frame2101(raw, this.latestData);
    } else if (famId === 'vaz_m73') {
      if (!this._m73Parser) {
        this._m73Parser = new ItelmaM73Protocol(this.elm);
      }
      parsed = this._m73Parser.parseFrame2101(raw);
      if (parsed) Object.assign(this.latestData, parsed);
    } else {
      parsed = VazFrameParsers.parseM74KlineFrame2101(raw, this.latestData);
    }
    return parsed ? this.latestData : null;
  }

  async restoreBusConfig(): Promise<boolean> {
    if (this._canDelegate) {
      return this._canDelegate.restoreBusConfig();
    }
    if (!this.elm?.isConnected) return false;
    await this.elm.send('AT H0', 500).catch(() => {});
    await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});
    await this.elm.send('AT AT 2', 500).catch(() => {});
    await this.elm.send('AT ST 19', 500).catch(() => {});
    return true;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    if (this._canDelegate) return this._canDelegate.readDtcCodes();
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send('AT SH 84 10 F1', 500).catch(() => {});
    try {
      const raw = await this.elm.send('1800FF00', 2200);
      const ecuLabel = this.detectedFamily?.name || 'ВАЗ ЭБУ';
      return _parseKwpDtcs(raw, ecuLabel, (c) => VazBodyScanner.lookupDtc(c));
    } finally {
      await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});
      await this.elm.send('AT AT 2', 500).catch(() => {});
      await this.elm.send('AT ST 19', 500).catch(() => {});
    }
  }

  async clearDtcCodes(): Promise<boolean> {
    if (this._canDelegate) return this._canDelegate.clearDtcCodes();
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send('AT SH 83 10 F1', 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 2500);
      return _extractKwpPayload(raw, 0x54) !== null;
    } finally {
      await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});
      await this.elm.send('AT AT 2', 500).catch(() => {});
      await this.elm.send('AT ST 19', 500).catch(() => {});
    }
  }

  async readEcuInfo(): Promise<EcuInfo> {
    if (this._canDelegate) {
      const info = await this._canDelegate.readEcuInfo();
      info.ecuName = this.detectedFamily?.name || info.ecuName;
      if (this.detectedFirmware && (!info.calibrationId || info.calibrationId === '—')) {
        info.calibrationId = this.detectedFirmware;
      }
      return info;
    }
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    return {
      protocol: this.detectedFamily?.name || this.profile.name,
      bus: this.detectedBus === 'CAN' ? 'CAN 11-bit (500 кбод)' : 'K-Line KWP2000 (Fast Init)',
      vin: '—',
      calibrationId: this.detectedFirmware || '—',
      ecuName: this.detectedFamily?.name || 'ВАЗ ЭБУ',
      adapter: st
    };
  }

  async readReadinessMonitors(): Promise<ReadinessResult> {
    if (this._canDelegate) return this._canDelegate.readReadinessMonitors();
    throw new Error('Мониторы готовности OBD-II (01 01) доступны для CAN-блоков ВАЗ');
  }

  async readMode06Tests(): Promise<Mode06TestResult[]> {
    if (this._canDelegate) return this._canDelegate.readMode06Tests();
    throw new Error('Тесты Mode 06 доступны для CAN-блоков ВАЗ');
  }

  async readFreezeFrame(): Promise<FreezeFrameResult> {
    if (this._canDelegate) return this._canDelegate.readFreezeFrame();
    throw new Error('Стоп-кадр OBD-II (Mode 02) доступен для CAN-блоков ВАЗ');
  }

  async scanSupportedEcus(): Promise<DiscoveredEcu[]> {
    if (this._canDelegate) return this._canDelegate.scanSupportedEcus();
    return [];
  }
}
