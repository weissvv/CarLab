/**
 * 6-уровневый каскадный расчёт мгновенного расхода топлива (л/ч) и Speed-Density MAF
 * по физическим моделям ДВС и открытому стандарту SAE J1979.
 *
 * Приоритеты каскада (в режиме `auto`):
 *  1. `fuel_rate_5e` — прямой расход от ЭБУ (PID 01 5E, л/ч или PID 01 9D, г/с)
 *  2. `cycle_fuel`   — цикловая подача топлива (PID 01 A2, мг/такт + RPM + цилиндры)
 *  3. `maf_lambda`   — аппаратный ДМРВ (PID 01 10 / 01 66) + лямбда (ШДК / PID 44 / стехиометрия)
 *  4. `map_sd`       — MAP Speed-Density с 8-точечной картой VE (1000..8000 об/мин) + IAT + BARO
 *  5. `load_abs`     — абсолютная нагрузка ДВС (PID 01 43) + плотность воздуха (BARO + T_amb)
 *  6. `injector`     — длительность впрыска (мс) + статическая производительность форсунки + отсечка ПХХ
 */

export type FuelType = 'gasoline' | 'diesel' | 'lpg' | 'cng' | 'e85' | 'auto';

export type FuelCalcMethod =
  'fuel_rate_5e' | 'cycle_fuel' | 'maf_lambda' | 'map_sd' | 'load_abs' | 'injector' | 'none';

export type FuelCalcSchemeSetting = 'auto' | Exclude<FuelCalcMethod, 'none'>;

export interface FuelProperties {
  stoichAfr: number;
  densityKgL: number;
  isDiesel: boolean;
  rateUnit: 'л/ч' | 'м³/ч';
  consumptionUnit: 'л/100 км' | 'м³/100 км';
}

export interface FuelCalcConfig {
  displacementL: number;
  volumetricEfficiency: number;
  /** 8-точечная карта объёмного КПД (%) на узлах 1000..8000 об/мин. */
  veMap?: readonly number[];
  fuelType: FuelType;
  scheme: FuelCalcSchemeSetting;
  cylinders: number;
  injectorFlowCcMin: number;
  correctionFactor: number;
  detectFuelCut: boolean;
}

export interface FuelCalcAvailability {
  hasFuelRate5E: boolean;
  hasFuelRate9D?: boolean;
  hasCycleFuel: boolean;
  hasHardwareMaf: boolean;
  hasMap: boolean;
  hasRpm: boolean;
  hasLoadAbs: boolean;
  hasInjector: boolean;
}

export interface FuelCalcInput {
  rpm: number;
  speed?: number;
  throttle?: number;
  calcLoad?: number;
  /** Прямой расход из PID 5E (л/ч). */
  directFuelRateLph?: number | null;
  /** Расширенный расход из PID 9D (г/с). */
  directFuelRateGs?: number | null;
  /** Цикловая подача топлива (мг/такт, PID A2 или профильный). */
  cycleFuelMg?: number | null;
  /** Аппаратный расход воздуха MAF (кг/ч). */
  hardwareMafKgh?: number | null;
  /** Давление во впуске MAP (кПа). */
  mapKpa?: number | null;
  /** Температура воздуха на впуске IAT (°C). */
  intakeTempC?: number | null;
  /** Барометрическое давление BARO (кПа). */
  baroKpa?: number | null;
  /** Температура наружного воздуха (°C). */
  ambientTempC?: number | null;
  /** Абсолютная нагрузка LOAD_ABS (%, PID 43). */
  loadAbsPct?: number | null;
  /** Длительность впрыска (мс). */
  injTimeMs?: number | null;
  /** Коэффициент избытка воздуха λ (ШДК 24..2B / 34..3B / 8C или заданная 44). */
  lambda?: number | null;
  /** Статус топливной системы SAE J1979 PID 03 (байт A). */
  fuelSystemStatus?: number | null;
  /** Код типа топлива SAE J1979 PID 51. */
  obdFuelTypeCode?: number | null;
  /** Флаг отсечки топлива ПХХ от протокола/ЭБУ. */
  fuelCutFlag?: boolean;
  availability: FuelCalcAvailability;
}

export interface FuelCalcResult {
  fuelRateLph: number;
  method: FuelCalcMethod;
  methodLabel: string;
  fuelCutActive: boolean;
  estimatedMafKgh: number | null;
  effectiveAfr: number;
  effectiveVePct: number;
  rateUnit: 'л/ч' | 'м³/ч';
  consumptionUnit: 'л/100 км' | 'м³/100 км';
}

