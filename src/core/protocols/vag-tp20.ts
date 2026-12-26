/**
 * VagTp20Protocol — транспортный протокол VAG TP 2.0 (VW / Audi / Skoda / SEAT 2004–2012)
 * поверх CAN 11-bit (500 кбод):
 *  - Открытие динамического канала (CAN ID 0x200 -> ответ 0x200+dest: 00 D0 rxLo rxHi txLo txHi 01)
 *  - Согласование параметров канала (A0 / A1)
 *  - Keep-Alive канала (A3 -> A1) и закрытие (A8)
 *  - Сегментация/сборка KWP2000 поверх TP 2.0 с последовательными ACK (0xB0 | nextSeq)
 *  - Чтение паспорта (1A 9B), групп измерений (21 <group>, декодер формул VAG), DTC (18 02 FF 00) и сброс (14 FF 00)
 */

import { lookupDtcDetail } from '../dtc-catalog';
import { getActiveElmOptions, getSpacesAtCommand, resolveElmPollingTiming } from '../elm-options';
import { buildVagMeasuringGroupCustomPids } from '../sensors';
import type {
  CustomPidDef,
  DtcCode,
  EcuInfo,
  ElmBusTrackerLike,
  ElmTransportLike,
  TelemetryData,
  VagTp20MeasuringGroupSpec,
  VehicleProfile
} from '../types';
import { BaseProtocol } from './base';
import { sendFinalAtReset } from './kline-helpers';
import { OBD2_DTC_DICTIONARY } from './obd2';

export interface VagTp20Module {
  addr: number;
  name: string;
}

export interface RawCanFrame {
  idHex: string;
  id: number;
  bytes: Uint8Array;
}

export interface VagMeasuringCell {
  value: number;
  unit: string;
}

export interface VagMeasuringGroup {
  group: number;
  cells: VagMeasuringCell[];
}

export interface VagChannelInfo {
  txCanId: string;
  rxCanId: string;
  blockSize: number;
}

function _round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function _round2(v: number): number {
  return Math.round(v * 100) / 100;
}
function _round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function _hexToBytes(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/[^0-9A-Fa-f]/g, '');
  const len = clean.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function _bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += (bytes[i] & 0xff).toString(16).toUpperCase().padStart(2, '0');
  }
  return s;
}

function _bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let s = '';
  for (let i = start; i < Math.min(bytes.length, end); i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b);
  }
  return s.trim();
}

function _formatDtc2Bytes(b1: number, b2: number): string {
  const prefix = ['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = (b1 & 0x0f).toString(16);
  const d3 = ((b2 >> 4) & 0x0f).toString(16);
  const d4 = (b2 & 0x0f).toString(16);
  return `${prefix}${d1}${d2}${d3}${d4}`.toUpperCase();
}

// Стандартные логические адреса блоков VAG TP 2.0
export const VAG_TP20_MODULES: VagTp20Module[] = [
  { addr: 0x01, name: 'Двигатель (01 - Engine)' },
  { addr: 0x02, name: 'АКПП / DSG (02 - Auto Trans)' },
  { addr: 0x03, name: 'АБС / ESP (03 - ABS Brakes)' },
  { addr: 0x08, name: 'Климат-контроль (08 - Auto HVAC)' },
  { addr: 0x09, name: 'Центральная электроника (09 - Cent. Elect.)' },
  { addr: 0x15, name: 'Подушки безопасности (15 - Airbags)' },
  { addr: 0x17, name: 'Панель приборов (17 - Instruments)' },
  { addr: 0x19, name: 'CAN Gateway (19 - CAN Gateway)' }
];

const VAG_TP20_TARGET_FIELDS = new Set(['ltft', 'boostKpa', 'oilTemp']);

/**
 * Разбирает сырые CAN 11-bit строки (AT H1, AT CAF 0) в массив { idHex, id, bytes }.
 */
export function parseRawCanFrames(rawResp: string | null | undefined): RawCanFrame[] {
  const frames: RawCanFrame[] = [];
  const lines = String(rawResp || '')
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const line of lines) {
    const up = line.toUpperCase();
    if (/^(OK|NO\s*DATA|ERROR|STOPPED|CAN\s*ERROR|BUS\s*ERROR|UNABLE|\?)/.test(up)) continue;
    const compact = up.replace(/\s+/g, '');
    if (/^[0-7][0-9A-F]{2}[0-9A-F]{2,16}$/.test(compact) && compact.length % 2 === 1) {
      frames.push({
        idHex: compact.slice(0, 3),
        id: Number.parseInt(compact.slice(0, 3), 16),
        bytes: _hexToBytes(compact.slice(3))
      });
    }
  }
  return frames;
}

