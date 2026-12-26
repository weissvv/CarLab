/**
 * Шард каталога профилей: PSA Group (Peugeot / Citroën / DS) CAN 11-bit 500 кбод.
 * 308, 408, 3008, 5008, C4, C5 Aircross, Partner, Berlingo — EP6, TU5, HDi, AL4/AT8, EAT6/EAT8.
 */

import type { CatalogProfileDefinition } from '../types';

const PSA_GEAR_MAP = {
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
    id: 'psa_can',
    name: 'PSA (Peugeot / Citroën) CAN (EP6 / HDi / AL4 / EAT)',
    shortBadge: 'PSA CAN',
    brand: 'PSA (Peugeot / Citroën)',
    models: ['308', '408', '3008', '5008', 'C4', 'C4 Sedan', 'C5 Aircross', 'Partner', 'Berlingo'],
    years: '2008–2024',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'psa',
    category: 'foreign',
    group: 'PSA (Peugeot / Citroën)',
    description:
      'Peugeot 308/408/3008, Citroën C4/C5: температура и давление линии АКПП AL4/AT8/EAT6/EAT8 (заданное vs факт + ΔP), давление ТНВД EP6 Prince / HDi, сажа FAP/DPF и пропуски.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (CMM / MEV17 / MED17 / SID)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'АКПП (AL4 / AT8 / Aisin EAT6 / EAT8)', role: 'transmission' },
      { tx: '760', rx: '768', name: 'Тормоза (ABS / ESP)', role: 'abs' },
      { tx: '772', rx: '77A', name: 'Подушки безопасности (SRS)', role: 'srs' },
      { tx: '764', rx: '76C', name: 'Климат-контроль (CLIM)', role: 'climate' },
      { tx: '752', rx: '75A', name: 'Интеллектуальный сервисный блок (BSI)', role: 'bcm' }
    ],
    customPids: [
      {
        id: 'psa_atf_temp',
        title: 'Температура масла АКПП (AL4 / EAT6 / EAT8)',
        shortTitle: 'Масло АКПП',
        cmd: '22D402',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'psa_line_press_act',
        title: 'Давление масла АКПП (факт, AL4/AT8)',
        shortTitle: 'P АКПП факт',
        cmd: '22D405',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'бар',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'psa_line_press_req',
        title: 'Давление масла АКПП (заданное, AL4/AT8)',
        shortTitle: 'P АКПП цель',
        cmd: '22D406',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'бар',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'psa_line_press_delta',
        title: 'Отклонение давления линии АКПП (ΔP)',
        shortTitle: 'ΔP АКПП',
        formula: 'PID("psa_line_press_act") - PID("psa_line_press_req")',
        unit: 'бар',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'psa_gear',
        title: 'Текущая передача АКПП',
        shortTitle: 'Передача',
        cmd: '22D401',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 9)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: PSA_GEAR_MAP
      },
      {
        id: 'psa_hpfp_rail',
        title: 'Давление ТНВД (EP6 Prince / HDi)',
        shortTitle: 'ТНВД',
        cmd: '22D105',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'psa_boost_kpa',
        title: 'Давление наддува (THP / HDi)',
        shortTitle: 'Наддув',
        cmd: '22D108',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'psa_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '22D102',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'psa_fap_soot',
        title: 'Заполнение сажевого фильтра FAP/DPF',
        shortTitle: 'Сажа FAP',
        cmd: '22D210',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 8
      },
      {
        id: 'psa_eolys_vol',
        title: 'Остаток присадки Eolys (FAP)',
        shortTitle: 'Eolys',
        cmd: '22D214',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: 'мл',
        decimals: 0,
        skipCyclesTarget: 10
      },
      {
        id: 'psa_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '22D121',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'psa_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '22D122',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'psa_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '22D123',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'psa_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '22D124',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      }
    ]
  }
];
