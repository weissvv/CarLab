/**
 * Детектор и классификатор Bluetooth/Wi-Fi адаптеров ELM327:
 *  - Отделяет реальные OBD-II адаптеры (OBDII, ELM327, vLinker, Vgate, Konnwei, OBDLink, Viecar...)
 *  - Предупреждает при случайном выборе штатной магнитолы/гарнитуры (VESTA, SOLARIS, SYNC, CAR-KIT...)
 *  - Предупреждает о заведомо урезанных клонах (Scan Tool Pro, Micro Mechanic, THINMI.COM)
 *  - Оркестрирует автопоиск адаптера по Wi-Fi / BT Classic SPP / BLE.
 *
 * Чистый модуль без зависимостей от DOM, UI и Capacitor.
 */

export type BluetoothDeviceKind = 'valid_obd' | 'known_bad_elm' | 'wrong_car_headunit' | 'unknown';

export interface BluetoothDeviceClassification {
  kind: BluetoothDeviceKind;
  isValidObd: boolean;
  isWrongDevice: boolean;
  isKnownBadElm: boolean;
  badgeText?: string;
  warningText?: string;
}

export interface WifiEndpoint {
  host: string;
  port: number;
}

export const DEFAULT_WIFI_ENDPOINTS: readonly WifiEndpoint[] = Object.freeze([
  { host: '192.168.0.10', port: 35000 },
  { host: '192.168.1.10', port: 35000 }
]);

const KNOWN_BAD_ELM_PATTERNS: readonly string[] = Object.freeze([
  'SCAN TOOL PRO',
  'MICRO MECHANIC',
  'THINMI.COM'
]);

const VALID_OBD_NAME_PATTERNS: readonly string[] = Object.freeze([
  'OBD',
  'ELM327',
  'ELM 327',
  'V-LINK',
  'VLINK',
  'VGATE',
  'VIECAR',
  'KONNWEI',
  'VEEPEAK',
  'ANCEL',
  'CARLY',
  'CARISTA',
  'ROADGID',
  'OBDLINK',
  'UNICARSCAN',
  'ROKODIL',
  'ICARSOFT',
  'FIXD',
  'NEXZSCAN',
  'OBDCLICK',
  'CARSCAN',
  'TOPONE',
  'CHX',
  'CBT',
  'BDII',
  'TECAR',
  'SCANWILL',
  'M73'
]);

const WRONG_HEADUNIT_EXACT_OR_SUBSTR: readonly string[] = Object.freeze([
  'VESTA',
  'GRANTA',
  'PRIORA',
  'KALINA',
  'LARGUS',
  'XRAY',
  'SOLARIS',
  'CRETA',
  'MY-CAR',
  'MYCAR',
  'SYNC',
  'CAR BT',
  'CAR-KIT',
  'CARKIT',
  'CAR_MULTIMEDIA',
  'MULTIMEDIA',
  'HANDSFREE',
  'UCONNECT',
  'MEDIA-NAV',
  'MEDIANAV',
  'AIRPODS',
  'GALAXY BUDS',
  'EARBUDS',
  'JBL',
  'MI BAND',
  'AMAZFIT',
  'APPLE WATCH',
  'GALAXY WATCH',
  'PIONEER',
  'KENWOOD',
  'ALPINE',
  'TEYES',
  'MEKEKE'
]);

const WRONG_CAR_BRAND_WORDS: readonly string[] = Object.freeze([
  'LADA',
  'KIA',
  'HYUNDAI',
  'TOYOTA',
  'LEXUS',
  'NISSAN',
  'INFINITI',
  'HONDA',
  'MAZDA',
  'SUBARU',
  'MITSUBISHI',
  'SUZUKI',
  'RENAULT',
  'DACIA',
  'SKODA',
  'VOLKSWAGEN',
  'AUDI',
  'SEAT',
  'FORD',
  'CHEVROLET',
  'OPEL',
  'PEUGEOT',
  'CITROEN',
  'VOLVO',
  'MERCEDES',
  'CHERY',
  'HAVAL',
  'GEELY',
  'CHANGAN',
  'EXEED',
  'OMODA',
  'JAECOO'
]);

