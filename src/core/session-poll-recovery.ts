/**
 * Обработка ошибок цикла опроса: пауза в фоне, восстановление после bg-resume,
 * детектор «зомби-BLE» и экспоненциальный backoff K-Line / OBD-II.
 */

import type { SessionInternalContext } from './session-types';

export const BUS_WATCHDOG_MS = 1500;

export interface PollError extends Error {
  isBgHandoff?: boolean;
  isBusInitFail?: boolean;
  isNoDataFail?: boolean;
  isBusErrorFail?: boolean;
  isGeneralReject7F10?: boolean;
  isSecurityAccessDenied?: boolean;
  isTransportTimeout?: boolean;
  rawResponse?: string;
}

export function isTransportTimeoutError(err: PollError | Error | null | undefined): boolean {
  if (!err) return false;
  if ((err as PollError).isTransportTimeout) return true;
  const msg = String(err.message || '');
  return /\btimeout\b|таймаут/i.test(msg);
}

export interface PollLoopMutableState {
  failures: number;
  recoveryAttempts: number;
  nextRecoveryAt: number;
  lastTesterPresent: number;
  bgPaused: boolean;
  healthyBeforeBg: boolean;
  zombieReconnectNeeded: boolean;
  busWatchdogStartedAt?: number;
  busWatchdogFailures?: number;
}

export function classifyPollErrorFromRaw(
  raw: string | null | undefined,
  err: PollError
): PollError {
  const src = String(raw || '');
  err.rawResponse = src;
  if (/BUS\s*INIT/i.test(src)) err.isBusInitFail = true;
  if (/NO\s*DATA|NODATA/i.test(src)) err.isNoDataFail = true;
  if (
    /BUS\s*ERROR|BUSERROR|BUS\s*BUSY|BUSBUSY|CAN\s*ERROR|CANERROR|FB\s*ERROR|FBERROR/i.test(src)
  ) {
    err.isBusErrorFail = true;
  }
  const compact = src.replace(/[\s\r\n>]/g, '').toUpperCase();
  if (/^7F[0-9A-F]{2}10/.test(compact) || /\b7F\s*[0-9A-F]{2}\s*10\b/i.test(src)) {
    err.isGeneralReject7F10 = true;
  }
  return err;
}