/**
 * Декодер ячеек групп измерений VAG KWP2000 (3 байта на ячейку: [formulaCode, A, B]).
 */
export function decodeVagCell(k: number, a: number, b: number): VagMeasuringCell {
  switch (k) {
    case 0x01:
      return { value: Math.round(0.2 * a * b), unit: 'об/мин' };
    case 0x02:
      return { value: _round1(0.002 * a * b), unit: '%' };
    case 0x03:
      return { value: _round1(0.002 * a * b), unit: '°' };
    case 0x04:
      return { value: _round1((b - 127) * 0.01 * a), unit: '°' };
    case 0x05:
      return { value: _round1(a * (b - 100) * 0.1), unit: '°C' };
    case 0x06:
      return { value: _round2(0.001 * a * b), unit: 'В' };
    case 0x07:
      return { value: Math.round(0.01 * a * b), unit: 'км/ч' };
    case 0x08:
      return { value: _round2(0.1 * a * b), unit: '' };
    case 0x09:
      return { value: _round1((b - 127) * 0.02 * a), unit: '°' };
    case 0x0e:
      return { value: _round2(0.005 * a * b), unit: 'бар' };
    case 0x12:
      return { value: _round1(0.04 * a * b), unit: 'мбар' };
    case 0x13:
      return { value: _round2(0.01 * a * b), unit: 'л' };
    case 0x14:
      return { value: _round2((a * (b - 128)) / 128), unit: '%' };
    case 0x15:
      return { value: _round3(0.001 * a * b), unit: 'В' };
    case 0x16:
      return { value: _round2(0.001 * a * b), unit: 'мс' };
    case 0x17:
      return { value: _round1((b / 256) * a), unit: '%' };
    case 0x18:
      return { value: _round3(0.001 * a * b), unit: 'А' };
    case 0x19:
      return { value: _round2(b * 1.421 + a / 182), unit: 'г/с' };
    case 0x21:
      return { value: a > 0 ? _round1((100 * b) / a) : 0, unit: '%' };
    case 0x22:
      return { value: _round1((b - 128) * 0.01 * a), unit: '°C' };
    case 0x27:
      return { value: _round1(b * a * 0.001), unit: 'мг/такт' };
    case 0x31:
      return { value: _round1((b / 4) * a * 0.1), unit: 'мг/такт' };
    case 0x33:
      return { value: _round1(((b - 128) / 255) * a), unit: '°C' };
    case 0x34:
      return { value: _round1(b * 0.02 * a - a), unit: '°' };
    case 0x37:
      return { value: _round2((a * b) / 200), unit: 'с' };
    case 0x3c:
      return { value: _round2(((a << 8) | b) * 0.01), unit: 'с' };
    case 0x41:
      return { value: _round2(0.01 * a * (b - 127)), unit: '' };
    case 0x4b:
      return { value: (a << 8) | b, unit: '' };
    case 0x5f:
      return { value: a * b, unit: '' };
    default:
      return { value: _round2(((a << 8) | b) / 100), unit: '' };
  }
}

export class VagTp20Protocol extends BaseProtocol {
  static VAG_TP20_MODULES = VAG_TP20_MODULES;
  static decodeVagCell = decodeVagCell;
  static parseRawCanFrames = parseRawCanFrames;

  profile: Partial<VehicleProfile> & { id: string; name: string };
  moduleAddr: number;
  txCanId: string | null = null;
  rxCanId: string | null = null;
  txSeq = 0;
  rxSeq = 0;
  blockSize = 15;
  channelOpen = false;
  lastKeepAliveAt = 0;
  ecuPartNumber = '';
  ecuDescription = '';
  _pollCycleCount = 0;
  measuringGroups: VagTp20MeasuringGroupSpec[] = [];
  customPids: CustomPidDef[] = [];
  private _unsupportedGroups = new Set<number>();

