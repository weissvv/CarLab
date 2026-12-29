/**
 * Сложные виджеты приборной панели CarLab:
 *  - HeroGaugesWidget (Спидометр и Тахометр)
 *  - MisfiresWidget (Пропуски зажигания по 4 цилиндрам)
 *  - SparkWidget (УОЗ / Отскок детонации)
 *  - TempWidget (Температура ОЖ со шкалой)
 *  - OscTileWidget (Мини-плитка живого осциллографа)
 *  - EcuFlagsWidget (Режимы и флаги ЭБУ)
 */

import { UnitConverter } from '../../core/formula-engine';
import { estimateGear } from '../../core/session-polling';
import {
  ecuFlags,
  isEngineRunning,
  misfires,
  peakRpm,
  rpm,
  spark,
  sparkRetard,
  speed,
  temp,
  throttle
} from '../../state/telemetry';
import { flagsLayout, getSupportedFlagsCatalog, openFlagsModal } from './flags-store';
import { OscilloscopeCanvas } from './OscilloscopeCanvas';
import { oscEngine } from './osc-engine';
import {
  activeProfileGroup,
  getActiveProtocolRef,
  isEditMode,
  protocolContextSeq,
  unitPrefs
} from './store';

export function HeroGaugesWidget() {
  const r = rpm.value;
  const peak = peakRpm.value;
  const spd = speed.value;
  const thr = throttle.value;
  const rpmRatio = Math.min(1, Math.max(0, r / 6800));
  const gear = estimateGear(r, spd);
  const rpmCardClass =
    r >= 5200
      ? 'glass-card hero-card rpm-zone-redline'
      : r >= 2800
        ? 'glass-card hero-card rpm-zone-power'
        : 'glass-card hero-card';

  return (
    <div class="hero-grid">
      <div class={rpmCardClass} id="heroCardRpm">
        <div class="card-top-row">
          <span class="micro-header">Обороты</span>
          <span class="peak-badge" id="valPeakRpm">
            Пик: {peak}
          </span>
        </div>
        <div class="hero-digital-row">
          <span class="hero-value" id="valRpm">
            {r}
          </span>
          <span class="hero-unit">об/мин</span>
        </div>
        <div class="glass-progress-track">
          <div
            class="glass-progress-bar"
            id="barRpm"
            style={{ transform: `scaleX(${rpmRatio})` }}
          />
        </div>
      </div>

      <div class="glass-card hero-card">
        <div class="card-top-row">
          <span class="micro-header">Скорость</span>
          <span class="gear-badge" id="valGearAux">
            {gear === 'нейтраль' ? 'Нейтраль' : `Передача: ${gear}`}
          </span>
        </div>
        <div class="hero-digital-row">
          <span class="hero-value" id="valSpeed">
            {spd}
          </span>
          <span class="hero-unit">км/ч</span>
        </div>
        <div class="hero-subtext">
          <span>
            Дроссель: <strong id="valThrottleSub">{thr.toFixed(1)}%</strong>
          </span>
        </div>
      </div>
    </div>
  );
}

