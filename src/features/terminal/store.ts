/**
 * Реактивный стор и бизнес-логика вкладки «Терминал» (ELM327 + Flight Recorder).
 */

import { batch, computed, signal } from '@preact/signals';
import {
  getActiveElmOptions,
  getSpacesAtCommand,
  resolveElmPollingTiming
} from '../../core/elm-options';
import type { ElmTransportLike, ProtocolCapabilities } from '../../core/types';
import type { AlertOptions, ConfirmOptions } from '../../state/modals';
import { closeModal, openModal, openModals } from '../../state/modals';
import { activeTab } from '../../state/session';
import type {
  RawCommandLogger,
  RawLogContext,
  RawLogEntry,
  RawLogMeta,
  RawLogRecordMeta
} from '../../storage/raw-logger';
import { classifyManualCommand } from './safety';

export const TERMINAL_VIEW_LIMIT = 300;

export const RAW_LOG_REASON_LABELS: Readonly<Record<string, string>> = Object.freeze({
  disconnect: 'Отключение',
  connection_lost: 'Обрыв связи',
  ble_disconnect: 'Обрыв Bluetooth',
  zombie_ble: 'Зависание Bluetooth',
  ecu_no_response: 'Нет ответа автомобиля',
  adapter_no_response: 'Нет ответа адаптера',
  reg_hold_fail: 'Сбой регулятора',
  regulator_error: 'Ошибка управления',
  actuator_error: 'Ошибка теста механизма',
  ecu_reset_failed: 'Сбой сброса блока',
  ecu_reset_conf_failed: 'Сбой сброса настроек',
  background_hidden: 'Уход в фон',
  pagehide: 'Закрытие',
  js_error: 'Ошибка приложения',
  js_rejection: 'Сбой приложения'
});

export interface TerminalProtocolLike {
  isInitialized?: boolean;
  _headersFallbackActive?: boolean;
  capabilities?: Partial<ProtocolCapabilities> | null;
  latestData?: { speed: number; rpm: number } | null;
  getKlineReinitConfig?: () => { iiaCmd: string; initHeader: string } | null;
  restoreBusConfig?: () => Promise<unknown>;
  pollCycle?: (sensorIds?: string[]) => Promise<{ speed: number; rpm: number } | null>;
  readMeasuringGroup?: (
    groupNum: number
  ) => Promise<{ group: number; cells: Array<{ value: number }> } | null>;
}

