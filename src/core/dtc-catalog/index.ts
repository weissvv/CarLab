/**
 * Единый модульный API каталога DTC и декодера симптомов ISO 14229-1 Annex D (FTB).
 * - Синхронный поиск по отечественным модулям (`vaz-powertrain.ts`, `vaz-body-chassis.ts`) и базовому OBD-II (`obd2-base.ts`).
 * - Ленивая подгрузка расширенных чанков SAE J2012 (`sae-p0.ts`, `sae-p2-p3.ts`, `sae-c-b-u.ts`)
 *   через `ensureDtcCatalogLoaded()` при открытии вкладки «Ошибки» и перед чтением DTC.
 */

import { FTB_SYMPTOMS, lookupFtbSymptom, normalizeFtbHex, splitDtcCode } from './ftb-symptoms';
import { OBD2_DTC_DICTIONARY } from './obd2-base';
import {
  VAZ_ABS_DTC_DICT,
  VAZ_AMT_DTC_DICT,
  VAZ_BCM_CAN_DTC_DICT,
  VAZ_BCM_DTC_DICT,
  VAZ_BCM_KALINA_NORMA_DTC_DICT,
  VAZ_BODY_DTC_DICT,
  VAZ_CLIMATE_DTC_DICT,
  VAZ_CLUSTER_DTC_DICT,
  VAZ_EPS_AVIAAGR_DTC_DICT,
  VAZ_EPS_DTC_DICT,
  VAZ_EPS_MANDO_DTC_DICT,
  VAZ_EPS_VESTA_DTC_DICT,
  VAZ_GATEWAY_DTC_DICT,
  VAZ_GLONASS_DTC_DICT,
  VAZ_IPDM_DTC_DICT,
  VAZ_MULTIMEDIA_DTC_DICT,
  VAZ_PARKTRONIC_DTC_DICT,
  VAZ_SRS_AUTOLIV_DTC_DICT,
  VAZ_SRS_DTC_DICT,
  VAZ_SRS_LARGUS_DTC_DICT,
  VAZ_SRS_TAKATA_DTC_DICT,
  VAZ_SRS_XRAY_DTC_DICT
} from './vaz-body-chassis';
import {
  M73_DTC_DICTIONARY,
  VAZ_ENGINE_EXTRA_DTC_DICT,
  VAZ_POWERTRAIN_DTC_DICT
} from './vaz-powertrain';

export type DtcSystem =
  | 'engine'
  | 'abs'
  | 'eps'
  | 'srs'
  | 'bcm'
  | 'bcm_can'
  | 'climate'
  | 'amt'
  | 'cluster'
  | 'gateway'
  | 'ipdm'
  | 'glonass'
  | 'multimedia'
  | 'parktronic';
export type DtcSubSystem =
  | 'srs_autoliv'
  | 'srs_largus'
  | 'srs_takata'
  | 'srs_xray'
  | 'eps_mando'
  | 'eps_vesta'
  | 'eps_aviaagr'
  | 'bcm_kalina_norma';

export type DtcBrand = 'vaz' | 'generic';

export interface DtcLookupContext {
  system?: DtcSystem;
  subSystem?: DtcSubSystem;
  brand?: DtcBrand;
}

export interface DtcLookupDetail {
  code: string;
  baseCode: string;
  ftbHex: string | null;
  description: string;
  symptom: string | null;
  formatted: string;
  found: boolean;
  source:
    | 'system'
    | 'brand'
    | 'vaz_engine'
    | 'vaz_body'
    | 'obd2_base'
    | 'sae_extended'
    | 'fallback';
}

const SYSTEM_DICTS: Record<Exclude<DtcSystem, 'engine'>, Readonly<Record<string, string>>> = {
  abs: VAZ_ABS_DTC_DICT,
  eps: VAZ_EPS_DTC_DICT,
  srs: VAZ_SRS_DTC_DICT,
  bcm: VAZ_BCM_DTC_DICT,
  bcm_can: VAZ_BCM_CAN_DTC_DICT,
  climate: VAZ_CLIMATE_DTC_DICT,
  amt: VAZ_AMT_DTC_DICT,
  cluster: VAZ_CLUSTER_DTC_DICT,
  gateway: VAZ_GATEWAY_DTC_DICT,
  ipdm: VAZ_IPDM_DTC_DICT,
  glonass: VAZ_GLONASS_DTC_DICT,
  multimedia: VAZ_MULTIMEDIA_DTC_DICT,
  parktronic: VAZ_PARKTRONIC_DTC_DICT
};

