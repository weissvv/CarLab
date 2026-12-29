/**
 * Подключение, отключение, отмена поиска/реконнекта и полная очистка состояния сессии.
 */

import { evaluateElmCloneCompatibility } from './elm-bus-tracker';
import { getActiveElmOptions } from './elm-options';
import type { ReconnectHost } from './session-reconnect';

export interface ConnectHost extends ReconnectHost {
  _cancellingConnect: boolean;
  wakeLockMgr: {
    request(): Promise<void> | void;
    release(): Promise<void> | void;
    reapplyIfNeeded(): Promise<void> | void;
  };
  bgKeeper: { start(): void; stop(): void; resumeIfNeeded(): void };
  startLogging(): void;
  stopLogging(): Promise<unknown>;
  resetTripFuelTracker?(): void;
  ensureActiveProfileLoaded?(): Promise<unknown>;
  ensureProtocolReady?(): Promise<unknown>;
}

export async function toggleConnectionImpl(ctx: ConnectHost): Promise<void> {
  if (ctx._cancellingConnect || ctx._disconnecting) return;

  if (ctx.isReconnecting || ctx.needsReconnectOnVisible) {
    ctx.logSys('sys', 'RECONNECT_CANCELLED_BY_USER');
    ctx._cancellingConnect = true;
    ctx._connectSeq++;
    ctx.userExplicitDisconnect = true;
    ctx.shouldBeConnected = false;
    ctx.isReconnecting = false;
    ctx.needsReconnectOnVisible = false;
    ctx.elm.log('info', 'Восстановление связи отменено пользователем');
    try {
      if (ctx._nativeResumePromise) {
        await ctx._nativeResumePromise.catch(() => {});
      } else if (ctx.isNativeApp && ctx.nativeBridge && ctx._nativeBgPendingResume) {
        await ctx.triggerNativeForegroundResume().catch(() => {});
      }
      await ctx.elm.disconnect();
    } catch {
      // ignore disconnect error on cancel
    } finally {
      ctx._cancellingConnect = false;
      await ctx.handleDisconnectedState();
    }
    return;
  }

  if (ctx.connecting) {
    ctx._cancellingConnect = true;
    ctx._connectSeq++;
    ctx.connecting = false;
    if (ctx.m73) ctx.m73.isInitialized = false;
    if (ctx.protocol) ctx.protocol.isInitialized = false;
    ctx.userExplicitDisconnect = true;
    ctx.shouldBeConnected = false;
    ctx.callbacks.onStopOscLoop?.();
    if (!ctx.logger.isRecording) ctx.bgKeeper.stop();
    ctx.callbacks.onConnectionPhase?.('disconnected', ctx.elm.transportType);
    ctx.setConnectionStatus('Не подключено', 'normal');
    ctx.elm.log('info', 'Поиск отменён пользователем');
    try {
      await ctx.elm.disconnect();
    } catch {
      // ignore
    } finally {
      ctx._cancellingConnect = false;
    }
    return;
  }

  if (ctx.elm.isConnected) {
    ctx.logSys(
      'sys',
      `DISCONNECT_EXPLICIT tab=${ctx.currentTab} busy=${ctx.isActuatorBusy ? 1 : 0} reg=${ctx.activeRegulator ? ctx.activeRegulator.key : 'none'}`
    );
    ctx._disconnecting = true;
    ctx._connectSeq++;
    ctx.userExplicitDisconnect = true;
    ctx.shouldBeConnected = false;
    try {
      await ctx.callbacks.onStopBodyLivePoll?.();
      await ctx.callbacks.onReleaseRcoIfActive?.();
      if (ctx.isActuatorBusy) {
        ctx._cancelRegulatorRequested = true;
        if (ctx.m73) ctx.m73._abortActuatorTest = true;
        if (ctx.protocol) {
          ctx.protocol._abortActuatorTest = true;
          if (ctx.protocol._canDelegate) ctx.protocol._canDelegate._abortActuatorTest = true;
          if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate._abortActuatorTest = true;
          if (ctx.protocol._m73Delegate) ctx.protocol._m73Delegate._abortActuatorTest = true;
        }
        const waitUntil = Date.now() + 2500;
        while (ctx.isActuatorBusy && Date.now() < waitUntil) {
          await ctx.delay(50);
        }
        if (ctx.m73) ctx.m73._abortActuatorTest = false;
        if (ctx.protocol) {
          ctx.protocol._abortActuatorTest = false;
          if (ctx.protocol._canDelegate) ctx.protocol._canDelegate._abortActuatorTest = false;
          if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate._abortActuatorTest = false;
          if (ctx.protocol._m73Delegate) ctx.protocol._m73Delegate._abortActuatorTest = false;
        }
      }
      await ctx.stopPolling();
      const releaseIds = new Set(ctx._pendingReleases);
      if (ctx.activeRegulator?.idHex) releaseIds.add(ctx.activeRegulator.idHex);
      ctx._pendingReleases.clear();
      const activeProto = ctx.getActiveProtocol();
      const releaseProto =
        activeProto && typeof activeProto.releaseActuatorControl === 'function'
          ? activeProto
          : (ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode())
            ? ctx.protocol?._m73Delegate || ctx.m73
            : null;
      for (const id of releaseIds) {
        if (releaseProto?.releaseActuatorControl) {
          await releaseProto.releaseActuatorControl(id).catch(() => {});
        }
      }
      if (activeProto?.isInitialized) {
        await activeProto.stopSession().catch(() => {});
      }
      await ctx.elm.disconnect();
      await ctx.handleDisconnectedState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.logSys('err', `DISCONNECT_ERR: ${msg}`);
      await ctx.handleDisconnectedState().catch(() => {});
    } finally {
      if (ctx.m73) ctx.m73._abortActuatorTest = false;
      if (ctx.protocol) {
        ctx.protocol._abortActuatorTest = false;
        if (ctx.protocol._canDelegate) ctx.protocol._canDelegate._abortActuatorTest = false;
        if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate._abortActuatorTest = false;
        if (ctx.protocol._m73Delegate) ctx.protocol._m73Delegate._abortActuatorTest = false;
      }
      ctx._disconnecting = false;
    }
    return;
  }

  if (ctx._hadConnectedSession && ctx.rawLogger.count > 0) {
    ctx._hadConnectedSession = false;
    ctx._connectedAt = 0;
    ctx.rawLogger.clear();
    if (ctx.currentTab === 'tab-terminal') {
      ctx.callbacks.onSyncTerminal?.();
    }
  }

  const seq = ++ctx._connectSeq;
  ctx.userExplicitDisconnect = false;
  ctx.connecting = true;
  ctx.callbacks.onConnectionPhase?.('connecting', ctx.elm.transportType);
  ctx.logSys('sys', `CONNECT_START seq=${seq} tab=${ctx.currentTab}`);
  ctx.bgKeeper.start();

  try {
    await ctx.elm.requestAndConnect();
    if (seq !== ctx._connectSeq || !ctx.connecting || ctx.userExplicitDisconnect) {
      if (seq === ctx._connectSeq) await ctx.elm.disconnect().catch(() => {});
      return;
    }

    ctx.elm.interCommandDelayMs = getActiveElmOptions().interCommandDelayMs;
    ctx.setLinkHealth('ok');
    ctx.setConnectionStatus('Связь...', 'info');
    if (ctx.activeProfile?.catalogStub && ctx.ensureActiveProfileLoaded) {
      await ctx.ensureActiveProfileLoaded().catch(() => {});
    }
    if (ctx.ensureProtocolReady) {
      await ctx.ensureProtocolReady();
    }
    const activeProto = ctx.getActiveProtocol();
    if (activeProto && activeProto.elm !== ctx.elm) activeProto.elm = ctx.elm;
    if (activeProto && '_sharedM73' in activeProto && !activeProto._sharedM73) {
      activeProto._sharedM73 = ctx.m73;
    }
    await activeProto.initEcu();
    if (activeProto?._m73Delegate && activeProto._m73Delegate !== ctx.m73) {
      ctx.m73 = activeProto._m73Delegate;
    }

    if (
      seq !== ctx._connectSeq ||
      !ctx.connecting ||
      ctx.userExplicitDisconnect ||
      !ctx.elm.isConnected
    ) {
      if (activeProto && !ctx.shouldBeConnected) activeProto.isInitialized = false;
      if (seq === ctx._connectSeq) {
        if (!ctx.logger.isRecording) ctx.bgKeeper.stop();
        await ctx.elm.disconnect().catch(() => {});
      }
      return;
    }

    ctx.connecting = false;
    ctx.shouldBeConnected = true;
    ctx._hadConnectedSession = true;
    if (!ctx._connectedAt) ctx._connectedAt = Date.now();
    ctx.logSys(
      'sys',
      `CONNECT_OK profile=${ctx.activeProfile.id || 'vaz_m73'} device=${ctx.elm.device?.name || 'unknown'} suffix=${String(ctx.m73.singleFrameSuffixSupported)} tab=${ctx.currentTab}`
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
    const elmCloneCompat = evaluateElmCloneCompatibility(ctx.elm.state);
    if (elmCloneCompat.isSuspectedFakeClone && elmCloneCompat.warningMessage) {
      ctx.logSys(
        'warn',
        `ELM_FAKE_CLONE_DETECTED ver=${elmCloneCompat.rawVersion || 'unknown'} failed=${elmCloneCompat.failedCommands.join(',')}`
      );
      ctx.callbacks.showAlert?.(elmCloneCompat.warningMessage, {
        title: 'Урезанный клон ELM327'
      });
    }
    ctx.applyProtocolCapabilities();
    ctx.protocol.setEngineParams?.(ctx.engineParams);

    if (!(ctx.logger.hasUnsavedTrip && ctx.logger.records.length > 0)) {
      ctx.peakRpm = 0;
      ctx.callbacks.onPeakRpmChanged?.(0);
    }
    ctx._nativeSuffixSynced = false;
    ctx.callbacks.onResetAdcPending?.();
    ctx.callbacks.onResetDtcErrorToIdle?.();
    if (!ctx.logger.hasUnsavedTrip) {
      ctx.callbacks.onTripBannerHidden?.();
    }
    await ctx.wakeLockMgr.request();
    if (ctx.isNativeApp && ctx.nativeBridge) {
      await ctx.nativeBridge.setAudioKeepAlive(ctx._nativeBgAudioEnabled);
      ctx.syncNativeBgConfig();
    }
    if (
      seq !== ctx._connectSeq ||
      !ctx.elm.isConnected ||
      ctx.userExplicitDisconnect ||
      ctx._disconnecting
    ) {
      return;
    }
    ctx.startContinuousPolling();

    const autoRec = ctx.callbacks.isAutoRecordEnabled?.() ?? false;
    if (autoRec && !ctx.logger.isRecording) {
      if (ctx.logger.hasUnsavedTrip && ctx.logger.records.length > 0) {
        ctx.logSys('warn', `AUTOREC_SKIPPED_UNSAVED count=${ctx.logger.records.length}`);
        ctx.callbacks.onTripUnsavedBanner?.(
          ctx.logger.records.length,
          ctx.logger.lastSaveError || ''
        );
        ctx.callbacks.showAlert?.(
          `Предыдущая поездка (${ctx.logger.records.length} точек) не успела сохраниться.\n\nАвтозапись приостановлена, чтобы не потерять данные. Нажмите «Повторить» или «CSV» в карточке записи поездки.`,
          { title: 'Несохранённая поездка' }
        );
      } else {
        ctx.startLogging();
      }
    }
  } catch (rawErr) {
    if (seq !== ctx._connectSeq) return;
    const err = rawErr as Error & { isCancelled?: boolean };
    const isCancelled = Boolean(
      ctx.userExplicitDisconnect ||
        err?.isCancelled ||
        err?.name === 'NotFoundError' ||
        err?.name === 'AbortError' ||
        (err?.message && /user\s*cancel|отмен|dismiss|chooser|not\s*chosen/i.test(err.message))
    );
    ctx.elm.log(
      'info',
      isCancelled
        ? 'Подключение отменено пользователем'
        : `Ошибка подключения: ${err?.message || err}`
    );
    if (!isCancelled) {
      ctx.logSys('err', `CONNECT_FAIL ${err?.message || err}`);
    }
    await ctx.elm.disconnect().catch(() => {});
    await ctx.handleDisconnectedState();
    if (!isCancelled) {
      ctx.callbacks.showAlert?.(err?.message || 'Не удалось найти Bluetooth адаптер', {
        title: 'Ошибка подключения'
      });
    }
  } finally {
    if (seq === ctx._connectSeq) {
      ctx.connecting = false;
      if (!ctx.elm.isConnected && !ctx.needsReconnectOnVisible && !ctx.isReconnecting) {
        ctx.callbacks.onStopOscLoop?.();
        ctx.callbacks.onConnectionPhase?.('disconnected', ctx.elm.transportType);
        ctx.setConnectionStatus('Не подключено', 'normal');
      }
    }
  }
}

export async function handleDisconnectedStateImpl(ctx: ConnectHost): Promise<void> {
  const disconnectSeq = ctx._connectSeq;
  ctx.logSys(
    'sys',
    `DISCONNECTED_STATE explicit=${ctx.userExplicitDisconnect ? 1 : 0} tab=${ctx.currentTab}`
  );
  ctx.isPolling = false;
  ctx.shouldBeConnected = false;
  ctx.isReconnecting = false;
  ctx.needsReconnectOnVisible = false;
  ctx._hiddenAt = 0;
  ctx._resumeBgRecoveryPending = false;
  ctx._needsAtSt10Restore = false;
  ctx.wakeBgPause();
  ctx.wakeNativeStream();
  ctx.isActuatorBusy = false;
  ctx._terminalDirtySession = false;
  ctx._terminalNeedsFullReinit = false;
  ctx._deferredTerminalReinit = false;
  ctx._deferredTerminalRestore = false;
  ctx._lastTerminalHeaderCmd = null;
  ctx.callbacks.cancelPendingConfirm?.();
  if (ctx.m73) {
    ctx.m73.isInitialized = false;
    ctx.m73._abortActuatorTest = false;
    ctx.m73._regulatorBusActive = false;
    ctx.m73._busConfigDirty = false;
  }
  if (ctx.protocol && ctx.protocol !== (ctx.m73 as unknown)) {
    ctx.protocol.isInitialized = false;
    ctx.protocol._abortActuatorTest = false;
    if (ctx.protocol._canDelegate) ctx.protocol._canDelegate._abortActuatorTest = false;
    if (ctx.protocol._legacyDelegate) ctx.protocol._legacyDelegate._abortActuatorTest = false;
    if (ctx.protocol._m73Delegate && ctx.protocol._m73Delegate !== ctx.m73) {
      ctx.protocol._m73Delegate.isInitialized = false;
      ctx.protocol._m73Delegate._abortActuatorTest = false;
      ctx.protocol._m73Delegate._regulatorBusActive = false;
      ctx.protocol._m73Delegate._busConfigDirty = false;
    }
  }
  ctx.resetTripFuelTracker?.();
  ctx.clearActiveRegulatorLocal();
  ctx._cancelRegulatorRequested = false;

  await ctx.wakeLockMgr.release();
  ctx.bgKeeper.stop();
  if (ctx._nativeResumePromise) {
    await ctx._nativeResumePromise.catch(() => {});
  } else if (
    ctx.isNativeApp &&
    ctx.nativeBridge &&
    ctx._nativeBgPendingResume &&
    ctx.logger.isRecording
  ) {
    await ctx.triggerNativeForegroundResume().catch(() => {});
  }
  if (ctx.isNativeApp && ctx.nativeBridge) {
    ctx._nativeBgActive = false;
    ctx._nativeBgPendingResume = false;
    void ctx.nativeBridge.configureBackgroundPolling({ armed: false });
    void ctx.nativeBridge.setAudioKeepAlive(false);
  }

  if (ctx.logger.isRecording) {
    try {
      await ctx.stopLogging();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ctx.logSys('err', `STOP_LOGGING_ERROR: ${msg}`);
    }
  }
  await ctx
    .saveRawLogSnapshot(ctx.userExplicitDisconnect ? 'disconnect' : 'connection_lost', {
      force: true,
      minEntries: 5
    })
    .catch(() => {});
  ctx.callbacks.onResetAdcWindow?.();
  ctx.callbacks.onResetFeatureStatesOnDisconnect?.();
  if (disconnectSeq !== ctx._connectSeq) return;
  ctx.callbacks.onStopOscLoop?.();
  ctx.callbacks.onConnectionPhase?.('disconnected', ctx.elm.transportType);
  ctx.setLinkHealth('ok');
  ctx.setConnectionStatus('Не подключено', 'normal');
  ctx.callbacks.onPollHz?.(0);
  ctx._nativeSuffixSynced = false;
  ctx._lastSyncedNativeSuffix = null;
  ctx.callbacks.onResetDtcErrorToIdle?.();
  ctx.callbacks.onLoggerStateChanged?.();
  ctx.callbacks.onRefreshHistoryCount?.();
  ctx.callbacks.onRefreshRawLogHistoryCount?.();
}
