/**
 * Интерактивная SVG-схема блока «Электропакет / ЦБКЭ Приора» (bcm_41):
 *  - Блок 1: панель двери водителя (МДВ) — живой монитор 16 кнопок из кадра `21 01`
 *    + запуск ИМ стеклоподъёмников (ПЛ/ПП/ЗЛ/ЗП) и замка прямо со схемы;
 *  - Блок 2: схема кузова Приоры (вид сверху) — кликабельные зоны ИМ поворотников,
 *    ПТФ, плафона, обогрева зеркал, замков дверей, багажника и сирены + концевики.
 */

import type {
  PrioraMdvState,
  VazBodyLiveData,
  VazBodyModule
} from '../../core/protocols/vaz-body-modules';
import { type DtcHost, runBodyModuleActuatorAction } from './store';

export interface PrioraBcmVisualPanelProps {
  host: DtcHost;
  module: VazBodyModule;
  live: VazBodyLiveData | null;
  connected: boolean;
  liveBusy: boolean;
  liveError: string;
  livePollingActive: boolean;
  livePollingPaused: boolean;
  runningAct: string | null;
  onRunActuator?: (actuatorId: string) => unknown;
}

const MDV_BUTTON_KEYS: ReadonlyArray<keyof PrioraMdvState> = [
  'mirrorLeft',
  'mirrorRight',
  'mirrorUp',
  'mirrorDown',
  'mirrorSelectLeft',
  'mirrorSelectRight',
  'winFlUp',
  'winFlDown',
  'winFrUp',
  'winFrDown',
  'winRlUp',
  'winRlDown',
  'winRrUp',
  'winRrDown',
  'centralLock',
  'rearWindowLock'
];

interface WindowRockerSpec {
  id: string;
  label: string;
  x: number;
  y: number;
  upKey: keyof PrioraMdvState;
  downKey: keyof PrioraMdvState;
  upActId: string;
  downActId: string;
}

const WINDOW_ROCKERS: readonly WindowRockerSpec[] = [
  {
    id: 'fl',
    label: 'ПЛ',
    x: 30,
    y: 194,
    upKey: 'winFlUp',
    downKey: 'winFlDown',
    upActId: 'bcm_priora_win_fl_up',
    downActId: 'bcm_priora_win_fl_down'
  },
  {
    id: 'fr',
    label: 'ПП',
    x: 136,
    y: 194,
    upKey: 'winFrUp',
    downKey: 'winFrDown',
    upActId: 'bcm_priora_win_fr_up',
    downActId: 'bcm_priora_win_fr_down'
  },
  {
    id: 'rl',
    label: 'ЗЛ',
    x: 30,
    y: 280,
    upKey: 'winRlUp',
    downKey: 'winRlDown',
    upActId: 'bcm_priora_win_rl_up',
    downActId: 'bcm_priora_win_rl_down'
  },
  {
    id: 'rr',
    label: 'ЗП',
    x: 136,
    y: 280,
    upKey: 'winRrUp',
    downKey: 'winRrDown',
    upActId: 'bcm_priora_win_rr_up',
    downActId: 'bcm_priora_win_rr_down'
  }
];

function countPressedMdvButtons(mdv: PrioraMdvState | undefined): number {
  if (!mdv) return 0;
  let count = 0;
  for (const key of MDV_BUTTON_KEYS) {
    if (mdv[key]) count += 1;
  }
  return count;
}

