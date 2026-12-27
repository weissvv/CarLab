/**
 * Типы, адресация шин, таблицы ИМ и каталоги PID ранних KWP2000 ЭБУ ВАЗ (Январь 5.1/7.2, VS5.1, M1.5.4, MP7.0).
 */

import type { ElmConnectionOptions } from '../../elm-options';
import type { CustomPidDef, EcuFlagKey, TelemetryData } from '../../types';
import type { FirmwareIdentification } from '../vaz-firmware-registry';

export type LegacyVazFamilyId = 'vaz_j5' | 'vaz_vs51' | 'vaz_m154' | 'vaz_j72' | 'vaz_mp70';
export type LegacyVazVariant = 'auto' | 'r83' | 'e2' | 'e3';

export interface LegacyVazBusConfig {
  radr: string;
  tadr: string;
  tpCmd: string;
  initHeader: string;
  iiaCmd: string;
}

export interface LegacyParseOptions {
  variant?: LegacyVazVariant;
  familyId?: LegacyVazFamilyId;
  target?: TelemetryData | null;
  requireHeadered?: boolean;
}

export interface LegacyActuatorCommand {
  id: string;
  name: string;
  durationMs: number;
  startCmd: string;
  stopCmd: string;
  releaseCmd?: string;
}

export const LEGACY_VAZ_FAMILY_IDS: ReadonlySet<string> = new Set<LegacyVazFamilyId>([
  'vaz_j5',
  'vaz_vs51',
  'vaz_m154',
  'vaz_j72',
  'vaz_mp70'
]);

export function isLegacyVazFamily(familyId?: string | null): familyId is LegacyVazFamilyId {
  return Boolean(familyId && LEGACY_VAZ_FAMILY_IDS.has(familyId));
}

export function getLegacyVazBusConfig(familyId?: string | null): LegacyVazBusConfig {
  if (familyId === 'vaz_mp70') {
    return {
      radr: '11',
      tadr: 'F1',
      tpCmd: '3E',
      initHeader: 'AT SH 81 11 F1',
      iiaCmd: 'AT IIA 11'
    };
  }
  return {
    radr: '10',
    tadr: 'F1',
    tpCmd: '3E01',
    initHeader: 'AT SH 81 10 F1',
    iiaCmd: 'AT IIA 10'
  };
}

export interface Mp70RamChannelDef {
  key: 'maf' | 'airTemp' | 'temp' | 'tps' | 'volt' | 'o2' | 'o2_2' | 'roughRoad' | 'knock';
  cmd: string;
  label: string;
  scale: 'volt' | 'adc5v';
  e3Only?: boolean;
  customSensorKey?: string;
}

/** Каналы ReadMemoryByAddress Bosch MP7.0 (сервис `23`, адреса `40000001..40000D01`). */
export const MP70_RAM_CHANNELS: readonly Mp70RamChannelDef[] = Object.freeze([
  { key: 'maf', cmd: '2340000001', label: 'Сигнал расхода воздуха', scale: 'adc5v' },
  {
    key: 'airTemp',
    cmd: '2340000101',
    label: 'Сигнал доп. канала 1',
    scale: 'adc5v',
    customSensorKey: 'mp70Ram01'
  },
  { key: 'temp', cmd: '2340000201', label: 'Сигнал температуры двигателя', scale: 'adc5v' },
  { key: 'tps', cmd: '2340000301', label: 'Сигнал положения дросселя', scale: 'adc5v' },
  { key: 'volt', cmd: '2340000401', label: 'Напряжение сети', scale: 'volt' },
  { key: 'o2', cmd: '2340000501', label: 'Сигнал датчика кислорода 1', scale: 'adc5v' },
  {
    key: 'o2_2',
    cmd: '2340000601',
    label: 'Сигнал датчика кислорода 2',
    scale: 'adc5v',
    e3Only: true
  },
  {
    key: 'roughRoad',
    cmd: '2340000701',
    label: 'Сигнал датчика неровной дороги',
    scale: 'adc5v',
    e3Only: true
  },
  {
    key: 'knock',
    cmd: '2340000D01',
    label: 'Сигнал датчика детонации',
    scale: 'adc5v',
    customSensorKey: 'mp70Ram0D'
  }
]);

