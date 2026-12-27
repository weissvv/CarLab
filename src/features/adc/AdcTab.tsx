/**
 * Вкладка «Проверка датчиков (АЦП)»: 11 каналов АЦП поверх evaluateAdcHealth,
 * режим Евро-2 и модалка справочника заводских допусков.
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
  adcTemp,
  adcTps,
  adcValvePurge,
  adcVolt,
  customSensors,
  hasAdcFrame,
  isEuro2Mode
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
import {
  type AdcHost,
  adcPendingAwaitingFrame,
  openAdcReferenceModal,
  supportsAdc,
  toggleEuro2Mode
} from './store';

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
  euro2: boolean;
}

function getEffectiveChannelTitle(meta: AdcChannelMeta, adcProfile: AdcProfileKind): string {
  if (adcProfile === 'vaz_can_map') {
    if (meta.key === 'maf') return 'ДАД (MAP)';
    if (meta.key === 'tps') return 'Дроссель (E-Gas)';
  } else if (adcProfile === 'vaz_can_uds') {
    if (meta.key === 'maf') return 'ДМРВ / Воздух';
    if (meta.key === 'tps') return 'Дроссель (E-Gas)';
  }
  return meta.title;
}

function AdcChannelRow({ meta, adcProfile, hasFrame, awaitingFrame, euro2 }: AdcChannelRowProps) {
  const health = adcHealth.value;
  const ch = hasFrame && health ? health.channels[meta.key] : null;
  const rawValue = getChannelSignalValue(meta.key);
  const mutedByEuro2 = Boolean(meta.euro2Muted && euro2);

  let displayValue: string;
  if (ch) {
    displayValue = formatAdcChannelValue(meta, ch.value);
  } else if (hasFrame) {
    displayValue = formatAdcChannelValue(meta, rawValue);
  } else if (awaitingFrame) {
    displayValue = '—';
  } else {
    displayValue = meta.idleValue;
  }

  let badgeStatus = 'neutral';
  let badgeText = 'Ожидание';
  let descText = awaitingFrame ? meta.pendingDesc : meta.idleDesc;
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
  } else if (mutedByEuro2) {
    badgeText = 'Откл. (Евро-2)';
    descText = 'Исключён из оценки (режим Евро-2 без катализатора)';
  }

  const rowClasses = [
    'adc-row-glass',
    meta.highlight ? 'highlight-row' : '',
    mutedByEuro2 ? 'adc-row-muted' : ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div class={rowClasses} id={meta.rowId} hidden={mutedByEuro2}>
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
  const badgeText = isFlag ? (value !== 0 ? 'Активен' : 'Неактивен') : 'Канал АЦП';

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
  const euro2 = isEuro2Mode.value;
  const health = adcHealth.value;
  const extraSensors = customSensors.value;
  // Подписка на профиль и фазу подключения обновляет заголовки каналов АЦП после автоопределения ЭБУ
  const profile = activeProfile.value;
  void connectionState.value;
  const adcProfile: AdcProfileKind = host.getAdcProfile?.() || 'm73_hfm5';
  const isCanAdc =
    typeof host.isCanAdcBus === 'function'
      ? host.isCanAdcBus()
      : profile.protocolCode === '6' &&
        (adcProfile === 'vaz_can_uds' || adcProfile === 'vaz_can_map');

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
          Прямая проверка напряжений датчиков (АЦП) работает на поддерживаемых ЭБУ ВАЗ / LADA
          (Январь 5.1 / 7.2, VS5.1, M1.5.4, MP7.0, М73, Bosch 7.9.7+, М74 / М74 CAN / М75 / М86 /
          ME17.9.7) и ГАЗ / УАЗ / ЗАЗ (Микас 7.6 / 10.3 / 11). Для остальных авто доступны паспорт
          (VIN), стоп-кадр ошибки и сканер блоков.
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
        ? isCanAdc
          ? 'Ожидание кадра АЦП (UDS\u00A022\u00A000\u00A003)...'
          : 'Ожидание кадра АЦП (Кадр\u00A021\u00A003)...'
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
                  Напряжения датчиков (АЦП)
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
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ marginRight: '4px' }}
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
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

          <div class="adc-mode-row">
            <label class="auto-rec-label" for="chkEuro2Mode">
              <input
                type="checkbox"
                id="chkEuro2Mode"
                checked={euro2}
                onChange={(e) => {
                  toggleEuro2Mode((e.currentTarget as HTMLInputElement).checked, host);
                }}
              />
              <span class="switch-slider" />
              <span class="auto-rec-text">Режим Евро-2 (не учитывать ДК2 и его нагреватель)</span>
            </label>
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
                euro2={euro2}
              />
            ))}
          </div>
        </div>

        {activeExtendedChannels.length > 0 ? (
          <div class="adc-stack-wrap" id="adcExtendedSection" style={{ marginTop: '12px' }}>
            <div class="glass-card" style={{ marginBottom: '8px', padding: '10px 14px' }}>
              <h3 class="panel-heading" style={{ fontSize: '0.95rem', marginBottom: '2px' }}>
                Расширенные каналы АЦП ({ADC_CHANNELS.length + activeExtendedChannels.length} из{' '}
                {ADC_CHANNELS.length + EXTENDED_ADC_CHANNELS.length})
              </h3>
              <div class="adc-summary-subtitle">
                E-Gas (ДПДЗ / педаль), фоновый шум ДД, кондиционер и концевики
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
                АЦП заводского ГБО (CNG)
              </h3>
              <div class="adc-summary-subtitle">
                Датчики высокого/низкого давления газа, температуры и уровня (кадр{' '}
                {isCanAdc ? '22\u00A000\u00A004' : '21\u00A009'})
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

      <AdcReferenceModal />
    </>
  );
}

export function AdcTab({ host }: AdcTabProps) {
  if (activeTab.value !== 'tab-adc') return null;
  return <AdcTabContent host={host} />;
}
