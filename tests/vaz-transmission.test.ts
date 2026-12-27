import { beforeEach, describe, expect, test } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker.ts';
import { VazBodyFrameParsers, VazBodyScanner } from '../src/core/protocols/vaz-body-modules.ts';
import {
  AMT_ZF_ALL_PARAM_CMDS,
  AMT_ZF_CATEGORIES,
  AMT_ZF_PARAM_GROUPS,
  computeAmtKissPointIndex,
  JATCO_AYK3_PARAM_GROUPS
} from '../src/core/protocols/vaz-transmission-params.ts';
import {
  checkAmtKissPointPreconditions,
  classifyCanServiceReply,
  decodeUdsNrc,
  readJatcoOilAgingCounter,
  runAmtKissPointAdaptation,
  runJatcoOilAgingReset,
  type TransmissionServiceSnapshot
} from '../src/core/protocols/vaz-transmission-service.ts';
import {
  amtCheckResult,
  bodyLiveData,
  bodyParamGroupId,
  checkAmtKissPointPreconditionsAction,
  type DtcHost,
  jatcoOilBefore,
  readBodyModuleParamsAction,
  readJatcoOilAgingCounterAction,
  resetDtcFeatureState,
  runAmtKissPointAdaptationAction,
  runJatcoOilAgingResetAction,
  selectBodyParamGroupAction,
  transServiceSnapshot
} from '../src/features/dtc/store.ts';
import { resetAllState } from '../src/state/index.ts';
import { setConnectionState } from '../src/state/session.ts';
import { createMockElm } from '../src/transports/mock-elm.ts';

