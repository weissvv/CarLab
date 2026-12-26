/**
 * VehicleProfileManager — управление профилями автомобилей (ВАЗ М73 + иномарки OBD-II / CAN / UDS)
 * и импорт открытых форматов расширенных датчиков:
 *  - OBDb JSON (github.com/OBDb)
 *  - Torque Pro CSV (Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header)
 */

import { FormulaEngine } from './formula-engine';
import {
  buildCatalogStubProfile,
  getCachedCatalogProfile,
  getCatalogEntryById,
  getCatalogIndex,
  isCatalogProfileId,
  loadCatalogProfile,
  type ProfileCatalogIndexEntry
} from './profiles-catalog';
import type { BaseProtocol } from './protocols/base';
import { ItelmaM73Protocol, type M73ProtocolOptions } from './protocols/m73';
import { MikasKwpProtocol } from './protocols/mikas-kwp';
import { Obd2Protocol } from './protocols/obd2';
import { VagTp20Protocol } from './protocols/vag-tp20';
import { VazExtendedProtocol } from './protocols/vaz';
import type {
  CustomPidDef,
  ElmTransportLike,
  KeyValueStorage,
  ObdbBitFormat,
  UdsEcuTarget,
  VehicleProfile
} from './types';

const STORAGE_ACTIVE_PROFILE = 'carlab_active_profile_id_v1';
const STORAGE_CUSTOM_PROFILES = 'carlab_custom_profiles_v1';
const STORAGE_PROFILE_USER_PIDS = 'carlab_profile_user_pids_v1';

export const READ_ONLY_DIAG_SIDS: ReadonlySet<string> = new Set([
  '01',
  '02',
  '05',
  '06',
  '09',
  '1A',
  '21',
  '22',
  '23'
]);

