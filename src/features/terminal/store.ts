/**
 * Реактивный стор и бизнес-логика вкладки «Терминал» (ELM327 + Flight Recorder).
 */

import { batch, computed, signal } from '@preact/signals';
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
  ble_disconnect: 'Обрыв BLE',
  zombie_ble: 'Зависший BLE',
  ecu_no_response: 'Нет ответа ЭБУ',
  reg_hold_fail: 'Сбой регулятора',
  regulator_error: 'Ошибка уставки',
  actuator_error: 'Ошибка теста ИМ',
  ecu_reset_failed: 'Сбой сброса ЭБУ',
  background_hidden: 'Уход в фон',
  pagehide: 'Закрытие',
  js_error: 'JS ошибка',
  js_rejection: 'JS сбой'
});

export interface TerminalProtocolLike {
  isInitialized?: boolean;
  capabilities?: Partial<ProtocolCapabilities> | null;
  restoreBusConfig?: () => Promise<unknown>;
  pollCycle?: (sensorIds?: string[]) => Promise<{ speed: number; rpm: number } | null>;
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
export const terminalStatsText = signal<string>('В буфере: 0 • TX:0 RX:0');
export const terminalInputValue = signal<string>('');
export const rawLogArchiveItems = signal<RawLogMeta[]>([]);
export const rawLogArchiveCount = signal<number>(0);
export const rawLogArchiveError = signal<string | null>(null);

export const isRawLogModalOpen = computed<boolean>(() =>
  openModals.value.includes('rawLogHistory')
);

export function formatTerminalStats(rawLogger: RawCommandLogger | null | undefined): string {
  if (!rawLogger) return 'В буфере: 0 • TX:0 RX:0';
  const st = rawLogger.stats;
  const total = rawLogger.count;
  const droppedPart = rawLogger.dropped > 0 ? ` (кольцо +${rawLogger.dropped})` : '';
  const errPart = st.err > 0 ? ` • Ошибок: ${st.err}` : '';
  return `В буфере: ${total}${droppedPart} • TX:${st.tx} RX:${st.rx}${errPart}`;
}

export function formatRawLogReason(reason: string | null | undefined): string {
  if (!reason) return 'Сессия';
  return RAW_LOG_REASON_LABELS[reason] || reason;
}

export function formatRawLogMetaLine(item: RawLogMeta): string {
  const parts: string[] = [`${item.entryCount} зап.`];
  if (item.errorCount > 0) parts.push(`ERR:${item.errorCount}`);
  if (item.timeoutCount > 0) parts.push(`TO:${item.timeoutCount}`);
  if (item.nak7fCount > 0) parts.push(`7F:${item.nak7fCount}`);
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
    host.showAlert(`Ошибка экспорта сырого лога: ${message}`, { title: 'Экспорт сырого лога' });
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
    host.showAlert(`Ошибка экспорта лога: ${message}`, { title: 'Архив логов' });
  }
}

