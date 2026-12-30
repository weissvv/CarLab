/**
 * Чистый модуль оценки здоровья каналов АЦП (Итэлма/Автэл М73) без привязки к DOM.
 */

export type AdcHealthStatus = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

export type AdcBarFillClass = 'fill-ok' | 'fill-warn' | 'fill-danger' | 'fill-info';

export type AdcOrbStatus = 'ok' | 'warn' | 'danger' | 'neutral';

export type AdcProfileKind =
  'm73_hfm5' | 'vaz_r83' | 'vaz_can_uds' | 'vaz_can_map' | 'vaz_can_freq_maf';

export interface AdcRawInput {
  maf?: number | string | null;
  tps?: number | string | null;
  volt?: number | string | null;
  temp?: number | string | null;
  airTemp?: number | string | null;
  o2?: number | string | null;
  o2_2?: number | string | null;
  roughRoad?: number | string | null;
  o2Resist1?: number | string | null;
  o2Resist2?: number | string | null;
  valvePurge?: number | string | null;
}

export interface AdcFrame2101Flags {
  idle?: boolean;
  o2Ready?: boolean;
  lambda?: boolean;
  fuelCut?: boolean;
  fullLoad?: boolean;
}

export interface AdcFrame2101Snapshot {
  rpm?: number | string | null;
  temp?: number | string | null;
  flags?: AdcFrame2101Flags | null;
}

export interface AdcWindowState {
  o2AdcWindow: number[];
  o2OutSince: number;
  o2_2OutSince: number;
}

export interface AdcEvaluationOptions {
  skipWindowPush?: boolean;
  nowMs?: number;
}

export interface AdcEvaluationInput {
  adc: AdcRawInput | null | undefined;
  latestData?: AdcFrame2101Snapshot | null;
  lastFrame2101At?: number | null;
  adcProfile?: AdcProfileKind;
  state?: Partial<AdcWindowState> | null;
  options?: AdcEvaluationOptions | null;
}

export interface AdcChannelResult {
  value: number | null;
  status: AdcHealthStatus;
  badgeText: string;
  descText: string;
  ratio: number;
  barRatio: number;
  barFillClass: AdcBarFillClass;
  color?: string;
}

export interface AdcSummaryResult {
  status: AdcOrbStatus;
  orbClass: string;
  text: string;
  countOk: number;
  countWarn: number;
  countDanger: number;
  countMissing: number;
}

export interface AdcEvaluationResult {
  isRunning: boolean;
  hasFresh2101: boolean;
  isColdWarmup: boolean;
  channels: {
    maf: AdcChannelResult;
    tps: AdcChannelResult;
    volt: AdcChannelResult;
    temp: AdcChannelResult;
    airTemp: AdcChannelResult;
    o2: AdcChannelResult;
    o2_2: AdcChannelResult;
    roughRoad: AdcChannelResult;
    o2Resist1: AdcChannelResult;
    o2Resist2: AdcChannelResult;
    valvePurge: AdcChannelResult;
  };
  summary: AdcSummaryResult;
  nextState: AdcWindowState;
}

