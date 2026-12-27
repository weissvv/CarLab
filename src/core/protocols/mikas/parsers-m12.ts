/**
 * Чистые парсеры телеметрии, АЦП и битопливного ГБО (21 09) для ЭБУ Микас 12 / 12.48 / 12.3.
 */

import type { TelemetryData } from '../../types';
import { BaseProtocol } from '../base';
import type { Mikas12FuelMode, Mikas12GasTelemetry, MikasParseOptions } from './catalog';
import {
  _computeDerivedMetrics,
  _extractPayload,
  _round1,
  _round2,
  _round3,
  _s16be,
  _s16le,
  _u16be,
  _u16le,
  _u32le
} from './codec';
import { parseMikas103Frame2101, parseMikas103FrameAdc } from './parsers-legacy';

export function parseMikas12Frame2107(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 41 || (b[1] !== 0x07 && b[1] !== 0x01)) return null;

  const isM1248 = options?.m12Variant === 'mikas12_48';
  const shift = isM1248 ? -2 : 0;
  const d = options?.target || BaseProtocol.createEmptyData();

  d.rpm = Math.round(_u16le(b[2], b[3]) / 2);
  d.temp = _round1(_s16le(b[4], b[5]) / 128.0);
  d.intakeTemp = _round1(_s16le(b[6], b[7]) / 128.0);
  d.throttle = _round1(_u16le(b[8], b[9]) / 128.0);
  d.injTime = _round2(_u16le(b[10], b[11]) / 1024.0);
  d.maf = _round1(_u16le(b[12], b[13]) / 16.0);
  d.cycleAir = _round1(_u16le(b[14], b[15]) / 16.0);
  d.speed = _round1(_u16le(b[16], b[17]) / 128.0);
  d.voltage = _round2(_u16le(b[18], b[19]) / 200.0);
  d.fuelRate = _round2(_u16le(b[20], b[21]) / 256.0);
  d.fuelInst100 = _round1(_u16le(b[22], b[23]) / 16.0);
  d.lambdaCorr = _round3(_u16le(b[24], b[25]) / 8192.0);
  d.iacSteps = Math.round(_u16le(b[26], b[27]) / 128.0);

  const purgeIdx = 35 + shift;
  const idleTargetIdx = 37 + shift;
  const sparkIdx = 39 + shift;
  const loadIdx = 41 + shift;
  const fullLoadIdx = 43 + shift;
  const o2Idx = 44 + shift;
  const multIdx = 46 + shift;
  const addIdx = 48 + shift;
  const modeIdx = 52 + shift;
  const cksIdx = 60 + shift;
  const dtcIdx = 64 + shift;
  const flags65Idx = 65 + shift;
  const o2_2Idx = isM1248 ? 64 : 67;

  if (b.length > purgeIdx + 1) {
    d.purgeRate = _round1(_u16le(b[purgeIdx], b[purgeIdx + 1]) / 16.0);
  }
  if (b.length > idleTargetIdx + 1) {
    d.idleTarget = Math.round(_u16le(b[idleTargetIdx], b[idleTargetIdx + 1]) / 2.0);
  }
  if (b.length > sparkIdx + 1) {
    d.spark = _round1(_s16le(b[sparkIdx], b[sparkIdx + 1]) / 16.0);
  }
  const loadWord = b.length > loadIdx + 1 ? _u16le(b[loadIdx], b[loadIdx + 1]) : 1;
  if (b.length > o2Idx + 1) {
    d.o2Volt = _round3(_s16le(b[o2Idx], b[o2Idx + 1]) / 1024.0);
  }
  if (b.length > multIdx + 1) {
    d.multAdapt = _round3(1.0 + _s16le(b[multIdx], b[multIdx + 1]) / 8192.0);
  }
  if (b.length > addIdx + 1) {
    d.addAdapt = _round3(_s16le(b[addIdx], b[addIdx + 1]) / 8192.0);
  }
  if (b.length > cksIdx + 1) {
    d.ecuChecksum = _u16be(b[cksIdx], b[cksIdx + 1]);
  }
  if (b.length > dtcIdx) {
    d.dtcCount = b[dtcIdx] || 0;
  }
  if (b.length > o2_2Idx + 1) {
    d.o2Volt2 = _round3(_s16le(b[o2_2Idx], b[o2_2Idx + 1]) / 1024.0);
  }
  if (!isM1248 && b.length >= 81) {
    // ДАД (кПа): байты 79..80 (/ 64.0)
    d.mapKpa = _round1(_u16le(b[79], b[80]) / 64.0);
  }
  if (!isM1248 && b.length >= 83) {
    d.baroKpa = _round1(_u16le(b[81], b[82]) / 64.0);
  }

  _computeDerivedMetrics(d);

  if (d.flags) {
    d.flags.fuelPump = (b[30] & 0x01) !== 0;
    d.flags.fan1 = (b[31] & 0x01) !== 0;
    d.flags.mil = (b[32] & 0x01) !== 0;
    if (!isM1248) {
      d.flags.acAllowed = (b[33] & 0x01) !== 0;
      d.flags.purgeActive = (b[34] & 0x01) !== 0;
    }
    const mode = b.length > modeIdx ? b[modeIdx] & 0x07 : -1;
    d.flags.idle = mode === 2 || (mode === -1 && d.rpm > 0 && loadWord === 0);
    d.flags.fullLoad = (b.length > fullLoadIdx && (b[fullLoadIdx] & 0x01) !== 0) || mode === 4;
    if (!isM1248 && b.length > flags65Idx) {
      const f65 = b[flags65Idx];
      d.flags.lambda = (f65 & 0x01) !== 0;
      d.flags.o2Ready = (f65 & 0x08) !== 0;
      d.flags.o2_2_ready = (f65 & 0x10) !== 0;
      d.flags.fuelCut = (f65 & 0x20) !== 0;
    } else if (isM1248 && b.length > 63) {
      d.flags.lambda = (b[63] & 0x01) !== 0;
    }
    if (!isM1248 && b.length >= 89) {
      d.flags.fan2 = (b[88] & 0x01) !== 0;
    }
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Полный разбор битопливного кадра `21 09` -> `61 09` Микас 12 / 12.48 (CNG/LPG, Little-Endian)
 * в структурированный объект `Mikas12GasTelemetry` (АЦП ГБО, давление газа высокое/низкое,
 * температура газа/редуктора, время газовпрыска, режим топливоподачи, клапаны, коррекции на газе).
 */
export function parseMikas12GasData(
  rawResp: string,
  options: MikasParseOptions | null = null
): Mikas12GasTelemetry | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 22 || b[1] !== 0x09) return null;

  const isLpgScale = options?.gasFuelScale === 'lpg';
  const lowPressureDiv = isLpgScale ? 8.0 : 4.0;
  const gasTempC = _round1(_s16le(b[16], b[17]) / 128.0);
  const gasLowPressureKpa = _round1(_u16le(b[18], b[19]) / lowPressureDiv);
  const gasLowPressureMbar = _round1(gasLowPressureKpa * 10.0);

  const rawMode = b[20] & 0x03;
  const fuelModeCode: 0 | 1 | 2 = rawMode === 1 ? 1 : rawMode === 2 ? 2 : 0;
  const fuelMode: Mikas12FuelMode =
    fuelModeCode === 1 ? 'gas' : fuelModeCode === 2 ? 'mixed' : 'petrol';
  const fuelRequestGas = (b[21] & 0x04) !== 0;

  const gasLevelPct = b.length >= 23 ? _round1(b[22] / 2.0) : null;
  const petrolLevelPct = b.length >= 24 ? _round1(b[23] / 2.0) : null;
  const gasHighPressureBar = b.length >= 26 ? _round2(_u16le(b[24], b[25]) / 256.0) : null;
  const gasHighPressureMpa =
    gasHighPressureBar !== null ? _round3(gasHighPressureBar / 10.0) : null;

  // b[26..29]: время газовпрыска (u32le * 32/33000 мкс = * 0.00096969696 мкс)
  const gasInjTimeUs =
    b.length >= 30 ? _round1(_u32le(b[26], b[27], b[28], b[29]) * 0.00096969696) : null;
  const gasInjTimeMs = gasInjTimeUs !== null ? _round3(gasInjTimeUs / 1000.0) : null;
  // b[30..31]: расчётная подача газа по цикловому наполнению (мг/цикл = u16le / 128)
  const gasCycleFeedMg = b.length >= 32 ? _round2(_u16le(b[30], b[31]) / 128.0) : null;

  const valve1 = b.length >= 33 ? (b[32] & 0x01) !== 0 : null;
  const valve2 = b.length >= 34 ? (b[33] & 0x01) !== 0 : null;
  const valve3 = b.length >= 35 ? (b[34] & 0x01) !== 0 : null;
  const reducerValvePct = b.length >= 36 ? _round1(b[35] / 2.0) : null;
  const gasMixRatioPct = b.length >= 37 ? _round1(b[36] / 2.0) : null;
  const refuelSwitch = b.length >= 38 ? (b[37] & 0x01) !== 0 : null;

  const gasAddAdapt = b.length >= 40 ? _round3(_s16le(b[38], b[39]) / 8192.0) : null;
  const gasImbalanceCyl1 = b.length >= 42 ? _round3(_s16le(b[40], b[41]) / 8192.0) : null;
  const gasImbalanceCyl3 = b.length >= 44 ? _round3(_s16le(b[42], b[43]) / 8192.0) : null;
  const gasImbalanceCyl4 = b.length >= 46 ? _round3(_s16le(b[44], b[45]) / 8192.0) : null;
  const gasImbalanceCyl2 = b.length >= 48 ? _round3(_s16le(b[46], b[47]) / 8192.0) : null;

  return {
    adcGasTempV: _round3((_u16le(b[2], b[3]) * 5.0) / 1024.0),
    adcGasLowPressureV: _round3((_u16le(b[4], b[5]) * 5.0) / 1024.0),
    adcFuelSwitchRequestV: _round3((_u16le(b[6], b[7]) * 5.0) / 1024.0),
    adcGasLevelLpgV: _round3((_u16le(b[8], b[9]) * 5.0) / 1024.0),
    adcGasHighPressureCngV: _round3((_u16le(b[10], b[11]) * 5.0) / 1024.0),
    adcPetrolLevelV: _round3((_u16le(b[12], b[13]) * 5.0) / 1024.0),
    adcRefuelSwitchV: _round3((_u16le(b[14], b[15]) * 5.0) / 1024.0),
    gasTempC,
    gasLowPressureKpa,
    gasLowPressureMbar,
    gasHighPressureBar,
    gasHighPressureMpa,
    fuelModeCode,
    fuelMode,
    fuelRequestGas,
    gasLevelPct,
    petrolLevelPct,
    gasInjTimeUs,
    gasInjTimeMs,
    gasCycleFeedMg,
    valve1,
    valve2,
    valve3,
    reducerValvePct,
    gasMixRatioPct,
    refuelSwitch,
    gasAddAdapt,
    gasImbalanceCyl1,
    gasImbalanceCyl2,
    gasImbalanceCyl3,
    gasImbalanceCyl4
  };
}

