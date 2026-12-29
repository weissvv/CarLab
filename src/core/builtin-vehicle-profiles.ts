/**
 * Встроенные профили автомобилей CarLab (ВАЗ / LADA, VAG, универсальный OBD-II).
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
    name: 'Итэлма / Автэл М73',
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