export function MisfiresWidget() {
  const mis = misfires.value;
  const cycleTotal = mis.total !== undefined ? mis.total : mis.cycle;

  return (
    <div class="glass-card">
      <div class="panel-header">
        <div>
          <h2 class="panel-heading">Пропуски зажигания</h2>
        </div>
      </div>
      <div class="cyl-matrix">
        <div class="cyl-tile">
          <span class="cyl-lbl">Цилиндр 1</span>
          <span class={mis.cyl1 > 0 ? 'cyl-val has-misfires' : 'cyl-val'} id="misCyl1">
            {mis.cyl1}
          </span>
        </div>
        <div class="cyl-tile">
          <span class="cyl-lbl">Цилиндр 2</span>
          <span class={mis.cyl2 > 0 ? 'cyl-val has-misfires' : 'cyl-val'} id="misCyl2">
            {mis.cyl2}
          </span>
        </div>
        <div class="cyl-tile">
          <span class="cyl-lbl">Цилиндр 3</span>
          <span class={mis.cyl3 > 0 ? 'cyl-val has-misfires' : 'cyl-val'} id="misCyl3">
            {mis.cyl3}
          </span>
        </div>
        <div class="cyl-tile">
          <span class="cyl-lbl">Цилиндр 4</span>
          <span class={mis.cyl4 > 0 ? 'cyl-val has-misfires' : 'cyl-val'} id="misCyl4">
            {mis.cyl4}
          </span>
        </div>
      </div>
      <div class="misfire-cycle-summary">
        <span>Влияет на катализатор:</span>
        <span
          class="mono-badge"
          id="misCycle"
          title="Суммарный счётчик пропусков зажигания, влияющих на катализатор"
        >
          {cycleTotal}
        </span>
      </div>
    </div>
  );
}

export function SparkWidget() {
  const spk = spark.value;
  const ret = sparkRetard.value;
  const isKnock = Math.abs(ret) > 0.05;

  return (
    <div
      class={isKnock ? 'glass-card metric-tile alert-knock' : 'glass-card metric-tile'}
      id="cardSpark"
    >
      <span class="tile-label">УОЗ / Отскок (детонация)</span>
      <div class="spark-split-grid">
        <div class="spark-split-col">
          <span class="spark-sub-label">УОЗ</span>
          <span class="tile-num-split" id="valSpark">
            {spk.toFixed(1)}°
          </span>
        </div>
        <div class="spark-split-divider" />
        <div class="spark-split-col">
          <span class="spark-sub-label">Отскок</span>
          <span class={isKnock ? 'tile-num-split active-knock' : 'tile-num-split'} id="valRetard">
            {isKnock ? `-${Math.abs(ret).toFixed(1)}°` : '0.0°'}
          </span>
        </div>
      </div>
    </div>
  );
}

export function TempWidget() {
  const t = temp.value;
  const running = isEngineRunning.value;
  const prefs = unitPrefs.value;
  const dispVal = Number(UnitConverter.convertForDisplay(t, '°C', prefs));
  const dispDec = UnitConverter.getDisplayDecimals('°C', 0, prefs);
  const dispUnit = UnitConverter.getDisplayUnit('°C', prefs);
  const tempCol =
    t >= 103
      ? 'var(--apple-rose)'
      : t >= 97
        ? 'var(--apple-amber)'
        : t < 60 && running
          ? '#64D2FF'
          : 'var(--text-primary)';
  const tempRatio = Math.max(0, Math.min(1, t / 115));
  const barBg =
    t >= 103
      ? 'var(--apple-rose)'
      : t >= 96
        ? 'var(--apple-amber)'
        : t < 60
          ? 'linear-gradient(90deg, #64D2FF, var(--apple-blue))'
          : 'linear-gradient(90deg, var(--apple-blue), var(--apple-green))';

  return (
    <div class="glass-card metric-tile">
      <span class="tile-label">Температура ОЖ</span>
      <div class="tile-val-wrap">
        <span class="tile-num" id="valTemp" style={{ color: tempCol }}>
          {Number.isFinite(dispVal) ? dispVal.toFixed(dispDec) : '0'}
        </span>
        <span class="tile-unit" id="unitTemp">
          {dispUnit}
        </span>
      </div>
      <div class="mini-glass-track">
        <div
          class="mini-glass-bar"
          id="barTemp"
          style={{ transform: `scaleX(${tempRatio})`, background: barBg }}
        />
      </div>
    </div>
  );
}

function OscTileValueBadge({ displayUnit }: { displayUnit: string }) {
  const hud = oscEngine.hudSignal.value;
  return (
    <div class="o2-mini-val-badge">
      <span
        class="tile-num-mini"
        id="valO2Volt"
        style={hud.tileColor ? { color: hud.tileColor } : undefined}
      >
        {hud.curr}
      </span>
      <span class="tile-unit-mini" id="unitOscTile">
        {displayUnit}
      </span>
    </div>
  );
}

