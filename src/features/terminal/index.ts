/**
 * Публичная точка входа вертикального среза «Терминал ELM327».
 */

import { h, render } from 'preact';
import { RawLogHistoryModal } from './RawLogHistoryModal';
import { classifyManualCommand, type ManualCommandClassification } from './safety';
import {
  appendTerminalEntry,
  clearAllRawLogs,
  clearTerminalSession,
  closeRawLogHistoryModal,
  deleteSavedRawLog,
  exportCurrentRawLog,
  exportSavedRawLog,
  formatRawLogMetaLine,
  formatRawLogReason,
  formatTerminalStats,
  isRawLogModalOpen,
  openRawLogHistoryModal,
  RAW_LOG_REASON_LABELS,
  rawLogArchiveCount,
  rawLogArchiveError,
  rawLogArchiveItems,
  refreshRawLogHistory,
  refreshRawLogHistoryCount,
  resetTerminalFeatureState,
  sendManualTerminalCommand,
  syncTerminalFromLogger,
  TERMINAL_VIEW_LIMIT,
  type TerminalHost,
  type TerminalProtocolLike,
  terminalEntries,
  terminalInputValue,
  terminalStatsText,
  terminalStore
} from './store';
import { TerminalTab, type TerminalTabProps } from './TerminalTab';

export interface MountedTerminalFeature {
  unmount(): void;
}

export function mountTerminalTab(
  container: HTMLElement | null | undefined,
  host: TerminalHost
): MountedTerminalFeature {
  if (!container || typeof container.insertBefore !== 'function') {
    return { unmount() {} };
  }
  render(h(TerminalTab, { host }), container);
  return {
    unmount() {
      render(null, container);
    }
  };
}

export type { ManualCommandClassification, TerminalHost, TerminalProtocolLike, TerminalTabProps };
export {
  appendTerminalEntry,
  classifyManualCommand,
  clearAllRawLogs,
  clearTerminalSession,
  closeRawLogHistoryModal,
  deleteSavedRawLog,
  exportCurrentRawLog,
  exportSavedRawLog,
  formatRawLogMetaLine,
  formatRawLogReason,
  formatTerminalStats,
  isRawLogModalOpen,
  openRawLogHistoryModal,
  RAW_LOG_REASON_LABELS,
  RawLogHistoryModal,
  rawLogArchiveCount,
  rawLogArchiveError,
  rawLogArchiveItems,
  refreshRawLogHistory,
  refreshRawLogHistoryCount,
  resetTerminalFeatureState,
  sendManualTerminalCommand,
  syncTerminalFromLogger,
  TERMINAL_VIEW_LIMIT,
  TerminalTab,
  terminalEntries,
  terminalInputValue,
  terminalStatsText,
  terminalStore
};
