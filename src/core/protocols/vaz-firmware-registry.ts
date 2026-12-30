/**
 * Декларативный реестр автоопределения ЭБУ и прошивок ВАЗ / LADA.
 * Реестр автоопределения ЭБУ по заводской системе маркировки ПО и каталожных номеров
 * АвтоВАЗ / Итэлма / Автэл / Bosch / Sirius (Continental).
 */

export type EcuBrand = 'vaz';
export type VazBusKind = 'KLINE' | 'CAN' | 'CAN_OR_KLINE';
export type DetectedVazBus = 'KLINE' | 'CAN';
export type EcuEuroClass =
  'R83' | 'E2' | 'E3' | 'E4' | 'E5' | 'R83/E2' | 'E2/E3' | 'E3/E4' | 'E4/E5';
export type EcuThrottleType = 'mechanical' | 'electronic';
export type IdentificationConfidence = 'high' | 'medium' | 'low';

export interface VazEcuFamily {
  id: string;
  brand: EcuBrand;
  name: string;
  shortBadge: string;
  bus: VazBusKind;
  euroClass: EcuEuroClass;
  throttleType: EcuThrottleType;
  radr?: string;
  tadr?: string;
  txHeader?: string;
  rxHeader?: string;
  protocolCode: string;
  fwPatterns: RegExp[];
}

export interface FirmwareRule {
  familyId: string;
  brand: EcuBrand;
  name?: string;
  bus?: VazBusKind;
  euroClass?: EcuEuroClass;
  throttleType?: EcuThrottleType;
  patterns: RegExp[];
  busFilter?: DetectedVazBus;
}

export interface HardwareRule {
  familyId: string;
  brand: EcuBrand;
  name?: string;
  bus?: VazBusKind;
  euroClass?: EcuEuroClass;
  throttleType?: EcuThrottleType;
  patterns: RegExp[];
}

export interface IdentifyFirmwareInput {
  softwareId?: string | null;
  softwareNum?: string | null;
  hardwareId?: string | null;
  busHint?: DetectedVazBus | null;
  fallbackByBus?: boolean;
}

export interface FirmwareIdentification {
  familyId: string;
  brand: EcuBrand;
  name: string;
  bus: VazBusKind;
  euroClass: EcuEuroClass;
  throttleType: EcuThrottleType;
  confidence: IdentificationConfidence;
  matchedBy: 'softwareId' | 'hardwareId' | 'busFallback';
}

