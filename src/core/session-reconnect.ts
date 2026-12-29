/**
 * Обработка неожиданного разрыва связи, авто-реконнекта и смены видимости/фокуса.
 */

import type { ActiveRegulatorState, EngineParams, SessionInternalContext } from './session-types';

export interface ReconnectHost extends SessionInternalContext {
  wakeLockMgr: { request(): Promise<void> | void; reapplyIfNeeded(): Promise<void> | void };
  bgKeeper: { resumeIfNeeded(): void };
  engineParams: EngineParams;
  _hadConnectedSession: boolean;
  _connectedAt: number;
  handleDisconnectedState(): Promise<void>;
  releaseRegulatorByKey(key: ActiveRegulatorState['key']): void;
}

function abortAllActuatorTests(ctx: ReconnectHost): void {
  if (ctx.m73) ctx.m73._abortActuatorTest = true;
  if (ctx.protocol) {
    ctx.protocol._abortActuatorTest = true;
    if (ctx.protocol._canDelegate) ctx.protocol._canDelegate._abortActuatorTest = true;
    if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate._abortActuatorTest = true;
    if (ctx.protocol._m73Delegate) ctx.protocol._m73Delegate._abortActuatorTest = true;
  }
}

export async function handleUnexpectedDisconnectImpl(ctx: ReconnectHost): Promise<void> {
  if (ctx._disconnecting || ctx._resettingEcu) return;
  if (ctx.userExplicitDisconnect) {
    await ctx.handleDisconnectedState();
    return;
  }
  if (ctx.connecting) {
    ctx.elm.log('err', 'Обрыв BLE связи во время инициализации подключения');
    return;
  }
  if (ctx.isReconnecting) {
    ctx.elm.log(
      'warn',
      'Разрыв BLE во время авто-реконнекта (обрабатывается циклом восстановления)'
    );
    return;
  }
  if (!ctx.shouldBeConnected) {
    await ctx.handleDisconnectedState();
    return;
  }

  ctx.elm.log('err', 'Неожиданный разрыв BLE связи');
  ctx.logSys(
    'sys',
    `DISCONNECT_GATT vis=${ctx.getVisibilityState()} tab=${ctx.currentTab} reg=${ctx.activeRegulator ? ctx.activeRegulator.key : 'none'}`
  );
  ctx.clearActiveRegulatorLocal();
  ctx.callbacks.cancelPendingConfirm?.();
  ctx._resumeBgRecoveryPending = false;
  ctx._terminalDirtySession = false;
  ctx._terminalNeedsFullReinit = false;
  ctx._deferredTerminalReinit = false;
  ctx._deferredTerminalRestore = false;
  ctx._lastTerminalHeaderCmd = null;
  ctx.wakeBgPause();
  ctx.wakeNativeStream();
  abortAllActuatorTests(ctx);
  if (ctx.m73) {
    ctx.m73.isInitialized = false;
    ctx.m73._regulatorBusActive = false;
    ctx.m73._busConfigDirty = false;
  }
  if (ctx.protocol && ctx.protocol !== (ctx.m73 as unknown as SessionInternalContext['protocol'])) {
    ctx.protocol.isInitialized = false;
    if (ctx.protocol._canDelegate) ctx.protocol._canDelegate.isInitialized = false;
    if (ctx.protocol._ems31xxDelegate) ctx.protocol._ems31xxDelegate.isInitialized = false;
    if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate.isInitialized = false;
    if (ctx.protocol._m73Delegate && ctx.protocol._m73Delegate !== ctx.m73) {
      ctx.protocol._m73Delegate.isInitialized = false;
      ctx.protocol._m73Delegate._regulatorBusActive = false;
      ctx.protocol._m73Delegate._busConfigDirty = false;
    }
  }
  void ctx.saveRawLogSnapshot('ble_disconnect', { minIntervalMs: 15000 });

  if (ctx.isNativeApp && ctx.nativeBridge) {
    if (ctx._nativeBgActive || ctx.getVisibilityState() === 'hidden' || ctx.logger?.isRecording) {
      ctx._nativeBgPendingResume = true;
    }
    ctx._nativeBgActive = false;
    void ctx.nativeBridge.configureBackgroundPolling({ armed: false });
  }

  if (ctx.getVisibilityState() === 'hidden') {
    ctx.needsReconnectOnVisible = true;
    ctx.callbacks.onConnectionPhase?.('paused_bg', ctx.elm.transportType);
    ctx.setConnectionStatus('Связь приостановлена (в фоне)', 'warn');
  } else {
    if (ctx.isNativeApp && ctx.nativeBridge && ctx._nativeBgPendingResume) {
      try {
        await ctx.triggerNativeForegroundResume();
      } catch {
        // ignore resume error before reconnect
      }
    }
    if (
      ctx.shouldBeConnected &&
      !ctx.userExplicitDisconnect &&
      !ctx._disconnecting &&
      !ctx.isReconnecting &&
      !ctx.elm.isConnected
    ) {
      await ctx.performSilentReconnect();
    }
  }
}

