/**
 * Декларативный реестр автоопределения ЭБУ и прошивок ВАЗ / ГАЗ / УАЗ / ЗАЗ.
 * Реестр автоопределения ЭБУ по заводской системе маркировки ПО и каталожных номеров
 * АвтоВАЗ / Итэлма / Автэл / Bosch / Микас / СОАТЭ / Sirius (Continental).
 */

export type EcuBrand = 'vaz' | 'gaz' | 'uaz' | 'zaz';
export type VazBusKind = 'KLINE' | 'CAN' | 'CAN_OR_KLINE' | 'KLINE_9600_RAW';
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
  busHint?: DetectedVazBus | 'KLINE_9600_RAW' | null;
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
    fwPatterns: [
      /\b[IL]4(?:44G|84G|27|45|55|64|65|66|74|75|85|86)\w*/i,
      /M74\.5/i,
      /\bM74C(?:AN)?\b/i
    ]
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
    fwPatterns: [/\bI4(?:45|55|65|75|84M|85)\w*/i, /M74\s*CAN\s*MAP/i, /M74\.5\s*MAP/i]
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
    fwPatterns: [/\bI5(?:32|35|45|65|75)\w*/i, /\bM74M\b/i]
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
    fwPatterns: [
      /\bI(?:8(?:1[25]|3[256]|6[25]|7[256]|85)|9(?:25|35|65|75))\w*/i,
      /\b(?:0800[78]|1901\d|15700\d)_\d+\b/i,
      /M74\.9/i
    ]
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
  },

  // === УАЗ / ГАЗ Bosch ME17.9.7 / ME17.9.71 (6 модификаций OpenDiag + общий алиас) и Итэлма М86 ===
  uaz_me1797: {
    id: 'uaz_me1797',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (УАЗ)',
    shortBadge: 'ME17У',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '5',
    fwPatterns: [/\bV[MS]3[1-8]B\w*/i]
  },
  uaz_me1797_mt: {
    id: 'uaz_me1797_mt',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 MT (ГАЗ / УАЗ)',
    shortBadge: 'ME17 MT',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bVM32B\w*/i]
  },
  uaz_me1797_et: {
    id: 'uaz_me1797_et',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 ET (УАЗ)',
    shortBadge: 'ME17 ET',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bVM3[15]B\w*/i]
  },
  uaz_me1797_map: {
    id: 'uaz_me1797_map',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 MAP (УАЗ)',
    shortBadge: 'ME17 MAP',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bVM3[67]B\w*/i]
  },
  uaz_me17971_map: {
    id: 'uaz_me17971_map',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 MAP (УАЗ, K-Line)',
    shortBadge: 'ME17.71M',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bVS3[5-8]B\w*/i]
  },
  uaz_me17971_can_vs35: {
    id: 'uaz_me17971_can_vs35',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 CAN VS35 (УАЗ)',
    shortBadge: 'ME17 VS35',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bVS35B\w*/i]
  },
  uaz_me17971_can_vs36: {
    id: 'uaz_me17971_can_vs36',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 CAN VS36 (УАЗ)',
    shortBadge: 'ME17 VS36',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bVS3[67]B\w*/i]
  },
  uaz_m86: {
    id: 'uaz_m86',
    brand: 'uaz',
    name: 'Итэлма М86 (УАЗ, CAN)',
    shortBadge: 'М86У',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    txHeader: '7E0',
    rxHeader: '7E8',
    protocolCode: '6',
    fwPatterns: [/\bZU\d{5}_\d+\b/i, /\b2[34]0(?:0[789]|1\d)_\d+\b/i]
  },

  // === ГАЗ / УАЗ / ЗАЗ (K-Line KWP2000) ===
  zaz_mikas76: {
    id: 'zaz_mikas76',
    brand: 'zaz',
    name: 'Микас 7.6 (ЗАЗ)',
    shortBadge: 'М7.6',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bV09\w*/i, /\bM76\w*/i, /AEC\s*02\.30/i, /MIKAS\s*7\.6/i]
  },
  mikas_10_3: {
    id: 'mikas_10_3',
    brand: 'gaz',
    name: 'Микас 10.3 / 11.3 / 11.4+',
    shortBadge: 'М10.3',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bM1(?:03|13|14)\w*/i, /AEC\s*02\.33\S*/i]
  },
  mikas_11: {
    id: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 / VS8 / 11CR / 11MT / 11ET',
    shortBadge: 'М11',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\b079[89]_\w*/i, /\b0800_\w*/i, /\b82[125]\.\w*/i, /\bM11(?!3|4)\w*/i]
  },
  mikas_12: {
    id: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12 / 12.3 / 12.48 (ГАЗ)',
    shortBadge: 'М12',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [
      /\bUE(?:09|10|20|21|22|23|42)\d*_\d+\b/i,
      /\bM12(?:\.48|448|5\w*|4\d{2,}\w*)\b/i,
      /\bMIKAS\s*12(?:\.[345]8?)?/i
    ]
  },

  // === Старые блоки ГАЗ / УАЗ на K-Line 9600 бод (RAW) ===
  mikas_7_raw: {
    id: 'mikas_7_raw',
    brand: 'gaz',
    name: 'Микас 5.4 / 7.1 / 7.2 / СОАТЭ (K-Line 9600)',
    shortBadge: 'М7.1',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    radr: '10',
    tadr: 'F1',
    protocolCode: '5',
    fwPatterns: [/\bE0000\w*/i, /\bU[WY]ZDA\w*/i, /\bG2Z\w*/i, /\bW4Z\w*/i]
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
    patterns: [/\bM1V(?:03|05)\w*/i]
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
    patterns: [/\bM7[VN]20\w*/i]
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
    patterns: [/\b[JA]5V13\w*/i]
  },
  {
    familyId: 'vaz_j5',
    brand: 'vaz',
    name: 'Январь 5.1 (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b[JA]5V(?:03|05|07)\w*/i]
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
    patterns: [/\bV5V(?:03|05)\w*/i]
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
    patterns: [/\bB1(?:08|09|14|1K|26|3K|73|74)\w*/i, /\b22Y[BC]\w*/i]
  },
  {
    familyId: 'vaz_b797',
    brand: 'vaz',
    name: 'Bosch M7.9.7 / M7.9.7+ (Евро-2)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bB1(?:0[1-7]|[1-6]\d|7[0-2]|C02)\w*/i, /\b(?:22|33)XC\w*/i, /M7\.9\.7/i]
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

  // --- Итэлма М74 CAN / М74 CAN MAP / М74.5 (строго ДО общих M74 K-Line!) ---
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74.5 (CAN)',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bI427\w*/i, /M74\.5/i]
  },
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN MAP',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\b[IL]4(?:84G|55GD|64|65|66|74|75|85|86)\w*/i]
  },
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bI4(?:44G|45|55)\w*/i, /\bM74C(?:AN)?\b/i]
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
  {
    familyId: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN, MAP)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI5(?:45|65)\w*/i, /M74M\s*(?:CAN\s*)?MAP/i]
  },
  {
    familyId: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bI5(?:32|35|75)\w*/i, /\bM74M\b/i]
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
  {
    familyId: 'vaz_m74_9',
    brand: 'gaz',
    name: 'Итэлма М74.9 (ГАЗ, CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b(?:0800[78]|1901\d|15700\d)_\d+\b/i]
  },

  // --- Итэлма М75 (K-Line / CAN) ---
  {
    familyId: 'vaz_m75',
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

  // --- Итэлма М86 / М86 CNG (CAN, ВАЗ и УАЗ) ---
  {
    familyId: 'vaz_m86',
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
  {
    familyId: 'uaz_m86',
    brand: 'uaz',
    name: 'Итэлма М86 (УАЗ, CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\bZU\d{5}_\d+\b/i, /\b2[34]0(?:0[789]|1\d)_\d+\b/i]
  },

  // --- Bosch ME17.9.7 / ME17.9.71 (УАЗ/ГАЗ и ВАЗ, 8 версий OpenDiag) ---
  {
    familyId: 'uaz_me17971_can_vs36',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 CAN VS36 (УАЗ)',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    busFilter: 'CAN',
    patterns: [/\bVS3[67]B\w*/i]
  },
  {
    familyId: 'uaz_me17971_can_vs35',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 CAN VS35 (УАЗ)',
    bus: 'CAN',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    busFilter: 'CAN',
    patterns: [/\bVS35B\w*/i, /\bVM3[1-8]B\w*/i]
  },
  {
    familyId: 'uaz_me17971_map',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 MAP (УАЗ, K-Line)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\bVS3[5-8]B\w*/i]
  },
  {
    familyId: 'uaz_me1797_mt',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 MT (ГАЗ / УАЗ)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'mechanical',
    patterns: [/\bVM32B\w*/i]
  },
  {
    familyId: 'uaz_me1797_et',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 ET (УАЗ)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'electronic',
    patterns: [/\bVM3[15]B\w*/i]
  },
  {
    familyId: 'uaz_me1797_map',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 MAP (УАЗ)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bVM3[67]B\w*/i]
  },
  {
    familyId: 'uaz_me1797',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (УАЗ)',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\bV[MS]3[1-8]B\w*/i]
  },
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
  },

  // --- ЗАЗ / ГАЗ / УАЗ K-Line KWP2000 ---
  {
    familyId: 'zaz_mikas76',
    brand: 'zaz',
    name: 'Микас 7.6 (ЗАЗ)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bV09\w*/i, /\bM76\w*/i, /AEC\s*02\.30\S*/i, /MIKAS\s*7\.6/i]
  },
  // Микас 10.3 / 11.3 / 11.4+ (ЗАЗ Sens / Chance / Slavuta) — раньше общих M113/M114!
  {
    familyId: 'mikas_10_3',
    brand: 'zaz',
    name: 'Микас 10.3 / 11.3 / 11.4+ (ЗАЗ)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [
      /\bM113\d*(?:SS|SL|TF)\w*/i,
      /\bM114\d*(?:SK|SS|TF|YO)\w*/i,
      /\bM103\d*(?:SL|TF|SS)\w*/i,
      /AEC\s*02\.33\.(?:107|111)\S*/i
    ]
  },
  {
    familyId: 'mikas_10_3',
    brand: 'gaz',
    name: 'Микас 10.3 / 11.3 / 11.4+ (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\bM11[34]\w*/i, /AEC\s*02\.33\S*/i]
  },
  {
    familyId: 'mikas_10_3',
    brand: 'gaz',
    name: 'Микас 10.3 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\bM103\w*/i]
  },

  // Микас 11 / VS8 E2 / 11CR / 11MT / 11ET
  {
    familyId: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 ЕТ (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'electronic',
    patterns: [/\b0799_\w*/i, /\bM11ET\w*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 CR (ГАЗ Chrysler)',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [/\b0800_\w*/i, /\bM11CR\w*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'uaz',
    name: 'Микас 11 / VS8 (УАЗ)',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [/\b822\.\w*/i, /\b825\.\w*/i, /\b0798_\w*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 / VS8 / 11MT (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b821\.\w*/i, /\bM11(?!3|4)\w*/i]
  },

  // Микас 12 / 12.3 / 12.48 (ГАЗель Бизнес / Next, УМЗ-42164 / A274 / ЗМЗ-405/409, битопливные CNG/LPG)
  {
    familyId: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12.48 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\bM12(?:\.48|448)\b/i, /\bMIKAS\s*12\.48\b/i]
  },
  {
    familyId: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12.3 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\bM124\d{2,}\w*/i, /\bMIKAS\s*12\.3\b/i]
  },
  {
    familyId: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\bUE(?:09|10|20|21|22|23|42)\d*_\d+\b/i, /\bM125\w*/i, /\bMIKAS\s*12(?:\.5)?\b/i]
  },

  // --- Старые Микас 5.4 / 7.1 / 7.2 / СОАТЭ (K-Line 9600 бод, RAW) ---
  {
    familyId: 'mikas_7_raw',
    brand: 'uaz',
    name: 'Микас 7.2 (УАЗ, K-Line 9600)',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\bE0000(?:518|519|535|544|625|626|629)\b/i]
  },
  {
    familyId: 'mikas_7_raw',
    brand: 'gaz',
    name: 'СОАТЭ 302/31.3763 (ГАЗ, K-Line 9600)',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\bG2Z\w*/i]
  },
  {
    familyId: 'mikas_7_raw',
    brand: 'gaz',
    name: 'Микас 5.4 / 7.1 (ГАЗ, K-Line 9600)',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\bE0000\w*/i, /\bU[WY]ZDA\w*/i, /\bW4Z\w*/i]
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
    name: 'Bosch MP7.0',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [
      /\b2111-1411020-(?:40|50)\b/i,
      /\b2112-1411020-50\b/i,
      /\b2123-1411020-10\b/i,
      /\b21214-1411020\b(?!-)/i
    ]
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
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74 CAN',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [
      /\b21126-1411020-(?:08|37|67|77|90|91|97)\b/i,
      /\b11189-1411020-46\b/i,
      /\b21128-1411020-12\b/i
    ]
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
    patterns: [/\b11186-1411020-\w*/i, /\b11186-\w*/i, /\b21116-1411020-\w*/i]
  },
  {
    familyId: 'vaz_m74_can',
    brand: 'vaz',
    name: 'Итэлма М74.5 (CAN)',
    bus: 'CAN',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b21127-1411020-\w*/i, /\b21127-\w*/i]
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
    familyId: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN, MAP)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b84501068(?:49|50)\b/i]
  },
  {
    familyId: 'vaz_m74m',
    brand: 'vaz',
    name: 'Итэлма М74М (CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b8450(?:106(?:524|84[78])|110(?:266|518|664)|111210)\b/i]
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
  },

  // Каталожные номера ГАЗ / УАЗ (М74.9 ГАЗ, М86 УАЗ, ME17.9.7 УАЗ, Микас / СОАТЭ)
  {
    familyId: 'vaz_m74_9',
    brand: 'gaz',
    name: 'Итэлма М74.9 (ГАЗ, CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b259\.3765\.\d{3}-\d{2}\b/i]
  },
  {
    familyId: 'uaz_m86',
    brand: 'uaz',
    name: 'Итэлма М86 (УАЗ, CAN)',
    bus: 'CAN',
    euroClass: 'E5',
    throttleType: 'electronic',
    patterns: [/\b(?:236021-?3763015|330300-3763010)(?:-\d{2})?\b/i]
  },
  {
    familyId: 'uaz_me1797_mt',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 MT (ГАЗ / УАЗ)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'mechanical',
    patterns: [/\b220695-3763013(?:-\d{2})?\b/i, /\b220695-3763014-00\b/i]
  },
  {
    familyId: 'uaz_me1797_et',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 ET (УАЗ)',
    bus: 'KLINE',
    euroClass: 'E3/E4',
    throttleType: 'electronic',
    patterns: [
      /\b3163-3763013-00\b/i,
      /\b3163-00-3763013(?:-\d{2})?\b/i,
      /\b3163-00-3763014(?:-\d{2})?\b/i
    ]
  },
  {
    familyId: 'uaz_me1797_map',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 MAP (УАЗ)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b(?:3163|220695|315195)-3763014-20\b/i]
  },
  {
    familyId: 'uaz_me17971_map',
    brand: 'uaz',
    name: 'Bosch ME17.9.71 MAP (УАЗ, K-Line)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [
      /\b3163-3763014-30\b/i,
      /\b316300?-3763015(?:-\d{2})?\b/i,
      /\b(?:220695|315195)-3763014-30\b/i,
      /\b(?:220695|315195)-3763015(?:-\d{2})?\b/i
    ]
  },
  {
    familyId: 'uaz_me1797',
    brand: 'uaz',
    name: 'Bosch ME17.9.7 / ME17.9.71 (УАЗ)',
    bus: 'CAN_OR_KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\b(?:3163(?:-00|00)?|220695|315195)-376301[345](?:-\d{2})?\b/i]
  },
  {
    familyId: 'mikas_7_raw',
    brand: 'gaz',
    name: 'Микас 7.1 (ГАЗ, K-Line 9600)',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\b24[13]\.3763\S*/i]
  },
  {
    familyId: 'mikas_7_raw',
    brand: 'uaz',
    name: 'Микас 7.2 (УАЗ, K-Line 9600)',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\b293\.3763\S*/i]
  },
  {
    familyId: 'mikas_7_raw',
    brand: 'gaz',
    name: 'СОАТЭ 302.3763 (ГАЗ, K-Line 9600)',
    bus: 'KLINE_9600_RAW',
    euroClass: 'R83/E2',
    throttleType: 'mechanical',
    patterns: [/\b302\.3763\S*/i]
  },
  {
    familyId: 'mikas_10_3',
    brand: 'zaz',
    name: 'Микас 10.3 / 11.3 / 11.4+ (ЗАЗ)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b57[24]\.3763\S*/i, /\b110308-1411020\S*/i, /\bTF69[89Y]\w*/i]
  },
  {
    familyId: 'mikas_10_3',
    brand: 'gaz',
    name: 'Микас 10.3 / 11.3 / 11.4+ (ГАЗ / УАЗ)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'mechanical',
    patterns: [/\b4216[.-]3763\S*/i, /\b220694-3763\S*/i, /\b575\.3763\S*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 ЕТ (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E3',
    throttleType: 'electronic',
    patterns: [/\b371\.3763\S*/i, /\b905\.3761\S*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 CR (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [/\b581\.3763\S*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'uaz',
    name: 'Микас 11 / VS8 (УАЗ)',
    bus: 'KLINE',
    euroClass: 'E2/E3',
    throttleType: 'mechanical',
    patterns: [/\b822\.3763\S*/i, /\b825\.3763\S*/i, /\b3163-3763011\S*/i, /\b220695-3763011\S*/i]
  },
  {
    familyId: 'mikas_11',
    brand: 'gaz',
    name: 'Микас 11 / VS8 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E2',
    throttleType: 'mechanical',
    patterns: [/\b82[134]\.3763\S*/i, /\b805\.3763\S*/i]
  },
  {
    familyId: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12.3 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E4',
    throttleType: 'electronic',
    patterns: [/\b42164[.-]3763\S*/i]
  },
  {
    familyId: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12.48 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\b9865\.3763(?:\s*\d+)?\S*/i]
  },
  {
    familyId: 'mikas_12',
    brand: 'gaz',
    name: 'Микас 12 (ГАЗ)',
    bus: 'KLINE',
    euroClass: 'E4/E5',
    throttleType: 'electronic',
    patterns: [/\b98(?:15|66|67|93)\.3763(?:\s*\d+)?\S*/i]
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

const _UAZ_ME17_HW_RE = /\b(?:3163(?:-00|00)?|220695|315195)-376301[345](?:-\d{2})?\b/i;
const _UAZ_ME17_VS36_HW_RE = /\b(?:220695|315195)-376301(?:4-30|5(?:-\d{2})?)\b/i;
const _BOSCH_GENERIC_SWNUM_RE = /\b(?:1037[35]\d+|10SW\w+)\b/i;

export function isVazMe17Family(familyId?: string | null): boolean {
  return familyId === 'vaz_me1797' || familyId === 'vaz_me1797_can';
}

export function isUazMe17Family(familyId?: string | null): boolean {
  return (
    familyId === 'uaz_me1797' ||
    familyId === 'uaz_me1797_mt' ||
    familyId === 'uaz_me1797_et' ||
    familyId === 'uaz_me1797_map' ||
    familyId === 'uaz_me17971_map' ||
    familyId === 'uaz_me17971_can_vs35' ||
    familyId === 'uaz_me17971_can_vs36'
  );
}

export function isUazMe17CanFamily(familyId?: string | null): boolean {
  return (
    familyId === 'uaz_me1797' ||
    familyId === 'uaz_me17971_can_vs35' ||
    familyId === 'uaz_me17971_can_vs36'
  );
}

export function isUazMe17KlineMapFamily(familyId?: string | null): boolean {
  return familyId === 'uaz_me1797_map' || familyId === 'uaz_me17971_map';
}

export function isUazMe17Shift2Family(familyId?: string | null): boolean {
  return familyId === 'uaz_me17971_map';
}

export function isUazMe17Vs35Family(familyId?: string | null): boolean {
  return familyId === 'uaz_me17971_can_vs35';
}

function _normalizeIdentText(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/[\u00A0\s]+/g, ' ')
    .trim()
    .toUpperCase()
    .replace(/[АВЕКМНОРСТХ]/g, (ch) => _CYRILLIC_LOOKALIKES[ch] || ch);
}

function _resolveBus(
  ruleBus: VazBusKind,
  busHint?: DetectedVazBus | 'KLINE_9600_RAW' | null
): VazBusKind {
  if (ruleBus === 'CAN_OR_KLINE' && (busHint === 'CAN' || busHint === 'KLINE')) {
    return busHint;
  }
  return ruleBus;
}

function _matchFirmwareText(
  text: string,
  hwText: string,
  busHint?: DetectedVazBus | 'KLINE_9600_RAW' | null
): FirmwareIdentification | null {
  if (!text) return null;
  for (const rule of FIRMWARE_IDENT_RULES) {
    if (rule.busFilter && rule.busFilter !== busHint) continue;
    if (!rule.patterns.some((re) => re.test(text))) continue;

    const fam = VAZ_ECU_FAMILIES[rule.familyId];
    let familyId = rule.familyId;
    let brand = rule.brand;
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

    // Если совпал общий Bosch SoftwareNum (1037*/10SW*), но каталожный номер — УАЗ ME17.9.7, уточняем до точного подтипа УАЗ
    if (
      isVazMe17Family(familyId) &&
      hwText &&
      _BOSCH_GENERIC_SWNUM_RE.test(text) &&
      _UAZ_ME17_HW_RE.test(hwText)
    ) {
      const hwUaz = _matchHardware(hwText, busHint);
      const uazFam =
        (hwUaz && VAZ_ECU_FAMILIES[hwUaz.familyId]) ||
        (busHint === 'CAN'
          ? VAZ_ECU_FAMILIES.uaz_me17971_can_vs35
          : VAZ_ECU_FAMILIES.uaz_me17971_map);
      familyId = uazFam.id;
      brand = uazFam.brand;
      name = hwUaz?.name || uazFam.name;
      bus = _resolveBus(uazFam.bus, busHint);
      euroClass = hwUaz?.euroClass || uazFam.euroClass;
      throttleType = hwUaz?.throttleType || uazFam.throttleType;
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
  busHint?: DetectedVazBus | 'KLINE_9600_RAW' | null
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
    } else if (isUazMe17Family(familyId) && busHint === 'CAN') {
      const isVs36 = _UAZ_ME17_VS36_HW_RE.test(text);
      const canFam = isVs36
        ? VAZ_ECU_FAMILIES.uaz_me17971_can_vs36
        : VAZ_ECU_FAMILIES.uaz_me17971_can_vs35;
      familyId = canFam.id;
      name = canFam.name;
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

/**
 * Многоуровневое определение ЭБУ ВАЗ / ГАЗ / УАЗ / ЗАЗ:
 * 1) по серии/маске ПО (`softwareId`, а при отсутствии совпадения — `softwareNum`) — confidence: 'high';
 * 2) по каталожному номеру блока (`hardwareId`, либо извлечённому из строки) — confidence: 'medium';
 * 3) опциональный fallback по подсказке шины (`busHint`) — confidence: 'low'.
 */
export function identifyEcuFirmware(input: IdentifyFirmwareInput): FirmwareIdentification | null {
  const swText = _normalizeIdentText(input.softwareId);
  const numText = _normalizeIdentText(input.softwareNum);
  const hwText = _normalizeIdentText(input.hardwareId);
  const busHint = input.busHint ?? null;

  // Уровень 1: Серия / маска ПО (softwareId -> fallback на softwareNum)
  const swMatch =
    _matchFirmwareText(swText, hwText, busHint) || _matchFirmwareText(numText, hwText, busHint);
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
    if (busHint === 'KLINE_9600_RAW') {
      const fam = VAZ_ECU_FAMILIES.mikas_7_raw;
      return {
        familyId: fam.id,
        brand: fam.brand,
        name: fam.name,
        bus: 'KLINE_9600_RAW',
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
