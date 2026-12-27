/**
 * ElmBusTracker — кэш конфигурации шины и диагностика возможностей адаптера ELM327 / STN / vLinker.
 * Устраняет повторную отправку неизменившихся AT/ST/VT команд, определяет поддерживаемые расширения
 * чипа (AT I / ST I / VT I) и фиксирует внезапные перезагрузки адаптера и аномалии кадрирования.
 */

import { getActiveElmOptions } from './elm-options';
import type {
  AdapterDiagnosticsSummary,
  BusCommandOutcome,
  CanSegmentationResult,
  ElmBusTrackerLike,
  ElmChipType,
  ElmTransportLike
} from './types';

/**
 * Критичные AT-команды инициализации ELM327:
 * отказ любого из них на клонах v1.5+/v2.1/v2.2 указывает на урезанный чип ELM.
 */
export const CRITICAL_ELM_AT_CMDS = ['ATAL', 'ATSH', 'ATIIA', 'ATSW00', 'ATD0', 'ATFCSH'] as const;

export type CriticalElmAtCmd = (typeof CRITICAL_ELM_AT_CMDS)[number];

export interface ElmCloneCompatibility {
  versionNumber: number | null;
  rawVersion: string;
  /** ELM327 v1.3 и ниже (< 1.4): пропускаем AT FI и сразу шлём 81 */
  isLegacyV13: boolean;
  skipAtFi: boolean;
  /** Версия >= 1.5 (или не распознана, но есть отказы) + не-OK на критичных AT-командах */
  isSuspectedFakeClone: boolean;
  failedCommands: string[];
  warningMessage: string | null;
}