export async function handleVisibilityChangeImpl(ctx: ReconnectHost): Promise<void> {
  if (ctx.getVisibilityState() === 'visible') {
    ctx._nativeBgSeq++;
    const hiddenMs = ctx._hiddenAt ? Math.max(0, Date.now() - ctx._hiddenAt) : 0;
    ctx._hiddenAt = 0;
    const wasNativeBg = Boolean(
      ctx.isNativeApp &&
        (ctx._nativeBgActive || ctx._nativeBgPendingResume || ctx.shouldArmNativeBg())
    );
    if (wasNativeBg) {
      await ctx.triggerNativeForegroundResume();
    }
    if (ctx.shouldBeConnected && hiddenMs >= 3500 && !wasNativeBg) {
      ctx._resumeBgRecoveryPending = true;
    }
    if (hiddenMs > 0 && typeof ctx.logger?.resetCadence === 'function') {
      ctx.logger.resetCadence();
    }
    ctx.bgKeeper.resumeIfNeeded();
    const bleLostNow =
      !ctx.elm.isConnected || Boolean(ctx.elm.device?.gatt && !ctx.elm.device.gatt.connected);
    ctx.logSys(
      'sys',
      `VISIBILITY visible hiddenMs=${hiddenMs} shouldBeConn=${ctx.shouldBeConnected ? 1 : 0} bleLost=${bleLostNow ? 1 : 0} needsReconn=${ctx.needsReconnectOnVisible ? 1 : 0}`
    );
    ctx.wakeBgPause();

    if (ctx.shouldBeConnected) {
      await ctx.wakeLockMgr.reapplyIfNeeded();
      if (!ctx.shouldBeConnected || ctx.userExplicitDisconnect || ctx._disconnecting) return;

      const bleLost =
        !ctx.elm.isConnected || Boolean(ctx.elm.device?.gatt && !ctx.elm.device.gatt.connected);
      if (bleLost || ctx.needsReconnectOnVisible) {
        ctx.needsReconnectOnVisible = false;
        await ctx.performSilentReconnect();
      } else if (!ctx.isPolling && !ctx.isActuatorBusy && !ctx.isReconnecting && !ctx.connecting) {
        ctx.elm.log('info', 'Возобновление опроса после возврата в приложение...');
        ctx.startContinuousPolling();
      }
    }
  } else {
    if (!ctx._hiddenAt) ctx._hiddenAt = Date.now();
    ctx.logSys(
      'sys',
      `VISIBILITY hidden conn=${ctx.elm.isConnected ? 1 : 0} poll=${ctx.isPolling ? 1 : 0} rec=${ctx.logger?.isRecording ? 1 : 0} reg=${ctx.activeRegulator ? ctx.activeRegulator.key : 'none'}`
    );
    if (ctx.isNativeApp && ctx.nativeBridge && ctx.shouldArmNativeBg()) {
      if (ctx.isActuatorBusy) {
        ctx._cancelRegulatorRequested = true;
        abortAllActuatorTests(ctx);
      }
      if (ctx.logger?.isRecording) {
        ctx.logger.saveCheckpoint(ctx.peakRpm || 0).catch(() => {});
      }
      void ctx.saveRawLogSnapshot('background_hidden', { minIntervalMs: 15000 });
      ctx._nativeBgActive = true;
      ctx._nativeBgPendingResume = true;
      const bgSeq = ctx._nativeBgSeq;
      ctx.wakeNativeStream();
      const hadRegulator = Boolean(ctx.activeRegulator);
      await Promise.resolve(ctx.syncNativeBgConfig());
      if (
        bgSeq === ctx._nativeBgSeq &&
        ctx.getVisibilityState() === 'hidden' &&
        ctx._nativeBgActive
      ) {
        if (hadRegulator) {
          ctx.clearActiveRegulatorLocal();
        }
        await ctx.nativeBridge.startBackgroundPolling();
      }
      return;
    }
    if (ctx.isNativeApp && ctx.nativeBridge) {
      ctx.wakeNativeStream();
    }
    if (ctx.activeRegulator) {
      ctx.elm.log('warn', 'Приложение свёрнуто — возвращаем управление регулятором ЭБУ');
      ctx.releaseRegulatorByKey(ctx.activeRegulator.key);
    } else if (ctx.isActuatorBusy) {
      ctx._cancelRegulatorRequested = true;
      abortAllActuatorTests(ctx);
    }
    void ctx.callbacks.onReleaseRcoIfActive?.();
    if (ctx.logger?.isRecording) {
      ctx.logger.saveCheckpoint(ctx.peakRpm || 0).catch(() => {});
    }
    void ctx.saveRawLogSnapshot('background_hidden', { minIntervalMs: 15000 });
  }
}

