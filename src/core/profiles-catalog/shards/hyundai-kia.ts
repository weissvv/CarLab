/**
 * Шард каталога профилей: Hyundai / Kia (CAN 11-bit 500 кбод).
 * Solaris, Rio, Creta, Elantra, Ceed, Cerato, Sportage, Tucson, Sorento, Optima, K5.
 */

import type { CatalogProfileDefinition } from '../types';

const HK_GEAR_MAP = {
  '0': 'P / N',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '14': 'R'
} as const;

const HK_LOCKUP_MAP = {
  '0': 'Разомкнута',
  '1': 'Замкнута'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'hyundai_kia_can',
    name: 'Hyundai / Kia CAN (ДВС + АКПП/DCT + TPMS)',
    shortBadge: 'HK CAN',
    brand: 'Hyundai / Kia',
    models: [
      'Solaris',
      'Rio',
      'Creta',
      'Elantra',
      'Ceed',
      'Cerato',
      'Sportage',
      'Tucson',
      'Sorento',
      'Optima',
      'K5',
      'Santa Fe'
    ],
    years: '2010–2025',
    busLabel: 'CAN 11-bit 500 кбод (UDS / Mode 21)',
    catalogShard: 'hyundai-kia',
    category: 'foreign',
    group: 'Hyundai / Kia',
    recommended: true,
    description:
      'Solaris, Rio, Creta, Sportage, Ceed, Tucson, Sorento: температура масла АКПП/DCT, сцепления DCT, давление шин TPMS, пропуски, муфта AWD, GDI и DPF CRDi.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM / EMS)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'Трансмиссия (TCM / АКПП / DCT)', role: 'transmission' },
      { tx: '7D1', rx: '7D9', name: 'Тормоза (ABS / ESC)', role: 'abs' },
      { tx: '7D2', rx: '7DA', name: 'Подушки безопасности (SRS / ACU)', role: 'srs' },
      { tx: '7D6', rx: '7DE', name: 'Давление в шинах (TPMS)', role: 'tpms' },
      { tx: '7B3', rx: '7BB', name: 'Климат-контроль (HVAC / FATC)', role: 'climate' },
      { tx: '7C6', rx: '7CE', name: 'Полный привод (4WD / AWD)', role: 'awd' }
    ],
    customPids: [
      {
        id: 'hk_atf_temp',
        title: 'Температура масла АКПП / DCT',
        shortTitle: 'Масло АКПП',
        cmd: '2101',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'hk_atf_temp_uds',
        title: 'Температура масла АКПП (UDS 22)',
        shortTitle: 'ATF UDS',
        cmd: '22E001',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'B - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'hk_gear',
        title: 'Текущая передача АКПП / DCT',
        shortTitle: 'Передача',
        cmd: '22E002',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: HK_GEAR_MAP
      },
      {
        id: 'hk_tcc_lockup',
        title: 'Блокировка гидротрансформатора',
        shortTitle: 'Блок. ГДТ',
        cmd: '22E003',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'BIT(A, 0)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2,
        valueMap: HK_LOCKUP_MAP
      },
      {
        id: 'hk_dct_clutch1_temp',
        title: 'Температура сцепления 1 (7DCT)',
        shortTitle: 'Сцепл. 1',
        cmd: '22E010',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.1 - 40',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'hk_dct_clutch2_temp',
        title: 'Температура сцепления 2 (7DCT)',
        shortTitle: 'Сцепл. 2',
        cmd: '22E011',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.1 - 40',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'hk_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '22E004',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'hk_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '22E101',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hk_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '22E102',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hk_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '22E103',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hk_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '22E104',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'hk_cvvt_in',
        title: 'Угол фазовращателя CVVT (впуск)',
        shortTitle: 'CVVT впуск',
        cmd: '22E008',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) * 0.1',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'hk_gdi_rail_press',
        title: 'Давление в рампе GDI / CRDi',
        shortTitle: 'Рампа GDI',
        cmd: '22E009',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'hk_dpf_soot',
        title: 'Сажа сажевого фильтра DPF (CRDi)',
        shortTitle: 'Сажа DPF',
        cmd: '22E020',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.01',
        unit: 'г',
        decimals: 2,
        skipCyclesTarget: 8
      },
      {
        id: 'hk_tpms_fl',
        title: 'Давление шины ПЛ (TPMS FL)',
        shortTitle: 'Шина ПЛ',
        cmd: '22C00B',
        header: '7D6',
        rxFilter: '7DE',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'hk_tpms_fr',
        title: 'Давление шины ПП (TPMS FR)',
        shortTitle: 'Шина ПП',
        cmd: '22C00B',
        header: '7D6',
        rxFilter: '7DE',
        formula: 'E * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'hk_tpms_rl',
        title: 'Давление шины ЗЛ (TPMS RL)',
        shortTitle: 'Шина ЗЛ',
        cmd: '22C00B',
        header: '7D6',
        rxFilter: '7DE',
        formula: 'I * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'hk_tpms_rr',
        title: 'Давление шины ЗП (TPMS RR)',
        shortTitle: 'Шина ЗП',
        cmd: '22C00B',
        header: '7D6',
        rxFilter: '7DE',
        formula: 'M * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'hk_awd_duty',
        title: 'Степень блокировки муфты AWD',
        shortTitle: 'Муфта AWD',
        cmd: '22E030',
        header: '7C6',
        rxFilter: '7CE',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 2
      },
      {
        id: 'hk_awd_temp',
        title: 'Температура муфты AWD',
        shortTitle: 'Темп. AWD',
        cmd: '22E031',
        header: '7C6',
        rxFilter: '7CE',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6
      }
    ]
  }
];