export const VAZ_ECU_FAMILIES: Record<string, VazEcuFamily> = {
  // === ВАЗ K-Line (классические и массовые семейства) ===
  vaz_m154: {
    id: 'vaz_m154',
    brand: 'vaz',
    name: 'Bosch M1.5.4',
    shortBadge: 'M1.5.4',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bM1V\w*/i, /M1\.5\.4/i]
  },
  vaz_mp70: {
    id: 'vaz_mp70',
    brand: 'vaz',
    name: 'Bosch MP7.0',
    shortBadge: 'MP7.0',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    radr: '11',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bM7[VN]\w*/i, /MP7\.0/i]
  },
  vaz_j5: {
    id: 'vaz_j5',
    brand: 'vaz',
    name: 'Январь 5.1 / 5.1.x',
    shortBadge: 'Я5.1',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\b[JA]5V\w*/i, /JANVAR\s*5/i]
  },
  vaz_vs51: {
    id: 'vaz_vs51',
    brand: 'vaz',
    name: 'Итэлма VS5.1',
    shortBadge: 'VS5.1',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bV5V\w*/i, /VS\s*5\.1/i]
  },
  vaz_j72: {
    id: 'vaz_j72',
    brand: 'vaz',
    name: 'Январь 7.2',
    shortBadge: 'Я7.2',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\b[AI]2(?:01|03|04|05|06|26|33)\w*/i, /J72/i, /JANVAR\s*7\.2/i]
  },
  vaz_b797: {
    id: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7 / M7.9.7+',
    shortBadge: 'B797',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [
      /\bB1(?:0[1-9]|1K|[1-6]\d|7[0-4]|3K|C02)\w*/i,
      /\b(?:22|33)XC\w*/i,
      /\b22Y[BC]\w*/i,
      /M7\.9\.7/i
    ]
  },
  vaz_m73: {
    id: 'vaz_m73',
    brand: 'vaz',
    name: 'Итэлма / Автэл М73',
    shortBadge: 'М73',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\b[AI]3(?:02|03|08|17|27|73)\w*/i, /\bM73\b/i]
  },
  vaz_m74: {
    id: 'vaz_m74',
    brand: 'vaz',
    name: 'Итэлма М74 (K-Line)',
    shortBadge: 'М74',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bI414\w*/i, /\bI444(?!G)\w*/i, /\bI484(?!G)\w*/i]
  },
  vaz_m74k: {
    id: 'vaz_m74k',
    brand: 'vaz',
    name: 'Итэлма М74K (Классика, K-Line)',
    shortBadge: 'М74K',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bI42[89]\w*/i, /\bM74K\b/i]
  },
  vaz_m74_can: {
    id: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN / М74.5',
    shortBadge: 'М74C',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\b[IL]4(?:44G|84G|84A|45|55|64|65|66|74|75|85|86)\w*/i, /\bM74C(?:AN)?\b/i]
  },
  vaz_m74_can_map: {
    id: 'vaz_m74_can_map',
    brand: 'vaz',
    name: 'Итэлма М74 CAN (MAP)',
    shortBadge: 'М74 MAP',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI427\w*/i, /\bI455GDB1\b/i, /M74\s*CAN\s*MAP/i, /M74\.5/i]
  },
  vaz_m74m: {
    id: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN)',
    shortBadge: 'М74М',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI5(?:45|65)\w*/i, /\bM74M\b/i]
  },
  vaz_m74m_map: {
    id: 'vaz_m74m_map',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN, MAP)',
    shortBadge: 'М74М MAP',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI5(?:32|35|75)\w*/i, /M74M\s*(?:CAN\s*)?MAP/i]
  },
  vaz_m74_8: {
    id: 'vaz_m74_8',
    brand: 'vaz',
    name: 'Итэлма М74.8 / М74.8+ (CAN)',
    shortBadge: 'М74.8',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI612\w*/i, /\bI812[NT]L\w*/i, /M74\.8\+?/i]
  },
  vaz_m74_9: {
    id: 'vaz_m74_9',
    brand: 'vaz',
    name: 'Итэлма М74.9 (CAN)',
    shortBadge: 'М74.9',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI(?:8(?:1[25]|3[256]|6[25]|7[256]|85)|9(?:25|35|65|75))\w*/i, /M74\.9/i]
  },
  vaz_m75: {
    id: 'vaz_m75',
    brand: 'vaz',
    name: 'Итэлма М75',
    shortBadge: 'М75',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI(?:574|614|674)\w*/i, /\bM75\b/i]
  },
  vaz_m75_can: {
    id: 'vaz_m75_can',
    brand: 'vaz',
    name: 'Итэлма М75 CAN',
    shortBadge: 'М75 CAN',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI(?:574|614|674)\w*/i, /\bM75\s*CAN\b/i]
  },
  vaz_m86: {
    id: 'vaz_m86',
    brand: 'vaz',
    name: 'Итэлма М86 (CAN)',
    shortBadge: 'М86',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI7(?:3[2-9]|[4-7]\d|8[0-6])\w*/i, /\bM86\b/i]
  },
  vaz_m86_cng: {
    id: 'vaz_m86_cng',
    brand: 'vaz',
    name: 'Итэлма М86 CNG (ГБО, CAN)',
    shortBadge: 'М86 ГБО',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bI765(?:G|BZ|LG)\w*/i, /\bM86\s*CNG\b/i]
  },
  vaz_me1797: {
    id: 'vaz_me1797',
    brand: 'vaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (K-Line)',
    shortBadge: 'ME17',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '5',
    fwPatterns: [
      /\bB5(?:14|15|63|64|74|75|76)\w*/i,
      /\b2123B\w*/i,
      /\b1037[35]\d+\b/i,
      /\b10SW\w*/i,
      /ME17\.9\.71?/i
    ]
  },
  vaz_me1797_can: {
    id: 'vaz_me1797_can',
    brand: 'vaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (CAN)',
    shortBadge: 'ME17C',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [
      /\bB5(?:14|15|63|64|74|75|76)\w*/i,
      /\b2123B\w*/i,
      /\b1037[35]\d+\b/i,
      /\b10SW\w*/i,
      /ME17\.9\.71?/i
    ]
  },
  vaz_ems31xx: {
    id: 'vaz_ems31xx',
    brand: 'vaz',
    name: 'Sirius / Continental EMS3132 / EMS3120 / EMS3125',
    shortBadge: 'EMS31',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    radr: '7A',
    tadr: 'F1',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [
      /EMS\s*31(?:32|20|25)/i,
      /\bS110140\w*/i,
      /\bHW(?:4319|4952|6049)R\b/i,
      /\b23710(?:47|54|59|60|61|66|75|78|86|93)\d*R\b/i
    ]
  }
};

