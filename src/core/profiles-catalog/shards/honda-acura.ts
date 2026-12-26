/**
 * Шард каталога профилей: Honda / Acura (CAN 29-bit 500 кбод, ISO 15765-4).
 * Civic, Accord, CR-V, HR-V, Pilot, Fit/Jazz, Acura MDX / RDX.
 */

import type { CatalogProfileDefinition } from '../types';

const HONDA_VTEC_MAP = {
  '0': 'Выкл',
  '1': 'Активен'
} as const;

const HONDA_LOCKUP_MAP = {
  '0': 'Разомкнута',
  '1': 'Замкнута'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'honda_acura_can29',
    name: 'Honda / Acura CAN 29-bit (ДВС + АКПП/CVT)',
    shortBadge: 'Honda 29',
    brand: 'Honda / Acura',
    models: ['Civic', 'Accord', 'CR-V', 'HR-V', 'Pilot', 'Fit', 'Jazz', 'Odyssey', 'MDX', 'RDX'],
    years: '2008–2025',
    busLabel: 'CAN 29-bit 500 кбод (UDS)',
    catalogShard: 'honda-acura',
    category: 'foreign',
    group: 'Honda / Acura',
    description:
      'Civic, Accord, CR-V, Pilot, Fit, Acura MDX/RDX на 29-битной CAN-шине: температура масла АКПП/CVT, давление шкивов CVT, VTEC/VTC, пропуски Ц1–Ц4, наддув 1.5T и ELD.',
    protocolType: 'obd2',
    protocolCode: '7',
    defaultHeader: '18DB33F1',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '18DA10F1', rx: '18DAF110', name: 'Двигатель (PCM / PGM-FI)', role: 'engine' },
      {
        tx: '18DA18F1',
        rx: '18DAF118',
        name: 'Трансмиссия (TCM / АКПП / CVT)',
        role: 'transmission'
      },
      { tx: '18DA28F1', rx: '18DAF128', name: 'Тормоза (ABS / VSA)', role: 'abs' },
      { tx: '18DA50F1', rx: '18DAF150', name: 'Подушки безопасности (SRS)', role: 'srs' },
      {
        tx: '18DA1DF1',
        rx: '18DAF11D',
        name: 'Полный привод (Real Time AWD / SH-AWD)',
        role: 'awd'
      },
      { tx: '18DA60F1', rx: '18DAF160', name: 'Климат-контроль (HVAC)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'hon_atf_temp',
        title: 'Температура масла АКПП / CVT (ATF)',
        shortTitle: 'Масло КПП',
        cmd: '222019',
        header: '18DA18F1',
        rxFilter: '18DAF118',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'hon_cvt_pri_press',
        title: 'Давление ведущего шкива CVT',
        shortTitle: 'P1 CVT',
        cmd: '222021',
        header: '18DA18F1',
        rxFilter: '18DAF118',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'hon_cvt_sec_press',
        title: 'Давление ведомого шкива CVT',
        shortTitle: 'P2 CVT',
        cmd: '222022',
        header: '18DA18F1',
        rxFilter: '18DAF118',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'hon_cvt_ratio',
        title: 'Передаточное отношение CVT',
        shortTitle: 'Передат. CVT',
        cmd: '222024',
        header: '18DA18F1',
        rxFilter: '18DAF118',
        formula: 'U16(A,B) * 0.001',
        unit: '',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'hon_tcc_lockup',
        title: 'Блокировка гидротрансформатора',
        shortTitle: 'Блок. ГДТ',
        cmd: '22201C',
        header: '18DA18F1',
        rxFilter: '18DAF118',
        formula: 'BIT(A, 0)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2,
        valueMap: HONDA_LOCKUP_MAP
      },
      {
        id: 'hon_vtec_state',
        title: 'Статус клапана VTEC',
        shortTitle: 'VTEC',
        cmd: '22110A',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'BIT(A, 0)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 1,
        valueMap: HONDA_VTEC_MAP
      },
      {
        id: 'hon_vtc_angle',
        title: 'Угол фазорегулятора VTC (впуск)',
        shortTitle: 'Угол VTC',
        cmd: '22110B',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'S8(A) * 0.5',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'hon_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '221121',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hon_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '221122',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hon_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '221123',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hon_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '221124',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hon_knock_ret',
        title: 'Откат УОЗ по детонации',
        shortTitle: 'Откат УОЗ',
        cmd: '221114',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'A * 0.5',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'hon_boost_15t',
        title: 'Давление наддува (1.5T / 2.0T)',
        shortTitle: 'Наддув',
        cmd: '221130',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'hon_eld_load',
        title: 'Ток нагрузки бортсети (ELD)',
        shortTitle: 'Ток ELD',
        cmd: '22110E',
        header: '18DA10F1',
        rxFilter: '18DAF110',
        formula: 'A * 0.5',
        unit: 'А',
        decimals: 1,
        skipCyclesTarget: 5
      }
    ]
  }
];
