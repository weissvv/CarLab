/**
 * Типы, реестр семейств ЭБУ Микас (`MIKAS_FAMILIES`), битопливные PID и классификатор прошивок.
 */

import type { DtcBrand } from '../../dtc-catalog';
import type { CustomPidDef, TelemetryData } from '../../types';
import type { FirmwareIdentification } from '../vaz-firmware-registry';

export type MikasFamilyId =
  | 'auto'
  | 'zaz_mikas76'
  | 'mikas_10_3'
  | 'mikas_11_e2'
  | 'mikas_11_cr'
  | 'mikas_11_mt'
  | 'mikas_11_et'
  | 'mikas_12'
  | 'mikas_12_cng'
  | 'mikas_12_3'
  | 'mikas_12_3_v8'
  | 'mikas_12_48';

export type Mikas103Variant = 'mikas76' | 'mikas103';
export type Mikas12Variant = 'mikas12' | 'mikas12_48';
export type Mikas12GasFuelScale = 'cng' | 'lpg';
export type Mikas12FuelMode = 'petrol' | 'gas' | 'mixed';

export interface Mikas12GasTelemetry {
  adcGasTempV: number;
  adcGasLowPressureV: number;
  adcFuelSwitchRequestV: number;
  adcGasLevelLpgV: number;
  adcGasHighPressureCngV: number;
  adcPetrolLevelV: number;
  adcRefuelSwitchV: number;
  gasTempC: number;
  gasLowPressureKpa: number;
  gasLowPressureMbar: number;
  gasHighPressureBar: number | null;
  gasHighPressureMpa: number | null;
  fuelModeCode: 0 | 1 | 2;
  fuelMode: Mikas12FuelMode;
  fuelRequestGas: boolean;
  gasLevelPct: number | null;
  petrolLevelPct: number | null;
  gasInjTimeUs: number | null;
  gasInjTimeMs: number | null;
  gasCycleFeedMg: number | null;
  valve1: boolean | null;
  valve2: boolean | null;
  valve3: boolean | null;
  reducerValvePct: number | null;
  gasMixRatioPct: number | null;
  refuelSwitch: boolean | null;
  gasAddAdapt: number | null;
  gasImbalanceCyl1: number | null;
  gasImbalanceCyl2: number | null;
  gasImbalanceCyl3: number | null;
  gasImbalanceCyl4: number | null;
}

export interface MikasParseOptions {
  variant?: Mikas103Variant;
  m12Variant?: Mikas12Variant;
  gasFuelScale?: Mikas12GasFuelScale;
  target?: TelemetryData | null;
  requireHeadered?: boolean;
}

export interface KwpSecurityAccessCheck {
  denied: boolean;
  serviceHex: string;
  nrcHex: string;
  message: string;
}

export class MikasSecurityAccessError extends Error {
  readonly isSecurityAccessDenied = true;
  readonly serviceHex: string;
  readonly nrcHex: string;

  constructor(serviceHex: string, message?: string) {
    const sid = serviceHex.toUpperCase();
    super(
      message ||
        `ЭБУ Микас отклонил запрос (7F ${sid} 33 — SecurityAccessDenied): данная прошивка требует закрытый ключ доступа безопасности, диагностика защищённого сервиса недоступна.`
    );
    this.name = 'MikasSecurityAccessError';
    this.serviceHex = sid;
    this.nrcHex = '33';
  }
}

export interface MikasActuatorDef {
  id: string;
  name: string;
  durationMs: number;
  startCmd: string;
  stopCmd: string;
  releaseCmd: string;
}

export interface MikasFamilyDescriptor {
  id: Exclude<MikasFamilyId, 'auto'>;
  name: string;
  brand: DtcBrand;
  arch: 'mikas103' | 'mikas11' | 'mikas12' | 'mikas12_3';
  m103Variant?: Mikas103Variant;
  m12Variant?: Mikas12Variant;
  primaryPollCmd: '2101' | '2107' | '21E1';
  adcCmd: '21E2' | '2103' | '21F0';
  isElectronicThrottle?: boolean;
  supportsRecorder2105?: boolean;
  isBifuel?: boolean;
  cylinderCount?: 4 | 8;
}

export const MIKAS_FAMILIES: Readonly<
  Record<Exclude<MikasFamilyId, 'auto'>, MikasFamilyDescriptor>