/**
 * Упорядоченные правила идентификации по серийному идентификатору ПО (уровень 1).
 * Более специфичные маски идут раньше общих (например, M113/M114 раньше M11, I444G раньше I444).
 */
export const FIRMWARE_IDENT_RULES: FirmwareRule[] = [
  // --- ВАЗ K-Line: классика R83/E2 ---
  {
    familyId: 'vaz_m154',
    brand: 'vaz',
    name: 'Bosch M1.5.4 (R83)',
    bus: 'KLINE',
    euroClass: 'R83',
    throttleType: 'mechanical',
    patterns: [/\bM1V13\w*/i]
  },
  {
    familyId: 'vaz_m154',
    brand: 'vaz',
    name: 'Bosch M1.5.4 (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bM1V(?:03|05|26)\w*/i]
  },
  {
    familyId: 'vaz_m154',
    brand: 'vaz',
    name: 'Bosch M1.5.4',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\bM1V\w*/i, /M1\.5\.4/i]
  },
  {
    familyId: 'vaz_mp70',
    brand: 'vaz',
    name: 'Bosch MP7.0 (Евро-3)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\bM7V(?:08|16)\w*/i, /\bM7N21\w*/i]
  },
  {
    familyId: 'vaz_mp70',
    brand: 'vaz',
    name: 'Bosch MP7.0 (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bM7[VN]\w*/i, /MP7\.0/i]
  },
  {
    familyId: 'vaz_j5',
    brand: 'vaz',
    name: 'Январь 5.1.x (R83)',
    bus: 'KLINE',
    euroClass: 'R83',
    throttleType: 'mechanical',
    patterns: [/\b[JA]5V(?:13|07)\w*/i]
  },
  {
    familyId: 'vaz_j5',
    brand: 'vaz',
    name: 'Январь 5.1 (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b[JA]5V(?:03|05|26)\w*/i]
  },
  {
    familyId: 'vaz_j5',
    brand: 'vaz',
    name: 'Январь 5.1 / 5.1.x',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\b[JA]5V\w*/i, /JANVAR\s*5/i]
  },
  {
    familyId: 'vaz_vs51',
    brand: 'vaz',
    name: 'Итэлма VS5.1 (R83)',
    bus: 'KLINE',
    euroClass: 'R83',
    throttleType: 'mechanical',
    patterns: [/\bV5V13\w*/i]
  },
  {
    familyId: 'vaz_vs51',
    brand: 'vaz',
    name: 'Итэлма VS5.1 (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bV5V(?:03|05|26)\w*/i]
  },
  {
    familyId: 'vaz_vs51',
    brand: 'vaz',
    name: 'Итэлма VS5.1',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\bV5V\w*/i, /VS\s*5\.1/i]
  },

  // --- Январь 7.2 / 7.2+ ---
  {
    familyId: 'vaz_j72',
    brand: 'vaz',
    name: 'Январь 7.2',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b[AI]2(?:01|03|04|05|06|26|33)\w*/i, /J72/i, /JANVAR\s*7\.2/i]
  },

  // --- Bosch M7.9.7 / M7.9.7+ ---
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7+ (Евро-3/4)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'mechanical',
    patterns: [/\bB1(?:02|03CU|04CR|04DN09|08|09|14|18|19|1K|21|3K|73|74|C02)\w*/i, /\b22Y[BC]\w*/i]
  },
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7 / M7.9.7+ (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bB1(?:0[1-7]|[1-6]\d|7[0-2])\w*/i, /\b(?:22|33)XC\w*/i, /M7\.9\.7/i]
  },

  // --- Итэлма / Автэл М73 ---
  {
    familyId: 'vaz_m73',
    brand: 'vaz',
    name: 'Итэлма / Автэл М73',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b[AI]3(?:02|03|08|17|27|73)\w*/i, /\bM73\b/i]
  },

  // --- Итэлма М74 K-Line с перекрывающимися масками I464/I474/I475/I484G (только при busHint === 'KLINE') ---
  {
    familyId: 'vaz_m74',
    brand: 'vaz',
    name: 'Итэлма М74 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    busFilter: 'KLINE',
    patterns: [/\bI4(?:64|74|75|84G)\w*/i]
  },

  // --- Итэлма М74 CAN MAP / М74.5 (OpenDiag ECU=18, строго ДО общих M74 CAN и M74 K-Line!) ---
  {
    familyId: 'vaz_m74_can_map',
    brand: 'vaz',
    name: 'Итэлма М74.5 / М74 CAN (MAP)',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bI427\w*/i, /\bI455GDB1\b/i, /M74\.5/i, /M74\s*CAN\s*MAP/i]
  },
  // --- Итэлма М74 CAN (OpenDiag ECU=17, ДМРВ) ---
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b[IL]4(?:44G|84G|84A|45|55|64|65|66|74|75|85|86)\w*/i, /\bM74C(?:AN)?\b/i]
  },

  // --- Итэлма М74K (классика, тросиковый дроссель) ---
  {
    familyId: 'vaz_m74k',
    brand: 'vaz',
    name: 'Итэлма М74K (Классика)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\bI42[89]\w*/i, /\bM74K\b/i]
  },

  // --- Итэлма М74 K-Line (e-gas) ---
  {
    familyId: 'vaz_m74',
    brand: 'vaz',
    name: 'Итэлма М74 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'electronic',
    patterns: [/\bI414\w*/i]
  },
  {
    familyId: 'vaz_m74',
    brand: 'vaz',
    name: 'Итэлма М74 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bI444(?!G)\w*/i, /\bI484(?!G)\w*/i]
  },

  // --- Итэлма М74М / М74.8(+) / М74.9 (CAN) ---
  // По OpenDiag ecudb.sqlite: ECU=86 (M74M CAN MAP) = I532/I535/I575, ECU=89 (M74M CAN) = I545/I565
  {
    familyId: 'vaz_m74m_map',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN, MAP)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI5(?:32|35|75)\w*/i, /M74M\s*(?:CAN\s*)?MAP/i]
  },
  {
    familyId: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI5(?:45|65)\w*/i, /\bM74M\b/i]
  },
  {
    familyId: 'vaz_m74_8',
    brand: 'vaz',
    name: 'Итэлма М74.8 / М74.8+ (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI612\w*/i, /\bI812[NT]L\w*/i, /M74\.8\+?/i]
  },
  {
    familyId: 'vaz_m74_9',
    brand: 'vaz',
    name: 'Итэлма М74.9 (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI(?:8(?:1[25]|3[256]|6[25]|7[256]|85)|9(?:25|35|65|75))\w*/i, /M74\.9/i]
  },

  // --- Итэлма М75 (K-Line / CAN) ---
  {
    familyId: 'vaz_m75_can',
    brand: 'vaz',
    name: 'Итэлма М75 (CAN)',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    busFilter: 'CAN',
    patterns: [/\bI(?:574|614|674)\w*/i, /\bM75\b/i]
  },
  {
    familyId: 'vaz_m75',
    brand: 'vaz',
    name: 'Итэлма М75 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    busFilter: 'KLINE',
    patterns: [/\bI(?:574|614|674)\w*/i, /\bM75\b/i]
  },
  {
    familyId: 'vaz_m75',
    brand: 'vaz',
    name: 'Итэлма М75',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bI(?:574|614|674)\w*/i, /\bM75\b/i]
  },

  // --- Итэлма М86 / М86 CNG (CAN, ВАЗ) ---
  {
    familyId: 'vaz_m86_cng',
    brand: 'vaz',
    name: 'Итэлма М86 CNG (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI765(?:G|BZ|LG)\w*/i, /M86\s*CNG/i]
  },
  {
    familyId: 'vaz_m86',
    brand: 'vaz',
    name: 'Итэлма М86 (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI7(?:3[2-9]|[4-7]\d|8[0-6])\w*/i, /\bM86\b/i]
  },

  // --- Bosch ME17.9.7 / ME17.9.71 (ВАЗ) ---
  {
    familyId: 'vaz_me1797_can',
    brand: 'vaz',
    name: 'Bosch ME17.9.71 (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    busFilter: 'CAN',
    patterns: [/\b2123B\w*/i, /\b10SW\w*/i]
  },
  {
    familyId: 'vaz_me1797_can',
    brand: 'vaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (CAN)',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    busFilter: 'CAN',
    patterns: [/\bB5(?:14|15|63|64|74|75|76)\w*/i, /\b1037[35]\d+\b/i, /ME17\.9\.71?/i]
  },
  {
    familyId: 'vaz_me1797',
    brand: 'vaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    busFilter: 'KLINE',
    patterns: [
      /\bB5(?:14|15|63|64|74|75|76)\w*/i,
      /\b2123B\w*/i,
      /\b1037[35]\d+\b/i,
      /\b10SW\w*/i,
      /ME17\.9\.71?/i
    ]
  },
  {
    familyId: 'vaz_me1797',
    brand: 'vaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [
      /\bB5(?:14|15|63|64|74|75|76)\w*/i,
      /\b2123B\w*/i,
      /\b1037[35]\d+\b/i,
      /\b10SW\w*/i,
      /ME17\.9\.71?/i
    ]
  },

  // --- Sirius / Continental EMS3132 / EMS3120 / EMS3125 (Lada Largus / XRAY / Vesta) ---
  {
    familyId: 'vaz_ems31xx',
    brand: 'vaz',
    name: 'Sirius EMS3132',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E3/E4',
    throttleType: 'mechanical',
    patterns: [/EMS\s*3132/i, /\bS110140\w*/i]
  },
  {
    familyId: 'vaz_ems31xx',
    brand: 'vaz',
    name: 'Continental EMS3120 (CAN)',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/EMS\s*3120/i, /\bHW4319R\b/i, /\b23710(?:47|54|59|60|61)\d*R\b/i]
  },
  {
    familyId: 'vaz_ems31xx',
    brand: 'vaz',
    name: 'Continental EMS3125 (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/EMS\s*3125/i, /\bHW(?:4952|6049)R\b/i, /\b23710(?:66|75|78|86|93)\d*R\b/i]
  }
];

