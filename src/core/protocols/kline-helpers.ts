/**
 * Общие «боевые» хелперы K-Line / ELM327 (перенос проверенных механизмов OpenDiag 2.17.27):
 *  - probeKlineBusActivity(): AT MA на 1000 мс после 3 BUS INIT: ERROR (детектор БК Штат/Multitronics)
 *  - tryBadKwp2000Fallback(): OpenDiag z2() для «кривого» KWP2000 (AT H1 -> AT SH 81 <RADR> 83 -> 84)
 *  - sendFinalAtReset(): безопасный AT Z при штатном закрытии сессии (OpenDiag U2())
 *  - isLegacyElmV13(): проверка ELM327 v1.3 и ниже (пропуск AT FI, сразу 81)
 */

import { evaluateElmCloneCompatibility } from '../elm-state';
import type { ElmTransportLike } from '../types';
import { stripDataErrorTail } from './kwp-frame';

export const KLINE_TRAFFIC_HINT =
  'На K-Line обнаружен трафик — отключите бортовой компьютер (Штат/Multitronics)';
export const KLINE_IGNITION_HINT = 'Проверьте включение зажигания';

export interface KlineBusActivityResult {
  hasTraffic: boolean;
  rawResponse: string;
  hint: string;
}

export interface BadKwp2000FallbackResult {
  ok: boolean;
  badKwp2000: boolean;
  firmware: string;
  raw: string;
  radr: string;
}

export function isLegacyElmV13(elm: ElmTransportLike | null | undefined): boolean {
  return evaluateElmCloneCompatibility(elm?.state).skipAtFi;
}

export function isBusInitErrorResponse(raw: string | null | undefined): boolean {
  return /BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(String(raw || ''));
}

function hasKlineTrafficBytes(raw: string): boolean {
  const upper = String(raw || '').toUpperCase();
  if (!upper.trim()) return false;
  if (/BUFFER\s*FULL/.test(upper)) return true;

  // Убираем служебные токены ELM327, оставляя только потенциальный трафик шины
  const stripped = upper
    .replace(/AT\s*MA/g, ' ')
    .replace(/SEARCHING\.+/g, ' ')
    .replace(/BUS\s*INIT\s*:?[^\r\n]*/g, ' ')
    .replace(/NO\s*DATA/g, ' ')
    .replace(/BUS\s*ERROR/g, ' ')
    .replace(/BUS\s*BUSY/g, ' ')
    .replace(/FB\s*ERROR/g, ' ')
    .replace(/DATA\s*ERROR/g, ' ')
    .replace(/UNABLE\s*TO\s*CONNECT/g, ' ')
    .replace(/STOPPED/g, ' ')
    .replace(/\bERROR\b/g, ' ')
    .replace(/\bOK\b/g, ' ')
    .replace(/[?>:\r\n]+/g, ' ')
    .trim();

  if (!stripped) return false;
  const compact = stripped.replace(/\s+/g, '');
  // Минимум один байт валидного hex-трафика (например 81 10 F1 или C1)
  return /^[0-9A-F]{2,}$/.test(compact) || /\b[0-9A-F]{2}\b/.test(stripped);
}

/**
 * OpenDiag Main.y2() + pd.java:
 * После серии неудачных BUS INIT: ERROR на K-Line слушаем шину через AT MA (1000 мс),
 * немедленно прерываем монитор отправкой \r и определяем: на шине активен сторонний БК или тишина.
 */
export async function probeKlineBusActivity(
  elm: ElmTransportLike | null | undefined,
  options?: { timeoutMs?: number }
): Promise<KlineBusActivityResult> {
  if (!elm?.isConnected) {
    return {
      hasTraffic: false,
      rawResponse: '',
      hint: KLINE_IGNITION_HINT
    };
  }

  const timeoutMs = options?.timeoutMs ?? 1000;
  let rawResponse = '';

  try {
    rawResponse = String((await elm.send('AT MA', timeoutMs)) || '');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    const partialMatch = msg.match(/Ответ:\s*([\s\S]*)$/i);
    rawResponse = partialMatch ? partialMatch[1].trim() : '';
  } finally {
    // Прерываем режим монитора ELM327 отправкой \r (с коротким таймаутом и безопасным .catch)
    if (elm.isConnected) {
      await elm.send('\r', 300).catch(() => '');
    }
  }

  const hasTraffic = hasKlineTrafficBytes(rawResponse);
  const hint = hasTraffic ? KLINE_TRAFFIC_HINT : KLINE_IGNITION_HINT;

  elm.log('warn', `K-Line AT MA диагностика: ${hint}`, {
    event: 'KLINE_ATMA_PROBE',
    hasTraffic,
    sample: rawResponse.slice(0, 80)
  });

  return {
    hasTraffic,
    rawResponse,
    hint
  };
}

