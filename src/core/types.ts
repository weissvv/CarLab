/**
 * Базовые доменные типы протокольного слоя CarLab (0 зависимостей от DOM, UI и Capacitor).
 */

export type ProtocolType = 'm73' | 'vaz_ext' | 'mikas_kwp' | 'obd2' | 'vag_tp20';
export type ProfileCategory = 'vaz' | 'gaz' | 'foreign' | 'vag';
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

export interface ElmStateSummary {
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
  kwpBaudRate?: '10400' | '9600' | '4800' | null;
  unexpectedResetCount: number;
  badElmErrors: number;
  lostCanMultiframeCount?: number;
  noFinishCharErrors?: number;
  wrongNewLineErrors?: number;
  failedCriticalAtCmds?: string[];
}

export interface ElmCommandUpdateResult {
  unexpectedReset: boolean;
  unsupported?: boolean;
}

export interface ElmStateProtocolLike {
  chipType?: ElmChipType;
  elmVersion?: string;
  elmVersionNumber?: number | null;
  supportsST?: boolean;
  supportsVT?: boolean;
  stnRxSeg?: boolean;
  stnTxSeg?: boolean;
  unexpectedResetCount?: number;
  badElmErrors?: number;
  lostCanMultiframeCount?: number;
  noFinishCharErrors?: number;
  wrongNewLineErrors?: number;
  unsupportedAtCmds?: Set<string>;
  failedCriticalAtCmds?: Set<string>;
  shouldSkipAtFi?(): boolean;
  recordMultiframeLoss?(count?: number): void;
  recordResponseQuality?(rawResp: string): void;
  reset(clearIdentity?: boolean): void;
  resetBusState(): void;
  updateFromCommand(cmd: string, resp: string): ElmCommandUpdateResult | unknown;
  isAlreadySet(cmd: string): boolean;
  sendIfChanged(elm: ElmTransportLike, cmd: string, timeoutMs?: number): Promise<string>;
  detectAdapterCapabilities(elm: ElmTransportLike): Promise<ElmStateSummary>;
  configureFlowControl(
    elm: ElmTransportLike,
    txHeader: string,
    rxHeader: string,
    fcData?: string
  ): Promise<boolean>;
  getSummary(): ElmStateSummary;
}

export interface ElmTransportLike {
  isConnected: boolean;
  state?: ElmStateProtocolLike | null;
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
}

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

export interface DtcCode {
  code: string;
  desc: string;
  statusByte: number;
  isActive: boolean;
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

export interface ObdbBitFormat {
  bix: number;
  len: number;
  mul: number;
  div: number;
  add: number;
  sign: boolean;
  endian: 'big' | 'little';
}

export interface CustomPidDef {
  id: string;
  title: string;
  name?: string;
  shortTitle?: string;
  cmd: string;
  header?: string;
  rxFilter?: string;
  formula?: string | null;
  fmt?: ObdbBitFormat | null;
  unit?: string;
  decimals?: number;
  priority?: number;
  targetField?: string | null;
  responsePrefix?: string | null;
  supported?: boolean;
}

export interface UdsEcuTarget {
  tx: string;
  rx: string;
  name: string;
}

export interface VehicleProfile {
  id: string;
  name: string;
  shortBadge?: string;
  category?: ProfileCategory;
  group?: string;
  recommended?: boolean;
  description?: string;
  protocolType: ProtocolType;
  ecuFamily?: string;
  protocolCode?: string;
  defaultHeader?: string;
  moduleAddr?: number;
  useObd2?: boolean;
  enableUdsScan?: boolean;
  autoTestCustomPids?: boolean;
  initSequence?: string[];
  udsEcus?: UdsEcuTarget[];
  customPids?: CustomPidDef[];
  engineDisplacementL?: number;
  volumetricEfficiency?: number;
  builtin?: boolean;
}

export interface Recorder2105Data {
  vin: string;
  engineCode: string;
  firmwareId: string;
  programDate: string;
  totalMileageKm: number | null;
  totalFuelLiters: number | null;
  totalEngineTimeMin: number | null;
  overheatTimeMin: number | null;
  knockTimeMin: number | null;
  overRevCount: number | null;
  engineStartsCount: number | null;
  milTimeMin: number | null;
  misfireTimeMin: number | null;
  o2FaultTimeMin: number | null;
  auxFaultTimeMin: number | null;
  batteryDisconnects: number | null;
  highRpmTimeMin: number | null;
  fullLoadTimeMin: number | null;
  criticalOverheatMin: number | null;
  criticalMisfireMin: number | null;
  recorderActive: boolean | null;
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
  brand: 'vaz' | 'gaz' | 'uaz' | 'zaz';
  name: string;
  bus: 'KLINE' | 'CAN' | 'CAN_OR_KLINE' | 'KLINE_9600_RAW';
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

export interface EcuInfo {
  protocol: string;
  bus?: string;
  vin?: string;
  calibrationId?: string;
  hardwareId?: string;
  ecuName?: string;
  ecuMeta?: EcuDetectedMeta;
  engineCode?: string;
  programDate?: string;
  recorder?: Recorder2105Data;
  catalystWear?: CatalystWearInfo;
  m86ExtraDids?: Record<string, string | number | boolean>;
  supportedPidCount?: number;
  multiPidActive?: boolean;
  canSuffixActive?: boolean;
  discoveredEcus?: DiscoveredEcu[];
  adapter?: ElmStateSummary | null;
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