/**
 * Правила идентификации по каталожному номеру ЭБУ (`hardwareId`, уровень 2).
 */
export const HARDWARE_IDENT_RULES: HardwareRule[] = [
  // 2111-1411020-* / 2104-1411020-* / 2112-1411020-* (M1.5.4, MP7.0, Я5.1, VS5.1, B7.9.7, Я7.2)
  {
    familyId: 'vaz_mp70',
    brand: 'vaz',
    name: 'Bosch MP7.0 (Евро-3)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b2111-1411020-50\b/i, /\b2112-1411020-50\b/i, /\b21214-1411020\b(?!-)/i]
  },
  {
    familyId: 'vaz_mp70',
    brand: 'vaz',
    name: 'Bosch MP7.0 (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b2111-1411020-40\b/i, /\b2123-1411020-10\b/i]
  },
  {
    familyId: 'vaz_m154',
    brand: 'vaz',
    name: 'Bosch M1.5.4',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [
      /\b2111-1411020(?:-(?:60|70))?\b(?!-)/i,
      /\b2112-1411020-40\b/i,
      /\b2104-1411020\b(?!-)/i
    ]
  },
  {
    familyId: 'vaz_j5',
    brand: 'vaz',
    name: 'Январь 5.1 / 5.1.x',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [
      /\b2111-1411020-(?:41|61|71)\b/i,
      /\b2112-1411020-(?:41|71)\b/i,
      /\b2104-1411020-01\b/i
    ]
  },
  {
    familyId: 'vaz_vs51',
    brand: 'vaz',
    name: 'Итэлма VS5.1',
    bus: 'KLINE',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\b2111-1411020-(?:42|62|72)\b/i, /\b2112-1411020-42\b/i, /\b2104-1411020-02\b/i]
  },
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7 / M7.9.7+',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [
      /\b2111-1411020-(?:30|80)\b/i,
      /\b2112-1411020-80\b/i,
      /\b2104-1411020-10\b/i,
      /\b11194-1411020(?:-10)?\b(?!-)/i,
      /\b11196-1411020\b(?!-)/i
    ]
  },
  {
    familyId: 'vaz_j72',
    brand: 'vaz',
    name: 'Январь 7.2',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [
      /\b2111-1411020-(?:32|81|82)\b/i,
      /\b21067-1411020-1[12]\b/i,
      /\b2130-1411020-(?:02|13)\b/i
    ]
  },

  // 21114-1411020-* (8V 1.6L: B7.9.7+, Я7.2, М73, М74)
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7 / M7.9.7+',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [/\b21114-1411020-(?:00|10|20|30|40)\b/i]
  },
  {
    familyId: 'vaz_j72',
    brand: 'vaz',
    name: 'Январь 7.2',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b21114-1411020-(?:31|32)\b/i]
  },
  {
    familyId: 'vaz_m73',
    brand: 'vaz',
    name: 'Итэлма / Автэл М73',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [
      /\b21114-1411020-(?:11|12|41|42)\b/i,
      /\b21067-1411020-2[12]\b/i,
      /\b11194-1411020-0[12]\b/i,
      /\b21128-1411020-11\b/i
    ]
  },
  {
    familyId: 'vaz_m74',
    brand: 'vaz',
    name: 'Итэлма М74 (K-Line)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'electronic',
    patterns: [/\b21114-1411020-(?:50|52|60)\b/i, /\b21126-1411020-13\b/i]
  },
  {
    familyId: 'vaz_m74k',
    brand: 'vaz',
    name: 'Итэлма М74K (Классика)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b21067-1411020-(?:32|47)\b/i]
  },

  // 21124-1411020-* (16V 1.6L: B7.9.7+, Я7.2, М73)
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7 / M7.9.7+',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [/\b21124-1411020-(?:10|20|30)\b/i]
  },
  {
    familyId: 'vaz_j72',
    brand: 'vaz',
    name: 'Январь 7.2',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b21124-1411020-(?:31|32)\b/i]
  },
  {
    familyId: 'vaz_m73',
    brand: 'vaz',
    name: 'Итэлма / Автэл М73',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b21124-1411020-(?:11|12)\b/i]
  },

  // 21126-1411020-* (16V Priora / Kalina: B7.9.7+, М73, ME17.9.7, М75, М74 CAN)
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7+ (16V)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b21126-1411020-(?:00|10|30|60)\b/i]
  },
  {
    familyId: 'vaz_m73',
    brand: 'vaz',
    name: 'Итэлма / Автэл М73 (16V)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b21126-1411020-(?:11|12|31|32)\b/i]
  },
  {
    familyId: 'vaz_me1797',
    brand: 'vaz',
    name: 'Bosch ME17.9.7',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [
      /\b21126-1411020-(?:40|45|46|50|70|75)\b/i,
      /\b11194-1411020-(?:20|30)\b/i,
      /\b21214-1411020-(?:50|60|70)\b/i,
      /\b21230?-1411020-(?:50|60)\b/i
    ]
  },
  {
    familyId: 'vaz_m75',
    brand: 'vaz',
    name: 'Итэлма М75',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b2112[68]-1411020-(?:42|47|49)\b/i]
  },
  {
    familyId: 'vaz_m74_can_map',
    brand: 'vaz',
    name: 'Итэлма М74.5 / М74 CAN (MAP)',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b21127-1411020-(?:12|22|23)\b/i, /\b21128-1411020-12\b/i]
  },
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b21126-1411020-(?:08|37|67|77|90|91|97)\b/i, /\b11189-1411020-46\b/i]
  },

  // 11183-1411020-* (Kalina 8V: B7.9.7+, Я7.2, М74)
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7+ (Kalina)',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [
      /\b11183-1411020-(?:01|20)\b/i,
      /\b21214-1411020-(?:10|20|30|40)\b/i,
      /\b2123-1411020-(?:30|40)\b/i,
      /\b21230-1411020(?:-(?:40|90))?\b(?!-)/i
    ]
  },
  {
    familyId: 'vaz_j72',
    brand: 'vaz',
    name: 'Январь 7.2 (Kalina)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b11183-1411020-(?:21|22)\b/i]
  },
  {
    familyId: 'vaz_m74',
    brand: 'vaz',
    name: 'Итэлма М74 (Kalina)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'electronic',
    patterns: [/\b11183-1411020-(?:02|52|62)\b/i]
  },

  // 11186-* / 21116-* / 21127-* (Granta / Kalina 2 / Priora 2: M74 K-Line / M74 CAN / M74.5)
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [
      /\b11186-1411020-\w*/i,
      /\b11186-\w*/i,
      /\b21116-1411020-\w*/i,
      /\b21127-1411020-\w*/i,
      /\b21127-\w*/i
    ]
  },

  // 8450* (Vesta / XRAY / Largus / Granta FL / Niva: M74 CAN / M74M / M74.8 / M74.9 / M86)
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\b845010(?:4480|6125)\b/i]
  },
  {
    familyId: 'vaz_m74m_map',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN, MAP)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b8450(?:106(?:524|84[78])|110(?:266|518|664)|111210)\b/i]
  },
  {
    familyId: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b84501068(?:49|50)\b/i]
  },
  {
    familyId: 'vaz_m74_8',
    brand: 'vaz',
    name: 'Итэлма М74.8 / М74.8+ (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b845008(?:6(?:619|620|91[12])|70(?:3[67]|7[12]))\b/i]
  },
  {
    familyId: 'vaz_m74_9',
    brand: 'vaz',
    name: 'Итэлма М74.9 (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [
      /\b845008(?:687[34]|724[67]|7712|8443)\b/i,
      /\b8450034682\b/i,
      /\b845004(?:373[23]|4113|4227|4271|5765|5998|7044)\b/i,
      /\b845009(?:2979|461[56])\b/i,
      /\b84501(?:09\d{3}|1(?:0707|1\d{3}|2\d{3}|3430)|15\d{3}|20960|60\d{3})\b/i
    ]
  },
  {
    familyId: 'vaz_m86',
    brand: 'vaz',
    name: 'Итэлма М86 (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b8450\d+\b/i]
  }
];

