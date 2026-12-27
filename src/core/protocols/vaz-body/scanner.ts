/**
 * Сканер и транспортный клиент кузовных, шасси и трансмиссионных блоков
 * ВАЗ / ГАЗ / УАЗ по K-Line (ISO 14230) и CAN 11-bit 500 кбод (ISO-TP / UDS).
 */

import { type DtcSystem, lookupDtc as lookupCatalogDtc } from '../../dtc-catalog';
import { getActiveElmOptions, getSpacesAtCommand } from '../../elm-options';
import type { DtcCode, ElmTransportLike } from '../../types';
import { isBusInitErrorResponse, isLegacyElmV13 } from '../kline-helpers';
import { hasStoppedToken } from '../kwp-frame';
import {
  _bodyGroupToDtcSystem,
  _bytesToAscii,
  _cleanHex,
  _decodeCanIdent,
  _extractCanNegativeResponse,
  _extractCanPayload,
  _extractKwpPayload,
  _formatUdsIdentSummary,
  _hexToBytes,
  _isAtOk,
  _isCanBusFatalError,
  _parseKwpCanDtcs,
  _parseKwpDtcs,
  _parseUdsDtcs
} from './codec';
import { VAZ_CHASSIS_BODY_MODULES } from './modules-chassis';
import { VAZ_COMFORT_BODY_MODULES } from './modules-comfort';
import { VazBodyFrameParsers } from './parsers';
import type {
  VazBodyActuatorRunOptions,
  VazBodyActuatorRunResult,
  VazBodyBusFilter,
  VazBodyGroup,
  VazBodyLiveData,
  VazBodyModule,
  VazBodyScanResult
} from './types';

export const VAZ_BODY_MODULES: VazBodyModule[] = [
  ...VAZ_CHASSIS_BODY_MODULES,
  ...VAZ_COMFORT_BODY_MODULES
];

