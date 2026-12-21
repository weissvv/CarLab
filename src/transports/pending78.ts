/**
 * Детектор промежуточного ответа `7F <SID> 78` (Response Pending, ISO 14230 / ISO 14229)
 * на транспортном уровне ELM327 (по мотивам OpenDiag w.java / fs.java).
 *
 * Отличает «одиночный» `7F xx 78` (когда финальных данных ещё нет и нужно продлить ожидание до 5000 мс)
 * от склеенного ответа `7F xx 78 + <финальный payload>`, который сразу отдаётся парсерам протокола.
 */

export const RESPONSE_PENDING_TIMEOUT_MS = 5000;
export const RESPONSE_PENDING_STATUS_TEXT = 'ЭБУ принял запрос и выполняет...';
export const MAX_PENDING78_EXTENSIONS = 4;

const NOISE_LINE_RE = /^(?:SEARCHING\.*|BUS\s*INIT:?\.*OK)$/i;
const PLAIN_PENDING78_RE = /^(?:7F[0-9A-F]{2}78)+$/;
const KWP_SHORT_PENDING78_RE = /^83[0-9A-F]{4}7F[0-9A-F]{2}78[0-9A-F]{2}$/;
const KWP_EXT_PENDING78_RE = /^80[0-9A-F]{4}037F[0-9A-F]{2}78[0-9A-F]{2}$/;
const CAN11_PENDING78_RE = /^[0-7][0-9A-F]{2}037F[0-9A-F]{2}78(?:[0-9A-F]{2}){0,4}$/;
const CAN29_PENDING78_RE = /^[01][0-9A-F]{7}037F[0-9A-F]{2}78(?:[0-9A-F]{2}){0,4}$/;
const PLAIN_SF_PENDING78_RE = /^037F[0-9A-F]{2}78(?:[0-9A-F]{2}){0,4}$/;

function isSinglePending78Line(compactHex: string): boolean {
  let clean = compactHex;
  while (clean.length > 6 && clean.startsWith('FF')) {
    clean = clean.slice(2);
  }
  return (
    PLAIN_PENDING78_RE.test(clean) ||
    KWP_SHORT_PENDING78_RE.test(clean) ||
    KWP_EXT_PENDING78_RE.test(clean) ||
    CAN11_PENDING78_RE.test(clean) ||
    CAN29_PENDING78_RE.test(clean) ||
    PLAIN_SF_PENDING78_RE.test(clean)
  );
}

/**
 * Возвращает `true` только если буфер содержит один или несколько кадров `7F <SID> 78`
 * и НЕ содержит никаких других полезных данных (ни положительного ответа, ни иного NRC, ни текстовых ошибок).
 */
export function isOnlyPending78Response(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const lines = String(raw)
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return false;

  let matchedAny = false;
  for (const line of lines) {
    if (NOISE_LINE_RE.test(line)) continue;
    const compact = line.replace(/\s+/g, '').toUpperCase();
    if (!compact) continue;
    if (!isSinglePending78Line(compact)) {
      return false;
    }
    matchedAny = true;
  }

  return matchedAny;
}