const _CYRILLIC_LOOKALIKES: Record<string, string> = {
  А: 'A',
  В: 'B',
  Е: 'E',
  К: 'K',
  М: 'M',
  Н: 'H',
  О: 'O',
  Р: 'P',
  С: 'C',
  Т: 'T',
  Х: 'X'
};

export function isVazMe17Family(familyId?: string | null): boolean {
  return familyId === 'vaz_me1797' || familyId === 'vaz_me1797_can';
}

function _normalizeIdentText(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/[\u00A0\s]+/g, ' ')
    .trim()
    .toUpperCase()
    .replace(/[АВЕКМНОРСТХ]/g, (ch) => _CYRILLIC_LOOKALIKES[ch] || ch);
}

function _resolveBus(ruleBus: VazBusKind, busHint?: DetectedVazBus | null): VazBusKind {
  if (ruleBus === 'CAN_OR_KLINE' && (busHint === 'CAN' || busHint === 'KLINE')) {
    return busHint;
  }
  return ruleBus;
}

function _matchFirmwareText(
  text: string,
  busHint?: DetectedVazBus | null
): FirmwareIdentification | null {
  if (!text) return null;
  for (const rule of FIRMWARE_IDENT_RULES) {
    if (rule.busFilter && rule.busFilter !== busHint) continue;
    if (!rule.patterns.some((re) => re.test(text))) continue;

    const fam = VAZ_ECU_FAMILIES[rule.familyId];
    let familyId = rule.familyId;
    const brand = rule.brand;
    let name = rule.name || fam.name;
    let bus = _resolveBus(rule.bus || fam.bus, busHint);
    let euroClass = rule.euroClass || fam.euroClass;
    let throttleType = rule.throttleType || fam.throttleType;

    // Если прошивка M74 K-Line без 'G' обнаружена на шине CAN — трактуем как M74 CAN
    if (familyId === 'vaz_m74' && busHint === 'CAN') {
      familyId = 'vaz_m74_can';
      name = VAZ_ECU_FAMILIES.vaz_m74_can.name;
      bus = 'CAN';
      euroClass = VAZ_ECU_FAMILIES.vaz_m74_can.euroClass;
      throttleType = VAZ_ECU_FAMILIES.vaz_m74_can.throttleType;
    }

    return {
      familyId,
      brand,
      name,
      bus,
      euroClass,
      throttleType,
      confidence: 'high',
      matchedBy: 'softwareId'
    };
  }
  return null;
}