const SUBSYSTEM_DICTS: Record<DtcSubSystem, Readonly<Record<string, string>>> = {
  srs_autoliv: VAZ_SRS_AUTOLIV_DTC_DICT,
  srs_largus: VAZ_SRS_LARGUS_DTC_DICT,
  srs_takata: VAZ_SRS_TAKATA_DTC_DICT,
  srs_xray: VAZ_SRS_XRAY_DTC_DICT,
  eps_mando: VAZ_EPS_MANDO_DTC_DICT,
  eps_vesta: VAZ_EPS_VESTA_DTC_DICT,
  eps_aviaagr: VAZ_EPS_AVIAAGR_DTC_DICT,
  bcm_kalina_norma: VAZ_BCM_KALINA_NORMA_DTC_DICT
};

const SUBSYSTEM_PARENT_SYSTEM: Record<DtcSubSystem, Exclude<DtcSystem, 'engine'>> = {
  srs_autoliv: 'srs',
  srs_largus: 'srs',
  srs_takata: 'srs',
  srs_xray: 'srs',
  eps_mando: 'eps',
  eps_vesta: 'eps',
  eps_aviaagr: 'eps',
  bcm_kalina_norma: 'bcm'
};

let saeP0Dict: Readonly<Record<string, string>> | null = null;
let saeP2P3Dict: Readonly<Record<string, string>> | null = null;
let saeCbuDict: Readonly<Record<string, string>> | null = null;
let extendedLoadPromise: Promise<void> | null = null;

/**
 * Ленивая подгрузка расширенных чанков стандартных кодов SAE J2012
 * (`sae-p0.ts`, `sae-p2-p3.ts`, `sae-c-b-u.ts`).
 * Безопасно вызывается многократно (повторные вызовы возвращают уже завершённый промис).
 */
export async function ensureDtcCatalogLoaded(): Promise<void> {
  if (saeP0Dict && saeP2P3Dict && saeCbuDict) return;
  if (!extendedLoadPromise) {
    extendedLoadPromise = Promise.all([
      import('./sae-p0'),
      import('./sae-p2-p3'),
      import('./sae-c-b-u')
    ])
      .then(([p0Mod, p2p3Mod, cbuMod]) => {
        saeP0Dict = p0Mod.SAE_P0_DTC_DICT;
        saeP2P3Dict = p2p3Mod.SAE_P2_P3_DTC_DICT;
        saeCbuDict = cbuMod.SAE_C_B_U_DTC_DICT;
      })
      .catch(() => {
        // Не блокируем диагностику при сбое динамической подгрузки чанков
        extendedLoadPromise = null;
      });
  }
  await extendedLoadPromise;
}

export function isExtendedDtcCatalogLoaded(): boolean {
  return saeP0Dict !== null && saeP2P3Dict !== null && saeCbuDict !== null;
}

function _lookupExtendedSae(baseCode: string): string | null {
  if (!saeP0Dict && !saeP2P3Dict && !saeCbuDict) return null;
  if (baseCode.startsWith('P0')) {
    return saeP0Dict?.[baseCode] ?? null;
  }
  if (baseCode.startsWith('P2') || baseCode.startsWith('P3')) {
    return saeP2P3Dict?.[baseCode] ?? null;
  }
  if (baseCode.startsWith('C') || baseCode.startsWith('B') || baseCode.startsWith('U')) {
    return saeCbuDict?.[baseCode] ?? null;
  }
  return saeP0Dict?.[baseCode] ?? saeP2P3Dict?.[baseCode] ?? saeCbuDict?.[baseCode] ?? null;
}

function _fallbackDescription(baseCode: string, context?: DtcLookupContext): string {
  const sys = context?.system;
  if (sys === 'eps') return 'Диагностический код блока ЭУР';
  if (sys === 'abs') return 'Диагностический код блока АБС / ESP';
  if (sys === 'srs') return 'Диагностический код блока подушек безопасности (SRS)';
  if (sys === 'bcm' || sys === 'bcm_can') {
    return 'Диагностический код блока кузовной электроники (ЦБКЭ)';
  }
  if (sys === 'climate') return 'Диагностический код блока климат-контроля';
  if (sys === 'amt') return 'Диагностический код блока трансмиссии (АМТ)';
  if (sys === 'cluster') return 'Диагностический код приборной панели (IPC)';
  if (sys === 'gateway') return 'Диагностический код сетевого шлюза CAN (Gateway)';
  if (sys === 'ipdm') return 'Диагностический код блока распределения питания (IPDM)';
  if (sys === 'glonass') return 'Диагностический код блока ЭРА-ГЛОНАСС';
  if (sys === 'multimedia') return 'Диагностический код блока мультимедиа';
  if (sys === 'parktronic') return 'Диагностический код блока парктроника';

  const brand = context?.brand;
  if (brand === 'vaz') {
    if (baseCode.startsWith('P')) return 'Неизвестный код ошибки контроллера ВАЗ';
    if (baseCode.startsWith('C') || baseCode.startsWith('B')) {
      return 'Диагностический код кузовного блока ВАЗ';
    }
  }

  const grp = baseCode[0];
  if (grp === 'P') return 'Код неисправности силовой установки (OBD-II)';
  if (grp === 'C') return 'Код неисправности шасси / ABS / ESP';
  if (grp === 'B') return 'Код неисправности кузовной электроники';
  if (grp === 'U') return 'Код неисправности сети CAN / связи между блоками';
  return 'Неизвестный диагностический код';
}

