/**
 * Классификатор Bluetooth/Wi-Fi устройств и оркестратор автопоиска ELM327-адаптеров CarLab.
 *  - Определяет диагностические адаптеры по стандартным индустриальным маркерам и UART GATT-сервисам.
 *  - Предупреждает при случайном выборе аудиоустройств, гарнитур, часов или мультимедиа автомобиля.
 *  - Параллельно проверяет Wi-Fi TCP, BT Classic SPP (Android) и BLE, ранжируя найденных кандидатов.
 *
 * Реальная совместимость клонов ELM327 проверяется по ответам AT-команд на шине (`evaluateElmCloneCompatibility`),
 * а не по жёстким чёрным спискам имён.
 * Чистый модуль без зависимостей от DOM, UI и Capacitor.
 */

export type BluetoothDeviceKind = 'valid_obd' | 'wrong_car_headunit' | 'unknown';

export interface BluetoothDeviceClassification {
  kind: BluetoothDeviceKind;
  isValidObd: boolean;
  isWrongDevice: boolean;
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

const OBD_ADAPTER_REGEX =
  /\bOBD(?:II|2|-?II)?\b|ELM\s*327|V-?LINK(?:ER)?|VGATE|VIECAR|KONNWEI|VEEPEAK|OBDLINK|CARISTA|CARLY|ANCEL|ICAR(?:SOFT)?|FIXD|BT05|MLT-BT05|JDY-|AT-09|STN\d{3,4}|K-?LINE|\bM73\b|\bDIAG\b/i;

const CONSUMER_AUDIO_OR_HEADUNIT_REGEX =
  /AIRPODS|EARBUDS|GALAXY\s*BUDS|HEADSET|HEADPHONE|HANDSFREE|SPEAKER|\bJBL\b|MARSHALL|APPLE\s*WATCH|GALAXY\s*WATCH|MI\s*BAND|AMAZFIT|GARMIN|FITBIT|PIONEER|KENWOOD|ALPINE|TEYES|MEKEKE|MULTIMEDIA|MEDIA-?NAV|UCONNECT|CARPLAY|ANDROID\s*AUTO|\bSYNC\b|BLUE&ME|\bR-LINK\b|\bMBUX\b/i;

const VEHICLE_MODEL_OR_BRAND_TOKENS: ReadonlySet<string> = new Set([
  'LADA',
  'VESTA',
  'GRANTA',
  'PRIORA',
  'KALINA',
  'LARGUS',
  'XRAY',
  'NIVA',
  'SOLARIS',
  'CRETA',
  'RIO',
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
 * Классифицирует Bluetooth-устройство по имени (OBD-адаптер либо аудио/мультимедиа автомобиля).
 */
export function classifyBluetoothDevice(
  rawName: string | null | undefined
): BluetoothDeviceClassification {
  const name = String(rawName || '').trim();
  if (!name) {
    return {
      kind: 'unknown',
      isValidObd: false,
      isWrongDevice: false
    };
  }

  // 1. Сначала проверяем явные признаки диагностического адаптера (приоритет над марками/словами)
  if (OBD_ADAPTER_REGEX.test(name)) {
    return {
      kind: 'valid_obd',
      isValidObd: true,
      isWrongDevice: false
    };
  }

  // 2. Затем отсекаем бытовую аудиотехнику, носимые гаджеты и головные устройства
  if (CONSUMER_AUDIO_OR_HEADUNIT_REGEX.test(name)) {
    return {
      kind: 'wrong_car_headunit',
      isValidObd: false,
      isWrongDevice: true,
      badgeText: 'Не OBD / медиа',
      warningText: `«${name}» похоже на мультимедиа, гарнитуру или аудиоустройство, а не на адаптер ELM327.`
    };
  }

  // 3. Проверка отдельных слов-токенов на названия моделей и марок автомобилей (штатный Bluetooth ГУ)
  const tokens = name
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  for (const tok of tokens) {
    if (VEHICLE_MODEL_OR_BRAND_TOKENS.has(tok)) {
      return {
        kind: 'wrong_car_headunit',
        isValidObd: false,
        isWrongDevice: true,
        badgeText: 'Мультимедиа авто',
        warningText: `«${name}» похоже на штатную мультимедиа автомобиля (${tok}), а не на адаптер ELM327.`
      };
    }
  }

  return {
    kind: 'unknown',
    isValidObd: false,
    isWrongDevice: false
  };
}

/**
 * Числовой приоритет для сортировки списка Bluetooth-устройств:
 *  0 — распознанный OBD-адаптер, 1 — прочее устройство, 2 — аудио / штатная мультимедиа.
 */
export function getDeviceSortRank(name: string | null | undefined): number {
  const cls = classifyBluetoothDevice(name);
  if (cls.kind === 'valid_obd') return 0;
  if (cls.kind === 'unknown') return 1;
  return 2;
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
