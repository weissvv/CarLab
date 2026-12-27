/**
 * Чистый движок разбора, статистики и даунсэмплинга сохранённых поездок CarLab
 * для встроенного многоканального просмотрщика графиков (0 зависимостей от DOM).
 */

import {
  type TripCell,
  type TripData,
  type TripLegacyRecord,
  TripLogger,
  type TripTuple
} from '../../storage/trip-logger';

export const TRIP_VIEWER_COLORS: readonly string[] = Object.freeze([
  '#0A84FF',
  '#30D158',
  '#FF9F0A',
  '#FF453A',
  '#BF5AF2',
  '#64D2FF',
  '#FFD60A',
  '#FF6482'
]);

export interface TripChannelSeries {
  colIndex: number;
  title: string;
  shortTitle: string;
  unit: string;
  color: string;
  values: Float64Array;
  min: number;
  max: number;
  avg: number;
  hasVariation: boolean;
  nonZeroCount: number;
}

export interface TripFlagSeries {
  colIndex: number;
  title: string;
  shortTitle: string;
  color: string;
  values: Uint8Array;
  activeCount: number;
}

export interface ParsedTripData {
  id: number;
  dateStr: string;
  fileName: string;
  pointCount: number;
  durationSec: number;
  maxRpm: number;
  timestamps: Float64Array;
  channels: TripChannelSeries[];
  flags: TripFlagSeries[];
}

export interface ChannelRangeStats {
  min: number;
  avg: number;
  max: number;
}

export interface TripViewerPreset {
  id: string;
  label: string;
  matchPatterns: readonly RegExp[];
}

export const TRIP_VIEWER_PRESETS: readonly TripViewerPreset[] = Object.freeze([
  {
    id: 'main',
    label: 'Главные',
    matchPatterns: [
      /Обороты двигателя/i,
      /Скорость автомобиля/i,
      /дроссельн/i,
      /Температура ОЖ|охлаждающей/i
    ]
  },
  {
    id: 'fuel',
    label: 'Топливо и смесь',
    matchPatterns: [
      /Массовый расход воздуха/i,
      /Длительность впрыска/i,
      /до нейтрализатора/i,
      /коэффициент коррекции/i
    ]
  },
  {
    id: 'ignition',
    label: 'Зажигание',
    matchPatterns: [/Угол опережения/i, /отскока УОЗ/i, /датчика детонации/i, /охлаждающей/i]
  },
  {
    id: 'idle',
    label: 'Холостой ход',
    matchPatterns: [
      /Обороты двигателя/i,
      /шагового двигателя/i,
      /Напряжение питания/i,
      /Желаемые обороты/i
    ]
  }
]);

const FLAG_COLORS: readonly { re: RegExp; color: string; short: string }[] = [
  { re: /детонац/i, color: '#FF453A', short: 'Детонация' },
  { re: /Check Engine|MIL/i, color: '#FF375F', short: 'Check Engine' },
  { re: /полной нагрузки/i, color: '#FF9F0A', short: 'Полная нагрузка' },
  { re: /Отсечка/i, color: '#64D2FF', short: 'Отсечка' },
  { re: /вентилятор.*1/i, color: '#30D158', short: 'Вентилятор 1' },
  { re: /вентилятор.*2/i, color: '#00F5A0', short: 'Вентилятор 2' },
  { re: /кондиционер.*Разреш/i, color: '#BF5AF2', short: 'Кондиционер' },
  { re: /Неровная дорога/i, color: '#FFD60A', short: 'Тряска' }
];

