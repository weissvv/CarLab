import { effect } from '@preact/signals';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CarLabState, resetAllState } from '../src/state/index.ts';
import {
  activeDialog,
  activeToast,
  cancelPendingConfirm,
  closeModal,
  closeTopModal,
  dismissToast,
  hasOpenOverlay,
  isModalOpen,
  openAlert,
  openConfirm,
  openModal,
  queuedAlertCount,
  resolveDialog,
  showToast,
  topModal
} from '../src/state/modals.ts';
import {
  activeProfile,
  activeTab,
  activeTransport,
  capabilities,
  connectionState,
  isConnected,
  isConnecting,
  isObd2Mode,
  isPolling,
  pollHz,
  pollHzText,
  resolveActiveTransport,
  setActiveProfile,
  setActiveTab,
  setConnectionState,
  setIsPolling,
  setPlatformContext,
  setPollHz,
  setStatusBanner,
  statusBanner
} from '../src/state/session.ts';
import {
  adcData,
  adcHealth,
  adcMaf,
  adcVolt,
  ecuFlags,
  hasAdcFrame,
  hasTelemetryFrame,
  isEngineRunning,
  isEuro2Mode,
  peakRpm,
  rpm,
  setEuro2Mode,
  speed,
  telemetryFrameSeq,
  temp,
  updateAdc,
  updateTelemetry
} from '../src/state/telemetry.ts';
import { loadAppContext, makeTestApp } from './helpers/test-env.js';

describe('src/state/session.ts', () => {
  beforeEach(() => {
    resetAllState();
  });

  test('resolves active transport for native and web environments', () => {
    expect(resolveActiveTransport(false, 'ble')).toBe('web-ble');
    expect(resolveActiveTransport(false, null)).toBe('web-ble');
    expect(resolveActiveTransport(true, 'ble')).toBe('ble');
    expect(resolveActiveTransport(true, 'spp')).toBe('spp');
    expect(resolveActiveTransport(true, 'wifi')).toBe('wifi');
    expect(resolveActiveTransport(false, 'mock')).toBe('mock');

    setPlatformContext(true, 'spp');
    expect(activeTransport.value).toBe('spp');
  });

  test('tracks connection state, polling, Hz, status banner, profile, capabilities and active tab', () => {
    setConnectionState('connecting');
    expect(isConnecting.value).toBe(true);
    expect(isConnected.value).toBe(false);

    setConnectionState('connected', { id: 'dev-1', name: 'vLinker MC+', transport: 'ble' });
    setIsPolling(true);
    setPollHz(14.66);
    expect(isConnected.value).toBe(true);
    expect(isPolling.value).toBe(true);
    expect(pollHz.value).toBe(14.7);
    expect(pollHzText.value).toBe('14.7');

    setStatusBanner('ЭБУ не отвечает', 'warn');
    expect(statusBanner.value).toEqual({
      text: 'ЭБУ не отвечает',
      level: 'warn',
      visible: true
    });

    setStatusBanner('Подключено к ЭБУ', 'normal');
    expect(statusBanner.value.visible).toBe(false);

    setActiveProfile(
      {
        id: 'obd2_auto',
        name: 'OBD-II Auto',
        shortBadge: 'OBD-II',
        protocolType: 'obd2'
      },
      { obd2: true, readiness: true, freezeFrame: true }
    );
    expect(activeProfile.value.id).toBe('obd2_auto');
    expect(capabilities.value.obd2).toBe(true);
    expect(capabilities.value.readiness).toBe(true);
    expect(isObd2Mode.value).toBe(true);

    setActiveTab('tab-adc');
    expect(activeTab.value).toBe('tab-adc');
    setActiveTab('invalid-tab');
    expect(activeTab.value).toBe('tab-adc');

    setConnectionState('disconnected');
    expect(connectionState.value).toBe('disconnected');
    expect(isPolling.value).toBe(false);
    expect(pollHz.value).toBe(0);
  });
});

describe('src/state/telemetry.ts', () => {
  beforeEach(() => {
    resetAllState();
  });

  test('updates telemetry in a batch and skips notifications for unchanged sensor signals', () => {
    let rpmRuns = 0;
    let tempRuns = 0;
    let flagsRuns = 0;

    const stopRpm = effect(() => {
      void rpm.value;
      rpmRuns++;
    });
    const stopTemp = effect(() => {
      void temp.value;
      tempRuns++;
    });
    const stopFlags = effect(() => {
      void ecuFlags.value;
      flagsRuns++;
    });

    try {
      expect(rpmRuns).toBe(1);
      expect(tempRuns).toBe(1);
      expect(flagsRuns).toBe(1);

      updateTelemetry({
        timestamp: 1000,
        rpm: 840,
        speed: 0,
        temp: 90,
        flags: { ...ecuFlags.value, idle: true }
      });

      expect(rpm.value).toBe(840);
      expect(peakRpm.value).toBe(840);
      expect(temp.value).toBe(90);
      expect(isEngineRunning.value).toBe(true);
      expect(hasTelemetryFrame.value).toBe(true);
      expect(telemetryFrameSeq.value).toBe(1);
      expect(rpmRuns).toBe(2);
      expect(tempRuns).toBe(2);
      expect(flagsRuns).toBe(2);

      // Next frame changes only rpm, keeping temp and flags identical
      updateTelemetry({
        timestamp: 1100,
        rpm: 2400,
        speed: 45,
        temp: 90,
        flags: { ...ecuFlags.value }
      });

      expect(rpm.value).toBe(2400);
      expect(peakRpm.value).toBe(2400);
      expect(speed.value).toBe(45);
      expect(rpmRuns).toBe(3);
      expect(tempRuns).toBe(2);
      expect(flagsRuns).toBe(2);
    } finally {
      stopRpm();
      stopTemp();
      stopFlags();
    }
  });

  test('updates ADC channels and Euro-2 flag reactively', () => {
    updateAdc({
      adc: {
        volt: 14.1,
        temp: 2.05,
        maf: 1.016,
        tps: 0.48,
        o2: 0.45,
        airTemp: 2.4,
        o2_2: 0.65,
        o2Resist1: 12,
        roughRoad: 2.5,
        roughRoadG: 0,
        valvePurge: 12.1,
        o2Resist2: 14
      }
    });

    expect(hasAdcFrame.value).toBe(true);
    expect(adcMaf.value).toBe(1.016);
    expect(adcVolt.value).toBe(14.1);
    expect(adcData.value.tps).toBe(0.48);

    setEuro2Mode(true);
    expect(isEuro2Mode.value).toBe(true);
  });
});

