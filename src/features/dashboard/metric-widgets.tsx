/**
 * Цветные и единично-конвертируемые плитки метрик приборной панели.
 */

import { UnitConverter } from '../../core/formula-engine';
import {
  addAdapt,
  dutyCycle,
  intakeTemp,
  isEngineRunning,
  isEuro2Mode,
  isFuelCutActive,
  maf,
  multAdapt,
  o2Volt2,
  roughRoad,
  voltage
} from '../../state/telemetry';
import { unitPrefs } from './store';

export function SimpleTile({
  label,
  id,
  value,
  unit,
  color,
  featured,
  isTextValue
}: {
  label: string;
  id?: string;
  value: string;
  unit?: string;
  color?: string;
  featured?: boolean;
  isTextValue?: boolean;
}) {
  return (
    <div class={featured ? 'glass-card metric-tile tile-featured' : 'glass-card metric-tile'}>
      <span class="tile-label">{label}</span>
      <div class="tile-val-wrap">
        <span
          class={isTextValue ? 'tile-num tile-num-text' : 'tile-num'}
          id={id}
          style={color ? { color } : undefined}
        >
          {value}
        </span>
        {unit !== undefined && unit !== '' && <span class="tile-unit">{unit}</span>}
      </div>
    </div>
  );
}

export function MafWidget() {
  const prefs = unitPrefs.value;
  const val = Number(UnitConverter.convertForDisplay(maf.value, 'кг/ч', prefs));
  const dec = UnitConverter.getDisplayDecimals('кг/ч', 1, prefs);
  const unit = UnitConverter.getDisplayUnit('кг/ч', prefs);
  return (
    <div class="glass-card metric-tile">
      <span class="tile-label">Расход воздуха</span>
      <div class="tile-val-wrap">
        <span class="tile-num" id="valMaf">
          {Number.isFinite(val) ? val.toFixed(dec) : '0.0'}
        </span>
        <span class="tile-unit" id="unitMaf">
          {unit}
        </span>
      </div>
    </div>
  );
}

export function IntakeTempWidget() {
  const raw = intakeTemp.value;
  const prefs = unitPrefs.value;
  const val = Number(UnitConverter.convertForDisplay(raw, '°C', prefs));
  const dec = UnitConverter.getDisplayDecimals('°C', 1, prefs);
  const unit = UnitConverter.getDisplayUnit('°C', prefs);
  const col =
    raw >= 75
      ? 'var(--apple-rose)'
      : raw >= 55
        ? 'var(--apple-amber)'
        : raw < -25
          ? '#64D2FF'
          : 'var(--text-primary)';
  return (
    <div class="glass-card metric-tile">
      <span class="tile-label">Температура воздуха</span>
      <div class="tile-val-wrap">
        <span class="tile-num" id="valIntakeTemp" style={{ color: col }}>
          {Number.isFinite(val) ? val.toFixed(dec) : '0.0'}
        </span>
        <span class="tile-unit" id="unitIntakeTemp">
          {unit}
        </span>
      </div>
    </div>
  );
}

export function VoltageWidget() {
  const v = voltage.value;
  const running = isEngineRunning.value;
  const col = running
    ? v >= 13.8 && v <= 14.7
      ? 'var(--apple-green)'
      : v < 13.2 || v > 14.8
        ? 'var(--apple-rose)'
        : 'var(--apple-amber)'
    : v >= 12.2
      ? 'var(--text-primary)'
      : 'var(--apple-amber)';
  return (
    <SimpleTile label="Бортовая сеть" id="valVoltage" value={v.toFixed(1)} unit="В" color={col} />
  );
}

export function DutyWidget() {
  const d = dutyCycle.value;
  const col =
    d >= 85 ? 'var(--apple-rose)' : d >= 70 ? 'var(--apple-amber)' : 'var(--text-primary)';
  return (
    <SimpleTile
      label="Загрузка форсунок"
      id="valDuty"
      value={`${d.toFixed(1)}%`}
      unit="нагрузка"
      color={col}
      featured
    />
  );
}

export function MultAdaptWidget() {
  const v = multAdapt.value;
  const col =
    v >= 0.95 && v <= 1.05
      ? 'var(--apple-green)'
      : v >= 0.88 && v <= 1.12
        ? 'var(--apple-amber)'
        : 'var(--apple-rose)';
  return (
    <SimpleTile
      label="Коррекция (нагрузка)"
      id="valMultAdapt"
      value={v.toFixed(3)}
      unit="множитель"
      color={col}
    />
  );
}

export function AddAdaptWidget() {
  const v = addAdapt.value;
  const sign = v > 0 ? '+' : '';
  const absV = Math.abs(v);
  const col =
    absV <= 3.0 ? 'var(--apple-green)' : absV <= 7.0 ? 'var(--apple-amber)' : 'var(--apple-rose)';
  return (
    <SimpleTile
      label="Коррекция (холостые)"
      id="valAddAdapt"
      value={`${sign}${v.toFixed(2)}%`}
      unit="смещение"
      color={col}
    />
  );
}

export function RoughRoadWidget() {
  const gVal = roughRoad.value;
  const sign = gVal > 0 ? '+' : '';
  const col = Math.abs(gVal) >= 0.5 ? 'var(--apple-amber)' : 'var(--text-primary)';
  return (
    <SimpleTile
      label="Неровная дорога"
      id="valRoughRoad"
      value={`${sign}${gVal.toFixed(2)}g`}
      unit="тряска"
      color={col}
    />
  );
}

export function O2Volt2Widget() {
  const v = o2Volt2.value;
  const isStopped = !isEngineRunning.value;
  const isFuelCutLow = Boolean(isFuelCutActive.value && v < 0.05);
  const col =
    isEuro2Mode.value || isStopped || isFuelCutLow
      ? 'var(--text-tertiary)'
      : v < 0.05 || v > 0.95
        ? 'var(--apple-rose)'
        : v >= 0.55 && v <= 0.78
          ? 'var(--apple-green)'
          : v >= 0.4 && v < 0.55
            ? 'var(--apple-amber)'
            : 'var(--text-primary)';
  return (
    <SimpleTile
      label="Датчик кислорода 2"
      id="valO2Volt2"
      value={v.toFixed(3)}
      unit="В"
      color={col}
    />
  );
}