export const BUILTIN_PROFILES: VehicleProfile[] = [
  {
    id: 'vaz_auto',
    name: 'Автоопределение ВАЗ / LADA',
    shortBadge: 'ВАЗ Авто',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    recommended: true,
    description:
      'Рекомендуется, если не знаете тип блока. Сам определит ЭБУ на Priora, Kalina, Granta, Vesta, Niva, Samara и 2110–2115.',
    protocolType: 'vaz_ext',
    ecuFamily: 'auto',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m73',
    name: 'Итэлма / Автэл М73 (полная)',
    shortBadge: 'М73',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, Samara-2, 2110–2112, Классика: все 72 параметра, проверка датчиков, тесты реле/форсунок и сброс.',
    protocolType: 'm73',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_j72',
    name: 'Январь 7.2',
    shortBadge: 'Я7.2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2110–2115, Kalina, Классика (2004–2008): параметры 21 01, АЦП 21 03, ошибки, тесты ИМ, регуляторы CO и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_j72',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_b797',
    name: 'Bosch M7.9.7 / M7.9.7+',
    shortBadge: 'B797',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, 2110–2115, Niva, Chevrolet Niva: параметры 21 01, АЦП 21 03, регистратор 21 05, тесты ИМ, сброс и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_b797',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m74',
    name: 'Итэлма М74 (е-газ)',
    shortBadge: 'М74',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Kalina, Samara, ранние Granta с электронным газом: параметры 21 01, АЦП 21 03, ошибки, тесты ИМ, сброс и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m74_can',
    name: 'Итэлма М74 CAN / М74.5',
    shortBadge: 'М74C',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta, Kalina 2, Priora (с 2012 года): быстрый UDS-опрос 22 00 01, АЦП, регистратор, тесты ИМ и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_can',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74_can_map',
    name: 'Итэлма М74 CAN (MAP)',
    shortBadge: 'М74 MAP',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta, Kalina 2, Datsun с ДАД (MAP): быстрый UDS-опрос 22 00 01 (давление впуска), АЦП, регистратор, тесты ИМ и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_can_map',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m75',
    name: 'Итэлма М75',
    shortBadge: 'М75',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Granta (16 клапанов): быстрый UDS-опрос по CAN (или K-Line), АЦП, регистратор, тесты ИМ и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m75',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m86',
    name: 'Итэлма М86',
    shortBadge: 'М86',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Vesta, XRAY, Granta FL, Largus: быстрый UDS-опрос 22 00 01, АЦП, регистратор, тесты ИМ и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m86',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_me1797',
    name: 'Bosch ME17.9.7 / ME17.9.71',
    shortBadge: 'ME17',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, Niva 4×4, Chevrolet Niva, УАЗ: диагностика по K-Line или CAN UDS (ИМ, АЦП, ошибки).',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_me1797',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_ems31xx',
    name: 'Renault / Continental EMS3132 / EMS3120 / EMS3125',
    shortBadge: 'EMS31',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Largus (EMS3132 K-Line / EMS3120 CAN), Vesta и XRAY (EMS3125 CAN): паспорт 21 80 / UDS, телеметрия с OBD-II fallback, ошибки и тесты ИМ.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_ems31xx',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_j5',
    name: 'Январь 5.1 / VS 5.1 / Bosch M1.5.4',
    shortBadge: 'Я5.1',
    category: 'vaz',
    group: 'Ранние ВАЗ (K-Line)',
    description:
      'ВАЗ 2108–2115, 2110–2112 (R83 / Евро-2): параметры 21 01, АЦП 21 03, тесты ИМ, регуляторы и коррекция CO (R83).',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_j5',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_mp70',
    name: 'Bosch MP7.0 (Евро-2 / Евро-3)',
    shortBadge: 'MP7.0',
    category: 'vaz',
    group: 'Ранние ВАЗ (K-Line)',
    description:
      'ВАЗ 2110–2112, Нива 21214 / 2123 (адрес K-Line 0x11): параметры 21 01, АЦП, тесты ИМ (31 10) и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_mp70',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_auto',
    name: 'Автоопределение Микас (KWP2000)',
    shortBadge: 'Микас Авто',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    recommended: true,
    description:
      'Автоопределение ЭБУ ГАЗ, УАЗ и ЗАЗ по K-Line (Микас 7.6, 10.3 / 11.3 / 11.4+, Микас 11 / VS8 / 11CR / 11MT / 11ET, Микас 12 / 12.3 / 12.48).',
    protocolType: 'mikas_kwp',
    ecuFamily: 'auto',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'zaz_mikas76',
    name: 'Микас 7.6 (ЗАЗ Sens / Шанс)',
    shortBadge: 'М7.6',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ЗАЗ Sens, Славута, Таврия: параметры 21 01, АЦП 21 E2, ошибки DTC, тесты ИМ и сброс с инициализацией.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'zaz_mikas76',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_10_3',
    name: 'Микас 10.3 / 11.3 / 11.4+ (ГАЗ / УАЗ / ЗАЗ)',
    shortBadge: 'М10.3',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'Газель (УМЗ-4216), УАЗ, ЗАЗ Sens / Chance: телеметрия 21 01, АЦП, ошибки, ИМ, регуляторы ХХ/РХХ/КПА и сброс.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_10_3',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_11_e2',
    name: 'Микас 11 / VS8 (Евро-2)',
    shortBadge: 'М11 E2',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗ Волга / Газель (ЗМЗ-40522), УАЗ (ЗМЗ-409): параметры 21 01, АЦП 21 03, ошибки, 4 катушки/форсунки и сброс.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_11_e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_11_cr',
    name: 'Микас 11CR (Евро-3, Chrysler)',
    shortBadge: 'М11CR',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗ Волга / Газель с ДВС Chrysler 2.4L DOHC: параметры 21 07 / 21 01, АЦП 21 03, ошибки и базовые ИМ.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_11_cr',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_11_mt',
    name: 'Микас 11MT (Евро-3, мех. дроссель)',
    shortBadge: 'М11MT',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗ / УАЗ Евро-3 с механическим дросселем: параметры 21 07 / 21 01, АЦП 21 03, ошибки и тесты ИМ.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_11_mt',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_11_et',
    name: 'Микас 11ET (Евро-3, е-газ)',
    shortBadge: 'М11ET',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'Газель (ЗМЗ-40524) с электронным дросселем: параметры 21 07 / 21 01, АЦП 21 03, ошибки и ИМ.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_11_et',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_12',
    name: 'Микас 12 (ГАЗ: УМЗ-4216 / EvoTech A274 / ГБО)',
    shortBadge: 'М12',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель Бизнес / Next (УМЗ-421647, EvoTech A274, в т.ч. битопливные CNG/LPG): параметры 21 07 / 21 09, АЦП 21 03, пропуски 21 04, регистратор 21 05, ИМ и сброс.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_12_cng',
    name: 'Микас 12 CNG / LPG (ГАЗ, битопливо ГБО)',
    shortBadge: 'М12 ГБО',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель Бизнес / Next CNG/LPG (УМЗ-421647, EvoTech A274 битопливо): газовые параметры 21 09, газовые форсунки 1–4, запорные клапаны 1–3, клапан редуктора, переключение Газ/Бензин и сервис дросселя.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_cng',
    protocolCode: '5',
    bifuel: true,
    builtin: true
  },
  {
    id: 'mikas_12_3',
    name: 'Микас 12.3 (ГАЗ: УМЗ-42164, е-газ)',
    shortBadge: 'М12.3',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель Бизнес (УМЗ-42164, Евро-4): телеметрия 21 E1, АЦП 21 F0 / 21 03, ошибки DTC, тесты ИМ, калибровки УОЗ/RCOD/RCOK/октан-корректор и калибровка дросселя.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_3',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_12_3_v8',
    name: 'Микас 12.3 V8 (ГАЗ-3307 / ПАЗ, 8 цилиндров)',
    shortBadge: 'М12.3 V8',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗ / ПАЗ с ДВС V8 (ЗМЗ-511 / 523, Микас 12.3): телеметрия 21 E1, 8 форсунок и 8 каналов зажигания, калибровки УОЗ/RCOD/RCOK/октан-корректор и сервисные сбросы.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_3_v8',
    protocolCode: '5',
    cylinderCount: 8,
    builtin: true
  },
  {
    id: 'mikas_12_48',
    name: 'Микас 12.48 (ГАЗ: ЗМЗ-405 / 409, е-газ)',
    shortBadge: 'М12.48',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель / Соболь (ЗМЗ-405 / 409 / УМЗ-4216, Евро-4/5): параметры 21 07 / 21 09, АЦП 21 03, пропуски 21 04, регистратор 21 05, ИМ и сброс.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_48',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'obd2_auto',
    name: 'Автоопределение (Рекомендуется)',
    shortBadge: 'Авто',
    category: 'foreign',
    group: 'Иномарки',
    recommended: true,
    description:
      'Подходит для большинства иномарок с 2001 года (Toyota, Kia, Hyundai, Ford, Nissan, Mazda, Renault, BMW и др.).',
    protocolType: 'obd2',
    protocolCode: '0',
    defaultHeader: '',
    useObd2: true,
    enableUdsScan: false,
    customPids: [],
    builtin: true
  },
  {
    id: 'obd2_uds_can11',
    name: 'Современные иномарки (расширенный)',
    shortBadge: 'Авто+',
    category: 'foreign',
    group: 'Иномарки',
    description:
      'Авто с 2008 года: двигатель, АКПП и дополнительные блоки, расширенное чтение и сброс ошибок.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    customPids: [],
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель' },
      { tx: '7E1', rx: '7E9', name: 'Коробка передач (АКПП)' },
      { tx: '7E2', rx: '7EA', name: 'Гибрид / Силовой модуль' },
      { tx: '7E4', rx: '7EC', name: 'Высоковольтная батарея' }
    ],
    builtin: true
  },
  {
    id: 'obd2_can29',
    name: 'Honda / Acura / Volvo / Fiat / PSA',
    shortBadge: 'Honda+',
    category: 'foreign',
    group: 'Иномарки',
    description:
      'Специальный режим, если «Автоопределение» не подключилось (Honda, Acura, Volvo, Fiat, часть Peugeot/Citroën).',
    protocolType: 'obd2',
    protocolCode: '7',
    defaultHeader: '18DB33F1',
    useObd2: true,
    enableUdsScan: false,
    customPids: [],
    builtin: true
  },
  {
    id: 'obd2_kwp_iso',
    name: 'Иномарки 1998–2008 годов',
    shortBadge: '98–08',
    category: 'foreign',
    group: 'Иномарки',
    description:
      'Режим для более старых иномарок (1998–2008 гг.) до перехода на современную цифровую шину.',
    protocolType: 'obd2',
    protocolCode: '0',
    defaultHeader: '',
    useObd2: true,
    enableUdsScan: false,
    customPids: [],
    builtin: true
  },
  {
    id: 'vag_tp20',
    name: 'VAG 2004–2012 (VW / Audi / Skoda / SEAT)',
    shortBadge: 'VAG',
    category: 'vag',
    group: 'VAG',
    recommended: true,
    description:
      'Расширенная диагностика двигателя Volkswagen, Audi, Skoda, SEAT 2004–2012 гг.: группы параметров и ошибки.',
    protocolType: 'vag_tp20',
    moduleAddr: 0x01,
    protocolCode: '6',
    builtin: true
  }
];

