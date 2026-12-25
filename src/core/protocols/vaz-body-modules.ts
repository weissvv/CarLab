/**
 * Выделенный модуль диагностики кузовных и вспомогательных блоков
 * ВАЗ / ГАЗ / УАЗ по K-Line (ELM327):
 *  - АБС: Bosch 8.0/Largus (0x01), Bosch 5.3/8.0/8.1 (0x22), Bosch 9.0 K-Line (0x22)
 *  - SRS: Autoliv ACU3 (0x2C), Largus (0x2C)
 *  - ЭУР: КЭМЗ, Автэл, Север/ДААЗ, Авиаагрегат 3 (0x30), Авиаагрегат 6 (0x60), Mando (0x04)
 *  - Климат / САУО: 2110/Калина, Отопитель Приора, Panasonic, VIS/Halla (0xB1), Климат УАЗ до 2016 (0x28/0xF0)
 *  - Электропакет / ЦБКЭ: Приора (0x41), Калина НОРМА / АПС-6.1 (0x41)
 *
 * Адреса (RADR/TADR), команды (SDS/TP/ident/DTC/параметры/ИМ) и смещения байтов
 * соответствуют спецификациям KWP2000 (ISO 14230) для кузовных блоков ВАЗ / ГАЗ / УАЗ.
 */

import { type DtcSystem, lookupDtc as lookupCatalogDtc } from '../dtc-catalog';
import { getActiveElmOptions, getSpacesAtCommand } from '../elm-options';
import type { DtcCode, ElmTransportLike } from '../types';
import { isBusInitErrorResponse, isLegacyElmV13 } from './kline-helpers';
import {
  hasStoppedToken,
  looksLikeKwpHeaderedFrame,
  parseKwpFrame,
  stripDataErrorTail
} from './kwp-frame';

export type VazBodyGroup = 'АБС' | 'ЭУР' | 'SRS' | 'Климат / САУО' | 'Электропакет / ЦБКЭ';

export const VAZ_BODY_GROUPS: readonly VazBodyGroup[] = Object.freeze([
  'АБС',
  'ЭУР',
  'SRS',
  'Климат / САУО',
  'Электропакет / ЦБКЭ'
]);

export type VazBodyBrand = 'ВАЗ' | 'ГАЗ' | 'УАЗ';

export type VazBodyParserKind =
  | 'abs_b80'
  | 'abs_b81'
  | 'abs_b90'
  | 'srs_none'
  | 'eps_kemz'
  | 'eps_avtel'
  | 'eps_sever'
  | 'eps_aviaagr'
  | 'eps_mando'
  | 'ccs_kalina'
  | 'ccs_priora'
  | 'ccs_panasonic'
  | 'ccs_halla'
  | 'ccs_uaz'
  | 'bcm_priora'
  | 'bcm_kalina_norma';

export interface VazBodyParamItem {
  id: string;
  label: string;
  value: string;
  numericValue?: number;
  unit?: string;
  status?: 'ok' | 'warn' | 'info' | 'neutral';
}

export interface VazBodyLiveData {
  moduleId: string;
  moduleName: string;
  group: VazBodyGroup;
  timestamp: number;
  params: VazBodyParamItem[];
  rawFrames: Record<string, string>;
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
  bus: 'KLINE';
  radr: string;
  tadr: string;
  sds: string | null;
  tp: string;
  identCmd: string;
  dtcCmds: string[];
  clearCmds: string[];
  paramCmds: string[];
  parserKind: VazBodyParserKind;
  /** Представитель уникальной физической пары RADR/TADR для быстрого автоскана */
  scanRepresentative?: boolean;
  actuators: readonly VazBodyActuatorAction[];
}

