/**
 * Базовый контракт диагностического протокола CarLab (`BaseProtocol`).
 * Содержит полную схему возможностей (`ProtocolCapabilities`) и фабрику пустой телеметрии.
 */

import { SensorRegistry } from '../sensors';
import type {
  DtcCode,
  EcuFlagKey,
  EcuInfo,
  ElmTransportLike,
  KlineReinitConfig,
  ProtocolCapabilities,
  TelemetryData
} from '../types';

export interface BaseProtocolOptions {
  id?: string;
  name?: string;
}

export const DEFAULT_PROTOCOL_CAPABILITIES: Readonly<ProtocolCapabilities> = Object.freeze({
  adc: false,
  actuators: false,
  regulators: false,
  resetWithInit: false,
  recorder2105: false,
  freezeFrame: false,
  readiness: false,
  mode06: false,
  canScan: false,
  obd2: false,
  udsScan: false,
  vazBodyScan: false,
  vagTp20: false
});

export function createDefaultCapabilities(
  overrides?: Partial<ProtocolCapabilities>
): ProtocolCapabilities {
  return {
    ...DEFAULT_PROTOCOL_CAPABILITIES,
    ...overrides
  };
}

export class BaseProtocol {
  elm: ElmTransportLike;
  protocolId: string;
  protocolName: string;
  isInitialized = false;
  capabilities: ProtocolCapabilities;
  sensorRegistry: SensorRegistry;
  latestData: TelemetryData;

  constructor(elm: ElmTransportLike, options: BaseProtocolOptions | null = null) {
    this.elm = elm;
    this.protocolId = options?.id || 'generic';
    this.protocolName = options?.name || 'Generic Protocol';
    this.capabilities = BaseProtocol.createDefaultCapabilities();
    this.sensorRegistry = new SensorRegistry();
    this.latestData = BaseProtocol.createEmptyData();
  }

  static createDefaultCapabilities(
    overrides?: Partial<ProtocolCapabilities>
  ): ProtocolCapabilities {
    return createDefaultCapabilities(overrides);
  }

  static createEmptyData(): TelemetryData {
    return {
      timestamp: Date.now(),
      dtcCount: 0,
      tempAtStart: 0,
      rpm: 0,
      temp: 0,
      intakeTemp: 0,
      voltage: 0,
      speed: 0,
      throttle: 0,
      maf: 0,
      spark: 0,
      sparkRetard: 0,
      frlLoad: 0,
      calcLoad: 0,
      altitudeFactor: 1.0,
      cycleAir: 0,
      airTargetIdle: 0,
      injTime: 0,
      dutyCycle: 0,
      fuelRate: 0,
      fuelInst100: 0,
      fuelAvg100: 0,
      tripDistanceKm: 0,
      tripFuelLiters: 0,
      mafEstimated: false,
      fuelCalcMethod: 'none',
      lambdaCorr: 1.0,
      targetLambda: 1.0,
      purgeRate: 0,
      multAdapt: 1.0,
      addAdapt: 0.0,
      idleTarget: 0,
      iacSteps: 0,
      idleAdapt: 0,
      idleTorqueI: 0,
      idleTorquePD: 0,
      idleRpm: 0,
      o2Volt: 0,
      o2Volt2: 0,
      o2Period: 0,
      o2_2_integralDelay: 0,
      o2_2_amplitude: 0,
      knockVolt: 0,
      unbalanceRpm: 0,
      damperAdapt: 0,
      roughRoad: 0,
      enginePower: 0,
      engineTorque: 0,
      mapKpa: 0,
      baroKpa: 101.3,
      boostKpa: 0,
      fuelLevel: 0,
      oilTemp: 0,
      ambientTemp: 0,
      catTemp1: 0,
      stft: 0,
      ltft: 0,
      fuelPressureKpa: 0,
      runTimeSec: 0,
      customSensors: {},
      misfires: { cyl1: 0, cyl2: 0, cyl3: 0, cyl4: 0, total: 0, cylSum: 0, cycle: 0 },
      timeSinceReset: 0,
      timeSinceResetHours: 0,
      ecuChecksum: 0,
      adc: {
        volt: 0,
        temp: 0,
        maf: 0,
        tps: 0,
        o2: 0,
        airTemp: null,
        o2_2: null,
        o2Resist1: null,
        roughRoad: null,
        roughRoadG: null,
        valvePurge: null,
        o2Resist2: null
      },
      readiness: { cat: false, purge: false, o2: false, o2Heater: false },
      flags: {
        idle: false,
        fullLoad: false,
        acRequest: false,
        acAllowed: false,
        fuelPump: false,
        fan1: false,
        fan2: false,
        mil: false,
        knock: false,
        chassis: false,
        startChar: false,
        lambda: false,
        fuelCut: false,
        o2Ready: false,
        baseAdapt: false,
        purgeActive: false,
        misfirePaused: false,
        roughRoadFlag: false,
        o2_2_loop: false,
        o2_2_ready: false,
        immoLearned: false,
        immoBlocked: false,
        immoCommError: false,
        brakePedal: false,
        clutchPedal: false,
        acHighPressure: false,
        damperLearned1: false,
        damperLearned2: false,
        damperLearned3: false,
        damperLearned4: false
      }
    };
  }

  async initEcu(_options?: unknown): Promise<boolean> {
    throw new Error('initEcu() не реализован');
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    return true;
  }

  async checkEcuAlive(): Promise<boolean> {
    return false;
  }

  isPureObd2(): boolean {
    return false;
  }

  isNativeKline(): boolean {
    return false;
  }

  getKeepAliveCommand(): string {
    return '3E';
  }

  getDisplayName(): string {
    return this.protocolName;
  }

  getKlineReinitConfig(): KlineReinitConfig | null {
    return null;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    return [];
  }

  async clearDtcCodes(): Promise<boolean> {
    return false;
  }

  async readEcuInfo(): Promise<EcuInfo> {
    return { protocol: this.protocolName };
  }

  async pollCycle(_activeSensorIds?: string[] | null): Promise<TelemetryData | null> {
    return this.latestData;
  }

  getExtraSupportedSensorIds(): readonly string[] {
    return [];
  }

  getExtraSupportedFlagKeys(): readonly EcuFlagKey[] {
    return [];
  }

  delay(ms: number): Promise<void> {
    return new Promise((res) => setTimeout(res, ms));
  }
}
