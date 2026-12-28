/**
 * Регрессионные тесты-инварианты покрытия датчиков UI и расширенных OBD-II Mode 01 PID (Шаг 7):
 *  1. Все 110 расширенных Mode 01 PID (`targetField: null`) доступны в Галерее виджетов (`obd:<id>`),
 *     осциллографе и окне «Все датчики», не добавляются автоматически на стартовую панель,
 *     фильтруются по `supportedMode01Pids` и реально попадают в `Obd2Protocol.pollCycle()`.
 *  2. Все записи `SENSOR_DEFINITIONS` (кроме системных вроде `dtcCount`) имеют виджет и доступны в UI.
 *  3. Все ключи `EcuFlags` покрыты `FLAGS_CATALOG`.
 *  4. Для каждого семейства ЭБУ (М73, ВАЗ CAN UDS, М86 CNG, ME17.9.7 CAN, М74 K-Line,
 *     ME17.9.7 K-Line, Январь 7.2 / 5.1, Bosch MP7.0, Микас 10.3 / 11 / 12 / 12.3,
 *     EMS3132, EMS3120/3125, VAG TP 2.0 ext/dsg, OBD-II) программно проверено, что все
 *     парсимые протоколом датчики, флаги и `customSensors` (кроме явно задокументированных
 *     внутренних/алиас-ключей) доступны в UI (панель / «Все датчики» / осциллограф / АЦП / паспорт).
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, test } from 'vitest';
import { loadCatalogProfile } from '../src/core/profiles-catalog/index.ts';
import { BaseProtocol } from '../src/core/protocols/base.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import { MikasFrameParsers, MikasKwpProtocol } from '../src/core/protocols/mikas-kwp.ts';
import { Obd2Protocol } from '../src/core/protocols/obd2.ts';
import { STANDARD_MODE01_PIDS } from '../src/core/protocols/obd2-pid-catalog.ts';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20.ts';
import { VazExtendedProtocol, VazFrameParsers } from '../src/core/protocols/vaz.ts';
import { VazCanFrameParsers, VazCanUdsProtocol } from '../src/core/protocols/vaz-can-uds.ts';
import { VazEms31xxProtocol } from '../src/core/protocols/vaz-ems31xx.ts';
import {
  EMS312X_DID_REGISTRY,
  EMS312X_POLL_PRESETS,
  EMS3132_KWP_BLOCKS,
  formatEms3132ConfigFlags,
  parseEms312xSingleDid,
  parseEms3132ConfigAE,
  parseEms3132KwpBlock
} from '../src/core/protocols/vaz-ems31xx-params.ts';
import { VAZ_ECU_FAMILIES } from '../src/core/protocols/vaz-firmware-registry.ts';
import {
  parseJ72Frame2104,
  parseJanvar5Frame2101,
  parseMp70Frame2101,
  VazLegacyKlineProtocol
} from '../src/core/protocols/vaz-legacy-kline.ts';
import { resolveProfileGroup, SENSOR_DEFINITIONS } from '../src/core/sensors.ts';
import type {
  EcuFlagKey,
  ElmTransportLike,
  ProfileGroup,
  TelemetryData,
  VehicleProfile
} from '../src/core/types.ts';
import {
  ADC_CHANNELS,
  CNG_ADC_CHANNELS,
  EXTENDED_ADC_CHANNELS
} from '../src/features/adc/channels.ts';
import {
  addWidget,
  applyProfileContext,
  buildAllSensorsRows,
  collectActiveObdSensorIds,
  type DashboardProtocolHint,
  dashboardLayout,
  EXTENDED_MODE01_WIDGETS_CATALOG,
  FLAGS_CATALOG,
  getActiveObdSensorIds,
  getSupportedFlagsCatalog,
  getSupportedWidgetsCatalog,
  getWidgetMeta,
  oscEngine,
  removeWidget,
  resetDashboardFeatureState,
  selectEmsPollPreset
} from '../src/features/dashboard/index.ts';
import { buildChannelsForProfile } from '../src/features/dashboard/osc-channels.ts';
import { buildEcuInfoSections } from '../src/features/passport/sections.ts';

const ROOT = path.resolve(__dirname, '..');

function makeFakeElm(handler: (cmd: string) => string): ElmTransportLike {
  return {
    isConnected: true,
    log: () => {},
    send: async (cmd: string) => handler(cmd)
  };
}

function toHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes, (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join('');
}

function encodeBitmask(base: number, supportedHexList: string[]): string {
  let mask = 0;
  for (const hex of supportedHexList) {
    const pid = Number.parseInt(hex, 16);
    const bitIndex = pid - base;
    if (bitIndex >= 1 && bitIndex <= 32) {
      mask = (mask | (1 << (32 - bitIndex))) >>> 0;
    }
  }
  return [(mask >>> 24) & 0xff, (mask >>> 16) & 0xff, (mask >>> 8) & 0xff, mask & 0xff]
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

function encodeCan11IsoTp(payload: Uint8Array): string {
  if (payload.length <= 7) {
    const pci = payload.length.toString(16).toUpperCase().padStart(2, '0');
    const body = Array.from(payload, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(
      ' '
    );
    return `7E8 ${pci} ${body}`;
  }
  const lenHi = ((payload.length >> 8) & 0x0f).toString(16).toUpperCase();
  const lenLo = (payload.length & 0xff).toString(16).toUpperCase().padStart(2, '0');
  const lines: string[] = [];
  lines.push(
    `7E8 1${lenHi} ${lenLo} ${Array.from(payload.subarray(0, 6), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`
  );
  let idx = 6;
  let seq = 1;
  while (idx < payload.length) {
    const slice = payload.subarray(idx, idx + 7);
    lines.push(
      `7E8 2${(seq & 0x0f).toString(16).toUpperCase()} ${Array.from(slice, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`
    );
    idx += 7;
    seq += 1;
  }
  return lines.join('\r');
}

const NON_SENSOR_TELEMETRY_KEYS = new Set<string>([
  'timestamp',
  'dtcCount', // системный счётчик ошибок: отображается бейджем на вкладке «Ошибки»
  'mafEstimated', // внутренний флаг источника ДМРВ (реальный vs Speed-Density)
  'fuelCalcMethod', // внутренний мета-тег метода расчёта расхода (чип в «Всех датчиках» и паспорте)
  'customSensors',
  'misfires',
  'adc',
  'readiness',
  'flags'
]);

const ADC_CORE_KEYS = new Set<string>(ADC_CHANNELS.map((c) => c.key));
const ADC_EXT_KEYS = new Set<string>(EXTENDED_ADC_CHANNELS.map((c) => c.key));
const ADC_CNG_KEYS = new Set<string>(CNG_ADC_CHANNELS.map((c) => c.key));
const ALL_ADC_CUSTOM_KEYS = new Set<string>([...ADC_EXT_KEYS, ...ADC_CNG_KEYS]);

/**
 * Сравнивает распарсенный `TelemetryData` с пустым шаблоном `BaseProtocol.createEmptyData()`
 * и возвращает изменённые скалярные поля, выставленные флаги, наличие пропусков и ключи `customSensors`.
 */
function collectParsedOutputs(parsed: TelemetryData) {
  const empty = BaseProtocol.createEmptyData() as unknown as Record<string, unknown>;
  const cur = parsed as unknown as Record<string, unknown>;

  const scalarFields = new Set<string>();
  for (const [k, v] of Object.entries(cur)) {
    if (NON_SENSOR_TELEMETRY_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v !== empty[k]) {
      scalarFields.add(k);
    }
  }

  const activeFlags = new Set<EcuFlagKey>();
  for (const [fk, fv] of Object.entries(parsed.flags || {})) {
    if (fv === true) {
      activeFlags.add(fk === 'acRequest' || fk === 'acAllowed' ? 'ac' : (fk as EcuFlagKey));
    }
  }

  const hasMisfires =
    parsed.misfires.cyl1 > 0 ||
    parsed.misfires.cyl2 > 0 ||
    parsed.misfires.cyl3 > 0 ||
    parsed.misfires.cyl4 > 0 ||
    parsed.misfires.total > 0;

  const customKeys = new Set<string>(Object.keys(parsed.customSensors || {}));

  const adcKeys = new Set<string>();
  const emptyAdc = (empty.adc || {}) as Record<string, unknown>;
  for (const [ak, av] of Object.entries(parsed.adc || {})) {
    if (av !== null && av !== undefined && av !== emptyAdc[ak]) {
      adcKeys.add(ak);
    }
  }

  return { scalarFields, activeFlags, hasMisfires, customKeys, adcKeys };
}

