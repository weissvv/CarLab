/**
 * Общие типы, константы CAN-адресации и карты зависимостей стека OBD-II / UDS.
 */

import type { FuelCalcSchemeSetting, FuelType } from '../../fuel-calculator';
import type { Mode06SensorMeta, ObdbBitFormat, PidValueMap, UdsEcuTarget } from '../../types';
import type { StandardMode01PidDef } from '../obd2-pid-catalog';

export interface NormalizedCustomPid {
  id: string;
  title: string;
  shortTitle: string;
  cmd: string;
  header: string;
  rxFilter: string;
  formula: string | null;
  fmt: ObdbBitFormat | null;
  unit: string;
  decimals: number;
  priority: number;
  skipCyclesTarget: number;
  targetField: string | null;
  responsePrefix: string | null;
  valueMap: PidValueMap | null;
  mode06: Mode06SensorMeta | null;
  dependencies: string[];
  isVirtual: boolean;
  maxAgeMs: number | null;
  supported: boolean;
}

export interface ObdPollRequest {
  isStandardMode01: boolean;
  pidHex: string | null;
  cmd: string;
  header: string;
  rxFilter: string;
  priority?: number;
  skipCyclesTarget?: number;
  def?: StandardMode01PidDef;
  customPid?: NormalizedCustomPid;
}

export interface ObdPollBatch {
  isMulti: boolean;
  multiKind?: 'mode01' | 'mode22';
  header: string | null;
  rxFilter: string | null;
  cmd: string;
  items: ObdPollRequest[];
}

export interface EngineParamsInput {
  displacementL?: number;
  volumetricEfficiency?: number;
  veMap?: number[];
  fuelType?: FuelType;
  fuelCalcScheme?: FuelCalcSchemeSetting;
  cylinders?: number;
  injectorFlowCcMin?: number;
  correctionFactor?: number;
  detectFuelCut?: boolean;
}

export const DERIVED_SENSOR_DEPENDENCIES: Record<string, string[]> = {
  boostKpa: ['mapKpa', 'baroKpa'],
  cycleAir: ['rpm', 'maf', 'mapKpa', 'intakeTemp'],
  enginePower: ['rpm', 'maf', 'mapKpa', 'intakeTemp'],
  engineTorque: ['rpm', 'maf', 'mapKpa', 'intakeTemp'],
  fuelRate: ['fuelRate', 'maf', 'mapKpa', 'intakeTemp', 'rpm'],
  fuelInst100: ['speed', 'fuelRate', 'maf', 'mapKpa', 'intakeTemp', 'rpm'],
  fuelAvg100: ['speed', 'fuelRate', 'maf', 'mapKpa', 'intakeTemp', 'rpm'],
  lambdaCorr: ['stft'],
  addAdapt: ['stft'],
  multAdapt: ['ltft'],
  tps: ['throttle'],
  volt: ['voltage'],
  duty: ['rpm', 'maf']
};

// Таблица масштабирования UASID (SAE J1979 Mode 06 Table B.1)

export const STANDARD_CAN11_ECUS: UdsEcuTarget[] = [
  { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM / PCM)' },
  { tx: '7E1', rx: '7E9', name: 'Трансмиссия (TCM / АКПП)' },
  { tx: '7E2', rx: '7EA', name: 'Гибрид / Вспомогательный силовой блок' },
  { tx: '7E3', rx: '7EB', name: 'Доп. модуль силовой установки #3' },
  { tx: '7E4', rx: '7EC', name: 'Батарея / HV BMS (EV / Hybrid)' },
  { tx: '7E5', rx: '7ED', name: 'Доп. модуль #5' },
  { tx: '7E6', rx: '7EE', name: 'Доп. модуль #6' },
  { tx: '7E7', rx: '7EF', name: 'Доп. модуль #7' }
];

export const READ_ONLY_DIAG_SIDS: ReadonlySet<string> = new Set([
  '01',
  '02',
  '05',
  '06',
  '09',
  '1A',
  '21',
  '22',
  '23'
]);
