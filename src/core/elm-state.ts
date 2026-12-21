/**
 * ElmState — отслеживание состояния шины и возможностей адаптера ELM327 / STN1110-2120 / vLinker.
 * Исключает повторную отправку неизменившихся AT-команд (AT SH / AT CRA / AT ST / AT AT / AT H / AT CAF),
 * детектирует чип (AT I / ST I / VT I) и непредвиденные перезагрузки адаптера (LV RESET / ELM327 v...).
 */

import type {
  ElmChipType,
  ElmCommandUpdateResult,
  ElmStateProtocolLike,
  ElmStateSummary,
  ElmTransportLike
} from './types';

/**
 * Критичные AT-команды инициализации (референс OpenDiag Main.x2()/x1()):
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
  state: Partial<ElmStateProtocolLike> | null | undefined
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
  if (state.unsupportedAtCmds) {
    for (const cmd of state.unsupportedAtCmds) {
      const critical = matchCriticalAtCmd(ElmState.normalizeCmd(cmd));
      if (critical) failedSet.add(critical);
    }
  }
  const failedCommands = Array.from(failedSet);
  const isAdvancedChip = Boolean(state.supportsST || state.supportsVT);
  // OpenDiag Main.x1(): при версии >= 1.5 (или неизвестной версии) и наличии отказов AT-команд — урезанный клон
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

export class ElmState implements ElmStateProtocolLike {
  unexpectedResetCount = 0;
  badElmErrors = 0;
  unsupportedAtCmds = new Set<string>();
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
  // undefined = неизвестно (неизвестно, активен ли фильтр); '' = явно сброшен через AT CRA
  rxFilter: string | undefined = undefined;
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
  stnRxSeg = false;
  stnTxSeg = false;

  constructor() {
    this.reset(true);
  }

  reset(clearIdentity = false): void {
    this.resetBusState();
    this.unexpectedResetCount = 0;
    this.badElmErrors = 0;
    this.unsupportedAtCmds = new Set();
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
    }
  }

  shouldSkipAtFi(): boolean {
    return evaluateElmCloneCompatibility(this).skipAtFi;
  }

  resetBusState(): void {
    this.header = null;
    this.rxFilter = undefined;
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
    const normCmd = ElmState.normalizeCmd(cmd);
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

  updateFromCommand(cmd: string, resp: string): ElmCommandUpdateResult {
    const norm = ElmState.normalizeCmd(cmd);
    const rawResp = String(resp || '');
    const cleanResp = rawResp.replace(/[\s\r\n>]/g, '').toUpperCase();

    if (this.isUnexpectedResetResponse(norm, rawResp)) {
      this.unexpectedResetCount += 1;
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
      this.flowControlHeader = null;
      this.flowControlData = null;
      this.flowControlMode = null;
      this.stFlowControlPairs.clear();
      return { unexpectedReset: false };
    }

    const isAtOrSt = norm.startsWith('AT') || norm.startsWith('ST') || norm.startsWith('VT');
    if (!isAtOrSt) {
      return { unexpectedReset: false };
    }

    const criticalCmd = matchCriticalAtCmd(norm);

    if (cleanResp === '?' || cleanResp.includes('?')) {
      const prefix = criticalCmd ?? norm.slice(0, Math.min(norm.length, 6));
      this.unsupportedAtCmds.add(prefix);
      if (criticalCmd) {
        this.failedCriticalAtCmds.add(criticalCmd);
      }
      if (norm.startsWith('AT')) {
        this.badElmErrors += 1;
      }
      return { unexpectedReset: false, unsupported: true };
    }

    if (!ElmState.isOkResponse(rawResp)) {
      if (criticalCmd) {
        this.failedCriticalAtCmds.add(criticalCmd);
        this.unsupportedAtCmds.add(criticalCmd);
        this.badElmErrors += 1;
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
    else if (norm === 'ATCAF0') this.canAutoFormat = false;
    else if (norm === 'ATCAF1') this.canAutoFormat = true;
    else if (/^ATAT[012]$/.test(norm)) this.adaptiveTiming = Number.parseInt(norm[4], 10);
    else if (/^ATST[0-9A-F]{2}$/.test(norm)) this.timeoutHex = norm.slice(4, 6);
    else if (/^ATSP[A0-9A-C]{1,2}$/.test(norm) || /^ATTP[A0-9A-C]{1,2}$/.test(norm)) {
      this.protocol = norm.slice(4);
      // Смена протокола на строгих ELM327 сбрасывает заголовок, RX-фильтр и Flow Control
      this.header = null;
      this.rxFilter = undefined;
      this.flowControlHeader = null;
      this.flowControlData = null;
      this.flowControlMode = null;
      this.stFlowControlPairs.clear();
      this.stnRxSeg = false;
      this.stnTxSeg = false;
    } else if (/^ATSH[0-9A-F]{3,8}$/.test(norm)) {
      this.header = norm.slice(4);
    } else if (norm === 'ATCRA') {
      this.rxFilter = '';
    } else if (/^ATCRA[0-9A-F]{3,8}$/.test(norm)) {
      this.rxFilter = norm.slice(5);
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
    }

    return { unexpectedReset: false };
  }

  isAlreadySet(cmd: string): boolean {
    const norm = ElmState.normalizeCmd(cmd);
    if (norm === 'ATE0') return this.echoOn === false;
    if (norm === 'ATE1') return this.echoOn === true;
    if (norm === 'ATL0') return this.linefeedsOn === false;
    if (norm === 'ATL1') return this.linefeedsOn === true;
    if (norm === 'ATS0') return this.spacesOn === false;
    if (norm === 'ATS1') return this.spacesOn === true;
    if (norm === 'ATH0') return this.headersOn === false;
    if (norm === 'ATH1') return this.headersOn === true;
    if (norm === 'ATAL') return this.allowLong === true;
    if (norm === 'ATCAF0') return this.canAutoFormat === false;
    if (norm === 'ATCAF1') return this.canAutoFormat === true;
    if (/^ATAT[012]$/.test(norm)) return this.adaptiveTiming === Number.parseInt(norm[4], 10);
    if (/^ATST[0-9A-F]{2}$/.test(norm)) return this.timeoutHex === norm.slice(4, 6);
    if (/^ATSP[A0-9A-C]{1,2}$/.test(norm)) return this.protocol === norm.slice(4);
    if (/^ATSH[0-9A-F]{3,8}$/.test(norm)) return this.header === norm.slice(4);
    if (norm === 'ATCRA') return this.rxFilter === '';
    if (/^ATCRA[0-9A-F]{3,8}$/.test(norm)) return this.rxFilter === norm.slice(5);
    if (/^ATFCSH[0-9A-F]{3,8}$/.test(norm)) return this.flowControlHeader === norm.slice(6);
    if (/^ATFCSD[0-9A-F]{2,16}$/.test(norm)) return this.flowControlData === norm.slice(6);
    if (/^ATFCSM[012]$/.test(norm)) return this.flowControlMode === norm.slice(6);
    if (norm === 'STCSEGR1') return this.stnRxSeg === true;
    if (norm === 'STCSEGR0') return this.stnRxSeg === false;
    if (norm === 'STCSEGT1') return this.stnTxSeg === true;
    if (norm === 'STCSEGT0') return this.stnTxSeg === false;
    return false;
  }

  async sendIfChanged(elm: ElmTransportLike, cmd: string, timeoutMs = 600): Promise<string> {
    if (this.isAlreadySet(cmd)) {
      return 'OK';
    }
    const resp = await elm.send(cmd, timeoutMs);
    // elm.send() уже обновляет elm.state; не дублируем updateFromCommand() и счётчики ошибок
    if (!elm || elm.state !== this) {
      this.updateFromCommand(cmd, resp);
    }
    return resp;
  }

  async detectAdapterCapabilities(elm: ElmTransportLike | null): Promise<ElmStateSummary> {
    if (!elm?.isConnected) return this.getSummary();

    // Сбрасываем старые флаги чипа перед детекцией (при смене vLinker/STN на обычный ELM327)
    this.chipType = 'unknown';
    this.elmVersion = '';
    this.elmVersionNumber = null;
    this.stnVersion = '';
    this.vlinkerVersion = '';
    this.supportsST = false;
    this.supportsVT = false;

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

  async configureFlowControl(
    elm: ElmTransportLike,
    txHeader: string,
    rxHeader: string,
    fcData = '300000'
  ): Promise<boolean> {
    const tx = ElmState.normalizeCmd(txHeader);
    const rx = ElmState.normalizeCmd(rxHeader);
    if (!tx) return false;

    if (this.supportsST && rx) {
      const pairKey = `${tx},${rx}`;
      if (!this.stFlowControlPairs.has(pairKey)) {
        await this.sendIfChanged(elm, 'STCSEGR1', 500).catch(() => {});
        await this.sendIfChanged(elm, 'STCSEGT1', 500).catch(() => {});
        const pairResp = await elm.send(`STCFCPA ${tx},${rx}`, 500).catch(() => '');
        if (!elm || elm.state !== this) {
          this.updateFromCommand(`STCFCPA ${tx},${rx}`, pairResp);
        }
        if (ElmState.isOkResponse(pairResp)) {
          return true;
        }
      } else {
        return true;
      }
    }

    await this.sendIfChanged(elm, `AT FCSH ${tx}`, 500).catch(() => {});
    await this.sendIfChanged(elm, `AT FCSD ${fcData}`, 500).catch(() => {});
    const fcsm = await this.sendIfChanged(elm, 'AT FCSM 1', 500).catch(() => '');
    return ElmState.isOkResponse(fcsm);
  }

  getSummary(): ElmStateSummary {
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
      unexpectedResetCount: this.unexpectedResetCount,
      badElmErrors: this.badElmErrors,
      failedCriticalAtCmds: Array.from(this.failedCriticalAtCmds)
    };
  }
}