export async function handleWindowFocusImpl(ctx: ReconnectHost): Promise<void> {
  if (ctx._nativeResumePromise) {
    try {
      await ctx._nativeResumePromise;
    } catch {
      // ignore resume error
    }
  } else if (
    ctx.isNativeApp &&
    ctx.nativeBridge &&
    ctx.getVisibilityState() === 'visible' &&
    (ctx._nativeBgActive || ctx._nativeBgPendingResume)
  ) {
    try {
      await ctx.triggerNativeForegroundResume();
    } catch {
      // ignore resume error
    }
  }
  if (ctx.shouldBeConnected && !ctx.connecting && !ctx.userExplicitDisconnect) {
    const bleLost =
      !ctx.elm.isConnected || Boolean(ctx.elm.device && !ctx.elm.device.gatt?.connected);
    if ((bleLost || ctx.needsReconnectOnVisible) && !ctx.isReconnecting) {
      if (ctx.getVisibilityState() !== 'visible') {
        ctx.needsReconnectOnVisible = true;
        return;
      }
      ctx.needsReconnectOnVisible = false;
      await ctx.performSilentReconnect();
    }
  }
}

export async function performSilentReconnectImpl(
  ctx: ReconnectHost,
  maxRetries = 3
): Promise<void> {
  if (ctx.isReconnecting) return;
  if (
    ctx.isNativeApp &&
    ctx.nativeBridge &&
    ctx._nativeBgPendingResume &&
    !ctx._nativeResumePromise
  ) {
    try {
      await ctx.triggerNativeForegroundResume();
    } catch {
      // ignore resume error
    }
    if (ctx.isReconnecting || ctx.userExplicitDisconnect || ctx._disconnecting) return;
  }
  if (!ctx.elm.device) {
    await ctx.handleDisconnectedState();
    return;
  }
  if (ctx.userExplicitDisconnect) return;

  const reconnSeq = ++ctx._connectSeq;
  ctx.isReconnecting = true;
  ctx.needsReconnectOnVisible = false;
  ctx.callbacks.onConnectionPhase?.('reconnecting', ctx.elm.transportType);
  ctx._nativeSuffixSynced = false;
  ctx.logSys(
    'sys',
    `RECONNECT_START seq=${reconnSeq} maxRetries=${maxRetries} tab=${ctx.currentTab}`
  );
  ctx.clearActiveRegulatorLocal();
  ctx.callbacks.cancelPendingConfirm?.();
  ctx._resumeBgRecoveryPending = false;
  ctx._needsAtSt10Restore = false;
  ctx._terminalDirtySession = false;
  ctx._terminalNeedsFullReinit = false;
  ctx._deferredTerminalReinit = false;
  ctx._deferredTerminalRestore = false;
  ctx._lastTerminalHeaderCmd = null;
  ctx.wakeBgPause();
  ctx.wakeNativeStream();
  abortAllActuatorTests(ctx);
  if (ctx.m73) {
    ctx.m73.isInitialized = false;
    ctx.m73._regulatorBusActive = false;
    ctx.m73._busConfigDirty = false;
  }
  if (ctx.protocol && ctx.protocol !== (ctx.m73 as unknown as SessionInternalContext['protocol'])) {
    ctx.protocol.isInitialized = false;
    if (ctx.protocol._canDelegate) ctx.protocol._canDelegate.isInitialized = false;
    if (ctx.protocol._ems31xxDelegate) ctx.protocol._ems31xxDelegate.isInitialized = false;
    if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate.isInitialized = false;
    if (ctx.protocol._m73Delegate && ctx.protocol._m73Delegate !== ctx.m73) {
      ctx.protocol._m73Delegate.isInitialized = false;
      ctx.protocol._m73Delegate._regulatorBusActive = false;
      ctx.protocol._m73Delegate._busConfigDirty = false;
    }
  }
  ctx.setConnectionStatus('Восстановление связи...', 'warn');
  ctx.elm.log('info', 'Автоматическое восстановление связи с адаптером...');

  if (ctx.isActuatorBusy) {
    const waitBusyUntil = Date.now() + 2500;
    while (ctx.isActuatorBusy && Date.now() < waitBusyUntil) {
      await ctx.delay(50);
    }
    if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) return;
  }

  await ctx.stopPolling();
  if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) return;

  if (ctx.getVisibilityState() === 'hidden') {
    await ctx.delay(60);
    if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) return;
  }

  let success = false;
  let pausedByBg = false;
  let lastAttempt = 0;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) return;
    if (ctx.getVisibilityState() === 'hidden') {
      pausedByBg = true;
      break;
    }
    lastAttempt = attempt;
    try {
      ctx.elm.log('info', `Попытка авто-реконнекта (${attempt}/${maxRetries})...`);
      await ctx.elm.silentReconnect();
      if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) {
        if (reconnSeq === ctx._connectSeq) {
          try {
            await ctx.elm.disconnect();
          } catch {
            // ignore
          }
        }
        return;
      }
      if (ctx.getVisibilityState() === 'hidden') {
        pausedByBg = true;
        break;
      }

      ctx.setConnectionStatus('Подключение к автомобилю...', 'warn');
      const activeProto = ctx.getActiveProtocol();
      if (activeProto && activeProto.elm !== ctx.elm) activeProto.elm = ctx.elm;
      if (activeProto && '_sharedM73' in activeProto && !activeProto._sharedM73) {
        activeProto._sharedM73 = ctx.m73;
      }
      await activeProto.initEcu();
      if (activeProto?._m73Delegate && activeProto._m73Delegate !== ctx.m73) {
        ctx.m73 = activeProto._m73Delegate;
      }
      if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) {
        if (reconnSeq === ctx._connectSeq) {
          try {
            await ctx.elm.disconnect();
          } catch {
            // ignore
          }
        }
        return;
      }
      if (ctx.getVisibilityState() === 'hidden') {
        pausedByBg = true;
        break;
      }

      success = true;
      break;
    } catch (err) {
      if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) {
        return;
      }
      if (ctx.getVisibilityState() === 'hidden') {
        pausedByBg = true;
        break;
      }
      const msg = err instanceof Error ? err.message : String(err);
      ctx.elm.log('err', `Сбой попытки ${attempt}: ${msg}`);
      if (attempt < maxRetries) {
        await ctx.delay(600);
        if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect || !ctx.isReconnecting) {
          return;
        }
        if (ctx.getVisibilityState() === 'hidden') {
          pausedByBg = true;
          break;
        }
      }
    }
  }

  if (reconnSeq !== ctx._connectSeq || ctx.userExplicitDisconnect) {
    ctx.isReconnecting = false;
    return;
  }
  ctx.isReconnecting = false;

  if (pausedByBg) {
    ctx.needsReconnectOnVisible = true;
    ctx.logSys(
      'sys',
      `RECONNECT_PAUSED_BG attempt=${lastAttempt}/${maxRetries} tab=${ctx.currentTab}`
    );
    ctx.elm.log(
      'info',
      'Авто-переподключение приостановлено (приложение в фоне) — продолжится при возврате.'
    );
    ctx.callbacks.onConnectionPhase?.('paused_bg', ctx.elm.transportType);
    ctx.setConnectionStatus('Связь приостановлена (в фоне)', 'warn');
    if (ctx.logger?.isRecording && ctx.logger.records.length >= 2) {
      ctx.logger.saveCheckpoint(ctx.peakRpm || 0).catch(() => {});
    }
    return;
  }

  if (success) {
    ctx._cancelRegulatorRequested = false;
    ctx.shouldBeConnected = true;
    ctx._hadConnectedSession = true;
    if (!ctx._connectedAt) ctx._connectedAt = Date.now();
    ctx.logSys(
      'sys',
      `RECONNECT_OK device=${ctx.elm.device?.name || 'unknown'} suffix=${String(ctx.m73.singleFrameSuffixSupported)} tab=${ctx.currentTab}`
    );
    ctx.callbacks.onConnectionPhase?.('connected', ctx.elm.transportType);
    ctx.setLinkHealth('ok');
    ctx._transientStatusActive = false;
    ctx.setConnectionStatus(
      ctx.getConnectedStatusText
        ? ctx.getConnectedStatusText()
        : ctx.isObd2Mode()
          ? `Подключено (${ctx.activeProfile.shortBadge || 'OBD-II'})`
          : 'Подключено',
      'normal'
    );
    ctx.applyProtocolCapabilities();
    if (typeof ctx.protocol?.setEngineParams === 'function') {
      ctx.protocol.setEngineParams(ctx.engineParams);
    }
    const protoLabel = ctx.activeProfile?.name || 'ЭБУ М73';
    ctx.elm.log('info', `Связь с ${protoLabel} успешно восстановлена! Логирование продолжается.`);
    await ctx.wakeLockMgr.request();
    if (
      reconnSeq !== ctx._connectSeq ||
      !ctx.elm.isConnected ||
      ctx.userExplicitDisconnect ||
      ctx._disconnecting
    ) {
      return;
    }
    ctx.startContinuousPolling();
    if (ctx.isNativeApp && ctx.nativeBridge) {
      await ctx.nativeBridge.setAudioKeepAlive(ctx._nativeBgAudioEnabled);
      ctx.syncNativeBgConfig();
    }
  } else {
    ctx.logSys('err', 'RECONNECT_FAIL all retries exhausted');
    ctx.elm.log(
      'err',
      'Не удалось восстановить связь автоматически. Пожалуйста, нажмите "Подключить".'
    );
    ctx.shouldBeConnected = false;
    try {
      await ctx.elm.disconnect();
    } catch {
      // ignore
    }
    await ctx.handleDisconnectedState();
  }
}