const MAX_IMPORT_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_PIDS_PER_PROFILE = 500;

const CYR_MAP: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya'
};

interface ObdbSignalInput {
  id?: string;
  name?: string;
  fmt?: {
    bix?: number | string;
    len?: number | string;
    mul?: number | string | null;
    div?: number | string | null;
    add?: number | string | null;
    sign?: boolean;
    endian?: string;
    unit?: string;
  };
}

interface ObdbCommandInput {
  cmd?: string | Record<string, string>;
  hdr?: string;
  rax?: string;
  freq?: number | string;
  signals?: ObdbSignalInput[];
}

export interface ObdbProfileJson {
  model?: string;
  name?: string;
  commands?: ObdbCommandInput[];
}

export interface VehicleProfileManagerOptions {
  storage?: KeyValueStorage | null;
  storageProvider?: () => KeyValueStorage | null;
  m73Options?: M73ProtocolOptions | null;
}

function getGlobalStorage(): KeyValueStorage | null {
  const g = globalThis as { localStorage?: KeyValueStorage };
  return g.localStorage ?? null;
}

function _hash32(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 6);
}

function _slugId(text: string | null | undefined, fallback = 'pid'): string {
  const raw = String(text || '')
    .trim()
    .toLowerCase();
  let translit = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    translit += CYR_MAP[ch] !== undefined ? CYR_MAP[ch] : ch;
  }
  const clean = translit.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (clean) return clean;
  if (raw) return `${fallback}_${_hash32(raw)}`;
  return fallback;
}

