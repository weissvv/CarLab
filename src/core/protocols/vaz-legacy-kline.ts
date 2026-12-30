/**
 * VazLegacyKlineProtocol — поддержка ранних KWP2000 ЭБУ ВАЗ (Fast Init через ELM327):
 *  - Январь 5.1 / 5.1.x (R83 / Евро-2)
 *  - Итэлма VS5.1 (R83 / Евро-2)
 *  - Bosch M1.5.4 (R83 / Евро-2)
 *  - Январь 7.2 (Евро-2 / R83, АЦП, ИМ и регуляторы ХХ / РХХ)
 *  - Bosch MP7.0 (Евро-2 / Евро-3, нестандартный адрес шины RADR=0x11, TADR=0xF1, TP=3E)
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { lookupDtc as lookupCatalogDtc } from '../dtc-catalog';
import { logElmCloneWarningIfNeeded } from '../elm-bus-tracker';
import {
  type ElmConnectionOptions,
  getActiveElmOptions,
  getSpacesAtCommand,
  normalizeElmOptions,
  resolveElmPollingTiming
} from '../elm-options';
import type {
  CustomPidDef,
  DtcCode,
  EcuFlagKey,
  EcuInfo,
  ElmTransportLike,
  Recorder2105Data,
  TelemetryData,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import {
  isBusInitErrorResponse,
  isLegacyElmV13,
  probeKlineBusActivity,
  sendFinalAtReset,
  tryNonstandardKwpFallback
} from './kline-helpers';
import {
  hasStoppedToken,
  isDesyncResponseForRequest,
  looksLikeKwpHeaderedFrame,
  parseKwpFrame,
  sendWithBusyRetry,
  stripDataErrorTail
} from './kwp-frame';
import type { M73ResetResult, M73SetpointOptions } from './m73';
import {
  type FirmwareIdentification,
  identifyEcuFirmware,
  VAZ_ECU_FAMILIES,
  type VazEcuFamily
} from './vaz-firmware-registry';
import {
  getLegacyVazBuiltInCustomPids,
  getLegacyVazBusConfig,
  getLegacyVazExtraFlagKeys,
  getLegacyVazExtraSensorIds,
  isLegacyVazFamily,
  J5_ACTUATOR_MAP,
  J72_ACTUATOR_MAP,
  type LegacyVazBusConfig,
  type LegacyVazFamilyId,
  type LegacyVazVariant,
  MP70_ACTUATOR_MAP,
  MP70_ADC_MEM_CMDS,
  MP70_RAM_CHANNELS,
  VAZ_LEGACY_J72_2104_CUSTOM_PIDS,
  VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS,
  VAZ_LEGACY_R83_CUSTOM_PIDS,
  type VazLegacyProtocolOptions
} from './vaz-legacy/catalog';
import {
  _bytesToMacCyrillic,
  _checkNegativeResponse,
  _cleanHex,
  _extractPayload,
  _formatDtc2Bytes,
  _hasPositiveSid,
  _hexToBytes,
  _isAtOk,
  _round2,
  _round3,
  _stripLeadingPending78,
  decodeRcoByte,
  encodeRcoByte,
  validateRcoValue
} from './vaz-legacy/codec';
import {
  parseJ72Frame2104,
  parseJanvar5Frame2101,
  parseJanvar5Frame2103,
  parseMp70Frame2101,
  parseMp70Frame2103,
  parseMp70ReadMemoryAdcByte,
  parseMp70ReadMemoryChannel,
  VazLegacyParsers
} from './vaz-legacy/parsers';
import { readKlineRecorder2105 } from './vaz-recorder';

export type { LegacyVazBusConfig, LegacyVazFamilyId, LegacyVazVariant, VazLegacyProtocolOptions };
export {
  decodeRcoByte,
  encodeRcoByte,
  getLegacyVazBuiltInCustomPids,
  getLegacyVazBusConfig,
  getLegacyVazExtraFlagKeys,
  getLegacyVazExtraSensorIds,
  isLegacyVazFamily,
  J5_ACTUATOR_MAP,
  J72_ACTUATOR_MAP,
  MP70_RAM_CHANNELS,
  parseJ72Frame2104,
  parseJanvar5Frame2101,
  parseJanvar5Frame2103,
  parseMp70Frame2101,
  parseMp70Frame2103,
  parseMp70ReadMemoryAdcByte,
  parseMp70ReadMemoryChannel,
  VAZ_LEGACY_J72_2104_CUSTOM_PIDS,
  VAZ_LEGACY_MP70_RAM_CUSTOM_PIDS,
  VAZ_LEGACY_R83_CUSTOM_PIDS,
  VazLegacyParsers,
  validateRcoValue
};

export class VazLegacyKlineProtocol extends BaseProtocol {
  static Parsers = VazLegacyParsers;
  static getBusConfig = getLegacyVazBusConfig;

  familyId: LegacyVazFamilyId;
  variant: LegacyVazVariant;
  busConfig: LegacyVazBusConfig;
  detectedFamily: VazEcuFamily;
  detectedMatch: FirmwareIdentification | null = null;
  detectedFirmware = '';
  detectedHardwareId = '';
  _abortActuatorTest = false;
  _lastFrame2101At = 0;
  _headersFallbackActive = false;
  _desyncResponseCount = 0;
  _mp70UseReadMemoryAdc = true;
  _mp70UnsupportedRamCmds = new Set<string>();
  _regulatorBusActive = false;
  latestRecorder: Recorder2105Data | null = null;
  private _pollTick = 0;
  private _adcTick = 0;
  private _supports2104: boolean | null = null;
  private _userCustomPids: CustomPidDef[];
  private _elmOptionsOverride: Partial<ElmConnectionOptions> | null;

  constructor(
    elm: ElmTransportLike,
    options: (VazLegacyProtocolOptions & Partial<VehicleProfile>) | null = null
  ) {
    const fam: LegacyVazFamilyId = isLegacyVazFamily(options?.ecuFamily)
      ? options.ecuFamily
      : 'vaz_j5';
    const famInfo = VAZ_ECU_FAMILIES[fam] || VAZ_ECU_FAMILIES.vaz_j5;
    super(elm, {
      id: options?.id || fam,
      name: options?.name || famInfo.name
    });
    this.familyId = fam;
    this.variant = options?.variant || 'auto';
    this.busConfig = getLegacyVazBusConfig(fam);
    this.detectedFamily = famInfo;
    this.detectedFirmware = options?.firmwareId || '';
    this.detectedHardwareId = options?.hardwareId || '';
    this.detectedMatch = options?.detectedMatch || null;
    this._userCustomPids = Array.isArray(options?.customPids) ? [...options.customPids] : [];
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this._syncVariantFromMatch();
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: fam === 'vaz_j72',
      obd2: true,
      vazBodyScan: true
    });
  }

  private _syncVariantFromMatch(): void {
    if (this.variant !== 'auto') return;
    const euro = this.detectedMatch?.euroClass;
    if (euro === 'R83') this.variant = 'r83';
    else if (euro === 'E2') this.variant = 'e2';
    else if (euro === 'E3') this.variant = 'e3';
  }

  private _getElmOptions(): ElmConnectionOptions {
    const active = getActiveElmOptions();
    if (!this._elmOptionsOverride) return active;
    return normalizeElmOptions({ ...active, ...this._elmOptionsOverride });
  }

  private _getKlineTimingCmds(): { atCmd: string; stCmd: string; customTiming: boolean } {
    return resolveElmPollingTiming(this._getElmOptions(), {
      atCmd: 'AT AT 2',
      stCmd: 'AT ST 19',
      fixedAutoStCmd: 'AT ST 32'
    });
  }

  private _headerForCmd(cmdHex: string): string {
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmt = (0x80 | byteLen).toString(16).toUpperCase();
    return `AT SH ${fmt} ${this.busConfig.radr} ${this.busConfig.tadr}`;
  }

  private _isInitOk(resp: string | null | undefined): boolean {
    const clean = String(resp || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!clean) return false;
    if (/ERROR|NODATA|UNABLE|\?|STOPPED|BUSBUSY|FBERROR/.test(clean)) return false;
    return (
      clean.includes('OK') ||
      clean.includes('C1') ||
      clean.includes(`81${this.busConfig.radr}${this.busConfig.tadr}`)
    );
  }

  private async _trackDesyncAndMaybeEnableHeaders(
    rawResp: string,
    reqSidHex: string
  ): Promise<boolean> {
    if (this._headersFallbackActive) return false;
    if (!isDesyncResponseForRequest(rawResp, reqSidHex)) {
      const sidByte = Number.parseInt(reqSidHex.slice(0, 2), 16);
      const expectedHex = ((sidByte + 0x40) & 0xff).toString(16).toUpperCase().padStart(2, '0');
      const cleaned = _cleanHex(stripDataErrorTail(rawResp).text);
      if (cleaned.startsWith(expectedHex)) {
        this._desyncResponseCount = 0;
      }
      return false;
    }

    this._desyncResponseCount += 1;
    if (this._desyncResponseCount < 2) return false;

    this._headersFallbackActive = true;
    this._desyncResponseCount = 0;
    if (this.elm?.isConnected) {
      await this.elm.send('AT H1', 500).catch(() => {});
    }
    this.elm.log(
      'warn',
      `KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа подряд на SID ${reqSidHex} (${this.detectedFamily.name}) — включён AT H1`
    );
    return true;
  }

  private _extractResponseForParser(raw: string): string | null {
    if (this._headersFallbackActive) {
      const parsedHdr = parseKwpFrame(raw);
      return parsedHdr.ok ? parsedHdr.payloadHex : null;
    }
    const { text: stripped, hadDataError } = stripDataErrorTail(raw);
    if (hadDataError && looksLikeKwpHeaderedFrame(raw)) {
      const parsedHdr = parseKwpFrame(raw);
      return parsedHdr.ok ? parsedHdr.payloadHex : null;
    }
    return stripped;
  }

  /**
   * Инициализация KWP2000 Fast Init для раннего ВАЗ (AT IIA 10 для Я5.1/M1.5.4/VS5.1/Я7.2, AT IIA 11 для Bosch MP7.0).
   */
  async initEcu(options?: {
    skipAtReset?: boolean;
    skipFastInit?: boolean;
    initialHeadersFallback?: boolean;
  }): Promise<boolean> {
    this.isInitialized = false;
    this._headersFallbackActive = Boolean(options?.initialHeadersFallback);
    this._desyncResponseCount = 0;
    this._mp70UseReadMemoryAdc = true;
    this._mp70UnsupportedRamCmds.clear();
    this._regulatorBusActive = false;
    this._pollTick = 0;
    this._adcTick = 0;
    this._supports2104 = null;
    this.latestData = BaseProtocol.createEmptyData();

    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);

    if (!options?.skipFastInit) {
      if (!options?.skipAtReset) {
        await this.elm.send('AT Z', 1500).catch(() => {});
        await this.delay(100);
      }
      for (const cmd of [
        'AT E0',
        'AT L0',
        spacesCmd,
        'AT H0',
        'AT AL',
        'AT SW 00',
        'AT AT 0',
        'AT ST 40',
        'AT SP 5',
        this.busConfig.iiaCmd,
        this.busConfig.initHeader
      ]) {
        await this.elm.send(cmd, 500).catch(() => '');
      }
      logElmCloneWarningIfNeeded(this.elm);

      let initResp = '';
      let busInitErrors = 0;
      const legacyV13 = !elmOpts.bypassKlineInit && isLegacyElmV13(this.elm);

      if (elmOpts.bypassKlineInit) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const bi = await this.elm.send('AT BI', 1200).catch(() => '');
          if (hasStoppedToken(bi)) {
            await this.delay(200);
            continue;
          }
          initResp = await this.elm.send('81', 2200).catch(() => '');
          if (hasStoppedToken(initResp)) {
            await this.delay(200);
            continue;
          }
          if (isBusInitErrorResponse(initResp)) busInitErrors++;
          if (this._isInitOk(initResp)) break;
          if (attempt < 2) await this.delay(200);
        }
      } else if (legacyV13) {
        this.elm.log(
          'info',
          `ELM327 v1.3 и ниже: пропуск AT FI (RADR=0x${this.busConfig.radr}), отправка 81...`
        );
        for (let attempt = 0; attempt < 3; attempt++) {
          initResp = await this.elm.send('81', 2200).catch(() => '');
          if (hasStoppedToken(initResp)) {
            await this.delay(200);
            continue;
          }
          if (isBusInitErrorResponse(initResp)) busInitErrors++;
          if (this._isInitOk(initResp)) break;
          if (attempt < 2) await this.delay(200);
        }
      } else {
        for (let attempt = 0; attempt < 3; attempt++) {
          initResp = await this.elm.send('AT FI', 2200).catch(() => '');
          if (hasStoppedToken(initResp)) {
            await this.delay(200);
            continue;
          }
          if (isBusInitErrorResponse(initResp)) busInitErrors++;
          if (this._isInitOk(initResp)) break;
          if (attempt < 2) await this.delay(200);
        }
      }

      if (!this._isInitOk(initResp)) {
        const fallbackKwp = await tryNonstandardKwpFallback(this.elm, this.busConfig.radr);
        if (fallbackKwp.ok) {
          if (fallbackKwp.nonstandardKwp) {
            this._headersFallbackActive = true;
          }
          if (fallbackKwp.firmware) {
            this.detectedFirmware = fallbackKwp.firmware;
          }
        } else {
          let diagHint = '';
          if (busInitErrors >= 3) {
            const probe = await probeKlineBusActivity(this.elm);
            diagHint = `. ${probe.hint}`;
          }
          throw new Error(
            `ЭБУ ${this.detectedFamily.name} не ответил по K-Line (RADR=${this.busConfig.radr}, AT FI)${diagHint}`
          );
        }
      }

      // Чтение идентификации прошивки для точного определения R83 / E2 / E3.
      // На Bosch MP7.0 (OpenDiag d9.java) опрашиваем `21 94` (ПО, до 10 байт) и `21 91` (каталожный №, до 16 байт).
      // На Январь 7.2 `1A 91` отдаёт каталожный номер блока (hardwareId), а `1A 9A` — код ПО (softwareId).
      const readIdentAscii = async (q: string, maxDataBytes?: number): Promise<string> => {
        const resp = await this.elm.send(q, 1200).catch(() => '');
        let b: Uint8Array;
        if (this._headersFallbackActive) {
          const parsedId = parseKwpFrame(resp);
          if (!parsedId.ok) return '';
          b = parsedId.payloadBytes;
        } else {
          const cleanIdHex = _stripLeadingPending78(
            _cleanHex(stripDataErrorTail(resp).text),
            q.slice(0, 2)
          );
          b = _hexToBytes(cleanIdHex);
        }
        if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
          const end = maxDataBytes ? Math.min(b.length, 2 + maxDataBytes) : b.length;
          const ascii = _bytesToMacCyrillic(b, 2, end);
          if (ascii.length >= 3) return ascii;
        }
        return '';
      };

      if (this.familyId === 'vaz_mp70') {
        const mpSw94 = await readIdentAscii('2194', 10);
        const mpHw91 = await readIdentAscii('2191', 16);
        if (mpHw91) this.detectedHardwareId = mpHw91;
        if (mpSw94) this.detectedFirmware = mpSw94;
        if (!this.detectedFirmware && !this.detectedHardwareId) {
          const id91 = await readIdentAscii('1A91');
          const id9A = await readIdentAscii('1A9A');
          if (id91 && id9A) {
            this.detectedHardwareId = id91;
            this.detectedFirmware = id9A;
          } else if (id9A) {
            this.detectedFirmware = id9A;
          } else if (id91) {
            this.detectedFirmware = id91;
            if (/\d{4,5}-1411020-\d{2}/i.test(id91)) {
              this.detectedHardwareId = id91;
            }
          }
        }
      } else {
        const id91 = await readIdentAscii('1A91');
        const id9A = await readIdentAscii('1A9A');
        if (id91 && id9A) {
          this.detectedHardwareId = id91;
          this.detectedFirmware = id9A;
        } else if (id9A) {
          this.detectedFirmware = id9A;
        } else if (id91) {
          this.detectedFirmware = id91;
          if (/\d{4,5}-1411020-\d{2}/i.test(id91)) {
            this.detectedHardwareId = id91;
          }
        } else {
          for (const q of ['1A80', '2180']) {
            const fallbackId = await readIdentAscii(q);
            if (fallbackId) {
              this.detectedFirmware = fallbackId;
              break;
            }
          }
        }
      }

      if (this.detectedFirmware || this.detectedHardwareId) {
        const match = identifyEcuFirmware({
          softwareId: this.detectedFirmware,
          hardwareId: this.detectedHardwareId,
          busHint: 'KLINE'
        });
        if (match) {
          this.detectedMatch = match;
          if (isLegacyVazFamily(match.familyId) && this.familyId !== 'vaz_mp70') {
            this.familyId = match.familyId;
            this.detectedFamily = VAZ_ECU_FAMILIES[match.familyId] || this.detectedFamily;
            this.capabilities.recorder2105 = this.familyId === 'vaz_j72';
          }
          this._syncVariantFromMatch();
        }
      }
    }

    const timing = this._getKlineTimingCmds();
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});

    this.isInitialized = true;
    this.elm.log(
      'info',
      `Ранний ВАЗ K-Line активен: ${this.detectedMatch?.name || this.detectedFamily.name} (RADR=0x${this.busConfig.radr}, TP=${this.busConfig.tpCmd})`
    );
    return true;
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    if (this.elm?.isConnected) {
      await this.elm.send('AT PC', 400).catch(() => {});
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  async restoreBusConfig(): Promise<boolean> {
    this._regulatorBusActive = false;
    if (!this.elm?.isConnected) return false;
    const timing = this._getKlineTimingCmds();
    await this.elm.send(this._headersFallbackActive ? 'AT H1' : 'AT H0', 500).catch(() => {});
    await this.elm.send(this.busConfig.initHeader, 500).catch(() => {});
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});
    return true;
  }

  private _sendKwp(cmd: string, timeoutMs = 1200): Promise<string> {
    return sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      delayFn: (ms) => this.delay(ms)
    });
  }

  override isPureObd2(): boolean {
    return false;
  }

  override isNativeKline(): boolean {
    return true;
  }

  override getKeepAliveCommand(): string {
    return this.busConfig.tpCmd || '3E';
  }

  override getDisplayName(): string {
    return this.detectedMatch?.name || this.detectedFamily.name || this.protocolName;
  }

  override getKlineReinitConfig(): { iiaCmd: string; initHeader: string } {
    return {
      iiaCmd: `AT IIA ${this.busConfig.radr}`,
      initHeader: this.busConfig.initHeader
    };
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    return getLegacyVazExtraSensorIds(this.familyId, {
      variant: this.variant,
      supports2104: this._supports2104
    });
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    return getLegacyVazExtraFlagKeys(this.familyId);
  }

  get customPids(): CustomPidDef[] {
    const builtIn = getLegacyVazBuiltInCustomPids(this.familyId, {
      variant: this.variant,
      supports2104: this._supports2104,
      mp70UseReadMemoryAdc: this._mp70UseReadMemoryAdc,
      mp70UnsupportedRamCmds: this._mp70UnsupportedRamCmds
    });
    const userPids = this._userCustomPids;
    if (userPids.length === 0) return builtIn;
    const byId = new Map<string, number>();
    for (let i = 0; i < builtIn.length; i++) {
      byId.set(builtIn[i].id, i);
    }
    for (const p of userPids) {
      if (!p?.id) continue;
      const existingIdx = byId.get(p.id);
      if (existingIdx !== undefined) {
        builtIn[existingIdx] = p;
      } else {
        byId.set(p.id, builtIn.length);
        builtIn.push(p);
      }
    }
    return builtIn;
  }

  addCustomPid(pid: CustomPidDef): void {
    const idx = this._userCustomPids.findIndex((p) => p.id === pid.id);
    if (idx >= 0) this._userCustomPids[idx] = { ...pid };
    else this._userCustomPids.push({ ...pid });
  }

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const hdr = this._headerForCmd(this.busConfig.tpCmd);
    try {
      if (hdr !== this.busConfig.initHeader) {
        await this.elm.send(hdr, 400).catch(() => {});
      }
      const r = await this._sendKwp(this.busConfig.tpCmd, 700);
      await this._trackDesyncAndMaybeEnableHeaders(r, '3E');
      if (this._headersFallbackActive) {
        const parsed = parseKwpFrame(r);
        return (
          parsed.ok && (parsed.payloadHex.startsWith('7E') || parsed.payloadHex.startsWith('7F3E'))
        );
      }
      const cleaned = _cleanHex(stripDataErrorTail(r).text);
      return cleaned.includes('7E');
    } catch {
      return false;
    } finally {
      if (hdr !== this.busConfig.initHeader && this.elm?.isConnected) {
        await this.elm.send(this.busConfig.initHeader, 400).catch(() => {});
      }
    }
  }

  async pollCycle(): Promise<TelemetryData | null> {
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await this._sendKwp('2101', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;

    const parsed =
      this.familyId === 'vaz_mp70'
        ? parseMp70Frame2101(frameInput, {
            variant: this.variant,
            target: this.latestData
          })
        : parseJanvar5Frame2101(frameInput, {
            variant: this.variant,
            target: this.latestData
          });
    if (!parsed) return null;
    if (this.variant === 'auto') {
      const payload = _extractPayload(frameInput, 0x61, false);
      if (payload && payload[1] === 0x01) {
        if (this.familyId === 'vaz_mp70') {
          this.variant = payload.length >= 47 ? 'e3' : 'e2';
        } else {
          this.variant = payload.length <= 35 ? 'r83' : 'e2';
        }
      }
    }
    this._lastFrame2101At = Date.now();
    this._pollTick += 1;

    // Раз в 4 цикла читаем `21 04` (пропуски по цилиндрам Январь 7.2), если блок не отклонил его 7F 21
    if (this.familyId === 'vaz_j72' && this._supports2104 !== false && this._pollTick % 4 === 0) {
      const raw04 = await this.elm.send('2104', 1100).catch(() => '');
      const frame04 = this._extractResponseForParser(raw04);
      if (frame04 && parseJ72Frame2104(frame04, { target: this.latestData })) {
        this._supports2104 = true;
      } else if (_checkNegativeResponse(raw04, '21')) {
        this._supports2104 = false;
      }
    }

    return this.latestData;
  }

  async pollAdcCycle(): Promise<TelemetryData | null> {
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const sinceMain = this._lastFrame2101At
      ? Date.now() - this._lastFrame2101At
      : Number.POSITIVE_INFINITY;
    if (this._adcTick > 0 && sinceMain >= 2800) {
      const syncData = await this.pollCycle().catch(() => null);
      if (syncData) {
        this._adcTick = 0;
      }
    }
    if (this.familyId === 'vaz_mp70') {
      const mpData = await this._pollMp70AdcCycle();
      if (mpData) this._adcTick += 1;
      return mpData;
    }
    const raw = await this._sendKwp('2103', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseJanvar5Frame2103(frameInput, {
      target: this.latestData,
      familyId: this.familyId,
      variant: this.variant
    });
    if (!parsed) return null;
    this._adcTick += 1;
    return this.latestData;
  }

  private async _pollMp70AdcCycle(): Promise<TelemetryData | null> {
    // Сначала пробуем нативные команды ReadMemoryByAddress `23 40 00 xx 01` (40000001..40000D01)
    if (this._mp70UseReadMemoryAdc) {
      await this.elm.send(this._headerForCmd('2340000001'), 500).catch(() => {});
      let okCount = 0;
      const isE3 = this.variant === 'e3';
      if (!this.latestData.customSensors) this.latestData.customSensors = {};
      try {
        for (const ch of MP70_ADC_MEM_CMDS) {
          if (ch.e3Only && !isE3) continue;
          if (this._mp70UnsupportedRamCmds.has(ch.cmd)) continue;
          const raw = await this._sendKwp(ch.cmd, 900).catch(() => '');
          const nrc = _checkNegativeResponse(raw, '23');
          if (nrc === '11') {
            // Сервис 23 (ReadMemoryByAddress) не поддерживается блоком — откат на 21 03
            this._mp70UseReadMemoryAdc = false;
            break;
          }
          if (nrc) {
            // Конкретный адрес RAM отклонён ЭБУ (NRC 12/22/31/33 и др.) — автоотключение адреса
            this._mp70UnsupportedRamCmds.add(ch.cmd);
            continue;
          }
          const val = parseMp70ReadMemoryAdcByte(raw, this._headersFallbackActive);
          if (val === null) continue;
          okCount += 1;
          const phys = ch.scale === 'volt' ? _round2(val * 0.0943) : _round3((val * 5.0) / 256);
          if (ch.key === 'knock') {
            this.latestData.knockVolt = phys;
            this.latestData.customSensors.adcKnockBg = phys;
          } else {
            this.latestData.adc[ch.key] = phys;
          }
          if (ch.customSensorKey) {
            this.latestData.customSensors[ch.customSensorKey] = phys;
          }
        }
      } finally {
        await this.elm.send(this.busConfig.initHeader, 400).catch(() => {});
      }
      if (okCount >= 3) {
        this.latestData.timestamp = Date.now();
        return this.latestData;
      }
    }

    // Резервный вариант: стандартный KWP 21 03 -> 61 03
    const raw = await this._sendKwp('2103', 1200);
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseMp70Frame2103(frameInput, { target: this.latestData });
    return parsed ? this.latestData : null;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send(this._headerForCmd('1800FF00'), 500).catch(() => {});
    try {
      let raw = await this.elm.send('1800FF00', 2200);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
      if (hasStoppedToken(raw) && this.elm?.isConnected) {
        await this.delay(200);
        raw = await this.elm.send('1800FF00', 2200);
      }
      const bytes =
        _extractPayload(raw, 0x58, this._headersFallbackActive) ||
        _extractPayload(raw, 0x57, this._headersFallbackActive);
      if (!bytes || bytes.length < 2) {
        const nrc = _checkNegativeResponse(raw, '18');
        if (nrc) {
          throw new Error(`ЭБУ ${this.detectedFamily.name} отклонил запрос ошибок (7F 18 ${nrc})`);
        }
        if (!raw || /NO\s*DATA|ERROR|UNABLE|STOPPED|\?/i.test(raw)) {
          throw new Error(
            `ЭБУ ${this.detectedFamily.name} не ответил на запрос ошибок (проверьте зажигание)`
          );
        }
        throw new Error(
          `Некорректный ответ ЭБУ ${this.detectedFamily.name} на запрос ошибок: ${String(raw).slice(0, 32) || 'пусто'}`
        );
      }
      const count = bytes[1];
      if (count === 0) return [];
      const ecuLabel = this.detectedMatch?.name || this.detectedFamily.name;
      const dtcs: DtcCode[] = [];
      for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
        const b1 = bytes[i];
        const b2 = bytes[i + 1];
        const st = bytes[i + 2];
        if (b1 === 0 && b2 === 0) continue;
        const code = _formatDtc2Bytes(b1, b2);
        // OpenDiag Main.java (I1=64/0x40 текущая, H1=32/0x20 сохранённая) и a2.java
        const isActive = (st & 0x40) !== 0;
        const isStored = (st & 0x20) !== 0;
        dtcs.push({
          code,
          desc: lookupCatalogDtc(code, { system: 'engine', brand: 'vaz' }),
          ecu: ecuLabel,
          statusByte: st,
          isActive,
          statusText:
            isActive && isStored
              ? 'Текущая / Сохранённая (KWP)'
              : isActive
                ? 'Текущая (KWP)'
                : 'Сохранённая (KWP)'
        });
      }
      return dtcs;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async clearDtcCodes(): Promise<boolean> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST FF', 500).catch(() => {});
    await this.elm.send(this._headerForCmd('14FF00'), 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 3500);
      if (_extractPayload(raw, 0x54, this._headersFallbackActive) !== null) return true;
      // OpenDiag s3.java / g4.java: часть прошивок принимает `14 00 00` вместо `14 FF 00`
      const nrc = _checkNegativeResponse(raw, '14');
      if (nrc === '12' || nrc === '31' || nrc === '22') {
        const fbRaw = await this.elm.send('140000', 3500).catch(() => '');
        return _extractPayload(fbRaw, 0x54, this._headersFallbackActive) !== null;
      }
      return false;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readRecorder2105(): Promise<Recorder2105Data> {
    if (this.familyId !== 'vaz_j72') {
      throw new Error(`Регистратор 21 05 не поддерживается для ${this.detectedFamily.name}`);
    }
    const parsed = await readKlineRecorder2105(this.elm, {
      ecuLabel: this.detectedMatch?.name || this.detectedFamily.name,
      initHeader: this.busConfig.initHeader,
      requireHeadered: this._headersFallbackActive,
      schema: 'j72',
      restoreBusConfig: () => this.restoreBusConfig(),
      onRawResponse: (raw) => this._trackDesyncAndMaybeEnableHeaders(raw, '21')
    });
    this.latestRecorder = parsed;
    return parsed;
  }

  private async _readKwp1AField(subIdHex: string, maxDataBytes?: number): Promise<string> {
    if (!this.elm?.isConnected) return '';
    const subByte = Number.parseInt(subIdHex, 16);
    const raw = await this.elm.send(`1A${subIdHex}`, 1100).catch(() => '');
    const b = _extractPayload(raw, 0x5a, this._headersFallbackActive);
    if (!b || b.length <= 2 || b[1] !== subByte) return '';
    const end = maxDataBytes ? Math.min(b.length, 2 + maxDataBytes) : b.length;
    return _bytesToMacCyrillic(b, 2, end);
  }

  private async _readKwp21FieldBytes(subIdHex: string): Promise<Uint8Array | null> {
    if (!this.elm?.isConnected) return null;
    const subByte = Number.parseInt(subIdHex, 16);
    const raw = await this.elm.send(`21${subIdHex}`, 1100).catch(() => '');
    const b = _extractPayload(raw, 0x61, this._headersFallbackActive);
    if (!b || b.length <= 2 || b[1] !== subByte) return null;
    return b;
  }

  private async _readKwp21Field(
    subIdHex: string,
    rawHex = false,
    maxDataBytes?: number
  ): Promise<string> {
    const b = await this._readKwp21FieldBytes(subIdHex);
    if (!b) return '';
    const end = maxDataBytes ? Math.min(b.length, 2 + maxDataBytes) : b.length;
    if (rawHex) {
      return Array.from(b.subarray(2, end))
        .map((v) => v.toString(16).toUpperCase().padStart(2, '0'))
        .join('');
    }
    return _bytesToMacCyrillic(b, 2, end);
  }

  async readEcuInfo(): Promise<EcuInfo> {
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    let recorder: Recorder2105Data | undefined;
    if (this.familyId === 'vaz_j72') {
      try {
        recorder = await this.readRecorder2105();
      } catch (err) {
        if (!this.elm?.isConnected) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.elm.log('warn', `Регистратор 21 05 (${this.detectedFamily.name}) недоступен: ${msg}`);
      }
    }

    // Паспортные поля KWP2000:
    //  - MP7.0 (OpenDiag d9.java): 21 91, 92, 94, 95, 98, 99
    //  - Январь 7.2 (OpenDiag i9.java / r8.java): 1A 90..9C + 21 A0..A3
    //  - Январь 5.1 / VS5.1 / M1.5.4: 1A 91..9C с откатом на e9.java (`21 80`, `21 90`) и d9.java (`21 91..99`)
    let model90 = '';
    let hw91 = '';
    let supplier92 = '';
    let swCode94 = '';
    let swVer95 = '';
    let engine97 = '';
    let spare98 = '';
    let date99 = '';
    let diag9A = '';
    let calVer9C = '';
    let immoA0 = '';
    let bodySerialA1 = '';
    let engineSerialA2 = '';
    let mfgDateA3 = '';

    if (this.elm?.isConnected) {
      try {
        await this.elm.send('AT AT 0', 500).catch(() => {});
        await this.elm.send('AT ST 40', 500).catch(() => {});
        await this.elm.send(this.busConfig.initHeader, 500).catch(() => {});
        if (this.familyId === 'vaz_mp70') {
          // OpenDiag d9.java: точная обрезка длин полей 61 91..99 (16, 10, 10, 5, 7, 10 байт)
          hw91 = await this._readKwp21Field('91', false, 16);
          supplier92 = await this._readKwp21Field('92', false, 10);
          swCode94 = await this._readKwp21Field('94', false, 10);
          swVer95 = await this._readKwp21Field('95', false, 5);
          spare98 = await this._readKwp21Field('98', false, 7);
          date99 = await this._readKwp21Field('99', false, 10);
        } else {
          if (this.familyId === 'vaz_j72') {
            model90 = await this._readKwp1AField('90');
          }
          hw91 = await this._readKwp1AField('91');
          diag9A = await this._readKwp1AField('9A');
          supplier92 = await this._readKwp1AField('92');
          swCode94 = await this._readKwp1AField('94');
          engine97 = await this._readKwp1AField('97');
          if (this.familyId === 'vaz_j72') {
            spare98 = await this._readKwp1AField('98');
          }
          date99 = await this._readKwp1AField('99');
          calVer9C = await this._readKwp1AField('9C');
          if (this.familyId === 'vaz_j72') {
            immoA0 = await this._readKwp21Field('A0', true);
            bodySerialA1 = await this._readKwp21Field('A1');
            engineSerialA2 = await this._readKwp21Field('A2');
            mfgDateA3 = await this._readKwp21Field('A3');
          } else if (!hw91 && !diag9A && !swCode94) {
            // Откат на OpenDiag e9.java (`21 80`/`21 90`) и d9.java (`21 91..99`) для ранних Я5/VS5.1/M1.5.4
            const b2180 = await this._readKwp21FieldBytes('80');
            if (b2180) {
              if (b2180.length >= 34) {
                // OpenDiag e9.java:25-60:
                //  b[2..18]  (hex 0..32)  = каталожный №
                //  b[19..26] (hex 34..48) = поставщик
                //  b[26..34] (hex 48..64) = код ПО
                //  b[34..36] (hex 64..68) = версия ЭБУ (hex)
                //  b[36..38] (hex 68..72) = версия калибровки (hex)
                hw91 = _bytesToMacCyrillic(b2180, 2, 18);
                supplier92 = _bytesToMacCyrillic(b2180, 19, 26);
                swCode94 = _bytesToMacCyrillic(b2180, 26, 34);
                if (b2180.length >= 36) {
                  swVer95 = Array.from(b2180.subarray(34, 36))
                    .map((v) => v.toString(16).toUpperCase().padStart(2, '0'))
                    .join('');
                }
                if (b2180.length >= 38) {
                  calVer9C = Array.from(b2180.subarray(36, 38))
                    .map((v) => v.toString(16).toUpperCase().padStart(2, '0'))
                    .join('');
                }
              } else {
                hw91 = _bytesToMacCyrillic(b2180, 2);
              }
            }
            const id2190 = await this._readKwp21Field('90', false, 4);
            if (id2190) diag9A = id2190;
            if (!hw91) hw91 = await this._readKwp21Field('91', false, 16);
            if (!supplier92) supplier92 = await this._readKwp21Field('92', false, 10);
            if (!swCode94) swCode94 = await this._readKwp21Field('94', false, 10);
            if (!swVer95) swVer95 = await this._readKwp21Field('95', false, 5);
            if (!spare98) spare98 = await this._readKwp21Field('98', false, 7);
            if (!date99) date99 = await this._readKwp21Field('99', false, 10);
          }
        }
      } catch {
        // Игнорируем отсутствие поддержки отдельных полей 1A/21 xx конкретной прошивкой
      } finally {
        if (this.elm?.isConnected) {
          await this.restoreBusConfig().catch(() => {});
        }
      }
    }

    const resolvedHardware =
      hw91 ||
      this.detectedHardwareId ||
      (/\d{4,5}-1411020-\d{2}/i.test(this.detectedFirmware) ? this.detectedFirmware : '');
    const resolvedCalibration =
      diag9A ||
      swCode94 ||
      (this.detectedFirmware && this.detectedFirmware !== resolvedHardware
        ? this.detectedFirmware
        : '') ||
      this.detectedFirmware ||
      recorder?.firmwareId ||
      '—';
    const resolvedSwVer = calVer9C || swVer95;
    const passport1A80 =
      model90 ||
      hw91 ||
      supplier92 ||
      swCode94 ||
      resolvedSwVer ||
      engine97 ||
      spare98 ||
      date99 ||
      diag9A ||
      immoA0 ||
      bodySerialA1 ||
      engineSerialA2 ||
      mfgDateA3
        ? {
            vehicleModel: model90 || undefined,
            hardwareId: hw91 || undefined,
            supplierCode: supplier92 || undefined,
            softwareCode: swCode94 || undefined,
            softwareVersion: resolvedSwVer || undefined,
            engineType: engine97 || undefined,
            sparePartCode: spare98 || undefined,
            programDate: date99 || undefined,
            diagDataId: diag9A || undefined,
            immoRecord: immoA0 || undefined,
            bodySerial: bodySerialA1 || undefined,
            engineSerial: engineSerialA2 || undefined,
            manufactureDate: mfgDateA3 || undefined
          }
        : undefined;

    const vin =
      (bodySerialA1 && /^[A-HJ-NPR-Z0-9]{17}$/i.test(bodySerialA1) ? bodySerialA1 : '') ||
      recorder?.vin ||
      '—';

    return {
      protocol: this.detectedMatch?.name || this.detectedFamily.name,
      bus: `K-Line KWP2000 (Fast Init, RADR=0x${this.busConfig.radr})`,
      vin,
      calibrationId: resolvedCalibration,
      hardwareId: resolvedHardware || undefined,
      ecuName: this.detectedMatch?.name || this.detectedFamily.name,
      ecuMeta: this.detectedMatch || undefined,
      engineCode: engine97 || engineSerialA2 || recorder?.engineCode || undefined,
      programDate: date99 || recorder?.programDate || undefined,
      passport1A80,
      recorder,
      adapter: st
    };
  }

  getAdcProfile(): AdcProfileKind {
    return this.variant === 'r83' ? 'vaz_r83' : 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    return this.familyId;
  }

  /**
   * Подготовка сессии Bosch MP7.0 перед ИМ и регуляторами (OpenDiag yn.java:1495-1505):
   * `3E` × 2 + `AccessTimingParameter` (`83 03 00 50 01 14 00`).
   */
  private async _prepareMp70ActuatorSession(): Promise<void> {
    await this.elm.send(this.busConfig.initHeader, 400).catch(() => '');
    await this.elm.send('3E', 500).catch(() => '');
    await this.elm.send('3E', 500).catch(() => '');
    await this.elm.send(this._headerForCmd('83030050011400'), 400).catch(() => '');
    await this.elm.send('83030050011400', 800).catch(() => '');
  }

  private async _delayInterruptible(totalMs: number): Promise<void> {
    const stepMs = 150;
    let elapsed = 0;
    while (elapsed < totalMs) {
      if (this._abortActuatorTest || !this.elm?.isConnected) return;
      const chunk = Math.min(stepMs, totalMs - elapsed);
      await this.delay(chunk);
      elapsed += chunk;
    }
  }

  /**
   * Тест исполнительного механизма (Я5.1 / VS5.1 / M1.5.4 / Я7.2 -> 30 xx 06 01/00; Bosch MP7.0 -> 31 10 / 32 10).
   */
  async runActuatorTest(
    testType: string,
    options?: {
      allowIdleCylinderBalance?: boolean;
      durationMs?: number;
      onSample?: (sample: TelemetryData) => boolean | undefined;
    } | null
  ): Promise<boolean> {
    const map =
      this.familyId === 'vaz_mp70'
        ? MP70_ACTUATOR_MAP
        : this.familyId === 'vaz_j72'
          ? J72_ACTUATOR_MAP
          : J5_ACTUATOR_MAP;
    const item = map[testType];
    if (!item) {
      throw new Error(`Механизм «${testType}» не поддерживается ЭБУ ${this.detectedFamily.name}`);
    }
    const holdDurationMs =
      typeof options?.durationMs === 'number' && options.durationMs > 0
        ? options.durationMs
        : item.durationMs;
    const onSample = typeof options?.onSample === 'function' ? options.onSample : null;

    this._abortActuatorTest = false;
    this._regulatorBusActive = false;
    let activationAttempted = false;
    let activationRejected = false;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    const reqSid = item.startCmd.slice(0, 2);
    const positiveSid = ((Number.parseInt(reqSid, 16) + 0x40) & 0xff)
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');
    const stopSid = item.stopCmd.slice(0, 2);
    const stopPositiveSid = ((Number.parseInt(stopSid, 16) + 0x40) & 0xff)
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');

    try {
      // OpenDiag yn.java:1495-1505: Bosch MP7.0 требует `3E` × 2 и `AccessTimingParameter` (83 03 00 50 01 14 00) перед ИМ
      if (this.familyId === 'vaz_mp70') {
        await this._prepareMp70ActuatorSession();
      } else if (reqSid === '30' && item.id) {
        // OpenDiag FragmentParams: предварительный запрос состояния `30 <ID> 01` для Я5/Я7.2
        const preCmd = `30${item.id}01`;
        const shPre = await this.elm.send(this._headerForCmd(preCmd), 400).catch(() => '');
        if (_isAtOk(shPre)) {
          await this.elm.send(preCmd, 800).catch(() => '');
        }
      }
      const startHdr = this._headerForCmd(item.startCmd);
      const shStart = await this.elm.send(startHdr, 500);
      if (!_isAtOk(shStart)) {
        throw new Error(`Адаптер не подтвердил заголовок ${startHdr} (${shStart || 'пусто'})`);
      }
      activationAttempted = true;
      const resp = await this.elm.send(item.startCmd, 1800);
      const nrc = _checkNegativeResponse(resp, reqSid);
      if (nrc) {
        activationRejected = true;
        throw new Error(`ЭБУ отклонил активацию «${item.name}» (7F ${reqSid} ${nrc})`);
      }
      if (!_hasPositiveSid(resp, reqSid, positiveSid, this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения активации «${item.name}» от ЭБУ`);
      }

      if (onSample) {
        const startAt = Date.now();
        while (!this._abortActuatorTest && this.elm.isConnected) {
          const remaining = holdDurationMs - (Date.now() - startAt);
          if (remaining <= 0) break;
          await this._delayInterruptible(Math.min(350, remaining));
          if (this._abortActuatorTest || !this.elm.isConnected) break;
          await this.elm.send(this.busConfig.initHeader, 400).catch(() => '');
          const sample = await this.pollCycle().catch(() => null);
          if (sample && onSample(sample) === false) {
            this._abortActuatorTest = true;
            break;
          }
        }
      } else if (this.familyId !== 'vaz_mp70' && holdDurationMs >= 1000) {
        // Держим сессию Я5/Я7.2 живой в цикле удержания ИМ периодическим TesterPresent
        let elapsed = 0;
        while (!this._abortActuatorTest && this.elm.isConnected && elapsed < holdDurationMs) {
          const chunk = Math.min(900, holdDurationMs - elapsed);
          await this._delayInterruptible(chunk);
          elapsed += chunk;
          if (this._abortActuatorTest || !this.elm.isConnected) break;
          if (holdDurationMs - elapsed <= 100) break;
          const tpSh = await this.elm
            .send(this._headerForCmd(this.busConfig.tpCmd), 400)
            .catch(() => '');
          if (_isAtOk(tpSh)) {
            await this.elm.send(this.busConfig.tpCmd, 600).catch(() => '');
          }
        }
      } else {
        await this._delayInterruptible(holdDurationMs);
      }

      return !this._abortActuatorTest;
    } finally {
      this._abortActuatorTest = false;
      if (this.elm?.isConnected && activationAttempted && !activationRejected) {
        for (let attempt = 0; attempt < 2 && this.elm.isConnected; attempt++) {
          const shOff = await this.elm.send(this._headerForCmd(item.stopCmd), 500).catch(() => '');
          if (!_isAtOk(shOff)) continue;
          const offResp = await this.elm.send(item.stopCmd, 1200).catch(() => '');
          if (_hasPositiveSid(offResp, stopSid, stopPositiveSid, this._headersFallbackActive)) {
            break;
          }
        }
        if (item.releaseCmd && this.elm.isConnected) {
          await this.delay(60);
          const shRel = await this.elm
            .send(this._headerForCmd(item.releaseCmd), 500)
            .catch(() => '');
          if (_isAtOk(shRel)) {
            await this.elm.send(item.releaseCmd, 1000).catch(() => '');
          }
        }
      }
      if (this.elm?.isConnected) {
        await this.restoreBusConfig().catch(() => {});
      }
    }
  }

  private _resolveRegulatorCommand(
    idHex: string,
    rawByte: number
  ): { wireId: string; subFunc: string; cmd: string } {
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const clamped = Math.max(0, Math.min(255, Math.round(rawByte)));
    const byteHex = clamped.toString(16).toUpperCase().padStart(2, '0');

    if (this.familyId === 'vaz_mp70') {
      // В MP7.0: 31 06 = желаемые обороты ХХ (из UI может прийти '42'), 70 07 = РХХ (из UI '41')
      if (cleanId === '42' || cleanId === '31') {
        return { wireId: '31', subFunc: '06', cmd: `303106${byteHex}` };
      }
      if (cleanId === '41' || cleanId === '70') {
        return { wireId: '70', subFunc: '07', cmd: `307007${byteHex}` };
      }
      throw new Error(`Регулятор 0x${cleanId} не поддерживается Bosch MP7.0`);
    }

    // Январь 5.1 / VS5.1 / M1.5.4 / Январь 7.2:
    // 41 -> РХХ (`30 41 07`), 42 -> ХХ (`30 42 07`)
    if (cleanId !== '41' && cleanId !== '42') {
      throw new Error(`Регулятор 0x${cleanId} не поддерживается данным ЭБУ`);
    }
    return { wireId: cleanId, subFunc: '07', cmd: `30${cleanId}07${byteHex}` };
  }

  /**
   * Чтение текущей уставки регулятора командой KWP2000 `30 <ID> 01` (OpenDiag FragmentParams.F0 + j72e2_im_menu.xml).
   * Для Январь 7.2 регулятор желаемых оборотов ХХ (`42`) возвращает значение в байте 6 (с откатом на байт 3 при коротком кадре).
   */
  async readActuatorSetpoint(idHex: string): Promise<number | null> {
    if (!this.elm?.isConnected) return null;
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const wireId =
      this.familyId === 'vaz_mp70'
        ? cleanId === '42' || cleanId === '31'
          ? '31'
          : cleanId === '41' || cleanId === '70'
            ? '70'
            : ''
        : cleanId === '41' || cleanId === '42' || cleanId === '61'
          ? cleanId
          : '';
    if (!wireId) return null;

    const cmd = `30${wireId}01`;
    const wireByte = Number.parseInt(wireId, 16);
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500).catch(() => '');
      if (!_isAtOk(shResp)) return null;
      const resp = await this.elm.send(cmd, 1200);
      const b = _extractPayload(resp, 0x70, this._headersFallbackActive);
      if (!b || b.length < 4 || b[1] !== wireByte) return null;
      const valueIdx = this.familyId === 'vaz_j72' && wireId === '42' && b.length > 6 ? 6 : 3;
      return b[valueIdx];
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Установка уставки регулятора (ХХ `30 42 07`, РХХ `30 41 07`,
   * либо MP7.0 `30 31 06` / `30 70 07`).
   */
  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: M73SetpointOptions | null = null
  ): Promise<boolean> {
    if (options?.isCancelled?.()) return false;
    const { cmd } = this._resolveRegulatorCommand(idHex, rawByte);

    if (!this._regulatorBusActive) {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});
      if (this.familyId === 'vaz_mp70') {
        await this._prepareMp70ActuatorSession();
      }
      const regHdr = this._headerForCmd(cmd);
      const shResp = await this.elm.send(regHdr, 500);
      if (!_isAtOk(shResp)) {
        await this.restoreBusConfig().catch(() => {});
        throw new Error(`Адаптер не подтвердил заголовок ${regHdr} (${shResp || 'пусто'})`);
      }
      this._regulatorBusActive = true;
    }

    try {
      const resp = await this.elm.send(cmd, 1500);
      const nrc = _checkNegativeResponse(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил уставку ${cmd} (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет ответа ЭБУ (70) на команду ${cmd}`);
      }
      return true;
    } finally {
      if (!options?.keepBusConfig) {
        await this.restoreBusConfig();
      }
    }
  }

  async releaseActuatorControl(idHex: string): Promise<boolean> {
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const wireId =
      this.familyId === 'vaz_mp70'
        ? cleanId === '42'
          ? '31'
          : cleanId === '41'
            ? '70'
            : cleanId
        : cleanId;
    const cmd = `30${wireId}00`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500).catch(() => '');
      if (!_isAtOk(shResp)) return false;
      const resp = await this.elm.send(cmd, 1200);
      return _hasPositiveSid(resp, '30', '70', this._headersFallbackActive);
    } finally {
      await this.restoreBusConfig();
    }
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  /** Проверяет поддержку регулировки и записи RCO (Я5/VS5.1/M1.5.4 только R83, Я7.2 R83/Е2; на Я5 E2 и MP7.0 запрещено). */
  supportsRcoControl(): boolean {
    if (this.familyId === 'vaz_mp70') return false;
    if (this.familyId === 'vaz_j72') return this.variant !== 'e3';
    return this.variant !== 'e2' && this.variant !== 'e3';
  }

  /** Читает текущий коэффициент коррекции СО (RCO) командой `30 61 01`. */
  async readRcoValue(): Promise<number | null> {
    if (!this.supportsRcoControl()) return null;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd('306101'), 500).catch(() => '');
      if (!_isAtOk(shResp)) return null;
      const resp = await this.elm.send('306101', 1200);
      const b = _extractPayload(resp, 0x70, this._headersFallbackActive);
      if (!b || b.length < 4 || b[1] !== 0x61) return null;
      const decoded = decodeRcoByte(b[3], this.familyId);
      this.latestData.customSensors = {
        ...(this.latestData.customSensors || {}),
        coCorrection: decoded
      };
      return decoded;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /** Регулировка RCO командой KWP2000 `30 61 08 <s8>` (как в OpenDiag j51e3_im_menu.xml:40 / j72e2_im_menu.xml:60). */
  async setRcoTemporary(value: number): Promise<number> {
    if (!this.supportsRcoControl()) {
      throw new Error(`Регулировка RCO не поддерживается ЭБУ ${this.detectedFamily.name}`);
    }
    const rawByte = encodeRcoByte(value, this.familyId);
    const byteHex = rawByte.toString(16).toUpperCase().padStart(2, '0');
    const cmd = `306108${byteHex}`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок для ${cmd} (${shResp || 'пусто'})`);
      }
      const resp = await this.elm.send(cmd, 1500);
      const nrc = _checkNegativeResponse(resp, '30');
      if (nrc) {
        if (nrc === '12') {
          throw new Error(
            `Прошивка ${this.detectedFamily.name} не поддерживает временную коррекцию RCO (${cmd}, 7F 30 12) — используйте «Сохранить в блок» (30 61 08)`
          );
        }
        throw new Error(`ЭБУ отклонил установку RCO ${cmd} (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения ЭБУ (70) на команду ${cmd}`);
      }
      const applied = decodeRcoByte(rawByte, this.familyId);
      this.latestData.customSensors = {
        ...(this.latestData.customSensors || {}),
        coCorrection: applied
      };
      return applied;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Постоянная запись коэффициента коррекции СО (RCO) в энергонезависимую память ЭБУ
   * командой KWP2000 LongTermAdjustment `30 61 08 <s8>` строго на стоянке (0 км/ч).
   */
  async saveRcoToEcu(
    value: number,
    options?: { skipSafetyRead?: boolean } | null
  ): Promise<number> {
    if (!this.supportsRcoControl()) {
      throw new Error(`Запись RCO не поддерживается ЭБУ ${this.detectedFamily.name}`);
    }
    const rawByte = encodeRcoByte(value, this.familyId);

    if (!options?.skipSafetyRead) {
      const fresh = await this.pollCycle().catch(() => null);
      if (!fresh || !Number.isFinite(fresh.speed)) {
        throw new Error('Не удалось проверить скорость автомобиля перед записью RCO в ЭБУ.');
      }
      if (fresh.speed > 0) {
        throw new Error(
          `Запись RCO в ЭБУ заблокирована: автомобиль в движении (${fresh.speed} км/ч).`
        );
      }
    }

    const byteHex = rawByte.toString(16).toUpperCase().padStart(2, '0');
    const cmd = `306108${byteHex}`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок для ${cmd} (${shResp || 'пусто'})`);
      }
      const resp = await this.elm.send(cmd, 1800);
      const nrc = _checkNegativeResponse(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил запись RCO в память (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения записи RCO (70) от ЭБУ на команду ${cmd}`);
      }
      // Возвращаем управление штатной логике ЭБУ после сохранения калибровки
      const relSh = await this.elm.send(this._headerForCmd('306100'), 500).catch(() => '');
      if (_isAtOk(relSh)) {
        await this.elm.send('306100', 1000).catch(() => '');
      }
      const saved = decodeRcoByte(rawByte, this.familyId);
      this.latestData.customSensors = {
        ...(this.latestData.customSensors || {}),
        coCorrection: saved
      };
      return saved;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /** Возврат управления RCO контроллеру (`30 61 00`). */
  async releaseRcoControl(): Promise<boolean> {
    return this.releaseActuatorControl('61');
  }

  private async _executeReset(
    subFnHex: '01' | '90',
    allowFallbackTo01 = false
  ): Promise<M73ResetResult> {
    if (!this.elm?.isConnected) return 'failed';
    const wasInitialized = this.isInitialized;
    let dispatched = false;
    this._regulatorBusActive = false;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST FF', 500).catch(() => {});
      const shResp = await this.elm.send(this._headerForCmd(`11${subFnHex}`), 500);
      if (!_isAtOk(shResp)) return 'failed';
      if (!this.elm?.isConnected) return 'failed';

      const sendOne = async (sub: '01' | '90') => {
        dispatched = true;
        const resp = await this.elm.send(`11${sub}`, 3500);
        const nrc = _checkNegativeResponse(resp, '11');
        if (nrc) return { status: 'failed' as const, nrc };
        const rawClean = _cleanHex(stripDataErrorTail(resp).text);
        const clean = _stripLeadingPending78(rawClean, '11');
        const hadPending78 = clean !== rawClean;
        if (_hasPositiveSid(resp, '11', '51', this._headersFallbackActive)) {
          this.isInitialized = false;
          return { status: 'ok' as const, nrc: null };
        }
        if (
          (hadPending78 && !clean) ||
          ((/NO\s*DATA|STOPPED/i.test(resp) || !clean) && wasInitialized)
        ) {
          this.isInitialized = false;
          return { status: 'uncertain' as const, nrc: null };
        }
        return { status: 'failed' as const, nrc: null };
      };

      const first = await sendOne(subFnHex);
      if (first.status !== 'failed') return first.status;
      if (allowFallbackTo01 && subFnHex === '90' && (first.nrc === '12' || first.nrc === '31')) {
        const second = await sendOne('01');
        return second.status;
      }
      return 'failed';
    } catch (err) {
      const isBgHandoff = Boolean(
        err &&
          typeof err === 'object' &&
          'isBgHandoff' in err &&
          (err as { isBgHandoff?: unknown }).isBgHandoff
      );
      if (isBgHandoff) return 'failed';
      if (dispatched && wasInitialized) {
        this.isInitialized = false;
        return 'uncertain';
      }
      return 'failed';
    } finally {
      if (this.elm?.isConnected) {
        await this.restoreBusConfig().catch(() => {});
      }
    }
  }

  /** Сброс контроллера без очистки адаптаций (`11 01`, OpenDiag s3.java k0[2]). */
  async resetController(): Promise<M73ResetResult> {
    return this._executeReset('01', false);
  }

  /**
   * Сброс ЭБУ с инициализацией (очистка таблиц адаптаций):
   * пробуем `11 90` (OpenDiag s3.java k0[7]) с откатом на `11 01` при NRC 12/31 для всех ранних ВАЗ K-Line.
   */
  async resetWithInit(): Promise<M73ResetResult> {
    return this._executeReset('90', true);
  }
}
