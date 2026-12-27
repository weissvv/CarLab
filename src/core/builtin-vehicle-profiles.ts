/**
 * Встроенные профили автомобилей CarLab (ВАЗ / LADA, ГАЗ / УАЗ Микас, VAG, универсальный OBD-II).
 */

import type { VehicleProfile } from './types';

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
