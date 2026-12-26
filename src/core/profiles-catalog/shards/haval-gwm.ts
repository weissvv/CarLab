/**
 * Шард каталога профилей: Haval / Great Wall / Tank (CAN 11-bit 500 кбод).
 * Jolion, F7 / F7x, Dargo, M6, H6, H9, Poer, Tank 300.
 */

import type { CatalogProfileDefinition } from '../types';

const GWM_GEAR_MAP = {
  '0': 'P / N',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '9': 'R'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'haval_gwm_can',
    name: 'Haval / Great Wall / Tank CAN (ДВС + 7DCT/8AT + TPMS)',
    shortBadge: 'Haval',
    brand: 'Haval / Great Wall',
    models: ['Jolion', 'F7', 'F7x', 'Dargo', 'M6', 'H6', 'H9', 'Poer', 'Tank 300'],
    years: '2017–2026',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'haval-gwm',
    category: 'foreign',
    group: 'Haval / Great Wall',
    recommended: true,
    description:
      'Jolion, F7/F7x, Dargo, M6, H9, Tank 300: температура масла и мокрых сцеплений 7DCT HYCET / 8AT ZF, наддув, давление GDI, пропуски Ц1–Ц4, муфта AWD Haldex/TOD и TPMS.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM GW4G15 / GW4B15 / GW4N20)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'КПП (7DCT HYCET / 8AT ZF)', role: 'transmission' },
      { tx: '730', rx: '738', name: 'Тормоза (ABS / ESP)', role: 'abs' },
      { tx: '750', rx: '758', name: 'Подушки безопасности (SRS / ABM)', role: 'srs' },
      { tx: '745', rx: '74D', name: 'Давление в шинах (TPMS / BCM)', role: 'tpms' },
      { tx: '742', rx: '74A', name: 'Полный привод (AWD Haldex / TOD)', role: 'awd' },
      { tx: '748', rx: '750', name: 'Климат-контроль (AC)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'gwm_tcu_oil_temp',
        title: 'Температура масла 7DCT / 8AT',
        shortTitle: 'Масло КПП',
        cmd: '221302',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'gwm_dct_c1_temp',
        title: 'Температура сцепления K1 (7DCT)',
        shortTitle: 'Сцепл. K1',
        cmd: '22130A',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'gwm_dct_c2_temp',
        title: 'Температура сцепления K2 (7DCT)',
        shortTitle: 'Сцепл. K2',
        cmd: '22130B',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'gwm_gear',
        title: 'Текущая передача КПП',
        shortTitle: 'Передача',
        cmd: '221301',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 9)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: GWM_GEAR_MAP
      },
      {
        id: 'gwm_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '221009',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'gwm_boost_kpa',
        title: 'Давление наддува (1.5T / 2.0T)',
        shortTitle: 'Наддув',
        cmd: '221015',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'gwm_gdi_rail',
        title: 'Давление в топливной рампе GDI',
        shortTitle: 'Рампа GDI',
        cmd: '221019',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'gwm_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '221051',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gwm_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '221052',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gwm_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '221053',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gwm_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '221054',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gwm_tpms_fl',
        title: 'Давление шины ПЛ (TPMS FL)',
        shortTitle: 'Шина ПЛ',
        cmd: '22D301',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gwm_tpms_fr',
        title: 'Давление шины ПП (TPMS FR)',
        shortTitle: 'Шина ПП',
        cmd: '22D302',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gwm_tpms_rl',
        title: 'Давление шины ЗЛ (TPMS RL)',
        shortTitle: 'Шина ЗЛ',
        cmd: '22D303',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gwm_tpms_rr',
        title: 'Давление шины ЗП (TPMS RR)',
        shortTitle: 'Шина ЗП',
        cmd: '22D304',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gwm_awd_duty',
        title: 'Степень блокировки муфты AWD',
        shortTitle: 'Муфта AWD',
        cmd: '221401',
        header: '742',
        rxFilter: '74A',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 2
      },
      {
        id: 'gwm_awd_temp',
        title: 'Температура муфты AWD',
        shortTitle: 'Темп. AWD',
        cmd: '221402',
        header: '742',
        rxFilter: '74A',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6
      }
    ]
  }
];
