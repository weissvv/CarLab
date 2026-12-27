/**
 * Декларативные карты исполнительных механизмов ЭБУ Микас (7.6 / 10.3 / 11 / 12 / 12.3).
 */

import type { MikasActuatorDef } from './catalog';

/** Таблица ИМ Микас 7.6 / 10.3 / 11.3 / 11.4+ (дискретное управление IOControl 30 <ID> 06 FF/00) */
export const MIKAS103_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '300906FF',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Реле вентилятора',
    durationMs: 4000,
    startCmd: '300A06FF',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
    durationMs: 3500,
    startCmd: '300B06FF',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C06FF',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '300106FF',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '300206FF',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '300306FF',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '300406FF',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  coil1_test: {
    id: '11',
    name: 'Катушка зажигания 1–4',
    durationMs: 2500,
    startCmd: '301106FF',
    stopCmd: '30110600',
    releaseCmd: '301100'
  },
  coil2_test: {
    id: '12',
    name: 'Катушка зажигания 2–3',
    durationMs: 2500,
    startCmd: '301206FF',
    stopCmd: '30120600',
    releaseCmd: '301200'
  }
});

/** Таблица ИМ Микас 11 / VS8 / 11CR / 11MT / 11ET (Евро-2 / Евро-3, IOControl 30 <ID> 06 FF/00) */
export const MIKAS11_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '300906FF',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Вентилятор охлаждения 1',
    durationMs: 4000,
    startCmd: '300A06FF',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
    durationMs: 3500,
    startCmd: '300B06FF',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C06FF',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '300106FF',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '300206FF',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '300306FF',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '300406FF',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  coil1_test: {
    id: '05',
    name: 'Катушка зажигания 1',
    durationMs: 2500,
    startCmd: '300506FF',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  coil2_test: {
    id: '06',
    name: 'Катушка зажигания 2',
    durationMs: 2500,
    startCmd: '300606FF',
    stopCmd: '30060600',
    releaseCmd: '300600'
  },
  coil3_test: {
    id: '07',
    name: 'Катушка зажигания 3',
    durationMs: 2500,
    startCmd: '300706FF',
    stopCmd: '30070600',
    releaseCmd: '300700'
  },
  coil4_test: {
    id: '08',
    name: 'Катушка зажигания 4',
    durationMs: 2500,
    startCmd: '300806FF',
    stopCmd: '30080600',
    releaseCmd: '300800'
  }
});

/** Таблица ИМ Микас 12 / 12.48 (KWP2000 IOControl 30 <ID> 06 FF / 00) */
export const MIKAS12_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '300906FF',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Вентилятор охлаждения 1',
    durationMs: 4000,
    startCmd: '300A06FF',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  fan2_on: {
    id: '0D',
    name: 'Вентилятор охлаждения 2',
    durationMs: 4000,
    startCmd: '300D06FF',
    stopCmd: '300D0600',
    releaseCmd: '300D00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
    durationMs: 3500,
    startCmd: '300B06FF',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C06FF',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  starter_on: {
    id: '0E',
    name: 'Реле блокировки стартера',
    durationMs: 2500,
    startCmd: '300E06FF',
    stopCmd: '300E0600',
    releaseCmd: '300E00'
  },
  intake_valve_on: {
    id: '10',
    name: 'Клапан впускного коллектора',
    durationMs: 3000,
    startCmd: '301006FF',
    stopCmd: '30100600',
    releaseCmd: '301000'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '300106FF',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '300206FF',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '300306FF',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '300406FF',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  coil1_test: {
    id: '05',
    name: 'Катушка зажигания 1',
    durationMs: 2500,
    startCmd: '300506FF',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  coil2_test: {
    id: '06',
    name: 'Катушка зажигания 2',
    durationMs: 2500,
    startCmd: '300606FF',
    stopCmd: '30060600',
    releaseCmd: '300600'
  },
  coil3_test: {
    id: '07',
    name: 'Катушка зажигания 3',
    durationMs: 2500,
    startCmd: '300706FF',
    stopCmd: '30070600',
    releaseCmd: '300700'
  },
  coil4_test: {
    id: '08',
    name: 'Катушка зажигания 4',
    durationMs: 2500,
    startCmd: '300806FF',
    stopCmd: '30080600',
    releaseCmd: '300800'
  },
  gas_inj1_test: {
    id: '71',
    name: 'Газовая форсунка 1',
    durationMs: 2500,
    startCmd: '307106FF',
    stopCmd: '30710600',
    releaseCmd: '307100'
  },
  gas_inj2_test: {
    id: '72',
    name: 'Газовая форсунка 2',
    durationMs: 2500,
    startCmd: '307206FF',
    stopCmd: '30720600',
    releaseCmd: '307200'
  },
  gas_inj3_test: {
    id: '73',
    name: 'Газовая форсунка 3',
    durationMs: 2500,
    startCmd: '307306FF',
    stopCmd: '30730600',
    releaseCmd: '307300'
  },
  gas_inj4_test: {
    id: '74',
    name: 'Газовая форсунка 4',
    durationMs: 2500,
    startCmd: '307406FF',
    stopCmd: '30740600',
    releaseCmd: '307400'
  },
  gas_valve1_on: {
    id: '79',
    name: 'Запорный газовый клапан 1',
    durationMs: 3000,
    startCmd: '307906FF',
    stopCmd: '30790600',
    releaseCmd: '307900'
  },
  gas_valve2_on: {
    id: '80',
    name: 'Запорный газовый клапан 2',
    durationMs: 3000,
    startCmd: '308006FF',
    stopCmd: '30800600',
    releaseCmd: '308000'
  },
  gas_valve3_on: {
    id: '81',
    name: 'Запорный газовый клапан 3',
    durationMs: 3000,
    startCmd: '308106FF',
    stopCmd: '30810600',
    releaseCmd: '308100'
  },
  gas_reducer_valve_on: {
    id: '82',
    name: 'Клапан газового редуктора',
    durationMs: 3000,
    startCmd: '30820764',
    stopCmd: '30820700',
    releaseCmd: '308200'
  },
  gas_switch_gas: {
    id: '83',
    name: 'Запрос переключения на газ (CNG/LPG)',
    durationMs: 3000,
    startCmd: '30830701',
    stopCmd: '30830700',
    releaseCmd: '308300'
  },
  gas_switch_petrol: {
    id: '83',
    name: 'Запрос переключения на бензин',
    durationMs: 3000,
    startCmd: '30830700',
    stopCmd: '30830700',
    releaseCmd: '308300'
  }
});

