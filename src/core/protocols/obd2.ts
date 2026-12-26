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
  type FuelCalcSchemeSetting,
  type FuelType,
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
  ObdbBitFormat,
  ObdOnUdsMode,
  PidValueMap,
  ReadinessMonitor,
  ReadinessResult,
  SensorDefinition,
  TelemetryData,
  UdsEcuTarget,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import { sendFinalAtReset } from './kline-helpers';
import {
  MODE01_BITMASK_OFFSETS,
  MODE01_BY_HEX,
  type NumericTelemetryKey,
  STANDARD_MODE01_PIDS,
  type StandardMode01PidDef
} from './obd2-pid-catalog';

export type { NumericTelemetryKey, StandardMode01PidDef };
export { OBD2_DTC_DICTIONARY, STANDARD_MODE01_PIDS };

export interface NormalizedCustomPid {
  id: string;
  title: string;
  shortTitle: string;
  cmd: string;
  header: string;
  rxFilter: string;
  formula: string | null;
  fmt: ObdbBitFormat | null;
  unit: string;
  decimals: number;
  priority: number;
  skipCyclesTarget: number;
  targetField: string | null;
  responsePrefix: string | null;
  valueMap: PidValueMap | null;
  mode06: Mode06SensorMeta | null;
  dependencies: string[];
  isVirtual: boolean;
  maxAgeMs: number | null;
  supported: boolean;
}

export interface ObdPollRequest {
  isStandardMode01: boolean;
  pidHex: string | null;
  cmd: string;
  header: string;
  rxFilter: string;
  priority?: number;
  skipCyclesTarget?: number;
  def?: StandardMode01PidDef;
  customPid?: NormalizedCustomPid;
}

export interface ObdPollBatch {
  isMulti: boolean;
  multiKind?: 'mode01' | 'mode22';
  header: string | null;
  rxFilter: string | null;
  cmd: string;
  items: ObdPollRequest[];
}

export const UDS_DID_LENGTHS_STORAGE_KEY = 'carlab_uds_did_lengths_v1';
const LEGACY_DID_LENGTHS_STORAGE_KEY = 'carlab_obd_mode22_lengths_v1';

export interface EngineParamsInput {
  displacementL?: number;
  volumetricEfficiency?: number;
  veMap?: number[];
  fuelType?: FuelType;
  fuelCalcScheme?: FuelCalcSchemeSetting;
  cylinders?: number;
  injectorFlowCcMin?: number;
  correctionFactor?: number;
  detectFuelCut?: boolean;
}

interface IsoTpFrameEntry {
  kind: 'ELM_SEQ' | 'CAN_RAW' | 'PLAIN';
  seq?: number;
  bytes: Uint8Array;
}

interface UasidScale {
  mul: number;
  unit: string;
  signed: boolean;
  offset?: number;
}

function _round1(v: number): number {
  return (v < 0 ? -Math.round(-v * 10) : Math.round(v * 10)) / 10;
}
function _round2(v: number): number {
  return (v < 0 ? -Math.round(-v * 100) : Math.round(v * 100)) / 100;
}
function _round3(v: number): number {
  return (v < 0 ? -Math.round(-v * 1000) : Math.round(v * 1000)) / 1000;
}

function _hexToUint8(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/[^0-9A-Fa-f]/g, '');
  const len = clean.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function _bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let s = '';
  for (let i = start; i < Math.min(bytes.length, end); i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b);
  }
  return s.trim();
}

