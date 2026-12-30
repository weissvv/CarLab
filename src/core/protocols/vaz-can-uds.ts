/**
 * Нативный UDS-протокол CAN 11-bit (500 кбод) для ЭБУ ВАЗ / LADA:
 *  - Итэлма М74 CAN / М74 CAN MAP / М74.5 / М74М / М74.8 / М74.9
 *  - Итэлма М75 CAN
 *  - Итэлма М86 (Vesta / XRAY / Granta FL / Largus)
 *  - Bosch ME17.9.7 / ME17.9.71 CAN
 *
 * Реализует:
 *  - Инициализацию CAN 11-bit (`AT SP 6`, `7E0 -> 7E8`) с явным Flow Control
 *    (`AT D0`, `AT FCSH 7E0`, `AT FCSD 30 00 01`, `AT FCSM 1`, `AT CRA 7E8`, `AT CAF 1`)
 *    и переиспользованием `IsoTpParser` из `obd2.ts`.
 *  - Зондирование `22 00 01`: при `62 00 01` активирует быстрый нативный UDS-режим,
 *    при `7F 22` / `NO DATA` прозрачно откатывается на `Obd2Protocol`.
 *  - Парсинг `22 00 01` (основная телеметрия, флаги, ДК1/ДК2, коррекции, ДАД/ДМРВ),
 *    `22 00 02` (пропуски по цилиндрам 1–4), `22 00 03` (АЦП CAN-блоков),
 *    `22 00 05` (регистратор -> паспорт ЭБУ), `22 00 07` (каналы е-газ и отскоки УОЗ).
 *  - UDS DTC `19 02 FF` с декодированием FTB-симптома ISO 14229-1 и сбросом `14 FF FF FF`.
 *  - Нативные ИМ (UDS `2F 00 <ID>` с авто-fallback на `30 <ID>`) и раздельные сервисные сбросы:
 *    сброс контроллера (`11 01`) и сброс с инициализацией обучения (`11 90`)
 *    строго при `speed === 0 && rpm === 0`.
 */

import type { AdcProfileKind } from '../adc-evaluator';
import { getActiveElmOptions, getSpacesAtCommand, resolveElmPollingTiming } from '../elm-options';
import type {
  ActuatorDef,
  CatalystWearInfo,
  CustomPidDef,
  DiscoveredEcu,
  DtcCode,
  EcuDetectedMeta,
  EcuFlagKey,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ReadinessResult,
  Recorder2105Data,
  TelemetryData
} from '../types';
import { BaseProtocol } from './base';
import { sendFinalAtReset } from './kline-helpers';
import { sendWithBusyRetry } from './kwp-frame';
import { type EngineParamsInput, IsoTpParser, Obd2Protocol } from './obd2';
import {
  ALLOWED_ON_RUNNING_ACTUATORS,
  type ExplicitRejectError,
  M74_ACTUATOR_MAP,
  M86_EXTRA_DIDS,
  M7489_ACTUATOR_MAP,
  VAZ_CAN_22000C_CNG_CUSTOM_PIDS,
  VAZ_CAN_220001_CUSTOM_PIDS,
  VAZ_CAN_220001_EXTRA_FLAG_KEYS,
  VAZ_CAN_220002_CUSTOM_PIDS,
  VAZ_CAN_220002_EXTRA_FLAG_KEYS,
  VAZ_CAN_220007_CUSTOM_PIDS,
  VAZ_CAN_MAF_EXTRA_SENSOR_IDS,
  VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS,
  type VazCanActuatorRunOptions,
  type VazCanIoControlPrefix,
  type VazCanResetResult,
  type VazCanSetpointOptions,
  type VazCanUdsOptions
} from './vaz-can/catalog';
import {
  _decodeAscii,
  _extractNegativeResponse,
  _extractUdsPayload,
  _hasResponsePending78,
  _isBgHandoffError
} from './vaz-can/codec';
import { VazCanFrameParsers } from './vaz-can/parsers';
import { identifyEcuFirmware, isVazMe17Family, VAZ_ECU_FAMILIES } from './vaz-firmware-registry';

export type {
  VazCanActuatorRunOptions,
  VazCanIoControlPrefix,
  VazCanResetResult,
  VazCanSetpointOptions,
  VazCanUdsOptions
};
export {
  M86_EXTRA_DIDS,
  VAZ_CAN_22000C_CNG_CUSTOM_PIDS,
  VAZ_CAN_220001_CUSTOM_PIDS,
  VAZ_CAN_220001_EXTRA_FLAG_KEYS,
  VAZ_CAN_220002_CUSTOM_PIDS,
  VAZ_CAN_220002_EXTRA_FLAG_KEYS,
  VAZ_CAN_220007_CUSTOM_PIDS,
  VAZ_CAN_MAF_EXTRA_SENSOR_IDS,
  VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS,
  VazCanFrameParsers
};

export class VazCanUdsProtocol extends BaseProtocol {
  static Parsers = VazCanFrameParsers;
  static M74_ACTUATOR_MAP = M74_ACTUATOR_MAP;
  static M7489_ACTUATOR_MAP = M7489_ACTUATOR_MAP;
  static M86_EXTRA_DIDS = M86_EXTRA_DIDS;

  ecuFamily: string;
  detectedBus = 'CAN 11-bit (500 кбод)';
  detectedProtocolName = 'ВАЗ CAN UDS (ISO 14229)';
  nativeUdsActive = false;
  isMapVariant = false;
  ioControlPrefix: VazCanIoControlPrefix;
  _ioControlResolved = false;

  detectedFirmware = '';
  detectedHardwareId = '';
  detectedMatch: EcuDetectedMeta | null = null;
  latestRecorder: Recorder2105Data | null = null;
  latestM86ExtraDids: Record<string, string | number | boolean> = {};
  _lastFrame2101At = 0;
  _abortActuatorTest = false;
  _busConfigDirty = false;
  _regulatorBusActive = false;

  private _pollTick = 0;
  private _adcTick = 0;
  private _extraDidCursor = 0;
  private _unsupportedExtraDids = new Set<string>();
  private _supports220002: boolean | null = null;
  private _supports220004: boolean | null = null;
  private _supports220007: boolean | null = null;
  private _supports22000C: boolean | null = null;
  private _supports22200D: boolean | null = null;
  private _obdFallback: Obd2Protocol | null = null;
  private _obdAuxHelper: Obd2Protocol | null = null;
  private _cachedIdentDids: Record<string, string> = {};
  private _options: VazCanUdsOptions;

