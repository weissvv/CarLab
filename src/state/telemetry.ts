/**
 * Реактивный стор телеметрии и каналов АЦП CarLab (@preact/signals).
 * Обновляется батчами из цикла опроса: каждый сигнал-датчик уведомляет подписчиков
 * только при фактическом изменении значения, заменяя ручной DOM dirty-checking.
 */

import { batch, computed, signal } from '@preact/signals';
import type { AdcEvaluationResult } from '../core/adc-evaluator';
import { BaseProtocol } from '../core/protocols/base';
import type { AdcData, EcuFlags, FuelCalcMethod, MisfiresData, TelemetryData } from '../core/types';

function createInitialTelemetry(): TelemetryData {
  const empty = BaseProtocol.createEmptyData();
  empty.timestamp = 0;
  return empty;
}

function createInitialAdc(): AdcData {
  return {
    volt: 0,
    temp: 0,
    maf: 0,
    tps: 0,
    o2: 0,
    airTemp: null,
    o2_2: null,
    o2Resist1: null,
    roughRoad: null,
    roughRoadG: null,
    valvePurge: null,
    o2Resist2: null
  };
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function shallowEqualRecord<T extends object>(a: T, b: T): boolean {
  const keysA = Object.keys(a) as Array<keyof T>;
  const keysB = Object.keys(b) as Array<keyof T>;
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

const initialTelemetry = createInitialTelemetry();

// Снимок последнего кадра телеметрии и счётчик кадров
export const telemetryData = signal<TelemetryData>(initialTelemetry);
export const telemetryTimestamp = signal<number>(0);
export const telemetryFrameSeq = signal<number>(0);

// Гранулярные сигналы ключевых параметров телеметрии (автоматический dirty-checking)
export const rpm = signal<number>(0);
export const peakRpm = signal<number>(0);
export const speed = signal<number>(0);
export const throttle = signal<number>(0);
export const temp = signal<number>(0);
export const intakeTemp = signal<number>(0);
export const voltage = signal<number>(0);
export const maf = signal<number>(0);
export const cycleAir = signal<number>(0);
export const spark = signal<number>(0);
export const sparkRetard = signal<number>(0);
export const injTime = signal<number>(0);
export const dutyCycle = signal<number>(0);
export const fuelRate = signal<number>(0);
export const fuelCalcMethod = signal<FuelCalcMethod>('none');
export const fuelInst100 = signal<number>(0);
export const fuelAvg100 = signal<number>(0);
export const tripDistanceKm = signal<number>(0);
export const tripFuelLiters = signal<number>(0);
export const iacSteps = signal<number>(0);
export const multAdapt = signal<number>(1.0);
export const addAdapt = signal<number>(0);
export const lambdaCorr = signal<number>(1.0);
export const targetLambda = signal<number>(1.0);
export const purgeRate = signal<number>(0);
export const altitudeFactor = signal<number>(1.0);
export const frlLoad = signal<number>(0);
export const calcLoad = signal<number>(0);
export const o2Volt = signal<number>(0);
export const o2Volt2 = signal<number>(0);
export const roughRoad = signal<number>(0);
export const knockVolt = signal<number>(0);
export const mapKpa = signal<number>(0);
export const baroKpa = signal<number>(101.3);
export const boostKpa = signal<number>(0);
export const stft = signal<number>(0);
export const ltft = signal<number>(0);
export const oilTemp = signal<number>(0);
export const ambientTemp = signal<number>(0);
export const fuelLevel = signal<number>(0);
export const fuelPressureKpa = signal<number>(0);
export const enginePower = signal<number>(0);
export const engineTorque = signal<number>(0);
export const dtcCount = signal<number>(0);

export const ecuFlags = signal<EcuFlags>({ ...initialTelemetry.flags });
export const misfires = signal<MisfiresData>({ ...initialTelemetry.misfires });
export const customSensors = signal<Record<string, number>>({});

// Гранулярные сигналы каналов АЦП (Кадр 21 03) и оценки здоровья датчиков
export const adcData = signal<AdcData>(createInitialAdc());
export const adcVolt = signal<number | null>(null);
export const adcTemp = signal<number | null>(null);
export const adcMaf = signal<number | null>(null);
export const adcTps = signal<number | null>(null);
export const adcO2 = signal<number | null>(null);
export const adcAirTemp = signal<number | null>(null);
export const adcO2_2 = signal<number | null>(null);
export const adcO2Resist1 = signal<number | null>(null);
export const adcO2Resist2 = signal<number | null>(null);
export const adcRoughRoad = signal<number | null>(null);
export const adcRoughRoadG = signal<number | null>(null);
export const adcValvePurge = signal<number | null>(null);

export const adcHealth = signal<AdcEvaluationResult | null>(null);
export const hasAdcFrame = signal<boolean>(false);
export const isEuro2Mode = signal<boolean>(false);
export const adcFrameSeq = signal<number>(0);

export const hasTelemetryFrame = computed<boolean>(() => telemetryFrameSeq.value > 0);
export const isEngineRunning = computed<boolean>(() => rpm.value > 300);

export function updateTelemetry(data: Partial<TelemetryData> | null | undefined): void {
  if (!data) return;

  batch(() => {
    const prevSnapshot = telemetryData.value;
    const nextRpm = toFiniteNumber(data.rpm, rpm.value);

    rpm.value = nextRpm;
    if (nextRpm > peakRpm.value) {
      peakRpm.value = nextRpm;
    }

    if (data.speed !== undefined) speed.value = toFiniteNumber(data.speed, speed.value);
    if (data.throttle !== undefined) throttle.value = toFiniteNumber(data.throttle, throttle.value);
    if (data.temp !== undefined) temp.value = toFiniteNumber(data.temp, temp.value);
    if (data.intakeTemp !== undefined) {
      intakeTemp.value = toFiniteNumber(data.intakeTemp, intakeTemp.value);
    }
    if (data.voltage !== undefined) voltage.value = toFiniteNumber(data.voltage, voltage.value);
    if (data.maf !== undefined) maf.value = toFiniteNumber(data.maf, maf.value);
    if (data.cycleAir !== undefined) cycleAir.value = toFiniteNumber(data.cycleAir, cycleAir.value);
    if (data.spark !== undefined) spark.value = toFiniteNumber(data.spark, spark.value);
    if (data.sparkRetard !== undefined) {
      sparkRetard.value = toFiniteNumber(data.sparkRetard, sparkRetard.value);
    }
    if (data.injTime !== undefined) injTime.value = toFiniteNumber(data.injTime, injTime.value);
    if (data.dutyCycle !== undefined) {
      dutyCycle.value = toFiniteNumber(data.dutyCycle, dutyCycle.value);
    }
    if (data.fuelRate !== undefined) fuelRate.value = toFiniteNumber(data.fuelRate, fuelRate.value);
    if (data.fuelCalcMethod !== undefined) fuelCalcMethod.value = data.fuelCalcMethod;
    if (data.fuelInst100 !== undefined) {
      fuelInst100.value = toFiniteNumber(data.fuelInst100, fuelInst100.value);
    }
    if (data.fuelAvg100 !== undefined) {
      fuelAvg100.value = toFiniteNumber(data.fuelAvg100, fuelAvg100.value);
    }
    if (data.tripDistanceKm !== undefined) {
      tripDistanceKm.value = toFiniteNumber(data.tripDistanceKm, tripDistanceKm.value);
    }
    if (data.tripFuelLiters !== undefined) {
      tripFuelLiters.value = toFiniteNumber(data.tripFuelLiters, tripFuelLiters.value);
    }
    if (data.iacSteps !== undefined) iacSteps.value = toFiniteNumber(data.iacSteps, iacSteps.value);
    if (data.multAdapt !== undefined) {
      multAdapt.value = toFiniteNumber(data.multAdapt, multAdapt.value);
    }
    if (data.addAdapt !== undefined) addAdapt.value = toFiniteNumber(data.addAdapt, addAdapt.value);
    if (data.lambdaCorr !== undefined) {
      lambdaCorr.value = toFiniteNumber(data.lambdaCorr, lambdaCorr.value);
    }
    if (data.targetLambda !== undefined) {
      targetLambda.value = toFiniteNumber(data.targetLambda, targetLambda.value);
    }
    if (data.purgeRate !== undefined) {
      purgeRate.value = toFiniteNumber(data.purgeRate, purgeRate.value);
    }
    if (data.altitudeFactor !== undefined) {
      altitudeFactor.value = toFiniteNumber(data.altitudeFactor, altitudeFactor.value);
    }
    if (data.frlLoad !== undefined) frlLoad.value = toFiniteNumber(data.frlLoad, frlLoad.value);
    if (data.calcLoad !== undefined) calcLoad.value = toFiniteNumber(data.calcLoad, calcLoad.value);
    if (data.o2Volt !== undefined) o2Volt.value = toFiniteNumber(data.o2Volt, o2Volt.value);
    if (data.o2Volt2 !== undefined) o2Volt2.value = toFiniteNumber(data.o2Volt2, o2Volt2.value);
    if (data.roughRoad !== undefined) {
      roughRoad.value = toFiniteNumber(data.roughRoad, roughRoad.value);
    }
    if (data.knockVolt !== undefined) {
      knockVolt.value = toFiniteNumber(data.knockVolt, knockVolt.value);
    }
    if (data.mapKpa !== undefined) mapKpa.value = toFiniteNumber(data.mapKpa, mapKpa.value);
    if (data.baroKpa !== undefined) baroKpa.value = toFiniteNumber(data.baroKpa, baroKpa.value);
    if (data.boostKpa !== undefined) boostKpa.value = toFiniteNumber(data.boostKpa, boostKpa.value);
    if (data.stft !== undefined) stft.value = toFiniteNumber(data.stft, stft.value);
    if (data.ltft !== undefined) ltft.value = toFiniteNumber(data.ltft, ltft.value);
    if (data.oilTemp !== undefined) oilTemp.value = toFiniteNumber(data.oilTemp, oilTemp.value);
    if (data.ambientTemp !== undefined) {
      ambientTemp.value = toFiniteNumber(data.ambientTemp, ambientTemp.value);
    }
    if (data.fuelLevel !== undefined) {
      fuelLevel.value = toFiniteNumber(data.fuelLevel, fuelLevel.value);
    }
    if (data.fuelPressureKpa !== undefined) {
      fuelPressureKpa.value = toFiniteNumber(data.fuelPressureKpa, fuelPressureKpa.value);
    }
    if (data.enginePower !== undefined) {
      enginePower.value = toFiniteNumber(data.enginePower, enginePower.value);
    }
    if (data.engineTorque !== undefined) {
      engineTorque.value = toFiniteNumber(data.engineTorque, engineTorque.value);
    }
    if (data.dtcCount !== undefined) dtcCount.value = toFiniteNumber(data.dtcCount, dtcCount.value);

    if (data.flags) {
      const nextFlags: EcuFlags = { ...ecuFlags.value, ...data.flags };
      if (!shallowEqualRecord(ecuFlags.value, nextFlags)) {
        ecuFlags.value = nextFlags;
      }
    }

    if (data.misfires) {
      const nextMisfires: MisfiresData = { ...misfires.value, ...data.misfires };
      if (!shallowEqualRecord(misfires.value, nextMisfires)) {
        misfires.value = nextMisfires;
      }
    }

    if (data.customSensors) {
      const nextCustom: Record<string, number> = { ...data.customSensors };
      if (!shallowEqualRecord(customSensors.value, nextCustom)) {
        customSensors.value = nextCustom;
      }
    }

    const nextTs =
      typeof data.timestamp === 'number' && data.timestamp > 0 ? data.timestamp : Date.now();
    telemetryTimestamp.value = nextTs;

    telemetryData.value = {
      ...prevSnapshot,
      ...data,
      timestamp: nextTs,
      flags: ecuFlags.value,
      misfires: misfires.value,
      customSensors: customSensors.value,
      adc: adcData.value
    };
    telemetryFrameSeq.value = telemetryFrameSeq.value + 1;
  });
}

export function updateAdc(
  input: Partial<TelemetryData> | Partial<AdcData> | null | undefined,
  health?: AdcEvaluationResult | null
): void {
  if (!input) return;
  const rawAdc: Partial<AdcData> | undefined =
    'adc' in input && input.adc ? input.adc : (input as Partial<AdcData>);
  if (!rawAdc) return;

  batch(() => {
    const nextVolt = toNullableNumber(rawAdc.volt);
    const nextTemp = toNullableNumber(rawAdc.temp);
    const nextMaf = toNullableNumber(rawAdc.maf);
    const nextTps = toNullableNumber(rawAdc.tps);
    const nextO2 = toNullableNumber(rawAdc.o2);
    const nextAirTemp = toNullableNumber(rawAdc.airTemp);
    const nextO2_2 = toNullableNumber(rawAdc.o2_2);
    const nextO2Resist1 = toNullableNumber(rawAdc.o2Resist1);
    const nextO2Resist2 = toNullableNumber(rawAdc.o2Resist2);
    const nextRoughRoad = toNullableNumber(rawAdc.roughRoad);
    const nextRoughRoadG = toNullableNumber(rawAdc.roughRoadG);
    const nextValvePurge = toNullableNumber(rawAdc.valvePurge);

    adcVolt.value = nextVolt;
    adcTemp.value = nextTemp;
    adcMaf.value = nextMaf;
    adcTps.value = nextTps;
    adcO2.value = nextO2;
    adcAirTemp.value = nextAirTemp;
    adcO2_2.value = nextO2_2;
    adcO2Resist1.value = nextO2Resist1;
    adcO2Resist2.value = nextO2Resist2;
    adcRoughRoad.value = nextRoughRoad;
    adcRoughRoadG.value = nextRoughRoadG;
    adcValvePurge.value = nextValvePurge;

    const nextAdcSnapshot: AdcData = {
      volt: nextVolt ?? 0,
      temp: nextTemp ?? 0,
      maf: nextMaf ?? 0,
      tps: nextTps ?? 0,
      o2: nextO2 ?? 0,
      airTemp: nextAirTemp,
      o2_2: nextO2_2,
      o2Resist1: nextO2Resist1,
      roughRoad: nextRoughRoad,
      roughRoadG: nextRoughRoadG,
      valvePurge: nextValvePurge,
      o2Resist2: nextO2Resist2
    };
    if (!shallowEqualRecord(adcData.value, nextAdcSnapshot)) {
      adcData.value = nextAdcSnapshot;
    }

    if ('customSensors' in input && input.customSensors) {
      const nextCustom: Record<string, number> = {
        ...customSensors.value,
        ...input.customSensors
      };
      if (!shallowEqualRecord(customSensors.value, nextCustom)) {
        customSensors.value = nextCustom;
      }
    }

    if (health !== undefined) {
      adcHealth.value = health;
    }
    hasAdcFrame.value = true;
    adcFrameSeq.value = adcFrameSeq.value + 1;
  });
}

export function setAdcHealth(health: AdcEvaluationResult | null): void {
  adcHealth.value = health;
}

export function resetAdcFrame(): void {
  batch(() => {
    hasAdcFrame.value = false;
    adcHealth.value = null;
  });
}

export function setEuro2Mode(enabled: boolean): void {
  isEuro2Mode.value = Boolean(enabled);
}

export function setPeakRpm(value: number): void {
  const safe = toFiniteNumber(value, 0);
  peakRpm.value = Math.max(safe, 0);
}

export function resetTelemetryState(): void {
  const fresh = createInitialTelemetry();
  const freshAdc = createInitialAdc();
  batch(() => {
    telemetryData.value = fresh;
    telemetryTimestamp.value = 0;
    telemetryFrameSeq.value = 0;
    rpm.value = 0;
    peakRpm.value = 0;
    speed.value = 0;
    throttle.value = 0;
    temp.value = 0;
    intakeTemp.value = 0;
    voltage.value = 0;
    maf.value = 0;
    cycleAir.value = 0;
    spark.value = 0;
    sparkRetard.value = 0;
    injTime.value = 0;
    dutyCycle.value = 0;
    fuelRate.value = 0;
    fuelCalcMethod.value = 'none';
    fuelInst100.value = 0;
    fuelAvg100.value = 0;
    tripDistanceKm.value = 0;
    tripFuelLiters.value = 0;
    iacSteps.value = 0;
    multAdapt.value = 1.0;
    addAdapt.value = 0;
    lambdaCorr.value = 1.0;
    targetLambda.value = 1.0;
    purgeRate.value = 0;
    altitudeFactor.value = 1.0;
    frlLoad.value = 0;
    calcLoad.value = 0;
    o2Volt.value = 0;
    o2Volt2.value = 0;
    roughRoad.value = 0;
    knockVolt.value = 0;
    mapKpa.value = 0;
    baroKpa.value = 101.3;
    boostKpa.value = 0;
    stft.value = 0;
    ltft.value = 0;
    oilTemp.value = 0;
    ambientTemp.value = 0;
    fuelLevel.value = 0;
    fuelPressureKpa.value = 0;
    enginePower.value = 0;
    engineTorque.value = 0;
    dtcCount.value = 0;
    ecuFlags.value = { ...fresh.flags };
    misfires.value = { ...fresh.misfires };
    customSensors.value = {};
    adcData.value = freshAdc;
    adcVolt.value = null;
    adcTemp.value = null;
    adcMaf.value = null;
    adcTps.value = null;
    adcO2.value = null;
    adcAirTemp.value = null;
    adcO2_2.value = null;
    adcO2Resist1.value = null;
    adcO2Resist2.value = null;
    adcRoughRoad.value = null;
    adcRoughRoadG.value = null;
    adcValvePurge.value = null;
    adcHealth.value = null;
    hasAdcFrame.value = false;
    isEuro2Mode.value = false;
    adcFrameSeq.value = 0;
  });
}

export const telemetryStore = {
  telemetryData,
  telemetryTimestamp,
  telemetryFrameSeq,
  rpm,
  peakRpm,
  speed,
  throttle,
  temp,
  intakeTemp,
  voltage,
  maf,
  cycleAir,
  spark,
  sparkRetard,
  injTime,
  dutyCycle,
  fuelRate,
  fuelCalcMethod,
  fuelInst100,
  fuelAvg100,
  tripDistanceKm,
  tripFuelLiters,
  iacSteps,
  multAdapt,
  addAdapt,
  lambdaCorr,
  targetLambda,
  purgeRate,
  altitudeFactor,
  frlLoad,
  calcLoad,
  o2Volt,
  o2Volt2,
  roughRoad,
  knockVolt,
  mapKpa,
  baroKpa,
  boostKpa,
  stft,
  ltft,
  oilTemp,
  ambientTemp,
  fuelLevel,
  fuelPressureKpa,
  enginePower,
  engineTorque,
  dtcCount,
  ecuFlags,
  misfires,
  customSensors,
  adcData,
  adcVolt,
  adcTemp,
  adcMaf,
  adcTps,
  adcO2,
  adcAirTemp,
  adcO2_2,
  adcO2Resist1,
  adcO2Resist2,
  adcRoughRoad,
  adcRoughRoadG,
  adcValvePurge,
  adcHealth,
  hasAdcFrame,
  isEuro2Mode,
  adcFrameSeq,
  hasTelemetryFrame,
  isEngineRunning,
  updateTelemetry,
  updateAdc,
  setAdcHealth,
  resetAdcFrame,
  setEuro2Mode,
  setPeakRpm,
  resetTelemetryState
};