/**
 * Классифицирует Bluetooth-устройство по имени (OBD-адаптер, проблемный клон или мультимедиа авто).
 */
export function classifyBluetoothDevice(
  rawName: string | null | undefined
): BluetoothDeviceClassification {
  const name = String(rawName || '').trim();
  if (!name) {
    return {
      kind: 'unknown',
      isValidObd: false,
      isWrongDevice: false,
      isKnownBadElm: false
    };
  }
  const upper = name.toUpperCase();

  for (const bad of KNOWN_BAD_ELM_PATTERNS) {
    if (upper.includes(bad)) {
      return {
        kind: 'known_bad_elm',
        isValidObd: true,
        isWrongDevice: false,
        isKnownBadElm: true,
        badgeText: 'Проблемный клон',
        warningText:
          'Адаптер известен урезанной прошивкой ELM327 — возможны сбои при работе с K-Line и длинными CAN-кадрами.'
      };
    }
  }

  for (const pat of VALID_OBD_NAME_PATTERNS) {
    if (upper.includes(pat)) {
      return {
        kind: 'valid_obd',
        isValidObd: true,
        isWrongDevice: false,
        isKnownBadElm: false
      };
    }
  }

  for (const wrong of WRONG_HEADUNIT_EXACT_OR_SUBSTR) {
    if (upper.includes(wrong)) {
      return {
        kind: 'wrong_car_headunit',
        isValidObd: false,
        isWrongDevice: true,
        isKnownBadElm: false,
        badgeText: 'Магнитола / не OBD',
        warningText: `«${name}» похоже на штатную магнитолу или аудиоустройство, а не на сканер ELM327.`
      };
    }
  }

  // Проверка совпадения по словам-маркам авто (исключая «KONNWEI» и «BMW» как ложные срабатывания)
  if (!upper.includes('KONNWEI')) {
    const tokens = upper.split(/[^A-Z0-9]+/).filter(Boolean);
    for (const brand of WRONG_CAR_BRAND_WORDS) {
      if (tokens.includes(brand)) {
        return {
          kind: 'wrong_car_headunit',
          isValidObd: false,
          isWrongDevice: true,
          isKnownBadElm: false,
          badgeText: 'Магнитола / не OBD',
          warningText: `«${name}» похоже на мультимедиа автомобиля (${brand}), а не на адаптер ELM327.`
        };
      }
    }
  }

  return {
    kind: 'unknown',
    isValidObd: false,
    isWrongDevice: false,
    isKnownBadElm: false
  };
}

/**
 * Числовой вес для сортировки списка адаптеров:
 *  0 — проверенный OBD адаптер, 1 — проблемный клон, 2 — неизвестное устройство, 3 — магнитола/не OBD.
 */
export function getDeviceSortRank(name: string | null | undefined): number {
  const cls = classifyBluetoothDevice(name);
  if (cls.kind === 'valid_obd') return 0;
  if (cls.kind === 'known_bad_elm') return 1;
  if (cls.kind === 'unknown') return 2;
  return 3;
}

export interface AutoDetectCandidate {
  transport: 'wifi' | 'spp' | 'ble';
  id: string;
  name: string;
  host?: string;
  port?: number;
  rssi?: number;
  matchedService?: boolean;
}

export interface AutoDetectProbes {
  platform: string;
  lastSavedId?: string | null;
  probeWifi?: (endpoint: WifiEndpoint) => Promise<boolean>;
  listBondedSpp?: () => Promise<Array<{ id: string; name: string }>>;
  scanBle?: (
    durationMs: number
  ) => Promise<Array<{ id: string; name: string; rssi?: number; matchedService?: boolean }>>;
  wifiEndpoints?: readonly WifiEndpoint[];
  bleScanDurationMs?: number;
}

export interface AutoDetectResult {
  found: boolean;
  selected: AutoDetectCandidate | null;
  candidates: AutoDetectCandidate[];
  reason: string;
}

