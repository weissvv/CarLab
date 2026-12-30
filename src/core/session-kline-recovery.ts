/**
 * Восстановление шины K-Line (AT FI, пинг чипа AT I, safety 21 01, освобождение мьютекса busy).
 */

import { getActiveElmOptions, getSpacesAtCommand, resolveElmPollingTiming } from './elm-options';
import { hasStoppedToken } from './protocols/kwp-frame';
import { ItelmaM73Protocol } from './protocols/m73';
import type { SessionInternalContext } from './session-types';
import type { TelemetryData } from './types';

export function getCoreBusRestoreCmds(ctx: SessionInternalContext): string[] {
  const opts = getActiveElmOptions();
  const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
  const useStable = Boolean(activeM73?._useStableSuffixTiming);
  const timing = resolveElmPollingTiming(opts, {
    atCmd: useStable ? 'AT AT 0' : 'AT AT 2',
    stCmd: useStable ? 'AT ST 19' : 'AT ST 10',
    fixedAutoStCmd: 'AT ST 32'
  });
  const spacesCmd = getSpacesAtCommand(opts);
  return ItelmaM73Protocol.CORE_ELM_CMDS.map((cmd) => {
    if (cmd === 'AT AT 2') return timing.atCmd;
    if (cmd === 'AT ST 10') return timing.stCmd;
    if (cmd === 'AT S0') return spacesCmd;
    return cmd;
  });
}