/** Таблица ИМ для Январь-5.1 / VS5.1 / Bosch M1.5.4 / Январь 7.2 (KWP2000 IOControl 30 <ID> 06 01/00) */
export const J5_ACTUATOR_MAP: Readonly<Record<string, LegacyActuatorCommand>> = Object.freeze({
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
    name: 'Вентилятор охлаждения',
    durationMs: 4000,
    startCmd: '300A0601',
    stopCmd: '300A0600',
    releaseCmd: '300A00'
  },
  ac_on: {
    id: '0B',
    name: 'Муфта кондиционера',
    durationMs: 3500,
    startCmd: '300B0601',
    stopCmd: '300B0600',
    releaseCmd: '300B00'
  },
  mil_test: {
    id: '0C',
    name: 'Лампа Check Engine',
    durationMs: 3500,
    startCmd: '300C0601',
    stopCmd: '300C0600',
    releaseCmd: '300C00'
  },
  purge_valve_on: {
    id: '0D',
    name: 'Клапан продувки адсорбера',
    durationMs: 3000,
    startCmd: '300D0601',
    stopCmd: '300D0600',
    releaseCmd: '300D00'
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
  coil1_test: {
    id: '05',
    name: 'Катушка зажигания 1–4',
    durationMs: 2500,
    startCmd: '30050601',
    stopCmd: '30050600',
    releaseCmd: '300500'
  },
  coil2_test: {
    id: '06',
    name: 'Катушка зажигания 2–3',
    durationMs: 2500,
    startCmd: '30060601',
    stopCmd: '30060600',
    releaseCmd: '300600'
  }
});

/** Таблица ИМ для Январь 7.2 (`j72e2_im_menu.xml`): все механизмы Я5 + Реле вентилятора 2 (`0F`). */
export const J72_ACTUATOR_MAP: Readonly<Record<string, LegacyActuatorCommand>> = Object.freeze({
  ...J5_ACTUATOR_MAP,
  fan2_on: {
    id: '0F',
    name: 'Вентилятор охлаждения 2',
    durationMs: 4000,
    startCmd: '300F0601',
    stopCmd: '300F0600',
    releaseCmd: '300F00'
  }
});

/** Таблица ИМ для Bosch MP7.0 (сервис Start/StopRoutineByLocalIdentifier 31 10 / 32 10) */
export const MP70_ACTUATOR_MAP: Readonly<Record<string, LegacyActuatorCommand>> = Object.freeze({
  pump_on: {
    id: '03',
    name: 'Реле бензонасоса (MP7.0)',
    durationMs: 3000,
    startCmd: '311003FFFF',
    stopCmd: '321003FFFF'
  },
  fan1_on: {
    id: '46',
    name: 'Вентилятор 1 (MP7.0)',
    durationMs: 4000,
    startCmd: '311046FFFF',
    stopCmd: '321046FFFF'
  },
  fan2_on: {
    id: '06',
    name: 'Вентилятор 2 (MP7.0)',
    durationMs: 4000,
    startCmd: '311006FFFF',
    stopCmd: '321006FFFF'
  },
  ac_on: {
    id: '23',
    name: 'Муфта кондиционера (MP7.0)',
    durationMs: 3500,
    startCmd: '311023FFFF',
    stopCmd: '321023FFFF'
  },
  inj1_test: {
    id: '17',
    name: 'Форсунка 1 (цил. 1)',
    durationMs: 2500,
    startCmd: '3110178010',
    stopCmd: '3210178010'
  },
  inj2_test: {
    id: '35',
    name: 'Форсунка 2 (цил. 3)',
    durationMs: 2500,
    startCmd: '3110358010',
    stopCmd: '3210358010'
  },
  inj3_test: {
    id: '16',
    name: 'Форсунка 3 (цил. 4)',
    durationMs: 2500,
    startCmd: '3110168010',
    stopCmd: '3210168010'
  },
  inj4_test: {
    id: '34',
    name: 'Форсунка 4 (цил. 2)',
    durationMs: 2500,
    startCmd: '3110348010',
    stopCmd: '3210348010'
  },
  coil1_test: {
    id: '01',
    name: 'Катушка зажигания 1–4',
    durationMs: 2500,
    startCmd: '3110011005',
    stopCmd: '3210011005'
  },
  coil2_test: {
    id: '21',
    name: 'Катушка зажигания 2–3',
    durationMs: 2500,
    startCmd: '3110211005',
    stopCmd: '3210211005'
  }
});

/** Каналы ReadMemoryByAddress Bosch MP7.0 для АЦП (23 40 00 xx 01) */
export const MP70_ADC_MEM_CMDS: readonly Mp70RamChannelDef[] = MP70_RAM_CHANNELS;

/** Адаптация неравномерности вращения по диапазонам 1–4 для Январь 7.2 (кадр `21 04`, байты 10..17). */
export const VAZ_LEGACY_J72_2104_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'roughCyl1',
    title: 'Адаптация неравномерности (диапазон 1)',
    shortTitle: 'Адапт. д.1',
    cmd: '2104',
    unit: '',
    decimals: 3
  },
  {
    id: 'roughCyl2',
    title: 'Адаптация неравномерности (диапазон 2)',
    shortTitle: 'Адапт. д.2',
    cmd: '2104',
    unit: '',
    decimals: 3
  },
  {
    id: 'roughCyl3',
    title: 'Адаптация неравномерности (диапазон 3)',
    shortTitle: 'Адапт. д.3',
    cmd: '2104',
    unit: '',
    decimals: 3
  },
  {
    id: 'roughCyl4',
    title: 'Адаптация неравномерности (диапазон 4)',
    shortTitle: 'Адапт. д.4',
    cmd: '2104',
    unit: '',
    decimals: 3
  }
]);

