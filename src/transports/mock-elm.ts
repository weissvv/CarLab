/**
 * Переиспользуемый виртуальный адаптер ELM327 (M73 KWP2000 + OBD-II CAN/ISO-TP).
 * Пригоден для модульных/интеграционных тестов и локальной отладки без автомобиля.
 * Поддерживает кадры M73 (2101, 2103, 2105, 1800FF00), OBD-II (0100, Mode 01/03/04/07/09),
 * а также инъекцию сценариев таймаутов, разрыва связи и ответов 7F .. 78 (Response Pending).
 */

import { RESPONSE_PENDING_STATUS_TEXT, RESPONSE_PENDING_TIMEOUT_MS } from './pending78';
import type { ElmStatusHandler } from './types';

export type MockElmProfile = 'm73' | 'obd2' | 'auto';
export type MockElmBusFormat = 'kline' | 'can11';

export interface MockElmStateLike {
  reset(clearIdentity?: boolean): void;
  resetBusState?(): void;
  updateFromCommand(cmd: string, resp: string): unknown;
}

export interface MockElmDevice {
  id: string;
  name: string;
  transport: 'mock';
  gatt: { connected: boolean };
}

export interface MockElmSentCommand {
  cmd: string;
  normalized: string;
  timeoutMs: number;
  timestamp: number;
}

export interface MockElmLogEntry {
  type: string;
  msg: string;
  meta: Record<string, unknown> | null;
}

export interface MockM73Telemetry {
  temp: number;
  intakeTemp: number;
  voltage: number;
  speed: number;
  throttle: number;
  rpm: number;
  maf: number;
  spark: number;
  injTime: number;
  iacSteps: number;
  misfires: {
    cyl1: number;
    cyl2: number;
    cyl3: number;
    cyl4: number;
  };
  flags: {
    idle: boolean;
    lambda: boolean;
  };
}

export interface MockM73Adc {
  maf: number;
  tps: number;
}

export interface MockM73Recorder {
  vin: string;
  engineCode: string;
  firmwareId: string;
  prodDate: string;
  totalMileageKm: number;
  totalFuelLiters: number;
  totalEngineTimeMin: number;
  overheatTimeSec: number;
  knockTimeMin: number;
  overRevCount: number;
  engineStartsCount: number;
  milTimeMin: number | null;
  recorderActive: boolean;
}

export interface MockM73Dtc {
  code: string;
  statusByte?: number;
}

export interface MockObd2Telemetry {
  rpm: number;
  speed: number;
  temp: number;
  intakeTemp: number;
  mapKpa: number;
  throttle: number;
  mafGs: number;
  spark: number;
  loadPct: number;
  stftPct: number;
  ltftPct: number;
  voltage: number;
}

export type MockElmFaultSpec =
  | { type: 'response'; response: string }
  | { type: 'timeout'; partial?: string; message?: string }
  | {
      type: 'pending78';
      serviceHex?: string;
      finalResponse?: string;
      busFormat?: MockElmBusFormat;
      ecuHeader?: string;
      standalone?: boolean;
      delayMs?: number;
      disconnectDuringWait?: boolean;
    }
  | { type: 'disconnect'; message?: string }
  | { type: 'error'; message: string };

export type MockElmCustomHandler = (
  cmd: string,
  normalizedCmd: string,
  timeoutMs: number,
  callIndex: number
) =>
  | string
  | MockElmFaultSpec
  | null
  | undefined
  | Promise<string | MockElmFaultSpec | null | undefined>;

export interface MockElmOptions {
  profile?: MockElmProfile;
  connected?: boolean;
  adapterId?: string;
  deviceId?: string;
  deviceName?: string;
  ecuHeader?: string;
  latencyMs?: number;
  vin?: string;
  m73?: Partial<MockM73Telemetry>;
  m73Adc?: Partial<MockM73Adc>;
  m73Recorder?: Partial<MockM73Recorder>;
  m73Dtcs?: MockM73Dtc[];
  obd2?: Partial<MockObd2Telemetry>;
  obd2Dtcs?: string[];
  obd2PendingDtcs?: string[];
  obd2Supported0100Hex?: string;
  obd2Supported0120Hex?: string;
  obd2MultiPid?: boolean;
  state?: MockElmStateLike | null;
  handler?: MockElmCustomHandler | null;
}

const DEFAULT_M73_TELEMETRY: MockM73Telemetry = {
  temp: 90,
  intakeTemp: 24,
  voltage: 14.02,
  speed: 60,
  throttle: 20,
  rpm: 840,
  maf: 10,
  spark: 12,
  injTime: 3,
  iacSteps: 45,
  misfires: { cyl1: 3, cyl2: 2, cyl3: 5, cyl4: 1 },
  flags: { idle: true, lambda: true }
};