export function OscTileWidget() {
  const channels = oscEngine.channelsSignal.value;
  const activeChannelId = oscEngine.activeChannelIdSignal.value;
  const _unitVer = oscEngine.unitVersionSignal.value;
  void _unitVer;

  const ch = oscEngine.getActiveChannel();
  const displayUnit = oscEngine.getDisplayUnit(ch);
  const entries = Object.entries(channels);

  return (
    <div class="glass-card metric-tile o2-oscilloscope-tile">
      <div class="o2-tile-header">
        <div class="osc-tile-title-group">
          <select
            id="oscWidgetChannelSelect"
            class="osc-tile-channel-select"
            title="Выбрать датчик для графика"
            aria-label="Выбор датчика графика"
            value={activeChannelId}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              e.stopPropagation();
              oscEngine.setChannel(e.currentTarget.value);
            }}
          >
            {entries.map(([id, item]) => (
              <option key={id} value={id}>
                {item.shortTitle || item.title}
              </option>
            ))}
          </select>
          <button
            id="btnOpenOscModalFromTile"
            class="osc-tile-expand-btn"
            type="button"
            title="Развернуть график на весь экран"
            aria-label="Открыть график на весь экран"
            onClick={(e) => {
              e.stopPropagation();
              if (!isEditMode.value) oscEngine.openModal();
            }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9" />
              <path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9" />
              <path d="M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15" />
              <path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" />
            </svg>
          </button>
        </div>
        <OscTileValueBadge displayUnit={displayUnit} />
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: контейнер холста осциллографа с фиксированной flex-геометрией */}
      <div
        class="o2-canvas-wrap"
        role="button"
        tabIndex={0}
        onClick={() => {
          if (!isEditMode.value) oscEngine.openModal();
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !isEditMode.value) {
            e.preventDefault();
            oscEngine.openModal();
          }
        }}
      >
        <OscilloscopeCanvas variant="tile" id="canvasO2" className="o2-canvas" />
      </div>
    </div>
  );
}

export function EcuFlagsWidget() {
  const group = activeProfileGroup.value;
  void protocolContextSeq.value;
  const protocol = getActiveProtocolRef();
  const layout = flagsLayout.value;
  const flags = ecuFlags.value;
  const catalogMap = new Map(getSupportedFlagsCatalog(group, protocol).map((f) => [f.id, f]));
  const enabled = layout.filter((x) => x.enabled && catalogMap.has(x.id));

  return (
    <div class="glass-card flags-container">
      <div class="flags-header-row">
        <span class="micro-header">Режимы работы двигателя</span>
        <button
          id="btnEditFlags"
          class="flags-edit-btn"
          type="button"
          title="Порядок и состав индикаторов"
          onClick={(e) => {
            e.stopPropagation();
            openFlagsModal();
          }}
        >
          Настроить
        </button>
      </div>
      <div class="glass-chips-grid">
        {enabled.length === 0 ? (
          <div class="flags-empty-hint">
            Все индикаторы скрыты. Нажмите «Настроить», чтобы вернуть нужные.
          </div>
        ) : (
          enabled.map((item) => {
            const meta = catalogMap.get(item.id);
            if (!meta) return null;
            const isActive =
              meta.flagKey === 'ac'
                ? Boolean(flags.acRequest || flags.acAllowed)
                : Boolean(flags[meta.flagKey]);
            const cls = ['glass-chip', meta.alert ? 'chip-alert' : '', isActive ? 'active' : '']
              .filter(Boolean)
              .join(' ');
            return (
              <div class={cls} id={meta.id} key={meta.id}>
                <span class="chip-beacon" />
                <span>{meta.label}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
