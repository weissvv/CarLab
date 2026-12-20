/**
 * Универсальный мультимарочный стек диагностики OBD-II (SAE J1979) + CAN ISO-TP (ISO 15765-2/4) + UDS (ISO 14229).
 * Содержит:
 *  - ObdResponseAnalyzer: определение формата шины (CAN 11/29-bit, KWP, ISO 9141, J1850) по AT DPN и структуре кадров
 *  - IsoTpParser: сборка однокадровых и многокадровых ответов (ISO-TP SF/FF/CF, ELM 0:/1:, разделение по ECU Header)
 *  - ObdQueueOptimizer: пакетный опрос Multi-PID на CAN (до 6 PID в запросе) с автооткатом + обучение числа кадров
 *  - Obd2Protocol: автоопределение шины, bitmask discovery 0100..01A0, планировщик Fast/Med/Slow, DTC 03/07/0A + UDS 19 02,
 *    Freeze Frame 02, VIN/CalID 09, сканер ЭБУ, поддержка профильных UDS/OBDb/Torque PID.
 */

import { ElmState } from '../elm-state';
import { FormulaEngine } from '../formula-engine';
import type {
  BusFormat,
  CustomPidDef,
  DiscoveredEcu,
  DtcCode,
  EcuInfo,
  ElmStateProtocolLike,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ObdbBitFormat,
  ReadinessMonitor,
  ReadinessResult,
  SensorDefinition,
  TelemetryData,
  UdsEcuTarget,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import { ItelmaM73Protocol } from './m73';

export type NumericTelemetryKey = {
  [K in keyof TelemetryData]: TelemetryData[K] extends number ? K : never;
}[keyof TelemetryData];

export interface StandardMode01PidDef {
  pid: string;
  id: string;
  targetField: NumericTelemetryKey;
  bytes: number;
  priority: number;
  title: string;
  unit: string;
  decimals: number;
  decode: (b: Uint8Array) => number;
}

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
  targetField: string | null;
  responsePrefix: string | null;
  supported: boolean;
}

export interface ObdPollRequest {
  isStandardMode01: boolean;
  pidHex: string | null;
  cmd: string;
  header: string;
  rxFilter: string;
  def?: StandardMode01PidDef;
  customPid?: NormalizedCustomPid;
}

export interface ObdPollBatch {
  isMulti: boolean;
  header: string | null;
  rxFilter: string | null;
  cmd: string;
  items: ObdPollRequest[];
}

export interface EngineParamsInput {
  displacementL?: number;
  volumetricEfficiency?: number;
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
 * Анализатор формата ответа ELM327 (по AT DPN и эвристике заголовков кадров).
 */
export const ObdResponseAnalyzer = {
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

    let can11 = 0;
    let can29 = 0;
    let kwp = 0;
    for (const line of lines) {
      if (
        /^7[E-F][0-9A-F]/.test(line) ||
        (/^[0-7][0-9A-F]{2}(0[1-7]|1[0-9A-F]|2[0-9A-F])/.test(line) && line.length % 2 === 1)
      ) {
        can11 += 3;
      }
      if (/^18DA[0-9A-F]{4}/.test(line) || /^18DB[0-9A-F]{4}/.test(line)) {
        can29 += 4;
      }
      if (/^(486B|8[0-9A-F]F1|C[0-9A-F]F1)/.test(line)) {
        kwp += 3;
      }
    }
    if (can29 >= can11 && can29 >= kwp && can29 > 0) return 'CAN_29BIT';
    if (can11 >= kwp && can11 > 0) return 'CAN_11BIT';
    if (kwp > 0) return 'KWP';
    return 'UNKNOWN';
  }
};

/**
 * Парсер ISO-TP (ISO 15765-2) и классических кадров OBD-II/KWP2000 с разделением по ECU Header.
 */
