/**
 * SpeedTestEngine — модуль замера динамики разгона и торможения по данным скорости ЭБУ.
 * Поддерживает:
 *  - Автостарт по переходу speed > 0 (с линейной интерполяцией по performance.now())
 *  - Разгон: 0–60, 0–100, 60–100, 80–120 км/ч, дистанция 402 м (1/4 мили + траповая скорость)
 *  - Торможение: 100–0 км/ч (время в секундах + расчётный тормозной путь в метрах)
 *  - Сохранение истории лучших замеров в localStorage
 */

export type SpeedTestMode = 'accel' | 'brake';
export type SpeedTestState = 'idle' | 'armed' | 'running' | 'braking' | 'finished';

export interface SpeedTestResults {
  s0_60: number | null;
  s0_100: number | null;
  s60_100: number | null;
  s80_120: number | null;
  d402Time: number | null;
  d402TrapKmh: number | null;
  brake100_0Time: number | null;
  brake100_0DistM: number | null;
}

export interface SpeedTestHistoryEntry extends SpeedTestResults {
  id: number;
  timestamp: number;
  mode: SpeedTestMode;
  maxSpeed: number;
}

export interface SpeedTestSnapshot {
  mode: SpeedTestMode;
  state: SpeedTestState;
  statusText: string;
  currentSpeed: number;
  maxSpeed: number;
  distanceM: number;
  elapsedSec: number;
  results: SpeedTestResults;
  history: SpeedTestHistoryEntry[];
}

const STORAGE_KEY = 'carlab_speedtest_history_v1';
const QUARTER_MILE_M = 402.336;
const MAX_HISTORY = 15;
const MAX_VALID_DT_MS = 2500;
const MAX_ACCEL_KMH_PER_SEC = 110; // ~3g: защита от битых кадров скорости (255 км/ч)
const MAX_DECEL_KMH_PER_SEC = 130; // ~3.6g

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Линейная интерполяция момента пересечения целевого порога targetY между (t1, y1) и (t2, y2).
 */
function interpolateCrossing(
  t1: number,
  y1: number,
  t2: number,
  y2: number,
  targetY: number
): number {
  if (y2 === y1) return t2;
  const ratio = (targetY - y1) / (y2 - y1);
  const clamped = Math.max(0, Math.min(1, ratio));
  return t1 + (t2 - t1) * clamped;
}

export class SpeedTestEngine {
  static readonly QUARTER_MILE_M = QUARTER_MILE_M;

  mode: SpeedTestMode = 'accel';
  state: SpeedTestState = 'idle';
  history: SpeedTestHistoryEntry[];

  prevSpeed: number | null = null;
  prevTs: number | null = null;
  currentSpeed = 0;
  maxSpeed = 0;
  distanceM = 0;
  elapsedSec = 0;

  // Временные метки пересечений (ms по performance.now())
  private _t0: number | null = null; // Старт с 0 км/ч
  private _rollStartTs: number | null = null; // Старт ролл-заезда (60 или 80 км/ч с ходу)
  private _t60: number | null = null; // Проход 60 км/ч вверх
  private _t80: number | null = null; // Проход 80 км/ч вверх
  private _t100: number | null = null; // Проход 100 км/ч вверх
  private _t120: number | null = null; // Проход 120 км/ч вверх
  private _t402: number | null = null; // Проход 402 м

  // Состояние замера торможения 100-0
  private _brakeArmedAbove100 = false;
  private _brakeStartTs: number | null = null;
  private _brakeDistanceM = 0;
  private _brakeMinSpeed = 0;

  results: SpeedTestResults = {
    s0_60: null,
    s0_100: null,
    s60_100: null,
    s80_120: null,
    d402Time: null,
    d402TrapKmh: null,
    brake100_0Time: null,
    brake100_0DistM: null
  };

  private _savedThisRun = false;

  constructor() {
    this.history = this._loadHistory();
    this.resetRun(false);
  }

