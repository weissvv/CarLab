import { beforeEach, describe, expect, test } from 'vitest';
import {
  type ActuatorsHost,
  ALL_ACTUATOR_TEST_IDS,
  ALLOWED_ON_RUNNING_ENGINE,
  adjustRegulatorAction,
  applyRegulatorAction,
  CYLINDER_BALANCE_HOLD_MS,
  clearCylinderBalanceResultsAction,
  cylinderBalanceMode,
  cylinderBalanceResults,
  evaluateCylinderBalanceLiveAbort,
  evaluateCylinderBalanceSafety,
  formatDeltaRpm,
  isVibroTapValid,
  REGULATOR_DEF_MAP,
  regulatorValues,
  resetActuatorsFeatureState,
  resetWithInitAction,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  testActuatorAction,
  toggleCylinderBalanceModeAction
} from '../src/features/actuators/index.ts';
import {
  ADC_CHANNELS,
  closeAdcReferenceModal,
  evaluateAndStoreAdcHealth,
  formatAdcChannelValue,
  isAdcReferenceModalOpen,
  openAdcReferenceModal,
  resetAdcFeatureState,
  supportsAdc
} from '../src/features/adc/index.ts';
import {
  applyProfileContext,
  buildAllSensorsRows,
  FLAGS_CATALOG,
  flagsLayout,
  getSupportedFlagsCatalog,
  isWidgetSupported,
  moveFlag,
  resetDashboardFeatureState,
  resetFlagsLayout,
  setFlagEnabled
} from '../src/features/dashboard/index.ts';
import {
  bodyScanResults,
  clearDtcAction,
  connectSingleBodyModuleAction,
  type DtcHost,
  dtcCleanSubtitle,
  dtcCleanTitle,
  dtcClearMuted,
  dtcCodes,
  dtcIdleMessage,
  dtcPanelSubtitle,
  dtcViewMode,
  readDtcAction,
  resetDtcFeatureState,
  runBodyModuleActuatorAction
} from '../src/features/dtc/index.ts';
import { buildEcuInfoSections } from '../src/features/passport/sections.ts';
import {
  appendTerminalEntry,
  classifyManualCommand,
  closeRawLogHistoryModal,
  formatRawLogMetaLine,
  formatRawLogReason,
  isRawLogModalOpen,
  openRawLogHistoryModal,
  resetTerminalFeatureState,
  syncTerminalFromLogger,
  TERMINAL_VIEW_LIMIT,
  terminalEntries,
  terminalStatsText
} from '../src/features/terminal/index.ts';
import { resetAllState } from '../src/state/index.ts';
import {
  setActiveProfile,
  setActiveTab,
  setCapabilities,
  setConnectionState
} from '../src/state/session.ts';
import { adcHealth } from '../src/state/telemetry.ts';
import { RawCommandLogger } from '../src/storage/raw-logger.ts';

