/**
 * Основной цикл опроса ЭБУ (`runPollLoop`) + оценка передачи КПП и расхода топлива.
 */

import { canUseNativeStream } from './session-native-stream';
import {
  classifyPollErrorFromRaw,
  handlePollLoopError,
  type PollError,
  type PollLoopMutableState
} from './session-poll-recovery';
import type { SessionInternalContext } from './session-types';
import type { TelemetryData } from './types';

export function estimateGear(rpm: number, speed: number): string {
  if (speed < 5 || rpm < 700) return 'нейтраль';
  const ratio = rpm / speed;
  if (ratio > 175 || ratio < 21) return 'нейтраль';
  if (ratio > 95) return '1';
  if (ratio > 58) return '2';
  if (ratio > 40) return '3';
  if (ratio > 28.5) return '4';
  return '5';
}

export interface GenericTripFuelTracker {
  lastTs: number;
  distKm: number;
  liters: number;
}

export function updateGenericTripFuel(tracker: GenericTripFuelTracker, data: TelemetryData): void {
  const nowMs = Date.now();
  const fuelLph =
    Number.isFinite(Number(data.fuelRate)) && Number(data.fuelRate) >= 0
      ? Number(data.fuelRate)
      : 0;
  const spd =
    Number.isFinite(Number(data.speed)) && Number(data.speed) >= 0 ? Number(data.speed) : 0;
  data.fuelInst100 =
    spd >= 3 && fuelLph > 0 ? Math.round(Math.min(99.9, (fuelLph / spd) * 100) * 10) / 10 : 0;
  if (tracker.lastTs > 0) {
    const dtSec = (nowMs - tracker.lastTs) / 1000;
    if (dtSec > 0 && dtSec <= 5.0) {
      tracker.distKm += (spd / 3600) * dtSec;
      tracker.liters += (fuelLph / 3600) * dtSec;
    }
  }
  tracker.lastTs = nowMs;
  data.tripDistanceKm = tracker.distKm;
  data.tripFuelLiters = tracker.liters;
  data.fuelAvg100 =
    tracker.distKm >= 0.05
      ? Math.round(Math.min(99.9, (tracker.liters / tracker.distKm) * 100) * 10) / 10
      : 0;
}

