/**
 * Шард каталога профилей: GM / Opel / Chevrolet / Ravon (CAN 11-bit 500 кбод).
 * Cruze, Astra J/H, Aveo T300, Cobalt, Ravon R3/R4, Mokka, Insignia, Antara, Captiva.
 */

import type { CatalogProfileDefinition } from '../types';

const GM_GEAR_MAP = {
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
    id: 'gm_opel_chevrolet_can',
    name: 'GM / Opel / Chevrolet / Ravon CAN',
    shortBadge: 'GM / Opel',
    brand: 'GM / Opel / Chevrolet',
    models: [
      'Cruze',
      'Astra J',
      'Astra H',
      'Aveo T300',
      'Cobalt',
      'Ravon R3',
      'Ravon R4',
      'Mokka',
      'Insignia',
      'Captiva',
      'Antara'
    ],
    years: '2007–2023',
    busLabel: 'CAN 11-bit 500 кбод (UDS / GMLAN)',
    catalogShard: 'gm-opel-chevrolet',
    category: 'foreign',
    group: 'GM / Opel / Chevrolet',
    description:
      'Cruze, Astra, Aveo, Cobalt, Ravon, Mokka: температура масла АКПП 6T30/6T40, проскальзывание ГДТ, управляемый термостат, пропуски Ц1–Ц4, наддув 1.4T, срок службы масла и TPMS.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM)', role: 'engine' },
      { tx: '7E2', rx: '7EA', name: 'АКПП 6T30 / 6T40 (TCM)', role: 'transmission' },
      { tx: '7E1', rx: '7E9', name: 'Трансмиссия (TCM альтернативный)', role: 'transmission' },
      { tx: '243', rx: '643', name: 'Тормоза (EBCM / ABS)', role: 'abs' },
      { tx: '247', rx: '647', name: 'Подушки безопасности (SDM / SRS)', role: 'srs' },
      { tx: '241', rx: '641', name: 'Кузовная электроника (BCM / TPMS)', role: 'bcm' }
    ],
    customPids: [
      {
        id: 'gm_atf_temp',
        title: 'Температура масла АКПП 6T30 / 6T40',
        shortTitle: 'Масло АКПП',
        cmd: '221940',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'gm_atf_temp_7e1',
        title: 'Температура масла АКПП (7E1)',
        shortTitle: 'ATF 7E1',
        cmd: '221940',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'gm_tcc_slip',
        title: 'Проскальзывание ГДТ',
        shortTitle: 'Проск. ГДТ',
        cmd: '221991',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'S16(A,B) * 0.25',
        unit: 'об/мин',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gm_gear',
        title: 'Текущая передача АКПП',
        shortTitle: 'Передача',
        cmd: '22199A',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'CLAMP(A, 0, 7)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: GM_GEAR_MAP
      },
      {
        id: 'gm_thermostat_pwm',
        title: 'ШИМ нагревателя термостата',
        shortTitle: 'Термостат',
        cmd: '221141',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'gm_oil_life',
        title: 'Остаток ресурса масла ДВС',
        shortTitle: 'Ресурс масла',
        cmd: '22119E',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 10
      },
      {
        id: 'gm_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '221201',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gm_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '221202',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gm_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '221203',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gm_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '221204',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'gm_knock_retard',
        title: 'Откат УОЗ по детонации',
        shortTitle: 'Откат УОЗ',
        cmd: '2211A6',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 0.3515',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'gm_boost_kpa',
        title: 'Давление наддува (1.4T / 1.6T)',
        shortTitle: 'Наддув',
        cmd: '221433',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.039',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'gm_ac_press',
        title: 'Давление хладагента кондиционера',
        shortTitle: 'Давл. A/C',
        cmd: '221144',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 14',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 6
      },
      {
        id: 'gm_alt_duty',
        title: 'Нагрузка генератора (L-Terminal)',
        shortTitle: 'Генератор',
        cmd: '2211B2',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 0,
        skipCyclesTarget: 5
      }
    ]
  }
];
