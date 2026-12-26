/**
 * Шард каталога профилей: Geely / Belgee (CAN 11-bit 500 кбод).
 * Coolray / Belgee X50, Atlas / Atlas Pro / Belgee X70, Tugella, Monjaro, Emgrand.
 */

import type { CatalogProfileDefinition } from '../types';

const GEELY_GEAR_MAP = {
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
    id: 'geely_belgee_can',
    name: 'Geely / Belgee CAN (ДВС + 7DCT/8AT + TPMS + 48V)',
    shortBadge: 'Geely',
    brand: 'Geely / Belgee',
    models: [
      'Coolray',
      'Belgee X50',
      'Atlas',
      'Atlas Pro',
      'Belgee X70',
      'Tugella',
      'Monjaro',
      'Emgrand',
      'Cityray'
    ],
    years: '2017–2026',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'geely-belgee',
    category: 'foreign',
    group: 'Geely / Belgee',
    recommended: true,
    description:
      'Coolray / Belgee X50, Atlas Pro / X70, Tugella, Monjaro: температура масла 7DCT и Aisin 8AT, сцепления DCT, наддув и GDI, TPMS 4 шин, муфта AWD и батарея 48V MHEV.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'КПП (7DCT / Aisin 8AT / 6AT)', role: 'transmission' },
      { tx: '7E2', rx: '7EA', name: 'Мягкий гибрид 48V (EMS / BSG)', role: 'hybrid' },
      { tx: '730', rx: '738', name: 'Тормоза (ABS / ESC)', role: 'abs' },
      { tx: '750', rx: '758', name: 'Подушки безопасности (SRS)', role: 'srs' },
      { tx: '745', rx: '74D', name: 'Давление в шинах (TPMS / BCM)', role: 'tpms' },
      { tx: '742', rx: '74A', name: 'Полный привод (AWD Haldex / BorgWarner)', role: 'awd' }
    ],
    customPids: [
      {
        id: 'gly_tcu_oil_temp',
        title: 'Температура масла 7DCT / 8AT',
        shortTitle: 'Масло КПП',
        cmd: '221202',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'gly_dct_c1_temp',
        title: 'Температура сцепления K1 (7DCT)',
        shortTitle: 'Сцепл. K1',
        cmd: '22120A',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'gly_dct_c2_temp',
        title: 'Температура сцепления K2 (7DCT)',
        shortTitle: 'Сцепл. K2',
        cmd: '22120B',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'gly_gear',
        title: 'Текущая передача КПП',
        shortTitle: 'Передача',
        cmd: '221201',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 9)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: GEELY_GEAR_MAP
      },
      {
        id: 'gly_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '221108',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'gly_boost_kpa',
        title: 'Давление наддува (1.5T / 2.0T)',
        shortTitle: 'Наддув',
        cmd: '221114',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'gly_gdi_rail',
        title: 'Давление в топливной рампе GDI',
        shortTitle: 'Рампа GDI',
        cmd: '221118',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'gly_misfire_total',
        title: 'Счётчик пропусков зажигания',
        shortTitle: 'Пропуски',
        cmd: '221140',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gly_mhev_soc',
        title: 'Заряд батареи 48V MHEV (Atlas Pro)',
        shortTitle: '48V SOC',
        cmd: '221501',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 5
      },
      {
        id: 'gly_mhev_volt',
        title: 'Напряжение батареи 48V MHEV',
        shortTitle: '48V Напр.',
        cmd: '221502',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'U16(A,B) * 0.01',
        unit: 'В',
        decimals: 2,
        skipCyclesTarget: 3
      },
      {
        id: 'gly_tpms_fl',
        title: 'Давление шины ПЛ (TPMS FL)',
        shortTitle: 'Шина ПЛ',
        cmd: '22D201',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gly_tpms_fr',
        title: 'Давление шины ПП (TPMS FR)',
        shortTitle: 'Шина ПП',
        cmd: '22D202',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gly_tpms_rl',
        title: 'Давление шины ЗЛ (TPMS RL)',
        shortTitle: 'Шина ЗЛ',
        cmd: '22D203',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gly_tpms_rr',
        title: 'Давление шины ЗП (TPMS RR)',
        shortTitle: 'Шина ЗП',
        cmd: '22D204',
        header: '745',
        rxFilter: '74D',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'gly_awd_duty',
        title: 'Степень блокировки муфты AWD',
        shortTitle: 'Муфта AWD',
        cmd: '221301',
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
