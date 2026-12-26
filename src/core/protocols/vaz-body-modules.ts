/**
 * Выделенный модуль диагностики кузовных, шасси и трансмиссионных блоков
 * ВАЗ / ГАЗ / УАЗ по K-Line (ISO 14230) и CAN 11-bit 500 кбод (ISO-TP / UDS / KWP-over-CAN):
 *  - АБС / ESP: Bosch 8.0/Largus (0x01), Bosch 5.3/8.0/8.1 (0x22), Bosch 9.0 K-Line (0x22),
 *    Bosch 9.0/9.1 CAN (7E3/7EB), АБС/ESP Vesta/XRay/Largus 2 (740/760)
 *  - SRS: Autoliv ACU3 (0x2C), Largus (0x2C), Takata CAN Granta/Kalina 2/Priora 2 (7E5/7ED),
 *    Takata / Vesta / XRay / Largus 2 CAN (752/772) — строго без ИМ по безопасности
 *  - КПП / Трансмиссия: АМТ ZF (7E1/7E9), АКПП Jatco AY-K3 (7E1/7E9)
 *  - ЭУР: КЭМЗ, Автэл, Север/ДААЗ, Авиаагрегат 3 (0x30), Авиаагрегат 6 (0x60), Mando (0x04),
 *    Vesta / XRay CAN (742/762)
 *  - Климат / САУО: 2110/Калина, Отопитель Приора, Panasonic, VIS/Halla (0xB1), Климат УАЗ до 2016 (0x28/0xF0),
 *    Visteon Lux / SuperLux CAN (7E4/7EC), Климат-контроль Vesta CAN (744/764)
 *  - Электропакет / ЦБКЭ: Приора (0x41), Калина НОРМА / АПС-6.1 (0x41), ЦБКЭ Granta / Priora 2 CAN (7E7/7EF)
 *  - Приборная панель: Cluster Vesta / Vesta NG / XRay CAN (743/763)
 *  - Шлюз / Питание: CAN Gateway / ЦЭКБС-шлюз (710/730), IPDM (74D/76D)
 *  - Мультимедиа / Ассистенты: ЭРА-ГЛОНАСС (7CA/7DA), Мультимедиа (712/732), Парктроник (74E/76E)
 *
 * Адреса, команды (SDS/TP/ident/DTC/параметры/ИМ) и смещения байтов соответствуют
 * открытым спецификациям KWP2000 (ISO 14230) и UDS/ISO-TP (ISO 15765-2 / ISO 14229).
 */

import {
  type DtcSystem,
  formatDtcWithSymptom,
  lookupDtc as lookupCatalogDtc,
  lookupFtbSymptom,
  normalizeFtbHex
} from '../dtc-catalog';
import { getActiveElmOptions, getSpacesAtCommand } from '../elm-options';
import type { DtcCode, ElmTransportLike } from '../types';
import { isBusInitErrorResponse, isLegacyElmV13 } from './kline-helpers';
import {
  hasStoppedToken,
  looksLikeKwpHeaderedFrame,
  parseKwpFrame,
  stripDataErrorTail
} from './kwp-frame';
import { IsoTpParser } from './obd2';
import {
  AMT_ZF_ALL_PARAM_CMDS,
  AMT_ZF_PARAM_GROUPS,
  JATCO_AYK3_PARAM_GROUPS,
  parseAmtZfCanFrames,
  parseJatcoAyk3CanFrames,
  type TransmissionParamGroup
} from './vaz-transmission-params';
import type { TransmissionServiceProcedureId } from './vaz-transmission-service';

export type VazBodyParamGroup = TransmissionParamGroup;

export type VazBodyBus = 'KLINE' | 'CAN';
export type VazBodyBusFilter = 'ALL' | VazBodyBus;
export type VazBodyDtcProtocol = 'kwp18' | 'uds19' | 'renault17';

export type VazBodyGroup =
  | 'АБС'
  | 'ЭУР'
  | 'SRS'
  | 'КПП / Трансмиссия'
  | 'Климат / САУО'
  | 'Электропакет / ЦБКЭ'
  | 'Приборная панель'
  | 'Шлюз / Питание'
  | 'Мультимедиа / Ассистенты';

export const VAZ_BODY_GROUPS: readonly VazBodyGroup[] = Object.freeze([
  'АБС',
  'ЭУР',
  'SRS',
  'КПП / Трансмиссия',
  'Климат / САУО',
  'Электропакет / ЦБКЭ',
  'Приборная панель',
  'Шлюз / Питание',
  'Мультимедиа / Ассистенты'
]);

export type VazBodyBrand = 'ВАЗ' | 'ГАЗ' | 'УАЗ';

export type VazBodyParserKind =
  | 'abs_b80'
  | 'abs_b81'
  | 'abs_b90'
  | 'abs_b90_can'
  | 'abs_esp_vesta_can'
  | 'srs_none'
  | 'trans_none'
  | 'amt_zf_can'
  | 'at_jatco_can'
  | 'eps_kemz'
  | 'eps_avtel'
  | 'eps_sever'
  | 'eps_aviaagr'
  | 'eps_mando'
  | 'eps_vesta_can'
  | 'eps_none'
  | 'ccs_kalina'
  | 'ccs_priora'
  | 'ccs_panasonic'
  | 'ccs_halla'
  | 'ccs_uaz'
  | 'ccs_visteon_lux_none'
  | 'ccs_visteon_superlux_can'
  | 'ccs_vesta_can'
  | 'bcm_priora'
  | 'bcm_kalina_norma'
  | 'bcm_granta_can'
  | 'uds_ident_can';

export interface VazBodyParamItem {
  id: string;
  label: string;
  value: string;
  numericValue?: number;
  unit?: string;
  status?: 'ok' | 'warn' | 'info' | 'neutral';
  category?: string;
}

export interface PrioraMdvState {
  /** 0: джойстик зеркала влево (d[5] & 0x40) */
  mirrorLeft: boolean;
  /** 1: джойстик зеркала вправо (d[5] & 0x80) */
  mirrorRight: boolean;
  /** 2: джойстик зеркала вверх (d[5] & 0x10) */
  mirrorUp: boolean;
  /** 3: джойстик зеркала вниз (d[5] & 0x20) */
  mirrorDown: boolean;
  /** 4: выбор левого зеркала (d[5] & 0x01) */
  mirrorSelectLeft: boolean;
  /** 5: выбор правого зеркала (d[5] & 0x02) */
  mirrorSelectRight: boolean;
  /** 6: ЭСП передний левый вверх (d[4] & 0x02) */
  winFlUp: boolean;
  /** 7: ЭСП передний левый вниз (d[4] & 0x01) */
  winFlDown: boolean;
  /** 8: ЭСП передний правый вверх (d[4] & 0x08) */
  winFrUp: boolean;
  /** 9: ЭСП передний правый вниз (d[4] & 0x04) */
  winFrDown: boolean;
  /** 10: ЭСП задний левый вверх (d[4] & 0x20) */
  winRlUp: boolean;
  /** 11: ЭСП задний левый вниз (d[4] & 0x10) */
  winRlDown: boolean;
  /** 12: ЭСП задний правый вверх (d[4] & 0x80) */
  winRrUp: boolean;
  /** 13: ЭСП задний правый вниз (d[4] & 0x40) */
  winRrDown: boolean;
  /** 14: кнопка центрального замка ЦЗ (d[3] & 0x04) */
  centralLock: boolean;
  /** 15: кнопка блокировки задних ЭСП (d[3] & 0x08) */
  rearWindowLock: boolean;
  /** Концевики дверей/капота/багажника, зажигание и статус замка водителя (d[0]) */
  ignition: boolean;
  doorDriver: boolean;
  doorPass: boolean;
  doorRear: boolean;
  hood: boolean;
  trunk: boolean;
  driverLockUnlocked: boolean;
}

export interface VazBodyLiveData {
  moduleId: string;
  moduleName: string;
  group: VazBodyGroup;
  timestamp: number;
  params: VazBodyParamItem[];
  rawFrames: Record<string, string>;
  paramGroupId?: string;
  prioraMdv?: PrioraMdvState;
}

export interface VazBodyActuatorAction {
  id: string;
  label: string;
  description: string;
  /** Команда-предподготовка перед включением (например 3E для Калины НОРМА или 31FBFF для АБС 8.1) */
  preCmd?: string;
  /** Команда активации ИМ */
  onCmd: string;
  /** Команда выключения ИМ (после удержания) */
  offCmd?: string;
  /** Дополнительная команда возврата управления ЭБУ (например 30 <ID> 00 или 31FBFF) */
  releaseCmd?: string;
  /** Команда входа в режим управления ИМ KWP 30 (30 <ID> 01) */
  enterCmd?: string;
  /** Время удержания до автоотключения, мс */
  durationMs: number;
  /** Для клапанов/насоса АБС требуется двойное предупреждение о стоянке */
  requiresDoubleParkingWarning?: boolean;
}

export interface VazBodyModule {
  id: string;
  name: string;
  shortName: string;
  group: VazBodyGroup;
  brands: readonly VazBodyBrand[];
  bus: VazBodyBus;
  /** Для K-Line: физический адрес блока (RADR). Для CAN: дублирует txId для обратной совместимости */
  radr: string;
  /** Для K-Line: адрес тестера (TADR, обычно F1/F0). Для CAN: дублирует rxId для обратной совместимости */
  tadr: string;
  /** 11-bit CAN TX ID (заголовок запроса AT SH / AT FCSH), например 7E3 / 740 / 7E5 / 752 / 7E1 */
  txId?: string;
  /** 11-bit CAN RX ID (фильтр ответа AT CRA), например 7EB / 760 / 7ED / 772 / 7E9 */
  rxId?: string;
  sds: string | null;
  /** Резервные команды StartDiagnosticSession (например 10 C0 для XRay/Largus 2 поверх 10 03 на 752/772) */
  sdsFallbacks?: readonly string[];
  tp: string;
  /** Протокол чтения/разбора ошибок: KWP 18/58, UDS 19/59 (+ FTB) или Renault 17/57 */
  dtcProtocol?: VazBodyDtcProtocol;
  identCmd: string;
  /** Дополнительные команды идентификации (проверяются по порядку до первого непустого ответа или все при collectAllIdents) */
  identCmds?: readonly string[];
  /** Собирать все доступные DID идентификации (22 F187 / F190 / F194 / F195) с грациозным пропуском неподдержанных */
  collectAllIdents?: boolean;
  /** Короткий ELM327 таймаут AT ST (hex, в шагах по 4 мс) для быстрого автосканирования отсутствующих CAN-блоков */
  fastScanAtSt?: string;
  dtcCmds: string[];
  clearCmds: string[];
  paramCmds: string[];
  /** Подгруппы оптимизированного опроса / фильтрации живых параметров (например для АМТ ZF и АКПП Jatco) */
  paramGroups?: readonly VazBodyParamGroup[];
  /** Идентификатор активной по умолчанию подгруппы параметров */
  defaultParamGroupId?: string;
  /** Безопасные сервисные процедуры блока (адаптация точки касания АМТ, сброс счётчика масла Jatco) */
  serviceProcedures?: readonly TransmissionServiceProcedureId[];
  parserKind: VazBodyParserKind;
  /** Пояснение в UI, если живые параметры отключены по безопасности или не подтверждены открытыми источниками */
  paramsNote?: string;
  /** Представитель уникальной физической пары RADR/TADR или TX/RX для быстрого автоскана */
  scanRepresentative?: boolean;
  actuators: readonly VazBodyActuatorAction[];
}

export interface VazBodyScanResult {
  module: VazBodyModule;
  online: boolean;
  ident: string;
  /** Детализация успешно прочитанных UDS DID идентификации (например 22F187, 22F190, 22F194, 22F195) */
  identDetails?: Record<string, string>;
  dtcs: DtcCode[];
}

export interface VazBodyActuatorRunOptions {
  /** Текущая скорость авто (км/ч). При > 0 выполнение жёстко блокируется */
  speed?: number;
  /** Переопределение длительности удержания (для тестов или точной настройки) */
  holdMs?: number;
  /** Опциональная задержка для детерминированных unit-тестов */
  delayFn?: (ms: number) => Promise<void>;
}

export interface VazBodyActuatorRunResult {
  ok: boolean;
  moduleId: string;
  actuatorId: string;
  sentCommands: string[];
  response: string;
}

// ---------- Низкоуровневые бинарные утилиты ----------

function _round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function _round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function _u16be(b: Uint8Array, offset: number): number {
  return ((b[offset] & 0xff) << 8) | (b[offset + 1] & 0xff);
}

function _s16be(b: Uint8Array, offset: number): number {
  const v = _u16be(b, offset);
  return v > 32767 ? v - 65536 : v;
}

function _u16le(b: Uint8Array, offset: number): number {
  return ((b[offset + 1] & 0xff) << 8) | (b[offset] & 0xff);
}

function _s16le(b: Uint8Array, offset: number): number {
  const v = _u16le(b, offset);
  return v > 32767 ? v - 65536 : v;
}

function _isAtOk(resp: string | null | undefined): boolean {
  const clean = String(resp || '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  return clean.includes('OK') && !/ERROR|\?/.test(clean);
}

function _cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/SEARCHING\.*/gi, '')
    .replace(
      /(?:ELM327[^\r\n]*|BUS\s*INIT\s*:?[^\r\n]*|UNABLE\s*TO\s*CONNECT|BUFFER\s*FULL|LV\s*RESET|NO\s*DATA|BUS\s*ERROR|BUS\s*BUSY|CAN\s*ERROR|FB\s*ERROR|DATA\s*ERROR|STOPPED|\bERROR\b|\bOK\b|\?|>)/gi,
      ''
    )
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

function _extractKwpPayload(
  rawResp: string | null | undefined,
  positiveSidByte: number,
  expectedSubByte?: number
): Uint8Array | null {
  const minLen = positiveSidByte === 0x54 && expectedSubByte === undefined ? 1 : 2;
  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (hadDataError && looksLikeKwpHeaderedFrame(rawResp)) {
    const parsed = parseKwpFrame(rawResp);
    if (!parsed.ok || parsed.payloadBytes.length < minLen) return null;
    if (parsed.payloadBytes[0] !== positiveSidByte) return null;
    if (expectedSubByte !== undefined && parsed.payloadBytes[1] !== expectedSubByte) return null;
    return parsed.payloadBytes;
  }

  let clean = _cleanHex(stripped);
  if (positiveSidByte >= 0x40) {
    const reqSidHex = (positiveSidByte - 0x40).toString(16).toUpperCase().padStart(2, '0');
    clean = clean.replace(new RegExp(`^(?:7F${reqSidHex}78)+`), '');
  }
  if (!clean || clean.length < minLen * 2 || clean.startsWith('7F')) return null;
  const sidHex = positiveSidByte.toString(16).toUpperCase().padStart(2, '0');
  const subHex =
    expectedSubByte !== undefined
      ? expectedSubByte.toString(16).toUpperCase().padStart(2, '0')
      : null;

  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean[pos] === sidHex[0] && clean[pos + 1] === sidHex[1]) {
      if (subHex && clean.slice(pos + 2, pos + 4) !== subHex) {
        continue;
      }
      return _hexToBytes(clean.slice(pos));
    }
  }
  return null;
}

function _parseKwpDtcs(
  rawResp: string | null | undefined,
  ecuName: string,
  lookupFn: (code: string) => string
): DtcCode[] | null {
  const bytes = _extractKwpPayload(rawResp, 0x58) || _extractKwpPayload(rawResp, 0x57);
  if (!bytes || bytes.length < 2) return null;
  const count = bytes[1];
  if (count === 0) return [];
  const dtcs: DtcCode[] = [];
  for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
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

function _bodyGroupToDtcSystem(group?: string, moduleId?: string): DtcSystem | undefined {
  if (moduleId === 'bcm_granta_can') return 'bcm_can';
  if (moduleId === 'cluster_vesta_can') return 'cluster';
  if (moduleId === 'gateway_vesta_can') return 'gateway';
  if (moduleId === 'ipdm_vesta_can') return 'ipdm';
  if (moduleId === 'era_glonass_can') return 'glonass';
  if (moduleId === 'multimedia_vesta_can') return 'multimedia';
  if (moduleId === 'parktronic_vesta_can') return 'parktronic';
  if (group === 'ЭУР') return 'eps';
  if (group === 'АБС') return 'abs';
  if (group === 'SRS') return 'srs';
  if (group === 'КПП / Трансмиссия') return 'amt';
  if (group === 'Климат / САУО') return 'climate';
  if (group === 'Электропакет / ЦБКЭ' || group === 'Электропакет') return 'bcm';
  if (group === 'Приборная панель') return 'cluster';
  return undefined;
}

// ---------- Утилиты CAN 11-bit (ISO-TP / UDS / KWP-over-CAN) ----------

function _isCanBusFatalError(rawResp: string | null | undefined): boolean {
  return /CAN\s*ERROR|BUS\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
    String(rawResp || '')
  );
}

function _bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

function _extractCanPayload(
  rawResp: string | null | undefined,
  reqSidHex: string,
  expectedRespSid: number,
  expectedSub1?: number,
  expectedSub2?: number,
  preferredRxId?: string
): Uint8Array | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidHex);
  const preferredKeys: string[] = [];
  if (preferredRxId) preferredKeys.push(preferredRxId.toUpperCase());
  preferredKeys.push('DEFAULT');

  const ordered: Uint8Array[] = [];
  for (const key of preferredKeys) {
    const val = parsed.get(key);
    if (val) ordered.push(val);
  }
  for (const [key, val] of parsed.entries()) {
    if (!preferredKeys.includes(key)) ordered.push(val);
  }

  for (const bytes of ordered) {
    if (!bytes || bytes.length < 1) continue;
    if (bytes[0] !== expectedRespSid) continue;
    if (expectedSub1 !== undefined && (bytes.length < 2 || bytes[1] !== expectedSub1)) continue;
    if (expectedSub2 !== undefined && (bytes.length < 3 || bytes[2] !== expectedSub2)) continue;
    return bytes;
  }
  return null;
}

function _extractCanNegativeResponse(
  rawResp: string | null | undefined,
  reqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const reqSidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidUpper);
  for (const bytes of parsed.values()) {
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSidNum && bytes[2] !== 0x78) {
      return {
        sid: bytes[1],
        nrc: bytes[2],
        rawHex: _bytesToHex(bytes.subarray(0, 3))
      };
    }
  }
  const clean = _cleanHex(rawResp);
  const re = new RegExp(`7F${reqSidUpper}([0-9A-F]{2})`, 'g');
  let m = re.exec(clean);
  while (m) {
    if (m[1] !== '78') {
      return {
        sid: reqSidNum,
        nrc: Number.parseInt(m[1], 16),
        rawHex: `7F${reqSidUpper}${m[1]}`
      };
    }
    m = re.exec(clean);
  }
  return null;
}