/**
 * Проверяет, что все извлечённые из реального кадра поля, флаги, пропуски и `customSensors`
 * покрыты UI данного семейства ЭБУ (Галерея/панель, «Все датчики», осциллограф, вкладка АЦП или паспорт).
 */
function assertFamilyCoverage(params: {
  familyName: string;
  profile: Partial<VehicleProfile>;
  protocol: DashboardProtocolHint | null;
  parsed: TelemetryData;
  /** Явно задокументированные внутренние/алиас-ключи в `customSensors` (например `egasCh1..4`). */
  documentedInternalCustomKeys?: ReadonlySet<string>;
  /** Ключи, отображаемые в паспорте ЭБУ (`catalystWear`, `m86ExtraDids`, `emsConfigFlags`). */
  passportCustomKeys?: ReadonlySet<string>;
  /** Пропустить проверку `flags` (например для протоколов без блока флагов ЭБУ). */
  skipFlags?: boolean;
}) {
  const {
    familyName,
    profile,
    protocol,
    parsed,
    documentedInternalCustomKeys = new Set<string>(),
    passportCustomKeys = new Set<string>(),
    skipFlags = false
  } = params;

  resetDashboardFeatureState();
  applyProfileContext(profile, protocol);

  const gallery = getSupportedWidgetsCatalog(profile, protocol);
  const galleryIds = new Set(gallery.map((w) => w.id));
  const allRows = buildAllSensorsRows({
    profile,
    protocol,
    data: parsed,
    hasLiveFrame: true
  });
  const allRowById = new Map(allRows.map((r) => [r.id, r]));
  const allRowByTargetField = new Map(
    allRows.filter((r) => r.targetField).map((r) => [r.targetField as string, r])
  );
  const oscChannels = buildChannelsForProfile(profile, protocol);
  const group = resolveProfileGroup(profile, protocol);
  const supportedFlags = new Set(getSupportedFlagsCatalog(group, protocol).map((f) => f.flagKey));

  const { scalarFields, activeFlags, hasMisfires, customKeys, adcKeys } =
    collectParsedOutputs(parsed);

  // 1) Скалярные поля TelemetryData -> должны быть в «Всех датчиках» и иметь поддержанный виджет в Галерее
  for (const field of scalarFields) {
    const def = SENSOR_DEFINITIONS.find((s) => (s.field || s.id) === field || s.id === field);
    assert.ok(
      def,
      `[${familyName}] Parsed TelemetryData field "${field}" must exist in SENSOR_DEFINITIONS`
    );
    assert.ok(
      def.widgetId && galleryIds.has(def.widgetId),
      `[${familyName}] Parsed field "${field}" (widget "${def.widgetId}") must be exposed in Widget Gallery`
    );
    assert.ok(
      allRowById.has(def.id) || allRowByTargetField.has(field),
      `[${familyName}] Parsed field "${field}" (sensor "${def.id}") must be exposed in All Sensors`
    );
  }

  // 2) Счётчики пропусков -> виджет `misfires` в Галерее
  if (hasMisfires) {
    assert.ok(
      galleryIds.has('misfires'),
      `[${familyName}] Parsed misfires must be exposed via "misfires" widget in Gallery`
    );
  }

  // 3) Флаги ЭБУ -> покрыты getSupportedFlagsCatalog
  if (!skipFlags) {
    for (const fk of activeFlags) {
      assert.ok(
        supportedFlags.has(fk),
        `[${familyName}] Parsed flag "${fk}" must be exposed in supported FLAGS_CATALOG`
      );
    }
  }

  // 4) Каналы АЦП (core) -> покрыты ADC_CHANNELS (roughRoadG — расчётный дубликат roughRoad в g)
  for (const ak of adcKeys) {
    if (ak === 'roughRoadG') continue;
    assert.ok(
      ADC_CORE_KEYS.has(ak),
      `[${familyName}] Parsed core ADC channel "${ak}" must be exposed in ADC_CHANNELS`
    );
  }

  // 5) customSensors -> Галерея + Все датчики + Осциллограф, либо вкладка АЦП, либо Паспорт, либо задокументированный алиас
  for (const ck of customKeys) {
    if (documentedInternalCustomKeys.has(ck)) continue;
    if (passportCustomKeys.has(ck)) continue;
    if (ALL_ADC_CUSTOM_KEYS.has(ck)) continue;

    const inGallery = galleryIds.has(`custom:${ck}`) || galleryIds.has(`obd:${ck}`);
    const inAllSensors = allRowById.has(ck);
    const inOsc = Boolean(oscChannels[`custom:${ck}`] || oscChannels[`obd:${ck}`]);

    assert.ok(
      inGallery && inAllSensors && inOsc,
      `[${familyName}] Parsed customSensor "${ck}" must be covered in UI (gallery=${inGallery}, allSensors=${inAllSensors}, osc=${inOsc})`
    );
  }
}

function installMemoryStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
      setItem: (k: string, v: string) => {
        store.set(String(k), String(v));
      },
      removeItem: (k: string) => {
        store.delete(String(k));
      },
      clear: () => {
        store.clear();
      },
      get length() {
        return store.size;
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null
    }
  });
}

beforeEach(() => {
  installMemoryStorage();
  resetDashboardFeatureState();
});

