/**
 * Обработка ошибок цикла опроса: пауза в фоне, восстановление после bg-resume,
 * детектор «зомби-BLE» и экспоненциальный backoff K-Line / OBD-II.
 */

import type { SessionInternalContext } from './session-types';

export interface PollError extends Error {
  isBgHandoff?: boolean;
  isBusInitFail?: boolean;
  isNoDataFail?: boolean;
}

export interface PollLoopMutableState {
  failures: number;
  recoveryAttempts: number;
  nextRecoveryAt: number;
  lastTesterPresent: number;
  bgPaused: boolean;
  healthyBeforeBg: boolean;
  zombieReconnectNeeded: boolean;
}

export async function handlePollLoopError(
  ctx: SessionInternalContext,
  err: PollError,
  state: PollLoopMutableState,
  markRecoveredIfNeeded: (via?: string) => void
): Promise<'continue' | 'break'> {
  if (err?.isBgHandoff) {
    ctx._nativeBgActive = true;
    ctx._pollWasInNativeBg = true;
    if (!state.bgPaused) {
      state.bgPaused = true;
      state.healthyBeforeBg = state.failures === 0;
      if (!ctx._hiddenAt) ctx._hiddenAt = Date.now();
      ctx.logSys('sys', `POLL_PAUSED_BG tab=${ctx.currentTab} handoff=1`);
      if (typeof ctx.logger?.resetCadence === 'function') ctx.logger.resetCadence();
    }
    await ctx.waitWhileHidden();
    return 'continue';
  }

  if (ctx.getVisibilityState() === 'hidden') {
    if (!state.bgPaused) {
      state.bgPaused = true;
      state.healthyBeforeBg = state.failures === 0;
      if (state.healthyBeforeBg) ctx._resumeBgRecoveryPending = true;
      ctx.logSys('sys', `POLL_PAUSED_BG tab=${ctx.currentTab} afterInflight=1`);
      if (typeof ctx.logger?.resetCadence === 'function') ctx.logger.resetCadence();
    }
    await ctx.waitWhileHidden();
    return 'continue';
  }

  if (ctx._resumeBgRecoveryPending && state.failures === 0) {
    ctx._resumeBgRecoveryPending = false;
    state.healthyBeforeBg = false;
    const errMsg = err?.message || String(err);
    if (ctx.isObd2Mode()) {
      ctx.logSys('sys', `BG_PROTO_RECOVER tab=${ctx.currentTab} err=${errMsg}`);
      const activeProto = ctx.getActiveProtocol();
      if (typeof activeProto.restoreBusConfig === 'function') {
        await activeProto.restoreBusConfig().catch(() => {});
      }
      const alive = await activeProto.checkEcuAlive().catch(() => false);
      if (alive) {
        state.lastTesterPresent = Date.now();
        state.recoveryAttempts = 0;
        state.nextRecoveryAt = 0;
        return 'continue';
      }
    } else {
      ctx.logSys('sys', `BG_KLINE_REINIT tab=${ctx.currentTab} err=${errMsg}`);
      const bgRes = await ctx.tryFastKlineReinit('bg-resume');
      if (
        bgRes.bleDead &&
        ctx.shouldBeConnected &&
        ctx.elm.device &&
        !ctx.userExplicitDisconnect &&
        !ctx._disconnecting
      ) {
        ctx.logSys(
          'err',
          `ZOMBIE_BLE_DETECTED timeouts=${ctx.elm.consecutiveZeroRxTimeouts || 0} tab=${ctx.currentTab} via=bg-reinit`
        );
        ctx.elm.log(
          'err',
          'BLE-канал адаптера перестал отвечать (зависший GATT) — запуск авто-переподключения...'
        );
        void ctx.saveRawLogSnapshot('zombie_ble', { minIntervalMs: 15000 });
        state.zombieReconnectNeeded = true;
        ctx.isPolling = false;
        return 'break';
      }
      if (bgRes.fastOk) {
        state.lastTesterPresent = Date.now();
        state.recoveryAttempts = 0;
        state.nextRecoveryAt = 0;
        return 'continue';
      }
    }
    if (ctx.getVisibilityState() === 'hidden' || !ctx.isPolling || !ctx.elm.isConnected) {
      return 'continue';
    }
  }

  state.failures++;
  ctx.logSys(
    'warn',
    `POLL_FAIL #${state.failures} tab=${ctx.currentTab} err=${err?.message || err}`
  );

  if (
    (ctx.elm.consecutiveZeroRxTimeouts || 0) >= 4 &&
    ctx.shouldBeConnected &&
    ctx.elm.device &&
    !ctx.userExplicitDisconnect &&
    !ctx._disconnecting &&
    ctx.getVisibilityState() !== 'hidden'
  ) {
    if (ctx.logger?.isRecording && ctx.logger.records.length >= 2) {
      try {
        const saved = await ctx.logger.saveCheckpoint(ctx.peakRpm || 0);
        if (saved) {
          ctx.lastAutoSavedTrip = saved;
          ctx.callbacks.onRefreshHistoryCount?.();
        }
      } catch {
        // ignore checkpoint error
      }
    }
    const chipAlive = await ctx.verifyBleChipAlive();
    if (ctx.getVisibilityState() === 'hidden' || !ctx.isPolling || !ctx.elm.isConnected) {
      return 'continue';
    }
    if (!chipAlive) {
      ctx.logSys(
        'err',
        `ZOMBIE_BLE_DETECTED timeouts=${ctx.elm.consecutiveZeroRxTimeouts || 0} tab=${ctx.currentTab}`
      );
      ctx.elm.log(
        'err',
        'BLE-канал адаптера перестал отвечать (зависший GATT) — запуск авто-переподключения...'
      );
      void ctx.saveRawLogSnapshot('zombie_ble', { minIntervalMs: 15000 });
      state.zombieReconnectNeeded = true;
      ctx.isPolling = false;
      return 'break';
    }
  }

  const isServiceTab =
    ctx.currentTab === 'tab-dtc' ||
    ctx.currentTab === 'tab-actuators' ||
    ctx.currentTab === 'tab-terminal';
  const isBusInitErr = Boolean(err?.isBusInitFail);
  const isNoDataErr = Boolean(err?.isNoDataFail);
  const recoveryThreshold = isServiceTab
    ? 3
    : state.recoveryAttempts === 0
      ? isBusInitErr
        ? 3
        : isNoDataErr
          ? 4
          : 10
      : 10;

  let fastRecoveryRan = false;
  let fastRecoveryOk = false;
  let fastRecoveryFiResp = '';

  if (
    !ctx.isObd2Mode() &&
    isServiceTab &&
    state.failures === 3 &&
    Date.now() >= state.nextRecoveryAt &&
    ctx.isPolling &&
    ctx.elm.isConnected
  ) {
    fastRecoveryRan = true;
    const res = await ctx.tryFastKlineReinit(`#${state.recoveryAttempts + 1}`);
    if (
      res.bleDead &&
      ctx.shouldBeConnected &&
      ctx.elm.device &&
      !ctx.userExplicitDisconnect &&
      !ctx._disconnecting
    ) {
      ctx.logSys(
        'err',
        `ZOMBIE_BLE_DETECTED timeouts=${ctx.elm.consecutiveZeroRxTimeouts || 0} tab=${ctx.currentTab} via=service-reinit`
      );
      ctx.elm.log(
        'err',
        'BLE-канал адаптера перестал отвечать (зависший GATT) — запуск авто-переподключения...'
      );
      void ctx.saveRawLogSnapshot('zombie_ble', { minIntervalMs: 15000 });
      state.zombieReconnectNeeded = true;
      ctx.isPolling = false;
      return 'break';
    }
    fastRecoveryOk = res.fastOk;
    fastRecoveryFiResp = res.fiResp;
    if (ctx.getVisibilityState() === 'hidden' || !ctx.isPolling || !ctx.elm.isConnected) {
      return 'continue';
    }
    if (fastRecoveryOk) {
      markRecoveredIfNeeded('fast-reinit');
      state.failures = 0;
      state.recoveryAttempts = 0;
      state.nextRecoveryAt = 0;
      ctx._resumeBgRecoveryPending = false;
      state.healthyBeforeBg = false;
      state.lastTesterPresent = Date.now();
      return 'continue';
    }
  }

  if (state.failures === 3) {
    ctx.setConnectionStatus('ЭБУ не отвечает — проверьте зажигание', 'warn');
    ctx.callbacks.onPollHz?.(0);
    if (typeof ctx.logger?.resetCadence === 'function') ctx.logger.resetCadence();
    void ctx.saveRawLogSnapshot('ecu_no_response', { minIntervalMs: 20000 });
  }

  if (
    (state.failures === 3 || state.failures === 8) &&
    ctx.logger.isRecording &&
    ctx.logger.records.length >= 2
  ) {
    try {
      const saved = await ctx.logger.saveCheckpoint(ctx.peakRpm || 0);
      if (saved) {
        ctx.lastAutoSavedTrip = saved;
        ctx.callbacks.onRefreshHistoryCount?.();
      }
    } catch {
      // ignore checkpoint error
    }
  }

  if (!ctx.isPolling || !ctx.elm.isConnected) return 'break';
  if (ctx.isObd2Mode()) {
    if (state.failures >= recoveryThreshold && Date.now() >= state.nextRecoveryAt) {
      const backoffSchedule = [2000, 5000, 10000, 15000];
      const backoffMs =
        backoffSchedule[Math.min(state.recoveryAttempts, backoffSchedule.length - 1)];
      let obdOk = false;
      try {
        ctx.elm.log(
          'info',
          `Попытка автовосстановления OBD-II (#${state.recoveryAttempts + 1})...`
        );
        await ctx.protocol.initEcu();
        obdOk = true;
      } catch {
        obdOk = false;
      }
      if (obdOk) {
        ctx.setConnectionStatus(
          `Подключено (${ctx.activeProfile.shortBadge || 'OBD-II'})`,
          'normal'
        );
        ctx.applyProtocolCapabilities();
        state.failures = 0;
        state.recoveryAttempts = 0;
        state.nextRecoveryAt = 0;
        state.lastTesterPresent = Date.now();
        return 'continue';
      }
      state.recoveryAttempts++;
      state.nextRecoveryAt = Date.now() + backoffMs;
    }
  } else if (!isServiceTab && state.failures === 6) {
    try {
      await ctx.elm.send('3E', 500);
    } catch {
      // ignore probe error
    }
  } else if (state.failures >= recoveryThreshold && Date.now() >= state.nextRecoveryAt) {
    const backoffSchedule = [2000, 5000, 10000, 15000];
    const backoffMs = backoffSchedule[Math.min(state.recoveryAttempts, backoffSchedule.length - 1)];
    let fastOk: boolean = fastRecoveryOk;
    let fiResp = fastRecoveryFiResp;
    if (!fastRecoveryRan) {
      const res = await ctx.tryFastKlineReinit(`#${state.recoveryAttempts + 1}`);
      if (
        res.bleDead &&
        ctx.shouldBeConnected &&
        ctx.elm.device &&
        !ctx.userExplicitDisconnect &&
        !ctx._disconnecting
      ) {
        ctx.logSys(
          'err',
          `ZOMBIE_BLE_DETECTED timeouts=${ctx.elm.consecutiveZeroRxTimeouts || 0} tab=${ctx.currentTab} via=recovery-reinit`
        );
        ctx.elm.log(
          'err',
          'BLE-канал адаптера перестал отвечать (зависший GATT) — запуск авто-переподключения...'
        );
        void ctx.saveRawLogSnapshot('zombie_ble', { minIntervalMs: 15000 });
        state.zombieReconnectNeeded = true;
        ctx.isPolling = false;
        return 'break';
      }
      fastOk = res.fastOk;
      fiResp = res.fiResp;
    }
    if (ctx.getVisibilityState() === 'hidden' || !ctx.isPolling || !ctx.elm.isConnected) {
      return 'continue';
    }
    if (!fastOk && ctx.isPolling && ctx.elm.isConnected) {
      if (state.recoveryAttempts === 0) {
        try {
          ctx.elm.log(
            'warn',
            `AT FI не восстановил сессию (${fiResp || 'нет ответа'}), однократный полный реинит...`
          );
          await ctx.m73.initEcu({ preserveSuffix: true });
          fastOk = true;
        } catch {
          fastOk = false;
        }
      } else if (state.recoveryAttempts === 1) {
        ctx.elm.log(
          'info',
          'ЭБУ не отвечает (вероятно, выключено зажигание) — экономичное ожидание включения (AT FI раз в 10–15 с).'
        );
      }
    }
    if (fastOk) {
      markRecoveredIfNeeded('recovery');
      state.failures = 0;
      state.recoveryAttempts = 0;
      state.nextRecoveryAt = 0;
      ctx._resumeBgRecoveryPending = false;
      state.healthyBeforeBg = false;
      state.lastTesterPresent = Date.now();
      return 'continue';
    }
    state.recoveryAttempts++;
    state.nextRecoveryAt = Date.now() + backoffMs;
  }

  if (!ctx.isPolling || !ctx.elm.isConnected) return 'break';
  const failDelayMs = state.failures < 5 ? 80 : state.recoveryAttempts >= 1 ? 1000 : 250;
  await ctx.delay(failDelayMs);
  return 'continue';
}