function _resolveBaseDtc(
  baseCode: string,
  context?: DtcLookupContext
): { description: string; found: boolean; source: DtcLookupDetail['source'] } {
  const subSys = context?.subSystem;
  const sys = context?.system ?? (subSys ? SUBSYSTEM_PARENT_SYSTEM[subSys] : undefined);
  const brand = context?.brand;

  // 1. Точный системный контекст (подвариант блока -> общий словарь системы -> OBD-II / SAE):
  // исключает подмешивание заводских C1xxx/B1xxx из других блоков и разделяет коллизии подвариантов ВАЗ.
  if (sys && sys !== 'engine') {
    if (subSys) {
      const subDict = SUBSYSTEM_DICTS[subSys];
      if (subDict[baseCode]) {
        return { description: subDict[baseCode], found: true, source: 'system' };
      }
    }
    const sysDict = SYSTEM_DICTS[sys];
    if (sysDict[baseCode]) {
      return { description: sysDict[baseCode], found: true, source: 'system' };
    }
    if (sys === 'bcm_can' && VAZ_BCM_DTC_DICT[baseCode]) {
      return { description: VAZ_BCM_DTC_DICT[baseCode], found: true, source: 'system' };
    }
    if (OBD2_DTC_DICTIONARY[baseCode]) {
      return { description: OBD2_DTC_DICTIONARY[baseCode], found: true, source: 'obd2_base' };
    }
    const extDesc = _lookupExtendedSae(baseCode);
    if (extDesc) {
      return { description: extDesc, found: true, source: 'sae_extended' };
    }
    return {
      description: _fallbackDescription(baseCode, { ...context, system: sys }),
      found: false,
      source: 'fallback'
    };
  }

  // 2. Приоритет по марке автомобиля для ДВС / контекстно-независимых запросов
  if (brand === 'vaz') {
    if (M73_DTC_DICTIONARY[baseCode]) {
      return { description: M73_DTC_DICTIONARY[baseCode], found: true, source: 'vaz_engine' };
    }
    if (VAZ_ENGINE_EXTRA_DTC_DICT[baseCode]) {
      return {
        description: VAZ_ENGINE_EXTRA_DTC_DICT[baseCode],
        found: true,
        source: 'vaz_engine'
      };
    }
    if (!sys && VAZ_BODY_DTC_DICT[baseCode]) {
      return { description: VAZ_BODY_DTC_DICT[baseCode], found: true, source: 'vaz_body' };
    }
    if (OBD2_DTC_DICTIONARY[baseCode]) {
      return { description: OBD2_DTC_DICTIONARY[baseCode], found: true, source: 'obd2_base' };
    }
  } else if (brand === 'generic') {
    // Generic OBD-II: только стандартный OBD-II -> расширенный SAE J2012 -> fallback
    if (OBD2_DTC_DICTIONARY[baseCode]) {
      return { description: OBD2_DTC_DICTIONARY[baseCode], found: true, source: 'obd2_base' };
    }
    const extendedDesc = _lookupExtendedSae(baseCode);
    if (extendedDesc) {
      return { description: extendedDesc, found: true, source: 'sae_extended' };
    }
    return {
      description: _fallbackDescription(baseCode, context),
      found: false,
      source: 'fallback'
    };
  } else {
    // Без явной марки: сначала стандартный OBD-II, затем ВАЗ и кузовные словари
    if (OBD2_DTC_DICTIONARY[baseCode]) {
      return { description: OBD2_DTC_DICTIONARY[baseCode], found: true, source: 'obd2_base' };
    }
    if (M73_DTC_DICTIONARY[baseCode]) {
      return { description: M73_DTC_DICTIONARY[baseCode], found: true, source: 'vaz_engine' };
    }
    if (VAZ_ENGINE_EXTRA_DTC_DICT[baseCode]) {
      return {
        description: VAZ_ENGINE_EXTRA_DTC_DICT[baseCode],
        found: true,
        source: 'vaz_engine'
      };
    }
    if (!sys && VAZ_BODY_DTC_DICT[baseCode]) {
      return { description: VAZ_BODY_DTC_DICT[baseCode], found: true, source: 'vaz_body' };
    }
  }

  // 3. Расширенные чанки SAE J2012 (если подгружены через ensureDtcCatalogLoaded)
  const extendedDesc = _lookupExtendedSae(baseCode);
  if (extendedDesc) {
    return { description: extendedDesc, found: true, source: 'sae_extended' };
  }

  // 4. Поиск по остальным кузовным подсистемам (если system не задан явно)
  if (!sys) {
    for (const dict of Object.values(SYSTEM_DICTS)) {
      if (dict[baseCode]) {
        return { description: dict[baseCode], found: true, source: 'vaz_body' };
      }
    }
  }

  return {
    description: _fallbackDescription(baseCode, context),
    found: false,
    source: 'fallback'
  };
}