function _matchHardware(
  text: string,
  busHint?: DetectedVazBus | null
): FirmwareIdentification | null {
  if (!text) return null;
  for (const rule of HARDWARE_IDENT_RULES) {
    if (!rule.patterns.some((re) => re.test(text))) continue;
    const fam = VAZ_ECU_FAMILIES[rule.familyId];
    let familyId = rule.familyId;
    let name = rule.name || fam.name;
    let bus = _resolveBus(rule.bus || fam.bus, busHint);

    // Если каталожный номер М74 совпал на CAN-шине, уточняем до М74 CAN;
    // и наоборот, если каталожный номер М74 CAN (11186/21116/21127) встретился на K-Line — трактуем как М74 K-Line.
    if (familyId === 'vaz_m74' && busHint === 'CAN') {
      familyId = 'vaz_m74_can';
      name = VAZ_ECU_FAMILIES.vaz_m74_can.name;
      bus = 'CAN';
    } else if (
      familyId === 'vaz_m74_can' &&
      busHint === 'KLINE' &&
      /\b(?:11186|21116|21127)-/i.test(text)
    ) {
      familyId = 'vaz_m74';
      name = VAZ_ECU_FAMILIES.vaz_m74.name;
      bus = 'KLINE';
    } else if (familyId === 'vaz_me1797' && busHint === 'CAN') {
      familyId = 'vaz_me1797_can';
      name = VAZ_ECU_FAMILIES.vaz_me1797_can.name;
      bus = 'CAN';
    }

    return {
      familyId,
      brand: rule.brand,
      name,
      bus,
      euroClass: rule.euroClass || fam.euroClass,
      throttleType: rule.throttleType || fam.throttleType,
      confidence: 'medium',
      matchedBy: 'hardwareId'
    };
  }
  return null;
}

