/**
 * Протокол взаимодействия с ЭБУ Итэлма / Автэл М73 (автомобили ВАЗ / LADA)
 * Стандарт KWP2000 (ISO 14230), Fast Init, 10400 бод.
 * Полная карта параметров протокола KWP2000 (ISO 14230) для ЭБУ Итэлма / Автэл М73 (кадры 21 01 и 21 03).
 */

import { M73_DTC_DICTIONARY } from '../dtc-catalog/vaz-powertrain';
import { logElmCloneWarningIfNeeded } from '../elm-bus-tracker';
import {
  type ElmConnectionOptions,
  getActiveElmOptions,
  getSpacesAtCommand,
  normalizeElmOptions,
  resolveElmPollingTiming
} from '../elm-options';
import type {
  ActuatorDef,
  DtcCode,
  EcuInfo,
  ElmTransportLike,
  Kwp1A80Passport,
  ReadinessMonitor,
  ReadinessResult,
  Recorder2105Data,
  TelemetryData
} from '../types';
import { BaseProtocol } from './base';
import { round1Sym as _round1, round2Sym as _round2, round3Sym as _round3 } from './hex-utils';
import {
  isBusInitErrorResponse,
  isLegacyElmV13,
  probeKlineBusActivity,
  sendFinalAtReset,
  tryNonstandardKwpFallback
} from './kline-helpers';
import {
  hasStoppedToken,
  isDesyncResponseForRequest,
  looksLikeKwpHeaderedFrame,
  parseKwpFrame,
  sendWithBusyRetry,
  stripDataErrorTail
} from './kwp-frame';
import { identifyEcuFirmware } from './vaz-firmware-registry';
import { parseRecorder2105Bytes } from './vaz-recorder';

const KLINE_READINESS_FRESH_MS = 5000;

/**
 * Преобразует флаги готовности K-Line кадра `21 01` (М73 / Bosch M7.9.7+ / М74 / М75)
 * в стандартный `ReadinessResult` для модалки «Паспорт ЭБУ».
 */
export function buildKlineReadinessResult(data: TelemetryData): ReadinessResult {
  const rd = data.readiness;
  const makeMon = (id: string, name: string, ready: boolean): ReadinessMonitor => ({
    id,
    name,
    supported: true,
    ready: Boolean(ready),
    statusText: ready ? 'Готов (OK)' : 'Не завершён'
  });

  return {
    milOn: Boolean(data.flags?.mil),
    dtcCount: Number.isFinite(data.dtcCount) ? data.dtcCount : 0,
    ignitionType: 'Бензин (SI)',
    isDiesel: false,
    monitors: [
      makeMon('catalyst', 'Катализатор', Boolean(rd?.cat)),
      makeMon('evap', 'Система EVAP (пары топлива)', Boolean(rd?.purge)),
      makeMon('o2Sensor', 'Датчики кислорода (O2)', Boolean(rd?.o2)),
      makeMon('o2Heater', 'Нагреватели датчиков O2', Boolean(rd?.o2Heater))
    ]
  };
}

export interface M73ProtocolOptions {
  isBgFrozen?: () => boolean;
  elmOptions?: Partial<ElmConnectionOptions> | null;
}

export interface M73InitOptions {
  preserveSuffix?: boolean;
}

export interface M73ParseOptions {
  stateless?: boolean;
  target?: TelemetryData | null;
}

export interface M73CycleConfig {
  targetFrame?: '2101' | '2103' | string;
  frame2?: boolean;
}

export interface M73ActuatorRunOptions {
  allowIdleCylinderBalance?: boolean;
  durationMs?: number;
  onSample?: (sample: TelemetryData) => boolean | undefined;
}

export interface M73SetpointOptions {
  keepBusConfig?: boolean;
  isCancelled?: () => boolean;
}

export type M73ResetResult = 'ok' | 'uncertain' | 'failed';

interface ExplicitRejectError extends Error {
  isExplicitReject?: boolean;
}

interface ParsedProbeCache {
  cmd: string;
  raw: string;
}

function isBgHandoffError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'isBgHandoff' in err &&
      (err as { isBgHandoff?: unknown }).isBgHandoff
  );
}

function isExplicitRejectError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'isExplicitReject' in err &&
      (err as { isExplicitReject?: unknown }).isExplicitReject
  );
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message ?? '');
  }
  return String(err ?? '');
}

// Таблица MacCyrillic (байты 0x80..0xFE) — соответствует m8.F0(..., "MacCyrillic") в OpenDiag.
// Байты 0x00 и 0xFF отбрасываются как заполнители ПЗУ ЭБУ ВАЗ.
const MAC_CYRILLIC_HIGH =
  'АБВГДЕЖЗИЙКЛМНОП' +
  'РСТУФХЦЧШЩЪЫЬЭЮЯ' +
  '\u2020\u00B0\u00A2\u00A3\u00A7\u2022\u00B6\u0406\u00AE\u00A9\u2122\u0402\u0452\u2260\u0403\u0453' +
  '\u221E\u00B1\u2264\u2265\u0456\u00B5\u2202\u0408\u0404\u0454\u0407\u0457\u0409\u0459\u040A\u045A' +
  '\u0458\u0405\u00AC\u221A\u0192\u2248\u2206\u00AB\u00BB\u2026 \u040B\u045B\u040C\u045C\u0455' +
  '\u2013\u2014\u201C\u201D\u2018\u2019\u00F7\u201E\u040E\u045E\u040F\u045F\u2116\u0401\u0451\u044F' +
  'абвгдежзийклмноп' +
  'рстуфхцчшщъыьэю';

function decodeMacCyrillicByte(b: number): string {
  if (b === 0x00 || b === 0xff) return '';
  if (b >= 0x20 && b <= 0x7e) return String.fromCharCode(b);
  if (b >= 0x80 && b <= 0xfe) return MAC_CYRILLIC_HIGH[b - 0x80] || '';
  return '';
}

