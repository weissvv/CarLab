/**
 * Классификатор безопасности ручных команд ELM327 / KWP2000 для вкладки «Терминал».
 * Чистый модуль без зависимостей от DOM и состояния приложения.
 */

export interface ManualCommandClassification {
  rawCmd: string;
  compactHex: string;
  isDangerousKwp: boolean;
  isIdleAllowed30: boolean;
  requiresEngineOff: boolean;
  needsReinitAfter: boolean;
  isSlowAtReset: boolean;
  isSetHeaderCmd: boolean;
}

const DANGEROUS_KWP_RE = /^(10|11|14|27|2E|2F|30|31|32|33|34|35|36|37|38|3B|3D|82)[0-9A-F]*$/;
const IDLE_ALLOWED_30_RE =
  /^30((0A|0C|0D)[0-9A-F]*|(41|42|43)(00|07)[0-9A-F]*|[0-9A-F]{2}00(00)?)$/;
const ENGINE_OFF_KWP_RE = /^(10|11|14|2E|2F|31|34|35|36|37|38|3B|3D|82)[0-9A-F]*$/;
const REINIT_AT_RE = /^AT\s*(Z|D|WS|SP|PC|TP|IIA|SW|IB|BRD|PP|BI|SI|FI|WM|KW)/i;
const REINIT_KWP_RE = /^(10|11|82)[0-9A-F]*$/;
const SLOW_AT_RESET_RE = /^AT\s*(Z|D|WS)\b/i;
const SET_HEADER_RE = /^AT\s*SH\s+[0-9A-F\s]+$/i;

export function classifyManualCommand(rawCmd: string): ManualCommandClassification {
  const trimmed = rawCmd.trim();
  const compactHex = trimmed.replace(/\s+/g, '').toUpperCase();
  const isDangerousKwp = DANGEROUS_KWP_RE.test(compactHex);
  const isIdleAllowed30 = IDLE_ALLOWED_30_RE.test(compactHex);
  const requiresEngineOff =
    ENGINE_OFF_KWP_RE.test(compactHex) || (/^30[0-9A-F]*$/.test(compactHex) && !isIdleAllowed30);
  const needsReinitAfter = REINIT_AT_RE.test(trimmed) || REINIT_KWP_RE.test(compactHex);
  const isSlowAtReset = SLOW_AT_RESET_RE.test(trimmed);
  const isSetHeaderCmd = SET_HEADER_RE.test(trimmed);

  return {
    rawCmd: trimmed,
    compactHex,
    isDangerousKwp,
    isIdleAllowed30,
    requiresEngineOff,
    needsReinitAfter,
    isSlowAtReset,
    isSetHeaderCmd
  };
}