function _decodeCanIdent(payload: Uint8Array, cmdHex: string): string {
  const sid = cmdHex.slice(0, 2).toUpperCase();
  const headerLen = sid === '22' && cmdHex.length >= 6 ? 3 : 2;
  if (payload.length <= headerLen) return '';
  const data = payload.subarray(headerLen);
  let hasMeaningfulByte = false;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (b !== 0x00 && b !== 0xff && b !== 0x20) {
      hasMeaningfulByte = true;
      break;
    }
  }
  if (!hasMeaningfulByte) return '';
  const ascii = _bytesToAscii(payload, headerLen);
  if (ascii.length >= 3) return ascii;
  if (ascii.length === 2) {
    let allPrintableOrPad = true;
    for (let i = 0; i < data.length; i++) {
      const b = data[i];
      if (b !== 0x00 && b !== 0xff && (b < 0x20 || b > 0x7e)) {
        allPrintableOrPad = false;
        break;
      }
    }
    if (allPrintableOrPad) return ascii;
  }
  const rawSlice = data.subarray(0, Math.min(data.length, 10));
  return rawSlice.length > 0 ? _bytesToHex(rawSlice) : '';
}

const UDS_IDENT_SHORT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  '22F187': '',
  '22F190': 'VIN',
  '22F194': 'ПО',
  '22F195': 'Версия',
  '22F18A': 'Поставщик'
});

function _formatUdsIdentSummary(details: Record<string, string>): string {
  const entries = Object.entries(details).filter(([, v]) => Boolean(v));
  if (entries.length === 0) return '';
  if (entries.length === 1) return entries[0][1];
  return entries
    .map(([cmd, val]) => {
      const prefix = UDS_IDENT_SHORT_LABELS[cmd.toUpperCase()];
      return prefix ? `${prefix}: ${val}` : val;
    })
    .join(' • ');
}

/**
 * Разбирает UDS DTC-ответ `19 02 FF` -> `59 02 <availMask> [B1 B2 FTB STATUS]...`
 * с расшифровкой 1-байтного FTB-симптома ISO 14229-1 (`ftb-symptoms.ts`).
 */
function _parseUdsDtcs(
  rawResp: string | null | undefined,
  ecuName: string,
  system?: DtcSystem,
  preferredRxId?: string
): DtcCode[] | null {
  const bytes = _extractCanPayload(rawResp, '19', 0x59, 0x02, undefined, preferredRxId);
  if (!bytes || bytes.length < 3) return null;
  if (bytes.length < 7) return [];

  const dtcs: DtcCode[] = [];
  const seen = new Set<string>();
  for (let i = 3; i + 3 < bytes.length; i += 4) {
    const b1 = bytes[i];
    const b2 = bytes[i + 1];
    const ftb = bytes[i + 2];
    const status = bytes[i + 3];
    if (b1 === 0 && b2 === 0) continue;

    const baseCode = _formatDtc2Bytes(b1, b2);
    const ftbHex = ftb ? (normalizeFtbHex(ftb) ?? undefined) : undefined;
    const fullCode = ftbHex ? `${baseCode}-${ftbHex}` : baseCode;
    if (seen.has(fullCode)) continue;
    seen.add(fullCode);

    const ftbSymptom = ftbHex ? (lookupFtbSymptom(ftbHex) ?? undefined) : undefined;
    const isTestFailed = (status & 0x01) !== 0;
    const isPending = (status & 0x04) !== 0;
    const isConfirmed = (status & 0x08) !== 0;
    const isMil = (status & 0x80) !== 0;
    const isActive = isTestFailed || isConfirmed;

    let statusText = 'Сохранённая (UDS)';
    if (isTestFailed && isMil) statusText = 'Активная, MIL (UDS)';
    else if (isTestFailed) statusText = 'Активная (UDS)';
    else if (isConfirmed) statusText = 'Подтверждённая (UDS)';
    else if (isPending) statusText = 'Ожидающая (UDS)';

    dtcs.push({
      code: fullCode,
      desc: formatDtcWithSymptom(baseCode, ftbHex, { system, brand: 'vaz' }),
      ecu: ecuName,
      statusByte: status,
      isActive,
      statusText,
      ftbHex,
      ftbSymptom
    });
  }
  return dtcs;
}

/**
 * Разбирает KWP-over-CAN DTC-ответы `18 02 FF 00` (`58 <cnt> ...`) и `17 FF 00` (`57 <cnt> ...`).
 */
function _parseKwpCanDtcs(
  rawResp: string | null | undefined,
  reqSidHex: string,
  ecuName: string,
  lookupFn: (code: string) => string,
  preferredRxId?: string
): DtcCode[] | null {
  const sidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const posSid = sidUpper === '17' ? 0x57 : 0x58;
  const bytes = _extractCanPayload(rawResp, sidUpper, posSid, undefined, undefined, preferredRxId);
  if (!bytes || bytes.length < 2) return null;

  const count = bytes[1];
  if (count === 0) return [];
  const labelSuffix = sidUpper === '17' ? 'KWP/Renault' : 'KWP-CAN';
  const dtcs: DtcCode[] = [];
  for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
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
      statusText: isActive ? `Текущая (${labelSuffix})` : `Сохранённая (${labelSuffix})`
    });
  }
  if (dtcs.length === 0 && count > 0 && bytes.length >= 2 + count * 2) {
    for (let i = 2; i + 1 < bytes.length && dtcs.length < count; i += 2) {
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
        statusText: `Сохранённая (${labelSuffix})`
      });
    }
  }
  return dtcs;
}

function _onOff(flag: boolean): string {
  return flag ? 'Вкл' : 'Выкл';
}

function _yesNo(flag: boolean): string {
  return flag ? 'Да' : 'Нет';
}

function _openClosed(flag: boolean): string {
  return flag ? 'Открыта' : 'Закрыта';
}

function _windowDir(code: number): string {
  if (code === 1) return 'Вниз';
  if (code === 2) return 'Вверх';
  if (code === 3) return 'Вниз';
  return 'Стоп';
}

function _decodeTempSelectorKalina(nibble: number): string {
  const map: Record<number, string> = {
    1: 'min',
    2: '16 °C',
    3: '18 °C',
    4: '20 °C',
    5: '22 °C',
    6: '24 °C',
    7: '26 °C',
    8: '28 °C',
    9: 'max'
  };
  return map[nibble] || '—';
}

function _decodeFillStatus(code: number): string {
  if (code === 0x00) return 'Заполнена (OK)';
  if (code === 0xaa) return 'Не заполнена';
  if (code === 0xee) return 'Частично (-)';
  if (code === 0xff) return 'Состояние поставки';
  return `Код 0x${code.toString(16).toUpperCase().padStart(2, '0')}`;
}

// ---------- Каталоги ИМ кузовных блоков (KWP2000 IOControl / RoutineControl) ----------

const ABS_B80_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'abs80_valve_fl',
    label: 'Клапаны ПЛ колеса',
    description: 'Проверка клапанов давления переднего левого колеса (31 03 20 01)',
    onCmd: '31032001',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_valve_fr',
    label: 'Клапаны ПП колеса',
    description: 'Проверка клапанов давления переднего правого колеса (31 03 20 02)',
    onCmd: '31032002',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_valve_rl',
    label: 'Клапаны ЗЛ колеса',
    description: 'Проверка клапанов давления заднего левого колеса (31 03 20 03)',
    onCmd: '31032003',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_valve_rr',
    label: 'Клапаны ЗП колеса',
    description: 'Проверка клапанов давления заднего правого колеса (31 03 20 04)',
    onCmd: '31032004',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_sensors_pwr',
    label: 'Питание датчиков колёс',
    description: 'Тест питания датчиков скорости колёс (30 04)',
    onCmd: '300400FF',
    offCmd: '30040105',
    durationMs: 1500,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_pump',
    label: 'Электродвигатель насоса АБС',
    description: 'Кратковременный пуск насоса гидроблока (30 80)',
    onCmd: '308000FFFFFA01F41601F401F4',
    offCmd: '308001FFFF0501F41601F401F4',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  }
]);

function _makeAbs81Actuator(idHex: string, id: string, label: string): VazBodyActuatorAction {
  return {
    id,
    label,
    description: `Тест ИМ АБС Bosch 8.1 (ID 0x${idHex})`,
    preCmd: '31FBFF',
    onCmd: `31FB0600FFFF00${idHex}000000000064000000${idHex}00000000`,
    offCmd: `31FB0600000000${idHex}000000000064000000${idHex}00000000`,
    releaseCmd: '31FBFF',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

const ABS_B81_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbs81Actuator('02', 'abs81_lamp_abs', 'Индикатор неисправности АБС'),
  _makeAbs81Actuator('0E', 'abs81_lamp_ebd', 'Индикатор системы EBD'),
  _makeAbs81Actuator('22', 'abs81_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbs81Actuator('30', 'abs81_fl_in', 'Впускной клапан АБС (ПЛ колесо)'),
  _makeAbs81Actuator('32', 'abs81_fl_out', 'Выпускной клапан АБС (ПЛ колесо)'),
  _makeAbs81Actuator('34', 'abs81_fr_in', 'Впускной клапан АБС (ПП колесо)'),
  _makeAbs81Actuator('36', 'abs81_fr_out', 'Выпускной клапан АБС (ПП колесо)'),
  _makeAbs81Actuator('38', 'abs81_rr_in', 'Впускной клапан АБС (ЗП колесо)'),
  _makeAbs81Actuator('3A', 'abs81_rr_out', 'Выпускной клапан АБС (ЗП колесо)'),
  _makeAbs81Actuator('3C', 'abs81_rl_in', 'Впускной клапан АБС (ЗЛ колесо)'),
  _makeAbs81Actuator('3E', 'abs81_rl_out', 'Выпускной клапан АБС (ЗЛ колесо)')
]);

function _makeAbs90Actuator(
  idHex: string,
  durHex: string,
  id: string,
  label: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description: `Тест ИМ АБС Bosch 9.0 (ID 0x${idHex})`,
    onCmd: `31FB0600FFFF00${idHex}00000000${durHex}0000000000000000`,
    offCmd: `31FB0600000000${idHex}00000000${durHex}0000000000000000`,
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

const ABS_B90_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbs90Actuator('02', '0400', 'abs90_lamp_abs', 'Индикатор неисправности АБС'),
  _makeAbs90Actuator('0E', '0400', 'abs90_lamp_ebd', 'Индикатор системы EBD'),
  _makeAbs90Actuator('22', '0400', 'abs90_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbs90Actuator('30', '0064', 'abs90_fl_in', 'Впускной клапан АБС (ПЛ колесо)'),
  _makeAbs90Actuator('32', '0064', 'abs90_fl_out', 'Выпускной клапан АБС (ПЛ колесо)'),
  _makeAbs90Actuator('34', '0064', 'abs90_fr_in', 'Впускной клапан АБС (ПП колесо)'),
  _makeAbs90Actuator('36', '0064', 'abs90_fr_out', 'Выпускной клапан АБС (ПП колесо)'),
  _makeAbs90Actuator('38', '0064', 'abs90_rr_in', 'Впускной клапан АБС (ЗП колесо)'),
  _makeAbs90Actuator('3A', '0064', 'abs90_rr_out', 'Выпускной клапан АБС (ЗП колесо)'),
  _makeAbs90Actuator('3C', '0064', 'abs90_rl_in', 'Впускной клапан АБС (ЗЛ колесо)'),
  _makeAbs90Actuator('3E', '0064', 'abs90_rl_out', 'Выпускной клапан АБС (ЗЛ колесо)')
]);

/**
 * ИМ АБС Bosch 9.0 / 9.1 CAN (`7E3`/`7EB`)
 * (UDS RoutineControl `31 01 F0 04` для Bosch 9.0 CAN; для части 9.1 CAN УАЗ используется `31 01 02 04`).
 */
function _makeAbs90CanActuator(
  idHex: string,
  durHex: string,
  id: string,
  label: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description: `Тест ИМ АБС/ESP Bosch 9.0 CAN (31 01 F0 04, ID 0x${idHex})`,
    onCmd: `3101F004FFFF00${idHex}00000000${durHex}0000000000000000`,
    offCmd: `3101F004000000${idHex}00000000${durHex}0000000000000000`,
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

const ABS_B90_CAN_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbs90CanActuator('02', '0400', 'abs90c_lamp_abs', 'Индикатор неисправности АБС'),
  _makeAbs90CanActuator('03', '0400', 'abs90c_lamp_ebd', 'Индикатор системы EBD'),
  _makeAbs90CanActuator('22', '0400', 'abs90c_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbs90CanActuator('30', '0064', 'abs90c_fl_in', 'Впускной клапан АБС (ПЛ колесо)'),
  _makeAbs90CanActuator('32', '0064', 'abs90c_fl_out', 'Выпускной клапан АБС (ПЛ колесо)'),
  _makeAbs90CanActuator('34', '0064', 'abs90c_fr_in', 'Впускной клапан АБС (ПП колесо)'),
  _makeAbs90CanActuator('36', '0064', 'abs90c_fr_out', 'Выпускной клапан АБС (ПП колесо)'),
  _makeAbs90CanActuator('38', '0064', 'abs90c_rr_in', 'Впускной клапан АБС (ЗП колесо)'),
  _makeAbs90CanActuator('3A', '0064', 'abs90c_rr_out', 'Выпускной клапан АБС (ЗП колесо)'),
  _makeAbs90CanActuator('3C', '0064', 'abs90c_rl_in', 'Впускной клапан АБС (ЗЛ колесо)'),
  _makeAbs90CanActuator('3E', '0064', 'abs90c_rl_out', 'Выпускной клапан АБС (ЗЛ колесо)'),
  _makeAbs90CanActuator('4E', '0064', 'abs90c_usv1', 'Переключающий клапан контура 1 (USV1)'),
  _makeAbs90CanActuator('50', '0064', 'abs90c_usv2', 'Переключающий клапан контура 2 (USV2)'),
  _makeAbs90CanActuator('52', '0064', 'abs90c_hsv1', 'Клапан подкачки контура 1 (HSV1)'),
  _makeAbs90CanActuator('54', '0064', 'abs90c_hsv2', 'Клапан подкачки контура 2 (HSV2)')
]);

/**
 * ИМ АБС/ESP Vesta / XRay / Largus 2 (`740`/`760`) по UDS/KWP IOControl
 * (шаблон `30 <on/off> 00 <ID> 00000000 <dur> 0000000000000000`).
 * Примечание: поддержка конкретных команд ИМ зависит от ревизии прошивки блока Bosch 9.0V.
 */
function _makeAbsEspVestaActuator(
  idHex: string,
  durHex: string,
  onVal: string,
  offVal: string,
  id: string,
  label: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description: `Тест ИМ АБС/ESP Vesta CAN (ID 0x${idHex})`,
    onCmd: `30${onVal}00${idHex}00000000${durHex}0000000000000000`,
    offCmd: `30${offVal}00${idHex}00000000${durHex}0000000000000000`,
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

const ABS_ESP_VESTA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbsEspVestaActuator(
    '03',
    '01',
    '00',
    '11',
    'abs90v_lamp_abs',
    'Индикатор неисправности АБС'
  ),
  _makeAbsEspVestaActuator('05', '01', '00', '11', 'abs90v_lamp_ebd', 'Индикатор системы EBD'),
  _makeAbsEspVestaActuator('01', '01', 'FFFF', '0000', 'abs90v_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbsEspVestaActuator(
    '30',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fl_in',
    'Впускной клапан АБС (ПЛ колесо)'
  ),
  _makeAbsEspVestaActuator(
    '32',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fl_out',
    'Выпускной клапан АБС (ПЛ колесо)'
  ),
  _makeAbsEspVestaActuator(
    '34',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fr_in',
    'Впускной клапан АБС (ПП колесо)'
  ),
  _makeAbsEspVestaActuator(
    '36',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fr_out',
    'Выпускной клапан АБС (ПП колесо)'
  ),
  _makeAbsEspVestaActuator(
    '38',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rr_in',
    'Впускной клапан АБС (ЗП колесо)'
  ),
  _makeAbsEspVestaActuator(
    '3A',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rr_out',
    'Выпускной клапан АБС (ЗП колесо)'
  ),
  _makeAbsEspVestaActuator(
    '3C',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rl_in',
    'Впускной клапан АБС (ЗЛ колесо)'
  ),
  _makeAbsEspVestaActuator(
    '3E',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rl_out',
    'Выпускной клапан АБС (ЗЛ колесо)'
  ),
  _makeAbsEspVestaActuator(
    '4E',
    '0064',
    'FFFF',
    '0000',
    'abs90v_usv1',
    'Переключающий клапан контура 1 (USV1)'
  ),
  _makeAbsEspVestaActuator(
    '50',
    '0064',
    'FFFF',
    '0000',
    'abs90v_usv2',
    'Переключающий клапан контура 2 (USV2)'
  ),
  _makeAbsEspVestaActuator(
    '52',
    '0064',
    'FFFF',
    '0000',
    'abs90v_hsv1',
    'Клапан подкачки контура 1 (HSV1)'
  ),
  _makeAbsEspVestaActuator(
    '54',
    '0064',
    'FFFF',
    '0000',
    'abs90v_hsv2',
    'Клапан подкачки контура 2 (HSV2)'
  )
]);

function _makeCcsToggle(
  idHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `30${idHex}01`,
    onCmd: `30${idHex}0601`,
    offCmd: `30${idHex}0600`,
    releaseCmd: `30${idHex}00`,
    durationMs: 2000
  };
}

function _makeCcsFlap(
  idHex: string,
  dirHex: '01' | '02',
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `30${idHex}01`,
    onCmd: `30${idHex}06${dirHex}`,
    offCmd: `30${idHex}0600`,
    releaseCmd: `30${idHex}00`,
    durationMs: 1500
  };
}

const CCS_KALINA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsToggle(
    '01',
    'climate_kalina_dtvs',
    'Вентилятор датчика ДТВС',
    'Проверка микровентилятора датчика температуры салона'
  ),
  _makeCcsFlap(
    '02',
    '01',
    'climate_kalina_mmp_plus',
    'Заслонка ММР (+ тепло)',
    'Перемещение моторедуктора заслонки в сторону тепла'
  ),
  _makeCcsFlap(
    '02',
    '02',
    'climate_kalina_mmp_minus',
    'Заслонка ММР (− холод)',
    'Перемещение моторедуктора заслонки в сторону холода'
  ),
  _makeCcsToggle(
    '03',
    'climate_kalina_fan_relay',
    'Реле вентилятора отопителя',
    'Кратковременное включение вентилятора отопителя'
  ),
  _makeCcsToggle(
    '04',
    'climate_kalina_ac_comp',
    'Муфта компрессора A/C',
    'Проверка включения компрессора кондиционера'
  )
]);

const CCS_PRIORA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsToggle(
    '01',
    'climate_priora_dtvs',
    'Вентилятор датчика ДТВС',
    'Проверка микровентилятора ДТВС'
  ),
  _makeCcsFlap(
    '02',
    '01',
    'climate_priora_mmp_plus',
    'Заслонка ММР (+ тепло)',
    'Движение заслонки воздухосмещения (+)'
  ),
  _makeCcsFlap(
    '02',
    '02',
    'climate_priora_mmp_minus',
    'Заслонка ММР (− холод)',
    'Движение заслонки воздухосмещения (−)'
  ),
  _makeCcsFlap(
    '05',
    '01',
    'climate_priora_mbp_plus',
    'Заслонка МВР (+)',
    'Движение заслонки воздухораспределения (+)'
  ),
  _makeCcsFlap(
    '05',
    '02',
    'climate_priora_mbp_minus',
    'Заслонка МВР (−)',
    'Движение заслонки воздухораспределения (−)'
  ),
  _makeCcsToggle(
    '04',
    'climate_priora_ac_comp',
    'Компрессор кондиционера',
    'Проверка муфты кондиционера'
  )
]);

