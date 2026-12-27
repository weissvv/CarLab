/**
 * Нативный фоновый поллинг (arm/config + импорт кадров при возврате из фона).
 */

import { TripLogger, type TripTuple } from '../storage/trip-logger';
import { getActiveElmOptions, getSpacesAtCommand, resolveElmPollingTiming } from './elm-options';
import type { ItelmaM73Protocol } from './protocols/m73';
import type { NativeBgStopResult, SessionInternalContext } from './session-types';

function resolveActiveM73Protocol(ctx: SessionInternalContext): ItelmaM73Protocol | null {
  const proto = ctx.protocol;
  if (!proto) return null;
  if (proto === (ctx.m73 as unknown as SessionInternalContext['protocol'])) {
    return ctx.m73;
  }
  if (typeof proto.getActiveM73Delegate === 'function') {
    return proto.getActiveM73Delegate();
  }
  return null;
}

export function shouldArmNativeBg(ctx: SessionInternalContext): boolean {
  const isBleTransport = !ctx.elm?.transportType || ctx.elm.transportType === 'ble';
  const activeM73 = resolveActiveM73Protocol(ctx);
  if (getActiveElmOptions().interCommandDelayMs > 0) return false;
  return Boolean(
    ctx.isNativeApp &&
      ctx.nativeBridge &&
      ctx.elm?.isConnected &&
      isBleTransport &&
      (ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode()) &&
      activeM73?.isInitialized &&
      !activeM73._headersFallbackActive &&
      !ctx.userExplicitDisconnect &&
      !ctx._disconnecting &&
      !ctx._resettingEcu &&
      !ctx.isReconnecting &&
      !ctx.isActuatorBusy &&
      !ctx._terminalDirtySession &&
      (ctx.logger?.isRecording || ctx.currentTab === 'tab-dashboard')
  );
}

export function syncNativeBgConfig(ctx: SessionInternalContext): Promise<void> {
  if (!ctx.isNativeApp || !ctx.nativeBridge) return Promise.resolve();
  const armed = shouldArmNativeBg(ctx);
  const activeM73 = resolveActiveM73Protocol(ctx) || ctx.m73;
  const pollCmd = activeM73?.singleFrameSuffixSupported === false ? '2101' : '21011';
  const activeRegulatorId = ctx.activeRegulator?.idHex ? ctx.activeRegulator.idHex : '';
  const useStableSuffixTiming = Boolean(activeM73?._useStableSuffixTiming);
  const elmOpts = getActiveElmOptions();
  const timing = resolveElmPollingTiming(elmOpts, {
    atCmd: useStableSuffixTiming ? 'AT AT 0' : 'AT AT 2',
    stCmd: useStableSuffixTiming ? 'AT ST 19' : 'AT ST 10',
    fixedAutoStCmd: 'AT ST 32'
  });
  const atCmd = timing.atCmd;
  const stCmd = timing.stCmd;
  const spacesCmd = getSpacesAtCommand(elmOpts);
  return ctx.nativeBridge.configureBackgroundPolling({
    armed,
    pollCmd,
    expectedHeader: '6101',
    minHexLen: 130,
    activeRegulatorId,
    tripId: ctx.logger?.isRecording && ctx.logger.currentTripId ? ctx.logger.currentTripId : 0,
    tripStartedAt:
      ctx.logger?.isRecording && ctx.logger.startWallTime ? ctx.logger.startWallTime : 0,
    audioKeepAlive: Boolean(ctx._nativeBgAudioEnabled),
    useStableSuffixTiming,
    releaseCommands: activeRegulatorId ? ['AT AT 0', 'AT ST 40', 'AT SH 83 10 F1', '30{id}00'] : [],
    reinitCommands: [
      'AT AT 0',
      'AT ST 40',
      'AT SH 81 10 F1',
      ...(elmOpts.bypassKlineInit
        ? ['AT BI', '81']
        : ctx.elm?.state?.shouldSkipAtFi?.()
          ? ['81']
          : ['ATFI']),
      'AT E0',
      'AT L0',
      'AT AL',
      atCmd,
      spacesCmd,
      'AT SW 00',
      stCmd,
      'AT H0',
      'AT SH 81 10 F1'
    ],
    restoreBusCommands: ['AT SH 81 10 F1', atCmd, stCmd]
  });
}

