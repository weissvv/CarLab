/**
 * Классификатор безопасности ручных команд ELM327 / KWP2000 для вкладки «Терминал».
 * Чистый модуль без зависимостей от DOM и состояния приложения.
 */

export interface ManualCommandClassification {
  rawCmd: string;
  compactHex: string;
  hasMultilineInjection: boolean;
  isDangerousKwp: boolean;
  isIdleAllowed30: boolean;
  requiresEngineOff: boolean;
  needsReinitAfter: boolean;
  isSlowAtReset: boolean;
  isSetHeaderCmd: boolean;
}

const DANGEROUS_KWP_RE =
  /^(?:04|08|10|11|14|27|28|2E|2F|30|31|32|33|34|35|36|37|38|3B|3D|82|85)[0-9A-F]*$/;
const RAW_ISOTP_DANGEROUS_RE =
  /^0[3457](?:10|11|14|27|28|2E|2F|30|31|32|33|34|35|36|37|38|3B|3D|82|85)[0-9A-F]{2,}$/;
const RAW_KWP_HDR_DANGEROUS_RE =
  /^(?:8[1-9A-F][0-9A-F]{4}|80[0-9A-F]{6})(?:10|11|14|27|28|2E|2F|30|31|32|33|34|35|36|37|38|3B|3D|82|85)[0-9A-F]*$/;
const IDLE_ALLOWED_30_RE =
  /^30((0A|0C|0D)[0-9A-F]*|(41|42|43)(00|07)[0-9A-F]*|[0-9A-F]{2}00(00)?)$/;
const ENGINE_OFF_KWP_RE = /^(?:04|08|10|11|14|28|2E|2F|31|34|35|36|37|38|3B|3D|82|85)[0-9A-F]*$/;
const DANGEROUS_STN_OR_AT_RE = /^(?:ST\s*(?:PX|P|BR|F|M|CSE)|AT\s*(?:PP|C(?:AF|FC)\s*0))/i;
const REINIT_AT_RE =
  /^AT\s*(Z|D|WS|SP|PC|TP|IIA|SW|IB|BRD|PP|BI|SI|FI|WM|KW|CRA|CF|CM|TA|RA|SR|CP|FC|CAF|CFC)/i;
const REINIT_KWP_RE = /^(10|11|82)[0-9A-F]*$/;
const SLOW_AT_RESET_RE = /^AT\s*(Z|D|WS)\b/i;
const SET_HEADER_RE = /^AT\s*SH\s*[0-9A-F][0-9A-F\s]*$/i;

export function classifyManualCommand(rawCmd: string): ManualCommandClassification {
  const hasMultilineInjection = /[\r\n]/.test(rawCmd);
  const trimmed = rawCmd.trim();
  const compactHex = trimmed.replace(/\s+/g, '').toUpperCase();
  const isDangerousStnOrAt = DANGEROUS_STN_OR_AT_RE.test(trimmed);
  const isRawFramedDangerous =
    RAW_ISOTP_DANGEROUS_RE.test(compactHex) || RAW_KWP_HDR_DANGEROUS_RE.test(compactHex);
  const isDangerousKwp =
    hasMultilineInjection ||
    isDangerousStnOrAt ||
    isRawFramedDangerous ||
    DANGEROUS_KWP_RE.test(compactHex);
  const isIdleAllowed30 = !hasMultilineInjection && IDLE_ALLOWED_30_RE.test(compactHex);
  const requiresEngineOff =
    hasMultilineInjection ||
    isDangerousStnOrAt ||
    isRawFramedDangerous ||
    ENGINE_OFF_KWP_RE.test(compactHex) ||
    (/^30[0-9A-F]*$/.test(compactHex) && !isIdleAllowed30);
  const needsReinitAfter =
    hasMultilineInjection ||
    isDangerousStnOrAt ||
    REINIT_AT_RE.test(trimmed) ||
    REINIT_KWP_RE.test(compactHex);
  const isSlowAtReset = !hasMultilineInjection && SLOW_AT_RESET_RE.test(trimmed);
  const isSetHeaderCmd = !hasMultilineInjection && SET_HEADER_RE.test(trimmed);

  return {
    rawCmd: trimmed,
    compactHex,
    hasMultilineInjection,
    isDangerousKwp,
    isIdleAllowed30,
    requiresEngineOff,
    needsReinitAfter,
    isSlowAtReset,
    isSetHeaderCmd
  };
}