function _uniqueId(base: string, usedSet: Set<string>): string {
  let cand = base;
  let n = 2;
  while (usedSet.has(cand)) {
    cand = `${base}_${n++}`;
  }
  usedSet.add(cand);
  return cand;
}

function _parseCsvRows(csvText: string): string[][] {
  const src = String(csvText || '').replace(/^\uFEFF/, '');
  // Автоопределение разделителя по первой строке (',' для Torque, ';' для локализованных CSV)
  const firstNl = src.indexOf('\n');
  const firstLine = firstNl === -1 ? src : src.slice(0, firstNl);
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const delim = semiCount > commaCount && commaCount < 3 ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(cur.trim());
        cur = '';
      } else if (ch === '\r') {
      } else if (ch === '\n') {
        row.push(cur.trim());
        if (row.some((cell) => cell.length > 0)) rows.push(row);
        row = [];
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  row.push(cur.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function _normalizeObdbCmd(cmdField: string | Record<string, string> | undefined): string {
  if (!cmdField) return '';
  if (typeof cmdField === 'string') {
    return cmdField.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  }
  if (typeof cmdField === 'object') {
    const keys = Object.keys(cmdField);
    if (keys.length === 0) return '';
    const service = String(keys[0])
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const param = String(cmdField[keys[0]] || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    return service + param;
  }
  return '';
}

export class VehicleProfileManager {
  static BUILTIN_PROFILES = BUILTIN_PROFILES;

  customProfiles: VehicleProfile[];
  userPidsByProfile: Record<string, CustomPidDef[]>;
  activeProfileId: string;
  private _storageProvider: () => KeyValueStorage | null;
  private _m73Options: M73ProtocolOptions | null;

  constructor(options: VehicleProfileManagerOptions | null = null) {
    if (options?.storageProvider) {
      this._storageProvider = options.storageProvider;
    } else if (options && 'storage' in options) {
      const fixed = options.storage ?? null;
      this._storageProvider = () => fixed;
    } else {
      this._storageProvider = getGlobalStorage;
    }
    this._m73Options = options?.m73Options ?? null;
    this.customProfiles = this._loadCustomProfiles();
    this.userPidsByProfile = this._loadUserPidsByProfile();
    this.activeProfileId = this._loadActiveProfileId();
  }

  private _getStorage(): KeyValueStorage | null {
    return this._storageProvider();
  }

  _loadCustomProfiles(): VehicleProfile[] {
    try {
      const storage = this._getStorage();
      if (!storage) return [];
      const raw = storage.getItem(STORAGE_CUSTOM_PROFILES);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (p): p is VehicleProfile =>
          Boolean(p) &&
          typeof p === 'object' &&
          typeof (p as VehicleProfile).id === 'string' &&
          typeof (p as VehicleProfile).name === 'string'
      );
    } catch {
      return [];
    }
  }

  _saveCustomProfiles(): void {
    const storage = this._getStorage();
    if (!storage) return;
    try {
      storage.setItem(STORAGE_CUSTOM_PROFILES, JSON.stringify(this.customProfiles));
    } catch (e) {
      const errObj = e as { name?: unknown; message?: unknown } | null;
      const msg =
        errObj?.name === 'QuotaExceededError'
          ? 'Недостаточно памяти localStorage для сохранения профиля. Удалите лишние импортированные профили.'
          : `Не удалось сохранить профиль в хранилище: ${typeof errObj?.message === 'string' ? errObj.message : String(e)}`;
      throw new Error(msg);
    }
  }

  _loadActiveProfileId(): string {
    try {
      const storage = this._getStorage();
      if (storage) {
        const saved = storage.getItem(STORAGE_ACTIVE_PROFILE);
        if (saved && this.getProfileById(saved)) {
          return saved;
        }
      }
    } catch {
      // ignore storage errors
    }
    return 'vaz_m73';
  }

  _loadUserPidsByProfile(): Record<string, CustomPidDef[]> {
    const out: Record<string, CustomPidDef[]> = Object.create(null);
    try {
      const storage = this._getStorage();
      if (!storage) return out;
      const raw = storage.getItem(STORAGE_PROFILE_USER_PIDS);
      if (!raw) return out;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
      for (const [profileId, list] of Object.entries(parsed as Record<string, unknown>)) {
        if (
          !profileId ||
          profileId === '__proto__' ||
          profileId === 'constructor' ||
          profileId === 'prototype' ||
          !Array.isArray(list)
        ) {
          continue;
        }
        const valid = list.filter(
          (item): item is CustomPidDef =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as CustomPidDef).id === 'string' &&
            typeof (item as CustomPidDef).title === 'string'
        );
        if (valid.length > 0) {
          out[profileId] = valid;
        }
      }
      return out;
    } catch {
      return out;
    }
  }

  _saveUserPidsByProfile(): void {
    const storage = this._getStorage();
    if (!storage) return;
    try {
      storage.setItem(STORAGE_PROFILE_USER_PIDS, JSON.stringify(this.userPidsByProfile));
    } catch (e) {
      const errObj = e as { name?: unknown; message?: unknown } | null;
      const msg =
        errObj?.name === 'QuotaExceededError'
          ? 'Недостаточно памяти localStorage для сохранения датчика профиля.'
          : `Не удалось сохранить датчик профиля: ${typeof errObj?.message === 'string' ? errObj.message : String(e)}`;
      throw new Error(msg);
    }
  }

  private _withMergedUserPids(profile: VehicleProfile): VehicleProfile {
    if (!profile.builtin) return profile;
    const extra = Object.hasOwn(this.userPidsByProfile, profile.id)
      ? this.userPidsByProfile[profile.id]
      : null;
    if (!extra || extra.length === 0) return profile;
    const merged: CustomPidDef[] = Array.isArray(profile.customPids)
      ? profile.customPids.map((p) => ({ ...p }))
      : [];
    for (const pid of extra) {
      const idx = merged.findIndex((p) => p.id === pid.id);
      if (idx >= 0) merged[idx] = { ...pid };
      else merged.push({ ...pid });
    }
    return {
      ...profile,
      customPids: merged
    };
  }

  reloadFromStorage(): VehicleProfile {
    this.customProfiles = this._loadCustomProfiles();
    this.userPidsByProfile = this._loadUserPidsByProfile();
    this.activeProfileId = this._loadActiveProfileId();
    return this.getActiveProfile();
  }

  getCatalogIndex(): readonly ProfileCatalogIndexEntry[] {
    return getCatalogIndex();
  }

  getAllProfiles(): VehicleProfile[] {
    return BUILTIN_PROFILES.map((p) => this._withMergedUserPids(p)).concat(this.customProfiles);
  }

  getProfileById(id: string): VehicleProfile | null {
    const direct = this.getAllProfiles().find((p) => p.id === id);
    if (direct) return direct;
    const cachedCatalog = getCachedCatalogProfile(id);
    if (cachedCatalog) return this._withMergedUserPids(cachedCatalog);
    const catalogEntry = getCatalogEntryById(id);
    if (catalogEntry) return this._withMergedUserPids(buildCatalogStubProfile(catalogEntry));
    return null;
  }

  async loadProfileById(id: string): Promise<VehicleProfile | null> {
    if (isCatalogProfileId(id)) {
      const loaded = await loadCatalogProfile(id);
      if (loaded) return this._withMergedUserPids(loaded);
    }
    return this.getProfileById(id);
  }

  async ensureActiveProfileLoaded(): Promise<VehicleProfile> {
    const loaded = await this.loadProfileById(this.activeProfileId);
    return loaded || this.getActiveProfile();
  }

  getActiveProfile(): VehicleProfile {
    return (
      this.getProfileById(this.activeProfileId) ||
      this.getProfileById('vaz_m73') ||
      BUILTIN_PROFILES[0]
    );
  }

  setActiveProfileId(id: string): VehicleProfile | null {
    const found = this.getProfileById(id);
    if (!found) return null;
    this.activeProfileId = found.id;
    try {
      const storage = this._getStorage();
      if (storage) {
        storage.setItem(STORAGE_ACTIVE_PROFILE, found.id);
      }
    } catch {
      // ignore storage errors
    }
    return found;
  }

  saveCustomProfile(profile: Partial<VehicleProfile>): VehicleProfile {
    if (!profile?.id || !profile.name) {
      throw new Error('Некорректная структура профиля автомобиля');
    }
    const clean: VehicleProfile = {
      ...profile,
      id: profile.id,
      name: profile.name,
      builtin: false,
      protocolType: profile.protocolType || 'obd2',
      shortBadge: profile.shortBadge || 'CUSTOM'
    };
    const prevSnapshot = this.customProfiles.slice();
    const idx = this.customProfiles.findIndex((p) => p.id === clean.id);
    if (idx >= 0) {
      this.customProfiles[idx] = clean;
    } else {
      this.customProfiles.push(clean);
    }
    try {
      this._saveCustomProfiles();
    } catch (err) {
      this.customProfiles = prevSnapshot;
      throw err;
    }
    return clean;
  }

  deleteCustomProfile(id: string): boolean {
    const before = this.customProfiles.length;
    this.customProfiles = this.customProfiles.filter((p) => p.id !== id);
    if (this.customProfiles.length !== before) {
      this._saveCustomProfiles();
      if (this.activeProfileId === id) {
        this.setActiveProfileId('vaz_m73');
      }
      return true;
    }
    return false;
  }

  /**
   * Добавляет или обновляет пользовательский PID в указанном профиле (встроенном или пользовательском).
   */
  addCustomPidToProfile(
    profileId: string,
    pid: CustomPidDef
  ): { profile: VehicleProfile; pid: CustomPidDef; alreadyExists: boolean } {
    const id = String(pid?.id || '').trim();
    const title = String(pid?.title || pid?.name || '').trim();
    if (!id || !title) {
      throw new Error('Некорректный пользовательский датчик: требуются id и title');
    }
    const cleanCmd = pid.cmd
      ? String(pid.cmd)
          .replace(/[^0-9A-Fa-f]/g, '')
          .toUpperCase()
      : '';
    if (cleanCmd) {
      if (cleanCmd.length < 4 || cleanCmd.length % 2 !== 0) {
        throw new Error(`Некорректная hex-команда датчика: ${cleanCmd}`);
      }
      const sid = cleanCmd.slice(0, 2);
      if (!READ_ONLY_DIAG_SIDS.has(sid)) {
        throw new Error(`Команда с SID 0x${sid} не входит в безопасный read-only список`);
      }
    }
    const formula =
      typeof pid.formula === 'string' && pid.formula.trim() ? pid.formula.trim() : null;
    if (formula) {
      new FormulaEngine().compile(formula);
    }
    if (!cleanCmd && !formula) {
      throw new Error('Датчик должен содержать команду OBD/UDS или вычисляемую формулу');
    }

    const cleanPid: CustomPidDef = {
      ...pid,
      id,
      title,
      shortTitle: String(pid.shortTitle || title),
      ...(cleanCmd ? { cmd: cleanCmd } : {}),
      ...(formula !== null ? { formula } : {})
    };

    const customIdx = this.customProfiles.findIndex((p) => p.id === profileId);
    if (customIdx >= 0) {
      const target = this.customProfiles[customIdx];
      const existingList = Array.isArray(target.customPids) ? target.customPids.slice() : [];
      const pidIdx = existingList.findIndex((p) => p.id === cleanPid.id);
      const alreadyExists = pidIdx >= 0;
      if (alreadyExists) existingList[pidIdx] = cleanPid;
      else existingList.push(cleanPid);
      const updated: VehicleProfile = { ...target, customPids: existingList };
      const prevSnapshot = this.customProfiles.slice();
      this.customProfiles[customIdx] = updated;
      try {
        this._saveCustomProfiles();
      } catch (err) {
        this.customProfiles = prevSnapshot;
        throw err;
      }
      return { profile: updated, pid: cleanPid, alreadyExists };
    }

    const builtin =
      BUILTIN_PROFILES.find((p) => p.id === profileId) ||
      getCachedCatalogProfile(profileId) ||
      (getCatalogEntryById(profileId)
        ? buildCatalogStubProfile(getCatalogEntryById(profileId) as ProfileCatalogIndexEntry)
        : null);
    if (!builtin) {
      throw new Error(`Профиль "${profileId}" не найден`);
    }
    const prevList = Object.hasOwn(this.userPidsByProfile, builtin.id)
      ? this.userPidsByProfile[builtin.id].slice()
      : [];
    const nextList = prevList.slice();
    const pidIdx = nextList.findIndex((p) => p.id === cleanPid.id);
    const alreadyExists =
      pidIdx >= 0 || Boolean(builtin.customPids?.some((p) => p.id === cleanPid.id));
    if (pidIdx >= 0) nextList[pidIdx] = cleanPid;
    else nextList.push(cleanPid);

    this.userPidsByProfile[builtin.id] = nextList;
    try {
      this._saveUserPidsByProfile();
    } catch (err) {
      if (prevList.length > 0) this.userPidsByProfile[builtin.id] = prevList;
      else delete this.userPidsByProfile[builtin.id];
      throw err;
    }
    return {
      profile: this._withMergedUserPids(builtin),
      pid: cleanPid,
      alreadyExists
    };
  }

  addCustomPidToActiveProfile(pid: CustomPidDef): {
    profile: VehicleProfile;
    pid: CustomPidDef;
    alreadyExists: boolean;
  } {
    return this.addCustomPidToProfile(this.getActiveProfile().id, pid);
  }

  /**
   * Импорт открытого JSON-профиля формата OBDb (github.com/OBDb).
   */
  importObdbJson(jsonInput: string | ObdbProfileJson, profileName = ''): VehicleProfile {
    if (typeof jsonInput === 'string' && jsonInput.length > MAX_IMPORT_TEXT_BYTES) {
      throw new Error('Файл OBDb JSON слишком большой (максимум 2 МБ)');
    }
    const obj: ObdbProfileJson =
      typeof jsonInput === 'string'
        ? (JSON.parse(jsonInput.replace(/^\uFEFF/, '')) as ObdbProfileJson)
        : jsonInput;
    if (!obj || !Array.isArray(obj.commands)) {
      throw new Error('Некорректный OBDb JSON: ожидается массив commands[]');
    }

    const customPids: CustomPidDef[] = [];
    const usedPidIds = new Set<string>();
    const udsEcusMap = new Map<string, UdsEcuTarget>();
    let pidCounter = 0;

    for (const entry of obj.commands) {
      if (customPids.length >= MAX_PIDS_PER_PROFILE) break;
      if (!entry || !Array.isArray(entry.signals)) continue;
      const cmdHex = _normalizeObdbCmd(entry.cmd);
      if (!cmdHex || cmdHex.length < 4 || cmdHex.length % 2 !== 0) continue;
      if (!READ_ONLY_DIAG_SIDS.has(cmdHex.slice(0, 2))) continue;
      const rawHdr = entry.hdr
        ? String(entry.hdr)
            .replace(/[^0-9A-Fa-f]/g, '')
            .toUpperCase()
        : '';
      const rawRax = entry.rax
        ? String(entry.rax)
            .replace(/[^0-9A-Fa-f]/g, '')
            .toUpperCase()
        : '';
      const hdr = rawHdr.length >= 3 && rawHdr.length <= 8 ? rawHdr : '';
      const rax = rawRax.length >= 3 && rawRax.length <= 8 ? rawRax : '';
      if (hdr && rax && !udsEcusMap.has(hdr)) {
        udsEcusMap.set(hdr, { tx: hdr, rx: rax, name: `ЭБУ ${hdr}/${rax}` });
      }

      const freq = Number(entry.freq) || 1;
      const priority = freq >= 3 ? 6 : freq >= 2 ? 3 : 1;

      for (const sig of entry.signals) {
        if (customPids.length >= MAX_PIDS_PER_PROFILE) break;
        if (!sig?.fmt) continue;
        const mul = sig.fmt.mul !== undefined && sig.fmt.mul !== null ? Number(sig.fmt.mul) : 1;
        const div = sig.fmt.div !== undefined && sig.fmt.div !== null ? Number(sig.fmt.div) : 1;
        const add = sig.fmt.add !== undefined && sig.fmt.add !== null ? Number(sig.fmt.add) : 0;
        if (!Number.isFinite(mul) || !Number.isFinite(div) || !Number.isFinite(add) || div === 0) {
          continue;
        }

        pidCounter += 1;
        const sid = _slugId(sig.id || sig.name, `obdb_${pidCounter}`);
        const uniquePidId = _uniqueId(`obdb_${sid}`, usedPidIds);
        const fmt: ObdbBitFormat = {
          bix: Math.max(0, Number(sig.fmt.bix) || 0),
          len: Math.max(1, Math.min(53, Number(sig.fmt.len) || 8)),
          mul,
          div,
          add,
          sign: Boolean(sig.fmt.sign),
          endian: sig.fmt.endian === 'little' ? 'little' : 'big'
        };
        customPids.push({
          id: uniquePidId,
          title: String(sig.name || sig.id || `Датчик ${pidCounter}`),
          shortTitle: String(sig.name || sig.id || `PID ${pidCounter}`).slice(0, 24),
          cmd: cmdHex,
          header: hdr,
          rxFilter: rax,
          fmt,
          unit: String(sig.fmt.unit || ''),
          decimals: fmt.div > 1 || fmt.mul % 1 !== 0 ? 2 : 0,
          priority,
          supported: true
        });
      }
    }

    if (customPids.length === 0) {
      throw new Error(
        'В OBDb JSON не найдено ни одного валидного сигнала (commands[].signals[].fmt)'
      );
    }

    const finalName = String(
      profileName || obj.model || obj.name || `OBDb профиль (${customPids.length} PID)`
    ).trim();
    const existingIds = new Set(this.getAllProfiles().map((p) => p.id));
    const id = _uniqueId(`custom_obdb_${_slugId(finalName, String(Date.now()))}`, existingIds);
    return this.saveCustomProfile({
      id,
      name: finalName,
      shortBadge: 'OBDb',
      group: 'Импортированные профили',
      description: `Импорт OBDb JSON: ${customPids.length} расширенных датчиков + базовый OBD-II.`,
      protocolType: 'obd2',
      protocolCode: '0',
      defaultHeader: '',
      useObd2: true,
      enableUdsScan: udsEcusMap.size > 0,
      udsEcus: Array.from(udsEcusMap.values()),
      customPids
    });
  }

  /**
   * Импорт открытого CSV-файла кастомных PID формата Torque Pro:
   * Name,ShortName,ModeAndPID,Equation,Min Value,Max Value,Units,Header
   */
  importTorqueCsv(csvText: string, profileName = ''): VehicleProfile {
    const rawStr = String(csvText || '');
    if (rawStr.length > MAX_IMPORT_TEXT_BYTES) {
      throw new Error('CSV-файл слишком большой (максимум 2 МБ)');
    }
    const rows = _parseCsvRows(rawStr);
    if (rows.length === 0) {
      throw new Error('Пустой CSV-файл');
    }

    const engine = new FormulaEngine();
    const customPids: CustomPidDef[] = [];
    const usedPidIds = new Set<string>();
    let skippedInvalid = 0;
    let startRow = 0;
    if (rows[0].some((c) => /mode\s*and\s*pid|equation|shortname/i.test(c))) {
      startRow = 1;
    }

    for (let i = startRow; i < rows.length; i++) {
      if (customPids.length >= MAX_PIDS_PER_PROFILE) break;
      const cols = rows[i];
      if (cols.length < 4) continue;
      const name = cols[0];
      const shortName = cols[1] || name;
      const cmdHex = String(cols[2] || '')
        .replace(/[^0-9A-Fa-f]/g, '')
        .toUpperCase();
      const equation = String(cols[3] || '').trim();
      const unit = cols[6] || '';
      const rawHdr = cols[7]
        ? String(cols[7])
            .replace(/[^0-9A-Fa-f]/g, '')
            .toUpperCase()
        : '';
      const header = rawHdr.length >= 3 && rawHdr.length <= 8 ? rawHdr : '';

      if (!name || cmdHex.length < 4 || cmdHex.length % 2 !== 0 || !equation) continue;
      if (!READ_ONLY_DIAG_SIDS.has(cmdHex.slice(0, 2))) {
        skippedInvalid += 1;
        continue;
      }
      try {
        // Проверяем валидность формулы при импорте (без eval); некорректную строку пропускаем, не ломая весь файл
        engine.compile(equation);
      } catch {
        skippedInvalid += 1;
        continue;
      }

      const uniquePidId = _uniqueId(`csv_${_slugId(shortName || name, `pid_${i}`)}`, usedPidIds);
      customPids.push({
        id: uniquePidId,
        title: name,
        shortTitle: shortName,
        cmd: cmdHex,
        header,
        rxFilter: '',
        formula: equation,
        unit,
        decimals: 2,
        priority: 3,
        supported: true
      });
    }

    if (customPids.length === 0) {
      throw new Error(
        skippedInvalid > 0
          ? `Ни одна строка CSV не прошла проверку формул (пропущено с неподдерживаемым синтаксисом: ${skippedInvalid})`
          : 'В CSV не найдено валидных строк формата Name,ShortName,ModeAndPID,Equation,Min,Max,Units,Header'
      );
    }

    const finalName = String(profileName || `Torque CSV (${customPids.length} PID)`).trim();
    const existingIds = new Set(this.getAllProfiles().map((p) => p.id));
    const id = _uniqueId(`custom_csv_${_slugId(finalName, String(Date.now()))}`, existingIds);
    const skipHint =
      skippedInvalid > 0 ? ` (пропущено несовместимых строк: ${skippedInvalid})` : '';
    return this.saveCustomProfile({
      id,
      name: finalName,
      shortBadge: 'CSV',
      group: 'Импортированные профили',
      description: `Импорт Torque CSV: ${customPids.length} пользовательских PID + базовый OBD-II${skipHint}.`,
      protocolType: 'obd2',
      protocolCode: '0',
      defaultHeader: '',
      useObd2: true,
      enableUdsScan: false,
      customPids
    });
  }

  createProtocolInstance(
    elm: ElmTransportLike,
    profile: Partial<VehicleProfile> | null = null
  ): BaseProtocol {
    const target = profile || this.getActiveProfile();
    if (target.protocolType === 'm73') {
      return new ItelmaM73Protocol(elm, this._m73Options);
    }
    if (target.protocolType === 'vaz_ext') {
      return new VazExtendedProtocol(elm, target);
    }
    if (target.protocolType === 'mikas_kwp') {
      return new MikasKwpProtocol(elm, target);
    }
    if (target.protocolType === 'vag_tp20') {
      return new VagTp20Protocol(elm, target);
    }
    return new Obd2Protocol(elm, target);
  }
}
