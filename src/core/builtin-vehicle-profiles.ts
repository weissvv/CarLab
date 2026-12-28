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
      'Рекомендуется, если не знаете тип блока. Автоматически определит систему на Priora, Kalina, Granta, Vesta, Niva, Samara и 2110–2115.',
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
      'Priora, Kalina, Samara-2, 2110–2112, Классика: все 72 параметра, проверка датчиков, тесты реле и форсунок, сброс.',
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
      'ВАЗ 2110–2115, Kalina, Классика (2004–2008): параметры двигателя, проверка датчиков, ошибки, тесты механизмов, коррекция смеси и кузовные блоки.',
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
      'Priora, Kalina, 2110–2115, Niva, Chevrolet Niva: параметры двигателя, проверка датчиков, регистратор, тесты механизмов, сброс и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_b797',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m74',
    name: 'Итэлма М74 (электронная педаль)',
    shortBadge: 'М74',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Kalina, Samara, ранние Granta с электронной педалью газа: параметры, проверка датчиков, ошибки, тесты механизмов, сброс и кузовные блоки.',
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
      'Granta, Kalina 2, Priora (с 2012 года): быстрые показания двигателя, проверка датчиков, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_can',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74_can_map',
    name: 'Итэлма М74 CAN (датчик давления)',
    shortBadge: 'М74 ДАД',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta, Kalina 2, Datsun с датчиком давления во впуске: быстрые показания, проверка датчиков, регистратор, тесты механизмов и сбросы.',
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
      'Priora, Granta (16 клапанов): быстрые показания двигателя, проверка датчиков, регистратор, тесты механизмов и сбросы.',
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
      'LADA Vesta, XRAY, Granta FL, Largus: быстрые показания двигателя, проверка датчиков, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m86',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_me1797',
    name: 'Bosch ME17.9.7 / ME17.9.71 (K-Line)',
    shortBadge: 'ME17',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, Niva 4×4, Chevrolet Niva (K-Line): параметры двигателя, АЦП, регистратор, ошибки и тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_me1797',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_me1797_can',
    name: 'Bosch ME17.9.7 / ME17.9.71 CAN',
    shortBadge: 'ME17C',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, Niva 4×4, Chevrolet Niva (CAN): быстрые показания двигателя, АЦП, регистратор, ошибки и тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_me1797_can',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_ems31xx',
    name: 'Renault / Continental EMS3132 / EMS3120 / EMS3125',
    shortBadge: 'EMS31',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Largus, Vesta и XRAY: паспорт автомобиля, живые показания двигателя, ошибки и тесты механизмов.',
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
    group: 'Классические ВАЗ',
    description:
      'ВАЗ 2108–2115, 2110–2112 (Россия-83 / Евро-2): параметры двигателя, проверка датчиков, тесты механизмов, регуляторы и коррекция смеси.',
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
    group: 'Классические ВАЗ',
    description:
      'ВАЗ 2110–2112, Нива 21214 / 2123: параметры двигателя, проверка датчиков, тесты механизмов и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_mp70',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'uaz_me1797_mt',
    name: 'Bosch ME17.9.7 MT (ГАЗ / УАЗ)',
    shortBadge: 'ME17 MT',
    category: 'gaz',
    group: 'ГАЗ / УАЗ (Bosch ME17.9.7)',
    description:
      'УАЗ Буханка / ГАЗ (ЗМЗ-409, механический дроссель, ДМРВ, K-Line): параметры, АЦП, пропуски, детонация, ошибки и тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'uaz_me1797_mt',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'uaz_me1797_et',
    name: 'Bosch ME17.9.7 ET (УАЗ)',
    shortBadge: 'ME17 ET',
    category: 'gaz',
    group: 'ГАЗ / УАЗ (Bosch ME17.9.7)',
    description:
      'УАЗ Патриот / Пикап (ЗМЗ-409, электронный дроссель, ДМРВ, K-Line): параметры, педаль газа, АЦП, пропуски, ошибки и тесты.',
    protocolType: 'vaz_ext',
    ecuFamily: 'uaz_me1797_et',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'uaz_me1797_map',
    name: 'Bosch ME17.9.7 MAP (УАЗ)',
    shortBadge: 'ME17 MAP',
    category: 'gaz',
    group: 'ГАЗ / УАЗ (Bosch ME17.9.7)',
    description:
      'УАЗ Патриот / Хантер / Буханка (ДАД, K-Line, прошивки VM36/VM37): параметры, давление ДАД, АЦП, пропуски, ошибки и тесты.',
    protocolType: 'vaz_ext',
    ecuFamily: 'uaz_me1797_map',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'uaz_me17971_map',
    name: 'Bosch ME17.9.71 MAP (УАЗ, K-Line)',
    shortBadge: 'ME17.71M',
    category: 'gaz',
    group: 'ГАЗ / УАЗ (Bosch ME17.9.7)',
    description:
      'УАЗ Патриот / Хантер / Профи (ДАД, K-Line, прошивки VS35/VS36/VS37): параметры со сдвигом ME17.9.71, ДАД, АЦП, пропуски и тесты.',
    protocolType: 'vaz_ext',
    ecuFamily: 'uaz_me17971_map',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'uaz_me17971_can_vs35',
    name: 'Bosch ME17.9.71 CAN VS35 (УАЗ)',
    shortBadge: 'ME17 VS35',
    category: 'gaz',
    group: 'ГАЗ / УАЗ (Bosch ME17.9.7)',
    description:
      'УАЗ Патриот / Пикап (CAN, прошивки VS35): параметры, ДАД, АЦП, раздатка, круиз-контроль, тесты 1-3-4-2, адаптация ДЗ и блокировка дифф.',
    protocolType: 'vaz_ext',
    ecuFamily: 'uaz_me17971_can_vs35',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'uaz_me17971_can_vs36',
    name: 'Bosch ME17.9.71 CAN VS36 (УАЗ)',
    shortBadge: 'ME17 VS36',
    category: 'gaz',
    group: 'ГАЗ / УАЗ (Bosch ME17.9.7)',
    description:
      'УАЗ Хантер / Буханка / Профи (CAN, прошивки VS36/VS37): расширенный кадр 22 00 06 (АКБ/генератор), ДАД, АЦП, тесты 1-3-4-2 и адаптация ДЗ.',
    protocolType: 'vaz_ext',
    ecuFamily: 'uaz_me17971_can_vs36',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'mikas_auto',
    name: 'Автоопределение Микас (ГАЗ / УАЗ / ЗАЗ)',
    shortBadge: 'Микас Авто',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    recommended: true,
    description:
      'Автоматически определит блок управления на ГАЗ, УАЗ и ЗАЗ (Микас 7.6, 10.3, 11, 12, 12.3, 12.48).',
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
      'ЗАЗ Sens, Славута, Таврия: параметры двигателя, проверка датчиков, ошибки, тесты механизмов и сброс адаптаций.',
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
      'Газель (УМЗ-4216), УАЗ, ЗАЗ Sens / Chance: показания двигателя, проверка датчиков, ошибки, тесты механизмов, регуляторы и сброс.',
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
      'ГАЗ Волга / Газель (ЗМЗ-40522), УАЗ (ЗМЗ-409): параметры двигателя, проверка датчиков, ошибки, тесты форсунок/катушек и сброс.',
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
      'ГАЗ Волга / Газель с двигателем Chrysler 2.4: параметры двигателя, проверка датчиков, ошибки и базовые тесты механизмов.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_11_cr',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_11_mt',
    name: 'Микас 11MT (Евро-3, механический дроссель)',
    shortBadge: 'М11MT',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗ / УАЗ Евро-3 с механическим дросселем: параметры двигателя, проверка датчиков, ошибки и тесты механизмов.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_11_mt',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_11_et',
    name: 'Микас 11ET (Евро-3, электронный дроссель)',
    shortBadge: 'М11ET',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'Газель (ЗМЗ-40524) с электронным дросселем: параметры двигателя, проверка датчиков, ошибки и тесты механизмов.',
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
      'ГАЗель Бизнес / Next (в том числе газовые версии): параметры двигателя и ГБО, проверка датчиков, пропуски зажигания, регистратор, тесты и сброс.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'mikas_12_cng',
    name: 'Микас 12 (ГАЗ, заводское ГБО)',
    shortBadge: 'М12 ГБО',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель Бизнес / Next с заводским ГБО: параметры газа, проверка газовых форсунок и клапанов, переключение Газ/Бензин и обучение дросселя.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_cng',
    protocolCode: '5',
    bifuel: true,
    builtin: true
  },
  {
    id: 'mikas_12_3',
    name: 'Микас 12.3 (ГАЗ: УМЗ-42164)',
    shortBadge: 'М12.3',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель Бизнес (УМЗ-42164, Евро-4): показания двигателя, проверка датчиков, ошибки, тесты механизмов, коррекции смеси и обучение дросселя.',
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
      'ГАЗ / ПАЗ с двигателем V8 (ЗМЗ-511 / 523): показания двигателя, 8 форсунок и 8 катушек зажигания, коррекции смеси и сервисные сбросы.',
    protocolType: 'mikas_kwp',
    ecuFamily: 'mikas_12_3_v8',
    protocolCode: '5',
    cylinderCount: 8,
    builtin: true
  },
  {
    id: 'mikas_12_48',
    name: 'Микас 12.48 (ГАЗ: ЗМЗ-405 / 409)',
    shortBadge: 'М12.48',
    category: 'gaz',
    group: 'ГАЗ / УАЗ / ЗАЗ (Микас)',
    description:
      'ГАЗель / Соболь (ЗМЗ-405 / 409 / УМЗ-4216, Евро-4/5): параметры двигателя, проверка датчиков, пропуски зажигания, регистратор, тесты и сброс.',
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
