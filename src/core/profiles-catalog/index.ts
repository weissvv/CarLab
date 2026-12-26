/**
 * Ленивый каталог расширенных профилей иномарок CarLab (топ-15 платформ СНГ).
 *
 * Архитектура:
 * - `PROFILE_CATALOG_INDEX` содержит только компактные метаданные (марка, модели, годы,
 *   шина, превью ECU и счётчик PID) и загружается синхронно (<15 КБ).
 * - Полные профили с таблицами UDS / Mode 21/22 PID и формулами Formula Engine v2
 *   подгружаются лениво через dynamic `import()` отдельного чанка выбранной марки
 *   (Vite code-splitting, нулевое влияние на холодный старт).
 */

import type { VehicleProfile } from '../types';
import type {
  CatalogProfileDefinition,
  ProfileCatalogIndexEntry,
  ProfileCatalogShardId
} from './types';

export type { CatalogProfileDefinition, ProfileCatalogIndexEntry, ProfileCatalogShardId };

export const PROFILE_CATALOG_INDEX: readonly ProfileCatalogIndexEntry[] = [
  {
    id: 'vag_uds_mqb_pq',
    shardId: 'vag',
    name: 'VAG CAN UDS (MQB / PQ26 / PQ35)',
    shortBadge: 'VAG UDS',
    brand: 'VAG (VW / Audi / Skoda / SEAT)',
    models: ['Polo', 'Tiguan', 'Golf', 'Passat', 'Octavia', 'Rapid', 'Kodiaq', 'A3', 'Q5'],
    years: '2010–2025',
    busLabel: 'CAN 11-bit UDS',
    category: 'vag',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'VW, Skoda, Audi, SEAT (MQB / PQ26 / PQ35): масло ДВС и DSG, сцепления K1/K2, наддув, рампа, пропуски, DPF и Haldex.',
    ecuPreview: ['ДВС', 'DSG / АКПП', 'ABS', 'SRS', 'Климат', 'AWD Haldex', 'Gateway'],
    ecuCount: 7,
    pidCount: 20,
    highlights: ['Масло DSG / K1-K2', 'Наддув + Δ', 'Пропуски Ц1–Ц4', 'DPF TDI', 'Haldex']
  },
  {
    id: 'vag_tp20_ext',
    shardId: 'vag',
    name: 'VAG TP 2.0 Расширенный (ДВС 0x01)',
    shortBadge: 'TP 2.0+',
    brand: 'VAG (VW / Audi / Skoda / SEAT)',
    models: ['Octavia A5', 'Passat B6', 'Golf 5/6', 'Jetta 5', 'Tiguan I', 'A3 8P', 'Superb II'],
    years: '2004–2013',
    busLabel: 'CAN TP 2.0 (0x01)',
    category: 'vag',
    protocolType: 'vag_tp20',
    protocolCode: '6',
    defaultHeader: '200',
    moduleAddr: 0x01,
    description:
      'Группы измерений ДВС 001–005 + пропуски (015/016), откаты УОЗ (020), LTFT (032), фазы ГРМ (093) и наддув (115).',
    ecuPreview: ['ДВС (0x01)'],
    ecuCount: 1,
    pidCount: 13,
    highlights: ['Гр. 015/016 Пропуски', 'Гр. 020 Детонация', 'Гр. 032 LTFT', 'Гр. 115 Наддув']
  },
  {
    id: 'vag_tp20_dsg',
    shardId: 'vag',
    name: 'VAG TP 2.0 АКПП / DSG (блок 0x02)',
    shortBadge: 'TP2 DSG',
    brand: 'VAG (VW / Audi / Skoda / SEAT)',
    models: ['DSG-6 DQ250', 'DSG-7 DQ200', 'Aisin 09G', 'Octavia A5', 'Passat B6'],
    years: '2004–2013',
    busLabel: 'CAN TP 2.0 (0x02)',
    category: 'vag',
    protocolType: 'vag_tp20',
    protocolCode: '6',
    defaultHeader: '200',
    moduleAddr: 0x02,
    description:
      'Прямая диагностика коробки АКПП / DSG (0x02): температура масла, мехатроника, сцеплений K1/K2 и давление линии.',
    ecuPreview: ['АКПП / DSG (0x02)'],
    ecuCount: 1,
    pidCount: 6,
    highlights: ['Масло DSG', 'Сцепления K1/K2', 'Давление линии', 'Ошибки 0x02']
  },
  {
    id: 'hyundai_kia_can',
    shardId: 'hyundai-kia',
    name: 'Hyundai / Kia CAN (ДВС + АКПП/DCT + TPMS)',
    shortBadge: 'HK CAN',
    brand: 'Hyundai / Kia',
    models: ['Solaris', 'Rio', 'Creta', 'Elantra', 'Ceed', 'Sportage', 'Tucson', 'Sorento', 'K5'],
    years: '2010–2025',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Solaris, Rio, Creta, Sportage, Ceed: температура ATF и сцеплений 7DCT, давление шин TPMS, пропуски, CVVT, GDI, DPF и AWD.',
    ecuPreview: ['ДВС', 'АКПП / DCT', 'ABS', 'SRS', 'TPMS', 'Климат', 'AWD'],
    ecuCount: 7,
    pidCount: 20,
    highlights: ['Темп. ATF / 7DCT', 'TPMS 4 шины', 'Пропуски Ц1–Ц4', 'Муфта AWD']
  },
  {
    id: 'toyota_lexus_can',
    shardId: 'toyota-lexus',
    name: 'Toyota / Lexus CAN (ДВС + АКПП/CVT + Hybrid)',
    shortBadge: 'Toyota',
    brand: 'Toyota / Lexus',
    models: ['Camry', 'RAV4', 'Corolla', 'Prado', 'Highlander', 'Prius', 'RX', 'NX', 'ES'],
    years: '2007–2025',
    busLabel: 'CAN 11-bit Mode 21/UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Camry, RAV4, Corolla, Prado, Prius, Lexus: 2 датчика ATF/CVT, блокировка ГДТ, пропуски, ВВБ гибрида (SOC, ток, ΔV ячеек) и TPMS.',
    ecuPreview: ['ДВС', 'АКПП / CVT', 'Hybrid HV', 'ВВБ', 'ABS', 'SRS', 'TPMS', 'Климат'],
    ecuCount: 8,
    pidCount: 18,
    highlights: ['ATF #1/#2 & CVT', 'Hybrid ВВБ + ΔV', 'Пропуски Ц1–Ц4', 'TPMS']
  },
  {
    id: 'renault_nissan_can',
    shardId: 'renault-nissan',
    name: 'Renault / Dacia / Nissan CAN (вкл. CVT и 4WD)',
    shortBadge: 'Ren/Nis',
    brand: 'Renault / Dacia / Nissan',
    models: ['Logan', 'Sandero', 'Duster', 'Kaptur', 'Arkana', 'Qashqai', 'X-Trail', 'Juke'],
    years: '2010–2025',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Logan, Duster, Arkana, Qashqai, X-Trail: температура и счётчик старения CVT Jatco, давление шкивов, степ-мотор, муфта 4WD, TCe и dCi.',
    ecuPreview: ['ДВС', 'CVT / АКПП', 'ABS', 'SRS', '4WD / Климат', 'BCM'],
    ecuCount: 6,
    pidCount: 15,
    highlights: ['CVT темп. + старение', 'Давл. шкивов P1/P2', 'Муфта 4WD', 'DPF dCi']
  },
  {
    id: 'gm_opel_chevrolet_can',
    shardId: 'gm-opel-chevrolet',
    name: 'GM / Opel / Chevrolet / Ravon CAN',
    shortBadge: 'GM / Opel',
    brand: 'GM / Opel / Chevrolet',
    models: ['Cruze', 'Astra J', 'Astra H', 'Aveo T300', 'Cobalt', 'Ravon R3/R4', 'Mokka'],
    years: '2007–2023',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    description:
      'Cruze, Astra, Aveo, Cobalt, Ravon: температура масла АКПП 6T30/6T40, проскальзывание ГДТ, термостат, пропуски, наддув 1.4T и ресурс масла.',
    ecuPreview: ['ДВС', 'АКПП 6T30/40', 'TCM 7E1', 'ABS', 'SRS', 'BCM / TPMS'],
    ecuCount: 6,
    pidCount: 14,
    highlights: ['АКПП 6T30/6T40', 'Проскальз. ГДТ', 'ШИМ термостата', 'Пропуски Ц1–Ц4']
  },
  {
    id: 'ford_mazda_can',
    shardId: 'ford-mazda',
    name: 'Ford / Mazda CAN (Focus / Mondeo / CX-5 / Mazda 3-6)',
    shortBadge: 'Ford/Mzd',
    brand: 'Ford / Mazda',
    models: ['Focus 2/3', 'Mondeo 4/5', 'Kuga', 'Fiesta', 'Mazda 3', 'Mazda 6', 'CX-5', 'CX-9'],
    years: '2006–2024',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Focus, Mondeo, Kuga, Mazda 3/6/CX-5: температура АКПП / PowerShift и сцеплений A/B, рампа SkyActiv/EcoBoost, OAR, DPF и AWD.',
    ecuPreview: ['ДВС PCM', 'АКПП / PowerShift', 'ABS', 'SRS', 'BCM', 'AWD', 'Климат'],
    ecuCount: 7,
    pidCount: 16,
    highlights: ['PowerShift A/B', 'Рампа SkyActiv/GDI', 'Октан OAR / KR', 'AWD / DPF']
  },
  {
    id: 'honda_acura_can29',
    shardId: 'honda-acura',
    name: 'Honda / Acura CAN 29-bit (ДВС + АКПП/CVT)',
    shortBadge: 'Honda 29',
    brand: 'Honda / Acura',
    models: ['Civic', 'Accord', 'CR-V', 'HR-V', 'Pilot', 'Fit', 'Jazz', 'MDX', 'RDX'],
    years: '2008–2025',
    busLabel: 'CAN 29-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '7',
    defaultHeader: '18DB33F1',
    description:
      'Civic, Accord, CR-V, Pilot, Acura (CAN 29-bit): температура ATF/CVT, давление шкивов CVT, VTEC/VTC, пропуски Ц1–Ц4, наддув 1.5T и ELD.',
    ecuPreview: ['ДВС PCM', 'АКПП / CVT', 'ABS / VSA', 'SRS', 'AWD', 'Климат'],
    ecuCount: 6,
    pidCount: 14,
    highlights: ['CAN 29-bit', 'ATF & CVT P1/P2', 'VTEC / VTC', 'Пропуски Ц1–Ц4']
  },
  {
    id: 'mitsubishi_can',
    shardId: 'mitsubishi',
    name: 'Mitsubishi CAN (Outlander / Lancer / ASX — CVT + 4WD)',
    shortBadge: 'Mitsub.',
    brand: 'Mitsubishi',
    models: ['Outlander XL/III', 'Lancer X', 'ASX', 'Eclipse Cross', 'Pajero Sport'],
    years: '2007–2024',
    busLabel: 'CAN 11-bit Mode 21',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    description:
      'Outlander, Lancer X, ASX, Pajero Sport: температура и деградация масла CVT Jatco, давление шкивов, степ-мотор, муфта 4WD и MIVEC.',
    ecuPreview: ['ДВС', 'CVT / АКПП', 'ABS', 'SRS', '4WD / S-AWC', 'ETACS', 'Климат'],
    ecuCount: 7,
    pidCount: 14,
    highlights: ['CVT деградация', 'Давл. шкивов P1/P2', 'Муфта 4WD', 'MIVEC / Knock']
  },
  {
    id: 'subaru_can',
    shardId: 'subaru',
    name: 'Subaru CAN (Forester / Outback / XV — CVT + Knock)',
    shortBadge: 'Subaru',
    brand: 'Subaru',
    models: ['Forester', 'Outback', 'XV', 'Crosstrek', 'Impreza', 'Legacy', 'WRX'],
    years: '2008–2024',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    description:
      'Forester, Outback, XV, Legacy: CVT Lineartronic (температура, давление P1/P2), IAM/DAM, FBKC/FLKC, масло ДВС, AVCS и муфта AWD.',
    ecuPreview: ['ДВС', 'CVT Lineartronic', 'ABS / VDC', 'SRS', 'Климат', 'TPMS'],
    ecuCount: 6,
    pidCount: 13,
    highlights: ['CVT Lineartronic', 'IAM / FBKC / FLKC', 'AVCS L/R', 'Муфта AWD']
  },
  {
    id: 'psa_can',
    shardId: 'psa',
    name: 'PSA (Peugeot / Citroën) CAN (EP6 / HDi / AL4 / EAT)',
    shortBadge: 'PSA CAN',
    brand: 'PSA (Peugeot / Citroën)',
    models: ['308', '408', '3008', '5008', 'C4', 'C5 Aircross', 'Partner', 'Berlingo'],
    years: '2008–2024',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    description:
      'Peugeot и Citroën: температура и давление линии AL4/AT8/EAT6/EAT8 (факт/цель + ΔP), ТНВД EP6/HDi, сажа FAP, Eolys и пропуски.',
    ecuPreview: ['ДВС', 'АКПП AL4 / EAT', 'ABS / ESP', 'SRS', 'Климат', 'BSI'],
    ecuCount: 6,
    pidCount: 14,
    highlights: ['АКПП AL4/EAT + ΔP', 'ТНВД EP6 / HDi', 'FAP + Eolys', 'Пропуски Ц1–Ц4']
  },
  {
    id: 'bmw_uds_can',
    shardId: 'bmw',
    name: 'BMW E / F / G-серии (базовый UDS CAN)',
    shortBadge: 'BMW UDS',
    brand: 'BMW',
    models: ['3 Series (E90/F30/G20)', '5 Series (E60/F10/G30)', 'X1', 'X3', 'X5', 'X6'],
    years: '2007–2025',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    description:
      'BMW E/F/G-серии: температура масла ДВС и ZF 6HP/8HP, наддув (факт/цель + Δ), рампа HPFP/CR, сажа/зола DPF, Valvetronic и IBS.',
    ecuPreview: ['DME / DDE', 'ZF 6HP / 8HP', 'DSC', 'xDrive VTG', 'F/G Functional'],
    ecuCount: 7,
    pidCount: 13,
    highlights: ['АКПП ZF 6HP/8HP', 'Наддув + Δ', 'Сажа / зола DPF', 'Valvetronic']
  },
  {
    id: 'mercedes_uds_can',
    shardId: 'mercedes',
    name: 'Mercedes-Benz (базовый UDS CAN)',
    shortBadge: 'MB UDS',
    brand: 'Mercedes-Benz',
    models: ['C-Class (W204/W205)', 'E-Class (W212/W213)', 'GLK', 'GLC', 'GLE', 'A-Class'],
    years: '2007–2025',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    description:
      'Mercedes-Benz: масло ДВС и 7G/9G-Tronic, давление наддува и рампы, DPF (заполнение, ΔP, температура), AdBlue/SCR и пропуски.',
    ecuPreview: ['ME / MED / CRD', '7G / 9G-Tronic', 'ESP', 'SRS', 'Климат'],
    ecuCount: 6,
    pidCount: 11,
    highlights: ['7G / 9G-Tronic', 'DPF + ΔP + Т', 'AdBlue SCR', 'Наддув / Рампа']
  },
  {
    id: 'chery_omoda_exeed_can',
    shardId: 'chery-group',
    name: 'Chery / Omoda / Exeed / Jetour CAN (ДВС + DCT/CVT + TPMS)',
    shortBadge: 'Chery+',
    brand: 'Chery / Omoda / Exeed',
    models: ['Tiggo 4/7/8 Pro', 'Omoda C5/S5', 'Exeed LX/TXL/VX', 'Jetour Dashing/X70'],
    years: '2018–2026',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Tiggo 4/7/8 Pro, Omoda, Exeed, Jetour: температура масла и сцеплений 7DCT / CVT25, наддув, GDI, пропуски Ц1–Ц4, TPMS 4 шин и AWD.',
    ecuPreview: ['ДВС', '7DCT / CVT25', 'ABS / ESP', 'SRS', 'TPMS / BCM', 'AWD', 'Климат'],
    ecuCount: 7,
    pidCount: 17,
    highlights: ['7DCT K1/K2 & CVT', 'TPMS 4 шины', 'Наддув / GDI', 'Муфта AWD']
  },
  {
    id: 'geely_belgee_can',
    shardId: 'geely-belgee',
    name: 'Geely / Belgee CAN (ДВС + 7DCT/8AT + TPMS + 48V)',
    shortBadge: 'Geely',
    brand: 'Geely / Belgee',
    models: ['Coolray', 'Belgee X50', 'Atlas Pro', 'Belgee X70', 'Tugella', 'Monjaro', 'Emgrand'],
    years: '2017–2026',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Coolray / X50, Atlas Pro / X70, Tugella, Monjaro: масло 7DCT и Aisin 8AT, сцепления K1/K2, наддув, GDI, батарея 48V MHEV, TPMS и AWD.',
    ecuPreview: ['ДВС', '7DCT / 8AT', '48V MHEV', 'ABS / ESP', 'SRS', 'TPMS', 'AWD'],
    ecuCount: 7,
    pidCount: 15,
    highlights: ['7DCT / Aisin 8AT', '48V MHEV SOC', 'TPMS 4 шины', 'Муфта AWD']
  },
  {
    id: 'haval_gwm_can',
    shardId: 'haval-gwm',
    name: 'Haval / Great Wall / Tank CAN (ДВС + 7DCT/8AT + TPMS)',
    shortBadge: 'Haval',
    brand: 'Haval / Great Wall',
    models: ['Jolion', 'F7 / F7x', 'Dargo', 'M6', 'H6', 'H9', 'Poer', 'Tank 300'],
    years: '2017–2026',
    busLabel: 'CAN 11-bit UDS',
    category: 'foreign',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF',
    recommended: true,
    description:
      'Jolion, F7, Dargo, M6, H9, Tank 300: температура масла и сцеплений 7DCT HYCET / 8AT ZF, наддув, GDI, пропуски Ц1–Ц4, TPMS и AWD.',
    ecuPreview: ['ДВС', '7DCT / 8AT ZF', 'ABS / ESP', 'SRS', 'TPMS / BCM', 'AWD', 'Климат'],
    ecuCount: 7,
    pidCount: 17,
    highlights: ['7DCT HYCET / 8AT', 'TPMS 4 шины', 'Пропуски Ц1–Ц4', 'Муфта AWD']
  }
];

