/**
 * Шард каталога профилей: VAG Group (Volkswagen / Audi / Skoda / SEAT).
 * - VAG CAN UDS (MQB / PQ26 / PQ35, 2010–2025): ISO 14229 UDS по CAN 11-bit 500 кбод.
 * - VAG TP 2.0 Расширенный (ДВС 0x01) и DSG/АКПП (0x02): расширенные группы измерений KWP2000.
 */

import type { CatalogProfileDefinition } from '../types';

const VAG_GEAR_MAP = {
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

const VAG_DPF_REGEN_MAP = {
  '0': 'Нет',
  '1': 'Активна'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'vag_uds_mqb_pq',
    name: 'VAG CAN UDS (MQB / PQ26 / PQ35)',
    shortBadge: 'VAG UDS',
    brand: 'VAG (VW / Audi / Skoda / SEAT)',
    models: [
      'Polo',
      'Tiguan',
      'Golf',
      'Passat',
      'Jetta',
      'Octavia',
      'Rapid',
      'Kodiaq',
      'Karoq',
      'A3',
      'A4',
      'Q3',
      'Q5'
    ],
    years: '2010–2025',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'vag',
    category: 'vag',
    group: 'VAG (VW / Audi / Skoda / SEAT)',
    recommended: true,
    description:
      'VW, Skoda, Audi, SEAT на платформах MQB, PQ26 и PQ35: ДВС TSI/MPI/TDI, DSG/АКПП, муфта Haldex, DPF, пропуски, откаты УОЗ и давление наддува.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (01 ECM)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'Коробка передач (02 DSG / АКПП)', role: 'transmission' },
      { tx: '713', rx: '77D', name: 'Тормозная система (03 ABS / ESP)', role: 'abs' },
      { tx: '715', rx: '77F', name: 'Подушки безопасности (15 SRS)', role: 'srs' },
      { tx: '746', rx: '7B0', name: 'Климат-контроль (08 HVAC)', role: 'climate' },
      { tx: '74E', rx: '7B8', name: 'Полный привод (22 AWD Haldex)', role: 'awd' },
      { tx: '710', rx: '77A', name: 'Межсетевой интерфейс (19 Gateway)', role: 'gateway' }
    ],
    customPids: [
      {
        id: 'vag_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '2210F2',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1 - 273.15',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'vag_boost_act',
        title: 'Давление наддува (факт)',
        shortTitle: 'Наддув факт',
        cmd: '22101F',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'vag_boost_req',
        title: 'Давление наддува (заданное)',
        shortTitle: 'Наддув цель',
        cmd: '22101E',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'vag_boost_delta',
        title: 'Отклонение наддува (факт − цель)',
        shortTitle: 'Δ Наддува',
        formula: 'PID("vag_boost_act") - PID("vag_boost_req")',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'vag_rail_press',
        title: 'Давление в топливной рампе (ТНВД)',
        shortTitle: 'Рампа ТНВД',
        cmd: '221034',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'vag_misfire_c1',
        title: 'Пропуски зажигания (цилиндр 1)',
        shortTitle: 'Пропуски Ц1',
        cmd: '22130A',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'vag_misfire_c2',
        title: 'Пропуски зажигания (цилиндр 2)',
        shortTitle: 'Пропуски Ц2',
        cmd: '22130B',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'vag_misfire_c3',
        title: 'Пропуски зажигания (цилиндр 3)',
        shortTitle: 'Пропуски Ц3',
        cmd: '22130C',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'vag_misfire_c4',
        title: 'Пропуски зажигания (цилиндр 4)',
        shortTitle: 'Пропуски Ц4',
        cmd: '22130D',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'vag_knock_ret_c1',
        title: 'Откат УОЗ по детонации (Ц1)',
        shortTitle: 'Откат Ц1',
        cmd: '221141',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.75',
        unit: '°',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'vag_dpf_soot',
        title: 'Масса сажи DPF (измеренная)',
        shortTitle: 'Сажа DPF',
        cmd: '22114F',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) * 0.01',
        unit: 'г',
        decimals: 2,
        skipCyclesTarget: 8
      },
      {
        id: 'vag_dpf_diff_p',
        title: 'Дифф. давление DPF',
        shortTitle: 'ΔP DPF',
        cmd: '22114E',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 2,
        skipCyclesTarget: 4
      },
      {
        id: 'vag_dpf_regen',
        title: 'Регенерация DPF',
        shortTitle: 'Реген. DPF',
        cmd: '221156',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'BIT(A, 0)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 8,
        valueMap: VAG_DPF_REGEN_MAP
      },
      {
        id: 'vag_dsg_oil_temp',
        title: 'Температура масла DSG / АКПП',
        shortTitle: 'Масло DSG',
        cmd: '22100B',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 5
      },
      {
        id: 'vag_dsg_clutch1_temp',
        title: 'Температура сцепления K1 (DSG)',
        shortTitle: 'Сцепл. K1',
        cmd: '221011',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'vag_dsg_clutch2_temp',
        title: 'Температура сцепления K2 (DSG)',
        shortTitle: 'Сцепл. K2',
        cmd: '221012',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'S16(A,B) * 0.1',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'vag_dsg_gear',
        title: 'Текущая передача DSG / АКПП',
        shortTitle: 'Передача',
        cmd: '221004',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 8)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: VAG_GEAR_MAP
      },
      {
        id: 'vag_haldex_temp',
        title: 'Температура масла муфты Haldex',
        shortTitle: 'Масло AWD',
        cmd: '221020',
        header: '74E',
        rxFilter: '7B8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 7
      },
      {
        id: 'vag_haldex_pump',
        title: 'Ток насоса муфты Haldex',
        shortTitle: 'Насос AWD',
        cmd: '221021',
        header: '74E',
        rxFilter: '7B8',
        formula: 'U16(A,B) * 0.01',
        unit: 'А',
        decimals: 2,
        skipCyclesTarget: 3
      },
      {
        id: 'vag_battery_soc',
        title: 'Заряд АКБ (Gateway SOC)',
        shortTitle: 'АКБ SOC',
        cmd: '221802',
        header: '710',
        rxFilter: '77A',
        formula: 'CLAMP(A, 0, 100)',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 10
      }
    ]
  },
  {
    id: 'vag_tp20_ext',
    name: 'VAG TP 2.0 Расширенный (ДВС 0x01)',
    shortBadge: 'TP 2.0+',
    brand: 'VAG (VW / Audi / Skoda / SEAT)',
    models: ['Octavia A5', 'Passat B6', 'Golf 5/6', 'Jetta 5', 'Tiguan I', 'A3 8P', 'Superb II'],
    years: '2004–2013',
    busLabel: 'CAN 11-bit VAG TP 2.0 (0x01)',
    catalogShard: 'vag',
    category: 'vag',
    group: 'VAG (VW / Audi / Skoda / SEAT)',
    description:
      'Расширенный опрос групп измерений ДВС по VAG TP 2.0: базовые 001–005 плюс пропуски (015/016), откаты УОЗ (020), LTFT (032), фазы ГРМ (093) и наддув (115).',
    protocolType: 'vag_tp20',
    moduleAddr: 0x01,
    protocolCode: '6',
    defaultHeader: '200',
    useObd2: false,
    enableUdsScan: false,
    autoTestCustomPids: false,
    builtin: true,
    udsEcus: [{ tx: '200', rx: '201', name: 'Двигатель VAG TP 2.0 (0x01)', role: 'engine' }],
    customPids: [],
    vagMeasuringGroups: [
      {
        group: 15,
        title: 'Пропуски зажигания Ц1–Ц3 (группа 015)',
        skipCyclesTarget: 2,
        cells: [
          {
            cellIndex: 0,
            id: 'vag_tp20_mis_c1',
            title: 'Пропуски Ц1 (гр. 015)',
            shortTitle: 'Пропуски Ц1',
            unit: '',
            decimals: 0
          },
          {
            cellIndex: 1,
            id: 'vag_tp20_mis_c2',
            title: 'Пропуски Ц2 (гр. 015)',
            shortTitle: 'Пропуски Ц2',
            unit: '',
            decimals: 0
          },
          {
            cellIndex: 2,
            id: 'vag_tp20_mis_c3',
            title: 'Пропуски Ц3 (гр. 015)',
            shortTitle: 'Пропуски Ц3',
            unit: '',
            decimals: 0
          }
        ]
      },
      {
        group: 16,
        title: 'Пропуски зажигания Ц4 (группа 016)',
        skipCyclesTarget: 2,
        cells: [
          {
            cellIndex: 0,
            id: 'vag_tp20_mis_c4',
            title: 'Пропуски Ц4 (гр. 016)',
            shortTitle: 'Пропуски Ц4',
            unit: '',
            decimals: 0
          }
        ]
      },
      {
        group: 20,
        title: 'Коррекция УОЗ по детонации (группа 020)',
        skipCyclesTarget: 2,
        cells: [
          {
            cellIndex: 0,
            id: 'vag_tp20_kr_c1',
            title: 'Откат УОЗ Ц1 (гр. 020)',
            shortTitle: 'Откат Ц1',
            unit: '°',
            decimals: 1
          },
          {
            cellIndex: 1,
            id: 'vag_tp20_kr_c2',
            title: 'Откат УОЗ Ц2 (гр. 020)',
            shortTitle: 'Откат Ц2',
            unit: '°',
            decimals: 1
          },
          {
            cellIndex: 2,
            id: 'vag_tp20_kr_c3',
            title: 'Откат УОЗ Ц3 (гр. 020)',
            shortTitle: 'Откат Ц3',
            unit: '°',
            decimals: 1
          },
          {
            cellIndex: 3,
            id: 'vag_tp20_kr_c4',
            title: 'Откат УОЗ Ц4 (гр. 020)',
            shortTitle: 'Откат Ц4',
            unit: '°',
            decimals: 1
          }
        ]
      },
      {
        group: 32,
        title: 'Долгосрочные топливные коррекции (группа 032)',
        skipCyclesTarget: 6,
        cells: [
          {
            cellIndex: 0,
            id: 'vag_tp20_ltft_idle',
            title: 'LTFT ХХ (гр. 032)',
            shortTitle: 'LTFT ХХ',
            unit: '%',
            decimals: 1
          },
          {
            cellIndex: 1,
            id: 'vag_tp20_ltft_part',
            title: 'LTFT нагрузка (гр. 032)',
            shortTitle: 'LTFT нагр.',
            unit: '%',
            decimals: 1,
            targetField: 'ltft'
          }
        ]
      },
      {
        group: 93,
        title: 'Адаптация фаз ГРМ (группа 093)',
        skipCyclesTarget: 6,
        cells: [
          {
            cellIndex: 2,
            id: 'vag_tp20_cam_phase',
            title: 'Фаза распредвала (гр. 093)',
            shortTitle: 'Фаза ГРМ',
            unit: '°',
            decimals: 1
          }
        ]
      },
      {
        group: 115,
        title: 'Давление наддува (группа 115)',
        skipCyclesTarget: 1,
        cells: [
          {
            cellIndex: 2,
            id: 'vag_tp20_boost_req',
            title: 'Наддув заданный (гр. 115)',
            shortTitle: 'Наддув цель',
            unit: 'мбар',
            decimals: 0
          },
          {
            cellIndex: 3,
            id: 'vag_tp20_boost_act',
            title: 'Наддув фактический (гр. 115)',
            shortTitle: 'Наддув факт',
            unit: 'мбар',
            decimals: 0
          }
        ]
      }
    ]
  },
  {
    id: 'vag_tp20_dsg',
    name: 'VAG TP 2.0 АКПП / DSG (блок 0x02)',
    shortBadge: 'TP2 DSG',
    brand: 'VAG (VW / Audi / Skoda / SEAT)',
    models: ['DSG-6 DQ250', 'DSG-7 DQ200', 'Aisin 09G', 'Octavia A5', 'Passat B6', 'Golf 6'],
    years: '2004–2013',
    busLabel: 'CAN 11-bit VAG TP 2.0 (0x02)',
    catalogShard: 'vag',
    category: 'vag',
    group: 'VAG (VW / Audi / Skoda / SEAT)',
    description:
      'Прямое подключение к блоку АКПП / DSG (адрес 0x02) по VAG TP 2.0: температура масла, сцеплений и мехатроника (группы 001, 004, 019), ошибки коробки.',
    protocolType: 'vag_tp20',
    moduleAddr: 0x02,
    protocolCode: '6',
    defaultHeader: '200',
    useObd2: false,
    enableUdsScan: false,
    autoTestCustomPids: false,
    builtin: true,
    udsEcus: [{ tx: '200', rx: '202', name: 'АКПП / DSG VAG TP 2.0 (0x02)', role: 'transmission' }],
    customPids: [],
    vagMeasuringGroups: [
      {
        group: 4,
        title: 'Состояние коробки и давление (группа 004)',
        skipCyclesTarget: 1,
        cells: [
          {
            cellIndex: 0,
            id: 'vag_dsg_tp20_gear',
            title: 'Передача DSG (гр. 004)',
            shortTitle: 'Передача',
            unit: '',
            decimals: 0
          },
          {
            cellIndex: 2,
            id: 'vag_dsg_tp20_press',
            title: 'Давление линии (гр. 004)',
            shortTitle: 'Давл. DSG',
            unit: 'бар',
            decimals: 2
          }
        ]
      },
      {
        group: 19,
        title: 'Температуры DSG (группа 019)',
        skipCyclesTarget: 4,
        cells: [
          {
            cellIndex: 0,
            id: 'vag_dsg_tp20_t_oil',
            title: 'Темп. масла DSG (гр. 019)',
            shortTitle: 'Масло DSG',
            unit: '°C',
            decimals: 1,
            targetField: 'oilTemp'
          },
          {
            cellIndex: 1,
            id: 'vag_dsg_tp20_t_mech',
            title: 'Темп. мехатроника (гр. 019)',
            shortTitle: 'Мехатроник',
            unit: '°C',
            decimals: 1
          },
          {
            cellIndex: 2,
            id: 'vag_dsg_tp20_t_c1',
            title: 'Темп. сцепления K1 (гр. 019)',
            shortTitle: 'Сцепл. K1',
            unit: '°C',
            decimals: 1
          },
          {
            cellIndex: 3,
            id: 'vag_dsg_tp20_t_c2',
            title: 'Темп. сцепления K2 (гр. 019)',
            shortTitle: 'Сцепл. K2',
            unit: '°C',
            decimals: 1
          }
        ]
      }
    ]
  }
];
