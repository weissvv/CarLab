/**
 * Шард каталога профилей: Ford / Mazda (CAN 11-bit 500 кбод).
 * Focus 2/3, Mondeo 4/5, Kuga, Fiesta, EcoSport, Mazda 3 / 6 / CX-5 / CX-7 / CX-9.
 */

import type { CatalogProfileDefinition } from '../types';

const FM_GEAR_MAP = {
  '0': 'P / N',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': 'R'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'ford_mazda_can',
    name: 'Ford / Mazda CAN (Focus / Mondeo / CX-5 / Mazda 3-6)',
    shortBadge: 'Ford/Mzd',
    brand: 'Ford / Mazda',
    models: [
      'Focus 2',
      'Focus 3',
      'Mondeo 4',
      'Mondeo 5',
      'Kuga',
      'Fiesta',
      'EcoSport',
      'Mazda 3',
      'Mazda 6',
      'CX-5',
      'CX-7',
      'CX-9'
    ],
    years: '2006–2024',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'ford-mazda',
    category: 'foreign',
    group: 'Ford / Mazda',
    recommended: true,
    description:
      'Focus, Mondeo, Kuga, Mazda 3/6/CX-5: температура АКПП / PowerShift и сцеплений A/B, давление рампы EcoBoost / SkyActiv, наддув, коррекция OAR/детонации, DPF TDCi и муфта AWD.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (PCM)', role: 'engine' },
      {
        tx: '7E1',
        rx: '7E9',
        name: 'Трансмиссия (TCM / PowerShift / SkyActiv)',
        role: 'transmission'
      },
      { tx: '760', rx: '768', name: 'Тормоза (ABS / DSC)', role: 'abs' },
      { tx: '737', rx: '73F', name: 'Подушки безопасности (RCM / SRS)', role: 'srs' },
      { tx: '726', rx: '72E', name: 'Кузовной модуль (BCM / GEM)', role: 'bcm' },
      { tx: '703', rx: '70B', name: 'Полный привод (AWD / RDU)', role: 'awd' },
      { tx: '733', rx: '73B', name: 'Климат-контроль (HVAC)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'fm_tft_temp',
        title: 'Температура масла АКПП / PowerShift',
        shortTitle: 'Масло КПП',
        cmd: '221E1C',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.0625',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 5
      },
      {
        id: 'fm_ps_clutch_a',
        title: 'Температура сцепления A (PowerShift)',
        shortTitle: 'Сцепл. A',
        cmd: '221E24',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'fm_ps_clutch_b',
        title: 'Температура сцепления B (PowerShift)',
        shortTitle: 'Сцепл. B',
        cmd: '221E25',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'fm_gear',
        title: 'Текущая передача КПП',
        shortTitle: 'Передача',
        cmd: '221E12',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 7)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: FM_GEAR_MAP
      },
      {
        id: 'fm_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '2203F3',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'fm_rail_press',
        title: 'Давление в рампе (GDI / SkyActiv / TDCi)',
        shortTitle: 'Рампа',
        cmd: '2203DC',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'fm_boost_press',
        title: 'Давление наддува (EcoBoost / TDCi)',
        shortTitle: 'Наддув',
        cmd: '22033E',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.039',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'fm_oar',
        title: 'Коэффициент октана OAR (EcoBoost)',
        shortTitle: 'Октан OAR',
        cmd: '2203E8',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) / 16384',
        unit: '',
        decimals: 2,
        skipCyclesTarget: 8
      },
      {
        id: 'fm_knock_ret',
        title: 'Откат УОЗ по детонации',
        shortTitle: 'Откат УОЗ',
        cmd: '2203EC',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) / 512',
        unit: '°',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'fm_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '22160E',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'fm_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '22160F',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'fm_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '221610',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'fm_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '221611',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'fm_dpf_load',
        title: 'Заполнение сажевого фильтра DPF',
        shortTitle: 'DPF %',
        cmd: '22042C',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.01',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 8
      },
      {
        id: 'fm_awd_duty',
        title: 'Блокировка муфты AWD (RDU)',
        shortTitle: 'Муфта AWD',
        cmd: '221E80',
        header: '703',
        rxFilter: '70B',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 2
      },
      {
        id: 'fm_bms_soc',
        title: 'Заряд АКБ (BCM BMS SOC)',
        shortTitle: 'АКБ SOC',
        cmd: '224028',
        header: '726',
        rxFilter: '72E',
        formula: 'CLAMP(A, 0, 100)',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 10
      }
    ]
  }
];