type ShardModule = { SHARD_PROFILES: readonly CatalogProfileDefinition[] };

const SHARD_LOADERS: Record<ProfileCatalogShardId, () => Promise<ShardModule>> = {
  vag: () => import('./shards/vag'),
  'hyundai-kia': () => import('./shards/hyundai-kia'),
  'toyota-lexus': () => import('./shards/toyota-lexus'),
  'renault-nissan': () => import('./shards/renault-nissan'),
  'gm-opel-chevrolet': () => import('./shards/gm-opel-chevrolet'),
  'ford-mazda': () => import('./shards/ford-mazda'),
  'honda-acura': () => import('./shards/honda-acura'),
  mitsubishi: () => import('./shards/mitsubishi'),
  subaru: () => import('./shards/subaru'),
  psa: () => import('./shards/psa'),
  bmw: () => import('./shards/bmw'),
  mercedes: () => import('./shards/mercedes'),
  'chery-group': () => import('./shards/chery-group'),
  'geely-belgee': () => import('./shards/geely-belgee'),
  'haval-gwm': () => import('./shards/haval-gwm')
};

const INDEX_BY_ID = new Map<string, ProfileCatalogIndexEntry>(
  PROFILE_CATALOG_INDEX.map((entry) => [entry.id, entry])
);

