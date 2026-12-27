/**
 * Восстановление незакрытых фоновых записей (.jsonl) после принудительной выгрузки нативного приложения.
 */

import { TripLogger, type TripTuple } from '../storage/trip-logger';
import type {
  NativeBgStopResult,
  SessionConfirmDetail,
  SessionInternalContext
} from './session-types';

const RECOVERY_PAGE_SIZE = 4000;

export async function checkPendingNativeBackgroundLogs(ctx: SessionInternalContext): Promise<void> {
  if (!ctx.isNativeApp || !ctx.nativeBridge || !ctx.m73 || !ctx.logger) return;
  let pending: NativeBgStopResult | null = null;
  try {
    pending = (await ctx.nativeBridge.getPendingBackgroundLog({
      offset: 0,
      limit: RECOVERY_PAGE_SIZE
    })) as NativeBgStopResult | null;
  } catch {
    return;
  }
  if (!pending?.hasPending || !Array.isArray(pending.frames) || pending.frames.length === 0) {
    return;
  }

  const totalCount =
    typeof pending.totalFrames === 'number' && pending.totalFrames >= pending.frames.length
      ? pending.totalFrames
      : pending.frames.length;

  const decision = ctx.callbacks.showConfirm
    ? await ctx.callbacks.showConfirm(
        `Найдена незакрытая фоновая запись (${totalCount} кадров после выгрузки приложения).\n\nДобавить эти данные в историю поездок?`,
        {
          title: 'Восстановление поездки',
          confirmText: 'Восстановить',
          cancelText: 'Удалить',
          returnDetail: true,
          deferIfAlertOpen: true
        }
      )
    : false;
  const confirmed =
    typeof decision === 'object'
      ? Boolean((decision as SessionConfirmDetail)?.confirmed)
      : Boolean(decision);
  const explicitCancel =
    typeof decision === 'object'
      ? Boolean((decision as SessionConfirmDetail)?.explicitCancel)
      : false;

  if (!confirmed) {
    if (explicitCancel) {
      await ctx.nativeBridge.clearPendingBackgroundLog(pending.sessionFile);
    }
    return;
  }

  const pendingEvents = Array.isArray(pending.events) ? pending.events : [];
  for (const ev of pendingEvents) {
    if (ev?.msg) {
      const evMeta =
        ev.timestampMs && Number.isFinite(Number(ev.timestampMs))
          ? { ts: Number(ev.timestampMs) }
          : null;
      ctx.logSys(ev.level || 'info', `[BG] ${ev.msg}`, evMeta);
    }
  }

  const baseTripId =
    Number(pending.tripId) > 0
      ? Number(pending.tripId)
      : pending.frames[0]?.timestampMs || Date.now();
  const startMs = Number(pending.tripStartedAt) > 0 ? Number(pending.tripStartedAt) : baseTripId;
  const maxTripRecords = TripLogger.MAX_RECORDS || 45000;
  const newTuples: TripTuple[] = [];
  let maxRpm = 0;
  let lastSec = -1;

  const appendFramesBatch = (batchFrames: NonNullable<NativeBgStopResult['frames']>): void => {
    for (const fr of batchFrames) {
      if (!fr?.hex) continue;
      if (newTuples.length >= maxTripRecords) break;
      const parsed = ctx.m73.parseFrame2101(fr.hex, null, { stateless: true });
      if (!parsed) continue;
      if (parsed.rpm > maxRpm) maxRpm = parsed.rpm;
      const ts = Number(fr.timestampMs) || startMs;
      let elapsedSec = Math.max(0, ts - startMs) / 1000;
      if (lastSec >= 0 && elapsedSec < lastSec) {
        elapsedSec = lastSec;
      }
      lastSec = elapsedSec;
      const intervalMs = Math.max(0, Math.round(Number(fr.rttMs) || 0));
      newTuples.push(
        ctx.logger.buildTuple(
          parsed as unknown as import('../storage/trip-logger').TripTelemetryParams,
          elapsedSec,
          intervalMs,
          true
        )
      );
    }
  };

  appendFramesBatch(pending.frames);

  let hasMore = Boolean(pending.hasMore && pending.sessionFile);
  let nextOffset =
    typeof pending.nextOffset === 'number' && pending.nextOffset > 0
      ? pending.nextOffset
      : pending.frames.length;
  const maxPages = Math.ceil(maxTripRecords / RECOVERY_PAGE_SIZE) + 2;
  let pageCount = 0;
  while (
    hasMore &&
    pending.sessionFile &&
    newTuples.length < maxTripRecords &&
    pageCount < maxPages
  ) {
    pageCount++;
    let page: NativeBgStopResult | null = null;
    try {
      page = (await ctx.nativeBridge.getPendingBackgroundLog({
        sessionFile: pending.sessionFile,
        offset: nextOffset,
        limit: RECOVERY_PAGE_SIZE
      })) as NativeBgStopResult | null;
    } catch {
      ctx.callbacks.showAlert?.(
        'Не удалось прочитать продолжение фоновой записи. Файл резервной копии сохранён, повторите позже.',
        { title: 'Восстановление поездки' }
      );
      return;
    }
    const pageFrames = Array.isArray(page?.frames) ? page.frames : [];
    if (pageFrames.length === 0) break;
    appendFramesBatch(pageFrames);
    const reportedNext =
      typeof page?.nextOffset === 'number' && page.nextOffset > nextOffset
        ? page.nextOffset
        : nextOffset + pageFrames.length;
    hasMore = Boolean(page?.hasMore) && reportedNext > nextOffset;
    nextOffset = reportedNext;
  }

  if (newTuples.length === 0) {
    await ctx.nativeBridge.clearPendingBackgroundLog(pending.sessionFile);
    return;
  }

  let finalRecords = newTuples;
  let fromIndex = 0;
  let finalMaxRpm = maxRpm;

  try {
    const existing = await ctx.logger.storage.getTrip(baseTripId);
    if (existing && Array.isArray(existing.records) && existing.records.length > 0) {
      const lastExistingSec =
        Number((existing.records[existing.records.length - 1] as TripTuple)[0]) || 0;
      const allowedTail = Math.max(0, maxTripRecords - existing.records.length);
      const tail = newTuples
        .filter((r) => Number(r[0]) > lastExistingSec + 0.01)
        .slice(0, allowedTail);
      finalRecords = (existing.records as TripTuple[]).concat(tail);
      fromIndex = existing.records.length;
      finalMaxRpm = Math.max(existing.maxRpm || 0, maxRpm);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.logSys('err', `BG_RECOVERY_READ_TRIP_ERR: ${msg}`);
    ctx.callbacks.showAlert?.(
      'Не удалось прочитать существующую поездку из памяти. Файл резервной копии сохранён, повторите позже.',
      { title: 'Восстановление поездки' }
    );
    return;
  }

  try {
    const saved = await ctx.logger.storage.saveTrip(
      finalRecords,
      finalMaxRpm,
      baseTripId,
      false,
      fromIndex,
      TripLogger.COLUMNS
    );
    await ctx.nativeBridge.clearPendingBackgroundLog(pending.sessionFile);
    if (saved) {
      ctx.lastAutoSavedTrip = saved;
      ctx.callbacks.onRefreshHistoryCount?.();
      ctx.callbacks.showAlert?.(
        `Поездка восстановлена: ${saved.pointCount} точек (Пик: ${saved.maxRpm} об/мин).`,
        { title: 'Восстановление поездки' }
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.logSys('err', `BG_RECOVERY_SAVE_ERR: ${msg}`);
    ctx.callbacks.showAlert?.(
      `Ошибка сохранения восстановленной поездки: ${msg}. Файл резервной копии сохранён.`,
      { title: 'Восстановление поездки' }
    );
  }
}