/** Коррекция СО (RCO) из кадра `21 01` для Январь 5.1 / VS5.1 / Bosch M1.5.4 (R83). */
export const VAZ_LEGACY_R83_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'coCorrection',
    title: 'Коррекция смеси (CO)',
    shortTitle: 'Корр. CO',
    cmd: '2101',
    unit: 'коэфф.',
    decimals: 3
  }
]);

/** Дополнительные каналы АЦП RAM (сервис `23`) для Bosch MP7.0. */
export const VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'mp70Ram01',
    title: 'Дополнительный датчик 1',
    shortTitle: 'Датчик 1',
    cmd: '2340000101',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'mp70Ram0D',
    title: 'Сигнал датчика детонации',
    shortTitle: 'Детонация',
    cmd: '2340000D01',
    unit: 'В',
    decimals: 3
  }
]);

const VAZ_J72_EXTRA_FLAGS: readonly EcuFlagKey[] = Object.freeze([
  'o2Ready',
  'purgeActive',
  'baseAdapt'
]);

const VAZ_J5_EXTRA_FLAGS: readonly EcuFlagKey[] = Object.freeze([
  'ac',
  'o2Ready',
  'purgeActive',
  'baseAdapt'
]);

const VAZ_MP70_EXTRA_SENSORS: readonly string[] = Object.freeze([
  'o2Volt2',
  'knockVolt',
  'purgeRate',
  'multAdapt',
  'idleAdapt',
  'airTargetIdle',
  'altitudeFactor',
  'tempAtStart'
]);

const VAZ_MP70_EXTRA_FLAGS: readonly EcuFlagKey[] = Object.freeze(['ac', 'o2Ready']);

export function getLegacyVazExtraSensorIds(
  familyId: LegacyVazFamilyId,
  opts?: { variant?: LegacyVazVariant; supports2104?: boolean | null } | null
): readonly string[] {
  if (familyId === 'vaz_j72') {
    const ids: string[] = [];
    if (opts?.supports2104 !== false) {
      ids.push('misfires');
    }
    ids.push('targetLambda');
    return ids;
  }
  if (familyId === 'vaz_mp70') {
    return VAZ_MP70_EXTRA_SENSORS;
  }
  if (familyId === 'vaz_j5' || familyId === 'vaz_vs51' || familyId === 'vaz_m154') {
    return opts?.variant === 'r83' ? [] : ['targetLambda'];
  }
  return [];
}

export function getLegacyVazExtraFlagKeys(familyId: LegacyVazFamilyId): readonly EcuFlagKey[] {
  if (familyId === 'vaz_j72') return VAZ_J72_EXTRA_FLAGS;
  if (familyId === 'vaz_mp70') return VAZ_MP70_EXTRA_FLAGS;
  if (familyId === 'vaz_j5' || familyId === 'vaz_vs51' || familyId === 'vaz_m154') {
    return VAZ_J5_EXTRA_FLAGS;
  }
  return [];
}

export function getLegacyVazBuiltInCustomPids(
  familyId: LegacyVazFamilyId,
  opts?: {
    variant?: LegacyVazVariant;
    supports2104?: boolean | null;
    mp70UseReadMemoryAdc?: boolean;
    mp70UnsupportedRamCmds?: ReadonlySet<string> | null;
  } | null
): CustomPidDef[] {
  if (familyId === 'vaz_j72') {
    return opts?.supports2104 === false ? [] : [...VAZ_LEGACY_J72_2104_CUSTOM_PIDS];
  }
  if (familyId === 'vaz_j5' || familyId === 'vaz_vs51' || familyId === 'vaz_m154') {
    return opts?.variant === 'e2' ? [] : [...VAZ_LEGACY_R83_CUSTOM_PIDS];
  }
  if (familyId === 'vaz_mp70') {
    if (opts?.mp70UseReadMemoryAdc === false) return [];
    const unsupported = opts?.mp70UnsupportedRamCmds;
    return VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS.filter((p) => !p.cmd || !unsupported?.has(p.cmd));
  }
  return [];
}

export interface VazLegacyProtocolOptions {
  id?: string;
  name?: string;
  ecuFamily?: LegacyVazFamilyId;
  variant?: LegacyVazVariant;
  firmwareId?: string;
  hardwareId?: string;
  detectedMatch?: FirmwareIdentification | null;
  customPids?: CustomPidDef[];
  elmOptions?: Partial<ElmConnectionOptions> | null;
}