const _loadedProfiles = new Map<string, CatalogProfileDefinition>();
const _loadedShards = new Map<ProfileCatalogShardId, readonly CatalogProfileDefinition[]>();
const _shardPromises = new Map<
  ProfileCatalogShardId,
  Promise<readonly CatalogProfileDefinition[]>
>();

export function getCatalogIndex(): readonly ProfileCatalogIndexEntry[] {
  return PROFILE_CATALOG_INDEX;
}

export function getCatalogEntryById(id: string): ProfileCatalogIndexEntry | null {
  return INDEX_BY_ID.get(id) ?? null;
}

export function isCatalogProfileId(id: string): boolean {
  return INDEX_BY_ID.has(id);
}

export function getCachedCatalogProfile(id: string): CatalogProfileDefinition | null {
  return _loadedProfiles.get(id) ?? null;
}

export function isCatalogShardLoaded(shardId: ProfileCatalogShardId): boolean {
  return _loadedShards.has(shardId);
}

/**
 * Создаёт лёгкий синхронный профиль-заглушку из индекса (используется до ленивой загрузки шарда,
 * например при восстановлении сохранённого activeProfileId при холодном старте).
 */
export function buildCatalogStubProfile(entry: ProfileCatalogIndexEntry): VehicleProfile {
  return {
    id: entry.id,
    name: entry.name,
    shortBadge: entry.shortBadge,
    category: entry.category,
    group: entry.brand,
    brand: entry.brand,
    models: [...entry.models],
    years: entry.years,
    busLabel: entry.busLabel,
    catalogShard: entry.shardId,
    catalogStub: true,
    recommended: entry.recommended,
    description: entry.description,
    protocolType: entry.protocolType,
    protocolCode: entry.protocolCode,
    defaultHeader: entry.defaultHeader,
    ...(entry.moduleAddr !== undefined ? { moduleAddr: entry.moduleAddr } : {}),
    useObd2: entry.protocolType === 'obd2',
    enableUdsScan: entry.protocolType === 'obd2',
    autoTestCustomPids: entry.protocolType === 'obd2',
    udsEcus: [],
    customPids: [],
    builtin: true
  };
}

