/**
 * Шард каталога профилей: Subaru (CAN 11-bit 500 кбод).
 * Forester, Outback, XV / Crosstrek, Impreza, Legacy — CVT Lineartronic, IAM/DAM, AVCS, AWD.
 */

import type { CatalogProfileDefinition } from '../types';

const SUB_LOCKUP_MAP = {
  '0': 'Выкл',
  '1': 'Вкл'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'subaru_can',
    name: 'Subaru CAN (Forester / Outback / XV — CVT + Knock)',
    shortBadge: 'Subaru',
    brand: 'Subaru',
    models: ['Forester', 'Outback', 'XV', 'Crosstrek', 'Impreza', 'Legacy', 'WRX'],
    years: '2008–2024',
    busLabel: 'CAN 11-bit 500 кбод (UDS / SSM CAN)',
    catalogShard: 'subaru',
    category: 'foreign',
    group: 'Subaru',
    description:
      'Forester, Outback, XV, Impreza, Legacy: температура и давление CVT Lineartronic (TR580/TR690), IAM/DAM, Feedback/Fine Knock, масло ДВС, AVCS и нагрузка муфты AWD.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'Вариатор Lineartronic / АКПП (TCM)', role: 'transmission' },
      { tx: '7B0', rx: '7B8', name: 'Тормоза (ABS / VDC)', role: 'abs' },
      { tx: '780', rx: '788', name: 'Подушки безопасности (SRS)', role: 'srs' },
      { tx: '7C4', rx: '7CC', name: 'Климат-контроль (HVAC)', role: 'climate' },
      { tx: '750', rx: '758', name: 'Давление в шинах (TPMS)', role: 'tpms' }
    ],
    customPids: [
      {
        id: 'sub_cvt_temp',
        title: 'Температура масла CVT Lineartronic',
        shortTitle: 'Масло CVT',
        cmd: '22101A',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'sub_cvt_pri_p',
        title: 'Первичное давление CVT Lineartronic',
        shortTitle: 'P1 CVT',
        cmd: '22101C',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'sub_cvt_sec_p',
        title: 'Вторичное давление CVT Lineartronic',
        shortTitle: 'P2 CVT',
        cmd: '22101D',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.01',
        unit: 'МПа',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'sub_cvt_ratio',
        title: 'Передаточное отношение CVT',
        shortTitle: 'Передат. CVT',
        cmd: '22101E',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.001',
        unit: '',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'sub_tcc_lockup',
        title: 'Блокировка ГДТ',
        shortTitle: 'Блок. ГДТ',
        cmd: '22101F',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'BIT(A, 0)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2,
        valueMap: SUB_LOCKUP_MAP
      },
      {
        id: 'sub_awd_duty',
        title: 'Скважность муфты AWD (MPT)',
        shortTitle: 'Муфта AWD',
        cmd: '221024',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 2
      },
      {
        id: 'sub_oil_temp',
        title: 'Температура масла ДВС (FB20/FB25/FA20)',
        shortTitle: 'Масло ДВС',
        cmd: '22114F',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'sub_iam',
        title: 'Коэффициент обучения детонации (IAM / DAM)',
        shortTitle: 'IAM / DAM',
        cmd: '221120',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A / 16',
        unit: '',
        decimals: 3,
        skipCyclesTarget: 4
      },
      {
        id: 'sub_fbkc',
        title: 'Оперативный откат детонации (FBKC)',
        shortTitle: 'FBKC',
        cmd: '221121',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.35',
        unit: '°',
        decimals: 2,
        skipCyclesTarget: 0
      },
      {
        id: 'sub_flkc',
        title: 'Тонкое обучение детонации (FLKC)',
        shortTitle: 'FLKC',
        cmd: '221122',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.35',
        unit: '°',
        decimals: 2,
        skipCyclesTarget: 2
      },
      {
        id: 'sub_avcs_l',
        title: 'Угол AVCS впуск (левая ГБЦ)',
        shortTitle: 'AVCS Лев',
        cmd: '221130',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.5',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'sub_avcs_r',
        title: 'Угол AVCS впуск (правая ГБЦ)',
        shortTitle: 'AVCS Прав',
        cmd: '221131',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.5',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'sub_boost_kpa',
        title: 'Давление наддува (FA20DIT / EJ255)',
        shortTitle: 'Наддув',
        cmd: '221140',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      }
    ]
  }
];
