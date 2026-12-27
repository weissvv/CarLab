/**
 * 0-hop нативный потоковый опрос ELM327 BLE (iOS CoreBluetooth / Android BleTransportManager).
 */

import { getActiveElmOptions, isDefaultElmOptions } from './elm-options';
import type { SessionInternalContext, SessionTabId } from './session-types';

export function canUseNativeStream(ctx: SessionInternalContext): boolean {
  const usesM73Pipe = ctx.usesM73Pipeline ? ctx.usesM73Pipeline() : !ctx.isObd2Mode();
  if (!usesM73Pipe) return false;
  if (!isDefaultElmOptions(getActiveElmOptions())) return false;
  const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
  return Boolean(
    ctx.isNativeApp &&
      !ctx._nativeStreamUnsupported &&
      ctx.elm &&
      typeof ctx.elm.supportsPollingStream === 'function' &&
      ctx.elm.supportsPollingStream() &&
      activeM73 &&
      activeM73.singleFrameSuffixSupported !== null &&
      !activeM73._headersFallbackActive &&
      !activeM73._busConfigDirty &&
      !activeM73._regulatorBusActive &&
      !ctx._needsAtSt10Restore &&
      !ctx.isActuatorBusy &&
      ctx.getVisibilityState() !== 'hidden' &&
      !ctx._nativeBgActive &&
      (ctx.currentTab === 'tab-dashboard' || ctx.currentTab === 'tab-adc')
  );
}

export async function runNativeStreamSession(
  ctx: SessionInternalContext,
  tabId: SessionTabId,
  onGoodFrame: () => void
): Promise<{ unsupported?: boolean; error?: Record<string, unknown> } | null> {
  const activeM73 = ctx.protocol?._m73Delegate || ctx.m73;
  const suffix = Boolean(activeM73.singleFrameSuffixSupported);
  const isAdc = tabId === 'tab-adc';
  const cfg = isAdc
    ? {
        primaryCmd: suffix ? '21031' : '2103',
        primaryTarget: '2103',
        expectedHeader: '6103',
        minHexLen: 34,
        syncCmd: suffix ? '21011' : '2101',
        syncTarget: '2101',
        syncHeader: '6101',
        syncMinHexLen: 130,
        syncIntervalMs: 2800,
        timeoutMs: 1200,
        allowCrRepeat: true
      }
    : {
        primaryCmd: suffix ? '21011' : '2101',
        primaryTarget: '2101',
        expectedHeader: '6101',
        minHexLen: 130,
        syncIntervalMs: 0,
        timeoutMs: 1200,
        allowCrRepeat: true
      };

  let settled = false;
  const sessionPromise = new Promise<{
    unsupported?: boolean;
    error?: Record<string, unknown>;
  } | null>((resolve) => {
    const finish = (res?: unknown): void => {
      if (settled) return;
      settled = true;
      if (ctx._nativeStreamWake === finish) {
        ctx._nativeStreamWake = null;
      }
      resolve((res as { unsupported?: boolean; error?: Record<string, unknown> } | null) || null);
    };
    ctx._nativeStreamWake = finish;

    ctx.elm.onStreamFrame = (ev) => {
      if (
        settled ||
        !ctx.isPolling ||
        !ctx.elm.isConnected ||
        ctx.currentTab !== tabId ||
        ctx._nativeBgActive ||
        ctx.getVisibilityState() === 'hidden'
      ) {
        finish(null);
        return;
      }
      const target = ev?.target === '2103' ? '2103' : '2101';
      const raw = typeof ev?.response === 'string' ? ev.response : '';
      const clean = activeM73.cleanRawHex(raw);
      let parsed = null;
      if (target === '2103') {
        parsed = activeM73.parseFrame2103(raw, clean);
      } else {
        parsed = activeM73.parseFrame2101(raw, clean);
        if (parsed) {
          activeM73._lastFrame2101At = Date.now();
          activeM73.latestData.timestamp = activeM73._lastFrame2101At;
        }
      }
      if (!parsed) {
        finish({
          error: {
            target,
            message: `Пустой кадр ${target}`,
            code: 'BAD_FRAME',
            rawResponse: raw
          }
        });
        return;
      }
      if (ctx.protocol && ctx.protocol !== (activeM73 as unknown)) {
        ctx.protocol.latestData = activeM73.latestData;
        ctx.protocol._lastFrame2101At = activeM73._lastFrame2101At;
      }
      if (tabId === 'tab-dashboard') {
        try {
          ctx.dispatchDashboardFrame(parsed);
        } catch (uiErr) {
          const msg = uiErr instanceof Error ? uiErr.message : String(uiErr);
          ctx.logSys('err', `UI_DASHBOARD_ERROR: ${msg}`);
        }
        try {
          ctx.logger.addPoint(
            parsed as unknown as import('../storage/trip-logger').TripTelemetryParams
          );
        } catch (logErr) {
          const msg = logErr instanceof Error ? logErr.message : String(logErr);
          ctx.logSys('err', `LOGGER_ADD_POINT_ERROR: ${msg}`);
        }
      } else if (tabId === 'tab-adc') {
        if (target === '2103') {
          try {
            ctx.dispatchAdcFrame(parsed);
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
      }
      onGoodFrame();
    };

    ctx.elm.onStreamError = (ev) => {
      finish({ error: ev || { message: 'Ошибка потокового опроса', code: 'STREAM_ERR' } });
    };
  });

  try {
    const started =
      typeof ctx.elm.startPollingStream === 'function'
        ? await ctx.elm.startPollingStream(cfg)
        : false;
    if (!started) {
      ctx.wakeNativeStream(null);
      return { unsupported: true };
    }
    return await sessionPromise;
  } finally {
    ctx._nativeStreamWake = null;
    ctx.elm.onStreamFrame = null;
    ctx.elm.onStreamError = null;
    if (typeof ctx.elm.stopPollingStream === 'function') {
      await ctx.elm.stopPollingStream().catch(() => {});
    }
  }
}