  constructor(elm: ElmTransportLike, profile: Partial<VehicleProfile> | null = null) {
    super(elm, {
      id: profile?.id || 'vag_tp20',
      name: profile?.name || 'VAG TP 2.0 (VW / Audi / Skoda / SEAT 2004–2012)'
    });
    this.profile = {
      id: profile?.id || 'vag_tp20',
      name: profile?.name || 'VAG TP 2.0 (VW / Audi / Skoda / SEAT 2004–2012)',
      moduleAddr: profile?.moduleAddr ?? 0x01,
      ...profile
    };
    this.moduleAddr = Number.isFinite(this.profile.moduleAddr)
      ? (this.profile.moduleAddr as number)
      : 0x01;
    this.measuringGroups = Array.isArray(this.profile.vagMeasuringGroups)
      ? this.profile.vagMeasuringGroups.map((g) => ({
          ...g,
          cells: Array.isArray(g.cells) ? g.cells.map((c) => ({ ...c })) : []
        }))
      : [];
    this.customPids = this._buildGroupCustomPidDefs();
    this.capabilities = BaseProtocol.createDefaultCapabilities({
      obd2: true,
      vagTp20: true
    });
  }

  private _buildGroupCustomPidDefs(): CustomPidDef[] {
    return buildVagMeasuringGroupCustomPids(this.measuringGroups);
  }

  override getExtraSupportedSensorIds(): readonly string[] {
    const out = new Set<string>();
    for (const grp of this.measuringGroups) {
      if (this._unsupportedGroups.has(grp.group)) continue;
      for (const cell of grp.cells) {
        if (cell.targetField && VAG_TP20_TARGET_FIELDS.has(cell.targetField)) {
          out.add(cell.targetField);
        }
      }
    }
    return Array.from(out);
  }

  _getElmState(): ElmBusTrackerLike | null {
    if (this.elm?.state) return this.elm.state;
    return null;
  }

  async _sendAt(cmd: string, timeoutMs = 600): Promise<string> {
    const st = this._getElmState();
    if (st) return st.sendIfChanged(this.elm, cmd, timeoutMs);
    return this.elm.send(cmd, timeoutMs);
  }

  /**
   * Открытие динамического канала VAG TP 2.0 к выбранному модулю (по умолчанию 0x01 — Двигатель).
   */
  async openChannel(moduleAddr = this.moduleAddr): Promise<VagChannelInfo> {
    this.channelOpen = false;
    this.moduleAddr = moduleAddr & 0xff;
    this.txSeq = 0;
    this.rxSeq = 0;

    const destHex = this.moduleAddr.toString(16).toUpperCase().padStart(2, '0');
    const setupRxHex = (0x200 + this.moduleAddr).toString(16).toUpperCase().padStart(3, '0');

    await this._sendAt('AT SH 200', 500);
    await this._sendAt(`AT CRA ${setupRxHex}`, 500);

    // Кадр Channel Setup Request (7 байт): [dest, C0, 00, 10, 00, 03, 01]
    const setupRaw = await this.elm.send(`${destHex}C00010000301`, 2000);
    const frames = parseRawCanFrames(setupRaw);
    const respFrame = frames.find((f) => f.bytes && f.bytes.length >= 7 && f.bytes[1] === 0xd0);
    if (!respFrame) {
      throw new Error(
        `Блок VAG 0x${destHex} не ответил на TP 2.0 Channel Setup (200 -> ${setupRxHex})`
      );
    }

    const b = respFrame.bytes;
    // В ответе 00 D0 rxLo rxHi txLo txHi 01:
    // rxId = CAN ID, с которого отвечает ЭБУ (мы слушаем AT CRA rxId)
    // txId = CAN ID, на который шлёт тестер (мы ставим AT SH txId)
    const ecuTxId = ((b[3] & 0x0f) << 8) | b[2];
    const ecuRxId = ((b[5] & 0x0f) << 8) | b[4];
    this.rxCanId = ecuTxId.toString(16).toUpperCase().padStart(3, '0');
    this.txCanId = ecuRxId.toString(16).toUpperCase().padStart(3, '0');

    await this._sendAt(`AT SH ${this.txCanId}`, 500);
    await this._sendAt(`AT CRA ${this.rxCanId}`, 500);

    // Channel Parameters Request (A0): BS=0x0F, T1=0x8A, T2=0xFF, T3=0x32, T4=0xFF
    const paramRaw = await this.elm.send('A00F8AFF32FF', 1200);
    const paramFrames = parseRawCanFrames(paramRaw);
    const paramResp = paramFrames.find(
      (f) => f.bytes && f.bytes.length >= 2 && f.bytes[0] === 0xa1
    );
    if (!paramResp) {
      // Закрываем полуоткрытый канал на ЭБУ, чтобы не блокировать повторное подключение
      await this.elm.send('A8', 400).catch(() => {});
      throw new Error(`Блок VAG 0x${destHex} отклонил согласование параметров TP 2.0 (A0)`);
    }

    this.blockSize = paramResp.bytes[1] || 15;
    this.channelOpen = true;
    this.lastKeepAliveAt = Date.now();
    return { txCanId: this.txCanId, rxCanId: this.rxCanId, blockSize: this.blockSize };
  }