/**
 * Автопоиск адаптера ELM327 по доступным каналам (Wi-Fi TCP, BT Classic SPP на Android, BLE).
 * Выбирает однозначно найденный OBD-адаптер либо возвращает отсортированный список кандидатов.
 */
export async function runAdapterAutoDetect(probes: AutoDetectProbes): Promise<AutoDetectResult> {
  const isAndroid = probes.platform === 'android';
  const endpoints = probes.wifiEndpoints || DEFAULT_WIFI_ENDPOINTS;
  const bleDuration = probes.bleScanDurationMs ?? 2400;
  const candidates: AutoDetectCandidate[] = [];

  const wifiTask = (async (): Promise<void> => {
    if (!probes.probeWifi) return;
    for (const ep of endpoints) {
      try {
        const ok = await probes.probeWifi(ep);
        if (ok) {
          candidates.push({
            transport: 'wifi',
            id: `wifi:${ep.host}:${ep.port}`,
            name: `Wi-Fi ELM327 (${ep.host}:${ep.port})`,
            host: ep.host,
            port: ep.port
          });
          return;
        }
      } catch {
        // ignore unreachable Wi-Fi endpoint
      }
    }
  })();

  const sppTask = (async (): Promise<void> => {
    if (!isAndroid || !probes.listBondedSpp) return;
    try {
      const devices = await probes.listBondedSpp();
      for (const dev of devices) {
        if (!dev?.id) continue;
        const cls = classifyBluetoothDevice(dev.name);
        if (cls.isValidObd) {
          candidates.push({
            transport: 'spp',
            id: dev.id,
            name: dev.name || dev.id
          });
        }
      }
    } catch {
      // ignore SPP error
    }
  })();

  const bleTask = (async (): Promise<void> => {
    if (!probes.scanBle) return;
    try {
      const devices = await probes.scanBle(bleDuration);
      for (const dev of devices) {
        if (!dev?.id) continue;
        const cls = classifyBluetoothDevice(dev.name);
        if (cls.isValidObd || dev.matchedService) {
          candidates.push({
            transport: 'ble',
            id: dev.id,
            name: dev.name || 'ELM327 BLE',
            rssi: dev.rssi,
            matchedService: dev.matchedService
          });
        }
      }
    } catch {
      // ignore BLE scan error
    }
  })();

  await Promise.all([wifiTask, sppTask, bleTask]);

  if (candidates.length === 0) {
    return {
      found: false,
      selected: null,
      candidates: [],
      reason: 'OBD-адаптеры не найдены по Wi-Fi, Bluetooth Classic и BLE'
    };
  }

  // Дедупликация и приоритизация: последний сохранённый -> Wi-Fi (активный сокет) -> валидный OBD -> RSSI
  const uniq = new Map<string, AutoDetectCandidate>();
  for (const c of candidates) {
    const key = `${c.transport}:${c.id}`;
    if (!uniq.has(key)) uniq.set(key, c);
  }
  const sorted = Array.from(uniq.values()).sort((a, b) => {
    if (probes.lastSavedId && a.id === probes.lastSavedId) return -1;
    if (probes.lastSavedId && b.id === probes.lastSavedId) return 1;
    if (a.transport === 'wifi' && b.transport !== 'wifi') return -1;
    if (b.transport === 'wifi' && a.transport !== 'wifi') return 1;
    const rankDiff = getDeviceSortRank(a.name) - getDeviceSortRank(b.name);
    if (rankDiff !== 0) return rankDiff;
    return (b.rssi ?? -99) - (a.rssi ?? -99);
  });

  // Автовыбор, если найден ровно 1 кандидат, либо активный Wi-Fi адаптер, либо совпал последний сохранённый
  const autoSelect =
    sorted.length === 1 ||
    sorted[0].transport === 'wifi' ||
    (probes.lastSavedId && sorted[0].id === probes.lastSavedId)
      ? sorted[0]
      : null;

  return {
    found: true,
    selected: autoSelect,
    candidates: sorted,
    reason: autoSelect
      ? `Найден адаптер: ${autoSelect.name}`
      : `Найдено ${sorted.length} OBD-адаптеров — выберите нужный в списке`
  };
}