  constructor(elm: ElmTransportLike, options: VazCanUdsOptions | null = null) {
    super(elm, {
      id: options?.id || 'vaz_m74_can',
      name: options?.name || 'ВАЗ CAN UDS'
    });
    this._options = options || {};
    this.ecuFamily = options?.ecuFamily || 'vaz_m74_can';
    this.isMapVariant =
      this.ecuFamily === 'vaz_m74_can_map' ||
      this.ecuFamily === 'vaz_m74m_map' ||
      this.ecuFamily === 'vaz_m74_8' ||
      this.ecuFamily === 'vaz_m74_9' ||
      this.ecuFamily === 'vaz_m86' ||
      this.ecuFamily === 'vaz_m86_cng';
    const isM7489Init = this.ecuFamily === 'vaz_m74_8' || this.ecuFamily === 'vaz_m74_9';
    this.ioControlPrefix = options?.ioControlPrefix || (isM7489Init ? '2FA8' : '2F00');
    this._ioControlResolved = Boolean(options?.ioControlPrefix);
    this.detectedFirmware = options?.firmwareId || '';
    this.detectedHardwareId = options?.hardwareId || '';
    this.detectedMatch = options?.detectedMatch || null;
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: true,
      obd2: true,
      freezeFrame: true,
      readiness: true,
      mode06: true,
      canScan: true,
      udsScan: true,
      vazBodyScan: true
    });
  }

  get supportedMode01Pids(): Set<string> | undefined {
    return this._obdFallback?.supportedMode01Pids;
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    if (this.nativeUdsActive) {
      return this.isMapVariant ? VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS : VAZ_CAN_MAF_EXTRA_SENSOR_IDS;
    }
    return this._obdFallback ? this._obdFallback.getExtraSupportedSensorIds() : [];
  }

  override getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    if (this.nativeUdsActive) {
      return this._supports220002 !== false
        ? [...VAZ_CAN_220001_EXTRA_FLAG_KEYS, ...VAZ_CAN_220002_EXTRA_FLAG_KEYS]
        : VAZ_CAN_220001_EXTRA_FLAG_KEYS;
    }
    return this._obdFallback ? this._obdFallback.getExtraSupportedFlagKeys() : [];
  }

  get customPids(): CustomPidDef[] {
    if (this._obdFallback) {
      return this._obdFallback.customPids;
    }
    const userPids = this._options.customPids || [];
    if (!this.nativeUdsActive) {
      return userPids;
    }
    const builtIn: CustomPidDef[] = [...VAZ_CAN_220001_CUSTOM_PIDS];
    if (this._supports220002 !== false) {
      builtIn.push(...VAZ_CAN_220002_CUSTOM_PIDS);
    }
    if (this._supports220007 !== false) {
      builtIn.push(...VAZ_CAN_220007_CUSTOM_PIDS);
    }
    if (this.isCngCandidate && this._supports22000C !== false) {
      builtIn.push(...VAZ_CAN_22000C_CNG_CUSTOM_PIDS);
    }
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
    if (!Array.isArray(this._options.customPids)) {
      this._options.customPids = [];
    }
    const idx = this._options.customPids.findIndex((p) => p.id === pid.id);
    if (idx >= 0) this._options.customPids[idx] = { ...pid };
    else this._options.customPids.push({ ...pid });
    this._obdFallback?.addCustomPid(pid);
  }

  resetPollScheduler(): void {
    this._obdFallback?.resetPollScheduler();
  }

  get isM7489(): boolean {
    return this.ecuFamily === 'vaz_m74_8' || this.ecuFamily === 'vaz_m74_9';
  }

  get isM86(): boolean {
    return this.ecuFamily === 'vaz_m86' || this.ecuFamily === 'vaz_m86_cng';
  }

  /** OpenDiag dn.java:122 — расширенные DID (`22 00 0B`, `22 20 0D`, `2035..2A01`) общие для M86 и M74M */
  get supportsM86ExtendedDids(): boolean {
    return this.isM86 || this.ecuFamily === 'vaz_m74m' || this.ecuFamily === 'vaz_m74m_map';
  }

  get isM86Cng(): boolean {
    return (
      this.ecuFamily === 'vaz_m86_cng' ||
      /CNG|\bI765(?:G|BZ|LG)\w*/i.test(this.detectedFirmware || '') ||
      /CNG/i.test(this.detectedMatch?.name || '')
    );
  }

  get isCngCandidate(): boolean {
    return this.isM86Cng;
  }

  get isVazMe1797(): boolean {
    return isVazMe17Family(this.ecuFamily);
  }

  get isMe1797(): boolean {
    return this.isVazMe1797;
  }

  getAdcProfile(): AdcProfileKind {
    if (
      this.isMapVariant ||
      this.ecuFamily === 'vaz_m74_can_map' ||
      this.ecuFamily === 'vaz_m74m_map' ||
      this.isM7489 ||
      this.isM86
    ) {
      return 'vaz_can_map';
    }
    if (
      this.isVazMe1797 ||
      this.ecuFamily === 'vaz_m74_can' ||
      this.ecuFamily === 'vaz_m74m' ||
      this.ecuFamily === 'vaz_m75' ||
      this.ecuFamily === 'vaz_m75_can'
    ) {
      return 'vaz_can_freq_maf';
    }
    return 'vaz_can_uds';
  }

  getActuatorFamilyId(): string {
    return this.ecuFamily || 'vaz_m74_can';
  }

  private _getActuatorMap(): Readonly<Record<string, ActuatorDef>> {
    if (this.isM7489) return M7489_ACTUATOR_MAP;
    return M74_ACTUATOR_MAP;
  }

  private _createObdDelegate(): Obd2Protocol {
    const fam = VAZ_ECU_FAMILIES[this.ecuFamily];
    return new Obd2Protocol(this.elm, {
      id: this.protocolId,
      name: this.protocolName,
      protocolCode: '6',
      defaultHeader: '7E0',
      enableUdsScan: true,
      udsEcus: this._options.udsEcus || [
        { tx: '7E0', rx: '7E8', name: `Двигатель ВАЗ (${fam?.name || this.protocolName})` },
        { tx: '7E1', rx: '7E9', name: 'АКПП / АМТ ВАЗ' },
        { tx: '7E3', rx: '7EB', name: 'АБС Bosch 9.0 CAN' },
        { tx: '7E5', rx: '7ED', name: 'SRS Takata CAN' }
      ],
      customPids: this._options.customPids || []
    });
  }

  private _getObdAuxHelper(): Obd2Protocol {
    if (this._obdFallback) return this._obdFallback;
    if (!this._obdAuxHelper) {
      const helper = this._createObdDelegate();
      helper.busFormat = 'CAN_11BIT';
      helper.isInitialized = true;
      this._obdAuxHelper = helper;
    }
    return this._obdAuxHelper;
  }

  /**
   * Настраивает CAN 11-bit (`AT SP 6`, `7E0 -> 7E8`) с явным Flow Control ВАЗ.
   */
  async configureCanBus(timeoutCmd = 'AT ST 32'): Promise<void> {
    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const timing = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 1',
      stCmd: timeoutCmd,
      fixedAutoStCmd: timeoutCmd
    });
    const cmds = [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT AL',
      'AT SW 00',
      'AT D0',
      'AT SP 6',
      'AT SH 7E0',
      'AT FCSH 7E0',
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CRA 7E8',
      'AT CAF 1',
      timing.atCmd,
      timing.stCmd
    ];
    for (const cmd of cmds) {
      await this.elm.send(cmd, 500).catch(() => '');
    }
    this._busConfigDirty = false;
  }

  /**
   * Обновляет только тайминги ELM327 (`AT AT`/`AT ST`), когда CAN-шина 11-bit (`AT SP 6`, `7E0/7E8`, Flow Control)
   * уже настроена на этапе автоопределения `VazExtendedProtocol._tryCanIdent()`.
   */
  async configureCanTimingOnly(timeoutCmd = 'AT ST 32'): Promise<void> {
    const timing = resolveElmPollingTiming(getActiveElmOptions(), {
      atCmd: 'AT AT 1',
      stCmd: timeoutCmd,
      fixedAutoStCmd: timeoutCmd
    });
    await this.elm.send(timing.atCmd, 500).catch(() => '');
    await this.elm.send(timing.stCmd, 500).catch(() => '');
    this._busConfigDirty = false;
  }

  async restoreBusConfig(): Promise<boolean> {
    if (this._obdFallback) {
      return this._obdFallback.restoreBusConfig();
    }
    if (!this.elm?.isConnected) return false;
    this._regulatorBusActive = false;
    await this.configureCanBus('AT ST 32');
    return true;
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  private _sendUds(cmd: string, timeoutMs = 1400): Promise<string> {
    return sendWithBusyRetry(this.elm, cmd, timeoutMs, {
      delayFn: (ms) => this.delay(ms)
    });
  }

  private _flushIsoTpWarnings(): void {
    if (IsoTpParser.lastWarnings.length === 0) return;
    for (const w of IsoTpParser.lastWarnings) {
      this.elm.log('warn', w);
    }
    IsoTpParser.lastWarnings = [];
  }

  /**
   * Инициализация CAN-канала и зондирование `22 00 01`:
   *  - `62 00 01 ...` -> быстрый нативный UDS-режим;
   *  - `7F 22` / `NO DATA` -> прозрачный fallback на `Obd2Protocol`.
   */
  async initEcu(
    initOpts?: {
      skipBusConfig?: boolean;
      cachedIdentDids?: Record<string, string>;
    } | null
  ): Promise<boolean> {
    this.isInitialized = false;
    this.nativeUdsActive = false;
    this._obdFallback = null;
    this._obdAuxHelper = null;
    this._cachedIdentDids = { ...(initOpts?.cachedIdentDids || {}) };
    this._pollTick = 0;
    this._adcTick = 0;
    this._extraDidCursor = 0;
    this._unsupportedExtraDids.clear();
    this.latestM86ExtraDids = {};
    this._supports220002 = null;
    this._supports220004 = null;
    this._supports220007 = null;
    this._supports22000C = null;
    this._supports22200D = null;
    this._lastFrame2101At = 0;
    this._abortActuatorTest = false;
    this._regulatorBusActive = false;
    this.latestRecorder = null;
    this.latestData = BaseProtocol.createEmptyData();

    if (initOpts?.skipBusConfig) {
      await this.configureCanTimingOnly('AT ST 40');
    } else {
      await this.configureCanBus('AT ST 40');
    }

    const probeRaw = await this._sendUds('220001', 1600).catch(() => '');
    const probeParsed = VazCanFrameParsers.parseFrame220001(probeRaw, this.latestData, {
      familyId: this.ecuFamily,
      isMap: this.isMapVariant
    });
    this._flushIsoTpWarnings();

    if (probeParsed) {
      this.nativeUdsActive = true;
      this._lastFrame2101At = Date.now();
      // Не переклассифицируем ДМРВ-блок в MAP по эвристике 220001, если семейство уже точно определено по прошивке (confidence: 'high')
      const hasHighConfidenceFamily = this.detectedMatch?.confidence === 'high';
      if (
        !this.isMapVariant &&
        !hasHighConfidenceFamily &&
        VazCanFrameParsers.detectMapFrom220001(probeRaw, { familyId: this.ecuFamily })
      ) {
        this.isMapVariant = true;
        if (this.ecuFamily === 'vaz_m74_can') {
          this.ecuFamily = 'vaz_m74_can_map';
        } else if (this.ecuFamily === 'vaz_m74m') {
          this.ecuFamily = 'vaz_m74m_map';
        }
      }
      this.detectedProtocolName = this.isMapVariant
        ? 'ВАЗ CAN UDS MAP (22 00 01)'
        : 'ВАЗ CAN UDS (22 00 01)';
      this.capabilities = BaseProtocol.createDefaultCapabilities({
        adc: true,
        actuators: true,
        regulators: true,
        resetWithInit: true,
        recorder2105: true,
        freezeFrame: true,
        readiness: true,
        mode06: true,
        canScan: true,
        obd2: true,
        udsScan: true,
        vazBodyScan: true
      });
      const pollTiming = resolveElmPollingTiming(getActiveElmOptions(), {
        atCmd: 'AT AT 1',
        stCmd: 'AT ST 32',
        fixedAutoStCmd: 'AT ST 32'
      });
      await this.elm.send(pollTiming.atCmd, 500).catch(() => '');
      await this.elm.send(pollTiming.stCmd, 500).catch(() => '');
      this.isInitialized = true;
      this.elm.log(
        'info',
        `ВАЗ CAN UDS активирован (${this.ecuFamily}${this.isMapVariant ? ', ДАД/MAP' : ''}): быстрый опрос 22 00 01, АЦП 22 00 03, регистратор 22 00 05, ИМ и сбросы.`
      );
      return true;
    }

    // Прозрачный откат на стандартный OBD-II CAN (Mode 01/03/04)
    const neg = _extractNegativeResponse(probeRaw, '22');
    this.elm.log(
      'warn',
      `Нативный UDS 22 00 01 не поддержан (${neg ? neg.rawHex : 'NO DATA'}), переключение на OBD-II CAN fallback...`
    );
    const fallback = this._createObdDelegate();
    await fallback.initEcu();
    if (fallback.busFormat === 'CAN_11BIT') {
      const fbHeader = String(fallback.profile?.defaultHeader || '')
        .replace(/\s+/g, '')
        .toUpperCase();
      if (fbHeader && fbHeader !== '7DF' && fbHeader !== '18DB33F1') {
        for (const fcCmd of ['AT D0', `AT FCSH ${fbHeader}`, 'AT FCSD 30 00 01', 'AT FCSM 1']) {
          await fallback._sendAt(fcCmd, 500).catch(() => '');
        }
      } else {
        await fallback._sendAt('AT D0', 500).catch(() => '');
        await fallback._sendAt('AT FCSM 0', 500).catch(() => '');
      }
    }
    this._obdFallback = fallback;
    this.nativeUdsActive = false;
    this.detectedBus =
      fallback.busFormat === 'CAN_29BIT' ? 'CAN 29-bit (500 кбод)' : 'CAN 11-bit (500 кбод)';
    this.detectedProtocolName = fallback.detectedProtocolName || 'OBD-II CAN (fallback)';
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      freezeFrame: true,
      readiness: true,
      mode06: true,
      canScan: true,
      obd2: true,
      udsScan: true,
      vazBodyScan: true
    });
    this.isInitialized = true;
    return true;
  }

  setEngineParams(params: EngineParamsInput): void {
    this._obdFallback?.setEngineParams(params);
    this._obdAuxHelper?.setEngineParams(params);
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    this._abortActuatorTest = true;
    this._regulatorBusActive = false;
    if (this._obdFallback) {
      return this._obdFallback.stopSession();
    }
    if (this.elm?.isConnected) {
      await this.elm.send('AT CRA', 400).catch(() => '');
      await this.elm.send('AT PC', 400).catch(() => '');
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  override isPureObd2(): boolean {
    return Boolean(this._obdFallback);
  }

  override isNativeKline(): boolean {
    return false;
  }

  override getKeepAliveCommand(): string {
    return this._obdFallback ? '01 00' : '3E00';
  }

  override getDisplayName(): string {
    if (this._obdFallback) {
      return this.detectedMatch?.name || this.detectedProtocolName || 'OBD-II CAN';
    }
    const fam = VAZ_ECU_FAMILIES[this.ecuFamily];
    return this.detectedMatch?.name || fam?.name || this.protocolName;
  }

  async checkEcuAlive(): Promise<boolean> {
    if (this._obdFallback) {
      return this._obdFallback.checkEcuAlive();
    }
    if (!this.elm?.isConnected) return false;
    if (this._busConfigDirty || this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    try {
      const raw = await this._sendUds('3E00', 800);
      if (_extractUdsPayload(raw, '3E', 0x7e) !== null) return true;
      const neg = _extractNegativeResponse(raw, '3E');
      if (neg) {
        const raw2 = await this._sendUds('3E01', 800).catch(() => '');
        if (_extractUdsPayload(raw2, '3E', 0x7e) !== null) return true;
      }
      const probe = await this._sendUds('220001', 1000).catch(() => '');
      return _extractUdsPayload(probe, '22', 0x62, 0x00, 0x01) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Быстрый цикл опроса: 1 запрос `22 00 01` даёт полный срез параметров,
   * а `22 00 02` (пропуски) и `22 00 07` (е-газ/отскоки УОЗ) подмешиваются с делителем частоты.
   */
  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    if (this._obdFallback) {
      const d = await this._obdFallback.pollCycle(activeSensorIds);
      if (d) this.latestData = d;
      return d;
    }
    if (this._busConfigDirty || this._regulatorBusActive) {
      await this.restoreBusConfig();
    }

    const raw = await this._sendUds('220001', 1400);
    const parsed = VazCanFrameParsers.parseFrame220001(raw, this.latestData, {
      familyId: this.ecuFamily,
      isMap: this.isMapVariant
    });
    this._flushIsoTpWarnings();
    if (!parsed) return null;

    this._lastFrame2101At = Date.now();
    this._pollTick += 1;

    // Раз в 4 цикла читаем `22 00 02` (пропуски по цилиндрам), если блок не отклонил его 7F 22
    if (this._supports220002 !== false && this._pollTick % 4 === 0) {
      const raw02 = await this.elm.send('220002', 1100).catch(() => '');
      if (
        VazCanFrameParsers.parseFrame220002(raw02, this.latestData, { familyId: this.ecuFamily })
      ) {
        this._supports220002 = true;
      } else if (_extractNegativeResponse(raw02, '22')) {
        this._supports220002 = false;
      }
    }

    // Раз в 6 циклов читаем `22 00 07` (каналы е-газ и отскоки УОЗ по цилиндрам)
    if (this._supports220007 !== false && this._pollTick % 6 === 0) {
      const raw07 = await this.elm.send('220007', 1100).catch(() => '');
      if (
        VazCanFrameParsers.parseFrame220007(raw07, this.latestData, { familyId: this.ecuFamily })
      ) {
        this._supports220007 = true;
      } else if (_extractNegativeResponse(raw07, '22')) {
        this._supports220007 = false;
      }
    }

    // Для M86 CNG: раз в 3 цикла подмешиваем газовые параметры `22 00 0C` (при NRC отключается)
    if (this.isCngCandidate && this._supports22000C !== false && this._pollTick % 3 === 0) {
      const raw0c = await this.elm.send('22000C', 1100).catch(() => '');
      if (VazCanFrameParsers.parseFrame22000CCng(raw0c, this.latestData)) {
        this._supports22000C = true;
      } else if (_extractNegativeResponse(raw0c, '22')) {
        this._supports22000C = false;
      }
    }

    // Редкий цикл опроса доп. DID ЭБУ M86 (`22 2035..2A01`): по 2 DID раз в 12 циклов с автоотключением при NRC
    if (
      this.supportsM86ExtendedDids &&
      this._pollTick % 12 === 0 &&
      this._unsupportedExtraDids.size < M86_EXTRA_DIDS.length
    ) {
      let polled = 0;
      let checked = 0;
      while (polled < 2 && checked < M86_EXTRA_DIDS.length) {
        const did = M86_EXTRA_DIDS[this._extraDidCursor % M86_EXTRA_DIDS.length];
        this._extraDidCursor = (this._extraDidCursor + 1) % M86_EXTRA_DIDS.length;
        checked += 1;
        if (this._unsupportedExtraDids.has(did)) continue;
        polled += 1;
        const rawExtra = await this.elm.send(`22${did}`, 900).catch(() => '');
        const parsedExtra = VazCanFrameParsers.parseM86ExtraDid(rawExtra, this.latestData);
        if (parsedExtra) {
          this.latestM86ExtraDids[parsedExtra.label] = parsedExtra.value;
        } else if (_extractNegativeResponse(rawExtra, '22')) {
          this._unsupportedExtraDids.add(did);
        }
      }
    }

    return this.latestData;
  }

  /**
   * Чтение АЦП CAN-блоков (`22 00 03`) с периодической синхронизацией `22 00 01` для актуального `rpm`/`flags`.
   */
  async readAdc220003(): Promise<TelemetryData | null> {
    if (!this.nativeUdsActive) return null;
    const raw = await this._sendUds('220003', 1400);
    const parsed = VazCanFrameParsers.parseFrame220003(raw, this.latestData, {
      isMap: this.isMapVariant,
      familyId: this.ecuFamily
    });
    this._flushIsoTpWarnings();
    return parsed ? this.latestData : null;
  }

  async pollAdcCycle(): Promise<TelemetryData | null> {
    if (!this.nativeUdsActive) return null;
    if (this._busConfigDirty || this._regulatorBusActive) {
      await this.restoreBusConfig();
    }
    const sinceMain = this._lastFrame2101At
      ? Date.now() - this._lastFrame2101At
      : Number.POSITIVE_INFINITY;
    if (this._adcTick > 0 && sinceMain >= 2800) {
      const rawMain = await this.elm.send('220001', 1400).catch(() => '');
      if (
        VazCanFrameParsers.parseFrame220001(rawMain, this.latestData, {
          familyId: this.ecuFamily,
          isMap: this.isMapVariant
        })
      ) {
        this._lastFrame2101At = Date.now();
        this._adcTick = 0;
      }
    }
    const adcData = await this.readAdc220003();
    if (adcData) {
      this._adcTick += 1;
      // Для M86 CNG дополнительно читаем АЦП газовых датчиков `22 00 04` (при NRC отключается)
      if (this.isCngCandidate && this._supports220004 !== false) {
        const raw04 = await this.elm.send('220004', 1100).catch(() => '');
        if (VazCanFrameParsers.parseFrame220004Cng(raw04, this.latestData)) {
          this._supports220004 = true;
        } else if (_extractNegativeResponse(raw04, '22')) {
          this._supports220004 = false;
        }
      }
      // Раз в 2 цикла АЦП подмешиваем фоновый шум ДД `22 00 07` (если поддерживается блоком)
      if (this._supports220007 !== false && this._adcTick % 2 === 0) {
        const raw07 = await this.elm.send('220007', 1000).catch(() => '');
        if (
          VazCanFrameParsers.parseFrame220007(raw07, this.latestData, { familyId: this.ecuFamily })
        ) {
          this._supports220007 = true;
        } else if (_extractNegativeResponse(raw07, '22')) {
          this._supports220007 = false;
        }
      }
      // Для M86 дополнительно читаем вспомогательный кадр `22 20 0D`
      if (
        this.supportsM86ExtendedDids &&
        this._supports22200D !== false &&
        this._adcTick % 2 === 1
      ) {
        const raw200d = await this.elm.send('22200D', 1000).catch(() => '');
        if (VazCanFrameParsers.parseFrame22200D(raw200d, this.latestData)) {
          this._supports22200D = true;
        } else if (_extractNegativeResponse(raw200d, '22')) {
          this._supports22200D = false;
        }
      }
    }
    return adcData;
  }

  /**
   * Чтение кадра износа катализатора `22 00 0B` по запросу (не замедляет основной цикл `22 00 01`).
   */
  async readCatalyst22000B(): Promise<CatalystWearInfo | null> {
    if (!this.nativeUdsActive) return null;
    const raw = await this._sendUds('22000B', 1400).catch(() => '');
    const parsed = VazCanFrameParsers.parseFrame22000B(raw, this.latestData, {
      familyId: this.ecuFamily
    });
    this._flushIsoTpWarnings();
    return parsed;
  }

  /**
   * Опциональное чтение доп. UDS DID ЭБУ М86 (`2035..2A01`) по запросу пользователя / вкладки.
   */
  async readM86ExtraDids(
    dids: readonly string[] = M86_EXTRA_DIDS
  ): Promise<Record<string, string | number | boolean>> {
    const result: Record<string, string | number | boolean> = {};
    if (!this.nativeUdsActive) return result;
    for (const did of dids) {
      const cleanDid = did.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      if (cleanDid.length !== 4 || this._unsupportedExtraDids.has(cleanDid)) continue;
      const raw = await this.elm.send(`22${cleanDid}`, 900).catch(() => '');
      const parsed = VazCanFrameParsers.parseM86ExtraDid(raw, this.latestData);
      if (parsed) {
        result[parsed.label] = parsed.value;
        this.latestM86ExtraDids[parsed.label] = parsed.value;
      } else if (_extractNegativeResponse(raw, '22')) {
        this._unsupportedExtraDids.add(cleanDid);
      }
    }
    return result;
  }

  /**
   * Чтение регистратора / сервисных записей `22 00 05` (совместимый с паспортом `Recorder2105Data`).
   */
  async readRecorder220005(): Promise<Recorder2105Data> {
    if (!this.nativeUdsActive) {
      throw new Error('Регистратор 22 00 05 доступен только в нативном UDS-режиме');
    }
    this.elm.log('info', 'Чтение регистратора ЭБУ ВАЗ CAN (22 00 05)...');
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST 60', 500).catch(() => '');
    try {
      const raw = await this.elm.send('220005', 2200);
      const parsed = VazCanFrameParsers.parseFrame220005(raw);
      if (!parsed) {
        const neg = _extractNegativeResponse(raw, '22');
        if (neg) {
          throw new Error(`ЭБУ отклонил запрос регистратора 22 00 05 (${neg.rawHex})`);
        }
        throw new Error('ЭБУ не вернул корректный кадр регистратора 62 00 05');
      }
      this.latestRecorder = parsed;
      return parsed;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readRecorder2105(): Promise<Recorder2105Data> {
    return this.readRecorder220005();
  }

  /**
   * Чтение UDS DTC (`19 02 FF`) с FTB-симптомами; при отказе `7F 19` пробует `19 02 09`, затем OBD-II `03`.
   */
  async readDtcCodes(): Promise<DtcCode[]> {
    if (this._obdFallback) {
      return this._obdFallback.readDtcCodes();
    }
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST 40', 500).catch(() => '');
    try {
      const ecuLabel = this.detectedMatch?.name || this.protocolName || 'ВАЗ CAN ЭБУ';
      const brand = this.detectedMatch?.brand || 'vaz';

      for (const cmd of ['1902AF', '1902FF', '190209']) {
        const raw = await this.elm.send(cmd, 2200).catch(() => '');
        if (/CAN\s*ERROR|BUS\s*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(String(raw || ''))) {
          throw new Error(`Ошибка шины CAN при чтении DTC (${String(raw).trim().slice(0, 40)})`);
        }
        const payload = _extractUdsPayload(raw, '19', 0x59, 0x02);
        if (payload) {
          return VazCanFrameParsers.parseUdsDtcs5902(payload, ecuLabel, brand);
        }
      }

      // Резервное чтение через стандартный OBD-II Mode 03/07
      return await this._getObdAuxHelper().readDtcCodes();
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Очистка UDS DTC (`14 FF FF FF` -> `54`, с поддержкой `7F 14 78` ResponsePending).
   */
  async clearDtcCodes(): Promise<boolean> {
    if (this._obdFallback) {
      return this._obdFallback.clearDtcCodes();
    }
    this.elm.log('info', 'Сброс кодов неисправностей UDS (14 FF FF FF)...');
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST FF', 500).catch(() => '');
    try {
      const raw = await this.elm.send('14FFFFFF', 3500);
      if (_extractUdsPayload(raw, '14', 0x54) !== null) {
        return true;
      }
      const neg = _extractNegativeResponse(raw, '14');
      if (neg && neg.nrc !== 0x78) {
        this.elm.log('warn', `ЭБУ отклонил 14 FF FF FF (${neg.rawHex}), попытка OBD-II 04...`);
        return await this._getObdAuxHelper().clearDtcCodes();
      }
      return false;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Чтение паспорта ЭБУ: регистратор `22 00 05` + VIN (`22 00 90` / `22 F1 90`) + ПО (`22 00 91` / `22 00 9A`).
   */
  async readEcuInfo(): Promise<EcuInfo> {
    if (this._obdFallback) {
      return this._obdFallback.readEcuInfo();
    }
    const st = this.elm?.state ? this.elm.state.getSummary() : null;
    let recorder: Recorder2105Data | undefined;
    try {
      recorder = await this.readRecorder220005();
    } catch {
      recorder = undefined;
    }

    let vin = recorder?.vin || '';
    // OpenDiag s8.java/u8.java: recorder.firmwareId (param_877) — это код запчастей, а не калибровка ПО
    let calibrationId = this.detectedFirmware || '';
    let hardwareId = this.detectedHardwareId || '';

    const readAsciiDid = async (didHex: string): Promise<string> => {
      const cmdKey = `22${didHex.toUpperCase()}`;
      const raw =
        this._cachedIdentDids[cmdKey] ?? (await this.elm.send(cmdKey, 1200).catch(() => ''));
      const hi = Number.parseInt(didHex.slice(0, 2), 16);
      const lo = Number.parseInt(didHex.slice(2, 4), 16);
      const bytes = _extractUdsPayload(raw, '22', 0x62, hi, lo);
      if (!bytes || bytes.length <= 3) return '';
      return _decodeAscii(bytes, 3, bytes.length - 3);
    };

    const readRawHexDid = async (didHex: string): Promise<string> => {
      const cmdKey = `22${didHex.toUpperCase()}`;
      const raw =
        this._cachedIdentDids[cmdKey] ?? (await this.elm.send(cmdKey, 1200).catch(() => ''));
      const hi = Number.parseInt(didHex.slice(0, 2), 16);
      const lo = Number.parseInt(didHex.slice(2, 4), 16);
      const bytes = _extractUdsPayload(raw, '22', 0x62, hi, lo);
      if (!bytes || bytes.length <= 3) return '';
      return Array.from(bytes.subarray(3))
        .map((v) => v.toString(16).toUpperCase().padStart(2, '0'))
        .join('');
    };

    if (!vin || vin.length < 10) {
      for (const did of ['0090', 'F190']) {
        const v = await readAsciiDid(did);
        if (v.length >= 10) {
          vin = v;
          break;
        }
      }
    }
    // OpenDiag `s8.java`/`u8.java`: `22 00 91` — каталожный номер (Hardware), `22 00 9A`/`94`/`9D`/`9C` — код ПО
    if (!hardwareId) {
      for (const did of ['0091', '0092', 'F187']) {
        const hw = await readAsciiDid(did);
        if (hw.length >= 3) {
          hardwareId = hw;
          break;
        }
      }
    }
    if (!calibrationId) {
      const swDids = ['009A', '0094', '009D', '009C', 'F195'];
      for (const did of swDids) {
        const fw = await readAsciiDid(did);
        if (fw.length >= 3) {
          calibrationId = fw;
          break;
        }
      }
    }

    // Доп. паспортные поля OpenDiag s8.java / u8.java:
    //  220096 -> номер утверждения (approvalNumber)
    //  220098 -> код тестера / СТО (testerCode)
    //  22009C -> версия данных (dataVersion)
    //  22009D -> версия ПО (softwareVersion)
    const canPassport: Record<string, string | undefined> = {};
    let hasCanPassport = false;
    const extraPassportSpecs: ReadonlyArray<{ did: string; key: string }> = [
      { did: '0092', key: 'supplierCode' },
      { did: '0094', key: 'softwareCode' },
      { did: '0096', key: 'approvalNumber' },
      { did: '0097', key: 'engineType' },
      { did: '0098', key: 'testerCode' },
      { did: '0099', key: 'programDate' },
      { did: '009A', key: 'diagDataId' },
      { did: '009C', key: 'dataVersion' },
      { did: '009D', key: 'softwareVersion' },
      { did: '00A1', key: 'bodySerial' },
      { did: '00A2', key: 'engineSerial' },
      { did: '00A3', key: 'manufactureDate' }
    ];
    for (const spec of extraPassportSpecs) {
      const val = await readAsciiDid(spec.did);
      if (val) {
        canPassport[spec.key] = val;
        hasCanPassport = true;
      }
    }
    // OpenDiag u8.java:14 (`info_6`: «Запись иммобилайзера», raw hex, DID 22 00 A0)
    const immoA0 = await readRawHexDid('00A0');
    if (immoA0) {
      canPassport.immoRecord = immoA0;
      hasCanPassport = true;
    }
    const recSparePart = recorder?.sparePartCode || recorder?.firmwareId || '';
    if (recSparePart) {
      canPassport.sparePartCode = recSparePart;
      hasCanPassport = true;
    }
    if (hardwareId) {
      canPassport.hardwareId = hardwareId;
    }

    const fam = VAZ_ECU_FAMILIES[this.ecuFamily];
    const ecuMeta =
      this.detectedMatch ||
      identifyEcuFirmware({
        softwareId: calibrationId,
        hardwareId,
        busHint: 'CAN'
      }) ||
      (fam
        ? {
            familyId: fam.id,
            brand: fam.brand,
            name: fam.name,
            bus: fam.bus,
            euroClass: fam.euroClass,
            throttleType: fam.throttleType,
            confidence: 'medium' as const,
            matchedBy: 'busFallback' as const
          }
        : undefined);

    let catalystWear: CatalystWearInfo | undefined;
    if (this.supportsM86ExtendedDids) {
      try {
        const cw = await this.readCatalyst22000B();
        if (cw) catalystWear = cw;
      } catch {
        catalystWear = undefined;
      }
    }

    return {
      protocol: this.detectedProtocolName,
      bus: this.detectedBus,
      vin: vin || '—',
      calibrationId: calibrationId || '—',
      hardwareId: hardwareId || undefined,
      ecuName: ecuMeta?.name || fam?.name || this.protocolName,
      ecuMeta,
      engineCode: canPassport.engineType || recorder?.engineCode || undefined,
      programDate: canPassport.programDate || recorder?.programDate || undefined,
      passport1A80: hasCanPassport ? canPassport : undefined,
      recorder,
      catalystWear,
      adapter: st
    };
  }

  /**
   * Внутренняя safety-проверка состояния ДВС по свежему кадру `22 00 01`.
   */
  private async _readFreshSafetyState(): Promise<{
    speed: number;
    rpm: number;
    flags?: TelemetryData['flags'];
  } | null> {
    for (let i = 0; i < 2; i++) {
      if (!this.elm?.isConnected) return null;
      const raw = await this.elm.send('220001', 1200).catch(() => '');
      const parsed = VazCanFrameParsers.parseFrame220001(raw, this.latestData, {
        familyId: this.ecuFamily,
        isMap: this.isMapVariant
      });
      if (parsed) {
        this._lastFrame2101At = Date.now();
        return { speed: parsed.speed, rpm: parsed.rpm, flags: parsed.flags };
      }
      if (i === 0) await this.delay(80);
    }
    return null;
  }

  /**
   * Адаптирует хвост команды IOControl под конкретный префикс (`2FA8` использует subfunction `03`,
   * а `2F00` и `30` — `06`/`07`), чтобы при fallback никогда не отправлялся невалидный `30 <ID> 03FF`.
   */
  private _adaptIoTailForPrefix(tailHex: string, prefix: VazCanIoControlPrefix): string {
    const t = tailHex.toUpperCase();
    if (prefix === '2FA8') {
      if (t === '06FF') return '03FF';
      if (t === '0600') return '0300';
      if (t.length === 4 && t.startsWith('07')) return `03${t.slice(2)}`;
      return t;
    }
    if (t === '03FF') return '06FF';
    if (t === '0300') return '0600';
    if (t.length === 4 && t.startsWith('03')) return `07${t.slice(2)}`;
    return t;
  }

  /**
   * Отправка команды IOControl (`2F 00 <ID> <tail>`, `2F A8 <ID> <tail>` для M74.8/M74.9,
   * с корректным перебором альтернатив `2F00` ↔ `2FA8` ↔ `30` при `7F xx 11/12/31`).
   */
  private async _sendIoControl(
    idHex: string,
    tailHex: string,
    timeoutMs = 1500
  ): Promise<{ ok: boolean; raw: string; negHex: string; usedPrefix: VazCanIoControlPrefix }> {
    const idUp = idHex.toUpperCase().padStart(2, '0');
    const tryPrefix = async (prefix: VazCanIoControlPrefix) => {
      const is2f = prefix === '2F00' || prefix === '2FA8';
      const reqSid = is2f ? '2F' : '30';
      const respSid = is2f ? 0x6f : 0x70;
      const expectedDidHi = prefix === '2FA8' ? 0xa8 : 0x00;
      const effectiveTail = this._adaptIoTailForPrefix(tailHex, prefix);
      const cmd = `${prefix}${idUp}${effectiveTail}`;
      const raw = await this.elm.send(cmd, timeoutMs);
      const okBytes = is2f
        ? _extractUdsPayload(raw, reqSid, respSid, expectedDidHi)
        : _extractUdsPayload(raw, reqSid, respSid);
      if (okBytes) {
        return { ok: true, raw, negHex: '', usedPrefix: prefix, serviceUnsupported: false };
      }
      const neg = _extractNegativeResponse(raw, reqSid);
      const serviceUnsupported = Boolean(
        neg && (neg.nrc === 0x11 || neg.nrc === 0x12 || neg.nrc === 0x31)
      );
      return {
        ok: false,
        raw,
        negHex: neg?.rawHex || '',
        usedPrefix: prefix,
        serviceUnsupported
      };
    };

    const first = await tryPrefix(this.ioControlPrefix);
    if (first.ok) {
      this._ioControlResolved = true;
      return first;
    }

    if (!this._ioControlResolved && first.serviceUnsupported) {
      const altList: VazCanIoControlPrefix[] =
        this.ioControlPrefix === '2F00'
          ? ['2FA8', '30']
          : this.ioControlPrefix === '2FA8'
            ? ['2F00', '30']
            : ['2F00', '2FA8'];
      let lastRes = first;
      for (const altPrefix of altList) {
        if (altPrefix === '2FA8' && tailHex === '01') {
          const probeRaw = await this.elm.send(`22A8${idUp}`, 900).catch(() => '');
          if (_extractUdsPayload(probeRaw, '22', 0x62, 0xa8) !== null) {
            this.ioControlPrefix = '2FA8';
            this._ioControlResolved = true;
            return { ok: true, raw: probeRaw, negHex: '', usedPrefix: '2FA8' };
          }
          continue;
        }
        const alt = await tryPrefix(altPrefix);
        if (alt.ok) {
          this.ioControlPrefix = altPrefix;
          this._ioControlResolved = true;
          return alt;
        }
        if (alt.negHex) lastRes = alt;
      }
      return lastRes;
    }
    return first;
  }

  private _assertIoResult(res: { ok: boolean; raw: string; negHex: string }, label: string): void {
    if (res.ok) return;
    if (res.negHex.endsWith('22')) {
      const err: ExplicitRejectError = new Error(
        `ЭБУ отклонил управление «${label}» (${res.negHex}: условия безопасности не соблюдены).`
      );
      err.isExplicitReject = true;
      throw err;
    }
    if (
      res.negHex.endsWith('11') ||
      res.negHex.endsWith('12') ||
      res.negHex.endsWith('31') ||
      res.negHex.endsWith('80')
    ) {
      const err: ExplicitRejectError = new Error(
        `Механизм «${label}» не поддерживается данной прошивкой ЭБУ (${res.negHex}).`
      );
      err.isExplicitReject = true;
      throw err;
    }
    if (res.negHex) {
      const err: ExplicitRejectError = new Error(
        `ЭБУ отклонил команду управления «${label}» (${res.negHex}).`
      );
      err.isExplicitReject = true;
      throw err;
    }
    throw new Error(`Нет подтверждения от ЭБУ для «${label}» (${res.raw || 'пустой ответ'}).`);
  }

  private async _delayInterruptible(totalMs: number): Promise<void> {
    if (this.delay !== BaseProtocol.prototype.delay) {
      await this.delay(totalMs);
      return;
    }
    const endAt = Date.now() + totalMs;
    while (!this._abortActuatorTest && this.elm?.isConnected) {
      const left = endAt - Date.now();
      if (left <= 0) break;
      await this.delay(Math.min(50, left));
    }
  }

  /**
   * Дискретный тест ИМ по CAN UDS (`2F 00 <ID> 01` -> `06 FF` -> удержание -> `06 00` -> `00`).
   * Встроенная safety-проверка: строго `speed === 0`, а для опасных ИМ ещё и `rpm === 0`.
   */
  async runActuatorTest(
    testType: string,
    options: VazCanActuatorRunOptions | null = null
  ): Promise<boolean> {
    if (!this.nativeUdsActive) {
      throw new Error('Тесты ИМ доступны только в нативном UDS-режиме CAN');
    }
    const map = this._getActuatorMap();
    const target = map[testType];
    if (!target) {
      throw new Error(`Механизм «${testType}» не поддерживается семейством ${this.ecuFamily}`);
    }
    if (this._abortActuatorTest) {
      this._abortActuatorTest = false;
      return false;
    }

    const isInjector = /^inj[1-4]_test$/.test(testType);
    const allowIdleBalance = Boolean(options?.allowIdleCylinderBalance && isInjector);
    const allowRunning = ALLOWED_ON_RUNNING_ACTUATORS.has(testType);
    const safety = options?.skipSafetyRead
      ? {
          speed: this.latestData.speed,
          rpm: this.latestData.rpm,
          flags: this.latestData.flags
        }
      : await this._readFreshSafetyState();

    if (!safety) {
      throw new Error('Не удалось проверить состояние двигателя (нет ответа 22 00 01).');
    }
    if (safety.speed > 0) {
      throw new Error('Тесты ИМ заблокированы: автомобиль в движении (скорость > 0 км/ч).');
    }
    if (allowIdleBalance) {
      if (safety.rpm < 500 || safety.rpm > 1500) {
        throw new Error(
          `Баланс цилиндров заблокирован: обороты (${safety.rpm} об/мин) вне допустимого диапазона ХХ 500–1500 об/мин.`
        );
      }
      if ('flags' in safety && safety.flags && safety.flags.idle === false) {
        throw new Error('Баланс цилиндров заблокирован: отсутствует признак холостого хода.');
      }
    } else if (!allowRunning && safety.rpm > 0) {
      throw new Error(
        `Тест «${target.name}» заблокирован: двигатель работает (${safety.rpm} об/мин). Разрешено только при заглушенном ДВС.`
      );
    }

    this.elm.log('info', `[CAN ИМ] Запуск теста: ${target.name} (ID ${target.id})`);
    let controlAcquired = false;
    let activationAttempted = false;
    let activationRejected = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;

    const isM7489Mode = (): boolean => this.ioControlPrefix === '2FA8';

    try {
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST 40', 500).catch(() => '');

      if (isM7489Mode()) {
        // M74.8/M74.9: чтение состояния `22 A8 <ID>` перед `2F A8 <ID> 03 FF`
        await this.elm.send(`22A8${target.id.toUpperCase().padStart(2, '0')}`, 900).catch(() => '');
        controlAcquired = true;
      } else {
        const initRes = await this._sendIoControl(target.id, '01', 1500);
        this._assertIoResult(initRes, target.name);
        controlAcquired = true;
      }
      if (this._abortActuatorTest) return false;

      // Динамически перечитываем ioControlPrefix после initRes (на случай авто-fallback 2F00 -> 2FA8)
      const onTail = isM7489Mode() ? '03FF' : '06FF';
      activationAttempted = true;
      const onRes = await this._sendIoControl(target.id, onTail, 1800);
      try {
        this._assertIoResult(onRes, target.name);
      } catch (e) {
        if ((e as ExplicitRejectError)?.isExplicitReject) activationRejected = true;
        throw e;
      }

      const holdDurationMs =
        typeof options?.durationMs === 'number' && options.durationMs > 0
          ? options.durationMs
          : target.duration;
      const onSample = typeof options?.onSample === 'function' ? options.onSample : null;
      const stepWaitMs = onSample ? 350 : 650;
      const useWallClock = this.delay === BaseProtocol.prototype.delay;
      const startAt = Date.now();
      let virtualElapsed = 0;
      while (!this._abortActuatorTest && this.elm.isConnected) {
        const elapsed = useWallClock ? Date.now() - startAt : virtualElapsed;
        const remaining = holdDurationMs - elapsed;
        if (remaining <= 0) break;
        const waitMs = Math.min(stepWaitMs, remaining);
        await this._delayInterruptible(waitMs);
        virtualElapsed += waitMs;
        if (this._abortActuatorTest || !this.elm.isConnected) break;
        const afterElapsed = useWallClock ? Date.now() - startAt : virtualElapsed;
        if (holdDurationMs - afterElapsed <= 150) break;
        try {
          if (onSample) {
            const sampleRaw = await this._sendUds('220001', 1200);
            const sample = VazCanFrameParsers.parseFrame220001(sampleRaw, this.latestData, {
              familyId: this.ecuFamily,
              isMap: this.isMapVariant
            });
            this._flushIsoTpWarnings();
            if (sample) {
              this._lastFrame2101At = Date.now();
              const keepGoing = onSample(sample);
              if (keepGoing === false) {
                this._abortActuatorTest = true;
                break;
              }
            }
          }
          if (isM7489Mode()) {
            await this.elm
              .send(`22A8${target.id.toUpperCase().padStart(2, '0')}`, 800)
              .catch(() => '');
          } else {
            await this._sendIoControl(target.id, '01', 800);
          }
        } catch (e) {
          if (_isBgHandoffError(e) || !this.elm.isConnected) throw e;
        }
      }

      return !this._abortActuatorTest;
    } finally {
      this._abortActuatorTest = false;
      const needOff = activationAttempted && !activationRejected;
      const offTail = isM7489Mode() ? '0300' : '0600';
      if (this.elm?.isConnected) {
        if (needOff) {
          for (let attempt = 0; attempt < 2 && this.elm.isConnected; attempt++) {
            try {
              const offRes = await this._sendIoControl(target.id, offTail, 1200);
              if (offRes.ok) break;
            } catch (e) {
              if (_isBgHandoffError(e)) break;
            }
          }
        }
        if (controlAcquired && this.elm.isConnected) {
          if (needOff) await this.delay(60);
          await this._sendIoControl(target.id, '00', 1200).catch(() => {});
        }
        await this.restoreBusConfig();
      } else {
        this._busConfigDirty = false;
      }
    }
  }

  /**
   * Чтение текущей уставки регулятора по CAN UDS (`2F 00 <ID> 01` -> байт 4 ответа `6F 00 <ID> 01 <val>`,
   * `22 A8 <ID>` для M74.8/M74.9 -> байт 3 ответа `62 A8 <ID> <val>`, или `30 <ID> 01` -> байт 3 ответа `70 <ID> 01 <val>`).
   */
  async readActuatorSetpoint(idHex: string): Promise<number | null> {
    if (!this.nativeUdsActive || !this.elm?.isConnected) return null;
    const idUp = String(idHex || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase()
      .padStart(2, '0');
    if (idUp.length !== 2) return null;
    const idByte = Number.parseInt(idUp, 16);

    this._busConfigDirty = true;
    await this.elm.send('AT AT 0', 500).catch(() => '');
    await this.elm.send('AT ST 40', 500).catch(() => '');
    try {
      if (this.ioControlPrefix === '2FA8') {
        const raw = await this.elm.send(`22A8${idUp}`, 1200);
        const b = _extractUdsPayload(raw, '22', 0x62, 0xa8);
        if (!b || b.length < 4 || b[2] !== idByte) return null;
        return b[3];
      }
      const res = await this._sendIoControl(idUp, '01', 1200);
      if (!res.ok) return null;
      if (res.usedPrefix === '2FA8') {
        const b = _extractUdsPayload(res.raw, '22', 0x62, 0xa8);
        if (!b || b.length < 4 || b[2] !== idByte) return null;
        return b[3];
      }
      if (res.usedPrefix === '2F00') {
        // OpenDiag se.java:953 (`b1(str.substring(2))`) + m74_im_menu.xml (byte 3 of `00 <ID> 01 <val>` = b[4])
        const b = _extractUdsPayload(res.raw, '2F', 0x6f, 0x00);
        if (!b || b.length < 5 || b[2] !== idByte) return null;
        return b[4];
      }
      const b = _extractUdsPayload(res.raw, '30', 0x70);
      if (!b || b.length < 4 || b[1] !== idByte) return null;
      return b[3];
    } catch {
      return null;
    } finally {
      await this.restoreBusConfig().catch(() => {});
    }
  }

  /**
   * Плавная уставка регулятора (желаемые обороты ХХ `42`, КПА `43`, открытие дросселя ME17 `55`).
   */
  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: VazCanSetpointOptions | null = null
  ): Promise<boolean> {
    if (!this.nativeUdsActive) {
      throw new Error('Регуляторы доступны только в нативном UDS-режиме CAN');
    }
    if (typeof idHex !== 'string' || !/^[0-9A-Fa-f]{2}$/.test(idHex)) {
      throw new Error('Некорректный идентификатор регулятора ИМ');
    }
    if (!Number.isFinite(rawByte)) {
      throw new Error('Некорректное значение уставки регулятора');
    }

    const keepBusConfig = Boolean(options?.keepBusConfig);
    const isCancelled = typeof options?.isCancelled === 'function' ? options.isCancelled : null;
    const clamped = Math.max(0, Math.min(255, Math.round(rawByte)));
    const hexVal = clamped.toString(16).toUpperCase().padStart(2, '0');

    if (isCancelled?.()) {
      if (!keepBusConfig) await this.restoreBusConfig();
      return false;
    }

    const needSafetyRead =
      !options?.skipSafetyRead && (!this._regulatorBusActive || Boolean(options?.forceSafetyRead));
    if (needSafetyRead) {
      const safety = await this._readFreshSafetyState();
      if (!safety) {
        throw new Error('Не удалось проверить скорость автомобиля (нет ответа 22 00 01).');
      }
      if (safety.speed > 0) {
        throw new Error(
          'Управление уставкой заблокировано: автомобиль в движении (скорость > 0 км/ч).'
        );
      }
      if (idHex.toUpperCase() === '55' && safety.rpm > 0) {
        throw new Error(
          'Управление дросселем (ID 55) разрешено только при заглушенном ДВС (0 об/мин).'
        );
      }
    }

    try {
      if (!this._regulatorBusActive) {
        this._busConfigDirty = true;
        await this.elm.send('AT AT 0', 500).catch(() => '');
        await this.elm.send('AT ST 40', 500).catch(() => '');
        // OpenDiag `jl.java:2816` (2FA8): предварительное чтение состояния `22 A8 <ID>` перед уставкой `03`;
        // OpenDiag `FragmentParams.java:533-584` (2F00/30): предварительный захват `01` перед уставкой `07`
        if (this.ioControlPrefix === '2FA8') {
          await this.elm.send(`22A8${idHex.toUpperCase().padStart(2, '0')}`, 900).catch(() => '');
        } else {
          await this._sendIoControl(idHex, '01', 900).catch(() => {});
        }
        this._regulatorBusActive = true;
      }
      if (isCancelled?.()) {
        await this.restoreBusConfig();
        return false;
      }
      const subCmd = this.ioControlPrefix === '2FA8' ? '03' : '07';
      const res = await this._sendIoControl(idHex, `${subCmd}${hexVal}`, 1600);
      this._assertIoResult(res, `Регулятор ${idHex.toUpperCase()}`);
      return true;
    } finally {
      if (!keepBusConfig) {
        await this.restoreBusConfig();
      }
    }
  }

  /**
   * Возврат управления регулятором контроллеру (`2F 00 <ID> 00` / `30 <ID> 00`).
   */
  async releaseActuatorControl(idHex: string): Promise<boolean> {
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      const res = await this._sendIoControl(idHex, '00', 1200);
      await this.restoreBusConfig();
      return res.ok;
    } catch {
      await this.restoreBusConfig().catch(() => {});
      return false;
    }
  }

  /**
   * Внутренний исполнитель сервисного сброса UDS `11 <subFn>` строго при `speed === 0 && rpm === 0`.
   */
  private async _executeUdsReset(
    subFnHex: '01' | '90' | '91',
    label: string
  ): Promise<VazCanResetResult> {
    if (!this.nativeUdsActive) {
      throw new Error(`${label} доступен только в нативном UDS-режиме CAN`);
    }
    if (!this.elm?.isConnected) return 'failed';

    const safety = await this._readFreshSafetyState();
    if (!safety) {
      throw new Error(
        `Не удалось проверить состояние двигателя перед операцией «${label}» (нет ответа 22 00 01).`
      );
    }
    if (safety.speed > 0 || safety.rpm > 0) {
      throw new Error(
        `${label} заблокирован: требуется стоянка (0 км/ч) и заглушенный двигатель (0 об/мин). Сейчас: ${safety.speed} км/ч, ${safety.rpm} об/мин.`
      );
    }

    const wasInitialized = this.isInitialized;
    let dispatched = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;

    this.elm.log('info', `[CAN UDS] Выполнение: ${label} (11 ${subFnHex})...`);
    try {
      await this.elm.send('AT AT 0', 500).catch(() => '');
      await this.elm.send('AT ST FF', 500).catch(() => '');

      dispatched = true;
      const raw = await this.elm.send(`11${subFnHex}`, 3500);
      const subFnNum = Number.parseInt(subFnHex, 16);
      const okBytes = _extractUdsPayload(raw, '11', 0x51);
      if (okBytes && (okBytes.length === 1 || okBytes[1] === subFnNum)) {
        this.isInitialized = false;
        return 'ok';
      }
      const neg = _extractNegativeResponse(raw, '11');
      if (neg) {
        if (neg.nrc === 0x78 && wasInitialized) {
          this.isInitialized = false;
          return 'uncertain';
        }
        this.elm.log('err', `[CAN UDS] ${label} отклонён ЭБУ (${neg.rawHex})`);
        return 'failed';
      }
      if (
        (IsoTpParser.isNegativeOrEmpty(raw) || _hasResponsePending78(raw, '11')) &&
        wasInitialized
      ) {
        this.isInitialized = false;
        return 'uncertain';
      }
      return 'failed';
    } catch (e) {
      if (_isBgHandoffError(e)) return 'failed';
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

  /**
   * Сброс контроллера без очистки адаптаций (`11 01` Hard Reset, строго при `speed === 0 && rpm === 0`).
   */
  async resetController(): Promise<VazCanResetResult> {
    return this._executeUdsReset('01', 'Сброс контроллера');
  }

  /**
   * Сброс с инициализацией обучения (UDS ECUReset `11 90`, строго при `speed === 0 && rpm === 0`).
   */
  async resetWithInit(): Promise<VazCanResetResult> {
    return this._executeUdsReset('90', 'Сброс с инициализацией обучения');
  }

  /**
   * Сброс конфигурации ЭБУ M86CAN (OpenDiag `l1.java` `k0[8]`: UDS ECUReset `11 91`, строго при `speed === 0 && rpm === 0`).
   */
  async resetConfiguration(): Promise<VazCanResetResult> {
    return this._executeUdsReset('91', 'Сброс конфигурации ЭБУ (M86)');
  }

  async readReadinessMonitors(): Promise<ReadinessResult> {
    try {
      return await this._getObdAuxHelper().readReadinessMonitors();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readMode06Tests(): Promise<Mode06TestResult[]> {
    try {
      return await this._getObdAuxHelper().readMode06Tests();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async readFreezeFrame(): Promise<FreezeFrameResult> {
    try {
      return await this._getObdAuxHelper().readFreezeFrame();
    } finally {
      await this.restoreBusConfig();
    }
  }

  async scanSupportedEcus(): Promise<DiscoveredEcu[]> {
    try {
      return await this._getObdAuxHelper().scanSupportedEcus();
    } finally {
      await this.restoreBusConfig();
    }
  }
}
