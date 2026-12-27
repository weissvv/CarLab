/**
 * MikasKwpProtocol — поддержка KWP2000 ЭБУ семейства Микас (ГАЗ / УАЗ / ЗАЗ) через ELM327 (K-Line Fast Init):
 *  - Микас 7.6 (ЗАЗ Sens / Chance / Slavuta)
 *  - Микас 10.3 / 11.3 / 11.4+ (ГАЗ / УАЗ / ЗАЗ)
 *  - Микас 11 / VS8 Евро-2 (ГАЗ / УАЗ)
 *  - Микас 11CR (Евро-3, Chrysler), Микас 11MT (Евро-3, мех. дроссель), Микас 11ET (Евро-3, е-газ)
 *  - Микас 12 (УМЗ-421647 / EvoTech A274 / ЗМЗ-405/409, в т.ч. битопливные CNG/LPG)
 *  - Микас 12.3 (УМЗ-42164, Евро-4, е-газ)
 *  - Микас 12.48 (ЗМЗ-405 / 409 / УМЗ-4216, Евро-4/5, е-газ)
 *
 * Шина: AT SP 5, AT IIA 10, AT SH 81 10 F1, TP = 3E01 (плюс fallback нестандартного KWP2000 для клонов ELM327).
 * Если конкретная прошивка Микас возвращает 7F xx 33 (SecurityAccessDenied),
 * протокол выбрасывает MikasSecurityAccessError с понятным сообщением пользователю.
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { type DtcBrand, lookupDtc as lookupCatalogDtc } from '../dtc-catalog';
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
  MIKAS11_ACTUATOR_MAP,
  MIKAS12_ACTUATOR_MAP,
  MIKAS103_ACTUATOR_MAP,
  MIKAS123_ACTUATOR_MAP
} from './mikas/actuators';
import {
  _resolveMikasFamilyFromMatch,
  ALLOWED_ON_RUNNING_MIKAS_ACTUATORS,
  type KwpSecurityAccessCheck,
  MIKAS_FAMILIES,
  MIKAS12_BIFUEL_CUSTOM_PIDS,
  MIKAS123_DYNAMIC_ADC_DEFINE_CMD,
  type Mikas12FuelMode,
  type Mikas12GasFuelScale,
  type Mikas12GasTelemetry,
  type Mikas12Variant,
  type Mikas103Variant,
  type MikasActuatorDef,
  type MikasFamilyDescriptor,
  type MikasFamilyId,
  type MikasParseOptions,
  MikasSecurityAccessError
} from './mikas/catalog';
import {
  _bytesToAscii,
  _cleanHex,
  _extractNegativeNrc,
  _extractPayload,
  _formatDtc2Bytes,
  _hasPositiveSid,
  _hexToBytes,
  _isAtOk,
  _stripLeadingPending78,
  detectKwpSecurityAccessDenied
} from './mikas/codec';
import {
  MikasFrameParsers,
  parseMikas11Frame2101,
  parseMikas11Frame2103,
  parseMikas12Frame2103,
  parseMikas12Frame2104,
  parseMikas12Frame2107,
  parseMikas12Frame2109,
  parseMikas12GasData,
  parseMikas103Frame2101,
  parseMikas103FrameAdc,
  parseMikas123Frame21E1,
  parseMikas123FrameAdc
} from './mikas/parsers';
import {
  buildMikas12GasFuelSwitchCmd,
  buildMikas12GasReducerValveCmd,
  decodeMikasCalibrationResponse,
  encodeMikasCalibrationCmd,
  evaluateMikasServicePreconditions,
  evaluateMikasThrottlePreconditions,
  formatMikasRoutineNrc,
  getMikasCalibrationSpec,
  getMikasCalibrationsForFamily,
  getMikasServiceProceduresForFamily,
  getMikasThrottleCalibrationCommands,
  type Mikas12GasFuelSwitchTarget,
  type MikasCalibrationKey,
  type MikasServiceProcedureId,
  type MikasServiceRunResult,
  type MikasThrottleWizardSnapshot,
  validateMikasCalibrationValue
} from './mikas-service';
import {
  type FirmwareIdentification,
  identifyEcuFirmware,
  VAZ_ECU_FAMILIES
} from './vaz-firmware-registry';
import { parseRecorder2105Frame } from './vaz-recorder';

export * from './mikas-service';
export type {
  KwpSecurityAccessCheck,
  Mikas12FuelMode,
  Mikas12GasFuelScale,
  Mikas12GasTelemetry,
  Mikas12Variant,
  Mikas103Variant,
  MikasFamilyId,
  MikasParseOptions
};
export {
  detectKwpSecurityAccessDenied,
  MIKAS_FAMILIES,
  MIKAS12_BIFUEL_CUSTOM_PIDS,
  MikasFrameParsers,
  MikasSecurityAccessError,
  parseMikas11Frame2101,
  parseMikas11Frame2103,
  parseMikas12Frame2103,
  parseMikas12Frame2104,
  parseMikas12Frame2107,
  parseMikas12Frame2109,
  parseMikas12GasData,
  parseMikas103Frame2101,
  parseMikas103FrameAdc,
  parseMikas123Frame21E1,
  parseMikas123FrameAdc
};

export class MikasKwpProtocol extends BaseProtocol {
  static Parsers = MikasFrameParsers;
  static FAMILIES = MIKAS_FAMILIES;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  requestedFamily: MikasFamilyId;
  activeFamily: MikasFamilyDescriptor;
  detectedMatch: FirmwareIdentification | null = null;
  detectedFirmware = '';
  detectedHardware = '';
  latestRecorder: Recorder2105Data | null = null;
  latestGasData: Mikas12GasTelemetry | null = null;
  isBifuelProfile = false;
  cylinderCount: 4 | 8 = 4;
  gasFuelScale: Mikas12GasFuelScale = 'cng';
  securityAccessDenied = false;
  lastSecurityAccessMessage = '';
  _abortActuatorTest = false;
  _lastFrame2101At = 0;
  _headersFallbackActive = false;
  _nonstandardKwpActive = false;
  _desyncResponseCount = 0;
  _mikas11FallbackTo2101 = false;
  _mikas103FallbackTo2103 = false;
  _mikas123FallbackTo2101 = false;
  _mikas123DynamicAdcReady = false;
  _mikas123DynamicAdcFailed = false;
  _regulatorBusActive = false;
  _pollTick = 0;
  _supports2104: boolean | null = null;
  _supports2109: boolean | null = null;
  private _adcTick = 0;
  private _elmOptionsOverride: Partial<ElmConnectionOptions> | null;

  constructor(
    elm: ElmTransportLike,
    profile: Partial<VehicleProfile> | null = null,
    options?: { elmOptions?: Partial<ElmConnectionOptions> | null } | null
  ) {
    super(elm, {
      id: profile?.id || 'mikas_auto',
      name: profile?.name || 'ГАЗ / УАЗ / ЗАЗ (Микас KWP2000)'
    });
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this.profile = {
      id: profile?.id || 'mikas_auto',
      name: profile?.name || 'ГАЗ / УАЗ / ЗАЗ (Микас KWP2000)',
      ecuFamily: profile?.ecuFamily || 'auto',
      ...profile
    };
    const req = (this.profile.ecuFamily || 'auto') as MikasFamilyId;
    this.requestedFamily = req;
    this.activeFamily =
      req !== 'auto' && MIKAS_FAMILIES[req] ? MIKAS_FAMILIES[req] : MIKAS_FAMILIES.mikas_10_3;
    this.isBifuelProfile = Boolean(this.activeFamily.isBifuel || this.profile.bifuel);
    this.cylinderCount =
      this.profile.cylinderCount === 8 || this.activeFamily.cylinderCount === 8 ? 8 : 4;

    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: Boolean(this.activeFamily.supportsRecorder2105),
      obd2: true,
      vazBodyScan: true
    });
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
    const customHdr = this._nonstandardKwpHeaderForCmd(cmdHex);
    if (customHdr) return customHdr;
    const byteLen = Math.max(
      1,
      Math.min(7, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2))
    );
    const fmt = (0x80 | byteLen).toString(16).toUpperCase();
    return `AT SH ${fmt} 10 F1`;
  }

  private _isMikas12Family(): boolean {
    return this.activeFamily.arch === 'mikas12' || this.activeFamily.arch === 'mikas12_3';
  }

  /**
   * В режиме совместимости нестандартного KWP2000 возвращает скорректированный заголовок
   * `AT SH 81 10 <SRC>` для Микас 12 / 12.48 на адаптерах с некорректной КС.
   */
  private _nonstandardKwpHeaderForCmd(cmdHex: string): string | null {
    if (!this._nonstandardKwpActive) return null;
    const clean = String(cmdHex || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (this.activeFamily.arch === 'mikas12') {
      const isM1248 = this.activeFamily.m12Variant === 'mikas12_48';
      if (clean === '2107' || clean === '2101') return `AT SH 81 10 ${isM1248 ? 'CC' : '80'}`;
      if (clean === '2103') return `AT SH 81 10 ${isM1248 ? '96' : 'A4'}`;
      if (clean === '2104' || clean === '2105') return 'AT SH 81 10 80';
      if (clean === '2109') return 'AT SH 81 10 B0';
      if (clean.startsWith('30')) {
        const subId = clean.slice(2, 4);
        return `AT SH 81 10 ${subId === '42' || subId === '43' ? '85' : '84'}`;
      }
      if (clean.startsWith('11')) return 'AT SH 81 10 82';
    }
    return null;
  }

  private _isInitOk(resp: string | null | undefined): boolean {
    const clean = String(resp || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!clean) return false;
    if (/ERROR|NODATA|UNABLE|\?|STOPPED|BUSBUSY|FBERROR/.test(clean)) return false;
    return clean.includes('OK') || clean.includes('C1') || clean.includes('8110F1');
  }

  private _throwIfSecurityDenied(rawResp: string): void {
    const sec = detectKwpSecurityAccessDenied(rawResp);
    if (!sec) return;
    this.securityAccessDenied = true;
    this.lastSecurityAccessMessage = sec.message;
    this.elm.log('warn', sec.message, {
      event: 'MIKAS_SECURITY_ACCESS_DENIED',
      service: sec.serviceHex,
      nrc: sec.nrcHex
    });
    throw new MikasSecurityAccessError(sec.serviceHex, sec.message);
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
      `KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа подряд на SID ${reqSidHex} (${this.activeFamily.name}) — включён AT H1`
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
   * Инициализация KWP2000 Fast Init для Микас (AT SP 5 + AT IIA 10 + AT SH 81 10 F1),
   * включая fallback `tryNonstandardKwpFallback` для нестандартного KWP2000 на клонах ELM327.
   */
  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.detectedMatch = null;
    this.detectedFirmware = '';
    this.detectedHardware = '';
    this.latestRecorder = null;
    this.latestGasData = null;
    this.securityAccessDenied = false;
    this.lastSecurityAccessMessage = '';
    this._headersFallbackActive = false;
    this._nonstandardKwpActive = false;
    this._desyncResponseCount = 0;
    this._mikas11FallbackTo2101 = false;
    this._mikas103FallbackTo2103 = false;
    this._mikas123FallbackTo2101 = false;
    this._mikas123DynamicAdcReady = false;
    this._mikas123DynamicAdcFailed = false;
    this._regulatorBusActive = false;
    this._pollTick = 0;
    this._supports2104 = null;
    this._supports2109 = null;
    this._adcTick = 0;
    this.latestData = BaseProtocol.createEmptyData();

    await this.elm.send('AT Z', 1500).catch(() => {});
    await this.delay(100);

    const elmOpts = this._getElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H0',
      'AT AL',
      'AT AT 0',
      'AT ST 40',
      'AT SP 5',
      'AT IIA 10',
      'AT SH 81 10 F1'
    ]) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    logElmCloneWarningIfNeeded(this.elm);

    let initResp = '';
    const legacyV13 = !elmOpts.bypassKlineInit && isLegacyElmV13(this.elm);
    if (elmOpts.bypassKlineInit) {
      for (let attempt = 0; attempt < 2; attempt++) {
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
        break;
      }
    } else if (legacyV13) {
      this.elm.log('info', 'ELM327 v1.3 и ниже: пропуск AT FI (Микас), отправка 81...');
      for (let attempt = 0; attempt < 2; attempt++) {
        initResp = await this.elm.send('81', 2200).catch(() => '');
        if (!hasStoppedToken(initResp)) break;
        await this.delay(200);
      }
    } else {
      for (let attempt = 0; attempt < 2; attempt++) {
        initResp = await this.elm.send('AT FI', 2200).catch(() => '');
        if (!hasStoppedToken(initResp)) break;
        await this.delay(200);
      }
    }

    if (!this._isInitOk(initResp)) {
      const fallbackKwp = await tryNonstandardKwpFallback(this.elm, '10');
      if (fallbackKwp.ok) {
        if (fallbackKwp.nonstandardKwp) {
          this._nonstandardKwpActive = true;
          this._headersFallbackActive = true;
        }
        if (fallbackKwp.firmware) {
          this.detectedFirmware = fallbackKwp.firmware;
          this.detectedHardware = fallbackKwp.firmware;
        }
      } else {
        let extraHint = 'Проверьте зажигание.';
        if (isBusInitErrorResponse(initResp)) {
          const probe = await probeKlineBusActivity(this.elm);
          extraHint = `${probe.hint}.`;
        }
        throw new Error(
          `ЭБУ ${this.activeFamily.name} не ответил по K-Line (AT SP 5 / AT IIA 10 / AT FI). ${extraHint}`
        );
      }
    }

    // Идентификация прошивки и аппаратного номера (1A 91 = hardware, 1A 9A = software, 1A 80 / 21 80 = паспорт)
    if (!this._nonstandardKwpActive) {
      const readIdentAscii = async (q: string): Promise<string> => {
        const resp = await this.elm.send(q, 1200).catch(() => '');
        const parsedHdr = this._headersFallbackActive ? parseKwpFrame(resp) : null;
        const cleanIdHex = parsedHdr?.ok
          ? parsedHdr.payloadHex
          : _stripLeadingPending78(_cleanHex(stripDataErrorTail(resp).text), q.slice(0, 2));
        const b = _hexToBytes(cleanIdHex);
        if (b.length > 4 && (b[0] === 0x5a || b[0] === 0x61)) {
          const ascii = _bytesToAscii(b, 2);
          if (ascii.length >= 3) return ascii;
        }
        return '';
      };

      const id91 = await readIdentAscii('1A91');
      const id9a = await readIdentAscii('1A9A');
      let fallbackId = '';
      if (!id91 && !id9a) {
        fallbackId = (await readIdentAscii('1A80')) || (await readIdentAscii('2180'));
      }
      this.detectedHardware = id91;
      this.detectedFirmware = id9a || id91 || fallbackId;
    }

    if (this.detectedFirmware || this.detectedHardware) {
      const match = identifyEcuFirmware({
        softwareId: this.detectedFirmware,
        hardwareId: this.detectedHardware || this.detectedFirmware,
        busHint: 'KLINE'
      });
      this.detectedMatch = match;
      if (this.requestedFamily === 'auto') {
        const resolved = _resolveMikasFamilyFromMatch(
          match,
          this.detectedFirmware,
          this.detectedHardware
        );
        if (resolved && MIKAS_FAMILIES[resolved]) {
          this.activeFamily = MIKAS_FAMILIES[resolved];
        }
      }
    }

    this.capabilities.recorder2105 = Boolean(this.activeFamily.supportsRecorder2105);
    this.isBifuelProfile = Boolean(
      this.activeFamily.isBifuel ||
        this.profile.bifuel ||
        /\b(?:CNG|LPG)\b|ГБО/i.test(`${this.detectedFirmware} ${this.detectedHardware}`)
    );
    if (this.activeFamily.cylinderCount === 8 || this.profile.cylinderCount === 8) {
      this.cylinderCount = 8;
    }

    const timing = this._getKlineTimingCmds();
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});

    this.isInitialized = true;
    this.elm.log(
      'info',
      `ЭБУ Микас определён: ${this.detectedMatch?.name || this.activeFamily.name} (прошивка: ${this.detectedFirmware || '—'}${this._nonstandardKwpActive ? ', совместимый KWP' : ''})`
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
    await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});
    await this.elm.send(timing.atCmd, 500).catch(() => {});
    await this.elm.send(timing.stCmd, 500).catch(() => {});
    return true;
  }

  override isPureObd2(): boolean {
    return false;
  }

  override isNativeKline(): boolean {
    return true;
  }

  override getKeepAliveCommand(): string {
    return '3E01';
  }

  override getDisplayName(): string {
    return this.detectedMatch?.name || this.activeFamily.name || this.protocolName;
  }

  override getKlineReinitConfig(): { iiaCmd: string; initHeader: string } {
    return { iiaCmd: 'AT IIA 10', initHeader: 'AT SH 81 10 F1' };
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    const arch = this.activeFamily.arch;
    if (arch === 'mikas103') {
      return this.activeFamily.m103Variant === 'mikas76' ? ['mapKpa'] : ['mapKpa', 'o2Volt2'];
    }
    if (arch === 'mikas12_3') {
      return ['mapKpa', 'o2Volt2'];
    }
    if (arch === 'mikas11') {
      return ['purgeRate', 'multAdapt', 'addAdapt', 'knockVolt'];
    }
    if (arch === 'mikas12') {
      const isM1248 = this.activeFamily.m12Variant === 'mikas12_48';
      const ids: string[] = isM1248
        ? ['o2Volt2', 'purgeRate', 'multAdapt', 'addAdapt', 'knockVolt']
        : ['mapKpa', 'baroKpa', 'o2Volt2', 'purgeRate', 'multAdapt', 'addAdapt', 'knockVolt'];
      if (this._supports2104 !== false) {
        ids.push('misfires');
      }
      if (this.isBifuelProfile && this._supports2109 !== false) {
        ids.push('fuelPressureKpa');
      }
      return ids;
    }
    return [];
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    const arch = this.activeFamily.arch;
    if (arch === 'mikas103' || arch === 'mikas12_3') {
      return ['ac', 'purgeActive', 'o2Ready'];
    }
    if (arch === 'mikas11') {
      return ['ac', 'purgeActive'];
    }
    if (arch === 'mikas12') {
      if (this.activeFamily.m12Variant === 'mikas12_48') {
        return [];
      }
      return ['ac', 'purgeActive', 'o2Ready', 'o2_2_ready'];
    }
    return [];
  }

  get customPids(): CustomPidDef[] {
    const userPids = Array.isArray(this.profile.customPids) ? this.profile.customPids : [];
    if (this.activeFamily.arch !== 'mikas12' || this._supports2109 === false) {
      return userPids;
    }
    const builtIn: CustomPidDef[] = [...MIKAS12_BIFUEL_CUSTOM_PIDS];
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

  private async _sendKwp(cmd: string, timeoutMs = 1200): Promise<string> {
    const customHdr = this._nonstandardKwpHeaderForCmd(cmd);
    if (customHdr && this.elm?.isConnected) {
      await this.elm.send(customHdr, 400).catch(() => {});
    }
    return sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      delayFn: (ms) => this.delay(ms)
    });
  }

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    try {
      await this.elm.send('AT SH 82 10 F1', 400).catch(() => {});
      const r = await this._sendKwp('3E01', 700);
      await this._trackDesyncAndMaybeEnableHeaders(r, '3E');
      if (this._headersFallbackActive) {
        const parsed = parseKwpFrame(r);
        return (
          parsed.ok && (parsed.payloadHex.startsWith('7E') || parsed.payloadHex.startsWith('7F3E'))
        );
      }
      return _cleanHex(stripDataErrorTail(r).text).includes('7E');
    } catch {
      return false;
    } finally {
      await this.elm.send('AT SH 81 10 F1', 400).catch(() => {});
    }
  }

  async pollCycle(): Promise<TelemetryData | null> {
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const arch = this.activeFamily.arch;
    let cmd: string;
    if (arch === 'mikas12_3') {
      cmd = this._mikas123FallbackTo2101 ? '2101' : '21E1';
    } else if (
      (arch === 'mikas12' || arch === 'mikas11') &&
      this.activeFamily.primaryPollCmd === '2107' &&
      !this._mikas11FallbackTo2101
    ) {
      cmd = '2107';
    } else {
      cmd = '2101';
    }

    let raw = await this._sendKwp(cmd, 1200);
    this._throwIfSecurityDenied(raw);

    if (cmd === '2107') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12') {
        this._mikas11FallbackTo2101 = true;
        raw = await this._sendKwp('2101', 1200);
        this._throwIfSecurityDenied(raw);
      }
    } else if (cmd === '21E1') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12') {
        this._mikas123FallbackTo2101 = true;
        raw = await this._sendKwp('2101', 1200);
        this._throwIfSecurityDenied(raw);
      }
    }

    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;

    let parsed: TelemetryData | null;
    if (arch === 'mikas12') {
      parsed = parseMikas12Frame2107(frameInput, {
        m12Variant: this.activeFamily.m12Variant || 'mikas12',
        target: this.latestData
      });
    } else if (arch === 'mikas12_3') {
      parsed = parseMikas123Frame21E1(frameInput, { target: this.latestData });
    } else if (arch === 'mikas11') {
      parsed = parseMikas11Frame2101(frameInput, { target: this.latestData });
    } else {
      parsed = parseMikas103Frame2101(frameInput, {
        variant: this.activeFamily.m103Variant || 'mikas103',
        target: this.latestData
      });
    }
    if (!parsed) return null;
    this._lastFrame2101At = Date.now();

    if (arch === 'mikas12') {
      this._pollTick += 1;
      if (this._supports2104 !== false && this._pollTick % 4 === 0) {
        await this.pollMisfiresCycle().catch((err) => {
          if (err instanceof MikasSecurityAccessError) throw err;
          return null;
        });
      }
      if (this._supports2109 !== false && this._pollTick % 3 === 0) {
        await this.pollBifuelCycle().catch((err) => {
          if (err instanceof MikasSecurityAccessError) throw err;
          return null;
        });
      }
    }

    return this.latestData;
  }

  /**
   * Опрос счётчиков пропусков воспламенения `21 04` -> `61 04` (Микас 12 / 12.48).
   */
  async pollMisfiresCycle(): Promise<TelemetryData | null> {
    if (this.activeFamily.arch !== 'mikas12') return null;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await this._sendKwp('2104', 1200);
    this._throwIfSecurityDenied(raw);
    const nrc = _extractNegativeNrc(raw, '21');
    if (nrc) {
      this._supports2104 = false;
      return null;
    }
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseMikas12Frame2104(frameInput, { target: this.latestData });
    if (parsed) {
      this._supports2104 = true;
      return this.latestData;
    }
    return null;
  }

  /**
   * Опрос битопливного кадра ГБО `21 09` -> `61 09` (Микас 12 / 12.48 CNG/LPG).
   */
  async pollBifuelCycle(): Promise<TelemetryData | null> {
    if (this.activeFamily.arch !== 'mikas12') return null;
    if (this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const raw = await this._sendKwp('2109', 1200);
    this._throwIfSecurityDenied(raw);
    const nrc = _extractNegativeNrc(raw, '21');
    if (nrc) {
      this._supports2109 = false;
      return null;
    }
    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const gas = parseMikas12GasData(frameInput, {
      gasFuelScale: this.gasFuelScale
    });
    const parsed = parseMikas12Frame2109(frameInput, {
      gasFuelScale: this.gasFuelScale,
      target: this.latestData
    });
    if (gas) {
      this.latestGasData = gas;
      this.isBifuelProfile = true;
      this._supports2109 = true;
    }
    return parsed ? this.latestData : null;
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

    if (this.activeFamily.arch === 'mikas12') {
      const raw = await this._sendKwp('2103', 1200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const frameInput = this._extractResponseForParser(raw);
      if (!frameInput) return null;
      const parsed = parseMikas12Frame2103(frameInput, {
        m12Variant: this.activeFamily.m12Variant || 'mikas12',
        target: this.latestData
      });
      if (!parsed) return null;
      this._adcTick += 1;
      if (this.isBifuelProfile && this._supports2109 !== false) {
        await this.pollBifuelCycle().catch((err) => {
          if (err instanceof MikasSecurityAccessError) throw err;
          return null;
        });
      }
      return this.latestData;
    }

    if (this.activeFamily.arch === 'mikas12_3') {
      if (!this._mikas123DynamicAdcFailed) {
        if (!this._mikas123DynamicAdcReady) {
          const defRaw = await this._sendKwp(MIKAS123_DYNAMIC_ADC_DEFINE_CMD, 1500);
          this._throwIfSecurityDenied(defRaw);
          if (_hasPositiveSid(defRaw, '2C', '6C', this._headersFallbackActive)) {
            this._mikas123DynamicAdcReady = true;
          } else {
            this._mikas123DynamicAdcFailed = true;
          }
        }
        if (this._mikas123DynamicAdcReady) {
          const rawF0 = await this._sendKwp('21F0', 1200);
          this._throwIfSecurityDenied(rawF0);
          await this._trackDesyncAndMaybeEnableHeaders(rawF0, '21');
          const frameInput = this._extractResponseForParser(rawF0);
          if (frameInput) {
            const parsed = parseMikas123FrameAdc(frameInput, { target: this.latestData });
            if (parsed) {
              this._adcTick += 1;
              return this.latestData;
            }
          }
          this._mikas123DynamicAdcFailed = true;
        }
      }

      const raw = await this._sendKwp('2103', 1200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const frameInput = this._extractResponseForParser(raw);
      if (!frameInput) return null;
      const parsed = parseMikas123FrameAdc(frameInput, { target: this.latestData });
      if (!parsed) return null;
      this._adcTick += 1;
      return this.latestData;
    }

    if (this.activeFamily.arch === 'mikas11') {
      const raw = await this._sendKwp('2103', 1200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const frameInput = this._extractResponseForParser(raw);
      if (!frameInput) return null;
      const parsed = parseMikas11Frame2103(frameInput, { target: this.latestData });
      if (!parsed) return null;
      this._adcTick += 1;
      return this.latestData;
    }

    const cmd = this._mikas103FallbackTo2103 ? '2103' : '21E2';
    let raw = await this._sendKwp(cmd, 1200);
    this._throwIfSecurityDenied(raw);

    if (cmd === '21E2') {
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc === '11' || nrc === '12' || _extractPayload(raw, 0x61) === null) {
        this._mikas103FallbackTo2103 = true;
        raw = await this._sendKwp('2103', 1200);
        this._throwIfSecurityDenied(raw);
      }
    }

    await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const frameInput = this._extractResponseForParser(raw);
    if (!frameInput) return null;
    const parsed = parseMikas103FrameAdc(frameInput, {
      variant: this.activeFamily.m103Variant || 'mikas103',
      target: this.latestData
    });
    if (!parsed) return null;
    this._adcTick += 1;
    return this.latestData;
  }

  /**
   * Чтение сервисных записей (регистратора) `21 05` -> `61 05` на Микас 12 / 12.48.
   */
  async readRecorder2105(): Promise<Recorder2105Data> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 60', 500).catch(() => {});
    const hdr = this._nonstandardKwpHeaderForCmd('2105') || 'AT SH 81 10 F1';
    await this.elm.send(hdr, 500).catch(() => {});
    try {
      const raw = await this.elm.send('2105', 2500);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
      const nrc = _extractNegativeNrc(raw, '21');
      if (nrc) {
        throw new Error(`ЭБУ Микас отклонил запрос регистратора 21 05 (7F 21 ${nrc})`);
      }
      const parsed = parseRecorder2105Frame(raw, {
        requireHeadered: this._headersFallbackActive
      });
      if (!parsed) {
        throw new Error('ЭБУ Микас не вернул корректный кадр сервисных записей 61 05');
      }
      this.latestRecorder = parsed;
      return parsed;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    await this.elm.send('AT SH 84 10 F1', 500).catch(() => {});
    try {
      let raw = await this.elm.send('1800FF00', 2200);
      this._throwIfSecurityDenied(raw);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
      if (hasStoppedToken(raw) && this.elm?.isConnected) {
        await this.delay(200);
        raw = await this.elm.send('1800FF00', 2200);
        this._throwIfSecurityDenied(raw);
      }
      const bytes =
        _extractPayload(raw, 0x58, this._headersFallbackActive) ||
        _extractPayload(raw, 0x57, this._headersFallbackActive);
      if (!bytes || bytes.length < 2) {
        const nrc = _extractNegativeNrc(raw, '18');
        if (nrc) {
          throw new Error(`ЭБУ Микас отклонил запрос ошибок (7F 18 ${nrc})`);
        }
        if (!raw || /NO\s*DATA|ERROR|UNABLE|STOPPED|\?/i.test(raw)) {
          throw new Error('ЭБУ Микас не ответил на запрос ошибок (проверьте зажигание)');
        }
        throw new Error(
          `Некорректный ответ ЭБУ Микас на запрос ошибок: ${String(raw).slice(0, 32) || 'пусто'}`
        );
      }
      const count = bytes[1];
      if (count === 0) return [];
      const brand: DtcBrand = this.detectedMatch?.brand || this.activeFamily.brand || 'gaz';
      const ecuLabel = this.detectedMatch?.name || this.activeFamily.name;
      const dtcs: DtcCode[] = [];
      for (let i = 2; i + 2 < bytes.length && dtcs.length < count; i += 3) {
        const b1 = bytes[i];
        const b2 = bytes[i + 1];
        const st = bytes[i + 2];
        if (b1 === 0 && b2 === 0) continue;
        const code = _formatDtc2Bytes(b1, b2);
        const isActive = (st & 0x60) !== 0 || (st & 0x01) !== 0;
        dtcs.push({
          code,
          desc: lookupCatalogDtc(code, { system: 'engine', brand }),
          ecu: ecuLabel,
          statusByte: st,
          isActive,
          statusText: isActive ? 'Текущая (KWP)' : 'Сохранённая (KWP)'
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
    await this.elm.send('AT SH 83 10 F1', 500).catch(() => {});
    try {
      const raw = await this.elm.send('14FF00', 3500);
      this._throwIfSecurityDenied(raw);
      return _extractPayload(raw, 0x54, this._headersFallbackActive) !== null;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readEcuInfo(): Promise<EcuInfo> {
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    let recorder: Recorder2105Data | undefined = this.latestRecorder || undefined;
    if (!recorder && this.activeFamily.supportsRecorder2105 && this.elm?.isConnected) {
      recorder = await this.readRecorder2105().catch(() => undefined);
    }
    const regFamily =
      this.activeFamily.id === 'zaz_mikas76'
        ? VAZ_ECU_FAMILIES.zaz_mikas76
        : this.activeFamily.id === 'mikas_10_3'
          ? VAZ_ECU_FAMILIES.mikas_10_3
          : this._isMikas12Family()
            ? VAZ_ECU_FAMILIES.mikas_12
            : VAZ_ECU_FAMILIES.mikas_11;
    const calId = this.detectedFirmware || recorder?.firmwareId || '—';
    return {
      protocol: this.detectedMatch?.name || this.activeFamily.name,
      bus: this._nonstandardKwpActive
        ? 'K-Line KWP2000 (совместимый режим, AT H1, RADR=0x10)'
        : 'K-Line KWP2000 (Fast Init, RADR=0x10)',
      vin: recorder?.vin || '—',
      calibrationId: calId,
      ecuName: this.detectedMatch?.name || this.activeFamily.name,
      ecuMeta:
        this.detectedMatch ||
        (regFamily
          ? {
              familyId: regFamily.id,
              brand: regFamily.brand,
              name: this.activeFamily.name,
              bus: 'KLINE',
              euroClass: regFamily.euroClass,
              throttleType: this.activeFamily.isElectronicThrottle ? 'electronic' : 'mechanical',
              confidence: 'low',
              matchedBy: 'busFallback'
            }
          : undefined),
      recorder,
      adapter: st
    };
  }

  getAdcProfile(): AdcProfileKind {
    return 'm73_hfm5';
  }

  getActuatorFamilyId(): string {
    if (this.activeFamily.id === 'mikas_12' && this.isBifuelProfile) {
      return 'mikas_12_cng';
    }
    if (this.activeFamily.id === 'mikas_12_3' && this.cylinderCount === 8) {
      return 'mikas_12_3_v8';
    }
    return this.activeFamily.id;
  }

  isBifuelActive(): boolean {
    return this.activeFamily.arch === 'mikas12' && this.isBifuelProfile;
  }

  setBifuelMode(enabled: boolean): void {
    this.isBifuelProfile = Boolean(enabled) && this.activeFamily.arch === 'mikas12';
    if (this.isBifuelProfile && this._supports2109 === false) {
      this._supports2109 = null;
    }
  }

  getCylinderCount(): 4 | 8 {
    return this.cylinderCount;
  }

  setCylinderCount(count: 4 | 8): void {
    this.cylinderCount = count === 8 ? 8 : 4;
  }

  getSupportedCalibrations() {
    return getMikasCalibrationsForFamily(this.getActuatorFamilyId());
  }

  getSupportedServiceProcedures() {
    return getMikasServiceProceduresForFamily(this.getActuatorFamilyId());
  }

  private _getActuatorMap(): Readonly<Record<string, MikasActuatorDef>> {
    if (this.activeFamily.arch === 'mikas12') return MIKAS12_ACTUATOR_MAP;
    if (this.activeFamily.arch === 'mikas12_3') return MIKAS123_ACTUATOR_MAP;
    if (this.activeFamily.arch === 'mikas11') return MIKAS11_ACTUATOR_MAP;
    return MIKAS103_ACTUATOR_MAP;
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

  async runActuatorTest(
    testType: string,
    options?: {
      allowIdleCylinderBalance?: boolean;
      durationMs?: number;
      onSample?: (sample: TelemetryData) => boolean | undefined;
    } | null
  ): Promise<boolean> {
    const map = this._getActuatorMap();
    const item = map[testType];
    if (!item) {
      throw new Error(`Механизм «${testType}» не поддерживается ЭБУ ${this.activeFamily.name}`);
    }

    if (/^(?:inj|coil)[5-8]_test$/.test(testType) && this.cylinderCount < 8) {
      throw new Error(
        `Механизм «${item.name}» доступен только в V8-конфигурации (8 цилиндров). Включите профиль или опцию V8.`
      );
    }

    // Встроенные проверки безопасности CarLab (строго speed === 0, и rpm === 0 для опасных ИМ на Микас 12/12.3/12.48)
    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0) {
      throw new Error(
        `Тесты ИМ заблокированы: автомобиль в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
      );
    }
    const isInjector = /^(?:gas_)?inj[1-8]_test$/.test(testType);
    const allowIdleBalance = Boolean(options?.allowIdleCylinderBalance && isInjector);
    const allowRunning = ALLOWED_ON_RUNNING_MIKAS_ACTUATORS.has(testType);
    if (this._isMikas12Family()) {
      if (allowIdleBalance) {
        if (rpm < 500 || rpm > 1500) {
          throw new Error(
            `Баланс цилиндров заблокирован: обороты (${rpm} об/мин) вне диапазона ХХ 500–1500 об/мин.`
          );
        }
        if (this.latestData.flags && this.latestData.flags.idle === false) {
          throw new Error('Баланс цилиндров заблокирован: отсутствует признак холостого хода.');
        }
      } else if (!allowRunning && rpm > 0) {
        throw new Error(
          `Тест «${item.name}» заблокирован: двигатель работает (${rpm} об/мин). Разрешено только при заглушенном ДВС (0 об/мин).`
        );
      }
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
    try {
      const startHdr = this._headerForCmd(item.startCmd);
      const shStart = await this.elm.send(startHdr, 500);
      if (!_isAtOk(shStart)) {
        throw new Error(`Адаптер не подтвердил заголовок ${startHdr} (${shStart || 'пусто'})`);
      }
      activationAttempted = true;
      const resp = await this.elm.send(item.startCmd, 1800);
      try {
        this._throwIfSecurityDenied(resp);
      } catch (err) {
        activationRejected = true;
        throw err;
      }
      const nrc = _extractNegativeNrc(resp, '30');
      if (nrc) {
        activationRejected = true;
        throw new Error(`ЭБУ отклонил активацию «${item.name}» (7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения активации «${item.name}» от ЭБУ`);
      }

      if (onSample) {
        const startAt = Date.now();
        while (!this._abortActuatorTest && this.elm.isConnected) {
          const remaining = holdDurationMs - (Date.now() - startAt);
          if (remaining <= 0) break;
          await this._delayInterruptible(Math.min(350, remaining));
          if (this._abortActuatorTest || !this.elm.isConnected) break;
          if (!this._nonstandardKwpActive) {
            await this.elm.send('AT SH 81 10 F1', 400).catch(() => '');
          }
          const sample = await this.pollCycle().catch(() => null);
          if (sample && onSample(sample) === false) {
            this._abortActuatorTest = true;
            break;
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
          if (_hasPositiveSid(offResp, '30', '70', this._headersFallbackActive)) break;
        }
        await this.delay(60);
        const shRel = await this.elm.send(this._headerForCmd(item.releaseCmd), 500).catch(() => '');
        if (_isAtOk(shRel)) {
          await this.elm.send(item.releaseCmd, 1000).catch(() => '');
        }
      }
      if (this.elm?.isConnected) {
        await this.restoreBusConfig().catch(() => {});
      }
    }
  }

  private _buildRegulatorCmd(idHex: string, rawByte: number): { wireId: string; cmd: string } {
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const val = Math.max(0, Math.round(rawByte));

    if (this.activeFamily.arch === 'mikas103' || this.activeFamily.arch === 'mikas12_3') {
      // Микас 7.6 / 10.3 / 11.4+ / 12.3: 2-байтный BE (41=РХХ, 42=обороты ХХ, 51=КПА * 10)
      if (cleanId === '42') {
        const rpmVal = Math.min(0xffff, val * 10);
        return {
          wireId: '42',
          cmd: `304207${rpmVal.toString(16).toUpperCase().padStart(4, '0')}`
        };
      }
      if (cleanId === '43' || cleanId === '51') {
        const purgeVal = Math.min(1000, val * 10);
        return {
          wireId: '51',
          cmd: `305107${purgeVal.toString(16).toUpperCase().padStart(4, '0')}`
        };
      }
      const word = Math.min(0xffff, val);
      return {
        wireId: cleanId,
        cmd: `30${cleanId}07${word.toString(16).toUpperCase().padStart(4, '0')}`
      };
    }

    if (this.activeFamily.arch === 'mikas12') {
      // Микас 12 / 12.48: 1-байтные уставки IOControl 30 <ID> 07 <VAL>
      // 41=шаговый мотор (%), 42=обороты ХХ (rawByte = rpm/10), 43=КПА (%), UI '55' -> 'C1' (дроссель E-Gas %)
      const wireId = cleanId === '55' ? 'C1' : cleanId;
      const byteHex = (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
      return { wireId, cmd: `30${wireId}07${byteHex}` };
    }

    // Микас 11 (Евро-2 / Евро-3): 1-байтные уставки IOControl 30 <ID> 07 <val>
    // UI '41' (РХХ) -> 'C0' (РДВ %), UI '55' (дроссель E-Gas) -> 'C1'
    const wireId = cleanId === '41' ? 'C0' : cleanId === '55' ? 'C1' : cleanId;
    const byteHex = (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
    return { wireId, cmd: `30${wireId}07${byteHex}` };
  }

  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: M73SetpointOptions | null = null
  ): Promise<boolean> {
    if (options?.isCancelled?.()) return false;
    const cleanId = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0) {
      throw new Error(
        `Регулировка ИМ заблокирована: автомобиль в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
      );
    }
    if ((cleanId === '55' || cleanId === 'C1' || cleanId === '82') && rpm > 0) {
      throw new Error(
        `Управление механизмом (${cleanId}) заблокировано: двигатель работает (${rpm} об/мин). Разрешено только при 0 об/мин.`
      );
    }

    const { cmd } = this._buildRegulatorCmd(idHex, rawByte);

    if (!this._regulatorBusActive || this._nonstandardKwpActive) {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});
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
      this._throwIfSecurityDenied(resp);
      const nrc = _extractNegativeNrc(resp, '30');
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
      this.activeFamily.arch === 'mikas103' || this.activeFamily.arch === 'mikas12_3'
        ? cleanId === '43'
          ? '51'
          : cleanId
        : this.activeFamily.arch === 'mikas12'
          ? cleanId === '55'
            ? 'C1'
            : cleanId
          : cleanId === '41'
            ? 'C0'
            : cleanId === '55'
              ? 'C1'
              : cleanId;
    const cmd = `30${wireId}00`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const shResp = await this.elm.send(this._headerForCmd(cmd), 500).catch(() => '');
      if (!_isAtOk(shResp)) return false;
      const resp = await this.elm.send(cmd, 1200);
      this._throwIfSecurityDenied(resp);
      return _hasPositiveSid(resp, '30', '70', this._headersFallbackActive);
    } finally {
      await this.restoreBusConfig();
    }
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  /**
   * Прямое управление клапаном газового редуктора Микас 12 CNG/LPG (`30 82 07 <u8>`).
   */
  async setGasReducerValve(percent: number): Promise<boolean> {
    if (this.activeFamily.arch !== 'mikas12' || !this.isBifuelProfile) {
      throw new Error(
        'Клапан газового редуктора доступен только при активном профиле Микас 12 CNG/ГБО.'
      );
    }
    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0 || rpm > 0) {
      throw new Error(
        `Управление клапаном редуктора заблокировано: требуется стоянка 0 км/ч и заглушенный ДВС 0 об/мин (текущие: ${speed} км/ч, ${rpm} об/мин).`
      );
    }
    const built = buildMikas12GasReducerValveCmd(percent);
    return this._sendIoControlSingle(built.cmd, 'Клапан газового редуктора');
  }

  /**
   * Запрос переключения режима топливоподачи Газ / Бензин Микас 12 CNG/LPG (`30 83 07 <00|01>`).
   */
  async setGasFuelSwitch(target: Mikas12GasFuelSwitchTarget): Promise<boolean> {
    if (this.activeFamily.arch !== 'mikas12' || !this.isBifuelProfile) {
      throw new Error(
        'Переключение Газ/Бензин доступно только при активном профиле Микас 12 CNG/ГБО.'
      );
    }
    const speed = Number(this.latestData.speed || 0);
    if (speed > 0) {
      throw new Error(
        `Запрос переключения Газ/Бензин заблокирован в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
      );
    }
    const built = buildMikas12GasFuelSwitchCmd(target);
    return this._sendIoControlSingle(
      built.cmd,
      target === 'gas' ? 'Переключение на газ' : 'Переключение на бензин'
    );
  }

  async releaseGasControl(idHex: '82' | '83'): Promise<boolean> {
    return this.releaseActuatorControl(idHex);
  }

  private async _sendIoControlSingle(cmd: string, label: string): Promise<boolean> {
    this._regulatorBusActive = false;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const hdr = this._headerForCmd(cmd);
      const shResp = await this.elm.send(hdr, 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок ${hdr} (${shResp || 'пусто'})`);
      }
      const resp = await this.elm.send(cmd, 1500);
      this._throwIfSecurityDenied(resp);
      const nrc = _extractNegativeNrc(resp, '30');
      if (nrc) {
        throw new Error(`ЭБУ отклонил «${label}» (${cmd}, 7F 30 ${nrc})`);
      }
      if (!_hasPositiveSid(resp, '30', '70', this._headersFallbackActive)) {
        throw new Error(`Нет подтверждения (70) на «${label}» (${cmd})`);
      }
      return true;
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Чтение текущей калибровки ЭБУ Микас (`30 <ID> 01` -> `70 <ID> 01 <DATA>`).
   */
  async readMikasCalibration(key: MikasCalibrationKey): Promise<number | null> {
    const famId = this.getActuatorFamilyId();
    const spec = getMikasCalibrationSpec(famId, key);
    if (!spec) {
      throw new Error(`Калибровка «${key}» не поддерживается ЭБУ ${this.activeFamily.name}`);
    }
    const cmd = `30${spec.idHex}01`;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 40', 500).catch(() => {});
    try {
      const hdr = this._headerForCmd(cmd);
      const shResp = await this.elm.send(hdr, 500);
      if (!_isAtOk(shResp)) return null;
      const resp = await this.elm.send(cmd, 1500);
      this._throwIfSecurityDenied(resp);
      const bytes = _extractPayload(resp, 0x70, this._headersFallbackActive);
      if (!bytes) return null;
      return decodeMikasCalibrationResponse(famId, key, bytes);
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Регулировка и сохранение калибровки (УОЗ, октан-корректор, RCOD, RCOK) в ЭБУ Микас
   * с жёсткой проверкой диапазонов и скорости 0 км/ч.
   */
  async writeMikasCalibration(
    key: MikasCalibrationKey,
    value: number,
    options?: { skipSafetyCheck?: boolean } | null
  ): Promise<number> {
    const famId = this.getActuatorFamilyId();
    const check = validateMikasCalibrationValue(famId, key, value);
    if (!check.valid || !check.spec) {
      throw new Error(check.error || `Недопустимое значение калибровки «${key}»`);
    }
    if (!options?.skipSafetyCheck) {
      const speed = Number(this.latestData.speed || 0);
      if (speed > 0) {
        throw new Error(
          `Запись калибровки «${check.spec.title}» заблокирована в движении (${speed} км/ч). Разрешено строго на стоянке (0 км/ч).`
        );
      }
    }
    const encoded = encodeMikasCalibrationCmd(famId, key, value);
    await this._sendIoControlSingle(encoded.cmd, check.spec.title);
    const rounded =
      check.spec.step < 1 || check.spec.scale > 1 ? Math.round(value * 10) / 10 : Math.round(value);
    return rounded;
  }

  async releaseMikasCalibration(key: MikasCalibrationKey): Promise<boolean> {
    const spec = getMikasCalibrationSpec(this.getActuatorFamilyId(), key);
    if (!spec) return false;
    return this.releaseActuatorControl(spec.idHex);
  }

  private async _sendRoutineCmd(
    cmdHex: string,
    expectedPosSidHex: '71' | '51',
    timeoutMs = 2500
  ): Promise<{ ok: boolean; nrcHex: string | null; raw: string }> {
    const reqSidHex = cmdHex.slice(0, 2).toUpperCase();
    this._regulatorBusActive = false;
    await this.elm.send('AT AT 0', 500).catch(() => {});
    await this.elm.send('AT ST 60', 500).catch(() => {});
    try {
      const hdr = this._headerForCmd(cmdHex);
      const shResp = await this.elm.send(hdr, 500);
      if (!_isAtOk(shResp)) {
        throw new Error(`Адаптер не подтвердил заголовок ${hdr} (${shResp || 'пусто'})`);
      }
      const raw = await this.elm.send(cmdHex, timeoutMs);
      this._throwIfSecurityDenied(raw);
      const nrcHex = _extractNegativeNrc(raw, reqSidHex);
      if (nrcHex) {
        return { ok: false, nrcHex, raw };
      }
      const ok = _hasPositiveSid(raw, reqSidHex, expectedPosSidHex, this._headersFallbackActive);
      return { ok, nrcHex: null, raw };
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Шаг 0 мастера калибровки электронного дросселя Микас:
   * проверка поддержки семейства, зажигания (связи), скорости 0 км/ч, оборотов 0 об/мин и АКБ.
   */
  async checkThrottleCalibrationPreconditions(options?: {
    readFresh?: boolean;
  }): Promise<MikasThrottleWizardSnapshot> {
    const famId = this.getActuatorFamilyId();
    const cmds = getMikasThrottleCalibrationCommands(famId);
    if (!cmds) {
      return {
        phase: 'error',
        stepIndex: 0,
        message: `Калибровка электронного дросселя не поддерживается для ${this.activeFamily.name} (механический привод заслонки).`
      };
    }

    let sample: TelemetryData | null = this.latestData;
    if (options?.readFresh !== false && this.elm?.isConnected) {
      const fresh = await this.pollCycle().catch(() => null);
      if (fresh) {
        sample = fresh;
      } else if (this._lastFrame2101At === 0) {
        sample = null;
      }
    }

    const preconditions = evaluateMikasThrottlePreconditions(sample);
    if (!preconditions.canProceed) {
      return {
        phase: 'preconditions_failed',
        stepIndex: 0,
        message: preconditions.blockingReason || 'Условия калибровки дросселя не выполнены.',
        preconditions,
        throttleBeforePct: sample ? sample.throttle : null
      };
    }

    return {
      phase: 'ready_step1',
      stepIndex: 1,
      message: 'Условия выполнены: зажигание ВКЛ, 0 км/ч, 0 об/мин. Можно запускать шаг 1.',
      instruction:
        'Не нажимайте педаль газа. Нажмите «Запустить шаг 1» для фиксации нулевого упора дросселя.',
      preconditions,
      throttleBeforePct: sample ? sample.throttle : null
    };
  }

  /**
   * Шаг 1 мастера калибровки электронного дросселя:
   * повторная проверка 0 км/ч и 0 об/мин, отправка `31 10 50` (Микас 11ET/12) или `31 10` (Микас 10.3+/12.3).
   */
  async startThrottleCalibrationStep1(): Promise<MikasThrottleWizardSnapshot> {
    const famId = this.getActuatorFamilyId();
    const cmds = getMikasThrottleCalibrationCommands(famId);
    if (!cmds) {
      return {
        phase: 'error',
        stepIndex: 0,
        message: `Калибровка электронного дросселя не поддерживается для ${this.activeFamily.name}.`
      };
    }

    const preconditions = evaluateMikasThrottlePreconditions(this.latestData);
    if (!preconditions.canProceed) {
      return {
        phase: 'preconditions_failed',
        stepIndex: 0,
        message: preconditions.blockingReason || 'Нарушены условия безопасности перед шагом 1.',
        preconditions,
        throttleBeforePct: this.latestData.throttle
      };
    }

    const throttleBeforePct = this.latestData.throttle;
    try {
      const res = await this._sendRoutineCmd(cmds.step1Cmd, '71', 3000);
      if (!res.ok) {
        return {
          phase: 'error',
          stepIndex: 1,
          message: res.nrcHex
            ? formatMikasRoutineNrc(res.nrcHex)
            : `ЭБУ не подтвердил запуск шага 1 калибровки (${cmds.step1Cmd}).`,
          preconditions,
          step1Ok: false,
          throttleBeforePct,
          nrcHex: res.nrcHex
        };
      }
      return {
        phase: 'awaiting_pedal_cycle',
        stepIndex: 2,
        message: `Шаг 1 подтверждён ЭБУ (71, команда ${cmds.step1Cmd}). Выполните ход педали газа.`,
        instruction:
          'Плавно нажмите педаль газа до упора в пол, удерживайте 1–2 секунды, затем полностью отпустите педаль и нажмите «Завершить калибровку».',
        preconditions,
        step1Ok: true,
        throttleBeforePct
      };
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) {
        return {
          phase: 'error',
          stepIndex: 1,
          message: err.message,
          preconditions,
          step1Ok: false,
          throttleBeforePct,
          nrcHex: '33',
          securityDenied: true
        };
      }
      return {
        phase: 'error',
        stepIndex: 1,
        message: err instanceof Error ? err.message : String(err),
        preconditions,
        step1Ok: false,
        throttleBeforePct
      };
    }
  }

  /**
   * Шаг 2 мастера калибровки электронного дросселя:
   * отправка `31 11 00` (Микас 11ET/12) или `31 11` (Микас 10.3+/12.3) и контрольное чтение статуса/положения заслонки.
   */
  async finishThrottleCalibrationStep2(): Promise<MikasThrottleWizardSnapshot> {
    const famId = this.getActuatorFamilyId();
    const cmds = getMikasThrottleCalibrationCommands(famId);
    if (!cmds) {
      return {
        phase: 'error',
        stepIndex: 0,
        message: `Калибровка электронного дросселя не поддерживается для ${this.activeFamily.name}.`
      };
    }

    const speed = Number(this.latestData.speed || 0);
    const rpm = Number(this.latestData.rpm || 0);
    if (speed > 0 || rpm > 0) {
      return {
        phase: 'preconditions_failed',
        stepIndex: 2,
        message: `Шаг 2 заблокирован: требуется 0 км/ч и 0 об/мин (текущие: ${speed} км/ч, ${rpm} об/мин).`
      };
    }

    const throttleBeforePct = this.latestData.throttle;
    try {
      const res = await this._sendRoutineCmd(cmds.step2Cmd, '71', 3500);
      if (!res.ok) {
        return {
          phase: 'error',
          stepIndex: 2,
          message: res.nrcHex
            ? formatMikasRoutineNrc(res.nrcHex)
            : `ЭБУ не подтвердил завершение калибровки дросселя (${cmds.step2Cmd}).`,
          step1Ok: true,
          step2Ok: false,
          throttleBeforePct,
          nrcHex: res.nrcHex
        };
      }

      const freshAfter = await this.pollCycle().catch(() => null);
      const throttleAfterPct = freshAfter ? freshAfter.throttle : this.latestData.throttle;
      return {
        phase: 'completed',
        stepIndex: 3,
        message: `Калибровка электронного дросселя успешно завершена (${cmds.step2Cmd} → 71). Выключите зажигание на 10 секунд для сохранения адаптаций.`,
        step1Ok: true,
        step2Ok: true,
        throttleBeforePct,
        throttleAfterPct
      };
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) {
        return {
          phase: 'error',
          stepIndex: 2,
          message: err.message,
          step1Ok: true,
          step2Ok: false,
          throttleBeforePct,
          nrcHex: '33',
          securityDenied: true
        };
      }
      return {
        phase: 'error',
        stepIndex: 2,
        message: err instanceof Error ? err.message : String(err),
        step1Ok: true,
        step2Ok: false,
        throttleBeforePct
      };
    }
  }

  /**
   * Выполнение диагностических тестов (нейтрализатор `31 48 00`, старение ДК `31 47 00`)
   * и раздельных сбросов адаптаций/моточасов/максимумов строго на поддерживаемых подсемействах Микас.
   */
  async runMikasServiceProcedure(
    procedureId: Exclude<MikasServiceProcedureId, 'throttle_calibration'>
  ): Promise<MikasServiceRunResult> {
    const famId = this.getActuatorFamilyId();
    const procs = getMikasServiceProceduresForFamily(famId);
    const proc = procs.find((p) => p.id === procedureId);
    if (!proc) {
      throw new Error(
        `Сервисная процедура «${procedureId}» не поддерживается для ЭБУ ${this.activeFamily.name}`
      );
    }

    const pre = evaluateMikasServicePreconditions(proc, this.latestData);
    if (!pre.canProceed) {
      throw new Error(pre.blockingReason || `Условия запуска «${proc.title}» не выполнены.`);
    }

    try {
      const res = await this._sendRoutineCmd(proc.commandHex, proc.expectedPositiveSidHex, 3500);
      if (!res.ok) {
        return {
          ok: false,
          procedureId,
          commandHex: proc.commandHex,
          nrcHex: res.nrcHex,
          message: res.nrcHex
            ? formatMikasRoutineNrc(res.nrcHex)
            : `ЭБУ не подтвердил выполнение «${proc.title}» (${proc.commandHex}).`
        };
      }

      const requiresIgnitionCycle = proc.expectedPositiveSidHex === '51';
      if (requiresIgnitionCycle) {
        this.isInitialized = false;
      }
      return {
        ok: true,
        procedureId,
        commandHex: proc.commandHex,
        requiresIgnitionCycle,
        message: requiresIgnitionCycle
          ? `«${proc.title}» подтверждён ЭБУ (${proc.commandHex} → 51). Выключите зажигание на 10 секунд и переподключитесь.`
          : `«${proc.title}» успешно выполнен ЭБУ (${proc.commandHex} → 71).`
      };
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) {
        return {
          ok: false,
          procedureId,
          commandHex: proc.commandHex,
          nrcHex: '33',
          securityDenied: true,
          message: err.message
        };
      }
      throw err;
    }
  }

  async resetController(): Promise<M73ResetResult> {
    return this.resetWithInit();
  }

  async resetWithInit(): Promise<M73ResetResult> {
    if (!this.elm?.isConnected) return 'failed';
    if (this._isMikas12Family()) {
      const speed = Number(this.latestData.speed || 0);
      const rpm = Number(this.latestData.rpm || 0);
      if (speed > 0 || rpm > 0) {
        throw new Error(
          `Сброс ЭБУ с инициализацией заблокирован: разрешено строго на стоянке при заглушенном двигателе (текущие: ${speed} км/ч, ${rpm} об/мин).`
        );
      }
    }
    const wasInitialized = this.isInitialized;
    let dispatched = false;
    this._regulatorBusActive = false;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST FF', 500).catch(() => {});
      const shResp = await this.elm.send('AT SH 82 10 F1', 500);
      if (!_isAtOk(shResp)) return 'failed';
      if (!this.elm?.isConnected) return 'failed';
      dispatched = true;
      const resp = await this.elm.send('1101', 3500);
      this._throwIfSecurityDenied(resp);
      const nrc = _extractNegativeNrc(resp, '11');
      if (nrc) return 'failed';
      const rawClean = _cleanHex(stripDataErrorTail(resp).text);
      const clean = _stripLeadingPending78(rawClean, '11');
      const hadPending78 = clean !== rawClean;
      if (_hasPositiveSid(resp, '11', '51', this._headersFallbackActive)) {
        this.isInitialized = false;
        return 'ok';
      }
      if (
        (hadPending78 && !clean) ||
        ((/NO\s*DATA|STOPPED/i.test(resp) || !clean) && wasInitialized)
      ) {
        this.isInitialized = false;
        return 'uncertain';
      }
      return 'failed';
    } catch (err) {
      if (err instanceof MikasSecurityAccessError) throw err;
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
}