export function PrioraBcmVisualPanel({
  host,
  module,
  live,
  connected,
  liveBusy,
  liveError,
  livePollingActive,
  livePollingPaused,
  runningAct,
  onRunActuator
}: PrioraBcmVisualPanelProps) {
  const mdv = live?.prioraMdv;
  const voltParam = live?.params.find((p) => p.id === 'bcm_volt');
  const actuatorMap = new Map(module.actuators.map((a) => [a.id, a]));
  const pressedCount = countPressedMdvButtons(mdv);
  const runningAction = runningAct ? actuatorMap.get(runningAct) : undefined;
  const actionsDisabled = !connected || Boolean(runningAct);

  const triggerActuator = (actuatorId: string): void => {
    if (actionsDisabled) return;
    if (!actuatorMap.has(actuatorId)) return;
    if (onRunActuator) {
      void onRunActuator(actuatorId);
    } else {
      void runBodyModuleActuatorAction(host, module.id, actuatorId);
    }
  };

  const handleZoneKeyDown = (e: KeyboardEvent, actuatorId: string): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerActuator(actuatorId);
    }
  };

  const isRunning = (actuatorId: string): boolean => runningAct === actuatorId;

  const zoneClass = (actuatorId: string, extra?: string): string => {
    const running = isRunning(actuatorId);
    const parts = ['priora-svg-zone'];
    if (extra) parts.push(extra);
    if (running) parts.push('is-running');
    if (actionsDisabled && !running) parts.push('is-disabled');
    return parts.join(' ');
  };

  const liveBadgeText = livePollingActive
    ? livePollingPaused
      ? 'Пауза на время ИМ'
      : 'Живой опрос активен'
    : liveBusy
      ? 'Чтение кадра...'
      : live
        ? 'Одиночный снимок'
        : 'Нет данных 21 01';

  const liveBadgeClass = livePollingActive
    ? livePollingPaused
      ? 'priora-status-pill is-warn'
      : 'priora-status-pill is-live'
    : 'priora-status-pill';

  const turnLeftActive = isRunning('bcm_priora_turn_left');
  const turnRightActive = isRunning('bcm_priora_turn_right');
  const fogFrontActive = isRunning('bcm_priora_fog_front');
  const fogRearActive = isRunning('bcm_priora_fog_rear');
  const domeActive = isRunning('bcm_priora_dome_light');
  const mirrorHeatActive = isRunning('bcm_priora_mirror_heat');
  const lockDrvActive = isRunning('bcm_priora_lock_driver');
  const lockPassActive = isRunning('bcm_priora_lock_pass');
  const trunkActive = isRunning('bcm_priora_trunk');
  const sirenActive = isRunning('bcm_priora_siren');

  const driverDoorSub = mdv
    ? mdv.doorDriver
      ? 'ОТКРЫТА'
      : mdv.driverLockUnlocked
        ? 'РАЗБЛОК.'
        : 'ЗАБЛОК.'
    : 'ТЕСТ ИМ';

  const passDoorSub = mdv ? (mdv.doorPass || mdv.doorRear ? 'ОТКРЫТА' : 'ЗАКРЫТЫ') : 'ТЕСТ ИМ';
  const trunkSub = mdv ? (mdv.trunk ? 'ОТКРЫТ' : 'ЗАКРЫТ') : 'ТЕСТ ИМ';

  return (
    <div class="priora-visual-wrap" id="prioraBcmVisualPanel">
      {/* Сводная строка телеметрии и состояния живого опроса */}
      <div class="priora-status-strip">
        <span class={liveBadgeClass}>{liveBadgeText}</span>
        <span class="priora-status-pill">{`Бортсеть: ${voltParam ? voltParam.value : '—'}`}</span>
        <span class={mdv?.ignition ? 'priora-status-pill is-ok' : 'priora-status-pill'}>
          {`Кл. 15: ${mdv ? (mdv.ignition ? 'Вкл' : 'Выкл') : '—'}`}
        </span>
        <span class={pressedCount > 0 ? 'priora-status-pill is-live' : 'priora-status-pill'}>
          {`МДВ нажато: ${pressedCount}`}
        </span>
        {runningAction ? (
          <span class="priora-status-pill is-running">{`ИМ: ${runningAction.label}`}</span>
        ) : null}
      </div>

      {liveError ? (
        <div class="body-scan-status" style={{ color: 'var(--apple-rose)' }}>
          {liveError}
        </div>
      ) : null}

      <div class="priora-visual-grid">
        {/* Блок 1: Панель двери водителя (МДВ) */}
        <div class="priora-visual-card">
          <div class="priora-visual-card-head">
            <span class="body-section-title">Панель двери водителя (МДВ)</span>
            <span class="priora-visual-hint">Живые 16 кнопок + тесты ЭСП / ЦЗ</span>
          </div>

          <svg
            class="priora-svg priora-mdv-svg"
            viewBox="0 0 260 440"
            role="img"
            aria-label="Интерактивная панель модуля двери водителя Приоры"
          >
            <title>Панель двери водителя (МДВ) ЦБКЭ Приора</title>
            <defs>
              <linearGradient id="mdvHousingGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(34, 46, 70, 0.85)" />
                <stop offset="100%" stopColor="rgba(13, 19, 32, 0.94)" />
              </linearGradient>
              <linearGradient id="mdvKeyGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(255, 255, 255, 0.09)" />
                <stop offset="100%" stopColor="rgba(255, 255, 255, 0.03)" />
              </linearGradient>
            </defs>

            {/* Корпус блока кнопок МДВ */}
            <rect
              x="14"
              y="10"
              width="232"
              height="420"
              rx="28"
              fill="url(#mdvHousingGrad)"
              stroke="rgba(255, 255, 255, 0.14)"
              strokeWidth="1.5"
            />

            {/* Секция 1: Зеркала (МДВ 0..5, живые индикаторы) */}
            <text x="130" y="33" textAnchor="middle" class="priora-svg-section-label">
              ЗЕРКАЛА (МДВ 0–5)
            </text>

            <circle
              cx="130"
              cy="92"
              r="46"
              fill="rgba(255, 255, 255, 0.035)"
              stroke="rgba(255, 255, 255, 0.14)"
              strokeWidth="1.2"
            />

            {/* 2: Зеркало вверх */}
            <g
              class={mdv?.mirrorUp ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="mirrorUp"
              data-mdv-active={mdv?.mirrorUp ? 'true' : 'false'}
            >
              <path
                d="M101 63 A42 42 0 0 1 159 63 L141 81 A16 16 0 0 0 119 81 Z"
                class="priora-mdv-pad-seg"
              />
              <polygon points="130,54 123,66 137,66" class="priora-mdv-arrow" />
            </g>

            {/* 3: Зеркало вниз */}
            <g
              class={mdv?.mirrorDown ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="mirrorDown"
              data-mdv-active={mdv?.mirrorDown ? 'true' : 'false'}
            >
              <path
                d="M159 121 A42 42 0 0 1 101 121 L119 103 A16 16 0 0 0 141 103 Z"
                class="priora-mdv-pad-seg"
              />
              <polygon points="130,130 123,118 137,118" class="priora-mdv-arrow" />
            </g>

            {/* 0: Зеркало влево */}
            <g
              class={mdv?.mirrorLeft ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="mirrorLeft"
              data-mdv-active={mdv?.mirrorLeft ? 'true' : 'false'}
            >
              <path
                d="M101 121 A42 42 0 0 1 101 63 L119 81 A16 16 0 0 0 119 103 Z"
                class="priora-mdv-pad-seg"
              />
              <polygon points="92,92 104,85 104,99" class="priora-mdv-arrow" />
            </g>

            {/* 1: Зеркало вправо */}
            <g
              class={mdv?.mirrorRight ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="mirrorRight"
              data-mdv-active={mdv?.mirrorRight ? 'true' : 'false'}
            >
              <path
                d="M159 63 A42 42 0 0 1 159 121 L141 103 A16 16 0 0 0 141 81 Z"
                class="priora-mdv-pad-seg"
              />
              <polygon points="168,92 156,85 156,99" class="priora-mdv-arrow" />
            </g>

            {/* Центральный колпачок джойстика */}
            <circle
              cx="130"
              cy="92"
              r="14"
              fill="rgba(12, 18, 30, 0.92)"
              stroke="rgba(255, 255, 255, 0.16)"
              strokeWidth="1.2"
            />
            <circle cx="130" cy="92" r="3.5" fill="rgba(255, 255, 255, 0.35)" />

            {/* 4: Выбор левого зеркала L */}
            <g
              class={mdv?.mirrorSelectLeft ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="mirrorSelectLeft"
              data-mdv-active={mdv?.mirrorSelectLeft ? 'true' : 'false'}
            >
              <rect x="28" y="122" width="44" height="28" rx="9" class="priora-mdv-pill-rect" />
              <text x="50" y="140" textAnchor="middle" class="priora-svg-key-label">
                L
              </text>
            </g>

            {/* 5: Выбор правого зеркала R */}
            <g
              class={mdv?.mirrorSelectRight ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="mirrorSelectRight"
              data-mdv-active={mdv?.mirrorSelectRight ? 'true' : 'false'}
            >
              <rect x="188" y="122" width="44" height="28" rx="9" class="priora-mdv-pill-rect" />
              <text x="210" y="140" textAnchor="middle" class="priora-svg-key-label">
                R
              </text>
            </g>

            <line
              x1="28"
              y1="164"
              x2="232"
              y2="164"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeWidth="1"
            />

            {/* Секция 2: 4 спаренные клавиши ЭСП (МДВ 6..13 + запуск ИМ) */}
            <text x="130" y="182" textAnchor="middle" class="priora-svg-section-label">
              ЭСП (НАЖАТИЕ = ТЕСТ ИМ)
            </text>

            {WINDOW_ROCKERS.map((rocker) => {
              const upPressed = Boolean(mdv?.[rocker.upKey]);
              const downPressed = Boolean(mdv?.[rocker.downKey]);
              const upAction = actuatorMap.get(rocker.upActId);
              const downAction = actuatorMap.get(rocker.downActId);

              return (
                <g key={rocker.id}>
                  {/* Верхняя половина клавиши (Вверх) */}
                  {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
                  <g
                    role="button"
                    tabIndex={actionsDisabled ? -1 : 0}
                    aria-label={upAction?.label || `ЭСП ${rocker.label} вверх`}
                    aria-disabled={actionsDisabled}
                    data-actuator-id={rocker.upActId}
                    data-mdv-key={rocker.upKey}
                    data-mdv-active={upPressed ? 'true' : 'false'}
                    class={zoneClass(
                      rocker.upActId,
                      upPressed ? 'priora-mdv-rocker is-pressed' : 'priora-mdv-rocker'
                    )}
                    onClick={() => triggerActuator(rocker.upActId)}
                    onKeyDown={(e) => handleZoneKeyDown(e, rocker.upActId)}
                  >
                    <rect
                      x={rocker.x}
                      y={rocker.y}
                      width="94"
                      height="35"
                      rx="9"
                      fill="url(#mdvKeyGrad)"
                      class="priora-zone-rect"
                    />
                    <text
                      x={rocker.x + 47}
                      y={rocker.y + 22}
                      textAnchor="middle"
                      class="priora-svg-key-label"
                    >
                      {`▲ ${rocker.label}`}
                    </text>
                  </g>

                  {/* Нижняя половина клавиши (Вниз) */}
                  {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
                  <g
                    role="button"
                    tabIndex={actionsDisabled ? -1 : 0}
                    aria-label={downAction?.label || `ЭСП ${rocker.label} вниз`}
                    aria-disabled={actionsDisabled}
                    data-actuator-id={rocker.downActId}
                    data-mdv-key={rocker.downKey}
                    data-mdv-active={downPressed ? 'true' : 'false'}
                    class={zoneClass(
                      rocker.downActId,
                      downPressed ? 'priora-mdv-rocker is-pressed' : 'priora-mdv-rocker'
                    )}
                    onClick={() => triggerActuator(rocker.downActId)}
                    onKeyDown={(e) => handleZoneKeyDown(e, rocker.downActId)}
                  >
                    <rect
                      x={rocker.x}
                      y={rocker.y + 39}
                      width="94"
                      height="35"
                      rx="9"
                      fill="url(#mdvKeyGrad)"
                      class="priora-zone-rect"
                    />
                    <text
                      x={rocker.x + 47}
                      y={rocker.y + 61}
                      textAnchor="middle"
                      class="priora-svg-key-label"
                    >
                      {`▼ ${rocker.label}`}
                    </text>
                  </g>
                </g>
              );
            })}

            <line
              x1="28"
              y1="368"
              x2="232"
              y2="368"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeWidth="1"
            />

            {/* 14: Кнопка ЦЗ (индикатор + тест замка вод. двери) */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_lock_driver')?.label || 'Центральный замок (тест ИМ)'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_lock_driver"
              data-mdv-key="centralLock"
              data-mdv-active={mdv?.centralLock ? 'true' : 'false'}
              class={zoneClass(
                'bcm_priora_lock_driver',
                mdv?.centralLock ? 'priora-mdv-rocker is-pressed' : 'priora-mdv-rocker'
              )}
              onClick={() => triggerActuator('bcm_priora_lock_driver')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_lock_driver')}
            >
              <rect
                x="30"
                y="378"
                width="94"
                height="38"
                rx="10"
                fill="url(#mdvKeyGrad)"
                class="priora-zone-rect"
              />
              <rect
                x="46"
                y="394"
                width="12"
                height="10"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <path
                d="M49 394 v-3 a3 3 0 0 1 6 0 v3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <text x="86" y="401" textAnchor="middle" class="priora-svg-key-label">
                ЦЗ
              </text>
            </g>

            {/* 15: Блокировка задних ЭСП (индикатор МДВ) */}
            <g
              class={mdv?.rearWindowLock ? 'priora-mdv-ind is-pressed' : 'priora-mdv-ind'}
              data-mdv-key="rearWindowLock"
              data-mdv-active={mdv?.rearWindowLock ? 'true' : 'false'}
            >
              <rect x="136" y="378" width="94" height="38" rx="10" class="priora-mdv-pill-rect" />
              <text x="183" y="401" textAnchor="middle" class="priora-svg-key-label">
                БЛОК З.
              </text>
            </g>
          </svg>

          <div class="priora-legend">
            <span class="priora-legend-item">
              <i class="priora-dot priora-dot-green" /> Кнопка нажата в авто
            </span>
            <span class="priora-legend-item">
              <i class="priora-dot priora-dot-blue" /> Активен тест ИМ
            </span>
          </div>
        </div>

        {/* Блок 2: Схема кузова Приоры (вид сверху) */}
        <div class="priora-visual-card">
          <div class="priora-visual-card-head">
            <span class="body-section-title">Кузов Приоры (вид сверху)</span>
            <span class="priora-visual-hint">Нажмите зону для теста ИМ (0 км/ч)</span>
          </div>

          <svg
            class="priora-svg priora-car-svg"
            viewBox="0 0 320 440"
            role="img"
            aria-label="Интерактивная схема кузова Приоры для запуска исполнительных механизмов"
          >
            <title>Схема кузова Приоры — управление ИМ ЦБКЭ</title>
            <defs>
              <linearGradient id="prioraBodyGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(56, 78, 114, 0.42)" />
                <stop offset="50%" stopColor="rgba(28, 40, 64, 0.65)" />
                <stop offset="100%" stopColor="rgba(20, 29, 46, 0.72)" />
              </linearGradient>
              <linearGradient id="prioraGlassGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(100, 181, 255, 0.24)" />
                <stop offset="100%" stopColor="rgba(12, 22, 38, 0.65)" />
              </linearGradient>
            </defs>

            {/* Силуэт седана ВАЗ 2170 Приора (вид сверху) */}
            <g class="priora-car-silhouette">
              {/* Основной контур кузова */}
              <path
                d="M126 60 Q160 52 194 60 Q212 66 214 92 L214 344 Q212 368 194 373 Q160 379 126 373 Q108 368 106 344 L106 92 Q108 66 126 60 Z"
                fill="url(#prioraBodyGrad)"
                stroke="rgba(255, 255, 255, 0.22)"
                strokeWidth="1.6"
              />

              {/* Капот (подсвечивается янтарным при открытом концевике капота) */}
              <path
                d="M116 74 Q160 66 204 74 L200 132 L120 132 Z"
                fill="rgba(255, 255, 255, 0.03)"
                stroke={mdv?.hood ? 'var(--apple-amber)' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={mdv?.hood ? '2.2' : '1.1'}
                data-ajar={mdv?.hood ? 'hood' : undefined}
              />

              {/* Лобовое стекло */}
              <path
                d="M120 136 L200 136 L194 176 L126 176 Z"
                fill="url(#prioraGlassGrad)"
                stroke="rgba(255, 255, 255, 0.18)"
                strokeWidth="1.1"
              />

              {/* Крыша салона */}
              <rect
                x="124"
                y="178"
                width="72"
                height="98"
                rx="10"
                fill="rgba(255, 255, 255, 0.04)"
                stroke="rgba(255, 255, 255, 0.14)"
                strokeWidth="1.1"
              />

              {/* Заднее стекло */}
              <path
                d="M126 278 L194 278 L200 318 L120 318 Z"
                fill="url(#prioraGlassGrad)"
                stroke="rgba(255, 255, 255, 0.18)"
                strokeWidth="1.1"
              />

              {/* Крышка багажника (подсвечивается при открытии) */}
              <path
                d="M120 322 L200 322 L198 364 Q160 370 122 364 Z"
                fill="rgba(255, 255, 255, 0.03)"
                stroke={mdv?.trunk ? 'var(--apple-amber)' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={mdv?.trunk ? '2.2' : '1.1'}
                data-ajar={mdv?.trunk ? 'trunk' : undefined}
              />

              {/* Концевики дверей на боковинах */}
              <line
                x1="106"
                y1="158"
                x2="106"
                y2="232"
                stroke={mdv?.doorDriver ? 'var(--apple-amber)' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={mdv?.doorDriver ? '3.5' : '1.4'}
                strokeLinecap="round"
              />
              <line
                x1="214"
                y1="158"
                x2="214"
                y2="232"
                stroke={mdv?.doorPass ? 'var(--apple-amber)' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={mdv?.doorPass ? '3.5' : '1.4'}
                strokeLinecap="round"
              />
              <line
                x1="106"
                y1="238"
                x2="106"
                y2="306"
                stroke={mdv?.doorRear ? 'var(--apple-amber)' : 'rgba(255, 255, 255, 0.12)'}
                strokeWidth={mdv?.doorRear ? '3.5' : '1.2'}
                strokeLinecap="round"
              />
              <line
                x1="214"
                y1="238"
                x2="214"
                y2="306"
                stroke={mdv?.doorRear ? 'var(--apple-amber)' : 'rgba(255, 255, 255, 0.12)'}
                strokeWidth={mdv?.doorRear ? '3.5' : '1.2'}
                strokeLinecap="round"
              />

              {/* Наружные зеркала (подсветка при тесте обогрева) */}
              <rect
                x="95"
                y="134"
                width="12"
                height="16"
                rx="4"
                class={mirrorHeatActive ? 'priora-lamp priora-lamp-heat' : 'priora-mirror-shell'}
              />
              <rect
                x="213"
                y="134"
                width="12"
                height="16"
                rx="4"
                class={mirrorHeatActive ? 'priora-lamp priora-lamp-heat' : 'priora-mirror-shell'}
              />

              {/* Передние ПТФ на бампере */}
              <rect
                x="126"
                y="57"
                width="18"
                height="6"
                rx="3"
                class={fogFrontActive ? 'priora-lamp priora-lamp-fog' : 'priora-lamp-idle'}
              />
              <rect
                x="176"
                y="57"
                width="18"
                height="6"
                rx="3"
                class={fogFrontActive ? 'priora-lamp priora-lamp-fog' : 'priora-lamp-idle'}
              />

              {/* Левые поворотники (перед + зад) */}
              <rect
                x="108"
                y="65"
                width="10"
                height="14"
                rx="3"
                class={turnLeftActive ? 'priora-lamp priora-lamp-turn' : 'priora-lamp-idle'}
              />
              <rect
                x="108"
                y="354"
                width="10"
                height="14"
                rx="3"
                class={turnLeftActive ? 'priora-lamp priora-lamp-turn' : 'priora-lamp-idle'}
              />

              {/* Правые поворотники (перед + зад) */}
              <rect
                x="202"
                y="65"
                width="10"
                height="14"
                rx="3"
                class={turnRightActive ? 'priora-lamp priora-lamp-turn' : 'priora-lamp-idle'}
              />
              <rect
                x="202"
                y="354"
                width="10"
                height="14"
                rx="3"
                class={turnRightActive ? 'priora-lamp priora-lamp-turn' : 'priora-lamp-idle'}
              />

              {/* Задние ПТФ */}
              <rect
                x="126"
                y="369"
                width="20"
                height="6"
                rx="3"
                class={fogRearActive ? 'priora-lamp priora-lamp-rear-fog' : 'priora-lamp-idle'}
              />
              <rect
                x="174"
                y="369"
                width="20"
                height="6"
                rx="3"
                class={fogRearActive ? 'priora-lamp priora-lamp-rear-fog' : 'priora-lamp-idle'}
              />
            </g>

            {/* Соединительные направляющие линий выносок */}
            <g stroke="rgba(255, 255, 255, 0.16)" strokeWidth="1" strokeDasharray="3 3">
              <line x1="160" y1="40" x2="160" y2="56" />
              <line x1="94" y1="71" x2="108" y2="71" />
              <line x1="226" y1="71" x2="212" y2="71" />
              <line x1="94" y1="138" x2="95" y2="142" />
              <line x1="226" y1="125" x2="200" y2="105" />
              <line x1="94" y1="202" x2="106" y2="202" />
              <line x1="226" y1="202" x2="214" y2="202" />
              <line x1="110" y1="390" x2="134" y2="375" />
              <line x1="210" y1="390" x2="176" y2="364" />
            </g>

            {/* 1. Передние ПТФ */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_fog_front')?.label || 'Противотуманные фары (ПТФ)'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_fog_front"
              class={zoneClass('bcm_priora_fog_front')}
              onClick={() => triggerActuator('bcm_priora_fog_front')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_fog_front')}
            >
              <rect x="104" y="10" width="112" height="30" rx="10" class="priora-zone-rect" />
              <text x="160" y="29" textAnchor="middle" class="priora-svg-zone-label">
                ПТФ ПЕРЕД
              </text>
            </g>

            {/* 2. Левый поворотник */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_turn_left')?.label || 'Указатель поворота левый'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_turn_left"
              class={zoneClass('bcm_priora_turn_left')}
              onClick={() => triggerActuator('bcm_priora_turn_left')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_turn_left')}
            >
              <rect x="8" y="54" width="86" height="34" rx="10" class="priora-zone-rect" />
              <text x="51" y="75" textAnchor="middle" class="priora-svg-zone-label">
                ◄ ПОВ. Л
              </text>
            </g>

            {/* 3. Правый поворотник */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_turn_right')?.label || 'Указатель поворота правый'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_turn_right"
              class={zoneClass('bcm_priora_turn_right')}
              onClick={() => triggerActuator('bcm_priora_turn_right')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_turn_right')}
            >
              <rect x="226" y="54" width="86" height="34" rx="10" class="priora-zone-rect" />
              <text x="269" y="75" textAnchor="middle" class="priora-svg-zone-label">
                ПОВ. П ►
              </text>
            </g>

            {/* 4. Обогрев зеркал */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={actuatorMap.get('bcm_priora_mirror_heat')?.label || 'Обогрев зеркал'}
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_mirror_heat"
              class={zoneClass('bcm_priora_mirror_heat')}
              onClick={() => triggerActuator('bcm_priora_mirror_heat')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_mirror_heat')}
            >
              <rect x="8" y="106" width="86" height="38" rx="10" class="priora-zone-rect" />
              <text x="51" y="122" textAnchor="middle" class="priora-svg-zone-label">
                ОБОГРЕВ
              </text>
              <text x="51" y="136" textAnchor="middle" class="priora-svg-zone-sub">
                ЗЕРКАЛ
              </text>
            </g>

            {/* 5. Сирена сигнализации */}
            {actuatorMap.has('bcm_priora_siren') ? (
              /* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */
              <g
                role="button"
                tabIndex={actionsDisabled ? -1 : 0}
                aria-label={actuatorMap.get('bcm_priora_siren')?.label || 'Сирена сигнализации'}
                aria-disabled={actionsDisabled}
                data-actuator-id="bcm_priora_siren"
                class={zoneClass('bcm_priora_siren', sirenActive ? 'is-running' : undefined)}
                onClick={() => triggerActuator('bcm_priora_siren')}
                onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_siren')}
              >
                <rect x="226" y="106" width="86" height="38" rx="10" class="priora-zone-rect" />
                <text x="269" y="122" textAnchor="middle" class="priora-svg-zone-label">
                  СИРЕНА
                </text>
                <text x="269" y="136" textAnchor="middle" class="priora-svg-zone-sub">
                  {mdv?.hood ? 'КАП. ОТКР.' : 'ТЕСТ ИМ'}
                </text>
              </g>
            ) : null}

            {/* 6. Замок двери водителя */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_lock_driver')?.label || 'Замок водительской двери'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_lock_driver"
              class={zoneClass(
                'bcm_priora_lock_driver',
                lockDrvActive ? 'is-running' : mdv?.doorDriver ? 'is-ajar' : undefined
              )}
              onClick={() => triggerActuator('bcm_priora_lock_driver')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_lock_driver')}
            >
              <rect x="8" y="176" width="86" height="52" rx="10" class="priora-zone-rect" />
              <text x="51" y="196" textAnchor="middle" class="priora-svg-zone-label">
                ЗАМОК
              </text>
              <text x="51" y="209" textAnchor="middle" class="priora-svg-zone-label">
                ВОДИТ.
              </text>
              <text x="51" y="222" textAnchor="middle" class="priora-svg-zone-sub">
                {driverDoorSub}
              </text>
            </g>

            {/* 7. Замки пассажирских дверей */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_lock_pass')?.label || 'Замки пассажирских дверей'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_lock_pass"
              class={zoneClass(
                'bcm_priora_lock_pass',
                lockPassActive
                  ? 'is-running'
                  : mdv?.doorPass || mdv?.doorRear
                    ? 'is-ajar'
                    : undefined
              )}
              onClick={() => triggerActuator('bcm_priora_lock_pass')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_lock_pass')}
            >
              <rect x="226" y="176" width="86" height="52" rx="10" class="priora-zone-rect" />
              <text x="269" y="196" textAnchor="middle" class="priora-svg-zone-label">
                ЗАМКИ
              </text>
              <text x="269" y="209" textAnchor="middle" class="priora-svg-zone-label">
                ПАСС.
              </text>
              <text x="269" y="222" textAnchor="middle" class="priora-svg-zone-sub">
                {passDoorSub}
              </text>
            </g>

            {/* 8. Плафон освещения салона (внутри крыши) */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_dome_light')?.label || 'Плафон освещения салона'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_dome_light"
              class={zoneClass('bcm_priora_dome_light', domeActive ? 'is-running' : undefined)}
              onClick={() => triggerActuator('bcm_priora_dome_light')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_dome_light')}
            >
              <rect x="128" y="202" width="64" height="50" rx="11" class="priora-zone-rect" />
              <circle
                cx="160"
                cy="218"
                r="6"
                fill={domeActive ? 'var(--apple-amber)' : 'none'}
                stroke={domeActive ? 'var(--apple-amber)' : 'currentColor'}
                strokeWidth="1.5"
              />
              <text x="160" y="242" textAnchor="middle" class="priora-svg-zone-label">
                ПЛАФОН
              </text>
            </g>

            {/* 9. Задние ПТФ */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={
                actuatorMap.get('bcm_priora_fog_rear')?.label || 'Задние противотуманные огни'
              }
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_fog_rear"
              class={zoneClass('bcm_priora_fog_rear')}
              onClick={() => triggerActuator('bcm_priora_fog_rear')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_fog_rear')}
            >
              <rect x="14" y="390" width="136" height="36" rx="10" class="priora-zone-rect" />
              <text x="82" y="412" textAnchor="middle" class="priora-svg-zone-label">
                ПТФ ЗАДНИЕ
              </text>
            </g>

            {/* 10. Замок багажника */}
            {/* biome-ignore lint/a11y/useSemanticElements: SVG interactive hotspot */}
            <g
              role="button"
              tabIndex={actionsDisabled ? -1 : 0}
              aria-label={actuatorMap.get('bcm_priora_trunk')?.label || 'Замок багажника'}
              aria-disabled={actionsDisabled}
              data-actuator-id="bcm_priora_trunk"
              class={zoneClass(
                'bcm_priora_trunk',
                trunkActive ? 'is-running' : mdv?.trunk ? 'is-ajar' : undefined
              )}
              onClick={() => triggerActuator('bcm_priora_trunk')}
              onKeyDown={(e) => handleZoneKeyDown(e, 'bcm_priora_trunk')}
            >
              <rect x="170" y="390" width="136" height="36" rx="10" class="priora-zone-rect" />
              <text x="238" y="407" textAnchor="middle" class="priora-svg-zone-label">
                БАГАЖНИК
              </text>
              <text x="238" y="420" textAnchor="middle" class="priora-svg-zone-sub">
                {trunkSub}
              </text>
            </g>
          </svg>

          <div class="priora-legend">
            <span class="priora-legend-item">
              <i class="priora-dot priora-dot-amber" /> Концевик открыт
            </span>
            <span class="priora-legend-item">
              <i class="priora-dot priora-dot-blue" /> Тест выполняется
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