export async function verifyBleChipAlive(ctx: SessionInternalContext): Promise<boolean> {
  if (!ctx.elm?.isConnected || ctx.getVisibilityState() === 'hidden') return true;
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

  const activeProto = ctx.getActiveProtocol();
  const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
  const usesM73Pipe = ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();
  const reinitCfg = activeProto?.getKlineReinitConfig?.() ?? {
    iiaCmd: 'AT IIA 10',
    initHeader: 'AT SH 81 10 F1',
    protocolCode: '5' as const,
    initCmd: 'AT FI' as const,
    radr: '10'
  };
  const protoCode = reinitCfg.protocolCode || '5';
  const isSlowInit = reinitCfg.initCmd === 'AT SI' || protoCode === '4';
  const initLabel = isSlowInit ? 'AT SI' : 'AT FI';
  const radr = reinitCfg.radr || '10';

  if (activeM73) {
    activeM73._regulatorBusActive = false;
    activeM73._busConfigDirty = true;
  }

  try {
    ctx.elm.log(
      'info',
      `Попытка автовосстановления сессии K-Line (${initLabel}, ${attemptLabel})...`
    );
    try {
      await ctx.elm.send('AT AT 0', 500);
      await ctx.elm.send('AT ST 40', 500);
      if (isSlowInit) {
        await ctx.elm.send('AT SW 00', 500);
        await ctx.elm.send(`AT SP ${protoCode}`, 500);
        await ctx.elm.send(reinitCfg.iiaCmd, 500);
      }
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
      await ctx.elm.send(reinitCfg.initHeader, 500);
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
    const elmOpts = getActiveElmOptions();
    const skipAtFi = !elmOpts.bypassKlineInit && Boolean(ctx.elm?.state?.shouldSkipAtFi?.());
    const maxFastFiAttempts = 2;
    for (let fiTry = 1; fiTry <= maxFastFiAttempts; fiTry++) {
      if (shouldAbort()) {
        abortedByBg = ctx.getVisibilityState() === 'hidden';
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      if (isSlowInit) {
        fiResp = await ctx.elm.send('AT SI', 3200);
      } else if (elmOpts.bypassKlineInit) {
        await ctx.elm.send('AT BI', 1000).catch(() => '');
        fiResp = await ctx.elm.send('81', 2000);
      } else if (skipAtFi) {
        fiResp = await ctx.elm.send('81', 2000);
      } else {
        fiResp = await ctx.elm.send('ATFI', 2000);
      }
      if (hasStoppedToken(fiResp) && !shouldAbort()) {
        await ctx.delay(200);
        fiResp = isSlowInit
          ? await ctx.elm.send('AT SI', 3200)
          : elmOpts.bypassKlineInit || skipAtFi
            ? await ctx.elm.send('81', 2000)
            : await ctx.elm.send('ATFI', 2000);
      }
      if (shouldAbort()) {
        abortedByBg = ctx.getVisibilityState() === 'hidden';
        return { fastOk: false, fiResp, data: null, bleDead: false };
      }
      if (ctx.m73.isFastInitResponseOk(fiResp, radr)) {
        fiOk = true;
        break;
      }
      if (fiTry < maxFastFiAttempts) {
        ctx.elm.log(
          'warn',
          `${initLabel} (${attemptLabel}) попытка ${fiTry} не ответила (${fiResp || 'нет ответа'}), восстановление AT SP ${protoCode} / ${reinitCfg.iiaCmd} и повтор через 300мс...`
        );
        await ctx.elm.send(`AT SP ${protoCode}`, 500).catch(() => {});
        await ctx.elm.send(reinitCfg.iiaCmd, 500).catch(() => {});
        await ctx.elm.send(reinitCfg.initHeader, 500).catch(() => {});
        await ctx.delay(300);
      }
    }

    if (fiOk) {
      if (reinitCfg.postInitCmd) {
        await ctx.elm.send(reinitCfg.postInitCmd, 2200).catch(() => '');
      }
      if (usesM73Pipe) {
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
        await ctx.elm.send(activeM73?._headersFallbackActive ? 'AT H1' : 'ATH0', 1000);
        await ctx.elm.send(reinitCfg.initHeader, 800);
        if (activeM73) activeM73._busConfigDirty = false;
        if (shouldAbort()) {
          abortedByBg = ctx.getVisibilityState() === 'hidden';
          return { fastOk: false, fiResp, data: null, bleDead: false };
        }
        const verifyRaw = await activeM73.sendRawFrame('2101');
        const verifyData = activeM73.parseFrame2101(verifyRaw);
        if (verifyData) {
          activeM73._lastFrame2101At = Date.now();
          activeM73.isInitialized = true;
          if (ctx.protocol && ctx.protocol !== (activeM73 as unknown)) {
            ctx.protocol.isInitialized = true;
            ctx.protocol.latestData = activeM73.latestData;
            ctx.protocol._lastFrame2101At = activeM73._lastFrame2101At;
          }
          fastOk = true;
          data = verifyData;
        }
      } else {
        // Для протоколов с postInitCmd (например EMS3132 `10C0` после `AT SI`) не переотправляем `AT SP` через restoreBusConfig(),
        // чтобы не сбросить только что открытую диагностическую сессию; восстанавливаем только polling-тайминги.
        if (reinitCfg.postInitCmd) {
          await ctx.elm.send('AT AT 1', 500).catch(() => {});
          await ctx.elm.send('AT ST 32', 500).catch(() => {});
        } else if (typeof activeProto?.restoreBusConfig === 'function') {
          await activeProto.restoreBusConfig().catch(() => {});
        }
        if (shouldAbort()) {
          abortedByBg = ctx.getVisibilityState() === 'hidden';
          return { fastOk: false, fiResp, data: null, bleDead: false };
        }
        const verifyData =
          typeof activeProto?.pollCycle === 'function'
            ? await activeProto.pollCycle().catch(() => null)
            : null;
        if (verifyData) {
          activeProto.isInitialized = true;
          fastOk = true;
          data = verifyData;
        } else if (await activeProto?.checkEcuAlive().catch(() => false)) {
          activeProto.isInitialized = true;
          fastOk = true;
        }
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
      } else if (usesM73Pipe && activeM73) {
        activeM73._busConfigDirty = true;
        await activeM73.restoreBusConfig().catch(() => {});
      } else if (typeof activeProto?.restoreBusConfig === 'function') {
        await activeProto.restoreBusConfig().catch(() => {});
      }
    }
  }
  return { fastOk, fiResp, data, bleDead };
}

export async function readFresh2101ForSafety(
  ctx: SessionInternalContext,
  { checkRegCancel = false } = {}
): Promise<TelemetryData | null> {
  const usesM73Pipe = ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();
  if (!usesM73Pipe) {
    const activeProto = ctx.getActiveProtocol();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!ctx.elm.isConnected || (checkRegCancel && ctx._cancelRegulatorRequested)) return null;
      try {
        const data = activeProto?.pollCycle ? await activeProto.pollCycle() : null;
        if (data) {
          ctx.logSys(
            'sys',
            `SAFETY_CAN ok attempt=${attempt + 1} rpm=${data.rpm} speed=${data.speed} temp=${data.temp} volt=${data.voltage}`
          );
          return data;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        ctx.logSys('warn', `SAFETY_CAN err attempt=${attempt + 1}: ${msg}`);
      }
      if (
        attempt === 0 &&
        ctx.elm.isConnected &&
        !(checkRegCancel && ctx._cancelRegulatorRequested)
      ) {
        await ctx.delay(100);
      }
    }
    ctx.logSys('err', 'SAFETY_CAN failed after 2 attempts');
    return null;
  }

  const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!ctx.elm.isConnected || (checkRegCancel && ctx._cancelRegulatorRequested)) return null;
    try {
      const data = await activeM73.readConfiguredCycle({ targetFrame: '2101' });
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
    const activeForRelease = ctx.getActiveProtocol();
    const releaseProto =
      activeForRelease?.isInitialized &&
      typeof activeForRelease.releaseActuatorControl === 'function'
        ? activeForRelease
        : ctx.m73?.isInitialized
          ? ctx.m73
          : null;
    if (canTouchBus() && releaseProto?.releaseActuatorControl) {
      for (const id of ids) {
        if (!canTouchBus()) break;
        try {
          const ok = await releaseProto.releaseActuatorControl(id);
          if (ok === false) {
            ctx.elm.log(
              'warn',
              'Возврат управления регулятором не подтверждён ЭБУ (контроллер снимет удержание автоматически по таймауту).'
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
        const usesM73Pipe = ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();
        if (!usesM73Pipe) {
          if (typeof activeProto?.restoreBusConfig === 'function') {
            await activeProto.restoreBusConfig();
          }
        } else {
          const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
          const hdrCmd = activeM73?._headersFallbackActive ? 'AT H1' : 'AT H0';
          const initHeader = activeProto?.getKlineReinitConfig?.()?.initHeader || 'AT SH 81 10 F1';
          let completed = true;
          for (const cmd of [...getCoreBusRestoreCmds(ctx), hdrCmd, initHeader]) {
            if (!canTouchBus()) {
              completed = false;
              break;
            }
            await ctx.elm.send(cmd, 500);
          }
          if (activeM73 && completed) activeM73._busConfigDirty = false;
        }
      } catch {
        const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
        if (activeM73) activeM73._busConfigDirty = true;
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
        const bgSeq = ctx._nativeBgSeq;
        ctx.wakeNativeStream();
        void Promise.resolve(ctx.syncNativeBgConfig()).finally(() => {
          if (
            bgSeq === ctx._nativeBgSeq &&
            ctx.getVisibilityState() === 'hidden' &&
            ctx._nativeBgActive &&
            ctx.nativeBridge
          ) {
            void ctx.nativeBridge.startBackgroundPolling();
          }
        });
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
      ctx.setConnectionStatus('Нет ответа от автомобиля (проверьте зажигание)', 'warn');
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ctx.elm.log('warn', `Не удалось переинициализировать ЭБУ после команды терминала: ${msg}`);
    if (ctx.elm.isConnected && !ctx._disconnecting && !ctx.isReconnecting) {
      ctx.setConnectionStatus('Нет ответа от автомобиля (проверьте зажигание)', 'warn');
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
    const usesM73Pipe = ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();
    if (!usesM73Pipe) {
      if (typeof activeProto?.restoreBusConfig === 'function') {
        await activeProto.restoreBusConfig();
      }
    } else {
      const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
      const hdrCmd = activeM73?._headersFallbackActive ? 'AT H1' : 'AT H0';
      const initHeader = activeProto?.getKlineReinitConfig?.()?.initHeader || 'AT SH 81 10 F1';
      let completed = true;
      for (const cmd of [...getCoreBusRestoreCmds(ctx), hdrCmd, initHeader]) {
        if (!ctx.elm.isConnected || ctx._disconnecting || ctx.isReconnecting) {
          completed = false;
          break;
        }
        await ctx.elm.send(cmd, 500);
      }
      if (activeM73 && completed) activeM73._busConfigDirty = false;
    }
  } catch {
    const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
    if (activeM73) activeM73._busConfigDirty = true;
  } finally {
    await ctx.finishBusy(prevPolling);
  }
}