export async function handlePollLoopError(
  ctx: SessionInternalContext,
  err: PollError,
  state: PollLoopMutableState,
  markRecoveredIfNeeded: (via?: string) => void
): Promise<'continue' | 'break'> {
  if (err?.isSecurityAccessDenied) {
    const msg = err.message || 'Блок управления защищён от чтения';
    ctx.logSys('warn', `SECURITY_ACCESS_DENIED: ${msg}`);
    ctx.setLinkHealth('ecu_silent');
    ctx.setConnectionStatus('Блок управления защищён от чтения', 'warn');
    ctx.isPolling = false;
    return 'break';
  }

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

  const isKlineProto = ctx.isKlineProtocol ? ctx.isKlineProtocol() : !ctx.isObd2Mode();
  const usesM73Pipe = ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();
  const getConnectedStatus = (): string =>
    ctx.getConnectedStatusText
      ? ctx.getConnectedStatusText()
      : ctx.isObd2Mode()
        ? `Подключено (${ctx.activeProfile.shortBadge || 'OBD-II'})`
        : 'Подключено';

  if (ctx._resumeBgRecoveryPending && state.failures === 0) {
    ctx._resumeBgRecoveryPending = false;
    state.healthyBeforeBg = false;
    const errMsg = err?.message || String(err);
    if (!isKlineProto) {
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
        ctx.setLinkHealth('adapter_silent');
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
      ctx.setLinkHealth('adapter_silent');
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

  const now = Date.now();
  const isServiceTab =
    ctx.currentTab === 'tab-dtc' ||
    ctx.currentTab === 'tab-actuators' ||
    ctx.currentTab === 'tab-terminal';
  const isBusInitErr = Boolean(err?.isBusInitFail);
  const isNoDataErr = Boolean(err?.isNoDataFail);
  const isBusErrorErr = Boolean(err?.isBusErrorFail);
  const isReject7F10 = Boolean(err?.isGeneralReject7F10);
  const isWatchdogTrigger = isNoDataErr || isBusErrorErr || isReject7F10;
  const zeroRx = ctx.elm.consecutiveZeroRxTimeouts || 0;
  const isTransportTimeout =
    !isWatchdogTrigger && !isBusInitErr && (isTransportTimeoutError(err) || zeroRx >= 1);

  if (isWatchdogTrigger) {
    if (!state.busWatchdogStartedAt) {
      state.busWatchdogStartedAt = now;
    }
    state.busWatchdogFailures = (state.busWatchdogFailures || 0) + 1;
  } else {
    state.busWatchdogStartedAt = 0;
    state.busWatchdogFailures = 0;
  }

  const watchdogElapsedMs =
    state.busWatchdogStartedAt && state.busWatchdogStartedAt > 0
      ? now - state.busWatchdogStartedAt
      : 0;
  const watchdogTripped =
    isWatchdogTrigger &&
    (state.busWatchdogFailures || 0) >= 2 &&
    watchdogElapsedMs >= BUS_WATCHDOG_MS;

  if (watchdogTripped) {
    ctx.logSys(
      'warn',
      `BUS_WATCHDOG_TRIPPED elapsedMs=${watchdogElapsedMs} count=${state.busWatchdogFailures} tab=${ctx.currentTab}`
    );
    state.busWatchdogStartedAt = 0;
    state.busWatchdogFailures = 0;
  }

  if (zeroRx >= 2 || (isTransportTimeout && state.failures >= 2)) {
    ctx.setLinkHealth('adapter_silent');
  } else if (
    zeroRx === 0 &&
    !isTransportTimeout &&
    (isWatchdogTrigger || isBusInitErr || state.failures >= 2)
  ) {
    ctx.setLinkHealth('ecu_silent');
  }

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
    isKlineProto &&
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
      ctx.setLinkHealth('adapter_silent');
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

  if (state.failures === 3 || (watchdogTripped && state.failures < 3)) {
    if (zeroRx >= 2 || isTransportTimeout) {
      ctx.setLinkHealth('adapter_silent');
      ctx.setConnectionStatus('Адаптер ELM327 не отвечает (проверьте подключение)', 'danger');
    } else {
      ctx.setLinkHealth('ecu_silent');
      ctx.setConnectionStatus('Нет ответа от автомобиля (проверьте зажигание)', 'warn');
    }
    ctx.callbacks.onPollHz?.(0);
    if (typeof ctx.logger?.resetCadence === 'function') ctx.logger.resetCadence();
    void ctx.saveRawLogSnapshot(
      zeroRx >= 2 || isTransportTimeout ? 'adapter_no_response' : 'ecu_no_response',
      {
        minIntervalMs: 20000
      }
    );
  } else if (zeroRx >= 2 || (isTransportTimeout && state.failures >= 2)) {
    ctx.setConnectionStatus('Адаптер ELM327 не отвечает (проверьте подключение)', 'danger');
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
  if (!isKlineProto) {
    if (
      (state.failures >= recoveryThreshold || watchdogTripped) &&
      Date.now() >= state.nextRecoveryAt
    ) {
      const backoffSchedule = [2000, 5000, 10000, 15000];
      const backoffMs =
        backoffSchedule[Math.min(state.recoveryAttempts, backoffSchedule.length - 1)];
      let protoOk = false;
      try {
        const activeProto = ctx.getActiveProtocol();
        const protoLabel = ctx.isObd2Mode()
          ? 'OBD-II'
          : (typeof activeProto?.getDisplayName === 'function'
              ? activeProto.getDisplayName()
              : '') ||
            ctx.activeProfile.shortBadge ||
            'CAN ЭБУ';
        ctx.elm.log(
          'info',
          `Попытка автовосстановления ${protoLabel} (#${state.recoveryAttempts + 1})...`
        );
        await (activeProto || ctx.protocol).initEcu();
        protoOk = true;
      } catch {
        protoOk = false;
      }
      if (protoOk) {
        ctx.setLinkHealth('ok');
        ctx._transientStatusActive = false;
        ctx.setConnectionStatus(getConnectedStatus(), 'normal');
        ctx.applyProtocolCapabilities();
        state.failures = 0;
        state.recoveryAttempts = 0;
        state.nextRecoveryAt = 0;
        state.busWatchdogStartedAt = 0;
        state.busWatchdogFailures = 0;
        state.lastTesterPresent = Date.now();
        return 'continue';
      }
      state.recoveryAttempts++;
      state.nextRecoveryAt = Date.now() + backoffMs;
    }
  } else if (!isServiceTab && state.failures === 6 && !watchdogTripped) {
    try {
      if (usesM73Pipe) {
        await ctx.elm.send('3E', 500);
      } else {
        await ctx.getActiveProtocol().checkEcuAlive();
      }
    } catch {
      // ignore probe error
    }
  } else if (
    (state.failures >= recoveryThreshold || watchdogTripped) &&
    Date.now() >= state.nextRecoveryAt
  ) {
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
        ctx.setLinkHealth('adapter_silent');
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
          if (usesM73Pipe) {
            await ctx.m73.initEcu({ preserveSuffix: true });
          } else {
            await ctx.getActiveProtocol().initEcu();
          }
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
      state.busWatchdogStartedAt = 0;
      state.busWatchdogFailures = 0;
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