/**
 * Подробный синхронный поиск DTC с разбором FTB-симптома и источником совпадения.
 */
export function lookupDtcDetail(code: string, context?: DtcLookupContext): DtcLookupDetail {
  const { baseCode, ftbHex } = splitDtcCode(code);
  const resolved = _resolveBaseDtc(baseCode, context);
  const symptom = ftbHex && ftbHex !== '00' ? lookupFtbSymptom(ftbHex) : null;
  const formatted = symptom ? `${resolved.description} — ${symptom}` : resolved.description;
  const fullCode = ftbHex ? `${baseCode}-${ftbHex}` : baseCode;
  return {
    code: fullCode,
    baseCode,
    ftbHex,
    description: resolved.description,
    symptom,
    formatted,
    found: resolved.found,
    source: resolved.source
  };
}

/**
 * Синхронный поиск описания DTC по базовым (и при загрузке — расширенным) словарям
 * с учётом контекста системы и марки.
 * Если в коде присутствует суффикс FTB (`P0102-13`), симптом добавляется автоматически.
 */
export function lookupDtc(code: string, context?: DtcLookupContext): string {
  return lookupDtcDetail(code, context).formatted;
}

/**
 * Форматирует описание кода неисправности вместе с расшифровкой 1-байтного FTB-симптома ISO 14229-1.
 * Пример: `formatDtcWithSymptom('P0102', '13')` -> `'ДМРВ: низкий уровень сигнала — Обрыв цепи'`.
 */
export function formatDtcWithSymptom(
  code: string,
  ftbHex?: string | number | null,
  context?: DtcLookupContext
): string {
  const parsed = splitDtcCode(code);
  const resolvedFtb = normalizeFtbHex(ftbHex) ?? parsed.ftbHex;
  const baseDesc = _resolveBaseDtc(parsed.baseCode, context).description;
  if (!resolvedFtb || resolvedFtb === '00') {
    return baseDesc;
  }
  const symptom = lookupFtbSymptom(resolvedFtb);
  if (!symptom) {
    return baseDesc;
  }
  return `${baseDesc} — ${symptom}`;
}

export {
  FTB_SYMPTOMS,
  lookupFtbSymptom,
  M73_DTC_DICTIONARY,
  normalizeFtbHex,
  OBD2_DTC_DICTIONARY,
  splitDtcCode,
  VAZ_ABS_DTC_DICT,
  VAZ_AMT_DTC_DICT,
  VAZ_BCM_CAN_DTC_DICT,
  VAZ_BCM_DTC_DICT,
  VAZ_BCM_KALINA_NORMA_DTC_DICT,
  VAZ_BODY_DTC_DICT,
  VAZ_CLIMATE_DTC_DICT,
  VAZ_CLUSTER_DTC_DICT,
  VAZ_ENGINE_EXTRA_DTC_DICT,
  VAZ_EPS_AVIAAGR_DTC_DICT,
  VAZ_EPS_DTC_DICT,
  VAZ_EPS_MANDO_DTC_DICT,
  VAZ_EPS_VESTA_DTC_DICT,
  VAZ_GATEWAY_DTC_DICT,
  VAZ_GLONASS_DTC_DICT,
  VAZ_IPDM_DTC_DICT,
  VAZ_MULTIMEDIA_DTC_DICT,
  VAZ_PARKTRONIC_DTC_DICT,
  VAZ_POWERTRAIN_DTC_DICT,
  VAZ_SRS_AUTOLIV_DTC_DICT,
  VAZ_SRS_DTC_DICT,
  VAZ_SRS_LARGUS_DTC_DICT,
  VAZ_SRS_TAKATA_DTC_DICT,
  VAZ_SRS_XRAY_DTC_DICT
};