function toFinite(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function buildChannel(
  value: number | null,
  status: AdcHealthStatus,
  badgeText: string,
  descText: string,
  ratio: number,
  color?: string
): AdcChannelResult {
  const barRatio = status === 'neutral' ? 0 : Math.max(0.04, Math.min(1, ratio));
  const barFillClass: AdcBarFillClass =
    status === 'ok'
      ? 'fill-ok'
      : status === 'warn'
        ? 'fill-warn'
        : status === 'danger'
          ? 'fill-danger'
          : 'fill-info';
  const result: AdcChannelResult = {
    value,
    status,
    badgeText,
    descText,
    ratio,
    barRatio,
    barFillClass
  };
  if (color !== undefined) {
    result.color = color;
  }
  return result;
}

function evalHeaterResist(rawVal: unknown, label: string, isRunning: boolean): AdcChannelResult {
  const ohm = toFinite(rawVal);
  if (ohm === null) {
    return buildChannel(
      null,
      'neutral',
      'Нет данных',
      `Канал ${label} не передан блоком управления`,
      0
    );
  }
  const ratio = Math.min(1, ohm / 60);
  if (ohm >= 4 && ohm <= 30) {
    return buildChannel(
      ohm,
      'ok',
      'Норма',
      `Сопротивление нагревателя (${label}) в норме (4–30\u00A0Ом)`,
      ratio
    );
  }
  if (ohm > 30 && ohm <= 60) {
    return buildChannel(
      ohm,
      'warn',
      'Высокое сопротивление',
      `Повышенное сопротивление нагревателя (${label}, >30 Ом). Проверьте разъём`,
      ratio
    );
  }
  if (ohm > 60) {
    return buildChannel(
      ohm,
      'danger',
      'Обрыв цепи',
      `Сопротивление (${label}) >60 Ом — обрыв цепи нагревателя`,
      ratio
    );
  }
  if (ohm > 0) {
    return buildChannel(
      ohm,
      'danger',
      'Короткое замыкание',
      `Сопротивление (${label}) <4 Ом — короткое замыкание нагревателя`,
      ratio
    );
  }
  if (!isRunning) {
    return buildChannel(
      ohm,
      'info',
      'Выкл (двигатель заглушен)',
      `Подогрев (${label}) включается после запуска двигателя`,
      0
    );
  }
  return buildChannel(
    ohm,
    'warn',
    'Выключен (0 Ом)',
    `Нагреватель (${label}) не активен или нет измерения`,
    0
  );
}

/**
 * Оценивает состояние 11 каналов АЦП М73 и формирует структурированную сводку без мутации DOM.
 */
export function evaluateAdcHealth(input: AdcEvaluationInput): AdcEvaluationResult | null {
  if (!input?.adc) return null;

  const adc = input.adc;
  const skipWindowPush = Boolean(input.options?.skipWindowPush);
  const nowMs =
    typeof input.options?.nowMs === 'number' && Number.isFinite(input.options.nowMs)
      ? input.options.nowMs
      : Date.now();
  const adcProfile: AdcProfileKind = input.adcProfile || 'm73_hfm5';
  const isCanUdsProfile =
    adcProfile === 'vaz_can_uds' ||
    adcProfile === 'vaz_can_map' ||
    adcProfile === 'vaz_can_freq_maf';

  const prevWindow = Array.isArray(input.state?.o2AdcWindow) ? input.state.o2AdcWindow.slice() : [];
  let o2OutSince = Number(input.state?.o2OutSince) || 0;
  let o2_2OutSince = Number(input.state?.o2_2OutSince) || 0;

  const mafV = toFinite(adc.maf);
  const voltV = toFinite(adc.volt);

  // Приоритет — свежие обороты и флаги из 21 01 (синхронизируются раз в ~3 с), иначе оценка по АЦП
  const hasFresh2101 = Boolean(
    input.latestData && input.lastFrame2101At && nowMs - input.lastFrame2101At <= 5000
  );
  const latest2101 = hasFresh2101 ? input.latestData || null : null;
  const flags2101 = latest2101 ? latest2101.flags || null : null;
  const isRunning = hasFresh2101
    ? Number(latest2101?.rpm) > 300
    : (voltV !== null && voltV >= 13.35) ||
      (!isCanUdsProfile &&
        mafV !== null &&
        mafV >= 1.22 &&
        mafV <= 4.5 &&
        voltV !== null &&
        voltV >= 11.2);

  // 1. Датчик расхода воздуха / давления во впуске
  let maf: AdcChannelResult;
  if (mafV === null) {
    maf = buildChannel(
      null,
      'neutral',
      'Нет данных',
      isCanUdsProfile
        ? 'Канал датчика воздуха не передан блоком управления'
        : 'Канал датчика расхода воздуха не передан блоком управления',
      0,
      'var(--text-primary)'
    );
  } else if (adcProfile === 'vaz_can_map') {
    const mapRatio = Math.min(1, Math.max(0, mafV / 5.0));
    if (mafV < 0.25) {
      maf = buildChannel(
        mafV,
        'danger',
        'Замыкание на массу',
        'Сигнал датчика давления во впуске < 0.25 В. Замыкание цепи на массу',
        mapRatio,
        'var(--apple-rose)'
      );
    } else if (mafV > 4.75) {
      maf = buildChannel(
        mafV,
        'danger',
        'Обрыв цепи',
        'Сигнал датчика давления во впуске > 4.75 В. Обрыв провода или массы',
        mapRatio,
        'var(--apple-rose)'
      );
    } else if (!isRunning && mafV >= 3.2 && mafV <= 4.6) {
      maf = buildChannel(
        mafV,
        'ok',
        'Норма (покой)',
        'Двигатель заглушен: атмосферное давление в норме (3.2–4.6\u00A0В)',
        mapRatio,
        'var(--apple-green)'
      );
    } else {
      maf = buildChannel(
        mafV,
        'ok',
        isRunning ? 'Активен' : 'Цепь исправна',
        isRunning
          ? 'Двигатель запущен: сигнал датчика давления во впуске в рабочем диапазоне'
          : 'Сигнал датчика давления во впуске в допустимом диапазоне (0.25–4.75\u00A0В)',
        mapRatio,
        'var(--apple-green)'
      );
    }
  } else if (adcProfile === 'vaz_can_freq_maf') {
    // Частотный ДМРВ (`22 00 03` / `21 03`: период сигнала в мкс, OpenDiag `param_277`, рабочий диапазон ~200..1200 мкс, warn > 2500 мкс)
    const freqRatio = Math.min(1, Math.max(0, mafV / 2500));
    if (mafV <= 0) {
      maf = buildChannel(
        mafV,
        'danger',
        'Нет сигнала',
        'Период частотного ДМРВ = 0 мкс (обрыв цепи или неисправность датчика)',
        0,
        'var(--apple-rose)'
      );
    } else if (mafV > 2500) {
      maf = buildChannel(
        mafV,
        'warn',
        'Завышен период',
        'Период сигнала частотного ДМРВ > 2500 мкс (проверьте питание и разъём ДМРВ)',
        1,
        'var(--apple-amber)'
      );
    } else {
      maf = buildChannel(
        mafV,
        'ok',
        isRunning ? 'Активен' : 'Цепь исправна',
        'Период сигнала частотного ДМРВ в рабочем диапазоне (~200–1200\u00A0мкс)',
        freqRatio,
        'var(--apple-green)'
      );
    }
  } else if (adcProfile === 'vaz_can_uds') {
    const canRatio = Math.min(1, Math.max(0, mafV / 5.0));
    if (mafV > 4.9) {
      maf = buildChannel(
        mafV,
        'danger',
        'Выход за пределы',
        'Напряжение датчика воздуха > 4.9 В (обрыв или замыкание на +5 В)',
        canRatio,
        'var(--apple-rose)'
      );
    } else {
      maf = buildChannel(
        mafV,
        'ok',
        isRunning ? 'Активен' : 'Цепь исправна',
        'Сигнал датчика воздуха в допустимом рабочем диапазоне',
        canRatio,
        'var(--apple-green)'
      );
    }
  } else {
    const mafRatio = isRunning ? mafV / 5.0 : Math.min(1, Math.max(0, (mafV - 0.95) / 0.15));
    if (!isRunning) {
      if (mafV >= 0.996 && mafV <= 1.02) {
        maf = buildChannel(
          mafV,
          'ok',
          'Идеал',
          'Заглушен: новый исправный датчик (0.996–1.020\u00A0В)',
          mafRatio,
          'var(--apple-green)'
        );
      } else if (mafV > 1.02 && mafV <= 1.035) {
        maf = buildChannel(
          mafV,
          'ok',
          'Норма',
          'Заглушен: рабочий датчик (1.021–1.035\u00A0В)',
          mafRatio,
          'var(--apple-green)'
        );
      } else if (mafV > 1.035 && mafV <= 1.05) {
        maf = buildChannel(
          mafV,
          'warn',
          'Износ',
          'Заглушен: износ датчика, возможен повышенный расход топлива',
          mafRatio,
          'var(--apple-amber)'
        );
      } else if (mafV > 1.05) {
        maf = buildChannel(
          mafV,
          'danger',
          'Выше нормы',
          'Заглушен: >1.050 В (выше допуска). Проверьте массы, питание и датчик',
          mafRatio,
          'var(--apple-rose)'
        );
      } else {
        maf = buildChannel(
          mafV,
          'danger',
          'Ниже нормы',
          'Заглушен: <0.996 В (ниже допуска). Проверьте массы и проводку датчика',
          mafRatio,
          'var(--apple-rose)'
        );
      }
    } else if (mafV >= 1.01 && mafV <= 4.8) {
      maf = buildChannel(
        mafV,
        'ok',
        'Активен',
        'Двигатель запущен: рабочий отклик датчика расхода воздуха',
        mafRatio,
        'var(--apple-green)'
      );
    } else {
      maf = buildChannel(
        mafV,
        'danger',
        'Выход за пределы',
        'Напряжение вне рабочего диапазона',
        mafRatio,
        'var(--apple-rose)'
      );
    }
  }

  // 2. Датчик положения дроссельной заслонки
  const tpsV = toFinite(adc.tps);
  let tps: AdcChannelResult;
  if (tpsV === null) {
    tps = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал датчика дросселя не передан блоком управления',
      0
    );
  } else if (isCanUdsProfile) {
    const tpsRatio = Math.min(1, Math.max(0, tpsV / 5.0));
    if (tpsV < 0.25) {
      tps = buildChannel(
        tpsV,
        'danger',
        'Замыкание на массу',
        'Сигнал электронного дросселя < 0.25 В. Замыкание цепи на массу',
        tpsRatio
      );
    } else if (tpsV > 4.75) {
      tps = buildChannel(
        tpsV,
        'danger',
        'Обрыв цепи',
        'Сигнал электронного дросселя > 4.75 В. Обрыв провода или массы',
        tpsRatio
      );
    } else {
      tps = buildChannel(
        tpsV,
        'ok',
        'Норма',
        'Датчик электронного дросселя в рабочем диапазоне (0.25–4.75\u00A0В)',
        tpsRatio
      );
    }
  } else {
    const tpsRatio = tpsV / 5.0;
    if (tpsV >= 0.35 && tpsV <= 0.65) {
      tps = buildChannel(
        tpsV,
        'ok',
        'Закрыта (0%)',
        'Начальное положение заслонки в норме (0.35–0.65\u00A0В)',
        tpsRatio
      );
    } else if (tpsV > 0.65 && tpsV <= 0.75) {
      if (flags2101 && !flags2101.idle) {
        const openPct = Math.min(100, Math.max(1, ((tpsV - 0.5) / 4.0) * 100)).toFixed(0);
        tps = buildChannel(
          tpsV,
          'info',
          `Приоткрыта (~${openPct}%)`,
          'Педаль газа слегка нажата (не холостой ход)',
          tpsRatio
        );
      } else {
        tps = buildChannel(
          tpsV,
          'warn',
          'Смещение нуля',
          'Возможен перетяг троса газа или нагар на упоре дросселя',
          tpsRatio
        );
      }
    } else if (tpsV > 0.75 && tpsV <= 4.7) {
      const openPct = Math.min(100, Math.max(0, ((tpsV - 0.5) / 4.0) * 100)).toFixed(0);
      tps = buildChannel(
        tpsV,
        'info',
        `Открыта (~${openPct}%)`,
        'Дроссельная заслонка открыта, сигнал изменяется плавно',
        tpsRatio
      );
    } else if (tpsV < 0.35) {
      tps = buildChannel(
        tpsV,
        'danger',
        'Замыкание на массу',
        'Напряжение < 0.35 В. Замыкание сигнального провода на кузов',
        tpsRatio
      );
    } else {
      tps = buildChannel(
        tpsV,
        'danger',
        'Обрыв цепи',
        'Напряжение > 4.70 В. Обрыв сигнального провода или массы',
        tpsRatio
      );
    }
  }

  // 3. Бортовая сеть (Аккумулятор / Генератор)
  let volt: AdcChannelResult;
  if (voltV === null) {
    volt = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал напряжения бортсети не передан блоком управления',
      0
    );
  } else {
    const voltRatio = Math.max(0, Math.min(1, (voltV - 10.0) / 5.5));
    if (!isRunning) {
      if (voltV >= 12.4) {
        volt = buildChannel(
          voltV,
          'ok',
          'Аккумулятор заряжен',
          'Заглушен: напряжение батареи в норме (80–100% заряда)',
          voltRatio
        );
      } else if (voltV >= 12.0) {
        volt = buildChannel(
          voltV,
          'warn',
          'Аккумулятор разряжен',
          'Заглушен: низкое напряжение батареи (требуется подзарядка)',
          voltRatio
        );
      } else {
        volt = buildChannel(
          voltV,
          'danger',
          'Глубокий разряд',
          'Заглушен: напряжение < 12.0 В. Риск отказа запуска двигателя',
          voltRatio
        );
      }
    } else if (voltV >= 13.8 && voltV <= 14.7) {
      volt = buildChannel(
        voltV,
        'ok',
        'Зарядка в норме',
        'Работает: генератор выдаёт стабильные 13.8–14.7\u00A0В',
        voltRatio
      );
    } else if (voltV >= 13.2 && voltV < 13.8) {
      volt = buildChannel(
        voltV,
        'warn',
        'Под нагрузкой',
        'Работает: небольшая просадка напряжения генератора',
        voltRatio
      );
    } else if (voltV < 13.2) {
      volt = buildChannel(
        voltV,
        'danger',
        'Недозаряд',
        'Работает: генератор не справляется (<13.2 В). Проверьте ремень и щётки',
        voltRatio
      );
    } else {
      volt = buildChannel(
        voltV,
        'danger',
        'Перезаряд',
        'Работает: опасное перенапряжение (>14.7 В). Неисправен регулятор напряжения',
        voltRatio
      );
    }
  }

  // 4. Датчик температуры двигателя
  const tempV = toFinite(adc.temp);
  let temp: AdcChannelResult;
  if (tempV === null) {
    temp = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал датчика температуры двигателя не передан блоком управления',
      0
    );
  } else {
    const tempRatio = tempV / 5.0;
    if (tempV >= 0.2 && tempV <= 4.8) {
      temp = buildChannel(
        tempV,
        'ok',
        'Цепь исправна',
        'Датчик температуры двигателя в рабочем диапазоне',
        tempRatio
      );
    } else if (tempV > 4.8) {
      temp = buildChannel(
        tempV,
        'danger',
        'Обрыв цепи',
        'Около 5.0 В — обрыв провода датчика температуры двигателя',
        tempRatio
      );
    } else {
      temp = buildChannel(
        tempV,
        'danger',
        'Замыкание на массу',
        'Замыкание провода датчика температуры двигателя на кузов',
        tempRatio
      );
    }
  }

  // 5. Датчик температуры воздуха на впуске
  const airV = toFinite(adc.airTemp);
  let airTemp: AdcChannelResult;
  if (airV === null) {
    airTemp = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал датчика температуры воздуха не передан блоком управления',
      0
    );
  } else {
    const airRatio = airV / 5.0;
    if (airV >= 0.2 && airV <= 4.8) {
      airTemp = buildChannel(
        airV,
        'ok',
        'Цепь исправна',
        'Датчик температуры воздуха в рабочем диапазоне',
        airRatio
      );
    } else if (airV > 4.8) {
      airTemp = buildChannel(
        airV,
        'danger',
        'Обрыв цепи',
        'Около 5.0 В — обрыв провода датчика температуры воздуха',
        airRatio
      );
    } else {
      airTemp = buildChannel(
        airV,
        'danger',
        'Замыкание на массу',
        'Замыкание провода датчика температуры воздуха на кузов',
        airRatio
      );
    }
  }

  // 6. Датчик кислорода 1 (до катализатора)
  const o2V = toFinite(adc.o2);
  const isColdWarmup = Boolean(
    isRunning &&
      ((flags2101 && !flags2101.o2Ready) ||
        (latest2101 && Number.isFinite(Number(latest2101.temp)) && Number(latest2101.temp) < 65))
  );
  let o2: AdcChannelResult;
  const o2AdcWindow = prevWindow;
  if (o2V === null) {
    o2OutSince = 0;
    o2 = buildChannel(
      null,
      'neutral',
      'Нет данных',
      adcProfile === 'vaz_r83'
        ? 'Канал потенциометра СО (R83) не передан блоком управления'
        : 'Канал датчика кислорода 1 не передан блоком управления',
      0
    );
  } else if (adcProfile === 'vaz_r83') {
    o2OutSince = 0;
    const coRatio = Math.min(1, Math.max(0, o2V / 5.0));
    if (o2V < 0.1) {
      o2 = buildChannel(
        o2V,
        'danger',
        'Замыкание на массу',
        'Сигнал потенциометра СО (R83) < 0.1 В. Замыкание цепи на массу',
        coRatio
      );
    } else if (o2V > 4.9) {
      o2 = buildChannel(
        o2V,
        'danger',
        'Обрыв цепи',
        'Сигнал потенциометра СО (R83) > 4.9 В. Обрыв цепи потенциометра СО',
        coRatio
      );
    } else {
      o2 = buildChannel(
        o2V,
        'ok',
        'Норма (СО R83)',
        'Напряжение потенциометра СО (Россия-83) в рабочем диапазоне (0.1–4.9\u00A0В)',
        coRatio
      );
    }
  } else {
    const o2Ratio = o2V / 1.0;
    if (!skipWindowPush || o2AdcWindow.length === 0) {
      o2AdcWindow.push(o2V);
      if (o2AdcWindow.length > 15) o2AdcWindow.shift();
    }
    let o2Min = o2V;
    let o2Max = o2V;
    for (let i = 0; i < o2AdcWindow.length; i++) {
      const v = o2AdcWindow[i];
      if (v < o2Min) o2Min = v;
      if (v > o2Max) o2Max = v;
    }
    const isO2Oscillating = o2AdcWindow.length >= 4 && o2Max - o2Min >= 0.25;
    const isWarmClosedLoop = Boolean(
      latest2101 &&
        Number(latest2101.rpm) > 500 &&
        Number(latest2101.temp) >= 70 &&
        flags2101?.lambda &&
        !flags2101.fuelCut &&
        !flags2101.fullLoad
    );
    const isO2FlatInWindow = o2AdcWindow.length >= 15 && o2Max - o2Min < 0.15;

    if (!isRunning && o2V >= 0.38 && o2V <= 0.52) {
      o2OutSince = 0;
      o2 = buildChannel(
        o2V,
        'info',
        'Двигатель заглушен',
        'Опорное напряжение ~0.45 В при включённом зажигании — норма',
        o2Ratio
      );
    } else if (o2V >= 0.42 && o2V <= 0.48) {
      o2OutSince = 0;
      if (isO2Oscillating) {
        o2 = buildChannel(
          o2V,
          'ok',
          'Регулирование',
          'Активное регулирование смеси датчиком кислорода (0.1–0.9\u00A0В)',
          o2Ratio
        );
      } else if (isColdWarmup) {
        o2 = buildChannel(
          o2V,
          'info',
          'Прогрев',
          'Двигатель прогревается — опорные ~0.45\u00A0В до прогрева датчика (норма)',
          o2Ratio
        );
      } else {
        o2 = buildChannel(
          o2V,
          'warn',
          'Прогрев / ожидание',
          'Опорные ~0.45\u00A0В. Датчик прогревается или контроль смеси временно неактивен',
          o2Ratio
        );
      }
    } else if (o2V >= 0.05 && o2V < 0.42) {
      o2OutSince = 0;
      if (isWarmClosedLoop && isO2FlatInWindow) {
        o2 = buildChannel(
          o2V,
          'warn',
          'Завис (бедная)',
          'Датчик кислорода 1 не переключается более 3\u00A0с (размах <0.15\u00A0В)',
          o2Ratio
        );
      } else {
        o2 = buildChannel(
          o2V,
          'ok',
          'Бедная смесь',
          'Сигнал датчика кислорода 1 в зоне бедной смеси (0.1–0.4\u00A0В)',
          o2Ratio
        );
      }
    } else if (o2V > 0.48 && o2V <= 0.95) {
      o2OutSince = 0;
      if (isWarmClosedLoop && isO2FlatInWindow) {
        o2 = buildChannel(
          o2V,
          'warn',
          'Завис (богатая)',
          'Датчик кислорода 1 не переключается более 3\u00A0с (размах <0.15\u00A0В)',
          o2Ratio
        );
      } else {
        o2 = buildChannel(
          o2V,
          'ok',
          'Богатая смесь',
          'Сигнал датчика кислорода 1 в зоне богатой смеси (0.5–0.9\u00A0В)',
          o2Ratio
        );
      }
    } else if (flags2101?.fuelCut && o2V < 0.05) {
      o2OutSince = 0;
      o2 = buildChannel(
        o2V,
        'info',
        'Отсечка топлива',
        'Торможение двигателем: подача топлива отключена (норма)',
        o2Ratio
      );
    } else {
      if (!o2OutSince) o2OutSince = nowMs;
      if (nowMs - o2OutSince >= 3500) {
        o2 = buildChannel(
          o2V,
          'danger',
          'Залипание сигнала',
          'Сигнал удерживается вне диапазона 0.05–0.95 В более 3.5 с',
          o2Ratio
        );
      } else {
        o2 = buildChannel(
          o2V,
          'warn',
          'Пик сигнала',
          'Кратковременный выход за 0.05–0.95 В (проверка длительности...)',
          o2Ratio
        );
      }
    }
  }

  // 7. Датчик кислорода 2 (после катализатора)
  const o2_2V = toFinite(adc.o2_2);
  let o2_2: AdcChannelResult;
  if (o2_2V === null) {
    o2_2OutSince = 0;
    o2_2 = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал датчика кислорода 2 не передан блоком управления',
      0
    );
  } else {
    const o2_2Ratio = o2_2V / 1.0;
    if (!isRunning && o2_2V >= 0.38 && o2_2V <= 0.52) {
      o2_2OutSince = 0;
      o2_2 = buildChannel(
        o2_2V,
        'info',
        'Двигатель заглушен',
        'Опорное напряжение ~0.45 В при включённом зажигании — норма',
        o2_2Ratio
      );
    } else if (o2_2V >= 0.55 && o2_2V <= 0.78) {
      o2_2OutSince = 0;
      o2_2 = buildChannel(
        o2_2V,
        'ok',
        'Сигнал в норме',
        'Стабильный сигнал после катализатора (0.55–0.78\u00A0В)',
        o2_2Ratio
      );
    } else if (o2_2V >= 0.42 && o2_2V <= 0.48) {
      o2_2OutSince = 0;
      if (isColdWarmup) {
        o2_2 = buildChannel(
          o2_2V,
          'info',
          'Прогрев',
          'Двигатель прогревается — опорные ~0.45 В до нагрева датчика (норма)',
          o2_2Ratio
        );
      } else {
        o2_2 = buildChannel(
          o2_2V,
          'warn',
          'Прогрев / ожидание',
          'Опорное напряжение ненагретого датчика кислорода',
          o2_2Ratio
        );
      }
    } else if (o2_2V >= 0.05 && o2_2V < 0.55) {
      o2_2OutSince = 0;
      o2_2 = buildChannel(
        o2_2V,
        'warn',
        'Бедный отклик',
        'Напряжение ниже обычного диапазона после катализатора',
        o2_2Ratio
      );
    } else if (o2_2V > 0.78 && o2_2V <= 0.95) {
      o2_2OutSince = 0;
      o2_2 = buildChannel(
        o2_2V,
        'warn',
        'Богатый отклик',
        'Повышенный уровень напряжения датчика кислорода 2',
        o2_2Ratio
      );
    } else if (flags2101?.fuelCut && o2_2V < 0.05) {
      o2_2OutSince = 0;
      o2_2 = buildChannel(
        o2_2V,
        'info',
        'Отсечка топлива',
        'Торможение двигателем: подача топлива отключена (норма)',
        o2_2Ratio
      );
    } else {
      if (!o2_2OutSince) o2_2OutSince = nowMs;
      if (nowMs - o2_2OutSince >= 3500) {
        o2_2 = buildChannel(
          o2_2V,
          'danger',
          'Ошибка сигнала',
          'Сигнал удерживается вне диапазона 0.05–0.95 В более 3.5 с',
          o2_2Ratio
        );
      } else {
        o2_2 = buildChannel(
          o2_2V,
          'warn',
          'Пик сигнала',
          'Кратковременный выход за 0.05–0.95 В (проверка длительности...)',
          o2_2Ratio
        );
      }
    }
  }

  // 8. Датчик неровной дороги
  const roughV = toFinite(adc.roughRoad);
  let roughRoad: AdcChannelResult;
  if (roughV === null) {
    roughRoad = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал датчика неровной дороги не передан блоком управления',
      0
    );
  } else {
    const roughRatio = roughV / 5.0;
    if (roughV >= 2.2 && roughV <= 2.8) {
      roughRoad = buildChannel(
        roughV,
        'ok',
        'Покой (~2.5 В)',
        'Опорное напряжение датчика в норме (около 2.5 В)',
        roughRatio
      );
    } else if (roughV >= 0.5 && roughV <= 4.5) {
      roughRoad = buildChannel(
        roughV,
        'info',
        'Динамика дороги',
        'Датчик фиксирует неровности дороги и вибрации кузова',
        roughRatio
      );
    } else {
      roughRoad = buildChannel(
        roughV,
        'danger',
        'Неисправность',
        'Выход напряжения за допустимый предел датчика',
        roughRatio
      );
    }
  }

  // 9–10. Подогрев датчиков кислорода 1 и 2
  const o2Resist1 = evalHeaterResist(adc.o2Resist1, 'датчик кислорода 1', isRunning);
  const o2Resist2 = evalHeaterResist(adc.o2Resist2, 'датчик кислорода 2', isRunning);

  // 11. Клапан продувки бака (В)
  const vpV = toFinite(adc.valvePurge);
  let valvePurge: AdcChannelResult;
  if (vpV === null) {
    valvePurge = buildChannel(
      null,
      'neutral',
      'Нет данных',
      'Канал клапана продувки бака не передан блоком управления',
      0
    );
  } else {
    const vpRatio = Math.min(1, Math.max(0, vpV / 15.0));
    if (vpV > 14.8) {
      valvePurge = buildChannel(
        vpV,
        'danger',
        'Перенапряжение',
        'Напряжение >14.8 В в цепи клапана продувки бака',
        vpRatio
      );
    } else if (vpV < 0.5) {
      valvePurge = buildChannel(
        vpV,
        'info',
        '0 В (выкл / нет)',
        'Низкий уровень: клапан открыт, нет +12 В или канал не используется',
        vpRatio
      );
    } else {
      valvePurge = buildChannel(
        vpV,
        'ok',
        'Цепь исправна',
        'Напряжение в цепи клапана продувки бака в норме',
        vpRatio
      );
    }
  }

  const allChannels: AdcChannelResult[] = [
    maf,
    tps,
    volt,
    temp,
    airTemp,
    o2,
    o2_2,
    roughRoad,
    o2Resist1,
    o2Resist2,
    valvePurge
  ];

  let countOk = 0;
  let countWarn = 0;
  let countDanger = 0;
  let countMissing = 0;
  for (const ch of allChannels) {
    if (ch.status === 'ok') countOk++;
    else if (ch.status === 'warn') countWarn++;
    else if (ch.status === 'danger') countDanger++;
    else if (ch.status === 'neutral' && ch.badgeText === 'Нет данных') countMissing++;
  }

  let orbStatus: AdcOrbStatus;
  let summaryText: string;
  if (countDanger > 0) {
    orbStatus = 'danger';
    summaryText = `Обнаружены неисправности датчиков: ${countDanger}`;
  } else if (countWarn > 0) {
    orbStatus = 'warn';
    summaryText = `Есть предупреждения по датчикам: ${countWarn}`;
  } else if (countOk === 0 && countMissing > 0) {
    orbStatus = 'neutral';
    summaryText = `Нет данных по датчикам (${countMissing} каналов)`;
  } else if (countMissing > 0) {
    orbStatus = 'ok';
    summaryText = `Проверенные датчики в норме (без данных: ${countMissing})`;
  } else {
    orbStatus = 'ok';
    summaryText = 'Все проверенные цепи датчиков в норме';
  }

  return {
    isRunning,
    hasFresh2101,
    isColdWarmup,
    channels: {
      maf,
      tps,
      volt,
      temp,
      airTemp,
      o2,
      o2_2,
      roughRoad,
      o2Resist1,
      o2Resist2,
      valvePurge
    },
    summary: {
      status: orbStatus,
      orbClass: `adc-status-orb status-orb-${orbStatus}`,
      text: summaryText,
      countOk,
      countWarn,
      countDanger,
      countMissing
    },
    nextState: {
      o2AdcWindow,
      o2OutSince,
      o2_2OutSince
    }
  };
}