const CCS_HALLA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  ...CCS_PRIORA_ACTUATORS,
  _makeCcsToggle(
    '06',
    'climate_halla_recirc',
    'Заслонка рециркуляции',
    'Переключение режима рециркуляции воздуха'
  ),
  {
    id: 'climate_halla_fan_speed_1',
    label: 'Вентилятор отопителя (1 скор.)',
    description: 'Включение 1-й скорости вентилятора (30 0A 06 02)',
    enterCmd: '300A01',
    onCmd: '300A0602',
    offCmd: '300A0600',
    releaseCmd: '300A00',
    durationMs: 2000
  },
  {
    id: 'climate_halla_fan_speed_2',
    label: 'Вентилятор отопителя (2 скор.)',
    description: 'Включение 2-й скорости вентилятора (30 0A 06 03)',
    enterCmd: '300A01',
    onCmd: '300A0603',
    offCmd: '300A0600',
    releaseCmd: '300A00',
    durationMs: 2000
  }
]);

const BCM_PRIORA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'bcm_priora_lock_driver',
    label: 'Замок вод. двери (блок / разблок)',
    description: 'Проверка моторедуктора замка двери водителя (31 01 02)',
    onCmd: '31010200010000',
    offCmd: '31010200020000',
    durationMs: 1200
  },
  {
    id: 'bcm_priora_lock_pass',
    label: 'Замки пасс. дверей (блок / разблок)',
    description: 'Проверка моторедукторов пассажирских дверей (31 01 02)',
    onCmd: '31010200040000',
    offCmd: '31010200080000',
    durationMs: 1200
  },
  {
    id: 'bcm_priora_trunk',
    label: 'Замок багажника',
    description: 'Кратковременное срабатывание моторедуктора багажника',
    onCmd: '31010200100000',
    offCmd: '31010200000000',
    durationMs: 1000
  },
  {
    id: 'bcm_priora_win_fl_down',
    label: 'Стеклоподъёмник ПЛ (вниз)',
    description: 'Кратковременное опускание переднего левого стекла (0.8 с)',
    onCmd: '31010202000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fl_up',
    label: 'Стеклоподъёмник ПЛ (вверх)',
    description: 'Кратковременный подъём переднего левого стекла (0.8 с)',
    onCmd: '31010201000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fr_down',
    label: 'Стеклоподъёмник ПП (вниз)',
    description: 'Кратковременное опускание переднего правого стекла (0.8 с)',
    onCmd: '31010208000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fr_up',
    label: 'Стеклоподъёмник ПП (вверх)',
    description: 'Кратковременный подъём переднего правого стекла (0.8 с)',
    onCmd: '31010204000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rl_down',
    label: 'Стеклоподъёмник ЗЛ (вниз)',
    description: 'Кратковременное опускание заднего левого стекла (0.8 с)',
    onCmd: '31010220000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rl_up',
    label: 'Стеклоподъёмник ЗЛ (вверх)',
    description: 'Кратковременный подъём заднего левого стекла (0.8 с)',
    onCmd: '31010210000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rr_down',
    label: 'Стеклоподъёмник ЗП (вниз)',
    description: 'Кратковременное опускание заднего правого стекла (0.8 с)',
    onCmd: '31010280000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rr_up',
    label: 'Стеклоподъёмник ЗП (вверх)',
    description: 'Кратковременный подъём заднего правого стекла (0.8 с)',
    onCmd: '31010240000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_turn_left',
    label: 'Указатель поворота левый',
    description: 'Включение левых указателей поворота на 2 с (31 02 02 01)',
    onCmd: '31020201',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_turn_right',
    label: 'Указатель поворота правый',
    description: 'Включение правых указателей поворота на 2 с (31 02 02 02)',
    onCmd: '31020202',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_fog_front',
    label: 'Противотуманные фары (ПТФ)',
    description: 'Проверка реле передних ПТФ (31 02 02 04)',
    onCmd: '31020204',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_fog_rear',
    label: 'Задние противотуманные огни',
    description: 'Проверка задних ПТФ / габаритной группы (31 02 02 08)',
    onCmd: '31020208',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_dome_light',
    label: 'Плафон освещения салона',
    description: 'Проверка плафона салона (31 02 02 10)',
    onCmd: '31020210',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_mirror_heat',
    label: 'Обогрев зеркал',
    description: 'Проверка реле обогрева наружных зеркал (31 01 02 00 20 00 00)',
    onCmd: '31010200200000',
    offCmd: '31010200000000',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_siren',
    label: 'Сирена сигнализации',
    description: 'Кратковременная проверка штатной сирены ЦБКЭ (31 02 02 20)',
    onCmd: '31020220',
    offCmd: '3202',
    durationMs: 1000
  }
]);

function _makeVisteonFlapActuator(
  idHex: string,
  valHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `2F00${idHex}02`,
    onCmd: `2F00${idHex}03${valHex}`,
    releaseCmd: `2F00${idHex}00`,
    durationMs: 2000
  };
}

function _makeVisteonToggleActuator(
  idHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `2F00${idHex}02`,
    onCmd: `2F00${idHex}0601`,
    offCmd: `2F00${idHex}0600`,
    releaseCmd: `2F00${idHex}00`,
    durationMs: 2000
  };
}

/** ИМ Климат Visteon Lux CAN (`7E4`/`7EC`, UDS IOControl `2F 00 <ID>`) */
const CCS_VISTEON_LUX_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeVisteonFlapActuator(
    '01',
    'E6',
    'visteon_lux_mix_warm',
    'Привод заслонки температуры (тепло)',
    'Кратковременный перевод заслонки подмешивания в тепло (~4.5 В, 2F 00 01 03 E6) с возвратом ЭБУ'
  ),
  _makeVisteonFlapActuator(
    '01',
    '1A',
    'visteon_lux_mix_cool',
    'Привод заслонки температуры (холод)',
    'Кратковременный перевод заслонки подмешивания в холод (~0.5 В, 2F 00 01 03 1A) с возвратом ЭБУ'
  ),
  _makeVisteonToggleActuator(
    '05',
    'visteon_lux_ac_comp',
    'Муфта компрессора A/C',
    'Кратковременное включение муфты компрессора A/C (2F 00 05 06 01) с автоотключением'
  )
]);

/** ИМ Климат Visteon SuperLux CAN (`7E4`/`7EC`, UDS IOControl `2F 00 <ID>`) */
const CCS_VISTEON_SUPERLUX_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeVisteonFlapActuator(
    '01',
    'E6',
    'visteon_sl_mix_warm',
    'Привод заслонки температуры (тепло)',
    'Перемещение заслонки подмешивания в сторону тепла (~4.5 В, 2F 00 01 03 E6)'
  ),
  _makeVisteonFlapActuator(
    '01',
    '1A',
    'visteon_sl_mix_cool',
    'Привод заслонки температуры (холод)',
    'Перемещение заслонки подмешивания в сторону холода (~0.5 В, 2F 00 01 03 1A)'
  ),
  _makeVisteonFlapActuator(
    '02',
    'E6',
    'visteon_sl_dist_max',
    'Привод распределения потоков (поз. 1)',
    'Перемещение заслонки распределения потоков (~4.5 В, 2F 00 02 03 E6)'
  ),
  _makeVisteonFlapActuator(
    '02',
    '1A',
    'visteon_sl_dist_min',
    'Привод распределения потоков (поз. 2)',
    'Перемещение заслонки распределения потоков (~0.5 В, 2F 00 02 03 1A)'
  ),
  _makeVisteonFlapActuator(
    '03',
    'E6',
    'visteon_sl_intake_rec',
    'Привод рециркуляции (салон)',
    'Перевод заслонки забора воздуха в рециркуляцию (~4.5 В, 2F 00 03 03 E6) с возвратом ЭБУ'
  ),
  _makeVisteonFlapActuator(
    '03',
    '1A',
    'visteon_sl_intake_fresh',
    'Привод рециркуляции (приток)',
    'Перевод заслонки забора воздуха на приток (~0.5 В, 2F 00 03 03 1A) с возвратом ЭБУ'
  ),
  _makeVisteonToggleActuator(
    '04',
    'visteon_sl_ac_comp',
    'Муфта компрессора A/C',
    'Кратковременное включение компрессора кондиционера (2F 00 04 06 01) с автоотключением'
  ),
  {
    id: 'visteon_sl_blower_1',
    label: 'Вентилятор отопителя (ступень 1)',
    description: 'Включение 1-й скорости вентилятора отопителя (2F 00 05 03 02) с автовозвратом',
    enterCmd: '2F000502',
    onCmd: '2F00050302',
    offCmd: '2F00050300',
    releaseCmd: '2F000500',
    durationMs: 2000
  },
  {
    id: 'visteon_sl_blower_2',
    label: 'Вентилятор отопителя (ступень 2)',
    description: 'Включение 2-й скорости вентилятора отопителя (2F 00 05 03 03) с автовозвратом',
    enterCmd: '2F000502',
    onCmd: '2F00050303',
    offCmd: '2F00050300',
    releaseCmd: '2F000500',
    durationMs: 2000
  }
]);

function _makeCcsVestaActuator(
  idHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `30${idHex}01`,
    onCmd: `30${idHex}0001`,
    offCmd: `30${idHex}0002`,
    releaseCmd: `30${idHex}11`,
    durationMs: 2000
  };
}

/** ИМ Климат-контроль Vesta CAN (`744`/`764`, IOControl `30 <ID>`) */
const CCS_VESTA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsVestaActuator(
    '01',
    'ccs_vesta_dist',
    'Привод распределения потоков',
    'Проверка привода распределения потоков (Max → Min, 30 01) с возвратом управления ЭБУ (30 01 11)'
  ),
  _makeCcsVestaActuator(
    '03',
    'ccs_vesta_mixer',
    'Привод заслонки температуры',
    'Проверка заслонки смешивания воздуха (Холод → Тепло, 30 03) с возвратом управления ЭБУ'
  ),
  _makeCcsVestaActuator(
    '04',
    'ccs_vesta_recirc',
    'Привод заслонки рециркуляции',
    'Переключение заслонки рециркуляции (Снаружи → Рециркуляция, 30 04) с возвратом ЭБУ'
  ),
  _makeCcsVestaActuator(
    '17',
    'ccs_vesta_fan',
    'Выходной каскад вентилятора',
    'Кратковременная активация выходного каскада вентилятора (30 17) с автовыключением'
  ),
  _makeCcsVestaActuator(
    '1C',
    'ccs_vesta_panel_lamps',
    'Индикация блока управления климатом',
    'Проверка светодиодов/индикации передней панели климата (30 1C) с автоотключением'
  ),
  _makeCcsVestaActuator(
    '23',
    'ccs_vesta_relay',
    'Реле климатической установки',
    'Кратковременное срабатывание управляемого реле климатической установки (30 23)'
  ),
  _makeCcsVestaActuator(
    '28',
    'ccs_vesta_comp_valve',
    'Регулирующий клапан компрессора A/C',
    'Проверка управляющего клапана компрессора A/C (30 28) с автоотключением и возвратом ЭБУ'
  )
]);

function _makeBcmGrantaCanActuator(
  idHex: string,
  id: string,
  label: string,
  description: string,
  durationMs = 2000
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    onCmd: `2F00${idHex}0601`,
    offCmd: `2F00${idHex}0600`,
    releaseCmd: '2F000000',
    durationMs
  };
}

/**
 * ИМ ЦБКЭ CAN Granta / Priora 2 (`7E7`/`7EF`, UDS IOControl `2F 00 <ID>`).
 * Каждый тест автоматически отключается по таймеру `durationMs` (`2F 00 <ID> 06 00`)
 * и возвращает управление ЭБУ командой `2F 00 00 00` в блоке `finally`.
 */
const BCM_GRANTA_CAN_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeBcmGrantaCanActuator(
    '09',
    'bcm_can_wipers',
    'Стеклоочистители (включение)',
    'Кратковременное включение стеклоочистителей (2F 00 09 06 01) с автоотключением',
    1500
  ),
  _makeBcmGrantaCanActuator(
    '0A',
    'bcm_can_wipers_speed',
    'Скорость стеклоочистителей',
    'Переключение повышенной скорости стеклоочистителей (2F 00 0A 06 01) с автовозвратом',
    1500
  ),
  _makeBcmGrantaCanActuator(
    '11',
    'bcm_can_windshield_heat',
    'Обогрев ветрового стекла',
    'Кратковременное включение реле обогрева лобового стекла (2F 00 11 06 01)',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '12',
    'bcm_can_rear_heat',
    'Обогрев заднего стекла',
    'Кратковременное включение реле обогрева заднего стекла и зеркал (2F 00 12 06 01)',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '13',
    'bcm_can_turn_left',
    'Указатель поворота левый',
    'Включение левых указателей поворота на 2 с (2F 00 13 06 01) с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '14',
    'bcm_can_turn_right',
    'Указатель поворота правый',
    'Включение правых указателей поворота на 2 с (2F 00 14 06 01) с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '15',
    'bcm_can_hazard',
    'Аварийная сигнализация',
    'Включение аварийной сигнализации на 2 с (2F 00 15 06 01) с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '16',
    'bcm_can_trunk',
    'Открывание багажника',
    'Кратковременное срабатывание привода замка багажника (2F 00 16 06 01)',
    1000
  ),
  _makeBcmGrantaCanActuator(
    '17',
    'bcm_can_unlock_driver',
    'Разблокировка двери водителя',
    'Кратковременная подача импульса разблокировки замка двери водителя (2F 00 17 06 01)',
    1000
  )
]);

const BCM_KALINA_NORMA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'bcm_kalina_siren',
    label: 'Охранная сирена (вкл / выкл)',
    description: 'Проверка конфигурации / срабатывания сирены (3B 31 0F / F0)',
    preCmd: '3E',
    onCmd: '3B310F',
    offCmd: '3B31F0',
    durationMs: 1200
  },
  {
    id: 'bcm_kalina_unlock_doors',
    label: 'Разблокировка дверей',
    description: 'Режим разблокировки дверей (3B 36 0F / F0)',
    preCmd: '3E',
    onCmd: '3B360F',
    offCmd: '3B36F0',
    durationMs: 1200
  },
  {
    id: 'bcm_kalina_relock_doors',
    label: 'Возврат в заблокированное состояние',
    description: 'Режим автовозврата блокировки дверей (3B 37 0F / F0)',
    preCmd: '3E',
    onCmd: '3B370F',
    offCmd: '3B37F0',
    durationMs: 1200
  }
]);

// ---------- Реестр всех кузовных блоков K-Line (ВАЗ / ГАЗ / УАЗ) ----------

