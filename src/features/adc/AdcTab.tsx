/**
 * Вкладка «Проверка датчиков (АЦП)»: 11 каналов АЦП поверх evaluateAdcHealth
 * и модалка справочника заводских допусков.
 */

import type { AdcProfileKind } from '../../core/adc-evaluator';
import { activeProfile, activeTab, connectionState } from '../../state/session';
import {
  adcAirTemp,
  adcHealth,
  adcMaf,
  adcO2,
  adcO2_2,
  adcO2Resist1,
  adcO2Resist2,
  adcRoughRoad,
  adcRoughRoadG,
  adcTemp,
  adcTps,
  adcValvePurge,
  adcVolt,
  customSensors,
  hasAdcFrame
} from '../../state/telemetry';
import { AdcReferenceModal } from './AdcReferenceModal';
import {
  ADC_CHANNELS,
  type AdcChannelKey,
  type AdcChannelMeta,
  CNG_ADC_CHANNELS,
  EXTENDED_ADC_CHANNELS,
  type ExtendedAdcChannelMeta,
  formatAdcChannelValue,
  formatExtendedAdcValue
} from './channels';
import { type AdcHost, adcPendingAwaitingFrame, openAdcReferenceModal, supportsAdc } from './store';

export interface AdcTabProps {
  host: AdcHost;
}

function getChannelSignalValue(key: AdcChannelKey): number | null {
  switch (key) {
    case 'maf':
      return adcMaf.value;
    case 'tps':
      return adcTps.value;
    case 'volt':
      return adcVolt.value;
    case 'temp':
      return adcTemp.value;
    case 'airTemp':
      return adcAirTemp.value;
    case 'o2':
      return adcO2.value;
    case 'o2_2':
      return adcO2_2.value;
    case 'roughRoad':
      return adcRoughRoad.value;
    case 'o2Resist1':
      return adcO2Resist1.value;
    case 'o2Resist2':
      return adcO2Resist2.value;
    case 'valvePurge':
      return adcValvePurge.value;
  }
}

interface AdcChannelRowProps {
  meta: AdcChannelMeta;
  adcProfile: AdcProfileKind;
  hasFrame: boolean;
  awaitingFrame: boolean;
}

function getEffectiveChannelTitle(meta: AdcChannelMeta, adcProfile: AdcProfileKind): string {
  if (adcProfile === 'vaz_can_map') {
    if (meta.key === 'maf') return 'ДАД — давление во впуске';
    if (meta.key === 'tps') return 'ДПДЗ — электронный дроссель';
  } else if (adcProfile === 'vaz_can_freq_maf') {
    if (meta.key === 'maf') return 'ДМРВ — период сигнала';
    if (meta.key === 'tps') return 'ДПДЗ — электронный дроссель';
  } else if (adcProfile === 'vaz_can_uds') {
    if (meta.key === 'maf') return 'ДМРВ — расход воздуха';
    if (meta.key === 'tps') return 'ДПДЗ — электронный дроссель';
  } else if (adcProfile === 'vaz_r83') {
    if (meta.key === 'o2') return 'Потенциометр СО (R83)';
  }
  return meta.title;
}

function getEffectiveIdleValue(meta: AdcChannelMeta, adcProfile: AdcProfileKind): string {
  if (meta.key === 'maf' && adcProfile === 'vaz_can_freq_maf') {
    return '0.0 мкс';
  }
  return meta.idleValue;
}