  private _loadHistory(): SpeedTestHistoryEntry[] {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed.slice(0, MAX_HISTORY) as SpeedTestHistoryEntry[]) : [];
    } catch {
      return [];
    }
  }

  private _saveHistory(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.history.slice(0, MAX_HISTORY)));
      }
    } catch {
      // ignore storage errors
    }
  }

  setMode(mode: SpeedTestMode | string): void {
    this.mode = mode === 'brake' ? 'brake' : 'accel';
    this.resetRun(false);
  }

  resetRun(_keepMode = true): void {
    this.state = 'idle';
    this.prevSpeed = null;
    this.prevTs = null;
    this.currentSpeed = 0;
    this.maxSpeed = 0;
    this.distanceM = 0;
    this.elapsedSec = 0;

    this._t0 = null;
    this._rollStartTs = null;
    this._t60 = null;
    this._t80 = null;
    this._t100 = null;
    this._t120 = null;
    this._t402 = null;

    this._brakeArmedAbove100 = false;
    this._brakeStartTs = null;
    this._brakeDistanceM = 0;
    this._brakeMinSpeed = 0;

    this.results = {
      s0_60: null,
      s0_100: null,
      s60_100: null,
      s80_120: null,
      d402Time: null,
      d402TrapKmh: null,
      brake100_0Time: null,
      brake100_0DistM: null
    };
    this._savedThisRun = false;
  }

  arm(mode: SpeedTestMode | string | null = null): SpeedTestSnapshot {
    if (mode) this.mode = mode === 'brake' ? 'brake' : 'accel';
    this.resetRun(true);
    this.state = 'armed';
    return this.getSnapshot();
  }

  stop(): SpeedTestSnapshot {
    if (this.state === 'running' || this.state === 'braking') {
      this._commitRunToHistoryIfUseful();
    }
    this.state = 'idle';
    return this.getSnapshot();
  }

  isActive(): boolean {
    return this.state === 'armed' || this.state === 'running' || this.state === 'braking';
  }

  clearHistory(): void {
    this.history = [];
    this._saveHistory();
  }

  reloadFromStorage(): void {
    this.history = this._loadHistory();
  }

  private _commitRunToHistoryIfUseful(): void {
    if (this._savedThisRun) return;
    const r = this.results;
    const hasAny =
      r.s0_60 !== null ||
      r.s0_100 !== null ||
      r.s60_100 !== null ||
      r.s80_120 !== null ||
      r.d402Time !== null ||
      r.brake100_0Time !== null;
    if (!hasAny) return;
    this._savedThisRun = true;
    const entry: SpeedTestHistoryEntry = {
      id: Date.now(),
      timestamp: Date.now(),
      mode: this.mode,
      maxSpeed: round1(this.maxSpeed),
      ...r
    };
    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }
    this._saveHistory();
  }

  /**
   * Обработка очередной выборки скорости (км/ч) с высокоточной меткой времени performance.now().
   */
  feedSample(speedKmh: number, timestampMs: number | null = null): SpeedTestSnapshot {
    const ts =
      typeof timestampMs === 'number' && Number.isFinite(timestampMs)
        ? timestampMs
        : typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
    const v = Math.max(0, Number(speedKmh) || 0);
    this.currentSpeed = v;

    if (this.state === 'idle' || this.state === 'finished') {
      this.prevSpeed = v;
      this.prevTs = ts;
      return this.getSnapshot();
    }

    if (this.prevSpeed === null || this.prevTs === null) {
      if (v > this.maxSpeed) this.maxSpeed = v;
      this.prevSpeed = v;
      this.prevTs = ts;
      if (this.mode === 'brake' && v >= 100) {
        this._brakeArmedAbove100 = true;
      }
      return this.getSnapshot();
    }

    const dtMs = ts - this.prevTs;
    if (dtMs <= 0) {
      return this.getSnapshot();
    }
    // Защита от длительных пауз опроса / ухода в фон (не добавляем фантомную дистанцию)
    if (dtMs > MAX_VALID_DT_MS) {
      this.prevSpeed = v;
      this.prevTs = ts;
      return this.getSnapshot();
    }

    const dtSec = dtMs / 1000;
    const vPrev = this.prevSpeed;
    const tPrev = this.prevTs;

    // Фильтр физически невозможных выбросов скорости (битые кадры шины)
    const dv = v - vPrev;
    const maxAllowedUp = Math.max(25, MAX_ACCEL_KMH_PER_SEC * dtSec);
    const maxAllowedDown = Math.max(30, MAX_DECEL_KMH_PER_SEC * dtSec);
    if (dv > maxAllowedUp || -dv > maxAllowedDown) {
      return this.getSnapshot();
    }

    if (v > this.maxSpeed) this.maxSpeed = v;

    if (this.mode === 'accel') {
      // Автостарт разгона с места: speed перешла из 0 в > 0
      if (this.state === 'armed') {
        if (vPrev <= 0 && v > 0) {
          this.state = 'running';
          // Ограничиваем задержку старта 1.2 с, чтобы задержка первого тика не завышала время разгона
          const startOffsetMs = Math.min(dtMs, 1200);
          this._t0 = ts - startOffsetMs;
          this._rollStartTs = null;
          this.distanceM = (((vPrev + v) * 0.5) / 3.6) * (startOffsetMs / 1000);
          this.elapsedSec = round2((ts - this._t0) / 1000);
        } else if (vPrev < 60 && v >= 60) {
          // Ролл-старт 60–100 с ходу
          this.state = 'running';
          this._t60 = interpolateCrossing(tPrev, vPrev, ts, v, 60);
          this._rollStartTs = this._t60;
          const tailSec = Math.max(0, (ts - this._t60) / 1000);
          this.distanceM = (((60 + v) * 0.5) / 3.6) * tailSec;
          this.elapsedSec = round2(tailSec);
        } else if (vPrev < 80 && v >= 80) {
          // Ролл-старт 80–120 с ходу
          this.state = 'running';
          this._t80 = interpolateCrossing(tPrev, vPrev, ts, v, 80);
          this._rollStartTs = this._t80;
          const tailSec = Math.max(0, (ts - this._t80) / 1000);
          this.distanceM = (((80 + v) * 0.5) / 3.6) * tailSec;
          this.elapsedSec = round2(tailSec);
        }
      }

      if (this.state === 'running') {
        // Интегрируем дистанцию от старта с места (если был _t0) или от ролл-старта
        if (this._t0 !== null) {
          const prevDist = this.distanceM;
          const segM = (((vPrev + v) * 0.5) / 3.6) * dtSec;
          const nextDist = prevDist + segM;
          const isInitialStartTick =
            vPrev <= 0 && v > 0 && ts - this._t0 <= Math.min(dtMs, 1200) + 0.001 && prevDist > 0;
          if (!isInitialStartTick) {
            this.distanceM = nextDist;
          }
          this.elapsedSec = round2((ts - this._t0) / 1000);

          // Проверка 402 м (1/4 мили) с линейной интерполяцией времени и скорости
          if (
            this._t402 === null &&
            this.distanceM >= QUARTER_MILE_M &&
            this.distanceM > prevDist
          ) {
            const t402 = interpolateCrossing(tPrev, prevDist, ts, this.distanceM, QUARTER_MILE_M);
            const ratio = (t402 - tPrev) / dtMs;
            const trapSpeed = vPrev + (v - vPrev) * Math.max(0, Math.min(1, ratio));
            this._t402 = t402;
            this.results.d402Time = round2((t402 - this._t0) / 1000);
            this.results.d402TrapKmh = round1(trapSpeed);
          }
        } else if (this._rollStartTs !== null) {
          const isRollStartTick = this._rollStartTs >= tPrev && this._rollStartTs <= ts;
          if (!isRollStartTick) {
            this.distanceM += (((vPrev + v) * 0.5) / 3.6) * dtSec;
          }
          this.elapsedSec = round2(Math.max(0, (ts - this._rollStartTs) / 1000));
          // При сбросе скорости ниже порога до завершения ролл-замера очищаем незавершённые метки
          if (this.results.s60_100 === null && this._t60 !== null && v < 55) {
            this._t60 = null;
          }
          if (this.results.s80_120 === null && this._t80 !== null && v < 75) {
            this._t80 = null;
          }
          if (
            this._t60 === null &&
            this._t80 === null &&
            this.results.s60_100 === null &&
            this.results.s80_120 === null
          ) {
            this.state = 'armed';
            this._rollStartTs = null;
            this.distanceM = 0;
            this.elapsedSec = 0;
          }
        }

        // Пересечение 60 км/ч вверх
        if (this._t60 === null && vPrev < 60 && v >= 60) {
          this._t60 = interpolateCrossing(tPrev, vPrev, ts, v, 60);
          if (this._t0 !== null) {
            this.results.s0_60 = round2((this._t60 - this._t0) / 1000);
          }
        }

        // Пересечение 80 км/ч вверх
        if (this._t80 === null && vPrev < 80 && v >= 80) {
          this._t80 = interpolateCrossing(tPrev, vPrev, ts, v, 80);
        }

        // Пересечение 100 км/ч вверх
        if (this._t100 === null && vPrev < 100 && v >= 100) {
          this._t100 = interpolateCrossing(tPrev, vPrev, ts, v, 100);
          if (this._t0 !== null) {
            this.results.s0_100 = round2((this._t100 - this._t0) / 1000);
          }
          if (this._t60 !== null) {
            this.results.s60_100 = round2((this._t100 - this._t60) / 1000);
          }
        }

        // Пересечение 120 км/ч вверх
        if (this._t120 === null && vPrev < 120 && v >= 120) {
          this._t120 = interpolateCrossing(tPrev, vPrev, ts, v, 120);
          if (this._t80 !== null) {
            this.results.s80_120 = round2((this._t120 - this._t80) / 1000);
          }
        }

        // При полной остановке: если есть хотя бы один результат — завершаем заезд, иначе возвращаемся в armed
        if (v === 0) {
          const hasResult =
            this.results.s0_60 !== null ||
            this.results.s60_100 !== null ||
            this.results.s80_120 !== null ||
            this.results.d402Time !== null;
          if (hasResult) {
            this.state = 'finished';
            this._commitRunToHistoryIfUseful();
          } else {
            this.state = 'armed';
            this._t0 = null;
            this._rollStartTs = null;
            this._t60 = null;
            this._t80 = null;
            this._t100 = null;
            this._t120 = null;
            this._t402 = null;
            this.distanceM = 0;
            this.elapsedSec = 0;
          }
        }
      }
    } else if (this.mode === 'brake') {
      // Торможение 100–0 км/ч
      if (v >= 100) {
        this._brakeArmedAbove100 = true;
        this._brakeStartTs = null;
        this._brakeDistanceM = 0;
        this._brakeMinSpeed = 0;
        if (this.state === 'braking') this.state = 'armed';
      } else if (this.state === 'armed' && this._brakeArmedAbove100 && vPrev >= 100 && v < 100) {
        this.state = 'braking';
        this._brakeMinSpeed = v;
        const tCross100 = interpolateCrossing(tPrev, vPrev, ts, v, 100);
        this._brakeStartTs = tCross100;
        const tailSec = Math.max(0, (ts - tCross100) / 1000);
        this._brakeDistanceM = (((100 + v) * 0.5) / 3.6) * tailSec;
        this.distanceM = this._brakeDistanceM;
        this.elapsedSec = round2(tailSec);
        if (v <= 0) {
          this.results.brake100_0Time = round2(tailSec);
          this.results.brake100_0DistM = round1(this._brakeDistanceM);
          this.state = 'finished';
          this._brakeMinSpeed = 0;
          this._commitRunToHistoryIfUseful();
        }
      } else if (this.state === 'braking' && this._brakeStartTs !== null) {
        this._brakeMinSpeed = Math.min(this._brakeMinSpeed, v);
        // Если водитель прервал торможение и снова пошёл на разгон — сбрасываем попытку
        if (v - this._brakeMinSpeed > 5) {
          this.state = 'armed';
          this._brakeArmedAbove100 = false;
          this._brakeStartTs = null;
          this._brakeDistanceM = 0;
          this._brakeMinSpeed = 0;
          this.distanceM = 0;
          this.elapsedSec = 0;
        } else {
          const segM = (((vPrev + v) * 0.5) / 3.6) * dtSec;
          this._brakeDistanceM += segM;
          this.distanceM = this._brakeDistanceM;
          this.elapsedSec = round2((ts - this._brakeStartTs) / 1000);
          if (v <= 0) {
            this.results.brake100_0Time = round2((ts - this._brakeStartTs) / 1000);
            this.results.brake100_0DistM = round1(this._brakeDistanceM);
            this.state = 'finished';
            this._brakeMinSpeed = 0;
            this._commitRunToHistoryIfUseful();
          }
        }
      }
    }

    this.prevSpeed = v;
    this.prevTs = ts;
    return this.getSnapshot();
  }

  getStatusText(): string {
    if (this.state === 'idle') {
      return this.mode === 'brake'
        ? 'Нажмите «Старт», разгонитесь до 100 км/ч и затормозите до 0'
        : 'Нажмите «Старт» — замер начнётся сам при трогании с места';
    }
    if (this.state === 'armed') {
      if (this.mode === 'brake') {
        return this._brakeArmedAbove100
          ? 'Скорость ≥ 100 км/ч достигнута! Начинайте торможение до 0'
          : `Ожидание разгона до 100 км/ч (сейчас ${Math.round(this.currentSpeed)} км/ч)`;
      }
      return this.currentSpeed > 0
        ? 'Остановитесь до 0 км/ч для 0–100 (или пройдите 60/80 км/ч с ходу)'
        : 'Готов к старту! Трогайтесь с места — время пойдёт автоматически';
    }
    if (this.state === 'running') {
      return `Идёт замер разгона • ${this.elapsedSec.toFixed(2)} с • ${Math.round(this.distanceM)} м`;
    }
    if (this.state === 'braking') {
      return `Идёт торможение 100–0 • ${this.elapsedSec.toFixed(2)} с • ${this._brakeDistanceM.toFixed(1)} м`;
    }
    return 'Замер завершён и сохранён в историю';
  }

  getSnapshot(): SpeedTestSnapshot {
    return {
      mode: this.mode,
      state: this.state,
      statusText: this.getStatusText(),
      currentSpeed: this.currentSpeed,
      maxSpeed: round1(this.maxSpeed),
      distanceM: round1(this.distanceM),
      elapsedSec: this.elapsedSec,
      results: { ...this.results },
      history: this.history.slice()
    };
  }
}