> = Object.freeze({
  zaz_mikas76: {
    id: 'zaz_mikas76',
    name: 'Микас 7.6 (ЗАЗ)',
    brand: 'zaz',
    arch: 'mikas103',
    m103Variant: 'mikas76',
    primaryPollCmd: '2101',
    adcCmd: '21E2'
  },
  mikas_10_3: {
    id: 'mikas_10_3',
    name: 'Микас 10.3 / 11.3 / 11.4+',
    brand: 'gaz',
    arch: 'mikas103',
    m103Variant: 'mikas103',
    primaryPollCmd: '2101',
    adcCmd: '21E2'
  },
  mikas_11_e2: {
    id: 'mikas_11_e2',
    name: 'Микас 11 / VS8 (Евро-2)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2101',
    adcCmd: '2103'
  },
  mikas_11_cr: {
    id: 'mikas_11_cr',
    name: 'Микас 11CR (Евро-3)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2107',
    adcCmd: '2103'
  },
  mikas_11_mt: {
    id: 'mikas_11_mt',
    name: 'Микас 11MT (Евро-3)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2107',
    adcCmd: '2103'
  },
  mikas_11_et: {
    id: 'mikas_11_et',
    name: 'Микас 11ET (Евро-3, е-газ)',
    brand: 'gaz',
    arch: 'mikas11',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true
  },
  mikas_12: {
    id: 'mikas_12',
    name: 'Микас 12 (ГАЗ)',
    brand: 'gaz',
    arch: 'mikas12',
    m12Variant: 'mikas12',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true,
    supportsRecorder2105: true
  },
  mikas_12_cng: {
    id: 'mikas_12_cng',
    name: 'Микас 12 CNG / LPG (ГАЗ, битопливо)',
    brand: 'gaz',
    arch: 'mikas12',
    m12Variant: 'mikas12',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true,
    supportsRecorder2105: true,
    isBifuel: true
  },
  mikas_12_3: {
    id: 'mikas_12_3',
    name: 'Микас 12.3 (ГАЗ)',
    brand: 'gaz',
    arch: 'mikas12_3',
    primaryPollCmd: '21E1',
    adcCmd: '21F0',
    isElectronicThrottle: true
  },
  mikas_12_3_v8: {
    id: 'mikas_12_3_v8',
    name: 'Микас 12.3 V8 (ГАЗ / ПАЗ, 8 цил.)',
    brand: 'gaz',
    arch: 'mikas12_3',
    primaryPollCmd: '21E1',
    adcCmd: '21F0',
    isElectronicThrottle: true,
    cylinderCount: 8
  },
  mikas_12_48: {
    id: 'mikas_12_48',
    name: 'Микас 12.48 (ГАЗ)',
    brand: 'gaz',
    arch: 'mikas12',
    m12Variant: 'mikas12_48',
    primaryPollCmd: '2107',
    adcCmd: '2103',
    isElectronicThrottle: true,
    supportsRecorder2105: true
  }
});

/** Безопасные ИМ на заведённом двигателе (строго при скорости 0 км/ч) */
export const ALLOWED_ON_RUNNING_MIKAS_ACTUATORS: ReadonlySet<string> = new Set([
  'fan1_on',
  'fan2_on',
  'mil_test'
]);

const MIKAS12_FUEL_MODE_VALUE_MAP = Object.freeze({
  '0': 'Бензин',
  '1': 'Газ',
  '2': 'Смесь'
});

const MIKAS12_FUEL_REQUEST_VALUE_MAP = Object.freeze({
  '0': 'Бензин',
  '1': 'Газ'
});

const MIKAS12_VALVE_STATE_VALUE_MAP = Object.freeze({
  '0': 'Закр.',
  '1': 'Откр.'
});

const MIKAS12_REFUEL_SWITCH_VALUE_MAP = Object.freeze({
  '0': 'Выкл',
  '1': 'Вкл'
});

