/**
 * Восстановление шины K-Line (AT FI, пинг чипа AT I, safety 21 01, освобождение мьютекса busy).
 */

import { ItelmaM73Protocol } from './protocols/m73';
import type { SessionInternalContext } from './session-types';
import type { TelemetryData } from './types';

export function getCoreBusRestoreCmds(ctx: SessionInternalContext): string[] {
  const useStable = Boolean(ctx.m73?._useStableSuffixTiming);
  if (!useStable) return [...ItelmaM73Protocol.CORE_ELM_CMDS];
  return ItelmaM73Protocol.CORE_ELM_CMDS.map((cmd) => {
    if (cmd === 'AT AT 2') return 'AT AT 0';
    if (cmd === 'AT ST 10') return 'AT ST 19';
    return cmd;
  });
}

export async function verifyBleChipAlive(ctx: SessionInternalContext): Promise<boolean> {
  if (!ctx.elm || !ctx.elm.isConnected || ctx.getVisibilityState() === 'hidden') return true;
  try {
    const resp = await ctx.elm.send('AT I', 500);
    return Boolean(resp && String(resp).trim().length > 0);
  } catch {
    if (ctx.getVisibilityState() === 'hidden') return true;
    return false;
  }
}

export async function tryFastKlineReinit(
  ctx: SessionInternalContext,
  attemptLabel = '#1',
  options?: { requirePolling?: boolean } | null
): Promise<{ fastOk: boolean; fiResp: string; data: TelemetryData | null; bleDead: boolean }> {
  const requirePolling = !(options && options.requirePolling === false);
  const shouldAbort = (): boolean =>
    (requirePolling && !ctx.isPolling) ||
    !ctx.elm.isConnected ||
    ctx._disconnecting ||
    ctx.userExplicitDisconnect ||
    ctx.getVisibilityState() === 'hidden';

  let fastOk = false;
  let fiResp = '';
  let data: TelemetryData | null = null;
  let abortedByBg = false;
  let bleDead = false;

  if (ctx.m73) {
    ctx.m73._regulatorBusActive = false;
    ctx.m73._busConfigDirty = true;
  }

  try {
    ctx.elm.log('info', `Попытка автовосстановления сессии K-Line (AT FI, ${attemptLabel})...`);
    try {
      await ctx.elm.send('AT AT 0', 500);
      await ctx.elm.send('AT ST 40', 500);
    } catch {
      if (ctx.getVisibilityState() === 'hidden') {
        abortedByBg = true;
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      if ((ctx.elm.consecutiveZeroRxTimeouts || 0) >= 2) {
        bleDead = true;
        return { fastOk: false, fiResp, data: null, bleDead: true };
      }
    }
    if (shouldAbort()) {
      abortedByBg = ctx.getVisibilityState() === 'hidden';
      return { fastOk: false, fiResp, data: null, bleDead: false };
    }
    try {
      await ctx.elm.send('AT SH 81 10 F1', 500);
    } catch (e) {
      if (ctx.getVisibilityState() === 'hidden') {
        abortedByBg = true;
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      if ((ctx.elm.consecutiveZeroRxTimeouts || 0) >= 2) {
        bleDead = true;
        return { fastOk: false, fiResp, data: null, bleDead: true };
      }
      throw e;
    }
    if (shouldAbort()) {
      abortedByBg = ctx.getVisibilityState() === 'hidden';
      return { fastOk: false, fiResp, data: null, bleDead: false };
    }

    await ctx.delay(220);
    if (shouldAbort()) {
      abortedByBg = ctx.getVisibilityState() === 'hidden';
      return { fastOk: false, fiResp, data: null, bleDead: false };
    }

    let fiOk = false;
    const maxFastFiAttempts = 2;
    for (let fiTry = 1; fiTry <= maxFastFiAttempts; fiTry++) {
      if (shouldAbort()) {
        abortedByBg = ctx.getVisibilityState() === 'hidden';
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      fiResp = await ctx.elm.send('ATFI', 2000);
      if (shouldAbort()) {
        abortedByBg = ctx.getVisibilityState() === 'hidden';
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      if (ctx.m73.isFastInitResponseOk(fiResp)) {
        fiOk = true;
        break;
      }
      if (fiTry < maxFastFiAttempts) {
        ctx.elm.log(
          'warn',
          `AT FI (${attemptLabel}) попытка ${fiTry} не ответила (${fiResp || 'нет ответа'}), восстановление AT SP 5 / AT IIA 10 и повтор через 300мс...`
        );
        await ctx.elm.send('AT SP 5', 500).catch(() => {});
        await ctx.elm.send('AT IIA 10', 500).catch(() => {});
        await ctx.elm.send('AT SH 81 10 F1', 500).catch(() => {});
        await ctx.delay(300);
      }
    }

    if (fiOk) {
      const coreCmds = getCoreBusRestoreCmds(ctx);
      for (const cmd of coreCmds) {
        if (shouldAbort()) {
          abortedByBg = ctx.getVisibilityState() === 'hidden';
          return { fastOk: false, fiResp, data: null, bleDead: false };
        }
        await ctx.elm.send(cmd, 800);
      }
      if (shouldAbort()) {
        abortedByBg = ctx.getVisibilityState() === 'hidden';
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      await ctx.elm.send('ATH0', 1000);
      await ctx.elm.send('AT SH 81 10 F1', 800);
      if (ctx.m73) ctx.m73._busConfigDirty = false;
      if (shouldAbort()) {
        abortedByBg = ctx.getVisibilityState() === 'hidden';
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      const verifyRaw = await ctx.m73.sendRawFrame('2101');
      const verifyData = ctx.m73.parseFrame2101(verifyRaw);
      if (verifyData) {
        ctx.m73._lastFrame2101At = Date.now();
        ctx.m73.isInitialized = true;
        fastOk = true;
        data = verifyData;
      }
    }
  } catch {
    if (ctx.getVisibilityState() === 'hidden') {
      abortedByBg = true;
    } else if ((ctx.elm.consecutiveZeroRxTimeouts || 0) >= 3) {
      bleDead = true;
    }
  } finally {
    if (!fastOk && !bleDead && ctx.elm.isConnected) {
      if (abortedByBg || ctx.getVisibilityState() === 'hidden') {
        ctx._needsAtSt10Restore = true;
      } else if (ctx.m73) {
        ctx.m73._busConfigDirty = true;
        await ctx.m73.restoreBusConfig();
      }
    }
  }
  return { fastOk, fiResp, data, bleDead };
}

export async function readFresh2101ForSafety(
  ctx: SessionInternalContext,
  { checkRegCancel = false } = {}
): Promise<TelemetryData | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!ctx.elm.isConnected || (checkRegCancel && ctx._cancelRegulatorRequested)) return null;
    try {
      const data = await ctx.m73.readConfiguredCycle({ targetFrame: '2101' });
      if (data) {
        ctx.logSys(
          'sys',
          `SAFETY_2101 ok attempt=${attempt + 1} rpm=${data.rpm} speed=${data.speed} temp=${data.temp} volt=${data.voltage}`
        );
        return data;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ctx.logSys('warn', `SAFETY_2101 err attempt=${attempt + 1}: ${msg}`);
    }
    if (
      attempt === 0 &&
      ctx.elm.isConnected &&
      !(checkRegCancel && ctx._cancelRegulatorRequested)
    ) {
      await ctx.delay(100);
    }
  }
  if (
    ctx.elm.isConnected &&
    !ctx._disconnecting &&
    !ctx.userExplicitDisconnect &&
    ctx.getVisibilityState() !== 'hidden' &&
    !(checkRegCancel && ctx._cancelRegulatorRequested)
  ) {
    ctx.logSys('warn', 'SAFETY_2101 reinit attempt=3 (AT FI)');
    const { fastOk, data } = await ctx.tryFastKlineReinit('safety-2101', {
      requirePolling: false
    });
    if (fastOk && data) {
      ctx.logSys(
        'sys',
        `SAFETY_2101 ok attempt=3(reinit) rpm=${data.rpm} speed=${data.speed} temp=${data.temp} volt=${data.voltage}`
      );
      return data;
    }
  }
  ctx.logSys('err', 'SAFETY_2101 failed after 2 attempts + AT FI');
  return null;
}

export async function finishBusyOperation(
  ctx: SessionInternalContext,
  prevPolling: boolean,
  options?: { forceRestartPolling?: boolean } | null
): Promise<void> {
  const forceRestartPolling = Boolean(options?.forceRestartPolling);
  let runDeferredReinit = false;
  let runDeferredRestore = false;
  const canTouchBus = (): boolean =>
    Boolean(
      ctx.elm.isConnected &&
        !ctx._disconnecting &&
        !ctx.userExplicitDisconnect &&
        !ctx.isReconnecting &&
        !ctx.connecting
    );

  try {
    const ids = [...ctx._pendingReleases];
    ctx._pendingReleases.clear();
    if (canTouchBus() && ctx.m73?.isInitialized) {
      for (const id of ids) {
        if (!canTouchBus()) break;
        try {
          const ok = await ctx.m73.releaseActuatorControl(id);
          if (ok === false) {
            ctx.elm.log(
              'warn',
              'Возврат управления регулятором не подтверждён ЭБУ (М73 снимет удержание автоматически по таймауту ~2–3 с).'
            );
          }
        } catch {
          // ignore release errors
        }
      }
    }

    if (ctx._deferredTerminalReinit && canTouchBus()) {
      ctx._deferredTerminalReinit = false;
      ctx._deferredTerminalRestore = false;
      ctx._terminalDirtySession = false;
      ctx._terminalNeedsFullReinit = false;
      ctx._lastTerminalHeaderCmd = null;
      runDeferredReinit = true;
    } else if (ctx._deferredTerminalRestore && canTouchBus()) {
      ctx._deferredTerminalRestore = false;
      ctx._terminalDirtySession = false;
      ctx._lastTerminalHeaderCmd = null;
      runDeferredRestore = true;
    }

    if (runDeferredRestore && canTouchBus()) {
      try {
        const activeProto = ctx.getActiveProtocol();
        const caps = activeProto?.capabilities;
        if (caps?.obd2) {
          if (typeof activeProto.restoreBusConfig === 'function') {
            await activeProto.restoreBusConfig();
          }
        } else {
          for (const cmd of [...getCoreBusRestoreCmds(ctx), 'AT H0', 'AT SH 81 10 F1']) {
            if (!canTouchBus()) break;
            await ctx.elm.send(cmd, 500);
          }
        }
      } catch {
        if (ctx.m73) ctx.m73._busConfigDirty = true;
      }
    }
  } finally {
    ctx.isActuatorBusy = false;
    if (ctx.isNativeApp) ctx.syncNativeBgConfig();
    if (runDeferredReinit && canTouchBus()) {
      void ctx.reinitAfterTerminal();
    } else {
      const activeProto = ctx.getActiveProtocol();
      if (prevPolling && canTouchBus() && (forceRestartPolling || activeProto?.isInitialized)) {
        ctx.startContinuousPolling();
      }
      if (
        ctx.getVisibilityState() === 'hidden' &&
        ctx.isNativeApp &&
        ctx.nativeBridge &&
        !ctx._nativeBgActive &&
        ctx.shouldArmNativeBg()
      ) {
        ctx._nativeBgActive = true;
        ctx._nativeBgPendingResume = true;
        ctx.wakeNativeStream();
        ctx.syncNativeBgConfig();
        void ctx.nativeBridge.startBackgroundPolling();
      }
    }
  }
}

export async function reinitAfterTerminal(ctx: SessionInternalContext): Promise<void> {
  if (
    ctx.isActuatorBusy ||
    ctx.connecting ||
    ctx.isReconnecting ||
    ctx._disconnecting ||
    !ctx.elm.isConnected
  ) {
    return;
  }
  ctx.isActuatorBusy = true;
  ctx._nativeSuffixSynced = false;
  ctx._lastSyncedNativeSuffix = null;
  if (ctx.isNativeApp) ctx.syncNativeBgConfig();
  ctx.logSys('sys', 'ACTION _reinitAfterTerminal()');
  const prevPolling = ctx.isPolling || ctx.shouldBeConnected;
  await ctx.stopPolling();
  let reinitOk = false;
  try {
    const activeProto = ctx.getActiveProtocol();
    if (ctx.m73) ctx.m73.isInitialized = false;
    if (ctx.protocol) ctx.protocol.isInitialized = false;
    const ok = await activeProto.initEcu();
    reinitOk = ok !== false && Boolean(activeProto?.isInitialized);
    if (reinitOk) {
      ctx.applyProtocolCapabilities();
    } else if (ctx.elm.isConnected && !ctx._disconnecting && !ctx.isReconnecting) {
      ctx.setConnectionStatus('ЭБУ не отвечает — проверьте зажигание', 'warn');
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ctx.elm.log('warn', `Не удалось переинициализировать ЭБУ после команды терминала: ${msg}`);
    if (ctx.elm.isConnected && !ctx._disconnecting && !ctx.isReconnecting) {
      ctx.setConnectionStatus('ЭБУ не отвечает — проверьте зажигание', 'warn');
    }
  } finally {
    await ctx.finishBusy(prevPolling, { forceRestartPolling: !reinitOk });
  }
}

export async function restoreTerminalBusConfig(ctx: SessionInternalContext): Promise<void> {
  if (
    ctx.isActuatorBusy ||
    ctx.connecting ||
    ctx.isReconnecting ||
    ctx._disconnecting ||
    !ctx.elm.isConnected
  ) {
    return;
  }
  ctx.isActuatorBusy = true;
  if (ctx.isNativeApp) ctx.syncNativeBgConfig();
  const prevPolling = ctx.isPolling || ctx.shouldBeConnected;
  await ctx.stopPolling();
  try {
    const activeProto = ctx.getActiveProtocol();
    if (activeProto?.capabilities?.obd2) {
      if (typeof activeProto.restoreBusConfig === 'function') {
        await activeProto.restoreBusConfig();
      }
    } else {
      for (const cmd of [...getCoreBusRestoreCmds(ctx), 'AT H0', 'AT SH 81 10 F1']) {
        if (!ctx.elm.isConnected || ctx._disconnecting || ctx.isReconnecting) break;
        await ctx.elm.send(cmd, 500);
      }
      if (ctx.m73) ctx.m73._busConfigDirty = false;
    }
  } catch {
    if (ctx.m73) ctx.m73._busConfigDirty = true;
  } finally {
    await ctx.finishBusy(prevPolling);
  }
}
