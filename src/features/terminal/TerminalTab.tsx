/**
 * Вкладка «Терминал» (ELM327 / KWP2000): прямой вывод сырых логов, ручной ввод команд
 * с проверками безопасности и архив сохранённых сессий.
 */

import { useEffect, useRef } from 'preact/hooks';
import { activeTab } from '../../state/session';
import { RawCommandLogger } from '../../storage/raw-logger';
import { RawLogHistoryModal } from './RawLogHistoryModal';
import {
  clearTerminalSession,
  exportCurrentRawLog,
  openRawLogHistoryModal,
  rawLogArchiveCount,
  sendManualTerminalCommand,
  syncTerminalFromLogger,
  type TerminalHost,
  terminalEntries,
  terminalInputValue,
  terminalStatsText
} from './store';

export interface TerminalTabProps {
  host: TerminalHost;
}

export function TerminalTab({ host }: TerminalTabProps) {
  const logRef = useRef<HTMLDivElement | null>(null);
  const entries = terminalEntries.value;
  const stats = terminalStatsText.value;
  const inputVal = terminalInputValue.value;
  const archiveCount = rawLogArchiveCount.value;
  const isTabActive = activeTab.value === 'tab-terminal';

  // При входе на вкладку подтягиваем хвост кольцевого буфера (300 строк)
  useEffect(() => {
    if (isTabActive) {
      syncTerminalFromLogger(host.getRawLogger());
    }
  }, [host, isTabActive]);

  // Автопрокрутка к свежим записям терминала
  const lastSeq = entries.length > 0 ? entries[entries.length - 1].seq : 0;
  useEffect(() => {
    if (!isTabActive) return;
    const el = logRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [isTabActive, entries.length, lastSeq]);

  return (
    <>
      <div class="glass-card terminal-card-glass">
        <div class="panel-header terminal-panel-header">
          <div class="terminal-header-text">
            <h2 class="panel-heading">Прямой терминал ELM327</h2>
            <p class="panel-sub" id="terminalStatsText">
              {stats}
            </p>
          </div>
          <div class="terminal-actions">
            <button
              id="btnExportRawLog"
              class="glass-btn btn-primary-glass btn-sm"
              type="button"
              title="Скачать или отправить сырой диагностический лог (.txt)"
              onClick={() => {
                void exportCurrentRawLog(host);
              }}
            >
              Экспорт лога
            </button>
            <button
              id="btnRawLogHistory"
              class="glass-btn btn-glass-secondary btn-sm"
              type="button"
              title="Автосохранённые сырые логи последних 5 сессий"
              onClick={() => {
                void openRawLogHistoryModal(host);
              }}
            >
              <span>
                Архив (<span id="rawLogHistoryCount">{archiveCount}</span>)
              </span>
            </button>
            <button
              class="glass-btn btn-glass-secondary btn-sm"
              type="button"
              onClick={() => clearTerminalSession(host)}
            >
              Очистить
            </button>
          </div>
        </div>

        <div class="terminal-display-glass" id="terminalLog" ref={logRef}>
          {entries.map((entry) => (
            <div key={entry.seq} class={`log-entry ${entry.type || 'info'}`}>
              {RawCommandLogger.formatTerminalLine(entry)}
            </div>
          ))}
        </div>

        <div class="terminal-input-bar">
          <input
            type="text"
            id="terminalInput"
            class="glass-input"
            placeholder="21 01 или ATZ"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellcheck={false}
            value={inputVal}
            onInput={(e) => {
              terminalInputValue.value = (e.currentTarget as HTMLInputElement).value;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void sendManualTerminalCommand(host);
              }
            }}
          />
          <button
            class="glass-btn btn-primary-glass"
            type="button"
            onClick={() => {
              void sendManualTerminalCommand(host);
            }}
          >
            Отправить
          </button>
        </div>
      </div>

      <RawLogHistoryModal host={host} />
    </>
  );
}