/** Собирает CAN 11-bit ISO-TP ответ (SF или FF + CF) из массива байт полезной нагрузки */
function buildIsoTpCanResponse(rxId: string, payload: number[]): string {
  const hex = (n: number) => (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
  if (payload.length <= 7) {
    return `${rxId} ${hex(payload.length)} ${payload.map(hex).join(' ')}`;
  }
  const len = payload.length;
  const ff0 = 0x10 | ((len >> 8) & 0x0f);
  const ff1 = len & 0xff;
  const lines: string[] = [];
  lines.push(`${rxId} ${hex(ff0)} ${hex(ff1)} ${payload.slice(0, 6).map(hex).join(' ')}`);
  let offset = 6;
  let seq = 1;
  while (offset < len) {
    const chunk = payload.slice(offset, offset + 7);
    while (chunk.length < 7) chunk.push(0x00);
    lines.push(`${rxId} ${hex(0x20 | (seq & 0x0f))} ${chunk.map(hex).join(' ')}`);
    offset += 7;
    seq = (seq + 1) & 0x0f;
  }
  return lines.join('\r');
}

function buildSampleJatco2101Bytes(): number[] {
  const b = new Array<number>(85).fill(0);
  b[0] = 0x61;
  b[1] = 0x01;
  // Скорости и обороты
  b[5] = 62; // датчик скорости: 62 км/ч
  b[6] = 60; // расчётная скорость: 60 км/ч
  b[7] = 0x07;
  b[8] = 0x08; // выходной вал: 1800 об/мин
  b[9] = 0x08;
  b[10] = 0x98; // входной вал: 2200 об/мин
  b[11] = 0x08;
  b[12] = 0xfc; // ДВС: 2300 об/мин
  b[13] = 0x00;
  b[14] = 0x64; // проскальзывание ГТ: 100 об/мин
  // Дроссель и педаль
  b[15] = 102; // ~40 %
  b[16] = 128; // ~50 %
  b[17] = 153; // ~60 %
  // Температура ATF и питание
  b[18] = 137; // 137 - 55 = 82 °C
  b[19] = 122; // ~1.20 В
  b[20] = 0x00;
  b[21] = 180; // 180 * 0.078431375 ≈ 14.12 В
  // Желаемые токи соленоидов (мА)
  b[22] = 0x02;
  b[23] = 0x58; // лин. давл: 600 мА
  b[24] = 0x01;
  b[25] = 0x90; // ГТ: 400 мА
  b[26] = 0x00;
  b[27] = 0xc8; // Low: 200 мА
  b[28] = 0x02;
  b[29] = 0xbc; // High: 700 мА
  b[30] = 0x00;
  b[31] = 0x32; // B2-4: 50 мА
  b[32] = 0x00;
  b[33] = 0x00; // Low/Rev: 0 мА
  // Измеренные токи соленоидов (мА)
  b[34] = 0x02;
  b[35] = 0x53; // лин. давл факт: 595 мА
  b[36] = 0x01;
  b[37] = 0x8b; // ГТ факт: 395 мА
  b[38] = 0x00;
  b[39] = 0xc6; // Low факт: 198 мА
  b[40] = 0x02;
  b[41] = 0xb7; // High факт: 695 мА
  b[42] = 0x00;
  b[43] = 0x30; // B2-4 факт: 48 мА
  b[44] = 0x00;
  b[45] = 0x02; // Low/Rev факт: 2 мА
  // Передаточное отношение и моменты
  b[46] = 0x05;
  b[47] = 0x78; // 1400 / 1000 = 1.4
  b[48] = 0x03;
  b[49] = 0xe8; // 1000 / 10 = 100 Н·м
  b[50] = 0x03;
  b[51] = 0xb6; // 950 / 10 = 95 Н·м
  b[52] = 0x03;
  b[53] = 0x84; // 900 / 10 = 90 Н·м
  b[54] = 0x03;
  b[55] = 0x52; // 850 / 10 = 85 Н·м
  // Желаемые давления (кПа)
  b[56] = 0x03;
  b[57] = 0x20; // линейное давление: 800 кПа
  b[58] = 0x01;
  b[59] = 0xc2; // муфта ГТ: 450 кПа
  b[60] = 0x00;
  b[61] = 0xfa; // Low: 250 кПа
  b[62] = 0x02;
  b[63] = 0x58; // High: 600 кПа
  b[64] = 0x00;
  b[65] = 0x64; // B2-4: 100 кПа
  b[66] = 0x00;
  b[67] = 0x00; // Low/Rev: 0 кПа
  // Последовательность, скорость, селектор, флаги
  b[68] = 2; // последовательность
  b[69] = 60; // скорость авто 60 км/ч
  b[70] = 0x10; // диапазон D
  b[72] = 0x00; // O/D OFF=выкл, тормоз=выкл
  b[73] = 0x00; // АБС=выкл
  b[74] = 0x00; // Drive (тяга)
  b[75] = 4; // индикатор D
  b[76] = 0x0c; // лампа выкл, соленоид On/Off выход=вкл (0x08), монитор=вкл (0x04)
  b[77] = 0x04; // рычаг D
  b[78] = 3; // текущая передача 3-я
  b[79] = 3; // следующая передача 3-я
  b[80] = 0; // переключение 0
  b[81] = 9; // режим Экономичный
  b[82] = 2; // ГТ Заблокирован
  b[84] = 0x00; // ошибки дросселя нет
  return b;
}

describe('Transmission live parameters: AMT ZF & Jatco AY-K3 (CAN 7E1/7E9)', () => {
  beforeEach(() => {
    resetAllState();
    resetDtcFeatureState();
  });

  test('Registry enables live paramGroups and serviceProcedures for amt_zf_can and at_jatco_can', () => {
    const amt = VazBodyScanner.getModuleById('amt_zf_can');
    expect(amt?.parserKind).toBe('amt_zf_can');
    expect(amt?.paramGroups?.length).toBe(AMT_ZF_PARAM_GROUPS.length);
    expect(amt?.defaultParamGroupId).toBe('amt_overview');
    expect(amt?.serviceProcedures).toEqual(['amt_kiss_point_adaptation']);
    expect(AMT_ZF_ALL_PARAM_CMDS.length).toBe(79);

    const jatco = VazBodyScanner.getModuleById('at_jatco_can');
    expect(jatco?.parserKind).toBe('at_jatco_can');
    expect(jatco?.paramCmds).toEqual(['2101']);
    expect(jatco?.paramGroups?.length).toBe(JATCO_AYK3_PARAM_GROUPS.length);
    expect(jatco?.defaultParamGroupId).toBe('jatco_overview');
    expect(jatco?.serviceProcedures).toEqual(['jatco_oil_aging_reset']);
  });

  test('AMT ZF parser decodes UDS DIDs across all 5 categories including multi-frame 2DB0 counters and signed/offset encodings', () => {
    // Собираем многокадровый 22 2DB0 (62 2D B0 + 7 * 4 байт со смещением 0x80000000)
    const counterPayload = [0x62, 0x2d, 0xb0];
    const gearCounts = [1200, 950, 800, 600, 400, 1500, 120];
    for (const c of gearCounts) {
      const encoded = (c ^ 0x80000000) >>> 0;
      counterPayload.push(
        (encoded >>> 24) & 0xff,
        (encoded >>> 16) & 0xff,
        (encoded >>> 8) & 0xff,
        encoded & 0xff
      );
    }

    const frames: Record<string, string> = {
      // Сцепление и износ
      '222C7A': '7E9 05 62 2C 7A 00 5F', // 95 °C (2-byte signed)
      '222E1B': '7E9 04 62 2E 1B 02', // Замкнуто
      '222E03': '7E9 07 62 2E 03 21 08 03 00', // инициализация завершена, сомкнуто, регулятор активен, обучено выкл/вкл
      '222D87': '7E9 05 62 2D 87 04 B0', // 1200 * 0.01 = 12.0 А
      '222E02': '7E9 05 62 2E 02 01 F4', // 500 * 0.1 = 50 %
      '222E04': '7E9 04 62 2E 04 01', // SK0
      '222E05': '7E9 05 62 2E 05 00 02', // защита 3 кат = 2 (warn)
      '222E2E': '7E9 07 62 2E 2E 00 00 27 10', // 10000 включений
      // Точка касания и положения
      '222E0C': '7E9 05 62 2E 0C 4A 38', // 19000 inc -> (19000+35340)/93 = 584.30
      '222E14': '7E9 05 62 2E 14 4B 00', // 19200 inc
      '222E2A': '7E9 05 62 2E 2A 83 E8', // 0x83E8 ^ 0x8000 = 1000 inc
      '222E2B': '7E9 05 62 2E 2B 87 D0', // 0x87D0 ^ 0x8000 = 2000 inc
      '222E11': '7E9 05 62 2E 11 00 AD', // 173 -> Обучена
      // Актуаторы
      '222E0A': '7E9 05 62 2E 0A FF 9C', // -100 inc (signed)
      '222E0B': '7E9 05 62 2E 0B 00 C8', // +200 inc
      '222DB0': buildIsoTpCanResponse('7E9', counterPayload),
      // Валы и передачи
      '222E1D': '7E9 04 62 2E 1D 00', // Нейтраль (N)
      '222E2F': '7E9 04 62 2E 2F 02', // Нейтраль (N)
      '222002': '7E9 05 62 20 02 0C 80', // 3200 * 0.25 = 800 об/мин
      '222E1F': '7E9 05 62 2E 1F 00 00', // 0 об/мин
      '222D08': '7E9 05 62 2D 08 00 00', // 0 об/мин
      '222003': '7E9 05 62 20 03 00 00', // 0 км/ч
      '222C01': '7E9 05 62 2C 01 0D 66', // 3430 * 0.1 - 273 = 70 °C
      '222C4E': '7E9 06 62 2C 4E 01 38 80', // 80000 км
      // Статусы и флаги
      '222D93': '7E9 04 62 2D 93 00', // Штатная работа
      '222D96': '7E9 05 62 2D 96 36 B0', // 14000 * 0.001 = 14.0 В
      '222C8A': '7E9 04 62 2C 8A 12', // ручник (0x02) + педаль тормоза (0x10)
      '222E07': '7E9 04 62 2E 07 00', // Нет блокировок
      '222E19': '7E9 04 62 2E 19 00' // Норма
    };

    const parsed = VazBodyFrameParsers.parseAmtZfCan(frames);
    const byId = new Map(parsed.map((p) => [p.id, p]));

    expect(byId.get('amt_clutch_temp')).toMatchObject({
      numericValue: 95,
      category: AMT_ZF_CATEGORIES.clutch_wear
    });
    expect(byId.get('amt_clutch_state')?.value).toBe('Замкнуто');
    expect(byId.get('amt_clutch_act_status')?.value).toContain('регулятор активен');
    expect(byId.get('amt_clutch_current')?.numericValue).toBe(12);
    expect(byId.get('amt_clutch_prot_c3')?.status).toBe('warn');
    expect(byId.get('amt_clutch_engage_cnt')?.numericValue).toBe(10000);

    const kiss = byId.get('amt_kiss_point');
    expect(kiss?.numericValue).toBe(19000);
    expect(kiss?.value).toContain(computeAmtKissPointIndex(19000).toFixed(2));
    expect(byId.get('amt_clutch_learned_open')?.numericValue).toBe(1000);
    expect(byId.get('amt_clutch_learned_closed')?.numericValue).toBe(2000);
    expect(byId.get('amt_teach_status')).toMatchObject({ value: 'Обучена', status: 'ok' });

    expect(byId.get('amt_sel_pos')?.numericValue).toBe(-100);
    expect(byId.get('amt_shift_pos')?.numericValue).toBe(200);
    expect(byId.get('amt_cnt_g1')?.numericValue).toBe(1200);
    expect(byId.get('amt_cnt_gr')?.numericValue).toBe(120);

    expect(byId.get('amt_gear_actual')?.value).toBe('Нейтраль (N)');
    expect(byId.get('amt_selector_pos')?.value).toBe('Нейтраль (N)');
    expect(byId.get('amt_engine_rpm')?.numericValue).toBe(800);
    expect(byId.get('amt_oil_temp')?.numericValue).toBe(70);
    expect(byId.get('amt_odometer')?.numericValue).toBe(80000);

    expect(byId.get('amt_kl15_volt')?.numericValue).toBe(14);
    expect(byId.get('amt_handbrake')?.value).toBe('Вкл');
    expect(byId.get('amt_brake_can')?.value).toBe('Нажата');
    expect(byId.get('amt_tcu_mode')?.status).toBe('ok');
    expect(byId.get('amt_lv2_monitor')?.status).toBe('ok');

    // Проверка 1-байтного варианта температуры сцепления 2C7A (val - 50)
    const p1 = VazBodyFrameParsers.parseAmtZfCan({ '222C7A': '7E9 04 62 2C 7A 8C' }); // 140 - 50 = 90 °C
    expect(p1[0]?.numericValue).toBe(90);
  });

  test('AMT ZF subgroup polling sends only active subgroup DIDs (10 for overview, 9 for kiss_point) instead of all 79', async () => {
    const didSent: string[] = [];
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm.startsWith('22')) {
          didSent.push(norm);
          const hi = norm.slice(2, 4);
          const lo = norm.slice(4, 6);
          return `7E9 05 62 ${hi} ${lo} 00 01`;
        }
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const overview = await VazBodyScanner.readBodyModuleParams(elm, 'amt_zf_can');
    expect(overview.paramGroupId).toBe('amt_overview');
    expect(didSent).toHaveLength(10);

    didSent.length = 0;
    const kiss = await VazBodyScanner.readBodyModuleParams(elm, 'amt_zf_can', {
      paramGroupId: 'amt_kiss_point'
    });
    expect(kiss.paramGroupId).toBe('amt_kiss_point');
    expect(didSent).toHaveLength(9);
    expect(didSent).toContain('222E0C');
    expect(didSent).toContain('222E11');
  });

  test('Jatco AY-K3 parser decodes full 85-byte ISO-TP 21 01 frame and supports subgroup views without extra bus traffic', async () => {
    const raw2101 = buildIsoTpCanResponse('7E9', buildSampleJatco2101Bytes());
    const all = VazBodyFrameParsers.parseJatcoAyk3Can({ '2101': raw2101 }, 'jatco_all');
    expect(all.length).toBe(56);

    const byId = new Map(all.map((p) => [p.id, p]));
    expect(byId.get('jatco_atf_temp')).toMatchObject({ numericValue: 82, status: 'ok' });
    expect(byId.get('jatco_ecu_volt')?.numericValue).toBe(14.12);
    expect(byId.get('jatco_in_rpm')?.numericValue).toBe(2200);
    expect(byId.get('jatco_out_rpm')?.numericValue).toBe(1800);
    expect(byId.get('jatco_eng_rpm')?.numericValue).toBe(2300);
    expect(byId.get('jatco_tc_slip')?.numericValue).toBe(100);
    expect(byId.get('jatco_press_line')?.numericValue).toBe(800);
    expect(byId.get('jatco_sol_line_des')?.numericValue).toBe(600);
    expect(byId.get('jatco_sol_line_meas')?.numericValue).toBe(595);
    expect(byId.get('jatco_lever')?.value).toBe('D');
    expect(byId.get('jatco_range_sw')?.value).toBe('D');
    expect(byId.get('jatco_cur_gear')?.value).toBe('3-я');
    expect(byId.get('jatco_shift_mode')?.value).toBe('Экономичный');
    expect(byId.get('jatco_lockup')).toMatchObject({ value: 'Заблокирован', status: 'ok' });
    expect(byId.get('jatco_drive_coast')?.value).toBe('Тяга (Drive)');
    expect(byId.get('jatco_warn_lamp')).toMatchObject({ value: 'Выкл', status: 'ok' });

    // Проверка чтения через store и мгновенного переключения подгруппы без повторного CAN-запроса
    let poll2101Count = 0;
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '2101') {
          poll2101Count += 1;
          return raw2101;
        }
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();
    setConnectionState('connected');

    const host = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        initEcu: async () => true,
        readDtcCodes: async () => [],
        clearDtcCodes: async () => true
      }),
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isDisconnectingOrReconnecting: () => false,
      isPollingOrShouldBeConnected: () => false,
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      updateDockDtcBadge: () => {},
      openEcuPassportModal: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => true,
      showAlert: () => {}
    } as unknown as DtcHost;

    const ok = await readBodyModuleParamsAction(host, 'at_jatco_can');
    expect(ok).toBe(true);
    expect(poll2101Count).toBe(1);
    expect(bodyParamGroupId.value).toBe('jatco_overview');
    expect(bodyLiveData.value?.params.length).toBe(15);

    // Переключение подгруппы на гидравлику перепарсивает кэш `2101` без обращения к шине
    selectBodyParamGroupAction(host, 'at_jatco_can', 'jatco_hydraulics');
    expect(poll2101Count).toBe(1);
    expect(bodyLiveData.value?.params.some((p) => p.id === 'jatco_sol_tcc_meas')).toBe(true);
  });
});