export interface TerminalHost {
  getRawLogger(): RawCommandLogger | null | undefined;
  getElm(): ElmTransportLike | null | undefined;
  getActiveProtocol(): TerminalProtocolLike | null | undefined;
  getCurrentTab(): string;
  isBusyOrTransitioning(): boolean;
  isManualCommandAborted(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  isTerminalDirty(): boolean;
  useStableSuffixTiming(): boolean;
  getLastTerminalHeaderCmd(): string | null;
  markTerminalCommandSent(opts: {
    needsReinitAfter: boolean;
    isSetHeaderCmd: boolean;
    cmd: string;
  }): void;
  beginBusyOperation(resetCancelFlags?: boolean): void;
  stopPolling(): Promise<void>;
  finishBusy(prevPolling: boolean): Promise<void>;
  readFresh2101ForSafety(opts?: {
    checkRegCancel?: boolean;
  }): Promise<{ speed: number; rpm: number } | null>;
  getRawLogContext(): RawLogContext;
  onClearTerminal(): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  showAlert(message: string, options?: AlertOptions): void | Promise<void>;
}

export const terminalEntries = signal<RawLogEntry[]>([]);
export const terminalStatsText = signal<string>('Записей: 0 • Отпр.: 0 / Получ.: 0');
export const terminalInputValue = signal<string>('');
export const rawLogArchiveItems = signal<RawLogMeta[]>([]);
export const rawLogArchiveCount = signal<number>(0);
export const rawLogArchiveError = signal<string | null>(null);

export const isRawLogModalOpen = computed<boolean>(() =>
  openModals.value.includes('rawLogHistory')
);

export function formatTerminalStats(rawLogger: RawCommandLogger | null | undefined): string {
  if (!rawLogger) return 'Записей: 0 • Отпр.: 0 / Получ.: 0';
  const st = rawLogger.stats;
  const total = rawLogger.count;
  const droppedPart = rawLogger.dropped > 0 ? ` (перезаписано +${rawLogger.dropped})` : '';
  const errPart = st.err > 0 ? ` • Ошибок: ${st.err}` : '';
  return `Записей: ${total}${droppedPart} • Отпр.: ${st.tx} / Получ.: ${st.rx}${errPart}`;
}

export function formatRawLogReason(reason: string | null | undefined): string {
  if (!reason) return 'Сессия';
  return RAW_LOG_REASON_LABELS[reason] || reason;
}

export function formatRawLogMetaLine(item: RawLogMeta): string {
  const parts: string[] = [`${item.entryCount} зап.`];
  if (item.errorCount > 0) parts.push(`ошибок: ${item.errorCount}`);
  if (item.timeoutCount > 0) parts.push(`нет ответа: ${item.timeoutCount}`);
  if (item.nak7fCount > 0) parts.push(`отказов: ${item.nak7fCount}`);
  if (item.deviceName && item.deviceName !== '—') parts.push(item.deviceName);
  return parts.join(' • ');
}

export function syncTerminalFromLogger(rawLogger: RawCommandLogger | null | undefined): void {
  batch(() => {
    terminalEntries.value = rawLogger ? rawLogger.getTail(TERMINAL_VIEW_LIMIT) : [];
    terminalStatsText.value = formatTerminalStats(rawLogger);
  });
}

export function appendTerminalEntry(
  rawLogger: RawCommandLogger | null | undefined,
  type: string,
  msg: unknown,
  currentTab: string,
  meta: RawLogRecordMeta | null = null
): RawLogEntry {
  const entry: RawLogEntry = rawLogger
    ? rawLogger.record(type, msg, currentTab, meta)
    : {
        seq: Date.now(),
        ts: Date.now(),
        dt: 0,
        rtt: null,
        tab: currentTab,
        type,
        msg: String(msg ?? ''),
        text: null
      };

  // Нулевое влияние на Гц опроса: пока вкладка «Терминал» не открыта, UI-сигналы не трогаем
  if (currentTab !== 'tab-terminal' && activeTab.value !== 'tab-terminal') {
    return entry;
  }

  batch(() => {
    const prev = terminalEntries.value;
    const next =
      prev.length >= TERMINAL_VIEW_LIMIT
        ? [...prev.slice(prev.length - TERMINAL_VIEW_LIMIT + 1), entry]
        : [...prev, entry];
    terminalEntries.value = next;
    terminalStatsText.value = formatTerminalStats(rawLogger);
  });
  return entry;
}

export function clearTerminalSession(host: TerminalHost): void {
  host.onClearTerminal();
  const rawLogger = host.getRawLogger();
  if (rawLogger) {
    rawLogger.clear();
  }
  batch(() => {
    terminalEntries.value = [];
    terminalStatsText.value = formatTerminalStats(rawLogger);
  });
}

export async function exportCurrentRawLog(host: TerminalHost): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger) return;
  try {
    await rawLogger.exportCurrentLog(host.getRawLogContext());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка сохранения журнала: ${message}`, { title: 'Сохранение журнала' });
  }
}

export async function refreshRawLogHistoryCount(host: TerminalHost): Promise<number> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger?.storage) return rawLogArchiveCount.value;
  try {
    const list = await rawLogger.storage.getAllMeta();
    rawLogArchiveCount.value = list.length;
    return list.length;
  } catch {
    return rawLogArchiveCount.value;
  }
}

export async function refreshRawLogHistory(host: TerminalHost): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger?.storage) return;
  try {
    const list = await rawLogger.storage.getAllMeta();
    batch(() => {
      rawLogArchiveItems.value = list;
      rawLogArchiveCount.value = list.length;
      rawLogArchiveError.value = null;
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    rawLogArchiveError.value = `Ошибка: ${message}`;
  }
}

export async function openRawLogHistoryModal(host: TerminalHost): Promise<void> {
  openModal('rawLogHistory');
  await refreshRawLogHistory(host);
}

export function closeRawLogHistoryModal(): void {
  closeModal('rawLogHistory');
}

export async function exportSavedRawLog(host: TerminalHost, id: number): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger) return;
  try {
    await rawLogger.exportSavedSession(id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка сохранения журнала: ${message}`, { title: 'Архив журналов' });
  }
}

export async function deleteSavedRawLog(host: TerminalHost, id: number): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger?.storage) return;
  const confirmed = await host.showConfirm('Удалить этот журнал из архива?', {
    title: 'Удаление журнала',
    confirmText: 'Удалить',
    danger: true
  });
  if (!confirmed) return;
  try {
    await rawLogger.storage.deleteSession(id);
    await refreshRawLogHistory(host);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка удаления журнала: ${message}`, { title: 'Архив журналов' });
  }
}

export async function clearAllRawLogs(host: TerminalHost): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger?.storage) return;
  const confirmed = await host.showConfirm('Удалить все сохранённые журналы терминала?', {
    title: 'Очистка архива журналов',
    confirmText: 'Удалить всё',
    danger: true
  });
  if (!confirmed) return;
  try {
    await rawLogger.storage.clearAll();
    await refreshRawLogHistory(host);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка очистки архива: ${message}`, { title: 'Архив журналов' });
  }
}

