import { describe, expect, test } from 'vitest';
import { ElmBusTracker } from '../src/core/elm-bus-tracker';
import { FormulaEngine, parseValueMap, resolveFormulaOrder } from '../src/core/formula-engine';
import {
  getCatalogIndex,
  isCatalogShardLoaded,
  loadAllCatalogProfiles,
  loadCatalogProfile,
  PROFILE_CATALOG_INDEX,
  type ProfileCatalogShardId,
  resetCatalogCacheForTests
} from '../src/core/profiles-catalog';
import { Obd2Protocol } from '../src/core/protocols/obd2';
import { VagTp20Protocol } from '../src/core/protocols/vag-tp20';
import type { ElmTransportLike, KeyValueStorage } from '../src/core/types';
import {
  BUILTIN_PROFILES,
  READ_ONLY_DIAG_SIDS,
  VehicleProfileManager
} from '../src/core/vehicle-profiles';

const CAN11_ID_RE = /^[0-7][0-9A-F]{2}$/;
const CAN29_ID_RE = /^[01][0-9A-F]{7}$/;

function isValidCanHeader(hdr: string, is29Bit: boolean): boolean {
  return is29Bit ? CAN29_ID_RE.test(hdr) : CAN11_ID_RE.test(hdr);
}

function makeMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    }
  };
}

