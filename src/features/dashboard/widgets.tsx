/**
 * Диспетчер виджетов приборной панели (стандартные, дополнительные и custom:* PID).
 */

import { type Signal, useComputed } from '@preact/signals';
import { resolveValueMapLabel, UnitConverter } from '../../core/formula-engine';
import {
  addAdapt,
  altitudeFactor,
  ambientTemp,
  baroKpa,
  boostKpa,
  calcLoad,
  customSensors,
  cycleAir,
  dutyCycle,
  enginePower,
  engineTorque,
  frlLoad,
  fuelAvg100,
  fuelInst100,
  fuelLevel,
  fuelPressureKpa,
  fuelRate,
  iacSteps,
  injTime,
  intakeTemp,
  knockVolt,
  lambdaCorr,
  ltft,
  maf,
  mapKpa,
  multAdapt,
  o2Volt,
  o2Volt2,
  oilTemp,
  peakRpm,
  purgeRate,
  roughRoad,
  rpm,
  spark,
  sparkRetard,
  speed,
  stft,
  targetLambda,
  telemetryData,
  temp,
  throttle,
  tripDistanceKm,
  tripFuelLiters,
  voltage
} from '../../state/telemetry';
import type { DashboardWidgetMeta } from './catalog';
import { LoggerCardWidget } from './LoggerCardWidget';
import type { DashboardLoggerHost } from './logger-store';
import {
  AddAdaptWidget,
  DutyWidget,
  IntakeTempWidget,
  MafWidget,
  MultAdaptWidget,
  O2Volt2Widget,
  RoughRoadWidget,
  SimpleTile,
  VoltageWidget
} from './metric-widgets';
import { getWidgetMeta, unitPrefs } from './store';
import {
  EcuFlagsWidget,
  HeroGaugesWidget,
  MisfiresWidget,
  OscTileWidget,
  SparkWidget,
  TempWidget
} from './widget-specials';

const GRANULAR_TELEMETRY_SIGNALS: Readonly<Record<string, Signal<number>>> = Object.freeze({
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
  engineTorque
});

function ExtraOrCustomWidget({ meta }: { meta: DashboardWidgetMeta }) {
  const prefs = unitPrefs.value;
  const readsCustomSensor = Boolean(meta.isCustom || meta.isExtendedObd);
  const rawValSignal = useComputed<unknown>(() => {
    if (readsCustomSensor) {
      return meta.customId ? customSensors.value[meta.customId] : undefined;
    }
    if (meta.field) {
      const granularSig = GRANULAR_TELEMETRY_SIGNALS[meta.field];
      return granularSig
        ? granularSig.value
        : (telemetryData.value as unknown as Record<string, unknown>)[meta.field];
    }
    return undefined;
  });
  const rawVal = rawValSignal.value;

  const baseUnit = meta.unit || '';
  const baseDec = Number.isFinite(meta.decimals) ? Number(meta.decimals) : 2;
  let dispUnit = baseUnit ? UnitConverter.getDisplayUnit(baseUnit, prefs) : '';
  let text = readsCustomSensor ? '—' : (0).toFixed(baseDec);
  let isTextValue = false;

  if (rawVal !== undefined && rawVal !== null) {
    const rawNum = Number(rawVal);
    const mappedLabel =
      meta.valueMap && Number.isFinite(rawNum) ? resolveValueMapLabel(rawNum, meta.valueMap) : null;
    if (mappedLabel !== null) {
      text = mappedLabel;
      dispUnit = '';
      isTextValue = true;
    } else {
      let num = rawNum;
      let dec = baseDec;
      if (Number.isFinite(num) && baseUnit) {
        num = Number(UnitConverter.convertForDisplay(num, baseUnit, prefs));
        dec = UnitConverter.getDisplayDecimals(baseUnit, baseDec, prefs);
      }
      text = Number.isFinite(num) ? num.toFixed(dec) : '—';
    }
  }

  return (
    <SimpleTile
      label={meta.title}
      id={
        meta.isCustom
          ? `val_custom_${meta.customId}`
          : meta.isExtendedObd
            ? `val_obd_${meta.customId}`
            : `val_${meta.id}`
      }
      value={text}
      unit={dispUnit}
      isTextValue={isTextValue}
    />
  );
}

