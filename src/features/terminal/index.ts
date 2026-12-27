/**
 * Публичная точка входа вертикального среза «Терминал ELM327».
 */

export { classifyManualCommand } from './safety';
export {
  appendTerminalEntry,
  closeRawLogHistoryModal,
  formatRawLogMetaLine,
  formatRawLogReason,
  isRawLogModalOpen,
  openRawLogHistoryModal,
  refreshRawLogHistoryCount,
  resetTerminalFeatureState,
  sendManualTerminalCommand,
  syncTerminalFromLogger,
  TERMINAL_VIEW_LIMIT,
  type TerminalHost,
  type TerminalProtocolLike,
  terminalEntries,
  terminalStatsText
} from './store';
export { TerminalTab } from './TerminalTab';
