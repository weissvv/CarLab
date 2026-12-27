/**
 * Единый безопасный кодек извлечения полезной нагрузки и негативных ответов (NRC)
 * для CAN 11-bit ISO-TP / UDS протоколов (ВАЗ CAN UDS, EMS31xx, кузовные блоки, трансмиссия).
 */

import { bytesToHex, extractUdsNrcFromText } from './hex-utils';
import { IsoTpParser } from './obd2/framing';

export interface ExtractCanPayloadOptions {
  sub1?: number;
  sub2?: number;
  minLen?: number;
  preferredRxId?: string;
  onWarn?: ((msg: string) => void) | null;
}

/**
 * Извлекает полезную нагрузку CAN 11-bit ISO-TP из строки ответа ELM327 или готового буфера,
 * проверяя ожидаемый положительный SID, опциональные подбайты (DID/sub-function) и минимальную длину.
 */
export function extractCanPayload(
  rawOrBytes: string | Uint8Array | null | undefined,
  reqSidHex: string,
  expectedRespSid: number,
  options?: ExtractCanPayloadOptions
): Uint8Array | null {
  if (!rawOrBytes) return null;
  const sub1 = options?.sub1;
  const sub2 = options?.sub2;
  const minLen = options?.minLen ?? 1;

  const matches = (bytes: Uint8Array | null | undefined): boolean => {
    if (!bytes || bytes.length < minLen) return false;
    if (bytes[0] !== expectedRespSid) return false;
    if (sub1 !== undefined && (bytes.length < 2 || bytes[1] !== sub1)) return false;
    if (sub2 !== undefined && (bytes.length < 3 || bytes[2] !== sub2)) return false;
    return true;
  };

  if (rawOrBytes instanceof Uint8Array) {
    return matches(rawOrBytes) ? rawOrBytes : null;
  }
  if (IsoTpParser.isNegativeOrEmpty(rawOrBytes)) return null;

  const parsed = IsoTpParser.parse(rawOrBytes, 'CAN_11BIT', reqSidHex, options?.onWarn);
  const preferredKeys: string[] = [];
  if (options?.preferredRxId) preferredKeys.push(options.preferredRxId.toUpperCase());
  preferredKeys.push('DEFAULT');

  const ordered: Uint8Array[] = [];
  for (const key of preferredKeys) {
    const val = parsed.get(key);
    if (val) ordered.push(val);
  }
  for (const [key, val] of parsed.entries()) {
    if (!preferredKeys.includes(key)) ordered.push(val);
  }

  for (const bytes of ordered) {
    if (matches(bytes)) return bytes;
  }
  return null;
}

/**
 * Извлекает реальный UDS Negative Response (`7F <SID> <NRC>`, кроме `0x78` Response Pending)
 * из CAN 11-bit ответа. Если ISO-TP парсер уже получил положительный или любой структурированный кадр
 * без NRC, текстовый fallback не запускается (исключает ложные NRC внутри полезной нагрузки).
 */
export function extractCanNegativeResponse(
  rawResp: string | null | undefined,
  reqSidHex: string
): { sid: number; nrc: number; rawHex: string } | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const reqSidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(reqSidUpper, 16);
  const posSidNum = (reqSidNum + 0x40) & 0xff;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidUpper);
  let hasPositive = false;
  for (const bytes of parsed.values()) {
    if (bytes.length >= 1 && bytes[0] === posSidNum) {
      hasPositive = true;
    }
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSidNum && bytes[2] !== 0x78) {
      return {
        sid: bytes[1],
        nrc: bytes[2],
        rawHex: bytesToHex(bytes.subarray(0, 3))
      };
    }
  }
  if (hasPositive || parsed.size > 0) {
    return null;
  }
  return extractUdsNrcFromText(rawResp, reqSidUpper);
}