describe('src/features/terminal', () => {
  beforeEach(() => {
    resetAllState();
    resetTerminalFeatureState();
  });

  test('classifies KWP2000 safety rules, idle-allowed 30 commands, and AT reset flags', () => {
    const resetCmd = classifyManualCommand('11 01');
    expect(resetCmd.isDangerousKwp).toBe(true);
    expect(resetCmd.requiresEngineOff).toBe(true);
    expect(resetCmd.needsReinitAfter).toBe(true);

    const fanCmd = classifyManualCommand('30 0A 06 FF');
    expect(fanCmd.isDangerousKwp).toBe(true);
    expect(fanCmd.isIdleAllowed30).toBe(true);
    expect(fanCmd.requiresEngineOff).toBe(false);

    const starterCmd = classifyManualCommand('30 0E 06 FF');
    expect(starterCmd.isDangerousKwp).toBe(true);
    expect(starterCmd.requiresEngineOff).toBe(true);

    const atz = classifyManualCommand('AT Z');
    expect(atz.isDangerousKwp).toBe(false);
    expect(atz.isSlowAtReset).toBe(true);
    expect(atz.needsReinitAfter).toBe(true);

    const atsh = classifyManualCommand('AT SH 84 10 F1');
    expect(atsh.isSetHeaderCmd).toBe(true);
    expect(atsh.needsReinitAfter).toBe(false);
  });

  test('records O(1) without touching UI signals off-tab and syncs tail up to limit on terminal tab', () => {
    const logger = new RawCommandLogger(500);
    setActiveTab('tab-dashboard');
    appendTerminalEntry(logger, 'tx', '2101', 'tab-dashboard');
    expect(terminalEntries.value.length).toBe(0);

    setActiveTab('tab-terminal');
    syncTerminalFromLogger(logger);
    expect(terminalEntries.value.length).toBe(1);
    expect(terminalStatsText.value).toContain('Отпр.: 1');

    for (let i = 0; i < TERMINAL_VIEW_LIMIT + 20; i++) {
      appendTerminalEntry(logger, 'rx', `6101_${i}`, 'tab-terminal');
    }
    expect(terminalEntries.value.length).toBe(TERMINAL_VIEW_LIMIT);
  });

  test('opens/closes raw log archive modal via modals store and formats archive metadata', async () => {
    const fakeHost = {
      getRawLogger: () => ({
        storage: {
          getAllMeta: async () => []
        }
      })
    };
    await openRawLogHistoryModal(fakeHost as never);
    expect(isRawLogModalOpen.value).toBe(true);
    closeRawLogHistoryModal();
    expect(isRawLogModalOpen.value).toBe(false);

    expect(formatRawLogReason('connection_lost')).toBe('Обрыв связи');
    expect(
      formatRawLogMetaLine({
        id: 1,
        dateStr: '20.12.2026 12:00',
        fileName: 'log.txt',
        appVersion: 'v60.2',
        deviceName: 'vLinker',
        entryCount: 42,
        droppedCount: 0,
        errorCount: 2,
        timeoutCount: 1,
        nak7fCount: 0,
        reason: 'disconnect',
        updatedAt: 1
      })
    ).toBe('42 зап. • ошибок: 2 • нет ответа: 1 • vLinker');
  });
});

describe('src/features/dtc', () => {
  beforeEach(() => {
    resetAllState();
    resetDtcFeatureState();
  });

  test('reacts to capabilities and connection state without isObd2Mode()', () => {
    setCapabilities({ obd2: false, recorder2105: true });
    expect(dtcPanelSubtitle.value).toBe('Ошибки двигателя (ВАЗ / LADA М73)');
    expect(dtcIdleMessage.value).toContain('Подключитесь');
    expect(dtcClearMuted.value).toBe(true);

    setConnectionState('connected');
    expect(dtcIdleMessage.value).toContain('Считать');

    setActiveProfile(
      { id: 'obd2_auto', name: 'OBD-II Auto', shortBadge: 'OBD-II', protocolType: 'obd2' },
      { obd2: true }
    );
    expect(dtcPanelSubtitle.value).toBe('Ошибки двигателя и блоков — OBD-II Auto');
  });

  test('reads and clears DTC codes cleanly through protocol interface', async () => {
    let storedCodes = [
      {
        code: 'P0301',
        desc: 'Пропуски в 1 цилиндре',
        statusByte: 0xe0,
        isActive: true,
        statusText: 'Текущая'
      }
    ];
    let badgeCount = -1;
    const logs: string[] = [];

    setConnectionState('connected');
    setCapabilities({ obd2: false, recorder2105: true });

    const host: DtcHost = {
      getElm: () => ({
        isConnected: true,
        log: (_t, msg) => logs.push(msg),
        send: async () => 'OK'
      }),
      getActiveProtocol: () => ({
        capabilities: { obd2: false, recorder2105: true },
        latestData: { timeSinceResetHours: 12.5 },
        readDtcCodes: async () => storedCodes,
        clearDtcCodes: async () => {
          storedCodes = [];
          return true;
        }
      }),
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isPollingOrShouldBeConnected: () => true,
      beginBusyOperation: () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      updateDockDtcBadge: (count) => {
        badgeCount = count;
      },
      openEcuPassportModal: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async () => true,
      showAlert: () => {}
    };

    await readDtcAction(host);
    expect(dtcViewMode.value).toBe('list');
    expect(dtcCodes.value).toHaveLength(1);
    expect(dtcClearMuted.value).toBe(false);
    expect(badgeCount).toBe(1);

    await clearDtcAction(host);
    expect(dtcViewMode.value).toBe('clean');
    expect(dtcCleanTitle.value).toBe('Ошибки успешно сброшены');
    expect(dtcCleanSubtitle.value).toContain('12.5 ч');
    expect(dtcClearMuted.value).toBe(true);
    expect(badgeCount).toBe(0);
    expect(logs).toContain('Ошибки успешно сброшены');
  });
});