describe('src/state/modals.ts', () => {
  beforeEach(() => {
    resetAllState();
  });

  test('manages modal stack and topModal', () => {
    expect(hasOpenOverlay.value).toBe(false);
    openModal('history');
    openModal('ecuPassport');
    expect(isModalOpen('history')).toBe(true);
    expect(topModal.value).toBe('ecuPassport');
    expect(hasOpenOverlay.value).toBe(true);

    expect(closeTopModal()).toBe('ecuPassport');
    expect(topModal.value).toBe('history');
    closeModal('history');
    expect(topModal.value).toBeNull();
    expect(hasOpenOverlay.value).toBe(false);
  });

  test('manages toast auto-dismiss and manual dismiss', () => {
    vi.useFakeTimers();
    try {
      showToast('Сохранено', 1000, 'success');
      expect(activeToast.value?.visible).toBe(true);
      expect(activeToast.value?.message).toBe('Сохранено');
      expect(activeToast.value?.level).toBe('success');

      vi.advanceTimersByTime(1000);
      expect(activeToast.value?.visible).toBe(false);

      showToast('Второй тост', 2000);
      expect(activeToast.value?.visible).toBe(true);
      dismissToast();
      expect(activeToast.value?.visible).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test('handles non-blocking confirm/alert queue semantics', async () => {
    const a1 = openAlert('Alert 1', { title: 'Первое' });
    const a2 = openAlert('Alert 2', { title: 'Второе' });
    expect(activeDialog.value?.mode).toBe('alert');
    expect(activeDialog.value?.message).toBe('Alert 1');
    expect(queuedAlertCount.value).toBe(1);

    // Confirm displaces open alert without dropping queued alerts
    const c1 = openConfirm('Удалить?', { returnDetail: true, danger: true });
    await a1;
    expect(activeDialog.value?.mode).toBe('confirm');
    expect(activeDialog.value?.danger).toBe(true);

    resolveDialog(true);
    const confirmRes = await c1;
    expect(confirmRes).toEqual({ confirmed: true, explicitCancel: false, busy: false });

    // Queued Alert 2 automatically pops up
    expect(activeDialog.value?.mode).toBe('alert');
    expect(activeDialog.value?.message).toBe('Alert 2');
    expect(queuedAlertCount.value).toBe(0);

    resolveDialog(true);
    await a2;
    expect(activeDialog.value).toBeNull();

    const c2 = openConfirm('Подтвердить?');
    cancelPendingConfirm();
    expect(await c2).toBe(false);
  });
});

describe('Session facade bridge into CarLabState', () => {
  test('syncs session, telemetry, ADC and modals from M73Application into CarLabState', async () => {
    const { app } = makeTestApp();
    expect(CarLabState.session.activeTab.value).toBe('tab-dashboard');
    expect(CarLabState.session.activeTransport.value).toBe('web-ble');

    app.switchTab('tab-adc');
    expect(CarLabState.session.activeTab.value).toBe('tab-adc');

    app._setConnectionStatus('Восстановление связи...', 'warn');
    expect(CarLabState.session.statusBanner.value).toEqual({
      text: 'Восстановление связи...',
      level: 'warn',
      visible: true
    });

    app.logger.onStatsUpdate({ hz: 18.4, count: 10 });
    expect(CarLabState.session.pollHz.value).toBe(18.4);

    app._scheduleDashboardRender({
      timestamp: 5000,
      rpm: 1520,
      speed: 32,
      temp: 88,
      voltage: 14.2,
      throttle: 12.5
    });
    expect(rpm.value).toBe(1520);
    expect(speed.value).toBe(32);

    app.updateAdcUI({
      adc: {
        volt: 14.2,
        temp: 2.0,
        maf: 1.01,
        tps: 0.5,
        o2: 0.45,
        airTemp: 2.5,
        o2_2: 0.65,
        o2Resist1: 12,
        roughRoad: 2.5,
        roughRoadG: 0,
        valvePurge: 12.0,
        o2Resist2: 14
      }
    });
    expect(adcMaf.value).toBe(1.01);
    expect(adcHealth.value).not.toBeNull();

    app.openVehicleProfileModal();
    expect(isModalOpen('vehicleProfile')).toBe(true);
    app.closeVehicleProfileModal();
    expect(isModalOpen('vehicleProfile')).toBe(false);

    // Real confirm/alert bridge (without makeTestApp overrides)
    const env = loadAppContext();
    const modalApp = new env.win.M73Application();
    const pConfirm = modalApp.showConfirm('Тест моста?', { title: 'Мост' });
    expect(activeDialog.value?.mode).toBe('confirm');
    expect(activeDialog.value?.title).toBe('Мост');
    modalApp._closeConfirm(true);
    expect(await pConfirm).toBe(true);
    expect(activeDialog.value).toBeNull();
  });
});