export const VE_RPM_NODES: readonly number[] = Object.freeze([
  1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000
]);

export const DEFAULT_VE_MAP: readonly number[] = Object.freeze([85, 85, 85, 85, 85, 85, 85, 85]);

export const FUEL_TYPE_LABELS: Readonly<Record<FuelType, string>> = Object.freeze({
  gasoline: 'Бензин (АИ-92/95/98)',
  diesel: 'Дизель',
  lpg: 'Газ (пропан-бутан)',
  cng: 'Газ (метан, м³/ч)',
  e85: 'Этанол (E85)',
  auto: 'Авто (по данным авто)'
});

export const FUEL_METHOD_LABELS: Readonly<Record<FuelCalcMethod, string>> = Object.freeze({
  fuel_rate_5e: '1. Прямой расход от блока двигателя',
  cycle_fuel: '2. По подаче топлива за такт',
  maf_lambda: '3. По датчику расхода воздуха',
  map_sd: '4. По давлению во впуске',
  load_abs: '5. По нагрузке двигателя',
  injector: '6. По времени открытия форсунок',
  none: 'Не определён (нет данных)'
});

export const DEFAULT_FUEL_CALC_CONFIG: Readonly<FuelCalcConfig> = Object.freeze({
  displacementL: 1.6,
  volumetricEfficiency: 0.85,
  veMap: DEFAULT_VE_MAP,
  fuelType: 'gasoline',
  scheme: 'auto',
  cylinders: 4,
  injectorFlowCcMin: 150,
  correctionFactor: 1.0,
  detectFuelCut: true
});

const VALID_FUEL_TYPES = new Set<string>(['gasoline', 'diesel', 'lpg', 'cng', 'e85', 'auto']);
const VALID_SCHEMES = new Set<string>([
  'auto',
  'fuel_rate_5e',
  'cycle_fuel',
  'maf_lambda',
  'map_sd',
  'load_abs',
  'injector'
]);

const AIR_MOLAR_MASS = 28.97;
const IDEAL_GAS_R = 8.31446;
const STANDARD_BARO_KPA = 101.325;
const STANDARD_AIR_DENSITY_GL = 1.184;

function round1(v: number): number {
  return (v < 0 ? -Math.round(-v * 10) : Math.round(v * 10)) / 10;
}

function round2(v: number): number {
  return (v < 0 ? -Math.round(-v * 100) : Math.round(v * 100)) / 100;
}

export function buildUniformVeMap(volumetricEfficiency: number): number[] {
  const pct = Math.max(30, Math.min(150, Math.round(volumetricEfficiency * 100)));
  return [pct, pct, pct, pct, pct, pct, pct, pct];
}

export function normalizeVeMap(
  veMap: readonly number[] | null | undefined,
  fallbackVe = 0.85
): number[] {
  const basePct = Math.max(30, Math.min(150, Math.round(fallbackVe * 100)));
  if (!Array.isArray(veMap) || veMap.length !== VE_RPM_NODES.length) {
    return buildUniformVeMap(basePct / 100);
  }
  return veMap.map((v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return basePct;
    return Math.max(30, Math.min(150, Math.round(n)));
  });
}

