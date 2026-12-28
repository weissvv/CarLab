import { describe, expect, test } from 'vitest';
import { type AdcRawInput, evaluateAdcHealth } from '../src/core/adc-evaluator.ts';

function healthyRunningAdc(overrides: Partial<AdcRawInput> = {}): AdcRawInput {
  return {
    maf: 1.4,
    tps: 0.5,
    volt: 14.2,
    temp: 2.0,
    airTemp: 2.5,
    o2: 0.25,
    o2_2: 0.68,
    roughRoad: 2.5,
    o2Resist1: 12,
    o2Resist2: 14,
    valvePurge: 12.1,
    ...overrides
  };
}

describe('evaluateAdcHealth', () => {
  test('returns null when adc input is missing', () => {
    expect(evaluateAdcHealth({ adc: null })).toBeNull();
    expect(evaluateAdcHealth({ adc: undefined })).toBeNull();
  });

  test('reports neutral summary when all 11 channels are missing', () => {
    const res = evaluateAdcHealth({ adc: {} });
    expect(res).not.toBeNull();
    expect(res?.summary.status).toBe('neutral');
    expect(res?.summary.orbClass).toBe('adc-status-orb status-orb-neutral');
    expect(res?.summary.countMissing).toBe(11);
    expect(res?.summary.text).toBe('Нет данных по датчикам (11 каналов)');
  });

  test('reports all OK summary when all 11 channels are healthy', () => {
    const res = evaluateAdcHealth({
      adc: healthyRunningAdc(),
      latestData: { rpm: 850, temp: 90, flags: { idle: true, o2Ready: true } },
      lastFrame2101At: 10000,
      options: { nowMs: 10500 }
    });
    expect(res?.isRunning).toBe(true);
    expect(res?.summary.status).toBe('ok');
    expect(res?.summary.countOk).toBe(11);
    expect(res?.summary.countWarn).toBe(0);
    expect(res?.summary.countDanger).toBe(0);
    expect(res?.summary.countMissing).toBe(0);
    expect(res?.summary.text).toBe('Все проверенные цепи датчиков в норме');
  });

  test('evaluates MAF thresholds at rest and while running', () => {
    const idleCases: Array<[number, string, string]> = [
      [0.995, 'danger', 'Ниже нормы'],
      [1.01, 'ok', 'Идеал'],
      [1.028, 'ok', 'Норма'],
      [1.045, 'warn', 'Износ'],
      [1.06, 'danger', 'Выше нормы']
    ];
    for (const [maf, status, badge] of idleCases) {
      const res = evaluateAdcHealth({
        adc: { maf, volt: 12.6 },
        latestData: { rpm: 0 },
        lastFrame2101At: 1000,
        options: { nowMs: 1500 }
      });
      expect(res?.isRunning).toBe(false);
      expect(res?.channels.maf.status).toBe(status);
      expect(res?.channels.maf.badgeText).toBe(badge);
    }

    const runOk = evaluateAdcHealth({
      adc: { maf: 2.0, volt: 14.1 },
      latestData: { rpm: 2000 },
      lastFrame2101At: 1000,
      options: { nowMs: 1500 }
    });
    expect(runOk?.channels.maf.status).toBe('ok');
    expect(runOk?.channels.maf.badgeText).toBe('Активен');

    const runBad = evaluateAdcHealth({
      adc: { maf: 4.9, volt: 14.1 },
      latestData: { rpm: 2000 },
      lastFrame2101At: 1000,
      options: { nowMs: 1500 }
    });
    expect(runBad?.channels.maf.status).toBe('danger');
    expect(runBad?.channels.maf.badgeText).toBe('Выход за пределы');
  });

  test('evaluates TPS thresholds including idle flag disambiguation', () => {
    const closed = evaluateAdcHealth({ adc: { tps: 0.5 } });
    expect(closed?.channels.tps.status).toBe('ok');
    expect(closed?.channels.tps.badgeText).toBe('Закрыта (0%)');

    const shiftIdle = evaluateAdcHealth({
      adc: { tps: 0.7 },
      latestData: { rpm: 850, flags: { idle: true } },
      lastFrame2101At: 1000,
      options: { nowMs: 1200 }
    });
    expect(shiftIdle?.channels.tps.status).toBe('warn');
    expect(shiftIdle?.channels.tps.badgeText).toBe('Смещение нуля');

    const slightPress = evaluateAdcHealth({
      adc: { tps: 0.7 },
      latestData: { rpm: 950, flags: { idle: false } },
      lastFrame2101At: 1000,
      options: { nowMs: 1200 }
    });
    expect(slightPress?.channels.tps.status).toBe('info');
    expect(slightPress?.channels.tps.badgeText).toBe('Приоткрыта (~5%)');

    const open = evaluateAdcHealth({ adc: { tps: 2.5 } });
    expect(open?.channels.tps.status).toBe('info');
    expect(open?.channels.tps.badgeText).toBe('Открыта (~50%)');

    expect(evaluateAdcHealth({ adc: { tps: 0.2 } })?.channels.tps.badgeText).toBe(
      'Замыкание на массу'
    );
    expect(evaluateAdcHealth({ adc: { tps: 4.8 } })?.channels.tps.badgeText).toBe('Обрыв цепи');
  });

  test('evaluates battery/alternator voltage and temperature sensors', () => {
    expect(evaluateAdcHealth({ adc: { volt: 12.6 } })?.channels.volt.badgeText).toBe(
      'Аккумулятор заряжен'
    );
    expect(evaluateAdcHealth({ adc: { volt: 12.1 } })?.channels.volt.badgeText).toBe(
      'Аккумулятор разряжен'
    );
    expect(evaluateAdcHealth({ adc: { volt: 11.5 } })?.channels.volt.badgeText).toBe(
      'Глубокий разряд'
    );

    const runCases: Array<[number, string, string]> = [
      [14.2, 'ok', 'Зарядка в норме'],
      [13.5, 'warn', 'Под нагрузкой'],
      [12.8, 'danger', 'Недозаряд'],
      [15.1, 'danger', 'Перезаряд']
    ];
    for (const [volt, status, badge] of runCases) {
      const res = evaluateAdcHealth({
        adc: { volt },
        latestData: { rpm: 1000 },
        lastFrame2101At: 1000,
        options: { nowMs: 1500 }
      });
      expect(res?.channels.volt.status).toBe(status);
      expect(res?.channels.volt.badgeText).toBe(badge);
    }

    expect(evaluateAdcHealth({ adc: { temp: 0.1 } })?.channels.temp.badgeText).toBe(
      'Замыкание на массу'
    );
    expect(evaluateAdcHealth({ adc: { temp: 4.9 } })?.channels.temp.badgeText).toBe('Обрыв цепи');
    expect(evaluateAdcHealth({ adc: { airTemp: 2.2 } })?.channels.airTemp.badgeText).toBe(
      'Цепь исправна'
    );
  });

  test('evaluates O2_1 oscillation window, closed-loop stuck detection, fuelCut, and timeout', () => {
    const prevState = { o2AdcWindow: [0.1, 0.8, 0.2], o2OutSince: 0, o2_2OutSince: 0 };
    const osc = evaluateAdcHealth({
      adc: { o2: 0.45, volt: 14.2 },
      latestData: { rpm: 850, temp: 90, flags: { o2Ready: true, lambda: true } },
      lastFrame2101At: 1000,
      state: prevState,
      options: { nowMs: 1200 }
    });
    expect(osc?.channels.o2.status).toBe('ok');
    expect(osc?.channels.o2.badgeText).toBe('Регулирование');
    // Input state must not be mutated
    expect(prevState.o2AdcWindow).toHaveLength(3);
    expect(osc?.nextState.o2AdcWindow).toHaveLength(4);

    // skipWindowPush keeps existing non-empty window intact
    const skipped = evaluateAdcHealth({
      adc: { o2: 0.45, volt: 14.2 },
      latestData: { rpm: 850, temp: 90, flags: { o2Ready: true } },
      lastFrame2101At: 1000,
      state: prevState,
      options: { nowMs: 1200, skipWindowPush: true }
    });
    expect(skipped?.nextState.o2AdcWindow).toEqual([0.1, 0.8, 0.2]);

    // Cold warmup reference voltage is info, not warn
    const cold = evaluateAdcHealth({
      adc: { o2: 0.45, o2_2: 0.45, volt: 14.2 },
      latestData: { rpm: 1100, temp: 40, flags: { o2Ready: false } },
      lastFrame2101At: 1000,
      options: { nowMs: 1200 }
    });
    expect(cold?.isColdWarmup).toBe(true);
    expect(cold?.channels.o2.status).toBe('info');
    expect(cold?.channels.o2.badgeText).toBe('Прогрев');
    expect(cold?.channels.o2_2.status).toBe('info');
    expect(cold?.channels.o2_2.badgeText).toBe('Прогрев');

    // Warm closed-loop flat 15-sample window -> stuck lean
    const flatLean = evaluateAdcHealth({
      adc: { o2: 0.2, volt: 14.2 },
      latestData: {
        rpm: 900,
        temp: 90,
        flags: { o2Ready: true, lambda: true, fuelCut: false, fullLoad: false }
      },
      lastFrame2101At: 1000,
      state: { o2AdcWindow: Array(15).fill(0.21), o2OutSince: 0, o2_2OutSince: 0 },
      options: { nowMs: 1200 }
    });
    expect(flatLean?.channels.o2.status).toBe('warn');
    expect(flatLean?.channels.o2.badgeText).toBe('Завис (бедная)');

    // Fuel cut allows < 0.05V as info
    const pxx = evaluateAdcHealth({
      adc: { o2: 0.01, o2_2: 0.01, volt: 14.2 },
      latestData: { rpm: 2200, temp: 90, flags: { fuelCut: true } },
      lastFrame2101At: 1000,
      options: { nowMs: 1200 }
    });
    expect(pxx?.channels.o2.status).toBe('info');
    expect(pxx?.channels.o2.badgeText).toBe('Отсечка топлива');
    expect(pxx?.channels.o2_2.status).toBe('info');
    expect(pxx?.channels.o2_2.badgeText).toBe('Отсечка топлива');

    // Out-of-range O2 transitions from warn to danger after 3500ms
    const peak = evaluateAdcHealth({
      adc: { o2: 1.05, volt: 14.2 },
      latestData: { rpm: 900, temp: 90, flags: { o2Ready: true } },
      lastFrame2101At: 1000,
      options: { nowMs: 1000 }
    });
    expect(peak?.channels.o2.status).toBe('warn');
    expect(peak?.channels.o2.badgeText).toBe('Пик сигнала');
    expect(peak?.nextState.o2OutSince).toBe(1000);

    const stuck = evaluateAdcHealth({
      adc: { o2: 1.05, volt: 14.2 },
      latestData: { rpm: 900, temp: 90, flags: { o2Ready: true } },
      lastFrame2101At: 4000,
      state: peak?.nextState,
      options: { nowMs: 4500 }
    });
    expect(stuck?.channels.o2.status).toBe('danger');
    expect(stuck?.channels.o2.badgeText).toBe('Залипание сигнала');
  });

  test('excludes O2_2 and O2_2 heater from missing count in Euro-2 mode', () => {
    const res = evaluateAdcHealth({
      adc: healthyRunningAdc({ o2_2: undefined, o2Resist2: undefined }),
      latestData: { rpm: 850, temp: 90, flags: { o2Ready: true } },
      lastFrame2101At: 1000,
      isEuro2Mode: true,
      options: { nowMs: 1200 }
    });
    expect(res?.channels.o2_2.status).toBe('neutral');
    expect(res?.channels.o2_2.badgeText).toBe('Откл. (Евро-2)');
    expect(res?.channels.o2Resist2.status).toBe('neutral');
    expect(res?.channels.o2Resist2.badgeText).toBe('Откл. (Евро-2)');
    expect(res?.summary.countMissing).toBe(0);
    expect(res?.summary.text).toBe('Все проверенные цепи датчиков в норме');
  });

  test('evaluates heater resistance, rough road sensor, and purge valve', () => {
    expect(evaluateAdcHealth({ adc: { o2Resist1: 12 } })?.channels.o2Resist1.badgeText).toBe(
      'Норма'
    );
    expect(evaluateAdcHealth({ adc: { o2Resist1: 45 } })?.channels.o2Resist1.badgeText).toBe(
      'Высокое сопротивление'
    );
    expect(evaluateAdcHealth({ adc: { o2Resist1: 70 } })?.channels.o2Resist1.badgeText).toBe(
      'Обрыв цепи'
    );
    expect(evaluateAdcHealth({ adc: { o2Resist1: 2 } })?.channels.o2Resist1.badgeText).toBe(
      'Короткое замыкание'
    );
    expect(
      evaluateAdcHealth({
        adc: { o2Resist1: 0, volt: 12.6 },
        latestData: { rpm: 0 },
        lastFrame2101At: 1000,
        options: { nowMs: 1200 }
      })?.channels.o2Resist1.badgeText
    ).toBe('Выкл (двигатель заглушен)');
    expect(
      evaluateAdcHealth({
        adc: { o2Resist1: 0, volt: 14.2 },
        latestData: { rpm: 900 },
        lastFrame2101At: 1000,
        options: { nowMs: 1200 }
      })?.channels.o2Resist1.badgeText
    ).toBe('Выключен (0 Ом)');

    expect(evaluateAdcHealth({ adc: { roughRoad: 2.5 } })?.channels.roughRoad.badgeText).toBe(
      'Покой (~2.5 В)'
    );
    expect(evaluateAdcHealth({ adc: { roughRoad: 1.0 } })?.channels.roughRoad.badgeText).toBe(
      'Динамика дороги'
    );
    expect(evaluateAdcHealth({ adc: { roughRoad: 4.9 } })?.channels.roughRoad.badgeText).toBe(
      'Неисправность'
    );

    expect(evaluateAdcHealth({ adc: { valvePurge: 15.0 } })?.channels.valvePurge.badgeText).toBe(
      'Перенапряжение'
    );
    expect(evaluateAdcHealth({ adc: { valvePurge: 0.2 } })?.channels.valvePurge.badgeText).toBe(
      '0 В (выкл / нет)'
    );
    expect(evaluateAdcHealth({ adc: { valvePurge: 12.2 } })?.channels.valvePurge.badgeText).toBe(
      'Цепь исправна'
    );
  });

  test('evaluates frequency MAF period in vaz_can_freq_maf profile without false >4.9V danger', () => {
    const okFreq = evaluateAdcHealth({
      adc: { maf: 450, volt: 14.1 },
      latestData: { rpm: 850 },
      lastFrame2101At: 1000,
      adcProfile: 'vaz_can_freq_maf',
      options: { nowMs: 1200 }
    });
    expect(okFreq?.channels.maf.status).toBe('ok');
    expect(okFreq?.channels.maf.badgeText).toBe('Активен');

    const zeroFreq = evaluateAdcHealth({
      adc: { maf: 0, volt: 14.1 },
      latestData: { rpm: 850 },
      lastFrame2101At: 1000,
      adcProfile: 'vaz_can_freq_maf',
      options: { nowMs: 1200 }
    });
    expect(zeroFreq?.channels.maf.status).toBe('danger');
    expect(zeroFreq?.channels.maf.badgeText).toBe('Нет сигнала');

    const highPeriod = evaluateAdcHealth({
      adc: { maf: 3000, volt: 14.1 },
      latestData: { rpm: 850 },
      lastFrame2101At: 1000,
      adcProfile: 'vaz_can_freq_maf',
      options: { nowMs: 1200 }
    });
    expect(highPeriod?.channels.maf.status).toBe('warn');
  });
});