/**
 * Лениво подгружает один шард каталога по его идентификатору (отдельный async-чанк Vite).
 */
export async function loadCatalogShard(
  shardId: ProfileCatalogShardId
): Promise<readonly CatalogProfileDefinition[]> {
  const cached = _loadedShards.get(shardId);
  if (cached) return cached;

  let pending = _shardPromises.get(shardId);
  if (!pending) {
    const loader = SHARD_LOADERS[shardId];
    pending = loader()
      .then((mod) => {
        const list = mod.SHARD_PROFILES;
        _loadedShards.set(shardId, list);
        for (const prof of list) {
          _loadedProfiles.set(prof.id, prof);
        }
        return list;
      })
      .catch((err) => {
        _shardPromises.delete(shardId);
        throw err;
      });
    _shardPromises.set(shardId, pending);
  }
  return pending;
}

/**
 * Лениво подгружает полный профиль каталога по `id` (грузит только чанк его марки).
 */
export async function loadCatalogProfile(id: string): Promise<CatalogProfileDefinition | null> {
  const cached = _loadedProfiles.get(id);
  if (cached) return cached;
  const entry = INDEX_BY_ID.get(id);
  if (!entry) return null;
  await loadCatalogShard(entry.shardId);
  return _loadedProfiles.get(id) ?? null;
}

/**
 * Загружает все шарды каталога (используется для комплексной валидации в Vitest).
 */
export async function loadAllCatalogProfiles(): Promise<CatalogProfileDefinition[]> {
  const shardIds = Object.keys(SHARD_LOADERS) as ProfileCatalogShardId[];
  const results = await Promise.all(shardIds.map((sid) => loadCatalogShard(sid)));
  return results.flat();
}

/**
 * Сброс кеша загруженных шардов для изоляции юнит-тестов.
 */
export function resetCatalogCacheForTests(): void {
  _loadedProfiles.clear();
  _loadedShards.clear();
  _shardPromises.clear();
}
