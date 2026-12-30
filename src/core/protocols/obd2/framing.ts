/**
 * Определение протокола шины ELM327 (`BusProtocolDetector`) и сборка кадров
 * ISO-TP / ELM327 (`IsoTpParser`, однокадровые и многокадровые ответы).
 */

import type { BusFormat } from '../../types';

interface IsoTpFrameEntry {
  kind: 'ELM_SEQ' | 'CAN_RAW' | 'PLAIN';
  seq?: number;
  bytes: Uint8Array;
}

export function _hexToUint8(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/[^0-9A-Fa-f]/g, '');
  const len = clean.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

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
    let defaultSeqBucket = 0;
    let currentDefaultEcuId = 'DEFAULT';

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
        let ecuId = currentDefaultEcuId;
        let seqNum = 0;
        if (left.length === 1) {
          seqNum = Number.parseInt(left, 16);
          if (seqNum === 0 && perEcu.has(currentDefaultEcuId)) {
            const existingFrames = perEcu.get(currentDefaultEcuId) || [];
            const receivedLen = existingFrames.reduce((acc, f) => acc + f.bytes.length, 0);
            const declaredLen = elmDeclaredLenByEcu.get(currentDefaultEcuId) ?? 0;
            const isWrapAroundContinuation =
              declaredLen > 0 && pendingElmLen === 0 && receivedLen < declaredLen;
            if (!isWrapAroundContinuation) {
              defaultSeqBucket += 1;
              currentDefaultEcuId = `DEFAULT_${defaultSeqBucket}`;
            }
          }
          ecuId = currentDefaultEcuId;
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
      // Для не-18DA/18DB заголовков требуем длину >= 18 (> 8 байт одиночного кадра AT H0),
      // чтобы плоские 8-байтные CAN-кадры без заголовков (01../10..) не обрезались как 29-bit ID.
      if (
        ((/^18DA[0-9A-F]{4}|^18DB[0-9A-F]{4}/.test(line) && line.length >= 12) ||
          (fmt === 'CAN_29BIT' && /^[01][0-9A-F]{7}/.test(line) && line.length >= 18)) &&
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
          const nonNrcFrames = singleFrames.filter((sf) => sf[0] !== 0x7f);
          assembled =
            nonNrcFrames.length > 0
              ? nonNrcFrames[nonNrcFrames.length - 1]
              : singleFrames[singleFrames.length - 1];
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
        // Многострочный KWP ответ (например 09 02 VIN или 03/07/0A DTC)
        const first = plainChunks[0];
        const isIndexedKwp =
          first.length >= 3 &&
          first[0] === 0x49 &&
          plainChunks.every((c) => c.length >= 3 && c[0] === first[0] && c[1] === first[1]);
        const isMultiFrameDtc =
          first.length >= 3 &&
          (first[0] === 0x43 || first[0] === 0x47 || first[0] === 0x4a) &&
          plainChunks.every((c) => c.length >= 3 && c[0] === first[0]);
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
        } else if (isMultiFrameDtc) {
          // Многокадровый OBD-II Mode 03/07/0A на KWP2000/ISO 9141-2/J1850:
          // каждый кадр повторяет ведущий байт SID (0x43/0x47/0x4A), его нельзя оставлять в середине потока DTC-пар
          const bodyLen = plainChunks.reduce((acc, c) => acc + Math.max(0, c.length - 1), 0);
          const merged = new Uint8Array(1 + bodyLen);
          merged[0] = first[0];
          let pos = 1;
          for (const c of plainChunks) {
            const part = c.subarray(1);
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