function decodeHexAsciiSlice(hex: string, startHex: number, endHex: number): string {
  const safeEnd = Math.min(hex.length, endHex);
  if (startHex < 0 || startHex >= safeEnd) return '';
  let out = '';
  for (let i = startHex; i + 1 < safeEnd; i += 2) {
    const b = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isNaN(b)) continue;
    out += decodeMacCyrillicByte(b);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function decodeHexRawSlice(hex: string, startHex: number, endHex: number): string {
  const safeEnd = Math.min(hex.length, endHex);
  if (startHex < 0 || startHex >= safeEnd) return '';
  const slice = hex.slice(startHex, safeEnd).toUpperCase();
  if (!/^[0-9A-F]+$/.test(slice) || /^(?:00|FF)+$/.test(slice)) return '';
  return slice;
}

function looksLikeVin(value: string | undefined): boolean {
  if (!value) return false;
  return /^[A-HJ-NPR-Z0-9]{17}$/i.test(value.trim());
}

/**
 * Разбор ответа KWP2000 `1A 80` (`5A 80 ...`) с различением двух раскладок ВАЗ:
 *  - ДВС ВАЗ / М73 (`>= 170` hex-символов / 85..95+ байт — эквивалент поштучных `1A 90..9A` OpenDiag `i9`):
 *    `0..34` модель авто (`1A90`), `34..66` каталожный № (`1A91`), `66..86` код ЭБУ поставщика (`1A92`),
 *    `86..106` код ПО (`1A94`), `106..150` система / тип ДВС (`1A97`), `150..170` дата прошивки (`1A99`),
 *    `170..190` идентификатор прошивки (`1A9A`);
 *  - АБС Bosch / короткий структурированный кадр OpenDiag `t8` (`76..120` hex-символов / 38..60 байт):
 *    длинный (`>= 86` hex): `0..32` каталожный №, `32..36` ID диагн. данных, `36..48` тип ДВС/системы,
 *    `48..58` код поставщика, `58..68` код ПО, `68..84` версия ПО, `84..86` № утверждения;
 *    укороченный (`76..85` hex): те же поля со сдвигом −10 hex-символов;
 *  - нестандартный ASCII-ответ: плоский текст + автоизвлечение каталожного номера ВАЗ.
 */
export function parseKwp1A80Payload(payloadHex: string): {
  ascii: string;
  passport?: Kwp1A80Passport;
  layout?: 'm73' | 't8' | 'ascii';
} {
  const clean = String(payloadHex || '')
    .replace(/[\s\r\n>]/g, '')
    .toUpperCase();
  if (clean.length < 2) return { ascii: '' };

  if (clean.length >= 170) {
    const passport: Kwp1A80Passport = {
      vehicleModel: decodeHexAsciiSlice(clean, 0, 34) || undefined,
      hardwareId: decodeHexAsciiSlice(clean, 34, 66) || undefined,
      supplierCode: decodeHexAsciiSlice(clean, 66, 86) || undefined,
      softwareCode: decodeHexAsciiSlice(clean, 86, 106) || undefined,
      engineType: decodeHexAsciiSlice(clean, 106, 150) || undefined,
      programDate: decodeHexAsciiSlice(clean, 150, 170) || undefined,
      diagDataId: decodeHexAsciiSlice(clean, 170, Math.min(clean.length, 190)) || undefined
    };
    const hasAnyStructured = Object.values(passport).some(Boolean);
    const fallbackAscii =
      passport.hardwareId ||
      passport.diagDataId ||
      passport.vehicleModel ||
      decodeHexAsciiSlice(clean, 0, clean.length);
    return {
      ascii: fallbackAscii,
      passport: hasAnyStructured ? passport : undefined,
      layout: 'm73'
    };
  }

  if (clean.length >= 76 && clean.length <= 120) {
    const isLong = clean.length >= 86;
    const hwEnd = isLong ? 32 : 22;
    const passport: Kwp1A80Passport = {
      hardwareId: decodeHexAsciiSlice(clean, 0, hwEnd) || undefined,
      diagDataId: decodeHexRawSlice(clean, hwEnd, hwEnd + 4) || undefined,
      engineType: decodeHexAsciiSlice(clean, hwEnd + 4, hwEnd + 16) || undefined,
      supplierCode: decodeHexRawSlice(clean, hwEnd + 16, hwEnd + 26) || undefined,
      softwareCode: decodeHexAsciiSlice(clean, hwEnd + 26, hwEnd + 36) || undefined,
      softwareVersion: decodeHexAsciiSlice(clean, hwEnd + 36, hwEnd + 52) || undefined,
      approvalNumber: decodeHexRawSlice(clean, hwEnd + 52, hwEnd + 54) || undefined
    };
    const hasAnyStructured = Object.values(passport).some(Boolean);
    const fallbackAscii =
      passport.hardwareId ||
      passport.softwareVersion ||
      passport.softwareCode ||
      decodeHexAsciiSlice(clean, 0, clean.length);
    return {
      ascii: fallbackAscii,
      passport: hasAnyStructured ? passport : undefined,
      layout: 't8'
    };
  }

  const ascii = decodeHexAsciiSlice(clean, 0, clean.length);
  const hwMatch = ascii.match(/\b(\d{4,5}-1411020-\d{2})\b/i);
  const passport: Kwp1A80Passport | undefined = hwMatch
    ? { hardwareId: hwMatch[1].toUpperCase() }
    : undefined;
  return { ascii, passport, layout: 'ascii' };
}

export class ItelmaM73Protocol extends BaseProtocol {
  static bgFrozenChecker: (() => boolean) | null = null;

  private static _CORE_ELM_CMDS: string[] | null = null;
  private static _ACTUATOR_MAP: Record<string, ActuatorDef> | null = null;
  private static _DTC_DICTIONARY: Record<string, string> | null = null;

  _abortActuatorTest = false;
  _regulatorBusActive = false;
  _busConfigDirty = false;
  latestRecorder: Recorder2105Data | null = null;

  // Режим Турбо: суффикс 1, конвейерный предзапрос (Request Pipelining), чистый таймаут шины AT ST 10 (~64 мс)
  singleFrameSuffixSupported: boolean | null = null; // null = не проверено, true = '21011', false = '2101'
  _2101SuffixVerified = false;
  _useStableSuffixTiming = false; // true = подтверждён 0-мс суффикс 1 с AT AT 0 + AT ST 19 (без ложных NO DATA на высоких RPM)
  _crRepeatSupported: boolean | null = null; // null = не проверено, true = повтор через 1-байтный <CR>, false = отключён
  _lastFastCmd: string | null = null;
  _lastParsedProbe: ParsedProbeCache | null = null;
  _lastProbeRttMs = 0;
  _lastFrame2101At = 0;
  _frame2101Bytes = new Uint8Array(80);
  _frame2103Bytes = new Uint8Array(32);
  _headersFallbackActive = false;
  _desyncResponseCount = 0;

  private _isBgFrozen: (() => boolean) | null;
  private _elmOptionsOverride: Partial<ElmConnectionOptions> | null;

  constructor(elm: ElmTransportLike, options: M73ProtocolOptions | null = null) {
    super(elm, {
      id: 'vaz_m73',
      name: 'Итэлма / Автэл М73 (KWP2000)'
    });
    this._isBgFrozen = options?.isBgFrozen ?? null;
    this._elmOptionsOverride = options?.elmOptions ?? null;
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      adc: true,
      actuators: true,
      regulators: true,
      resetWithInit: true,
      recorder2105: true,
      readiness: true,
      vazBodyScan: true
    });
    this.latestData.flags.idle = true;
  }

  static get CORE_ELM_CMDS(): string[] {
    if (!ItelmaM73Protocol._CORE_ELM_CMDS) {
      ItelmaM73Protocol._CORE_ELM_CMDS = [
        'AT E0',
        'AT L0',
        'AT AL',
        'AT AT 2',
        'AT S0',
        'AT SW 00',
        'AT ST 10'
      ];
    }
    return ItelmaM73Protocol._CORE_ELM_CMDS;
  }

  _getElmOptions(): ElmConnectionOptions {
    const active = getActiveElmOptions();
    if (!this._elmOptionsOverride) return active;
    return normalizeElmOptions({ ...active, ...this._elmOptionsOverride });
  }

  _getPollingTimingCmds(): { atCmd: string; stCmd: string; customTiming: boolean } {
    const opts = this._getElmOptions();
    const defaultAt = this._useStableSuffixTiming ? 'AT AT 0' : 'AT AT 2';
    const defaultSt = this._useStableSuffixTiming ? 'AT ST 19' : 'AT ST 10';
    return resolveElmPollingTiming(opts, {
      atCmd: defaultAt,
      stCmd: defaultSt,
      fixedAutoStCmd: 'AT ST 32'
    });
  }

  _prepareResponseHex(
    rawStr: string,
    preCleanedHex: string | null = null
  ): { hex: string; hadDataError: boolean; headerParsed: boolean } | null {
    if (this._headersFallbackActive) {
      const parsed = parseKwpFrame(rawStr);
      if (!parsed.ok) return null;
      return {
        hex: parsed.payloadHex,
        hadDataError: parsed.hadDataError,
        headerParsed: true
      };
    }

    const { text: strippedText, hadDataError } = stripDataErrorTail(rawStr);
    if (hadDataError) {
      if (looksLikeKwpHeaderedFrame(rawStr)) {
        const parsed = parseKwpFrame(rawStr);
        if (!parsed.ok) return null;
        return {
          hex: parsed.payloadHex,
          hadDataError: true,
          headerParsed: true
        };
      }
      const cleaned = this.cleanRawHex(strippedText);
      if (!cleaned) return null;
      return { hex: cleaned, hadDataError: true, headerParsed: false };
    }

    return {
      hex: preCleanedHex || this.cleanRawHex(rawStr),
      hadDataError: false,
      headerParsed: false
    };
  }

  async _trackDesyncAndMaybeEnableHeaders(rawResp: string, reqSidHex: string): Promise<boolean> {
    if (this._headersFallbackActive) return false;
    if (!isDesyncResponseForRequest(rawResp, reqSidHex)) {
      const sidByte = Number.parseInt(reqSidHex.slice(0, 2), 16);
      const expectedHex = ((sidByte + 0x40) & 0xff).toString(16).toUpperCase().padStart(2, '0');
      const cleaned = this.cleanRawHex(stripDataErrorTail(rawResp).text)
        .replace(/SEARCHING\.+/g, '')
        .replace(/BUSINIT:?\.*OK/g, '');
      const stripped = this._stripPending78(cleaned, reqSidHex);
      if (stripped.startsWith(expectedHex)) {
        this._desyncResponseCount = 0;
      }
      return false;
    }

    this._desyncResponseCount += 1;
    if (this._desyncResponseCount < 2) {
      return false;
    }

    this._headersFallbackActive = true;
    this._desyncResponseCount = 0;
    this._lastFastCmd = null;
    this._crRepeatSupported = false;

    if (this.elm?.isConnected) {
      await this.elm.send('AT H1', 500).catch(() => {});
    }
    this.elm.log(
      'warn',
      `KWP_ATH1_FALLBACK: 2 рассинхронизированных ответа подряд на SID ${reqSidHex} — активирован режим AT H1 с проверкой KWP-заголовка и КС`,
      {
        event: 'KWP_ATH1_FALLBACK',
        reqSid: reqSidHex,
        sample: String(rawResp || '').slice(0, 64)
      }
    );
    return true;
  }

  _cleanServiceResp(
    raw: string | null | undefined,
    sidHex = ''
  ): { hadPending78: boolean; hex: string; cleaned: string } {
    if (this._headersFallbackActive && raw) {
      const parsed = parseKwpFrame(raw);
      if (parsed.ok) {
        const cleaned = parsed.payloadHex;
        const sid = String(sidHex || '').toUpperCase();
        const pendingRe = sid ? new RegExp(`^7F${sid}78`) : /^7F[0-9A-F]{2}78/;
        const hadPending78 = pendingRe.test(cleaned);
        const hex = this._stripPending78(cleaned, sid);
        return { hadPending78, hex, cleaned };
      }
    }
    const { text: withoutDataErr, hadDataError } = stripDataErrorTail(raw);
    if (hadDataError && raw && looksLikeKwpHeaderedFrame(raw)) {
      const parsed = parseKwpFrame(raw);
      if (parsed.ok) {
        const cleaned = parsed.payloadHex;
        const sid = String(sidHex || '').toUpperCase();
        const pendingRe = sid ? new RegExp(`^7F${sid}78`) : /^7F[0-9A-F]{2}78/;
        return {
          hadPending78: pendingRe.test(cleaned),
          hex: this._stripPending78(cleaned, sid),
          cleaned
        };
      }
      return { hadPending78: false, hex: 'DATAERROR', cleaned: 'DATAERROR' };
    }
    const cleaned = (withoutDataErr || '')
      .replace(/[\s\r\n>]/g, '')
      .toUpperCase()
      .replace(/SEARCHING\.+/g, '')
      .replace(/BUSINIT:?\.*OK/g, '');
    const sid = String(sidHex || '').toUpperCase();
    const pendingRe = sid ? new RegExp(`^7F${sid}78`) : /^7F[0-9A-F]{2}78/;
    const hadPending78 = pendingRe.test(cleaned);
    const hex = this._stripPending78(cleaned, sid);
    return { hadPending78, hex, cleaned };
  }

  _findFrameHeaderIndex(hex: string, headerHex: string): number {
    if (!hex || !headerHex) return -1;
    let offset = 0;
    // Пропускаем возможные текстовые префиксы адаптера и ведущие кадры ожидания 7F 21 78
    while (offset < hex.length) {
      const sub = hex.slice(offset);
      const m = sub.match(/^(?:SEARCHING\.+|BUSINIT:?\.*OK|7F2178)/);
      if (!m) break;
      offset += m[0].length;
    }
    if (hex.startsWith(headerHex, offset)) return offset;
    const otherHeader = headerHex === '6103' ? '6101' : headerHex === '6101' ? '6103' : '';
    if (otherHeader && hex.startsWith(otherHeader, offset)) return -1;

    // Допускаем короткий KWP-заголовок ответа (например 80 F1 10 4A = 8 hex-символов) на чётной границе байта,
    // но никогда не совпадение внутри полезной нагрузки другого кадра
    let pos = hex.indexOf(headerHex, offset);
    while (pos !== -1) {
      const rel = pos - offset;
      if (rel > 16) return -1;
      if (rel % 2 === 0) {
        if (otherHeader) {
          const otherPos = hex.indexOf(otherHeader, offset);
          if (otherPos !== -1 && otherPos < pos && (otherPos - offset) % 2 === 0) {
            return -1;
          }
        }
        return pos;
      }
      pos = hex.indexOf(headerHex, pos + 1);
    }
    return -1;
  }

  _isAtOk(resp: string | null | undefined): boolean {
    const clean = (resp || '').replace(/[\s\r\n>]/g, '').toUpperCase();
    return clean.includes('OK') && !/ERROR|\?/.test(clean);
  }

  _isWebBgFrozen(): boolean {
    if (this._isBgFrozen) {
      return Boolean(this._isBgFrozen());
    }
    if (ItelmaM73Protocol.bgFrozenChecker) {
      return Boolean(ItelmaM73Protocol.bgFrozenChecker());
    }
    return false;
  }

  /**
   * Сверхбыстрая инициализация ELM327 под тайминги М73
   */
  async initEcu(options: M73InitOptions | null = null): Promise<boolean> {
    const preserveSuffix = Boolean(options?.preserveSuffix);
    const elmOpts = this._getElmOptions();
    this.elm.log('info', 'Инициализация адаптера под ЭБУ Итэлма М73...');
    this.isInitialized = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    this._headersFallbackActive = false;
    this._desyncResponseCount = 0;

    await this.elm.send('AT Z', 1500).catch(() => {});
    if (this._isWebBgFrozen()) {
      throw new Error('Инициализация приостановлена уходом в фон');
    }
    await this.delay(100);
    if (this._isWebBgFrozen()) {
      throw new Error('Инициализация приостановлена уходом в фон');
    }

    // Базовая конфигурация с фиксированным окном (AT AT 0 + AT ST 40) на время Fast Init
    const spacesCmd = getSpacesAtCommand(elmOpts);
    for (const cmd of ['AT E0', 'AT L0', 'AT AL', 'AT AT 0', spacesCmd]) {
      await this.elm.send(cmd);
    }
    // Сначала выбираем протокол 5 (ISO 14230-4 Fast Init), затем задаём адрес и заголовок —
    // исключает сброс AT SH на дефолт C1 33 F1 на строгих адаптерах и клонах ELM327
    await this.elm.send('AT SP 5');
    await this.elm.send('AT IIA 10'); // Адрес ЭБУ для Fast Init
    await this.elm.send('AT SH 81 10 F1');
    await this.elm.send('AT SW 00'); // Отключение авто-Wakeup ELM327 (управление сессией выполняется явно)
    await this.elm.send('AT ST 40'); // Расширенное окно (~256 мс) на время Fast Init при холодном старте/просадке
    logElmCloneWarningIfNeeded(this.elm);

    let session = { clean: '', ok: false };
    let busInitErrorCount = 0;
    const maxFiAttempts = 3;
    let stoppedRetries = 0;
    const legacyV13 = !elmOpts.bypassKlineInit && isLegacyElmV13(this.elm);

    if (elmOpts.bypassKlineInit) {
      this.elm.log('info', 'Открытие диагностической сессии в обход Fast Init (AT BI + 81)...');
      for (let attempt = 1; attempt <= maxFiAttempts; attempt++) {
        try {
          const biResp = await this.elm.send('AT BI', 1200);
          if (hasStoppedToken(biResp) && stoppedRetries < 2) {
            stoppedRetries++;
            this.elm.log('warn', 'Адаптер вернул STOPPED на AT BI, мягкий повтор через 200мс...');
            await this.delay(200);
            attempt--;
            continue;
          }
          const startResp = await this.elm.send('81', 2500);
          if (hasStoppedToken(startResp) && stoppedRetries < 2) {
            stoppedRetries++;
            this.elm.log(
              'warn',
              'Адаптер вернул STOPPED на 81 (StartCommunication), повтор через 200мс...'
            );
            await this.delay(200);
            attempt--;
            continue;
          }
          const clean = (startResp || '').replace(/\s+/g, '').toUpperCase();
          if (isBusInitErrorResponse(startResp)) busInitErrorCount++;
          session = { clean, ok: this.isFastInitResponseOk(startResp) };
          if (session.ok) break;
        } catch (e) {
          if (isBgHandoffError(e)) {
            throw e;
          }
          session = { clean: getErrorMessage(e), ok: false };
        }
        if (attempt < maxFiAttempts) {
          if (!this.elm?.isConnected) {
            throw new Error('Связь с Bluetooth адаптером разорвана во время инициализации');
          }
          if (this._isWebBgFrozen()) {
            throw new Error('Инициализация приостановлена уходом в фон');
          }
          this.elm.log(
            'warn',
            `AT BI + 81 попытка ${attempt} не ответила (${session.clean}), повтор через 200мс...`
          );
          await this.delay(200);
        }
      }
    } else if (legacyV13) {
      this.elm.log(
        'info',
        'ELM327 v1.3 и ниже: пропуск AT FI, прямая отправка 81 (StartCommunication)...'
      );
      for (let attempt = 1; attempt <= maxFiAttempts; attempt++) {
        try {
          const resp = await this.elm.send('81', 3000);
          if (hasStoppedToken(resp) && stoppedRetries < 2) {
            stoppedRetries++;
            this.elm.log('warn', 'Адаптер вернул STOPPED на 81, мягкий повтор через 200мс...');
            await this.delay(200);
            attempt--;
            continue;
          }
          const clean = (resp || '').replace(/\s+/g, '').toUpperCase();
          if (isBusInitErrorResponse(resp)) busInitErrorCount++;
          session = { clean, ok: this.isFastInitResponseOk(resp) };
          if (session.ok) break;
        } catch (e) {
          if (isBgHandoffError(e)) {
            throw e;
          }
          session = { clean: getErrorMessage(e), ok: false };
        }
        if (attempt < maxFiAttempts) {
          if (!this.elm?.isConnected) {
            throw new Error('Связь с Bluetooth адаптером разорвана во время инициализации');
          }
          if (this._isWebBgFrozen()) {
            throw new Error('Инициализация приостановлена уходом в фон');
          }
          this.elm.log(
            'warn',
            `StartCommunication (81) попытка ${attempt} не ответила (${session.clean}), повтор через 200мс...`
          );
          await this.delay(200);
        }
      }
    } else {
      this.elm.log('info', 'Открытие диагностической сессии (AT FI)...');
      for (let attempt = 1; attempt <= maxFiAttempts; attempt++) {
        try {
          const resp = await this.elm.send('AT FI', 3000);
          if (hasStoppedToken(resp) && stoppedRetries < 2) {
            stoppedRetries++;
            this.elm.log('warn', 'Адаптер вернул STOPPED на AT FI, мягкий повтор через 200мс...');
            await this.delay(200);
            attempt--;
            continue;
          }
          const clean = (resp || '').replace(/\s+/g, '').toUpperCase();
          if (isBusInitErrorResponse(resp)) busInitErrorCount++;
          session = { clean, ok: this.isFastInitResponseOk(resp) };
          if (session.ok) break;
        } catch (e) {
          if (isBgHandoffError(e)) {
            throw e;
          }
          session = { clean: getErrorMessage(e), ok: false };
        }
        if (attempt < maxFiAttempts) {
          if (!this.elm?.isConnected) {
            throw new Error('Связь с Bluetooth адаптером разорвана во время инициализации');
          }
          if (this._isWebBgFrozen()) {
            throw new Error('Инициализация приостановлена уходом в фон');
          }
          this.elm.log(
            'warn',
            `Fast Init попытка ${attempt} не ответила (${session.clean}), повтор через 200мс...`
          );
          await this.delay(200);
        }
      }
    }

    if (!session.ok) {
      if (!this.elm?.isConnected) {
        throw new Error('Связь с Bluetooth адаптером разорвана во время инициализации');
      }
      // Fallback для нестандартного KWP2000 после провала AT FI и 81
      const fallbackKwp = await tryNonstandardKwpFallback(this.elm, '10');
      if (fallbackKwp.ok) {
        session = { clean: fallbackKwp.raw, ok: true };
        if (fallbackKwp.nonstandardKwp) {
          this._headersFallbackActive = true;
        }
      }
    }

    if (!session.ok) {
      if (!this.elm?.isConnected) {
        throw new Error('Связь с Bluetooth адаптером разорвана во время инициализации');
      }
      let diagHint = 'Проверьте, включено ли зажигание!';
      if (busInitErrorCount >= maxFiAttempts) {
        const probe = await probeKlineBusActivity(this.elm);
        diagHint = probe.hint;
      }
      this.elm.log('err', `Не удалось открыть сессию с ЭБУ М73: ${session.clean}`);
      throw new Error(`ЭБУ М73 не отвечает на Fast Init. ${diagHint}`);
    }

    // Сбрасываем зондирование суффикса только ПОСЛЕ успешного Fast Init (при выключенном зажигании не теряем турбо-режим)
    if (!preserveSuffix) {
      this.singleFrameSuffixSupported = null;
      this._2101SuffixVerified = false;
      this._useStableSuffixTiming = false;
      this._crRepeatSupported = null;
    }
    this._lastFastCmd = null;
    this._lastParsedProbe = null;

    // Отключаем заголовки (AT H0), если не активен режим AT H1 fallback, и переключаемся в турбо-режим
    const timing = this._getPollingTimingCmds();
    if (!this._headersFallbackActive) {
      await this.elm.send('AT H0');
    }
    await this.elm.send(timing.atCmd);
    await this.elm.send(timing.stCmd);
    this._busConfigDirty = false;

    // Проверяем живой отклик и сразу активируем турбо-суффикс 21011 до старта конвейера
    this.elm.log('info', 'Тестовый опрос кадра 21 01...');
    this._lastProbeRttMs = 0;
    const tProbe0 = performance.now();
    const testResp = await this._sendFastRead('2101');
    const baselineRttMs =
      this._lastProbeRttMs > 0 ? this._lastProbeRttMs : performance.now() - tProbe0;
    const probeCache = this._lastParsedProbe as ParsedProbeCache | null;
    const alreadyParsed = Boolean(
      probeCache && probeCache.cmd === '2101' && probeCache.raw === testResp
    );
    this._lastParsedProbe = null;
    if (!alreadyParsed && !this.parseFrame2101(testResp)) {
      throw new Error(`ЭБУ открыл сессию, но не отдает кадр 21 01: ${testResp}`);
    }

    // Если адаптер подтвердил суффикс 21011 на реальной шине (RTT >= 40 мс) — проверяем стабильный режим
    // AT AT 0 + AT ST 19 (~100 мс) только при дефолтных опциях связи
    if (
      !timing.customTiming &&
      !this._headersFallbackActive &&
      this.singleFrameSuffixSupported === true &&
      this._2101SuffixVerified &&
      baselineRttMs >= 40
    ) {
      await this._probeStableSuffixTiming(baselineRttMs);
    }

    this._lastFrame2101At = Date.now();
    this.isInitialized = true;
    this.elm.log('info', '>>> СВЯЗЬ С ЭБУ ИТЭЛМА М73 УСПЕШНО УСТАНОВЛЕНА И ПРОВЕРЕНА! <<<');
    return true;
  }

  async _rollbackStableSuffixTiming(): Promise<boolean> {
    this._useStableSuffixTiming = false;
    this._lastFastCmd = null;
    let rolledBack = false;
    try {
      const at2 = await this.elm.send('AT AT 2', 500);
      const st10 = await this.elm.send('AT ST 10', 500);
      rolledBack = this._isAtOk(at2) && this._isAtOk(st10);
    } catch {
      rolledBack = false;
    }
    if (!rolledBack) {
      this._busConfigDirty = true;
    }
    return rolledBack;
  }

  async _probeStableSuffixTiming(baselineRttMs: number): Promise<boolean> {
    if (!this.elm?.isConnected || this._isWebBgFrozen()) return false;
    try {
      const at0 = await this.elm.send('AT AT 0', 500);
      const st19 = await this.elm.send('AT ST 19', 500);
      if (!this._isAtOk(at0) || !this._isAtOk(st19)) {
        await this._rollbackStableSuffixTiming();
        return false;
      }
      const t0 = performance.now();
      const verifyResp = await this.elm.send('21011', 1000);
      const stableRttMs = performance.now() - t0;
      if (this.parseFrame2101(verifyResp) && stableRttMs <= baselineRttMs + 25) {
        this._useStableSuffixTiming = true;
        this._lastFastCmd = '21011';
        this.elm.log(
          'info',
          `Стабильный турбо-тайминг активирован: AT AT 0 + AT ST 19 (RTT ${Math.round(stableRttMs)}мс vs ${Math.round(baselineRttMs)}мс)`
        );
        return true;
      }
      await this._rollbackStableSuffixTiming();
      return false;
    } catch (e) {
      if (isBgHandoffError(e)) {
        this._useStableSuffixTiming = false;
        this._lastFastCmd = null;
        this._busConfigDirty = true;
        throw e;
      }
      await this._rollbackStableSuffixTiming();
      return false;
    }
  }

  /**
   * Штатное закрытие диагностической сессии KWP2000 (StopCommunication 0x82 -> 0xC2)
   */
  async stopSession(): Promise<boolean> {
    const wasInit = this.isInitialized;
    this.isInitialized = false;
    if (!wasInit || !this.elm?.isConnected) {
      this._regulatorBusActive = false;
      this._busConfigDirty = false;
      return false;
    }
    if (this._busConfigDirty || this._regulatorBusActive) {
      const restored = await this.restoreBusConfig();
      if (!restored) return false;
    }
    this.elm.log('info', 'Закрытие диагностической сессии KWP2000 (82)...');
    let closedOk = false;
    try {
      const resp = await this.elm.send('82', 400);
      closedOk = this.cleanRawHex(resp).includes('C2');
    } catch {
      closedOk = false;
    } finally {
      await sendFinalAtReset(this.elm, 500);
    }
    return closedOk;
  }

  /**
   * Валидация ответа адаптера на команду Fast Init (AT FI)
   */
  isFastInitResponseOk(resp: string | null | undefined): boolean {
    const clean = (resp || '').replace(/\s+/g, '').toUpperCase();
    if (!clean) return false;
    const hasError = /ERROR|NODATA|UNABLE|\?|CANBUS|BUSBUSY|FBERROR|DATAERROR/.test(clean);
    return (
      !hasError &&
      (clean.includes('C1') ||
        clean.includes('8110F1') ||
        clean.includes('BUSINIT:OK') ||
        clean.includes('OK'))
    );
  }

  override isPureObd2(): boolean {
    return false;
  }

  override isNativeKline(): boolean {
    return true;
  }

  override getKeepAliveCommand(): string {
    return '3E';
  }

  override getKlineReinitConfig(): { iiaCmd: string; initHeader: string } {
    return { iiaCmd: 'AT IIA 10', initHeader: 'AT SH 81 10 F1' };
  }

  /**
   * Проверка активности ЭБУ коротким запросом TesterPresent (3E) на сервисных вкладках
   * Отличает живой ответ ЭБУ (7E / 7F 3E) от текстового "NO DATA" адаптера при выключенном зажигании.
   */
  async checkEcuAlive(): Promise<boolean> {
    if (this._busConfigDirty || this._regulatorBusActive) {
      const restored = await this.restoreBusConfig();
      if (!restored) return false;
    }
    const resp = await sendWithBusyRetry(this.elm, '3E', 500, {
      reqSidHex: '3E',
      delayFn: (ms) => this.delay(ms)
    });
    await this._trackDesyncAndMaybeEnableHeaders(resp, '3E');
    const prepared = this._prepareResponseHex(resp);
    const clean = prepared ? prepared.hex : '';
    if (!clean || /NODATA|ERROR|UNABLE|\?|BUSINIT|BUSBUSY|FBERROR|DATAERROR|STOPPED/.test(clean)) {
      return false;
    }
    return clean.startsWith('7E') || clean.startsWith('7F3E');
  }

  /**
   * Сверхбыстрая отправка запроса кадра с автоматическим зондированием (Auto-Probe)
   * суффикса '1' (21011 / 21031) для мгновенного закрытия кадра (0 мс ожидания тишины)
   * и железной фиксацией на AT ST 10 (без искусственных замедлений и откатов на AT ST 20).
   */
  async _sendFastRead(baseCmd: '2101' | '2103'): Promise<string> {
    if (this._busConfigDirty || this._regulatorBusActive) {
      const restored = await this.restoreBusConfig();
      if (!restored) {
        throw new Error('Не удалось восстановить конфигурацию шины ELM327');
      }
    }
    // 1. Если поддержка суффикса '1' еще не проверена — тестируем с защитой от единичной помехи (до 2 попыток)
    if (this.singleFrameSuffixSupported === null) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const attemptStart = performance.now();
          const probeResp = await this.elm.send(`${baseCmd}1`, 1000);
          const attemptRtt = performance.now() - attemptStart;
          const cleanProbe = this.cleanRawHex(probeResp);
          const expectedHeader = `61${baseCmd.substring(2, 4)}`;
          const idx = this._findFrameHeaderIndex(cleanProbe, expectedHeader);
          const minHexLen = baseCmd === '2101' ? 130 : 34;
          const parsedOk =
            baseCmd === '2101'
              ? Boolean(this.parseFrame2101(probeResp, cleanProbe))
              : Boolean(this.parseFrame2103(probeResp, cleanProbe));
          if (idx !== -1 && cleanProbe.length - idx >= minHexLen && parsedOk) {
            this.singleFrameSuffixSupported = true;
            if (baseCmd === '2101') {
              this._2101SuffixVerified = true;
              this._lastProbeRttMs = attemptRtt;
            }
            this._lastParsedProbe = { cmd: baseCmd, raw: probeResp };
            this._lastFastCmd = `${baseCmd}1`;
            this.elm.log(
              'info',
              `Турбо-опрос активирован: адаптер поддерживает ${baseCmd}1 (закрытие кадра 0 мс)`
            );
            return probeResp;
          }
          // Если адаптер явно ответил '?' или 'ERROR' на 5-символьную команду — суффикс точно не поддерживается
          if (cleanProbe.includes('?') || cleanProbe.includes('ERROR')) {
            break;
          }
        } catch (e) {
          if (isBgHandoffError(e) || !this.elm || !this.elm.isConnected) {
            throw e;
          }
          // Ошибка или одиночный таймаут — повторяем ещё раз перед отключением суффикса
        }
      }
      this.singleFrameSuffixSupported = false;
      this.elm.log(
        'info',
        `Адаптер не поддерживает суффикс 1 в режиме AT AL, используется стандартный ${baseCmd}`
      );
    }

    const cmdToSend = this.singleFrameSuffixSupported ? `${baseCmd}1` : baseCmd;

    // Повтор идентичной команды 1-байтным <CR> на реальном Elm327BLE (экономит 5 байт UART/BLE),
    // только когда в очереди BLE нет других ожидающих команд и не включён режим фолбэка AT H1 / межкомандной паузы
    const canTryCr = Boolean(
      !this._headersFallbackActive &&
        this._getElmOptions().interCommandDelayMs === 0 &&
        this.singleFrameSuffixSupported !== null &&
        this._lastFastCmd === cmdToSend &&
        this.elm &&
        this.elm._lastWireCmd === cmdToSend &&
        !this.elm._queueDepth
    );
    if (canTryCr && this._crRepeatSupported === true) {
      return this.elm.send('', 1200);
    }
    if (canTryCr && this._crRepeatSupported === null) {
      try {
        const crResp = await this.elm.send('', 1000);
        const cleanCr = this.cleanRawHex(crResp);
        if (this.isRawFrameValidForPipeline(baseCmd, cleanCr, true)) {
          this._crRepeatSupported = true;
          this.elm.log('info', `Короткий повтор <CR> активирован для ${cmdToSend} (TX 1 байт)`);
          return crResp;
        }
      } catch (e) {
        if (isBgHandoffError(e) || !this.elm || !this.elm.isConnected) throw e;
      }
      this._crRepeatSupported = false;
      this._lastFastCmd = null;
    }

    this._lastFastCmd = cmdToSend;
    return sendWithBusyRetry(this.elm, cmdToSend, 1200, {
      reqSidHex: baseCmd.slice(0, 2),
      delayFn: (ms) => this.delay(ms)
    });
  }

  /**
   * Отправка сырого запроса кадра KWP2000 (2101 / 2103) в шину BLE/K-Line без ожидания парсинга.
   * Используется для конвейерного опроса (Request Pipelining v55.2): пока CPU iPhone парсит предыдущий кадр,
   * обновляет DOM/Canvas и пишет лог, адаптер ELM327 уже запрашивает следующий кадр у ЭБУ М73.
   */
  sendRawFrame(target = '2101'): Promise<string> {
    const baseCmd: '2101' | '2103' = target === '2103' ? '2103' : '2101';
    return this._sendFastRead(baseCmd);
  }

  cleanRawHex(rawStr: unknown): string {
    if (typeof rawStr !== 'string' || !rawStr) return '';
    // Однопроходная очистка пробелов/CR/LF/> + апперкейс без аллокации промежуточной строки
    const len = rawStr.length;
    let needsClean = false;
    for (let i = 0; i < len; i++) {
      const c = rawStr.charCodeAt(i);
      if (c <= 32 || c === 62 || (c >= 97 && c <= 122)) {
        needsClean = true;
        break;
      }
    }
    if (!needsClean) return rawStr;
    return rawStr.replace(/[\s\r\n>]/g, '').toUpperCase();
  }

  _hexToBytes(hex: string, startOffset: number, outBuf: Uint8Array): number {
    let byteCount = 0;
    const maxLen = outBuf.length;
    for (let i = startOffset; i + 1 < hex.length && byteCount < maxLen; i += 2) {
      const c1 = hex.charCodeAt(i);
      const c2 = hex.charCodeAt(i + 1);
      const n1 = c1 >= 48 && c1 <= 57 ? c1 - 48 : c1 >= 65 && c1 <= 70 ? c1 - 55 : -1;
      const n2 = c2 >= 48 && c2 <= 57 ? c2 - 48 : c2 >= 65 && c2 <= 70 ? c2 - 55 : -1;
      // Останавливаемся на первом не-hex символе: короткий битый пакет отсечётся проверкой byteLen < minLen,
      // а валидный кадр с текстовым хвостом адаптера (STOPPED и т.п.) не потеряется
      if (n1 === -1 || n2 === -1) break;
      outBuf[byteCount++] = (n1 << 4) | n2;
    }
    return byteCount;
  }

  _isPureHexSlice(str: string, start: number, len: number): boolean {
    const end = start + len;
    if (end > str.length) return false;
    for (let i = start; i < end; i++) {
      const c = str.charCodeAt(i);
      const isHex = (c >= 48 && c <= 57) || (c >= 65 && c <= 70);
      if (!isHex) return false;
    }
    return true;
  }

  /**
   * Быстрая проверка валидности сырого ответа кадра перед запуском конвейерного предзапроса (Request Pipelining v55.6).
   * Гарантирует, что предзапрос следующего кадра отправляется только тогда, когда ЭБУ ответил полным валидным пакетом.
   */
  isRawFrameValidForPipeline(target = '2101', rawOrCleanHex = '', preCleaned = false): boolean {
    if (
      this._headersFallbackActive ||
      this._getElmOptions().interCommandDelayMs > 0 ||
      this.singleFrameSuffixSupported === null ||
      !rawOrCleanHex ||
      typeof rawOrCleanHex !== 'string'
    ) {
      return false;
    }
    const clean = preCleaned ? rawOrCleanHex : this.cleanRawHex(rawOrCleanHex);
    if (target === '2103') {
      const idx = this._findFrameHeaderIndex(clean, '6103');
      return idx !== -1 && clean.length - idx >= 34 && this._isPureHexSlice(clean, idx, 34);
    }
    const idx = this._findFrameHeaderIndex(clean, '6101');
    return idx !== -1 && clean.length - idx >= 130 && this._isPureHexSlice(clean, idx, 130);
  }

  /**
   * Разбор и фиксация полученного сырого ответа кадра (2101 / 2103) с защитой от отключения турбо-суффикса единичной помехой.
   */
  async commitRawFrame(
    target = '2101',
    raw: string,
    preCleanedHex: string | null = null
  ): Promise<TelemetryData | null> {
    const justEnabledHeaders = await this._trackDesyncAndMaybeEnableHeaders(raw, '21');
    const effectivePreCleaned =
      this._headersFallbackActive || justEnabledHeaders ? null : preCleanedHex;

    if (target === '2103') {
      const alreadyParsedAdc =
        this._lastParsedProbe &&
        this._lastParsedProbe.cmd === '2103' &&
        this._lastParsedProbe.raw === raw;
      this._lastParsedProbe = null;
      if (alreadyParsedAdc || this.parseFrame2103(raw, effectivePreCleaned)) {
        this.latestData.timestamp = Date.now();
        return this.latestData;
      }
      // Сбрасываем кэш <CR>-повтора при любом битом/отклонённом ответе (например '?' после просадки ELM327)
      this._lastFastCmd = null;
      return null;
    }

    // По умолчанию — базовый скоростной Кадр 1 (21 01)
    let raw1 = raw;
    const alreadyParsed2101 =
      this._lastParsedProbe &&
      this._lastParsedProbe.cmd === '2101' &&
      this._lastParsedProbe.raw === raw1;
    this._lastParsedProbe = null;
    if (!alreadyParsed2101 && !this.parseFrame2101(raw1, effectivePreCleaned)) {
      // Если суффикс '1' был активирован на коротком кадре 2103, но полный 21011 ещё не подтверждён — откатываемся на 2101
      const clean1 = preCleanedHex || this.cleanRawHex(raw1);
      if (this.singleFrameSuffixSupported && !this._2101SuffixVerified && clean1.includes('6101')) {
        this.singleFrameSuffixSupported = false;
        this._useStableSuffixTiming = false;
        this._lastFastCmd = null;
        this.elm.log(
          'info',
          'Суффикс 1 обрезал длинный кадр 2101, переключение на стандартный 2101'
        );
        raw1 = await this.elm.send('2101', 1200);
        if (!this.parseFrame2101(raw1)) return null;
      } else {
        this._lastFastCmd = null;
        return null;
      }
    }

    if (this.singleFrameSuffixSupported) {
      this._2101SuffixVerified = true;
    }
    this.latestData.timestamp = Date.now();
    this._lastFrame2101At = Date.now();
    return this.latestData;
  }

  /**
   * ДИНАМИЧЕСКИЙ ОПРОС КАДРОВ (РАЗДЕЛЬНЫЙ ОПРОС 21 01 / 21 03)
   */
  async readConfiguredCycle(
    configOrFrame: string | M73CycleConfig = '2101'
  ): Promise<TelemetryData | null> {
    let target = '2101';
    if (typeof configOrFrame === 'string') {
      target = configOrFrame;
    } else if (configOrFrame && typeof configOrFrame === 'object') {
      target = configOrFrame.targetFrame || (configOrFrame.frame2 ? '2103' : '2101');
    }

    const raw = await this.sendRawFrame(target);
    return await this.commitRawFrame(target, raw);
  }

  async pollCycle(): Promise<TelemetryData | null> {
    return this.readConfiguredCycle('2101');
  }

  /**
   * Чтение мониторов готовности K-Line М73 / Bosch M7.9.7+ из байта 52 кадра `21 01`.
   * При отсутствии свежего кадра выполняет `pollCycle()`.
   */
  async readReadinessMonitors(): Promise<ReadinessResult> {
    const isFresh =
      this._lastFrame2101At > 0 && Date.now() - this._lastFrame2101At <= KLINE_READINESS_FRESH_MS;
    if (!isFresh) {
      const polled = await this.pollCycle();
      if (!polled) {
        throw new Error('ЭБУ М73 не ответил на запрос кадра 21 01 для чтения мониторов готовности');
      }
    }
    return buildKlineReadinessResult(this.latestData);
  }

  static parseSharedFrame2101(rawStr: string, target?: TelemetryData | null): TelemetryData | null {
    const parser = new ItelmaM73Protocol(null as unknown as ElmTransportLike);
    return parser.parseFrame2101(rawStr, null, {
      stateless: true,
      target: target || null
    });
  }

  /**
   * Разбор Кадра 1 (21 01, ответ 61 01) — Полная карта всех 72 параметров М73 / Bosch M7.9.7 / M7.9.7+
   * Безопасно поддерживает укороченные кадры Евро-2 (от 63 байт полезной нагрузки без ДК2/ДНД).
   */
  parseFrame2101(
    rawStr: string,
    preCleanedHex: string | null = null,
    options: M73ParseOptions | null = null
  ): TelemetryData | null {
    const prepared = this._prepareResponseHex(rawStr, preCleanedHex);
    if (!prepared) return null;
    const hex = prepared.hex;
    const idx = this._findFrameHeaderIndex(hex, '6101');
    if (idx === -1) return null;

    const stateless = Boolean(options?.stateless || options?.target);
    const bytes = stateless ? new Uint8Array(80) : this._frame2101Bytes;
    const byteLen = this._hexToBytes(hex, idx + 4, bytes);
    if (byteLen < 63) return null;
    const target: TelemetryData =
      options?.target || (stateless ? BaseProtocol.createEmptyData() : this.latestData);

    // 0: Количество ошибок DTC
    const dtcCount = bytes[0];
    // 1: Температура ОЖ при пуске (°C)
    const tempAtStart = _round1(bytes[1] * 0.75 - 48);
    // 2: Температура охлаждающей жидкости (°C)
    const temp = _round1(bytes[2] * 0.75 - 48);
    // 3: Температура впускного воздуха (°C)
    const intakeTemp = _round1(bytes[3] * 0.75 - 48);
    // 4: Напряжение бортовой сети (В)
    const voltage = _round2(bytes[4] * 0.073765);
    // 5: Скорость автомобиля (км/ч, шаг 1.25 км/ч по эталону М73 / OpenDiag)
    const speed = _round1(bytes[5] * 1.25);
    // 6: Положение дроссельной заслонки (%, делитель 256 по эталону М73 / OpenDiag)
    const throttle = _round2((bytes[6] * 100.0) / 256.0);
    // 7: Обороты коленвала (шаг 40 об/мин)
    const rpm = bytes[7] * 40;
    // 8-9: Массовый расход воздуха ДМРВ (кг/ч)
    const rawMaf = (bytes[8] << 8) | bytes[9];
    let maf = _round1(rawMaf / 10.0);
    if (rawMaf >= 0xff00 || rawMaf === 0xfffe || (rpm < 300 && maf > 100)) {
      maf = 0;
    }
    // 10: УОЗ (°ПКВ, знаковый)
    const b10 = bytes[10];
    const spark = _round2((b10 > 127 ? b10 - 256 : b10) * 0.75);
    // 11: Отскок УОЗ по детонации (°ПКВ)
    const b11 = bytes[11];
    const sparkRetard = _round2(0 - (b11 > 127 ? b11 - 256 : b11) * 0.75);

    // 12-13: Параметр нагрузки FRL (%)
    const frlLoad = _round2((((bytes[12] << 8) | bytes[13]) * 75.0) / 3200.0);
    // 14: Расчётная нагрузка (%)
    const calcLoad = _round1(bytes[14] * 0.75);
    // 15: Фактор высотной коррекции / барокоррекция (-)
    const altitudeFactor = _round3(bytes[15] / 64.0);

    // 16-17: Длительность впрыска форсунок (мс)
    const injTime = _round2(((bytes[16] << 8) | bytes[17]) / 75.0);
    // 18: Желаемые обороты холостого хода (об/мин)
    const idleTarget = bytes[18] * 10;
    // 19: Позиция шагового двигателя РХХ (шаги)
    const iacSteps = bytes[19];
    // 20-21: Желаемый расход воздуха на ХХ (кг/ч)
    const airTargetIdle = _round2(((bytes[20] << 8) | bytes[21]) / 640.0);
    // 22-23: Параметр адаптации регулировки ХХ (%)
    const w22 = (bytes[22] << 8) | bytes[23];
    const idleAdapt = _round2(((w22 > 32767 ? w22 - 65536 : w22) * 100.0) / 32768.0);

    // 24: Сигнал датчика кислорода ДК1 (В)
    const o2Volt = _round3(bytes[24] / 192.0 - 0.2);
    // 25-26: Текущий коэффициент коррекции времени впрыска (-)
    const lambdaCorr = _round3(((bytes[25] << 8) | bytes[26]) / 32768.0);
    // 27-28: Заданное значение лямбда (-)
    const targetLambda = _round3(((bytes[27] << 8) | bytes[28]) / 4096.0);
    // 29: Коэффициент продувки адсорбера (%)
    const purgeRate = _round1((bytes[29] * 100.0) / 256.0);

    // 30-31: Нормализованный уровень сигнала датчика детонации (В)
    const knockVolt = _round2((((bytes[30] << 8) | bytes[31]) * 10.0) / 512.0);
    // 32-33: Среднее значение неравномерности вращения коленвала (об/с²)
    const unbalanceRpm = _round1(((bytes[32] << 8) | bytes[33]) * 0.57554);
    // 34-35: Адаптация зубьев венца демпфера (об/с²)
    const w34 = (bytes[34] << 8) | bytes[35];
    const damperAdapt = _round1((w34 > 32767 ? w34 - 65536 : w34) * 0.57554);

    // 36-43: Счётчики пропусков воспламенения по цилиндрам, влияющих на токсичность (порядок в М73: 1, 3, 4, 2)
    const mis = target.misfires;
    mis.cyl1 = (bytes[36] << 8) | bytes[37];
    mis.cyl3 = (bytes[38] << 8) | bytes[39];
    mis.cyl4 = (bytes[40] << 8) | bytes[41];
    mis.cyl2 = (bytes[42] << 8) | bytes[43];
    // 44-45 (байт 46-47 полного кадра 61 01): Суммарный счётчик пропусков зажигания, влияющих на нейтрализатор
    const totalMis = (bytes[44] << 8) | bytes[45];
    mis.total = totalMis;
    mis.cycle = totalMis; // синоним для обратной совместимости
    mis.cylSum = mis.cyl1 + mis.cyl2 + mis.cyl3 + mis.cyl4;

    // 46-47 (байты 48-49 пакета 61 01): Время с момента последнего сброса контроллера
    const w46 = (bytes[46] << 8) | bytes[47];
    const timeSinceResetHours = _round1(w46 / 10.0);
    const timeSinceReset = Math.round(w46 * 6);
    // 48-49: Контрольная сумма ЭБУ
    const ecuChecksum = (bytes[48] << 8) | bytes[49];
    // 50-51: Часовой расход топлива (л/ч)
    const fuelRate = _round2(((bytes[50] << 8) | bytes[51]) * 0.00215);

    // 52: Флаги завершения тестов OBD-II (обновление на месте без аллокации нового объекта)
    const b52 = bytes[52];
    const rd = target.readiness;
    rd.cat = (b52 & 0x01) !== 0;
    rd.purge = (b52 & 0x04) !== 0;
    rd.o2 = (b52 & 0x20) !== 0;
    rd.o2Heater = (b52 & 0x40) !== 0;

    // 53-54: Потребность в моменте для регулирования ХХ: I-часть (%)
    const w53 = (bytes[53] << 8) | bytes[54];
    const idleTorqueI = _round2(((w53 > 32767 ? w53 - 65536 : w53) * 100.0) / 32768.0);
    // 55-56: Потребность в моменте для регулирования ХХ: PD-часть (%)
    const w55 = (bytes[55] << 8) | bytes[56];
    const idleTorquePD = _round2(((w55 > 32767 ? w55 - 65536 : w55) * 100.0) / 32768.0);
    // 57-58: Мультипликативная составляющая коррекции смеси FR / FRA2 (-)
    const multAdapt = _round3(((bytes[57] << 8) | bytes[58]) / 32768.0);
    // 59-60: Аддитивная составляющая коррекции смеси самообучением (TRA, %)
    const w59 = (bytes[59] << 8) | bytes[60];
    const addAdapt = _round2(((w59 > 32767 ? w59 - 65536 : w59) * 3.0) / 64.0);

    // 62, 63, 64: Битовые флаги состояния (обновление на месте без аллокации нового объекта)
    const b62 = bytes[62];
    const b63 = byteLen > 63 ? bytes[63] : 0;
    const b64 = byteLen > 64 ? bytes[64] : 0;
    const flags = target.flags;
    flags.idle = (b62 & 0x01) !== 0;
    flags.fullLoad = (b62 & 0x02) !== 0;
    flags.acRequest = (b62 & 0x04) !== 0;
    flags.acAllowed = (b62 & 0x08) !== 0;
    flags.fuelPump = (b62 & 0x10) !== 0;
    flags.fan1 = (b62 & 0x20) !== 0;
    flags.fan2 = (b62 & 0x40) !== 0;
    flags.mil = (b62 & 0x80) !== 0;

    flags.knock = (b63 & 0x01) !== 0;
    flags.chassis = (b63 & 0x02) !== 0;
    flags.startChar = (b63 & 0x04) !== 0;
    flags.lambda = (b63 & 0x08) !== 0;
    flags.fuelCut = (b63 & 0x10) !== 0;
    flags.o2Ready = (b63 & 0x20) !== 0;
    flags.baseAdapt = (b63 & 0x40) !== 0;
    flags.purgeActive = (b63 & 0x80) !== 0;

    flags.misfirePaused = (b64 & 0x01) !== 0;
    flags.roughRoadFlag = (b64 & 0x02) !== 0;
    flags.o2_2_loop = (b64 & 0x04) !== 0;
    flags.o2_2_ready = (b64 & 0x08) !== 0;

    // 65: Обороты двигателя на холостом ходу (об/мин)
    const idleRpm = byteLen > 65 ? bytes[65] * 10 : 0;
    // 66: Сигнал датчика кислорода ДК2 после нейтрализатора (В) — отсутствует на Евро-2
    const o2Volt2 = byteLen > 66 ? _round3(bytes[66] / 192.0 - 0.2) : 0;
    // 67: Период сигнала ДК1 до нейтрализатора (с)
    const o2Period = byteLen > 67 ? _round2(bytes[67] / 25.0) : 0;
    // 68: Интегральная часть задержки ОС по второму датчику (с)
    const b68 = byteLen > 68 ? bytes[68] : 0;
    const o2_2_integralDelay = byteLen > 68 ? _round2((b68 > 127 ? b68 - 256 : b68) / 100.0) : 0;
    // 69: Корректированное среднее значение амплитуды ДК2 (-)
    const b69 = byteLen > 69 ? bytes[69] : 0;
    const o2_2_amplitude = byteLen > 69 ? _round3((b69 > 127 ? b69 - 256 : b69) / 256.0) : 0;
    // 70-71: Сигнал датчика неровной дороги ДНД (ускорение в g)
    const roughRoad =
      byteLen > 71 ? _round3((((bytes[70] << 8) | bytes[71]) * 6.25) / 32768.0 - 6.25) : 0;

    // Расчетные величины (расчёт по ДМРВ для бензинового ДВС ВАЗ)
    const cycleAir = rpm > 100 && maf > 0 ? _round1((maf * 8333.33) / rpm) : 0.0;
    const dutyCycle =
      rpm > 100 && injTime > 0 ? _round1(Math.min(100, Math.max(0, (injTime * rpm) / 1200))) : 0.0;
    const rawPower = maf / 3.49;
    const enginePower = maf > 0 ? _round2(rawPower) : 0.0;
    const engineTorque = rpm > 200 && maf > 0 ? _round2((rawPower * 7016.0) / rpm) : 0.0;

    // Запись в целевой объект (latestData или stateless-копия для crash recovery)
    target.dtcCount = dtcCount;
    target.tempAtStart = tempAtStart;
    target.temp = temp;
    target.intakeTemp = intakeTemp;
    target.voltage = voltage;
    target.speed = speed;
    target.throttle = throttle;
    target.rpm = rpm;
    target.maf = maf;
    target.spark = spark;
    target.sparkRetard = sparkRetard;

    target.frlLoad = frlLoad;
    target.calcLoad = calcLoad;
    target.altitudeFactor = altitudeFactor;
    target.cycleAir = cycleAir;
    target.airTargetIdle = airTargetIdle;

    target.injTime = injTime;
    target.dutyCycle = dutyCycle;
    target.fuelRate = fuelRate;
    target.lambdaCorr = lambdaCorr;
    target.targetLambda = targetLambda;
    target.purgeRate = purgeRate;
    target.multAdapt = multAdapt;
    target.addAdapt = addAdapt;

    target.idleTarget = idleTarget;
    target.iacSteps = iacSteps;
    target.idleAdapt = idleAdapt;
    target.idleTorqueI = idleTorqueI;
    target.idleTorquePD = idleTorquePD;
    target.idleRpm = idleRpm;

    target.o2Volt = o2Volt;
    target.o2Volt2 = o2Volt2;
    target.o2Period = o2Period;
    target.o2_2_integralDelay = o2_2_integralDelay;
    target.o2_2_amplitude = o2_2_amplitude;

    target.knockVolt = knockVolt;
    target.unbalanceRpm = unbalanceRpm;
    target.damperAdapt = damperAdapt;
    target.roughRoad = roughRoad;
    target.enginePower = enginePower;
    target.engineTorque = engineTorque;

    target.timeSinceReset = timeSinceReset;
    target.timeSinceResetHours = timeSinceResetHours;
    target.ecuChecksum = ecuChecksum;
    target.flags = flags;

    return target;
  }

  /**
   * Разбор Кадра АЦП (в М73 это 21 03, ответ 61 03)
   * Калибровка каналов АЦП ЭБУ Итэлма / Автэл М73 (KWP2000)
   */
  parseFrame2103(rawStr: string, preCleanedHex: string | null = null): TelemetryData | null {
    const prepared = this._prepareResponseHex(rawStr, preCleanedHex);
    if (!prepared) return null;
    const hex = prepared.hex;
    const idx = this._findFrameHeaderIndex(hex, '6103');
    if (idx === -1) return null;

    // Срез байтов, начиная с заголовка 61 03 (байт 0 = 0x61, байт 1 = 0x03)
    const bytes = this._frame2103Bytes;
    const byteLen = this._hexToBytes(hex, idx, bytes);
    if (byteLen < 17) return null;

    // Карта каналов АЦП ЭБУ М73 (кадр 61 03):
    // Байты 2-3 (u16BE): Напряжение бортовой сети (В)
    const adc = this.latestData.adc;
    adc.volt = _round2(((bytes[2] << 8) | bytes[3]) * 0.0176);

    // Байт 4 (u8): ДТОЖ (В) -> (raw * 10.0) / 512.0
    adc.temp = _round3((bytes[4] * 10.0) / 512.0);

    // Байты 5-6 (u16BE): ДМРВ — Датчик массового расхода воздуха (В) -> (raw * 1.25) / 256.0
    adc.maf = _round3((((bytes[5] << 8) | bytes[6]) * 1.25) / 256.0);

    // Байты 7-8 (u16BE): ДПДЗ — Датчик положения дроссельной заслонки (В) -> (raw * 1.25) / 16384.0
    adc.tps = _round3((((bytes[7] << 8) | bytes[8]) * 1.25) / 16384.0);

    // Байты 9-10 (u16BE): ДК1 — Управляющий лямбда-зонд до нейтрализатора (В) -> (raw * 1.25) / 256.0
    adc.o2 = _round3((((bytes[9] << 8) | bytes[10]) * 1.25) / 256.0);

    // Байт 11 (u8): ДТВ — Датчик температуры впускного воздуха (В) -> (raw * 10.0) / 512.0
    adc.airTemp = _round3((bytes[11] * 10.0) / 512.0);

    // Байты 12-13 (u16BE): ДК2 — Диагностический зонд после нейтрализатора (В) -> (raw * 1.25) / 256.0
    adc.o2_2 = _round3((((bytes[12] << 8) | bytes[13]) * 1.25) / 256.0);

    // Байты 14-15 (u16BE): Сопротивление нагревателя ДК1 (Ом) -> raw * 2
    adc.o2Resist1 = byteLen >= 16 ? ((bytes[14] << 8) | bytes[15]) * 2 : null;

    // Байт 16 (u8): Сигнал датчика неровной дороги ДНД
    adc.roughRoad = _round3((bytes[16] * 10.0) / 512.0);
    adc.roughRoadG = _round3((bytes[16] * 6.25) / 128.0 - 6.25);

    // Байты 17-18 (u16BE): Напряжение клапана продувки адсорбера (В) -> (raw * 1.25) / 256.0
    adc.valvePurge =
      byteLen >= 19 ? _round3((((bytes[17] << 8) | bytes[18]) * 1.25) / 256.0) : null;

    // Байты 19-20 (u16BE): Сопротивление нагревателя ДК2 (Ом) -> raw * 2
    adc.o2Resist2 = byteLen >= 21 ? ((bytes[19] << 8) | bytes[20]) * 2 : null;

    return this.latestData;
  }

  _decodeAsciiField(bytes: Uint8Array, start: number, length: number): string {
    let out = '';
    const end = Math.min(bytes.length, start + length);
    for (let i = start; i < end; i++) {
      out += decodeMacCyrillicByte(bytes[i]);
    }
    return out.trim();
  }

  /**
   * Разбор кадра сервисных записей / регистратора М73 (21 05, ответ 61 05).
   * Содержит паспортные поля (VIN, ДВС, прошивка, дата) и накопленные счётчики «чёрного ящика» (Little-Endian).
   */
  parseFrame2105(rawStr: string, preCleanedHex: string | null = null): Recorder2105Data | null {
    const prepared = this._prepareResponseHex(rawStr, preCleanedHex);
    if (!prepared) return null;
    const hex = prepared.hex;
    const idx = this._findFrameHeaderIndex(hex, '6105');
    if (idx === -1) return null;

    const bytes = new Uint8Array(96);
    const byteLen = this._hexToBytes(hex, idx, bytes);
    const recorder = parseRecorder2105Bytes(bytes, byteLen);
    if (!recorder) return null;

    this.latestRecorder = recorder;
    return recorder;
  }

  /**
   * Чтение регистратора / паспорта ЭБУ М73 (KWP2000 21 05) с безопасным восстановлением шины.
   */
  async readRecorder2105(): Promise<Recorder2105Data> {
    this.elm.log('info', 'Чтение паспорта и регистратора ЭБУ М73 (21 05)...');
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 60', 500).catch(() => {});
      await this.elm.send('AT SH 81 10 F1', 500);
      const raw = await this.elm.send('2105', 2500);
      const { hadPending78, hex } = this._cleanServiceResp(raw, '21');
      if (!hex && hadPending78) {
        throw new Error('ЭБУ не успел отдать регистратор 21 05 (7F 21 78). Повторите запрос.');
      }
      if (/NODATA|ERROR|UNABLE|\?/.test(hex)) {
        throw new Error(
          'ЭБУ не ответил на запрос 21 05 (возможно, регистратор не поддерживается прошивкой)'
        );
      }
      if (!hex.startsWith('6105') && (hex.startsWith('7F') || hex.includes('7F21'))) {
        throw new Error(
          `Прошивка ЭБУ отклонила запрос регистратора 21 05 (${hex.substring(0, 6)})`
        );
      }
      const parsed = this.parseFrame2105(raw, hex);
      if (!parsed) {
        throw new Error(`Некорректный формат кадра 61 05: ${hex.substring(0, 24) || 'пусто'}`);
      }
      return parsed;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async _readKwpIdentRawPayload(cmdHex: string, timeoutMs = 1200): Promise<string> {
    const up = cmdHex.toUpperCase();
    const reqSid = up.slice(0, 2);
    const subHex = up.slice(2, 4);
    const posSid = reqSid === '1A' ? '5A' : reqSid === '21' ? '61' : '';
    if (!posSid || !subHex) return '';
    const expectedHeader = `${posSid}${subHex}`;
    const raw = await this.elm.send(up, timeoutMs).catch(() => '');
    const { hex } = this._cleanServiceResp(raw, reqSid);
    if (!hex || /NODATA|ERROR|UNABLE|\?/.test(hex)) return '';
    if (hex.startsWith('7F') || hex.includes(`7F${reqSid}`)) return '';
    const idx = this._findFrameHeaderIndex(hex, expectedHeader);
    if (idx === -1) return '';
    const payloadHex = hex.slice(idx + 4);
    return payloadHex.length >= 2 ? payloadHex : '';
  }

  async _readKwpIdentField(cmdHex: string, rawHex = false, timeoutMs = 1000): Promise<string> {
    const payloadHex = await this._readKwpIdentRawPayload(cmdHex, timeoutMs);
    if (!payloadHex) return '';
    if (rawHex) {
      return decodeHexRawSlice(payloadHex, 0, payloadHex.length);
    }
    return decodeHexAsciiSlice(payloadHex, 0, payloadHex.length);
  }

  async _readKwpPassportBundle(): Promise<{
    ascii80: string;
    passport?: Kwp1A80Passport;
    ident9A: string;
    ident94: string;
  }> {
    if (!this.elm?.isConnected) {
      return { ascii80: '', ident9A: '', ident94: '' };
    }
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});
      await this.elm.send('AT SH 81 10 F1', 500).catch(() => {});

      const payload80 = await this._readKwpIdentRawPayload('1A80', 1200);
      const parsed80 = payload80 ? parseKwp1A80Payload(payload80) : { ascii: '' };
      const merged: Kwp1A80Passport = { ...(parsed80.passport || {}) };
      const isFullM73 = parsed80.layout === 'm73';

      const identFields: ReadonlyArray<{
        cmd: string;
        key: keyof Kwp1A80Passport;
        always?: boolean;
        rawHex?: boolean;
      }> = [
        { cmd: '1A90', key: 'vehicleModel' },
        { cmd: '1A91', key: 'hardwareId' },
        { cmd: '1A92', key: 'supplierCode' },
        { cmd: '1A94', key: 'softwareCode' },
        { cmd: '1A97', key: 'engineType' },
        { cmd: '1A98', key: 'sparePartCode', always: true },
        { cmd: '1A99', key: 'programDate' },
        { cmd: '1A9A', key: 'diagDataId' },
        { cmd: '21A0', key: 'immoRecord', always: true, rawHex: true },
        { cmd: '21A1', key: 'bodySerial', always: true },
        { cmd: '21A2', key: 'engineSerial', always: true },
        { cmd: '21A3', key: 'manufactureDate', always: true }
      ];

      let ident9A = '';
      let ident94 = '';
      for (const item of identFields) {
        if (!item.always && isFullM73 && merged[item.key]) {
          continue;
        }
        const val = await this._readKwpIdentField(item.cmd, Boolean(item.rawHex), 900);
        if (val) {
          merged[item.key] = val;
          if (item.cmd === '1A9A') ident9A = val;
          if (item.cmd === '1A94') ident94 = val;
        }
      }

      const hasAny = Object.values(merged).some(Boolean);
      return {
        ascii80: parsed80.ascii,
        passport: hasAny ? merged : undefined,
        ident9A,
        ident94
      };
    } catch {
      return { ascii80: '', ident9A: '', ident94: '' };
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Унифицированный паспорт ЭБУ (совместим с контрактом BaseProtocol).
   * Читает регистратор `21 05` и полный паспорт KWP2000 по схеме OpenDiag `i9`
   * (`1A 80`, поштучные `1A 90..9A` и сервисные `21 A0..A3`).
   */
  async readEcuInfo(): Promise<EcuInfo> {
    let rec: Recorder2105Data | undefined;
    let recErr: unknown = null;
    try {
      rec = await this.readRecorder2105();
    } catch (err) {
      if (!this.elm?.isConnected) throw err;
      recErr = err;
      this.elm.log(
        'warn',
        `Регистратор 21 05 недоступен (${getErrorMessage(err)}), переход к идентификации KWP2000 (1A 80 / 1A 90..9A / 21 A0..A3)...`
      );
    }

    const bundle = await this._readKwpPassportBundle();
    const ident80 = bundle.ascii80;
    let passport1A80 = bundle.passport;

    if (!rec && !ident80 && !passport1A80) {
      throw recErr instanceof Error ? recErr : new Error(getErrorMessage(recErr));
    }

    const recVinIsReal = looksLikeVin(rec?.vin);
    if (!passport1A80?.vehicleModel && rec?.vin && !recVinIsReal) {
      passport1A80 = { ...(passport1A80 || {}), vehicleModel: rec.vin };
    }

    const hardwareId = passport1A80?.hardwareId || undefined;
    const fwFrom80Match = ident80.match(
      /\b([IA]3\w{4,6}|B1\w{4,6}|22Y[BC]\w{3,5}|[IA]2\w{4,6})\b/i
    );
    const fwId =
      bundle.ident9A ||
      passport1A80?.softwareVersion ||
      passport1A80?.diagDataId ||
      bundle.ident94 ||
      passport1A80?.softwareCode ||
      (fwFrom80Match ? fwFrom80Match[1] : '') ||
      rec?.firmwareId ||
      (!rec ? ident80 : '') ||
      '';
    const calibrationId = fwId || '—';

    const ecuMeta =
      identifyEcuFirmware({
        softwareId: calibrationId !== '—' ? calibrationId : undefined,
        hardwareId: hardwareId || (!rec && ident80 ? ident80 : undefined),
        busHint: 'KLINE'
      }) || undefined;

    const vin = passport1A80?.bodySerial || (recVinIsReal ? rec?.vin : '') || '—';
    const engineCode = passport1A80?.engineType || rec?.engineCode || '—';
    const programDate = passport1A80?.programDate || rec?.programDate || '—';
    const ecuName =
      ecuMeta?.name ||
      (!rec && ident80 && ident80 !== calibrationId ? ident80 : 'Итэлма / Автэл М73');

    return {
      protocol: this.protocolName,
      bus: 'KWP2000 Fast Init (ISO 14230-4, 10400 бод)',
      vin,
      calibrationId,
      hardwareId,
      ecuName,
      ecuMeta,
      engineCode,
      programDate,
      passport1A80,
      recorder: rec,
      adapter: this.elm?.state ? this.elm.state.getSummary() : null
    };
  }

  /**
   * Удаляет промежуточные кадры ожидания KWP2000 NRC 0x78 (ResponsePending: 7F <SID> 78)
   * перед разбором итогового ответа ЭБУ.
   */
  _stripPending78(hex: string, sidHex = ''): string {
    if (!hex) return '';
    const sid = String(sidHex || '').toUpperCase();
    // Вырезаем только ведущие кадры 7F <SID> 78, чтобы не повредить совпадение байтов внутри полезной нагрузки (например, 58 ...)
    const re = sid ? new RegExp(`^(?:7F${sid}78)+`) : /^(?:7F[0-9A-F]{2}78)+/;
    return hex.replace(re, '');
  }

  /**
   * ЧТЕНИЕ ОШИБОК ЭБУ (DTC)
   * KWP2000 Service 0x18: 18 00 FF 00 (ответ 58 [count] [DTC1] [Status1] ...)
   */
  async readDtcCodes(): Promise<DtcCode[]> {
    this.elm.log('info', 'Запрос кодов неисправностей DTC (18 00 FF 00)...');
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      // Отключаем агрессивное сжатие окна AT AT 2 на время сервисного чтения (чистые 256 мс AT ST 40)
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});
      await this.elm.send('AT SH 84 10 F1', 500);
      const cleanDtcResp = (r: string) => {
        if (this._headersFallbackActive) {
          const parsed = parseKwpFrame(r);
          if (!parsed.ok) {
            return { hadPending78: false, hex: 'DATAERROR', dataErrorRejected: true };
          }
          const cleaned = parsed.payloadHex;
          return {
            hadPending78: /^7F1878/.test(cleaned),
            hex: this._stripPending78(cleaned, '18'),
            dataErrorRejected: false
          };
        }
        const { text: stripped, hadDataError } = stripDataErrorTail(r);
        if (hadDataError && looksLikeKwpHeaderedFrame(r)) {
          const parsed = parseKwpFrame(r);
          if (!parsed.ok) {
            return { hadPending78: false, hex: 'DATAERROR', dataErrorRejected: true };
          }
          const cleaned = parsed.payloadHex;
          return {
            hadPending78: /^7F1878/.test(cleaned),
            hex: this._stripPending78(cleaned, '18'),
            dataErrorRejected: false
          };
        }
        const cleaned = (stripped || '')
          .replace(/[\s\r\n>]/g, '')
          .toUpperCase()
          .replace(/SEARCHING\.+/g, '')
          .replace(/BUSINIT:?\.*OK/g, '');
        return {
          hadPending78: /^7F1878/.test(cleaned),
          hex: this._stripPending78(cleaned, '18'),
          dataErrorRejected: false
        };
      };

      let raw = await this.elm.send('1800FF00', 2500);
      await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
      let { hadPending78, hex, dataErrorRejected } = cleanDtcResp(raw);

      // Мягкий автоповтор при STOPPED: пауза 200 мс и повтор запроса
      if (hasStoppedToken(raw) && this.elm?.isConnected) {
        this.elm.log('warn', 'Адаптер вернул STOPPED на запрос DTC, мягкий повтор через 200мс...');
        await this.delay(200);
        if (this.elm?.isConnected) {
          raw = await this.elm.send('1800FF00', 2500);
          await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
          ({ hadPending78, hex, dataErrorRejected } = cleanDtcResp(raw));
        }
      }

      // Мягкий автоповтор при разовом NO DATA или незавершённом 7F 18 78 с расширенным окном AT ST 60 (~384 мс)
      if ((hex === 'NODATA' || (!hex && hadPending78)) && this.elm && this.elm.isConnected) {
        this.elm.log(
          'warn',
          'Нет ответа ЭБУ на запрос DTC (NO DATA), повтор с расширенным окном AT ST 60...'
        );
        await this.delay(120);
        if (this.elm?.isConnected) {
          await this.elm.send('AT ST 60', 500).catch(() => {});
          raw = await this.elm.send('1800FF00', 2500);
          await this._trackDesyncAndMaybeEnableHeaders(raw, '18');
          ({ hadPending78, hex, dataErrorRejected } = cleanDtcResp(raw));
        }
      }

      const dtcList: DtcCode[] = [];

      if (dataErrorRejected) {
        throw new Error(
          'Повреждённый ответ ЭБУ на запрос ошибок (<DATA ERROR / неверная контрольная сумма). Повторите чтение.'
        );
      }
      if (!hex && hadPending78) {
        throw new Error(
          'ЭБУ не успел завершить чтение ошибок (7F 18 78 ResponsePending). Повторите запрос.'
        );
      }
      if (/NODATA|ERROR|UNABLE|\?|STOPPED/.test(hex))
        throw new Error('ЭБУ не ответил на запрос ошибок');
      if (!hex.startsWith('58')) {
        if (hex.startsWith('7F') || hex.includes('7F18')) {
          throw new Error(
            `ЭБУ отклонил запрос чтения ошибок (отрицательный ответ ${hex.substring(0, 6)})`
          );
        }
        throw new Error(`Некорректный ответ ЭБУ: ${hex || 'пусто'}`);
      }

      const payload = hex.substring(2);
      if (payload.length < 2) {
        throw new Error('Неполный ответ ЭБУ на запрос ошибок (отсутствует счётчик DTC)');
      }

      const countHex = payload.substring(0, 2);
      if (!/^[0-9A-F]{2}$/.test(countHex)) {
        throw new Error(`Повреждённый счётчик DTC в ответе ЭБУ: ${countHex}`);
      }
      const count = Number.parseInt(countHex, 16);
      if (count === 0) return dtcList;

      const expectedHexLen = 2 + count * 6;
      if (payload.length < expectedHexLen) {
        const gotRecords = Math.max(0, Math.floor((payload.length - 2) / 6));
        throw new Error(
          `Неполный ответ ЭБУ на запрос ошибок: получено ${gotRecords} из ${count} записей. Повторите чтение.`
        );
      }

      let zeroRecords = 0;
      for (let i = 2; i + 6 <= payload.length && dtcList.length + zeroRecords < count; i += 6) {
        const recHex = payload.substring(i, i + 6);
        if (!/^[0-9A-F]{6}$/.test(recHex)) {
          throw new Error(`Повреждённая запись DTC в ответе ЭБУ (${recHex}). Повторите чтение.`);
        }
        const b1 = Number.parseInt(recHex.substring(0, 2), 16);
        const b2 = Number.parseInt(recHex.substring(2, 4), 16);
        const statusByte = Number.parseInt(recHex.substring(4, 6), 16);
        if (b1 === 0 && b2 === 0) {
          zeroRecords++;
          continue;
        }

        const codeStr = this._formatDtcCode(b1, b2);
        let desc = ItelmaM73Protocol.DTC_DICTIONARY[codeStr];
        if (!desc) {
          const { lookupDtc } = await import('../dtc-catalog');
          desc = lookupDtc(codeStr, { system: 'engine', brand: 'vaz' });
        }
        // ISO 14230-3 statusOfDTC (биты 6-5): 01 (0x20) = только сохранённая, 10/11 (бит 6 = 0x40) = текущая (активная)
        const isActive = (statusByte & 0x40) !== 0;
        const statusText = isActive ? 'Текущая' : 'Сохранённая';
        dtcList.push({ code: codeStr, desc, statusByte, isActive, statusText });
      }

      if (count > 0 && dtcList.length === 0) {
        throw new Error(
          `ЭБУ сообщил о наличии ошибок (${count}), но коды не декодировались. Повторите чтение.`
        );
      }

      if (dtcList.length > 0) {
        const summary = dtcList
          .map(
            (d) =>
              `${d.code}(0x${d.statusByte.toString(16).toUpperCase().padStart(2, '0')} ${d.statusText})`
          )
          .join(', ');
        this.elm.log('info', `Найдено DTC (${dtcList.length}): ${summary}`);
      }

      return dtcList;
    } finally {
      await this.restoreBusConfig();
    }
  }

  _formatDtcCode(b1: number, b2: number): string {
    const typeChar = ['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03];
    const d1 = (b1 >> 4) & 0x03;
    const d2 = b1 & 0x0f;
    const d3 = (b2 >> 4) & 0x0f;
    const d4 = b2 & 0x0f;
    return `${typeChar}${d1}${d2.toString(16)}${d3.toString(16)}${d4.toString(16)}`.toUpperCase();
  }

  async clearDtcCodes(): Promise<boolean> {
    this.elm.log('info', 'Сброс ошибок ЭБУ (14 FF 00)...');
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      // Стирание EEPROM может предваряться 7F 14 78 (ResponsePending) и занимать > 256 мс —
      // выключаем AT AT 2 (AT AT 0) и ставим AT ST FF (~1020 мс), чтобы ELM327 реально выдержал полное окно до 54 FF
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST FF', 500).catch(() => {});
      await this.elm.send('AT SH 83 10 F1', 500);
      const rawResp = await this.elm.send('14FF00', 3500);
      const { hadPending78, hex: resp } = this._cleanServiceResp(rawResp, '14');
      if (resp.startsWith('54') || resp.includes('54FF') || resp.includes('5400')) return true;
      if (!resp && hadPending78) {
        throw new Error(
          'ЭБУ сообщил об ожидании стирания EEPROM (7F 14 78), но финальный ответ не успел прийти — считайте ошибки повторно'
        );
      }
      if (resp.startsWith('7F') || resp.includes('7F14')) {
        // OpenDiag s3.java / g4.java: часть K-Line прошивок принимает `14 00 00` вместо `14 FF 00`
        const fallbackRaw = await this.elm.send('140000', 3500).catch(() => '');
        const fb = this._cleanServiceResp(fallbackRaw, '14');
        if (fb.hex.startsWith('54') || fb.hex.includes('5400')) return true;
        return false;
      }
      if (!resp || /NODATA|ERROR|UNABLE|\?/.test(resp)) {
        throw new Error('Нет ответа от ЭБУ на команду сброса ошибок (проверьте зажигание)');
      }
      throw new Error(`Некорректный ответ ЭБУ на сброс ошибок: ${resp}`);
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Справочник 14 дискретных исполнительных механизмов ЭБУ Итэлма М73 (KWP2000 IOControl 0x30)
   */
  static get ACTUATOR_MAP(): Record<string, ActuatorDef> {
    if (!ItelmaM73Protocol._ACTUATOR_MAP) {
      ItelmaM73Protocol._ACTUATOR_MAP = {
        // Реле и индикация
        pump_on: { id: '09', duration: 3000, name: 'Реле бензонасоса' },
        fan1_on: { id: '0A', duration: 4000, name: 'Вентилятор охлаждения 1 (низкая ск.)' },
        fan2_on: { id: '0D', duration: 4000, name: 'Вентилятор охлаждения 2 (высокая ск.)' },
        ac_on: { id: '0B', duration: 3500, name: 'Реле кондиционера' },
        mil_test: { id: '0C', duration: 3500, name: 'Лампа Check Engine (MIL)' },
        starter_on: { id: '0E', duration: 2500, name: 'Реле блокировки стартера' },

        // Топливные форсунки
        inj1_test: { id: '01', duration: 2500, name: 'Форсунка цилиндра 1' },
        inj2_test: { id: '02', duration: 2500, name: 'Форсунка цилиндра 2' },
        inj3_test: { id: '03', duration: 2500, name: 'Форсунка цилиндра 3' },
        inj4_test: { id: '04', duration: 2500, name: 'Форсунка цилиндра 4' },

        // Катушки зажигания (индивидуальные ИКЗ на 16V; на 8V каналы 05 и 07 управляют сдвоенными катушками 1–4 и 2–3)
        coil1_test: { id: '05', duration: 2500, name: 'Катушка 1 (кат. 1–4 на 8V)' },
        coil2_test: { id: '06', duration: 2500, name: 'Катушка зажигания цилиндра 2' },
        coil3_test: { id: '07', duration: 2500, name: 'Катушка 3 (кат. 2–3 на 8V)' },
        coil4_test: { id: '08', duration: 2500, name: 'Катушка зажигания цилиндра 4' }
      };
    }
    return ItelmaM73Protocol._ACTUATOR_MAP;
  }

  async _delayInterruptibleActuator(totalMs: number): Promise<void> {
    let remaining = totalMs;
    while (remaining > 0) {
      if (this._abortActuatorTest || !this.elm || !this.elm.isConnected) return;
      const step = Math.min(50, remaining);
      await this.delay(step);
      remaining -= step;
    }
  }

  /**
   * Выполнение теста дискретного исполнительного механизма (дискретное управление IOControl 30 <ID> 06 FF/00)
   * Последовательность KWP2000:
   *  1) AT SH 83 10 F1 -> 30 <ID> 01 (вход в режим управления ИМ / проверка статуса)
   *  2) AT SH 84 10 F1 -> 30 <ID> 06 FF (принудительное включение механизма)
   *  3) Удержание в течение duration мс с опросом 30 <ID> 01 каждые 650 мс
   *  4) AT SH 84 10 F1 -> 30 <ID> 06 00 (выключение) и AT SH 83 10 F1 -> 30 <ID> 00 (возврат ЭБУ)
   */
  async runActuatorTest(
    testType: string,
    options: M73ActuatorRunOptions | null = null
  ): Promise<boolean> {
    const target = ItelmaM73Protocol.ACTUATOR_MAP[testType];
    if (!target) throw new Error(`Неизвестный тест механизма: ${testType}`);
    const holdDurationMs =
      typeof options?.durationMs === 'number' && options.durationMs > 0
        ? options.durationMs
        : target.duration;
    const onSample = typeof options?.onSample === 'function' ? options.onSample : null;
    if (this._abortActuatorTest) {
      this._abortActuatorTest = false;
      return false;
    }

    this.elm.log('info', `[Тест ИМ] Подготовка теста: ${target.name} (ID ${target.id})`);
    await this.delay(120);
    if (this._abortActuatorTest) {
      this._abortActuatorTest = false;
      return false;
    }

    const idUpper = String(target.id).toUpperCase();
    const checkNegativeResponse = (rawResp: string, name: string): void => {
      const { hadPending78, hex: resp } = this._cleanServiceResp(rawResp, '30');
      if (resp.startsWith('70') || resp.includes(`70${idUpper}`)) return;
      if ((!resp && hadPending78) || resp === '7F3078') {
        throw new Error(
          `ЭБУ не успел завершить команду управления «${name}» (7F 30 78 ResponsePending).`
        );
      }
      if (resp.includes('7F3022') || resp.startsWith('7F22')) {
        const err: ExplicitRejectError = new Error(
          'ЭБУ отклонил тест (код 7F 30 22: условия не соблюдены). Проверьте условия безопасности (стоянка / обороты двигателя).'
        );
        err.isExplicitReject = true;
        throw err;
      }
      if (
        resp.includes('7F3011') ||
        resp.includes('7F3012') ||
        resp.includes('7F3031') ||
        resp.includes('7F3080')
      ) {
        const err: ExplicitRejectError = new Error(
          `Механизм «${name}» не поддерживается в комплектации данной прошивки ЭБУ (${resp})`
        );
        err.isExplicitReject = true;
        throw err;
      }
      if (resp.startsWith('7F') || resp.includes('7F30')) {
        const err: ExplicitRejectError = new Error(
          `ЭБУ отклонил команду управления (код: ${resp})`
        );
        err.isExplicitReject = true;
        throw err;
      }
      throw new Error(`Нет подтверждения от ЭБУ (${resp || 'пустой ответ'}). Проверьте зажигание.`);
    };

    if (this._abortActuatorTest) {
      this._abortActuatorTest = false;
      return false;
    }
    let controlAcquired = false;
    let activationAttempted = false;
    let activationRejectedBy7F = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;

    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});

      // Шаг 1: Запрос статуса / захват управления ИМ (3 байта: 30 <ID> 01)
      const sh83Resp = await this.elm.send('AT SH 83 10 F1', 1000);
      if (!this._isAtOk(sh83Resp)) {
        throw new Error(`Адаптер не подтвердил заголовок AT SH 83 10 F1 (${sh83Resp || 'пусто'})`);
      }
      if (this._abortActuatorTest) return false;
      const initCmd = `30${target.id}01`;
      const rawInit = await this.elm.send(initCmd, 1500);
      checkNegativeResponse(rawInit, target.name);
      controlAcquired = true;

      if (this._abortActuatorTest) return false;

      // Шаг 2: Непосредственное ВКЛЮЧЕНИЕ механизма (4 байта: 30 <ID> 06 FF)
      const sh84Resp = await this.elm.send('AT SH 84 10 F1', 1000);
      if (!this._isAtOk(sh84Resp)) {
        throw new Error(`Адаптер не подтвердил заголовок AT SH 84 10 F1 (${sh84Resp || 'пусто'})`);
      }
      if (this._abortActuatorTest) return false;

      const cmdOn = `30${target.id}06FF`;
      this.elm.log('info', `[Тест ИМ] Включение ${target.name}: ${cmdOn}`);
      // Взводим флаг ДО отправки: даже если ответ потеряется по таймауту, finally обязан послать явное выключение 30 <ID> 06 00
      activationAttempted = true;
      const rawOn = await this.elm.send(cmdOn, 2000);
      const respOnClean = (rawOn || '').replace(/[\s\r\n>]/g, '').toUpperCase();
      this.elm.log('info', `[Тест ИМ] Ответ ЭБУ: ${respOnClean}`);
      try {
        checkNegativeResponse(rawOn, target.name);
      } catch (e) {
        if (isExplicitRejectError(e)) activationRejectedBy7F = true;
        throw e;
      }

      this.elm.log(
        'info',
        `[Тест ИМ] ${target.name} АКТИВИРОВАН! Удержание ${holdDurationMs / 1000} сек...`
      );

      // Шаг 3: Точное удержание активного состояния без перелёта длительности и с поддержкой быстрого прерывания (<=50 мс)
      const shHoldResp = await this.elm.send('AT SH 83 10 F1', 1000);
      if (!this._isAtOk(shHoldResp)) {
        this.elm.log(
          'warn',
          `[Тест ИМ] AT SH 83 10 F1 перед удержанием не подтверждён: ${shHoldResp || 'пусто'}`
        );
      }
      const startTime = Date.now();
      const stepWaitMs = onSample ? 350 : 650;
      while (true) {
        if (this._abortActuatorTest) break;
        if (!this.elm.isConnected) {
          throw new Error('Связь с адаптером потеряна во время теста');
        }
        const remaining = holdDurationMs - (Date.now() - startTime);
        if (remaining <= 0) break;

        await this._delayInterruptibleActuator(Math.min(stepWaitMs, remaining));
        if (this._abortActuatorTest) break;
        if (!this.elm.isConnected) {
          throw new Error('Связь с адаптером потеряна во время теста');
        }
        if (holdDurationMs - (Date.now() - startTime) <= 150) break;

        try {
          if (onSample) {
            await this.elm.send('AT SH 82 10 F1', 600).catch(() => '');
            const raw2101 = await this.elm.send('2101', 900);
            const parsed = this.parseFrame2101(raw2101);
            if (parsed) {
              const keepGoing = onSample(parsed);
              if (keepGoing === false) {
                this._abortActuatorTest = true;
                break;
              }
            }
            await this.elm.send('AT SH 83 10 F1', 600).catch(() => '');
          }
          await this.elm.send(`30${target.id}01`, 800);
        } catch (e) {
          if (isBgHandoffError(e) || !this.elm.isConnected) throw e;
        }
      }

      const wasAborted = this._abortActuatorTest;
      this.elm.log(
        'info',
        `[Тест ИМ] ${target.name}: ${wasAborted ? 'тест прерван досрочно' : `тест завершён по таймеру (${holdDurationMs / 1000} сек)`}.`
      );
      return !wasAborted;
    } finally {
      this._abortActuatorTest = false;
      const needOff = activationAttempted && !activationRejectedBy7F;
      // Выключение и возврат управления отправляются гарантированно, если попытка включения была (кроме явного отказа 7F)
      if (this.elm?.isConnected) {
        let offOk = false;
        if (needOff) {
          for (
            let offAttempt = 1;
            offAttempt <= 2 && !offOk && this.elm.isConnected;
            offAttempt++
          ) {
            try {
              const shOffResp = await this.elm.send('AT SH 84 10 F1', 1000);
              if (!this._isAtOk(shOffResp)) {
                this.elm.log(
                  'warn',
                  `[Тест ИМ] AT SH 84 10 F1 перед выключением (попытка ${offAttempt}) не подтверждён: ${shOffResp || 'пусто'}`
                );
                continue;
              }
              const rawOff = await this.elm.send(`30${target.id}0600`, 1200);
              const { hex: cleanOff } = this._cleanServiceResp(rawOff, '30');
              offOk = cleanOff.startsWith('70') || cleanOff.includes(`70${idUpper}`);
              if (!offOk) {
                this.elm.log(
                  'warn',
                  `[Тест ИМ] Выключение 30${target.id}0600 не подтверждено 70 (попытка ${offAttempt}, ответ: ${cleanOff || 'пусто'})`
                );
              }
            } catch (e) {
              this.elm.log(
                'warn',
                `[Тест ИМ] Сбой отправки выключения 30${target.id}0600 (попытка ${offAttempt}): ${getErrorMessage(e)}`
              );
              if (isBgHandoffError(e)) break;
            }
          }
        }

        if (controlAcquired && this.elm.isConnected) {
          if (needOff) await this.delay(80);
          try {
            const shRelResp = await this.elm.send('AT SH 83 10 F1', 1000);
            if (this._isAtOk(shRelResp)) {
              const rawRel = await this.elm.send(`30${target.id}00`, 1200);
              const { hex: cleanRel } = this._cleanServiceResp(rawRel, '30');
              if (cleanRel.startsWith('7F') || cleanRel.includes('7F30')) {
                const shRel4 = await this.elm.send('AT SH 84 10 F1', 1000);
                if (this._isAtOk(shRel4)) {
                  await this.elm.send(`30${target.id}0000`, 1200);
                }
              }
            }
          } catch (e) {
            this.elm.log(
              'warn',
              `[Тест ИМ] Сбой возврата управления 30${target.id}00: ${getErrorMessage(e)}`
            );
          }
        }

        if (this.elm.isConnected) {
          await this.restoreBusConfig();
          if (controlAcquired) await this.delay(100);
        } else {
          this._busConfigDirty = false;
          this._regulatorBusActive = false;
        }
        if (controlAcquired) {
          this.elm.log(
            'info',
            `[Тест ИМ] ${target.name}: выключение (${needOff ? (offOk ? 'OK' : 'WARN') : 'не требовалось'}) и возврат управления ЭБУ выполнены.`
          );
        }
      } else {
        this._busConfigDirty = false;
        this._regulatorBusActive = false;
      }
    }
  }

  /**
   * Гарантированный возврат заголовка AT SH 81 10 F1, режима AT AT 2 и таймаута AT ST 10 после любой сервисной операции
   * (DTC, тесты ИМ, регуляторы, сброс ЭБУ). Флаг _busConfigDirty снимается ТОЛЬКО после подтверждённого "OK"
   * обеих критических команд; если приложение свёрнуто в фон или проскочил сбой, восстановление повторится при возврате.
   */
  async restoreBusConfig(): Promise<boolean> {
    if (!this._busConfigDirty && !this._regulatorBusActive) return true;
    this._regulatorBusActive = false;
    if (!this.elm?.isConnected) {
      this._busConfigDirty = false;
      return false;
    }
    if (this._isWebBgFrozen()) {
      this._busConfigDirty = true;
      return false;
    }
    try {
      this._lastFastCmd = null;
      const { atCmd, stCmd } = this._getPollingTimingCmds();
      const shResp = await this.elm.send('AT SH 81 10 F1', 1000);
      const atResp = await this.elm.send(atCmd, 500);
      const stResp = await this.elm.send(stCmd, 500);
      const hdrOk = this._headersFallbackActive
        ? this._isAtOk(await this.elm.send('AT H1', 500))
        : true;
      if (this._isAtOk(shResp) && this._isAtOk(atResp) && this._isAtOk(stResp) && hdrOk) {
        this._busConfigDirty = false;
        return true;
      }
      this._busConfigDirty = true;
      return false;
    } catch {
      this._busConfigDirty = true;
      return false;
    }
  }

  async restoreRegulatorBusConfig(): Promise<boolean> {
    return this.restoreBusConfig();
  }

  /**
   * Чтение текущей фактической уставки регулятора из ЭБУ (IOControl `30 <ID> 01` → `70 <ID> 01 <RAW>`),
   * аналогично поведению OpenDiag при входе в диалог регулировки РХХ (`41`), оборотов ХХ (`42`) или КПА (`43`).
   */
  async readActuatorSetpoint(idHex: string): Promise<number | null> {
    if (typeof idHex !== 'string' || !/^[0-9A-Fa-f]{2}$/.test(idHex)) {
      throw new Error('Некорректный идентификатор регулятора ИМ');
    }
    if (!this.elm?.isConnected) return null;
    const idUpper = idHex.toUpperCase();
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST 40', 500).catch(() => {});
      const shResp = await this.elm.send('AT SH 83 10 F1', 1000);
      if (!this._isAtOk(shResp)) return null;
      const rawResp = await this.elm.send(`30${idUpper}01`, 1500);
      const { hex } = this._cleanServiceResp(rawResp, '30');
      const marker = `70${idUpper}01`;
      const pos = hex.indexOf(marker);
      if (pos === -1 || hex.length < pos + marker.length + 2) return null;
      const valHex = hex.slice(pos + marker.length, pos + marker.length + 2);
      if (!/^[0-9A-F]{2}$/.test(valHex)) return null;
      return Number.parseInt(valHex, 16);
    } catch {
      return null;
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Плавное управление уставками (установка уставки IOControl 30 <ID> 07 <val>):
   *  - idHex = "41" (РХХ, 0..255 шагов, rawByte = steps)
   *  - idHex = "42" (Обороты ХХ, 0..2550 об/мин, rawByte = Math.round(rpm / 10))
   *  - idHex = "43" (Клапан продувки адсорбера, 0..100 %, rawByte = percent)
   * В режиме keepBusConfig=true параметры AT ST 40 / AT SH 84 10 F1 выставляются один раз
   * и не дёргаются на каждом 650-мс такте удержания (возврат через releaseActuatorControl/restoreBusConfig).
   */
  async setActuatorSetpoint(
    idHex: string,
    rawByte: number,
    options: M73SetpointOptions | null = null
  ): Promise<boolean> {
    if (typeof idHex !== 'string' || !/^[0-9A-Fa-f]{2}$/.test(idHex)) {
      throw new Error('Некорректный идентификатор регулятора ИМ');
    }
    if (!Number.isFinite(rawByte)) {
      throw new Error('Некорректное значение уставки регулятора');
    }
    const keepBusConfig = Boolean(options?.keepBusConfig);
    const isCancelled = typeof options?.isCancelled === 'function' ? options.isCancelled : null;
    const clamped = Math.max(0, Math.min(255, Math.round(rawByte)));
    const hexVal = clamped.toString(16).toUpperCase().padStart(2, '0');
    if (isCancelled?.()) {
      if (!keepBusConfig) await this.restoreBusConfig();
      return false;
    }
    try {
      if (!this._regulatorBusActive) {
        this._busConfigDirty = true;
        await this.elm.send('AT AT 0', 500).catch(() => {});
        await this.elm.send('AT ST 40', 500).catch(() => {});
        if (isCancelled?.()) {
          await this.restoreBusConfig();
          return false;
        }
        const shResp = await this.elm.send('AT SH 84 10 F1', 1000);
        if (!this._isAtOk(shResp)) {
          throw new Error(`Адаптер отклонил заголовок AT SH 84 10 F1 (${shResp || 'пусто'})`);
        }
        this._regulatorBusActive = true;
      }
      if (isCancelled?.()) {
        await this.restoreBusConfig();
        return false;
      }
      const cmd = `30${idHex}07${hexVal}`;
      this.elm.log('info', `[Уставка ИМ] Отправка ${cmd}`);
      const rawResp = await this.elm.send(cmd, 1800);
      const { hadPending78, hex: resp } = this._cleanServiceResp(rawResp, '30');

      const idUpper = String(idHex).toUpperCase();
      if (resp.startsWith('70') || resp.includes(`70${idUpper}`)) {
        return true;
      }
      if ((!resp && hadPending78) || resp === '7F3078') {
        throw new Error('ЭБУ не успел завершить установку уставки (7F 30 78 ResponsePending)');
      }
      if (resp.includes('7F3022') || resp.startsWith('7F22')) {
        throw new Error(
          'Условия не соблюдены (7F 30 22). Для управления оборотами ХХ двигатель должен работать на холостом ходу.'
        );
      }
      if (resp.startsWith('7F') || resp.includes('7F30')) {
        throw new Error(`ЭБУ отклонил уставку (ответ: ${resp})`);
      }
      throw new Error(`Нет ответа от ЭБУ (${resp || 'пусто'})`);
    } finally {
      if (!keepBusConfig) {
        await this.restoreBusConfig();
      }
    }
  }

  /**
   * Возврат управления регулятором обратно ЭБУ (30 <ID> 00 + принудительный опрос 21 01 для мгновенного снятия удержания в М73).
   * Возвращает true только если получено положительное подтверждение 70 или успешно считан последующий кадр 21 01.
   */
  async releaseActuatorControl(idHex: string): Promise<boolean> {
    let confirmedBy70 = false;
    let confirmedBy2101 = false;
    const wasRegBus = this._regulatorBusActive;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      const idUpper = String(idHex).toUpperCase();
      try {
        if (!wasRegBus) {
          await this.elm.send('AT AT 0', 500).catch(() => {});
          await this.elm.send('AT ST 40', 500).catch(() => {});
        }
        await this.elm.send('AT SH 83 10 F1', 1000);
        const rawResp = await this.elm.send(`30${idHex}00`, 1200);
        const { hex: cleanResp } = this._cleanServiceResp(rawResp, '30');
        if (cleanResp.startsWith('70') || cleanResp.includes(`70${idUpper}`)) {
          confirmedBy70 = true;
        } else if (cleanResp.startsWith('7F') || cleanResp.includes('7F30')) {
          // Некоторые ревизии прошивок М73 требуют 4-байтный формат освобождения 30 <ID> 00 00
          await this.elm.send('AT SH 84 10 F1', 1000);
          const rawResp4 = await this.elm.send(`30${idHex}0000`, 1200);
          const { hex: cleanResp4 } = this._cleanServiceResp(rawResp4, '30');
          if (cleanResp4.startsWith('70') || cleanResp4.includes(`70${idUpper}`)) {
            confirmedBy70 = true;
          }
        }
      } catch (e) {
        this.elm.log('warn', `[Уставка ИМ] Сбой отправки 30${idHex}00: ${getErrorMessage(e)}`);
      }
      const restored = await this.restoreBusConfig();
      const isHidden = this._isWebBgFrozen();
      if (restored && !isHidden) {
        await this.delay(80);
        // Принудительное чтение кадра 21 01 выводит прошивку М73 из подрежима удержания IOControl (идентично переходу на вкладку Приборы)
        try {
          confirmedBy2101 = Boolean(await this.readConfiguredCycle('2101'));
        } catch {
          // ignore read error
        }
      }
      if (confirmedBy70 || confirmedBy2101) {
        this.elm.log(
          'info',
          `[Уставка ИМ] Управление ${idHex} возвращено ЭБУ (${confirmedBy70 ? `70${idUpper}` : '21 01 OK'})`
        );
        return true;
      }
      this.elm.log(
        'warn',
        `[Уставка ИМ] Возврат управления ${idHex} не подтверждён ответом ЭБУ (нет 70 / 21 01)`
      );
      return false;
    } catch {
      return false;
    } finally {
      await this.restoreBusConfig();
    }
  }

  async _executeKlineReset(
    subFnHex: '01' | '90',
    label: string,
    allowFallbackTo01 = false
  ): Promise<M73ResetResult> {
    this.elm.log('info', `Выполнение: ${label} (KWP2000 Reset 11 ${subFnHex})...`);
    // Фиксируем wasInitialized ДО отправки 11xx: при обрыве BLE _onGattDisconnected синхронно сбрасывает isInitialized=false
    const wasInitialized = this.isInitialized;
    let resetCmdDispatched = false;
    this._regulatorBusActive = false;
    this._busConfigDirty = true;
    try {
      // Подготовка таймаута (AT AT 0 + AT ST FF ~1020 мс под EEPROM + 7F 11 78) и заголовка ВЫНЕСЕНА до отправки 11 xx:
      // если адаптер не принял AT SH 82 10 F1, команда сброса не отправлялась -> строго 'failed'
      await this.elm.send('AT AT 0', 500).catch(() => {});
      await this.elm.send('AT ST FF', 500).catch(() => {});
      const shResp = await this.elm.send('AT SH 82 10 F1', 700);
      if (!this._isAtOk(shResp)) {
        this.elm.log('err', `Адаптер не подтвердил заголовок AT SH 82 10 F1: ${shResp}`);
        return 'failed';
      }

      if (!this.elm?.isConnected) {
        return 'failed';
      }

      const sendOne = async (
        sub: '01' | '90'
      ): Promise<{ status: M73ResetResult; nrc: string | null }> => {
        resetCmdDispatched = true;
        const resp = await this.elm.send(`11${sub}`, 3500);
        const { hadPending78, hex: clean } = this._cleanServiceResp(resp, '11');
        if (clean.startsWith(`51${sub}`) || clean.includes(`51${sub}`) || clean === '51') {
          this.isInitialized = false;
          return { status: 'ok', nrc: null };
        }
        if (
          (clean.includes('NODATA') || (!clean && hadPending78) || clean === '7F1178') &&
          wasInitialized
        ) {
          this.isInitialized = false;
          return { status: 'uncertain', nrc: null };
        }
        const negMatch = clean.match(/7F11([0-9A-F]{2})/);
        if (negMatch) {
          return { status: 'failed', nrc: negMatch[1] };
        }
        if (/ERROR|UNABLE|\?|BUSBUSY|FBERROR|DATAERROR/.test(clean) || clean.startsWith('7F')) {
          return { status: 'failed', nrc: null };
        }
        return { status: 'failed', nrc: null };
      };

      try {
        const first = await sendOne(subFnHex);
        if (first.status !== 'failed') return first.status;
        if (allowFallbackTo01 && subFnHex === '90' && (first.nrc === '12' || first.nrc === '31')) {
          this.elm.log(
            'warn',
            `Прошивка М73 отклонила 11 90 (NRC 0x${first.nrc}), переход на стандартный сброс 11 01...`
          );
          const second = await sendOne('01');
          return second.status;
        }
        return 'failed';
      } catch (e) {
        // BG_HANDOFF означает, что нативный слой заблокировал foreground TX до отправки в шину — сброс не отправлялся
        if (isBgHandoffError(e)) {
          return 'failed';
        }
        // Команда 11xx уже была передана в очередь BLE на активной сессии — даже при обрыве BLE ЭБУ мог перезагрузиться
        if (resetCmdDispatched && wasInitialized) {
          this.isInitialized = false;
          return 'uncertain';
        }
        return 'failed';
      }
    } catch {
      return 'failed';
    } finally {
      await this.restoreBusConfig();
    }
  }

  /**
   * Сброс контроллера без очистки адаптаций (KWP2000 ECUReset `11 01`).
   */
  async resetController(): Promise<M73ResetResult> {
    return this._executeKlineReset('01', 'Сброс контроллера М73', false);
  }

  /**
   * Сброс ЭБУ с инициализацией (очистка таблиц самообучения, KWP2000 ECUReset `11 90` по эталону OpenDiag,
   * с безопасным fallback на `11 01` при явном NRC 0x12/0x31 на ранних/нестандартных прошивках).
   * Возвращает:
   *  - 'ok'        — получено явное подтверждение ЭБУ (`51 90` / `51 01` / `51`)
   *  - 'uncertain' — заголовок принят и команда отправлена, но ответ не пришёл / связь оборвалась во время перезапуска
   *  - 'failed'    — ошибка заголовка, ошибка адаптера до отправки или отрицательный ответ 7F
   */
  async resetWithInit(): Promise<M73ResetResult> {
    return this._executeKlineReset('90', 'Сброс ЭБУ М73 с инициализацией', true);
  }

  static get DTC_DICTIONARY(): Record<string, string> {
    if (!ItelmaM73Protocol._DTC_DICTIONARY) {
      ItelmaM73Protocol._DTC_DICTIONARY = M73_DTC_DICTIONARY;
    }
    return ItelmaM73Protocol._DTC_DICTIONARY;
  }
}