export function parseElmVersionNumber(raw: string | null | undefined): number | null {
  const src = String(raw || '').toUpperCase();
  const match = src.match(/ELM327\s*V(\d+\.\d+)/i);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function matchCriticalAtCmd(norm: string): CriticalElmAtCmd | null {
  if (norm === 'ATAL') return 'ATAL';
  if (norm.startsWith('ATSH')) return 'ATSH';
  if (norm.startsWith('ATIIA')) return 'ATIIA';
  if (norm === 'ATSW00') return 'ATSW00';
  if (norm === 'ATD0') return 'ATD0';
  if (norm.startsWith('ATFCSH')) return 'ATFCSH';
  return null;
}

export function evaluateElmCloneCompatibility(
  state: Partial<ElmBusTrackerLike> | null | undefined
): ElmCloneCompatibility {
  if (!state) {
    return {
      versionNumber: null,
      rawVersion: '',
      isLegacyV13: false,
      skipAtFi: false,
      isSuspectedFakeClone: false,
      failedCommands: [],
      warningMessage: null
    };
  }
  const rawVersion = String(state.elmVersion || '').trim();
  const versionNumber =
    typeof state.elmVersionNumber === 'number' && Number.isFinite(state.elmVersionNumber)
      ? state.elmVersionNumber
      : parseElmVersionNumber(rawVersion);

  const isLegacyV13 = versionNumber !== null && versionNumber > 0 && versionNumber < 1.4;
  const failedSet = new Set<string>();
  if (state.failedCriticalAtCmds) {
    for (const cmd of state.failedCriticalAtCmds) failedSet.add(cmd);
  }
  if (state.rejectedAtCmds) {
    for (const cmd of state.rejectedAtCmds) {
      const critical = matchCriticalAtCmd(ElmBusTracker.normalizeCmd(cmd));
      if (critical) failedSet.add(critical);
    }
  }
  const failedCommands = Array.from(failedSet);
  const isAdvancedChip = Boolean(state.supportsST || state.supportsVT);
  const isSuspectedFakeClone =
    !isAdvancedChip &&
    failedCommands.length > 0 &&
    (versionNumber === null || versionNumber >= 1.5);

  const warningMessage = isSuspectedFakeClone
    ? `Обнаружен урезанный клон ELM327 (${rawVersion || 'v2.1/v2.2'}): адаптер отклонил команды ${failedCommands.join(', ')}. Возможны сбои связи с ЭБУ — рекомендуется ELM327 v1.5 (PIC18F25K80) или vLinker/STN.`
    : null;

  return {
    versionNumber,
    rawVersion,
    isLegacyV13,
    skipAtFi: isLegacyV13,
    isSuspectedFakeClone,
    failedCommands,
    warningMessage
  };
}

export function logElmCloneWarningIfNeeded(
  elm: ElmTransportLike | null | undefined
): ElmCloneCompatibility {
  const compat = evaluateElmCloneCompatibility(elm?.state);
  if (compat.warningMessage && typeof elm?.log === 'function') {
    elm.log('warn', compat.warningMessage, {
      event: 'ELM_FAKE_CLONE_WARNING',
      elmVersion: compat.rawVersion,
      versionNumber: compat.versionNumber,
      failedCommands: compat.failedCommands
    });
  }
  return compat;
}

export class ElmBusTracker implements ElmBusTrackerLike {
  adapterResets = 0;
  atCommandFailures = 0;
  truncatedMultiFrames = 0;
  promptFramingErrors = 0;
  rejectedAtCmds = new Set<string>();
  failedCriticalAtCmds = new Set<string>();

  chipType: ElmChipType = 'unknown';
  elmVersion = '';
  elmVersionNumber: number | null = null;
  stnVersion = '';
  vlinkerVersion = '';
  supportsST = false;
  supportsVT = false;
  capabilitiesDetected = false;

  header: string | null = null;
  // undefined = неизвестно (неизвестно, активен ли фильтр); '' = явно сброшен через AT CRA / AT AR
  rxFilter: string | undefined = undefined;
  canMask: string | null = null;
  canFilter: string | null = null;
  canExtendedAddress: string | null = null;
  can29Priority: string | null = null;
  canFlowControl: boolean | null = null;
  kwpBaudRate: '10400' | '9600' | '4800' | null = null;
  protocol: string | null = null;
  adaptiveTiming: number | null = null;
  timeoutHex: string | null = null;
  headersOn: boolean | null = null;
  spacesOn: boolean | null = null;
  linefeedsOn: boolean | null = null;
  echoOn: boolean | null = null;
  canAutoFormat: boolean | null = null;
  allowLong: boolean | null = null;
  flowControlHeader: string | null = null;
  flowControlData: string | null = null;
  flowControlMode: string | null = null;
  stFlowControlPairs = new Set<string>();
  vtFlowControlPairs = new Set<string>();
  stnRxSeg = false;
  stnTxSeg = false;
  stnRxSegUnsupported = false;
  stnTxSegUnsupported = false;
  stFcPairsUnsupported = false;
  vtFcPairsUnsupported = false;
  canMaskOptUnsupported = false;

  constructor() {
    this.reset(true);
  }

  reset(clearIdentity = false): void {
    this.resetBusState();
    this.adapterResets = 0;
    this.atCommandFailures = 0;
    this.truncatedMultiFrames = 0;
    this.promptFramingErrors = 0;
    this.rejectedAtCmds = new Set();
    this.failedCriticalAtCmds = new Set();
    if (clearIdentity) {
      this.chipType = 'unknown';
      this.elmVersion = '';
      this.elmVersionNumber = null;
      this.stnVersion = '';
      this.vlinkerVersion = '';
      this.supportsST = false;
      this.supportsVT = false;
      this.capabilitiesDetected = false;
      this.stnRxSegUnsupported = false;
      this.stnTxSegUnsupported = false;
      this.stFcPairsUnsupported = false;
      this.vtFcPairsUnsupported = false;
      this.canMaskOptUnsupported = false;
    }
  }

  recordTruncatedMultiFrame(count = 1): void {
    const n = Number(count);
    if (Number.isFinite(n) && n > 0) {
      this.truncatedMultiFrames += Math.round(n);
    }
  }

  inspectRawFrame(rawResp: string): void {
    if (typeof rawResp !== 'string' || rawResp.length === 0) return;
    // Фиксируем обрыв сырого многострочного ответа адаптера без завершающего промпта '>'
    if ((rawResp.includes('\r') || rawResp.includes('\n')) && !rawResp.trimEnd().endsWith('>')) {
      this.promptFramingErrors += 1;
    }
  }

  shouldSkipAtFi(): boolean {
    return evaluateElmCloneCompatibility(this).skipAtFi;
  }

  resetBusState(): void {
    this.header = null;
    this.rxFilter = undefined;
    this.canMask = null;
    this.canFilter = null;
    this.canExtendedAddress = null;
    this.can29Priority = null;
    this.canFlowControl = null;
    this.kwpBaudRate = null;
    this.protocol = null;
    this.adaptiveTiming = null;
    this.timeoutHex = null;
    this.headersOn = null;
    this.spacesOn = null;
    this.linefeedsOn = null;
    this.echoOn = null;
    this.canAutoFormat = null;
    this.allowLong = null;
    this.flowControlHeader = null;
    this.flowControlData = null;
    this.flowControlMode = null;
    this.stFlowControlPairs = new Set();
    this.vtFlowControlPairs = new Set();
    this.stnRxSeg = false;
    this.stnTxSeg = false;
  }

  static normalizeCmd(cmd: string | null | undefined): string {
    return String(cmd || '')
      .replace(/\s+/g, '')
      .toUpperCase();
  }

  static isOkResponse(resp: string | null | undefined): boolean {
    const clean = String(resp || '')
      .replace(/[\s\r\n>]/g, '')
      .toUpperCase();
    return clean.includes('OK') && !/ERROR|\?/.test(clean);
  }

  isUnexpectedResetResponse(cmd: string, resp: string): boolean {
    const normCmd = ElmBusTracker.normalizeCmd(cmd);
    if (
      normCmd === 'ATZ' ||
      normCmd === 'ATWS' ||
      normCmd === 'ATI' ||
      normCmd === 'STI' ||
      normCmd === 'VTI' ||
      normCmd === 'AT@1'
    ) {
      return false;
    }
    const upper = String(resp || '').toUpperCase();
    return /ELM327\s*V\d|LV\s*RESET|STN\d{4}/.test(upper);
  }

  updateFromCommand(cmd: string, resp: string): BusCommandOutcome {
    const norm = ElmBusTracker.normalizeCmd(cmd);
    const rawResp = String(resp || '');
    const cleanResp = rawResp.replace(/[\s\r\n>]/g, '').toUpperCase();

    if (this.isUnexpectedResetResponse(norm, rawResp)) {
      this.adapterResets += 1;
      this.resetBusState();
      return { unexpectedReset: true };
    }

    if (norm === 'ATZ' || norm === 'ATWS' || norm === 'ATD') {
      this.resetBusState();
      if (norm === 'ATZ') {
        this.failedCriticalAtCmds.clear();
        if (/ELM327/i.test(rawResp)) {
          this.elmVersion = rawResp.replace(/[\r\n>]+/g, ' ').trim();
          this.elmVersionNumber = parseElmVersionNumber(this.elmVersion);
          if (this.chipType === 'unknown') this.chipType = 'elm327';
        }
      }
      return { unexpectedReset: false };
    }

    if (norm === 'ATI' && /ELM327/i.test(rawResp)) {
      this.elmVersion = rawResp.replace(/[\r\n>]+/g, ' ').trim();
      this.elmVersionNumber = parseElmVersionNumber(this.elmVersion);
      if (this.chipType === 'unknown') this.chipType = 'elm327';
      return { unexpectedReset: false };
    }

    if (norm === 'ATPC') {
      this.header = null;
      this.rxFilter = undefined;
      this.canMask = null;
      this.canFilter = null;
      this.canExtendedAddress = null;
      this.flowControlHeader = null;
      this.flowControlData = null;
      this.flowControlMode = null;
      this.stFlowControlPairs.clear();
      this.vtFlowControlPairs.clear();
      return { unexpectedReset: false };
    }

    const isAtOrSt = norm.startsWith('AT') || norm.startsWith('ST') || norm.startsWith('VT');
    if (!isAtOrSt) {
      return { unexpectedReset: false };
    }

    const criticalCmd = matchCriticalAtCmd(norm);

    if (cleanResp === '?' || cleanResp.includes('?')) {
      const prefix =
        criticalCmd ??
        (norm.startsWith('STCSEGT')
          ? 'STCSEGT'
          : norm.startsWith('STCSEGR')
            ? 'STCSEGR'
            : norm.startsWith('STCFCPA')
              ? 'STCFCPA'
              : norm.startsWith('VTFCTRA')
                ? 'VTFCTRA'
                : norm.startsWith('ATCM')
                  ? 'ATCM'
                  : norm.slice(0, Math.min(norm.length, 6)));
      this.rejectedAtCmds.add(prefix);
      if (norm === 'STCSEGT1' || norm === 'STCSEGT0') {
        this.stnTxSeg = false;
        this.stnTxSegUnsupported = true;
      } else if (norm === 'STCSEGR1' || norm === 'STCSEGR0') {
        this.stnRxSeg = false;
        this.stnRxSegUnsupported = true;
      } else if (norm.startsWith('STCFCPA')) {
        this.stFcPairsUnsupported = true;
      } else if (norm.startsWith('VTFCTRA')) {
        this.vtFcPairsUnsupported = true;
      } else if (norm.startsWith('ATCM')) {
        this.canMaskOptUnsupported = true;
      }
      if (criticalCmd) {
        this.failedCriticalAtCmds.add(criticalCmd);
      }
      if (norm.startsWith('AT')) {
        this.atCommandFailures += 1;
      }
      return { unexpectedReset: false, unsupported: true };
    }

    if (!ElmBusTracker.isOkResponse(rawResp)) {
      if (criticalCmd) {
        this.failedCriticalAtCmds.add(criticalCmd);
        this.rejectedAtCmds.add(criticalCmd);
        this.atCommandFailures += 1;
        return { unexpectedReset: false, unsupported: true };
      }
      return { unexpectedReset: false };
    }

    if (norm === 'ATE0') this.echoOn = false;
    else if (norm === 'ATE1') this.echoOn = true;
    else if (norm === 'ATL0') this.linefeedsOn = false;
    else if (norm === 'ATL1') this.linefeedsOn = true;
    else if (norm === 'ATS0') this.spacesOn = false;
    else if (norm === 'ATS1') this.spacesOn = true;
    else if (norm === 'ATH0') this.headersOn = false;
    else if (norm === 'ATH1') this.headersOn = true;
    else if (norm === 'ATAL') this.allowLong = true;
    else if (norm === 'ATNL') this.allowLong = false;
    else if (norm === 'ATCAF0') this.canAutoFormat = false;
    else if (norm === 'ATCAF1') this.canAutoFormat = true;
    else if (norm === 'ATCFC0') this.canFlowControl = false;
    else if (norm === 'ATCFC1') this.canFlowControl = true;
    else if (norm === 'ATIB10') this.kwpBaudRate = '10400';
    else if (norm === 'ATIB96') this.kwpBaudRate = '9600';
    else if (norm === 'ATIB48') this.kwpBaudRate = '4800';
    else if (/^ATAT[012]$/.test(norm)) this.adaptiveTiming = Number.parseInt(norm[4], 10);
    else if (/^ATST[0-9A-F]{2}$/.test(norm)) this.timeoutHex = norm.slice(4, 6);
    else if (/^ATSP[A0-9A-C]{1,2}$/.test(norm) || /^ATTP[A0-9A-C]{1,2}$/.test(norm)) {
      this.protocol = norm.slice(4);
      this.header = null;
      this.rxFilter = undefined;
      this.canMask = null;
      this.canFilter = null;
      this.canExtendedAddress = null;
      this.flowControlHeader = null;
      this.flowControlData = null;
      this.flowControlMode = null;
      this.stFlowControlPairs.clear();
      this.vtFlowControlPairs.clear();
      this.stnRxSeg = false;
      this.stnTxSeg = false;
    } else if (/^ATSH[0-9A-F]{3,8}$/.test(norm)) {
      this.header = norm.slice(4);
    } else if (norm === 'ATCRA' || norm === 'ATAR') {
      this.rxFilter = '';
      this.canMask = null;
      this.canFilter = null;
    } else if (/^ATCRA[0-9A-F]{3,8}$/.test(norm)) {
      this.rxFilter = norm.slice(5);
      this.canMask = null;
      this.canFilter = null;
    } else if (/^ATCM[0-9A-F]{3,8}$/.test(norm)) {
      this.canMask = norm.slice(4);
      this.rxFilter = undefined;
    } else if (/^ATCF[0-9A-F]{3,8}$/.test(norm)) {
      this.canFilter = norm.slice(4);
      this.rxFilter = undefined;
    } else if (norm === 'ATCEA' || norm === 'STCAF0') {
      this.canExtendedAddress = '';
    } else if (/^ATCEA[0-9A-F]{2}$/.test(norm)) {
      this.canExtendedAddress = norm.slice(5, 7);
    } else if (/^STCAF1,[0-9A-F]{2}$/.test(norm)) {
      this.canExtendedAddress = norm.slice(7, 9);
    } else if (/^ATCP[0-9A-F]{2}$/.test(norm)) {
      this.can29Priority = norm.slice(4, 6);
    } else if (/^ATIIA[0-9A-F]{2}$/.test(norm)) {
      this.header = null;
    } else if (/^ATFCSH[0-9A-F]{3,8}$/.test(norm)) {
      this.flowControlHeader = norm.slice(6);
    } else if (/^ATFCSD[0-9A-F]{2,16}$/.test(norm)) {
      this.flowControlData = norm.slice(6);
    } else if (/^ATFCSM[012]$/.test(norm)) {
      this.flowControlMode = norm.slice(6);
    } else if (norm === 'STCSEGR1') {
      this.stnRxSeg = true;
    } else if (norm === 'STCSEGR0') {
      this.stnRxSeg = false;
    } else if (norm === 'STCSEGT1') {
      this.stnTxSeg = true;
    } else if (norm === 'STCSEGT0') {
      this.stnTxSeg = false;
    } else if (norm === 'STCFCPC') {
      this.stFlowControlPairs.clear();
    } else if (norm.startsWith('STCFCPA')) {
      this.stFlowControlPairs.add(norm.slice(7));
    } else if (norm === 'VTFCTRC') {
      this.vtFlowControlPairs.clear();
    } else if (norm.startsWith('VTFCTRA')) {
      this.vtFlowControlPairs.add(norm.slice(7));
    }

    return { unexpectedReset: false };
  }

  isAlreadySet(cmd: string): boolean {
    const norm = ElmBusTracker.normalizeCmd(cmd);
    if (norm === 'ATE0') return this.echoOn === false;
    if (norm === 'ATE1') return this.echoOn === true;
    if (norm === 'ATL0') return this.linefeedsOn === false;
    if (norm === 'ATL1') return this.linefeedsOn === true;
    if (norm === 'ATS0') return this.spacesOn === false;
    if (norm === 'ATS1') return this.spacesOn === true;
    if (norm === 'ATH0') return this.headersOn === false;
    if (norm === 'ATH1') return this.headersOn === true;
    if (norm === 'ATAL') return this.allowLong === true;
    if (norm === 'ATNL') return this.allowLong === false;
    if (norm === 'ATCAF0') return this.canAutoFormat === false;
    if (norm === 'ATCAF1') return this.canAutoFormat === true;
    if (norm === 'ATCFC0') return this.canFlowControl === false;
    if (norm === 'ATCFC1') return this.canFlowControl === true;
    if (norm === 'ATIB10') return this.kwpBaudRate === '10400';
    if (norm === 'ATIB96') return this.kwpBaudRate === '9600';
    if (norm === 'ATIB48') return this.kwpBaudRate === '4800';
    if (/^ATAT[012]$/.test(norm)) return this.adaptiveTiming === Number.parseInt(norm[4], 10);
    if (/^ATST[0-9A-F]{2}$/.test(norm)) return this.timeoutHex === norm.slice(4, 6);
    if (/^ATSP[A0-9A-C]{1,2}$/.test(norm)) return this.protocol === norm.slice(4);
    if (/^ATSH[0-9A-F]{3,8}$/.test(norm)) return this.header === norm.slice(4);
    if (norm === 'ATCRA' || norm === 'ATAR') {
      return this.rxFilter === '' && this.canMask === null && this.canFilter === null;
    }
    if (/^ATCRA[0-9A-F]{3,8}$/.test(norm)) return this.rxFilter === norm.slice(5);
    if (/^ATCM[0-9A-F]{3,8}$/.test(norm)) return this.canMask === norm.slice(4);
    if (/^ATCF[0-9A-F]{3,8}$/.test(norm)) return this.canFilter === norm.slice(4);
    if (norm === 'ATCEA' || norm === 'STCAF0') return this.canExtendedAddress === '';
    if (/^ATCEA[0-9A-F]{2}$/.test(norm)) return this.canExtendedAddress === norm.slice(5, 7);
    if (/^STCAF1,[0-9A-F]{2}$/.test(norm)) return this.canExtendedAddress === norm.slice(7, 9);
    if (/^ATCP[0-9A-F]{2}$/.test(norm)) return this.can29Priority === norm.slice(4, 6);
    if (/^ATFCSH[0-9A-F]{3,8}$/.test(norm)) return this.flowControlHeader === norm.slice(6);
    if (/^ATFCSD[0-9A-F]{2,16}$/.test(norm)) return this.flowControlData === norm.slice(6);
    if (/^ATFCSM[012]$/.test(norm)) return this.flowControlMode === norm.slice(6);
    if (norm === 'STCSEGR1') return this.stnRxSeg === true;
    if (norm === 'STCSEGR0') return this.stnRxSeg === false;
    if (norm === 'STCSEGT1') return this.stnTxSeg === true;
    if (norm === 'STCSEGT0') return this.stnTxSeg === false;
    if (norm.startsWith('STCFCPA')) return this.stFlowControlPairs.has(norm.slice(7));
    if (norm.startsWith('VTFCTRA')) return this.vtFlowControlPairs.has(norm.slice(7));
    return false;
  }

  isOpenCanMask(is29Bit?: boolean): boolean {
    if (is29Bit === true) return this.canMask === '00000000';
    if (is29Bit === false) return this.canMask === '000';
    return this.canMask === '000' || this.canMask === '00000000';
  }

  private _resolveDiagnosticCanMask(
    rxFilter: string | null | undefined,
    is29Bit: boolean
  ): { mask: string; filter: string } | null {
    const rx = ElmBusTracker.normalizeCmd(rxFilter);
    if (is29Bit) {
      if (!rx || /^18DAF1[0-9A-F]{2}$/.test(rx)) {
        return { mask: '1FFFFF00', filter: '18DAF100' };
      }
      return null;
    }
    if (!rx || /^7E[8-9A-F]$/.test(rx)) {
      if (this.canMask === '700' && this.canFilter === '700') {
        return { mask: '700', filter: '700' };
      }
      return { mask: '7F8', filter: '7E8' };
    }
    if (/^7[0-9A-F]{2}$/.test(rx)) {
      return { mask: '700', filter: '700' };
    }
    return null;
  }

  hasDiagnosticCanMask(rxFilter?: string | null, is29Bit?: boolean): boolean {
    if (this.isOpenCanMask(is29Bit)) return true;
    const is29 = is29Bit ?? Boolean(this.canMask && this.canMask.length === 8);
    const desired = this._resolveDiagnosticCanMask(rxFilter, is29);
    if (!desired) return false;
    return this.canMask === desired.mask && this.canFilter === desired.filter;
  }

  /**
   * Устанавливает CAN/K-Line TX-заголовок по спецификации ELM327:
   * для 29-bit CAN ID (8 hex-символов, например `18DB33F1` / `18DA10F1`)
   * отправляет `AT CP <hi2>` + `AT SH <lo6>`, для 11-bit/K-Line — `AT SH <header>`.
   */
  async setTxHeader(elm: ElmTransportLike, headerHex: string, timeoutMs = 600): Promise<string> {
    const clean = ElmBusTracker.normalizeCmd(headerHex);
    if (!clean) return 'OK';
    if (/^[0-9A-F]{8}$/.test(clean)) {
      const priority = clean.slice(0, 2);
      const low6 = clean.slice(2);
      const cpResp = await this.sendIfChanged(elm, `AT CP ${priority}`, timeoutMs);
      if (!ElmBusTracker.isOkResponse(cpResp)) {
        return cpResp;
      }
      return this.sendIfChanged(elm, `AT SH ${low6}`, timeoutMs);
    }
    return this.sendIfChanged(elm, `AT SH ${headerHex.trim()}`, timeoutMs);
  }

  hasFlowControlPair(txHeader: string, rxHeader: string): boolean {
    const tx = ElmBusTracker.normalizeCmd(txHeader);
    const rx = ElmBusTracker.normalizeCmd(rxHeader);
    if (!tx || !rx) return false;
    const pairKey = `${tx},${rx}`;
    return this.stFlowControlPairs.has(pairKey) || this.vtFlowControlPairs.has(pairKey);
  }

  async sendIfChanged(elm: ElmTransportLike, cmd: string, timeoutMs = 600): Promise<string> {
    if (this.isAlreadySet(cmd)) {
      return 'OK';
    }
    const resp = await elm.send(cmd, timeoutMs);
    if (!elm || elm.state !== this) {
      this.updateFromCommand(cmd, resp);
    }
    return resp;
  }

  async detectAdapterCapabilities(
    elm: ElmTransportLike | null
  ): Promise<AdapterDiagnosticsSummary> {
    if (!elm?.isConnected) return this.getSummary();

    this.chipType = 'unknown';
    this.elmVersion = '';
    this.elmVersionNumber = null;
    this.stnVersion = '';
    this.vlinkerVersion = '';
    this.supportsST = false;
    this.supportsVT = false;
    this.stnRxSegUnsupported = false;
    this.stnTxSegUnsupported = false;
    this.stFcPairsUnsupported = false;
    this.vtFcPairsUnsupported = false;
    this.canMaskOptUnsupported = false;

    try {
      const ati = await elm.send('AT I', 600);
      const cleanAti = String(ati || '')
        .replace(/[\r\n>]+/g, ' ')
        .trim();
      if (cleanAti && !/^\?$|ERROR/i.test(cleanAti)) {
        this.elmVersion = cleanAti;
        this.elmVersionNumber = parseElmVersionNumber(cleanAti);
        this.chipType = 'elm327';
      }
    } catch {
      // ignore probe failure
    }

    try {
      const sti = await elm.send('ST I', 500);
      const cleanSti = String(sti || '')
        .replace(/[\r\n>]+/g, ' ')
        .trim();
      if (
        cleanSti &&
        !/\?|ERROR|NO\s*DATA/i.test(cleanSti) &&
        /STN|OBDLINK|VLINKER|VGATE/i.test(cleanSti)
      ) {
        this.stnVersion = cleanSti;
        this.supportsST = true;
        this.chipType = 'stn';
      }
    } catch {
      // ignore probe failure
    }

    try {
      const vti = await elm.send('VT I', 500);
      const cleanVti = String(vti || '')
        .replace(/[\r\n>]+/g, ' ')
        .trim();
      if (cleanVti && !/\?|ERROR|NO\s*DATA/i.test(cleanVti) && /VLINKER|VGATE|VT/i.test(cleanVti)) {
        this.vlinkerVersion = cleanVti;
        this.supportsVT = true;
        this.chipType = 'vlinker';
      }
    } catch {
      // ignore probe failure
    }

    this.capabilitiesDetected = true;
    if (typeof elm.log === 'function') {
      const chipLabel = this.supportsVT
        ? `vLinker (${this.vlinkerVersion || this.stnVersion || this.elmVersion})`
        : this.supportsST
          ? `STN (${this.stnVersion || this.elmVersion})`
          : this.elmVersion || 'ELM327';
      elm.log(
        'info',
        `Определён адаптер: ${chipLabel} [ST:${this.supportsST ? 'да' : 'нет'}, VT:${this.supportsVT ? 'да' : 'нет'}]`
      );
    }
    return this.getSummary();
  }

  /**
   * Активирует аппаратную сегментацию длинных CAN-кадров (`STCSEGR1` / `STCSEGT1`)
   * при подтверждённой поддержке ST/VT команд. При ответе `?` или отказе чипа
   * запоминает неподдерживаемость и безопасно откатывается на стандартный ISO-TP.
   */
  async configureCanSegmentation(
    elm: ElmTransportLike,
    options?: { enabled?: boolean; enableTx?: boolean; enableRx?: boolean; timeoutMs?: number }
  ): Promise<CanSegmentationResult> {
    const enabled = options?.enabled ?? getActiveElmOptions().stnSegmentation;
    const wantRx = options?.enableRx !== false;
    const wantTx = options?.enableTx !== false;
    const timeoutMs = options?.timeoutMs ?? 500;

    if (!enabled || !(this.supportsST || this.supportsVT)) {
      return {
        rxEnabled: this.stnRxSeg,
        txEnabled: this.stnTxSeg,
        active: this.stnRxSeg || this.stnTxSeg,
        fallbackToIsoTp: false
      };
    }

    let fellBack = false;

    if (wantRx && !this.stnRxSeg && !this.stnRxSegUnsupported) {
      const rxResp = await this.sendIfChanged(elm, 'STCSEGR1', timeoutMs).catch(() => '');
      if (!ElmBusTracker.isOkResponse(rxResp)) {
        this.stnRxSeg = false;
        this.stnRxSegUnsupported = true;
        fellBack = true;
      }
    } else if (wantRx && this.stnRxSegUnsupported) {
      fellBack = true;
    }

    if (wantTx && !this.stnTxSeg && !this.stnTxSegUnsupported) {
      const txResp = await this.sendIfChanged(elm, 'STCSEGT1', timeoutMs).catch(() => '');
      if (!ElmBusTracker.isOkResponse(txResp)) {
        this.stnTxSeg = false;
        this.stnTxSegUnsupported = true;
        fellBack = true;
      }
    } else if (wantTx && this.stnTxSegUnsupported) {
      fellBack = true;
    }

    if (fellBack && typeof elm.log === 'function') {
      elm.log(
        'info',
        `Аппаратная сегментация CAN (STCSEGR1=${this.stnRxSeg ? 'ON' : 'OFF'}, STCSEGT1=${this.stnTxSeg ? 'ON' : 'OFF'}) не полностью поддержана адаптером — используется стандартный ISO-TP`
      );
    }

    return {
      rxEnabled: this.stnRxSeg,
      txEnabled: this.stnTxSeg,
      active: this.stnRxSeg || this.stnTxSeg,
      fallbackToIsoTp: fellBack || (wantTx && !this.stnTxSeg) || (wantRx && !this.stnRxSeg)
    };
  }

  /**
   * Настраивает CAN-фильтр приёма (`AT CRA <ID>` / `AT CRA`), либо при включённой
   * оптимизации `optimizeAtcraWithAtcm` задаёт безопасную диагностическую пару
   * `AT CM` + `AT CF` (`7F8`/`7E8` для OBD-II 7E8..7EF, `700`/`700` для 11-bit UDS 7xx,
   * `1FFFFF00`/`18DAF100` для 29-bit 18DAF1xx), отсекая broadcast-трафик шины.
   * Нестандартные ID вне диагностического диапазона (например 6xx/5xx) используют `AT CRA`.
   */
  async applyRxFilter(
    elm: ElmTransportLike,
    rxFilter: string | null | undefined,
    options?: { optimizeAtcraWithAtcm?: boolean; is29Bit?: boolean; timeoutMs?: number }
  ): Promise<string> {
    const rx = ElmBusTracker.normalizeCmd(rxFilter);
    const timeoutMs = options?.timeoutMs ?? 500;
    const is29Bit = Boolean(options?.is29Bit);
    const useAtcmOpt =
      (options?.optimizeAtcraWithAtcm ?? getActiveElmOptions().optimizeAtcraWithAtcm) &&
      !this.canMaskOptUnsupported;

    if (useAtcmOpt) {
      const diagPair = this._resolveDiagnosticCanMask(rx, is29Bit);
      if (diagPair) {
        if (this.hasDiagnosticCanMask(rx, is29Bit)) {
          return 'OK';
        }
        const maskResp = await this.sendIfChanged(elm, `AT CM ${diagPair.mask}`, timeoutMs).catch(
          () => ''
        );
        if (ElmBusTracker.isOkResponse(maskResp)) {
          const filterResp = await this.sendIfChanged(
            elm,
            `AT CF ${diagPair.filter}`,
            timeoutMs
          ).catch(() => '');
          if (ElmBusTracker.isOkResponse(filterResp)) {
            return filterResp;
          }
        }
        this.canMaskOptUnsupported = true;
      }
    }

    const craCmd = rx ? `AT CRA ${rx}` : 'AT CRA';
    return this.sendIfChanged(elm, craCmd, timeoutMs);
  }

  async configureFlowControl(
    elm: ElmTransportLike,
    txHeader: string,
    rxHeader: string,
    fcData = '300000'
  ): Promise<boolean> {
    const tx = ElmBusTracker.normalizeCmd(txHeader);
    const rx = ElmBusTracker.normalizeCmd(rxHeader);
    if (!tx) return false;
    const pairKey = `${tx},${rx}`;

    if (this.supportsST && rx && !this.stFcPairsUnsupported) {
      if (this.stFlowControlPairs.has(pairKey)) {
        return true;
      }
      await this.configureCanSegmentation(elm);
      const pairCmd = `STCFCPA ${tx},${rx}`;
      const pairResp = await elm.send(pairCmd, 500).catch(() => '');
      if (!elm || elm.state !== this) {
        this.updateFromCommand(pairCmd, pairResp);
      }
      if (ElmBusTracker.isOkResponse(pairResp)) {
        return true;
      }
    }

    if (this.supportsVT && rx && !this.vtFcPairsUnsupported) {
      if (this.vtFlowControlPairs.has(pairKey)) {
        return true;
      }
      const vtCmd = `VTFCTRA ${tx},${rx}`;
      const vtResp = await elm.send(vtCmd, 500).catch(() => '');
      if (!elm || elm.state !== this) {
        this.updateFromCommand(vtCmd, vtResp);
      }
      if (ElmBusTracker.isOkResponse(vtResp)) {
        return true;
      }
    }

    await this.sendIfChanged(elm, `AT FCSH ${tx}`, 500).catch(() => {});
    await this.sendIfChanged(elm, `AT FCSD ${fcData}`, 500).catch(() => {});
    const fcsm = await this.sendIfChanged(elm, 'AT FCSM 1', 500).catch(() => '');
    return ElmBusTracker.isOkResponse(fcsm);
  }

  getSummary(): AdapterDiagnosticsSummary {
    return {
      chipType: this.chipType,
      elmVersion: this.elmVersion,
      elmVersionNumber: this.elmVersionNumber,
      stnVersion: this.stnVersion,
      vlinkerVersion: this.vlinkerVersion,
      supportsST: this.supportsST,
      supportsVT: this.supportsVT,
      protocol: this.protocol,
      header: this.header,
      rxFilter: this.rxFilter || null,
      canExtendedAddress: this.canExtendedAddress || null,
      can29Priority: this.can29Priority || null,
      canMask: this.canMask || null,
      canFilter: this.canFilter || null,
      canFlowControl: this.canFlowControl,
      stnRxSeg: this.stnRxSeg,
      stnTxSeg: this.stnTxSeg,
      kwpBaudRate: this.kwpBaudRate,
      adapterResets: this.adapterResets,
      atCommandFailures: this.atCommandFailures,
      truncatedMultiFrames: this.truncatedMultiFrames,
      promptFramingErrors: this.promptFramingErrors,
      failedCriticalAtCmds: Array.from(this.failedCriticalAtCmds)
    };
  }
}
