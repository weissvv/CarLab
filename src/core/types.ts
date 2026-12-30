/**
 * Базовые доменные типы протокольного слоя CarLab (0 зависимостей от DOM, UI и Capacitor).
 */

import type { FuelCalcMethod } from './fuel-calculator';

export type { FuelCalcMethod };
export type ObdOnUdsMode = 'auto' | 'prefer' | 'disable';

export type ProtocolType = 'm73' | 'vaz_ext' | 'obd2' | 'vag_tp20';
export type ProfileCategory = 'vaz' | 'foreign' | 'vag';
export type ProfileUiTab = 'domestic' | 'foreign';
export type ProfileGroup = 'm73' | 'vaz_kline' | 'vag' | 'obd2';
export type BusFormat = 'CAN_11BIT' | 'CAN_29BIT' | 'KWP' | 'ISO9141' | 'J1850' | 'UNKNOWN';
export type SensorCategory = 'main' | 'air' | 'fuel' | 'ignition' | 'dynamics' | 'obd2' | 'custom';

export type PressureUnitPref = 'kPa' | 'bar' | 'psi';
export type MafUnitPref = 'kg/h' | 'g/s';
export type TempUnitPref = 'C' | 'F';

export interface UnitPreferences {
  pressure: PressureUnitPref;
  maf: MafUnitPref;
  temp: TempUnitPref;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type ElmChipType = 'elm327' | 'stn' | 'vlinker' | 'unknown';

export interface AdapterDiagnosticsSummary {
  chipType: ElmChipType;
  elmVersion: string;
  elmVersionNumber?: number | null;
  stnVersion: string;
  vlinkerVersion: string;
  supportsST: boolean;
  supportsVT: boolean;
  protocol: string | null;
  header: string | null;
  rxFilter: string | null;
  canExtendedAddress?: string | null;
  can29Priority?: string | null;
  canMask?: string | null;
  canFilter?: string | null;
  canFlowControl?: boolean | null;
  stnRxSeg?: boolean;
  stnTxSeg?: boolean;
  kwpBaudRate?: '10400' | '9600' | '4800' | null;
  adapterResets: number;
  atCommandFailures: number;
  truncatedMultiFrames?: number;
  promptFramingErrors?: number;
  failedCriticalAtCmds?: string[];
}

export interface BusCommandOutcome {
  unexpectedReset: boolean;
  unsupported?: boolean;
}

export interface CanSegmentationResult {
  rxEnabled: boolean;
  txEnabled: boolean;
  active: boolean;
  fallbackToIsoTp: boolean;
}

export interface ElmBusTrackerLike {
  chipType?: ElmChipType;
  elmVersion?: string;
  elmVersionNumber?: number | null;
  supportsST?: boolean;
  supportsVT?: boolean;
  stnRxSeg?: boolean;
  stnTxSeg?: boolean;
  adapterResets?: number;
  atCommandFailures?: number;
  truncatedMultiFrames?: number;
  promptFramingErrors?: number;
  rejectedAtCmds?: Set<string>;
  failedCriticalAtCmds?: Set<string>;
  shouldSkipAtFi?(): boolean;
  recordTruncatedMultiFrame?(count?: number): void;
  inspectRawFrame?(rawResp: string): void;
  isOpenCanMask?(is29Bit?: boolean): boolean;
  hasDiagnosticCanMask?(rxFilter?: string | null, is29Bit?: boolean): boolean;
  setTxHeader?(elm: ElmTransportLike, headerHex: string, timeoutMs?: number): Promise<string>;
  hasFlowControlPair?(txHeader: string, rxHeader: string): boolean;
  configureCanSegmentation?(
    elm: ElmTransportLike,
    options?: { enabled?: boolean; enableTx?: boolean; enableRx?: boolean; timeoutMs?: number }
  ): Promise<CanSegmentationResult>;
  applyRxFilter?(
    elm: ElmTransportLike,
    rxFilter: string | null | undefined,
    options?: { optimizeAtcraWithAtcm?: boolean; is29Bit?: boolean; timeoutMs?: number }
  ): Promise<string>;
  reset(clearIdentity?: boolean): void;
  resetBusState(): void;
  updateFromCommand(cmd: string, resp: string): BusCommandOutcome | unknown;
  isAlreadySet(cmd: string): boolean;
  sendIfChanged(elm: ElmTransportLike, cmd: string, timeoutMs?: number): Promise<string>;
  detectAdapterCapabilities(elm: ElmTransportLike): Promise<AdapterDiagnosticsSummary>;
  configureFlowControl(
    elm: ElmTransportLike,
    txHeader: string,
    rxHeader: string,
    fcData?: string
  ): Promise<boolean>;
  getSummary(): AdapterDiagnosticsSummary;
}

export interface ElmTransportLike {
  isConnected: boolean;
  state?: ElmBusTrackerLike | null;
  _lastWireCmd?: string | null;
  _queueDepth?: number;
  log(type: string, msg: string, meta?: Record<string, unknown> | null): void;
  send(command: string, timeoutMs?: number): Promise<string>;
}

export interface AdcData {
  volt: number;
  temp: number;
  maf: number;
  tps: number;
  o2: number;
  airTemp: number | null;
  o2_2: number | null;
  o2Resist1: number | null;
  roughRoad: number | null;
  roughRoadG: number | null;
  valvePurge: number | null;
  o2Resist2: number | null;
}

export interface EcuFlags {
  idle: boolean;
  fullLoad: boolean;
  acRequest: boolean;
  acAllowed: boolean;
  fuelPump: boolean;
  fan1: boolean;
  fan2: boolean;
  mil: boolean;
  knock: boolean;
  chassis: boolean;
  startChar: boolean;
  lambda: boolean;
  fuelCut: boolean;
  o2Ready: boolean;
  baseAdapt: boolean;
  purgeActive: boolean;
  misfirePaused: boolean;
  roughRoadFlag: boolean;
  o2_2_loop: boolean;
  o2_2_ready: boolean;
  immoLearned: boolean;
  immoBlocked: boolean;
  immoCommError: boolean;
  brakePedal: boolean;
  clutchPedal: boolean;
  acHighPressure: boolean;
  damperLearned1: boolean;
  damperLearned2: boolean;
  damperLearned3: boolean;
  damperLearned4: boolean;
}

export type EcuFlagKey = keyof EcuFlags | 'ac';

export interface MisfiresData {
  cyl1: number;
  cyl2: number;
  cyl3: number;
  cyl4: number;
  total: number;
  cylSum: number;
  cycle: number;
}

export interface ReadinessFlags {
  cat: boolean;
  purge: boolean;
  o2: boolean;
  o2Heater: boolean;
}

export interface TelemetryData {
  timestamp: number;
  dtcCount: number;
  tempAtStart: number;
  rpm: number;
  temp: number;
  intakeTemp: number;
  voltage: number;
  speed: number;
  throttle: number;
  maf: number;
  spark: number;
  sparkRetard: number;
  frlLoad: number;
  calcLoad: number;
  altitudeFactor: number;
  cycleAir: number;
  airTargetIdle: number;
  injTime: number;
  dutyCycle: number;
  fuelRate: number;
  fuelInst100: number;
  fuelAvg100: number;
  tripDistanceKm: number;
  tripFuelLiters: number;
  mafEstimated: boolean;
  fuelCalcMethod?: FuelCalcMethod;
  lambdaCorr: number;
  targetLambda: number;
  purgeRate: number;
  multAdapt: number;
  addAdapt: number;
  idleTarget: number;
  iacSteps: number;
  idleAdapt: number;
  idleTorqueI: number;
  idleTorquePD: number;
  idleRpm: number;
  o2Volt: number;
  o2Volt2: number;
  o2Period: number;
  o2_2_integralDelay: number;
  o2_2_amplitude: number;
  knockVolt: number;
  unbalanceRpm: number;
  damperAdapt: number;
  roughRoad: number;
  enginePower: number;
  engineTorque: number;
  mapKpa: number;
  baroKpa: number;
  boostKpa: number;
  fuelLevel: number;
  oilTemp: number;
  ambientTemp: number;
  catTemp1: number;
  stft: number;
  ltft: number;
  fuelPressureKpa: number;
  runTimeSec: number;
  customSensors: Record<string, number>;
  misfires: MisfiresData;
  timeSinceReset: number;
  timeSinceResetHours: number;
  ecuChecksum: number;
  adc: AdcData;
  readiness: ReadinessFlags;
  flags: EcuFlags;
}

export type DtcStatusFormat = 'kwp' | 'uds' | 'obd';

export interface DtcCode {
  code: string;
  desc: string;
  statusByte: number;
  statusFormat?: DtcStatusFormat;
  isActive: boolean;
  isStored?: boolean;
  isMil?: boolean;
  kwpSymptom?: number;
  statusText: string;
  ecu?: string;
  vagCode?: string;
  ftbHex?: string;
  ftbSymptom?: string;
}

export interface ProtocolCapabilities {
  adc: boolean;
  actuators: boolean;
  regulators: boolean;
  resetWithInit: boolean;
  recorder2105: boolean;
  freezeFrame: boolean;
  readiness: boolean;
  mode06: boolean;
  canScan: boolean;
  obd2: boolean;
  udsScan: boolean;
  vazBodyScan: boolean;
  vagTp20: boolean;
}

export interface ProtocolSensorHints {
  customPids?: readonly CustomPidDef[];
  getExtraSupportedSensorIds?(): readonly string[];
  getExtraSupportedFlagKeys?(): readonly EcuFlagKey[];
}

export interface ObdbBitFormat {
  bix: number;
  len: number;
  mul: number;
  div: number;
  add: number;
  sign: boolean;
  endian: 'big' | 'little';
}

export type PidValueMap = Record<string, string>;
export type PidValueMapInput = PidValueMap | string;

export interface Mode06SensorMeta {
  mid: string;
  tid: string;
  uasid?: string;
}

export interface CustomPidDef {
  id: string;
  title: string;
  name?: string;
  shortTitle?: string;
  cmd?: string;
  header?: string;
  rxFilter?: string;
  formula?: string | null;
  fmt?: ObdbBitFormat | null;
  unit?: string;
  decimals?: number;
  priority?: number;
  skipCyclesTarget?: number;
  targetField?: string | null;
  responsePrefix?: string | null;
  valueMap?: PidValueMapInput | null;
  mode06?: Mode06SensorMeta | null;
  maxAgeMs?: number | null;
  supported?: boolean;
}

export type UdsEcuRole =
  | 'engine'
  | 'transmission'
  | 'abs'
  | 'srs'
  | 'climate'
  | 'tpms'
  | 'awd'
  | 'hybrid'
  | 'bcm'
  | 'cluster'
  | 'gateway'
  | 'other';

export interface UdsEcuTarget {
  tx: string;
  rx: string;
  name: string;
  role?: UdsEcuRole;
}

export interface VagTp20CellMapping {
  /** 0-based индекс ячейки (0..3) в группе измерений VAG KWP2000. */
  cellIndex: number;
  /** Идентификатор датчика в `customSensors` и каталоге. */
  id: string;
  title: string;
  shortTitle?: string;
  unit?: string;
  decimals?: number;
  /** Опциональная запись в стандартное поле TelemetryData (например `ltft`, `boostKpa`). */
  targetField?: string | null;
}

export interface VagTp20MeasuringGroupSpec {
  /** Номер группы измерений VAG (1..255). */
  group: number;
  /** Название группы для описания и диагностики. */
  title: string;
  /** Сколько циклов опроса пропускать между чтениями (0 = каждый цикл). */
  skipCyclesTarget: number;
  /** Карта декодируемых ячеек группы. */
  cells: VagTp20CellMapping[];
}

export interface VehicleProfile {
  id: string;
  name: string;
  shortBadge?: string;
  category?: ProfileCategory;
  group?: string;
  brand?: string;
  models?: string[];
  years?: string;
  busLabel?: string;
  catalogShard?: string;
  catalogStub?: boolean;
  recommended?: boolean;
  description?: string;
  protocolType: ProtocolType;
  ecuFamily?: string;
  ecuVariant?: string;
  protocolCode?: string;
  defaultHeader?: string;
  moduleAddr?: number;
  useObd2?: boolean;
  obdOnUdsMode?: ObdOnUdsMode;
  enableUdsScan?: boolean;
  autoTestCustomPids?: boolean;
  initSequence?: string[];
  udsEcus?: UdsEcuTarget[];
  customPids?: CustomPidDef[];
  vagMeasuringGroups?: VagTp20MeasuringGroupSpec[];
  engineDisplacementL?: number;
  volumetricEfficiency?: number;
  cylinderCount?: number;
  builtin?: boolean;
}

export interface Recorder2105Data {
  /** Схема раскладки полей кадра 61 05: по умолчанию `'m73'`, для Январь 7.2 — `'j72'`. */
  schema?: 'm73' | 'j72';
  vin: string;
  engineCode: string;
  firmwareId: string;
  programDate: string;
  /** Январь 7.2 (байты 19..28): дата изготовления автомобиля. */
  manufactureDate?: string;
  /** Январь 7.2 (байты 29..35): код для запасных частей. */
  sparePartCode?: string;
  /** Январь 7.2 (байты 36..42): серийный номер двигателя. */
  engineSerial?: string;
  totalMileageKm: number | null;
  totalFuelLiters: number | null;
  totalEngineTimeMin: number | null;
  /** Время работы двигателя с перегревом, в СЕКУНДАХ (байты 55-56 LE кадра 61 05, см. OpenDiag W0). */
  overheatTimeSec: number | null;
  knockTimeMin: number | null;
  overRevCount: number | null;
  /** Январь 7.2 (байты 59..60 LE): количество попыток пусков двигателя. */
  startAttemptsCount?: number | null;
  engineStartsCount: number | null;
  /** Январь 7.2 (байты 63..64 LE): суммарное время превышения макс. оборотов, мин. */
  overRevTimeMin?: number | null;
  /** Январь 7.2 (байты 65..66 LE): время превышения скорости при обкатке 1, мин. */
  breakInOverspeed1Min?: number | null;
  /** Январь 7.2 (байты 67..68 LE): время превышения скорости при обкатке 2, мин. */
  breakInOverspeed2Min?: number | null;
  /** Январь 7.2 (байты 69..70 LE): время работы без датчика скорости, мин. */
  noSpeedSensorMin?: number | null;
  /** Январь 7.2 (байты 75..76 LE): время работы без датчика детонации, мин. */
  noKnockSensorMin?: number | null;
  milTimeMin: number | null;
  misfireTimeMin: number | null;
  o2FaultTimeMin: number | null;
  auxFaultTimeMin: number | null;
  batteryDisconnects: number | null;
  highRpmTimeMin: number | null;
  fullLoadTimeMin: number | null;
  criticalOverheatMin: number | null;
  criticalMisfireMin: number | null;
  /** Байт 81 (OpenDiag param_895): признак изменения сервисных записей. */
  serviceRecordsModified?: boolean | null;
  /** @deprecated Используйте `serviceRecordsModified` (байт 81). */
  recorderActive: boolean | null;
  /** CAN `22 00 05` (`se/zl/jl/dn/un.java`, байты 82..83 BE): езда на стартере до 5 км, сек. */
  starterDriveBefore5KmSec?: number | null;
  /** CAN `22 00 05` (`se/zl/jl/dn/un.java`, байты 84..85 BE): езда на стартере после 5 км, сек. */
  starterDriveAfter5KmSec?: number | null;
  rawLength: number;
  timestamp: number;
}

export interface DiscoveredEcu {
  tx?: string;
  rx: string;
  name: string;
  partNumber?: string;
}

export interface EcuDetectedMeta {
  familyId: string;
  brand: 'vaz';
  name: string;
  bus: 'KLINE' | 'CAN' | 'CAN_OR_KLINE';
  euroClass: string;
  throttleType: 'mechanical' | 'electronic';
  confidence: 'high' | 'medium' | 'low';
  matchedBy?: 'softwareId' | 'hardwareId' | 'busFallback';
}

export interface CatalystWearInfo {
  oscRatios?: number[];
  wearIndex?: number | null;
  me17CatDelta?: number | null;
  me17Counter?: number | null;
  me17StatusFlags?: number | null;
}

export interface KlineReinitConfig {
  iiaCmd: string;
  initHeader: string;
  protocolCode?: '4' | '5';
  initCmd?: 'AT SI' | 'AT FI';
  postInitCmd?: string;
  radr?: string;
}

export interface Kwp1A80Passport {
  vehicleModel?: string;
  hardwareId?: string;
  hardwareVersion?: string;
  supplierCode?: string;
  softwareCode?: string;
  softwareVersion?: string;
  dataVersion?: string;
  romChecksum?: string;
  bootSoftwareId?: string;
  vdiag?: string;
  testerCode?: string;
  engineType?: string;
  sparePartCode?: string;
  programDate?: string;
  diagDataId?: string;
  approvalNumber?: string;
  immoRecord?: string;
  bodySerial?: string;
  engineSerial?: string;
  manufactureDate?: string;
}

export interface EcuInfo {
  protocol: string;
  bus?: string;
  telemetryModeLabel?: string;
  vin?: string;
  calibrationId?: string;
  hardwareId?: string;
  ecuName?: string;
  ecuMeta?: EcuDetectedMeta;
  engineCode?: string;
  programDate?: string;
  passport1A80?: Kwp1A80Passport;
  recorder?: Recorder2105Data;
  catalystWear?: CatalystWearInfo;
  m86ExtraDids?: Record<string, string | number | boolean>;
  emsConfigFlags?: Array<{ label: string; value: string }>;
  supportedPidCount?: number;
  obdOnUdsActive?: boolean;
  fuelCalcMethod?: FuelCalcMethod;
  multiPidActive?: boolean;
  canSuffixActive?: boolean;
  discoveredEcus?: DiscoveredEcu[];
  adapter?: AdapterDiagnosticsSummary | null;
}

export interface FreezeFrameResult {
  dtc: string | null;
  params: Record<string, string>;
}

export interface ReadinessMonitor {
  id: string;
  name: string;
  supported: boolean;
  ready: boolean;
  statusText: string;
}

export interface ReadinessResult {
  milOn: boolean;
  dtcCount: number;
  ignitionType: string;
  isDiesel: boolean;
  monitors: ReadinessMonitor[];
}

export interface Mode06TestResult {
  mid: string;
  tid: string;
  uasid: string;
  midName: string;
  tidName: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  passed: boolean;
}

export interface ActuatorDef {
  id: string;
  duration: number;
  name: string;
}

export type ObdPidPredicate = (hasPid: (pidHex: string) => boolean) => boolean;

export interface SensorOscConfig {
  channelId: string;
  shortTitle: string;
  color: string;
  min: number;
  max: number;
  refLine: number;
  refLabel: string;
  obdExtended?: boolean;
  extract?: (data: Partial<TelemetryData> & Record<string, unknown>) => number | null | undefined;
}

export interface OscChannelDefinition {
  id: string;
  title: string;
  shortTitle: string;
  unit: string;
  decimals: number;
  color: string;
  min: number;
  max: number;
  refLine: number;
  refLabel: string;
  obdExtended?: boolean;
  groups: ProfileGroup[];
  obdCheck?: ObdPidPredicate;
  extract: (data: Partial<TelemetryData> & Record<string, unknown>) => number | null | undefined;
}

export interface SensorDefinition {
  id: string;
  field?: string;
  targetField?: string;
  widgetId?: string;
  title: string;
  shortTitle?: string;
  desc?: string;
  unit: string;
  decimals: number;
  valueMap?: PidValueMap | null;
  category: SensorCategory;
  groups?: readonly ProfileGroup[];
  obdPid?: string;
  pidHex?: string;
  obdCheck?: ObdPidPredicate;
  osc?: SensorOscConfig;
  csvHeader?: string;
  csvExtraObd?: boolean;
  isCustom?: boolean;
}

export interface CsvExtraColumnDef {
  key: string;
  title: string;
  isCustom: boolean;
}