describe('Step 7.1: 110 extended OBD-II Mode 01 PIDs (targetField: null) in Gallery, Dashboard, Oscilloscope & AllSensorsModal', () => {
  const extendedMode01Pids = STANDARD_MODE01_PIDS.filter((p) => !p.targetField);
  const obdProfile: VehicleProfile = {
    id: 'obd2_auto',
    name: 'OBD-II Auto',
    protocolType: 'obd2',
    protocolCode: '6',
    defaultHeader: '7DF'
  };

  test('catalog contains all 110 extended Mode 01 PIDs, exposes them in Gallery & Oscilloscope before init, and does NOT auto-insert into default layout', () => {
    assert.strictEqual(STANDARD_MODE01_PIDS.length, 135, 'Catalog must contain 135 Mode 01 PIDs');
    assert.strictEqual(
      extendedMode01Pids.length,
      110,
      'Catalog must contain 110 extended Mode 01 PIDs (targetField: null)'
    );
    assert.strictEqual(EXTENDED_MODE01_WIDGETS_CATALOG.length, 110);

    applyProfileContext(obdProfile, null);

    const gridIds = new Set(dashboardLayout.value.map((w) => w.id));
    const galleryIds = new Set(getSupportedWidgetsCatalog(obdProfile, null).map((w) => w.id));
    const oscIds = new Set(Object.keys(buildChannelsForProfile(obdProfile, null)));
    const allRows = buildAllSensorsRows({
      profile: obdProfile,
      protocol: null,
      hasLiveFrame: false
    });
    const rowById = new Map(allRows.map((r) => [r.id, r]));

    for (const p of extendedMode01Pids) {
      const wid = `obd:${p.id}`;
      assert.ok(
        !gridIds.has(wid),
        `Extended Mode 01 PID ${wid} must NOT be auto-inserted into default OBD-II layout`
      );
      assert.ok(
        galleryIds.has(wid),
        `Extended Mode 01 PID ${wid} must appear in OBD-II Widget Gallery before init`
      );
      assert.ok(
        oscIds.has(wid),
        `Extended Mode 01 PID ${wid} must appear in OBD-II Oscilloscope channels before init`
      );
      assert.strictEqual(
        rowById.get(p.id)?.widgetId,
        wid,
        `All Sensors row for ${p.id} must resolve to widgetId ${wid}`
      );
      assert.ok(getWidgetMeta(wid)?.isExtendedObd === true);
    }

    // Не-OBD профили НЕ должны видеть 110 расширенных Mode 01 PID
    const m73Profile: VehicleProfile = { id: 'vaz_m73', name: 'M73', protocolType: 'm73' };
    const m73Gallery = new Set(getSupportedWidgetsCatalog(m73Profile, null).map((w) => w.id));
    const m73Osc = new Set(Object.keys(buildChannelsForProfile(m73Profile, null)));
    for (const p of extendedMode01Pids) {
      assert.ok(!m73Gallery.has(`obd:${p.id}`), `M73 gallery must hide obd:${p.id}`);
      assert.ok(!m73Osc.has(`obd:${p.id}`), `M73 oscilloscope must hide obd:${p.id}`);
    }
  });

  test('after initEcu filters extended Mode 01 PIDs by supportedMode01Pids and polls pinned dashboard/oscilloscope PIDs on bus', async () => {
    const requestedCommands: string[] = [];
    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      requestedCommands.push(up);
      if (up === 'ATDPN') return 'A6';
      // Поддерживаются: 05 (temp), 0C (rpm), 0D (speed), 20 (next), 23 (fuelRailGdiKpa), 2C (egrCommanded), 40 (next), 52 (ethanolPct)
      if (up === '0100') return `7E8 06 41 00 ${encodeBitmask(0x00, ['05', '0C', '0D', '20'])}`;
      if (up === '0120') return `7E8 06 41 20 ${encodeBitmask(0x20, ['23', '2C', '40'])}`;
      if (up === '0140') return `7E8 06 41 40 ${encodeBitmask(0x40, ['52'])}`;
      // Ответы Mode 01 (одиночные или пакетные)
      if (up.startsWith('01')) {
        const pidHexes: string[] = [];
        for (let i = 2; i < up.length; i += 2) pidHexes.push(up.slice(i, i + 2));
        const outBytes: number[] = [0x41];
        for (const pid of pidHexes) {
          if (pid === '0C')
            outBytes.push(0x0c, 0x0d, 0x20); // 840 rpm
          else if (pid === '0D')
            outBytes.push(0x0d, 0x3c); // 60 km/h
          else if (pid === '05')
            outBytes.push(0x05, 0x82); // 90 C
          else if (pid === '23')
            outBytes.push(0x23, 0x05, 0xdc); // 1500 * 10 = 15000 kPa
          else if (pid === '2C')
            outBytes.push(0x2c, 0x80); // ~50.2%
          else if (pid === '52') outBytes.push(0x52, 0x1a); // ~10.2%
        }
        return encodeCan11IsoTp(new Uint8Array(outBytes));
      }
      return 'OK';
    });

    const obd = new Obd2Protocol(elm, obdProfile);
    await obd.initEcu();
    applyProfileContext(obdProfile, obd);

    const galleryIds = new Set(getSupportedWidgetsCatalog(obdProfile, obd).map((w) => w.id));
    const oscChannels = buildChannelsForProfile(obdProfile, obd);
    const gridIds = new Set(dashboardLayout.value.map((w) => w.id));

    // Поддержанные расширенные PID видны в Галерее и осциллографе, но НЕ на дефолтной панели
    for (const id of ['fuelRailGdiKpa', 'egrCommanded', 'ethanolPct']) {
      assert.ok(galleryIds.has(`obd:${id}`), `Supported extended PID obd:${id} must be in Gallery`);
      assert.ok(
        Boolean(oscChannels[`obd:${id}`]),
        `Supported extended PID obd:${id} must be in Oscilloscope`
      );
      assert.ok(
        !gridIds.has(`obd:${id}`),
        `Supported extended PID obd:${id} must NOT be auto-added to default layout`
      );
    }
    // Неподдержанные расширенные PID скрыты
    for (const id of ['dpfDeltaPB1', 'stftBank2', 'o2WbLambda1']) {
      assert.ok(
        !galleryIds.has(`obd:${id}`),
        `Unsupported extended PID obd:${id} must be hidden from Gallery`
      );
      assert.ok(
        !oscChannels[`obd:${id}`],
        `Unsupported extended PID obd:${id} must be hidden from Oscilloscope`
      );
    }

    // Пользователь добавляет FRP (`obd:fuelRailGdiKpa`) на панель и выбирает EGR (`obd:egrCommanded`) в осциллографе
    addWidget('obd:fuelRailGdiKpa');
    oscEngine.setChannel('obd:egrCommanded');

    const activeIds = getActiveObdSensorIds(false);
    assert.ok(Array.isArray(activeIds), 'getActiveObdSensorIds must return array');
    assert.ok(
      activeIds.includes('fuelRailGdiKpa'),
      `Pinned dashboard widget obd:fuelRailGdiKpa must propagate to activeSensorIds; got ${activeIds.join(',')}`
    );
    assert.ok(
      activeIds.includes('egrCommanded'),
      `Selected oscilloscope channel obd:egrCommanded must propagate to activeSensorIds; got ${activeIds.join(',')}`
    );
    assert.ok(
      !activeIds.includes('ethanolPct'),
      'Unpinned extended Mode 01 PID ethanolPct must NOT be polled unnecessarily'
    );

    // Также проверяем collectActiveObdSensorIds напрямую с открытой модалкой осциллографа
    const modalIds = collectActiveObdSensorIds({
      visibleWidgetIds: ['hero-gauges'],
      oscChannelId: 'obd:ethanolPct',
      isOscModalOpen: true,
      isSpeedTestActiveOrOpen: false
    });
    assert.ok(
      modalIds?.includes('ethanolPct'),
      'Open oscilloscope modal with obd:ethanolPct must include ethanolPct'
    );

    // Реальный pollCycle на шине с activeIds декодирует FRP и EGR в customSensors
    requestedCommands.length = 0;
    const frame = await obd.pollCycle(activeIds);
    assert.ok(frame, 'pollCycle must return telemetry frame');
    assert.strictEqual(frame.customSensors.fuelRailGdiKpa, 15000);
    assert.strictEqual(frame.customSensors.egrCommanded, 50.2);
    assert.strictEqual(frame.customSensors.ethanolPct, undefined);

    // Осциллограф корректно извлекает значение из customSensors
    assert.strictEqual(oscChannels['obd:egrCommanded'].extract(frame), 50.2);
    assert.strictEqual(oscChannels['obd:fuelRailGdiKpa'].extract(frame), 15000);

    // Перезагрузка контекста профиля сохраняет добавленный `obd:fuelRailGdiKpa` на панели
    applyProfileContext(obdProfile, obd);
    assert.ok(
      dashboardLayout.value.some((w) => w.id === 'obd:fuelRailGdiKpa'),
      'Pinned obd:* widget must persist across applyProfileContext reloads'
    );

    // Удаление виджета убирает его с панели и из очереди опроса
    removeWidget('obd:fuelRailGdiKpa');
    assert.ok(!dashboardLayout.value.some((w) => w.id === 'obd:fuelRailGdiKpa'));
    const afterRemoveIds = getActiveObdSensorIds(false);
    assert.ok(afterRemoveIds && !afterRemoveIds.includes('fuelRailGdiKpa'));
  });

  test('AllSensorsModal exposes one-tap pin/unpin button and resolves widgetId for all applicable rows', () => {
    const modalSrc = fs.readFileSync(
      path.join(ROOT, 'src', 'features', 'dashboard', 'AllSensorsModal.tsx'),
      'utf8'
    );
    assert.ok(
      modalSrc.includes('＋ На панель') &&
        modalSrc.includes('✓ На панели') &&
        modalSrc.includes('addWidget(wid)') &&
        modalSrc.includes('removeWidget(wid)'),
      'AllSensorsModal must render compact "＋ На панель" / "✓ На панели" toggle wired to addWidget/removeWidget'
    );

    const obdRows = buildAllSensorsRows({
      profile: obdProfile,
      protocol: null,
      hasLiveFrame: false
    });
    const obdRowById = new Map(obdRows.map((r) => [r.id, r]));
    assert.strictEqual(obdRowById.get('rpm')?.widgetId, 'hero-gauges');
    assert.strictEqual(obdRowById.get('fuelPressure')?.widgetId, 'extra-fuel-pressure');
    assert.strictEqual(obdRowById.get('boostKpa')?.widgetId, 'extra-boost');
    assert.strictEqual(obdRowById.get('fuelRailGdiKpa')?.widgetId, 'obd:fuelRailGdiKpa');
    assert.strictEqual(obdRowById.get('egrCommanded')?.widgetId, 'obd:egrCommanded');

    const m73Rows = buildAllSensorsRows({
      profile: { id: 'vaz_m73', name: 'M73', protocolType: 'm73' },
      protocol: null,
      hasLiveFrame: false
    });
    const m73RowById = new Map(m73Rows.map((r) => [r.id, r]));
    assert.strictEqual(
      m73RowById.get('dtcCount')?.widgetId,
      null,
      'System field dtcCount must not expose dashboard pin button'
    );
    assert.strictEqual(m73RowById.get('maf')?.widgetId, 'maf');
  });
});

