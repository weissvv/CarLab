/**
 * Встроенные профили автомобилей CarLab (ВАЗ / LADA, VAG, универсальный OBD-II).
 */

import type { VehicleProfile } from './types';

export const BUILTIN_PROFILES: VehicleProfile[] = [
  {
    id: 'vaz_auto',
    name: 'Автоопределение ВАЗ / LADA',
    shortBadge: 'Авто',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    recommended: true,
    description:
      'Рекомендуется, если не знаете тип блока. Автоматически определит систему на Granta, Vesta, Priora, Kalina, Niva, Largus, Samara и 2110–2115.',
    protocolType: 'vaz_ext',
    ecuFamily: 'auto',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m74_can',
    name: 'Итэлма М74 CAN',
    shortBadge: 'M74 CAN',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta, Kalina 2, Datsun (CAN, с ДМРВ): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_can',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74',
    name: 'Итэлма М74 (K-Line)',
    shortBadge: 'M74',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Kalina, Samara, ранние Granta (K-Line, электронная педаль, ДМРВ): параметры, АЦП, ошибки, тесты механизмов и сброс.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m74_can_map',
    name: 'Итэлма М74 CAN / М74.5 (с ДАД)',
    shortBadge: 'M74 ДАД',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta, Kalina 2, Priora, Datsun (CAN, датчик давления ДАД): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_can_map',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m86',
    name: 'Итэлма М86',
    shortBadge: 'M86',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Vesta, XRAY, Granta FL, Largus (CAN, с ДАД): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m86',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74_9',
    name: 'Итэлма М74.9',
    shortBadge: 'M74.9',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta FL, Vesta NG, Niva Travel / Legend, Largus (CAN, с ДАД): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_9',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74_8',
    name: 'Итэлма М74.8 / М74.8+',
    shortBadge: 'M74.8',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta FL, Niva Legend / Travel (CAN, с ДАД): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74_8',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74m',
    name: 'Итэлма М74М (с ДМРВ)',
    shortBadge: 'M74M',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta FL, Datsun (CAN, частотный ДМРВ): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74m',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74m_map',
    name: 'Итэлма М74М (с ДАД)',
    shortBadge: 'M74M ДАД',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Granta FL, Datsun (CAN, датчик давления ДАД): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74m_map',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_j72',
    name: 'Январь 7.2 (Евро-2)',
    shortBadge: 'Я7.2 Е2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2110–2115, Kalina, Классика (Евро-2, K-Line): параметры, АЦП, пропуски воспламенения, регистратор, тесты механизмов и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_j72',
    ecuVariant: 'e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_b797_e3',
    name: 'BOSCH M7.9.7 (Евро-3 / Евро-4)',
    shortBadge: 'B797 Е3/Е4',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, 2110–2115, Niva, Chevrolet Niva (два датчика кислорода, K-Line): параметры, АЦП, регистратор, тесты механизмов, сброс и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_b797',
    ecuVariant: 'e3',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_b797_e2',
    name: 'BOSCH M7.9.7 (Евро-2)',
    shortBadge: 'B797 Е2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2110–2115, Kalina, Niva (один датчик кислорода, K-Line): параметры, АЦП, регистратор, тесты механизмов, сброс и кузовные блоки.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_b797',
    ecuVariant: 'e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m73',
    name: 'Итэлма / Автэл М73',
    shortBadge: 'M73 Е3',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, Samara-2, 2110–2112, Классика (Евро-3, K-Line): все 72 параметра, АЦП, регистратор, тесты реле и форсунок, сброс.',
    protocolType: 'm73',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_me1797',
    name: 'BOSCH ME17.9.7 / 17.9.71 (K-Line)',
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
    name: 'BOSCH ME17.9.7 / 17.9.71 (CAN)',
    shortBadge: 'ME17 CAN',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Kalina, Niva 4×4, Chevrolet Niva (CAN): быстрые параметры двигателя, АЦП, регистратор, ошибки и тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_me1797_can',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_ems3132',
    name: 'EMS3132 (Largus)',
    shortBadge: 'EMS3132',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Largus с моторами Renault K7M / K4M (K-Line): паспорт автомобиля, живые параметры двигателя, ошибки и тесты реле.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_ems31xx',
    ecuVariant: 'ems3132',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_ems3120',
    name: 'EMS3120 (Largus)',
    shortBadge: 'EMS3120',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Largus с моторами Renault (CAN): паспорт автомобиля, живые параметры двигателя, ошибки и тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_ems31xx',
    ecuVariant: 'ems3120',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_ems3125',
    name: 'EMS3125 (Vesta, XRAY)',
    shortBadge: 'EMS3125',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Vesta, XRAY с мотором Nissan H4M 1.6 (CAN): паспорт автомобиля, живые параметры двигателя, ошибки и тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_ems31xx',
    ecuVariant: 'ems3125',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_j5_e2',
    name: 'Январь 5.1 (Евро-2)',
    shortBadge: 'Я5.1 Е2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2108–2115, Классика (Евро-2, один ДК, K-Line): параметры двигателя, АЦП, ошибки, тесты механизмов и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_j5',
    ecuVariant: 'e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_j5_r83',
    name: 'Январь 5.1 (Россия-83 / без ДК)',
    shortBadge: 'Я5.1 R83',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2108–2115, Классика (без датчика кислорода, K-Line): параметры, АЦП, коррекция СО, тесты механизмов и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_j5',
    ecuVariant: 'r83',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m75',
    name: 'Итэлма М75 (K-Line)',
    shortBadge: 'M75',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora (K-Line, 16 клапанов, ДМРВ): параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m75',
    ecuVariant: 'kline',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m75_can',
    name: 'Итэлма М75 (CAN)',
    shortBadge: 'M75 CAN',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'Priora, Granta (CAN, 16 клапанов, ДМРВ): быстрые параметры двигателя, АЦП, регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m75_can',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m86_cng',
    name: 'Итэлма М86 (Метан / ГБО)',
    shortBadge: 'M86 ГБО',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'LADA Vesta / Largus CNG (заводское ГБО, CAN): параметры бензин/газ, АЦП (ДАД и каналы ГБО), регистратор, тесты механизмов и сбросы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m86_cng',
    protocolCode: '6',
    builtin: true
  },
  {
    id: 'vaz_m74k',
    name: 'Итэлма М74К (Классика)',
    shortBadge: 'M74K',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2104 / 2107 Классика (K-Line, тросиковый дроссель): параметры, АЦП, ошибки, тесты механизмов и сброс.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m74k',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_vs51_e2',
    name: 'Итэлма VS5.1 (Евро-2)',
    shortBadge: 'VS5.1 Е2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2108–2115 (Евро-2, один ДК, K-Line): параметры двигателя, АЦП, ошибки, тесты механизмов и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_vs51',
    ecuVariant: 'e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_vs51_r83',
    name: 'Итэлма VS5.1 (Россия-83 / без ДК)',
    shortBadge: 'VS5.1 R83',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2108–2115 (без датчика кислорода, K-Line): параметры, АЦП, коррекция СО, тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_vs51',
    ecuVariant: 'r83',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m154_e2',
    name: 'BOSCH M1.5.4 (Евро-2)',
    shortBadge: 'M1.5.4 Е2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2108–2112 (Евро-2, один ДК, K-Line): параметры двигателя, АЦП, ошибки, тесты механизмов и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m154',
    ecuVariant: 'e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_m154_r83',
    name: 'BOSCH M1.5.4 (Россия-83 / без ДК)',
    shortBadge: 'M1.5.4 R83',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2108–2112 (без датчика кислорода, K-Line): параметры, АЦП, коррекция СО, тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_m154',
    ecuVariant: 'r83',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_mp70_e2',
    name: 'BOSCH MP7.0 (Евро-2)',
    shortBadge: 'MP7.0 Е2',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2110–2112, Нива 21214 / 2123 (Евро-2, один ДК, K-Line): параметры, АЦП, тесты механизмов и регуляторы.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_mp70',
    ecuVariant: 'e2',
    protocolCode: '5',
    builtin: true
  },
  {
    id: 'vaz_mp70_e3',
    name: 'BOSCH MP7.0 (Евро-3)',
    shortBadge: 'MP7.0 Е3',
    category: 'vaz',
    group: 'ВАЗ / LADA',
    description:
      'ВАЗ 2110–2112, Нива 21214 / 2123 (Евро-3, два ДК, ДНД, K-Line): параметры, АЦП, тесты механизмов.',
    protocolType: 'vaz_ext',
    ecuFamily: 'vaz_mp70',
    ecuVariant: 'e3',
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