const DEFAULT_M73_ADC: MockM73Adc = {
  maf: 1.001,
  tps: 0.5
};

const DEFAULT_M73_RECORDER: MockM73Recorder = {
  vin: 'XTA21703090123456',
  engineCode: '21126',
  firmwareId: 'A373DB0',
  prodDate: '2009-05',
  totalMileageKm: 123456.7,
  totalFuelLiters: 9876.54,
  totalEngineTimeMin: 4200,
  overheatTimeSec: 12,
  knockTimeMin: 35,
  overRevCount: 4,
  engineStartsCount: 5120,
  milTimeMin: null,
  recorderActive: true
};

const DEFAULT_OBD2_TELEMETRY: MockObd2Telemetry = {
  rpm: 900,
  speed: 80,
  temp: 90,
  intakeTemp: 24,
  mapKpa: 150,
  throttle: 20,
  mafGs: 10.0,
  spark: 16,
  loadPct: 50.2,
  stftPct: 3.13,
  ltftPct: -3.13,
  voltage: 14.2
};

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function clampU16(value: number): number {
  return Math.max(0, Math.min(0xffff, Math.round(value)));
}

function toHexByte(value: number): string {
  return (value & 0xff).toString(16).padStart(2, '0').toUpperCase();
}

function bytesToHex(bytes: readonly number[] | Uint8Array, spaced = false): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    parts.push(toHexByte(bytes[i]));
  }
  return spaced ? parts.join(' ') : parts.join('');
}

function writeAscii(buf: Uint8Array, offset: number, text: string, maxLen: number): void {
  const padded = text.padEnd(maxLen, ' ').slice(0, maxLen);
  for (let i = 0; i < padded.length; i++) {
    buf[offset + i] = padded.charCodeAt(i) & 0xff;
  }
}

function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  const v = Math.max(0, Math.round(value)) >>> 0;
  buf[offset] = v & 0xff;
  buf[offset + 1] = (v >>> 8) & 0xff;
  buf[offset + 2] = (v >>> 16) & 0xff;
  buf[offset + 3] = (v >>> 24) & 0xff;
}

function writeU16LE(buf: Uint8Array, offset: number, value: number): void {
  const v = clampU16(value);
  buf[offset] = v & 0xff;
  buf[offset + 1] = (v >>> 8) & 0xff;
}

function encodeDtcPair(code: string): [number, number] {
  const clean = code.trim().toUpperCase();
  const match = clean.match(/^([PCBU])([0-3])([0-9A-F])([0-9A-F]{2})$/);
  if (!match) {
    return [0x00, 0x00];
  }
  const sysMap: Record<string, number> = { P: 0, C: 1, B: 2, U: 3 };
  const b0 =
    ((sysMap[match[1]] & 0x03) << 6) |
    ((Number.parseInt(match[2], 10) & 0x03) << 4) |
    (Number.parseInt(match[3], 16) & 0x0f);
  const b1 = Number.parseInt(match[4], 16) & 0xff;
  return [b0, b1];
}

