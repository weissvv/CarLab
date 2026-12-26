/**
 * Шард каталога профилей: BMW E / F / G-серии (базовый UDS CAN 11-bit 500 кбод).
 * 3 Series (E90/F30/G20), 5 Series (E60/F10/G30), X1 / X3 / X5 / X6.
 */

import type { CatalogProfileDefinition } from '../types';

const BMW_ZF_GEAR_MAP = {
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
    id: 'bmw_uds_can',
    name: 'BMW E / F / G-серии (базовый UDS CAN)',
    shortBadge: 'BMW UDS',
    brand: 'BMW',
    models: ['3 Series (E90/F30/G20)', '5 Series (E60/F10/G30)', 'X1', 'X3', 'X5', 'X6'],
    years: '2007–2025',
    busLabel: 'CAN 11-bit 500 кбод (UDS)',
    catalogShard: 'bmw',
    category: 'foreign',
    group: 'BMW',
    description:
      'BMW E/F/G-серии: температура масла ДВС и АКПП ZF 6HP/8HP, наддув (заданный/факт), рампа HPFP/Common Rail, сажа и зола DPF, Valvetronic, xDrive и IBS АКБ.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (DME / DDE)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'АКПП ZF 6HP / 8HP (EGS)', role: 'transmission' },
      { tx: '7E2', rx: '7EA', name: 'Вспомогательный силовой модуль', role: 'other' },
      { tx: '6F1', rx: '612', name: 'DME / DDE (F/G-серии functional)', role: 'engine' },
      { tx: '6F1', rx: '618', name: 'EGS ZF 8HP (F/G-серии)', role: 'transmission' },
      { tx: '6F1', rx: '629', name: 'Тормоза (DSC / ABS)', role: 'abs' },
      { tx: '6F1', rx: '619', name: 'Раздаточная коробка (xDrive VTG)', role: 'awd' }
    ],
    customPids: [
      {
        id: 'bmw_oil_temp',
        title: 'Температура масла ДВС',
        shortTitle: 'Масло ДВС',
        cmd: '225818',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A - 48',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6,
        targetField: 'oilTemp'
      },
      {
        id: 'bmw_zf_atf_temp',
        title: 'Температура масла АКПП ZF 6HP / 8HP',
        shortTitle: 'Масло ZF',
        cmd: '225902',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'A - 40',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 5
      },
      {
        id: 'bmw_zf_gear',
        title: 'Текущая передача ZF',
        shortTitle: 'Передача',
        cmd: '225901',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'CLAMP(A, 0, 9)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 0,
        valueMap: BMW_ZF_GEAR_MAP
      },
      {
        id: 'bmw_boost_act',
        title: 'Давление наддува (факт)',
        shortTitle: 'Наддув факт',
        cmd: '225824',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'bmw_boost_req',
        title: 'Давление наддува (заданное)',
        shortTitle: 'Наддув цель',
        cmd: '225823',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'bmw_boost_delta',
        title: 'Отклонение наддува (факт − цель)',
        shortTitle: 'Δ Наддува',
        formula: 'PID("bmw_boost_act") - PID("bmw_boost_req")',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 0
      },
      {
        id: 'bmw_rail_press',
        title: 'Давление в рампе (HPFP / Common Rail)',
        shortTitle: 'Рампа',
        cmd: '225828',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 10',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 0,
        targetField: 'fuelPressureKpa'
      },
      {
        id: 'bmw_dpf_soot',
        title: 'Масса сажи DPF (DDE)',
        shortTitle: 'Сажа DPF',
        cmd: '225870',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.01',
        unit: 'г',
        decimals: 2,
        skipCyclesTarget: 8
      },
      {
        id: 'bmw_dpf_ash',
        title: 'Масса золы DPF (DDE)',
        shortTitle: 'Зола DPF',
        cmd: '225871',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.01',
        unit: 'г',
        decimals: 2,
        skipCyclesTarget: 10
      },
      {
        id: 'bmw_dpf_diff_p',
        title: 'Дифф. давление DPF',
        shortTitle: 'ΔP DPF',
        cmd: '225872',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 2,
        skipCyclesTarget: 4
      },
      {
        id: 'bmw_valvetronic_lift',
        title: 'Ход клапанов Valvetronic',
        shortTitle: 'Valvetronic',
        cmd: '225840',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B) * 0.01',
        unit: 'мм',
        decimals: 2,
        skipCyclesTarget: 2
      },
      {
        id: 'bmw_misfire_total',
        title: 'Пропуски зажигания (сумма)',
        shortTitle: 'Пропуски',
        cmd: '225850',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'U16(A,B)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'bmw_ibs_soc',
        title: 'Заряд АКБ (IBS SOC)',
        shortTitle: 'АКБ SOC',
        cmd: '225890',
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
