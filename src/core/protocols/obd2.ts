/**
 * Универсальный мультимарочный стек диагностики OBD-II (SAE J1979) + CAN ISO-TP (ISO 15765-2/4) + UDS (ISO 14229).
 * Содержит:
 *  - BusProtocolDetector: определение формата шины (CAN 11/29-bit, KWP, ISO 9141, J1850) по AT DPN и формату кадров
 *  - IsoTpParser: сборка однокадровых и многокадровых ответов (ISO-TP SF/FF/CF, ELM 0:/1:, разделение по ECU Header)
 *  - PollBatchScheduler: планировщик пачек Multi-PID / UDS Mode 22 (в рамках 7-байтного CAN Single Frame или STN-сегментации)
 *  - Obd2Protocol: автоопределение шины, bitmask discovery 0100..01A0, планировщик Fast/Med/Slow, DTC 03/07/0A + UDS 19 02,
 *    Freeze Frame 02, VIN/CalID 09, сканер ЭБУ, поддержка профильных UDS/OBDb/Torque PID.
 */

import {
  type DtcBrand,
  type DtcLookupContext,
  type DtcSystem,
  formatDtcWithSymptom,
  lookupDtc,
  lookupFtbSymptom,
  OBD2_DTC_DICTIONARY
} from '../dtc-catalog';
import { ElmBusTracker } from '../elm-bus-tracker';
import { getActiveElmOptions, getSpacesAtCommand, resolveElmPollingTiming } from '../elm-options';
import {
  evaluateFormulaGraph,
  FormulaCycleError,
  FormulaEngine,
  parseValueMap,
  type ResolvedFormulaNode,
  resolveFormulaOrder
} from '../formula-engine';
import {
  calculateInstantFuelRate,
  type FuelCalcAvailability,
  type FuelCalcConfig,
  type FuelCalcMethod,
  normalizeFuelCalcConfig,
  selectFuelCalcMethod
} from '../fuel-calculator';
import type {
  BusFormat,
  CustomPidDef,
  DiscoveredEcu,
  DtcCode,
  EcuInfo,
  ElmBusTrackerLike,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06SensorMeta,
  Mode06TestResult,
  ObdOnUdsMode,
  ReadinessResult,
  SensorDefinition,
  TelemetryData,
  UdsEcuTarget,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import {
  bytesToAscii as _bytesToAscii,
  round1Sym as _round1,
  round2Sym as _round2,
  round3Sym as _round3
} from './hex-utils';
import { sendFinalAtReset } from './kline-helpers';
import { decodeReadinessBytes, extractStandardObdDtcs, formatObdDtcBytes } from './obd2/decoders';
import { _hexToUint8, BusProtocolDetector, IsoTpParser, PROTOCOL_NAMES } from './obd2/framing';
import {
  buildMode06Formula,
  createCustomPidFromMode06Test,
  decodeMode06Payload,
  decodeMode06TestValue,
  type Mode06FormulaSpec
} from './obd2/mode06';
import {
  getPollRequestKey,
  PollBatchScheduler,
  PollSkipScheduler,
  resolveSkipCyclesTarget,
  type SkipSchedulerChannelState,
  type SkipSelectionResult,
  UDS_DID_LENGTHS_STORAGE_KEY
} from './obd2/schedulers';
import {
  DERIVED_SENSOR_DEPENDENCIES,
  type EngineParamsInput,
  type NormalizedCustomPid,
  type ObdPollBatch,
  type ObdPollRequest,
  READ_ONLY_DIAG_SIDS,
  STANDARD_CAN11_ECUS
} from './obd2/types';
import {
  MODE01_BITMASK_OFFSETS,
  MODE01_BY_HEX,
  type NumericTelemetryKey,
  STANDARD_MODE01_PIDS,
  type StandardMode01PidDef
} from './obd2-pid-catalog';

export type {
  EngineParamsInput,
  Mode06FormulaSpec,
  NormalizedCustomPid,
  NumericTelemetryKey,
  ObdPollBatch,
  ObdPollRequest,
  SkipSchedulerChannelState,
  SkipSelectionResult,
  StandardMode01PidDef
};
export {
  BusProtocolDetector,
  buildMode06Formula,
  createCustomPidFromMode06Test,
  getPollRequestKey,
  IsoTpParser,
  OBD2_DTC_DICTIONARY,
  PollBatchScheduler,
  PollSkipScheduler,
  PROTOCOL_NAMES,
  resolveSkipCyclesTarget,
  STANDARD_CAN11_ECUS,
  STANDARD_MODE01_PIDS,
  UDS_DID_LENGTHS_STORAGE_KEY
};

function setTelemetryField(data: TelemetryData, field: string, value: number): void {
  (data as unknown as Record<string, unknown>)[field] = value;
}

// Стандартные названия протоколов ELM327 (AT DPN)

export class Obd2Protocol extends BaseProtocol {
  static STANDARD_MODE01_PIDS = STANDARD_MODE01_PIDS;
  static OBD2_DTC_DICTIONARY = OBD2_DTC_DICTIONARY;
  static STANDARD_CAN11_ECUS = STANDARD_CAN11_ECUS;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  formulaEngine: FormulaEngine;
  optimizer: PollBatchScheduler;
  skipScheduler: PollSkipScheduler;
  detectedProtocolCode: string | null = null;
  detectedProtocolName = 'Не определён';
  busFormat: BusFormat = 'UNKNOWN';
  obdOnUdsMode: ObdOnUdsMode = 'auto';
  obdOnUdsActive = false;
  mode01Prefix: '01' | '22F4' = '01';
  supportedMode01Pids = new Set<string>();
  discoveredEcus: DiscoveredEcu[] = [];
  customPids: NormalizedCustomPid[] = [];
  formulaMaxAgeMs = 5000;
  _pollCycleCount = 0;
  _lastVoltageAt = 0;
  _activeHeader: string | null = null;
  _activeRxFilter: string | null = null;
  _lastFuelCalcTs = 0;
  engineDisplacementL: number;
  volumetricEfficiency: number;
  fuelCalcConfig: FuelCalcConfig;
  activeFuelCalcMethod: FuelCalcMethod = 'none';
  private _fallbackState: ElmBusTracker | null = null;
  private _warnedUnsafeCustomPids = new Set<string>();
  private _sensorTimestamps: Record<string, number> = Object.create(null);
  private _orderedCrossPids: ResolvedFormulaNode<NormalizedCustomPid>[] = [];

  constructor(elm: ElmTransportLike, profile: Partial<VehicleProfile> | null = null) {
    super(elm, {
      id: profile?.id || 'obd2_auto',
      name: profile?.name || 'OBD-II (Авто CAN/KWP)'
    });
    this.profile = {
      id: profile?.id || 'obd2_auto',
      name: profile?.name || 'OBD-II (Авто CAN/KWP)',
      protocolCode: '0',
      defaultHeader: '',
      useObd2: true,
      enableUdsScan: false,
      customPids: [],
      udsEcus: [],
      ...profile
    };
    this.obdOnUdsMode = this.profile.obdOnUdsMode || 'auto';
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      freezeFrame: true,
      readiness: true,
      mode06: true,
      canScan: true,
      obd2: true,
      udsScan: Boolean(this.profile.enableUdsScan)
    });

    this.formulaEngine = new FormulaEngine();
    this.optimizer = new PollBatchScheduler();
    this.skipScheduler = new PollSkipScheduler();
    this.engineDisplacementL =
      Number(this.profile.engineDisplacementL) > 0 ? Number(this.profile.engineDisplacementL) : 1.6;
    this.volumetricEfficiency =
      Number(this.profile.volumetricEfficiency) > 0
        ? Number(this.profile.volumetricEfficiency)
        : 0.85;
    this.fuelCalcConfig = normalizeFuelCalcConfig({
      displacementL: this.engineDisplacementL,
      volumetricEfficiency: this.volumetricEfficiency,
      cylinders: this.profile.cylinderCount || 4
    });

    this._loadProfilePids();
  }

  setEngineParams(params: EngineParamsInput = {}): void {
    const veExplicit = params.veMap !== undefined;
    const veScalarProvided =
      params.volumetricEfficiency !== undefined &&
      Number.isFinite(Number(params.volumetricEfficiency)) &&
      !veExplicit;
    const nextCfg = normalizeFuelCalcConfig({
      displacementL: params.displacementL ?? this.fuelCalcConfig.displacementL,
      volumetricEfficiency: params.volumetricEfficiency ?? this.fuelCalcConfig.volumetricEfficiency,
      veMap: veExplicit ? params.veMap : veScalarProvided ? undefined : this.fuelCalcConfig.veMap,
      fuelType: params.fuelType ?? this.fuelCalcConfig.fuelType,
      scheme: params.fuelCalcScheme ?? this.fuelCalcConfig.scheme,
      cylinders: params.cylinders ?? this.fuelCalcConfig.cylinders,
      injectorFlowCcMin: params.injectorFlowCcMin ?? this.fuelCalcConfig.injectorFlowCcMin,
      correctionFactor: params.correctionFactor ?? this.fuelCalcConfig.correctionFactor,
      detectFuelCut: params.detectFuelCut ?? this.fuelCalcConfig.detectFuelCut
    });
    this.fuelCalcConfig = nextCfg;
    this.engineDisplacementL = nextCfg.displacementL;
    this.volumetricEfficiency = nextCfg.volumetricEfficiency;
  }

  resetPollScheduler(): void {
    this._pollCycleCount = 0;
    this.skipScheduler.reset();
  }

  resetTripFuelStats(): void {
    this._lastFuelCalcTs = 0;
    if (this.latestData) {
      this.latestData.tripDistanceKm = 0;
      this.latestData.tripFuelLiters = 0;
      this.latestData.fuelInst100 = 0;
      this.latestData.fuelAvg100 = 0;
    }
  }

  _getElmState(): ElmBusTrackerLike | null {
    if (this.elm?.state) return this.elm.state;
    if (!this._fallbackState) {
      this._fallbackState = new ElmBusTracker();
    }
    return this._fallbackState;
  }

  async _sendAt(cmd: string, timeoutMs = 600): Promise<string> {
    const st = this._getElmState();
    if (st) {
      return st.sendIfChanged(this.elm, cmd, timeoutMs);
    }
    return this.elm.send(cmd, timeoutMs);
  }

  private _normalizeCustomPid(item: CustomPidDef): NormalizedCustomPid | null {
    if (!item?.id) return null;
    const cmd = item.cmd ? String(item.cmd).replace(/\s+/g, '').toUpperCase() : '';
    const formula = item.formula ? String(item.formula).trim() : null;
    let dependencies: string[] = [];
    if (formula) {
      try {
        dependencies = this.formulaEngine.extractDependencies(formula);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.elm?.log('warn', `Ошибка компиляции формулы PID «${item.id}»: ${msg}`);
        return null;
      }
    }
    const isVirtual = !cmd && Boolean(formula && dependencies.length > 0);
    if (!cmd && !isVirtual) return null;

    const mode06: Mode06SensorMeta | null =
      item.mode06?.mid && item.mode06?.tid
        ? {
            mid: String(item.mode06.mid)
              .replace(/[^0-9A-Fa-f]/g, '')
              .toUpperCase()
              .padStart(2, '0'),
            tid: String(item.mode06.tid)
              .replace(/[^0-9A-Fa-f]/g, '')
              .toUpperCase()
              .padStart(2, '0'),
            ...(item.mode06.uasid
              ? {
                  uasid: String(item.mode06.uasid)
                    .replace(/[^0-9A-Fa-f]/g, '')
                    .toUpperCase()
                    .padStart(2, '0')
                }
              : {})
          }
        : null;

    const priority =
      item.priority !== undefined && Number.isFinite(item.priority) ? item.priority : 3;
    return {
      id: String(item.id),
      title: String(item.title || item.name || item.id),
      shortTitle: String(item.shortTitle || item.title || item.id),
      cmd,
      header: item.header
        ? String(item.header).replace(/\s+/g, '').toUpperCase()
        : this.profile.defaultHeader || '',
      rxFilter: item.rxFilter ? String(item.rxFilter).replace(/\s+/g, '').toUpperCase() : '',
      formula,
      fmt: item.fmt || null,
      unit: String(item.unit || ''),
      decimals: item.decimals !== undefined && Number.isFinite(item.decimals) ? item.decimals : 2,
      priority,
      skipCyclesTarget: resolveSkipCyclesTarget({
        skipCyclesTarget: item.skipCyclesTarget,
        priority
      }),
      targetField: item.targetField || null,
      responsePrefix: item.responsePrefix
        ? String(item.responsePrefix).replace(/\s+/g, '').toUpperCase()
        : null,
      valueMap: parseValueMap(item.valueMap),
      mode06,
      dependencies,
      isVirtual,
      maxAgeMs:
        typeof item.maxAgeMs === 'number' && Number.isFinite(item.maxAgeMs) && item.maxAgeMs >= 0
          ? item.maxAgeMs
          : null,
      supported: item.supported !== false
    };
  }

  private _rebuildCrossPidGraph(): void {
    let candidates = this.customPids.filter(
      (cp) => cp.supported && cp.formula && cp.dependencies.length > 0
    );
    const maxAttempts = candidates.length + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        this._orderedCrossPids = resolveFormulaOrder(candidates, this.formulaEngine);
        return;
      } catch (err) {
        if (err instanceof FormulaCycleError) {
          this.elm?.log('warn', err.message);
          const cyclicIds = new Set(err.cycle);
          for (const cp of this.customPids) {
            if (cyclicIds.has(cp.id)) {
              cp.supported = false;
            }
          }
          candidates = candidates.filter((cp) => !cyclicIds.has(cp.id));
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.elm?.log('warn', `Ошибка построения графа кросс-PID формул: ${msg}`);
        this._orderedCrossPids = [];
        return;
      }
    }
    this._orderedCrossPids = [];
  }

  private _syncSensorRegistry(): void {
    const defs: SensorDefinition[] = [];
    for (const p of STANDARD_MODE01_PIDS) {
      defs.push({
        id: p.id,
        title: p.title,
        unit: p.unit,
        decimals: p.decimals,
        valueMap: p.valueMap ?? null,
        category: p.category || 'obd2',
        targetField: p.targetField || `customSensors.${p.id}`,
        pidHex: p.pid
      });
    }
    for (const pidObj of this.customPids) {
      defs.push({
        id: pidObj.id,
        title: pidObj.title,
        unit: pidObj.unit,
        decimals: pidObj.decimals,
        valueMap: pidObj.valueMap,
        category: 'custom',
        targetField: pidObj.targetField || `customSensors.${pidObj.id}`,
        isCustom: true
      });
    }
    this.sensorRegistry.setDefinitions(defs);
  }

  _loadProfilePids(): void {
    this.customPids = [];
    const list: CustomPidDef[] = Array.isArray(this.profile.customPids)
      ? this.profile.customPids
      : [];
    for (const item of list) {
      const pidObj = this._normalizeCustomPid(item);
      if (!pidObj) continue;
      this.customPids.push(pidObj);
    }
    this._rebuildCrossPidGraph();
    this._syncSensorRegistry();
  }

  /** Динамически добавляет или обновляет пользовательский PID на живой сессии без переподключения. */
  addCustomPid(item: CustomPidDef): NormalizedCustomPid | null {
    const pidObj = this._normalizeCustomPid(item);
    if (!pidObj) return null;
    if (!Array.isArray(this.profile.customPids)) {
      this.profile.customPids = [];
    }
    const rawIdx = this.profile.customPids.findIndex((p) => p.id === item.id);
    if (rawIdx >= 0) this.profile.customPids[rawIdx] = { ...item };
    else this.profile.customPids.push({ ...item });

    const normIdx = this.customPids.findIndex((p) => p.id === pidObj.id);
    if (normIdx >= 0) this.customPids[normIdx] = pidObj;
    else this.customPids.push(pidObj);

    this._rebuildCrossPidGraph();
    this._syncSensorRegistry();
    return pidObj;
  }

  _parseBitmaskSupport(bytes: Uint8Array, baseOffset: number): boolean {
    // Поддерживает классический Mode 01 [0x41, baseOffset, m0..m3]
    // и OBD-on-UDS / WWH-OBD (ISO 27145) [0x62, 0xF4, baseOffset, m0..m3]
    if (!bytes || bytes.length < 6) return false;
    let start = -1;
    if (bytes.length >= 7 && bytes[0] === 0x62 && bytes[1] === 0xf4 && bytes[2] === baseOffset) {
      start = 3;
    } else if (bytes[0] === 0x41 && bytes[1] === baseOffset) {
      start = 2;
    } else {
      for (let i = 0; i + 6 < bytes.length; i++) {
        if (bytes[i] === 0x62 && bytes[i + 1] === 0xf4 && bytes[i + 2] === baseOffset) {
          start = i + 3;
          break;
        }
      }
      if (start === -1) {
        for (let i = 0; i + 5 < bytes.length; i++) {
          if (bytes[i] === 0x41 && bytes[i + 1] === baseOffset) {
            start = i + 2;
            break;
          }
        }
      }
    }
    if (start === -1 || start + 4 > bytes.length) return false;
    for (let byteIdx = 0; byteIdx < 4; byteIdx++) {
      const mask = bytes[start + byteIdx];
      for (let bit = 0; bit < 8; bit++) {
        if (mask & (1 << (7 - bit))) {
          const pidNum = baseOffset + byteIdx * 8 + bit + 1;
          const pidHex = pidNum.toString(16).toUpperCase().padStart(2, '0');
          this.supportedMode01Pids.add(pidHex);
        }
      }
    }
    const nextBitPid = (baseOffset + 0x20).toString(16).toUpperCase().padStart(2, '0');
    return this.supportedMode01Pids.has(nextBitPid);
  }

  private async _probeObdOnUds(
    busHint: BusFormat
  ): Promise<{ raw: string; parsed: Map<string, Uint8Array> } | null> {
    // ISO 27145 WWH-OBD: зондируем 22 F8 10 (информация OBD-on-UDS) и 22 F4 00 (маска PID 01..20)
    await this.elm.send('22F810', 1800).catch(() => '');
    const rawF400 = await this.elm.send('22F400', 2500).catch(() => '');
    if (IsoTpParser.isNegativeOrEmpty(rawF400)) return null;
    const fmt =
      busHint !== 'UNKNOWN' ? busHint : BusProtocolDetector.analyzeResponseFormat(rawF400);
    const parsed = IsoTpParser.parse(rawF400, fmt, '22');
    for (const payload of parsed.values()) {
      if (
        payload.length >= 7 &&
        payload[0] === 0x62 &&
        payload[1] === 0xf4 &&
        payload[2] === 0x00
      ) {
        return { raw: rawF400, parsed };
      }
    }
    return null;
  }

  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.optimizer.reset();
    this.skipScheduler.reset();
    this.supportedMode01Pids.clear();
    this.discoveredEcus = [];
    this.obdOnUdsActive = false;
    this.mode01Prefix = '01';
    this.activeFuelCalcMethod = 'none';
    this._pollCycleCount = 0;
    this._activeHeader = null;
    this._activeRxFilter = null;
    this._lastFuelCalcTs = 0;
    this.latestData = BaseProtocol.createEmptyData();

    const st = this._getElmState();
    if (st) st.resetBusState();

    this.elm.log('info', `Инициализация ELM327 под профиль «${this.profile.name}»...`);
    await this.elm.send('AT Z', 1600).catch(() => {});
    await this.delay(100);

    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const initTiming = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 1',
      stCmd: 'AT ST 32',
      fixedAutoStCmd: 'AT ST 32'
    });
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT AL',
      'AT CAF 1',
      initTiming.atCmd,
      initTiming.stCmd
    ]) {
      const r = await this.elm.send(cmd, 600).catch(() => '');
      if (st && this.elm.state !== st) st.updateFromCommand(cmd, r);
    }

    if (st) {
      await st.detectAdapterCapabilities(this.elm);
    }

    // Пользовательская последовательность инициализации профиля (если задана)
    if (Array.isArray(this.profile.initSequence)) {
      for (const initCmd of this.profile.initSequence) {
        const r = await this.elm.send(initCmd, 800).catch(() => '');
        if (st && this.elm.state !== st) st.updateFromCommand(initCmd, r);
      }
    }

    const protoCode = String(this.profile.protocolCode || '0').toUpperCase();
    const spResp = await this.elm.send(`AT SP ${protoCode}`, 800);
    if (st && this.elm.state !== st) st.updateFromCommand(`AT SP ${protoCode}`, spResp);

    if (this.profile.defaultHeader) {
      await this._setTxHeader(this.profile.defaultHeader, 600);
    }

    const isCanCapableProfile =
      protoCode === '0' ||
      protoCode === '6' ||
      protoCode === '7' ||
      protoCode === '8' ||
      protoCode === '9';

    let probeRaw = '';
    let parsed0100 = new Map<string, Uint8Array>();

    if (this.obdOnUdsMode === 'prefer' && isCanCapableProfile) {
      this.elm.log('info', 'Проверка OBD-on-UDS / WWH-OBD (22 F8 10 / 22 F4 00)...');
      const udsProbe = await this._probeObdOnUds(
        BusProtocolDetector.getFormatFromProtocol(protoCode)
      );
      if (udsProbe) {
        this.obdOnUdsActive = true;
        this.mode01Prefix = '22F4';
        probeRaw = udsProbe.raw;
        parsed0100 = udsProbe.parsed;
      }
    }

    if (!this.obdOnUdsActive) {
      // Пробный запрос 0100 — запускает автопоиск протокола шины и возвращает первую маску поддерживаемых PID
      this.elm.log('info', 'Автоопределение шины OBD-II (01 00)...');
      probeRaw = await this.elm.send('0100', 4500);
    }

    const dpnRaw = await this.elm.send('AT DPN', 600).catch(() => '');
    this.detectedProtocolCode = BusProtocolDetector.parseProtocolNumber(dpnRaw);
    this.detectedProtocolName = BusProtocolDetector.getProtocolName(this.detectedProtocolCode);
    this.busFormat = BusProtocolDetector.getFormatFromProtocol(this.detectedProtocolCode);
    if (this.busFormat === 'UNKNOWN' && probeRaw) {
      this.busFormat = BusProtocolDetector.analyzeResponseFormat(probeRaw);
    }

    if (!this.obdOnUdsActive && !IsoTpParser.isNegativeOrEmpty(probeRaw)) {
      parsed0100 = IsoTpParser.parse(probeRaw, this.busFormat, '01');
    }

    // Автоопределение OBD-on-UDS / WWH-OBD (ISO 27145) на CAN-шине, если классический 01 00 не ответил
    const canTryWwhObd =
      !this.obdOnUdsActive &&
      parsed0100.size === 0 &&
      this.obdOnUdsMode !== 'disable' &&
      (this._isCanBus() || (this.busFormat === 'UNKNOWN' && isCanCapableProfile));

    if (canTryWwhObd) {
      this.elm.log(
        'info',
        'Классический 01 00 не ответил — проверка OBD-on-UDS (22 F8 10 / 22 F4 00)...'
      );
      const udsProbe = await this._probeObdOnUds(this.busFormat);
      if (udsProbe) {
        this.obdOnUdsActive = true;
        this.mode01Prefix = '22F4';
        probeRaw = udsProbe.raw;
        parsed0100 = udsProbe.parsed;
        if (this.busFormat === 'UNKNOWN') {
          this.busFormat = BusProtocolDetector.analyzeResponseFormat(probeRaw);
          if (this.busFormat === 'UNKNOWN') {
            this.busFormat = protoCode === '7' || protoCode === '9' ? 'CAN_29BIT' : 'CAN_11BIT';
          }
        }
        this.elm.log(
          'info',
          'Обнаружен OBD-on-UDS / WWH-OBD (ISO 27145): чтение PID переведено на префикс 22 F4 xx'
        );
      }
    }

    if (parsed0100.size === 0) {
      if (IsoTpParser.isNegativeOrEmpty(probeRaw)) {
        throw new Error(
          'ЭБУ автомобиля не ответил на OBD-II запрос 01 00 (и WWH-OBD 22 F4 00). Проверьте зажигание и выбранный профиль.'
        );
      }
      throw new Error(`Не удалось разобрать ответ 01 00 (${String(probeRaw).slice(0, 48)})`);
    }

    let hasNext = false;
    for (const [ecuId, payload] of parsed0100.entries()) {
      this.discoveredEcus.push({
        rx: ecuId,
        name: ecuId === '7E8' ? 'Двигатель (ECM)' : `ЭБУ ${ecuId}`
      });
      if (this._parseBitmaskSupport(payload, 0x00)) {
        hasNext = true;
      }
    }

    // Дочитываем маски поддерживаемых PID 0120..01C0 (или 22F420..22F4C0 при OBD-on-UDS)
    const expectedMaskSid = this.obdOnUdsActive ? '22' : '01';
    for (const off of MODE01_BITMASK_OFFSETS) {
      if (!hasNext) break;
      const pidHex = off.toString(16).toUpperCase().padStart(2, '0');
      try {
        const resp = await this.elm.send(`${this.mode01Prefix}${pidHex}`, 1500);
        if (IsoTpParser.isNegativeOrEmpty(resp)) break;
        const map = IsoTpParser.parse(resp, this.busFormat, expectedMaskSid);
        hasNext = false;
        for (const payload of map.values()) {
          if (this._parseBitmaskSupport(payload, off)) {
            hasNext = true;
          }
        }
      } catch {
        break;
      }
    }

    // На CAN-шине включаем аппаратную сегментацию STN / vLinker (если доступна) и ускоренный адаптивный тайминг
    this.optimizer.mode22MultiPidEnabled = elmOpts.mode22MultiPid;
    if (this.busFormat === 'CAN_11BIT' || this.busFormat === 'CAN_29BIT') {
      if (st?.configureCanSegmentation) {
        const seg = await st.configureCanSegmentation(this.elm, {
          enabled: elmOpts.stnSegmentation
        });
        this.optimizer.stnSegmentationActive = Boolean(seg.txEnabled);
      } else if (st?.supportsST && elmOpts.stnSegmentation) {
        await st.sendIfChanged(this.elm, 'STCSEGR1', 500).catch(() => {});
        await st.sendIfChanged(this.elm, 'STCSEGT1', 500).catch(() => {});
        this.optimizer.stnSegmentationActive = Boolean(st.stnTxSeg);
      } else {
        this.optimizer.stnSegmentationActive = false;
      }
      // Настраиваем ускоренный адаптивный тайминг AT AT 2 + AT ST 19 (~100 мс) или пользовательский AT AT / AT ST
      const canTiming = resolveElmPollingTiming(elmOpts, {
        atCmd: 'AT AT 2',
        stCmd: 'AT ST 19',
        fixedAutoStCmd: 'AT ST 32'
      });
      await this._sendAt(canTiming.atCmd, 500).catch(() => {});
      await this._sendAt(canTiming.stCmd, 500).catch(() => {});
    } else {
      // На не-CAN шинах суффикс числа строк CAN отключаем
      this.optimizer.stnSegmentationActive = false;
      this.optimizer.suffixSupported = false;
    }

    // Тестируем профильные кастомные PID, чтобы не тормозить опрос неподдерживаемыми DID
    if (this.customPids.length > 0 && this.profile.autoTestCustomPids !== false) {
      await this.testProfilePids();
    }

    this.isInitialized = true;
    const modeTag = this.obdOnUdsActive ? ' [OBD-on-UDS 22F4]' : '';
    this.elm.log(
      'info',
      `OBD-II готов${modeTag}: ${this.detectedProtocolName} (${this.busFormat}), найдено PID: ${this.supportedMode01Pids.size}, ЭБУ: ${this.discoveredEcus.map((e) => e.rx).join(', ') || '1'}`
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

  _isCanBus(): boolean {
    return this.busFormat === 'CAN_11BIT' || this.busFormat === 'CAN_29BIT';
  }

  async _restorePollingBusConfig(restoreDefaultTarget = false): Promise<void> {
    if (restoreDefaultTarget) {
      const defHdr = this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : '');
      await this._ensureBusTarget(defHdr, '').catch(() => {});
    }
    const elmOpts = getActiveElmOptions();
    if (this._isCanBus()) {
      const canTiming = resolveElmPollingTiming(elmOpts, {
        atCmd: 'AT AT 2',
        stCmd: 'AT ST 19',
        fixedAutoStCmd: 'AT ST 32'
      });
      await this._sendAt(canTiming.atCmd, 500).catch(() => {});
      await this._sendAt(canTiming.stCmd, 500).catch(() => {});
    } else {
      const kwpTiming = resolveElmPollingTiming(elmOpts, {
        atCmd: 'AT AT 1',
        stCmd: 'AT ST 32',
        fixedAutoStCmd: 'AT ST 32'
      });
      await this._sendAt(kwpTiming.atCmd, 500).catch(() => {});
      await this._sendAt(kwpTiming.stCmd, 500).catch(() => {});
    }
  }

  async restoreBusConfig(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    await this._sendAt('AT H1', 500).catch(() => {});
    await this._sendAt('AT CAF 1', 500).catch(() => {});
    await this._restorePollingBusConfig(true);
    return true;
  }

  _prioritizeEcuPayloads(parsedMap: Map<string, Uint8Array>): Array<[string, Uint8Array]> {
    if (!parsedMap || parsedMap.size === 0) return [];
    const entries = Array.from(parsedMap.entries());
    const rank = (ecuId: string): number => {
      const id = String(ecuId || '').toUpperCase();
      if (id === '7E8' || id === '18DAF110' || id === '10') return 0; // Основной ECM (двигатель)
      if (id === 'DEFAULT') return 1;
      if (id === '7E9' || id === '18DAF118') return 2; // TCM (АКПП)
      return 3;
    };
    entries.sort((a, b) => rank(a[0]) - rank(b[0]));
    return entries;
  }

  override isPureObd2(): boolean {
    return true;
  }

  override isNativeKline(): boolean {
    return false;
  }

  override getKeepAliveCommand(): string {
    return this.obdOnUdsActive ? '22 F4 00' : '01 00';
  }

  override getDisplayName(): string {
    const base = this.detectedProtocolName || this.protocolName;
    return this.obdOnUdsActive ? `${base} (OBD-on-UDS)` : base;
  }

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    try {
      const defHdr = this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : '');
      await this._ensureBusTarget(defHdr, '').catch(() => {});
      const cmd = this.obdOnUdsActive ? '22F400' : '0100';
      const sid = this.obdOnUdsActive ? '22' : '01';
      const resp = await this.elm.send(cmd, 800);
      if (IsoTpParser.isNegativeOrEmpty(resp)) return false;
      const parsed = IsoTpParser.parse(resp, this.busFormat, sid);
      return parsed.size > 0;
    } catch {
      return false;
    }
  }

  private async _setTxHeader(headerHex: string, timeoutMs = 500): Promise<boolean> {
    const clean = String(headerHex || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!clean) return false;
    const st = this._getElmState();

    if (st?.setTxHeader) {
      const resp = await st.setTxHeader(this.elm, clean, timeoutMs);
      if (ElmBusTracker.isOkResponse(resp)) {
        this._activeHeader = clean;
        return true;
      }
      return false;
    }

    if (/^[0-9A-F]{8}$/.test(clean)) {
      const priority = clean.slice(0, 2);
      const low6 = clean.slice(2);
      const needCp = st ? !st.isAlreadySet(`AT CP ${priority}`) : true;
      if (needCp) {
        const cpResp = await this._sendAt(`AT CP ${priority}`, timeoutMs);
        if (!ElmBusTracker.isOkResponse(cpResp)) return false;
      }
      const needSh = st ? !st.isAlreadySet(`AT SH ${low6}`) : this._activeHeader !== clean;
      if (needSh) {
        const shResp = await this._sendAt(`AT SH ${low6}`, timeoutMs);
        if (!ElmBusTracker.isOkResponse(shResp)) return false;
      }
      this._activeHeader = clean;
      return true;
    }

    const needHeader = st ? !st.isAlreadySet(`AT SH ${clean}`) : clean !== this._activeHeader;
    if (needHeader) {
      const resp = await this._sendAt(`AT SH ${clean}`, timeoutMs);
      if (!ElmBusTracker.isOkResponse(resp)) return false;
    }
    this._activeHeader = clean;
    return true;
  }

  async _ensureBusTarget(
    header: string | null | undefined,
    rxFilter: string | null | undefined
  ): Promise<void> {
    const targetHdr =
      header || this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : '');
    const targetRx = rxFilter || '';
    const st = this._getElmState();

    if (targetHdr) {
      await this._setTxHeader(targetHdr, 500);
    }
    const elmOpts = getActiveElmOptions();
    const useAtcmOpt = this._isCanBus() && elmOpts.optimizeAtcraWithAtcm;
    const is29Bit = this.busFormat === 'CAN_29BIT';

    if (targetRx) {
      if (st?.applyRxFilter && useAtcmOpt) {
        const resp = await st
          .applyRxFilter(this.elm, targetRx, {
            optimizeAtcraWithAtcm: true,
            is29Bit,
            timeoutMs: 500
          })
          .catch(() => '');
        if (ElmBusTracker.isOkResponse(resp)) {
          this._activeRxFilter = st.hasDiagnosticCanMask?.(targetRx, is29Bit) ? '' : targetRx;
        }
        if (targetHdr && targetHdr !== '7DF') {
          await st.configureFlowControl(this.elm, targetHdr, targetRx);
        }
      } else {
        const needRx = st
          ? !st.isAlreadySet(`AT CRA ${targetRx}`)
          : targetRx !== this._activeRxFilter;
        if (needRx) {
          const resp = await this._sendAt(`AT CRA ${targetRx}`, 500).catch(() => '');
          if (ElmBusTracker.isOkResponse(resp)) {
            this._activeRxFilter = targetRx;
          }
          if (st && targetHdr && targetHdr !== '7DF') {
            await st.configureFlowControl(this.elm, targetHdr, targetRx);
          }
        }
      }
    } else {
      if (st?.applyRxFilter && useAtcmOpt) {
        const resp = await st
          .applyRxFilter(this.elm, '', {
            optimizeAtcraWithAtcm: true,
            is29Bit: this.busFormat === 'CAN_29BIT',
            timeoutMs: 500
          })
          .catch(() => '');
        if (ElmBusTracker.isOkResponse(resp)) {
          this._activeRxFilter = '';
        }
      } else {
        const needClearRx = st ? !st.isAlreadySet('AT CRA') : this._activeRxFilter !== '';
        if (needClearRx) {
          const resp = await this._sendAt('AT CRA', 500).catch(() => '');
          if (ElmBusTracker.isOkResponse(resp)) {
            this._activeRxFilter = '';
          }
        }
      }
      const normTargetHdr = ElmBusTracker.normalizeCmd(targetHdr);
      const isBroadcast = !normTargetHdr || normTargetHdr === '7DF' || normTargetHdr === '18DB33F1';
      const activeFcHdr = (st as { flowControlHeader?: string | null } | null)?.flowControlHeader;
      const normFcHdr = activeFcHdr ? ElmBusTracker.normalizeCmd(activeFcHdr) : '';
      if (
        st &&
        (isBroadcast || (normFcHdr && normFcHdr !== normTargetHdr)) &&
        (st.isAlreadySet('AT FCSM 1') || st.isAlreadySet('AT FCSM 2'))
      ) {
        await this._sendAt('AT FCSM 0', 500).catch(() => '');
      }
    }
  }

  /**
   * Разбирает мульти-PID или одиночный payload Mode 01 (`41 0C 0D 20 ...`)
   * и OBD-on-UDS / WWH-OBD (`62 F4 0C 0D 20 F4 0D 3C ...`).
   */
  _decodeMode01Payload(
    bytes: Uint8Array,
    requestedPids: Array<string | null> | null,
    decodedPidsOut?: Set<string> | null
  ): number {
    if (!bytes || bytes.length < 3) return 0;
    const isClassic = bytes[0] === 0x41;
    const isObdUds = bytes[0] === 0x62 && bytes.length >= 4 && bytes[1] === 0xf4;
    if (!isClassic && !isObdUds) return 0;

    let pos = 1;
    let decodedCount = 0;
    const allowedSet = requestedPids
      ? new Set(requestedPids.filter((p): p is string => Boolean(p)))
      : null;

    while (pos < bytes.length) {
      if (isObdUds) {
        if (pos + 2 > bytes.length || bytes[pos] !== 0xf4) break;
        pos += 1;
      }
      const pidHex = bytes[pos].toString(16).toUpperCase().padStart(2, '0');
      const def = MODE01_BY_HEX.get(pidHex);
      if (!def) break; // Неизвестная длина PID — останавливаем разбор пачки безопасно
      if (pos + 1 + def.bytes > bytes.length) break;
      const slice = bytes.subarray(pos + 1, pos + 1 + def.bytes);
      pos += 1 + def.bytes;

      if (allowedSet && !allowedSet.has(pidHex)) continue;
      if (decodedPidsOut?.has(pidHex)) continue;
      const val = def.decode(slice);
      if (val !== null && val !== undefined && Number.isFinite(val)) {
        const now = Date.now();
        if (def.targetField) {
          this.latestData[def.targetField] = val;
          this._sensorTimestamps[def.targetField] = now;
        } else {
          if (!this.latestData.customSensors) this.latestData.customSensors = {};
          this.latestData.customSensors[def.id] = val;
          this._sensorTimestamps[def.id] = now;
        }
        decodedPidsOut?.add(pidHex);
        decodedCount += 1;
      }
    }
    return decodedCount;
  }

  static decodeMode06TestValue = decodeMode06TestValue;

  static createCustomPidFromMode06Test = createCustomPidFromMode06Test;

  private _buildSensorValueSnapshot(): Record<string, number> {
    const snap: Record<string, number> = Object.create(null);
    const d = this.latestData as unknown as Record<string, unknown>;
    for (const [key, val] of Object.entries(d)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        snap[key] = val;
      }
    }
    if (this.latestData.customSensors) {
      for (const [cid, cval] of Object.entries(this.latestData.customSensors)) {
        if (typeof cval === 'number' && Number.isFinite(cval)) {
          snap[cid] = cval;
        }
      }
    }
    return snap;
  }

  /**
   * Декодирует пользовательский / профильный PID (UDS 22 xxxx, KWP 21 xx, Mode 06, OBDb bit-signal или формулу).
   */
  _decodeCustomPid(pidObj: NormalizedCustomPid, payloadBytes: Uint8Array): number | null {
    if (!payloadBytes || payloadBytes.length === 0) return null;
    if (payloadBytes[0] === 0x7f) return null;

    let val: number | null = null;
    if (pidObj.mode06) {
      val = Obd2Protocol.decodeMode06TestValue(
        payloadBytes,
        pidObj.mode06,
        pidObj.formula,
        this.formulaEngine
      );
    } else {
      // Вычисляем положительный префикс ответа (например 22F40D -> 62F40D, 2101 -> 6101, 010C -> 410C)
      let dataStart = 0;
      const reqHex = pidObj.cmd;
      const reqSid = Number.parseInt(reqHex.slice(0, 2), 16);
      const posSid = (reqSid + 0x40) & 0xff;

      if (pidObj.responsePrefix) {
        const prefBytes = _hexToUint8(pidObj.responsePrefix);
        let match = prefBytes.length <= payloadBytes.length;
        for (let i = 0; match && i < prefBytes.length; i++) {
          if (payloadBytes[i] !== prefBytes[i]) match = false;
        }
        if (!match) return null;
        dataStart = prefBytes.length;
      } else if (payloadBytes[0] === posSid) {
        // Автоопределение длины эха DID/PID: Mode 22 -> 3 байта (62 HH LL), Mode 01/21 -> 2 байта (41 PP / 61 PP)
        if (reqSid === 0x22 && reqHex.length >= 6 && payloadBytes.length >= 3) {
          const d1 = Number.parseInt(reqHex.slice(2, 4), 16);
          const d2 = Number.parseInt(reqHex.slice(4, 6), 16);
          if (payloadBytes[1] === d1 && payloadBytes[2] === d2) dataStart = 3;
          else return null;
        } else if (reqHex.length >= 4 && payloadBytes.length >= 2) {
          const p1 = Number.parseInt(reqHex.slice(2, 4), 16);
          if (payloadBytes[1] === p1) dataStart = 2;
          else return null;
        } else {
          dataStart = 1;
        }
      } else {
        return null;
      }

      const dataBytes = payloadBytes.subarray(dataStart);
      if (dataBytes.length === 0) return null;

      if (pidObj.fmt && this.formulaEngine) {
        val = this.formulaEngine.evaluateBitSignal(dataBytes, pidObj.fmt);
      } else if (pidObj.formula && this.formulaEngine) {
        if (pidObj.dependencies.length > 0) {
          val = this.formulaEngine.evaluate(pidObj.formula, dataBytes, {
            sensors: this._buildSensorValueSnapshot(),
            timestamps: this._sensorTimestamps,
            now: Date.now(),
            maxAgeMs: pidObj.maxAgeMs ?? this.formulaMaxAgeMs
          });
        } else {
          val = this.formulaEngine.evaluate(pidObj.formula, dataBytes);
        }
      } else {
        val = dataBytes[0];
      }
    }

    if (val === null || !Number.isFinite(val)) return null;
    const dec = Math.max(0, Math.min(4, Number.isFinite(pidObj.decimals) ? pidObj.decimals : 2));
    const k = 10 ** dec;
    return Math.round(val * k) / k;
  }

  _evaluateVirtualCrossPids(now = Date.now()): void {
    const virtualNodes = this._orderedCrossPids.filter((n) => n.item.isVirtual && n.item.supported);
    if (virtualNodes.length === 0) return;

    const baseSensors = this._buildSensorValueSnapshot();
    const results = evaluateFormulaGraph(
      virtualNodes,
      {
        sensors: baseSensors,
        timestamps: this._sensorTimestamps,
        now,
        maxAgeMs: this.formulaMaxAgeMs
      },
      this.formulaEngine
    );

    if (!this.latestData.customSensors) this.latestData.customSensors = {};
    for (const node of virtualNodes) {
      const val = results[node.id];
      if (val === null || val === undefined || !Number.isFinite(val)) continue;
      const dec = Math.max(
        0,
        Math.min(4, Number.isFinite(node.item.decimals) ? node.item.decimals : 2)
      );
      const k = 10 ** dec;
      const rounded = Math.round(val * k) / k;
      this.latestData.customSensors[node.id] = rounded;
      this._sensorTimestamps[node.id] = now;
      if (node.item.targetField && !node.item.targetField.includes('.')) {
        setTelemetryField(this.latestData, node.item.targetField, rounded);
        this._sensorTimestamps[node.item.targetField] = now;
      }
    }
  }

  private _getFuelCalcAvailability(): FuelCalcAvailability {
    const custom = this.latestData.customSensors || {};
    const hasCustomCycle =
      typeof custom.cylFuelRateMg === 'number' && Number.isFinite(custom.cylFuelRateMg);
    const hasCustomInj =
      (Number.isFinite(this.latestData.injTime) && this.latestData.injTime > 0) ||
      this.customPids.some(
        (cp) => cp.supported && (cp.targetField === 'injTime' || cp.id === 'injTime')
      );
    return {
      hasFuelRate5E: this.supportedMode01Pids.has('5E'),
      hasFuelRate9D: this.supportedMode01Pids.has('9D'),
      hasCycleFuel: this.supportedMode01Pids.has('A2') || hasCustomCycle,
      hasHardwareMaf: this.supportedMode01Pids.has('10') || this.supportedMode01Pids.has('66'),
      hasMap: this.supportedMode01Pids.has('0B'),
      hasRpm: this.supportedMode01Pids.has('0C') || this.latestData.rpm > 0,
      hasLoadAbs: this.supportedMode01Pids.has('43'),
      hasInjector: hasCustomInj
    };
  }

  private _resolveBestLambda(): number | null {
    const c = this.latestData.customSensors;
    if (c) {
      for (const key of ['o2WbLambda1', 'o2WbCurLambda1', 'o2WideRangeB1S1']) {
        const v = c[key];
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 2.5) {
          return v;
        }
      }
    }
    if (
      this.supportedMode01Pids.has('44') &&
      Number.isFinite(this.latestData.targetLambda) &&
      this.latestData.targetLambda >= 0.5 &&
      this.latestData.targetLambda <= 2.5
    ) {
      return this.latestData.targetLambda;
    }
    return null;
  }

  _updateDerivedMetrics(integrateFuelAndDistance = true): void {
    const d = this.latestData;
    const nowTs = Date.now();
    // Наддув (кПа): MAP - BARO
    if (Number.isFinite(d.mapKpa) && d.mapKpa > 0) {
      const baro = Number.isFinite(d.baroKpa) && d.baroKpa > 50 ? d.baroKpa : 101.3;
      d.boostKpa = _round1(d.mapKpa - baro);
      if (this._sensorTimestamps.mapKpa) {
        this._sensorTimestamps.boostKpa = this._sensorTimestamps.mapKpa;
      }
    }
    // Совместимость с виджетами CarLab (адаптации, мощность, момент, цикловой воздух, флаги)
    if (Number.isFinite(d.stft)) {
      d.lambdaCorr = _round3(1 + d.stft / 100);
      d.addAdapt = d.stft;
      if (this._sensorTimestamps.stft) {
        this._sensorTimestamps.lambdaCorr = this._sensorTimestamps.stft;
        this._sensorTimestamps.addAdapt = this._sensorTimestamps.stft;
      }
    }
    if (Number.isFinite(d.ltft)) {
      d.multAdapt = _round3(1 + d.ltft / 100);
      if (this._sensorTimestamps.ltft) {
        this._sensorTimestamps.multAdapt = this._sensorTimestamps.ltft;
      }
    }

    const custom = d.customSensors || {};
    const availability = this._getFuelCalcAvailability();
    const hardwareMaf = this.supportedMode01Pids.has('10')
      ? d.maf
      : this.supportedMode01Pids.has('66') && typeof custom.mafSensorA === 'number'
        ? custom.mafSensorA
        : null;
    if (!this.supportedMode01Pids.has('10') && typeof hardwareMaf === 'number' && hardwareMaf > 0) {
      d.maf = hardwareMaf;
    }

    // 6-уровневый каскадный расчёт расхода топлива + Speed-Density MAF с 8-точечной картой VE
    const fuelResult = calculateInstantFuelRate(
      {
        rpm: d.rpm,
        speed: d.speed,
        throttle: d.throttle,
        calcLoad: d.calcLoad,
        directFuelRateLph: availability.hasFuelRate5E ? d.fuelRate : null,
        directFuelRateGs:
          availability.hasFuelRate9D && typeof custom.fuelRateMultiGs === 'number'
            ? custom.fuelRateMultiGs
            : null,
        cycleFuelMg: typeof custom.cylFuelRateMg === 'number' ? custom.cylFuelRateMg : null,
        hardwareMafKgh: hardwareMaf,
        mapKpa: availability.hasMap ? d.mapKpa : null,
        intakeTempC:
          this.supportedMode01Pids.has('0F') && Number.isFinite(d.intakeTemp) ? d.intakeTemp : null,
        baroKpa:
          this.supportedMode01Pids.has('33') && Number.isFinite(d.baroKpa) ? d.baroKpa : null,
        ambientTempC:
          this.supportedMode01Pids.has('46') && Number.isFinite(d.ambientTemp)
            ? d.ambientTemp
            : null,
        loadAbsPct: availability.hasLoadAbs ? d.frlLoad : null,
        injTimeMs: availability.hasInjector && Number.isFinite(d.injTime) ? d.injTime : null,
        lambda: this._resolveBestLambda(),
        fuelSystemStatus:
          typeof custom.fuelSystemStatus === 'number' ? custom.fuelSystemStatus : null,
        obdFuelTypeCode: typeof custom.fuelTypeCode === 'number' ? custom.fuelTypeCode : null,
        fuelCutFlag: Boolean(d.flags?.fuelCut && !this.supportedMode01Pids.has('03')),
        availability
      },
      this.fuelCalcConfig
    );

    if (!availability.hasHardwareMaf) {
      if (fuelResult.estimatedMafKgh !== null && d.rpm > 100) {
        d.maf = fuelResult.estimatedMafKgh;
        d.mafEstimated = true;
        if (this._sensorTimestamps.rpm && this._sensorTimestamps.mapKpa) {
          this._sensorTimestamps.maf = Math.min(
            this._sensorTimestamps.rpm,
            this._sensorTimestamps.mapKpa
          );
        }
      } else {
        d.mafEstimated = false;
        if (d.rpm <= 100) d.maf = 0;
      }
    } else {
      d.mafEstimated = false;
    }

    this.activeFuelCalcMethod = fuelResult.method;
    d.fuelCalcMethod = fuelResult.method;
    if (fuelResult.method !== 'none') {
      d.fuelRate = fuelResult.fuelRateLph;
      this._sensorTimestamps.fuelRate = nowTs;
    } else if (!this.supportedMode01Pids.has('5E')) {
      d.fuelRate = 0;
    }

    if (d.rpm > 100 && d.maf > 0) {
      d.cycleAir = _round1((d.maf * 8333.33) / d.rpm);
      const rawPower = d.maf / 3.49;
      d.enginePower = _round2(rawPower);
      d.engineTorque = d.rpm > 200 ? _round2((rawPower * 7016.0) / d.rpm) : 0;
      if (this._sensorTimestamps.rpm && this._sensorTimestamps.maf) {
        const tsMin = Math.min(this._sensorTimestamps.rpm, this._sensorTimestamps.maf);
        this._sensorTimestamps.cycleAir = tsMin;
        this._sensorTimestamps.enginePower = tsMin;
        this._sensorTimestamps.engineTorque = tsMin;
      }
    } else {
      d.cycleAir = 0;
      d.enginePower = 0;
      d.engineTorque = 0;
    }

    // Расчёт мгновенного и среднего расхода топлива (л/100 км)
    const nowMs = nowTs;
    const fuelLph = Number.isFinite(d.fuelRate) && d.fuelRate >= 0 ? d.fuelRate : 0;
    const spd = Number.isFinite(d.speed) && d.speed >= 0 ? d.speed : 0;
    if (spd >= 3 && fuelLph > 0) {
      d.fuelInst100 = _round1(Math.min(99.9, (fuelLph / spd) * 100));
    } else {
      d.fuelInst100 = 0;
    }
    if (integrateFuelAndDistance && this._lastFuelCalcTs > 0) {
      const dtSec = (nowMs - this._lastFuelCalcTs) / 1000;
      if (dtSec > 0 && dtSec <= 5.0) {
        d.tripDistanceKm = (d.tripDistanceKm || 0) + (spd / 3600) * dtSec;
        d.tripFuelLiters = (d.tripFuelLiters || 0) + (fuelLph / 3600) * dtSec;
        if (d.tripDistanceKm >= 0.05) {
          d.fuelAvg100 = _round1(Math.min(99.9, (d.tripFuelLiters / d.tripDistanceKm) * 100));
        }
      }
    }
    if (integrateFuelAndDistance) {
      this._lastFuelCalcTs = nowMs;
    }

    if (d.flags) {
      d.flags.idle = d.rpm > 350 && d.rpm < 1100 && d.throttle < 18 && d.speed === 0;
      d.flags.fullLoad = d.throttle > 75 || d.calcLoad > 85;
      d.flags.lambda = this.supportedMode01Pids.has('06') && d.rpm > 350;
      d.flags.fuelCut = fuelResult.fuelCutActive;
    }
  }

  _expandActiveSensorIds(activeSensorIds: string[] | null | undefined): Set<string> | null {
    if (activeSensorIds === null || activeSensorIds === undefined) return null;
    if (!Array.isArray(activeSensorIds)) return null;
    if (activeSensorIds.length === 0) return new Set<string>();
    const expanded = new Set<string>();
    const customById = new Map<string, NormalizedCustomPid>();
    for (const cp of this.customPids) {
      customById.set(cp.id, cp);
    }
    const queue: string[] = [];
    const enqueue = (sensorId: string): void => {
      if (!sensorId || expanded.has(sensorId)) return;
      expanded.add(sensorId);
      queue.push(sensorId);
    };
    const fuelMethod = selectFuelCalcMethod(
      this._getFuelCalcAvailability(),
      this.fuelCalcConfig.scheme
    );
    const enqueueFuelDeps = (): void => {
      switch (fuelMethod) {
        case 'fuel_rate_5e':
          if (this.supportedMode01Pids.has('5E')) enqueue('fuelRate');
          else if (this.supportedMode01Pids.has('9D')) enqueue('fuelRateMultiGs');
          break;
        case 'cycle_fuel':
          enqueue('cylFuelRateMg');
          enqueue('rpm');
          break;
        case 'maf_lambda':
          enqueue(this.supportedMode01Pids.has('10') ? 'maf' : 'mafSensorA');
          enqueue('rpm');
          if (this.supportedMode01Pids.has('24')) enqueue('o2WbLambda1');
          else if (this.supportedMode01Pids.has('34')) enqueue('o2WbCurLambda1');
          else if (this.supportedMode01Pids.has('44')) enqueue('targetLambda');
          if (this.supportedMode01Pids.has('03')) enqueue('fuelSystemStatus');
          break;
        case 'map_sd':
          enqueue('mapKpa');
          enqueue('intakeTemp');
          enqueue('rpm');
          if (this.supportedMode01Pids.has('33')) enqueue('baroKpa');
          if (this.supportedMode01Pids.has('03')) enqueue('fuelSystemStatus');
          break;
        case 'load_abs':
          enqueue('frlLoad');
          enqueue('rpm');
          if (this.supportedMode01Pids.has('33')) enqueue('baroKpa');
          if (this.supportedMode01Pids.has('46')) enqueue('ambientTemp');
          if (this.supportedMode01Pids.has('03')) enqueue('fuelSystemStatus');
          break;
        case 'injector':
          enqueue('injTime');
          enqueue('rpm');
          if (this.supportedMode01Pids.has('03')) enqueue('fuelSystemStatus');
          break;
        default:
          enqueue('fuelRate');
          enqueue('maf');
          enqueue('mapKpa');
          enqueue('intakeTemp');
          enqueue('rpm');
          break;
      }
    };

    for (const rawId of activeSensorIds) {
      if (!rawId) continue;
      enqueue(String(rawId).replace(/^(?:custom|obd):/, ''));
    }
    while (queue.length > 0) {
      const id = queue.shift() as string;
      if (id === 'fuelRate' || id === 'fuelInst100' || id === 'fuelAvg100') {
        if (id !== 'fuelRate') enqueue('speed');
        enqueueFuelDeps();
        continue;
      }
      const deps = DERIVED_SENSOR_DEPENDENCIES[id];
      if (deps) {
        for (const dep of deps) enqueue(dep);
      }
      if (id === 'maf' && !this.supportedMode01Pids.has('10')) {
        if (this.supportedMode01Pids.has('66')) {
          enqueue('mafSensorA');
        } else {
          enqueue('mapKpa');
          enqueue('intakeTemp');
          enqueue('rpm');
        }
      }
      const cp = customById.get(id);
      if (cp && cp.dependencies.length > 0) {
        for (const dep of cp.dependencies) enqueue(dep);
      }
    }
    return expanded;
  }

  _onIsoTpWarn(msg: string): void {
    this.elm?.log('warn', msg);
    if (/truncated\s+multi-frame/i.test(msg)) {
      this._getElmState()?.recordTruncatedMultiFrame?.(1);
    }
  }

  /**
   * Программное управление потоком ISO 15765-2 (Clear-To-Send `30 00 00` поверх `AT CAF 0` / `AT CFC 0`)
   * для адаптеров ELM327, теряющих Consecutive Frames при аппаратном Flow Control.
   * Отслеживает фактически полученные байты полезной нагрузки и номера последовательных кадров (SN 0x20..0x2F).
   */
  async _sendCanSoftwareFlowControl(cmd: string, timeoutMs = 2000): Promise<string> {
    const cleanCmd = String(cmd || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    if (!cleanCmd || cleanCmd.length % 2 !== 0 || cleanCmd.length > 14) {
      return this.elm.send(cmd, timeoutMs);
    }

    const isoTpCtsFrame = '300000'; // ISO 15765-2 Flow Control: CTS (0x30), BS=0 (unlimited), STmin=0
    const sfPciHex = (cleanCmd.length / 2).toString(16).toUpperCase().padStart(2, '0');
    const isCan29 = this.busFormat === 'CAN_29BIT';
    const headerHexLen = isCan29 ? 8 : 3;
    const defaultBroadcastHeader = isCan29 ? '18DB33F1' : '7DF';
    const currentHeaderRaw = String(
      this._activeHeader || this.elm.state?.getSummary?.().header || ''
    )
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    const origHeader = currentHeaderRaw || defaultBroadcastHeader;
    const isBroadcastHeader = !currentHeaderRaw || currentHeaderRaw === defaultBroadcastHeader;
    const rawFrameLines: string[] = [];

    const parseHeaderAndData = (line: string): { rxId: string; dataHex: string } => {
      const compact = line.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      if (compact.length > headerHexLen + 2 && (isCan29 || compact.length % 2 === 1)) {
        return {
          rxId: compact.slice(0, headerHexLen),
          dataHex: compact.slice(headerHexLen)
        };
      }
      return { rxId: 'DEFAULT', dataHex: compact };
    };

    const derivePhysicalTxHeader = (rxId: string): string | null => {
      if (!rxId || rxId === 'DEFAULT') return null;
      if (!isCan29 && rxId.length === 3) {
        const rxNum = Number.parseInt(rxId, 16);
        if (rxNum >= 0x7e8 && rxNum <= 0x7ef) {
          return (rxNum - 8).toString(16).toUpperCase().padStart(3, '0');
        }
        return null;
      }
      if (isCan29 && rxId.length === 8 && rxId.startsWith('18DAF1')) {
        return `18DA${rxId.slice(6, 8)}F1`;
      }
      return null;
    };

    const splitCleanLines = (raw: string): string[] =>
      String(raw || '')
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 4 && !/SEARCHING|BUS\s*INIT|OK/i.test(l));

    await this._sendAt('AT CAF 0', 500).catch(() => {});
    await this._sendAt('AT CFC 0', 500).catch(() => {});
    await this._sendAt('AT AL', 500).catch(() => {});

    let switchedHeader = false;
    try {
      const initialRaw = await this.elm.send(`${sfPciHex}${cleanCmd}`, Math.max(timeoutMs, 1800));
      if (IsoTpParser.isNegativeOrEmpty(initialRaw)) {
        return initialRaw;
      }

      const initialLines = splitCleanLines(initialRaw);
      rawFrameLines.push(...initialLines);

      const ecuStates = new Map<
        string,
        { expectedLen: number; receivedPayloadBytes: number; expectedSeq: number }
      >();

      for (const line of initialLines) {
        const { rxId, dataHex } = parseHeaderAndData(line);
        if (dataHex.length < 4) continue;
        const pci0 = Number.parseInt(dataHex.slice(0, 2), 16);
        const frameType = pci0 & 0xf0;
        const st = ecuStates.get(rxId);
        if (frameType === 0x10 && !st) {
          const pci1 = Number.parseInt(dataHex.slice(2, 4), 16);
          const expectedLen = ((pci0 & 0x0f) << 8) | pci1;
          const ffDataBytes = Math.max(0, Math.floor((dataHex.length - 4) / 2));
          ecuStates.set(rxId, {
            expectedLen,
            receivedPayloadBytes: Math.min(expectedLen, Math.min(6, ffDataBytes)),
            expectedSeq: 1
          });
        } else if (frameType === 0x20 && st && st.expectedLen > 0) {
          const seq = pci0 & 0x0f;
          if (seq === st.expectedSeq) {
            const cfBytes = Math.max(0, Math.floor((dataHex.length - 2) / 2));
            st.receivedPayloadBytes += Math.min(7, cfBytes);
            st.expectedSeq = (st.expectedSeq + 1) & 0x0f;
          }
        }
      }

      const maxFlowControlRounds = 16;
      for (const [targetRxId, st] of ecuStates.entries()) {
        if (st.expectedLen <= 6 || st.receivedPayloadBytes >= st.expectedLen) continue;
        if (isBroadcastHeader) {
          const physTx = derivePhysicalTxHeader(targetRxId);
          if (physTx) {
            await this._setTxHeader(physTx, 500).catch(() => {});
            switchedHeader = true;
          }
        }
        for (
          let round = 0;
          st.receivedPayloadBytes < st.expectedLen && round < maxFlowControlRounds;
          round++
        ) {
          const nextRaw = await this.elm.send(isoTpCtsFrame, Math.max(timeoutMs, 1800));
          if (IsoTpParser.isNegativeOrEmpty(nextRaw)) break;
          const nextLines = splitCleanLines(nextRaw);
          if (nextLines.length === 0) break;

          let progressed = false;
          for (const line of nextLines) {
            rawFrameLines.push(line);
            const { rxId, dataHex } = parseHeaderAndData(line);
            if (dataHex.length < 4) continue;
            if (rxId !== targetRxId && rxId !== 'DEFAULT' && targetRxId !== 'DEFAULT') continue;
            const pci0 = Number.parseInt(dataHex.slice(0, 2), 16);
            if ((pci0 & 0xf0) === 0x20) {
              const seq = pci0 & 0x0f;
              if (seq === st.expectedSeq) {
                const cfBytes = Math.max(0, Math.floor((dataHex.length - 2) / 2));
                st.receivedPayloadBytes += Math.min(7, cfBytes);
                st.expectedSeq = (st.expectedSeq + 1) & 0x0f;
                progressed = true;
              }
            }
          }
          if (!progressed) break;
        }
      }

      return rawFrameLines.join('\r');
    } finally {
      if (switchedHeader) {
        await this._setTxHeader(origHeader, 500).catch(() => {});
      }
      await this._sendAt('AT CAF 1', 500).catch(() => {});
      await this._sendAt('AT CFC 1', 500).catch(() => {});
    }
  }

  async _sendCanQuery(cmd: string, timeoutMs = 1400, allowManualFc = true): Promise<string> {
    if (allowManualFc && this._isCanBus() && getActiveElmOptions().manualCanFlowControl) {
      return this._sendCanSoftwareFlowControl(cmd, timeoutMs);
    }
    return this.elm.send(cmd, timeoutMs);
  }

  /**
   * Разбирает пакетный UDS Mode 22 payload: `62 <DID1_HI> <DID1_LO> <DATA1...> <DID2_HI> <DID2_LO> <DATA2...>`
   * с использованием кэша длин DID в `PollBatchScheduler`.
   */
  _decodeMode22MultiPayload(
    bytes: Uint8Array,
    items: ObdPollRequest[],
    headerKey: string | null | undefined,
    alreadyDecodedKeys?: Set<string>
  ): number {
    if (!bytes || bytes.length < 4 || bytes[0] !== 0x62) return 0;
    const itemsByDid = new Map<string, ObdPollRequest[]>();
    for (const item of items) {
      if (!item.customPid || !/^22[0-9A-F]{4}$/.test(item.cmd)) continue;
      const did = item.cmd.slice(2, 6).toUpperCase();
      const list = itemsByDid.get(did) || [];
      list.push(item);
      itemsByDid.set(did, list);
    }

    let pos = 1;
    let decodedCount = 0;
    const decodedDids = new Set<string>();

    while (pos + 2 <= bytes.length) {
      const didHex =
        bytes[pos].toString(16).toUpperCase().padStart(2, '0') +
        bytes[pos + 1].toString(16).toUpperCase().padStart(2, '0');
      const dataLen = this.optimizer.getMode22Length(headerKey, `22${didHex}`);
      if (!dataLen || pos + 2 + dataLen > bytes.length) break;

      const synthetic = new Uint8Array(3 + dataLen);
      synthetic[0] = 0x62;
      synthetic[1] = bytes[pos];
      synthetic[2] = bytes[pos + 1];
      synthetic.set(bytes.subarray(pos + 2, pos + 2 + dataLen), 3);
      pos += 2 + dataLen;

      if (decodedDids.has(didHex)) continue;
      const matching = itemsByDid.get(didHex);
      if (!matching || matching.length === 0) continue;

      let didDecoded = false;
      for (const req of matching) {
        if (!req.customPid) continue;
        const reqKey = getPollRequestKey(req);
        if (alreadyDecodedKeys?.has(reqKey)) continue;
        const val = this._decodeCustomPid(req.customPid, synthetic);
        if (val !== null) {
          if (!this.latestData.customSensors) this.latestData.customSensors = {};
          this.latestData.customSensors[req.customPid.id] = val;
          this._sensorTimestamps[req.customPid.id] = Date.now();
          if (req.customPid.targetField && !req.customPid.targetField.includes('.')) {
            setTelemetryField(this.latestData, req.customPid.targetField, val);
            this._sensorTimestamps[req.customPid.targetField] = Date.now();
          }
          alreadyDecodedKeys?.add(reqKey);
          decodedCount += 1;
          didDecoded = true;
        }
      }
      if (didDecoded) decodedDids.add(didHex);
    }
    return decodedCount;
  }

  /**
   * Извлекает длину полезных байт одиночного UDS 22 ответа (`62 <DID_HI> <DID_LO> <DATA...>`)
   * и обновляет кэш `PollBatchScheduler` для последующего пакетного опроса.
   */
  _learnMode22LengthFromPayload(
    pidObj: NormalizedCustomPid,
    payloadBytes: Uint8Array,
    headerKey: string | null | undefined
  ): void {
    if (!pidObj || !/^22[0-9A-F]{4}$/.test(pidObj.cmd) || pidObj.responsePrefix) return;
    if (!payloadBytes || payloadBytes.length < 4 || payloadBytes[0] !== 0x62) return;
    const d1 = Number.parseInt(pidObj.cmd.slice(2, 4), 16);
    const d2 = Number.parseInt(pidObj.cmd.slice(4, 6), 16);
    if (payloadBytes[1] !== d1 || payloadBytes[2] !== d2) return;
    const dataLen = payloadBytes.length - 3;
    if (dataLen >= 1 && dataLen <= 64) {
      this.optimizer.recordMode22Length(headerKey, pidObj.cmd, dataLen);
    }
  }

  private _collectActivePollRequests(activeSensorIds: string[] | null = null): ObdPollRequest[] {
    const allRequests: ObdPollRequest[] = [];
    const activeSet = this._expandActiveSensorIds(activeSensorIds);

    // 1. Стандартные поддерживаемые Mode 01 / OBD-on-UDS (22 F4 xx) PID
    for (const p of STANDARD_MODE01_PIDS) {
      if (!this.supportedMode01Pids.has(p.pid)) continue;
      if (activeSet && !activeSet.has(p.id) && !(p.targetField && activeSet.has(p.targetField))) {
        continue;
      }
      allRequests.push({
        isStandardMode01: true,
        pidHex: p.pid,
        cmd: `${this.mode01Prefix}${p.pid}`,
        header: this.profile.defaultHeader || '',
        rxFilter: '',
        priority: p.priority,
        skipCyclesTarget: p.skipCyclesTarget,
        def: p
      });
    }

    // 2. Активные кастомные / профильные UDS/OBDb PID (виртуальные кросс-PID опрос по шине не требуют)
    for (const cp of this.customPids) {
      if (!cp.supported || cp.isVirtual) continue;
      if (!this._isReadOnlyCustomPid(cp)) continue;
      if (activeSet && !activeSet.has(cp.id)) continue;
      allRequests.push({
        isStandardMode01: false,
        pidHex: null,
        cmd: cp.cmd,
        header: cp.header || '',
        rxFilter: cp.rxFilter || '',
        priority: cp.priority,
        skipCyclesTarget: cp.skipCyclesTarget,
        customPid: cp
      });
    }

    return allRequests;
  }

  /**
   * Собирает активный список запросов для текущего такта планировщика (SkipCyclesTarget).
   * Не мутирует счётчики прореживания — продвижение выполняется после фактического выполнения в `pollCycle()`.
   * Медленные датчики (`skipCyclesTarget > 0`), чья очередь ещё не подошла, передаются в пул `lowPriorityPool`
   * и бесплатно добавляются в недозаполненные CAN-пачки без создания новых запросов.
   */
  buildPollPlan(activeSensorIds: string[] | null = null): ObdPollBatch[] {
    this.optimizer.mode22MultiPidEnabled = getActiveElmOptions().mode22MultiPid;
    const allRequests = this._collectActivePollRequests(activeSensorIds);
    const { due, skipped } = this.skipScheduler.select(allRequests);
    return this.optimizer.buildBatches(due, this.busFormat, skipped);
  }

  /**
   * Выполняет один цикл планировщика опроса OBD-II / UDS.
   */
  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    this.optimizer.mode22MultiPidEnabled = getActiveElmOptions().mode22MultiPid;
    const allRequests = this._collectActivePollRequests(activeSensorIds);
    const { due, skipped } = this.skipScheduler.select(allRequests);
    const batches = this.optimizer.buildBatches(due, this.busFormat, skipped);
    const polledRequests: ObdPollRequest[] = [];
    const successfulKeys = new Set<string>();
    let anySuccess = false;
    if (batches.length === 0) {
      await this.delay(100);
    }

    const runSingleItems = async (items: ObdPollRequest[]): Promise<void> => {
      for (const singleItem of items) {
        if (!this.elm?.isConnected) throw new Error('Адаптер не подключен');
        const singleCmd = this.optimizer.getOptimizedWireCmd(singleItem.cmd);
        const usedSuffix = this.optimizer.hasSuffixApplied(singleItem.cmd, singleCmd);
        let singleRaw = await this.elm.send(singleCmd, 1200);
        let singleUsedSuffix = usedSuffix;
        if (
          singleUsedSuffix &&
          (IsoTpParser.isNegativeOrEmpty(singleRaw) || /\?|ERROR/i.test(String(singleRaw || '')))
        ) {
          if (this.optimizer.suffixSupported === null) this.optimizer.disableSuffix();
          else this.optimizer.disableSuffixForCmd(singleItem.cmd);
          singleUsedSuffix = false;
          singleRaw = await this.elm.send(singleItem.cmd, 1200);
        }
        if (IsoTpParser.isNegativeOrEmpty(singleRaw)) continue;
        const parsed = IsoTpParser.parse(
          singleRaw,
          this.busFormat,
          singleItem.cmd.slice(0, 2),
          (w) => this._onIsoTpWarn(w)
        );
        let singleOk = false;
        for (const [, payload] of this._prioritizeEcuPayloads(parsed)) {
          if (singleItem.isStandardMode01) {
            if (this._decodeMode01Payload(payload, [singleItem.pidHex]) > 0) {
              anySuccess = true;
              singleOk = true;
              successfulKeys.add(getPollRequestKey(singleItem));
              break;
            }
          } else if (singleItem.customPid) {
            const val = this._decodeCustomPid(singleItem.customPid, payload);
            if (val !== null) {
              this._learnMode22LengthFromPayload(singleItem.customPid, payload, singleItem.header);
              if (!this.latestData.customSensors) this.latestData.customSensors = {};
              this.latestData.customSensors[singleItem.customPid.id] = val;
              this._sensorTimestamps[singleItem.customPid.id] = Date.now();
              if (
                singleItem.customPid.targetField &&
                !singleItem.customPid.targetField.includes('.')
              ) {
                setTelemetryField(this.latestData, singleItem.customPid.targetField, val);
                this._sensorTimestamps[singleItem.customPid.targetField] = Date.now();
              }
              anySuccess = true;
              singleOk = true;
              successfulKeys.add(getPollRequestKey(singleItem));
            }
          }
        }
        if (singleOk) {
          if (singleUsedSuffix) this.optimizer.confirmSuffixSuccess();
          if (parsed.size <= 1) {
            const lc = String(singleRaw)
              .split(/[\r\n]+/)
              .filter((l) => {
                const t = l.trim();
                return (
                  t.length >= 4 &&
                  !/SEARCHING|BUS\s*INIT|OK/i.test(t) &&
                  !/7F[0-9A-F]{2}78/i.test(t.replace(/\s+/g, ''))
                );
              }).length;
            if (lc >= 1 && lc <= 9) this.optimizer.recordLineCount(singleItem.cmd, lc);
          }
        }
      }
    };

    for (const batch of batches) {
      if (!this.elm?.isConnected) {
        throw new Error('Адаптер не подключен');
      }
      polledRequests.push(...batch.items);
      await this._ensureBusTarget(batch.header, batch.rxFilter);

      const isMode22Multi = batch.isMulti && batch.multiKind === 'mode22';
      // Если предыдущая пачка этого же цикла уже отключила Multi-PID для данного заголовка — сразу шлём одиночными
      if (
        batch.isMulti &&
        (isMode22Multi
          ? !this.optimizer.isMode22MultiAllowed(batch.header || 'DEFAULT', this.busFormat)
          : !this.optimizer.isMultiPidAllowed(batch.header || 'DEFAULT', this.busFormat))
      ) {
        await runSingleItems(batch.items);
        continue;
      }

      const useManualFc =
        this._isCanBus() && getActiveElmOptions().manualCanFlowControl && batch.isMulti;
      const wireCmd = useManualFc ? batch.cmd : this.optimizer.getOptimizedWireCmd(batch.cmd);
      let usedBatchSuffix = !useManualFc && this.optimizer.hasSuffixApplied(batch.cmd, wireCmd);
      let raw = useManualFc
        ? await this._sendCanSoftwareFlowControl(batch.cmd, 1800)
        : await this.elm.send(wireCmd, batch.isMulti ? 1400 : 1200);
      if (
        usedBatchSuffix &&
        (IsoTpParser.isNegativeOrEmpty(raw) || /\?|ERROR/i.test(String(raw || '')))
      ) {
        if (this.optimizer.suffixSupported === null) this.optimizer.disableSuffix();
        else this.optimizer.disableSuffixForCmd(batch.cmd);
        usedBatchSuffix = false;
        raw = await this.elm.send(batch.cmd, batch.isMulti ? 1400 : 1200);
      }

      if (IsoTpParser.isNegativeOrEmpty(raw)) {
        if (batch.isMulti) {
          // Автооткат Multi-PID (Mode 01 или Mode 22) на одиночные запросы!
          if (isMode22Multi) {
            this.optimizer.disableMode22MultiForHeader(batch.header || 'DEFAULT');
          } else {
            this.optimizer.disableMultiPidForHeader(batch.header || 'DEFAULT');
          }
          this.elm.log(
            'warn',
            `ЭБУ отклонил пакетный Multi-PID (${batch.cmd}), переключение на одиночные запросы`
          );
          await runSingleItems(batch.items);
        }
        continue;
      }

      const expectedSid = batch.cmd.slice(0, 2);
      const parsedMap = IsoTpParser.parse(raw, this.busFormat, expectedSid, (w) =>
        this._onIsoTpWarn(w)
      );
      if (parsedMap.size === 0) continue;

      let batchDecoded = 0;
      const prioritized = this._prioritizeEcuPayloads(parsedMap);
      if (batch.items[0]?.isStandardMode01) {
        const reqPids = batch.items.map((it) => it.pidHex);
        const decodedPids = new Set<string>();
        // Приоритет отдаём основному ЭБУ двигателя (7E8), чтобы ответ TCM (7E9) не перезаписывал RPM/температуру ДВС,
        // при этом добираем PID, поддерживаемые только вторичным ЭБУ (например, TCM 7E9)
        for (const [, payload] of prioritized) {
          this._decodeMode01Payload(payload, reqPids, decodedPids);
          if (decodedPids.size >= batch.items.length) break;
        }
        batchDecoded = decodedPids.size;
        for (const it of batch.items) {
          if (it.pidHex && decodedPids.has(it.pidHex)) {
            successfulKeys.add(getPollRequestKey(it));
          }
        }
      } else if (isMode22Multi) {
        const decodedMode22Keys = new Set<string>();
        for (const [, payload] of prioritized) {
          this._decodeMode22MultiPayload(payload, batch.items, batch.header, decodedMode22Keys);
          if (decodedMode22Keys.size >= batch.items.length) break;
        }
        batchDecoded = decodedMode22Keys.size;
        for (const key of decodedMode22Keys) {
          successfulKeys.add(key);
        }
      } else {
        const decodedCustomKeys = new Set<string>();
        for (const [, payload] of prioritized) {
          for (const item of batch.items) {
            if (!item.customPid) continue;
            const reqKey = getPollRequestKey(item);
            if (decodedCustomKeys.has(reqKey)) continue;
            const val = this._decodeCustomPid(item.customPid, payload);
            if (val !== null) {
              this._learnMode22LengthFromPayload(item.customPid, payload, batch.header);
              if (!this.latestData.customSensors) this.latestData.customSensors = {};
              this.latestData.customSensors[item.customPid.id] = val;
              this._sensorTimestamps[item.customPid.id] = Date.now();
              if (item.customPid.targetField && !item.customPid.targetField.includes('.')) {
                setTelemetryField(this.latestData, item.customPid.targetField, val);
                this._sensorTimestamps[item.customPid.targetField] = Date.now();
              }
              decodedCustomKeys.add(reqKey);
              successfulKeys.add(reqKey);
            }
          }
        }
        batchDecoded = decodedCustomKeys.size;
      }

      // Защита от частичного Multi-PID ответа (когда ЭБУ вернул только часть PID из пачки)
      const isPartialMulti = Boolean(
        batch.isMulti && batchDecoded > 0 && batchDecoded < batch.items.length
      );
      if (isPartialMulti) {
        if (isMode22Multi) {
          this.optimizer.disableMode22MultiForHeader(batch.header || 'DEFAULT');
        } else {
          this.optimizer.disableMultiPidForHeader(batch.header || 'DEFAULT');
        }
        this.elm.log(
          'warn',
          `ЭБУ вернул частичный Multi-PID ответ (${batchDecoded}/${batch.items.length} для ${batch.cmd}), переключение на одиночные запросы`
        );
        await runSingleItems(batch.items);
        anySuccess = true;
      } else if (batchDecoded > 0) {
        anySuccess = true;
        if (usedBatchSuffix) this.optimizer.confirmSuffixSuccess();
        if (parsedMap.size <= 1) {
          const lineCount = String(raw)
            .split(/[\r\n]+/)
            .filter((l) => {
              const t = l.trim();
              return (
                t.length >= 4 &&
                !/SEARCHING|BUS\s*INIT|OK/i.test(t) &&
                !/7F[0-9A-F]{2}78/i.test(t.replace(/\s+/g, ''))
              );
            }).length;
          if (lineCount >= 1 && lineCount <= 9) {
            this.optimizer.recordLineCount(batch.cmd, lineCount);
          }
        }
      } else if (usedBatchSuffix) {
        if (this.optimizer.suffixSupported === null) this.optimizer.disableSuffix();
        else this.optimizer.disableSuffixForCmd(batch.cmd);
      } else if (batch.isMulti) {
        if (isMode22Multi) {
          this.optimizer.disableMode22MultiForHeader(batch.header || 'DEFAULT');
        } else {
          this.optimizer.disableMultiPidForHeader(batch.header || 'DEFAULT');
        }
        await runSingleItems(batch.items);
      }
    }

    // Если ЭБУ не поддерживает PID 42 (напряжение), читаем AT RV с адаптера раз в 3 секунды
    if (!this.supportedMode01Pids.has('42') && Date.now() - this._lastVoltageAt > 3000) {
      try {
        const rv = await this.elm.send('AT RV', 500);
        const m = String(rv || '').match(/(\d+(?:\.\d+)?)/);
        if (m) {
          this.latestData.voltage = _round2(Number.parseFloat(m[1]));
          this._lastVoltageAt = Date.now();
          this._sensorTimestamps.voltage = this._lastVoltageAt;
        }
      } catch {
        // ignore AT RV error
      }
    }

    if (!anySuccess && batches.length > 0) {
      return null;
    }

    const activeExpanded = this._expandActiveSensorIds(activeSensorIds);
    const integrateFuel =
      !activeExpanded ||
      activeExpanded.has('speed') ||
      activeExpanded.has('fuelRate') ||
      activeExpanded.has('maf') ||
      activeExpanded.has('fuelInst100') ||
      activeExpanded.has('fuelAvg100');
    this._updateDerivedMetrics(integrateFuel);
    const now = Date.now();
    this._evaluateVirtualCrossPids(now);
    this.latestData.timestamp = now;
    this.skipScheduler.commit(allRequests, polledRequests, successfulKeys);
    this._pollCycleCount += 1;
    return this.latestData;
  }

  private _isReadOnlyCustomPid(cp: NormalizedCustomPid): boolean {
    const sid = String(cp.cmd || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .slice(0, 2)
      .toUpperCase();
    if (READ_ONLY_DIAG_SIDS.has(sid)) return true;
    const warnKey = `${cp.id}:${cp.cmd}`;
    if (!this._warnedUnsafeCustomPids.has(warnKey)) {
      this._warnedUnsafeCustomPids.add(warnKey);
      this.elm.log(
        'warn',
        `Пропущен небезопасный custom PID «${cp.title}» (${cp.cmd}): SID 0x${sid || '??'} не входит в read-only список`
      );
    }
    return false;
  }

  /**
   * Тестирует кастомные / профильные PID на реальном ЭБУ и отключает неподдерживаемые.
   */
  async testProfilePids(): Promise<number> {
    let okCount = 0;
    for (const cp of this.customPids) {
      if (cp.isVirtual) {
        if (cp.supported) okCount += 1;
        continue;
      }
      if (!this._isReadOnlyCustomPid(cp)) {
        cp.supported = false;
        continue;
      }
      try {
        await this._ensureBusTarget(cp.header, cp.rxFilter);
        const raw = await this.elm.send(cp.cmd, 900);
        if (IsoTpParser.isNegativeOrEmpty(raw)) {
          cp.supported = false;
          continue;
        }
        const parsed = IsoTpParser.parse(raw, this.busFormat, cp.cmd.slice(0, 2));
        let matched = false;
        for (const payload of parsed.values()) {
          if (this._decodeCustomPid(cp, payload) !== null) {
            this._learnMode22LengthFromPayload(cp, payload, cp.header);
            matched = true;
            break;
          }
        }
        cp.supported = matched;
        if (matched) okCount += 1;
      } catch {
        cp.supported = false;
      }
    }
    this.elm.log(
      'info',
      `Проверка профильных PID: подтверждено ${okCount} из ${this.customPids.length}`
    );
    return okCount;
  }

  _inferDtcBrand(): DtcBrand {
    const id = String(this.profile.id || '').toLowerCase();
    const name = String(this.profile.name || '').toLowerCase();
    if (id.startsWith('vaz_') || /ваз|lada|итэлма|м74|м75|м86/i.test(name)) return 'vaz';
    if (id.startsWith('gaz_') || /газ|микас/i.test(name)) return 'gaz';
    if (id.startsWith('uaz_') || /уаз/i.test(name)) return 'uaz';
    if (id.startsWith('zaz_') || /заз/i.test(name)) return 'zaz';
    return 'generic';
  }

  _inferUdsSystem(ecu: UdsEcuTarget): DtcSystem {
    const label = `${ecu.name || ''} ${ecu.tx || ''}`;
    if (/абс|abs|esp/i.test(label)) return 'abs';
    if (/эур|eps/i.test(label)) return 'eps';
    if (/srs|подуш|airbag|takata/i.test(label)) return 'srs';
    if (/цбкэ|bcm|кузов|электропакет/i.test(label)) return 'bcm';
    if (/климат|hvac/i.test(label)) return 'climate';
    if (/амт|акпп|tcm|трансмисс/i.test(label)) return 'amt';
    return 'engine';
  }

  _lookupDtcDesc(code: string, context?: DtcLookupContext): string {
    return lookupDtc(code, context || { system: 'engine', brand: this._inferDtcBrand() });
  }

  _extractStandardObdDtcs(
    parsedMap: Map<string, Uint8Array>,
    positiveSid: number,
    statusText: string,
    isActive: boolean
  ): DtcCode[] {
    return extractStandardObdDtcs(
      parsedMap,
      this.busFormat,
      positiveSid,
      statusText,
      isActive,
      (code) => this._lookupDtcDesc(code)
    );
  }

  /**
   * Чтение ошибок OBD-II (Mode 03 подтверждённые, 07 ожидаемые, 0A постоянные) + опциональный UDS 19 02.
   */
  async readDtcCodes(): Promise<DtcCode[]> {
    this.elm.log('info', 'Чтение кодов неисправностей OBD-II (03 / 07 / 0A)...');
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});

    const seen = new Map<string, DtcCode>();
    const addAll = (items: DtcCode[]): void => {
      for (const item of items) {
        const key = `${item.ecu || 'ECU'}:${item.code}`;
        if (!seen.has(key) || item.isActive) {
          seen.set(key, item);
        }
      }
    };

    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );

      // Mode 03: Подтверждённые (текущие / сохранённые)
      const raw03 = await this._sendCanQuery('03', 2500, true);
      if (
        /CAN\s*ERROR|BUS\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR|STOPPED/i.test(
          String(raw03 || '')
        )
      ) {
        throw new Error(
          `Ошибка шины при чтении DTC OBD-II (${String(raw03).trim().slice(0, 40)}). Проверьте зажигание.`
        );
      }
      if (!IsoTpParser.isNegativeOrEmpty(raw03)) {
        addAll(
          this._extractStandardObdDtcs(
            IsoTpParser.parse(raw03, this.busFormat, '03'),
            0x43,
            'Подтверждённая (Mode 03)',
            true
          )
        );
      }

      // Mode 07: Ожидающие (Pending)
      const raw07 = await this._sendCanQuery('07', 2000, true).catch(() => '');
      if (!IsoTpParser.isNegativeOrEmpty(raw07)) {
        addAll(
          this._extractStandardObdDtcs(
            IsoTpParser.parse(raw07, this.busFormat, '07'),
            0x47,
            'Ожидаемая (Mode 07)',
            false
          )
        );
      }

      // Mode 0A: Постоянные (Permanent)
      const raw0A = await this._sendCanQuery('0A', 2000, true).catch(() => '');
      if (!IsoTpParser.isNegativeOrEmpty(raw0A)) {
        addAll(
          this._extractStandardObdDtcs(
            IsoTpParser.parse(raw0A, this.busFormat, '0A'),
            0x4a,
            'Постоянная (Mode 0A)',
            true
          )
        );
      }

      // UDS 19 02 09 по расширенным блокам (если включено в профиле)
      if (this.profile.enableUdsScan && this._isCanBus()) {
        const udsList = await this.readUdsDtcs();
        addAll(udsList);
      }

      return Array.from(seen.values());
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }

  async readUdsDtcs(ecuTargets: UdsEcuTarget[] | null = null): Promise<DtcCode[]> {
    const targets =
      Array.isArray(ecuTargets) && ecuTargets.length > 0
        ? ecuTargets
        : Array.isArray(this.profile.udsEcus) && this.profile.udsEcus.length > 0
          ? this.profile.udsEcus
          : STANDARD_CAN11_ECUS.slice(0, 4);

    const out: DtcCode[] = [];
    for (const ecu of targets) {
      try {
        await this._ensureBusTarget(ecu.tx, ecu.rx);
        const raw = await this._sendCanQuery('190209', 1800, true);
        if (IsoTpParser.isNegativeOrEmpty(raw)) continue;
        const parseFmt = this.busFormat === 'CAN_29BIT' ? 'CAN_29BIT' : 'CAN_11BIT';
        const parsed = IsoTpParser.parse(raw, parseFmt, '19');
        for (const bytes of parsed.values()) {
          // UDS 59 02 <availMask> [<DTC_HI> <DTC_MID> <DTC_LO> <STATUS>]...
          if (!bytes || bytes.length < 7 || bytes[0] !== 0x59 || bytes[1] !== 0x02) continue;
          for (let i = 3; i + 3 < bytes.length; i += 4) {
            const b1 = bytes[i];
            const b2 = bytes[i + 1];
            const ftb = bytes[i + 2];
            const st = bytes[i + 3];
            if (b1 === 0 && b2 === 0) continue;
            const baseCode = formatObdDtcBytes(b1, b2);
            const ftbHex = ftb ? ftb.toString(16).toUpperCase().padStart(2, '0') : undefined;
            const code = ftbHex ? `${baseCode}-${ftbHex}` : baseCode;
            const dtcContext: DtcLookupContext = {
              system: this._inferUdsSystem(ecu),
              brand: this._inferDtcBrand()
            };
            const ftbSymptom = ftbHex ? (lookupFtbSymptom(ftbHex) ?? undefined) : undefined;
            const isActive = (st & 0x01) !== 0 || (st & 0x08) !== 0;
            out.push({
              code,
              desc: `${ecu.name}: ${formatDtcWithSymptom(baseCode, ftbHex, dtcContext)}`,
              ecu: `${ecu.tx}/${ecu.rx}`,
              statusByte: st,
              isActive,
              statusText:
                st & 0x01
                  ? 'Активная (UDS)'
                  : st & 0x08
                    ? 'Подтверждённая (UDS)'
                    : 'Сохранённая (UDS)',
              ftbHex,
              ftbSymptom
            });
          }
        }
      } catch {
        // ignore per-ECU scan errors
      }
    }
    return out;
  }

  async clearDtcCodes(): Promise<boolean> {
    this.elm.log('info', 'Сброс кодов неисправностей OBD-II (Mode 04)...');
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST FF', 500).catch(() => {});
    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );
      const raw = await this.elm.send('04', 3500);
      if (IsoTpParser.isNegativeOrEmpty(raw)) {
        throw new Error('Нет ответа от ЭБУ на команду сброса ошибок (04)');
      }
      const parsed = IsoTpParser.parse(raw, this.busFormat, '04');
      let ok = false;
      let sawReject = false;
      for (const bytes of parsed.values()) {
        if (bytes && bytes[0] === 0x44) ok = true;
        else if (bytes && bytes[0] === 0x7f) sawReject = true;
      }
      if (!ok && sawReject) return false;
      if (ok && this.profile.enableUdsScan && this._isCanBus()) {
        const targets =
          Array.isArray(this.profile.udsEcus) && this.profile.udsEcus.length > 0
            ? this.profile.udsEcus
            : STANDARD_CAN11_ECUS.slice(0, 4);
        for (const ecu of targets) {
          await this._ensureBusTarget(ecu.tx, ecu.rx).catch(() => {});
          await this.elm.send('14FFFFFF', 1500).catch(() => {});
        }
      }
      return ok;
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }

  /**
   * Чтение стоп-кадра OBD-II (Mode 02 Freeze Frame).
   */
  async readFreezeFrame(): Promise<FreezeFrameResult> {
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});
    const ff: FreezeFrameResult = { dtc: null, params: {} };
    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );
      const dtcRaw = await this.elm.send('020200', 1800).catch(() => '');
      if (!IsoTpParser.isNegativeOrEmpty(dtcRaw)) {
        const map = IsoTpParser.parse(dtcRaw, this.busFormat, '02');
        for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
          if (bytes.length >= 5 && bytes[0] === 0x42 && bytes[1] === 0x02) {
            const b1 = bytes[3];
            const b2 = bytes[4];
            if (b1 || b2) {
              ff.dtc = formatObdDtcBytes(b1, b2);
              break;
            }
          }
        }
      }
      const ffPids = ['0C', '0D', '05', '04', '06', '07', '0B', '11'];
      for (const pid of ffPids) {
        const def = MODE01_BY_HEX.get(pid);
        if (!def) continue;
        const raw = await this.elm.send(`02${pid}00`, 1200).catch(() => '');
        if (IsoTpParser.isNegativeOrEmpty(raw)) continue;
        const map = IsoTpParser.parse(raw, this.busFormat, '02');
        for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
          if (
            bytes.length >= 3 + def.bytes &&
            bytes[0] === 0x42 &&
            bytes[1] === Number.parseInt(pid, 16)
          ) {
            ff.params[def.title] = `${def.decode(bytes.subarray(3, 3 + def.bytes))} ${def.unit}`;
            break;
          }
        }
      }
      return ff;
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }

  /**
   * Сканер поддерживаемых блоков CAN 11-bit (7E0..7E7 + UDS адреса профиля).
   */
  async scanSupportedEcus(): Promise<DiscoveredEcu[]> {
    const targets =
      Array.isArray(this.profile.udsEcus) && this.profile.udsEcus.length > 0
        ? this.profile.udsEcus
        : STANDARD_CAN11_ECUS;
    const found: DiscoveredEcu[] = [];
    if (!this._isCanBus()) return found;
    const parseFmt = this.busFormat === 'CAN_29BIT' ? 'CAN_29BIT' : 'CAN_11BIT';

    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 25', 500).catch(() => {});
    try {
      for (const ecu of targets) {
        await this._ensureBusTarget(ecu.tx, ecu.rx);
        const raw = await this.elm.send('22F187', 700).catch(() => '');
        let partNumber = '';
        let alive = false;
        if (!IsoTpParser.isNegativeOrEmpty(raw)) {
          const map = IsoTpParser.parse(raw, parseFmt, '22');
          for (const bytes of map.values()) {
            if (bytes[0] === 0x62 && bytes.length > 3) {
              partNumber = _bytesToAscii(bytes, 3);
              alive = true;
            } else if (bytes[0] === 0x7f) {
              alive = true; // Блок на адресе ответил отрицательным кодом — физически присутствует
            }
          }
        }
        if (!alive) {
          const tp = await this.elm.send('3E00', 500).catch(() => '');
          if (!IsoTpParser.isNegativeOrEmpty(tp)) {
            const map = IsoTpParser.parse(tp, parseFmt, '3E');
            for (const bytes of map.values()) {
              if (bytes[0] === 0x7e || bytes[0] === 0x7f) alive = true;
            }
          }
        }
        if (alive) {
          found.push({ tx: ecu.tx, rx: ecu.rx, name: ecu.name, partNumber });
        }
      }
      this.discoveredEcus = found;
      return found;
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }

  /**
   * Чтение паспорта автомобиля OBD-II (Mode 09: VIN 0902, Calibration ID 0904, ECU Name 090A)
   * и OBD-on-UDS / WWH-OBD (ISO 27145: 22 F8 02 / 22 F8 04 / 22 F8 0A) + UDS F190 fallback.
   */
  async readEcuInfo(): Promise<EcuInfo> {
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});
    let vin = '';
    let calibrationId = '';
    let ecuName = '';

    const parseUdsF8String = (
      raw: string,
      didLow: number,
      maxCountPrefix: number,
      vinMode = false
    ): string => {
      if (IsoTpParser.isNegativeOrEmpty(raw)) return '';
      const map = IsoTpParser.parse(raw, this.busFormat, '22', (w) => this.elm?.log('warn', w));
      for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
        if (bytes.length >= 5 && bytes[0] === 0x62 && bytes[1] === 0xf8 && bytes[2] === didLow) {
          const off = bytes[3] <= maxCountPrefix ? 4 : 3;
          const rawStr = _bytesToAscii(bytes, off);
          if (vinMode) {
            const cand = rawStr.replace(/[^A-HJ-NPR-Z0-9]/gi, '');
            if (cand.length >= 11) return cand.slice(0, 17);
          } else if (rawStr) {
            return rawStr;
          }
        }
      }
      return '';
    };

    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );

      if (this.obdOnUdsActive) {
        // ISO 27145 (WWH-OBD): чтение VIN / CalID / ECU Name через UDS 22 F8 02 / 04 / 0A
        const rawUdsVin = await this.elm.send('22F802', 2200).catch(() => '');
        vin = parseUdsF8String(rawUdsVin, 0x02, 0x05, true);

        const rawUdsCal = await this.elm.send('22F804', 2000).catch(() => '');
        calibrationId = parseUdsF8String(rawUdsCal, 0x04, 0x10, false);

        const rawUdsName = await this.elm.send('22F80A', 1800).catch(() => '');
        ecuName = parseUdsF8String(rawUdsName, 0x0a, 0x05, false);
      }

      // Классический Mode 09 (основной при Mode 01 или fallback при OBD-on-UDS)
      if (!vin) {
        const rawVin = await this.elm.send('0902', 2200).catch(() => '');
        if (!IsoTpParser.isNegativeOrEmpty(rawVin)) {
          const map = IsoTpParser.parse(rawVin, this.busFormat, '09', (w) =>
            this.elm?.log('warn', w)
          );
          for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
            if (bytes.length >= 6 && bytes[0] === 0x49 && bytes[1] === 0x02) {
              const off = bytes[2] <= 0x05 ? 3 : 2;
              const cand = _bytesToAscii(bytes, off).replace(/[^A-HJ-NPR-Z0-9]/gi, '');
              if (cand.length >= 11) {
                vin = cand.slice(0, 17);
                break;
              }
            }
          }
        }
      }

      // UDS fallback 22 F1 90 для VIN, если Mode 09 / 22 F8 02 не ответили
      if (!vin && this.busFormat === 'CAN_11BIT') {
        await this._ensureBusTarget('7E0', '7E8');
        const rawUdsVin = await this.elm.send('22F190', 1500).catch(() => '');
        if (!IsoTpParser.isNegativeOrEmpty(rawUdsVin)) {
          const map = IsoTpParser.parse(rawUdsVin, 'CAN_11BIT', '22');
          for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
            if (bytes.length >= 14 && bytes[0] === 0x62 && bytes[1] === 0xf1 && bytes[2] === 0x90) {
              vin = _bytesToAscii(bytes, 3)
                .replace(/[^A-HJ-NPR-Z0-9]/gi, '')
                .slice(0, 17);
              break;
            }
          }
        }
        await this._ensureBusTarget(this.profile.defaultHeader || '7DF', '');
      }

      // 09 04 — Calibration ID
      if (!calibrationId) {
        const rawCal = await this.elm.send('0904', 2000).catch(() => '');
        if (!IsoTpParser.isNegativeOrEmpty(rawCal)) {
          const map = IsoTpParser.parse(rawCal, this.busFormat, '09');
          for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
            if (bytes.length >= 6 && bytes[0] === 0x49 && bytes[1] === 0x04) {
              const off = bytes[2] <= 0x10 ? 3 : 2;
              calibrationId = _bytesToAscii(bytes, off);
              if (calibrationId) break;
            }
          }
        }
      }

      // 09 0A — ECU Name
      if (!ecuName) {
        const rawName = await this.elm.send('090A', 1800).catch(() => '');
        if (!IsoTpParser.isNegativeOrEmpty(rawName)) {
          const map = IsoTpParser.parse(rawName, this.busFormat, '09');
          for (const [, bytes] of this._prioritizeEcuPayloads(map)) {
            if (bytes.length >= 6 && bytes[0] === 0x49 && bytes[1] === 0x0a) {
              const off = bytes[2] <= 0x05 ? 3 : 2;
              ecuName = _bytesToAscii(bytes, off);
              if (ecuName) break;
            }
          }
        }
      }

      const st = this._getElmState();
      return {
        protocol: this.profile.name,
        bus: `${this.detectedProtocolName} (${this.busFormat})`,
        ...(this.obdOnUdsActive ? { telemetryModeLabel: 'OBD-on-UDS / WWH-OBD (22 F4 xx)' } : {}),
        vin: vin || '—',
        calibrationId: calibrationId || '—',
        ecuName: ecuName || 'OBD-II ECM',
        supportedPidCount: this.supportedMode01Pids.size,
        obdOnUdsActive: this.obdOnUdsActive,
        fuelCalcMethod: this.activeFuelCalcMethod,
        multiPidActive: this.optimizer.isMultiPidAllowed(
          this.profile.defaultHeader || 'DEFAULT',
          this.busFormat
        ),
        canSuffixActive: this.optimizer.suffixSupported === true,
        discoveredEcus: this.discoveredEcus.slice(),
        adapter: st ? st.getSummary() : null
      };
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }

  /**
   * Чтение мониторов готовности OBD-II (Mode 01 PID 01 / OBD-on-UDS 22 F4 01 — SAE J1979 / ISO 27145).
   */
  async readReadinessMonitors(): Promise<ReadinessResult> {
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});
    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );
      const cmd = this.obdOnUdsActive ? '22F401' : '0101';
      const sid = this.obdOnUdsActive ? '22' : '01';
      const raw = await this.elm.send(cmd, 1800);
      if (IsoTpParser.isNegativeOrEmpty(raw)) {
        throw new Error(`ЭБУ не ответил на запрос мониторов готовности (${cmd})`);
      }
      const map = IsoTpParser.parse(raw, this.busFormat, sid);
      let dataOff = -1;
      let bytes: Uint8Array | null = null;
      for (const [, payload] of this._prioritizeEcuPayloads(map)) {
        if (
          this.obdOnUdsActive &&
          payload &&
          payload.length >= 7 &&
          payload[0] === 0x62 &&
          payload[1] === 0xf4 &&
          payload[2] === 0x01
        ) {
          bytes = payload;
          dataOff = 3;
          break;
        }
        if (payload && payload.length >= 6 && payload[0] === 0x41 && payload[1] === 0x01) {
          bytes = payload;
          dataOff = 2;
          break;
        }
      }
      if (!bytes || dataOff < 0) {
        throw new Error(`Некорректный формат ответа ${cmd}`);
      }
      return Obd2Protocol.decodeReadinessBytes(
        bytes[dataOff],
        bytes[dataOff + 1],
        bytes[dataOff + 2],
        bytes[dataOff + 3]
      );
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }

  static decodeReadinessBytes = decodeReadinessBytes;

  static decodeMode06Payload = decodeMode06Payload;

  /**
   * Чтение бортовых тестов OBD-II (Mode 06 — SAE J1979):
   * пропуски воспламенения по цилиндрам (MID A1–A9), катализатор (MID 21–22), датчики O2 (MID 01–02).
   */
  async readMode06Tests(): Promise<Mode06TestResult[]> {
    if (!this._isCanBus()) {
      throw new Error(
        'Декодер бортовых тестов Mode 06 (SAE J1979 9-байт) поддерживается только для шины CAN'
      );
    }
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});
    const supportedMids = new Set<number>();
    const results: Mode06TestResult[] = [];

    const parseMidMask = (bytes: Uint8Array, baseOff: number): boolean => {
      if (!bytes || bytes.length < 6 || bytes[0] !== 0x46) return false;
      let off = -1;
      for (let i = 1; i + 4 < bytes.length; i++) {
        if (bytes[i] === baseOff) {
          off = i + 1;
          break;
        }
      }
      if (off === -1) return false;
      for (let b = 0; b < 4; b++) {
        const m = bytes[off + b];
        for (let bit = 0; bit < 8; bit++) {
          if (m & (1 << (7 - bit))) {
            supportedMids.add(baseOff + b * 8 + bit + 1);
          }
        }
      }
      return supportedMids.has(baseOff + 0x20);
    };

    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );

      // Определяем поддерживаемые MID (06 00, 06 20, 06 40, 06 60, 06 80, 06 A0)
      const maskBases = [0x00, 0x20, 0x40, 0x60, 0x80, 0xa0];
      for (const base of maskBases) {
        const hex = base.toString(16).toUpperCase().padStart(2, '0');
        const raw = await this.elm.send(`06${hex}`, 1500).catch(() => '');
        if (IsoTpParser.isNegativeOrEmpty(raw)) {
          if (base === 0x00) break;
          continue;
        }
        const map = IsoTpParser.parse(raw, this.busFormat, '06');
        let hasMore = false;
        for (const bytes of map.values()) {
          if (parseMidMask(bytes, base)) hasMore = true;
        }
        if (!hasMore) break;
      }

      // Приоритетные MID: катализатор, ДК, EVAP, пропуски по цилиндрам
      const priorityMids = [
        0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0x21, 0x22, 0x01, 0x02, 0x3a, 0x41,
        0x42
      ];
      const toQuery =
        supportedMids.size > 0
          ? priorityMids.filter((m) => supportedMids.has(m))
          : [0xa2, 0xa3, 0xa4, 0xa5, 0x21, 0x01];

      for (const mid of toQuery) {
        const midHex = mid.toString(16).toUpperCase().padStart(2, '0');
        const raw = await this.elm.send(`06${midHex}`, 1600).catch(() => '');
        if (IsoTpParser.isNegativeOrEmpty(raw)) continue;
        const map = IsoTpParser.parse(raw, this.busFormat, '06');
        for (const bytes of map.values()) {
          const decoded = Obd2Protocol.decodeMode06Payload(bytes);
          for (const item of decoded) results.push(item);
        }
      }

      return results;
    } finally {
      await this._restorePollingBusConfig(true);
    }
  }
}