const NON_VAZ_EXCLUDED_FIRMWARE_RE =
  /\b(?:VM3[12567]B\w*|VS3[567]B\w*|0800[78]_\d+|1901[5-9]_\d+|15700\d_\d+|259\.3765\.00[45](?:-\d+)?)\b/i;

function _isExcludedNonVazIdent(...texts: string[]): boolean {
  return texts.some((t) => Boolean(t) && NON_VAZ_EXCLUDED_FIRMWARE_RE.test(t));
}

/**
 * Многоуровневое определение ЭБУ ВАЗ / LADA:
 * 1) по серии/маске ПО (`softwareId`, а при отсутствии совпадения — `softwareNum`) — confidence: 'high';
 * 2) по каталожному номеру блока (`hardwareId`, либо извлечённому из строки) — confidence: 'medium';
 * 3) опциональный fallback по подсказке шины (`busHint`) — confidence: 'low'.
 */
export function identifyEcuFirmware(input: IdentifyFirmwareInput): FirmwareIdentification | null {
  const swText = _normalizeIdentText(input.softwareId);
  const numText = _normalizeIdentText(input.softwareNum);
  const hwText = _normalizeIdentText(input.hardwareId);
  const busHint = input.busHint ?? null;

  // Отсекаем прошивки ГАЗ M86/M74.9 (ECU=92) и УАЗ ME17.9.7/ME17.9.71 (VM3*/VS3*),
  // чтобы они не перехватывались как ВАЗ через fallback на softwareNum (1037*/10SW*)
  if (_isExcludedNonVazIdent(swText, numText, hwText)) {
    return null;
  }

  // Уровень 1: Серия / маска ПО (softwareId -> fallback на softwareNum)
  const swMatch = _matchFirmwareText(swText, busHint) || _matchFirmwareText(numText, busHint);
  if (swMatch) {
    return swMatch;
  }

  // Уровень 2: Каталожный номер блока (hardwareId или строка идентификации, содержащая номер)
  const hwMatch = _matchHardware(hwText || swText || numText, busHint);
  if (hwMatch) {
    return hwMatch;
  }

  // Уровень 3: Подсказка шины (только если явно запрошен fallbackByBus)
  if (input.fallbackByBus && busHint) {
    if (busHint === 'CAN') {
      const fam = VAZ_ECU_FAMILIES.vaz_m86;
      return {
        familyId: fam.id,
        brand: fam.brand,
        name: fam.name,
        bus: 'CAN',
        euroClass: fam.euroClass,
        throttleType: fam.throttleType,
        confidence: 'low',
        matchedBy: 'busFallback'
      };
    }
    const fam = VAZ_ECU_FAMILIES.vaz_m74;
    return {
      familyId: fam.id,
      brand: fam.brand,
      name: fam.name,
      bus: 'KLINE',
      euroClass: fam.euroClass,
      throttleType: fam.throttleType,
      confidence: 'low',
      matchedBy: 'busFallback'
    };
  }

  return null;
}

/**
 * Обратно совместимая обёртка для `VazExtendedProtocol.detectVazFamilyByFirmware(fwString, busHint)`.
 */
export function detectVazFamilyByFirmware(
  fwString: string | null | undefined,
  busHint: DetectedVazBus = 'KLINE',
  hardwareId?: string | null
): VazEcuFamily | null {
  const match = identifyEcuFirmware({
    softwareId: fwString,
    hardwareId,
    busHint
  });
  if (!match) return null;
  return VAZ_ECU_FAMILIES[match.familyId] || null;
}