export function normalizeElmCommand(cmd: string): string {
  return String(cmd || '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

/**
 * Генерация 74-байтного кадра M73 `61 01 ...` (2 байта заголовка + 72 байта данных).
 */
export function buildM73Frame2101(overrides: Partial<MockM73Telemetry> = {}): string {
  const data: MockM73Telemetry = {
    ...DEFAULT_M73_TELEMETRY,
    ...overrides,
    misfires: { ...DEFAULT_M73_TELEMETRY.misfires, ...overrides.misfires },
    flags: { ...DEFAULT_M73_TELEMETRY.flags, ...overrides.flags }
  };

  const payload = new Array<number>(72).fill(0);
  payload[2] = clampByte((data.temp + 48) / 0.75);
  payload[3] = clampByte((data.intakeTemp + 48) / 0.75);
  payload[4] = clampByte(data.voltage / 0.073765);
  payload[5] = clampByte(data.speed / 1.25);
  payload[6] = clampByte((data.throttle * 255) / 100);
  payload[7] = clampByte(data.rpm / 40);

  const mafRaw = clampU16(data.maf * 10);
  payload[8] = (mafRaw >>> 8) & 0xff;
  payload[9] = mafRaw & 0xff;

  payload[10] = clampByte(data.spark / 0.75);

  const injRaw = clampU16(data.injTime * 75);
  payload[16] = (injRaw >>> 8) & 0xff;
  payload[17] = injRaw & 0xff;

  payload[19] = clampByte(data.iacSteps);

  const c1 = clampU16(data.misfires.cyl1);
  const c2 = clampU16(data.misfires.cyl2);
  const c3 = clampU16(data.misfires.cyl3);
  const c4 = clampU16(data.misfires.cyl4);
  payload[36] = (c1 >>> 8) & 0xff;
  payload[37] = c1 & 0xff;
  payload[38] = (c3 >>> 8) & 0xff;
  payload[39] = c3 & 0xff;
  payload[40] = (c4 >>> 8) & 0xff;
  payload[41] = c4 & 0xff;
  payload[42] = (c2 >>> 8) & 0xff;
  payload[43] = c2 & 0xff;

  payload[62] = data.flags.idle ? 0x01 : 0x00;
  payload[63] = data.flags.lambda ? 0x08 : 0x00;

  return bytesToHex([0x61, 0x01, ...payload]);
}

/**
 * Генерация 22-байтного кадра M73 АЦП `61 03 ...`.
 */
export function buildM73Frame2103(overrides: Partial<MockM73Adc> = {}): string {
  const adc: MockM73Adc = { ...DEFAULT_M73_ADC, ...overrides };
  const bytes = new Array<number>(22).fill(0);
  bytes[0] = 0x61;
  bytes[1] = 0x03;

  const mafRaw = clampU16((adc.maf * 256) / 1.25);
  bytes[5] = (mafRaw >>> 8) & 0xff;
  bytes[6] = mafRaw & 0xff;

  const tpsRaw = clampU16((adc.tps * 16384) / 1.25);
  bytes[7] = (tpsRaw >>> 8) & 0xff;
  bytes[8] = tpsRaw & 0xff;

  return bytesToHex(bytes);
}

/**
 * Генерация 82-байтного кадра сервисного регистратора M73 `61 05 ...`.
 */
export function buildM73Frame2105(overrides: Partial<MockM73Recorder> = {}): string {
  const rec: MockM73Recorder = { ...DEFAULT_M73_RECORDER, ...overrides };
  const buf = new Uint8Array(82);
  buf[0] = 0x61;
  buf[1] = 0x05;

  writeAscii(buf, 2, rec.vin, 17);
  writeAscii(buf, 19, rec.engineCode, 10);
  writeAscii(buf, 29, rec.firmwareId, 7);
  writeAscii(buf, 36, rec.prodDate, 7);

  writeU32LE(buf, 43, Math.round(rec.totalMileageKm * 10));
  writeU32LE(buf, 47, Math.round(rec.totalFuelLiters * 100));
  writeU32LE(buf, 51, rec.totalEngineTimeMin);
  writeU16LE(buf, 55, rec.overheatTimeSec);
  writeU16LE(buf, 57, rec.knockTimeMin);
  writeU16LE(buf, 59, rec.overRevCount);
  writeU16LE(buf, 61, rec.engineStartsCount);

  if (rec.milTimeMin === null) {
    buf[63] = 0xff;
    buf[64] = 0xff;
  } else {
    writeU16LE(buf, 63, rec.milTimeMin);
  }

  buf[81] = rec.recorderActive ? 0x01 : 0x00;
  return bytesToHex(buf);
}

/**
 * Генерация ответа KWP2000 `58 <count> <hi> <lo> <status>...` на запрос `1800FF00`.
 */
export function buildM73DtcResponse(dtcs: readonly MockM73Dtc[] = []): string {
  const bytes: number[] = [0x58, dtcs.length & 0xff];
  for (const item of dtcs) {
    const [b0, b1] = encodeDtcPair(item.code);
    bytes.push(b0, b1, (item.statusByte ?? 0x60) & 0xff);
  }
  return bytesToHex(bytes, true);
}

/**
 * Оборачивает ответ ведущим кадром `7F <service> 78` (Response Pending) для K-Line или CAN 11-bit.
 */
export function wrapWithPending78(
  serviceHex: string,
  finalResponse: string,
  options: { busFormat?: MockElmBusFormat; ecuHeader?: string } = {}
): string {
  const svc = normalizeElmCommand(serviceHex).slice(0, 2).padStart(2, '0');
  const busFormat = options.busFormat ?? 'kline';
  const pendingLine =
    busFormat === 'can11' ? `${options.ecuHeader ?? '7E8'} 03 7F ${svc} 78` : `7F ${svc} 78`;
  return finalResponse ? `${pendingLine}\r\n${finalResponse}` : pendingLine;
}

/**
 * Генерация CAN 11-bit многокадрового ISO-TP ответа `09 02` (VIN, 17 символов).
 */
export function buildObd2VinResponse(
  vin = 'WVWZZZ1KZ9W123456',
  options: { pending78?: boolean; ecuHeader?: string } = {}
): string {
  const header = options.ecuHeader ?? '7E8';
  const cleanVin = vin.trim().toUpperCase().padEnd(17, '0').slice(0, 17);
  const payload: number[] = [0x49, 0x02, 0x01];
  for (let i = 0; i < cleanVin.length; i++) {
    payload.push(cleanVin.charCodeAt(i) & 0xff);
  }
  // ISO-TP: FF (6 bytes payload) + CF1 (7 bytes) + CF2 (7 bytes) = 20 bytes (0x14)
  const ff = [0x10, payload.length & 0xff, ...payload.slice(0, 6)];
  const cf1 = [0x21, ...payload.slice(6, 13)];
  const cf2 = [0x22, ...payload.slice(13, 20)];
  while (cf2.length < 8) cf2.push(0x00);

  const body = [
    `${header} ${bytesToHex(ff, true)}`,
    `${header} ${bytesToHex(cf1, true)}`,
    `${header} ${bytesToHex(cf2, true)}`
  ].join('\r\n');

  if (options.pending78) {
    return wrapWithPending78('09', body, { busFormat: 'can11', ecuHeader: header });
  }
  return body;
}

function encodeObd2PidBytes(pidHex: string, data: MockObd2Telemetry): number[] | null {
  switch (pidHex) {
    case '01':
      return [0x01, 0x00, 0x07, 0x65, 0x00];
    case '04':
      return [0x04, clampByte((data.loadPct * 255) / 100)];
    case '05':
      return [0x05, clampByte(data.temp + 40)];
    case '06':
      return [0x06, clampByte(((data.stftPct + 100) * 128) / 100)];
    case '07':
      return [0x07, clampByte(((data.ltftPct + 100) * 128) / 100)];
    case '0B':
      return [0x0b, clampByte(data.mapKpa)];
    case '0C': {
      const raw = clampU16(data.rpm * 4);
      return [0x0c, (raw >>> 8) & 0xff, raw & 0xff];
    }
    case '0D':
      return [0x0d, clampByte(data.speed)];
    case '0E':
      return [0x0e, clampByte((data.spark + 64) * 2)];
    case '0F':
      return [0x0f, clampByte(data.intakeTemp + 40)];
    case '10': {
      const raw = clampU16(data.mafGs * 100);
      return [0x10, (raw >>> 8) & 0xff, raw & 0xff];
    }
    case '11':
      return [0x11, clampByte((data.throttle * 255) / 100)];
    default:
      return null;
  }
}

/**
 * Генерация CAN 11-bit ответа OBD-II Mode 01 (одиночный PID или Multi-PID).
 */
export function buildObd2Mode01Response(
  pidHex: string,
  telemetry: Partial<MockObd2Telemetry> = {},
  options: { ecuHeader?: string; supported0100Hex?: string; supported0120Hex?: string } = {}
): string | null {
  const header = options.ecuHeader ?? '7E8';
  const clean = normalizeElmCommand(pidHex);
  if (clean === '00') {
    const mask = (options.supported0100Hex ?? 'BE 3F A8 10').trim();
    return `${header} 06 41 00 ${mask}`;
  }
  if (clean === '20') {
    const mask = (options.supported0120Hex ?? '80 00 00 00').trim();
    return `${header} 06 41 20 ${mask}`;
  }

  const data: MockObd2Telemetry = { ...DEFAULT_OBD2_TELEMETRY, ...telemetry };
  const pids: string[] = [];
  for (let i = 0; i + 2 <= clean.length; i += 2) {
    pids.push(clean.slice(i, i + 2));
  }
  if (pids.length === 0) return null;

  const payload: number[] = [0x41];
  for (const pid of pids) {
    const encoded = encodeObd2PidBytes(pid, data);
    if (!encoded) return null;
    payload.push(...encoded);
  }

  if (payload.length <= 7) {
    return `${header} ${toHexByte(payload.length)} ${bytesToHex(payload, true)}`;
  }

  // ISO-TP multi-frame для Multi-PID > 7 байт
  const lines: string[] = [];
  const ff = [0x10, payload.length & 0xff, ...payload.slice(0, 6)];
  lines.push(`${header} ${bytesToHex(ff, true)}`);
  let seq = 1;
  for (let offset = 6; offset < payload.length; offset += 7) {
    const chunk = payload.slice(offset, offset + 7);
    const frame = [0x20 | (seq & 0x0f), ...chunk];
    lines.push(`${header} ${bytesToHex(frame, true)}`);
    seq += 1;
  }
  return lines.join('\r\n');
}

/**
 * Генерация CAN 11-bit ответа OBD-II Mode 03/07 (DTC).
 */
export function buildObd2Mode03Response(
  dtcs: readonly string[] = [],
  options: { serviceRespByte?: number; ecuHeader?: string } = {}
): string {
  const header = options.ecuHeader ?? '7E8';
  const respByte = options.serviceRespByte ?? 0x43;
  if (dtcs.length === 0) {
    return `${header} 02 ${toHexByte(respByte)} 00`;
  }
  const payload: number[] = [respByte, dtcs.length & 0xff];
  for (const code of dtcs) {
    const [b0, b1] = encodeDtcPair(code);
    payload.push(b0, b1);
  }
  if (payload.length <= 7) {
    return `${header} ${toHexByte(payload.length)} ${bytesToHex(payload, true)}`;
  }
  const lines: string[] = [];
  lines.push(
    `${header} ${bytesToHex([0x10, payload.length & 0xff, ...payload.slice(0, 6)], true)}`
  );
  let seq = 1;
  for (let offset = 6; offset < payload.length; offset += 7) {
    lines.push(
      `${header} ${bytesToHex([0x20 | (seq & 0x0f), ...payload.slice(offset, offset + 7)], true)}`
    );
    seq += 1;
  }
  return lines.join('\r\n');
}

export class MockElm327Adapter {
  isConnected: boolean;
  device: MockElmDevice | null;
  transportType: 'mock' = 'mock';
  onLog: ((type: string, msg: string, meta?: Record<string, unknown> | null) => void) | null = null;
  onStatus: ElmStatusHandler | null = null;
  onDisconnect: (() => void) | null = null;
  consecutiveZeroRxTimeouts = 0;
  interCommandDelayMs = 0;
  private _lastCmdCompletedAt = 0;
  state: MockElmStateLike | null;
  readonly sent: MockElmSentCommand[] = [];
  readonly logs: MockElmLogEntry[] = [];

  private _profile: MockElmProfile;
  private _adapterId: string;
  private _ecuHeader: string;
  private _latencyMs: number;
  private _vin: string;
  private _m73Telemetry: MockM73Telemetry;
  private _m73Adc: MockM73Adc;
  private _m73Recorder: MockM73Recorder;
  private _m73Dtcs: MockM73Dtc[];
  private _obd2Telemetry: MockObd2Telemetry;
  private _obd2Dtcs: string[];
  private _obd2PendingDtcs: string[];
  private _obd2Supported0100Hex: string;
  private _obd2Supported0120Hex: string;
  private _obd2MultiPid: boolean;
  private _activeProtocolCode: string;
  private _handler: MockElmCustomHandler | null;
  private _queues = new Map<string, MockElmFaultSpec[]>();

  constructor(options: MockElmOptions = {}) {
    this._profile = options.profile ?? 'auto';
    this.isConnected = options.connected ?? true;
    this._adapterId = options.adapterId ?? 'ELM327 v1.5';
    this._ecuHeader = options.ecuHeader ?? '7E8';
    this._latencyMs = Math.max(0, options.latencyMs ?? 0);
    this._vin = options.vin ?? 'WVWZZZ1KZ9W123456';
    this._m73Telemetry = {
      ...DEFAULT_M73_TELEMETRY,
      ...options.m73,
      misfires: { ...DEFAULT_M73_TELEMETRY.misfires, ...options.m73?.misfires },
      flags: { ...DEFAULT_M73_TELEMETRY.flags, ...options.m73?.flags }
    };
    this._m73Adc = { ...DEFAULT_M73_ADC, ...options.m73Adc };
    this._m73Recorder = { ...DEFAULT_M73_RECORDER, ...options.m73Recorder };
    this._m73Dtcs = options.m73Dtcs ? options.m73Dtcs.map((d) => ({ ...d })) : [];
    this._obd2Telemetry = { ...DEFAULT_OBD2_TELEMETRY, ...options.obd2 };
    this._obd2Dtcs = options.obd2Dtcs ? [...options.obd2Dtcs] : ['P0171'];
    this._obd2PendingDtcs = options.obd2PendingDtcs ? [...options.obd2PendingDtcs] : [];
    this._obd2Supported0100Hex = options.obd2Supported0100Hex ?? 'BE 3F A8 10';
    this._obd2Supported0120Hex = options.obd2Supported0120Hex ?? '80 00 00 00';
    this._obd2MultiPid = options.obd2MultiPid ?? true;
    this._activeProtocolCode = this._profile === 'm73' ? '5' : '6';
    this._handler = options.handler ?? null;
    this.state = options.state ?? null;

    this.device = {
      id: options.deviceId ?? 'mock-elm-001',
      name: options.deviceName ?? 'Mock ELM327',
      transport: 'mock',
      gatt: { connected: this.isConnected }
    };
  }

  log(type: string, msg: string, meta: Record<string, unknown> | null = null): void {
    this.logs.push({ type, msg, meta });
    if (this.onLog) {
      this.onLog(type, msg, meta);
    }
  }

  setProfile(profile: MockElmProfile): void {
    this._profile = profile;
    if (profile === 'm73') this._activeProtocolCode = '5';
    else if (profile === 'obd2') this._activeProtocolCode = '6';
  }

  setHandler(handler: MockElmCustomHandler | null): void {
    this._handler = handler;
  }

  updateM73Telemetry(patch: Partial<MockM73Telemetry>): void {
    this._m73Telemetry = {
      ...this._m73Telemetry,
      ...patch,
      misfires: { ...this._m73Telemetry.misfires, ...patch.misfires },
      flags: { ...this._m73Telemetry.flags, ...patch.flags }
    };
  }

  updateObd2Telemetry(patch: Partial<MockObd2Telemetry>): void {
    this._obd2Telemetry = { ...this._obd2Telemetry, ...patch };
  }

  setM73Dtcs(dtcs: readonly MockM73Dtc[]): void {
    this._m73Dtcs = dtcs.map((d) => ({ ...d }));
  }

  setObd2Dtcs(dtcs: readonly string[], pendingDtcs?: readonly string[]): void {
    this._obd2Dtcs = [...dtcs];
    if (pendingDtcs) {
      this._obd2PendingDtcs = [...pendingDtcs];
    }
  }

  enqueueResponse(cmdPattern: string, ...entries: Array<string | MockElmFaultSpec>): void {
    const key = cmdPattern === '*' ? '*' : normalizeElmCommand(cmdPattern);
    const list = this._queues.get(key) ?? [];
    for (const entry of entries) {
      list.push(typeof entry === 'string' ? { type: 'response', response: entry } : entry);
    }
    this._queues.set(key, list);
  }

  queueTimeout(cmdPattern: string, partial = '', count = 1): void {
    const entries: MockElmFaultSpec[] = [];
    for (let i = 0; i < count; i++) {
      entries.push({ type: 'timeout', partial });
    }
    this.enqueueResponse(cmdPattern, ...entries);
  }

  queuePending78(
    cmdPattern: string,
    options: {
      serviceHex?: string;
      finalResponse?: string;
      busFormat?: MockElmBusFormat;
      ecuHeader?: string;
      standalone?: boolean;
      delayMs?: number;
      disconnectDuringWait?: boolean;
    } = {}
  ): void {
    this.enqueueResponse(cmdPattern, {
      type: 'pending78',
      serviceHex: options.serviceHex,
      finalResponse: options.finalResponse,
      busFormat: options.busFormat,
      ecuHeader: options.ecuHeader,
      standalone: options.standalone,
      delayMs: options.delayMs,
      disconnectDuringWait: options.disconnectDuringWait
    });
  }

  reset(): void {
    this.sent.length = 0;
    this.logs.length = 0;
    this._queues.clear();
    this.consecutiveZeroRxTimeouts = 0;
    if (this.state) {
      this.state.reset(true);
    }
  }

  async requestAndConnect(): Promise<void> {
    this.isConnected = true;
    this.consecutiveZeroRxTimeouts = 0;
    if (this.device) {
      this.device.gatt.connected = true;
    }
    if (this.state) {
      this.state.reset(true);
    }
    this.log('info', `Подключено к виртуальному адаптеру "${this.device?.name ?? 'Mock ELM327'}"`);
  }

  async silentReconnect(): Promise<boolean> {
    await this.requestAndConnect();
    return true;
  }

  simulateDisconnect(): void {
    this.isConnected = false;
    this.consecutiveZeroRxTimeouts = 0;
    if (this.device) {
      this.device.gatt.connected = false;
    }
    if (this.state) {
      this.state.reset(true);
    }
    this.log('err', 'Связь с виртуальным адаптером разорвана');
    if (this.onDisconnect) {
      this.onDisconnect();
    }
  }

  async disconnect(): Promise<void> {
    this.isConnected = false;
    this.consecutiveZeroRxTimeouts = 0;
    if (this.device) {
      this.device.gatt.connected = false;
    }
    if (this.state) {
      this.state.reset(true);
    }
    this.log('info', 'Отключено от виртуального адаптера ELM327');
  }

  private _shiftQueuedSpec(norm: string): MockElmFaultSpec | null {
    const exact = this._queues.get(norm);
    if (exact && exact.length > 0) {
      return exact.shift() ?? null;
    }
    const wildcard = this._queues.get('*');
    if (wildcard && wildcard.length > 0) {
      return wildcard.shift() ?? null;
    }
    return null;
  }

  private _resolveBuiltInResponse(norm: string): string {
    // 1. Стандартные AT/ST/VT команды ELM327
    if (norm === 'ATZ' || norm === 'ATWS') {
      this._activeProtocolCode = this._profile === 'm73' ? '5' : '6';
      return this._adapterId;
    }
    if (norm === 'ATI') return this._adapterId;
    if (norm === 'STI' || norm === 'VTI') return '?';
    if (norm === 'ATRV') {
      const v = this._profile === 'm73' ? this._m73Telemetry.voltage : this._obd2Telemetry.voltage;
      return `${v.toFixed(1)}V`;
    }
    if (norm === 'ATDPN') return `A${this._activeProtocolCode}`;
    if (norm === 'ATFI' || norm === 'ATSI') return 'BUS INIT: OK';
    if (norm === 'ATMA' || norm === '') return 'STOPPED';
    if (/^ATSP[A0-9A-C]{1,2}$/.test(norm)) {
      this._activeProtocolCode = norm.slice(4);
      return 'OK';
    }
    if (norm.startsWith('AT')) {
      return 'OK';
    }

    // 2. Команды KWP2000 M73
    if (norm === '81') return 'C1 E9 8F';
    if (norm === '82') return 'C2';
    if (norm === '2101') return buildM73Frame2101(this._m73Telemetry);
    if (norm === '2103') return buildM73Frame2103(this._m73Adc);
    if (norm === '2105') return buildM73Frame2105(this._m73Recorder);
    if (norm === '1800FF00') return buildM73DtcResponse(this._m73Dtcs);
    if (norm === '14FF00') {
      this._m73Dtcs = [];
      return '54 FF 00';
    }
    if (norm === '1101') return '51 01';
    if (norm === '1190') return '51 90';
    if (norm === '3E' || norm === '3E01') return '7E';
    if (norm === '1A80') return '5A8032313132362D313431313032302D3131';
    if (norm === '304101') return '70 41 01 2A';
    if (norm === '304201') return '70 42 01 54';
    if (norm === '304301') return '70 43 01 00';
    if (norm.startsWith('30') && norm.length >= 4) {
      return `70 ${norm.slice(2, 4)}`;
    }

    // 3. Команды OBD-II (Mode 01 / 03 / 04 / 07 / 0A / 09)
    if (norm === '0100' || norm === '0120') {
      return (
        buildObd2Mode01Response(norm.slice(2), this._obd2Telemetry, {
          ecuHeader: this._ecuHeader,
          supported0100Hex: this._obd2Supported0100Hex,
          supported0120Hex: this._obd2Supported0120Hex
        }) ?? 'NO DATA'
      );
    }
    if (norm.startsWith('01') && norm.length >= 4 && norm.length % 2 === 0) {
      if (norm.length > 4 && !this._obd2MultiPid) {
        return 'NO DATA';
      }
      return (
        buildObd2Mode01Response(norm.slice(2), this._obd2Telemetry, {
          ecuHeader: this._ecuHeader
        }) ?? 'NO DATA'
      );
    }
    if (norm === '03') {
      return buildObd2Mode03Response(this._obd2Dtcs, {
        serviceRespByte: 0x43,
        ecuHeader: this._ecuHeader
      });
    }
    if (norm === '07') {
      if (this._obd2PendingDtcs.length === 0) return 'NO DATA';
      return buildObd2Mode03Response(this._obd2PendingDtcs, {
        serviceRespByte: 0x47,
        ecuHeader: this._ecuHeader
      });
    }
    if (norm === '0A') return 'NO DATA';
    if (norm === '04') {
      this._obd2Dtcs = [];
      this._obd2PendingDtcs = [];
      return `${this._ecuHeader} 01 44`;
    }
    if (norm === '0900') return `${this._ecuHeader} 06 49 00 54 00 00 00`;
    if (norm === '0902') {
      return buildObd2VinResponse(this._vin, { ecuHeader: this._ecuHeader });
    }

    return 'NO DATA';
  }

  private async _applyFaultSpec(
    spec: MockElmFaultSpec,
    trimmed: string,
    norm: string,
    timeoutMs: number
  ): Promise<string> {
    if (spec.type === 'response') {
      return spec.response;
    }
    if (spec.type === 'timeout') {
      const partial = spec.partial ?? '';
      if (!partial) {
        this.consecutiveZeroRxTimeouts += 1;
      } else {
        this.consecutiveZeroRxTimeouts = 0;
      }
      this.log('err', `Таймаут команды ${trimmed || '<CR>'} (${timeoutMs}мс)`, {
        cmd: trimmed || '<CR>',
        timeoutMs,
        isTimeout: true
      });
      throw new Error(spec.message ?? `Timeout: ${trimmed || '<CR>'}. Ответ: ${partial}`);
    }
    if (spec.type === 'disconnect') {
      this.simulateDisconnect();
      throw new Error(spec.message ?? 'Связь с адаптером потеряна');
    }
    if (spec.type === 'error') {
      this.log('err', spec.message);
      throw new Error(spec.message);
    }
    // type === 'pending78'
    const busFormat: MockElmBusFormat =
      spec.busFormat ??
      (this._activeProtocolCode === '5' ||
      norm.startsWith('21') ||
      norm.startsWith('18') ||
      norm.startsWith('30')
        ? 'kline'
        : 'can11');
    const svc = spec.serviceHex ?? norm.slice(0, 2);
    const finalResp = spec.finalResponse ?? this._resolveBuiltInResponse(norm);
    if (spec.standalone) {
      this.log(
        'info',
        `ЭБУ принял запрос (7F ${svc.toUpperCase()} 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс...`,
        { pending78: true }
      );
      this.onStatus?.(RESPONSE_PENDING_STATUS_TEXT, 'info');
      const waitMs = Math.max(0, spec.delayMs ?? 0);
      if (waitMs > RESPONSE_PENDING_TIMEOUT_MS) {
        this.log('err', `Таймаут команды ${trimmed || '<CR>'} (${RESPONSE_PENDING_TIMEOUT_MS}мс)`, {
          cmd: trimmed || '<CR>',
          timeoutMs: RESPONSE_PENDING_TIMEOUT_MS,
          isTimeout: true
        });
        throw new Error(`Timeout: ${trimmed || '<CR>'}. Ответ: 7F ${svc.toUpperCase()} 78`);
      }
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      if (spec.disconnectDuringWait) {
        this.simulateDisconnect();
        throw new Error('Связь с адаптером потеряна');
      }
      if (!this.isConnected) {
        throw new Error('Связь с адаптером потеряна');
      }
      return finalResp;
    }
    return wrapWithPending78(svc, finalResp, {
      busFormat,
      ecuHeader: spec.ecuHeader ?? this._ecuHeader
    });
  }

  async send(command: string, timeoutMs = 1200): Promise<string> {
    if (!this.isConnected) {
      throw new Error('Адаптер не подключен');
    }

    if (this.interCommandDelayMs > 0 && this._lastCmdCompletedAt > 0) {
      const remainingDelay = this.interCommandDelayMs - (Date.now() - this._lastCmdCompletedAt);
      if (remainingDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, remainingDelay));
        if (!this.isConnected) {
          throw new Error('Связь с адаптером потеряна');
        }
      }
    }

    const trimmed = command === null || command === undefined ? '' : String(command).trim();
    const norm = normalizeElmCommand(trimmed);
    this.sent.push({ cmd: trimmed, normalized: norm, timeoutMs, timestamp: Date.now() });
    this.log('tx', trimmed || '<CR>', { timeoutMs, writeMode: 'mock' });

    if (this._latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this._latencyMs));
      if (!this.isConnected) {
        throw new Error('Связь с адаптером потеряна');
      }
    }

    const queued = this._shiftQueuedSpec(norm);
    let resp: string;

    if (queued) {
      resp = await this._applyFaultSpec(queued, trimmed, norm, timeoutMs);
    } else if (this._handler) {
      const custom = await this._handler(trimmed, norm, timeoutMs, this.sent.length);
      if (typeof custom === 'string') {
        resp = custom;
      } else if (custom && typeof custom === 'object') {
        resp = await this._applyFaultSpec(custom, trimmed, norm, timeoutMs);
      } else {
        resp = this._resolveBuiltInResponse(norm);
      }
    } else {
      resp = this._resolveBuiltInResponse(norm);
    }

    this.consecutiveZeroRxTimeouts = 0;
    this._lastCmdCompletedAt = Date.now();
    if (this.state && trimmed) {
      this.state.updateFromCommand(trimmed, resp);
    }
    this.log('rx', resp || '<пустой ответ>', { cmd: trimmed || '<CR>' });
    return resp;
  }
}

export function createMockElm(options: MockElmOptions = {}): MockElm327Adapter {
  return new MockElm327Adapter(options);
}