export function normalizeFuelCalcConfig(input?: Partial<FuelCalcConfig> | null): FuelCalcConfig {
  const dispRaw = Number(input?.displacementL);
  const displacementL =
    Number.isFinite(dispRaw) && dispRaw >= 0.4 && dispRaw <= 12.0
      ? Math.round(dispRaw * 100) / 100
      : DEFAULT_FUEL_CALC_CONFIG.displacementL;

  const veRaw = Number(input?.volumetricEfficiency);
  const volumetricEfficiency =
    Number.isFinite(veRaw) && veRaw >= 0.3 && veRaw <= 1.5
      ? Math.round(veRaw * 1000) / 1000
      : DEFAULT_FUEL_CALC_CONFIG.volumetricEfficiency;

  const veMap = input?.veMap
    ? normalizeVeMap(input.veMap, volumetricEfficiency)
    : buildUniformVeMap(volumetricEfficiency);

  const fuelType: FuelType =
    typeof input?.fuelType === 'string' && VALID_FUEL_TYPES.has(input.fuelType)
      ? (input.fuelType as FuelType)
      : DEFAULT_FUEL_CALC_CONFIG.fuelType;

  const scheme: FuelCalcSchemeSetting =
    typeof input?.scheme === 'string' && VALID_SCHEMES.has(input.scheme)
      ? (input.scheme as FuelCalcSchemeSetting)
      : DEFAULT_FUEL_CALC_CONFIG.scheme;

  const cylRaw = Number(input?.cylinders);
  const cylinders =
    Number.isFinite(cylRaw) && cylRaw >= 1 && cylRaw <= 16
      ? Math.round(cylRaw)
      : DEFAULT_FUEL_CALC_CONFIG.cylinders;

  const injRaw = Number(input?.injectorFlowCcMin);
  const injectorFlowCcMin =
    Number.isFinite(injRaw) && injRaw >= 20 && injRaw <= 2000
      ? Math.round(injRaw)
      : DEFAULT_FUEL_CALC_CONFIG.injectorFlowCcMin;

  const corrRaw = Number(input?.correctionFactor);
  const correctionFactor =
    Number.isFinite(corrRaw) && corrRaw >= 0.5 && corrRaw <= 2.0
      ? Math.round(corrRaw * 1000) / 1000
      : DEFAULT_FUEL_CALC_CONFIG.correctionFactor;

  const detectFuelCut =
    typeof input?.detectFuelCut === 'boolean'
      ? input.detectFuelCut
      : DEFAULT_FUEL_CALC_CONFIG.detectFuelCut;

  return {
    displacementL,
    volumetricEfficiency,
    veMap,
    fuelType,
    scheme,
    cylinders,
    injectorFlowCcMin,
    correctionFactor,
    detectFuelCut
  };
}

/**
 * Линейная интерполяция объёмного КПД (VE, %) по 8-точечной карте 1000..8000 об/мин.
 */
export function interpolateVePct(
  rpm: number,
  veMap?: readonly number[] | null,
  fallbackVe = 0.85
): number {
  const table = normalizeVeMap(veMap, fallbackVe);
  if (!Number.isFinite(rpm) || rpm <= VE_RPM_NODES[0]) return table[0];
  const lastIdx = VE_RPM_NODES.length - 1;
  if (rpm >= VE_RPM_NODES[lastIdx]) return table[lastIdx];

  for (let i = 0; i < lastIdx; i++) {
    const r0 = VE_RPM_NODES[i];
    const r1 = VE_RPM_NODES[i + 1];
    if (rpm >= r0 && rpm <= r1) {
      const t = (rpm - r0) / (r1 - r0);
      return table[i] + (table[i + 1] - table[i]) * t;
    }
  }
  return table[0];
}

export function resolveFuelTypeFromObdCode(code: number | null | undefined): FuelType {
  switch (code) {
    case 4:
    case 19:
    case 23:
      return 'diesel';
    case 5:
    case 7:
    case 12:
    case 14:
      return 'lpg';
    case 6:
    case 13:
      return 'cng';
    case 3:
    case 11:
    case 18:
      return 'e85';
    default:
      return 'gasoline';
  }
}

export function getFuelProperties(
  fuelType: FuelType,
  obdFuelTypeCode?: number | null
): FuelProperties {
  const effective = fuelType === 'auto' ? resolveFuelTypeFromObdCode(obdFuelTypeCode) : fuelType;
  switch (effective) {
    case 'diesel':
      return {
        stoichAfr: 14.5,
        densityKgL: 0.835,
        isDiesel: true,
        rateUnit: 'л/ч',
        consumptionUnit: 'л/100 км'
      };
    case 'lpg':
      return {
        stoichAfr: 15.5,
        densityKgL: 0.54,
        isDiesel: false,
        rateUnit: 'л/ч',
        consumptionUnit: 'л/100 км'
      };
    case 'cng':
      // Плотность метана ~0.656 кг/м³ (н.у.) → объёмный расход выражается в м³/ч и м³/100 км
      return {
        stoichAfr: 17.2,
        densityKgL: 0.656,
        isDiesel: false,
        rateUnit: 'м³/ч',
        consumptionUnit: 'м³/100 км'
      };
    case 'e85':
      return {
        stoichAfr: 9.8,
        densityKgL: 0.785,
        isDiesel: false,
        rateUnit: 'л/ч',
        consumptionUnit: 'л/100 км'
      };
    default:
      return {
        stoichAfr: 14.7,
        densityKgL: 0.745,
        isDiesel: false,
        rateUnit: 'л/ч',
        consumptionUnit: 'л/100 км'
      };
  }
}