export const IsoTpParser = {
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
    expectedSidHex = ''
  ): Map<string, Uint8Array> {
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
      fmt = ObdResponseAnalyzer.analyzeResponseFormat(cleanLines.join('\n'));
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

    for (const line of cleanLines) {
      // Формат без заголовков с префиксом длины (например "014" перед "0:490201...")
      if (/^[0-9A-F]{3}$/.test(line)) {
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
        if (stripped.length > 0) result.set(ecuId, stripped);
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

/**
 * Оптимизатор очереди запросов OBD-II (аналог OBDRequestQueueOptimizer в Car Scanner):
 * - Склеивает до 6 Mode 01 PID в один CAN-запрос (01 0C 0D 05 0F 11 04)
 * - Автоматически откатывает multi-PID при отказе ЭБУ/адаптера
 * - Обучается ожидаемому количеству строк ответа (суффикс 1..N для 0-мс закрытия кадра)
 */
export class ObdQueueOptimizer {
  multiPidEnabled = true;
  maxBatchSize = 6;
  disabledMultiHeaders = new Set<string>();
  expectedFrames = new Map<string, number>();
  disabledSuffixCmds = new Set<string>();
  suffixSupported: boolean | null = null;
  pidByteLengths = new Map<string, number>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.multiPidEnabled = true;
    this.maxBatchSize = 6;
    this.disabledMultiHeaders = new Set();
    this.expectedFrames = new Map();
    this.disabledSuffixCmds = new Set();
    this.suffixSupported = null;
    this.pidByteLengths = new Map();
  }

  isMultiPidAllowed(headerKey: string | null | undefined, busFormat: BusFormat): boolean {
    if (!this.multiPidEnabled) return false;
    if (busFormat !== 'CAN_11BIT' && busFormat !== 'CAN_29BIT') return false;
    return !this.disabledMultiHeaders.has(headerKey || 'DEFAULT');
  }

  disableMultiPidForHeader(headerKey: string | null | undefined): void {
    this.disabledMultiHeaders.add(headerKey || 'DEFAULT');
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

  buildBatches(requests: ObdPollRequest[], busFormat: BusFormat): ObdPollBatch[] {
    // Группируем по (header || 'DEFAULT', rxFilter || '') чтобы минимизировать переключения AT SH / AT CRA
    const groups = new Map<
      string,
      { header: string | null; rxFilter: string | null; items: ObdPollRequest[] }
    >();
    for (const req of requests) {
      const hdr = req.header || 'DEFAULT';
      const rx = req.rxFilter || '';
      const key = `${hdr}|${rx}`;
      let grp = groups.get(key);
      if (!grp) {
        grp = { header: req.header || null, rxFilter: req.rxFilter || null, items: [] };
        groups.set(key, grp);
      }
      grp.items.push(req);
    }

    const batches: ObdPollBatch[] = [];
    for (const grp of groups.values()) {
      const canMulti = this.isMultiPidAllowed(grp.header || 'DEFAULT', busFormat);
      const mode01Items: ObdPollRequest[] = [];
      const otherItems: ObdPollRequest[] = [];

      for (const item of grp.items) {
        if (canMulti && item.isStandardMode01 && item.pidHex && /^[0-9A-F]{2}$/.test(item.pidHex)) {
          mode01Items.push(item);
        } else {
          otherItems.push(item);
        }
      }

      // Формируем пачки по maxBatchSize (до 6 PID на CAN)
      for (let i = 0; i < mode01Items.length; i += this.maxBatchSize) {
        const slice = mode01Items.slice(i, i + this.maxBatchSize);
        if (slice.length > 1) {
          batches.push({
            isMulti: true,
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

      for (const item of otherItems) {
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
    if (lines && lines >= 1 && lines <= 9 && /^[0-9A-F]{4,14}$/.test(baseCmd)) {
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

// Стандартные PID Mode 01 (SAE J1979) с точными формулами и приоритетом опроса
export const STANDARD_MODE01_PIDS: StandardMode01PidDef[] = [
  {
    pid: '0C',
    id: 'rpm',
    targetField: 'rpm',
    bytes: 2,
    priority: 1,
    title: 'Обороты двигателя',
    unit: 'об/мин',
    decimals: 0,
    decode: (b) => Math.round(((b[0] << 8) | b[1]) / 4)
  },
  {
    pid: '0D',
    id: 'speed',
    targetField: 'speed',
    bytes: 1,
    priority: 1,
    title: 'Скорость автомобиля',
    unit: 'км/ч',
    decimals: 0,
    decode: (b) => b[0]
  },
  {
    pid: '11',
    id: 'throttle',
    targetField: 'throttle',
    bytes: 1,
    priority: 1,
    title: 'Положение дросселя',
    unit: '%',
    decimals: 1,
    decode: (b) => _round1((b[0] * 100) / 255)
  },
  {
    pid: '04',
    id: 'calcLoad',
    targetField: 'calcLoad',
    bytes: 1,
    priority: 1,
    title: 'Расчётная нагрузка ДВС',
    unit: '%',
    decimals: 1,
    decode: (b) => _round1((b[0] * 100) / 255)
  },
  {
    pid: '10',
    id: 'maf',
    targetField: 'maf',
    bytes: 2,
    priority: 1,
    title: 'Расход воздуха (ДМРВ)',
    unit: 'кг/ч',
    decimals: 1,
    decode: (b) => _round1((((b[0] << 8) | b[1]) / 100) * 3.6)
  },
  {
    pid: '0B',
    id: 'mapKpa',
    targetField: 'mapKpa',
    bytes: 1,
    priority: 1,
    title: 'Давление во впуске (MAP)',
    unit: 'кПа',
    decimals: 0,
    decode: (b) => b[0]
  },
  {
    pid: '0E',
    id: 'spark',
    targetField: 'spark',
    bytes: 1,
    priority: 1,
    title: 'Угол опережения (УОЗ)',
    unit: '°',
    decimals: 1,
    decode: (b) => _round1(b[0] / 2 - 64)
  },

  {
    pid: '06',
    id: 'stft',
    targetField: 'stft',
    bytes: 1,
    priority: 3,
    title: 'Краткосрочная корр. (STFT)',
    unit: '%',
    decimals: 2,
    decode: (b) => _round2(((b[0] - 128) * 100) / 128)
  },
  {
    pid: '07',
    id: 'ltft',
    targetField: 'ltft',
    bytes: 1,
    priority: 3,
    title: 'Долгосрочная корр. (LTFT)',
    unit: '%',
    decimals: 2,
    decode: (b) => _round2(((b[0] - 128) * 100) / 128)
  },
  {
    pid: '14',
    id: 'o2Volt',
    targetField: 'o2Volt',
    bytes: 2,
    priority: 3,
    title: 'Датчик кислорода B1S1',
    unit: 'В',
    decimals: 3,
    decode: (b) => _round3(b[0] / 200)
  },
  {
    pid: '15',
    id: 'o2Volt2',
    targetField: 'o2Volt2',
    bytes: 2,
    priority: 3,
    title: 'Датчик кислорода B1S2',
    unit: 'В',
    decimals: 3,
    decode: (b) => _round3(b[0] / 200)
  },
  {
    pid: '0A',
    id: 'fuelPressure',
    targetField: 'fuelPressureKpa',
    bytes: 1,
    priority: 3,
    title: 'Давление топлива',
    unit: 'кПа',
    decimals: 0,
    decode: (b) => b[0] * 3
  },
  {
    pid: '5E',
    id: 'fuelRate',
    targetField: 'fuelRate',
    bytes: 2,
    priority: 3,
    title: 'Расход топлива ДВС',
    unit: 'л/ч',
    decimals: 2,
    decode: (b) => _round2(((b[0] << 8) | b[1]) / 20)
  },
  {
    pid: '44',
    id: 'targetLambda',
    targetField: 'targetLambda',
    bytes: 2,
    priority: 3,
    title: 'Заданная лямбда (EQ)',
    unit: 'λ',
    decimals: 3,
    decode: (b) => _round3((((b[0] << 8) | b[1]) * 2) / 65536)
  },
  {
    pid: '2E',
    id: 'purgeRate',
    targetField: 'purgeRate',
    bytes: 1,
    priority: 3,
    title: 'Продувка адсорбера (EVAP)',
    unit: '%',
    decimals: 1,
    decode: (b) => _round1((b[0] * 100) / 255)
  },

  {
    pid: '05',
    id: 'temp',
    targetField: 'temp',
    bytes: 1,
    priority: 6,
    title: 'Температура ОЖ',
    unit: '°C',
    decimals: 0,
    decode: (b) => b[0] - 40
  },
  {
    pid: '0F',
    id: 'intakeTemp',
    targetField: 'intakeTemp',
    bytes: 1,
    priority: 6,
    title: 'Температура впуска (IAT)',
    unit: '°C',
    decimals: 0,
    decode: (b) => b[0] - 40
  },
  {
    pid: '42',
    id: 'voltage',
    targetField: 'voltage',
    bytes: 2,
    priority: 6,
    title: 'Напряжение ЭБУ',
    unit: 'В',
    decimals: 2,
    decode: (b) => _round2(((b[0] << 8) | b[1]) / 1000)
  },
  {
    pid: '33',
    id: 'baroKpa',
    targetField: 'baroKpa',
    bytes: 1,
    priority: 8,
    title: 'Барометрическое давление',
    unit: 'кПа',
    decimals: 0,
    decode: (b) => b[0]
  },
  {
    pid: '2F',
    id: 'fuelLevel',
    targetField: 'fuelLevel',
    bytes: 1,
    priority: 8,
    title: 'Уровень топлива',
    unit: '%',
    decimals: 1,
    decode: (b) => _round1((b[0] * 100) / 255)
  },
  {
    pid: '5C',
    id: 'oilTemp',
    targetField: 'oilTemp',
    bytes: 1,
    priority: 8,
    title: 'Температура масла ДВС',
    unit: '°C',
    decimals: 0,
    decode: (b) => b[0] - 40
  },
  {
    pid: '46',
    id: 'ambientTemp',
    targetField: 'ambientTemp',
    bytes: 1,
    priority: 8,
    title: 'Температура наружного воздуха',
    unit: '°C',
    decimals: 0,
    decode: (b) => b[0] - 40
  },
  {
    pid: '3C',
    id: 'catTemp1',
    targetField: 'catTemp1',
    bytes: 2,
    priority: 8,
    title: 'Температура катализатора B1S1',
    unit: '°C',
    decimals: 1,
    decode: (b) => _round1(((b[0] << 8) | b[1]) / 10 - 40)
  },
  {
    pid: '1F',
    id: 'runTimeSec',
    targetField: 'runTimeSec',
    bytes: 2,
    priority: 8,
    title: 'Время работы после пуска',
    unit: 'с',
    decimals: 0,
    decode: (b) => (b[0] << 8) | b[1]
  },
  {
    pid: '43',
    id: 'frlLoad',
    targetField: 'frlLoad',
    bytes: 2,
    priority: 3,
    title: 'Абсолютная нагрузка',
    unit: '%',
    decimals: 1,
    decode: (b) => _round1((((b[0] << 8) | b[1]) * 100) / 255)
  }
];

const MODE01_BY_HEX = new Map<string, StandardMode01PidDef>(
  STANDARD_MODE01_PIDS.map((p) => [p.pid, p])
);

// Расширенный справочник стандартных кодов OBD-II (SAE J2012)
export const OBD2_DTC_DICTIONARY: Record<string, string> = {
  P0010: 'Неисправность цепи привода фазорегулятора впускного распредвала (Банк 1)',
  P0011: 'Чрезмерное опережение фаз впускного распредвала (Банк 1)',
  P0012: 'Чрезмерное запаздывание фаз впускного распредвала (Банк 1)',
  P0013: 'Неисправность цепи привода фазорегулятора выпускного распредвала (Банк 1)',
  P0014: 'Чрезмерное опережение фаз выпускного распредвала (Банк 1)',
  P0016: 'Нарушение синхронизации датчиков коленвала и распредвала (Банк 1, датчик A)',
  P0017: 'Нарушение синхронизации датчиков коленвала и распредвала (Банк 1, датчик B)',
  P0030: 'Неисправность цепи нагревателя датчика кислорода (Банк 1, датчик 1)',
  P0036: 'Неисправность цепи нагревателя датчика кислорода (Банк 1, датчик 2)',
  P0087: 'Слишком низкое давление топлива в рампе / системе',
  P0088: 'Слишком высокое давление топлива в рампе / системе',
  P0100: 'Неисправность цепи датчика массового расхода воздуха (MAF)',
  P0101: 'Выход сигнала MAF за допустимый диапазон / производительность',
  P0102: 'Низкий уровень сигнала датчика расхода воздуха (MAF)',
  P0103: 'Высокий уровень сигнала датчика расхода воздуха (MAF)',
  P0105: 'Неисправность цепи датчика абсолютного давления во впуске (MAP)',
  P0106: 'Выход сигнала MAP/BARO за допустимый диапазон',
  P0107: 'Низкий уровень сигнала датчика MAP',
  P0108: 'Высокий уровень сигнала датчика MAP',
  P0110: 'Неисправность цепи датчика температуры впускного воздуха (IAT)',
  P0112: 'Низкий уровень сигнала датчика температуры впуска (IAT)',
  P0113: 'Высокий уровень сигнала датчика температуры впуска (IAT)',
  P0115: 'Неисправность цепи датчика температуры ОЖ (ECT)',
  P0116: 'Выход сигнала датчика температуры ОЖ за диапазон',
  P0117: 'Низкий уровень сигнала датчика температуры ОЖ (ECT)',
  P0118: 'Высокий уровень сигнала датчика температуры ОЖ (ECT)',
  P0120: 'Неисправность цепи датчика положения дроссельной заслонки (TPS A)',
  P0121: 'Выход сигнала TPS A за допустимый диапазон',
  P0122: 'Низкий уровень сигнала TPS A',
  P0123: 'Высокий уровень сигнала TPS A',
  P0128: 'Температура ОЖ ниже температуры открытия термостата',
  P0130: 'Неисправность цепи датчика кислорода (Банк 1, датчик 1)',
  P0131: 'Низкое напряжение датчика кислорода (Банк 1, датчик 1)',
  P0132: 'Высокое напряжение датчика кислорода (Банк 1, датчик 1)',
  P0133: 'Медленный отклик датчика кислорода (Банк 1, датчик 1)',
  P0134: 'Нет активности датчика кислорода (Банк 1, датчик 1)',
  P0135: 'Неисправность нагревателя датчика кислорода (Банк 1, датчик 1)',
  P0136: 'Неисправность цепи датчика кислорода (Банк 1, датчик 2)',
  P0137: 'Низкое напряжение датчика кислорода (Банк 1, датчик 2)',
  P0138: 'Высокое напряжение датчика кислорода (Банк 1, датчик 2)',
  P0140: 'Нет активности датчика кислорода (Банк 1, датчик 2)',
  P0141: 'Неисправность нагревателя датчика кислорода (Банк 1, датчик 2)',
  P0171: 'Слишком бедная топливовоздушная смесь (Банк 1)',
  P0172: 'Слишком богатая топливовоздушная смесь (Банк 1)',
  P0174: 'Слишком бедная топливовоздушная смесь (Банк 2)',
  P0175: 'Слишком богатая топливовоздушная смесь (Банк 2)',
  P0201: 'Неисправность цепи форсунки цилиндра 1',
  P0202: 'Неисправность цепи форсунки цилиндра 2',
  P0203: 'Неисправность цепи форсунки цилиндра 3',
  P0204: 'Неисправность цепи форсунки цилиндра 4',
  P0205: 'Неисправность цепи форсунки цилиндра 5',
  P0206: 'Неисправность цепи форсунки цилиндра 6',
  P0234: 'Превышение давления наддува турбокомпрессора',
  P0299: 'Недостаточное давление наддува турбокомпрессора',
  P0300: 'Обнаружены случайные / множественные пропуски воспламенения',
  P0301: 'Пропуски воспламенения в цилиндре 1',
  P0302: 'Пропуски воспламенения в цилиндре 2',
  P0303: 'Пропуски воспламенения в цилиндре 3',
  P0304: 'Пропуски воспламенения в цилиндре 4',
  P0305: 'Пропуски воспламенения в цилиндре 5',
  P0306: 'Пропуски воспламенения в цилиндре 6',
  P0325: 'Неисправность цепи датчика детонации 1 (Банк 1)',
  P0335: 'Неисправность цепи датчика положения коленвала (CKP)',
  P0340: 'Неисправность цепи датчика положения распредвала (CMP)',
  P0351: 'Неисправность первичной/вторичной цепи катушки зажигания A',
  P0352: 'Неисправность первичной/вторичной цепи катушки зажигания B',
  P0353: 'Неисправность первичной/вторичной цепи катушки зажигания C',
  P0354: 'Неисправность первичной/вторичной цепи катушки зажигания D',
  P0400: 'Нарушение рециркуляции отработавших газов (EGR)',
  P0401: 'Недостаточный поток рециркуляции отработавших газов (EGR)',
  P0420: 'Эффективность катализатора ниже порога (Банк 1)',
  P0430: 'Эффективность катализатора ниже порога (Банк 2)',
  P0440: 'Неисправность системы улавливания паров топлива (EVAP)',
  P0441: 'Некорректный расход продувки системы EVAP',
  P0442: 'Обнаружена малая утечка в системе EVAP',
  P0443: 'Неисправность цепи клапана продувки адсорбера (EVAP)',
  P0455: 'Обнаружена крупная утечка в системе EVAP',
  P0500: 'Неисправность датчика скорости автомобиля (VSS)',
  P0505: 'Неисправность системы регулирования холостого хода',
  P0506: 'Обороты холостого хода ниже заданных',
  P0507: 'Обороты холостого хода выше заданных',
  P0562: 'Пониженное напряжение бортовой сети',
  P0563: 'Повышенное напряжение бортовой сети',
  P0606: 'Внутренняя ошибка процессора ЭБУ (ECM/PCM)',
  P0700: 'Запрос индикации неисправности блока управления АКПП (TCM)',
  P2004: 'Заклинивание заслонки впускного коллектора в открытом положении',
  P2101: 'Неисправность цепи/диапазона привода электронной дроссельной заслонки',
  P2138: 'Несоответствие сигналов датчиков педали акселератора D/E',
  P2187: 'Слишком бедная смесь на холостом ходу (Банк 1)',
  P2188: 'Слишком богатая смесь на холостом ходу (Банк 1)',
  U0100: 'Потеря связи с блоком управления двигателем (ECM/PCM)',
  U0101: 'Потеря связи с блоком управления трансмиссией (TCM)',
  U0121: 'Потеря связи с блоком управления ABS',
  U0140: 'Потеря связи с блоком кузовной электроники (BCM)',
  U0155: 'Потеря связи с панелью приборов (IPC)'
};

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

export class Obd2Protocol extends BaseProtocol {
  static STANDARD_MODE01_PIDS = STANDARD_MODE01_PIDS;
  static OBD2_DTC_DICTIONARY = OBD2_DTC_DICTIONARY;
  static STANDARD_CAN11_ECUS = STANDARD_CAN11_ECUS;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  formulaEngine: FormulaEngine;
  optimizer: ObdQueueOptimizer;
  detectedProtocolCode: string | null = null;
  detectedProtocolName = 'Не определён';
  busFormat: BusFormat = 'UNKNOWN';
  supportedMode01Pids = new Set<string>();
  discoveredEcus: DiscoveredEcu[] = [];
  customPids: NormalizedCustomPid[] = [];
  _pollCycleCount = 0;
  _lastVoltageAt = 0;
  _activeHeader: string | null = null;
  _activeRxFilter: string | null = null;
  _lastFuelCalcTs = 0;
  engineDisplacementL: number;
  volumetricEfficiency: number;
  private _fallbackState: ElmState | null = null;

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
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      freezeFrame: true,
      readiness: true,
      mode06: true,
      canScan: true,
      obd2: true,
      udsScan: Boolean(this.profile.enableUdsScan)
    });

    this.formulaEngine = new FormulaEngine();
    this.optimizer = new ObdQueueOptimizer();
    this.engineDisplacementL =
      Number(this.profile.engineDisplacementL) > 0 ? Number(this.profile.engineDisplacementL) : 1.6;
    this.volumetricEfficiency =
      Number(this.profile.volumetricEfficiency) > 0
        ? Number(this.profile.volumetricEfficiency)
        : 0.85;

    this._loadProfilePids();
  }

  setEngineParams({ displacementL, volumetricEfficiency }: EngineParamsInput = {}): void {
    const disp = Number(displacementL);
    const ve = Number(volumetricEfficiency);
    if (Number.isFinite(disp) && disp >= 0.4 && disp <= 12.0) {
      this.engineDisplacementL = disp;
    }
    if (Number.isFinite(ve) && ve >= 0.3 && ve <= 1.5) {
      this.volumetricEfficiency = ve;
    }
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

  _getElmState(): ElmStateProtocolLike | null {
    if (this.elm?.state) return this.elm.state;
    if (!this._fallbackState) {
      this._fallbackState = new ElmState();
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

  _loadProfilePids(): void {
    this.customPids = [];
    const defs: SensorDefinition[] = [];
    for (const p of STANDARD_MODE01_PIDS) {
      defs.push({
        id: p.id,
        title: p.title,
        unit: p.unit,
        decimals: p.decimals,
        category: 'obd2',
        targetField: p.targetField,
        pidHex: p.pid
      });
    }
    const list: CustomPidDef[] = Array.isArray(this.profile.customPids)
      ? this.profile.customPids
      : [];
    for (const item of list) {
      if (!item?.id || !item.cmd) continue;
      const pidObj: NormalizedCustomPid = {
        id: String(item.id),
        title: String(item.title || item.name || item.id),
        shortTitle: String(item.shortTitle || item.title || item.id),
        cmd: String(item.cmd).replace(/\s+/g, '').toUpperCase(),
        header: item.header
          ? String(item.header).replace(/\s+/g, '').toUpperCase()
          : this.profile.defaultHeader || '',
        rxFilter: item.rxFilter ? String(item.rxFilter).replace(/\s+/g, '').toUpperCase() : '',
        formula: item.formula || null,
        fmt: item.fmt || null,
        unit: String(item.unit || ''),
        decimals: item.decimals !== undefined && Number.isFinite(item.decimals) ? item.decimals : 2,
        priority: item.priority !== undefined && Number.isFinite(item.priority) ? item.priority : 3,
        targetField: item.targetField || null,
        responsePrefix: item.responsePrefix
          ? String(item.responsePrefix).replace(/\s+/g, '').toUpperCase()
          : null,
        supported: item.supported !== false
      };
      this.customPids.push(pidObj);
      defs.push({
        id: pidObj.id,
        title: pidObj.title,
        unit: pidObj.unit,
        decimals: pidObj.decimals,
        category: 'custom',
        targetField: pidObj.targetField || `customSensors.${pidObj.id}`,
        isCustom: true
      });
    }
    this.sensorRegistry.setDefinitions(defs);
  }

  _parseBitmaskSupport(bytes: Uint8Array, baseOffset: number): boolean {
    // bytes[0] = 0x41, bytes[1] = baseOffset (0x00, 0x20, ...), bytes[2..5] = 4-byte bitmask
    if (!bytes || bytes.length < 6) return false;
    let start = 0;
    if (bytes[0] === 0x41 && bytes[1] === baseOffset) {
      start = 2;
    } else {
      // Ищем пару [0x41, baseOffset]
      let found = -1;
      for (let i = 0; i + 5 < bytes.length; i++) {
        if (bytes[i] === 0x41 && bytes[i + 1] === baseOffset) {
          found = i + 2;
          break;
        }
      }
      if (found === -1) return false;
      start = found;
    }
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

  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.optimizer.reset();
    this.supportedMode01Pids.clear();
    this.discoveredEcus = [];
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

    for (const cmd of [
      'AT E0',
      'AT L0',
      'AT S0',
      'AT H1',
      'AT AL',
      'AT CAF 1',
      'AT AT 1',
      'AT ST 32'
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

    // Пробный запрос 0100 — запускает автопоиск протокола шины и возвращает первую маску поддерживаемых PID
    this.elm.log('info', 'Автоопределение шины OBD-II (01 00)...');
    const probeRaw = await this.elm.send('0100', 4500);
    if (IsoTpParser.isNegativeOrEmpty(probeRaw)) {
      throw new Error(
        'ЭБУ автомобиля не ответил на OBD-II запрос 01 00. Проверьте зажигание и выбранный профиль.'
      );
    }

    const dpnRaw = await this.elm.send('AT DPN', 600).catch(() => '');
    this.detectedProtocolCode = ObdResponseAnalyzer.parseProtocolNumber(dpnRaw);
    this.detectedProtocolName = ObdResponseAnalyzer.getProtocolName(this.detectedProtocolCode);
    this.busFormat = ObdResponseAnalyzer.getFormatFromProtocol(this.detectedProtocolCode);
    if (this.busFormat === 'UNKNOWN') {
      this.busFormat = ObdResponseAnalyzer.analyzeResponseFormat(probeRaw);
    }

    const parsed0100 = IsoTpParser.parse(probeRaw, this.busFormat, '01');
    if (parsed0100.size === 0) {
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

    // Дочитываем маски поддерживаемых PID 0120, 0140, 0160, 0180, 01A0
    const maskOffsets = [0x20, 0x40, 0x60, 0x80, 0xa0];
    for (const off of maskOffsets) {
      if (!hasNext) break;
      const pidHex = off.toString(16).toUpperCase().padStart(2, '0');
      try {
        const resp = await this.elm.send(`01${pidHex}`, 1500);
        if (IsoTpParser.isNegativeOrEmpty(resp)) break;
        const map = IsoTpParser.parse(resp, this.busFormat, '01');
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

    // На CAN-шине включаем ST-сегментацию (если доступна) и ускоренный адаптивный тайминг
    if (this.busFormat === 'CAN_11BIT' || this.busFormat === 'CAN_29BIT') {
      if (st?.supportsST) {
        await st.sendIfChanged(this.elm, 'STCSEGR1', 500).catch(() => {});
        await st.sendIfChanged(this.elm, 'STCSEGT1', 500).catch(() => {});
      }
      // Настраиваем ускоренный адаптивный тайминг AT AT 2 + AT ST 19 (~100 мс) для живого опроса
      await this._sendAt('AT AT 2', 500).catch(() => {});
      await this._sendAt('AT ST 19', 500).catch(() => {});
    } else {
      // На не-CAN шинах суффикс числа строк CAN отключаем
      this.optimizer.suffixSupported = false;
    }

    // Тестируем профильные кастомные PID, чтобы не тормозить опрос неподдерживаемыми DID
    if (this.customPids.length > 0 && this.profile.autoTestCustomPids !== false) {
      await this.testProfilePids();
    }

    this.isInitialized = true;
    this.elm.log(
      'info',
      `OBD-II готов: ${this.detectedProtocolName} (${this.busFormat}), найдено PID: ${this.supportedMode01Pids.size}, ЭБУ: ${this.discoveredEcus.map((e) => e.rx).join(', ') || '1'}`
    );
    return true;
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    if (this.elm?.isConnected) {
      await this.elm.send('AT PC', 400).catch(() => {});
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
    if (this._isCanBus()) {
      await this._sendAt('AT AT 2', 500).catch(() => {});
      await this._sendAt('AT ST 19', 500).catch(() => {});
    } else {
      await this._sendAt('AT AT 1', 500).catch(() => {});
      await this._sendAt('AT ST 32', 500).catch(() => {});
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

  async checkEcuAlive(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    try {
      const defHdr = this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : '');
      await this._ensureBusTarget(defHdr, '').catch(() => {});
      const resp = await this.elm.send('0100', 800);
      if (IsoTpParser.isNegativeOrEmpty(resp)) return false;
      const parsed = IsoTpParser.parse(resp, this.busFormat, '01');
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
        if (ElmState.isOkResponse(resp)) {
          this._activeHeader = targetHdr;
        }
      }
    }
    if (targetRx) {
      const needRx = st
        ? !st.isAlreadySet(`AT CRA ${targetRx}`)
        : targetRx !== this._activeRxFilter;
      if (needRx) {
        const resp = await this._sendAt(`AT CRA ${targetRx}`, 500).catch(() => '');
        if (ElmState.isOkResponse(resp)) {
          this._activeRxFilter = targetRx;
        }
        if (st && targetHdr && targetHdr !== '7DF') {
          await st.configureFlowControl(this.elm, targetHdr, targetRx);
        }
      }
    } else {
      const needClearRx = st ? !st.isAlreadySet('AT CRA') : this._activeRxFilter !== '';
      if (needClearRx) {
        const resp = await this._sendAt('AT CRA', 500).catch(() => '');
        if (ElmState.isOkResponse(resp)) {
          this._activeRxFilter = '';
        }
      }
    }
  }

  /**
   * Разбирает мульти-PID или одиночный Mode 01 payload вида: 41 0C 0D 20 0D 3C 05 82 ...
   */
  _decodeMode01Payload(bytes: Uint8Array, requestedPids: Array<string | null> | null): number {
    if (!bytes || bytes.length < 3 || bytes[0] !== 0x41) return 0;
    let pos = 1;
    let decodedCount = 0;
    const allowedSet = requestedPids
      ? new Set(requestedPids.filter((p): p is string => Boolean(p)))
      : null;

    while (pos < bytes.length) {
      const pidHex = bytes[pos].toString(16).toUpperCase().padStart(2, '0');
      const def = MODE01_BY_HEX.get(pidHex);
      if (!def) break; // Неизвестная длина PID — останавливаем разбор пачки безопасно
      if (pos + 1 + def.bytes > bytes.length) break;
      const slice = bytes.subarray(pos + 1, pos + 1 + def.bytes);
      pos += 1 + def.bytes;

      if (allowedSet && !allowedSet.has(pidHex)) continue;
      const val = def.decode(slice);
      if (val !== null && val !== undefined && Number.isFinite(val)) {
        this.latestData[def.targetField] = val;
        decodedCount += 1;
      }
    }
    return decodedCount;
  }

  /**
   * Декодирует пользовательский / профильный PID (UDS 22 xxxx, KWP 21 xx, OBDb bit-signal или формулу).
   */
  _decodeCustomPid(pidObj: NormalizedCustomPid, payloadBytes: Uint8Array): number | null {
    if (!payloadBytes || payloadBytes.length === 0) return null;
    // Вычисляем положительный префикс ответа (например 22F40D -> 62F40D, 2101 -> 6101, 010C -> 410C)
    let dataStart = 0;
    const reqHex = pidObj.cmd;
    const reqSid = Number.parseInt(reqHex.slice(0, 2), 16);
    const posSid = (reqSid + 0x40) & 0xff;

    if (payloadBytes[0] === 0x7f) return null;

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

    let val: number | null = null;
    if (pidObj.fmt && this.formulaEngine) {
      val = this.formulaEngine.evaluateBitSignal(dataBytes, pidObj.fmt);
    } else if (pidObj.formula && this.formulaEngine) {
      val = this.formulaEngine.evaluate(pidObj.formula, dataBytes);
    } else {
      val = dataBytes[0];
    }

    if (val === null || !Number.isFinite(val)) return null;
    const dec = Math.max(0, Math.min(4, Number.isFinite(pidObj.decimals) ? pidObj.decimals : 2));
    const k = 10 ** dec;
    return Math.round(val * k) / k;
  }

  _updateDerivedMetrics(integrateFuelAndDistance = true): void {
    const d = this.latestData;
    // Наддув (кПа): MAP - BARO
    if (Number.isFinite(d.mapKpa) && d.mapKpa > 0) {
      const baro = Number.isFinite(d.baroKpa) && d.baroKpa > 50 ? d.baroKpa : 101.3;
      d.boostKpa = _round1(d.mapKpa - baro);
    }
    // Совместимость с виджетами CarLab (адаптации, мощность, момент, цикловой воздух, флаги)
    if (Number.isFinite(d.stft)) {
      d.lambdaCorr = _round3(1 + d.stft / 100);
      d.addAdapt = d.stft;
    }
    if (Number.isFinite(d.ltft)) {
      d.multAdapt = _round3(1 + d.ltft / 100);
    }

    // Speed-Density расчёт расхода воздуха для иномарок без ДМРВ (MAP + IAT + RPM + объём ДВС + VE)
    const hasHardwareMaf = this.supportedMode01Pids.has('10');
    if (!hasHardwareMaf && d.rpm > 100 && Number.isFinite(d.mapKpa) && d.mapKpa > 5) {
      const iatC =
        this.supportedMode01Pids.has('0F') && Number.isFinite(d.intakeTemp) ? d.intakeTemp : 25;
      const tempK = Math.max(200, iatC + 273.15);
      // V_flow (л/с) = (Displacement_L * RPM / 120) * VE; m_air (г/с) = (MAP_kPa * V_flow * 28.97) / (8.31446 * T_K)
      const vFlowLs = ((this.engineDisplacementL * d.rpm) / 120) * this.volumetricEfficiency;
      const mafGs = (d.mapKpa * vFlowLs * 28.97) / (8.31446 * tempK);
      if (Number.isFinite(mafGs) && mafGs >= 0) {
        d.maf = _round1(mafGs * 3.6); // в канонические кг/ч
        d.mafEstimated = true;
      }
    } else {
      d.mafEstimated = false;
      if (!hasHardwareMaf && d.rpm <= 100) {
        d.maf = 0;
      }
    }

    if (d.rpm > 100 && d.maf > 0) {
      d.cycleAir = _round1((d.maf * 8333.33) / d.rpm);
      const rawPower = d.maf / 3.49;
      d.enginePower = _round2(rawPower);
      d.engineTorque = d.rpm > 200 ? _round2((rawPower * 7016.0) / d.rpm) : 0;
      // Оценка расхода топлива по ДМРВ / Speed-Density (если PID 5E не поддерживается авто)
      if (!this.supportedMode01Pids.has('5E')) {
        // ~14.7 AFR, плотность бензина 0.745 кг/л -> maf (кг/ч) / (14.7 * 0.745) ≈ maf / 10.95
        d.fuelRate = _round2(d.maf / 10.95);
      }
    } else {
      d.cycleAir = 0;
      d.enginePower = 0;
      d.engineTorque = 0;
      if (!this.supportedMode01Pids.has('5E')) {
        d.fuelRate = 0;
      }
    }

    // Расчёт мгновенного и среднего расхода топлива (л/100 км)
    const nowMs = Date.now();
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
    }
  }

  _expandActiveSensorIds(activeSensorIds: string[] | null | undefined): Set<string> | null {
    if (!Array.isArray(activeSensorIds) || activeSensorIds.length === 0) return null;
    const expanded = new Set<string>();
    for (const rawId of activeSensorIds) {
      if (!rawId) continue;
      const id = String(rawId).replace(/^custom:/, '');
      expanded.add(id);
      const deps = DERIVED_SENSOR_DEPENDENCIES[id];
      if (deps) {
        for (const dep of deps) expanded.add(dep);
      }
      if (id === 'maf' && !this.supportedMode01Pids.has('10')) {
        expanded.add('mapKpa');
        expanded.add('intakeTemp');
        expanded.add('rpm');
      }
    }
    return expanded;
  }

  /**
   * Собирает активный список запросов для текущего такта планировщика (Fast / Medium / Slow).
   * Если передан activeSensorIds — опрашивает строго видимые/активные датчики и их зависимости.
   */
  buildPollPlan(activeSensorIds: string[] | null = null): ObdPollBatch[] {
    const cycle = this._pollCycleCount;
    const requests: ObdPollRequest[] = [];
    const activeSet = this._expandActiveSensorIds(activeSensorIds);

    // 1. Стандартные поддерживаемые Mode 01 PID
    for (const p of STANDARD_MODE01_PIDS) {
      if (!this.supportedMode01Pids.has(p.pid)) continue;
      if (activeSet && !activeSet.has(p.id) && !activeSet.has(p.targetField)) continue;
      if (cycle === 0 || cycle % p.priority === 0) {
        requests.push({
          isStandardMode01: true,
          pidHex: p.pid,
          cmd: `01${p.pid}`,
          header: this.profile.defaultHeader || '',
          rxFilter: '',
          def: p
        });
      }
    }

    // 2. Активные кастомные / профильные UDS/OBDb PID
    for (const cp of this.customPids) {
      if (!cp.supported) continue;
      if (activeSet && !activeSet.has(cp.id)) continue;
      if (cycle === 0 || cycle % cp.priority === 0) {
        requests.push({
          isStandardMode01: false,
          pidHex: null,
          cmd: cp.cmd,
          header: cp.header || '',
          rxFilter: cp.rxFilter || '',
          customPid: cp
        });
      }
    }

    return this.optimizer.buildBatches(requests, this.busFormat);
  }

  /**
   * Выполняет один цикл планировщика опроса OBD-II / UDS.
   */
  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    const batches = this.buildPollPlan(activeSensorIds);
    let anySuccess = false;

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
        const parsed = IsoTpParser.parse(singleRaw, this.busFormat, singleItem.cmd.slice(0, 2));
        let singleOk = false;
        for (const [, payload] of this._prioritizeEcuPayloads(parsed)) {
          if (singleItem.isStandardMode01) {
            if (this._decodeMode01Payload(payload, [singleItem.pidHex]) > 0) {
              anySuccess = true;
              singleOk = true;
              break;
            }
          } else if (singleItem.customPid) {
            const val = this._decodeCustomPid(singleItem.customPid, payload);
            if (val !== null) {
              if (!this.latestData.customSensors) this.latestData.customSensors = {};
              this.latestData.customSensors[singleItem.customPid.id] = val;
              if (
                singleItem.customPid.targetField &&
                !singleItem.customPid.targetField.includes('.')
              ) {
                setTelemetryField(this.latestData, singleItem.customPid.targetField, val);
              }
              anySuccess = true;
              singleOk = true;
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
      await this._ensureBusTarget(batch.header, batch.rxFilter);

      // Если предыдущая пачка этого же цикла уже отключила Multi-PID для данного заголовка — сразу шлём одиночными
      if (
        batch.isMulti &&
        !this.optimizer.isMultiPidAllowed(batch.header || 'DEFAULT', this.busFormat)
      ) {
        await runSingleItems(batch.items);
        continue;
      }

      const wireCmd = this.optimizer.getOptimizedWireCmd(batch.cmd);
      let usedBatchSuffix = this.optimizer.hasSuffixApplied(batch.cmd, wireCmd);
      let raw = await this.elm.send(wireCmd, batch.isMulti ? 1400 : 1200);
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
          // Автооткат Multi-PID на одиночные запросы!
          this.optimizer.disableMultiPidForHeader(batch.header || 'DEFAULT');
          this.elm.log(
            'warn',
            `ЭБУ отклонил пакетный Multi-PID (${batch.cmd}), переключение на одиночные запросы`
          );
          await runSingleItems(batch.items);
        }
        continue;
      }

      const expectedSid = batch.cmd.slice(0, 2);
      const parsedMap = IsoTpParser.parse(raw, this.busFormat, expectedSid);
      if (parsedMap.size === 0) continue;

      let batchDecoded = 0;
      const prioritized = this._prioritizeEcuPayloads(parsedMap);
      if (batch.items[0]?.isStandardMode01) {
        const reqPids = batch.items.map((it) => it.pidHex);
        // Приоритет отдаём основному ЭБУ двигателя (7E8), чтобы ответ TCM (7E9) не перезаписывал RPM/температуру ДВС
        for (const [, payload] of prioritized) {
          const dec = this._decodeMode01Payload(payload, reqPids);
          if (dec > 0) {
            batchDecoded = Math.max(batchDecoded, dec);
            break;
          }
        }
      } else {
        for (const [, payload] of prioritized) {
          for (const item of batch.items) {
            if (!item.customPid) continue;
            const val = this._decodeCustomPid(item.customPid, payload);
            if (val !== null) {
              if (!this.latestData.customSensors) this.latestData.customSensors = {};
              this.latestData.customSensors[item.customPid.id] = val;
              if (item.customPid.targetField && !item.customPid.targetField.includes('.')) {
                setTelemetryField(this.latestData, item.customPid.targetField, val);
              }
              batchDecoded += 1;
            }
          }
        }
      }

      // Защита от частичного Multi-PID ответа (когда ЭБУ вернул только 1 PID из пачки 2..6)
      const isPartialMulti = Boolean(
        batch.isMulti &&
          batch.items[0]?.isStandardMode01 &&
          batchDecoded > 0 &&
          batchDecoded < batch.items.length
      );
      if (isPartialMulti) {
        this.optimizer.disableMultiPidForHeader(batch.header || 'DEFAULT');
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
        this.optimizer.disableMultiPidForHeader(batch.header || 'DEFAULT');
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
    this.latestData.timestamp = Date.now();
    this._pollCycleCount += 1;
    return this.latestData;
  }

  /**
   * Тестирует кастомные / профильные PID на реальном ЭБУ и отключает неподдерживаемые.
   */
  async testProfilePids(): Promise<number> {
    let okCount = 0;
    for (const cp of this.customPids) {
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

  _lookupDtcDesc(code: string): string {
    if (OBD2_DTC_DICTIONARY[code]) return OBD2_DTC_DICTIONARY[code];
    if (ItelmaM73Protocol.DTC_DICTIONARY[code]) {
      return ItelmaM73Protocol.DTC_DICTIONARY[code];
    }
    const grp = code[0];
    if (grp === 'P') return 'Код неисправности силовой установки (OBD-II)';
    if (grp === 'C') return 'Код неисправности шасси / ABS / ESP';
    if (grp === 'B') return 'Код неисправности кузовной электроники';
    if (grp === 'U') return 'Код неисправности сети CAN / связи между блоками';
    return 'Неизвестный диагностический код';
  }

  _extractStandardObdDtcs(
    parsedMap: Map<string, Uint8Array>,
    positiveSid: number,
    statusText: string,
    isActive: boolean
  ): DtcCode[] {
    const list: DtcCode[] = [];
    for (const [ecuId, bytes] of parsedMap.entries()) {
      if (!bytes || bytes.length < 2 || bytes[0] !== positiveSid) continue;
      // В CAN ответы Mode 03/07/0A часто имеют счётчик байтом [1], в KWP/ISO — сразу пары байт
      let start = 1;
      if ((this.busFormat === 'CAN_11BIT' || this.busFormat === 'CAN_29BIT') && bytes.length >= 2) {
        const count = bytes[1];
        if (bytes.length >= 2 + count * 2) {
          start = 2;
        }
      }
      for (let i = start; i + 1 < bytes.length; i += 2) {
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
      const raw03 = await this.elm.send('03', 2500);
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
      const raw07 = await this.elm.send('07', 2000).catch(() => '');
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
      const raw0A = await this.elm.send('0A', 2000).catch(() => '');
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
      if (this.profile.enableUdsScan && this.busFormat === 'CAN_11BIT') {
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
        const raw = await this.elm.send('190209', 1800);
        if (IsoTpParser.isNegativeOrEmpty(raw)) continue;
        const parsed = IsoTpParser.parse(raw, 'CAN_11BIT', '19');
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
            const code = ftb
              ? `${baseCode}-${ftb.toString(16).toUpperCase().padStart(2, '0')}`
              : baseCode;
            const isActive = (st & 0x01) !== 0 || (st & 0x08) !== 0;
            out.push({
              code,
              desc: `${ecu.name}: ${this._lookupDtcDesc(baseCode)}`,
              ecu: `${ecu.tx}/${ecu.rx}`,
              statusByte: st,
              isActive,
              statusText:
                st & 0x01
                  ? 'Активная (UDS)'
                  : st & 0x08
                    ? 'Подтверждённая (UDS)'
                    : 'Сохранённая (UDS)'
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
      for (const bytes of parsed.values()) {
        if (bytes && bytes[0] === 0x44) ok = true;
        if (bytes && bytes[0] === 0x7f) return false;
      }
      if (ok && this.profile.enableUdsScan && this.busFormat === 'CAN_11BIT') {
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
    if (this.busFormat !== 'CAN_11BIT') return found;

    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 25', 500).catch(() => {});
    try {
      for (const ecu of targets) {
        await this._ensureBusTarget(ecu.tx, ecu.rx);
        const raw = await this.elm.send('22F187', 700).catch(() => '');
        let partNumber = '';
        let alive = false;
        if (!IsoTpParser.isNegativeOrEmpty(raw)) {
          const map = IsoTpParser.parse(raw, 'CAN_11BIT', '22');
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
            const map = IsoTpParser.parse(tp, 'CAN_11BIT', '3E');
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
   * Чтение паспорта автомобиля OBD-II (Mode 09: VIN 0902, Calibration ID 0904, ECU Name 090A) + UDS F190 fallback.
   */
  async readEcuInfo(): Promise<EcuInfo> {
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});
    let vin = '';
    let calibrationId = '';
    let ecuName = '';

    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );

      // 09 02 — VIN
      const rawVin = await this.elm.send('0902', 2200).catch(() => '');
      if (!IsoTpParser.isNegativeOrEmpty(rawVin)) {
        const map = IsoTpParser.parse(rawVin, this.busFormat, '09');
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

      // UDS fallback 22 F1 90 для VIN, если Mode 09 не ответил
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

      // 09 0A — ECU Name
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

      const st = this._getElmState();
      return {
        protocol: this.profile.name,
        bus: `${this.detectedProtocolName} (${this.busFormat})`,
        vin: vin || '—',
        calibrationId: calibrationId || '—',
        ecuName: ecuName || 'OBD-II ECM',
        supportedPidCount: this.supportedMode01Pids.size,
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
   * Чтение мониторов готовности OBD-II (Mode 01 PID 01 — SAE J1979).
   */
  async readReadinessMonitors(): Promise<ReadinessResult> {
    await this._sendAt('AT AT 0', 500).catch(() => {});
    await this._sendAt('AT ST 60', 500).catch(() => {});
    try {
      await this._ensureBusTarget(
        this.profile.defaultHeader || (this.busFormat === 'CAN_11BIT' ? '7DF' : ''),
        ''
      );
      const raw = await this.elm.send('0101', 1800);
      if (IsoTpParser.isNegativeOrEmpty(raw)) {
        throw new Error('ЭБУ не ответил на запрос мониторов готовности (01 01)');
      }
      const map = IsoTpParser.parse(raw, this.busFormat, '01');
      let bytes: Uint8Array | null = null;
      for (const [, payload] of this._prioritizeEcuPayloads(map)) {
        if (payload && payload.length >= 6 && payload[0] === 0x41 && payload[1] === 0x01) {
          bytes = payload;
          break;
        }
      }
      if (!bytes) {
        throw new Error('Некорректный формат ответа 01 01');
      }
      return Obd2Protocol.decodeReadinessBytes(bytes[2], bytes[3], bytes[4], bytes[5]);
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