/**
 * Парсер битопливного кадра `21 09` -> `61 09` Микас 12 / 12.48 (CNG/LPG, Little-Endian).
 * Заполняет давление газа (высокое CNG и низкое в рампе), температуру газа/редуктора,
 * режим топливоподачи (`0=бензин, 1=газ, 2=смесь`), время газовпрыска, клапаны и коррекции на газе.
 */
export function parseMikas12Frame2109(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const gas = parseMikas12GasData(rawResp, options);
  if (!gas) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.customSensors.mikas12_adc_gas_temp = gas.adcGasTempV;
  d.customSensors.mikas12_adc_gas_low_p = gas.adcGasLowPressureV;
  d.customSensors.mikas12_adc_fuel_req = gas.adcFuelSwitchRequestV;
  d.customSensors.mikas12_adc_gas_level = gas.adcGasLevelLpgV;
  d.customSensors.mikas12_adc_gas_high_p = gas.adcGasHighPressureCngV;
  d.customSensors.mikas12_adc_petrol_level = gas.adcPetrolLevelV;
  d.customSensors.mikas12_adc_refuel_sw = gas.adcRefuelSwitchV;

  // Синхронная запись в канонические ключи CNG_ADC_CHANNELS для вкладки АЦП
  d.customSensors.cngAdcGasTemp = gas.adcGasTempV;
  d.customSensors.cngAdcLowPress = gas.adcGasLowPressureV;
  d.customSensors.cngAdcFuelType = gas.adcFuelSwitchRequestV;
  d.customSensors.cngAdcGasLevel = gas.adcGasLevelLpgV;
  d.customSensors.cngAdcHighPress = gas.adcGasHighPressureCngV;
  d.customSensors.cngAdcPetrolLevel = gas.adcPetrolLevelV;
  d.customSensors.cngAdcRefuelSwitch = gas.adcRefuelSwitchV;

  d.customSensors.mikas12_gas_temp = gas.gasTempC;
  d.customSensors.mikas12_gas_pressure_kpa = gas.gasLowPressureKpa;
  d.customSensors.mikas12_gas_low_pressure_kpa = gas.gasLowPressureKpa;
  d.customSensors.mikas12_gas_low_pressure_mbar = gas.gasLowPressureMbar;
  d.customSensors.mikas12_fuel_mode = gas.fuelModeCode;
  d.customSensors.mikas12_fuel_request = gas.fuelRequestGas ? 1 : 0;
  if (gas.gasLowPressureKpa > 0) {
    d.fuelPressureKpa = gas.gasLowPressureKpa;
  }
  if (gas.gasLevelPct !== null) {
    d.customSensors.mikas12_gas_level = gas.gasLevelPct;
  }
  if (gas.petrolLevelPct !== null) {
    d.customSensors.mikas12_petrol_level = gas.petrolLevelPct;
  }
  if (gas.gasHighPressureBar !== null) {
    d.customSensors.mikas12_gas_high_pressure_bar = gas.gasHighPressureBar;
    d.customSensors.mikas12_gas_rate = gas.gasHighPressureBar;
  }
  if (gas.gasInjTimeUs !== null) {
    d.customSensors.mikas12_gas_inj_us = gas.gasInjTimeUs;
  }
  if (gas.gasInjTimeMs !== null) {
    d.customSensors.mikas12_gas_inj_time_ms = gas.gasInjTimeMs;
  }
  if (gas.gasCycleFeedMg !== null) {
    d.customSensors.mikas12_gas_cycle_feed_mg = gas.gasCycleFeedMg;
    d.customSensors.mikas12_gas_inj_ms = gas.gasCycleFeedMg;
  }
  if (gas.valve1 !== null) {
    d.customSensors.mikas12_gas_valve_1 = gas.valve1 ? 1 : 0;
  }
  if (gas.valve2 !== null) {
    d.customSensors.mikas12_gas_valve_2 = gas.valve2 ? 1 : 0;
  }
  if (gas.valve3 !== null) {
    d.customSensors.mikas12_gas_valve_3 = gas.valve3 ? 1 : 0;
  }
  if (gas.reducerValvePct !== null) {
    d.customSensors.mikas12_gas_reducer_valve_pct = gas.reducerValvePct;
  }
  if (gas.gasMixRatioPct !== null) {
    d.customSensors.mikas12_gas_mix_ratio_pct = gas.gasMixRatioPct;
  }
  if (gas.refuelSwitch !== null) {
    d.customSensors.mikas12_gas_refuel_switch = gas.refuelSwitch ? 1 : 0;
  }
  if (gas.gasAddAdapt !== null) {
    d.customSensors.mikas12_gas_add_adapt = gas.gasAddAdapt;
  }
  if (gas.gasImbalanceCyl1 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl1 = gas.gasImbalanceCyl1;
  }
  if (gas.gasImbalanceCyl2 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl2 = gas.gasImbalanceCyl2;
  }
  if (gas.gasImbalanceCyl3 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl3 = gas.gasImbalanceCyl3;
  }
  if (gas.gasImbalanceCyl4 !== null) {
    d.customSensors.mikas12_gas_imbalance_cyl4 = gas.gasImbalanceCyl4;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Микас 12 / 12.48 (`21 03` -> `61 03`, Little-Endian).
 */
export function parseMikas12Frame2103(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 14 || b[1] !== 0x03) return null;

  const isM1248 = options?.m12Variant === 'mikas12_48';
  const d = options?.target || BaseProtocol.createEmptyData();

  d.adc.volt = _round2(_u16le(b[2], b[3]) / 256.0);
  d.adc.temp = _round3((_u16le(b[4], b[5]) * 5.0) / 1024.0);
  d.adc.tps = _round3((_u16le(b[6], b[7]) * 5.0) / 1024.0);
  d.adc.maf = _round3((_u16le(b[8], b[9]) * 5.0) / 1024.0);
  d.adc.airTemp = _round3((_u16le(b[10], b[11]) * 5.0) / 1024.0);

  if (isM1248) {
    d.knockVolt = _round3((_u16le(b[12], b[13]) * 5.0) / 1024.0);
    d.adc.o2 = b.length >= 16 ? _round3((_u16le(b[14], b[15]) * 5.0) / 1024.0) : 0;
    d.adc.o2Resist1 = b.length >= 18 ? _u16le(b[16], b[17]) * 4 : null;
    d.adc.o2_2 = b.length >= 20 ? _round3((_u16le(b[18], b[19]) * 5.0) / 1024.0) : null;
    d.adc.o2Resist2 = b.length >= 22 ? _u16le(b[20], b[21]) * 4 : null;
  } else {
    d.adc.o2 = _round3((_u16le(b[12], b[13]) * 5.0) / 1024.0);
    d.adc.o2Resist1 = b.length >= 16 ? _u16le(b[14], b[15]) * 4 : null;
    d.adc.o2_2 = b.length >= 18 ? _round3((_u16le(b[16], b[17]) * 5.0) / 1024.0) : null;
    d.adc.o2Resist2 = b.length >= 20 ? _u16le(b[18], b[19]) * 4 : null;
    if (b.length >= 22) {
      d.knockVolt = _round3((_u16le(b[20], b[21]) * 5.0) / 1024.0);
    }
    if (b.length >= 24) {
      d.customSensors.adcTps2 = _round3((_u16le(b[22], b[23]) * 5.0) / 1024.0);
    }
    if (b.length >= 28) {
      d.customSensors.adcPedal1 = _round3((_u16le(b[24], b[25]) * 5.0) / 1024.0);
      d.customSensors.adcPedal2 = _round3((_u16le(b[26], b[27]) * 5.0) / 1024.0);
    }
  }

  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер кадра пропусков воспламенения Микас 12 / 12.48 (`21 04` -> `61 04`, Little-Endian).
 */
export function parseMikas12Frame2104(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 32 || b[1] !== 0x04) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  const totalWord = _u16le(b[30], b[31]);
  if (b.length >= 54) {
    d.misfires.cyl1 = _u16le(b[46], b[47]);
    d.misfires.cyl2 = _u16le(b[48], b[49]);
    d.misfires.cyl3 = _u16le(b[50], b[51]);
    d.misfires.cyl4 = _u16le(b[52], b[53]);
    const sum = d.misfires.cyl1 + d.misfires.cyl2 + d.misfires.cyl3 + d.misfires.cyl4;
    d.misfires.total = Math.max(totalWord, sum);
  } else {
    d.misfires.total = totalWord;
  }
  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер основного кадра Микас 12.3 (`21 E1` -> `61 E1`, Big-Endian).
 * При получении `61 01` автоматически делегирует в `parseMikas103Frame2101`.
 */
export function parseMikas123Frame21E1(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 26) return null;
  if (b[1] === 0x01) {
    return parseMikas103Frame2101(rawResp, { ...options, variant: 'mikas103' });
  }
  if (b[1] !== 0xe1) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.rpm = _u16be(b[2], b[3]);
  d.throttle = _round1(_u16be(b[4], b[5]) / 10.0);
  d.spark = _round1(_s16be(b[6], b[7]) / 10.0);
  d.idleTarget = _u16be(b[10], b[11]);

  const rawMap = _u16be(b[14], b[15]) / 10.0;
  d.mapKpa = rawMap > 140 ? _round1(rawMap * 0.133322) : _round1(rawMap);
  d.o2Volt = _round3((_u16be(b[16], b[17]) * 5.0) / 1024.0);

  const injUsTenths = _u16be(b[18], b[19]);
  d.injTime =
    injUsTenths > 0
      ? _round2(injUsTenths / 10000.0)
      : _round2(Math.max(0, _s16be(b[8], b[9])) / 100.0);
  d.temp = _round1(b[20] - 40);
  d.intakeTemp = _round1(b[21] - 40);

  if (b.length >= 60) {
    d.iacSteps = _u16be(b[58], b[59]);
  }
  if (b.length >= 67) {
    d.voltage = _round2(b[66] / 10.0);
  }
  if (b.length >= 74) {
    d.fuelRate = _round2(_u16be(b[72], b[73]) / 100.0);
  }
  if (b.length >= 94) {
    d.maf = _round1(_u16be(b[92], b[93]) / 10.0);
  }
  if (b.length >= 99) {
    d.speed = b[98];
  }
  if (b.length >= 101) {
    d.o2Volt2 = _round3((_u16be(b[99], b[100]) * 5.0) / 1024.0);
  }
  if (b.length >= 107) {
    d.lambdaCorr = _round3(_u16be(b[105], b[106]) / 100.0);
  }
  if (b.length >= 109) {
    d.dtcCount = b[108] || 0;
  }

  _computeDerivedMetrics(d);

  if (d.flags) {
    const f24 = b[24] || 0;
    const f25 = b[25] || 0;
    d.flags.fullLoad = (f24 & 0x01) !== 0;
    d.flags.idle = (f24 & 0x02) !== 0;
    d.flags.fuelCut = (f24 & 0x04) !== 0;
    d.flags.o2Ready = (f24 & 0x08) !== 0;
    d.flags.lambda = (f24 & 0x10) !== 0;
    d.flags.knock = (f24 & 0x80) !== 0;
    d.flags.fuelPump = (f25 & 0x04) !== 0;
    d.flags.fan1 = (f25 & 0x08) !== 0;
    d.flags.purgeActive = (f25 & 0x40) !== 0;
    if (b.length >= 65) {
      const f64 = b[64] || 0;
      d.flags.acAllowed = (f64 & 0x20) !== 0;
      d.flags.mil = (f64 & 0x40) !== 0;
    }
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Парсер АЦП Микас 12.3 (`21 F0` -> `61 F0`, Big-Endian каналы `* 5 / 1024`;
 * при получении `61 E2` / `61 03` делегирует в `parseMikas103FrameAdc`).
 */
export function parseMikas123FrameAdc(
  rawResp: string,
  options: MikasParseOptions | null = null
): TelemetryData | null {
  const b = _extractPayload(rawResp, 0x61, Boolean(options?.requireHeadered));
  if (!b || b.length < 10) return null;
  if (b[1] === 0xe2 || b[1] === 0x03) {
    return parseMikas103FrameAdc(rawResp, options);
  }
  if (b[1] !== 0xf0) return null;

  const d = options?.target || BaseProtocol.createEmptyData();
  d.adc.temp = _round3((_u16be(b[2], b[3]) * 5.0) / 1024.0);
  d.adc.tps = _round3((_u16be(b[4], b[5]) * 5.0) / 1024.0);
  d.adc.maf = _round3((_u16be(b[6], b[7]) * 5.0) / 1024.0);
  d.adc.airTemp = _round3((_u16be(b[8], b[9]) * 5.0) / 1024.0);
  d.adc.o2 = b.length >= 12 ? _round3((_u16be(b[10], b[11]) * 5.0) / 1024.0) : 0;
  d.adc.o2_2 = b.length >= 14 ? _round3((_u16be(b[12], b[13]) * 5.0) / 1024.0) : null;
  d.adc.volt =
    b.length >= 16 ? _round2((_u16be(b[14], b[15]) * 20.0) / 1024.0) : Math.max(d.voltage, 0);
  d.adc.o2Resist1 = null;
  d.adc.o2Resist2 = null;
  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;
  d.timestamp = Date.now();
  return d;
}