export const VazBodyScanner = {
  getModules(): VazBodyModule[] {
    return VAZ_BODY_MODULES.slice();
  },

  getModuleById(moduleId: string): VazBodyModule | undefined {
    return VAZ_BODY_MODULES.find((m) => m.id === moduleId);
  },

  getModulesByGroup(): Record<VazBodyGroup, VazBodyModule[]> {
    const grouped: Record<VazBodyGroup, VazBodyModule[]> = {
      АБС: [],
      ЭУР: [],
      SRS: [],
      'КПП / Трансмиссия': [],
      'Климат / САУО': [],
      'Электропакет / ЦБКЭ': [],
      'Приборная панель': [],
      'Шлюз / Питание': [],
      'Мультимедиа / Ассистенты': []
    };
    for (const mod of VAZ_BODY_MODULES) {
      grouped[mod.group].push(mod);
    }
    return grouped;
  },

  getModuleAddressLabel(mod: VazBodyModule): string {
    if (mod.bus === 'CAN') {
      const tx = (mod.txId || mod.radr).toUpperCase();
      const rx = (mod.rxId || mod.tadr).toUpperCase();
      return `CAN ${tx}/${rx}`;
    }
    return `K-Line 0x${mod.radr}${mod.tadr !== 'F1' ? `/0x${mod.tadr}` : '/F1'}`;
  },

  lookupDtc(code: string, system?: DtcSystem): string {
    return lookupCatalogDtc(code, { system, brand: 'vaz' });
  },

  async _setKlineHeaderForCmd(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    cmdHex: string
  ): Promise<boolean> {
    const byteLen = Math.max(1, Math.floor(String(cmdHex || '').replace(/\s+/g, '').length / 2));
    // Для KWP2000 длиннее 7 байт (например ИМ клапанов АБС Bosch 8.1/9.0) форматный байт 0x80
    // сообщает ELM327 о необходимости автоматически вставить 4-й байт длины.
    const fmtByte = byteLen <= 7 ? (0x80 | byteLen).toString(16).toUpperCase() : '80';
    const resp = await elm
      .send(`AT SH ${fmtByte} ${mod.radr} ${mod.tadr || 'F1'}`, 500)
      .catch(() => '');
    return _isAtOk(resp);
  },

  async _initKlineTarget(elm: ElmTransportLike, mod: VazBodyModule): Promise<boolean> {
    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    await elm.send('AT PC', 400).catch(() => {});
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H0',
      'AT AL',
      'AT AT 0',
      'AT ST 40',
      'AT SP 5',
      `AT IIA ${mod.radr}`,
      `AT SH 81 ${mod.radr} ${mod.tadr || 'F1'}`
    ]) {
      await elm.send(cmd, 500).catch(() => '');
    }
    const isKlineOk = (resp: string | null | undefined): boolean => {
      const up = String(resp || '')
        .replace(/\s+/g, '')
        .toUpperCase();
      if (!up || /ERROR|UNABLE|NODATA|STOPPED|\?/.test(up)) return false;
      return up.includes('OK') || up.includes('C1');
    };

    let fi = '';
    if (elmOpts.bypassKlineInit) {
      await elm.send('AT BI', 1200).catch(() => '');
      fi = await elm.send('81', 2200).catch(() => '');
      if (hasStoppedToken(fi)) {
        await new Promise((r) => setTimeout(r, 200));
        fi = await elm.send('81', 2200).catch(() => '');
      }
    } else if (isLegacyElmV13(elm)) {
      fi = await elm.send('81', 2200).catch(() => '');
      if (hasStoppedToken(fi)) {
        await new Promise((r) => setTimeout(r, 200));
        fi = await elm.send('81', 2200).catch(() => '');
      }
    } else {
      fi = await elm.send('AT FI', 2200).catch(() => '');
      if (hasStoppedToken(fi)) {
        await new Promise((r) => setTimeout(r, 200));
        fi = await elm.send('AT FI', 2200).catch(() => '');
      }
      // Фикс Bosch ABS 9.0 K-Line: при первом BUS INIT: ERROR fallback на AT BI + 81
      if (mod.id === 'abs_b90' && isBusInitErrorResponse(fi)) {
        elm.log('info', 'АБС Bosch 9.0 K-Line: BUS INIT: ERROR на AT FI — fallback на AT BI + 81');
        await elm.send('AT BI', 1200).catch(() => '');
        fi = await elm.send('81', 2200).catch(() => '');
        if (hasStoppedToken(fi)) {
          await new Promise((r) => setTimeout(r, 200));
          fi = await elm.send('81', 2200).catch(() => '');
        }
      }
    }
    if (!isKlineOk(fi)) {
      return false;
    }
    if (mod.sds) {
      const sdsHdrOk = await this._setKlineHeaderForCmd(elm, mod, mod.sds);
      if (sdsHdrOk) {
        await elm.send(mod.sds, 1000).catch(() => '');
      }
    }
    return true;
  },

  /**
   * Инициализация CAN 11-bit 500 кбод (ISO 15765-4 / ISO-TP) для кузовного/трансмиссионного блока ВАЗ:
   * AT SP 6, AT AL, AT D0, AT SH <txId>, AT CRA <rxId>, AT FCSH <txId>,
   * AT FCSD 30 00 01, AT FCSM 1, AT CAF 1, AT SW 00 + запуск SDS (10 03 / 10 C0).
   * В режиме `fastScan` применяет короткий таймаут AT ST (`fastScanAtSt` или `19`) для быстрого пропуска
   * отсутствующих модулей без замедления сканирования, а после успешного отклика восстанавливает `AT ST 40`.
   */
  async _initCanTarget(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    options?: { fastScan?: boolean }
  ): Promise<boolean> {
    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const txId = (mod.txId || mod.radr).toUpperCase();
    const rxId = (mod.rxId || mod.tadr).toUpperCase();
    const fastScan = Boolean(options?.fastScan);
    const probeAtSt = fastScan ? (mod.fastScanAtSt || '19').toUpperCase() : '40';
    const probeTimeoutMs = fastScan ? 450 : 1200;

    await elm.send('AT PC', 400).catch(() => {});
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT SP 6',
      'AT AL',
      'AT D0',
      'AT AT 1',
      `AT ST ${probeAtSt}`,
      'AT SW 00',
      `AT SH ${txId}`,
      `AT CRA ${rxId}`,
      `AT FCSH ${txId}`,
      'AT FCSD 30 00 01',
      'AT FCSM 1',
      'AT CAF 1'
    ]) {
      await elm.send(cmd, 500).catch(() => '');
    }

    const sessionCmds: string[] = [];
    if (mod.sds) sessionCmds.push(mod.sds);
    if (mod.sdsFallbacks?.length) {
      for (const fb of mod.sdsFallbacks) {
        if (!sessionCmds.includes(fb)) sessionCmds.push(fb);
      }
    }
    if (sessionCmds.length === 0 && mod.tp) {
      sessionCmds.push(mod.tp);
    }

    let ecuRepliedWithNegative = false;
    let online = false;
    for (let idx = 0; idx < sessionCmds.length; idx++) {
      const cmd = sessionCmds[idx];
      const reqSid = cmd.slice(0, 2).toUpperCase();
      const posSid = (Number.parseInt(reqSid, 16) + 0x40) & 0xff;
      const raw = await elm.send(cmd, probeTimeoutMs).catch(() => '');
      if (_isCanBusFatalError(raw)) {
        return false;
      }
      if (_extractCanPayload(raw, reqSid, posSid, undefined, undefined, rxId) !== null) {
        online = true;
        break;
      }
      if (_extractCanNegativeResponse(raw, reqSid) !== null) {
        // Блок физически ответил на CAN-адрес, пробуем резервную SDS (например 10 C0 после 7F 10 12)
        ecuRepliedWithNegative = true;
        continue;
      }
      // В режиме быстрого сканирования отсутствие любого ответа (NO DATA) на первый физический SDS
      // означает, что блок не установлен на автомобиле — не тратим повторный таймаут на fallback.
      if (fastScan && !ecuRepliedWithNegative) {
        break;
      }
    }
    const alive = online || ecuRepliedWithNegative;
    if (alive && fastScan && probeAtSt !== '40') {
      await elm.send('AT ST 40', 400).catch(() => '');
    }
    return alive;
  },

  /** Корректное закрытие CAN-фильтра, Flow Control и протокола после работы с CAN-модулем */
  async _closeCanTarget(elm: ElmTransportLike): Promise<void> {
    await elm.send('AT CRA', 400).catch(() => {});
    await elm.send('AT FCSM 0', 400).catch(() => {});
    await elm.send('AT PC', 400).catch(() => {});
  },

  async _initTarget(
    elm: ElmTransportLike,
    mod: VazBodyModule,
    options?: { fastScan?: boolean }
  ): Promise<boolean> {
    return mod.bus === 'CAN'
      ? this._initCanTarget(elm, mod, options)
      : this._initKlineTarget(elm, mod);
  },

  async _closeTarget(elm: ElmTransportLike, mod: VazBodyModule): Promise<void> {
    if (mod.bus === 'CAN') {
      await this._closeCanTarget(elm);
    } else {
      await elm.send('AT PC', 400).catch(() => {});
    }
  },

  /** Прямое подключение к одному выбранному кузовному/CAN блоку (идентификация + DTC) */
  async readBodyModuleDtc(
    elm: ElmTransportLike,
    moduleId: string,
    options?: { fastScan?: boolean }
  ): Promise<VazBodyScanResult> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initTarget(elm, mod, options);
    if (!alive) {
      await this._closeTarget(elm, mod);
      return { module: mod, online: false, ident: '', dtcs: [] };
    }

    try {
      let ident = '';
      const identDetails: Record<string, string> = {};
      const identList = mod.identCmds?.length ? mod.identCmds : mod.identCmd ? [mod.identCmd] : [];
      for (const idCmd of identList) {
        if (mod.bus === 'KLINE') {
          const idHdrOk = await this._setKlineHeaderForCmd(elm, mod, idCmd);
          if (!idHdrOk) continue;
          const rawId = await elm.send(idCmd, 1200).catch(() => '');
          const b = _hexToBytes(rawId);
          if (b.length > 3 && b[0] !== 0x7f) {
            ident = _bytesToAscii(b, 2);
            if (ident) break;
          }
        } else {
          const reqSid = idCmd.slice(0, 2).toUpperCase();
          const posSid = (Number.parseInt(reqSid, 16) + 0x40) & 0xff;
          const sub1 =
            reqSid === '22' && idCmd.length >= 6
              ? Number.parseInt(idCmd.slice(2, 4), 16)
              : undefined;
          const sub2 =
            reqSid === '22' && idCmd.length >= 6
              ? Number.parseInt(idCmd.slice(4, 6), 16)
              : undefined;
          const rawId = await elm.send(idCmd, 1400).catch(() => '');
          if (_extractCanNegativeResponse(rawId, reqSid)) {
            continue;
          }
          const payload = _extractCanPayload(rawId, reqSid, posSid, sub1, sub2, mod.rxId);
          if (payload) {
            const decoded = _decodeCanIdent(payload, idCmd);
            if (decoded) {
              if (mod.collectAllIdents) {
                identDetails[idCmd.toUpperCase()] = decoded;
              } else {
                ident = decoded;
                break;
              }
            }
          }
        }
      }
      if (mod.collectAllIdents) {
        if (Object.keys(identDetails).length === 0 && mod.bus === 'CAN') {
          // Резервная идентификация KWP-over-CAN 21 80, если блок не поддержал ни один 22 F1xx
          const raw2180 = await elm.send('2180', 1200).catch(() => '');
          if (!_extractCanNegativeResponse(raw2180, '21')) {
            const p2180 = _extractCanPayload(raw2180, '21', 0x61, 0x80, undefined, mod.rxId);
            if (p2180) {
              const dec2180 = _decodeCanIdent(p2180, '2180');
              if (dec2180) identDetails['2180'] = dec2180;
            }
          }
        }
        ident = _formatUdsIdentSummary(identDetails);
      }

      const dtcSystem = _bodyGroupToDtcSystem(mod.group, mod.id);
      let dtcs: DtcCode[] = [];
      let dtcReadOk = false;
      for (const cmd of mod.dtcCmds) {
        const cmdSid = cmd.slice(0, 2).toUpperCase();
        if (mod.bus === 'KLINE') {
          const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
          if (!hdrOk) continue;
          const rawDtc = await elm.send(cmd, 1800).catch(() => '');
          const clean = _cleanHex(rawDtc).replace(new RegExp(`^(?:7F${cmdSid}78)+`), '');
          if (!clean || clean.startsWith('7F')) continue;
          const parsed = _parseKwpDtcs(rawDtc, mod.name, (c) => this.lookupDtc(c, dtcSystem));
          if (parsed !== null) {
            dtcs = parsed;
            dtcReadOk = true;
            break;
          }
        } else {
          const rawDtc = await elm.send(cmd, 2200).catch(() => '');
          if (_isCanBusFatalError(rawDtc)) {
            throw new Error(`Ошибка шины CAN при чтении DTC блока «${mod.shortName}»`);
          }
          if (_extractCanNegativeResponse(rawDtc, cmdSid)) {
            continue;
          }
          let parsed: DtcCode[] | null = null;
          if (cmdSid === '19') {
            parsed = _parseUdsDtcs(rawDtc, mod.name, dtcSystem, mod.rxId);
          } else if (cmdSid === '18' || cmdSid === '17') {
            parsed = _parseKwpCanDtcs(
              rawDtc,
              cmdSid,
              mod.name,
              (c) => this.lookupDtc(c, dtcSystem),
              mod.rxId
            );
          }
          if (parsed !== null) {
            dtcs = parsed;
            dtcReadOk = true;
            break;
          }
        }
      }
      if (!dtcReadOk) {
        throw new Error(`Блок «${mod.shortName}» вышел на связь, но не ответил на чтение ошибок`);
      }

      return {
        module: mod,
        online: true,
        ident,
        ...(Object.keys(identDetails).length > 0 ? { identDetails } : {}),
        dtcs
      };
    } finally {
      await this._closeTarget(elm, mod);
    }
  },

  /** Чтение живых параметров выбранного кузовного/CAN блока (с поддержкой подгрупп опроса) */
  async readBodyModuleParams(
    elm: ElmTransportLike,
    moduleId: string,
    options?: { paramGroupId?: string }
  ): Promise<VazBodyLiveData> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    let activeGroupId: string | undefined;
    let cmdsToPoll: readonly string[] = mod.paramCmds;
    if (mod.paramGroups && mod.paramGroups.length > 0) {
      if (options?.paramGroupId === 'ALL') {
        activeGroupId = 'ALL';
        cmdsToPoll = mod.paramCmds;
      } else {
        const targetId = options?.paramGroupId || mod.defaultParamGroupId || mod.paramGroups[0].id;
        const foundGroup = mod.paramGroups.find((g) => g.id === targetId) || mod.paramGroups[0];
        activeGroupId = foundGroup.id;
        cmdsToPoll = foundGroup.paramCmds;
      }
    }

    if (cmdsToPoll.length === 0) {
      return {
        moduleId: mod.id,
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params: [],
        rawFrames: {},
        ...(activeGroupId ? { paramGroupId: activeGroupId } : {})
      };
    }

    const alive = await this._initTarget(elm, mod);
    if (!alive) {
      await this._closeTarget(elm, mod);
      throw new Error(
        `Блок «${mod.shortName}» (${this.getModuleAddressLabel(mod)}) не ответил на инициализацию`
      );
    }

    try {
      const rawFrames: Record<string, string> = {};
      for (const cmd of cmdsToPoll) {
        if (mod.bus === 'KLINE') {
          const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
          if (!hdrOk) continue;
        }
        const raw = await elm.send(cmd, 1800).catch(() => '');
        rawFrames[cmd] = String(raw || '');
      }
      const params = VazBodyFrameParsers.parseForModule(mod, rawFrames, activeGroupId);
      const prioraMdv =
        mod.parserKind === 'bcm_priora'
          ? (VazBodyFrameParsers.parseBcmPrioraMdvButtons(rawFrames['2101'] || '') ?? undefined)
          : undefined;
      return {
        moduleId: mod.id,
        moduleName: mod.name,
        group: mod.group,
        timestamp: Date.now(),
        params,
        rawFrames,
        ...(activeGroupId ? { paramGroupId: activeGroupId } : {}),
        ...(prioraMdv ? { prioraMdv } : {})
      };
    } finally {
      await this._closeTarget(elm, mod);
    }
  },

  /**
   * Выполнение безопасного ИМ кузовного блока (ЦБКЭ / Климат / АБС K-Line и CAN).
   * Жёсткая защита: при переданной speed > 0 немедленно выбрасывает ошибку;
   * у всех блоков SRS массив actuators пуст и ИМ физически невозможны.
   */
  async runBodyModuleActuator(
    elm: ElmTransportLike,
    moduleId: string,
    actuatorId: string,
    options?: VazBodyActuatorRunOptions
  ): Promise<VazBodyActuatorRunResult> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');
    if (
      typeof options?.speed !== 'number' ||
      !Number.isFinite(options.speed) ||
      options.speed !== 0
    ) {
      throw new Error(
        'Исполнительные механизмы кузовных блоков разрешены только на стоянке (скорость 0 км/ч).'
      );
    }

    const action = mod.actuators.find((a) => a.id === actuatorId);
    if (!action) {
      throw new Error(
        `Исполнительный механизм «${actuatorId}» не поддерживается блоком ${mod.name}`
      );
    }

    const alive = await this._initTarget(elm, mod);
    if (!alive) {
      await this._closeTarget(elm, mod);
      throw new Error(
        `Блок «${mod.shortName}» (${this.getModuleAddressLabel(mod)}) не ответил на инициализацию`
      );
    }

    const delayFn = options?.delayFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const holdMs = options?.holdMs ?? action.durationMs;
    const sentCommands: string[] = [];
    let lastResp = '';
    let ok = false;
    let entered = false;
    let activationAttempted = false;
    let activationRejected = false;

    const sendStep = async (cmdHex: string, timeoutMs = 1800, strict = true): Promise<string> => {
      if (mod.bus === 'KLINE') {
        const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmdHex);
        if (!hdrOk) {
          if (strict) {
            throw new Error(`Адаптер не подтвердил заголовок K-Line перед командой ${cmdHex}`);
          }
          return '';
        }
      }
      sentCommands.push(cmdHex);
      const resp = strict
        ? await elm.send(cmdHex, timeoutMs)
        : await elm.send(cmdHex, timeoutMs).catch(() => '');
      lastResp = String(resp || '');
      return lastResp;
    };

    try {
      if (action.preCmd) {
        await sendStep(action.preCmd, 1200, true);
      }
      if (action.enterCmd) {
        const enterSid = action.enterCmd.slice(0, 2).toUpperCase();
        const rawEnter = await sendStep(action.enterCmd, 1500, true);
        if (mod.bus === 'CAN') {
          const neg = _extractCanNegativeResponse(rawEnter, enterSid);
          if (neg) {
            throw new Error(`Блок отклонил вход в управление ИМ (${neg.rawHex})`);
          }
        } else {
          const enterResp = _cleanHex(rawEnter).replace(new RegExp(`^(?:7F${enterSid}78)+`), '');
          if (enterResp.startsWith('7F')) {
            throw new Error(`Блок отклонил вход в управление ИМ (${enterResp})`);
          }
        }
        entered = true;
      }

      const onSid = action.onCmd.slice(0, 2).toUpperCase();
      activationAttempted = true;
      const rawOn = await sendStep(action.onCmd, 1800, true);
      const reqSid = Number.parseInt(onSid, 16);
      const posSidByte = (reqSid + 0x40) & 0xff;
      const posSidHex = posSidByte.toString(16).toUpperCase().padStart(2, '0');

      if (mod.bus === 'CAN') {
        const neg = _extractCanNegativeResponse(rawOn, onSid);
        if (neg) {
          activationRejected = true;
          throw new Error(`Блок отклонил команду ИМ «${action.label}» (${neg.rawHex})`);
        }
        ok = _extractCanPayload(rawOn, onSid, posSidByte, undefined, undefined, mod.rxId) !== null;
      } else {
        const onResp = _cleanHex(rawOn).replace(new RegExp(`^(?:7F${onSid}78)+`), '');
        if (onResp.startsWith('7F')) {
          activationRejected = true;
          throw new Error(`Блок отклонил команду ИМ «${action.label}» (${onResp})`);
        }
        const posPayload = _extractKwpPayload(rawOn, posSidByte);
        ok = posPayload !== null || onResp === posSidHex || onResp.startsWith(posSidHex);
      }

      if (holdMs > 0) {
        await delayFn(holdMs);
      }
    } finally {
      try {
        const needOff = activationAttempted && !activationRejected;
        if (action.offCmd && needOff && elm.isConnected) {
          if (action.preCmd === '3E') {
            await sendStep(action.preCmd, 1000, false);
          }
          await sendStep(action.offCmd, 1500, false);
        }
        if (action.releaseCmd && (entered || needOff) && elm.isConnected) {
          await sendStep(action.releaseCmd, 1200, false);
        }
      } finally {
        await this._closeTarget(elm, mod);
      }
    }

    return {
      ok,
      moduleId: mod.id,
      actuatorId: action.id,
      sentCommands,
      response: lastResp
    };
  },

  async clearBodyModuleDtc(elm: ElmTransportLike, moduleId: string): Promise<boolean> {
    const mod = VAZ_BODY_MODULES.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`Неизвестный кузовной блок: ${moduleId}`);
    if (!elm?.isConnected) throw new Error('Адаптер не подключен');

    const alive = await this._initTarget(elm, mod);
    if (!alive) {
      await this._closeTarget(elm, mod);
      return false;
    }

    try {
      let ok = false;
      for (const cmd of mod.clearCmds) {
        if (mod.bus === 'KLINE') {
          const hdrOk = await this._setKlineHeaderForCmd(elm, mod, cmd);
          if (!hdrOk) continue;
          const raw = await elm.send(cmd, 2000).catch(() => '');
          if (_extractKwpPayload(raw, 0x54) !== null) {
            ok = true;
            break;
          }
        } else {
          const raw = await elm.send(cmd, 2500).catch(() => '');
          if (_extractCanPayload(raw, '14', 0x54, undefined, undefined, mod.rxId) !== null) {
            ok = true;
            break;
          }
        }
      }
      return ok;
    } finally {
      await this._closeTarget(elm, mod);
    }
  },

  /**
   * Автосканирование уникальных физических адресов кузовных и CAN-блоков:
   *  - K-Line: 9 адресов (01, 04, 22, 28/F0, 2C, 30, 41, 60, B1)
   *  - CAN 11-bit: 15 пар TX/RX (7E3/7EB, 740/760, 742/762, 7E5/7ED, 752/772, 7E1/7E9,
   *    7E4/7EC, 744/764, 7E7/7EF, 743/763, 710/730, 74D/76D, 7CA/7DA, 712/732, 74E/76E)
   * Поддерживает фильтрацию по группе (`group`) и шине (`bus: 'KLINE' | 'CAN' | 'ALL'`).
   */
  async scanAllBodyModules(
    elm: ElmTransportLike,
    options?: { group?: VazBodyGroup; bus?: VazBodyBusFilter }
  ): Promise<VazBodyScanResult[]> {
    const busFilter = options?.bus && options.bus !== 'ALL' ? options.bus : null;
    const candidates = VAZ_BODY_MODULES.filter((mod) => {
      if (options?.group && mod.group !== options.group) return false;
      if (busFilter && mod.bus !== busFilter) return false;
      return Boolean(mod.scanRepresentative);
    });
    const found: VazBodyScanResult[] = [];
    for (const mod of candidates) {
      try {
        const res = await this.readBodyModuleDtc(elm, mod.id, { fastScan: true });
        if (res.online) found.push(res);
      } catch {
        // ignore offline module error
      }
    }
    return found;
  }
};