export const VAZ_BODY_MODULES: VazBodyModule[] = [
  // ЭУР (все 6 блоков K-Line)
  {
    id: 'eps_30',
    name: 'ЭУР КЭМЗ (Кизляр)',
    shortName: 'ЭУР КЭМЗ',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '30',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2191',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'eps_kemz',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'eps_avtel',
    name: 'ЭУР Автоэлектроника / Автэл (Калуга)',
    shortName: 'ЭУР Автэл',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '30',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2191',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'eps_avtel',
    actuators: []
  },
  {
    id: 'eps_sever',
    name: 'ЭУР Север (Новосибирск) / ДААЗ',
    shortName: 'ЭУР Север',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '30',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2191',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'eps_sever',
    actuators: []
  },
  {
    id: 'eps_aviaagr3',
    name: 'ЭУР Авиаагрегат 3 (Махачкала)',
    shortName: 'ЭУР Авиаагрегат 3',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '30',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2191',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'eps_aviaagr',
    actuators: []
  },
  {
    id: 'eps_60',
    name: 'ЭУР Авиаагрегат 6',
    shortName: 'ЭУР Авиаагрегат 6',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '60',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2191',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'eps_sever',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'eps_04',
    name: 'ЭУР Mando',
    shortName: 'ЭУР Mando',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '04',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '2180',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['21C2'],
    parserKind: 'eps_mando',
    scanRepresentative: true,
    actuators: []
  },
  // ЭУР CAN 11-bit 500 кбод (Vesta / XRay)
  {
    id: 'eps_vesta_can',
    name: 'ЭУР Vesta (CAN)',
    shortName: 'ЭУР Vesta CAN',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '742',
    tadr: '762',
    txId: '742',
    rxId: '762',
    sds: '10C0',
    tp: '3E01',
    dtcProtocol: 'uds19',
    identCmd: '2180',
    identCmds: ['2180', '2181', '22F187', '2184'],
    dtcCmds: ['1902FF', '1902AF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    // Статусные DID UDS для ЭУР Vesta CAN:
    // 220119 (режим работы ЭУР), 22011A (статус неисправности), 2201BE (калибровка нуля),
    // 220501 (статус ДВС по CAN), 220166 (связь/аутентификация ЭУР).
    paramCmds: ['220119', '22011A', '2201BE', '220501', '220166'],
    parserKind: 'eps_vesta_can',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'eps_xray_can',
    name: 'ЭУР XRay (CAN)',
    shortName: 'ЭУР XRay CAN',
    group: 'ЭУР',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '742',
    tadr: '762',
    txId: '742',
    rxId: '762',
    sds: '10C0',
    tp: '3E01',
    dtcProtocol: 'renault17',
    identCmd: '2180',
    identCmds: ['2180', '2181', '2184'],
    dtcCmds: ['17FF00', '1902FF', '1902AF'],
    clearCmds: ['14FF00', '14FFFFFF'],
    // Для ЭУР XRay CAN реализованы подтверждённые идентификация, чтение и сброс DTC.
    paramCmds: [],
    parserKind: 'eps_none',
    paramsNote:
      'Для ЭУР XRay CAN подтверждены идентификация (21 80), чтение (17 FF 00 / 19 02) и сброс DTC.',
    actuators: []
  },

  // АБС (ВАЗ / ГАЗ / УАЗ, K-Line)
  {
    id: 'abs_b80',
    name: 'АБС Bosch 8.0 / Largus',
    shortName: 'АБС Bosch 8.0 / Largus',
    group: 'АБС',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '01',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['21C0', '21C2'],
    parserKind: 'abs_b80',
    scanRepresentative: true,
    actuators: ABS_B80_ACTUATORS
  },
  {
    id: 'abs_b81_90',
    name: 'АБС Bosch 8.0 / 8.1 (ВАЗ / ГАЗ / УАЗ)',
    shortName: 'АБС Bosch 8.0 / 8.1',
    group: 'АБС',
    brands: ['ВАЗ', 'ГАЗ', 'УАЗ'],
    bus: 'KLINE',
    radr: '22',
    tadr: 'F1',
    sds: '1083',
    tp: '3E',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2102', '2103', '2104', '21BF'],
    parserKind: 'abs_b81',
    scanRepresentative: true,
    actuators: ABS_B81_ACTUATORS
  },
  {
    id: 'abs_b53',
    name: 'АБС Bosch 5.3 (Niva / Viva)',
    shortName: 'АБС Bosch 5.3',
    group: 'АБС',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '22',
    tadr: 'F1',
    sds: '1083',
    tp: '3E',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2102', '2103', '2104', '21BF'],
    parserKind: 'abs_b81',
    actuators: ABS_B81_ACTUATORS
  },
  {
    id: 'abs_b90',
    name: 'АБС Bosch 9.0 K-Line (ВАЗ / ГАЗ / УАЗ)',
    shortName: 'АБС Bosch 9.0 K-Line',
    group: 'АБС',
    brands: ['ВАЗ', 'ГАЗ', 'УАЗ'],
    bus: 'KLINE',
    radr: '22',
    tadr: 'F1',
    sds: '1083',
    tp: '3E',
    dtcProtocol: 'kwp18',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2102', '2103', '2104', '21C0', '21BF'],
    parserKind: 'abs_b90',
    actuators: ABS_B90_ACTUATORS
  },
  // АБС / ESP CAN 11-bit 500 кбод (ВАЗ / УАЗ)
  {
    id: 'abs_b90_can',
    name: 'АБС Bosch 9.0 / 9.1 CAN (Granta / Kalina 2 / Priora 2 / УАЗ)',
    shortName: 'АБС Bosch 9.0/9.1 CAN',
    group: 'АБС',
    brands: ['ВАЗ', 'УАЗ'],
    bus: 'CAN',
    radr: '7E3',
    tadr: '7EB',
    txId: '7E3',
    rxId: '7EB',
    sds: '1003',
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F196', '22F197'],
    dtcCmds: ['1902FF', '1902AF', '190209'],
    clearCmds: ['14FFFFFF'],
    // Подтверждённые кадры скоростей и питания: 22FD00/22FD01 (Bosch 9.0 CAN) и 220102/220103 (Bosch 9.1 CAN).
    paramCmds: ['22FD00', '22FD01', '220102', '220103'],
    parserKind: 'abs_b90_can',
    scanRepresentative: true,
    actuators: ABS_B90_CAN_ACTUATORS
  },
  {
    id: 'abs_esp_vesta_can',
    name: 'АБС / ESP Vesta / XRay / Largus 2 (Bosch 9.0V CAN)',
    shortName: 'АБС/ESP Vesta CAN',
    group: 'АБС',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '740',
    tadr: '760',
    txId: '740',
    rxId: '760',
    sds: '10C0',
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '2184',
    identCmds: ['2184', '2180', '22F187'],
    dtcCmds: ['1902FF', '1902AF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    // Подтверждённые DID: 22 4B 00..04 (скорости колёс и авто, ×0.01) и 22 01 2F (напряжение питания, ×0.1).
    paramCmds: ['224B00', '224B01', '224B02', '224B03', '224B04', '22012F'],
    parserKind: 'abs_esp_vesta_can',
    scanRepresentative: true,
    actuators: ABS_ESP_VESTA_ACTUATORS
  },

  // SRS (ВАЗ / УАЗ, K-Line и CAN — ТОЛЬКО ident + DTC + сброс, ИМ строго отключены по безопасности!)
  {
    id: 'srs_acu3',
    name: 'SRS Autoliv ACU3 (Подушки безопасности)',
    shortName: 'SRS Autoliv ACU3',
    group: 'SRS',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '2C',
    tadr: 'F1',
    sds: null,
    tp: '3E',
    dtcProtocol: 'kwp18',
    identCmd: '2180',
    dtcCmds: ['1800FF00', '17FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: [],
    parserKind: 'srs_none',
    paramsNote:
      'Для блока SRS поддерживаются идентификация, чтение и сброс DTC (ИМ заблокированы ради безопасности).',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'srs_largus',
    name: 'SRS Largus (K-Line)',
    shortName: 'SRS Largus',
    group: 'SRS',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '2C',
    tadr: 'F1',
    sds: '10C0',
    tp: '3E',
    dtcProtocol: 'renault17',
    identCmd: '2180',
    dtcCmds: ['17FF00', '1800FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: [],
    parserKind: 'srs_none',
    paramsNote:
      'Для блока SRS поддерживаются идентификация, чтение и сброс DTC (ИМ заблокированы ради безопасности).',
    actuators: []
  },
  {
    id: 'srs_takata_can',
    name: 'SRS Takata CAN (Granta / Kalina 2 / Priora 2 / УАЗ)',
    shortName: 'SRS Takata CAN',
    group: 'SRS',
    brands: ['ВАЗ', 'УАЗ'],
    bus: 'CAN',
    radr: '7E5',
    tadr: '7ED',
    txId: '7E5',
    rxId: '7ED',
    sds: '1003',
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22E305',
    identCmds: ['22E305', '22F187', '2180'],
    dtcCmds: ['1902FF', '1902AF', '190209'],
    clearCmds: ['14FFFFFF'],
    paramCmds: [],
    parserKind: 'srs_none',
    paramsNote:
      'Для SRS Takata CAN поддерживаются только идентификация, чтение и сброс DTC. ИМ строго отключены по безопасности.',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'srs_takata_vesta_can',
    name: 'SRS Takata / Vesta / XRay / Largus 2 (CAN)',
    shortName: 'SRS Vesta / XRay CAN',
    group: 'SRS',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '752',
    tadr: '772',
    txId: '752',
    rxId: '772',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22E305',
    identCmds: ['22E305', '2180', '22F187'],
    dtcCmds: ['1902FF', '1902AF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: [],
    parserKind: 'srs_none',
    paramsNote:
      'Для SRS Vesta / XRay / Largus 2 CAN поддерживаются только идентификация, чтение и сброс DTC. ИМ строго отключены по безопасности.',
    scanRepresentative: true,
    actuators: []
  },

  // КПП / Трансмиссия (ВАЗ, CAN 11-bit 500 кбод)
  {
    id: 'amt_zf_can',
    name: 'КПП АМТ ZF (Робот ВАЗ CAN)',
    shortName: 'КПП АМТ ZF',
    group: 'КПП / Трансмиссия',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '7E1',
    tadr: '7E9',
    txId: '7E1',
    rxId: '7E9',
    sds: '10C0',
    tp: '3E01',
    dtcProtocol: 'uds19',
    identCmd: '2180',
    identCmds: ['2180', '2181', '2184'],
    dtcCmds: ['1902FF', '1902AF', '1802FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: Array.from(AMT_ZF_ALL_PARAM_CMDS),
    paramGroups: AMT_ZF_PARAM_GROUPS,
    defaultParamGroupId: 'amt_overview',
    serviceProcedures: ['amt_kiss_point_adaptation'],
    parserKind: 'amt_zf_can',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'at_jatco_can',
    name: 'АКПП Jatco AY-K3 (Granta / Kalina 2 / Datsun CAN)',
    shortName: 'АКПП Jatco AY-K3',
    group: 'КПП / Трансмиссия',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '7E1',
    tadr: '7E9',
    txId: '7E1',
    rxId: '7E9',
    sds: '10C0',
    tp: '3E01',
    dtcProtocol: 'uds19',
    identCmd: '2183',
    identCmds: ['2183', '2102'],
    dtcCmds: ['1902FF', '1902AF', '1802FF00', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['2101'],
    paramGroups: JATCO_AYK3_PARAM_GROUPS,
    defaultParamGroupId: 'jatco_overview',
    serviceProcedures: ['jatco_oil_aging_reset'],
    parserKind: 'at_jatco_can',
    actuators: []
  },

  // Климат / САУО (ВАЗ + УАЗ, K-Line)
  {
    id: 'ccs_kalina',
    name: 'САУО / Отопитель (ВАЗ 2110 / Калина)',
    shortName: 'САУО 2110 / Калина',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: 'B1',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'ccs_kalina',
    scanRepresentative: true,
    actuators: CCS_KALINA_ACTUATORS
  },
  {
    id: 'ccs_priora',
    name: 'Отопитель Приора (САУО)',
    shortName: 'Отопитель Приора',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: 'B1',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'ccs_priora',
    actuators: CCS_PRIORA_ACTUATORS
  },
  {
    id: 'ccs_panasonic',
    name: 'Климат Panasonic (Приора)',
    shortName: 'Климат Panasonic',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: 'B1',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'ccs_panasonic',
    actuators: CCS_PRIORA_ACTUATORS
  },
  {
    id: 'ccs_halla',
    name: 'Климат VIS / Halla (Приора)',
    shortName: 'Климат VIS / Halla',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: 'B1',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'ccs_halla',
    actuators: CCS_HALLA_ACTUATORS
  },
  {
    id: 'ccs_uaz',
    name: 'Климат УАЗ (до 2016)',
    shortName: 'Климат УАЗ',
    group: 'Климат / САУО',
    brands: ['УАЗ'],
    bus: 'KLINE',
    radr: '28',
    tadr: 'F0',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'ccs_uaz',
    scanRepresentative: true,
    actuators: []
  },
  // Климат CAN 11-bit 500 кбод (Visteon Lux / SuperLux, Vesta)
  {
    id: 'ccs_visteon_lux_can',
    name: 'Климат Visteon Lux (Granta / Kalina 2 CAN)',
    shortName: 'Климат Visteon Lux',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '7E4',
    tadr: '7EC',
    txId: '7E4',
    rxId: '7EC',
    sds: '1003',
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '220002',
    identCmds: ['220002', '220003'],
    dtcCmds: ['1902FF', '1902AF', '190209'],
    clearCmds: ['14FFFFFF'],
    // Реализованы идентификация (`22 00 02`), чтение/сброс DTC и безопасные ИМ (заслонка подмешивания и A/C).
    paramCmds: [],
    parserKind: 'ccs_visteon_lux_none',
    paramsNote:
      'Для Климат Visteon Lux CAN поддерживаются идентификация (22 00 02), чтение/сброс DTC и безопасные ИМ (заслонка подмешивания и компрессор A/C).',
    scanRepresentative: true,
    actuators: CCS_VISTEON_LUX_ACTUATORS
  },
  {
    id: 'ccs_visteon_superlux_can',
    name: 'Климат Visteon SuperLux (Granta / Kalina 2 CAN)',
    shortName: 'Климат Visteon SuperLux',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '7E4',
    tadr: '7EC',
    txId: '7E4',
    rxId: '7EC',
    sds: '1003',
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '220002',
    identCmds: ['220002', '220003'],
    dtcCmds: ['1902FF', '1902AF', '190209'],
    clearCmds: ['14FFFFFF'],
    // Кадр UDS `22 00 01`: декодируются режимы обдува (p[8]), рециркуляции (p[9]) и скорости вентилятора (p[10], p[15]).
    paramCmds: ['220001'],
    parserKind: 'ccs_visteon_superlux_can',
    actuators: CCS_VISTEON_SUPERLUX_ACTUATORS
  },
  {
    id: 'ccs_vesta_can',
    name: 'Климат-контроль Vesta (CAN)',
    shortName: 'Климат Vesta CAN',
    group: 'Климат / САУО',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '744',
    tadr: '764',
    txId: '744',
    rxId: '764',
    sds: '10C0',
    tp: '3E01',
    dtcProtocol: 'uds19',
    identCmd: '2280',
    identCmds: ['2280', '2180', '2181', '22F187', '22F18E'],
    dtcCmds: ['1902FF', '1902AF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    // Статусные и конфигурационные кадры климат-контроля Vesta CAN (21 04, 21 06, 21 07, 21 7D)
    paramCmds: ['2104', '2106', '2107', '217D'],
    parserKind: 'ccs_vesta_can',
    scanRepresentative: true,
    actuators: CCS_VESTA_ACTUATORS
  },

  // Электропакет / ЦБКЭ (ВАЗ, K-Line)
  {
    id: 'bcm_41',
    name: 'Электропакет / ЦБКЭ Приора (Люкс / Норма)',
    shortName: 'ЦБКЭ Приора',
    group: 'Электропакет / ЦБКЭ',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '41',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2101'],
    parserKind: 'bcm_priora',
    scanRepresentative: true,
    actuators: BCM_PRIORA_ACTUATORS
  },
  {
    id: 'bcm_kalina_norma',
    name: 'Электропакет Калина НОРМА (АПС-6.1)',
    shortName: 'ЦБКЭ Калина НОРМА',
    group: 'Электропакет / ЦБКЭ',
    brands: ['ВАЗ'],
    bus: 'KLINE',
    radr: '41',
    tadr: 'F1',
    sds: null,
    tp: '3E01',
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2130', '3110'],
    parserKind: 'bcm_kalina_norma',
    actuators: BCM_KALINA_NORMA_ACTUATORS
  },
  // Электропакет / ЦБКЭ CAN 11-bit 500 кбод (Granta / Priora 2, 2190-3840080)
  {
    id: 'bcm_granta_can',
    name: 'Электропакет / ЦБКЭ Granta / Priora 2 (CAN)',
    shortName: 'ЦБКЭ Granta / Priora 2 CAN',
    group: 'Электропакет / ЦБКЭ',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '7E7',
    tadr: '7EF',
    txId: '7E7',
    rxId: '7EF',
    sds: '1003',
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '220091',
    identCmds: ['220091', '220092', '220094', '220099'],
    dtcCmds: ['1902FF', '1902AF', '190209'],
    clearCmds: ['14FFFFFF'],
    // Кадр UDS `22 00 01`: напряжение бортсети (`u16be(d,11)*0.0234`),
    // зажигание (`d[3]&1`), блокировка дверей (`d[5]&0x80`), концевики (`d[5]&0x70`), активность ЭСП (`d[9..10]`).
    paramCmds: ['220001'],
    parserKind: 'bcm_granta_can',
    scanRepresentative: true,
    actuators: BCM_GRANTA_CAN_ACTUATORS
  },

  // Приборная панель / Cluster (LADA Vesta / Vesta NG / XRay, CAN 11-bit 500 кбод)
  {
    id: 'cluster_vesta_can',
    name: 'Приборная панель / Cluster (Vesta / Vesta NG / XRay CAN)',
    shortName: 'Приборная панель CAN',
    group: 'Приборная панель',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '743',
    tadr: '763',
    txId: '743',
    rxId: '763',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F190', '22F194', '22F195'],
    collectAllIdents: true,
    fastScanAtSt: '14',
    dtcCmds: ['1902AF', '1902FF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['22F187', '22F190', '22F194', '22F195', '22F18A'],
    parserKind: 'uds_ident_can',
    scanRepresentative: true,
    actuators: []
  },

  // CAN Gateway / ЦЭКБС-шлюз и IPDM (LADA Vesta / Vesta NG / XRay, CAN 11-bit 500 кбод)
  {
    id: 'gateway_vesta_can',
    name: 'CAN Gateway / ЦЭКБС-шлюз (Vesta / Vesta NG / XRay CAN)',
    shortName: 'CAN Gateway / Шлюз',
    group: 'Шлюз / Питание',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '710',
    tadr: '730',
    txId: '710',
    rxId: '730',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F190', '22F194', '22F195'],
    collectAllIdents: true,
    fastScanAtSt: '14',
    dtcCmds: ['1902AF', '1902FF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['22F187', '22F190', '22F194', '22F195', '22F18A'],
    parserKind: 'uds_ident_can',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'ipdm_vesta_can',
    name: 'IPDM / Блок распределения питания (Vesta / Vesta NG / XRay CAN)',
    shortName: 'IPDM / Питание CAN',
    group: 'Шлюз / Питание',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '74D',
    tadr: '76D',
    txId: '74D',
    rxId: '76D',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F190', '22F194', '22F195'],
    collectAllIdents: true,
    fastScanAtSt: '14',
    dtcCmds: ['1902AF', '1902FF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['22F187', '22F190', '22F194', '22F195', '22F18A'],
    parserKind: 'uds_ident_can',
    scanRepresentative: true,
    actuators: []
  },

  // Мультимедиа / Ассистенты (LADA Vesta / Vesta NG / XRay, CAN 11-bit 500 кбод)
  {
    id: 'era_glonass_can',
    name: 'ЭРА-ГЛОНАСС / Телематика (Vesta / Vesta NG / XRay CAN)',
    shortName: 'ЭРА-ГЛОНАСС CAN',
    group: 'Мультимедиа / Ассистенты',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '7CA',
    tadr: '7DA',
    txId: '7CA',
    rxId: '7DA',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F190', '22F194', '22F195'],
    collectAllIdents: true,
    fastScanAtSt: '14',
    dtcCmds: ['1902AF', '1902FF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['22F187', '22F190', '22F194', '22F195', '22F18A'],
    parserKind: 'uds_ident_can',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'multimedia_vesta_can',
    name: 'Мультимедиа / Аудиосистема (Vesta / Vesta NG / XRay CAN)',
    shortName: 'Мультимедиа CAN',
    group: 'Мультимедиа / Ассистенты',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '712',
    tadr: '732',
    txId: '712',
    rxId: '732',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F190', '22F194', '22F195'],
    collectAllIdents: true,
    fastScanAtSt: '14',
    dtcCmds: ['1902AF', '1902FF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['22F187', '22F190', '22F194', '22F195', '22F18A'],
    parserKind: 'uds_ident_can',
    scanRepresentative: true,
    actuators: []
  },
  {
    id: 'parktronic_vesta_can',
    name: 'Парктроник / Система помощи при парковке (Vesta / Vesta NG / XRay CAN)',
    shortName: 'Парктроник CAN',
    group: 'Мультимедиа / Ассистенты',
    brands: ['ВАЗ'],
    bus: 'CAN',
    radr: '74E',
    tadr: '76E',
    txId: '74E',
    rxId: '76E',
    sds: '1003',
    sdsFallbacks: ['10C0'],
    tp: '3E00',
    dtcProtocol: 'uds19',
    identCmd: '22F187',
    identCmds: ['22F187', '22F190', '22F194', '22F195'],
    collectAllIdents: true,
    fastScanAtSt: '14',
    dtcCmds: ['1902AF', '1902FF', '17FF00'],
    clearCmds: ['14FFFFFF', '14FF00'],
    paramCmds: ['22F187', '22F190', '22F194', '22F195', '22F18A'],
    parserKind: 'uds_ident_can',
    scanRepresentative: true,
    actuators: []
  }
];

// ---------- Парсеры живых параметров кузовных блоков ----------

export const VazBodyFrameParsers = {
  /** АБС Bosch 8.0 / Largus: кадры 21C0 + 21C2 */
  parseAbsB80(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];
    const c0 = _extractKwpPayload(frames['21C0'], 0x61, 0xc0);
    if (c0 && c0.length >= 10) {
      const fl = _round2(_u16be(c0, 2) * 0.01);
      const fr = _round2(_u16be(c0, 4) * 0.01);
      const rl = _round2(_u16be(c0, 6) * 0.01);
      const rr = _round2(_u16be(c0, 8) * 0.01);
      out.push(
        {
          id: 'wheel_fl',
          label: 'Скорость ПЛ колеса',
          value: `${fl.toFixed(2)} км/ч`,
          numericValue: fl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_fr',
          label: 'Скорость ПП колеса',
          value: `${fr.toFixed(2)} км/ч`,
          numericValue: fr,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rl',
          label: 'Скорость ЗЛ колеса',
          value: `${rl.toFixed(2)} км/ч`,
          numericValue: rl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rr',
          label: 'Скорость ЗП колеса',
          value: `${rr.toFixed(2)} км/ч`,
          numericValue: rr,
          unit: 'км/ч'
        }
      );
      if (c0.length >= 12) {
        const veh = _round2(_u16be(c0, 10) * 0.01);
        out.push({
          id: 'veh_speed',
          label: 'Скорость автомобиля',
          value: `${veh.toFixed(2)} км/ч`,
          numericValue: veh,
          unit: 'км/ч'
        });
      }
    }
    const c2 = _extractKwpPayload(frames['21C2'], 0x61, 0xc2);
    if (c2 && c2.length >= 3) {
      const volt = _round2(c2[2] * 0.08);
      out.push({
        id: 'voltage',
        label: 'Напряжение питания',
        value: `${volt.toFixed(2)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      });
      if (c2.length >= 5) {
        const brakePressed = (_s16be(c2, 3) & 0x80) !== 0;
        out.push({
          id: 'brake_pedal',
          label: 'Педаль тормоза',
          value: _onOff(brakePressed),
          numericValue: brakePressed ? 1 : 0,
          status: brakePressed ? 'info' : 'neutral'
        });
      }
    }
    return out;
  },

  /** АБС Bosch 5.3 / 8.0 / 8.1: кадры 2102 + 2103 + 2104 + 21BF */
  parseAbsB81(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];
    const p02 = _extractKwpPayload(frames['2102'], 0x61, 0x02);
    if (p02 && p02.length >= 10) {
      const fl = _round2(_u16be(p02, 2) * 0.05625);
      const fr = _round2(_u16be(p02, 4) * 0.05625);
      const rl = _round2(_u16be(p02, 6) * 0.05625);
      const rr = _round2(_u16be(p02, 8) * 0.05625);
      out.push(
        {
          id: 'wheel_fl',
          label: 'Скорость ПЛ колеса',
          value: `${fl.toFixed(2)} км/ч`,
          numericValue: fl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_fr',
          label: 'Скорость ПП колеса',
          value: `${fr.toFixed(2)} км/ч`,
          numericValue: fr,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rl',
          label: 'Скорость ЗЛ колеса',
          value: `${rl.toFixed(2)} км/ч`,
          numericValue: rl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rr',
          label: 'Скорость ЗП колеса',
          value: `${rr.toFixed(2)} км/ч`,
          numericValue: rr,
          unit: 'км/ч'
        }
      );
    }
    const p03 = _extractKwpPayload(frames['2103'], 0x61, 0x03);
    if (p03 && p03.length >= 3) {
      const volt = _round2(p03[2] * 0.0796875);
      out.push({
        id: 'voltage',
        label: 'Напряжение питания',
        value: `${volt.toFixed(2)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      });
    }
    const p04 = _extractKwpPayload(frames['2104'], 0x61, 0x04);
    if (p04 && p04.length >= 5) {
      const brake = (p04[4] & 0x20) !== 0;
      const pump = (p04[4] & 0x40) !== 0;
      const valveRelay = (p04[4] & 0x80) !== 0;
      const valvesActiveCount = p04[3].toString(2).replace(/0/g, '').length;
      out.push(
        {
          id: 'brake_pedal',
          label: 'Датчик педали тормоза',
          value: _yesNo(brake),
          numericValue: brake ? 1 : 0,
          status: brake ? 'info' : 'neutral'
        },
        {
          id: 'pump_motor',
          label: 'Мотор насоса АБС',
          value: _yesNo(pump),
          numericValue: pump ? 1 : 0,
          status: pump ? 'warn' : 'ok'
        },
        {
          id: 'valve_relay',
          label: 'Реле клапанов',
          value: _yesNo(valveRelay),
          numericValue: valveRelay ? 1 : 0,
          status: valveRelay ? 'ok' : 'warn'
        },
        {
          id: 'valves_mask',
          label: 'Активные клапаны (из 8)',
          value: `${valvesActiveCount} / 8`,
          numericValue: valvesActiveCount
        }
      );
    }
    const pbf = _extractKwpPayload(frames['21BF'], 0x61, 0xbf);
    if (pbf && pbf.length >= 3) {
      out.push({
        id: 'hydro_fill',
        label: 'Заполнение гидросистемы',
        value: _decodeFillStatus(pbf[2]),
        numericValue: pbf[2]
      });
    }
    return out;
  },

  /** АБС Bosch 9.0 K-Line: кадры 2102 + 2103 + 2104 + 21C0 + 21BF */
  parseAbsB90(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];
    const p02 = _extractKwpPayload(frames['2102'], 0x61, 0x02);
    if (p02 && p02.length >= 10) {
      const fl = _round1(_u16be(p02, 2) / 16.0);
      const fr = _round1(_u16be(p02, 4) / 16.0);
      const rl = _round1(_u16be(p02, 6) / 16.0);
      const rr = _round1(_u16be(p02, 8) / 16.0);
      out.push(
        {
          id: 'wheel_fl',
          label: 'Скорость ПЛ колеса',
          value: `${fl.toFixed(1)} км/ч`,
          numericValue: fl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_fr',
          label: 'Скорость ПП колеса',
          value: `${fr.toFixed(1)} км/ч`,
          numericValue: fr,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rl',
          label: 'Скорость ЗЛ колеса',
          value: `${rl.toFixed(1)} км/ч`,
          numericValue: rl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rr',
          label: 'Скорость ЗП колеса',
          value: `${rr.toFixed(1)} км/ч`,
          numericValue: rr,
          unit: 'км/ч'
        }
      );
      if (p02.length >= 12) {
        const veh = _round1(_u16be(p02, 10) / 16.0);
        out.push({
          id: 'veh_speed',
          label: 'Скорость автомобиля',
          value: `${veh.toFixed(1)} км/ч`,
          numericValue: veh,
          unit: 'км/ч'
        });
      }
    }
    const p03 = _extractKwpPayload(frames['2103'], 0x61, 0x03);
    if (p03 && p03.length >= 4) {
      const volt = _round2(p03[3] * 0.08);
      const pwrOn = p03[2] !== 0;
      out.push(
        {
          id: 'voltage',
          label: 'Напряжение питания',
          value: `${volt.toFixed(2)} В`,
          numericValue: volt,
          unit: 'В',
          status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
        },
        {
          id: 'relay_status',
          label: 'Питание / реле АБС',
          value: _onOff(pwrOn),
          numericValue: pwrOn ? 1 : 0,
          status: pwrOn ? 'ok' : 'warn'
        }
      );
    }
    const p04 = _extractKwpPayload(frames['2104'], 0x61, 0x04);
    if (p04 && p04.length >= 5) {
      const pump = (p04[4] & 0x40) !== 0;
      const valveRelay = (p04[4] & 0x80) !== 0;
      out.push(
        {
          id: 'pump_motor',
          label: 'Мотор насоса АБС',
          value: _yesNo(pump),
          numericValue: pump ? 1 : 0,
          status: pump ? 'warn' : 'ok'
        },
        {
          id: 'valve_relay',
          label: 'Реле клапанов',
          value: _yesNo(valveRelay),
          numericValue: valveRelay ? 1 : 0,
          status: valveRelay ? 'ok' : 'warn'
        }
      );
    }
    const pc0 = _extractKwpPayload(frames['21C0'], 0x61, 0xc0);
    if (pc0 && pc0.length >= 4) {
      const brake = (pc0[2] & 0x01) !== 0;
      const ebd = (pc0[3] & 0x01) !== 0;
      out.push(
        {
          id: 'brake_pedal',
          label: 'Педаль тормоза',
          value: _onOff(brake),
          numericValue: brake ? 1 : 0,
          status: brake ? 'info' : 'neutral'
        },
        { id: 'ebd_status', label: 'Статус EBD', value: _yesNo(ebd), numericValue: ebd ? 1 : 0 }
      );
    }
    return out;
  },

  /** ЭУР КЭМЗ: кадр 2101 */
  parseEpsKemz(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 24) return [];
    const rawSpd = _u16be(b, 2);
    const speed = rawSpd === 65496 ? 0 : Math.round(47200 / (rawSpd + 1));
    const rawRpm = _u16be(b, 4);
    const rpm = rawRpm === 65496 ? 0 : Math.round(2400000 / (rawRpm + 1));
    const volt = _round1(b[6] / 10.56);
    const torque = _round1(9.0 - _u16be(b, 9) * 0.0044);
    const current = _round1((_u16be(b, 17) * 100) / 256);
    const temp = _round1(105.0 - b[23] * 0.5687);
    const out: VazBodyParamItem[] = [
      {
        id: 'eps_torque',
        label: 'Крутящий момент на руле',
        value: `${torque.toFixed(1)} Н·м`,
        numericValue: torque,
        unit: 'Н·м'
      },
      {
        id: 'eps_speed',
        label: 'Скорость автомобиля',
        value: `${speed} км/ч`,
        numericValue: speed,
        unit: 'км/ч'
      },
      {
        id: 'eps_rpm',
        label: 'Обороты двигателя',
        value: `${rpm} об/мин`,
        numericValue: rpm,
        unit: 'об/мин'
      },
      {
        id: 'eps_current',
        label: 'Ток электродвигателя',
        value: `${current.toFixed(1)} А`,
        numericValue: current,
        unit: 'А'
      },
      {
        id: 'eps_temp',
        label: 'Температура радиатора ЭУР',
        value: `${temp.toFixed(1)} °C`,
        numericValue: temp,
        unit: '°C',
        status: temp > 85 ? 'warn' : 'ok'
      },
      {
        id: 'eps_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      }
    ];
    if (b.length >= 28) {
      const modeByte = b[27];
      const modeText =
        modeByte & 0x10
          ? 'Авария (реле откл.)'
          : modeByte & 0x02
            ? 'Компенсация'
            : modeByte & 0x01
              ? 'Готовность'
              : 'Ожидание';
      out.push({
        id: 'eps_mode',
        label: 'Режим работы ЭУР',
        value: modeText,
        status: modeByte & 0x10 ? 'warn' : 'ok'
      });
    }
    return out;
  },

  /** ЭУР Автоэлектроника / Автэл: кадр 2101 */
  parseEpsAvtel(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 25) return [];
    const speed = b[2];
    const rpm = _u16be(b, 3);
    const volt = _round1(_u16be(b, 5) / 40.65);
    const torque = _round1(_u16be(b, 9) / 200.0);
    const current = _round1(_u16be(b, 17) / 10.47);
    const temp = _round1(_s16be(b, 23) / 256.0);
    return [
      {
        id: 'eps_torque',
        label: 'Крутящий момент на руле',
        value: `${torque.toFixed(1)} Н·м`,
        numericValue: torque,
        unit: 'Н·м'
      },
      {
        id: 'eps_speed',
        label: 'Скорость автомобиля',
        value: `${speed} км/ч`,
        numericValue: speed,
        unit: 'км/ч'
      },
      {
        id: 'eps_rpm',
        label: 'Обороты двигателя',
        value: `${rpm} об/мин`,
        numericValue: rpm,
        unit: 'об/мин'
      },
      {
        id: 'eps_current',
        label: 'Ток электродвигателя',
        value: `${current.toFixed(1)} А`,
        numericValue: current,
        unit: 'А'
      },
      {
        id: 'eps_temp',
        label: 'Температура радиатора ЭУР',
        value: `${temp.toFixed(1)} °C`,
        numericValue: temp,
        unit: '°C',
        status: temp > 85 ? 'warn' : 'ok'
      },
      {
        id: 'eps_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      }
    ];
  },

  /** ЭУР Север / ДААЗ / Авиаагрегат 6: кадр 2101 */
  parseEpsSever(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 25) return [];
    const speed = b[2];
    const rpm = _u16be(b, 3);
    const volt = _round1(_u16be(b, 5) / 10.0);
    const torque = _round1(_u16be(b, 9) / 10.0);
    const current = _round1(_u16be(b, 17) / 10.0);
    const temp = _s16be(b, 23);
    return [
      {
        id: 'eps_torque',
        label: 'Крутящий момент на руле',
        value: `${torque.toFixed(1)} Н·м`,
        numericValue: torque,
        unit: 'Н·м'
      },
      {
        id: 'eps_speed',
        label: 'Скорость автомобиля',
        value: `${speed} км/ч`,
        numericValue: speed,
        unit: 'км/ч'
      },
      {
        id: 'eps_rpm',
        label: 'Обороты двигателя',
        value: `${rpm} об/мин`,
        numericValue: rpm,
        unit: 'об/мин'
      },
      {
        id: 'eps_current',
        label: 'Ток электродвигателя',
        value: `${current.toFixed(1)} А`,
        numericValue: current,
        unit: 'А'
      },
      {
        id: 'eps_temp',
        label: 'Температура радиатора ЭУР',
        value: `${temp} °C`,
        numericValue: temp,
        unit: '°C',
        status: temp > 85 ? 'warn' : 'ok'
      },
      {
        id: 'eps_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      }
    ];
  },

  /** ЭУР Авиаагрегат 3: кадр 2101 */
  parseEpsAviaagr(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 23) return [];
    const volt = _round1(_u16be(b, 2) / 250.0);
    const torque = _round1(_s16be(b, 4) / 10.0);
    const rpm = b[6] * 10;
    const current = _round1(b[15] / 2.0);
    const speed = b[16];
    const temp = b[22] - 64;
    return [
      {
        id: 'eps_torque',
        label: 'Крутящий момент на руле',
        value: `${torque.toFixed(1)} Н·м`,
        numericValue: torque,
        unit: 'Н·м'
      },
      {
        id: 'eps_speed',
        label: 'Скорость автомобиля',
        value: `${speed} км/ч`,
        numericValue: speed,
        unit: 'км/ч'
      },
      {
        id: 'eps_rpm',
        label: 'Обороты двигателя',
        value: `${rpm} об/мин`,
        numericValue: rpm,
        unit: 'об/мин'
      },
      {
        id: 'eps_current',
        label: 'Ток электродвигателя',
        value: `${current.toFixed(1)} А`,
        numericValue: current,
        unit: 'А'
      },
      {
        id: 'eps_temp',
        label: 'Температура ЭУР',
        value: `${temp} °C`,
        numericValue: temp,
        unit: '°C',
        status: temp > 85 ? 'warn' : 'ok'
      },
      {
        id: 'eps_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      }
    ];
  },

  /** ЭУР Mando: кадр 21C2 */
  parseEpsMando(raw21C2: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw21C2, 0x61, 0xc2);
    if (!b || b.length < 8) return [];
    const volt = _round1(b[2] * 0.118);
    const torque = _round1((b[3] - 128) * 0.2795);
    const targetCurrent = _round1(b[4] * 0.3);
    const speed = b[5];
    const rpm = b[6] * 20;
    const actualCurrent = _round1(b[7] * 0.3);
    return [
      {
        id: 'eps_torque',
        label: 'Крутящий момент на руле',
        value: `${torque.toFixed(1)} Н·м`,
        numericValue: torque,
        unit: 'Н·м'
      },
      {
        id: 'eps_speed',
        label: 'Скорость автомобиля',
        value: `${speed} км/ч`,
        numericValue: speed,
        unit: 'км/ч'
      },
      {
        id: 'eps_rpm',
        label: 'Обороты двигателя',
        value: `${rpm} об/мин`,
        numericValue: rpm,
        unit: 'об/мин'
      },
      {
        id: 'eps_current',
        label: 'Ток электродвигателя',
        value: `${actualCurrent.toFixed(1)} А`,
        numericValue: actualCurrent,
        unit: 'А'
      },
      {
        id: 'eps_target_current',
        label: 'Желаемый ток мотора',
        value: `${targetCurrent.toFixed(1)} А`,
        numericValue: targetCurrent,
        unit: 'А'
      },
      {
        id: 'eps_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      }
    ];
  },

  /** САУО 2110 / Калина: кадр 2101 */
  parseCcsKalina(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 11) return [];
    const dtvsRaw = ((b[5] & 0x7f) << 7) | (b[4] & 0x7f);
    const cabinTemp = _round1(dtvsRaw * -0.04073126 + 138.0);
    const evapTemp = _round1(_u16le(b, 8) / 10.0);
    const flapPos = ((b[7] & 0x7f) << 7) | (b[6] & 0x7f);
    const tempSet = _decodeTempSelectorKalina((b[2] >>> 4) & 0x0f);
    const acClutch = (b[10] & 0x01) !== 0;
    const fanBits = b[10] & 0xf0;
    const fanSpeed =
      fanBits === 0x10
        ? 'Авто'
        : fanBits === 0x20
          ? '1'
          : fanBits === 0x40
            ? '2'
            : fanBits === 0x80
              ? '3'
              : 'Выкл (0)';
    return [
      {
        id: 'cabin_temp',
        label: 'Температура салона (ДТВС)',
        value: `${cabinTemp.toFixed(1)} °C`,
        numericValue: cabinTemp,
        unit: '°C'
      },
      {
        id: 'evap_temp',
        label: 'Температура испарителя',
        value: `${evapTemp.toFixed(1)} °C`,
        numericValue: evapTemp,
        unit: '°C'
      },
      { id: 'temp_target', label: 'Задатчик температуры', value: tempSet },
      {
        id: 'flap_pos',
        label: 'Положение заслонки (ДПВ)',
        value: `${flapPos} Ом`,
        numericValue: flapPos,
        unit: 'Ом'
      },
      { id: 'fan_speed', label: 'Скорость вентилятора', value: fanSpeed },
      {
        id: 'ac_clutch',
        label: 'Муфта кондиционера',
        value: _onOff(acClutch),
        numericValue: acClutch ? 1 : 0,
        status: acClutch ? 'info' : 'neutral'
      }
    ];
  },

  /** Отопитель Приора: кадр 2101 */
  parseCcsPriora(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 12) return [];
    const dtvsRaw = ((b[5] & 0x7f) << 7) | (b[4] & 0x7f);
    const cabinTemp = _round1(dtvsRaw * -0.04073126 + 138.0);
    const evapTemp = _round1(_u16le(b, 8) / 10.0);
    const flapPos = ((b[7] & 0x7f) << 7) | (b[6] & 0x7f);
    const fanSpeed = b[10] >>> 5;
    const acClutch = (b[10] & 0x01) !== 0;
    const dirCode = b[11] & 0x0f;
    const dirLabel =
      dirCode === 1
        ? 'Обогрев'
        : dirCode === 5
          ? 'Ветровое стекло'
          : dirCode === 9
            ? 'Вентиляция'
            : '—';
    return [
      {
        id: 'cabin_temp',
        label: 'Температура салона (ДТВС)',
        value: `${cabinTemp.toFixed(1)} °C`,
        numericValue: cabinTemp,
        unit: '°C'
      },
      {
        id: 'evap_temp',
        label: 'Температура испарителя',
        value: `${evapTemp.toFixed(1)} °C`,
        numericValue: evapTemp,
        unit: '°C'
      },
      {
        id: 'temp_target',
        label: 'Задатчик температуры',
        value: _decodeTempSelectorKalina((b[2] >>> 4) & 0x0f)
      },
      {
        id: 'flap_pos',
        label: 'Положение заслонки ММР',
        value: `${flapPos}`,
        numericValue: flapPos
      },
      {
        id: 'fan_speed',
        label: 'Скорость вентилятора',
        value: `${fanSpeed}`,
        numericValue: fanSpeed
      },
      { id: 'air_dir', label: 'Направление обдува', value: dirLabel },
      {
        id: 'ac_clutch',
        label: 'Муфта кондиционера',
        value: _onOff(acClutch),
        numericValue: acClutch ? 1 : 0,
        status: acClutch ? 'info' : 'neutral'
      }
    ];
  },

  /** Климат Panasonic Приора: кадр 2101 */
  parseCcsPanasonic(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 34) return [];
    const evapTemp = _round1(_s16le(b, 8) / 10.0);
    const cabinTemp = _round1(_s16le(b, 17) / 10.0);
    const outsideTemp = _round1(_s16le(b, 19) / 10.0);
    const acClutch = (b[10] & 0x01) !== 0;
    const fanSpeed = b[30];
    const flapDeg = Math.round(b[33] / 2.0);
    const out: VazBodyParamItem[] = [
      {
        id: 'cabin_temp',
        label: 'Температура в салоне',
        value: `${cabinTemp.toFixed(1)} °C`,
        numericValue: cabinTemp,
        unit: '°C'
      },
      {
        id: 'outside_temp',
        label: 'Температура наружного воздуха',
        value: `${outsideTemp.toFixed(1)} °C`,
        numericValue: outsideTemp,
        unit: '°C'
      },
      {
        id: 'evap_temp',
        label: 'Температура испарителя',
        value: `${evapTemp.toFixed(1)} °C`,
        numericValue: evapTemp,
        unit: '°C'
      },
      {
        id: 'flap_pos',
        label: 'Положение заслонки смешения',
        value: `${flapDeg} °`,
        numericValue: flapDeg,
        unit: '°'
      },
      {
        id: 'fan_speed',
        label: 'Скорость вентилятора',
        value: `${fanSpeed}`,
        numericValue: fanSpeed
      },
      {
        id: 'ac_clutch',
        label: 'Муфта кондиционера',
        value: _onOff(acClutch),
        numericValue: acClutch ? 1 : 0,
        status: acClutch ? 'info' : 'neutral'
      }
    ];
    if (b.length >= 35) {
      const fanVolt = _round1(b[34] / 10.0);
      out.push({
        id: 'fan_volt',
        label: 'Напряжение вентилятора',
        value: `${fanVolt.toFixed(1)} В`,
        numericValue: fanVolt,
        unit: 'В'
      });
    }
    return out;
  },

  /** Климат VIS / Halla Приора: кадр 2101 */
  parseCcsHalla(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 34) return [];
    const evapTemp = _round1(_u16le(b, 8) / 10.0);
    const cabinTemp = _round1(_s16le(b, 17) / 10.0);
    const outsideTemp = _round1(_s16le(b, 19) / 10.0);
    const acClutch = (b[10] & 0x01) !== 0;
    const recirc = (b[23] & 0x04) !== 0;
    const fanModeMap = ['Выкл', 'Авто', '1', '2', '3', '4'];
    const fanMode = fanModeMap[b[15] & 0x07] || '—';
    const dirMap = ['Вентиляция', 'Тело / Ноги', 'Пол', 'Стекло / Пол', 'Стекло'];
    const airDir = dirMap[b[11]] || '—';
    const flapDeg = Math.round(b[33] / 2.0);
    return [
      {
        id: 'cabin_temp',
        label: 'Температура в салоне',
        value: `${cabinTemp.toFixed(1)} °C`,
        numericValue: cabinTemp,
        unit: '°C'
      },
      {
        id: 'outside_temp',
        label: 'Температура наружного воздуха',
        value: `${outsideTemp.toFixed(1)} °C`,
        numericValue: outsideTemp,
        unit: '°C'
      },
      {
        id: 'evap_temp',
        label: 'Температура испарителя',
        value: `${evapTemp.toFixed(1)} °C`,
        numericValue: evapTemp,
        unit: '°C'
      },
      {
        id: 'flap_pos',
        label: 'Положение заслонки смешения',
        value: `${flapDeg} °`,
        numericValue: flapDeg,
        unit: '°'
      },
      {
        id: 'fan_speed',
        label: 'Скорость вентилятора',
        value: fanMode,
        numericValue: b[15] & 0x07
      },
      { id: 'air_dir', label: 'Направление обдува', value: airDir },
      {
        id: 'ac_clutch',
        label: 'Муфта кондиционера',
        value: _onOff(acClutch),
        numericValue: acClutch ? 1 : 0,
        status: acClutch ? 'info' : 'neutral'
      },
      { id: 'recirc', label: 'Рециркуляция', value: _onOff(recirc), numericValue: recirc ? 1 : 0 }
    ];
  },

  /** Климат УАЗ до 2016: кадр 2101 */
  parseCcsUaz(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 21) return [];
    const volt = _round1(b[2] / 10.0);
    const flapMix = b[5];
    const flapDist = b[6];
    const fanLevel = b[10];
    const fanPwm = Math.round((b[11] * 100) / 255);
    const acClutch = (b[12] & 0x80) !== 0;
    const evapTemp = b[15] - 60;
    const cabinTemp = b[16] - 60;
    const modeMap: Record<number, string> = {
      1: 'Ручной',
      2: 'Auto',
      3: 'Ветр. стекло',
      4: 'Обогрев салона'
    };
    const mode = modeMap[b[20] & 0x07] || '—';
    return [
      {
        id: 'cabin_temp',
        label: 'Температура салона',
        value: `${cabinTemp} °C`,
        numericValue: cabinTemp,
        unit: '°C'
      },
      {
        id: 'evap_temp',
        label: 'Температура испарителя',
        value: `${evapTemp} °C`,
        numericValue: evapTemp,
        unit: '°C'
      },
      {
        id: 'flap_pos',
        label: 'Положение заслонки подмешивания',
        value: `${flapMix}`,
        numericValue: flapMix
      },
      {
        id: 'flap_dist',
        label: 'Положение заслонки распределения',
        value: `${flapDist}`,
        numericValue: flapDist
      },
      {
        id: 'fan_speed',
        label: 'Скорость вентилятора / ШИМ',
        value: `${fanLevel} (${fanPwm}%)`,
        numericValue: fanPwm,
        unit: '%'
      },
      {
        id: 'ac_clutch',
        label: 'Муфта кондиционера',
        value: _onOff(acClutch),
        numericValue: acClutch ? 1 : 0,
        status: acClutch ? 'info' : 'neutral'
      },
      { id: 'ccs_mode', label: 'Режим работы', value: mode },
      {
        id: 'voltage',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В'
      }
    ];
  },

  /**
   * ЦБКЭ / Электропакет Приора: разбор 16 кнопок МДВ (модуля двери водителя)
   * и концевиков из кадра `61 01 ...` (KWP2000, адрес 0x41).
   * Требует минимум 6 байт полезной нагрузки после `61 01` (d[0]..d[5]).
   */
  parseBcmPrioraMdvButtons(raw2101: string): PrioraMdvState | null {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 8) return null;
    const d = b.subarray(2);
    return {
      mirrorLeft: (d[5] & 0x40) !== 0,
      mirrorRight: (d[5] & 0x80) !== 0,
      mirrorUp: (d[5] & 0x10) !== 0,
      mirrorDown: (d[5] & 0x20) !== 0,
      mirrorSelectLeft: (d[5] & 0x01) !== 0,
      mirrorSelectRight: (d[5] & 0x02) !== 0,
      winFlUp: (d[4] & 0x02) !== 0,
      winFlDown: (d[4] & 0x01) !== 0,
      winFrUp: (d[4] & 0x08) !== 0,
      winFrDown: (d[4] & 0x04) !== 0,
      winRlUp: (d[4] & 0x20) !== 0,
      winRlDown: (d[4] & 0x10) !== 0,
      winRrUp: (d[4] & 0x80) !== 0,
      winRrDown: (d[4] & 0x40) !== 0,
      centralLock: (d[3] & 0x04) !== 0,
      rearWindowLock: (d[3] & 0x08) !== 0,
      ignition: (d[0] & 0x01) !== 0,
      doorDriver: (d[0] & 0x02) !== 0,
      doorPass: (d[0] & 0x04) !== 0,
      doorRear: (d[0] & 0x08) !== 0,
      hood: (d[0] & 0x10) !== 0,
      trunk: (d[0] & 0x20) !== 0,
      driverLockUnlocked: (d[0] & 0x80) !== 0
    };
  },

  /** ЦБКЭ / Электропакет Приора: кадр 2101 (offset 0 после '6101' = byte 2) */
  parseBcmPriora(raw2101: string): VazBodyParamItem[] {
    const b = _extractKwpPayload(raw2101, 0x61, 0x01);
    if (!b || b.length < 17) return [];
    const d = b.subarray(2);
    const ign = (d[0] & 0x01) !== 0;
    const doorDrv = (d[0] & 0x02) !== 0;
    const doorPass = (d[0] & 0x04) !== 0;
    const doorRear = (d[0] & 0x08) !== 0;
    const hood = (d[0] & 0x10) !== 0;
    const trunk = (d[0] & 0x20) !== 0;
    const drvLockOpen = (d[0] & 0x80) !== 0;
    const winFr = _windowDir((d[1] >>> 2) & 0x03);
    const winRl = _windowDir((d[1] >>> 4) & 0x03);
    const winRr = _windowDir((d[1] >>> 6) & 0x03);
    const markers = (d[2] & 0x01) !== 0;
    const lowBeam = (d[2] & 0x02) !== 0;
    const mdvWinActive = d[4] !== 0;
    const winFlMdv = d[4] & 0x02 ? 'Вверх' : d[4] & 0x01 ? 'Вниз' : 'Стоп';
    const powerOutputsActive = d[6] !== 0;
    const volt = _round1(d[14] / 20.0 + 5.2);
    return [
      {
        id: 'bcm_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      },
      {
        id: 'bcm_ign',
        label: 'Зажигание (Кл. 15)',
        value: _onOff(ign),
        numericValue: ign ? 1 : 0,
        status: ign ? 'ok' : 'neutral'
      },
      {
        id: 'door_driver',
        label: 'Дверь водителя',
        value: _openClosed(doorDrv),
        numericValue: doorDrv ? 1 : 0,
        status: doorDrv ? 'warn' : 'ok'
      },
      {
        id: 'door_pass',
        label: 'Дверь пассажира',
        value: _openClosed(doorPass),
        numericValue: doorPass ? 1 : 0,
        status: doorPass ? 'warn' : 'ok'
      },
      {
        id: 'door_rear',
        label: 'Задние двери',
        value: _openClosed(doorRear),
        numericValue: doorRear ? 1 : 0,
        status: doorRear ? 'warn' : 'ok'
      },
      {
        id: 'hood',
        label: 'Капот',
        value: _openClosed(hood),
        numericValue: hood ? 1 : 0,
        status: hood ? 'warn' : 'ok'
      },
      {
        id: 'trunk',
        label: 'Багажник',
        value: _openClosed(trunk),
        numericValue: trunk ? 1 : 0,
        status: trunk ? 'warn' : 'ok'
      },
      {
        id: 'lock_driver',
        label: 'Замок двери водителя',
        value: drvLockOpen ? 'Разблокирован' : 'Заблокирован',
        numericValue: drvLockOpen ? 1 : 0
      },
      {
        id: 'win_buttons',
        label: 'Кнопки ЭСП (ПЛ / ПП / ЗЛ / ЗП)',
        value: `${winFlMdv} / ${winFr} / ${winRl} / ${winRr}`,
        numericValue: mdvWinActive ? 1 : 0
      },
      {
        id: 'lights',
        label: 'Габариты / Ближний свет',
        value: `${_onOff(markers)} / ${_onOff(lowBeam)}`
      },
      {
        id: 'bcm_power',
        label: 'Питание выходов (ЭСП / замки)',
        value: powerOutputsActive ? 'Активно' : 'Выкл',
        numericValue: d[6]
      }
    ];
  },

  /** ЦБКЭ / Электропакет Калина НОРМА: кадры 2130 + 3110 */
  parseBcmKalinaNorma(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];
    const p3110 = _extractKwpPayload(frames['3110'], 0x71, 0x10);
    if (p3110 && p3110.length >= 6) {
      const d = p3110.subarray(2);
      const ign = (d[0] & 0x01) !== 0;
      const btnLock = (d[0] & 0x02) !== 0;
      const btnUnlock = (d[0] & 0x04) !== 0;
      const doorDrv = (d[0] & 0x08) !== 0;
      const doorRear = (d[0] & 0x10) !== 0;
      const doorPass = (d[0] & 0x20) !== 0;
      const trunk = (d[0] & 0x40) !== 0;
      const hood = (d[0] & 0x80) !== 0;
      const drvLockSensor = (d[1] & 0x01) !== 0;
      const motorCurrent = d[2];
      const volt = _round2(d[3] * 0.08);
      out.push(
        {
          id: 'bcm_volt',
          label: 'Напряжение питания блока',
          value: `${volt.toFixed(2)} В`,
          numericValue: volt,
          unit: 'В',
          status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
        },
        {
          id: 'bcm_ign',
          label: 'Зажигание (Кл. 15)',
          value: _onOff(ign),
          numericValue: ign ? 1 : 0,
          status: ign ? 'ok' : 'neutral'
        },
        {
          id: 'door_driver',
          label: 'Дверь водителя',
          value: _openClosed(doorDrv),
          numericValue: doorDrv ? 1 : 0,
          status: doorDrv ? 'warn' : 'ok'
        },
        {
          id: 'door_pass',
          label: 'Дверь пассажира',
          value: _openClosed(doorPass),
          numericValue: doorPass ? 1 : 0,
          status: doorPass ? 'warn' : 'ok'
        },
        {
          id: 'door_rear',
          label: 'Задние двери',
          value: _openClosed(doorRear),
          numericValue: doorRear ? 1 : 0,
          status: doorRear ? 'warn' : 'ok'
        },
        {
          id: 'hood',
          label: 'Капот',
          value: _openClosed(hood),
          numericValue: hood ? 1 : 0,
          status: hood ? 'warn' : 'ok'
        },
        {
          id: 'trunk',
          label: 'Багажник',
          value: _openClosed(trunk),
          numericValue: trunk ? 1 : 0,
          status: trunk ? 'warn' : 'ok'
        },
        {
          id: 'lock_buttons',
          label: 'Кнопки замков (Блок / Разблок)',
          value: `${btnLock ? 'Нажата' : '—'} / ${btnUnlock ? 'Нажата' : '—'}`
        },
        {
          id: 'lock_driver',
          label: 'Датчик блокировки вод. двери',
          value: _onOff(drvLockSensor),
          numericValue: drvLockSensor ? 1 : 0
        },
        {
          id: 'motor_current',
          label: 'Ток через моторедукторы',
          value: `${motorCurrent} А`,
          numericValue: motorCurrent,
          unit: 'А'
        }
      );
    }
    const p2130 = _extractKwpPayload(frames['2130'], 0x61, 0x30);
    if (p2130 && p2130.length >= 10) {
      const d = p2130.subarray(2);
      const guardMode = (d[0] & 0x01) !== 0;
      const lastMotorCurrent = _round1(d[4] / 10.0);
      const lastMotorVolt = _round2(d[5] * 0.08);
      out.push(
        {
          id: 'guard_mode',
          label: 'Режим охранной сигнализации',
          value: _yesNo(guardMode),
          numericValue: guardMode ? 1 : 0
        },
        {
          id: 'last_motor_pwr',
          label: 'Моторедукторы (ток / напр.)',
          value: `${lastMotorCurrent.toFixed(1)} А / ${lastMotorVolt.toFixed(2)} В`
        }
      );
    }
    return out;
  },

  /**
   * АБС Bosch 9.0 / 9.1 CAN (`7E3`/`7EB`):
   *  - Bosch 9.0 CAN: `22 FD 00` (скорость авто + 4 колеса, ×0.05625 км/ч) + `22 FD 01` (напряжение питания, ×0.08 В)
   *  - Bosch 9.1 CAN: `22 01 02` (аналогично) + `22 01 03` (аналогично)
   */
  parseAbsB90Can(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];
    const speedPayload =
      _extractCanPayload(frames['22FD00'], '22', 0x62, 0xfd, 0x00, '7EB') ||
      _extractCanPayload(frames['220102'], '22', 0x62, 0x01, 0x02, '7EB');
    if (speedPayload && speedPayload.length >= 13) {
      const d = speedPayload.subarray(3);
      const veh = _round1(_u16be(d, 0) * 0.05625);
      const fl = _round1(_u16be(d, 2) * 0.05625);
      const fr = _round1(_u16be(d, 4) * 0.05625);
      const rl = _round1(_u16be(d, 6) * 0.05625);
      const rr = _round1(_u16be(d, 8) * 0.05625);
      out.push(
        {
          id: 'wheel_fl',
          label: 'Скорость ПЛ колеса',
          value: `${fl.toFixed(1)} км/ч`,
          numericValue: fl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_fr',
          label: 'Скорость ПП колеса',
          value: `${fr.toFixed(1)} км/ч`,
          numericValue: fr,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rl',
          label: 'Скорость ЗЛ колеса',
          value: `${rl.toFixed(1)} км/ч`,
          numericValue: rl,
          unit: 'км/ч'
        },
        {
          id: 'wheel_rr',
          label: 'Скорость ЗП колеса',
          value: `${rr.toFixed(1)} км/ч`,
          numericValue: rr,
          unit: 'км/ч'
        },
        {
          id: 'veh_speed',
          label: 'Скорость автомобиля',
          value: `${veh.toFixed(1)} км/ч`,
          numericValue: veh,
          unit: 'км/ч'
        }
      );
    }

    const voltPayload =
      _extractCanPayload(frames['22FD01'], '22', 0x62, 0xfd, 0x01, '7EB') ||
      _extractCanPayload(frames['220103'], '22', 0x62, 0x01, 0x03, '7EB');
    if (voltPayload && voltPayload.length >= 4) {
      const volt = _round2(voltPayload[3] * 0.08);
      out.push({
        id: 'voltage',
        label: 'Напряжение питания',
        value: `${volt.toFixed(2)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      });
    }
    return out;
  },

  /**
   * АБС / ESP Vesta / XRay / Largus 2 (`740`/`760`):
   *  - `22 4B 00..03`: скорости колёс (uint16 BE × 0.01 км/ч)
   *  - `22 4B 04`: скорость автомобиля (uint16 BE × 0.01 км/ч)
   *  - `22 01 2F`: напряжение питания блока (uint8 × 0.1 В)
   */
  parseAbsEspVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];
    const wheelDefs: Array<{ cmd: string; lo: number; id: string; label: string }> = [
      { cmd: '224B00', lo: 0x00, id: 'wheel_fl', label: 'Скорость ПЛ колеса' },
      { cmd: '224B01', lo: 0x01, id: 'wheel_fr', label: 'Скорость ПП колеса' },
      { cmd: '224B02', lo: 0x02, id: 'wheel_rl', label: 'Скорость ЗЛ колеса' },
      { cmd: '224B03', lo: 0x03, id: 'wheel_rr', label: 'Скорость ЗП колеса' },
      { cmd: '224B04', lo: 0x04, id: 'veh_speed', label: 'Скорость автомобиля' }
    ];
    for (const def of wheelDefs) {
      const p = _extractCanPayload(frames[def.cmd], '22', 0x62, 0x4b, def.lo, '760');
      if (p && p.length >= 5) {
        const val = _round1(_u16be(p, 3) * 0.01);
        out.push({
          id: def.id,
          label: def.label,
          value: `${val.toFixed(1)} км/ч`,
          numericValue: val,
          unit: 'км/ч'
        });
      }
    }
    const pVolt = _extractCanPayload(frames['22012F'], '22', 0x62, 0x01, 0x2f, '760');
    if (pVolt && pVolt.length >= 4) {
      const volt = _round1(pVolt[3] * 0.1);
      out.push({
        id: 'voltage',
        label: 'Напряжение питания',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      });
    }
    return out;
  },

  /**
   * ЭУР Vesta CAN (`742`/`762`):
   * статусные DID UDS (`22 01 19`, `22 01 1A`, `22 01 BE`, `22 05 01`, `22 01 66`).
   */
  parseEpsVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];

    const pMode = _extractCanPayload(frames['220119'], '22', 0x62, 0x01, 0x19, '762');
    if (pMode && pMode.length >= 4) {
      const modeCode = pMode[3] & 0x07;
      const modeMap: Record<number, string> = {
        1: 'Останов ДВС',
        2: 'Повыш. мощн. (ожидание усил.)',
        3: 'Нормальный режим усиления',
        4: 'Неизвестный режим',
        5: 'Пониженное усиление',
        6: 'Сниженная мощность',
        7: 'Автопарковка'
      };
      out.push({
        id: 'eps_mode',
        label: 'Режим работы ЭУР',
        value: modeMap[modeCode] || `Код ${modeCode}`,
        numericValue: modeCode,
        status: modeCode === 3 || modeCode === 2 ? 'ok' : 'info'
      });
    }

    const pFault = _extractCanPayload(frames['22011A'], '22', 0x62, 0x01, 0x1a, '762');
    if (pFault && pFault.length >= 4) {
      const faultCode = pFault[3] & 0x03;
      const faultMap: Record<number, string> = {
        0: 'Нет серьёзных неисправностей',
        1: 'Незначительная неисправность',
        2: 'Серьёзная неисправность',
        3: 'Не используется'
      };
      out.push({
        id: 'eps_fault_state',
        label: 'Статус неисправности ЭУР',
        value: faultMap[faultCode] || `Код ${faultCode}`,
        numericValue: faultCode,
        status: faultCode === 0 ? 'ok' : faultCode === 3 ? 'neutral' : 'warn'
      });
    }

    const pCal = _extractCanPayload(frames['2201BE'], '22', 0x62, 0x01, 0xbe, '762');
    if (pCal && pCal.length >= 4) {
      const calCode = pCal[3] & 0x03;
      const calMap: Record<number, string> = {
        0: 'Не откалибровано',
        1: 'Резерв',
        2: 'Откалибровано',
        3: 'Ошибка калибровки'
      };
      out.push({
        id: 'eps_sas_cal',
        label: 'Калибровка датчика угла руля',
        value: calMap[calCode] || `Код ${calCode}`,
        numericValue: calCode,
        status: calCode === 2 ? 'ok' : calCode === 1 ? 'neutral' : 'warn'
      });
    }

    const pEng = _extractCanPayload(frames['220501'], '22', 0x62, 0x05, 0x01, '762');
    if (pEng && pEng.length >= 4) {
      const engCode = pEng[3] & 0x03;
      const engMap: Record<number, string> = {
        0: 'Стоп',
        1: 'Резерв',
        2: 'Холостой ход',
        3: 'Рабочий ход (под нагрузкой)'
      };
      out.push({
        id: 'eps_engine_state',
        label: 'Состояние ДВС (по CAN)',
        value: engMap[engCode] || `Код ${engCode}`,
        numericValue: engCode,
        status: engCode === 2 || engCode === 3 ? 'ok' : 'neutral'
      });
    }

    const pComm = _extractCanPayload(frames['220166'], '22', 0x62, 0x01, 0x66, '762');
    if (pComm && pComm.length >= 4) {
      const commCode = pComm[3] & 0x03;
      const commMap: Record<number, string> = {
        0: 'Нет ошибок',
        1: 'Ошибка идентификатора ключа',
        2: 'Ошибка счётчика ключа',
        3: 'Нет связи электромотора с ЭБУ'
      };
      out.push({
        id: 'eps_auth_state',
        label: 'Связь / аутентификация ЭУР',
        value: commMap[commCode] || `Код ${commCode}`,
        numericValue: commCode,
        status: commCode === 0 ? 'ok' : 'warn'
      });
    }

    return out;
  },

  /**
   * Климат Visteon SuperLux CAN (`7E4`/`7EC`, кадр UDS `22 00 01` -> `62 00 01 ...`):
   * декодируются направление обдува (`p[8]`), забор/рециркуляция (`p[9]`),
   * заданный режим вентилятора (`p[10]`) и фактическая скорость (`p[15]`).
   */
  parseCcsVisteonSuperluxCan(frames: Record<string, string>): VazBodyParamItem[] {
    const p = _extractCanPayload(frames['220001'], '22', 0x62, 0x00, 0x01, '7EC');
    if (!p || p.length < 16) return [];

    const distVal = p[8];
    const distMap: Record<number, string> = {
      0: 'В лицо (Vent)',
      1: 'Лицо / ноги (B/L)',
      2: 'В ноги (Floor)',
      3: 'Ноги / стекло (Mix)',
      4: 'На стекло (Def)'
    };

    const recircOn = (p[9] & 0x01) !== 0;

    const blowerReq = p[10];
    const blowerReqMap: Record<number, string> = {
      0: 'Выкл',
      1: 'Авто',
      2: 'Скорость 1',
      3: 'Скорость 2',
      4: 'Скорость 3',
      5: 'Скорость 4'
    };

    const blowerAct = p[15];
    const blowerActMap: Record<number, string> = {
      0: 'Выкл',
      1: 'Не исп.',
      2: 'Скорость 1',
      3: 'Скорость 2',
      4: 'Скорость 3',
      5: 'Скорость 4'
    };

    return [
      {
        id: 'ccs_air_dist',
        label: 'Направление обдува',
        value: distMap[distVal] || `Режим ${distVal}`,
        numericValue: distVal
      },
      {
        id: 'ccs_recirc',
        label: 'Забор воздуха',
        value: recircOn ? 'Рециркуляция (REC)' : 'Снаружи (FRE)',
        numericValue: recircOn ? 1 : 0,
        status: recircOn ? 'info' : 'ok'
      },
      {
        id: 'ccs_blower_req',
        label: 'Режим вентилятора (задано)',
        value: blowerReqMap[blowerReq] || `Код ${blowerReq}`,
        numericValue: blowerReq
      },
      {
        id: 'ccs_blower_act',
        label: 'Скорость вентилятора (факт)',
        value: blowerActMap[blowerAct] || `Код ${blowerAct}`,
        numericValue: blowerAct
      }
    ];
  },

  /**
   * Климат-контроль Vesta CAN (`744`/`764`):
   * статусные и конфигурационные кадры `21 04`, `21 06`, `21 07`, `21 7D`.
   */
  parseCcsVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
    const out: VazBodyParamItem[] = [];

    const p04 = _extractCanPayload(frames['2104'], '21', 0x61, 0x04, undefined, '764');
    if (p04 && p04.length >= 3) {
      const v = p04[2];
      const text =
        v === 1 ? 'Нет' : v === 9 ? '900 / 1000 Вт' : v === 21 ? '1500 / 1800 Вт' : `Код ${v}`;
      out.push({
        id: 'ccs_vesta_ptc',
        label: 'Электродогреватель (PTC)',
        value: text,
        numericValue: v
      });
    }

    const p06 = _extractCanPayload(frames['2106'], '21', 0x61, 0x06, undefined, '764');
    if (p06 && p06.length >= 3) {
      const v = p06[2];
      out.push({
        id: 'ccs_vesta_drive_side',
        label: 'Расположение руля',
        value: v === 1 ? 'Правое' : v === 2 ? 'Левое' : `Код ${v}`,
        numericValue: v
      });
    }

    const p07 = _extractCanPayload(frames['2107'], '21', 0x61, 0x07, undefined, '764');
    if (p07 && p07.length >= 3) {
      const v = p07[2];
      const map: Record<number, string> = {
        1: 'Внешнее упр. + муфта',
        33: 'Электрокомпрессор',
        67: 'Внутреннее упр. + муфта',
        68: 'Фиксир. объём + муфта'
      };
      out.push({
        id: 'ccs_vesta_comp_type',
        label: 'Тип компрессора A/C',
        value: map[v] || `Код ${v}`,
        numericValue: v
      });
    }

    const p7d = _extractCanPayload(frames['217D'], '21', 0x61, 0x7d, undefined, '764');
    if (p7d && p7d.length >= 3) {
      const v = p7d[2];
      out.push({
        id: 'ccs_vesta_panel_type',
        label: 'Тип панели управления',
        value: v === 1 ? 'Панель' : v === 2 ? 'Панель + дисплей' : `Код ${v}`,
        numericValue: v
      });
    }

    return out;
  },

  /**
   * ЦБКЭ CAN Granta / Priora 2 (`7E7`/`7EF`, кадр UDS `22 00 01` -> `62 00 01 <d0..d20>`):
   *  - `u16be(d, 11) * 0.0234` — напряжение бортсети (В)
   *  - `d[3] & 0x01` — состояние входа зажигания
   *  - `d[5] & 0x80` — блокировка замков дверей
   *  - `d[5] & 0x70` — состояние концевиков дверей/кузова
   *  - `d[9]` / `d[10] & 0x0F` — активность выходов ЭСП/приводов
   */
  parseBcmGrantaCan(frames: Record<string, string>): VazBodyParamItem[] {
    const p = _extractCanPayload(frames['220001'], '22', 0x62, 0x00, 0x01, '7EF');
    if (!p || p.length < 16) return [];
    const d = p.subarray(3);
    const volt = _round1(_u16be(d, 11) * 0.0234);
    const ign = (d[3] & 0x01) !== 0;
    const doorsLocked = (d[5] & 0x80) !== 0;
    const switchesBits = (d[5] >> 4) & 0x07;
    const allClosed = switchesBits === 0x07;
    const anyOpen = switchesBits !== 0x07;
    const powerOutputsActive = d[9] !== 0 || (d[10] & 0x0f) !== 0;

    return [
      {
        id: 'bcm_volt',
        label: 'Напряжение бортсети',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      },
      {
        id: 'bcm_ign',
        label: 'Зажигание (Кл. 15)',
        value: _onOff(ign),
        numericValue: ign ? 1 : 0,
        status: ign ? 'ok' : 'neutral'
      },
      {
        id: 'bcm_door_lock',
        label: 'Блокировка замков дверей',
        value: doorsLocked ? 'Заблокированы' : 'Разблокированы',
        numericValue: doorsLocked ? 1 : 0,
        status: doorsLocked ? 'info' : 'ok'
      },
      {
        id: 'bcm_switches',
        label: 'Концевики кузова (биты 4..6)',
        value: allClosed ? 'Все закрыты' : 'Есть открытая зона',
        numericValue: anyOpen ? 1 : 0,
        status: anyOpen ? 'warn' : 'ok'
      },
      {
        id: 'bcm_power',
        label: 'Активность выходов ЭСП / замков',
        value: powerOutputsActive ? 'Активно' : 'Выкл',
        numericValue: powerOutputsActive ? 1 : 0
      }
    ];
  },

  /** АМТ ZF CAN (7E1/7E9): структурированный парсер UDS DID `22 2001..2E2F` */
  parseAmtZfCan(frames: Record<string, string>): VazBodyParamItem[] {
    return parseAmtZfCanFrames(frames);
  },

  /** АКПП Jatco AY-K3 CAN (7E1/7E9): парсер многокадрового ответа `21 01` -> `61 01 ...` */
  parseJatcoAyk3Can(frames: Record<string, string>, paramGroupId?: string): VazBodyParamItem[] {
    return parseJatcoAyk3CanFrames(frames, paramGroupId);
  },

  /**
   * Стандартный безопасный UDS-парсер паспортных DID (ISO 14229-1 `22 F1xx`):
   *  - `22F187` — каталожный номер детали (Spare Part Number)
   *  - `22F190` — VIN автомобиля
   *  - `22F194` — номер ПО поставщика
   *  - `22F195` — версия ПО поставщика
   *  - `22F18A` — код поставщика
   * Неподдержанные (`7F 22 xx`, `NO DATA`) и пустые (`00`/`FF`) DID грациозно пропускаются.
   */
  parseUdsIdentCan(frames: Record<string, string>, rxId?: string): VazBodyParamItem[] {
    const specs: ReadonlyArray<{
      cmd: string;
      id: string;
      label: string;
      didHi: number;
      didLo: number;
    }> = [
      {
        cmd: '22F187',
        id: 'uds_part_number',
        label: 'Каталожный номер (F187)',
        didHi: 0xf1,
        didLo: 0x87
      },
      { cmd: '22F190', id: 'uds_vin', label: 'VIN автомобиля (F190)', didHi: 0xf1, didLo: 0x90 },
      { cmd: '22F194', id: 'uds_sw_number', label: 'Номер ПО (F194)', didHi: 0xf1, didLo: 0x94 },
      { cmd: '22F195', id: 'uds_sw_version', label: 'Версия ПО (F195)', didHi: 0xf1, didLo: 0x95 },
      {
        cmd: '22F18A',
        id: 'uds_supplier',
        label: 'Код поставщика (F18A)',
        didHi: 0xf1,
        didLo: 0x8a
      }
    ];
    const out: VazBodyParamItem[] = [];
    for (const spec of specs) {
      const raw = frames[spec.cmd];
      if (!raw || _extractCanNegativeResponse(raw, '22')) continue;
      const payload = _extractCanPayload(raw, '22', 0x62, spec.didHi, spec.didLo, rxId);
      if (!payload) continue;
      const decoded = _decodeCanIdent(payload, spec.cmd);
      if (!decoded) continue;
      out.push({
        id: spec.id,
        label: spec.label,
        value: decoded,
        status: 'info',
        category: 'Идентификация UDS (ISO 14229)'
      });
    }
    return out;
  },

  /** Диспетчер парсинга по parserKind модуля */
  parseForModule(
    mod: VazBodyModule,
    frames: Record<string, string>,
    paramGroupId?: string
  ): VazBodyParamItem[] {
    switch (mod.parserKind) {
      case 'amt_zf_can':
        return this.parseAmtZfCan(frames);
      case 'at_jatco_can':
        return this.parseJatcoAyk3Can(frames, paramGroupId);
      case 'abs_b80':
        return this.parseAbsB80(frames);
      case 'abs_b81':
        return this.parseAbsB81(frames);
      case 'abs_b90':
        return this.parseAbsB90(frames);
      case 'abs_b90_can':
        return this.parseAbsB90Can(frames);
      case 'abs_esp_vesta_can':
        return this.parseAbsEspVestaCan(frames);
      case 'eps_kemz':
        return this.parseEpsKemz(frames['2101'] || '');
      case 'eps_avtel':
        return this.parseEpsAvtel(frames['2101'] || '');
      case 'eps_sever':
        return this.parseEpsSever(frames['2101'] || '');
      case 'eps_aviaagr':
        return this.parseEpsAviaagr(frames['2101'] || '');
      case 'eps_mando':
        return this.parseEpsMando(frames['21C2'] || '');
      case 'eps_vesta_can':
        return this.parseEpsVestaCan(frames);
      case 'ccs_kalina':
        return this.parseCcsKalina(frames['2101'] || '');
      case 'ccs_priora':
        return this.parseCcsPriora(frames['2101'] || '');
      case 'ccs_panasonic':
        return this.parseCcsPanasonic(frames['2101'] || '');
      case 'ccs_halla':
        return this.parseCcsHalla(frames['2101'] || '');
      case 'ccs_uaz':
        return this.parseCcsUaz(frames['2101'] || '');
      case 'ccs_visteon_superlux_can':
        return this.parseCcsVisteonSuperluxCan(frames);
      case 'ccs_vesta_can':
        return this.parseCcsVestaCan(frames);
      case 'bcm_priora':
        return this.parseBcmPriora(frames['2101'] || '');
      case 'bcm_kalina_norma':
        return this.parseBcmKalinaNorma(frames);
      case 'bcm_granta_can':
        return this.parseBcmGrantaCan(frames);
      case 'uds_ident_can':
        return this.parseUdsIdentCan(frames, mod.rxId);
      case 'srs_none':
      case 'trans_none':
      case 'eps_none':
      case 'ccs_visteon_lux_none':
        return [];
    }
  }
};

// ---------- Сканер и клиент кузовных и вспомогательных блоков ВАЗ / ГАЗ / УАЗ (K-Line + CAN) ----------

export const VazBodyScanner = {
  getModules(): VazBodyModule[] {
    return VAZ_BODY_MODULES.slice();
  },

  getModuleById(moduleId: string): VazBodyModule | undefined {
    return VAZ_BODY_MODULES.find((m) => m.id === moduleId);
  },

  getModulesByGroup(): Record<VazBodyGroup, VazBodyModule[]> {
    const grouped: Record<VazBodyGroup, VazBodyModule[]> = {
      АБС: [],
      ЭУР: [],
      SRS: [],
      'КПП / Трансмиссия': [],
      'Климат / САУО': [],
      'Электропакет / ЦБКЭ': [],
      'Приборная панель': [],
      'Шлюз / Питание': [],
      'Мультимедиа / Ассистенты': []
    };
    for (const mod of VAZ_BODY_MODULES) {
      grouped[mod.group].push(mod);
    }
    return grouped;
  },

  getModuleAddressLabel(mod: VazBodyModule): string {
    if (mod.bus === 'CAN') {
      const tx = (mod.txId || mod.radr).toUpperCase();
      const rx = (mod.rxId || mod.tadr).toUpperCase();
      return `CAN ${tx}/${rx}`;
    }
    return `K-Line 0x${mod.radr}${mod.tadr !== 'F1' ? `/0x${mod.tadr}` : '/F1'}`;
  },

  lookupDtc(code: string, system?: DtcSystem): string {
    return lookupCatalogDtc(code, { system, brand: 'vaz' });
  },

  async _setKlineHeaderForCmd(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    cmdHex: string
  ): Promise<boolean> {
    const byteLen = Math.max(1, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2));
    // Для KWP2000 длиннее 7 байт (например ИМ клапанов АБС Bosch 8.1/9.0) форматный байт 0x80
    // сообщает ELM327 о необходимости автоматически вставить 4-й байт длины.
    const fmtByte = byteLen <= 7 ? (0x80 | byteLen).toString(16).toUpperCase() : '80';
    const resp = await elm
      .send(`AT SH ${fmtByte} ${mod.radr} ${mod.tadr || 'F1'}`, 500)
      .catch(() => '');
    return _isAtOk(resp);
  },

  async _initKlineTarget(elm: ElmTransportLike, mod: VazBodyModule): Promise<boolean> {
    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    await elm.send('AT PC', 400).catch(() => {});
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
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
    const isKlineOk = (resp: string | null | undefined): boolean => {
      const up = String(resp || '')
        .replace(/\s+/g, '')
        .toUpperCase();
      if (!up || /ERROR|UNABLE|NODATA|STOPPED|\?/.test(up)) return false;
      return up.includes('OK') || up.includes('C1');
    };

    let fi = '';
    if (elmOpts.bypassKlineInit) {
      await elm.send('AT BI', 1200).catch(() => '');
      fi = await elm.send('81', 2200).catch(() => '');
      if (hasStoppedToken(fi)) {
        await new Promise((r) => setTimeout(r, 200));
        fi = await elm.send('81', 2200).catch(() => '');
      }
    } else if (isLegacyElmV13(elm)) {
      fi = await elm.send('81', 2200).catch(() => '');
      if (hasStoppedToken(fi)) {
        await new Promise((r) => setTimeout(r, 200));
        fi = await elm.send('81', 2200).catch(() => '');
      }
    } else {
      fi = await elm.send('AT FI', 2200).catch(() => '');
      if (hasStoppedToken(fi)) {
        await new Promise((r) => setTimeout(r, 200));
        fi = await elm.send('AT FI', 2200).catch(() => '');
      }
      // Фикс Bosch ABS 9.0 K-Line: при первом BUS INIT: ERROR fallback на AT BI + 81
      if (mod.id === 'abs_b90' && isBusInitErrorResponse(fi)) {
        elm.log('info', 'АБС Bosch 9.0 K-Line: BUS INIT: ERROR на AT FI — fallback на AT BI + 81');
        await elm.send('AT BI', 1200).catch(() => '');
        fi = await elm.send('81', 2200).catch(() => '');
        if (hasStoppedToken(fi)) {
          await new Promise((r) => setTimeout(r, 200));
          fi = await elm.send('81', 2200).catch(() => '');
        }
      }
    }
    if (!isKlineOk(fi)) {
      return false;
    }
    if (mod.sds) {
      const sdsHdrOk = await this._setKlineHeaderForCmd(elm, mod, mod.sds);
      if (sdsHdrOk) {
        await elm.send(mod.sds, 1000).catch(() => '');
      }
    }
    return true;
  },

  /**
   * Инициализация CAN 11-bit 500 кбод (ISO 15765-4 / ISO-TP) для кузовного/трансмиссионного блока ВАЗ:
   * AT SP 6, AT AL, AT D0, AT SH <txId>, AT CRA <rxId>, AT FCSH <txId>,
   * AT FCSD 30 00 01, AT FCSM 1, AT CAF 1, AT SW 00 + запуск SDS (10 03 / 10 C0).
   * В режиме `fastScan` применяет короткий таймаут AT ST (`fastScanAtSt` или `19`) для быстрого пропуска
   * отсутствующих модулей без замедления сканирования, а после успешного отклика восстанавливает `AT ST 40`.
   */
  async _initCanTarget(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    options?: { fastScan?: boolean }
  ): Promise<boolean> {
    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const txId = (mod.txId || mod.radr).toUpperCase();
    const rxId = (mod.rxId || mod.tadr).toUpperCase();
    const fastScan = Boolean(options?.fastScan);
    const probeAtSt = fastScan ? (mod.fastScanAtSt || '19').toUpperCase() : '40';
    const probeTimeoutMs = fastScan ? 450 : 1200;

    await elm.send('AT PC', 400).catch(() => {});
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT SP 6',
      'AT AL',
      'AT D0',
      'AT AT 1',
      `AT ST ${probeAtSt}`,
      'AT SW 00',
      `AT SH ${txId}`,
      `AT CRA ${rxId}`,
      `AT FCSH ${txId}`,
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CAF 1'
    ]) {
      await elm.send(cmd, 500).catch(() => '');
    }

    const sessionCmds: string[] = [];
    if (mod.sds) sessionCmds.push(mod.sds);
    if (mod.sdsFallbacks?.length) {
      for (const fb of mod.sdsFallbacks) {
        if (!sessionCmds.includes(fb)) sessionCmds.push(fb);
      }
    }
    if (sessionCmds.length === 0 && mod.tp) {
      sessionCmds.push(mod.tp);
    }

    let ecuRepliedWithNegative = false;
    let online = false;
    for (let idx = 0; idx < sessionCmds.length; idx++) {
      const cmd = sessionCmds[idx];
      const reqSid = cmd.slice(0, 2).toUpperCase();
      const posSid = (Number.parseInt(reqSid, 16) + 0x40) & 0xff;
      const raw = await elm.send(cmd, probeTimeoutMs).catch(() => '');
      if (_isCanBusFatalError(raw)) {
        return false;
      }
      if (_extractCanPayload(raw, reqSid, posSid, undefined, undefined, rxId) !== null) {
        online = true;
        break;
      }
      if (_extractCanNegativeResponse(raw, reqSid) !== null) {
        // Блок физически ответил на CAN-адрес, пробуем резервную SDS (например 10 C0 после 7F 10 12)
        ecuRepliedWithNegative = true;
        continue;
      }
      // В режиме быстрого сканирования отсутствие любого ответа (NO DATA) на первый физический SDS
      // означает, что блок не установлен на автомобиле — не тратим повторный таймаут на fallback.
      if (fastScan && !ecuRepliedWithNegative) {
        break;
      }
    }
    const alive = online || ecuRepliedWithNegative;
    if (alive && fastScan && probeAtSt !== '40') {
      await elm.send('AT ST 40', 400).catch(() => '');
    }
    return alive;
  },

  /** Корректное закрытие CAN-фильтра, Flow Control и протокола после работы с CAN-модулем */
  async _closeCanTarget(elm: ElmTransportLike): Promise<void> {
    await elm.send('AT CRA', 400).catch(() => {});
    await elm.send('AT FCSM 0', 400).catch(() => {});
    await elm.send('AT PC', 400).catch(() => {});
  },

  async _initTarget(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    options?: { fastScan?: boolean }
  ): Promise<boolean> {
    return mod.bus === 'CAN'
      ? this._initCanTarget(elm, mod, options)
      : this._initKlineTarget(elm, mod);
  },

  async _closeTarget(elm: ElmTransportLike, mod: VazBodyModule): Promise<void> {
    if (mod.bus === 'CAN') {
      await this._closeCanTarget(elm);
    } else {
      await elm.send('AT PC', 400).catch(() => {});
    }
  },

  /** Прямое подключение к одному выбранному кузовному/CAN блоку (идентификация + DTC) */
  async readBodyModuleDtc(
    elm: ElmTransportLike,
    moduleId: string,
    options?: { fastScan?: boolean }
  ): Promise<VazBodyScanResult> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initTarget(elm, mod, options);
    if (!alive) {
      await this._closeTarget(elm, mod);
      return { module: mod, online: false, ident: '', dtcs: [] };
    }

    try {
      let ident = '';
      const identDetails: Record<string, string> = {};
      const identList = mod.identCmds?.length ? mod.identCmds : mod.identCmd ? [mod.identCmd] : [];
      for (const idCmd of identList) {
        if (mod.bus === 'KLINE') {
          const idHdrOk = await this._setKlineHeaderForCmd(elm, mod, idCmd);
          if (!idHdrOk) continue;
          const rawId = await elm.send(idCmd, 1200).catch(() => '');
          const b = _hexToBytes(rawId);
          if (b.length > 3 && b[0] !== 0x7f) {
            ident = _bytesToAscii(b, 2);
            if (ident) break;
          }
        } else {
          const reqSid = idCmd.slice(0, 2).toUpperCase();
          const posSid = (Number.parseInt(reqSid, 16) + 0x40) & 0xff;
          const sub1 =
            reqSid === '22' && idCmd.length >= 6
              ? Number.parseInt(idCmd.slice(2, 4), 16)
              : undefined;
          const sub2 =
            reqSid === '22' && idCmd.length >= 6
              ? Number.parseInt(idCmd.slice(4, 6), 16)
              : undefined;
          const rawId = await elm.send(idCmd, 1400).catch(() => '');
          if (_extractCanNegativeResponse(rawId, reqSid)) {
            continue;
          }
          const payload = _extractCanPayload(rawId, reqSid, posSid, sub1, sub2, mod.rxId);
          if (payload) {
            const decoded = _decodeCanIdent(payload, idCmd);
            if (decoded) {
              if (mod.collectAllIdents) {
                identDetails[idCmd.toUpperCase()] = decoded;
              } else {
                ident = decoded;
                break;
              }
            }
          }
        }
      }
      if (mod.collectAllIdents) {
        if (Object.keys(identDetails).length === 0 && mod.bus === 'CAN') {
          // Резервная идентификация KWP-over-CAN 21 80, если блок не поддержал ни один 22 F1xx
          const raw2180 = await elm.send('2180', 1200).catch(() => '');
          if (!_extractCanNegativeResponse(raw2180, '21')) {
            const p2180 = _extractCanPayload(raw2180, '21', 0x61, 0x80, undefined, mod.rxId);
            if (p2180) {
              const dec2180 = _decodeCanIdent(p2180, '2180');
              if (dec2180) identDetails['2180'] = dec2180;
            }
          }
        }
        ident = _formatUdsIdentSummary(identDetails);
      }

      const dtcSystem = _bodyGroupToDtcSystem(mod.group, mod.id);
      let dtcs: DtcCode[] = [];
      let dtcReadOk = false;
      for (const cmd of mod.dtcCmds) {
        const cmdSid = cmd.slice(0, 2).toUpperCase();
        if (mod.bus === 'KLINE') {
          const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
          if (!hdrOk) continue;
          const rawDtc = await elm.send(cmd, 1800).catch(() => '');
          const clean = _cleanHex(rawDtc).replace(new RegExp(`^(?:7F${cmdSid}78)+`), '');
          if (!clean || clean.startsWith('7F')) continue;
          const parsed = _parseKwpDtcs(rawDtc, mod.name, (c) => this.lookupDtc(c, dtcSystem));
          if (parsed !== null) {
            dtcs = parsed;
            dtcReadOk = true;
            break;
          }
        } else {
          const rawDtc = await elm.send(cmd, 2200).catch(() => '');
          if (_isCanBusFatalError(rawDtc)) {
            throw new Error(`Ошибка шины CAN при чтении DTC блока «${mod.shortName}»`);
          }
          if (_extractCanNegativeResponse(rawDtc, cmdSid)) {
            continue;
          }
          let parsed: DtcCode[] | null = null;
          if (cmdSid === '19') {
            parsed = _parseUdsDtcs(rawDtc, mod.name, dtcSystem, mod.rxId);
          } else if (cmdSid === '18' || cmdSid === '17') {
            parsed = _parseKwpCanDtcs(
              rawDtc,
              cmdSid,
              mod.name,
              (c) => this.lookupDtc(c, dtcSystem),
              mod.rxId
            );
          }
          if (parsed !== null) {
            dtcs = parsed;
            dtcReadOk = true;
            break;
          }
        }
      }
      if (!dtcReadOk) {
        throw new Error(`Блок «${mod.shortName}» вышел на связь, но не ответил на чтение ошибок`);
      }

      return {
        module: mod,
        online: true,
        ident,
        ...(Object.keys(identDetails).length > 0 ? { identDetails } : {}),
        dtcs
      };
    } finally {
      await this._closeTarget(elm, mod);
    }
  },

  /** Чтение живых параметров выбранного кузовного/CAN блока (с поддержкой подгрупп опроса) */
  async readBodyModuleParams(
    elm: ElmTransportLike,
    moduleId: string,
    options?: { paramGroupId?: string }
  ): Promise<VazBodyLiveData> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    let activeGroupId: string | undefined;
    let cmdsToPoll: readonly string[] = mod.paramCmds;
    if (mod.paramGroups && mod.paramGroups.length > 0) {
      if (options?.paramGroupId === 'ALL') {
        activeGroupId = 'ALL';
        cmdsToPoll = mod.paramCmds;
      } else {
        const targetId = options?.paramGroupId || mod.defaultParamGroupId || mod.paramGroups[0].id;
        const foundGroup = mod.paramGroups.find((g) => g.id === targetId) || mod.paramGroups[0];
        activeGroupId = foundGroup.id;
        cmdsToPoll = foundGroup.paramCmds;
      }
    }

    if (cmdsToPoll.length === 0) {
      return {
        moduleId: mod.id,
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params: [],
        rawFrames: {},
        ...(activeGroupId ? { paramGroupId: activeGroupId } : {})
      };
    }

    const alive = await this._initTarget(elm, mod);
    if (!alive) {
      await this._closeTarget(elm, mod);
      throw new Error(
        `Блок «${mod.shortName}» (${this.getModuleAddressLabel(mod)}) не ответил на инициализацию`
      );
    }

    try {
      const rawFrames: Record<string, string> = {};
      for (const cmd of cmdsToPoll) {
        if (mod.bus === 'KLINE') {
          const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
          if (!hdrOk) continue;
        }
        const raw = await elm.send(cmd, 1800).catch(() => '');
        rawFrames[cmd] = String(raw || '');
      }
      const params = VazBodyFrameParsers.parseForModule(mod, rawFrames, activeGroupId);
      const prioraMdv =
        mod.parserKind === 'bcm_priora'
          ? (VazBodyFrameParsers.parseBcmPrioraMdvButtons(rawFrames['2101'] || '') ?? undefined)
          : undefined;
      return {
        moduleId: mod.id,
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params,
        rawFrames,
        ...(activeGroupId ? { paramGroupId: activeGroupId } : {}),
        ...(prioraMdv ? { prioraMdv } : {})
      };
    } finally {
      await this._closeTarget(elm, mod);
    }
  },

  /**
   * Выполнение безопасного ИМ кузовного блока (ЦБКЭ / Климат / АБС K-Line и CAN).
   * Жёсткая защита: при переданной speed > 0 немедленно выбрасывает ошибку;
   * у всех блоков SRS массив actuators пуст и ИМ физически невозможны.
   */
  async runBodyModuleActuator(
    elm: ElmTransportLike,
    moduleId: string,
    actuatorId: string,
    options?: VazBodyActuatorRunOptions
  ): Promise<VazBodyActuatorRunResult> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');
    if (
      typeof options?.speed !== 'number' ||
      !Number.isFinite(options.speed) ||
      options.speed !== 0
    ) {
      throw new Error(
        'Исполнительные механизмы кузовных блоков разрешены только на стоянке (скорость 0 км/ч).'
      );
    }

    const action = mod.actuators.find((a) => a.id === actuatorId);
    if (!action) {
      throw new Error(
        `Исполнительный механизм «${actuatorId}» не поддерживается блоком ${mod.name}`
      );
    }

    const alive = await this._initTarget(elm, mod);
    if (!alive) {
      await this._closeTarget(elm, mod);
      throw new Error(
        `Блок «${mod.shortName}» (${this.getModuleAddressLabel(mod)}) не ответил на инициализацию`
      );
    }

    const delayFn = options?.delayFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const holdMs = options?.holdMs ?? action.durationMs;
    const sentCommands: string[] = [];
    let lastResp = '';
    let ok = false;
    let entered = false;
    let activationAttempted = false;
    let activationRejected = false;

    const sendStep = async (cmdHex: string, timeoutMs = 1800, strict = true): Promise<string> => {
      if (mod.bus === 'KLINE') {
        const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmdHex);
        if (!hdrOk) {
          if (strict) {
            throw new Error(`Адаптер не подтвердил заголовок K-Line перед командой ${cmdHex}`);
          }
          return '';
        }
      }
      sentCommands.push(cmdHex);
      const resp = strict
        ? await elm.send(cmdHex, timeoutMs)
        : await elm.send(cmdHex, timeoutMs).catch(() => '');
      lastResp = String(resp || '');
      return lastResp;
    };

    try {
      if (action.preCmd) {
        await sendStep(action.preCmd, 1200, true);
      }
      if (action.enterCmd) {
        const enterSid = action.enterCmd.slice(0, 2).toUpperCase();
        const rawEnter = await sendStep(action.enterCmd, 1500, true);
        if (mod.bus === 'CAN') {
          const neg = _extractCanNegativeResponse(rawEnter, enterSid);
          if (neg) {
            throw new Error(`Блок отклонил вход в управление ИМ (${neg.rawHex})`);
          }
        } else {
          const enterResp = _cleanHex(rawEnter).replace(new RegExp(`^(?:7F${enterSid}78)+`), '');
          if (enterResp.startsWith('7F')) {
            throw new Error(`Блок отклонил вход в управление ИМ (${enterResp})`);
          }
        }
        entered = true;
      }

      const onSid = action.onCmd.slice(0, 2).toUpperCase();
      activationAttempted = true;
      const rawOn = await sendStep(action.onCmd, 1800, true);
      const reqSid = Number.parseInt(onSid, 16);
      const posSidByte = (reqSid + 0x40) & 0xff;
      const posSidHex = posSidByte.toString(16).toUpperCase().padStart(2, '0');

      if (mod.bus === 'CAN') {
        const neg = _extractCanNegativeResponse(rawOn, onSid);
        if (neg) {
          activationRejected = true;
          throw new Error(`Блок отклонил команду ИМ «${action.label}» (${neg.rawHex})`);
        }
        ok = _extractCanPayload(rawOn, onSid, posSidByte, undefined, undefined, mod.rxId) !== null;
      } else {
        const onResp = _cleanHex(rawOn).replace(new RegExp(`^(?:7F${onSid}78)+`), '');
        if (onResp.startsWith('7F')) {
          activationRejected = true;
          throw new Error(`Блок отклонил команду ИМ «${action.label}» (${onResp})`);
        }
        const posPayload = _extractKwpPayload(rawOn, posSidByte);
        ok = posPayload !== null || onResp === posSidHex || onResp.startsWith(posSidHex);
      }

      if (holdMs > 0) {
        await delayFn(holdMs);
      }
    } finally {
      try {
        const needOff = activationAttempted && !activationRejected;
        if (action.offCmd && needOff && elm.isConnected) {
          if (action.preCmd === '3E') {
            await sendStep(action.preCmd, 1000, false);
          }
          await sendStep(action.offCmd, 1500, false);
        }
        if (action.releaseCmd && (entered || needOff) && elm.isConnected) {
          await sendStep(action.releaseCmd, 1200, false);
        }
      } finally {
        await this._closeTarget(elm, mod);
      }
    }

    return {
      ok,
      moduleId: mod.id,
      actuatorId: action.id,
      sentCommands,
      response: lastResp
    };
  },

  async clearBodyModuleDtc(elm: ElmTransportLike, moduleId: string): Promise<boolean> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initTarget(elm, mod);
    if (!alive) {
      await this._closeTarget(elm, mod);
      return false;
    }

    try {
      let ok = false;
      for (const cmd of mod.clearCmds) {
        if (mod.bus === 'KLINE') {
          const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
          if (!hdrOk) continue;
          const raw = await elm.send(cmd, 2000).catch(() => '');
          if (_extractKwpPayload(raw, 0x54) !== null) {
            ok = true;
            break;
          }
        } else {
          const raw = await elm.send(cmd, 2500).catch(() => '');
          if (_extractCanPayload(raw, '14', 0x54, undefined, undefined, mod.rxId) !== null) {
            ok = true;
            break;
          }
        }
      }
      return ok;
    } finally {
      await this._closeTarget(elm, mod);
    }
  },

  /**
   * Автосканирование уникальных физических адресов кузовных и CAN-блоков:
   *  - K-Line: 9 адресов (01, 04, 22, 28/F0, 2C, 30, 41, 60, B1)
   *  - CAN 11-bit: 15 пар TX/RX (7E3/7EB, 740/760, 742/762, 7E5/7ED, 752/772, 7E1/7E9,
   *    7E4/7EC, 744/764, 7E7/7EF, 743/763, 710/730, 74D/76D, 7CA/7DA, 712/732, 74E/76E)
   * Поддерживает фильтрацию по группе (`group`) и шине (`bus: 'KLINE' | 'CAN' | 'ALL'`).
   */
  async scanAllBodyModules(
    elm: ElmTransportLike,
    options?: { group?: VazBodyGroup; bus?: VazBodyBusFilter }
  ): Promise<VazBodyScanResult[]> {
    const busFilter = options?.bus && options.bus !== 'ALL' ? options.bus : null;
    const candidates = VAZ_BODY_MODULES.filter((mod) => {
      if (options?.group && mod.group !== options.group) return false;
      if (busFilter && mod.bus !== busFilter) return false;
      return Boolean(mod.scanRepresentative);
    });
    const found: VazBodyScanResult[] = [];
    for (const mod of candidates) {
      try {
        const res = await this.readBodyModuleDtc(elm, mod.id, { fastScan: true });
        if (res.online) found.push(res);
      } catch {
        // ignore offline module error
      }
    }
    return found;
  }
};