export interface VazBodyScanResult {
  module: VazBodyModule;
  online: boolean;
  ident: string;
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

function _bodyGroupToDtcSystem(group?: string): DtcSystem | undefined {
  if (group === 'ЭУР') return 'eps';
  if (group === 'АБС') return 'abs';
  if (group === 'SRS') return 'srs';
  if (group === 'Климат / САУО') return 'climate';
  if (group === 'Электропакет / ЦБКЭ' || group === 'Электропакет') return 'bcm';
  return undefined;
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
  _makeAbs81Actuator('02', 'abs81_lamp_abs', 'Сигнальная лампа ABS'),
  _makeAbs81Actuator('0E', 'abs81_lamp_ebd', 'Сигнальная лампа EBD'),
  _makeAbs81Actuator('22', 'abs81_pump_relay', 'Реле электронасоса'),
  _makeAbs81Actuator('30', 'abs81_fl_in', 'ПЛ впускной клапан'),
  _makeAbs81Actuator('32', 'abs81_fl_out', 'ПЛ выпускной клапан'),
  _makeAbs81Actuator('34', 'abs81_fr_in', 'ПП впускной клапан'),
  _makeAbs81Actuator('36', 'abs81_fr_out', 'ПП выпускной клапан'),
  _makeAbs81Actuator('38', 'abs81_rr_in', 'ЗП впускной клапан'),
  _makeAbs81Actuator('3A', 'abs81_rr_out', 'ЗП выпускной клапан'),
  _makeAbs81Actuator('3C', 'abs81_rl_in', 'ЗЛ впускной клапан'),
  _makeAbs81Actuator('3E', 'abs81_rl_out', 'ЗЛ выпускной клапан')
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
  _makeAbs90Actuator('02', '0400', 'abs90_lamp_abs', 'Сигнальная лампа ABS'),
  _makeAbs90Actuator('0E', '0400', 'abs90_lamp_ebd', 'Сигнальная лампа EBD'),
  _makeAbs90Actuator('22', '0400', 'abs90_pump_relay', 'Реле электронасоса'),
  _makeAbs90Actuator('30', '0064', 'abs90_fl_in', 'ПЛ впускной клапан'),
  _makeAbs90Actuator('32', '0064', 'abs90_fl_out', 'ПЛ выпускной клапан'),
  _makeAbs90Actuator('34', '0064', 'abs90_fr_in', 'ПП впускной клапан'),
  _makeAbs90Actuator('36', '0064', 'abs90_fr_out', 'ПП выпускной клапан'),
  _makeAbs90Actuator('38', '0064', 'abs90_rr_in', 'ЗП впускной клапан'),
  _makeAbs90Actuator('3A', '0064', 'abs90_rr_out', 'ЗП выпускной клапан'),
  _makeAbs90Actuator('3C', '0064', 'abs90_rl_in', 'ЗЛ впускной клапан'),
  _makeAbs90Actuator('3E', '0064', 'abs90_rl_out', 'ЗЛ выпускной клапан')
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
  }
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
    identCmd: '1A80',
    dtcCmds: ['1800FF00', '1802FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: ['2102', '2103', '2104', '21C0', '21BF'],
    parserKind: 'abs_b90',
    actuators: ABS_B90_ACTUATORS
  },