function getEffectiveIdleDesc(
  meta: AdcChannelMeta,
  adcProfile: AdcProfileKind,
  awaitingFrame: boolean
): string {
  if (meta.key === 'maf') {
    if (adcProfile === 'vaz_can_freq_maf') {
      return awaitingFrame
        ? 'Частотный ДМРВ: рабочий диапазон ~200–1200\u00A0мкс'
        : 'Период частотного ДМРВ: покой ~500–1050\u00A0мкс, ХХ ~350–650\u00A0мкс';
    }
    if (adcProfile === 'vaz_can_map') {
      return awaitingFrame
        ? 'Рабочий диапазон ДАД: 0.25–4.75\u00A0В'
        : 'Атмосферное давление (покой): 3.20–4.60\u00A0В';
    }
    if (adcProfile === 'vaz_can_uds') {
      return awaitingFrame
        ? 'Ожидание показаний датчика воздуха'
        : 'Рабочий диапазон сигнала датчика воздуха: 0.25–4.90\u00A0В';
    }
  } else if (
    meta.key === 'tps' &&
    (adcProfile === 'vaz_can_map' ||
      adcProfile === 'vaz_can_freq_maf' ||
      adcProfile === 'vaz_can_uds')
  ) {
    return awaitingFrame
      ? 'Электронный дроссель (e-gas): 0.25–4.75\u00A0В'
      : 'Датчик электронного дросселя (рабочий диапазон: 0.25–4.75\u00A0В)';
  } else if (meta.key === 'o2' && adcProfile === 'vaz_r83') {
    return awaitingFrame
      ? 'Рабочий диапазон потенциометра СО: 0.50–4.50\u00A0В'
      : 'Потенциометр СО R83 (0.50–4.50\u00A0В)';
  }
  return awaitingFrame ? meta.pendingDesc : meta.idleDesc;
}

function formatAdcValueForProfile(
  meta: AdcChannelMeta,
  value: number | null,
  adcProfile: AdcProfileKind
): string {
  if (meta.key === 'maf' && adcProfile === 'vaz_can_freq_maf') {
    if (value === null || !Number.isFinite(value)) return '—';
    return `${value.toFixed(1)} мкс`;
  }
  return formatAdcChannelValue(meta, value);
}

function AdcChannelRow({ meta, adcProfile, hasFrame, awaitingFrame }: AdcChannelRowProps) {
  const health = adcHealth.value;
  const ch = hasFrame && health ? health.channels[meta.key] : null;
  const rawValue = getChannelSignalValue(meta.key);
  const roughRoadGVal = meta.key === 'roughRoad' ? adcRoughRoadG.value : null;

  let displayValue: string;
  if (ch) {
    displayValue = formatAdcValueForProfile(meta, ch.value, adcProfile);
  } else if (hasFrame) {
    displayValue = formatAdcValueForProfile(meta, rawValue, adcProfile);
  } else if (awaitingFrame) {
    displayValue = '—';
  } else {
    displayValue = getEffectiveIdleValue(meta, adcProfile);
  }

  let badgeStatus = 'neutral';
  let badgeText = 'Ожидание';
  let descText = getEffectiveIdleDesc(meta, adcProfile, awaitingFrame);
  let barRatio = 0;
  let barFillClass = 'fill-info';
  let valueColor: string | undefined;

  if (ch) {
    badgeStatus = ch.status;
    badgeText = ch.badgeText;
    descText = ch.descText;
    barRatio = ch.barRatio;
    barFillClass = ch.barFillClass;
    valueColor = ch.color;
  }

  if (
    meta.key === 'roughRoad' &&
    hasFrame &&
    roughRoadGVal !== null &&
    Number.isFinite(roughRoadGVal)
  ) {
    const sign = roughRoadGVal > 0 ? '+' : '';
    descText = `${descText} • ускорение: ${sign}${roughRoadGVal.toFixed(2)}\u00A0g`;
  }

  const rowClasses = ['adc-row-glass', meta.highlight ? 'highlight-row' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div class={rowClasses} id={meta.rowId}>
      <div class="adc-info">
        <div class="adc-title-line">
          <strong>{getEffectiveChannelTitle(meta, adcProfile)}</strong>
          <span class={`badge-health badge-health-${badgeStatus}`} id={meta.healthId}>
            <span class="badge-dot" />
            {badgeText}
          </span>
        </div>
        <span class="adc-subtext" id={meta.descId}>
          {descText}
        </span>
      </div>
      <div class="adc-val-wrap">
        <span
          class="adc-number"
          id={meta.valId}
          style={valueColor ? { color: valueColor } : undefined}
        >
          {displayValue}
        </span>
        <div class="adc-mini-track" aria-hidden="true">
          <div
            class={`adc-mini-fill ${barFillClass}`}
            id={meta.barId}
            style={{ transform: `scaleX(${barRatio.toFixed(3)})` }}
          />
        </div>
      </div>
    </div>
  );
}

