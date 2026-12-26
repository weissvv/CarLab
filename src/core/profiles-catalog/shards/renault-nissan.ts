/**
 * Шард каталога профилей: Renault / Dacia / Nissan Alliance (CAN 11-bit 500 кбод).
 * Logan, Sandero, Duster, Kaptur, Arkana, Qashqai, X-Trail, Juke, Terrano — вкл. CVT Jatco и 4WD.
 */

import type { CatalogProfileDefinition } from '../types';

const RN_AWD_MODE_MAP = {
  '0': '2WD',
  '1': 'AUTO',
  '2': 'LOCK'
} as const;

const RN_GEAR_MAP = {
  '0': 'P / N',
  '1': 'D / 1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': 'R'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'renault_nissan_can',
    name: 'Renault / Dacia / Nissan CAN (вкл. CVT и 4WD)',
    shortBadge: 'Ren/Nis',
    brand: 'Renault / Dacia / Nissan',
    models: [
      'Logan',
      'Sandero',
      'Duster',
      'Kaptur',
      'Arkana',
      'Koleos',
      'Qashqai',
      'X-Trail',
      'Juke',
      'Murano',
      'Terrano'
    ],
    years: '2010–2025',
    busLabel: 'CAN 11-bit 500 кбод (UDS / Mode 21)',
    catalogShard: 'renault-nissan',
    category: 'foreign',
    group: 'Renault / Dacia / Nissan',
    recommended: true,
    description:
      'Logan, Duster, Kaptur, Arkana, Qashqai, X-Trail: температура и счётчик старения масла CVT Jatco, давление шкивов, степ-мотор, муфта 4WD, наддув TCe и сажа dCi.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM / EMS / SID)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'Вариатор / АКПП (CVT Jatco / AT)', role: 'transmission' },
      { tx: '740', rx: '760', name: 'Тормоза (ABS / ESP)', role: 'abs' },
      { tx: '752', rx: '772', name: 'Подушки безопасности (SRS)', role: 'srs' },
      { tx: '744', rx: '764', name: 'Полный привод / Климат (4WD / HVAC)', role: 'awd' },
      { tx: '745', rx: '765', name: 'Кузовная электроника (BCM / UCH)', role: 'bcm' }
    ],
    customPids: [
      {
        id: 'rn_cvt_temp',
        title: 'Температура жидкости CVT / АКПП',
        shortTitle: 'Масло CVT',
        cmd: '221102',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'rn_cvt_degrad',
        title: 'Счётчик старения масла CVT',
        shortTitle: 'Старение CVT',
        cmd: '221208',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U24(A,B,C)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 10
      },
      {
        id: 'rn_cvt_pri_press',
        title: 'Первичное давление шкива CVT',
        shortTitle: 'P1 CVT',
        cmd: '221104',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'rn_cvt_sec_press',
        title: 'Вторичное давление шкива CVT',
        shortTitle: 'P2 CVT',
        cmd: '221105',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'rn_cvt_ratio',
        title: 'Передаточное число CVT',
        shortTitle: 'Передат. CVT',
        cmd: '221106',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: '',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'rn_cvt_step',
        title: 'Положение степ-мотора CVT',
        shortTitle: 'Степ CVT',
        cmd: '221107',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A',
        unit: 'шаг',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'rn_gear',
        title: 'Положение / ступень КПП',
        shortTitle: 'Передача',
        cmd: '221101',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 7)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: RN_GEAR_MAP
      },
      {
        id: 'rn_awd_mode',
        title: 'Режим полного привода (4WD)',
        shortTitle: 'Режим 4WD',
        cmd: '222101',
        header: '744',
        rxFilter: '764',
        formula: 'CLAMP(A, 0, 2)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 4,
        valueMap: RN_AWD_MODE_MAP
      },
      {
        id: 'rn_awd_temp',
        title: 'Температура электромуфты 4WD',
        shortTitle: 'Темп. 4WD',
        cmd: '222102',
        header: '744',
        rxFilter: '764',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6
      },
      {
        id: 'rn_awd_torque',
        title: 'Момент на задней оси (4WD)',
        shortTitle: 'Момент 4WD',
        cmd: '222103',
        header: '744',
        rxFilter: '764',
        formula: 'U16(A,B) * 0.5',
        unit: 'Н·м',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'rn_boost_press',
        title: 'Давление наддува (TCe / dCi)',
        shortTitle: 'Наддув',
        cmd: '222004',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'rn_rail_press',
        title: 'Давление в топливной рампе (dCi / TCe)',
        shortTitle: 'Рампа',
        cmd: '222008',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'rn_dpf_soot',
        title: 'Масса сажи в сажевом фильтре (dCi)',
        shortTitle: 'Сажа DPF',
        cmd: '22242C',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.01',
        unit: 'г',
        decimals: 2,
        skipCyclesTarget: 8
      },
      {
        id: 'rn_misfire_total',
        title: 'Счётчик пропусков зажигания',
        shortTitle: 'Пропуски',
        cmd: '22202A',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'rn_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '222006',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      }
    ]
  }
];