export async function deleteSavedRawLog(host: TerminalHost, id: number): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger?.storage) return;
  const confirmed = await host.showConfirm('Удалить этот сырой лог из архива?', {
    title: 'Удаление лога',
    confirmText: 'Удалить',
    danger: true
  });
  if (!confirmed) return;
  try {
    await rawLogger.storage.deleteSession(id);
    await refreshRawLogHistory(host);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка удаления лога: ${message}`, { title: 'Архив логов' });
  }
}

export async function clearAllRawLogs(host: TerminalHost): Promise<void> {
  const rawLogger = host.getRawLogger();
  if (!rawLogger?.storage) return;
  const confirmed = await host.showConfirm('Удалить все сохранённые сырые логи терминала?', {
    title: 'Очистка архива логов',
    confirmText: 'Удалить всё',
    danger: true
  });
  if (!confirmed) return;
  try {
    await rawLogger.storage.clearAll();
    await refreshRawLogHistory(host);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.showAlert(`Ошибка очистки архива: ${message}`, { title: 'Архив логов' });
  }
}

export async function sendManualTerminalCommand(
  host: TerminalHost,
  explicitCmd?: string
): Promise<void> {
  const rawInput = explicitCmd !== undefined ? explicitCmd : terminalInputValue.value;
  const cmd = String(rawInput || '').trim();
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
      'Шина K-Line занята инициализацией или тестом, подождите...',
      tab
    );
    return;
  }

  const info = classifyManualCommand(cmd);

  if (info.isDangerousKwp) {
    const safetyHint = info.requiresEngineOff
      ? 'Перед отправкой приложение проверит по кадру 21 01, что автомобиль стоит на месте и двигатель заглушен (0 км/ч, 0 об/мин).'
      : 'Перед отправкой приложение проверит текущую скорость по кадру 21 01 (должно быть 0 км/ч).';
    const ok = await host.showConfirm(
      `Команда «${cmd}» относится к сервисным командам смены сессии, управления, сброса или записи ЭБУ (KWP2000).\n\n${safetyHint} Подтвердить отправку?`,
      { title: 'Опасная команда KWP2000', confirmText: 'Проверить и отправить', danger: true }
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
          `Команда "${cmd}" заблокирована: ЭБУ не инициализирован, невозможно проверить скорость и обороты`,
          host.getCurrentTab()
        );
        pendingAlert = `ЭБУ не инициализирован — невозможно проверить текущую скорость и обороты двигателя. В целях безопасности отправка команды «${cmd}» заблокирована.`;
        return;
      }

      const protoCaps = activeProto.capabilities || {};
      let freshData: { speed: number; rpm: number } | null = null;

      if (protoCaps.obd2) {
        if (host.isTerminalDirty() && typeof activeProto.restoreBusConfig === 'function') {
          await activeProto.restoreBusConfig().catch(() => {});
        }
        freshData =
          typeof activeProto.pollCycle === 'function'
            ? await activeProto.pollCycle(['speed', 'rpm']).catch(() => null)
            : null;
      } else {
        // Если в терминале ранее меняли AT E1/H1/L1/S1/SH/ST — временно возвращаем штатный формат для чтения 21 01
        if (host.isTerminalDirty()) {
          const stRestore = host.useStableSuffixTiming() ? 'AT ST 19' : 'AT ST 10';
          for (const restoreCmd of [
            'AT E0',
            'AT L0',
            'AT S0',
            'AT AL',
            stRestore,
            'AT H0',
            'AT SH 81 10 F1'
          ]) {
            await elm.send(restoreCmd, 500).catch(() => {});
          }
        }
        freshData = await host.readFresh2101ForSafety({ checkRegCancel: true });
      }

      if (host.isManualCommandAborted()) return;
      if (!freshData) {
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована: не удалось подтвердить остановку автомобиля`,
          host.getCurrentTab()
        );
        pendingAlert = `Не удалось считать актуальную скорость автомобиля. В целях безопасности отправка команды «${cmd}» заблокирована.`;
        return;
      }
      if (freshData.speed > 0) {
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована в движении (${freshData.speed} км/ч)`,
          host.getCurrentTab()
        );
        pendingAlert = `Команда «${cmd}» относится к опасным сервисным командам KWP2000 и заблокирована во время движения (${freshData.speed} км/ч).`;
        return;
      }
      if (info.requiresEngineOff && freshData.rpm > 0) {
        appendTerminalEntry(
          rawLogger,
          'warn',
          `Команда "${cmd}" заблокирована при работающем двигателе (${freshData.rpm} об/мин)`,
          host.getCurrentTab()
        );
        pendingAlert = `Команда «${cmd}» запрещена при работающем двигателе (${freshData.rpm} об/мин). Заглушите двигатель, включите зажигание и повторите.`;
        return;
      }
      if (host.isManualCommandAborted()) return;

      terminalInputValue.value = '';
      host.markTerminalCommandSent({
        needsReinitAfter: info.needsReinitAfter,
        isSetHeaderCmd: false,
        cmd
      });
      const lastHeader = host.getLastTerminalHeaderCmd();
      if (lastHeader) {
        await elm.send(lastHeader, 500).catch(() => {});
      }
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
    terminalStatsText.value = 'В буфере: 0 • TX:0 RX:0';
    terminalInputValue.value = '';
    rawLogArchiveItems.value = [];
    rawLogArchiveCount.value = 0;
    rawLogArchiveError.value = null;
  });
}

export const terminalStore = {
  terminalEntries,
  terminalStatsText,
  terminalInputValue,
  rawLogArchiveItems,
  rawLogArchiveCount,
  rawLogArchiveError,
  isRawLogModalOpen,
  formatTerminalStats,
  formatRawLogReason,
  formatRawLogMetaLine,
  syncTerminalFromLogger,
  appendTerminalEntry,
  clearTerminalSession,
  exportCurrentRawLog,
  refreshRawLogHistoryCount,
  refreshRawLogHistory,
  openRawLogHistoryModal,
  closeRawLogHistoryModal,
  exportSavedRawLog,
  deleteSavedRawLog,
  clearAllRawLogs,
  sendManualTerminalCommand,
  resetTerminalFeatureState
};