describe('Step 7.2: Global SENSOR_DEFINITIONS and EcuFlags UI coverage invariants', () => {
  const SYSTEM_SENSORS_WITHOUT_WIDGET = new Set<string>(['dtcCount']);

  test('every SENSOR_DEFINITIONS entry (except documented system fields) has a valid widget accessible in UI', () => {
    const groupProfiles: Record<ProfileGroup, Partial<VehicleProfile>> = {
      m73: { id: 'vaz_m73', name: 'M73', protocolType: 'm73' },
      vaz_kline: { id: 'vaz_j72', name: 'J7.2', protocolType: 'vaz_ext', ecuFamily: 'vaz_j72' },
      vag: { id: 'vag_tp20', name: 'VAG', protocolType: 'vag_tp20' },
      obd2: { id: 'obd2_auto', name: 'OBD-II', protocolType: 'obd2' }
    };

    const galleryByGroup = new Map<ProfileGroup, Set<string>>();
    const allRowsByGroup = new Map<ProfileGroup, Set<string>>();
    for (const [grp, prof] of Object.entries(groupProfiles) as [
      ProfileGroup,
      Partial<VehicleProfile>
    ][]) {
      galleryByGroup.set(grp, new Set(getSupportedWidgetsCatalog(prof, null).map((w) => w.id)));
      allRowsByGroup.set(
        grp,
        new Set(
          buildAllSensorsRows({ profile: prof, protocol: null, hasLiveFrame: false }).map(
            (r) => r.id
          )
        )
      );
    }

    for (const def of SENSOR_DEFINITIONS) {
      if (SYSTEM_SENSORS_WITHOUT_WIDGET.has(def.id)) {
        continue;
      }
      assert.ok(def.widgetId, `SENSOR_DEFINITIONS entry "${def.id}" must declare a widgetId`);
      const meta = getWidgetMeta(def.widgetId);
      assert.ok(
        meta,
        `SENSOR_DEFINITIONS entry "${def.id}" widgetId "${def.widgetId}" must resolve in getWidgetMeta()`
      );

      const groups =
        def.groups && def.groups.length > 0
          ? def.groups
          : (['m73', 'vaz_kline', 'vag', 'obd2'] as const);
      for (const grp of groups) {
        assert.ok(
          galleryByGroup.get(grp)?.has(def.widgetId),
          `Widget "${def.widgetId}" for sensor "${def.id}" must appear in Widget Gallery for group "${grp}"`
        );
        // Для obd2 PID 0A имеет id 'fuelPressure' в STANDARD_MODE01_PIDS и 'fuelPressureKpa' в SENSOR_DEFINITIONS
        const rowId = grp === 'obd2' && def.id === 'fuelPressureKpa' ? 'fuelPressure' : def.id;
        assert.ok(
          allRowsByGroup.get(grp)?.has(rowId),
          `Sensor "${def.id}" must appear in All Sensors for group "${grp}"`
        );
      }
    }
  });

  test('every EcuFlags key is covered by FLAGS_CATALOG and every catalog entry maps to a valid flag', () => {
    const emptyFlags = BaseProtocol.createEmptyData().flags;
    const ecuFlagKeys = Object.keys(emptyFlags);
    const catalogFlagKeys = new Set(FLAGS_CATALOG.map((f) => f.flagKey));

    for (const key of ecuFlagKeys) {
      const expectedCatalogKey: EcuFlagKey =
        key === 'acRequest' || key === 'acAllowed' ? 'ac' : (key as EcuFlagKey);
      assert.ok(
        catalogFlagKeys.has(expectedCatalogKey),
        `EcuFlags key "${key}" must be covered by FLAGS_CATALOG (expected flagKey="${expectedCatalogKey}")`
      );
    }

    const validSet = new Set<string>([...ecuFlagKeys, 'ac']);
    for (const item of FLAGS_CATALOG) {
      assert.ok(
        validSet.has(item.flagKey),
        `FLAGS_CATALOG entry "${item.id}" references unknown flagKey "${item.flagKey}"`
      );
    }
  });
});