export function isFuelCalcMethodAvailable(
  method: Exclude<FuelCalcMethod, 'none'>,
  availability: FuelCalcAvailability
): boolean {
  switch (method) {
    case 'fuel_rate_5e':
      return Boolean(availability.hasFuelRate5E || availability.hasFuelRate9D);
    case 'cycle_fuel':
      return Boolean(availability.hasCycleFuel && availability.hasRpm);
    case 'maf_lambda':
      return Boolean(availability.hasHardwareMaf);
    case 'map_sd':
      return Boolean(availability.hasMap && availability.hasRpm);
    case 'load_abs':
      return Boolean(availability.hasLoadAbs && availability.hasRpm);
    case 'injector':
      return Boolean(availability.hasInjector && availability.hasRpm);
  }
}

/**
 * Определяет активный уровень расчёта расхода топлива по доступным датчикам (1..6).
 * Если вручную выбранный метод недоступен по датчикам, автоматически откатывается на лучший доступный.
 */
export function selectFuelCalcMethod(
  availability: FuelCalcAvailability,
  scheme: FuelCalcSchemeSetting = 'auto'
): FuelCalcMethod {
  if (scheme !== 'auto' && isFuelCalcMethodAvailable(scheme, availability)) {
    return scheme;
  }
  if (availability.hasFuelRate5E || availability.hasFuelRate9D) {
    return 'fuel_rate_5e';
  }
  if (availability.hasCycleFuel && availability.hasRpm) {
    return 'cycle_fuel';
  }
  if (availability.hasHardwareMaf) {
    return 'maf_lambda';
  }
  if (availability.hasMap && availability.hasRpm) {
    return 'map_sd';
  }
  if (availability.hasLoadAbs && availability.hasRpm) {
    return 'load_abs';
  }
  if (availability.hasInjector && availability.hasRpm) {
    return 'injector';
  }
  return 'none';
}

/**
 * Определяет активность режима принудительного холостого хода (отсечка подачи топлива — ПХХ / DFCO).
 */
export function isDecelFuelCutActive(input: FuelCalcInput, detectFuelCut: boolean): boolean {
  if (!detectFuelCut) return false;
  if (input.fuelCutFlag) return true;

  const rpm = Number(input.rpm) || 0;
  const speed = Number(input.speed) || 0;
  const throttle = input.throttle;
  const calcLoad = input.calcLoad;

  // SAE J1979 PID 03: код 4 = Open loop due to driving conditions / decel fuel cut
  if (
    input.fuelSystemStatus === 4 &&
    rpm >= 1100 &&
    speed >= 10 &&
    ((typeof throttle === 'number' && throttle <= 18) ||
      (typeof calcLoad === 'number' && calcLoad <= 20))
  ) {
    return true;
  }

  // Эвристика ПХХ при нулевом впрыске в движении (только если датчик впрыска реально поддерживается)
  if (
    input.availability.hasInjector &&
    typeof input.injTimeMs === 'number' &&
    input.injTimeMs === 0 &&
    rpm >= 1100 &&
    speed >= 10
  ) {
    return true;
  }

  return false;
}

function resolveEffectiveAfr(props: FuelProperties, lambda: number | null | undefined): number {
  if (typeof lambda === 'number' && Number.isFinite(lambda) && lambda >= 0.5 && lambda <= 2.5) {
    return props.stoichAfr * lambda;
  }
  return props.stoichAfr;
}

function airKghToFuelLph(
  mafKgh: number,
  props: FuelProperties,
  effectiveAfr: number,
  calcLoad: number | undefined,
  hasValidLambda: boolean
): number {
  if (!Number.isFinite(mafKgh) || mafKgh <= 0) return 0;
  let effectiveMaf = mafKgh;
  if (
    props.isDiesel &&
    !hasValidLambda &&
    typeof calcLoad === 'number' &&
    Number.isFinite(calcLoad) &&
    calcLoad > 0 &&
    calcLoad <= 100
  ) {
    effectiveMaf = mafKgh * (calcLoad / 100);
  }
  return effectiveMaf / (effectiveAfr * props.densityKgL);
}

/**
 * Вычисляет мгновенный расход топлива (л/ч) и при необходимости Speed-Density MAF (кг/ч)
 * по 6-уровневому каскаду.
 */
