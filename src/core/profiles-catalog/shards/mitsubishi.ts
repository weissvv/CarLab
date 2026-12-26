/**
 * Шард каталога профилей: Mitsubishi (CAN 11-bit 500 кбод).
 * Outlander XL/III, Lancer X, ASX, Eclipse Cross, Pajero Sport — вкл. CVT Jatco и 4WD.
 */

import type { CatalogProfileDefinition } from '../types';

const MITS_AWD_MAP = {
  '0': '2WD',
  '1': '4WD AUTO',
  '2': '4WD LOCK'
} as const;

const MITS_LOCKUP_MAP = {
  '0': 'Выкл',
  '1': 'Вкл'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'mitsubishi_can',
    name: 'Mitsubishi CAN (Outlander / Lancer / ASX — CVT + 4WD)',
    shortBadge: 'Mitsub.',
    brand: 'Mitsubishi',
    models: ['Outlander XL', 'Outlander III', 'Lancer X', 'ASX', 'Eclipse Cross', 'Pajero Sport'],
    years: '2007–2024',
    busLabel: 'CAN 11-bit 500 кбод (Mode 21 / UDS)',
    catalogShard: 'mitsubishi',
    category: 'foreign',
    group: 'Mitsubishi',
    description:
      'Outlander, Lancer X, ASX, Eclipse Cross, Pajero Sport: температура и счётчик деградации жидкости CVT Jatco, давление шкивов, степ-мотор, муфта 4WD/S-AWC и MIVEC.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'Вариатор / АКПП (CVT Jatco / AT)', role: 'transmission' },
      { tx: '784', rx: '78C', name: 'Тормоза (ABS / ASC)', role: 'abs' },
      { tx: '781', rx: '789', name: 'Подушки безопасности (SRS)', role: 'srs' },
      { tx: '7B4', rx: '7BC', name: 'Полный привод (4WD / S-AWC)', role: 'awd' },
      { tx: '782', rx: '78A', name: 'Кузовной блок (ETACS / BCM)', role: 'bcm' },
      { tx: '783', rx: '78B', name: 'Климат-контроль (A/C)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'mits_cvt_temp',
        title: 'Температура жидкости CVT / АКПП',
        shortTitle: 'Масло CVT',
        cmd: '2110',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 50',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'mits_cvt_degrad',
        title: 'Счётчик деградации масла CVT',
        shortTitle: 'Деград. CVT',
        cmd: '2130',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U24(A,B,C)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 10
      },
      {
        id: 'mits_cvt_pri_p',
        title: 'Первичное давление шкива CVT',
        shortTitle: 'P1 CVT',
        cmd: '2111',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'mits_cvt_sec_p',
        title: 'Вторичное давление шкива CVT',
        shortTitle: 'P2 CVT',
        cmd: '2112',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'mits_cvt_step',
        title: 'Положение степ-мотора CVT',
        shortTitle: 'Степ CVT',
        cmd: '2113',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A',
        unit: 'шаг',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'mits_cvt_ratio',
        title: 'Передаточное число CVT',
        shortTitle: 'Передат. CVT',
        cmd: '2114',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: '',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'mits_tcc_lockup',
        title: 'Блокировка ГДТ CVT',
        shortTitle: 'Блок. ГДТ',
        cmd: '2115',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'BIT(A, 0)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2,
        valueMap: MITS_LOCKUP_MAP
      },
      {
        id: 'mits_awd_mode',
        title: 'Режим трансмиссии 4WD',
        shortTitle: 'Режим 4WD',
        cmd: '2101',
        header: '7B4',
        rxFilter: '7BC',
        formula: 'CLAMP(A, 0, 2)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 4,
        valueMap: MITS_AWD_MAP
      },
      {
        id: 'mits_awd_current',
        title: 'Ток соленоида муфты 4WD',
        shortTitle: 'Ток 4WD',
        cmd: '2102',
        header: '7B4',
        rxFilter: '7BC',
        formula: 'U16(A,B) * 0.01',
        unit: 'А',
        decimals: 2,
        skipCyclesTarget: 2
      },
      {
        id: 'mits_awd_temp',
        title: 'Температура муфты 4WD',
        shortTitle: 'Темп. 4WD',
        cmd: '2103',
        header: '7B4',
        rxFilter: '7BC',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6
      },
      {
        id: 'mits_mivec_in',
        title: 'Угол MIVEC (впуск)',
        shortTitle: 'MIVEC',
        cmd: '2104',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.5',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'mits_knock_ret',
        title: 'Откат УОЗ по детонации',
        shortTitle: 'Откат УОЗ',
        cmd: '2105',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 0.3515',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'mits_misfire_total',
        title: 'Счётчик пропусков зажигания',
        shortTitle: 'Пропуски',
        cmd: '2106',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'mits_boost_kpa',
        title: 'Давление наддува (1.5T / DI-D)',
        shortTitle: 'Наддув',
        cmd: '2107',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      }
    ]
  }
];