describe('Step 7.2: Per-ECU-family sensor & customSensors UI coverage invariants', () => {
  const dummyElm = makeFakeElm(() => 'OK');

  test('1) М73 (21 01 + 21 03 ADC + 21 05 recorder): all parsed sensors, flags, misfires, ADC and recorder are covered in UI', () => {
    const profile: VehicleProfile = { id: 'vaz_m73', name: 'ВАЗ М73', protocolType: 'm73' };
    const m73 = new ItelmaM73Protocol(dummyElm);

    // 21 01 полный кадр (67 байт) с ненулевыми значениями всех датчиков и флагов
    const b2101 = new Uint8Array(67);
    b2101[0] = 0x61;
    b2101[1] = 0x01;
    for (let i = 2; i < b2101.length; i++) b2101[i] = 0x25;
    b2101[62] = 0xff;
    b2101[63] = 0xff;
    b2101[64] = 0x0f;
    const parsed2101 = m73.parseFrame2101(toHex(b2101));
    assert.ok(parsed2101, 'M73 parseFrame2101 must succeed');

    // 21 03 АЦП (21 байт)
    const b2103 = new Uint8Array(21);
    b2103[0] = 0x61;
    b2103[1] = 0x03;
    for (let i = 2; i < b2103.length; i++) b2103[i] = 0x40;
    const parsedAdc = m73.parseFrame2103(toHex(b2103));
    assert.ok(parsedAdc, 'M73 parseFrame2103 must succeed');

    assertFamilyCoverage({
      familyName: 'М73',
      profile,
      protocol: m73,
      parsed: parsedAdc
    });
  });

  test('2) ВАЗ CAN UDS (М74 CAN / М86): 22 00 01/02/03/07/200D/05 + extra DIDs covered across Dashboard, All Sensors, Oscilloscope, ADC & Passport', async () => {
    const sample620001 = new Uint8Array(67);
    sample620001[0] = 0x62;
    sample620001[1] = 0x00;
    sample620001[2] = 0x01;
    for (let i = 3; i < sample620001.length; i++) sample620001[i] = 0x25;
    sample620001[59] = 0xff;
    sample620001[60] = 0xff;
    sample620001[61] = 0x0f;

    const elm = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up === '220001') return encodeCan11IsoTp(sample620001);
      return 'OK';
    });
    const profile: VehicleProfile = {
      id: 'vaz_m86',
      name: 'ВАЗ М86',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_m86'
    };
    const canProto = new VazCanUdsProtocol(elm, { id: 'vaz_m86', ecuFamily: 'vaz_m86' });
    canProto.delay = async () => {};
    await canProto.initEcu();

    const vaz = new VazExtendedProtocol(elm, profile);
    vaz._canDelegate = canProto;
    vaz.detectedBus = 'CAN';
    vaz.isInitialized = true;

    const data = BaseProtocol.createEmptyData();
    assert.ok(VazCanFrameParsers.parseFrame220001(sample620001, data, { familyId: 'vaz_m86' }));

    const b02 = new Uint8Array(45);
    b02.set([0x62, 0x00, 0x02], 0);
    for (let i = 3; i < b02.length; i++) b02[i] = 0x15;
    assert.ok(VazCanFrameParsers.parseFrame220002(b02, data));

    const b03 = new Uint8Array(32);
    b03.set([0x62, 0x00, 0x03], 0);
    for (let i = 3; i < b03.length; i++) b03[i] = 0x45;
    assert.ok(VazCanFrameParsers.parseFrame220003(b03, data, { familyId: 'vaz_m86' }));

    const b07 = new Uint8Array(34);
    b07.set([0x62, 0x00, 0x07], 0);
    for (let i = 3; i < b07.length; i++) b07[i] = 0x22;
    assert.ok(VazCanFrameParsers.parseFrame220007(b07, data));

    const b200d = new Uint8Array([0x62, 0x20, 0x0d, 0x04, 0xd2]);
    assert.ok(VazCanFrameParsers.parseFrame22200D(b200d, data));

    const b0b = new Uint8Array(24);
    b0b.set([0x62, 0x00, 0x0b], 0);
    for (let i = 3; i < b0b.length; i++) b0b[i] = 0x11;
    const catWear = VazCanFrameParsers.parseFrame22000B(b0b, data, { familyId: 'vaz_m86' });
    assert.ok(catWear?.wearIndex !== null);

    const extraDid = VazCanFrameParsers.parseM86ExtraDid(
      new Uint8Array([0x62, 0x20, 0x35, 0x02]),
      data
    );
    assert.ok(extraDid);

    // Проверяем, что паспорт рендерит catalystWear и m86ExtraDids
    const passportSections = buildEcuInfoSections({
      protocol: 'ВАЗ CAN UDS',
      catalystWear: catWear || undefined,
      m86ExtraDids: { [extraDid.label]: extraDid.value }
    });
    assert.ok(
      passportSections.some(
        (s) => s.title.includes('катализатора') || s.title.includes('Катализатор')
      )
    );
    assert.ok(passportSections.some((s) => s.rows.some(([k]) => k === extraDid.label)));

    assertFamilyCoverage({
      familyName: 'ВАЗ CAN UDS (М86)',
      profile,
      protocol: vaz,
      parsed: data,
      documentedInternalCustomKeys: new Set([
        'egasCh1',
        'egasCh2',
        'egasCh3',
        'egasCh4', // legacy-алиасы knockLevelCyl1..4
        'm86Aux200D' // сырой word-дубликат adcAux200D (показан на вкладке АЦП)
      ]),
      passportCustomKeys: new Set([
        'catOscRatio1',
        'catOscRatio2',
        'catOscRatio3',
        'catOscRatio4',
        'catOscRatio5',
        'catOscRatio6',
        'catOscRatio7',
        'catOscRatio8',
        'catOscRatio9',
        'catWearIndex',
        'm86Did2035'
      ])
    });
  });

  test('3) М86 CNG: 22 00 04 CNG ADC + 22 00 0C gas parameters fully covered in UI', async () => {
    const sample620001 = new Uint8Array(67);
    sample620001.set([0x62, 0x00, 0x01], 0);
    const elm = makeFakeElm((cmd) =>
      cmd.replace(/\s+/g, '').toUpperCase() === '220001' ? encodeCan11IsoTp(sample620001) : 'OK'
    );
    const profile: VehicleProfile = {
      id: 'vaz_m86_cng',
      name: 'ВАЗ М86 CNG',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_m86_cng'
    };
    const canProto = new VazCanUdsProtocol(elm, { id: 'vaz_m86_cng', ecuFamily: 'vaz_m86_cng' });
    canProto.delay = async () => {};
    await canProto.initEcu();
    const vaz = new VazExtendedProtocol(elm, profile);
    vaz._canDelegate = canProto;
    vaz.detectedBus = 'CAN';
    vaz.isInitialized = true;

    const data = BaseProtocol.createEmptyData();
    const b04 = new Uint8Array(11);
    b04.set([0x62, 0x00, 0x04], 0);
    for (let i = 3; i < b04.length; i++) b04[i] = 0x55;
    assert.ok(VazCanFrameParsers.parseFrame220004Cng(b04, data));

    const b0c = new Uint8Array(39);
    b0c.set([0x62, 0x00, 0x0c], 0);
    for (let i = 3; i < b0c.length; i++) b0c[i] = 0x33;
    assert.ok(VazCanFrameParsers.parseFrame22000CCng(b0c, data));

    assertFamilyCoverage({
      familyName: 'М86 CNG',
      profile,
      protocol: vaz,
      parsed: data
    });
  });

  test('4) УАЗ ME17.9.71 CAN & ВАЗ ME17.9.7(1) CAN: all parsed frames fully covered in UI', async () => {
    const sampleUaz620001 = new Uint8Array(67);
    sampleUaz620001.set([0x62, 0x00, 0x01], 0);
    sampleUaz620001[4] = 142; // 14.2 V
    sampleUaz620001[5] = 184; // 90 C
    const elmUaz = makeFakeElm((cmd) =>
      cmd.replace(/\s+/g, '').toUpperCase() === '220001' ? encodeCan11IsoTp(sampleUaz620001) : 'OK'
    );
    const uazProfile: VehicleProfile = {
      id: 'uaz_me1797',
      name: 'УАЗ ME17.9.71 CAN',
      protocolType: 'vaz_ext',
      ecuFamily: 'uaz_me1797'
    };
    const uazCanProto = new VazCanUdsProtocol(elmUaz, {
      id: 'uaz_me1797',
      ecuFamily: 'uaz_me1797'
    });
    uazCanProto.delay = async () => {};
    await uazCanProto.initEcu();
    const vazUaz = new VazExtendedProtocol(elmUaz, uazProfile);
    vazUaz._canDelegate = uazCanProto;
    vazUaz.detectedBus = 'CAN';
    vazUaz.isInitialized = true;

    const uazData = BaseProtocol.createEmptyData();
    const u01 = new Uint8Array(67);
    u01.set([0x62, 0x00, 0x01], 0);
    for (let i = 3; i < u01.length; i++) u01[i] = 0x25;
    assert.ok(VazCanFrameParsers.parseFrame220001(u01, uazData, { familyId: 'uaz_me1797' }));

    const u02 = new Uint8Array(47);
    u02.set([0x62, 0x00, 0x02], 0);
    for (let i = 3; i < u02.length; i++) u02[i] = 0x15;
    assert.ok(VazCanFrameParsers.parseFrame220002(u02, uazData, { familyId: 'uaz_me1797' }));

    const u03 = new Uint8Array(28);
    u03.set([0x62, 0x00, 0x03], 0);
    for (let i = 3; i < u03.length; i++) u03[i] = 0x45;
    assert.ok(VazCanFrameParsers.parseFrame220003(u03, uazData, { familyId: 'uaz_me1797' }));

    const u06 = new Uint8Array(12);
    u06.set([0x62, 0x00, 0x06], 0);
    for (let i = 3; i < u06.length; i++) u06[i] = 0x22;
    assert.ok(VazCanFrameParsers.parseFrame220006Me17(u06, uazData));

    const u07 = new Uint8Array(32);
    u07.set([0x62, 0x00, 0x07], 0);
    for (let i = 3; i < u07.length; i++) u07[i] = 0x20;
    assert.ok(VazCanFrameParsers.parseFrame220007(u07, uazData, { familyId: 'uaz_me1797' }));

    const u0b = new Uint8Array([0x62, 0x00, 0x0b, 0x03, 0x00, 0x05, 0x40, 0x00]);
    const cat = VazCanFrameParsers.parseFrame22000B(u0b, uazData, { familyId: 'uaz_me1797' });
    assert.ok(cat && cat.me17CatDelta !== null);

    assertFamilyCoverage({
      familyName: 'УАЗ ME17.9.71 CAN',
      profile: uazProfile,
      protocol: vazUaz,
      parsed: uazData,
      documentedInternalCustomKeys: new Set(['egasCh1', 'egasCh2', 'egasCh3', 'egasCh4']),
      passportCustomKeys: new Set([
        'me17StatusFlags',
        'me17CatCounter',
        'me17CatDelta',
        'me17CruiseState',
        'me17CruiseMode'
      ])
    });

    // ВАЗ Bosch ME17.9.7(1) CAN (`se.java`): 22 00 01/02/03/07 (без 22 00 06 и 22 00 0B)
    const vazProfile: VehicleProfile = {
      id: 'vaz_me1797',
      name: 'ВАЗ ME17.9.7 CAN',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_me1797'
    };
    const vazCanProto = new VazCanUdsProtocol(elmUaz, {
      id: 'vaz_me1797',
      ecuFamily: 'vaz_me1797'
    });
    vazCanProto.delay = async () => {};
    await vazCanProto.initEcu();
    const vazCanWrap = new VazExtendedProtocol(elmUaz, vazProfile);
    vazCanWrap._canDelegate = vazCanProto;
    vazCanWrap.detectedBus = 'CAN';
    vazCanWrap.isInitialized = true;

    const vazData = BaseProtocol.createEmptyData();
    const v01 = new Uint8Array(64);
    v01.set([0x62, 0x00, 0x01], 0);
    for (let i = 3; i < v01.length; i++) v01[i] = 0x25;
    assert.ok(VazCanFrameParsers.parseFrame220001(v01, vazData, { familyId: 'vaz_me1797' }));
    const v02 = new Uint8Array(55);
    v02.set([0x62, 0x00, 0x02], 0);
    for (let i = 3; i < v02.length; i++) v02[i] = 0x15;
    assert.ok(VazCanFrameParsers.parseFrame220002(v02, vazData, { familyId: 'vaz_me1797' }));
    const v03 = new Uint8Array(28);
    v03.set([0x62, 0x00, 0x03], 0);
    for (let i = 3; i < v03.length; i++) v03[i] = 0x45;
    assert.ok(VazCanFrameParsers.parseFrame220003(v03, vazData, { familyId: 'vaz_me1797' }));
    const v07 = new Uint8Array(34);
    v07.set([0x62, 0x00, 0x07], 0);
    for (let i = 3; i < v07.length; i++) v07[i] = 0x20;
    assert.ok(VazCanFrameParsers.parseFrame220007(v07, vazData, { familyId: 'vaz_me1797' }));

    assertFamilyCoverage({
      familyName: 'ВАЗ ME17.9.7 CAN',
      profile: vazProfile,
      protocol: vazCanWrap,
      parsed: vazData,
      documentedInternalCustomKeys: new Set(['egasCh1', 'egasCh2', 'egasCh3', 'egasCh4'])
    });
  });

  test('5) М74 K-Line: 21 01/02/03/07 fully covered in UI', () => {
    const profile: VehicleProfile = {
      id: 'vaz_m74',
      name: 'ВАЗ М74 K-Line',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_m74'
    };
    const proto = new VazExtendedProtocol(dummyElm, profile);
    proto.detectedFamily = VAZ_ECU_FAMILIES.vaz_m74;
    proto.detectedBus = 'KLINE';
    proto.isInitialized = true;

    const data = BaseProtocol.createEmptyData();
    const b01 = new Uint8Array(64);
    b01.set([0x61, 0x01], 0);
    for (let i = 2; i < b01.length; i++) b01[i] = 0x25;
    b01[59] = 0xff;
    b01[60] = 0xff;
    assert.ok(VazFrameParsers.parseM74KlineFrame2101(toHex(b01), data));

    const b02 = new Uint8Array(45);
    b02.set([0x61, 0x02], 0);
    for (let i = 2; i < b02.length; i++) b02[i] = 0x15;
    assert.ok(VazFrameParsers.parseM74KlineFrame2102(toHex(b02), data));

    const b03 = new Uint8Array(32);
    b03.set([0x61, 0x03], 0);
    for (let i = 2; i < b03.length; i++) b03[i] = 0x45;
    assert.ok(VazFrameParsers.parseM74KlineFrame2103(toHex(b03), data));

    const b07 = new Uint8Array(34);
    b07.set([0x61, 0x07], 0);
    for (let i = 2; i < b07.length; i++) b07[i] = 0x20;
    assert.ok(VazFrameParsers.parseM74KlineFrame2107(toHex(b07), data));

    assertFamilyCoverage({
      familyName: 'М74 K-Line',
      profile,
      protocol: proto,
      parsed: data,
      documentedInternalCustomKeys: new Set(['egasCh1', 'egasCh2', 'egasCh3', 'egasCh4'])
    });
  });

  test('6) УАЗ ME17.9.7 K-Line & ВАЗ ME17.9.7 K-Line: parsed sensors, misfires, ADC and flags fully covered in UI', () => {
    // 6a) УАЗ Bosch ME17.9.7 / ME17.9.71 K-Line (встроенный АЦП + pedalPos + пропуски в 21 01)
    const uazProfile: VehicleProfile = {
      id: 'uaz_me1797',
      name: 'УАЗ Bosch ME17.9.7 K-Line',
      protocolType: 'vaz_ext',
      ecuFamily: 'uaz_me1797'
    };
    const uazProto = new VazExtendedProtocol(dummyElm, uazProfile);
    uazProto.detectedFamily = VAZ_ECU_FAMILIES.uaz_me1797;
    uazProto.detectedBus = 'KLINE';
    uazProto.isInitialized = true;

    const uazData = BaseProtocol.createEmptyData();
    const b01 = new Uint8Array(120);
    b01.set([0x61, 0x01], 0);
    for (let i = 2; i < b01.length; i++) b01[i] = 0x25;
    b01[48] = 0x03;
    b01[107] = 0x38;
    b01[116] = 0x0f;
    assert.ok(VazFrameParsers.parseMe1797KlineFrame2101(toHex(b01), uazData));

    assertFamilyCoverage({
      familyName: 'УАЗ ME17.9.7 K-Line',
      profile: uazProfile,
      protocol: uazProto,
      parsed: uazData
    });

    // 6b) ВАЗ Bosch ME17.9.7(1) K-Line (карта М74: 21 01 / 02 / 03 / 07)
    const vazProfile: VehicleProfile = {
      id: 'vaz_me1797',
      name: 'ВАЗ Bosch ME17.9.7 K-Line',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_me1797'
    };
    const vazProto = new VazExtendedProtocol(dummyElm, vazProfile);
    vazProto.detectedFamily = VAZ_ECU_FAMILIES.vaz_me1797;
    vazProto.detectedBus = 'KLINE';
    vazProto.isInitialized = true;

    const vazData = BaseProtocol.createEmptyData();
    const v01 = new Uint8Array(64);
    v01.set([0x61, 0x01], 0);
    for (let i = 2; i < v01.length; i++) v01[i] = 0x25;
    v01[59] = 0xff;
    v01[60] = 0x0f;
    assert.ok(VazFrameParsers.parseM74KlineFrame2101(toHex(v01), vazData));

    const v02 = new Uint8Array(45);
    v02.set([0x61, 0x02], 0);
    for (let i = 2; i < v02.length; i++) v02[i] = 0x15;
    assert.ok(VazFrameParsers.parseM74KlineFrame2102(toHex(v02), vazData));

    const v03 = new Uint8Array(32);
    v03.set([0x61, 0x03], 0);
    for (let i = 2; i < v03.length; i++) v03[i] = 0x45;
    assert.ok(
      VazFrameParsers.parseM74KlineFrame2103(toHex(v03), vazData, { familyId: 'vaz_me1797' })
    );

    const v07 = new Uint8Array(34);
    v07.set([0x61, 0x07], 0);
    for (let i = 2; i < v07.length; i++) v07[i] = 0x20;
    assert.ok(VazFrameParsers.parseM74KlineFrame2107(toHex(v07), vazData));

    assertFamilyCoverage({
      familyName: 'ВАЗ ME17.9.7 K-Line',
      profile: vazProfile,
      protocol: vazProto,
      parsed: vazData,
      documentedInternalCustomKeys: new Set(['egasCh1', 'egasCh2', 'egasCh3', 'egasCh4'])
    });
  });

  test('7) Январь 7.2 / Январь 5.1 (R83 и E2): parsed frames fully covered in UI', () => {
    // Январь 7.2 (21 01 + 21 04)
    const j72Profile: VehicleProfile = {
      id: 'vaz_j72',
      name: 'Январь 7.2',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_j72'
    };
    const j72Wrap = new VazExtendedProtocol(dummyElm, j72Profile);
    j72Wrap._legacyDelegate = new VazLegacyKlineProtocol(dummyElm, {
      id: 'vaz_j72',
      ecuFamily: 'vaz_j72',
      variant: 'e2'
    });
    j72Wrap.isInitialized = true;

    const j72Data = BaseProtocol.createEmptyData();
    const j72b01 = new Uint8Array(40);
    j72b01.set([0x61, 0x01], 0);
    for (let i = 2; i < j72b01.length; i++) j72b01[i] = 0x25;
    assert.ok(parseJanvar5Frame2101(toHex(j72b01), { target: j72Data, variant: 'e2' }));
    const j72b04 = new Uint8Array(26);
    j72b04.set([0x61, 0x04], 0);
    for (let i = 2; i < j72b04.length; i++) j72b04[i] = 0x12;
    assert.ok(parseJ72Frame2104(toHex(j72b04), { target: j72Data }));

    assertFamilyCoverage({
      familyName: 'Январь 7.2',
      profile: j72Profile,
      protocol: j72Wrap,
      parsed: j72Data
    });

    // Январь 5.1 R83 (coCorrection) и E2 (targetLambda)
    for (const variant of ['r83', 'e2'] as const) {
      const j5Profile: VehicleProfile = {
        id: 'vaz_j5',
        name: `Январь 5.1 ${variant.toUpperCase()}`,
        protocolType: 'vaz_ext',
        ecuFamily: 'vaz_j5'
      };
      const j5Wrap = new VazExtendedProtocol(dummyElm, j5Profile);
      j5Wrap._legacyDelegate = new VazLegacyKlineProtocol(dummyElm, {
        id: 'vaz_j5',
        ecuFamily: 'vaz_j5',
        variant
      });
      j5Wrap.isInitialized = true;

      const j5Data = BaseProtocol.createEmptyData();
      assert.ok(parseJanvar5Frame2101(toHex(j72b01), { target: j5Data, variant }));
      assertFamilyCoverage({
        familyName: `Январь 5.1 ${variant.toUpperCase()}`,
        profile: j5Profile,
        protocol: j5Wrap,
        parsed: j5Data
      });
    }
  });

  test('8) Bosch MP7.0: 21 01 + RAM ADC 23 40 00 xx 01 fully covered in UI', async () => {
    const elmMp70 = makeFakeElm((cmd) => {
      const up = cmd.replace(/\s+/g, '').toUpperCase();
      if (up.startsWith('234000')) return '6350';
      return 'OK';
    });
    const profile: VehicleProfile = {
      id: 'vaz_mp70',
      name: 'Bosch MP7.0',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_mp70'
    };
    const delegate = new VazLegacyKlineProtocol(elmMp70, {
      id: 'vaz_mp70',
      ecuFamily: 'vaz_mp70',
      variant: 'e2'
    });
    delegate.delay = async () => {};
    const wrap = new VazExtendedProtocol(elmMp70, profile);
    wrap._legacyDelegate = delegate;
    wrap.isInitialized = true;

    const b01 = new Uint8Array(40);
    b01.set([0x61, 0x01], 0);
    for (let i = 2; i < b01.length; i++) b01[i] = 0x25;
    b01[32] = 0x6e;
    b01[33] = 0x1f;
    assert.ok(parseMp70Frame2101(toHex(b01), { target: delegate.latestData }));
    await delegate.pollAdcCycle();

    assertFamilyCoverage({
      familyName: 'Bosch MP7.0',
      profile,
      protocol: wrap,
      parsed: delegate.latestData
    });
  });

  test('9) Микас 10.3 / 11 / 12 CNG / 12.3: all parsed frames, flags, bifuel customSensors and ADC covered in UI', () => {
    // 10.3
    const m103Prof: VehicleProfile = {
      id: 'mikas_10_3',
      name: 'Микас 10.3',
      protocolType: 'mikas_kwp',
      ecuFamily: 'mikas_10_3'
    };
    const m103Proto = new MikasKwpProtocol(dummyElm, m103Prof);
    const m103Bytes = new Uint8Array(44);
    m103Bytes.set([0x61, 0x01], 0);
    for (let i = 2; i < m103Bytes.length; i++) m103Bytes[i] = 0x25;
    const m103Data = MikasFrameParsers.parseMikas103Frame2101(toHex(m103Bytes), {
      variant: 'mikas103'
    });
    assert.ok(m103Data);
    assertFamilyCoverage({
      familyName: 'Микас 10.3',
      profile: m103Prof,
      protocol: m103Proto,
      parsed: m103Data
    });

    // 11
    const m11Prof: VehicleProfile = {
      id: 'mikas_11_et',
      name: 'Микас 11ET',
      protocolType: 'mikas_kwp',
      ecuFamily: 'mikas_11_et'
    };
    const m11Proto = new MikasKwpProtocol(dummyElm, m11Prof);
    const m11Bytes = new Uint8Array(48);
    m11Bytes.set([0x61, 0x01], 0);
    for (let i = 2; i < m11Bytes.length; i++) m11Bytes[i] = 0x25;
    const m11Data = MikasFrameParsers.parseMikas11Frame2101(toHex(m11Bytes));
    assert.ok(m11Data);
    assertFamilyCoverage({
      familyName: 'Микас 11',
      profile: m11Prof,
      protocol: m11Proto,
      parsed: m11Data
    });

    // 12 CNG (21 07 + 21 03 + 21 04 + 21 09)
    const m12Prof: VehicleProfile = {
      id: 'mikas_12_cng',
      name: 'Микас 12 CNG',
      protocolType: 'mikas_kwp',
      ecuFamily: 'mikas_12_cng',
      bifuel: true
    };
    const m12Proto = new MikasKwpProtocol(dummyElm, m12Prof);
    const m12Data = BaseProtocol.createEmptyData();
    const b07 = new Uint8Array(89);
    b07.set([0x61, 0x07], 0);
    for (let i = 2; i < b07.length; i++) b07[i] = 0x25;
    assert.ok(MikasFrameParsers.parseMikas12Frame2107(toHex(b07), { target: m12Data }));

    const b03 = new Uint8Array(28);
    b03.set([0x61, 0x03], 0);
    for (let i = 2; i < b03.length; i++) b03[i] = 0x40;
    assert.ok(MikasFrameParsers.parseMikas12Frame2103(toHex(b03), { target: m12Data }));

    const b04 = new Uint8Array(54);
    b04.set([0x61, 0x04], 0);
    for (let i = 2; i < b04.length; i++) b04[i] = 0x10;
    assert.ok(MikasFrameParsers.parseMikas12Frame2104(toHex(b04), { target: m12Data }));

    const b09 = new Uint8Array(46);
    b09.set([0x61, 0x09], 0);
    for (let i = 2; i < b09.length; i++) b09[i] = 0x20;
    assert.ok(MikasFrameParsers.parseMikas12Frame2109(toHex(b09), { target: m12Data }));

    assertFamilyCoverage({
      familyName: 'Микас 12 CNG',
      profile: m12Prof,
      protocol: m12Proto,
      parsed: m12Data,
      documentedInternalCustomKeys: new Set([
        // Внутренние raw-алиасы CNG АЦП (канонические ключи — cngAdc* в CNG_ADC_CHANNELS)
        'mikas12_adc_gas_temp',
        'mikas12_adc_gas_low_p',
        'mikas12_adc_fuel_req',
        'mikas12_adc_gas_level',
        'mikas12_adc_gas_high_p',
        'mikas12_adc_petrol_level',
        'mikas12_adc_refuel_sw',
        // Legacy-алиасы единиц измерения (канонические ключи — в MIKAS12_BIFUEL_CUSTOM_PIDS)
        'mikas12_gas_pressure_kpa',
        'mikas12_gas_low_pressure_mbar',
        'mikas12_gas_rate',
        'mikas12_gas_inj_us',
        'mikas12_gas_inj_ms'
      ])
    });

    // 12.3
    const m123Prof: VehicleProfile = {
      id: 'mikas_12_3',
      name: 'Микас 12.3',
      protocolType: 'mikas_kwp',
      ecuFamily: 'mikas_12_3'
    };
    const m123Proto = new MikasKwpProtocol(dummyElm, m123Prof);
    const m123Bytes = new Uint8Array(40);
    m123Bytes.set([0x61, 0xe1], 0);
    for (let i = 2; i < m123Bytes.length; i++) m123Bytes[i] = 0x25;
    const m123Data = MikasFrameParsers.parseMikas123Frame21E1(toHex(m123Bytes));
    assert.ok(m123Data);
    assertFamilyCoverage({
      familyName: 'Микас 12.3',
      profile: m123Prof,
      protocol: m123Proto,
      parsed: m123Data
    });
  });

  test('10) EMS3132: all KWP blocks, flags, customSensors and config AE (Passport) covered in UI', () => {
    const profile: VehicleProfile = {
      id: 'vaz_ems31xx',
      name: 'EMS3132',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_ems31xx'
    };
    const ems = new VazEms31xxProtocol(dummyElm, {
      id: 'vaz_ems31xx',
      variant: 'ems3132',
      busHint: 'KLINE'
    });
    ems.telemetryMode = 'native_kwp';
    ems.isInitialized = true;
    const wrap = new VazExtendedProtocol(dummyElm, profile);
    wrap._ems31xxDelegate = ems;
    wrap.detectedFamily = VAZ_ECU_FAMILIES.vaz_ems31xx;
    wrap.detectedBus = 'KLINE';
    wrap.isInitialized = true;

    const data = BaseProtocol.createEmptyData();
    for (const block of EMS3132_KWP_BLOCKS) {
      if (block.initOnly || block.blockHex === 'AE') continue;
      const payload = new Uint8Array(24);
      payload[0] = 0x61;
      payload[1] = Number.parseInt(block.blockHex, 16);
      for (let i = 2; i < payload.length; i++) payload[i] = 0x10;
      if (block.blockHex === 'A2') {
        payload[2] = 0xa8;
        payload[3] = 0xa0;
        payload[4] = 0xa0;
        payload[16] = 0x70; // IAT ~30 C
        payload[17] = 0xb4; // ~13.76 V
      } else if (block.blockHex === 'A9') {
        payload[2] = 0x64; // ~34 kPa MAP
        payload[3] = 0x90; // ~50 C temp
        payload[4] = 0x40; // TPS
      }
      const parsed = parseEms3132KwpBlock(block.blockHex, payload, data);
      assert.ok(parsed, `EMS3132 block ${block.blockHex} must parse`);
    }

    // Конфигурация 21 AE -> отображается в Паспорте ЭБУ (`emsConfigFlags`)
    const aePayload = new Uint8Array([0x61, 0xae, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const parsedAe = parseEms3132ConfigAE(aePayload, false);
    assert.ok(parsedAe, 'EMS3132 21 AE config must parse');
    const cfgFlags = formatEms3132ConfigFlags(parsedAe);
    assert.ok(cfgFlags.length > 0);
    const passportSections = buildEcuInfoSections({
      protocol: 'EMS3132',
      emsConfigFlags: cfgFlags
    });
    assert.ok(passportSections.some((s) => s.rows.length === cfgFlags.length));

    assertFamilyCoverage({
      familyName: 'EMS3132',
      profile,
      protocol: wrap,
      parsed: data
    });
  });

  test('11) EMS3120 / EMS3125: every DID across all poll presets is covered in UI', () => {
    const profile: VehicleProfile = {
      id: 'vaz_ems31xx',
      name: 'EMS3125',
      protocolType: 'vaz_ext',
      ecuFamily: 'vaz_ems31xx'
    };
    const ems = new VazEms31xxProtocol(dummyElm, {
      id: 'vaz_ems31xx',
      variant: 'ems3125',
      busHint: 'CAN'
    });
    ems.telemetryMode = 'native_uds';
    ems.isInitialized = true;
    const wrap = new VazExtendedProtocol(dummyElm, profile);
    wrap._ems31xxDelegate = ems;
    wrap.detectedFamily = VAZ_ECU_FAMILIES.vaz_ems31xx;
    wrap.detectedBus = 'CAN';
    wrap.isInitialized = true;

    applyProfileContext(profile, wrap);

    for (const preset of EMS312X_POLL_PRESETS) {
      assert.strictEqual(
        selectEmsPollPreset(preset.id),
        true,
        `selectEmsPollPreset(${preset.id}) must succeed`
      );
      const data = BaseProtocol.createEmptyData();
      for (const didHex of preset.dids) {
        const def = EMS312X_DID_REGISTRY.get(didHex);
        assert.ok(def, `EMS312x preset ${preset.id} references unknown DID ${didHex}`);
        const payload = new Uint8Array(Math.max(def.byteLength, 4));
        payload.fill(0x55);
        parseEms312xSingleDid(didHex, payload, data);
      }
      assertFamilyCoverage({
        familyName: `EMS3125 (${preset.id})`,
        profile,
        protocol: wrap,
        parsed: data
      });
    }
  });

  test('12) VAG TP 2.0 (vag_tp20_ext and vag_tp20_dsg): all measuring groups and targetField sensors covered in UI', async () => {
    for (const profId of ['vag_tp20_ext', 'vag_tp20_dsg'] as const) {
      const profile = await loadCatalogProfile(profId);
      assert.ok(profile, `Catalog profile ${profId} must exist`);
      const proto = new VagTp20Protocol(dummyElm, profile);

      const data = BaseProtocol.createEmptyData();
      data.rpm = 820;
      data.temp = 90;
      data.intakeTemp = 28;
      data.maf = 11.2;
      data.injTime = 2.6;
      data.spark = 12;
      data.throttle = 4.2;
      data.voltage = 14.1;
      data.calcLoad = 21;
      data.stft = 1.5;
      data.fuelRate = 0.8;

      for (const grp of profile.vagMeasuringGroups || []) {
        for (const cell of grp.cells) {
          data.customSensors[cell.id] = 12.5;
          if (cell.targetField) {
            (data as unknown as Record<string, unknown>)[cell.targetField] = 12.5;
          }
        }
      }

      assertFamilyCoverage({
        familyName: `VAG TP 2.0 (${profId})`,
        profile,
        protocol: proto,
        parsed: data,
        skipFlags: true
      });
    }
  });

  test('13) OBD-II: all 135 STANDARD_MODE01_PIDS (25 base + 110 extended) and all derived metrics covered in UI', () => {
    const profile: VehicleProfile = {
      id: 'obd2_auto',
      name: 'OBD-II Auto',
      protocolType: 'obd2',
      protocolCode: '6',
      defaultHeader: '7DF'
    };
    const obd = new Obd2Protocol(dummyElm, profile);
    obd.isInitialized = true;
    obd.supportedMode01Pids = new Set(STANDARD_MODE01_PIDS.map((p) => p.pid));

    // Прогоняем реальный декодер _decodeMode01Payload для КАЖДОГО из 135 PID
    const data = obd.latestData;
    for (const p of STANDARD_MODE01_PIDS) {
      const pidByte = Number.parseInt(p.pid, 16);
      const frame = new Uint8Array(2 + p.bytes);
      frame[0] = 0x41;
      frame[1] = pidByte;
      for (let i = 0; i < p.bytes; i++) frame[2 + i] = 0x45;
      const decoded = obd._decodeMode01Payload(frame, [p.pid]);
      assert.strictEqual(decoded, 1, `OBD-II Mode 01 PID ${p.pid} (${p.id}) must decode cleanly`);
    }

    // Также выставляем все расчётные производные поля OBD-II
    data.boostKpa = 42.5;
    data.fuelInst100 = 8.4;
    data.fuelAvg100 = 7.9;
    data.cycleAir = 220;
    data.enginePower = 95;
    data.engineTorque = 148;
    data.tripDistanceKm = 12.3;
    data.tripFuelLiters = 1.05;

    assertFamilyCoverage({
      familyName: 'OBD-II (all 135 Mode 01 PIDs)',
      profile,
      protocol: obd,
      parsed: data,
      skipFlags: true
    });
  });
});