function hexToBytesSimple(raw: string): number[] {
  const clean = String(raw || '')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase();
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push(Number.parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

function bytesToAsciiSimple(bytes: number[], offset = 2): string {
  let out = '';
  for (let i = offset; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
    }
  }
  return out.trim();
}

function extractBadKwpIdentAscii(raw: string, expectedPrefix: '5A91' | '5A9A'): string {
  const { text } = stripDataErrorTail(raw);
  const compact = text.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const idx = compact.indexOf(expectedPrefix);
  if (idx === -1) return '';
  const payloadHex = compact.slice(idx + 4);
  if (!payloadHex || payloadHex.replace(/FF/g, '').length === 0) return '';
  const bytes = hexToBytesSimple(payloadHex);
  const ascii = bytesToAsciiSimple(bytes, 0);
  return ascii.length >= 3 ? ascii : '';
}

/**
 * OpenDiag Main.z2() (строки ~2969–3057):
 * Fallback для «кривого» KWP2000 после провала AT FI и 81:
 *   AT H1 -> AT SH 81 <RADR> 83 -> 84
 * Проверка сигнатуры FF8383<RADR>7F84 (в OpenDiag FF8383107F84) + <DATA ERROR>
 * и чтение идентификации с нестандартным заголовком (AT SH 81 <RADR> 92 -> 1A91,
 * затем AT SH 81 <RADR> 8C -> 1A9A).
 */
export async function tryBadKwp2000Fallback(
  elm: ElmTransportLike | null | undefined,
  radr = '10'
): Promise<BadKwp2000FallbackResult> {
  const radrHex = String(radr || '10')
    .replace(/[^0-9A-Fa-f]/g, '')
    .toUpperCase()
    .padStart(2, '0')
    .slice(0, 2);

  if (!elm?.isConnected) {
    return { ok: false, badKwp2000: false, firmware: '', raw: '', radr: radrHex };
  }

  const restoreDefault = async (): Promise<void> => {
    await elm.send('AT H0', 500).catch(() => '');
    await elm.send(`AT SH 81 ${radrHex} F1`, 500).catch(() => '');
  };

  await elm.send('AT H1', 500).catch(() => '');
  await elm.send(`AT SH 81 ${radrHex} 83`, 500).catch(() => '');
  const resp84 = String((await elm.send('84', 2200).catch(() => '')) || '');
  const compact = resp84.replace(/[\s\r\n>]/g, '').toUpperCase();
  const hasBusInitOk = /BUS\s*INIT\s*:?.*OK/i.test(resp84);
  const hasBadKwpSig = compact.includes(`FF8383${radrHex}7F84`) || compact.includes('FF8383107F84');

  if (hasBadKwpSig && !isBusInitErrorResponse(resp84)) {
    elm.log(
      'warn',
      `Обнаружен нестандартный («кривой») KWP2000 (RADR=0x${radrHex}, сигнатура FF8383${radrHex}7F84) — чтение идентификации с нестандартным заголовком...`,
      { event: 'BAD_KWP2000_FALLBACK', radr: radrHex }
    );

    let firmware = '';
    await elm.send(`AT SH 81 ${radrHex} 92`, 500).catch(() => '');
    const id91 = String((await elm.send('1A91', 1200).catch(() => '')) || '');
    firmware = extractBadKwpIdentAscii(id91, '5A91');

    if (!firmware) {
      await elm.send(`AT SH 81 ${radrHex} 8C`, 500).catch(() => '');
      const id9a = String((await elm.send('1A9A', 1200).catch(() => '')) || '');
      firmware = extractBadKwpIdentAscii(id9a, '5A9A');
    }

    await elm.send(`AT SH 81 ${radrHex} F1`, 500).catch(() => '');
    return {
      ok: true,
      badKwp2000: true,
      firmware,
      raw: resp84,
      radr: radrHex
    };
  }

  if (hasBusInitOk && !isBusInitErrorResponse(resp84)) {
    await restoreDefault();
    return {
      ok: true,
      badKwp2000: false,
      firmware: '',
      raw: resp84,
      radr: radrHex
    };
  }

  await restoreDefault();
  return {
    ok: false,
    badKwp2000: false,
    firmware: '',
    raw: resp84,
    radr: radrHex
  };
}

/**
 * OpenDiag Main.U2() (строки ~1593–1638):
 * Финальный AT Z с коротким таймаутом и безопасным .catch() после 82 / AT PC,
 * чтобы вернуть адаптер ELM327 в заводское состояние при закрытии сессии.
 */
export async function sendFinalAtReset(
  elm: ElmTransportLike | null | undefined,
  timeoutMs = 500
): Promise<void> {
  if (!elm?.isConnected) return;
  await elm.send('AT Z', timeoutMs).catch(() => {});
}