function ExtendedAdcRow({ meta, value }: { meta: ExtendedAdcChannelMeta; value: number }) {
  const isFlag = meta.unit === 'flag';
  const ratio = isFlag
    ? value !== 0
      ? 1
      : 0
    : Math.max(0, Math.min(1, value / Math.max(meta.maxScale, 0.001)));
  const badgeStatus = isFlag ? (value !== 0 ? 'ok' : 'neutral') : 'info';
  const badgeText = isFlag ? (value !== 0 ? 'Активен' : 'Неактивен') : 'Сигнал';

  return (
    <div class="adc-row-glass" id={`rowExtAdc_${meta.key}`}>
      <div class="adc-info">
        <div class="adc-title-line">
          <strong>{meta.title}</strong>
          <span class={`badge-health badge-health-${badgeStatus}`}>
            <span class="badge-dot" />
            {badgeText}
          </span>
        </div>
        <span class="adc-subtext">{meta.desc}</span>
      </div>
      <div class="adc-val-wrap">
        <span class="adc-number">{formatExtendedAdcValue(meta, value)}</span>
        <div class="adc-mini-track" aria-hidden="true">
          <div
            class={`adc-mini-fill ${isFlag && value !== 0 ? 'fill-ok' : 'fill-info'}`}
            style={{ transform: `scaleX(${ratio.toFixed(3)})` }}
          />
        </div>
      </div>
    </div>
  );
}