const BG_LOG_PAGE_SIZE = 4000;

export async function resumeFromNativeBackground(ctx: SessionInternalContext): Promise<void> {
  if (!ctx.nativeBridge) return;
  let shouldTriggerReconnect = false;
  let stopSucceeded = false;
  ctx._nativeBgPendingResume = false;

  try {
    const res = (await ctx.nativeBridge.stopBackgroundPolling({
      maxInlineFrames: BG_LOG_PAGE_SIZE
    })) as NativeBgStopResult | null;
    stopSucceeded = true;
    if (!res) return;

    const events = Array.isArray(res.events) ? res.events : [];
    for (const ev of events) {
      if (ev?.msg) {
        const evMeta =
          ev.timestampMs && Number.isFinite(Number(ev.timestampMs))
            ? { ts: Number(ev.timestampMs) }
            : null;
        ctx.logSys(ev.level || 'info', `[BG] ${ev.msg}`, evMeta);
      }
    }

    if (
      res.releasedRegulatorId &&
      ctx.activeRegulator &&
      ctx.activeRegulator.idHex === res.releasedRegulatorId
    ) {
      ctx.clearActiveRegulatorLocal();
    }
    const activeM73 = resolveActiveM73Protocol(ctx) || ctx.m73;
    if (res.busDirty && activeM73) {
      activeM73._busConfigDirty = true;
    }

    const initialFrames = Array.isArray(res.frames) ? res.frames : [];
    let totalProcessedFrames = 0;
    let importedCount = 0;
    const parseState: { lastParsed: import('./types').TelemetryData | null } = { lastParsed: null };
    let lastImportedTs = 0;
    let checkpointSavedOk = true;
    let allPagesLoaded = true;
    let hasUnimportedTripFrames = false;
    let hitMaxRecords = false;
    let skippedOlderTripFrames = 0;
    const maxTripRecords = TripLogger.MAX_RECORDS || 45000;
    const targetTripId = ctx.logger ? ctx.logger.currentTripId : null;
    const targetRecords = ctx.logger ? ctx.logger.records : null;
    const tripIdMatches = !(
      ctx.logger?.isRecording &&
      Number(res.tripId) > 0 &&
      targetTripId &&
      Number(res.tripId) !== Number(targetTripId)
    );

    if (initialFrames.length > 0 && activeM73) {
      if (
        tripIdMatches &&
        ctx.logger?.isRecording &&
        !ctx.logger.startWallTime &&
        Number(res.tripStartedAt) > 0
      ) {
        ctx.logger.startWallTime = Number(res.tripStartedAt);
      }
      let lastExistingSec =
        tripIdMatches && ctx.logger?.isRecording && ctx.logger.records.length > 0
          ? Number((ctx.logger.records[ctx.logger.records.length - 1] as TripTuple)[0])
          : -1;
      if (!Number.isFinite(lastExistingSec)) lastExistingSec = -1;

      const processBatch = async (batchFrames: typeof initialFrames): Promise<void> => {
        for (let fi = 0; fi < batchFrames.length; fi++) {
          const fr = batchFrames[fi];
          if (!fr?.hex) continue;
          totalProcessedFrames++;
          const parsed = activeM73.parseFrame2101(fr.hex, null, { stateless: true });
          if (!parsed) continue;
          parseState.lastParsed = parsed;
          if (fr.timestampMs) {
            activeM73._lastFrame2101At = Math.max(activeM73._lastFrame2101At || 0, fr.timestampMs);
            if (ctx.protocol && ctx.protocol !== (activeM73 as unknown)) {
              ctx.protocol._lastFrame2101At = activeM73._lastFrame2101At;
            }
          }
          if (parsed.rpm > (ctx.peakRpm || 0)) {
            ctx.peakRpm = parsed.rpm;
            ctx.callbacks.onPeakRpmChanged?.(ctx.peakRpm);
          }
          const sameActiveTrip = Boolean(
            tripIdMatches &&
              ctx.logger?.isRecording &&
              ctx.logger.records === targetRecords &&
              ctx.logger.currentTripId === targetTripId
          );
          if (sameActiveTrip) {
            if (ctx.logger.records.length >= maxTripRecords) {
              hitMaxRecords = true;
              continue;
            }
            const startMs = ctx.logger.startWallTime || fr.timestampMs || Date.now();
            const ts = fr.timestampMs || startMs;
            const relSec = Math.max(0, ts - startMs) / 1000;
            if (relSec <= lastExistingSec + 0.0005) {
              if (Number(res.tripId) > 0) skippedOlderTripFrames++;
              continue;
            }
            lastExistingSec = relSec;
            lastImportedTs = Math.max(lastImportedTs, ts);
            const prevLen = ctx.logger.records.length;
            ctx.logger.addPoint(
              parsed as unknown as import('../storage/trip-logger').TripTelemetryParams,
              {
                timestampMs: ts,
                intervalMs: fr.rttMs,
                skipCadence: true,
                skipCheckpoint: true
              }
            );
            if (ctx.logger.records.length > prevLen) {
              importedCount++;
              if (ctx.logger.records.length >= maxTripRecords) {
                hitMaxRecords = true;
              }
            }
          } else if (Number(res.tripId) > 0 && !hitMaxRecords) {
            hasUnimportedTripFrames = true;
          }
          if (batchFrames.length > 500 && (fi + 1) % 400 === 0) {
            await ctx.delay(0);
          }
        }
      };

      await processBatch(initialFrames);

      // Постраничная догрузка оставшихся кадров длинной фоновой сессии без единого 15 МБ JSON-моста
      let hasMore = Boolean(res.hasMore && res.sessionFile);
      let nextOffset =
        typeof res.nextOffset === 'number' && res.nextOffset > 0
          ? res.nextOffset
          : initialFrames.length;
      const maxPages = Math.ceil(maxTripRecords / BG_LOG_PAGE_SIZE) + 2;
      let pageCount = 0;
      while (hasMore && res.sessionFile && pageCount < maxPages) {
        pageCount++;
        let page: NativeBgStopResult | null = null;
        try {
          page = (await ctx.nativeBridge.getPendingBackgroundLog({
            sessionFile: res.sessionFile,
            offset: nextOffset,
            limit: BG_LOG_PAGE_SIZE
          })) as NativeBgStopResult | null;
        } catch {
          allPagesLoaded = false;
          checkpointSavedOk = false;
          break;
        }
        const pageFrames = Array.isArray(page?.frames) ? page.frames : [];
        if (pageFrames.length === 0) {
          if (page?.hasMore) {
            allPagesLoaded = false;
          } else {
            hasMore = false;
          }
          break;
        }
        await processBatch(pageFrames);
        const reportedNext =
          typeof page?.nextOffset === 'number' && page.nextOffset > nextOffset
            ? page.nextOffset
            : nextOffset + pageFrames.length;
        if (page?.hasMore && reportedNext <= nextOffset) {
          allPagesLoaded = false;
          break;
        }
        hasMore = Boolean(page?.hasMore) && reportedNext > nextOffset;
        nextOffset = reportedNext;
      }
      if (hasMore) {
        allPagesLoaded = false;
      }

      const finalParsed = parseState.lastParsed;
      if (finalParsed) {
        if (activeM73.latestData?.adc && !finalParsed.adc) {
          finalParsed.adc = activeM73.latestData.adc;
        }
        activeM73.latestData = finalParsed;
        if (ctx.protocol && ctx.protocol !== (activeM73 as unknown)) {
          ctx.protocol.latestData = finalParsed;
          ctx.protocol._lastFrame2101At = activeM73._lastFrame2101At;
        }
        try {
          ctx.dispatchDashboardFrame(finalParsed);
        } catch {
          // ignore UI dispatch error on resume
        }
      }

      const stillSameTrip = Boolean(
        ctx.logger?.isRecording &&
          ctx.logger.records === targetRecords &&
          ctx.logger.currentTripId === targetTripId
      );
      if (importedCount > 0 && stillSameTrip) {
        if (lastImportedTs > 0 && Date.now() - lastImportedTs < 2500) {
          const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
          ctx.logger.lastFrameTime = perfNow - Math.max(0, Date.now() - lastImportedTs);
        }
        checkpointSavedOk = false;
        try {
          const saved = await ctx.logger.saveCheckpoint(ctx.peakRpm || 0);
          if (saved) {
            checkpointSavedOk = true;
            ctx.lastAutoSavedTrip = saved;
            ctx.callbacks.onRefreshHistoryCount?.();
          }
        } catch {
          // keep checkpointSavedOk = false to preserve jsonl backup
        }
      }
    }

    if (!allPagesLoaded) {
      checkpointSavedOk = false;
      ctx.logSys(
        'warn',
        `NATIVE_BG_PRESERVED_INCOMPLETE_PAGES file=${res.sessionFile || ''} frames=${totalProcessedFrames}`
      );
    }

    if (hasUnimportedTripFrames) {
      checkpointSavedOk = false;
      ctx.logSys(
        'warn',
        `NATIVE_BG_PRESERVED_FILE file=${res.sessionFile || ''} frames=${totalProcessedFrames} rec=${ctx.logger?.isRecording ? 1 : 0}`
      );
    } else if (
      skippedOlderTripFrames > 0 &&
      importedCount === 0 &&
      !hitMaxRecords &&
      Number(res.tripId) > 0
    ) {
      ctx.logSys(
        'warn',
        `NATIVE_BG_SKIPPED_OLDER frames=${skippedOlderTripFrames} file=${res.sessionFile || ''}`
      );
    }

    if (res.sessionFile && checkpointSavedOk && allPagesLoaded) {
      await ctx.nativeBridge.clearPendingBackgroundLog(res.sessionFile);
    }
    if (importedCount > 0) {
      ctx.logSys('sys', `NATIVE_BG_IMPORTED frames=${importedCount} peakRpm=${ctx.peakRpm}`);
    }

    const transportAlive =
      res.transportConnected !== undefined ? res.transportConnected : res.bleConnected;
    if (transportAlive === false && ctx.shouldBeConnected) {
      ctx.elm.isConnected = false;
      if (ctx.elm.device?.gatt) {
        ctx.elm.device.gatt.connected = false;
      }
      if (
        ctx.getVisibilityState() === 'visible' &&
        !ctx.isReconnecting &&
        !ctx.connecting &&
        !ctx.userExplicitDisconnect
      ) {
        shouldTriggerReconnect = true;
      } else {
        ctx.needsReconnectOnVisible = true;
      }
    } else if (
      (ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode()) &&
      activeM73?._busConfigDirty &&
      ctx.elm.isConnected &&
      !ctx.activeRegulator &&
      !ctx.isActuatorBusy &&
      !ctx._terminalDirtySession
    ) {
      await activeM73.restoreBusConfig().catch(() => {});
    }
    ctx.syncNativeBgConfig();
  } catch (e) {
    if (!stopSucceeded) {
      ctx._nativeBgPendingResume = true;
    }
    const msg = e instanceof Error ? e.message : String(e);
    ctx.logSys('err', `NATIVE_BG_RESUME_ERR ${msg}`);
  } finally {
    ctx._nativeBgActive = false;
    ctx.wakeBgPause();
  }

  if (
    shouldTriggerReconnect &&
    ctx.shouldBeConnected &&
    !ctx.isReconnecting &&
    !ctx.userExplicitDisconnect
  ) {
    ctx.performSilentReconnect().catch(() => {});
  }
}