function _formatDtcBytes(b1: number, b2: number): string {
  const prefix = ['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = (b1 & 0x0f).toString(16);
  const d3 = ((b2 >> 4) & 0x0f).toString(16);
  const d4 = (b2 & 0x0f).toString(16);
  return `${prefix}${d1}${d2}${d3}${d4}`.toUpperCase();
}

function setTelemetryField(data: TelemetryData, field: string, value: number): void {
  (data as unknown as Record<string, unknown>)[field] = value;
}

// Стандартные названия протоколов ELM327 (AT DPN)
export const PROTOCOL_NAMES: Record<string, string> = {
  '1': 'SAE J1850 PWM (41.6 кбод)',
  '2': 'SAE J1850 VPW (10.4 кбод)',
  '3': 'ISO 9141-2 (5 baud init)',
  '4': 'ISO 14230-4 KWP (5 baud init)',
  '5': 'ISO 14230-4 KWP (Fast init)',
  '6': 'ISO 15765-4 CAN (11-bit, 500 кбод)',
  '7': 'ISO 15765-4 CAN (29-bit, 500 кбод)',
  '8': 'ISO 15765-4 CAN (11-bit, 250 кбод)',
  '9': 'ISO 15765-4 CAN (29-bit, 250 кбод)',
  A: 'SAE J1939 CAN (29-bit, 250 кбод)',
  B: 'USER1 CAN (11-bit, 125 кбод)',
  C: 'USER2 CAN (11-bit, 50 кбод)'
};

/**
 * Определитель формата шины ELM327 (по AT DPN и детерминированной классификации заголовков кадров).
 */
export const BusProtocolDetector = {
  parseProtocolNumber(dpnResp: string | null | undefined): string | null {
    const clean = String(dpnResp || '')
      .replace(/[\s\r\n>]/g, '')
      .toUpperCase();
    // AT DPN возвращает 'A6' (Auto + протокол 6) или '6'
    const m = clean.match(/A?([1-9A-C])$/);
    return m ? m[1] : null;
  },

  getFormatFromProtocol(protoChar: string | null | undefined): BusFormat {
    const p = String(protoChar || '').toUpperCase();
    if (p === '6' || p === '8' || p === 'B' || p === 'C') return 'CAN_11BIT';
    if (p === '7' || p === '9' || p === 'A') return 'CAN_29BIT';
    if (p === '4' || p === '5') return 'KWP';
    if (p === '3') return 'ISO9141';
    if (p === '1' || p === '2') return 'J1850';
    return 'UNKNOWN';
  },

  getProtocolName(protoChar: string | null | undefined): string {
    const p = String(protoChar || '').toUpperCase();
    return PROTOCOL_NAMES[p] || (p ? `ELM Protocol ${p}` : 'Автоопределение');
  },

  analyzeResponseFormat(rawResp: string | null | undefined): BusFormat {
    const lines = String(rawResp || '')
      .split(/[\r\n]+/)
      .map((l) => l.replace(/[^0-9A-Fa-f:]/g, '').toUpperCase())
      .filter((l) => l.length >= 6);
    if (lines.length === 0) return 'UNKNOWN';

    const counts: Record<'CAN_29BIT' | 'CAN_11BIT' | 'KWP', number> = {
      CAN_29BIT: 0,
      CAN_11BIT: 0,
      KWP: 0
    };

    for (const line of lines) {
      if (/^18D[AB][0-9A-F]{4}/.test(line)) {
        counts.CAN_29BIT += 1;
      } else if (
        /^7[E-F][0-9A-F]/.test(line) ||
        (/^[0-7][0-9A-F]{2}(?:0[1-7]|[12][0-9A-F])/.test(line) && line.length % 2 === 1)
      ) {
        counts.CAN_11BIT += 1;
      } else if (/^(?:486B|[8C][0-9A-F]F1)/.test(line)) {
        counts.KWP += 1;
      }
    }

    if (
      counts.CAN_29BIT > 0 &&
      counts.CAN_29BIT >= counts.CAN_11BIT &&
      counts.CAN_29BIT >= counts.KWP
    ) {
      return 'CAN_29BIT';
    }
    if (counts.CAN_11BIT > 0 && counts.CAN_11BIT >= counts.KWP) {
      return 'CAN_11BIT';
    }
    return counts.KWP > 0 ? 'KWP' : 'UNKNOWN';
  }
};

/**
 * Парсер ISO-TP (ISO 15765-2) и классических кадров OBD-II/KWP2000 с разделением по ECU Header.
 */
export const IsoTpParser = {
  lastWarnings: [] as string[],

  isNegativeOrEmpty(rawResp: string | null | undefined): boolean {
    const clean = String(rawResp || '')
      .replace(/[\s\r\n>]/g, '')
      .toUpperCase();
    if (!clean) return true;
    return /^(NO\s*DATA|NODATA|ERROR|UNABLETOCONNECT|CANERROR|BUSERROR|BUSBUSY|STOPPED|\?)$/.test(
      clean
    );
  },

  /**
   * Разбирает сырой ответ ELM327 (при AT H1 или AT H0) в Map<ecuHeader, Uint8Array(payload)>.
   * Корректно собирает Single Frame, First Frame + Consecutive Frames (ISO-TP),
   * а также ELM multiline формат (0:, 1:, 2:) и удаляет ведущие 7F <SID> 78.
   */
  parse(
    rawResp: string | null | undefined,
    formatHint: BusFormat = 'CAN_11BIT',
    expectedSidHex = '',
    onWarn?: ((msg: string) => void) | null
  ): Map<string, Uint8Array> {
    IsoTpParser.lastWarnings = [];
    const emitWarn = (msg: string): void => {
      IsoTpParser.lastWarnings.push(msg);
      if (onWarn) onWarn(msg);
    };
    const result = new Map<string, Uint8Array>();
    const rawLines = String(rawResp || '')
      .replace(/>/g, '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const cleanLines: string[] = [];
    for (const line of rawLines) {
      const up = line.toUpperCase();
      if (
        /^(SEARCHING|BUS\s*INIT|NO\s*DATA|UNABLE|CAN\s*ERROR|BUS\s*ERROR|STOPPED|ERROR|\?|OK$)/.test(
          up
        )
      ) {
        continue;
      }
      // Удаляем пробелы, сохраняем ':' для определения ELM-нумерации строк "0:" / "7E8 0:"
      const compact = up.replace(/\s+/g, '');
      if (/^[0-9A-F:]+$/.test(compact) && compact.length >= 3) {
        cleanLines.push(compact);
      }
    }

    if (cleanLines.length === 0) return result;

    // Определяем формат, если не задан явно
    let fmt: BusFormat = formatHint;
    if (!fmt || fmt === 'UNKNOWN') {
      fmt = BusProtocolDetector.analyzeResponseFormat(cleanLines.join('\n'));
    }

    // Группируем сырые фреймы по ECU ID
    const perEcu = new Map<string, IsoTpFrameEntry[]>();
    const pushFrame = (ecuId: string, frameObj: IsoTpFrameEntry): void => {
      let arr = perEcu.get(ecuId);
      if (!arr) {
        arr = [];
        perEcu.set(ecuId, arr);
      }
      arr.push(frameObj);
    };

    const elmDeclaredLenByEcu = new Map<string, number>();
    let pendingElmLen = 0;

    for (const line of cleanLines) {
      // Формат без заголовков с префиксом длины (например "014" перед "0:490201...")
      if (/^[0-9A-F]{3}$/.test(line)) {
        pendingElmLen = Number.parseInt(line, 16);
        continue;
      }

      // Формат ELM multiline с индексом "0:490201..." или "7E80:490201..."
      const colonIdx = line.indexOf(':');
      if (colonIdx !== -1) {
        const left = line.slice(0, colonIdx);
        const dataHex = line.slice(colonIdx + 1);
        let ecuId = 'DEFAULT';
        let seqNum = 0;
        if (left.length === 1) {
          seqNum = Number.parseInt(left, 16);
        } else if (left.length === 4) {
          ecuId = left.slice(0, 3);
          seqNum = Number.parseInt(left[3], 16);
        } else if (left.length === 9) {
          ecuId = left.slice(0, 8);
          seqNum = Number.parseInt(left[8], 16);
        } else if (left.length > 1) {
          ecuId = left.slice(0, -1);
          seqNum = Number.parseInt(left.slice(-1), 16);
        }
        if (pendingElmLen > 0 && (seqNum === 0 || !elmDeclaredLenByEcu.has(ecuId))) {
          elmDeclaredLenByEcu.set(ecuId, pendingElmLen);
          pendingElmLen = 0;
        }
        pushFrame(ecuId, { kind: 'ELM_SEQ', seq: seqNum, bytes: _hexToUint8(dataHex) });
        continue;
      }

      // CAN 29-bit с 8-символьным заголовком (например 18DAF110 + PCI + data).
      // 29-bit CAN ID <= 0x1FFFFFFF всегда начинается с '0' или '1' — это защищает плоские ответы AT H0 (41../49..).
      if (
        (/^18DA[0-9A-F]{4}|^18DB[0-9A-F]{4}/.test(line) ||
          (fmt === 'CAN_29BIT' && /^[01][0-9A-F]{7}/.test(line))) &&
        line.length >= 12 &&
        line.length % 2 === 0
      ) {
        const ecuId = line.slice(0, 8);
        const payload = _hexToUint8(line.slice(8));
        pushFrame(ecuId, { kind: 'CAN_RAW', bytes: payload });
        continue;
      }

      // CAN 11-bit с 3-символьным заголовком (нечётная длина: 3 hex header + чётное число hex байтов)
      if (
        (fmt === 'CAN_11BIT' || /^[0-7][0-9A-F]{2}/.test(line)) &&
        line.length >= 7 &&
        line.length % 2 === 1
      ) {
        const ecuId = line.slice(0, 3);
        const payload = _hexToUint8(line.slice(3));
        pushFrame(ecuId, { kind: 'CAN_RAW', bytes: payload });
        continue;
      }

      // KWP2000 / ISO 9141 / J1850 с заголовком (3 байта header + payload + 1 байт checksum)
      if (
        (fmt === 'KWP' || fmt === 'ISO9141' || fmt === 'J1850') &&
        line.length >= 10 &&
        line.length % 2 === 0
      ) {
        const allBytes = _hexToUint8(line);
        if (allBytes.length >= 5) {
          const first = allBytes[0];
          // Проверяем наличие KWP/ISO заголовка (8x F1 xx или 48 6B xx)
          const hasKwpHdr =
            ((first & 0xc0) === 0x80 || (first & 0xc0) === 0xc0) && allBytes[1] === 0xf1;
          const hasIsoHdr = first === 0x48 && allBytes[1] === 0x6b;
          if (hasKwpHdr || hasIsoHdr) {
            const ecuId = allBytes[2].toString(16).toUpperCase().padStart(2, '0');
            let dataStart = 3;
            if (hasKwpHdr && (first & 0x3f) === 0 && allBytes.length > 5) {
              dataStart = 4; // дополнительный байт длины
            }
            const dataEnd = allBytes.length - 1; // последний байт — контрольная сумма
            if (dataEnd > dataStart) {
              pushFrame(ecuId, { kind: 'PLAIN', bytes: allBytes.subarray(dataStart, dataEnd) });
              continue;
            }
          }
        }
      }

      // Плоский ответ без заголовка (AT H0)
      if (line.length % 2 === 0) {
        pushFrame('DEFAULT', { kind: 'PLAIN', bytes: _hexToUint8(line) });
      }
    }

    const sidNum = expectedSidHex ? Number.parseInt(expectedSidHex, 16) : -1;

    for (const [ecuId, frames] of perEcu.entries()) {
      // 1. ELM_SEQ сборка (0:, 1:, ..., F:, 0:, 1: ...) — сохраняем порядок поступления (поддержка > 16 кадров с wrap-around)
      if (frames.some((f) => f.kind === 'ELM_SEQ')) {
        const seqFrames = frames.filter((f) => f.kind === 'ELM_SEQ');
        const total = seqFrames.reduce((acc, f) => acc + f.bytes.length, 0);
        const merged = new Uint8Array(total);
        let off = 0;
        for (const sf of seqFrames) {
          merged.set(sf.bytes, off);
          off += sf.bytes.length;
        }
        const stripped = IsoTpParser._stripPending78Bytes(merged, sidNum);
        const declaredLen = elmDeclaredLenByEcu.get(ecuId) ?? 0;
        // Защита ISO-TP truncated multi-frame: если фактических байт меньше заявленной 12-битной длины,
        // корректируем длину по факту и логируем предупреждение вместо падения парсера
        if (declaredLen > 0 && stripped.length < declaredLen) {
          emitWarn(
            `ISO-TP truncated multi-frame [${ecuId}]: заявлено ${declaredLen} байт, получено ${stripped.length} байт (урезанный хвост ELM multi-frame)`
          );
        }
        const finalBuf =
          declaredLen > 0 && stripped.length > declaredLen
            ? stripped.subarray(0, declaredLen)
            : stripped;
        if (finalBuf.length > 0) result.set(ecuId, finalBuf);
        continue;
      }

      // 2. CAN_RAW ISO-TP сборка (Single Frame 0x, First Frame 1x xx, Consecutive Frames 2x)
      if (frames.some((f) => f.kind === 'CAN_RAW')) {
        let assembled: Uint8Array | null = null;
        let expectedLen = 0;
        let expectedCfSeq = 1;
        let cfOrderBroken = false;
        const chunks: Uint8Array[] = [];
        const singleFrames: Uint8Array[] = [];

        for (const f of frames) {
          const b = f.bytes;
          if (!b || b.length < 2) continue;
          const pciType = (b[0] >> 4) & 0x0f;

          if (pciType === 0) {
            // Single Frame
            const sfLen = b[0] & 0x0f;
            if (sfLen === 0 || sfLen > 7) continue;
            const availSf = Math.max(0, b.length - 1);
            if (availSf < sfLen) {
              emitWarn(
                `ISO-TP truncated multi-frame [${ecuId}]: заявлено ${sfLen} байт (SF), получено ${availSf} байт`
              );
            }
            const slice = b.subarray(1, Math.min(b.length, 1 + sfLen));
            // Пропускаем промежуточные 7F <SID> 78 (ResponsePending)
            if (
              slice.length >= 3 &&
              slice[0] === 0x7f &&
              slice[2] === 0x78 &&
              (sidNum === -1 || slice[1] === sidNum)
            ) {
              continue;
            }
            if (slice.length > 0) singleFrames.push(slice);
          } else if (pciType === 1 && b.length >= 3) {
            // First Frame
            expectedLen = ((b[0] & 0x0f) << 8) | b[1];
            expectedCfSeq = 1;
            cfOrderBroken = false;
            chunks.length = 0;
            chunks.push(b.subarray(2));
          } else if (pciType === 2 && expectedLen > 0 && !cfOrderBroken) {
            // Consecutive Frame: проверяем порядковый номер (1..15, 0, 1..)
            const seq = b[0] & 0x0f;
            if (seq === expectedCfSeq) {
              chunks.push(b.subarray(1));
              expectedCfSeq = (expectedCfSeq + 1) & 0x0f;
            } else {
              // Повторяющийся или потерянный кадр — прекращаем склейку повреждённого хвоста
              cfOrderBroken = true;
            }
          }
        }

        if (chunks.length > 0 && expectedLen > 0) {
          const totalAvail = chunks.reduce((acc, c) => acc + c.length, 0);
          if (totalAvail < expectedLen) {
            emitWarn(
              `ISO-TP truncated multi-frame [${ecuId}]: заявлено ${expectedLen} байт, получено ${totalAvail} байт (урезанный хвост ISO-TP${cfOrderBroken ? ', сбой порядка CF' : ''})`
            );
          }
          const finalLen = Math.min(expectedLen, totalAvail);
          assembled = new Uint8Array(finalLen);
          let pos = 0;
          for (const c of chunks) {
            const take = Math.min(c.length, finalLen - pos);
            if (take <= 0) break;
            assembled.set(c.subarray(0, take), pos);
            pos += take;
          }
        } else if (singleFrames.length > 0) {
          assembled = singleFrames[singleFrames.length - 1];
        }

        if (assembled && assembled.length > 0) {
          result.set(ecuId, assembled);
        }
        continue;
      }

      // 3. PLAIN (KWP / ISO 9141 / AT H0)
      const plainChunks: Uint8Array[] = [];
      for (const f of frames) {
        const b = IsoTpParser._stripPending78Bytes(f.bytes, sidNum);
        if (b.length > 0) plainChunks.push(b);
      }
      if (plainChunks.length === 1) {
        result.set(ecuId, plainChunks[0]);
      } else if (plainChunks.length > 1) {
        // Многострочный KWP ответ (например 09 02 VIN или 03 DTC)
        const first = plainChunks[0];
        const isIndexedKwp =
          first.length >= 3 &&
          first[0] === 0x49 &&
          plainChunks.every((c) => c.length >= 3 && c[0] === first[0] && c[1] === first[1]);
        if (isIndexedKwp) {
          // Склеиваем payload после [49 PID FrameIdx]
          const bodyLen = plainChunks.reduce((acc, c) => acc + Math.max(0, c.length - 3), 0);
          const merged = new Uint8Array(2 + bodyLen);
          merged[0] = first[0];
          merged[1] = first[1];
          let pos = 2;
          for (const c of plainChunks) {
            const part = c.subarray(3);
            merged.set(part, pos);
            pos += part.length;
          }
          result.set(ecuId, merged);
        } else {
          const total = plainChunks.reduce((acc, c) => acc + c.length, 0);
          const merged = new Uint8Array(total);
          let pos = 0;
          for (const c of plainChunks) {
            merged.set(c, pos);
            pos += c.length;
          }
          result.set(ecuId, merged);
        }
      }
    }

    return result;
  },

  _stripPending78Bytes(bytes: Uint8Array, sidNum = -1): Uint8Array {
    if (!bytes || bytes.length < 3) return bytes;
    let off = 0;
    while (
      off + 3 <= bytes.length &&
      bytes[off] === 0x7f &&
      bytes[off + 2] === 0x78 &&
      (sidNum === -1 || bytes[off + 1] === sidNum)
    ) {
      off += 3;
    }
    return off > 0 ? bytes.subarray(off) : bytes;
  }
};

export interface SkipSchedulerChannelState {
  skippedCycles: number;
  polledCount: number;
  skipCyclesTarget: number;
}

export interface SkipSelectionResult<T extends ObdPollRequest = ObdPollRequest> {
  due: T[];
  skipped: T[];
}

export function resolveSkipCyclesTarget(req: {
  skipCyclesTarget?: number;
  priority?: number;
}): number {
  if (
    typeof req.skipCyclesTarget === 'number' &&
    Number.isFinite(req.skipCyclesTarget) &&
    req.skipCyclesTarget >= 0
  ) {
    return Math.floor(req.skipCyclesTarget);
  }
  const prio =
    typeof req.priority === 'number' && Number.isFinite(req.priority) && req.priority >= 1
      ? Math.floor(req.priority)
      : 1;
  return Math.max(0, prio - 1);
}

export function getPollRequestKey(req: ObdPollRequest): string {
  const hdr = req.header || 'DEFAULT';
  const rx = req.rxFilter || '';
  if (req.isStandardMode01 && req.pidHex) {
    return `M01|${hdr}|${rx}|${req.pidHex}`;
  }
  if (req.customPid?.id) {
    return `CUS|${hdr}|${rx}|${req.customPid.id}`;
  }
  return `RAW|${hdr}|${rx}|${req.cmd}`;
}

/**
 * Планировщик приоритетов и прореживания опроса (SkipCyclesTarget):
 * - В первом цикле сессии (или при появлении нового канала) опрашивает все активные каналы.
 * - Высокоприоритетные датчики (`skipCyclesTarget === 0`) опрашиваются каждый цикл.
 * - Медленные датчики (`skipCyclesTarget = N > 0`) пропускают N циклов и опрашиваются раз в N+1 циклов,
 *   оставаясь в пуле `skipped` для бесплатной упаковки в недозаполненные CAN Multi-PID пачки.
 * - При единственном активном канале или когда все каналы попали в пропуск, гарантирует непустой такт.
 * - Метод `select()` не мутирует состояние; счётчики обновляются только в `commit()`.
 */
export class PollSkipScheduler {
  private channelState = new Map<string, SkipSchedulerChannelState>();
  private cycleIndex = 0;

  reset(): void {
    this.channelState.clear();
    this.cycleIndex = 0;
  }

  getCycleIndex(): number {
    return this.cycleIndex;
  }

  getChannelState(key: string): SkipSchedulerChannelState | undefined {
    const st = this.channelState.get(key);
    return st ? { ...st } : undefined;
  }

  select<T extends ObdPollRequest>(allRequests: T[]): SkipSelectionResult<T> {
    if (allRequests.length === 0) {
      return { due: [], skipped: [] };
    }
    if (this.cycleIndex === 0 || allRequests.length <= 1) {
      return { due: [...allRequests], skipped: [] };
    }

    const due: T[] = [];
    const skipped: T[] = [];

    for (const req of allRequests) {
      const target = resolveSkipCyclesTarget(req);
      const key = getPollRequestKey(req);
      const entry = this.channelState.get(key);

      if (target <= 0 || !entry || entry.polledCount === 0 || entry.skippedCycles === 0) {
        due.push(req);
      } else {
        skipped.push(req);
      }
    }

    // Если активны только медленные датчики и все попали в пропуск — продвигаем наиболее «созревший»
    if (due.length === 0 && skipped.length > 0) {
      let bestIdx = 0;
      let bestRatio = -1;
      let bestTarget = Number.POSITIVE_INFINITY;
      for (let i = 0; i < skipped.length; i++) {
        const req = skipped[i];
        const target = Math.max(1, resolveSkipCyclesTarget(req));
        const st = this.channelState.get(getPollRequestKey(req));
        const ratio = (st?.skippedCycles ?? 0) / target;
        if (ratio > bestRatio || (ratio === bestRatio && target < bestTarget)) {
          bestRatio = ratio;
          bestTarget = target;
          bestIdx = i;
        }
      }
      const [promoted] = skipped.splice(bestIdx, 1);
      due.push(promoted);
    }

    return { due, skipped };
  }

  commit(
    allRequests: ObdPollRequest[],
    polledRequests: ObdPollRequest[],
    successfulKeys?: Set<string> | null
  ): void {
    const polledSet = new Set<string>();
    for (const r of polledRequests) {
      polledSet.add(getPollRequestKey(r));
    }

    for (const req of allRequests) {
      const key = getPollRequestKey(req);
      const target = resolveSkipCyclesTarget(req);
      let entry = this.channelState.get(key);
      if (!entry) {
        entry = { skippedCycles: 0, polledCount: 0, skipCyclesTarget: target };
        this.channelState.set(key, entry);
      }
      entry.skipCyclesTarget = target;

      if (polledSet.has(key)) {
        const succeeded = successfulKeys ? successfulKeys.has(key) : true;
        if (succeeded) {
          entry.polledCount += 1;
          entry.skippedCycles = target > 0 ? 1 : 0;
        } else if (entry.polledCount === 0) {
          // Ещё ни разу не получили валидное значение — повторим в следующем цикле
          entry.skippedCycles = 0;
        } else {
          entry.skippedCycles = target > 0 ? 1 : 0;
        }
      } else if (target <= 0) {
        entry.skippedCycles = 0;
      } else {
        entry.skippedCycles += 1;
        if (entry.skippedCycles > target) {
          entry.skippedCycles = 0;
        }
      }
    }

    this.cycleIndex += 1;
  }
}

/**
 * Планировщик пакетных запросов CAN/ISO-TP (PollBatchScheduler):
 * - Группирует до 6 Mode 01 PID (1 байт SID + 6×1 байт PID = 7 байт CAN Single Frame ISO 15765-2;
 *   при активной TX-сегментации STN `STCSEGT1` — до 10 PID).
 * - Кэширует длины полезных данных UDS Mode 22 и объединяет до 3 DID (1 байт SID + 3×2 байт DID = 7 байт
 *   CAN Single Frame; при STN-сегментации — до 6 DID) в один запрос `22 <DID1><DID2>...`.
 * - Дополняет недозаполненные пачки низкоприоритетными датчиками без генерации лишних CAN-транзакций.
 * - Автоматически откатывает пакетный режим при отказе ЭБУ и обучается числу строк ответа (суффикс ELM 1..9).
 */
export class PollBatchScheduler {
  multiPidEnabled = true;
  mode22MultiPidEnabled = true;
  maxBatchSize = 6;
  maxMode22BatchSize = 3;
  stnSegmentationActive = false;
  disabledMultiHeaders = new Set<string>();
  disabledMode22Headers = new Set<string>();
  expectedFrames = new Map<string, number>();
  disabledSuffixCmds = new Set<string>();
  mode22DataLengths = new Map<string, number>();
  suffixSupported: boolean | null = null;

  constructor() {
    this.reset();
    this._loadDidLengths();
  }

  reset(clearLearnedMode22 = false): void {
    this.multiPidEnabled = true;
    this.mode22MultiPidEnabled = true;
    this.maxBatchSize = 6;
    this.maxMode22BatchSize = 3;
    this.stnSegmentationActive = false;
    this.disabledMultiHeaders = new Set();
    this.disabledMode22Headers = new Set();
    this.expectedFrames = new Map();
    this.disabledSuffixCmds = new Set();
    this.suffixSupported = null;
    if (clearLearnedMode22) {
      this.mode22DataLengths.clear();
    }
  }

  private _mode22Key(headerKey: string | null | undefined, cmd: string): string {
    const hdr = String(headerKey || 'DEFAULT')
      .replace(/\s+/g, '')
      .toUpperCase();
    const normCmd = String(cmd || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    return `${hdr}|${normCmd}`;
  }

  private _loadDidLengths(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw =
        localStorage.getItem(UDS_DID_LENGTHS_STORAGE_KEY) ||
        localStorage.getItem(LEGACY_DID_LENGTHS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      for (const [k, v] of Object.entries(parsed)) {
        const len = Number(v);
        if (k.includes('|22') && Number.isInteger(len) && len >= 1 && len <= 64) {
          this.mode22DataLengths.set(k, len);
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  private _saveDidLengths(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const obj: Record<string, number> = {};
      let count = 0;
      for (const [k, v] of this.mode22DataLengths.entries()) {
        obj[k] = v;
        count += 1;
        if (count >= 250) break;
      }
      localStorage.setItem(UDS_DID_LENGTHS_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // ignore storage errors
    }
  }

  getEffectiveMode01BatchSize(): number {
    return this.stnSegmentationActive ? Math.max(this.maxBatchSize, 10) : this.maxBatchSize;
  }

  getEffectiveMode22BatchSize(): number {
    return this.stnSegmentationActive
      ? Math.max(this.maxMode22BatchSize, 6)
      : this.maxMode22BatchSize;
  }

  isMultiPidAllowed(headerKey: string | null | undefined, busFormat: BusFormat): boolean {
    if (!this.multiPidEnabled) return false;
    if (busFormat !== 'CAN_11BIT' && busFormat !== 'CAN_29BIT') return false;
    return !this.disabledMultiHeaders.has(headerKey || 'DEFAULT');
  }

  isMode22MultiAllowed(headerKey: string | null | undefined, busFormat: BusFormat): boolean {
    if (!this.multiPidEnabled || !this.mode22MultiPidEnabled) return false;
    if (busFormat !== 'CAN_11BIT' && busFormat !== 'CAN_29BIT') return false;
    return !this.disabledMode22Headers.has(headerKey || 'DEFAULT');
  }

  disableMultiPidForHeader(headerKey: string | null | undefined): void {
    this.disabledMultiHeaders.add(headerKey || 'DEFAULT');
  }

  disableMode22MultiForHeader(headerKey: string | null | undefined): void {
    this.disabledMode22Headers.add(headerKey || 'DEFAULT');
  }

  recordMode22Length(
    headerKey: string | null | undefined,
    cmd: string,
    dataByteLen: number,
    persist = true
  ): void {
    const normCmd = String(cmd || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();
    if (!/^22[0-9A-F]{4}$/.test(normCmd)) return;
    if (!Number.isInteger(dataByteLen) || dataByteLen < 1 || dataByteLen > 64) return;
    const key = this._mode22Key(headerKey, normCmd);
    if (this.mode22DataLengths.get(key) === dataByteLen) return;
    this.mode22DataLengths.set(key, dataByteLen);
    if (persist) this._saveDidLengths();
  }

  getMode22Length(headerKey: string | null | undefined, cmd: string): number | null {
    const key = this._mode22Key(headerKey, cmd);
    const len = this.mode22DataLengths.get(key);
    return typeof len === 'number' && len > 0 ? len : null;
  }

  clearMode22Lengths(persist = true): void {
    this.mode22DataLengths.clear();
    if (persist) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(UDS_DID_LENGTHS_STORAGE_KEY);
          localStorage.removeItem(LEGACY_DID_LENGTHS_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  disableSuffix(): void {
    this.suffixSupported = false;
    this.expectedFrames.clear();
  }

  disableSuffixForCmd(baseCmd: string | null | undefined): void {
    if (baseCmd) {
      this.disabledSuffixCmds.add(baseCmd);
      this.expectedFrames.delete(baseCmd);
    }
  }

  recordLineCount(cmd: string, lineCount: number): void {
    if (!cmd || !Number.isFinite(lineCount) || lineCount < 1 || lineCount > 9) return;
    if (this.disabledSuffixCmds.has(cmd)) return;
    this.expectedFrames.set(cmd, lineCount);
  }

  private _isLearnedMode22Request(req: ObdPollRequest, headerKey: string): boolean {
    if (req.isStandardMode01 || !req.customPid) return false;
    if (!/^22[0-9A-F]{4}$/.test(req.cmd)) return false;
    if (req.customPid.responsePrefix) return false;
    return this.getMode22Length(headerKey, req.cmd) !== null;
  }

  buildBatches(
    requests: ObdPollRequest[],
    busFormat: BusFormat,
    lowPriorityPool: ObdPollRequest[] = []
  ): ObdPollBatch[] {
    // Группируем по (header || 'DEFAULT', rxFilter || '') чтобы минимизировать переключения AT SH / AT CRA
    const groups = new Map<
      string,
      { header: string | null; rxFilter: string | null; items: ObdPollRequest[] }
    >();
    const scheduledKeys = new Set<string>();

    for (const req of requests) {
      const hdr = req.header || 'DEFAULT';
      const rx = req.rxFilter || '';
      const key = `${hdr}|${rx}`;
      scheduledKeys.add(`${key}|${req.cmd}`);
      let grp = groups.get(key);
      if (!grp) {
        grp = { header: req.header || null, rxFilter: req.rxFilter || null, items: [] };
        groups.set(key, grp);
      }
      grp.items.push(req);
    }

    // Группируем резервных «попутчиков» (редкие PID с priority > 1) по той же паре header|rx
    const poolByGroup = new Map<string, ObdPollRequest[]>();
    for (const cand of lowPriorityPool) {
      const hdr = cand.header || 'DEFAULT';
      const rx = cand.rxFilter || '';
      const key = `${hdr}|${rx}`;
      if (!groups.has(key) || scheduledKeys.has(`${key}|${cand.cmd}`)) continue;
      let list = poolByGroup.get(key);
      if (!list) {
        list = [];
        poolByGroup.set(key, list);
      }
      list.push(cand);
    }

    const mode01Limit = this.getEffectiveMode01BatchSize();
    const mode22Limit = this.getEffectiveMode22BatchSize();
    const batches: ObdPollBatch[] = [];

    for (const [groupKey, grp] of groups.entries()) {
      const hdrKey = grp.header || 'DEFAULT';
      const canMulti01 = this.isMultiPidAllowed(hdrKey, busFormat);
      const canMulti22 = this.isMode22MultiAllowed(hdrKey, busFormat);
      const mode01Items: ObdPollRequest[] = [];
      const obdUdsItems: ObdPollRequest[] = [];
      const mode22Items: ObdPollRequest[] = [];
      const otherItems: ObdPollRequest[] = [];

      for (const item of grp.items) {
        if (
          item.isStandardMode01 &&
          item.pidHex &&
          /^[0-9A-F]{2}$/.test(item.pidHex) &&
          item.cmd.startsWith('22F4')
        ) {
          if (canMulti22) {
            obdUdsItems.push(item);
          } else {
            otherItems.push(item);
          }
        } else if (
          canMulti01 &&
          item.isStandardMode01 &&
          item.pidHex &&
          /^[0-9A-F]{2}$/.test(item.pidHex)
        ) {
          mode01Items.push(item);
        } else if (canMulti22 && this._isLearnedMode22Request(item, hdrKey)) {
          mode22Items.push(item);
        } else {
          otherItems.push(item);
        }
      }

      const groupPool = poolByGroup.get(groupKey) || [];

      // Упаковка редких Mode 01 PID в свободные слоты недозаполненной пачки (без новых CAN-кадров)
      if (canMulti01 && mode01Items.length > 0 && mode01Items.length % mode01Limit !== 0) {
        const freeSlots = mode01Limit - (mode01Items.length % mode01Limit);
        const existingPids = new Set(mode01Items.map((it) => it.pidHex));
        let added = 0;
        for (const cand of groupPool) {
          if (added >= freeSlots) break;
          if (
            cand.isStandardMode01 &&
            cand.pidHex &&
            /^[0-9A-F]{2}$/.test(cand.pidHex) &&
            !cand.cmd.startsWith('22F4') &&
            !existingPids.has(cand.pidHex)
          ) {
            mode01Items.push(cand);
            existingPids.add(cand.pidHex);
            added += 1;
          }
        }
      }

      // Формируем пачки Mode 01 по mode01Limit (до 6 PID на CAN, до 10 при STN STCSEGT1)
      for (let i = 0; i < mode01Items.length; i += mode01Limit) {
        const slice = mode01Items.slice(i, i + mode01Limit);
        if (slice.length > 1) {
          batches.push({
            isMulti: true,
            multiKind: 'mode01',
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `01${slice.map((s) => s.pidHex).join('')}`,
            items: slice
          });
        } else {
          batches.push({
            isMulti: false,
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `01${slice[0].pidHex}`,
            items: slice
          });
        }
      }

      // Упаковка стандартных OBD-on-UDS (22 F4 xx) в мульти-DID пачки по mode22Limit
      if (canMulti22 && obdUdsItems.length > 0 && obdUdsItems.length % mode22Limit !== 0) {
        const freeSlots = mode22Limit - (obdUdsItems.length % mode22Limit);
        const existingPids = new Set(obdUdsItems.map((it) => it.pidHex));
        let added = 0;
        for (const cand of groupPool) {
          if (added >= freeSlots) break;
          if (
            cand.isStandardMode01 &&
            cand.pidHex &&
            /^[0-9A-F]{2}$/.test(cand.pidHex) &&
            cand.cmd.startsWith('22F4') &&
            !existingPids.has(cand.pidHex)
          ) {
            obdUdsItems.push(cand);
            existingPids.add(cand.pidHex);
            added += 1;
          }
        }
      }

      for (let i = 0; i < obdUdsItems.length; i += mode22Limit) {
        const slice = obdUdsItems.slice(i, i + mode22Limit);
        if (slice.length > 1) {
          batches.push({
            isMulti: true,
            multiKind: 'mode22',
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `22${slice.map((s) => `F4${s.pidHex}`).join('')}`,
            items: slice
          });
        } else {
          batches.push({
            isMulti: false,
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `22F4${slice[0].pidHex}`,
            items: slice
          });
        }
      }

      // Дедупликация Mode 22 по команде DID и упаковка редких обученных Mode 22 PID в свободные слоты
      const mode22ByCmd = new Map<string, ObdPollRequest[]>();
      for (const item of mode22Items) {
        const list = mode22ByCmd.get(item.cmd) || [];
        list.push(item);
        mode22ByCmd.set(item.cmd, list);
      }
      if (canMulti22 && mode22ByCmd.size > 0 && mode22ByCmd.size % mode22Limit !== 0) {
        const freeSlots = mode22Limit - (mode22ByCmd.size % mode22Limit);
        let added = 0;
        for (const cand of groupPool) {
          if (added >= freeSlots) break;
          if (!mode22ByCmd.has(cand.cmd) && this._isLearnedMode22Request(cand, hdrKey)) {
            mode22ByCmd.set(cand.cmd, [cand]);
            added += 1;
          }
        }
      }

      const uniqueMode22Cmds = Array.from(mode22ByCmd.keys());
      for (let i = 0; i < uniqueMode22Cmds.length; i += mode22Limit) {
        const cmdSlice = uniqueMode22Cmds.slice(i, i + mode22Limit);
        const sliceItems: ObdPollRequest[] = [];
        for (const c of cmdSlice) {
          const grouped = mode22ByCmd.get(c);
          if (grouped) sliceItems.push(...grouped);
        }
        if (cmdSlice.length > 1) {
          const didsHex = cmdSlice.map((c) => c.slice(2, 6)).join('');
          batches.push({
            isMulti: true,
            multiKind: 'mode22',
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: `22${didsHex}`,
            items: sliceItems
          });
        } else {
          batches.push({
            isMulti: false,
            header: grp.header,
            rxFilter: grp.rxFilter,
            cmd: cmdSlice[0],
            items: sliceItems
          });
        }
      }

      const otherByCmd = new Map<string, ObdPollRequest[]>();
      const otherSingles: ObdPollRequest[] = [];
      for (const item of otherItems) {
        if (!item.isStandardMode01 && item.cmd) {
          const list = otherByCmd.get(item.cmd) || [];
          list.push(item);
          otherByCmd.set(item.cmd, list);
        } else {
          otherSingles.push(item);
        }
      }
      for (const [cmd, grouped] of otherByCmd.entries()) {
        batches.push({
          isMulti: false,
          header: grp.header,
          rxFilter: grp.rxFilter,
          cmd,
          items: grouped
        });
      }
      for (const item of otherSingles) {
        batches.push({
          isMulti: false,
          header: grp.header,
          rxFilter: grp.rxFilter,
          cmd: item.cmd,
          items: [item]
        });
      }
    }
    return batches;
  }

  getOptimizedWireCmd(baseCmd: string): string {
    if (this.suffixSupported === false) return baseCmd;
    if (this.disabledSuffixCmds.has(baseCmd)) return baseCmd;
    const lines = this.expectedFrames.get(baseCmd);
    if (lines && lines >= 1 && lines <= 9 && /^[0-9A-F]{4,26}$/.test(baseCmd)) {
      // Если suffixSupported === true — применяем суффикс постоянно;
      // если null (ещё не проверяли) — пробуем автозонд суффикса на первой команде с известным числом строк
      if (this.suffixSupported === true || this.suffixSupported === null) {
        return baseCmd + String(lines);
      }
    }
    return baseCmd;
  }

  confirmSuffixSuccess(): void {
    if (this.suffixSupported === null) {
      this.suffixSupported = true;
    }
  }

  hasSuffixApplied(baseCmd: string, wireCmd: string): boolean {
    return Boolean(
      baseCmd && wireCmd && wireCmd.length === baseCmd.length + 1 && wireCmd.startsWith(baseCmd)
    );
  }
}

// Зависимости расчётных/производных датчиков для умного планировщика pollCycle(activeSensorIds)
const DERIVED_SENSOR_DEPENDENCIES: Record<string, string[]> = {
  boostKpa: ['mapKpa', 'baroKpa'],
  cycleAir: ['rpm', 'maf', 'mapKpa', 'intakeTemp'],
  enginePower: ['rpm', 'maf', 'mapKpa', 'intakeTemp'],
  engineTorque: ['rpm', 'maf', 'mapKpa', 'intakeTemp'],
  fuelRate: ['fuelRate', 'maf', 'mapKpa', 'intakeTemp', 'rpm'],
  fuelInst100: ['speed', 'fuelRate', 'maf', 'mapKpa', 'intakeTemp', 'rpm'],
  fuelAvg100: ['speed', 'fuelRate', 'maf', 'mapKpa', 'intakeTemp', 'rpm'],
  lambdaCorr: ['stft'],
  addAdapt: ['stft'],
  multAdapt: ['ltft'],
  tps: ['throttle'],
  volt: ['voltage'],
  duty: ['rpm', 'maf']
};

// Таблица масштабирования UASID (SAE J1979 Mode 06 Table B.1)
const MODE06_UASID_TABLE: Record<number, UasidScale> = {
  1: { mul: 1, unit: '', signed: false },
  2: { mul: 0.1, unit: '', signed: false },
  3: { mul: 0.01, unit: '', signed: false },
  4: { mul: 0.001, unit: '', signed: false },
  5: { mul: 0.0000305, unit: '', signed: false },
  6: { mul: 0.000305, unit: '', signed: false },
  7: { mul: 0.25, unit: 'об/мин', signed: false },
  8: { mul: 0.01, unit: 'км/ч', signed: false },
  9: { mul: 1, unit: 'км/ч', signed: false },
  10: { mul: 0.122, unit: 'мВ', signed: false },
  11: { mul: 0.001, unit: 'В', signed: false },
  12: { mul: 0.01, unit: 'В', signed: false },
  13: { mul: 0.00390625, unit: 'мА', signed: false },
  14: { mul: 0.001, unit: 'А', signed: false },
  15: { mul: 0.01, unit: 'А', signed: false },
  16: { mul: 1, unit: 'мс', signed: false },
  17: { mul: 100, unit: 'мс', signed: false },
  18: { mul: 1, unit: 'с', signed: false },
  19: { mul: 1, unit: 'мОм', signed: false },
  20: { mul: 1, unit: 'Ом', signed: false },
  21: { mul: 1, unit: 'кОм', signed: false },
  22: { mul: 0.1, unit: '°C', offset: -40, signed: false },
  23: { mul: 0.01, unit: 'кПа', signed: false },
  24: { mul: 0.0117, unit: 'кПа', signed: false },
  25: { mul: 0.079, unit: 'кПа', signed: false },
  26: { mul: 1, unit: 'кПа', signed: false },
  27: { mul: 10, unit: 'кПа', signed: false },
  28: { mul: 0.01, unit: '°', signed: false },
  29: { mul: 0.5, unit: '°', signed: false },
  30: { mul: 0.0000305, unit: 'λ', signed: false },
  32: { mul: 0.00390625, unit: '%', signed: false },
  33: { mul: 1, unit: 'мг/такт', signed: false },
  36: { mul: 1, unit: 'счёт', signed: false },
  37: { mul: 1, unit: 'счёт', signed: false },
  39: { mul: 0.01, unit: 'г/с', signed: false },
  41: { mul: 0.25, unit: 'Па', signed: false },
  42: { mul: 0.001, unit: 'кг/ч', signed: false },
  44: { mul: 0.01, unit: 'г', signed: false },
  45: { mul: 0.01, unit: 'мг', signed: false },
  47: { mul: 0.01, unit: '%', signed: false },
  48: { mul: 0.001526, unit: '%', signed: false },
  129: { mul: 1, unit: '', signed: true },
  130: { mul: 0.1, unit: '', signed: true },
  131: { mul: 0.01, unit: '', signed: true },
  132: { mul: 0.001, unit: '', signed: true },
  138: { mul: 0.122, unit: 'мВ', signed: true },
  139: { mul: 0.001, unit: 'В', signed: true },
  140: { mul: 0.01, unit: 'В', signed: true },
  144: { mul: 1, unit: 'мс', signed: true },
  150: { mul: 0.1, unit: '°C', signed: true },
  156: { mul: 0.01, unit: '°', signed: true },
  157: { mul: 0.5, unit: '°', signed: true },
  164: { mul: 1, unit: 'счёт', signed: true },
  175: { mul: 0.01, unit: '%', signed: true },
  252: { mul: 0.01, unit: 'кПа', signed: true },
  253: { mul: 0.001, unit: 'кПа', signed: true },
  254: { mul: 0.25, unit: 'Па', signed: true }
};

const MODE06_MID_NAMES: Record<number, string> = {
  1: 'Датчик кислорода B1S1',
  2: 'Датчик кислорода B1S2',
  5: 'Датчик кислорода B2S1',
  6: 'Датчик кислорода B2S2',
  33: 'Катализатор (Банк 1)',
  34: 'Катализатор (Банк 2)',
  49: 'Система EGR / VVT (Банк 1)',
  58: 'EVAP (утечка паров)',
  65: 'Нагреватель ДК B1S1',
  66: 'Нагреватель ДК B1S2',
  161: 'Пропуски воспламенения (общие)',
  162: 'Пропуски: Цилиндр 1',
  163: 'Пропуски: Цилиндр 2',
  164: 'Пропуски: Цилиндр 3',
  165: 'Пропуски: Цилиндр 4',
  166: 'Пропуски: Цилиндр 5',
  167: 'Пропуски: Цилиндр 6',
  168: 'Пропуски: Цилиндр 7',
  169: 'Пропуски: Цилиндр 8'
};

const MODE06_TID_NAMES: Record<number, string> = {
  1: 'Порог богатая → бедная',
  2: 'Порог бедная → богатая',
  3: 'Низкое напряжение переключения',
  4: 'Высокое напряжение переключения',
  5: 'Время переключения богатая → бедная',
  6: 'Время переключения бедная → богатая',
  7: 'Мин. напряжение датчика',
  8: 'Макс. напряжение датчика',
  9: 'Период между переключениями',
  10: 'Период датчика',
  11: 'Счётчик пропусков (EWMA, последние 10 циклов)',
  12: 'Счётчик пропусков (текущий цикл вождения)'
};

export interface Mode06FormulaSpec {
  formula: string;
  unit: string;
  decimals: number;
  signed: boolean;
  mul: number;
  offset: number;
}

/**
 * Формирует безопасную RPN-формулу масштабирования 2-байтного значения Mode 06
 * по коду единицы измерения UASID (SAE J1979 Table B.1).
 */
export function buildMode06Formula(uasid: string | number): Mode06FormulaSpec {
  const uasidNum =
    typeof uasid === 'number'
      ? uasid & 0xff
      : Number.parseInt(String(uasid || '01').replace(/[^0-9A-Fa-f]/g, ''), 16) & 0xff;
  const scale: UasidScale = MODE06_UASID_TABLE[uasidNum] || {
    mul: 1,
    unit: '',
    signed: uasidNum >= 0x80
  };
  const rawExpr = scale.signed ? 'S16(A, B)' : 'U16(A, B)';
  const offset = scale.offset || 0;
  let formula = scale.mul === 1 ? rawExpr : `${rawExpr} * ${scale.mul}`;
  if (offset > 0) {
    formula = `${formula} + ${offset}`;
  } else if (offset < 0) {
    formula = `${formula} - ${Math.abs(offset)}`;
  }

  let decimals = 0;
  if (scale.mul < 0.001) decimals = 4;
  else if (scale.mul < 0.01) decimals = 3;
  else if (scale.mul < 0.1) decimals = 2;
  else if (scale.mul < 1) decimals = 1;

  return {
    formula,
    unit: scale.unit || '',
    decimals,
    signed: scale.signed,
    mul: scale.mul,
    offset
  };
}

/**
 * Генерирует определение живого пользовательского PID из результата бортового теста Mode 06
 * (команда `06 <MID>`, разбор нужного `TID` и масштабирование по SAE J1979 UASID).
 */
export function createCustomPidFromMode06Test(
  test: Mode06TestResult,
  options?: { header?: string; rxFilter?: string }
): CustomPidDef {
  const midHex = String(test?.mid || '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0');
  const tidHex = String(test?.tid || '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0');
  if (!/^[0-9A-F]{2}$/.test(midHex) || !/^[0-9A-F]{2}$/.test(tidHex)) {
    throw new Error('Некорректные коды MID/TID теста Mode 06');
  }
  const uasidHex = String(test?.uasid || '01')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0');
  const spec = buildMode06Formula(uasidHex);
  const midLabel = String(test.midName || `MID $${midHex}`).trim();
  const tidLabel = String(test.tidName || `TID $${tidHex}`).trim();
  const shortBase = midLabel.length > 22 ? `${midLabel.slice(0, 21)}…` : midLabel;

  return {
    id: `m6_${midHex.toLowerCase()}_${tidHex.toLowerCase()}`,
    title: `${midLabel}: ${tidLabel}`,
    shortTitle: `${shortBase} (${tidHex})`,
    cmd: `06${midHex}`,
    header: options?.header ? String(options.header).replace(/\s+/g, '').toUpperCase() : '',
    rxFilter: options?.rxFilter ? String(options.rxFilter).replace(/\s+/g, '').toUpperCase() : '',
    formula: spec.formula,
    unit: String(test.unit || spec.unit || ''),
    decimals: spec.decimals,
    priority: 3,
    mode06: {
      mid: midHex,
      tid: tidHex,
      uasid: uasidHex
    },
    supported: true
  };
}

// Типовые адреса CAN 11-bit блоков для сканера ЭБУ (ISO 15765-4 / ISO 14229)
export const STANDARD_CAN11_ECUS: UdsEcuTarget[] = [
  { tx: '7E0', rx: '7E8', name: 'Двигатель (ECM / PCM)' },
  { tx: '7E1', rx: '7E9', name: 'Трансмиссия (TCM / АКПП)' },
  { tx: '7E2', rx: '7EA', name: 'Гибрид / Вспомогательный силовой блок' },
  { tx: '7E3', rx: '7EB', name: 'Доп. модуль силовой установки #3' },
  { tx: '7E4', rx: '7EC', name: 'Батарея / HV BMS (EV / Hybrid)' },
  { tx: '7E5', rx: '7ED', name: 'Доп. модуль #5' },
  { tx: '7E6', rx: '7EE', name: 'Доп. модуль #6' },
  { tx: '7E7', rx: '7EF', name: 'Доп. модуль #7' }
];

const READ_ONLY_DIAG_SIDS: ReadonlySet<string> = new Set([
  '01',
  '02',
  '05',
  '06',
  '09',
  '1A',
  '21',
  '22',
  '23'
]);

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
      const shResp = await this.elm.send(`AT SH ${this.profile.defaultHeader}`, 600);
      if (st && this.elm.state !== st) {
        st.updateFromCommand(`AT SH ${this.profile.defaultHeader}`, shResp);
      }
      this._activeHeader = this.profile.defaultHeader;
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

  async _ensureBusTarget(
    header: string | null | undefined,
    rxFilter: string | null | undefined
  ): Promise<void> {
    const targetHdr =
      header || this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : '');
    const targetRx = rxFilter || '';
    const st = this._getElmState();

    if (targetHdr) {
      const needHeader = st
        ? !st.isAlreadySet(`AT SH ${targetHdr}`)
        : targetHdr !== this._activeHeader;
      if (needHeader) {
        const resp = await this._sendAt(`AT SH ${targetHdr}`, 500);
        if (ElmBusTracker.isOkResponse(resp)) {
          this._activeHeader = targetHdr;
        }
      }
    }
    const elmOpts = getActiveElmOptions();
    const useAtcmOpt = this._isCanBus() && elmOpts.optimizeAtcraWithAtcm;

    if (targetRx) {
      if (st?.applyRxFilter && useAtcmOpt) {
        const resp = await st
          .applyRxFilter(this.elm, targetRx, {
            optimizeAtcraWithAtcm: true,
            is29Bit: this.busFormat === 'CAN_29BIT',
            timeoutMs: 500
          })
          .catch(() => '');
        if (ElmBusTracker.isOkResponse(resp)) {
          this._activeRxFilter = st.isOpenCanMask?.() ? '' : targetRx;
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

  /**
   * Извлекает и масштабирует значение заданного теста `(MID, TID)` из полезной нагрузки Mode 06 (`46 ...`).
   */
  static decodeMode06TestValue(
    payloadBytes: Uint8Array,
    mode06: Mode06SensorMeta,
    formula: string | null = null,
    formulaEngine: FormulaEngine = new FormulaEngine()
  ): number | null {
    if (!payloadBytes || payloadBytes.length < 10 || payloadBytes[0] !== 0x46) return null;
    const targetMid = Number.parseInt(mode06.mid, 16);
    const targetTid = Number.parseInt(mode06.tid, 16);
    if (!Number.isFinite(targetMid) || !Number.isFinite(targetTid)) return null;
    const expectedUasid = mode06.uasid ? Number.parseInt(mode06.uasid, 16) : Number.NaN;

    for (let i = 1; i + 8 < payloadBytes.length; i += 9) {
      const mid = payloadBytes[i];
      const tid = payloadBytes[i + 1];
      const uasid = payloadBytes[i + 2];
      if (mid !== targetMid || tid !== targetTid) continue;
      const valueBytes = payloadBytes.subarray(i + 3, i + 5);
      const useStoredFormula = Boolean(
        formula && (!Number.isFinite(expectedUasid) || uasid === expectedUasid)
      );
      const expr = useStoredFormula && formula ? formula : buildMode06Formula(uasid).formula;
      return formulaEngine.evaluate(expr, valueBytes);
    }
    return null;
  }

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
    const rawFrameLines: string[] = [];

    const extractDataField = (line: string): string => {
      const compact = line.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      if (compact.length > headerHexLen + 2 && (isCan29 || compact.length % 2 === 1)) {
        return compact.slice(headerHexLen);
      }
      return compact;
    };

    const splitCleanLines = (raw: string): string[] =>
      String(raw || '')
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 4 && !/SEARCHING|BUS\s*INIT|OK/i.test(l));

    await this._sendAt('AT CAF 0', 500).catch(() => {});
    await this._sendAt('AT CFC 0', 500).catch(() => {});
    await this._sendAt('AT AL', 500).catch(() => {});

    try {
      const initialRaw = await this.elm.send(`${sfPciHex}${cleanCmd}`, Math.max(timeoutMs, 1800));
      if (IsoTpParser.isNegativeOrEmpty(initialRaw)) {
        return initialRaw;
      }

      const initialLines = splitCleanLines(initialRaw);
      rawFrameLines.push(...initialLines);

      let expectedLen = 0;
      let receivedPayloadBytes = 0;
      let expectedSeq = 1;

      for (const line of initialLines) {
        const dataHex = extractDataField(line);
        if (dataHex.length < 4) continue;
        const pci0 = Number.parseInt(dataHex.slice(0, 2), 16);
        const frameType = pci0 & 0xf0;
        if (frameType === 0x10 && expectedLen === 0) {
          const pci1 = Number.parseInt(dataHex.slice(2, 4), 16);
          expectedLen = ((pci0 & 0x0f) << 8) | pci1;
          const ffDataBytes = Math.max(0, Math.floor((dataHex.length - 4) / 2));
          receivedPayloadBytes = Math.min(expectedLen, Math.min(6, ffDataBytes));
          expectedSeq = 1;
        } else if (frameType === 0x20 && expectedLen > 0) {
          const seq = pci0 & 0x0f;
          if (seq === expectedSeq) {
            const cfBytes = Math.max(0, Math.floor((dataHex.length - 2) / 2));
            receivedPayloadBytes += Math.min(7, cfBytes);
            expectedSeq = (expectedSeq + 1) & 0x0f;
          }
        }
      }

      const maxFlowControlRounds = 16;
      for (
        let round = 0;
        expectedLen > 6 && receivedPayloadBytes < expectedLen && round < maxFlowControlRounds;
        round++
      ) {
        const nextRaw = await this.elm.send(isoTpCtsFrame, Math.max(timeoutMs, 1800));
        if (IsoTpParser.isNegativeOrEmpty(nextRaw)) break;
        const nextLines = splitCleanLines(nextRaw);
        if (nextLines.length === 0) break;

        let progressed = false;
        for (const line of nextLines) {
          rawFrameLines.push(line);
          const dataHex = extractDataField(line);
          if (dataHex.length < 4) continue;
          const pci0 = Number.parseInt(dataHex.slice(0, 2), 16);
          if ((pci0 & 0xf0) === 0x20) {
            const seq = pci0 & 0x0f;
            if (seq === expectedSeq) {
              const cfBytes = Math.max(0, Math.floor((dataHex.length - 2) / 2));
              receivedPayloadBytes += Math.min(7, cfBytes);
              expectedSeq = (expectedSeq + 1) & 0x0f;
              progressed = true;
            }
          }
        }
        if (!progressed) break;
      }

      return rawFrameLines.join('\r');
    } finally {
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
    headerKey: string | null | undefined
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
        const val = this._decodeCustomPid(req.customPid, synthetic);
        if (val !== null) {
          if (!this.latestData.customSensors) this.latestData.customSensors = {};
          this.latestData.customSensors[req.customPid.id] = val;
          this._sensorTimestamps[req.customPid.id] = Date.now();
          if (req.customPid.targetField && !req.customPid.targetField.includes('.')) {
            setTelemetryField(this.latestData, req.customPid.targetField, val);
            this._sensorTimestamps[req.customPid.targetField] = Date.now();
          }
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
        for (const [, payload] of prioritized) {
          batchDecoded += this._decodeMode22MultiPayload(payload, batch.items, batch.header);
          if (batchDecoded >= batch.items.length) break;
        }
        if (batchDecoded >= batch.items.length) {
          for (const it of batch.items) {
            successfulKeys.add(getPollRequestKey(it));
          }
        }
      } else {
        for (const [, payload] of prioritized) {
          for (const item of batch.items) {
            if (!item.customPid) continue;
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
              successfulKeys.add(getPollRequestKey(item));
              batchDecoded += 1;
            }
          }
        }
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
    const list: DtcCode[] = [];
    const isCan = this.busFormat === 'CAN_11BIT' || this.busFormat === 'CAN_29BIT';
    for (const [ecuId, bytes] of parsedMap.entries()) {
      if (!bytes || bytes.length < 2 || bytes[0] !== positiveSid) continue;
      // В CAN (ISO 15765-4 / SAE J1979) байт [1] ответа Mode 03/07/0A всегда является счётчиком DTC
      const maxCount = isCan ? bytes[1] : Number.POSITIVE_INFINITY;
      if (isCan && maxCount === 0) continue;
      const start = isCan ? 2 : 1;
      let ecuDecoded = 0;
      for (let i = start; i + 1 < bytes.length && ecuDecoded < maxCount; i += 2) {
        const b1 = bytes[i];
        const b2 = bytes[i + 1];
        if (b1 === 0x00 && b2 === 0x00) continue;
        const code = _formatDtcBytes(b1, b2);
        list.push({
          code,
          desc: this._lookupDtcDesc(code),
          ecu: ecuId,
          statusByte: isActive ? 0x40 : 0x20,
          isActive,
          statusText
        });
        ecuDecoded += 1;
      }
    }
    return list;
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
            const baseCode = _formatDtcBytes(b1, b2);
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
              ff.dtc = _formatDtcBytes(b1, b2);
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

  static decodeReadinessBytes(a: number, b: number, c: number, d: number): ReadinessResult {
    const milOn = (a & 0x80) !== 0;
    const dtcCount = a & 0x7f;
    const isDiesel = (b & 0x08) !== 0;
    const monitors: ReadinessMonitor[] = [];

    const addMon = (id: string, name: string, supported: boolean, incomplete: boolean): void => {
      monitors.push({
        id,
        name,
        supported: Boolean(supported),
        ready: Boolean(supported && !incomplete),
        statusText: !supported ? 'Не поддерживается' : !incomplete ? 'Готов (OK)' : 'Не завершён'
      });
    };

    // Непрерывные мониторы (Byte B: биты 0..2 supported, биты 4..6 incomplete)
    addMon('misfire', 'Пропуски воспламенения', (b & 0x01) !== 0, (b & 0x10) !== 0);
    addMon('fuel', 'Топливная система', (b & 0x02) !== 0, (b & 0x20) !== 0);
    addMon('components', 'Комплексные компоненты', (b & 0x04) !== 0, (b & 0x40) !== 0);

    // Периодические мониторы (Byte C supported, Byte D incomplete)
    const periodicDefs: Array<[string, string, number]> = isDiesel
      ? [
          ['nmhc', 'Катализатор NMHC', 0],
          ['nox', 'Монитор NOx / SCR', 1],
          ['boost', 'Давление наддува', 3],
          ['exhaustGas', 'Датчик отработавших газов', 5],
          ['pmFilter', 'Сажевый фильтр (DPF / PM)', 6],
          ['egrVvt', 'Система EGR / VVT', 7]
        ]
      : [
          ['catalyst', 'Катализатор', 0],
          ['heatedCat', 'Нагрев катализатора', 1],
          ['evap', 'Система EVAP (пары топлива)', 2],
          ['secAir', 'Вторичный воздух', 3],
          ['acRefrig', 'Хладагент кондиционера', 4],
          ['o2Sensor', 'Датчики кислорода (O2)', 5],
          ['o2Heater', 'Нагреватели датчиков O2', 6],
          ['egrVvt', 'Система EGR / VVT', 7]
        ];

    for (const [id, name, bit] of periodicDefs) {
      const mask = 1 << bit;
      addMon(id, name, (c & mask) !== 0, (d & mask) !== 0);
    }

    return {
      milOn,
      dtcCount,
      ignitionType: isDiesel ? 'Дизель (CI)' : 'Бензин (SI)',
      isDiesel,
      monitors
    };
  }

  static decodeMode06Payload(bytes: Uint8Array): Mode06TestResult[] {
    if (!bytes || bytes.length < 10 || bytes[0] !== 0x46) return [];
    const tests: Mode06TestResult[] = [];
    const toSigned16 = (u16: number): number => (u16 > 0x7fff ? u16 - 0x10000 : u16);

    for (let i = 1; i + 8 < bytes.length; i += 9) {
      const mid = bytes[i];
      const tid = bytes[i + 1];
      const uasid = bytes[i + 2];
      const rawVal = (bytes[i + 3] << 8) | bytes[i + 4];
      const rawMin = (bytes[i + 5] << 8) | bytes[i + 6];
      const rawMax = (bytes[i + 7] << 8) | bytes[i + 8];
      if (mid === 0 && tid === 0 && uasid === 0) continue;

      const scale: UasidScale = MODE06_UASID_TABLE[uasid] || {
        mul: 1,
        unit: '',
        signed: uasid >= 0x80
      };
      const offset = scale.offset || 0;
      const vNum = (scale.signed ? toSigned16(rawVal) : rawVal) * scale.mul + offset;
      const minNum = (scale.signed ? toSigned16(rawMin) : rawMin) * scale.mul + offset;
      const maxNum = (scale.signed ? toSigned16(rawMax) : rawMax) * scale.mul + offset;
      const passed = vNum >= minNum && vNum <= maxNum;

      const midHex = mid.toString(16).toUpperCase().padStart(2, '0');
      const tidHex = tid.toString(16).toUpperCase().padStart(2, '0');
      const midName = MODE06_MID_NAMES[mid] || `MID $${midHex}`;
      const tidName = MODE06_TID_NAMES[tid] || `TID $${tidHex}`;

      tests.push({
        mid: midHex,
        tid: tidHex,
        uasid: uasid.toString(16).toUpperCase().padStart(2, '0'),
        midName,
        tidName,
        value: _round3(vNum),
        min: _round3(minNum),
        max: _round3(maxNum),
        unit: scale.unit || '',
        passed
      });
    }
    return tests;
  }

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