  // SRS (ВАЗ, K-Line — только чтение/сброс DTC, без ИМ из соображений безопасности)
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
    identCmd: '2180',
    dtcCmds: ['1800FF00', '17FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: [],
    parserKind: 'srs_none',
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
    identCmd: '2180',
    dtcCmds: ['17FF00', '1800FF00'],
    clearCmds: ['14FF00', '14'],
    paramCmds: [],
    parserKind: 'srs_none',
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

  /** Диспетчер парсинга по parserKind модуля */
  parseForModule(mod: VazBodyModule, frames: Record<string, string>): VazBodyParamItem[] {
    switch (mod.parserKind) {
      case 'abs_b80':
        return this.parseAbsB80(frames);
      case 'abs_b81':
        return this.parseAbsB81(frames);
      case 'abs_b90':
        return this.parseAbsB90(frames);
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
      case 'bcm_priora':
        return this.parseBcmPriora(frames['2101'] || '');
      case 'bcm_kalina_norma':
        return this.parseBcmKalinaNorma(frames);
      case 'srs_none':
        return [];
    }
  }
};

// ---------- Сканер и клиент кузовных блоков ВАЗ / ГАЗ / УАЗ (K-Line) ----------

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
      'Климат / САУО': [],
      'Электропакет / ЦБКЭ': []
    };
    for (const mod of VAZ_BODY_MODULES) {
      grouped[mod.group].push(mod);
    }
    return grouped;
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

  /** Прямое подключение к одному выбранному кузовному блоку (идентификация + DTC) */
  async readBodyModuleDtc(elm: ElmTransportLike, moduleId: string): Promise<VazBodyScanResult> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initKlineTarget(elm, mod);
    if (!alive) {
      await elm.send('AT PC', 400).catch(() => {});
      return { module: mod, online: false, ident: '', dtcs: [] };
    }

    try {
      let ident = '';
      if (mod.identCmd) {
        const idHdrOk = await this._setKlineHeaderForCmd(elm, mod, mod.identCmd);
        if (idHdrOk) {
          const rawId = await elm.send(mod.identCmd, 1200).catch(() => '');
          const b = _hexToBytes(rawId);
          if (b.length > 3 && b[0] !== 0x7f) {
            ident = _bytesToAscii(b, 2);
          }
        }
      }

      let dtcs: DtcCode[] = [];
      let dtcReadOk = false;
      for (const cmd of mod.dtcCmds) {
        const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
        if (!hdrOk) continue;
        const rawDtc = await elm.send(cmd, 1800).catch(() => '');
        const cmdSid = cmd.slice(0, 2).toUpperCase();
        const clean = _cleanHex(rawDtc).replace(new RegExp(`^(?:7F${cmdSid}78)+`), '');
        if (!clean || clean.startsWith('7F')) continue;
        const parsed = _parseKwpDtcs(rawDtc, mod.name, (c) =>
          this.lookupDtc(c, _bodyGroupToDtcSystem(mod.group))
        );
        if (parsed !== null) {
          dtcs = parsed;
          dtcReadOk = true;
          break;
        }
      }
      if (!dtcReadOk) {
        throw new Error(`Блок «${mod.shortName}» вышел на связь, но не ответил на чтение ошибок`);
      }

      return { module: mod, online: true, ident, dtcs };
    } finally {
      await elm.send('AT PC', 400).catch(() => {});
    }
  },

  /** Чтение живых параметров выбранного кузовного блока */
  async readBodyModuleParams(elm: ElmTransportLike, moduleId: string): Promise<VazBodyLiveData> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    if (mod.paramCmds.length === 0) {
      return {
        moduleId: mod.id,
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params: [],
        rawFrames: {}
      };
    }

    const alive = await this._initKlineTarget(elm, mod);
    if (!alive) {
      await elm.send('AT PC', 400).catch(() => {});
      throw new Error(`Блок «${mod.shortName}» (0x${mod.radr}) не ответил на инициализацию K-Line`);
    }

    try {
      const rawFrames: Record<string, string> = {};
      for (const cmd of mod.paramCmds) {
        const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
        if (!hdrOk) continue;
        const raw = await elm.send(cmd, 1800).catch(() => '');
        rawFrames[cmd] = String(raw || '');
      }
      const params = VazBodyFrameParsers.parseForModule(mod, rawFrames);
      return {
        moduleId: mod.id,
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params,
        rawFrames
      };
    } finally {
      await elm.send('AT PC', 400).catch(() => {});
    }
  },

  /**
   * Выполнение безопасного ИМ кузовного блока (ЦБКЭ / Климат / АБС).
   * Жёсткая защита: при переданной speed > 0 немедленно выбрасывает ошибку.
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

    const alive = await this._initKlineTarget(elm, mod);
    if (!alive) {
      await elm.send('AT PC', 400).catch(() => {});
      throw new Error(`Блок «${mod.shortName}» (0x${mod.radr}) не ответил на инициализацию K-Line`);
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
      const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmdHex);
      if (!hdrOk) {
        if (strict) {
          throw new Error(`Адаптер не подтвердил заголовок K-Line перед командой ${cmdHex}`);
        }
        return '';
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
        const enterResp = _cleanHex(await sendStep(action.enterCmd, 1500, true)).replace(
          new RegExp(`^(?:7F${enterSid}78)+`),
          ''
        );
        if (enterResp.startsWith('7F')) {
          throw new Error(`Блок отклонил вход в управление ИМ (${enterResp})`);
        }
        entered = true;
      }

      const onSid = action.onCmd.slice(0, 2).toUpperCase();
      activationAttempted = true;
      const rawOn = await sendStep(action.onCmd, 1800, true);
      const onResp = _cleanHex(rawOn).replace(new RegExp(`^(?:7F${onSid}78)+`), '');
      if (onResp.startsWith('7F')) {
        activationRejected = true;
        throw new Error(`Блок отклонил команду ИМ «${action.label}» (${onResp})`);
      }
      const reqSid = Number.parseInt(action.onCmd.slice(0, 2), 16);
      const posSidByte = (reqSid + 0x40) & 0xff;
      const posSidHex = posSidByte.toString(16).toUpperCase().padStart(2, '0');
      const posPayload = _extractKwpPayload(rawOn, posSidByte);
      ok = posPayload !== null || onResp === posSidHex || onResp.startsWith(posSidHex);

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
        await elm.send('AT PC', 400).catch(() => {});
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

    const alive = await this._initKlineTarget(elm, mod);
    if (!alive) {
      await elm.send('AT PC', 400).catch(() => {});
      return false;
    }

    try {
      let ok = false;
      for (const cmd of mod.clearCmds) {
        const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
        if (!hdrOk) continue;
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

  /**
   * Автосканирование уникальных K-Line адресов кузовных блоков
   * (01, 04, 22, 28/F0, 2C, 30, 41, 60, B1 — по одному представителю на физический адрес).
   */
  async scanAllBodyModules(
    elm: ElmTransportLike,
    options?: { group?: VazBodyGroup }
  ): Promise<VazBodyScanResult[]> {
    const candidates = VAZ_BODY_MODULES.filter((mod) => {
      if (options?.group && mod.group !== options.group) return false;
      return Boolean(mod.scanRepresentative);
    });
    const found: VazBodyScanResult[] = [];
    for (const mod of candidates) {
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