export function calculateInstantFuelRate(
  input: FuelCalcInput,
  rawConfig?: Partial<FuelCalcConfig> | null
): FuelCalcResult {
  const cfg = normalizeFuelCalcConfig(rawConfig);
  const props = getFuelProperties(cfg.fuelType, input.obdFuelTypeCode);
  const hasValidLambda =
    typeof input.lambda === 'number' &&
    Number.isFinite(input.lambda) &&
    input.lambda >= 0.5 &&
    input.lambda <= 2.5;
  const effectiveAfr = resolveEffectiveAfr(props, input.lambda);
  const rpm = Number.isFinite(input.rpm) ? input.rpm : 0;
  const effectiveVePct = interpolateVePct(rpm, cfg.veMap, cfg.volumetricEfficiency);
  const method = selectFuelCalcMethod(input.availability, cfg.scheme);
  const methodLabel = FUEL_METHOD_LABELS[method];

  // Вычисляем Speed-Density MAF, если нет аппаратного ДМРВ, но есть MAP и RPM
  let estimatedMafKgh: number | null = null;
  if (
    !input.availability.hasHardwareMaf &&
    rpm > 100 &&
    typeof input.mapKpa === 'number' &&
    Number.isFinite(input.mapKpa) &&
    input.mapKpa > 5
  ) {
    const iatC =
      typeof input.intakeTempC === 'number' && Number.isFinite(input.intakeTempC)
        ? input.intakeTempC
        : 25;
    const tempK = Math.max(200, iatC + 273.15);
    const baro =
      typeof input.baroKpa === 'number' && Number.isFinite(input.baroKpa) && input.baroKpa > 50
        ? input.baroKpa
        : STANDARD_BARO_KPA;
    // Небольшая высотная поправка противодавления выпуска (при 101.325 кПа равна 1.0)
    const baroFactor = 1 + ((baro - STANDARD_BARO_KPA) / STANDARD_BARO_KPA) * 0.1;
    const vFlowLs = ((cfg.displacementL * rpm) / 120) * (effectiveVePct / 100) * baroFactor;
    const mafGs = (input.mapKpa * vFlowLs * AIR_MOLAR_MASS) / (IDEAL_GAS_R * tempK);
    if (Number.isFinite(mafGs) && mafGs >= 0) {
      estimatedMafKgh = round1(mafGs * 3.6);
    }
  }

  const fuelCutActive = isDecelFuelCutActive(input, cfg.detectFuelCut);

  // Двигатель заглушен (кроме случая прямого ненулевого PID 5E, если RPM не опрашивается)
  if (method !== 'fuel_rate_5e' && rpm <= 300) {
    return {
      fuelRateLph: 0,
      method,
      methodLabel,
      fuelCutActive: false,
      estimatedMafKgh: rpm <= 100 ? 0 : estimatedMafKgh,
      effectiveAfr,
      effectiveVePct,
      rateUnit: props.rateUnit,
      consumptionUnit: props.consumptionUnit
    };
  }

  let rawFuelLph = 0;

  switch (method) {
    case 'fuel_rate_5e': {
      if (
        input.availability.hasFuelRate5E &&
        typeof input.directFuelRateLph === 'number' &&
        Number.isFinite(input.directFuelRateLph) &&
        input.directFuelRateLph >= 0
      ) {
        rawFuelLph = input.directFuelRateLph;
      } else if (
        input.availability.hasFuelRate9D &&
        typeof input.directFuelRateGs === 'number' &&
        Number.isFinite(input.directFuelRateGs) &&
        input.directFuelRateGs >= 0
      ) {
        // г/с -> л/ч: (г/с * 3.6) / плотность(кг/л)
        rawFuelLph = (input.directFuelRateGs * 3.6) / props.densityKgL;
      }
      break;
    }

    case 'cycle_fuel': {
      if (fuelCutActive) {
        rawFuelLph = 0;
        break;
      }
      const mgPerStroke = Number(input.cycleFuelMg);
      if (Number.isFinite(mgPerStroke) && mgPerStroke > 0 && rpm > 0) {
        // 4-тактный ДВС: (cylinders / 2) впрысков за оборот
        // л/ч = mg * (cyl/2) * rpm * 60 / (density_kg_l * 1_000_000)
        rawFuelLph =
          (mgPerStroke * (cfg.cylinders / 2) * rpm * 60) / (props.densityKgL * 1_000_000);
      }
      break;
    }

    case 'maf_lambda': {
      if (fuelCutActive) {
        rawFuelLph = 0;
        break;
      }
      const mafVal = Number(input.hardwareMafKgh);
      if (Number.isFinite(mafVal) && mafVal > 0) {
        rawFuelLph = airKghToFuelLph(mafVal, props, effectiveAfr, input.calcLoad, hasValidLambda);
      }
      break;
    }

    case 'map_sd': {
      if (fuelCutActive) {
        rawFuelLph = 0;
        break;
      }
      let sdMafKgh = estimatedMafKgh;
      if (
        sdMafKgh === null &&
        rpm > 100 &&
        typeof input.mapKpa === 'number' &&
        Number.isFinite(input.mapKpa) &&
        input.mapKpa > 5
      ) {
        const iatC =
          typeof input.intakeTempC === 'number' && Number.isFinite(input.intakeTempC)
            ? input.intakeTempC
            : 25;
        const tempK = Math.max(200, iatC + 273.15);
        const baro =
          typeof input.baroKpa === 'number' && Number.isFinite(input.baroKpa) && input.baroKpa > 50
            ? input.baroKpa
            : STANDARD_BARO_KPA;
        const baroFactor = 1 + ((baro - STANDARD_BARO_KPA) / STANDARD_BARO_KPA) * 0.1;
        const vFlowLs = ((cfg.displacementL * rpm) / 120) * (effectiveVePct / 100) * baroFactor;
        const mafGs = (input.mapKpa * vFlowLs * AIR_MOLAR_MASS) / (IDEAL_GAS_R * tempK);
        if (Number.isFinite(mafGs) && mafGs >= 0) {
          sdMafKgh = round1(mafGs * 3.6);
          estimatedMafKgh = sdMafKgh;
        }
      }
      if (sdMafKgh !== null && sdMafKgh > 0) {
        rawFuelLph = airKghToFuelLph(sdMafKgh, props, effectiveAfr, input.calcLoad, hasValidLambda);
      }
      break;
    }

    case 'load_abs': {
      if (fuelCutActive) {
        rawFuelLph = 0;
        break;
      }
      const loadAbs = Number(input.loadAbsPct);
      if (Number.isFinite(loadAbs) && loadAbs > 0 && rpm > 0) {
        let airDensityGl = STANDARD_AIR_DENSITY_GL;
        if (
          typeof input.baroKpa === 'number' &&
          Number.isFinite(input.baroKpa) &&
          input.baroKpa > 50 &&
          typeof input.ambientTempC === 'number' &&
          Number.isFinite(input.ambientTempC)
        ) {
          const tK = Math.max(200, input.ambientTempC + 273.15);
          const calcRho = (input.baroKpa * AIR_MOLAR_MASS) / (IDEAL_GAS_R * tK);
          if (Number.isFinite(calcRho) && calcRho > 0.5 && calcRho < 2.0) {
            airDensityGl = calcRho;
          }
        }
        // V_stroke_rate (л/с) = displacementL * rpm / 120; m_air (г/с) = (loadAbs / 100) * rho * V_s
        const mafGs = (loadAbs / 100) * airDensityGl * cfg.displacementL * (rpm / 120);
        const mafKgh = mafGs * 3.6;
        if (estimatedMafKgh === null && !input.availability.hasHardwareMaf) {
          estimatedMafKgh = round1(mafKgh);
        }
        rawFuelLph = airKghToFuelLph(mafKgh, props, effectiveAfr, input.calcLoad, hasValidLambda);
      }
      break;
    }

    case 'injector': {
      if (fuelCutActive) {
        rawFuelLph = 0;
        break;
      }
      const injMs = Number(input.injTimeMs);
      if (Number.isFinite(injMs) && injMs > 0 && rpm > 0) {
        // 4-тактный ДВС: (rpm / 60) * (cyl / 2) впрысков/с * (injMs / 1000) с * (flow_cc_min * 0.06 л/ч)
        // Упрощённо: (rpm * cylinders * injMs * injectorFlowCcMin) / 2_000_000
        rawFuelLph = (rpm * cfg.cylinders * injMs * cfg.injectorFlowCcMin) / 2_000_000;
      }
      break;
    }

    default:
      rawFuelLph = 0;
      break;
  }

  const corrected = Math.max(0, rawFuelLph * cfg.correctionFactor);

  return {
    fuelRateLph: Number.isFinite(corrected) ? round2(corrected) : 0,
    method,
    methodLabel,
    fuelCutActive,
    estimatedMafKgh,
    effectiveAfr: round2(effectiveAfr),
    effectiveVePct: round1(effectiveVePct),
    rateUnit: props.rateUnit,
    consumptionUnit: props.consumptionUnit
  };
}