function parseNumericCell(cell: TripCell): number {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : Number.NaN;
  if (typeof cell === 'boolean') return cell ? 1 : 0;
  if (typeof cell === 'string') {
    const trimmed = cell.trim();
    if (!trimmed) return Number.NaN;
    if (trimmed === 'Да') return 1;
    if (trimmed === 'Нет') return 0;
    const n = Number(trimmed.replace(',', '.'));
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.NaN;
}

function parseFlagCell(cell: TripCell): number {
  if (cell === 1 || cell === true || cell === 'Да' || cell === '1') return 1;
  return 0;
}

function parseColumnMeta(header: string): { shortTitle: string; unit: string } {
  const raw = String(header || '').trim();
  const unitMatch = raw.match(/\(([^()]{1,16})\)\s*$/);
  const unit = unitMatch ? (unitMatch[1] === '-' ? '' : unitMatch[1].trim()) : '';
  const withoutUnit = unitMatch ? raw.slice(0, unitMatch.index).trim() : raw;

  const shortMap: Array<[RegExp, string]> = [
    [/^Обороты двигателя/i, 'Обороты'],
    [/^Скорость автомобиля/i, 'Скорость'],
    [/^Угол открытия дроссельной/i, 'Дроссель'],
    [/^Параметр нагрузки/i, 'Нагрузка'],
    [/^Расчётная нагрузка/i, 'Нагрузка (расч.)'],
    [/^Массовый расход воздуха/i, 'Расход воздуха'],
    [/^Цикловой расход воздуха/i, 'Воздух за такт'],
    [/^Длительность впрыска/i, 'Впрыск'],
    [/^Загрузка форс/i, 'Форсунки'],
    [/^Расход топлива/i, 'Расход'],
    [/^Угол опережения зажигания/i, 'Угол зажигания'],
    [/^Величина отскока УОЗ/i, 'Сдвиг зажигания'],
    [/^Сигнал датчика детонации/i, 'Детонация'],
    [/^Температура охлаждающей/i, 'Темп. двигателя'],
    [/^Температура ОЖ при пуске/i, 'Темп. при пуске'],
    [/^Температура впускного/i, 'Темп. воздуха'],
    [/^Напряжение питания/i, 'Напряжение'],
    [/^Желаемые обороты/i, 'Целевые холостые'],
    [/^Обороты холостого хода/i, 'Холостой ход'],
    [/^Позиция шагового/i, 'Регулятор холостых'],
    [/^Сигнал датчика кислорода до/i, 'Датчик кисл. 1'],
    [/^Сигнал датчика кислорода после/i, 'Датчик кисл. 2'],
    [/^Текущий коэффициент коррекции/i, 'Коррекция смеси'],
    [/^Заданное значение лямбда/i, 'Целевая смесь'],
    [/^Мультипликативная/i, 'Корр. под нагрузкой'],
    [/^Аддитивная/i, 'Корр. на холостых'],
    [/^Коэффициент продувки/i, 'Продувка бака'],
    [/^Сигнал датчика неровной/i, 'Неровная дорога'],
    [/^Мощность по ДМРВ/i, 'Мощность'],
    [/^Момент по ДМРВ/i, 'Момент'],
    [/^Сумма пропусков/i, 'Всего пропусков'],
    [/^Интервал_опроса/i, 'Интервал']
  ];

  for (const [re, label] of shortMap) {
    if (re.test(withoutUnit)) {
      return { shortTitle: label, unit };
    }
  }
  const shortTitle =
    withoutUnit.length > 22 ? `${withoutUnit.slice(0, 21).trim()}…` : withoutUnit || raw;
  return { shortTitle, unit };
}

function resolveFlagMeta(header: string): { shortTitle: string; color: string } {
  for (const entry of FLAG_COLORS) {
    if (entry.re.test(header)) {
      return { shortTitle: entry.short, color: entry.color };
    }
  }
  const trimmed = String(header || '')
    .replace(/^Флаг\s+/i, '')
    .trim();
  return {
    shortTitle: trimmed.length > 14 ? `${trimmed.slice(0, 13)}…` : trimmed,
    color: '#64D2FF'
  };
}

/**
 * Разбирает TripData (из IndexedDB) в компактные типизированные массивы для быстрого рендера.
 */
export function parseTripForViewer(trip: TripData): ParsedTripData {
  const rows = Array.isArray(trip.records) ? trip.records : [];
  const pointCount = rows.length;
  const timestamps = new Float64Array(pointCount);

  if (pointCount === 0) {
    return {
      id: trip.id,
      dateStr: trip.dateStr || '',
      fileName: trip.fileName || '',
      pointCount: 0,
      durationSec: 0,
      maxRpm: trip.maxRpm || 0,
      timestamps,
      channels: [],
      flags: []
    };
  }

  const isCompact = Array.isArray(rows[0]);
  const colHeaders: string[] = isCompact
    ? Array.isArray(trip.columns) && trip.columns.length === (rows[0] as TripTuple).length
      ? trip.columns
      : TripLogger.COLUMNS.slice(0, (rows[0] as TripTuple).length)
    : Object.keys(rows[0] as TripLegacyRecord);

  const flagStart =
    Array.isArray(trip.flagRange) && trip.flagRange.length === 2
      ? trip.flagRange[0]
      : TripLogger.FLAG_START;
  const flagEnd =
    Array.isArray(trip.flagRange) && trip.flagRange.length === 2
      ? trip.flagRange[1]
      : TripLogger.FLAG_END;

  // Заполняем временную ось (колонка 0 или синтетический шаг 0.1 с при отсутствии)
  let prevT = 0;
  for (let i = 0; i < pointCount; i++) {
    const cell = isCompact
      ? (rows[i] as TripTuple)[0]
      : (rows[i] as TripLegacyRecord)[colHeaders[0]];
    const parsed = parseNumericCell(cell);
    const t = Number.isFinite(parsed) && parsed >= 0 ? parsed : i === 0 ? 0 : prevT + 0.1;
    timestamps[i] = t;
    prevT = t;
  }
  const durationSec = pointCount >= 2 ? Math.max(0, timestamps[pointCount - 1] - timestamps[0]) : 0;

  const channels: TripChannelSeries[] = [];
  const flags: TripFlagSeries[] = [];
  let maxRpm = trip.maxRpm || 0;

  for (let col = 1; col < colHeaders.length; col++) {
    const header = colHeaders[col] || `Канал ${col}`;
    const isFlagCol = isCompact && col >= flagStart && col <= flagEnd;

    if (isFlagCol) {
      const arr = new Uint8Array(pointCount);
      let activeCount = 0;
      for (let i = 0; i < pointCount; i++) {
        const v = parseFlagCell((rows[i] as TripTuple)[col]);
        arr[i] = v;
        if (v) activeCount += 1;
      }
      if (activeCount > 0) {
        const meta = resolveFlagMeta(header);
        flags.push({
          colIndex: col,
          title: header,
          shortTitle: meta.shortTitle,
          color: meta.color,
          values: arr,
          activeCount
        });
      }
      continue;
    }

    const values = new Float64Array(pointCount);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let validCount = 0;
    let nonZeroCount = 0;

    for (let i = 0; i < pointCount; i++) {
      const cell = isCompact ? (rows[i] as TripTuple)[col] : (rows[i] as TripLegacyRecord)[header];
      const v = parseNumericCell(cell);
      values[i] = v;
      if (Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
        validCount += 1;
        if (v !== 0) nonZeroCount += 1;
      }
    }

    if (validCount === 0) continue;
    if (col === 1 && Number.isFinite(max) && max > maxRpm) {
      maxRpm = Math.round(max);
    }

    const meta = parseColumnMeta(header);
    channels.push({
      colIndex: col,
      title: header,
      shortTitle: meta.shortTitle,
      unit: meta.unit,
      color: TRIP_VIEWER_COLORS[channels.length % TRIP_VIEWER_COLORS.length],
      values,
      min,
      max,
      avg: sum / validCount,
      hasVariation: max - min > 1e-6,
      nonZeroCount
    });
  }

  return {
    id: trip.id,
    dateStr: trip.dateStr || '',
    fileName: trip.fileName || '',
    pointCount,
    durationSec,
    maxRpm,
    timestamps,
    channels,
    flags
  };
}

/**
 * Вычисляет статистику канала (min / avg / max) на заданном видимом диапазоне индексов.
 */
export function computeChannelRangeStats(
  values: Float64Array,
  startIdx: number,
  endIdx: number
): ChannelRangeStats {
  const s = Math.max(0, Math.min(values.length - 1, Math.floor(startIdx)));
  const e = Math.max(s, Math.min(values.length - 1, Math.floor(endIdx)));
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  let count = 0;
  for (let i = s; i <= e; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    count += 1;
  }
  if (count === 0) {
    return { min: 0, avg: 0, max: 0 };
  }
  return { min, avg: sum / count, max };
}

/**
 * Подбирает индексы колонок для пресета (до 4 каналов).
 */
export function resolvePresetColumns(channels: TripChannelSeries[], presetId: string): number[] {
  const preset = TRIP_VIEWER_PRESETS.find((p) => p.id === presetId) || TRIP_VIEWER_PRESETS[0];
  const picked: number[] = [];
  for (const pattern of preset.matchPatterns) {
    const found = channels.find(
      (c) => pattern.test(c.title) && !picked.includes(c.colIndex) && c.nonZeroCount > 0
    );
    if (found) picked.push(found.colIndex);
    if (picked.length >= 4) break;
  }
  if (picked.length === 0) {
    for (const ch of channels) {
      if (ch.hasVariation || ch.nonZeroCount > 0) {
        picked.push(ch.colIndex);
        if (picked.length >= 3) break;
      }
    }
  }
  if (picked.length === 0 && channels.length > 0) {
    picked.push(channels[0].colIndex);
  }
  return picked;
}

export interface MinMaxBucket {
  xRatio: number;
  minVal: number;
  maxVal: number;
  lastVal: number;
}

/**
 * Min-Max бакетизация для мгновенной отрисовки длинных поездок (до 45 000 точек)
 * без потери коротких пиков (отскок УОЗ, пропуски, просадки напряжения).
 */
export function downsampleMinMax(
  values: Float64Array,
  startIdx: number,
  endIdx: number,
  bucketCount: number
): MinMaxBucket[] {
  const total = Math.max(0, endIdx - startIdx + 1);
  if (total === 0 || bucketCount <= 0) return [];
  const buckets = Math.max(1, Math.min(total, Math.floor(bucketCount)));
  const out: MinMaxBucket[] = [];
  const span = Math.max(1, endIdx - startIdx);

  if (total <= buckets) {
    for (let i = startIdx; i <= endIdx; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      out.push({
        xRatio: total === 1 ? 0.5 : (i - startIdx) / span,
        minVal: v,
        maxVal: v,
        lastVal: v
      });
    }
    return out;
  }

  const step = total / buckets;
  for (let b = 0; b < buckets; b++) {
    const bStart = startIdx + Math.floor(b * step);
    const bEnd = Math.min(endIdx, startIdx + Math.floor((b + 1) * step) - 1);
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    let lastV = Number.NaN;
    for (let i = bStart; i <= Math.max(bStart, bEnd); i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      lastV = v;
    }
    if (Number.isFinite(minV)) {
      out.push({
        xRatio: buckets === 1 ? 0.5 : b / (buckets - 1),
        minVal: minV,
        maxVal: maxV,
        lastVal: lastV
      });
    }
  }
  return out;
}

export function formatTripTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(Math.floor(secs)).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

export function formatTripMetricValue(val: number): string {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs >= 100 || Number.isInteger(val)) return String(Math.round(val));
  if (abs >= 10) return val.toFixed(1);
  return val.toFixed(2);
}