export interface DashboardWidgetContentProps {
  widgetId: string;
  loggerHost: DashboardLoggerHost;
}

export function DashboardWidgetContent({ widgetId, loggerHost }: DashboardWidgetContentProps) {
  switch (widgetId) {
    case 'hero-gauges':
      return <HeroGaugesWidget />;
    case 'misfires':
      return <MisfiresWidget />;
    case 'maf':
      return <MafWidget />;
    case 'cycle-air':
      return (
        <SimpleTile
          label="Цикловой воздух (ЦРВ)"
          id="valCycleAir"
          value={cycleAir.value.toFixed(1)}
          unit="мг/такт"
          featured
        />
      );
    case 'inj-time':
      return (
        <SimpleTile
          label="Время впрыска"
          id="valInjTime"
          value={injTime.value.toFixed(2)}
          unit="мс"
        />
      );
    case 'duty':
      return <DutyWidget />;
    case 'mult-adapt':
      return <MultAdaptWidget />;
    case 'add-adapt':
      return <AddAdaptWidget />;
    case 'spark':
      return <SparkWidget />;
    case 'throttle':
      return (
        <SimpleTile
          label="Дроссельная заслонка"
          id="valThrottle"
          value={throttle.value.toFixed(1)}
          unit="%"
        />
      );
    case 'temp':
      return <TempWidget />;
    case 'intake-temp':
      return <IntakeTempWidget />;
    case 'voltage':
      return <VoltageWidget />;
    case 'rough-road':
      return <RoughRoadWidget />;
    case 'fuel-rate':
      return (
        <SimpleTile
          label="Часовой расход"
          id="valFuelRate"
          value={fuelRate.value.toFixed(2)}
          unit="л/ч"
        />
      );
    case 'iac':
      return (
        <SimpleTile label="Положение РХХ" id="valIac" value={String(iacSteps.value)} unit="шагов" />
      );
    case 'frl-load':
      return (
        <SimpleTile
          label="Абсолютная нагрузка"
          id="valFrlLoad"
          value={frlLoad.value.toFixed(1)}
          unit="%"
        />
      );
    case 'calc-load':
      return (
        <SimpleTile
          label="Расчётная нагрузка"
          id="valCalcLoad"
          value={calcLoad.value.toFixed(1)}
          unit="%"
        />
      );
    case 'o2-volt':
      return <OscTileWidget />;
    case 'o2-volt2':
      return <O2Volt2Widget />;
    case 'lambda-corr':
      return (
        <SimpleTile
          label="Коррекция впрыска (FR)"
          id="valLambdaCorr"
          value={lambdaCorr.value.toFixed(3)}
          unit="множитель"
        />
      );
    case 'target-lambda':
      return (
        <SimpleTile
          label="Целевая смесь (λ)"
          id="valTargetLambda"
          value={targetLambda.value.toFixed(3)}
          unit="λ"
        />
      );
    case 'purge-rate':
      return (
        <SimpleTile
          label="Продувка адсорбера"
          id="valPurgeRate"
          value={purgeRate.value.toFixed(1)}
          unit="%"
        />
      );
    case 'altitude':
      return (
        <SimpleTile
          label="Высотная коррекция"
          id="valAltitude"
          value={altitudeFactor.value.toFixed(3)}
          unit="множитель"
        />
      );
    case 'ecu-flags':
      return <EcuFlagsWidget />;
    case 'logger-card':
      return <LoggerCardWidget host={loggerHost} />;
    default: {
      const meta = getWidgetMeta(widgetId);
      if (meta) return <ExtraOrCustomWidget meta={meta} />;
      return <SimpleTile label={widgetId} value="—" />;
    }
  }
}