describe('src/features/adc', () => {
  beforeEach(() => {
    resetAllState();
    resetAdcFeatureState();
  });

  test('gates ADC tab by protocol.capabilities.adc and evaluates 11 channels with modal', () => {
    expect(ADC_CHANNELS).toHaveLength(11);

    setCapabilities({ adc: false, obd2: true });
    expect(supportsAdc.value).toBe(false);

    setCapabilities({ adc: true, obd2: false });
    expect(supportsAdc.value).toBe(true);

    const res = evaluateAndStoreAdcHealth({
      adc: {
        maf: 1.01,
        tps: 0.5,
        volt: 12.6,
        temp: 2.1,
        airTemp: 2.4,
        o2: 0.45,
        o2_2: 0.65,
        roughRoad: 2.5,
        o2Resist1: 12,
        o2Resist2: 14,
        valvePurge: 12.0
      }
    });
    expect(res).not.toBeNull();
    expect(adcHealth.value?.channels.maf.badgeText).toBe('Идеал');
    expect(formatAdcChannelValue(ADC_CHANNELS[2], 12.6)).toBe('12.60 В');
    expect(formatAdcChannelValue(ADC_CHANNELS[8], 12)).toBe('12 Ом');
    expect(formatAdcChannelValue(ADC_CHANNELS[0], null)).toBe('—');

    openAdcReferenceModal();
    expect(isAdcReferenceModalOpen.value).toBe(true);
    closeAdcReferenceModal();
    expect(isAdcReferenceModalOpen.value).toBe(false);
  });
});