  async sendKeepAlive(): Promise<boolean> {
    if (!this.channelOpen || !this.elm?.isConnected) return false;
    const raw = await this.elm.send('A3', 800);
    const frames = parseRawCanFrames(raw);
    const ok = frames.some((f) => f.bytes && f.bytes.length >= 1 && f.bytes[0] === 0xa1);
    if (ok) this.lastKeepAliveAt = Date.now();
    return ok;
  }

  async closeChannel(): Promise<boolean> {
    if (this.channelOpen && this.elm?.isConnected) {
      await this.elm.send('A8', 500).catch(() => {});
    }
    this.channelOpen = false;
    return true;
  }

  /**
   * Отправка KWP2000-запроса поверх открытого канала VAG TP 2.0 с автоматическим ACK (0xB0 | nextSeq).
   */
  async sendKwpRequest(kwpHex: string, timeoutMs = 1500): Promise<Uint8Array | null> {
    if (!this.channelOpen) {
      throw new Error('Канал VAG TP 2.0 не открыт');
    }
    const kwpBytes = _hexToBytes(kwpHex);
    if (kwpBytes.length === 0) throw new Error('Пустой KWP-запрос');

    // Формируем KWP-обёртку TP 2.0: [lenHi, lenLo, ...kwpBytes]
    const fullPayload = new Uint8Array(2 + kwpBytes.length);
    fullPayload[0] = (kwpBytes.length >> 8) & 0xff;
    fullPayload[1] = kwpBytes.length & 0xff;
    fullPayload.set(kwpBytes, 2);

    // Отправляем сегментами по 7 байт (1 байт PCI + до 7 байт данных) с учётом blockSize
    let rawResp = '';
    const bs = Math.max(1, Math.min(15, this.blockSize || 15));
    let framesInBlock = 0;
    for (let off = 0; off < fullPayload.length; off += 7) {
      const chunk = fullPayload.subarray(off, Math.min(fullPayload.length, off + 7));
      const isLast = off + chunk.length >= fullPayload.length;
      framesInBlock += 1;
      const needBlockAck = !isLast && framesInBlock >= bs;
      const pci = (isLast ? 0x10 : needBlockAck ? 0x00 : 0x20) | (this.txSeq & 0x0f);
      this.txSeq = (this.txSeq + 1) & 0x0f;

      const frameBytes = new Uint8Array(1 + chunk.length);
      frameBytes[0] = pci;
      frameBytes.set(chunk, 1);
      const wireHex = _bytesToHex(frameBytes);
      if (isLast || needBlockAck) {
        rawResp = await this.elm.send(wireHex, timeoutMs);
        if (needBlockAck) {
          framesInBlock = 0;
        }
      } else {
        // Промежуточный TX-сегмент без ожидания ACK — суффикс '0' избавляет от ожидания AT ST
        await this.elm.send(`${wireHex}0`, 500).catch(() => '');
      }
    }

    // Собираем ответ KWP2000 из одного или нескольких пакетов TP 2.0
    const assembled: number[] = [];
    let expectedKwpLen = -1;
    let firstDataSeen = false;
    let pendingGuard = 0;
    let ackOnlyRetries = 0;
    let currentRaw = rawResp;

    while (pendingGuard < 16) {
      pendingGuard += 1;
      const frames = parseRawCanFrames(currentRaw);
      if (frames.length === 0) break;

      let needAckSeq = -1;
      let finished = false;
      let sawDataInRound = false;
      let sawAckInRound = false;

      for (const f of frames) {
        const b = f.bytes;
        if (!b || b.length === 0) continue;
        const pciType = b[0] & 0xf0;
        const seq = b[0] & 0x0f;

        // 0xB0..0xBF = ACK от ЭБУ на наш TX
        if (pciType === 0xb0) {
          sawAckInRound = true;
          continue;
        }
        // 0xA1 = KeepAlive ответ
        if (b[0] === 0xa1) continue;
        // 0xA8 = ЭБУ закрыл канал
        if (b[0] === 0xa8) {
          this.channelOpen = false;
          throw new Error('ЭБУ VAG закрыл канал TP 2.0 (A8)');
        }

        // Пакеты данных TP 2.0: 0x00, 0x10, 0x20, 0x30
        if (pciType === 0x00 || pciType === 0x10 || pciType === 0x20 || pciType === 0x30) {
          sawDataInRound = true;
          this.rxSeq = seq;
          if (finished && assembled.length >= 3 && assembled[0] === 0x7f && assembled[2] === 0x78) {
            // Предыдущий пакет в том же окне был 7F <SID> 78 — сбрасываем буфер под финальный ответ
            assembled.length = 0;
            expectedKwpLen = -1;
            firstDataSeen = false;
            finished = false;
            needAckSeq = -1;
          }
          if (!firstDataSeen && b.length >= 3) {
            expectedKwpLen = ((b[1] & 0x0f) << 8) | b[2];
            for (let i = 3; i < b.length; i++) assembled.push(b[i]);
            firstDataSeen = true;
          } else {
            for (let i = 1; i < b.length; i++) assembled.push(b[i]);
          }

          if (pciType === 0x00 || pciType === 0x10) {
            needAckSeq = (seq + 1) & 0x0f;
          }
          if (pciType === 0x10 || pciType === 0x30) {
            finished = true;
          }
        }
      }

      // Если ЭБУ прислал отдельный кадр ACK (B1) до готовности KWP-ответа — дочитываем ответ через A3 (KeepAlive не сбрасывает TX)
      if (!sawDataInRound) {
        if (sawAckInRound && ackOnlyRetries < 2) {
          ackOnlyRetries += 1;
          currentRaw = await this.elm.send('A3', timeoutMs).catch(() => '');
          continue;
        }
        break;
      }

      // Проверяем KWP2000 7F <SID> 78 (ResponsePending)
      if (finished && assembled.length >= 3 && assembled[0] === 0x7f && assembled[2] === 0x78) {
        assembled.length = 0;
        expectedKwpLen = -1;
        firstDataSeen = false;
        finished = false;
        if (needAckSeq >= 0) {
          const ackHex = (0xb0 | needAckSeq).toString(16).toUpperCase().padStart(2, '0');
          currentRaw = await this.elm.send(ackHex, timeoutMs);
          continue;
        }
        // При pciType === 0x30 (без ACK) ждём окончательный ответ через A3
        currentRaw = await this.elm.send('A3', timeoutMs).catch(() => '');
        continue;
      }

      if (needAckSeq >= 0) {
        const ackHex = (0xb0 | needAckSeq).toString(16).toUpperCase().padStart(2, '0');
        if (finished) {
          // Финальный ACK: суффикс '0' (0 ожидаемых ответов) и таймаут 500 мс (> AT ST 32 ≈ 200 мс) исключают ложный таймаут ELM327
          await this.elm.send(`${ackHex}0`, 500).catch(() => '');
          break;
        }
        // Шлём промежуточный ACK и принимаем следующую порцию данных
        currentRaw = await this.elm.send(ackHex, timeoutMs);
        continue;
      }

      if (finished) break;
      // Пришли промежуточные кадры 0x20 без завершающего 0x10/0x30 — пробуем дочитать через A3
      if (ackOnlyRetries < 2) {
        ackOnlyRetries += 1;
        currentRaw = await this.elm.send('A3', timeoutMs).catch(() => '');
        continue;
      }
      break;
    }

    this.lastKeepAliveAt = Date.now();
    if (assembled.length === 0) return null;
    if (expectedKwpLen > 0 && assembled.length < expectedKwpLen) {
      this.elm.log(
        'warn',
        `VAG TP 2.0 truncated KWP response: заявлено ${expectedKwpLen} байт, получено ${assembled.length} байт`
      );
      return null;
    }
    const finalLen =
      expectedKwpLen > 0 && expectedKwpLen <= assembled.length ? expectedKwpLen : assembled.length;
    return new Uint8Array(assembled.slice(0, finalLen));
  }

