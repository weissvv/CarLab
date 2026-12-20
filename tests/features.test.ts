import { beforeEach, describe, expect, test } from 'vitest';
import {
  type ActuatorsHost,
  ALL_ACTUATOR_TEST_IDS,
  ALLOWED_ON_RUNNING_ENGINE,
  adjustRegulatorAction,
  applyRegulatorAction,
  isVibroTapValid,
  REGULATOR_DEF_MAP,
  regulatorValues,
  resetActuatorsFeatureState,
  resetWithInitAction,
  supportsActuators,
  supportsAnyActuatorFeature,
  supportsRegulators,
  supportsResetWithInit,
  testActuatorAction
} from '../src/features/actuators/index.ts';
import {
  ADC_CHANNELS,
  closeAdcReferenceModal,
  evaluateAndStoreAdcHealth,
  formatAdcChannelValue,
  isAdcReferenceModalOpen,
  openAdcReferenceModal,
  resetAdcFeatureState,
  supportsAdc,
  toggleEuro2Mode
} from '../src/features/adc/index.ts';
import {
  clearDtcAction,
  type DtcHost,
  dtcCleanSubtitle,
  dtcCleanTitle,
  dtcClearMuted,
  dtcCodes,
  dtcIdleMessage,
  dtcPanelSubtitle,
  dtcViewMode,
  readDtcAction,
  resetDtcFeatureState
} from '../src/features/dtc/index.ts';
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
import { adcHealth, isEuro2Mode } from '../src/state/telemetry.ts';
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
    expect(terminalStatsText.value).toContain('TX:1');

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
    ).toBe('42 зап. • ERR:2 • TO:1 • vLinker');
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
    expect(dtcIdleMessage.value).toContain('Считать ошибки');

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
    expect(dtcCleanTitle.value).toBe('Ошибки ЭБУ успешно сброшены');
    expect(dtcCleanSubtitle.value).toContain('12.5 ч');
    expect(dtcClearMuted.value).toBe(true);
    expect(badgeCount).toBe(0);
    expect(logs).toContain('Ошибки ЭБУ успешно сброшены');
  });
});

describe('src/features/adc', () => {
  beforeEach(() => {
    resetAllState();
    resetAdcFeatureState();
  });

  test('gates ADC tab by protocol.capabilities.adc and evaluates 11 channels with Euro-2 & modal', () => {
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

    toggleEuro2Mode(true);
    expect(isEuro2Mode.value).toBe(true);
    expect(adcHealth.value?.channels.o2_2.badgeText).toBe('Откл. (Евро-2)');
    expect(adcHealth.value?.channels.o2Resist2.badgeText).toBe('Откл. (Евро-2)');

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

  test('exposes 14 actuator tests, capability-based gating, and vibro-tap geometry rules', async () => {
    expect(ALL_ACTUATOR_TEST_IDS).toHaveLength(14);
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
});