describe('src/features/actuators', () => {
  beforeEach(() => {
    resetAllState();
    resetActuatorsFeatureState();
  });

  test('exposes 21 actuator tests (14 base + M74.8/9 + EMS31xx), capability-based gating, and vibro-tap geometry rules', async () => {
    expect(ALL_ACTUATOR_TEST_IDS).toHaveLength(21);
    expect(ALLOWED_ON_RUNNING_ENGINE.has('fan1_on')).toBe(true);
    expect(ALLOWED_ON_RUNNING_ENGINE.has('fan2_on')).toBe(true);
    expect(ALLOWED_ON_RUNNING_ENGINE.has('mil_test')).toBe(true);
    expect(ALLOWED_ON_RUNNING_ENGINE.has('inj1_test')).toBe(false);

    expect(isVibroTapValid({ distPx: 14, scrollDeltaPx: 4, elapsedMs: 120 })).toBe(true);
    expect(isVibroTapValid({ distPx: 20, scrollDeltaPx: 0, elapsedMs: 120 })).toBe(false);
    expect(isVibroTapValid({ distPx: 5, scrollDeltaPx: 12, elapsedMs: 120 })).toBe(false);

    setCapabilities({ regulators: false, actuators: false, resetWithInit: false, obd2: true });
    expect(supportsRegulators.value).toBe(false);
    expect(supportsActuators.value).toBe(false);
    expect(supportsResetWithInit.value).toBe(false);
    expect(supportsAnyActuatorFeature.value).toBe(false);

    const toasts: string[] = [];
    const stubHost = {
      getActiveProtocol: () => ({
        capabilities: { regulators: false, actuators: false, resetWithInit: false }
      }),
      getActiveRegulator: () => null,
      setForceRegulatorSend: () => {},
      showToast: (msg: string) => toasts.push(msg)
    } as unknown as ActuatorsHost;

    await applyRegulatorAction(stubHost, 'idleRpm');
    await testActuatorAction(stubHost, 'fan1_on');
    await resetWithInitAction(stubHost);
    expect(toasts).toHaveLength(3);

    setCapabilities({ regulators: true, actuators: true, resetWithInit: true, obd2: false });
    expect(supportsAnyActuatorFeature.value).toBe(true);

    adjustRegulatorAction(stubHost, 'idleRpm', 40);
    expect(regulatorValues.value.idleRpm).toBe(920);
    expect(REGULATOR_DEF_MAP.idleRpm.toRaw(920)).toBe(92);
  });

  test('enforces cylinder balance safety guards, computes delta RPM, and aborts immediately on throttle or movement', async () => {
    // 1) Pure safety guards
    expect(
      evaluateCylinderBalanceSafety({ speed: 0, rpm: 850, throttle: 0, flags: { idle: true } })
        .allowed
    ).toBe(true);
    expect(
      evaluateCylinderBalanceSafety({ speed: 5, rpm: 850, throttle: 0, flags: { idle: true } })
        .allowed
    ).toBe(false);
    expect(
      evaluateCylinderBalanceSafety({ speed: 0, rpm: 850, throttle: 0, flags: { idle: false } })
        .allowed
    ).toBe(false);
    expect(
      evaluateCylinderBalanceSafety({ speed: 0, rpm: 850, throttle: 8, flags: { idle: true } })
        .allowed
    ).toBe(false);
    expect(
      evaluateCylinderBalanceSafety({ speed: 0, rpm: 420, throttle: 0, flags: { idle: true } })
        .allowed
    ).toBe(false);
    expect(
      evaluateCylinderBalanceSafety({ speed: 0, rpm: 1600, throttle: 0, flags: { idle: true } })
        .allowed
    ).toBe(false);

    expect(
      evaluateCylinderBalanceLiveAbort({ speed: 0, rpm: 680, throttle: 0, flags: { idle: true } })
    ).toBeNull();
    expect(
      evaluateCylinderBalanceLiveAbort({ speed: 4, rpm: 680, throttle: 0, flags: { idle: true } })
    ).toMatch(/движение/i);
    expect(
      evaluateCylinderBalanceLiveAbort({ speed: 0, rpm: 920, throttle: 0, flags: { idle: false } })
    ).toMatch(/холостого хода/i);
    expect(formatDeltaRpm(-170)).toBe('−170\u00A0об/мин');

    // 2) Store flow: enable expert mode, measure -170 RPM drop, and verify instant abort on gas press
    setCapabilities({ regulators: true, actuators: true, resetWithInit: true, obd2: false });
    const alerts: string[] = [];
    const toasts: string[] = [];
    let currentSafety = { speed: 0, rpm: 850, throttle: 0, flags: { idle: true } };
    let nextSamples: Array<{
      speed: number;
      rpm: number;
      throttle?: number;
      flags?: { idle?: boolean };
    }> = [
      { speed: 0, rpm: 730, throttle: 0, flags: { idle: true } },
      { speed: 0, rpm: 680, throttle: 0, flags: { idle: true } }
    ];
    let capturedOpts: { allowIdleCylinderBalance?: boolean; durationMs?: number } | null = null;
    const proto = {
      capabilities: { regulators: true, actuators: true, resetWithInit: true },
      _abortActuatorTest: false,
      async runActuatorTest(
        _testType: string,
        opts?: {
          allowIdleCylinderBalance?: boolean;
          durationMs?: number;
          onSample?: (s: {
            speed: number;
            rpm: number;
            throttle?: number;
            flags?: { idle?: boolean };
          }) => boolean | undefined;
        } | null
      ) {
        capturedOpts = opts || null;
        for (const s of nextSamples) {
          const cont = opts?.onSample?.(s);
          if (cont === false) return false;
        }
        return true;
      }
    };
    const host = {
      getElm: () => ({ isConnected: true, log: () => {}, send: async () => 'OK' }),
      getActiveProtocol: () => proto,
      getM73Protocol: () => proto,
      getCurrentTab: () => 'tab-actuators',
      isEcuChannelReady: () => true,
      isActuatorBusy: () => false,
      isPollingOrShouldBeConnected: () => true,
      isOperationAborted: () => false,
      getActiveRegulator: () => null,
      setActiveRegulator: () => {},
      setForceRegulatorSend: () => {},
      setCancelRegulatorRequested: () => {},
      resetRegHoldFailCount: () => {},
      addPendingRelease: () => {},
      clearPendingReleases: () => {},
      beginBusyOperation: () => {},
      endBusyAfterDisconnect: () => {},
      setResettingEcu: () => {},
      disconnectAfterEcuReset: async () => {},
      stopPolling: async () => {},
      finishBusy: async () => {},
      readFresh2101ForSafety: async () => currentSafety,
      delay: async () => {},
      syncNativeBgConfig: () => {},
      setConnectionStatus: () => {},
      restoreConnectedStatusIfReady: () => {},
      saveRawLogSnapshot: () => {},
      logSys: () => {},
      showToast: (m: string) => toasts.push(m),
      showConfirm: async () => true,
      showAlert: (m: string) => {
        alerts.push(m);
      },
      openEcuPassportModal: () => {},
      openVehicleProfileModal: () => {}
    } as unknown as ActuatorsHost;

    expect(await toggleCylinderBalanceModeAction(host, true)).toBe(true);
    expect(cylinderBalanceMode.value).toBe(true);

    // Run normal idle cylinder balance on inj1 -> ΔRPM = -170
    await testActuatorAction(host, 'inj1_test');
    expect(capturedOpts?.allowIdleCylinderBalance).toBe(true);
    expect(capturedOpts?.durationMs).toBe(CYLINDER_BALANCE_HOLD_MS);
    expect(cylinderBalanceResults.value.inj1_test?.deltaRpm).toBe(-170);
    expect(toasts.some((t) => t.includes('−170'))).toBe(true);

    // Run inj2 when driver presses gas mid-test -> instant abort
    proto._abortActuatorTest = false;
    nextSamples = [
      { speed: 0, rpm: 790, throttle: 0, flags: { idle: true } },
      { speed: 0, rpm: 1200, throttle: 14, flags: { idle: false } }
    ];
    await testActuatorAction(host, 'inj2_test');
    expect(proto._abortActuatorTest).toBe(true);
    expect(cylinderBalanceResults.value.inj2_test?.abortedReason).toBeTruthy();
    expect(alerts.some((a) => /холостого хода|газа/i.test(a))).toBe(true);

    // Reject start if idle flag is false
    alerts.length = 0;
    currentSafety = { speed: 0, rpm: 850, throttle: 0, flags: { idle: false } };
    await testActuatorAction(host, 'inj3_test');
    expect(alerts.some((a) => /холостом ходу|холостого хода/i.test(a))).toBe(true);
    expect(cylinderBalanceResults.value.inj3_test).toBeUndefined();

    clearCylinderBalanceResultsAction();
    expect(Object.keys(cylinderBalanceResults.value)).toHaveLength(0);
  });

  test('body module UI actions require double parking warning for ABS valves and block when speed > 0', async () => {
    resetDtcFeatureState();
    const confirmTitles: string[] = [];
    const alerts: string[] = [];
    let mockSpeed = 0;
    const elm = {
      isConnected: true,
      log: () => {},
      send: async (cmd: string) => {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up === 'ATFI') return 'BUS INIT: OK';
        if (up === '1A80') return '5A80424F534348382E31';
        if (up === '1800FF00') return '5800';
        if (up.startsWith('31')) return '71FB';
        return 'OK';
      }
    };
    const host = {
      getElm: () => elm,
      getActiveProtocol: () => ({
        initEcu: async () => {},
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
      readFresh2101ForSafety: async () => ({ speed: mockSpeed, rpm: 0 }),
      updateDockDtcBadge: () => {},
      openEcuPassportModal: () => {},
      logSys: () => {},
      showToast: () => {},
      showConfirm: async (_msg: string, opts?: { title?: string }) => {
        confirmTitles.push(opts?.title || '');
        return true;
      },
      showAlert: (msg: string) => {
        alerts.push(msg);
      }
    } as unknown as DtcHost;

    // Single connect without full scan
    const res = await connectSingleBodyModuleAction(host, 'abs_b81_90');
    expect(res?.online).toBe(true);
    expect(bodyScanResults.value).toHaveLength(1);

    // ABS valve actuator must ask TWO confirmations (double parking warning)
    confirmTitles.length = 0;
    const absOk = await runBodyModuleActuatorAction(host, 'abs_b81_90', 'abs81_fl_in');
    expect(absOk).toBe(true);
    expect(confirmTitles).toHaveLength(2);

    // Moving car (speed > 0) must block body actuator before K-Line switch
    alerts.length = 0;
    mockSpeed = 12;
    const blocked = await runBodyModuleActuatorAction(host, 'bcm_41', 'bcm_priora_turn_left');
    expect(blocked).toBe(false);
    expect(alerts.some((a) => /движении/i.test(a))).toBe(true);
  });
});

describe('src/features/dashboard (protocol hints & flags)', () => {
  beforeEach(() => {
    resetAllState();
    resetDashboardFeatureState();
    resetFlagsLayout();
  });

  test('FLAGS_CATALOG includes extended EcuFlags hidden by default and getSupportedFlagsCatalog honors getExtraSupportedFlagKeys()', () => {
    const extraKeys = [
      'chassis',
      'startChar',
      'baseAdapt',
      'misfirePaused',
      'o2_2_ready',
      'immoLearned',
      'immoBlocked',
      'immoCommError',
      'brakePedal',
      'clutchPedal',
      'acHighPressure',
      'damperLearned1',
      'damperLearned2',
      'damperLearned3',
      'damperLearned4'
    ] as const;
    for (const key of extraKeys) {
      const meta = FLAGS_CATALOG.find((f) => f.flagKey === key);
      expect(meta, `FLAGS_CATALOG must define flagKey ${key}`).toBeDefined();
      expect(meta?.defaultHidden).toBe(true);
    }

    // По умолчанию 14 базовых флагов включены, 15 расширенных скрыты
    const enabledByDefault = flagsLayout.value.filter((f) => f.enabled);
    const disabledByDefault = flagsLayout.value.filter((f) => !f.enabled);
    expect(enabledByDefault).toHaveLength(14);
    expect(disabledByDefault).toHaveLength(15);

    // Для m73 без протокольных хинтов новые флаги ИММО/демпфера недоступны
    const baseM73Keys = getSupportedFlagsCatalog('m73', null).map((f) => f.flagKey);
    expect(baseM73Keys).not.toContain('immoBlocked');
    expect(baseM73Keys).not.toContain('damperLearned1');

    // Для vaz_kline без хинтов o2_2_ready и ac недоступны
    const baseKlineKeys = getSupportedFlagsCatalog('vaz_kline', null).map((f) => f.flagKey);
    expect(baseKlineKeys).not.toContain('o2_2_ready');
    expect(baseKlineKeys).not.toContain('ac');

    // С протокольными хинтами (включая через _legacyDelegate) флаги открываются
    const protoWithFlags = {
      isInitialized: true,
      _legacyDelegate: {
        getExtraSupportedFlagKeys: () => ['o2_2_ready', 'ac'] as const
      }
    };
    const hintedKlineKeys = getSupportedFlagsCatalog('vaz_kline', protoWithFlags).map(
      (f) => f.flagKey
    );
    expect(hintedKlineKeys).toContain('o2_2_ready');
    expect(hintedKlineKeys).toContain('ac');

    // На группе obd2 виджет ecu-flags открывается, если протокол передаёт extra flag keys
    const obdProfile = { id: 'obd2_auto', name: 'OBD2', protocolType: 'obd2' as const };
    const obdProtoWithFlags = {
      isInitialized: true,
      getExtraSupportedFlagKeys: () => ['idle', 'fan1'] as const
    };
    applyProfileContext(obdProfile, obdProtoWithFlags);
    expect(isWidgetSupported('ecu-flags', obdProfile, obdProtoWithFlags)).toBe(true);
    expect(isWidgetSupported('ecu-flags', obdProfile, null)).toBe(false);

    // Включение и перестановка нового флага работает с учётом protocol
    setFlagEnabled('flagO2Ready2', true);
    const beforeIdx = flagsLayout.value.findIndex((x) => x.id === 'flagO2Ready2');
    moveFlag('flagO2Ready2', -1, 'vaz_kline', protoWithFlags);
    const afterIdx = flagsLayout.value.findIndex((x) => x.id === 'flagO2Ready2');
    expect(afterIdx).toBeLessThan(beforeIdx);
  });

  test('buildAllSensorsRows reads extra sensors and customPids from _m73Delegate', () => {
    const profile = { id: 'vaz_auto', name: 'ВАЗ Авто', protocolType: 'vaz_ext' as const };
    const proto = {
      isInitialized: true,
      detectedFamily: { id: 'vaz_m73' },
      _m73Delegate: {
        getExtraSupportedSensorIds: () => ['mapKpa', 'stft'],
        customPids: [{ id: 'm73_extra', title: 'Тест М73', unit: 'В', decimals: 2 }]
      }
    };
    const rows = buildAllSensorsRows({
      profile,
      protocol: proto,
      data: { mapKpa: 101, stft: -1.5, o2_2_amplitude: 0.125, customSensors: { m73_extra: 3.3 } },
      hasLiveFrame: true
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get('mapKpa')?.rawValue).toBe(101);
    expect(byId.get('stft')?.rawValue).toBe(-1.5);
    expect(byId.get('o2_2_amplitude')?.rawValue).toBe(0.125);
    expect(byId.get('m73_extra')?.rawValue).toBe(3.3);
  });
});

describe('src/features/passport (recorder 21 05 / 22 00 05)', () => {
  test('buildEcuInfoSections displays all 6 extended recorder counters', () => {
    const sections = buildEcuInfoSections({
      protocol: 'Итэлма М73 (K-Line)',
      bus: 'K-Line',
      hardwareId: '21126-1411020-11',
      passport1A80: {
        hardwareId: '21126-1411020-11',
        softwareVersion: 'I373DA02',
        supplierCode: '0102030405'
      },
      recorder: {
        vin: 'XTA217030A0000001',
        engineCode: '21126',
        firmwareId: 'I373DA02',
        programDate: '2010-05',
        totalMileageKm: 123456.7,
        totalFuelLiters: 9876.5,
        totalEngineTimeMin: 54321,
        overheatTimeSec: 3665,
        knockTimeMin: 12,
        overRevCount: 3,
        engineStartsCount: 4200,
        milTimeMin: 15,
        misfireTimeMin: 2,
        o2FaultTimeMin: 7,
        auxFaultTimeMin: 11,
        batteryDisconnects: 9,
        highRpmTimeMin: 18,
        fullLoadTimeMin: 25,
        criticalOverheatMin: 1,
        criticalMisfireMin: 0,
        recorderActive: true,
        rawLength: 82,
        timestamp: 1700000000000
      }
    });
    const recSection = sections.find((s) => /регистратор/i.test(s.title));
    expect(recSection).toBeDefined();
    const rowMap = new Map(recSection?.rows);
    expect(rowMap.get('Время с перегревом')).toBe('1 ч 1 мин 5 с');
    expect(rowMap.get('Время с неисправным датчиком кислорода')).toBe('7 мин');
    expect(rowMap.get('Время с прочими ошибками')).toBe('11 мин');
    expect(rowMap.get('Время на высоких оборотах')).toBe('18 мин');
    expect(rowMap.get('Время на полной нагрузке')).toBe('25 мин');
    expect(rowMap.get('Критический перегрев')).toBe('1 мин');
    expect(rowMap.get('Критические пропуски')).toBe('0 мин');
    const identSection = sections.find((s) => /1A 80/i.test(s.title));
    expect(identSection).toBeDefined();
    expect(new Map(identSection?.rows).get('Каталожный номер ЭБУ')).toBe('21126-1411020-11');
  });
});