function AdcTabContent({ host }: AdcTabProps) {
  const canReadAdc = supportsAdc.value;
  const hasFrame = hasAdcFrame.value;
  const awaitingFrame = adcPendingAwaitingFrame.value;
  const health = adcHealth.value;
  const extraSensors = customSensors.value;
  // Подписка на профиль и фазу подключения обновляет заголовки каналов АЦП после автоопределения ЭБУ
  void activeProfile.value;
  void connectionState.value;
  const adcProfile: AdcProfileKind = host.getAdcProfile?.() || 'm73_hfm5';

  const activeExtendedChannels = hasFrame
    ? EXTENDED_ADC_CHANNELS.filter((ch) => Number.isFinite(extraSensors[ch.key]))
    : [];
  const activeCngChannels = hasFrame
    ? CNG_ADC_CHANNELS.filter((ch) => Number.isFinite(extraSensors[ch.key]))
    : [];

  if (!canReadAdc) {
    return (
      <div id="obdAdcNotice" class="glass-card obd-mode-notice">
        <h2 class="panel-heading">Проверка напряжений недоступна для этого авто</h2>
        <p class="panel-sub">
          Прямая проверка напряжений датчиков поддерживается на автомобилях ВАЗ / LADA. Для
          остальных автомобилей доступны паспорт (VIN), стоп-кадр ошибки и поиск блоков.
        </p>
        <div class="obd-notice-actions">
          <button
            class="glass-btn btn-primary-glass btn-compact"
            type="button"
            onClick={() => host.openEcuPassportModal()}
          >
            Паспорт авто / VIN
          </button>
          <button
            class="glass-btn btn-glass-secondary btn-compact"
            type="button"
            onClick={() => host.openVehicleProfileModal()}
          >
            Сменить авто
          </button>
        </div>
      </div>
    );
  }

  const summaryOrbClass =
    hasFrame && health ? health.summary.orbClass : 'adc-status-orb status-orb-neutral';
  const summaryText =
    hasFrame && health
      ? health.summary.text
      : awaitingFrame
        ? 'Ожидание показаний датчиков...'
        : 'Ожидание подключения к автомобилю';
  const countOk = hasFrame && health ? health.summary.countOk : 0;
  const countWarn = hasFrame && health ? health.summary.countWarn : 0;
  const countDanger = hasFrame && health ? health.summary.countDanger : 0;

  return (
    <>
      <div id="m73AdcContent">
        <div class="glass-card adc-overview-card">
          <div class="adc-summary-header">
            <div class="adc-summary-lead">
              <div class={summaryOrbClass} id="adcSummaryOrb" />
              <div>
                <h2 class="panel-heading" style={{ marginBottom: '2px' }}>
                  Напряжения датчиков
                </h2>
                <div class="adc-summary-subtitle" id="adcSummaryText">
                  {summaryText}
                </div>
              </div>
            </div>
            <button
              class="glass-btn btn-glass-secondary btn-compact"
              id="btnOpenAdcRefModal"
              type="button"
              title="Таблица заводских допусков"
              onClick={() => openAdcReferenceModal()}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ marginRight: '4px' }}
                aria-hidden="true"
              >
                <path
                  d="M12 6.5c-2-1.7-5-2.2-8-1.5v13c3-.7 6-.2 8 1.5 2-1.7 5-2.2 8-1.5V5c-3-.7-6-.2-8 1.5Z"
                  fill="currentColor"
                  fillOpacity="0.16"
                />
                <path d="M12 6.5v13" />
                <path
                  d="M6.8 10h2.4M6.8 13.5h2.4M14.8 10h2.4"
                  strokeOpacity="0.7"
                  strokeWidth="1.7"
                />
              </svg>
              <span>Справка</span>
            </button>
          </div>

          <div class="adc-health-counters" id="adcHealthCounters">
            <div class="adc-counter-chip counter-ok">
              <span class="counter-dot" />
              <span id="adcCountOk">{countOk}</span> в норме
            </div>
            <div class="adc-counter-chip counter-warn">
              <span class="counter-dot" />
              <span id="adcCountWarn">{countWarn}</span> внимание
            </div>
            <div class="adc-counter-chip counter-danger">
              <span class="counter-dot" />
              <span id="adcCountDanger">{countDanger}</span> отказ
            </div>
          </div>
        </div>

        <div class="adc-stack-wrap">
          <div class="adc-stack">
            {ADC_CHANNELS.map((meta) => (
              <AdcChannelRow
                key={meta.key}
                meta={meta}
                adcProfile={adcProfile}
                hasFrame={hasFrame}
                awaitingFrame={awaitingFrame}
              />
            ))}
          </div>
        </div>

        {activeExtendedChannels.length > 0 ? (
          <div class="adc-stack-wrap" id="adcExtendedSection" style={{ marginTop: '12px' }}>
            <div class="glass-card" style={{ marginBottom: '8px', padding: '10px 14px' }}>
              <h3 class="panel-heading" style={{ fontSize: '0.95rem', marginBottom: '2px' }}>
                Дополнительные датчики ({ADC_CHANNELS.length + activeExtendedChannels.length} из{' '}
                {ADC_CHANNELS.length + EXTENDED_ADC_CHANNELS.length})
              </h3>
              <div class="adc-summary-subtitle">
                Электронная педаль газа, датчик детонации, кондиционер и концевики педалей
              </div>
            </div>
            <div class="adc-stack">
              {activeExtendedChannels.map((meta) => (
                <ExtendedAdcRow key={meta.key} meta={meta} value={extraSensors[meta.key]} />
              ))}
            </div>
          </div>
        ) : null}

        {activeCngChannels.length > 0 ? (
          <div class="adc-stack-wrap" id="adcCngSection" style={{ marginTop: '12px' }}>
            <div class="glass-card" style={{ marginBottom: '8px', padding: '10px 14px' }}>
              <h3 class="panel-heading" style={{ fontSize: '0.95rem', marginBottom: '2px' }}>
                Датчики заводского ГБО
              </h3>
              <div class="adc-summary-subtitle">
                Датчики давления газа, температуры, уровня топлива и лючка заправки
              </div>
            </div>
            <div class="adc-stack">
              {activeCngChannels.map((meta) => (
                <ExtendedAdcRow key={meta.key} meta={meta} value={extraSensors[meta.key]} />
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <AdcReferenceModal adcProfile={adcProfile} />
    </>
  );
}

export function AdcTab({ host }: AdcTabProps) {
  if (activeTab.value !== 'tab-adc') return null;
  return <AdcTabContent host={host} />;
}