/** Декларативный каталог битопливных параметров ГБО Микас 12 / 12.48 (кадр `21 09` -> `61 09`). */
export const MIKAS12_BIFUEL_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'mikas12_fuel_mode',
    title: 'Режим топлива (ГБО)',
    shortTitle: 'Режим ГБО',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_FUEL_MODE_VALUE_MAP
  },
  {
    id: 'mikas12_fuel_request',
    title: 'Запрос топлива (ГБО)',
    shortTitle: 'Запр. топл.',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_FUEL_REQUEST_VALUE_MAP
  },
  {
    id: 'mikas12_gas_temp',
    title: 'Температура газа (ГБО)',
    shortTitle: 'Т газа ГБО',
    cmd: '2109',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'mikas12_gas_low_pressure_kpa',
    title: 'Давление газа в рампе (ГБО)',
    shortTitle: 'Рампа ГБО',
    cmd: '2109',
    unit: 'кПа',
    decimals: 1
  },
  {
    id: 'mikas12_gas_high_pressure_bar',
    title: 'Давление газа в баллоне (ГБО)',
    shortTitle: 'Баллон ГБО',
    cmd: '2109',
    unit: 'бар',
    decimals: 2
  },
  {
    id: 'mikas12_gas_level',
    title: 'Уровень газа (ГБО)',
    shortTitle: 'Уров. газа',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_petrol_level',
    title: 'Уровень бензина (ГБО)',
    shortTitle: 'Уров. бенз.',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_gas_inj_time_ms',
    title: 'Время газового впрыска (ГБО)',
    shortTitle: 'Впрыск ГБО',
    cmd: '2109',
    unit: 'мс',
    decimals: 3
  },
  {
    id: 'mikas12_gas_cycle_feed_mg',
    title: 'Цикловая подача газа (ГБО)',
    shortTitle: 'Подача ГБО',
    cmd: '2109',
    unit: 'мг/такт',
    decimals: 2
  },
  {
    id: 'mikas12_gas_valve_1',
    title: 'Клапан газа 1 (ГБО)',
    shortTitle: 'Клапан 1',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'mikas12_gas_valve_2',
    title: 'Клапан газа 2 (ГБО)',
    shortTitle: 'Клапан 2',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'mikas12_gas_valve_3',
    title: 'Клапан газа 3 (ГБО)',
    shortTitle: 'Клапан 3',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'mikas12_gas_reducer_valve_pct',
    title: 'Клапан редуктора (ГБО)',
    shortTitle: 'Кл. редукт.',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_gas_mix_ratio_pct',
    title: 'Доля газа в смеси (ГБО)',
    shortTitle: 'Доля газа',
    cmd: '2109',
    unit: '%',
    decimals: 1
  },
  {
    id: 'mikas12_gas_refuel_switch',
    title: 'Концевик заправки (ГБО)',
    shortTitle: 'Заправка ГБО',
    cmd: '2109',
    unit: '',
    decimals: 0,
    valueMap: MIKAS12_REFUEL_SWITCH_VALUE_MAP
  },
  {
    id: 'mikas12_gas_add_adapt',
    title: 'Аддитивная коррекция газа (ГБО)',
    shortTitle: 'Адд. ГБО',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl1',
    title: 'Дисбаланс газа Ц1 (ГБО)',
    shortTitle: 'Дисб. ГБО 1',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl2',
    title: 'Дисбаланс газа Ц2 (ГБО)',
    shortTitle: 'Дисб. ГБО 2',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl3',
    title: 'Дисбаланс газа Ц3 (ГБО)',
    shortTitle: 'Дисб. ГБО 3',
    cmd: '2109',
    unit: '',
    decimals: 3
  },
  {
    id: 'mikas12_gas_imbalance_cyl4',
    title: 'Дисбаланс газа Ц4 (ГБО)',
    shortTitle: 'Дисб. ГБО 4',
    cmd: '2109',
    unit: '',
    decimals: 3
  }
]);

/** Динамический список АЦП Микас 12.3 (KWP 2C F0 80 -> 21 F0, первые 7 каналов из открытой спецификации) */
export const MIKAS123_DYNAMIC_ADC_DEFINE_CMD =
  '2CF08001010702010102020101120201010C02010104020101090201010A02';

export function _resolveMikasFamilyFromMatch(
  match: FirmwareIdentification | null,
  firmware: string,
  hardware = ''
): Exclude<MikasFamilyId, 'auto'> | null {
  const combined = `${firmware} ${hardware}`.toUpperCase();
  if (/M12(?:\.48|448)|MIKAS\s*12\.48|9865\.3763/i.test(combined)) return 'mikas_12_48';
  if (/42164[.-]3763|\bM124\d{2,}|MIKAS\s*12\.3/i.test(combined)) return 'mikas_12_3';
  if (
    /\bUE(?:09|10|20|21|22|23|42)\d*_\d+|98(?:15|66|67|93)\.3763|\bM125|MIKAS\s*12(?:\.5)?\b/i.test(
      combined
    )
  ) {
    if (/\b(?:CNG|LPG)\b|ГБО/i.test(combined)) return 'mikas_12_cng';
    return 'mikas_12';
  }
  if (/0799_|M11ET|371\.3763|905\.3761/i.test(combined)) return 'mikas_11_et';
  if (/0800_|M11CR|581\.3763/i.test(combined)) return 'mikas_11_cr';
  if (/M11MT|0798_|825\.3763|220695-3763011/i.test(combined)) return 'mikas_11_mt';
  if (match?.familyId === 'mikas_12') {
    if (/12\.48/i.test(match.name)) return 'mikas_12_48';
    if (/12\.3/i.test(match.name)) return 'mikas_12_3';
    return 'mikas_12';
  }
  if (match?.familyId === 'zaz_mikas76') return 'zaz_mikas76';
  if (match?.familyId === 'mikas_10_3') return 'mikas_10_3';
  if (match?.familyId === 'mikas_11') {
    if (match.throttleType === 'electronic') return 'mikas_11_et';
    if (/CR/i.test(match.name)) return 'mikas_11_cr';
    if (match.euroClass === 'E3') return 'mikas_11_mt';
    return 'mikas_11_e2';
  }
  return null;
}