/** Таблица ИМ Микас 12.3 (KWP2000 IOControl 30 <ID> 06 01 / 00) */
export const MIKAS123_ACTUATOR_MAP: Readonly<Record<string, MikasActuatorDef>> = Object.freeze({
  pump_on: {
    id: '09',
    name: 'Реле бензонасоса',
    durationMs: 3000,
    startCmd: '30090601',
    stopCmd: '30090600',
    releaseCmd: '300900'
  },
  fan1_on: {
    id: '0A',
    name: 'Реле вентилятора',
    durationMs: 4000,
    startCmd: '300A0601',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Реле кондиционера',
    durationMs: 3500,
    startCmd: '300B0601',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine (MIL)',
    durationMs: 3500,
    startCmd: '300C0601',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  starter_on: {
    id: '1B',
    name: 'Реле блокировки стартера',
    durationMs: 2500,
    startCmd: '301B0601',
    stopCmd: '301B0600',
    releaseCmd: '301B00'
  },
  inj1_test: {
    id: '01',
    name: 'Форсунка 1',
    durationMs: 2500,
    startCmd: '30010601',
    stopCmd: '30010600',
    releaseCmd: '300100'
  },
  inj2_test: {
    id: '02',
    name: 'Форсунка 2',
    durationMs: 2500,
    startCmd: '30020601',
    stopCmd: '30020600',
    releaseCmd: '300200'
  },
  inj3_test: {
    id: '03',
    name: 'Форсунка 3',
    durationMs: 2500,
    startCmd: '30030601',
    stopCmd: '30030600',
    releaseCmd: '300300'
  },
  inj4_test: {
    id: '04',
    name: 'Форсунка 4',
    durationMs: 2500,
    startCmd: '30040601',
    stopCmd: '30040600',
    releaseCmd: '300400'
  },
  inj5_test: {
    id: '05',
    name: 'Форсунка 5 (V8)',
    durationMs: 2500,
    startCmd: '30050601',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  inj6_test: {
    id: '06',
    name: 'Форсунка 6 (V8)',
    durationMs: 2500,
    startCmd: '30060601',
    stopCmd: '30060600',
    releaseCmd: '300600'
  },
  inj7_test: {
    id: '07',
    name: 'Форсунка 7 (V8)',
    durationMs: 2500,
    startCmd: '30070601',
    stopCmd: '30070600',
    releaseCmd: '300700'
  },
  inj8_test: {
    id: '08',
    name: 'Форсунка 8 (V8)',
    durationMs: 2500,
    startCmd: '30080601',
    stopCmd: '30080600',
    releaseCmd: '300800'
  },
  coil1_test: {
    id: '11',
    name: 'Канал зажигания 1',
    durationMs: 2500,
    startCmd: '30110601',
    stopCmd: '30110600',
    releaseCmd: '301100'
  },
  coil2_test: {
    id: '12',
    name: 'Канал зажигания 2',
    durationMs: 2500,
    startCmd: '30120601',
    stopCmd: '30120600',
    releaseCmd: '301200'
  },
  coil3_test: {
    id: '13',
    name: 'Канал зажигания 3',
    durationMs: 2500,
    startCmd: '30130601',
    stopCmd: '30130600',
    releaseCmd: '301300'
  },
  coil4_test: {
    id: '14',
    name: 'Канал зажигания 4',
    durationMs: 2500,
    startCmd: '30140601',
    stopCmd: '30140600',
    releaseCmd: '301400'
  },
  coil5_test: {
    id: '15',
    name: 'Канал зажигания 5 (V8)',
    durationMs: 2500,
    startCmd: '30150601',
    stopCmd: '30150600',
    releaseCmd: '301500'
  },
  coil6_test: {
    id: '16',
    name: 'Канал зажигания 6 (V8)',
    durationMs: 2500,
    startCmd: '30160601',
    stopCmd: '30160600',
    releaseCmd: '301600'
  },
  coil7_test: {
    id: '17',
    name: 'Канал зажигания 7 (V8)',
    durationMs: 2500,
    startCmd: '30170601',
    stopCmd: '30170600',
    releaseCmd: '301700'
  },
  coil8_test: {
    id: '18',
    name: 'Канал зажигания 8 (V8)',
    durationMs: 2500,
    startCmd: '30180601',
    stopCmd: '30180600',
    releaseCmd: '301800'
  }
});
