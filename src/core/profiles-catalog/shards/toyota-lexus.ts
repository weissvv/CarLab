/**
 * Шард каталога профилей: Toyota / Lexus (CAN 11-bit 500 кбод).
 * Camry, RAV4, Corolla, Highlander, Land Cruiser Prado, Prius, RX / NX / ES.
 */

import type { CatalogProfileDefinition } from '../types';

const TOYOTA_LOCKUP_MAP = {
  '0': 'Выкл',
  '1': 'Вкл'
} as const;

export const SHARD_PROFILES: readonly CatalogProfileDefinition[] = [
  {
    id: 'toyota_lexus_can',
    name: 'Toyota / Lexus CAN (ДВС + АКПП/CVT + Hybrid)',
    shortBadge: 'Toyota',
    brand: 'Toyota / Lexus',
    models: [
      'Camry',
      'RAV4',
      'Corolla',
      'Highlander',
      'Land Cruiser Prado',
      'Prius',
      'CH-R',
      'Lexus RX',
      'Lexus NX',
      'Lexus ES'
    ],
    years: '2007–2025',
    busLabel: 'CAN 11-bit 500 кбод (Mode 21 / UDS)',
    catalogShard: 'toyota-lexus',
    category: 'foreign',
    group: 'Toyota / Lexus',
    recommended: true,
    description:
      'Camry, RAV4, Corolla, Prado, Prius, Lexus RX/NX/ES: 2 датчика температуры ATF/CVT, блокировка ГДТ, пропуски, ВВБ гибрида (SOC, ток, min/max ячеек и разброс ΔV) и TPMS.',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    useObd2: true,
    enableUdsScan: true,
    autoTestCustomPids: true,
    builtin: true,
    udsEcus: [
      { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM)', role: 'engine' },
      { tx: '7E1', rx: '7E9', name: 'Трансмиссия (TCM / АКПП / CVT)', role: 'transmission' },
      { tx: '7E2', rx: '7EA', name: 'Гибридная система (HV Control)', role: 'hybrid' },
      { tx: '7E4', rx: '7EC', name: 'Высоковольтная батарея (HV Battery)', role: 'hybrid' },
      { tx: '7B0', rx: '7B8', name: 'Тормоза (ABS / VSC)', role: 'abs' },
      { tx: '780', rx: '788', name: 'Подушки безопасности (SRS)', role: 'srs' },
      { tx: '750', rx: '758', name: 'Давление в шинах (TPMS / BCM)', role: 'tpms' },
      { tx: '7C4', rx: '7CC', name: 'Климат-контроль (A/C)', role: 'climate' }
    ],
    customPids: [
      {
        id: 'toy_atf_temp_1',
        title: 'Температура масла АКПП / CVT (датчик 1)',
        shortTitle: 'ATF #1',
        cmd: '2182',
        header: '7E0',
        rxFilter: '7E8',
        formula: '((A * 256 + B) * 7 / 100 - 400) / 10',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 5
      },
      {
        id: 'toy_atf_temp_2',
        title: 'Температура масла АКПП / CVT (датчик 2)',
        shortTitle: 'ATF #2',
        cmd: '2182',
        header: '7E0',
        rxFilter: '7E8',
        formula: '((C * 256 + D) * 7 / 100 - 400) / 10',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 5
      },
      {
        id: 'toy_atf_temp_tcm',
        title: 'Температура масла АКПП (TCM 7E1)',
        shortTitle: 'ATF TCM',
        cmd: '21D9',
        header: '7E1',
        rxFilter: '7E9',
        formula: '((A * 256 + B) * 7 / 100 - 400) / 10',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 5
      },
      {
        id: 'toy_tcc_lockup',
        title: 'Блокировка ГДТ АКПП',
        shortTitle: 'Блок. ГДТ',
        cmd: '2185',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'BIT(A, 6)',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2,
        valueMap: TOYOTA_LOCKUP_MAP
      },
      {
        id: 'toy_cvt_line_press',
        title: 'Давление линии CVT (TCM)',
        shortTitle: 'Давл. CVT',
        cmd: '221204',
        header: '7E1',
        rxFilter: '7E9',
        formula: 'U16(A,B) * 0.1',
        unit: 'кПа',
        decimals: 1,
        skipCyclesTarget: 2
      },
      {
        id: 'toy_misfire_c1',
        title: 'Пропуски зажигания Ц1',
        shortTitle: 'Пропуски Ц1',
        cmd: '2145',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'A',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'toy_misfire_c2',
        title: 'Пропуски зажигания Ц2',
        shortTitle: 'Пропуски Ц2',
        cmd: '2145',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'B',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'toy_misfire_c3',
        title: 'Пропуски зажигания Ц3',
        shortTitle: 'Пропуски Ц3',
        cmd: '2145',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'C',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'toy_misfire_c4',
        title: 'Пропуски зажигания Ц4',
        shortTitle: 'Пропуски Ц4',
        cmd: '2145',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'D',
        unit: '',
        decimals: 0,
        skipCyclesTarget: 2
      },
      {
        id: 'toy_knock_fb',
        title: 'Коррекция детонации (Knock Feedback)',
        shortTitle: 'Детонация',
        cmd: '2146',
        header: '7E0',
        rxFilter: '7E8',
        formula: 'S8(A) * 0.5',
        unit: '°',
        decimals: 1,
        skipCyclesTarget: 1
      },
      {
        id: 'toy_hv_soc',
        title: 'Заряд ВВБ гибрида (HV SOC)',
        shortTitle: 'ВВБ SOC',
        cmd: '2198',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'A * 100 / 255',
        unit: '%',
        decimals: 1,
        skipCyclesTarget: 4
      },
      {
        id: 'toy_hv_current',
        title: 'Ток ВВБ гибрида',
        shortTitle: 'Ток ВВБ',
        cmd: '2198',
        header: '7E2',
        rxFilter: '7EA',
        formula: '(U16(B,C) - 32768) * 0.01',
        unit: 'А',
        decimals: 2,
        skipCyclesTarget: 1
      },
      {
        id: 'toy_hv_temp_max',
        title: 'Макс. температура ВВБ',
        shortTitle: 'ВВБ Т макс',
        cmd: '2187',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'U16(A,B) * 255.9 / 65535 - 50',
        unit: '°C',
        decimals: 1,
        skipCyclesTarget: 6
      },
      {
        id: 'toy_hv_v_min',
        title: 'Мин. напряжение блока ячеек ВВБ',
        shortTitle: 'ВВБ V min',
        cmd: '2181',
        header: '7E4',
        rxFilter: '7EC',
        formula: 'U16(A,B) * 0.00122',
        unit: 'В',
        decimals: 2,
        skipCyclesTarget: 4
      },
      {
        id: 'toy_hv_v_max',
        title: 'Макс. напряжение блока ячеек ВВБ',
        shortTitle: 'ВВБ V max',
        cmd: '2181',
        header: '7E4',
        rxFilter: '7EC',
        formula: 'U16(C,D) * 0.00122',
        unit: 'В',
        decimals: 2,
        skipCyclesTarget: 4
      },
      {
        id: 'toy_hv_v_delta',
        title: 'Разброс напряжений ячеек ВВБ (ΔV)',
        shortTitle: 'ΔV ячеек',
        formula: 'ABS(PID("toy_hv_v_max") - PID("toy_hv_v_min"))',
        unit: 'В',
        decimals: 3,
        skipCyclesTarget: 4
      },
      {
        id: 'toy_inv_mg1_temp',
        title: 'Температура инвертора MG1',
        shortTitle: 'Инв. MG1',
        cmd: '2170',
        header: '7E2',
        rxFilter: '7EA',
        formula: 'A - 50',
        unit: '°C',
        decimals: 0,
        skipCyclesTarget: 6
      },
      {
        id: 'toy_tpms_1',
        title: 'Давление шины #1 (TPMS)',
        shortTitle: 'Шина #1',
        cmd: '2113',
        header: '750',
        rxFilter: '758',
        formula: 'A * 1.373',
        unit: 'кПа',
        decimals: 0,
        skipCyclesTarget: 8
      }
    ]
  }
];