  async initEcu(): Promise<boolean> {
    this.isInitialized = false;
    this.channelOpen = false;
    this._pollCycleCount = 0;
    this._unsupportedGroups.clear();
    this.latestData = BaseProtocol.createEmptyData();

    const st = this._getElmState();
    if (st) st.resetBusState();

    this.elm.log(
      'info',
      `Инициализация VAG TP 2.0 (модуль 0x${this.moduleAddr.toString(16).toUpperCase().padStart(2, '0')})...`
    );
    await this.elm.send('AT Z', 1500).catch(() => {});
    await this.delay(100);

    const elmOpts = getActiveElmOptions();
    const spacesCmd = getSpacesAtCommand(elmOpts);
    const timing = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 0',
      stCmd: 'AT ST 32',
      fixedAutoStCmd: 'AT ST 32'
    });
    // Используем AT AT 0 + AT ST 32 (~200 мс) по умолчанию, чтобы ELM327 не обрывал приём после раннего кадра ACK (B1) до прихода данных
    for (const cmd of [
      'AT E0',
      'AT L0',
      spacesCmd,
      'AT H1',
      'AT AL',
      'AT CAF 0',
      timing.atCmd,
      timing.stCmd,
      'AT SP 6'
    ]) {
      const r = await this.elm.send(cmd, 600).catch(() => '');
      if (st && this.elm.state !== st) st.updateFromCommand(cmd, r);
    }

    if (st) await st.detectAdapterCapabilities(this.elm);

    const ch = await this.openChannel(this.moduleAddr);
    // Открываем диагностическую сессию KWP2000 (10 89)
    await this.sendKwpRequest('1089', 1200).catch(() => null);

    // Читаем идентификацию блока (1A 9B)
    try {
      const idBytes = await this.sendKwpRequest('1A9B', 1500);
      if (idBytes && idBytes.length > 14 && idBytes[0] === 0x5a) {
        this.ecuPartNumber = _bytesToAscii(idBytes, 2, 14);
        this.ecuDescription = _bytesToAscii(idBytes, 14);
      }
    } catch {
      // ignore ident read error
    }

    this.isInitialized = true;
    this.elm.log(
      'info',
      `VAG TP 2.0 готов: TX=${ch.txCanId}, RX=${ch.rxCanId}, ЭБУ=${this.ecuPartNumber || 'OK'}`
    );
    return true;
  }

  async stopSession(): Promise<boolean> {
    this.isInitialized = false;
    await this.closeChannel();
    if (this.elm?.isConnected) {
      await this._sendAt('AT CRA', 400).catch(() => {});
      await this._sendAt('AT CAF 1', 400).catch(() => {});
      await this.elm.send('AT PC', 400).catch(() => {});
      await sendFinalAtReset(this.elm, 500);
    }
    return true;
  }

  async restoreBusConfig(): Promise<boolean> {
    if (!this.elm?.isConnected) return false;
    const elmOpts = getActiveElmOptions();
    const timing = resolveElmPollingTiming(elmOpts, {
      atCmd: 'AT AT 0',
      stCmd: 'AT ST 32',
      fixedAutoStCmd: 'AT ST 32'
    });
    await this._sendAt(getSpacesAtCommand(elmOpts), 500).catch(() => {});
    await this._sendAt('AT H1', 500).catch(() => {});
    await this._sendAt('AT CAF 0', 500).catch(() => {});
    await this._sendAt(timing.atCmd, 500).catch(() => {});
    await this._sendAt(timing.stCmd, 500).catch(() => {});
    if (this.txCanId) await this._sendAt(`AT SH ${this.txCanId}`, 500).catch(() => {});
    if (this.rxCanId) await this._sendAt(`AT CRA ${this.rxCanId}`, 500).catch(() => {});
    return true;
  }

  override isPureObd2(): boolean {
    return false;
  }

  override isNativeKline(): boolean {
    return false;
  }

  override getKeepAliveCommand(): string {
    return 'A3';
  }

  async checkEcuAlive(): Promise<boolean> {
    return this.sendKeepAlive();
  }

  /**
   * Чтение группы измерений VAG (Measuring Block 001..255) командой 21 <groupHex>.
   */
  async readMeasuringGroup(groupNum: number): Promise<VagMeasuringGroup | null> {
    const grpHex = (groupNum & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const resp = await this.sendKwpRequest(`21${grpHex}`, 1400);
    if (!resp || resp.length < 5 || resp[0] !== 0x61 || resp[1] !== (groupNum & 0xff)) {
      return null;
    }
    const cells: VagMeasuringCell[] = [];
    for (let i = 2; i + 2 < resp.length; i += 3) {
      cells.push(decodeVagCell(resp[i], resp[i + 1], resp[i + 2]));
    }
    return { group: groupNum, cells };
  }

  async pollCycle(activeSensorIds: string[] | null = null): Promise<TelemetryData | null> {
    if (!this.channelOpen) throw new Error('Канал VAG TP 2.0 закрыт');
    const cycle = this._pollCycleCount;
    let ok = false;
    const activeSet =
      Array.isArray(activeSensorIds) && activeSensorIds.length > 0
        ? new Set(activeSensorIds.map((id) => (id.startsWith('custom:') ? id.slice(7) : id)))
        : null;

    if (this.moduleAddr === 0x01) {
      // Группа 001: Обороты, Температура ОЖ, Лямбда-коррекция
      const g1 = await this.readMeasuringGroup(1).catch(() => null);
      if (g1 && g1.cells.length > 0) {
        ok = true;
        if (g1.cells[0]) this.latestData.rpm = Math.round(g1.cells[0].value);
        if (g1.cells[1]) this.latestData.temp = g1.cells[1].value;
        if (g1.cells[2]) this.latestData.stft = g1.cells[2].value;
      }

      // Группа 002: Нагрузка, Время впрыска, ДМРВ
      const g2 = await this.readMeasuringGroup(2).catch(() => null);
      if (g2 && g2.cells.length > 0) {
        ok = true;
        if (g2.cells[1]) this.latestData.calcLoad = g2.cells[1].value;
        if (g2.cells[2]) this.latestData.injTime = g2.cells[2].value;
        if (g2.cells[3]) {
          // VAG ДМРВ обычно в г/с -> переводим в кг/ч
          const v = g2.cells[3].value;
          this.latestData.maf = g2.cells[3].unit === 'г/с' ? _round1(v * 3.6) : v;
        }
      }

      // Группа 003 (каждый 2-й цикл): Дроссель, УОЗ
      if (cycle === 0 || cycle % 2 === 0) {
        const g3 = await this.readMeasuringGroup(3).catch(() => null);
        if (g3 && g3.cells.length > 0) {
          ok = true;
          if (g3.cells[2]) this.latestData.throttle = g3.cells[2].value;
          if (g3.cells[3]) this.latestData.spark = g3.cells[3].value;
        }
      }

      // Группа 004 / 005 (каждый 4-й цикл): Напряжение, IAT, Скорость
      if (cycle === 0 || cycle % 4 === 0) {
        const g4 = await this.readMeasuringGroup(4).catch(() => null);
        if (g4 && g4.cells.length > 0) {
          ok = true;
          if (g4.cells[1]) this.latestData.voltage = g4.cells[1].value;
          if (g4.cells[3]) this.latestData.intakeTemp = g4.cells[3].value;
        }
        const g5 = await this.readMeasuringGroup(5).catch(() => null);
        if (g5 && g5.cells.length > 2) {
          ok = true;
          this.latestData.speed = Math.round(g5.cells[2].value);
        }
      }
    } else {
      // Для не-моторных блоков (например 0x02 АКПП/DSG) читаем базовую группу 001
      const g1 = await this.readMeasuringGroup(1).catch(() => null);
      if (g1 && g1.cells.length > 0) {
        ok = true;
        if (g1.cells[0] && g1.cells[0].unit === 'об/мин') {
          this.latestData.rpm = Math.round(g1.cells[0].value);
        }
        const tempCell = g1.cells.find((c) => c.unit === '°C');
        if (tempCell) {
          this.latestData.temp = tempCell.value;
        }
      }
    }

    // Расширенные группы измерений профиля (с прореживанием skipCyclesTarget и UpdateOnlyVisible)
    if (this.measuringGroups.length > 0) {
      if (!this.latestData.customSensors) this.latestData.customSensors = {};
      for (const spec of this.measuringGroups) {
        if (this._unsupportedGroups.has(spec.group)) continue;
        const period = Math.max(1, Math.floor(spec.skipCyclesTarget || 0) + 1);
        if (cycle > 0 && cycle % period !== 0) continue;
        if (
          cycle > 0 &&
          activeSet &&
          !spec.cells.some(
            (c) => activeSet.has(c.id) || Boolean(c.targetField && activeSet.has(c.targetField))
          )
        ) {
          continue;
        }
        const grp = await this.readMeasuringGroup(spec.group).catch(() => null);
        if (!grp || grp.cells.length === 0) {
          if (cycle === 0) this._unsupportedGroups.add(spec.group);
          continue;
        }
        ok = true;
        for (const cellSpec of spec.cells) {
          const decoded = grp.cells[cellSpec.cellIndex];
          if (!decoded || !Number.isFinite(decoded.value)) continue;
          const dec = Math.max(0, Math.min(4, cellSpec.decimals ?? 1));
          const k = 10 ** dec;
          const val = Math.round(decoded.value * k) / k;
          this.latestData.customSensors[cellSpec.id] = val;
          if (cellSpec.targetField === 'ltft') this.latestData.ltft = val;
          else if (cellSpec.targetField === 'boostKpa') this.latestData.boostKpa = val;
          else if (cellSpec.targetField === 'oilTemp') this.latestData.oilTemp = val;
        }
      }
    }

    if (!ok) return null;
    if (
      this.latestData.rpm > 100 &&
      Number.isFinite(this.latestData.maf) &&
      this.latestData.maf > 0
    ) {
      this.latestData.fuelRate = _round2(this.latestData.maf / 10.95);
    } else {
      this.latestData.fuelRate = 0;
    }
    this.latestData.timestamp = Date.now();
    this._pollCycleCount += 1;
    return this.latestData;
  }

  async readDtcCodes(): Promise<DtcCode[]> {
    const resp = await this.sendKwpRequest('1802FF00', 2200);
    if (!resp) {
      throw new Error('ЭБУ VAG не ответил на запрос ошибок (18 02 FF 00)');
    }
    if (resp[0] === 0x7f) {
      const nrc = (resp[2] ?? 0).toString(16).toUpperCase().padStart(2, '0');
      throw new Error(`ЭБУ VAG отклонил запрос ошибок (7F 18 ${nrc})`);
    }
    if (resp.length < 2 || resp[0] !== 0x58) {
      throw new Error(`Некорректный ответ ЭБУ VAG на запрос ошибок (${_bytesToHex(resp)})`);
    }
    const count = resp[1];
    if (count === 0) return [];
    const maxEntries = Math.min(count, 64);
    const list: DtcCode[] = [];
    for (let i = 2; i + 2 < resp.length && list.length < maxEntries; i += 3) {
      const b1 = resp[i];
      const b2 = resp[i + 1];
      const st = resp[i + 2];
      if (b1 === 0 && b2 === 0) continue;
      const rawCode = (b1 << 8) | b2;
      const obdCode = _formatDtc2Bytes(b1, b2);
      const vagCode = String(rawCode).padStart(5, '0');
      const hasBaseObdMatch = Boolean(OBD2_DTC_DICTIONARY[obdCode]);
      const detail = lookupDtcDetail(obdCode, { system: 'engine', brand: 'generic' });
      const displayCode = hasBaseObdMatch || rawCode >= 0x4000 ? obdCode : `VAG ${vagCode}`;
      const desc =
        hasBaseObdMatch || (rawCode >= 0x4000 && detail.found)
          ? detail.description
          : `Код неисправности VAG (${vagCode} / ${obdCode})`;
      const isActive = (st & 0x60) !== 0;
      list.push({
        code: displayCode,
        vagCode,
        desc,
        ecu: `VAG 0x${this.moduleAddr.toString(16).toUpperCase().padStart(2, '0')}`,
        statusByte: st,
        isActive,
        statusText: isActive ? 'Активная (TP 2.0)' : 'Спорадическая / Сохранённая (TP 2.0)'
      });
    }
    return list;
  }

  async clearDtcCodes(): Promise<boolean> {
    const resp = await this.sendKwpRequest('14FF00', 2500);
    return Boolean(resp && resp.length >= 1 && resp[0] === 0x54);
  }

  async readEcuInfo(): Promise<EcuInfo> {
    const st = this._getElmState();
    return {
      protocol: this.profile.name,
      bus: `CAN 11-bit VAG TP 2.0 (TX:${this.txCanId || '—'} / RX:${this.rxCanId || '—'})`,
      vin: '—',
      calibrationId: this.ecuPartNumber || '—',
      ecuName:
        this.ecuDescription ||
        `VAG Module 0x${this.moduleAddr.toString(16).toUpperCase().padStart(2, '0')}`,
      adapter: st ? st.getSummary() : null
    };
  }
}