export async function sendManualTerminalCommand(
  host: TerminalHost,
  explicitCmd?: string
): Promise<void> {
  const rawInput = explicitCmd !== undefined ? explicitCmd : terminalInputValue.value;
  const rawStr = String(rawInput ?? '');
  if (/[\r\n]/.test(rawStr)) {
    appendTerminalEntry(
      host.getRawLogger(),
      'warn',
      'Команда отклонена: отправка нескольких строк сразу запрещена в целях безопасности.',
      host.getCurrentTab()
    );
    return;
  }
  const cmd = rawStr.trim();
  if (!cmd) return;

  const elm = host.getElm();
  const rawLogger = host.getRawLogger();
  const tab = host.getCurrentTab();

  if (!elm?.isConnected) {
    appendTerminalEntry(
      rawLogger,
      'warn',
      'Адаптер не подключен. Сначала подключитесь к ELM327.',
      tab
    );
    return;
  }
  if (host.isBusyOrTransitioning()) {
    appendTerminalEntry(
      rawLogger,
      'warn',
      'Адаптер занят подключением или проверкой, подождите...',
      tab
    );
    return;
  }

  const info = classifyManualCommand(cmd);

  if (info.isDangerousKwp) {
    const safetyHint = info.requiresEngineOff
      ? 'Перед отправкой приложение проверит, что автомобиль стоит на месте и двигатель заглушен (0 км/ч, 0 об/мин).'
      : 'Перед отправкой приложение проверит текущую скорость автомобиля (должно быть 0 км/ч).';
    const ok = await host.showConfirm(
      `Команда «${cmd}» относится к сервисным командам управления, сброса или записи настроек автомобиля.\n\n${safetyHint} Подтвердить отправку?`,
      { title: 'Опасная сервисная команда', confirmText: 'Проверить и отправить', danger: true }
    );
    if (!ok) return;

    const visHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (
      !elm.isConnected ||
      host.isBusyOrTransitioning() ||
      visHidden ||
      host.getCurrentTab() !== 'tab-terminal'
    ) {
      return;
    }

    host.beginBusyOperation(true);
    const prevPolling = host.isPollingOrShouldBeConnected();
    await host.stopPolling();

    let pendingAlert: string | null = null;
    try {
      if (host.isManualCommandAborted()) return;
      const activeProto = host.getActiveProtocol();
      if (!activeProto?.isInitialized) {
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована: нет связи с блоком управления, невозможно проверить скорость и обороты`,
          host.getCurrentTab()
        );
        pendingAlert = `Нет активной связи с автомобилем — невозможно проверить текущую скорость и обороты двигателя. В целях безопасности отправка команды «${cmd}» заблокирована.`;
        return;
      }

      const protoCaps = activeProto.capabilities || {};
      let freshData: { speed: number; rpm: number } | null = null;

      if (protoCaps.vagTp20) {
        if (host.isTerminalDirty() && typeof activeProto.restoreBusConfig === 'function') {
          await activeProto.restoreBusConfig().catch(() => {});
        }
        if (typeof activeProto.readMeasuringGroup === 'function') {
          const g1 = await activeProto.readMeasuringGroup(1).catch(() => null);
          const g5 = await activeProto.readMeasuringGroup(5).catch(() => null);
          const rpm = g1?.cells?.[0]?.value;
          const speed = g5?.cells?.[2]?.value;
          if (
            typeof speed === 'number' &&
            Number.isFinite(speed) &&
            typeof rpm === 'number' &&
            Number.isFinite(rpm)
          ) {
            freshData = { speed: Math.round(speed), rpm: Math.round(rpm) };
          }
        }
      } else if (protoCaps.obd2) {
        if (host.isTerminalDirty() && typeof activeProto.restoreBusConfig === 'function') {
          await activeProto.restoreBusConfig().catch(() => {});
        }
        if (typeof activeProto.pollCycle === 'function') {
          const prevLatest = activeProto.latestData;
          const savedSpeed = prevLatest ? prevLatest.speed : undefined;
          const savedRpm = prevLatest ? prevLatest.rpm : undefined;
          if (prevLatest) {
            prevLatest.speed = Number.NaN;
            prevLatest.rpm = Number.NaN;
          }
          try {
            const polled = await activeProto.pollCycle(['speed', 'rpm']).catch(() => null);
            if (polled) {
              freshData = { speed: polled.speed, rpm: polled.rpm };
            }
          } finally {
            if (prevLatest) {
              if (!Number.isFinite(prevLatest.speed) && savedSpeed !== undefined) {
                prevLatest.speed = savedSpeed;
              }
              if (!Number.isFinite(prevLatest.rpm) && savedRpm !== undefined) {
                prevLatest.rpm = savedRpm;
              }
            }
          }
        }
      } else {
        // Если в терминале ранее меняли AT E1/H1/L1/S1/SH/ST — временно возвращаем штатный формат для чтения 21 01
        if (host.isTerminalDirty()) {
          const elmOpts = getActiveElmOptions();
          const spacesCmd = getSpacesAtCommand(elmOpts);
          const timing = resolveElmPollingTiming(elmOpts, {
            atCmd: host.useStableSuffixTiming() ? 'AT AT 0' : 'AT AT 2',
            stCmd: host.useStableSuffixTiming() ? 'AT ST 19' : 'AT ST 10',
            fixedAutoStCmd: 'AT ST 32'
          });
          const hdrCmd = activeProto._headersFallbackActive ? 'AT H1' : 'AT H0';
          const initHeader = activeProto.getKlineReinitConfig?.()?.initHeader || 'AT SH 81 10 F1';
          for (const restoreCmd of [
            'AT E0',
            'AT L0',
            spacesCmd,
            'AT AL',
            timing.atCmd,
            timing.stCmd,
            hdrCmd,
            initHeader
          ]) {
            await elm.send(restoreCmd, 500).catch(() => {});
          }
        }
        freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
      }

      if (host.isManualCommandAborted()) return;
      if (!freshData || !Number.isFinite(freshData.speed)) {
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована: не удалось подтвердить остановку автомобиля`,
          host.getCurrentTab()
        );
        pendingAlert = `Не удалось считать актуальную скорость автомобиля. В целях безопасности отправка команды «${cmd}» заблокирована.`;
        return;
      }
      if (freshData.speed !== 0) {
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована в движении (${freshData.speed} км/ч)`,
          host.getCurrentTab()
        );
        pendingAlert = `Команда «${cmd}» относится к опасным сервисным командам и заблокирована во время движения (${freshData.speed} км/ч).`;
        return;
      }
      if (info.requiresEngineOff && (!Number.isFinite(freshData.rpm) || freshData.rpm > 0)) {
        const rpmText = Number.isFinite(freshData.rpm)
          ? `${freshData.rpm} об/мин`
          : 'обороты не определены';
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована при работающем двигателе (${rpmText})`,
          host.getCurrentTab()
        );
        pendingAlert = `Команда «${cmd}» запрещена при работающем двигателе (${rpmText}). Заглушите двигатель, включите зажигание и повторите.`;
        return;
      }
      if (host.isManualCommandAborted()) return;

      const lastHeader = host.getLastTerminalHeaderCmd();
      if (lastHeader) {
        const hdrResp = await elm.send(lastHeader, 500);
        const cleanHdr = String(hdrResp || '')
          .replace(/[\s\r\n>]/g, '')
          .toUpperCase();
        if (!cleanHdr.includes('OK') || /ERROR|\?/.test(cleanHdr)) {
          throw new Error(
            `Адаптер не подтвердил заголовок ${lastHeader} (${hdrResp || 'нет ответа'}) — отправка ${cmd} отменена`
          );
        }
      }
      terminalInputValue.value = '';
      host.markTerminalCommandSent({
        needsReinitAfter: info.needsReinitAfter,
        isSetHeaderCmd: false,
        cmd
      });
      await elm.send(cmd, 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendTerminalEntry(rawLogger, 'err', `Ошибка отправки: ${message}`, host.getCurrentTab());
    } finally {
      await host.finishBusy(prevPolling);
      if (pendingAlert) {
        host.showAlert(pendingAlert, { title: 'Безопасность терминала' });
      }
    }
    return;
  }

  terminalInputValue.value = '';
  host.markTerminalCommandSent({
    needsReinitAfter: info.needsReinitAfter,
    isSetHeaderCmd: info.isSetHeaderCmd,
    cmd
  });
  host.beginBusyOperation(false);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();
  try {
    await elm.send(cmd, info.isSlowAtReset ? 2000 : 1200);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendTerminalEntry(rawLogger, 'err', `Ошибка отправки: ${message}`, host.getCurrentTab());
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export function resetTerminalFeatureState(): void {
  batch(() => {
    terminalEntries.value = [];
    terminalStatsText.value = 'Записей: 0 • Отпр.: 0 / Получ.: 0';
    terminalInputValue.value = '';
    rawLogArchiveItems.value = [];
    rawLogArchiveCount.value = 0;
    rawLogArchiveError.value = null;
  });
}