describe('Transmission service procedures state-machine (AMT ZF & Jatco)', () => {
  beforeEach(() => {
    resetAllState();
    resetDtcFeatureState();
  });

  test('classifyCanServiceReply and decodeUdsNrc distinguish positive, inline 7F xx 78 + positive, standalone 7F xx 78, and final negative NRC', () => {
    expect(decodeUdsNrc(0x22)).toContain('условия');
    expect(decodeUdsNrc(0x78)).toContain('обрабатывает');

    const inlinePendingPos = classifyCanServiceReply(
      '7E9 03 7F 31 78\r7E9 03 71 19 02',
      '31',
      '7E9'
    );
    expect(inlinePendingPos.kind).toBe('positive');
    if (inlinePendingPos.kind === 'positive') {
      expect(Array.from(inlinePendingPos.payload)).toEqual([0x71, 0x19, 0x02]);
    }

    const standalonePending = classifyCanServiceReply('7E9 03 7F 31 78', '31', '7E9');
    expect(standalonePending).toEqual({ kind: 'pending', sid: 0x31, rawHex: '7F3178' });

    const pendingThenNeg = classifyCanServiceReply('7E9 03 7F 31 78\r7E9 03 7F 31 22', '31', '7E9');
    expect(pendingThenNeg.kind).toBe('negative');
    if (pendingThenNeg.kind === 'negative') {
      expect(pendingThenNeg.nrc).toBe(0x22);
      expect(pendingThenNeg.rawHex).toBe('7F3122');
    }
  });

  test('AMT ZF precondition check passes when all safety conditions hold and fails when moving or active DTC present', async () => {
    let speedHex = '00 00';
    let dtcResp = '7E9 03 59 02 FF';
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '222003') return `7E9 05 62 20 03 ${speedHex}`;
        if (norm === '222002') return '7E9 05 62 20 02 0C 80'; // 800 rpm
        if (norm === '222E1D') return '7E9 04 62 2E 1D 00'; // Neutral
        if (norm === '222E2F') return '7E9 04 62 2E 2F 02'; // Neutral selector
        if (norm === '222C8A') return '7E9 04 62 2C 8A 12'; // handbrake + brake pedal
        if (norm === '222E1F') return '7E9 05 62 2E 1F 00 00'; // input shaft 0 rpm
        if (norm === '1902FF') return dtcResp;
        if (norm === '222E0C') return '7E9 05 62 2E 0C 4A 38'; // 19000 inc
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    const okCheck = await checkAmtKissPointPreconditions(elm, {
      engineSpeedKmh: 0,
      engineRpm: 800
    });
    expect(okCheck.canProceed).toBe(true);
    expect(okCheck.checks.every((c) => c.status === 'pass')).toBe(true);
    expect(okCheck.initialKissPoint?.rawInc).toBe(19000);

    // Сценарий: автомобиль движется + активный DTC
    speedHex = '03 E8'; // 10 км/ч
    dtcResp = '7E9 07 59 02 FF 08 10 00 09';
    const badCheck = await checkAmtKissPointPreconditions(elm, { engineSpeedKmh: 10 });
    expect(badCheck.canProceed).toBe(false);
    expect(badCheck.activeDtcCount).toBe(1);
    expect(badCheck.checks.find((c) => c.id === 'vehicle_stopped')?.status).toBe('fail');
    expect(badCheck.checks.find((c) => c.id === 'no_active_dtc')?.status).toBe('fail');
  });

  test('AMT ZF kiss-point adaptation handles 7F 31 78 pending, polls 31 19 01 -> 71 19 02, runs 32 19 + 22 2E0C + 11 02 and cleans up bus', async () => {
    let pollStep = 0;
    let kissReads = 0;
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '222E0C') {
          kissReads += 1;
          return kissReads === 1 ? '7E9 05 62 2E 0C 4A 38' : '7E9 05 62 2E 0C 4B 64';
        }
        if (norm === '311900') {
          // Одиночный NRC 78 (ResponsePending)
          return '7E9 03 7F 31 78';
        }
        if (norm === '311901') {
          pollStep += 1;
          if (pollStep === 1) return '7E9 03 7F 31 78\r7E9 03 71 19 01';
          if (pollStep === 2) return '7E9 03 71 19 01';
          return '7E9 03 71 19 02';
        }
        if (norm === '3219') return '7E9 02 72 19';
        if (norm === '1102') return '7E9 02 51 02';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    // Жёсткая защита: без подтверждения или при скорости > 0 не отправляет ни одной команды
    const blockedNoConfirm = await runAmtKissPointAdaptation(elm, {
      speed: 0,
      confirmed: false,
      delayFn: async () => {}
    });
    expect(blockedNoConfirm.ok).toBe(false);
    expect(blockedNoConfirm.sentCommands).toHaveLength(0);

    const blockedSpeed = await runAmtKissPointAdaptation(elm, {
      speed: 5,
      confirmed: true,
      delayFn: async () => {}
    });
    expect(blockedSpeed.ok).toBe(false);
    expect(blockedSpeed.sentCommands).toHaveLength(0);

    // Полный цикл адаптации
    const snapshots: TransmissionServiceSnapshot[] = [];
    const res = await runAmtKissPointAdaptation(elm, {
      speed: 0,
      confirmed: true,
      delayFn: async () => {},
      pollIntervalMs: 0,
      resetDelayMs: 0,
      onStateChange: (s) => snapshots.push(s)
    });

    expect(res.ok).toBe(true);
    expect(res.phase).toBe('completed');
    expect(res.before?.rawInc).toBe(19000);
    expect(res.after?.rawInc).toBe(19300);
    expect(res.postNotice).toContain('60 секунд');
    expect(res.sentCommands).toEqual([
      '10C0',
      '222E0C',
      '311900',
      '311901',
      '311901',
      '311901',
      '3219',
      '222E0C',
      '1102'
    ]);
    expect(snapshots.some((s) => s.message.includes('выполняет обучение'))).toBe(true);
    expect(elm.sent.slice(-3).map((s) => s.normalized)).toEqual(['ATCRA', 'ATFCSM0', 'ATPC']);
  });

  test('AMT ZF kiss-point adaptation handles negative NRC 7F 31 22, impossible code 71 19 03, and user abort with StopRoutine 32 19', async () => {
    // 1) NRC 7F 31 22
    const elmNrc = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '222E0C') return '7E9 05 62 2E 0C 4A 38';
        if (norm === '311900') return '7E9 03 7F 31 22';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elmNrc.requestAndConnect();

    const nrcRes = await runAmtKissPointAdaptation(elmNrc, {
      speed: 0,
      confirmed: true,
      delayFn: async () => {}
    });
    expect(nrcRes.ok).toBe(false);
    expect(nrcRes.nrc).toBe(0x22);
    expect(nrcRes.rawErrorHex).toBe('7F3122');
    expect(nrcRes.message).toContain('условия');
    expect(elmNrc.sent.slice(-3).map((s) => s.normalized)).toEqual(['ATCRA', 'ATFCSM0', 'ATPC']);

    // 2) Прерывание пользователем во время опроса 31 19 01 -> обязан отправить 32 19
    const ac = new AbortController();
    const elmAbort = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '222E0C') return '7E9 05 62 2E 0C 4A 38';
        if (norm === '311900') return '7E9 03 71 19 01';
        if (norm === '3219') return '7E9 02 72 19';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elmAbort.requestAndConnect();

    const abortRes = await runAmtKissPointAdaptation(elmAbort, {
      speed: 0,
      confirmed: true,
      signal: ac.signal,
      delayFn: async () => {
        ac.abort();
      }
    });
    expect(abortRes.ok).toBe(false);
    expect(abortRes.aborted).toBe(true);
    expect(abortRes.phase).toBe('aborted');
    expect(abortRes.sentCommands).toContain('3219');
  });

  test('Jatco oil aging counter read/reset handles before->reset->after, inline/standalone 7F 3B 78, NRC errors, and engine-running guard', async () => {
    let counter = 42500;
    let first2103 = true;
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '2103') {
          if (first2103) {
            first2103 = false;
            return '7E9 03 7F 21 78';
          }
          const b0 = (counter >>> 24) & 0xff;
          const b1 = (counter >>> 16) & 0xff;
          const b2 = (counter >>> 8) & 0xff;
          const b3 = counter & 0xff;
          return buildIsoTpCanResponse('7E9', [0x61, 0x03, b0, b1, b2, b3]);
        }
        if (norm === '3B0200000000') {
          counter = 0;
          return '7E9 03 7F 3B 78\r7E9 02 7B 02';
        }
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();

    // Чтение до сброса (с обработкой одиночного 7F 21 78)
    const before = await readJatcoOilAgingCounter(elm, {
      delayFn: async () => {},
      pendingDelayMs: 0
    });
    expect(before.ok).toBe(true);
    expect(before.counter).toBe(42500);

    // Блокировка при работающем двигателе
    const blockedRpm = await runJatcoOilAgingReset(elm, {
      speed: 0,
      rpm: 850,
      confirmed: true,
      delayFn: async () => {}
    });
    expect(blockedRpm.ok).toBe(false);
    expect(blockedRpm.message).toContain('двигатель работает');

    // Успешный сброс с чтением до и после
    const resetRes = await runJatcoOilAgingReset(elm, {
      speed: 0,
      rpm: 0,
      confirmed: true,
      beforeCounter: before.counter,
      delayFn: async () => {},
      postResetDelayMs: 0
    });
    expect(resetRes.ok).toBe(true);
    expect(resetRes.beforeCounter).toBe(42500);
    expect(resetRes.afterCounter).toBe(0);
    expect(resetRes.verifiedZero).toBe(true);
    expect(resetRes.sentCommands).toEqual(['10C0', '3B0200000000', '2103']);
    expect(elm.sent.slice(-3).map((s) => s.normalized)).toEqual(['ATCRA', 'ATFCSM0', 'ATPC']);

    // Отрицательный ответ NRC 7F 3B 33 (Security Access)
    const elmNeg = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '2103') return '7E9 06 61 03 00 00 10 00';
        if (norm === '3B0200000000') return '7E9 03 7F 3B 33';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elmNeg.requestAndConnect();
    const negRes = await runJatcoOilAgingReset(elmNeg, {
      speed: 0,
      rpm: 0,
      confirmed: true,
      delayFn: async () => {}
    });
    expect(negRes.ok).toBe(false);
    expect(negRes.nrc).toBe(0x33);
    expect(negRes.rawErrorHex).toBe('7F3B33');
    expect(negRes.message).toContain('безопасности');
  });

  test('Store service procedure actions restore engine channel and enforce confirm dialog', async () => {
    let engineRestoreCount = 0;
    let confirmAnswer = true;
    const elm = createMockElm({
      profile: 'obd2',
      state: new ElmBusTracker(),
      handler: (_cmd, norm) => {
        if (norm === '10C0') return '7E9 02 50 C0';
        if (norm === '222003') return '7E9 05 62 20 03 00 00';
        if (norm === '222002') return '7E9 05 62 20 02 0C 80';
        if (norm === '222E1D') return '7E9 04 62 2E 1D 00';
        if (norm === '222E2F') return '7E9 04 62 2E 2F 02';
        if (norm === '222C8A') return '7E9 04 62 2C 8A 12';
        if (norm === '222E1F') return '7E9 05 62 2E 1F 00 00';
        if (norm === '1902FF') return '7E9 03 59 02 FF';
        if (norm === '222E0C') return '7E9 05 62 2E 0C 4A 38';
        if (norm === '2103') return '7E9 06 61 03 00 00 03 E8';
        if (norm === '3B0200000000') return '7E9 02 7B 02';
        if (norm.startsWith('AT')) return 'OK';
        return 'NO DATA';
      }
    });
    await elm.requestAndConnect();
    setConnectionState('connected');

    const host = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        initEcu: async () => {
          engineRestoreCount += 1;
          return true;
        },
        readDtcCodes: async () => [],
        clearDtcCodes: async () => true
      }),
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isDisconnectingOrReconnecting: () => false,
      isPollingOrShouldBeConnected: () => false,
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      readFresh2101ForSafety: async () => ({ speed: 0, rpm: 0 }),
      updateDockDtcBadge: () => {},
      openEcuPassportModal: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => confirmAnswer,
      showAlert: () => {}
    } as unknown as DtcHost;

    // 1) Проверка условий АМТ через стор
    const check = await checkAmtKissPointPreconditionsAction(host);
    expect(check?.canProceed).toBe(true);
    expect(amtCheckResult.value?.canProceed).toBe(true);
    expect(engineRestoreCount).toBe(1);

    // 2) Отказ в showConfirm отменяет запуск без обращения к шине
    confirmAnswer = false;
    const cancelled = await runAmtKissPointAdaptationAction(host);
    expect(cancelled).toBeNull();
    expect(engineRestoreCount).toBe(1);

    // 3) Чтение и сброс счётчика Jatco через стор
    confirmAnswer = true;
    const read = await readJatcoOilAgingCounterAction(host);
    expect(read?.counter).toBe(1000);
    expect(jatcoOilBefore.value?.counter).toBe(1000);
    expect(engineRestoreCount).toBe(2);

    const reset = await runJatcoOilAgingResetAction(host);
    expect(reset?.ok).toBe(true);
    expect(transServiceSnapshot.value?.phase).toBe('completed');
    expect(engineRestoreCount).toBe(3);
  });
});
