/**
 * Шард каталога профилей: Chery / Omoda / Exeed / Jetour (CAN 11-bit 500 кбод).
 * Tiggo 4 / 7 Pro / 8 Pro Max, Omoda C5 / S5, Exeed LX / TXL / VX, Jetour Dashing / X70.
 */

import type { CatalogProfileDefinition } from '../types';

const CHERY_GEAR_MAP = {
  '0': 'P / N',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': 'R'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'chery_omoda_exeed_can',
    name: 'Chery / Omoda / Exeed / Jetour CAN (ДВС + DCT/CVT + TPMS)',
    shortBadge: 'Chery+',
    brand: 'Chery / Omoda / Exeed',
    models: [
      'Tiggo 4',
      'Tiggo 7 Pro',
      'Tiggo 8 Pro Max',
      'Omoda C5',
      'Omoda S5',
      'Exeed LX',
      'Exeed TXL',
      'Exeed VX',
      'Jetour Dashing',
      'Jetour X70'
    ],
    years: '2018–2026',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'chery-group',
    category: 'foreign',
    group: 'Chery / Omoda / Exeed',
    recommended: true,
    description:
      'Tiggo 4/7/8 Pro, Omoda C5/S5, Exeed LX/TXL/VX, Jetour: температура масла DCT7/CVT25, сцепления K1/K2, давление наддува и рампы GDI, пропуски, муфта AWD и TPMS 4 колёс.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM Bosch ME17 / MG1)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'КПП (Getrag 7DCT / CVT18 / CVT25)', role: 'transmission' },
      { tx: '730', rx: '738', name: 'Тормоза (ABS / ESP)', role: 'abs' },
      { tx: '750', rx: '758', name: 'Подушки безопасности (SRS / ACU)', role: 'srs' },
      { tx: '745', rx: '74D', name: 'Кузов и давление шин (BCM / TPMS)', role: 'tpms' },
      { tx: '742', rx: '74A', name: 'Полный привод (AWD BorgWarner)', role: 'awd' },
      { tx: '748', rx: '750', name: 'Климат-контроль (CLM)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'chr_tcu_oil_temp',
        title: 'Температура масла DCT7 / CVT25',
        shortTitle: 'Масло КПП',
        cmd: '221102',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'chr_dct_c1_temp',
        title: 'Температура сцепления K1 (7DCT)',
        shortTitle: 'Сцепл. K1',
        cmd: '22110A',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'chr_dct_c2_temp',
        title: 'Температура сцепления K2 (7DCT)',
        shortTitle: 'Сцепл. K2',
        cmd: '22110B',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'chr_cvt_pri_p',
        title: 'Давление первичного шкива CVT',
        shortTitle: 'P1 CVT',
        cmd: '221112',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'chr_gear',
        title: 'Текущая передача КПП',
        shortTitle: 'Передача',
        cmd: '221101',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 8)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: CHERY_GEAR_MAP
      },
      {
        id: 'chr_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '221008',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'chr_boost_kpa',
        title: 'Давление наддува (1.5T / 1.6T / 2.0T)',
        shortTitle: 'Наддув',
        cmd: '221014',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'chr_gdi_rail',
        title: 'Давление в рампе GDI (1.6T / 2.0T)',
        shortTitle: 'Рампа GDI',
        cmd: '221018',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'chr_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '221041',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'chr_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '221042',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'chr_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '221043',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'chr_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '221044',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'chr_tpms_fl',
        title: 'Давление шины ПЛ (TPMS FL)',
        shortTitle: 'Шина ПЛ',
        cmd: '22D101',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'chr_tpms_fr',
        title: 'Давление шины ПП (TPMS FR)',
        shortTitle: 'Шина ПП',
        cmd: '22D102',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'chr_tpms_rl',
        title: 'Давление шины ЗЛ (TPMS RL)',
        shortTitle: 'Шина ЗЛ',
        cmd: '22D103',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'chr_tpms_rr',
        title: 'Давление шины ЗП (TPMS RR)',
        shortTitle: 'Шина ЗП',
        cmd: '22D104',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'chr_awd_duty',
        title: 'Степень блокировки муфты AWD',
        shortTitle: 'Муфта AWD',
        cmd: '221201',
        header: '742',
        rxFilter: '74A',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 2
      }
    ]
  }
];
