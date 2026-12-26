/**
 * Шард каталога профилей: Mercedes-Benz (базовый UDS CAN 11-bit 500 кбод).
 * C-Class (W204/W205), E-Class (W212/W213), GLC / GLK / GLE, A / CLA / GLA.
 */

import type { CatalogProfileDefinition } from '../types';

const MB_GEAR_MAP = {
  '0': 'P / N',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '9': '9',
  '10': 'R'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'mercedes_uds_can',
    name: 'Mercedes-Benz (базовый UDS CAN)',
    shortBadge: 'MB UDS',
    brand: 'Mercedes-Benz',
    models: ['C-Class (W204/W205)', 'E-Class (W212/W213)', 'GLK', 'GLC', 'GLE', 'A-Class', 'GLA'],
    years: '2007–2025',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'mercedes',
    category: 'foreign',
    group: 'Mercedes-Benz',
    description:
      'Mercedes-Benz W204/W205/W212/W213/GLC/GLE: температура масла ДВС и 7G/9G-Tronic, давление наддува и рампы, DPF (заполнение, ΔP, температура), уровень AdBlue и пропуски.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ME / MED / CRD)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'АКПП 7G-Tronic / 9G-Tronic (VGS)', role: 'transmission' },
      { tx: '7E2', rx: '7EA', name: 'Силовой / гибридный модуль', role: 'other' },
      { tx: '751', rx: '759', name: 'Тормоза (ESP / ABR)', role: 'abs' },
      { tx: '752', rx: '75A', name: 'Подушки безопасности (SRS / ORC)', role: 'srs' },
      { tx: '755', rx: '75D', name: 'Климат-контроль (AAC / KLA)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'mb_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '222012',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'mb_atf_temp',
        title: 'Температура масла 7G / 9G-Tronic',
        shortTitle: 'Масло АКПП',
        cmd: '222101',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'mb_gear',
        title: 'Текущая передача 7G / 9G-Tronic',
        shortTitle: 'Передача',
        cmd: '222102',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 10)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: MB_GEAR_MAP
      },
      {
        id: 'mb_boost_kpa',
        title: 'Давление наддува',
        shortTitle: 'Наддув',
        cmd: '222024',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'mb_rail_press',
        title: 'Давление в топливной рампе',
        shortTitle: 'Рампа',
        cmd: '222028',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'mb_dpf_fill',
        title: 'Заполнение сажевого фильтра DPF',
        shortTitle: 'DPF %',
        cmd: '222060',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'CLAMP(A, 0, 200)',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'mb_dpf_diff_p',
        title: 'Дифф. давление DPF',
        shortTitle: 'ΔP DPF',
        cmd: '222062',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 2,
        skipCyclesTarget: 4
      },
      {
        id: 'mb_dpf_temp_in',
        title: 'Температура перед DPF',
        shortTitle: 'Т до DPF',
        cmd: '222064',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1 - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'mb_adblue_lvl',
        title: 'Уровень AdBlue (SCR)',
        shortTitle: 'AdBlue',
        cmd: '222070',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 10
      },
      {
        id: 'mb_misfire_total',
        title: 'Счётчик пропусков зажигания',
        shortTitle: 'Пропуски',
        cmd: '222040',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'mb_battery_soc',
        title: 'Заряд АКБ (SOC)',
        shortTitle: 'АКБ SOC',
        cmd: '222080',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'CLAMP(A, 0, 100)',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 10
      }
    ]
  }
];