export async function runPollLoop(ctx: SessionInternalContext): Promise<void> {
  const pollConnectSeq = ctx._connectSeq;
  const state: PollLoopMutableState = {
    failures: 0,
    recoveryAttempts: 0,
    nextRecoveryAt: 0,
    lastTesterPresent: Date.now(),
    bgPaused: false,
    healthyBeforeBg: false,
    zombieReconnectNeeded: false,
    busWatchdogStartedAt: 0,
    busWatchdogFailures: 0
  };
  let adcTick = 0;
  let regSafetyTick = 0;
  let lastPollTab = ctx.currentTab;
  let prefetched: { target: '2101' | '2103'; promise: Promise<string> } | null = null;

  const drainPrefetched = async (): Promise<void> => {
    if (!prefetched) return;
    const pending = prefetched.promise;
    prefetched = null;
    try {
      await pending;
    } catch {
      // ignore drained prefetch rejection
    }
  };

  const getActiveM73 = () => ctx.protocol?._m73Delegate || ctx.m73;
  const getActiveRegulatorProto = () => {
    const active = ctx.getActiveProtocol();
    if (active?.capabilities?.regulators && typeof active.setActuatorSetpoint === 'function') {
      return active;
    }
    return getActiveM73();
  };

  const usesM73Pipeline = (): boolean =>
    ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();

  const getConnectedStatus = (): string =>
    ctx.getConnectedStatusText
      ? ctx.getConnectedStatusText()
      : ctx.isObd2Mode()
        ? `Подключено (${ctx.activeProfile.shortBadge || 'OBD-II'})`
        : 'Подключено к ЭБУ';

  const getKeepAliveLabel = (): string =>
    ctx.getKeepAliveLabel ? ctx.getKeepAliveLabel() : ctx.isObd2Mode() ? '01 00' : '3E';

  const syncSuffixIfReady = (): void => {
    const m73 = getActiveM73();
    if (
      ctx.isNativeApp &&
      usesM73Pipeline() &&
      m73 &&
      m73.singleFrameSuffixSupported !== null &&
      ctx._lastSyncedNativeSuffix !== m73.singleFrameSuffixSupported
    ) {
      ctx._lastSyncedNativeSuffix = m73.singleFrameSuffixSupported;
      ctx._nativeSuffixSynced = true;
      ctx.syncNativeBgConfig();
    }
  };

  const markRecoveredIfNeeded = (via?: string): void => {
    ctx.setLinkHealth('ok');
    if (state.failures >= 2 || ctx._transientStatusActive) {
      ctx._transientStatusActive = false;
      if (state.failures >= 2) {
        ctx.logSys(
          'sys',
          `POLL_RECOVERED after=${state.failures} tab=${ctx.currentTab}${via ? ` via=${via}` : ''}`
        );
      }
      ctx.setConnectionStatus(getConnectedStatus(), 'normal');
      ctx.callbacks.onConnectionPhase?.('connected', ctx.elm.transportType);
    }
  };

  const resetHealthyCounters = (): void => {
    state.failures = 0;
    state.recoveryAttempts = 0;
    state.nextRecoveryAt = 0;
    state.busWatchdogStartedAt = 0;
    state.busWatchdogFailures = 0;
    ctx._resumeBgRecoveryPending = false;
    state.healthyBeforeBg = false;
    state.lastTesterPresent = Date.now();
    ctx.setLinkHealth('ok');
  };

  // При старте сессии сбрасываем счётчики прореживания, чтобы все каналы опросились в первом цикле
  if (!usesM73Pipeline()) {
    ctx.protocol?.resetPollScheduler?.();
  }

  try {
    while (ctx.isPolling && ctx.elm.isConnected) {
      if (ctx._nativeResumePromise) {
        try {
          await ctx._nativeResumePromise;
        } catch {
          // ignore resume error
        }
        if (!ctx.isPolling || !ctx.elm.isConnected) break;
      } else if (
        ctx.isNativeApp &&
        ctx.nativeBridge &&
        ctx._nativeBgPendingResume &&
        ctx.getVisibilityState() === 'visible'
      ) {
        try {
          await ctx.triggerNativeForegroundResume();
        } catch {
          // ignore resume error
        }
        if (!ctx.isPolling || !ctx.elm.isConnected) break;
      }

      if (ctx.getVisibilityState() === 'hidden' || ctx._nativeBgActive) {
        if (!state.bgPaused) {
          state.bgPaused = true;
          state.healthyBeforeBg = state.failures === 0;
          if (!ctx._hiddenAt) ctx._hiddenAt = Date.now();
          ctx.logSys(
            'sys',
            `POLL_PAUSED_BG tab=${ctx.currentTab} failures=${state.failures} nativeBg=${ctx._nativeBgActive ? 1 : 0}`
          );
          if (prefetched) await drainPrefetched();
          if (typeof ctx.logger?.resetCadence === 'function') ctx.logger.resetCadence();
        }
        if (ctx._nativeBgActive) ctx._pollWasInNativeBg = true;
        await ctx.waitWhileHidden();
        continue;
      }

      if (state.bgPaused) {
        state.bgPaused = false;
        const wasNativeBg = Boolean(ctx._pollWasInNativeBg || ctx._nativeBgActive);
        ctx._pollWasInNativeBg = false;
        if (
          !ctx._resumeBgRecoveryPending &&
          !wasNativeBg &&
          ctx.shouldBeConnected &&
          ctx._hiddenAt &&
          Date.now() - ctx._hiddenAt >= 3500
        ) {
          ctx._resumeBgRecoveryPending = true;
        }
        ctx.logSys(
          'sys',
          `POLL_RESUMED_BG tab=${ctx.currentTab} fastCheck=${ctx._resumeBgRecoveryPending && state.failures === 0 ? 1 : 0} nativeBg=${wasNativeBg ? 1 : 0}`
        );
        const m73Resume = getActiveM73();
        if (
          m73Resume &&
          (m73Resume._busConfigDirty || m73Resume._regulatorBusActive) &&
          !ctx.activeRegulator
        ) {
          await m73Resume.restoreBusConfig();
        }
        if (!usesM73Pipeline()) {
          ctx.protocol?.resetPollScheduler?.();
        }
      }

      if (ctx._needsAtSt10Restore && ctx.getVisibilityState() !== 'hidden') {
        const m73Restore = getActiveM73();
        if (m73Restore) {
          m73Restore._busConfigDirty = true;
          if (await m73Restore.restoreBusConfig()) {
            ctx._needsAtSt10Restore = false;
          }
        } else {
          ctx._needsAtSt10Restore = false;
        }
      }

      try {
        if (ctx.currentTab !== 'tab-adc') adcTick = 0;
        if (ctx.currentTab !== 'tab-actuators' || !ctx.activeRegulator) regSafetyTick = 0;
        if (
          ctx.currentTab === 'tab-dashboard' &&
          lastPollTab !== 'tab-dashboard' &&
          !usesM73Pipeline()
        ) {
          ctx.protocol?.resetPollScheduler?.();
        }
        lastPollTab = ctx.currentTab;

        if (
          ctx.currentTab === 'tab-dtc' ||
          ctx.currentTab === 'tab-actuators' ||
          ctx.currentTab === 'tab-terminal'
        ) {
          if (prefetched) await drainPrefetched();
          if (ctx.currentTab === 'tab-actuators' && ctx.activeRegulator) {
            if (ctx._forceRegulatorSend || Date.now() - state.lastTesterPresent > 650) {
              ctx._forceRegulatorSend = false;
              if (ctx.activeRegulator) {
                const regProto = getActiveRegulatorProto();
                const activeProtoForGuard = ctx.getActiveProtocol();
                const isCanUdsReg = Boolean(
                  activeProtoForGuard?.nativeUdsActive ||
                    activeProtoForGuard?._canDelegate?.nativeUdsActive
                );
                let canForceSafetyRead = false;
                if (isCanUdsReg && regSafetyTick >= 3) {
                  regSafetyTick = 0;
                  canForceSafetyRead = true;
                } else if (!isCanUdsReg && regSafetyTick >= 3) {
                  regSafetyTick = 0;
                  let fresh: TelemetryData | null = null;
                  try {
                    if (usesM73Pipeline()) {
                      const activeM73Guard = getActiveM73();
                      fresh = await activeM73Guard.pollCycle();
                      if (fresh && ctx.protocol && ctx.protocol !== (activeM73Guard as unknown)) {
                        ctx.protocol.latestData = activeM73Guard.latestData;
                        ctx.protocol._lastFrame2101At = activeM73Guard._lastFrame2101At;
                      }
                    } else if (typeof regProto.pollCycle === 'function') {
                      fresh = await regProto.pollCycle();
                    }
                  } catch (safetyErr) {
                    const sErr = safetyErr as PollError | null;
                    if (sErr?.isBgHandoff || sErr?.isSecurityAccessDenied) {
                      throw safetyErr;
                    }
                    fresh = null;
                  }
                  if (
                    !ctx.activeRegulator ||
                    ctx._cancelRegulatorRequested ||
                    !ctx.isPolling ||
                    !ctx.elm.isConnected
                  ) {
                    await ctx.delay(120);
                    continue;
                  }
                  if (!fresh || !Number.isFinite(fresh.speed) || fresh.speed > 0) {
                    const failedReg = ctx.activeRegulator;
                    ctx._regHoldFailCount = 0;
                    ctx.activeRegulator = null;
                    ctx.callbacks.onActiveRegulatorSync?.(null);
                    try {
                      await regProto.releaseActuatorControl?.(failedReg.idHex);
                    } catch {
                      // ignore release error
                    }
                    void ctx.syncNativeBgConfig();
                    const reason =
                      fresh && Number.isFinite(fresh.speed) && fresh.speed > 0
                        ? `Автомобиль начал движение (${fresh.speed} км/ч) — ручное управление отключено`
                        : 'Не удалось подтвердить, что автомобиль стоит — ручное управление отключено';
                    ctx.elm.log('warn', reason);
                    ctx.callbacks.showToast?.(reason, 4000);
                    void ctx.saveRawLogSnapshot('reg_moving_guard', { minIntervalMs: 20000 });
                    state.lastTesterPresent = Date.now();
                    await ctx.delay(120);
                    continue;
                  }
                }
                try {
                  const sent = regProto.setActuatorSetpoint
                    ? await regProto.setActuatorSetpoint(
                        ctx.activeRegulator.idHex,
                        ctx.activeRegulator.rawByte,
                        {
                          keepBusConfig: true,
                          ...(canForceSafetyRead ? { forceSafetyRead: true } : {}),
                          isCancelled: () =>
                            !ctx.activeRegulator ||
                            ctx._cancelRegulatorRequested ||
                            !ctx.isPolling ||
                            !ctx.elm.isConnected
                        }
                      )
                    : false;
                  if (sent === false) {
                    await ctx.delay(120);
                    continue;
                  }
                  regSafetyTick++;
                  ctx._regHoldFailCount = 0;
                  markRecoveredIfNeeded();
                  resetHealthyCounters();
                } catch (e) {
                  state.lastTesterPresent = Date.now();
                  const msg = e instanceof Error ? e.message : String(e || '');
                  const isSafetyReject = /в движении|0 об\/мин|проверить скорость/i.test(msg);
                  const isExplicitReject = /7F/i.test(msg) || isSafetyReject;
                  ctx._regHoldFailCount = (ctx._regHoldFailCount || 0) + 1;
                  if (ctx.activeRegulator && (isExplicitReject || ctx._regHoldFailCount >= 2)) {
                    const failedReg = ctx.activeRegulator;
                    ctx._regHoldFailCount = 0;
                    ctx.activeRegulator = null;
                    ctx.callbacks.onActiveRegulatorSync?.(null);
                    try {
                      await regProto.releaseActuatorControl?.(failedReg.idHex);
                    } catch {
                      // ignore release error
                    }
                    void ctx.syncNativeBgConfig();
                    const warnMsg = isSafetyReject
                      ? `${msg} Ручное управление отключено.`
                      : `Автомобиль прекратил удержание настройки: ${msg}`;
                    ctx.elm.log('warn', warnMsg);
                    if (isSafetyReject) {
                      ctx.callbacks.showToast?.(warnMsg, 4000);
                    }
                    void ctx.saveRawLogSnapshot(
                      isSafetyReject ? 'reg_moving_guard' : 'reg_hold_fail',
                      { minIntervalMs: 20000 }
                    );
                  } else if (ctx.activeRegulator) {
                    ctx.elm.log(
                      'warn',
                      `Краткий сбой удержания регулятора, повтор на следующем такте: ${msg}`
                    );
                  }
                }
              }
            }
          } else if (
            !(
              ctx.currentTab === 'tab-terminal' &&
              (ctx._terminalDirtySession || ctx._terminalNeedsFullReinit)
            ) &&
            Date.now() -
              (ctx.currentTab === 'tab-terminal'
                ? Math.max(state.lastTesterPresent, ctx._lastManualTerminalAt || 0)
                : state.lastTesterPresent) >
              1800
          ) {
            let alive = false;
            try {
              alive = await ctx.getActiveProtocol().checkEcuAlive();
            } catch (keepAliveErr) {
              const kaErr = keepAliveErr as PollError | null;
              if (kaErr?.isBgHandoff || kaErr?.isSecurityAccessDenied) {
                throw keepAliveErr;
              }
              alive = false;
            }
            if (!alive) {
              state.lastTesterPresent = Date.now() - 1100;
              const keepAliveCmd = getKeepAliveLabel();
              throw new Error(
                ctx.isObd2Mode()
                  ? `Нет ответа ЭБУ на OBD-II keep-alive (${keepAliveCmd})`
                  : `Нет ответа ЭБУ на TesterPresent (${keepAliveCmd})`
              );
            }
            markRecoveredIfNeeded();
            const curProto = ctx.getActiveProtocol();
            if (curProto && !ctx.connecting && !ctx.isReconnecting) curProto.isInitialized = true;
            syncSuffixIfReady();
            resetHealthyCounters();
          }
          await ctx.delay(120);
          continue;
        }

        if (canUseNativeStream(ctx)) {
          await drainPrefetched();
          const streamRes = await ctx.runNativeStreamSession(ctx.currentTab, () => {
            markRecoveredIfNeeded();
            const activeM73 = getActiveM73();
            if (activeM73 && !ctx.connecting && !ctx.isReconnecting) {
              activeM73.isInitialized = true;
            }
            syncSuffixIfReady();
            resetHealthyCounters();
          });
          if (streamRes?.unsupported) {
            ctx._nativeStreamUnsupported = true;
            ctx.logSys('warn', 'NATIVE_STREAM_UNSUPPORTED: fallback to JS poll loop');
            continue;
          }
          if (streamRes?.error) {
            const ev = streamRes.error;
            const streamErr: PollError = new Error(
              typeof ev.message === 'string' ? ev.message : 'Ошибка потокового опроса'
            );
            const rawStr = String(ev.rawResponse || '');
            if (ev.code === 'BG_HANDOFF') streamErr.isBgHandoff = true;
            classifyPollErrorFromRaw(rawStr, streamErr);
            throw streamErr;
          }
          continue;
        }

        if (!usesM73Pipeline()) {
          await drainPrefetched();
          if (ctx.currentTab === 'tab-dashboard') {
            const activeSensorIds = ctx.getActiveObdSensorIds();
            const data = ctx.protocol.pollCycle
              ? await ctx.protocol.pollCycle(activeSensorIds)
              : null;
            if (data) {
              try {
                ctx.dispatchDashboardFrame(data);
              } catch (uiErr) {
                const msg = uiErr instanceof Error ? uiErr.message : String(uiErr);
                ctx.logSys('err', `UI_DASHBOARD_ERROR: ${msg}`);
              }
              try {
                ctx.logger.addPoint(
                  data as unknown as import('../storage/trip-logger').TripTelemetryParams
                );
              } catch (logErr) {
                const msg = logErr instanceof Error ? logErr.message : String(logErr);
                ctx.logSys('err', `LOGGER_ADD_POINT_ERROR: ${msg}`);
              }
            } else {
              const emptyErr: PollError = new Error(
                ctx.isObd2Mode() ? 'Пустой цикл опроса OBD-II' : 'Пустой цикл опроса ЭБУ'
              );
              emptyErr.isNoDataFail = true;
              throw emptyErr;
            }
          } else if (
            ctx.currentTab === 'tab-adc' &&
            ctx.protocol.capabilities?.adc &&
            typeof ctx.protocol.pollAdcCycle === 'function'
          ) {
            const adcData = await ctx.protocol.pollAdcCycle();
            if (adcData) {
              try {
                ctx.dispatchAdcFrame(adcData);
              } catch (uiErr) {
                const msg = uiErr instanceof Error ? uiErr.message : String(uiErr);
                ctx.logSys('err', `UI_ADC_ERROR: ${msg}`);
              }
              try {
                ctx.logger.updateCadenceOnly();
              } catch (logErr) {
                const msg = logErr instanceof Error ? logErr.message : String(logErr);
                ctx.logSys('err', `LOGGER_CADENCE_ERROR: ${msg}`);
              }
            } else {
              const emptyErr: PollError = new Error(
                ctx.protocol._canDelegate?.nativeUdsActive
                  ? 'Пустой кадр АЦП CAN (22 00 03)'
                  : 'Пустой кадр АЦП'
              );
              emptyErr.isNoDataFail = true;
              throw emptyErr;
            }
          } else {
            if (Date.now() - state.lastTesterPresent > 1800) {
              let alive = false;
              try {
                alive = await ctx.protocol.checkEcuAlive();
              } catch (keepAliveErr) {
                const kaErr = keepAliveErr as PollError | null;
                if (kaErr?.isBgHandoff || kaErr?.isSecurityAccessDenied) {
                  throw keepAliveErr;
                }
                alive = false;
              }
              if (!alive) {
                const keepAliveCmd = getKeepAliveLabel();
                throw new Error(
                  ctx.isObd2Mode()
                    ? `Нет ответа ЭБУ на OBD-II keep-alive (${keepAliveCmd})`
                    : `Нет ответа ЭБУ на TesterPresent (${keepAliveCmd})`
                );
              }
              state.lastTesterPresent = Date.now();
            }
            await ctx.delay(150);
            continue;
          }
        } else if (ctx.currentTab === 'tab-dashboard') {
          const m73Dash = getActiveM73();
          let raw1: string;
          if (prefetched && prefetched.target === '2101') {
            const p = prefetched.promise;
            prefetched = null;
            raw1 = await p;
          } else {
            await drainPrefetched();
            raw1 = await m73Dash.sendRawFrame('2101');
          }

          const clean1 = m73Dash.cleanRawHex(raw1);
          if (
            ctx.isPolling &&
            ctx.elm.isConnected &&
            !ctx.isActuatorBusy &&
            ctx.getVisibilityState() !== 'hidden' &&
            ctx.currentTab === 'tab-dashboard' &&
            m73Dash.isRawFrameValidForPipeline('2101', clean1, true)
          ) {
            const nextPromise = m73Dash.sendRawFrame('2101');
            nextPromise.catch(() => {});
            prefetched = { target: '2101', promise: nextPromise };
          }

          const data = await m73Dash.commitRawFrame('2101', raw1, clean1);
          if (data) {
            if (ctx.protocol && ctx.protocol !== (m73Dash as unknown)) {
              ctx.protocol.latestData = m73Dash.latestData;
              ctx.protocol._lastFrame2101At = m73Dash._lastFrame2101At;
            }
            try {
              ctx.dispatchDashboardFrame(data);
            } catch (uiErr) {
              const msg = uiErr instanceof Error ? uiErr.message : String(uiErr);
              ctx.logSys('err', `UI_DASHBOARD_ERROR: ${msg}`);
            }
            try {
              ctx.logger.addPoint(
                data as unknown as import('../storage/trip-logger').TripTelemetryParams
              );
            } catch (logErr) {
              const msg = logErr instanceof Error ? logErr.message : String(logErr);
              ctx.logSys('err', `LOGGER_ADD_POINT_ERROR: ${msg}`);
            }
          } else {
            await drainPrefetched();
            const emptyErr: PollError = classifyPollErrorFromRaw(
              raw1,
              new Error('Пустой кадр 21 01')
            );
            throw emptyErr;
          }
        } else if (ctx.currentTab === 'tab-adc') {
          const m73Adc = getActiveM73();
          let wantTarget: '2101' | '2103';
          let rawFrame: string;
          if (prefetched && (prefetched.target === '2103' || prefetched.target === '2101')) {
            wantTarget = prefetched.target;
            const p = prefetched.promise;
            prefetched = null;
            rawFrame = await p;
          } else {
            const since2101 = m73Adc._lastFrame2101At
              ? Date.now() - m73Adc._lastFrame2101At
              : Number.POSITIVE_INFINITY;
            wantTarget = adcTick > 0 && since2101 >= 2800 ? '2101' : '2103';
            await drainPrefetched();
            rawFrame = await m73Adc.sendRawFrame(wantTarget);
          }

          const cleanFrame = m73Adc.cleanRawHex(rawFrame);
          const nextSince2101 = m73Adc._lastFrame2101At
            ? Date.now() - m73Adc._lastFrame2101At
            : Number.POSITIVE_INFINITY;
          const nextAdcTick: number = wantTarget === '2101' ? 0 : adcTick + 1;
          const nextTarget: '2101' | '2103' =
            wantTarget === '2101'
              ? '2103'
              : nextAdcTick > 0 && nextSince2101 >= 2600
                ? '2101'
                : '2103';

          if (
            ctx.isPolling &&
            ctx.elm.isConnected &&
            !ctx.isActuatorBusy &&
            ctx.getVisibilityState() !== 'hidden' &&
            ctx.currentTab === 'tab-adc' &&
            m73Adc.isRawFrameValidForPipeline(wantTarget, cleanFrame, true)
          ) {
            const nextPromise = m73Adc.sendRawFrame(nextTarget);
            nextPromise.catch(() => {});
            prefetched = { target: nextTarget, promise: nextPromise };
          }

          const parsedData = await m73Adc.commitRawFrame(wantTarget, rawFrame, cleanFrame);
          if (parsedData) {
            if (ctx.protocol && ctx.protocol !== (m73Adc as unknown)) {
              ctx.protocol.latestData = m73Adc.latestData;
              ctx.protocol._lastFrame2101At = m73Adc._lastFrame2101At;
            }
            adcTick = nextAdcTick;
            if (wantTarget === '2103') {
              try {
                ctx.dispatchAdcFrame(parsedData);
              } catch (uiErr) {
                const msg = uiErr instanceof Error ? uiErr.message : String(uiErr);
                ctx.logSys('err', `UI_ADC_ERROR: ${msg}`);
              }
            }
            try {
              ctx.logger.updateCadenceOnly();
            } catch (logErr) {
              const msg = logErr instanceof Error ? logErr.message : String(logErr);
              ctx.logSys('err', `LOGGER_CADENCE_ERROR: ${msg}`);
            }
          } else {
            await drainPrefetched();
            const emptyErr: PollError = classifyPollErrorFromRaw(
              rawFrame,
              new Error(
                wantTarget === '2103' ? 'Пустой кадр АЦП 21 03' : 'Пустой синхро-кадр 21 01'
              )
            );
            throw emptyErr;
          }
        }

        markRecoveredIfNeeded();
        const activeProtoAfterPoll = ctx.getActiveProtocol();
        if (activeProtoAfterPoll && !ctx.connecting && !ctx.isReconnecting) {
          activeProtoAfterPoll.isInitialized = true;
        }
        syncSuffixIfReady();
        resetHealthyCounters();
      } catch (rawErr) {
        await drainPrefetched();
        const outcome = await handlePollLoopError(
          ctx,
          rawErr as PollError,
          state,
          markRecoveredIfNeeded
        );
        if (outcome === 'break') break;
      }
    }
  } finally {
    await drainPrefetched();
    ctx.isPolling = false;
    if (
      state.zombieReconnectNeeded &&
      ctx._connectSeq === pollConnectSeq &&
      ctx.shouldBeConnected &&
      !ctx.userExplicitDisconnect &&
      !ctx._disconnecting &&
      !ctx.isReconnecting
    ) {
      setTimeout(() => {
        if (
          ctx._connectSeq === pollConnectSeq &&
          ctx.shouldBeConnected &&
          !ctx.userExplicitDisconnect &&
          !ctx._disconnecting &&
          !ctx.isReconnecting
        ) {
          if (ctx.getVisibilityState() === 'hidden') {
            ctx.needsReconnectOnVisible = true;
            ctx.callbacks.onConnectionPhase?.('paused_bg', ctx.elm.transportType);
            ctx.setConnectionStatus('Связь приостановлена (в фоне)', 'warn');
          } else {
            void ctx.performSilentReconnect();
          }
        }
      }, 0);
    }
  }
}