describe('Ленивый каталог расширенных профилей иномарок (Шаг 10)', () => {
  test('синхронный индекс каталога компактный (<15 КБ) и покрывает топ-15 платформ СНГ', () => {
    const index = getCatalogIndex();
    const indexBytes = new TextEncoder().encode(JSON.stringify(index)).length;
    expect(indexBytes).toBeLessThan(15 * 1024);

    const requiredShards: ProfileCatalogShardId[] = [
      'vag',
      'hyundai-kia',
      'toyota-lexus',
      'renault-nissan',
      'gm-opel-chevrolet',
      'ford-mazda',
      'honda-acura',
      'mitsubishi',
      'subaru',
      'psa',
      'bmw',
      'mercedes',
      'chery-group',
      'geely-belgee',
      'haval-gwm'
    ];
    const presentShards = new Set(index.map((e) => e.shardId));
    for (const shard of requiredShards) {
      expect(presentShards.has(shard), `Отсутствует шард ${shard}`).toBe(true);
    }
  });

  test('полная валидация всех профилей каталога: ID, RPN-формулы, read-only SID, CAN-заголовки, граф без циклов', async () => {
    const allProfiles = await loadAllCatalogProfiles();
    const index = PROFILE_CATALOG_INDEX;
    const engine = new FormulaEngine();

    // 1. Точное соответствие индекса и загруженных шардов
    expect(allProfiles.length).toBe(index.length);
    const byId = new Map(allProfiles.map((p) => [p.id, p]));
    expect(byId.size).toBe(allProfiles.length);

    // 2. Уникальность ID между BUILTIN_PROFILES и каталогом
    const builtinIds = new Set(BUILTIN_PROFILES.map((p) => p.id));
    for (const entry of index) {
      expect(builtinIds.has(entry.id), `Конфликт ID с BUILTIN_PROFILES: ${entry.id}`).toBe(false);
      const prof = byId.get(entry.id);
      expect(prof, `Профиль ${entry.id} не найден в шарде ${entry.shardId}`).toBeDefined();
      if (!prof) continue;

      expect(prof.catalogShard).toBe(entry.shardId);
      expect(prof.brand).toBe(entry.brand);
      expect(prof.protocolType).toBe(entry.protocolType);
      expect(prof.protocolCode).toBe(entry.protocolCode);
      expect(prof.defaultHeader).toBe(entry.defaultHeader);
      expect(prof.udsEcus.length).toBe(entry.ecuCount);

      const expectedPidCount =
        prof.protocolType === 'vag_tp20'
          ? (prof.vagMeasuringGroups || []).reduce((acc, g) => acc + g.cells.length, 0)
          : prof.customPids.length;
      expect(
        expectedPidCount,
        `Несовпадение pidCount в индексе для ${prof.id}: индекс=${entry.pidCount}, факт=${expectedPidCount}`
      ).toBe(entry.pidCount);
    }

    // 3. Детальная валидация каждого профиля, ECU, команд, заголовков и RPN-формул
    const sampleBytes = new Uint8Array([
      0x40, 0x80, 0x20, 0x10, 0x55, 0x66, 0x77, 0x88, 0x12, 0x34, 0x56, 0x78, 0x90, 0x22, 0x33, 0x44
    ]);

    for (const prof of allProfiles) {
      const is29Bit = prof.protocolCode === '7' || prof.protocolCode === '9';

      // Заголовок по умолчанию
      expect(
        isValidCanHeader(prof.defaultHeader, is29Bit),
        `Некорректный defaultHeader=${prof.defaultHeader} в профиле ${prof.id}`
      ).toBe(true);

      // Список ECU
      expect(prof.udsEcus.length).toBeGreaterThan(0);
      for (const ecu of prof.udsEcus) {
        expect(ecu.name.trim().length).toBeGreaterThan(0);
        expect(
          isValidCanHeader(ecu.tx, is29Bit),
          `Некорректный ECU tx=${ecu.tx} в профиле ${prof.id}`
        ).toBe(true);
        expect(
          isValidCanHeader(ecu.rx, is29Bit),
          `Некорректный ECU rx=${ecu.rx} в профиле ${prof.id}`
        ).toBe(true);
      }

      // Проверка PID (OBD-II / UDS / Mode 21/22)
      const pidIds = new Set<string>();
      const sensorPool: Record<string, number> = {};

      for (const pid of prof.customPids) {
        expect(pid.id.trim().length).toBeGreaterThan(0);
        expect(pidIds.has(pid.id), `Дубликат PID id=${pid.id} в профиле ${prof.id}`).toBe(false);
        pidIds.add(pid.id);
        sensorPool[pid.id] = 100;

        // skipCyclesTarget
        expect(typeof pid.skipCyclesTarget).toBe('number');
        expect(Number.isInteger(pid.skipCyclesTarget)).toBe(true);
        expect((pid.skipCyclesTarget ?? -1) >= 0).toBe(true);

        // Команда + read-only SID + CAN-заголовки
        if (pid.cmd) {
          const cleanCmd = pid.cmd.replace(/\s+/g, '').toUpperCase();
          expect(
            /^[0-9A-F]+$/.test(cleanCmd) && cleanCmd.length >= 4 && cleanCmd.length % 2 === 0,
            `Некорректная hex-команда ${pid.cmd} у PID ${pid.id} (${prof.id})`
          ).toBe(true);
          const sid = cleanCmd.slice(0, 2);
          expect(
            READ_ONLY_DIAG_SIDS.has(sid),
            `Запрещённый SID 0x${sid} у PID ${pid.id} (${prof.id})`
          ).toBe(true);

          if (pid.header) {
            expect(
              isValidCanHeader(pid.header, is29Bit),
              `Некорректный header=${pid.header} у PID ${pid.id} (${prof.id})`
            ).toBe(true);
          }
          if (pid.rxFilter) {
            expect(
              isValidCanHeader(pid.rxFilter, is29Bit),
              `Некорректный rxFilter=${pid.rxFilter} у PID ${pid.id} (${prof.id})`
            ).toBe(true);
          }
        } else {
          // Виртуальный кросс-PID обязан иметь формулу со ссылками на другие датчики
          expect(Boolean(pid.formula), `Виртуальный PID ${pid.id} без формулы`).toBe(true);
        }

        // Компиляция RPN-формулы через Formula Engine v2
        if (pid.formula) {
          const rpn = engine.compile(pid.formula);
          expect(rpn.length).toBeGreaterThan(0);
        }

        // Валидация valueMap (если задана)
        if (pid.valueMap) {
          const parsedMap = parseValueMap(pid.valueMap);
          expect(parsedMap).not.toBeNull();
          expect(Object.keys(parsedMap || {}).length).toBeGreaterThan(0);
        }
      }

      // Проверка графа cross-PID на отсутствие циклических зависимостей и висячих ссылок
      const formulaNodes = prof.customPids.filter((p) => Boolean(p.formula));
      const resolved = resolveFormulaOrder(formulaNodes, engine);
      expect(resolved.length).toBe(formulaNodes.length);

      for (const node of resolved) {
        for (const dep of node.dependencies) {
          expect(
            pidIds.has(dep),
            `Неизвестная cross-PID зависимость [${dep}] в ${node.id} (${prof.id})`
          ).toBe(true);
        }
        const val = engine.evaluate(node.item.formula || '', sampleBytes, {
          sensors: sensorPool
        });
        expect(
          val !== null && Number.isFinite(val),
          `Формула PID ${node.id} (${prof.id}) вернула невалидное значение: ${String(val)}`
        ).toBe(true);
      }

      // Проверка расширенных групп VAG TP 2.0
      if (prof.vagMeasuringGroups) {
        const groupCellIds = new Set<string>();
        for (const grp of prof.vagMeasuringGroups) {
          expect(grp.group).toBeGreaterThanOrEqual(1);
          expect(grp.group).toBeLessThanOrEqual(255);
          expect(grp.skipCyclesTarget).toBeGreaterThanOrEqual(0);
          expect(grp.cells.length).toBeGreaterThan(0);
          for (const cell of grp.cells) {
            expect(cell.cellIndex).toBeGreaterThanOrEqual(0);
            expect(cell.cellIndex).toBeLessThanOrEqual(3);
            expect(groupCellIds.has(cell.id)).toBe(false);
            groupCellIds.add(cell.id);
          }
        }
      }
    }
  });

  test('ленивая подгрузка загружает только выбранный шард и корректно сохраняется в VehicleProfileManager', async () => {
    resetCatalogCacheForTests();
    expect(isCatalogShardLoaded('toyota-lexus')).toBe(false);
    expect(isCatalogShardLoaded('bmw')).toBe(false);

    const storage = makeMemoryStorage();
    const mgr = new VehicleProfileManager({ storage });

    // До загрузки шард не подгружен, но профиль находится по ID как stub
    const stub = mgr.getProfileById('toyota_lexus_can');
    expect(stub).not.toBeNull();
    expect(stub?.catalogStub).toBe(true);
    expect(isCatalogShardLoaded('toyota-lexus')).toBe(false);

    // Ленивая подгрузка загружает только toyota-lexus, не трогая bmw
    const full = await mgr.loadProfileById('toyota_lexus_can');
    expect(full).not.toBeNull();
    expect(full?.catalogStub).toBeUndefined();
    expect(full?.customPids?.length).toBe(18);
    expect(isCatalogShardLoaded('toyota-lexus')).toBe(true);
    expect(isCatalogShardLoaded('bmw')).toBe(false);

    // Сохранение активного каталожного профиля и восстановление после перезапуска
    mgr.setActiveProfileId('toyota_lexus_can');
    const saved = mgr.addCustomPidToProfile('toyota_lexus_can', {
      id: 'user_extra_pid',
      title: 'Мой датчик',
      cmd: '221234',
      formula: 'A'
    });
    expect(saved.profile.customPids?.some((p) => p.id === 'user_extra_pid')).toBe(true);

    resetCatalogCacheForTests();
    const mgr2 = new VehicleProfileManager({ storage });
    expect(mgr2.activeProfileId).toBe('toyota_lexus_can');
    const restoredFull = await mgr2.ensureActiveProfileLoaded();
    expect(restoredFull.id).toBe('toyota_lexus_can');
    expect(restoredFull.customPids?.some((p) => p.id === 'toy_hv_v_delta')).toBe(true);
    expect(restoredFull.customPids?.some((p) => p.id === 'user_extra_pid')).toBe(true);
  });

  test('Obd2Protocol вычисляет виртуальный cross-PID ΔV ячеек из профиля Toyota и поддерживает 29-bit UDS scan Honda', async () => {
    const toyota = await loadCatalogProfile('toyota_lexus_can');
    expect(toyota).not.toBeNull();

    const fakeElm: ElmTransportLike = {
      isConnected: true,
      state: new ElmBusTracker(),
      log() {},
      async send(cmd: string) {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up === '2181') {
          // 7EC single frame: 61 81 [min=0x3000 -> 14.99V] [max=0x3100 -> 15.30V]
          return '7EC 06 61 81 30 00 31 00';
        }
        return 'OK';
      }
    };
    const proto = new Obd2Protocol(fakeElm, toyota);
    proto.busFormat = 'CAN_11BIT';
    proto.isInitialized = true;
    // Оставляем только 3 PID гибрида активными через UpdateOnlyVisible
    const data = await proto.pollCycle(['toy_hv_v_delta']);
    expect(data).not.toBeNull();
    expect(data?.customSensors.toy_hv_v_min).toBeCloseTo(14.99, 2);
    expect(data?.customSensors.toy_hv_v_max).toBeCloseTo(15.3, 2);
    expect(data?.customSensors.toy_hv_v_delta).toBeCloseTo(0.31, 2);

    // Honda 29-bit UDS ECU scan (ELM327 spec: AT CP <hi2> + AT SH <lo6>)
    const honda = await loadCatalogProfile('honda_acura_can29');
    expect(honda).not.toBeNull();
    let curCp = '18';
    let curHeader = '';
    const hondaSent: string[] = [];
    const hondaElm: ElmTransportLike = {
      isConnected: true,
      state: new ElmBusTracker(),
      log() {},
      async send(cmd: string) {
        hondaSent.push(cmd);
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up.startsWith('ATCP')) {
          curCp = up.slice(4);
          return 'OK';
        }
        if (up.startsWith('ATSH')) {
          const sh = up.slice(4);
          if (sh.length > 6) return '?';
          curHeader = sh.length === 6 ? `${curCp}${sh}` : sh;
          return 'OK';
        }
        if (up === '22F187' && curHeader === '18DA10F1') {
          return '18DAF110 07 62 F1 87 33 37 38 32';
        }
        if (up === '3E00' && curHeader === '18DA18F1') {
          return '18DAF118 02 7E 00';
        }
        return 'NO DATA';
      }
    };
    const hondaProto = new Obd2Protocol(hondaElm, honda);
    hondaProto.busFormat = 'CAN_29BIT';
    hondaProto.isInitialized = true;
    const ecus = await hondaProto.scanSupportedEcus();
    expect(ecus.length).toBe(2);
    expect(ecus[0].tx).toBe('18DA10F1');
    expect(ecus[0].partNumber).toBe('3782');
    expect(ecus[1].tx).toBe('18DA18F1');
    expect(hondaSent).toContain('AT CP 18');
    expect(hondaSent).toContain('AT SH DA10F1');
    expect(hondaSent).toContain('AT SH DA18F1');
    expect(hondaSent.some((c) => /^AT SH [0-9A-F]{8}$/i.test(c))).toBe(false);
  });

  test('VagTp20Protocol с расширенным профилем vag_tp20_ext опрашивает группы 015/032/115 с прореживанием', async () => {
    const vagExt = await loadCatalogProfile('vag_tp20_ext');
    expect(vagExt).not.toBeNull();

    let curSh = '';
    const queriedGroups: number[] = [];
    const elm: ElmTransportLike = {
      isConnected: true,
      state: new ElmBusTracker(),
      log() {},
      async send(cmd: string) {
        const up = cmd.replace(/\s+/g, '').toUpperCase();
        if (up.startsWith('ATSH')) {
          curSh = up.slice(4);
          return 'OK';
        }
        if (curSh === '200' && up === '01C00010000301') return '201 00 D0 00 03 40 07 01';
        if (curSh === '740' && up.startsWith('A0')) return '300 A1 0F 8A FF 32 FF';
        if (curSh === '740' && up.endsWith('00021089')) return '300 10 00 02 50 89';
        if (curSh === '740' && up.endsWith('00021A9B')) return '300 11 00 06 5A 9B 31 32 33 34';
        if (curSh === '740' && /^B[0-9A-F]0?$/.test(up)) return 'NO DATA';
        const m = up.match(/000221([0-9A-F]{2})$/);
        if (curSh === '740' && m) {
          const grp = Number.parseInt(m[1], 16);
          queriedGroups.push(grp);
          if (grp === 1) {
            return '300 12 00 05 61 01 01 14 D2';
          }
          if (grp === 32) {
            // 2 ячейки k=14 (STFT/LTFT %): A=10, B=138 -> +0.78%; A=10, B=144 -> +1.25%
            return ['300 23 00 08 61 20 14 0A 8A', '300 14 14 0A 90'].join('\r\n');
          }
          if (grp === 115) {
            // 4 ячейки: 0..1 dummy, 2=k=12 (0.04*250*100=1000 мбар), 3=k=12 (0.04*250*120=1200 мбар)
            return [
              '300 25 00 0E 61 73 01 0A 0A',
              '300 26 02 0A 0A 12 FA 64 12',
              '300 17 FA 78'
            ].join('\r\n');
          }
        }
        return 'NO DATA';
      }
    };

    const proto = new VagTp20Protocol(elm, vagExt);
    proto.delay = async () => {};
    await proto.initEcu();
    expect(proto.customPids.length).toBe(13);

    const frame0 = await proto.pollCycle();
    expect(frame0).not.toBeNull();
    expect(frame0?.customSensors.vag_tp20_ltft_part).toBeCloseTo(1.3, 1);
    expect(frame0?.ltft).toBeCloseTo(1.3, 1);
    expect(frame0?.customSensors.vag_tp20_boost_req).toBe(1000);
    expect(frame0?.customSensors.vag_tp20_boost_act).toBe(1200);

    // На cycle 1 группа 115 (skipCyclesTarget=1 -> период 2) и 32 (период 7) должны быть пропущены
    queriedGroups.length = 0;
    await proto.pollCycle();
    expect(queriedGroups.includes(115)).toBe(false);
    expect(queriedGroups.includes(32)).toBe(false);

    // На cycle 2 группа 115 снова опрашивается, а группа 32 ещё пропускается
    queriedGroups.length = 0;
    await proto.pollCycle();
    expect(queriedGroups.includes(115)).toBe(true);
    expect(queriedGroups.includes(32)).toBe(false);
  });
});
