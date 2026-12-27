/**
 * Безопасные сервисные процедуры трансмиссий ВАЗ по CAN 11-bit 500 кбод (7E1 / 7E9):
 *  1. АМТ ZF (`amt_zf_can`): пошаговая адаптация точки касания сцепления (`31 19 00` / `31 19 01` / `32 19` / `11 02`)
 *     с предварительной проверкой условий безопасности, чтением точки касания (`22 2E0C`) до и после,
 *     обработкой NRC `7F xx 78` (ResponsePending) и отменой с гарантированным StopRoutine (`32 19`).
 *  2. CVT / АКПП Jatco (`at_jatco_can`): сброс счётчика старения масла (`21 03` до -> `10 C0` + `3B 02 00 00 00 00` -> `21 03` после)
 *     с проверкой неподвижности, остановленного ДВС и обработкой NRC.
 */

import { getActiveElmOptions, getSpacesAtCommand } from '../elm-options';
import type { ElmTransportLike } from '../types';
import { IsoTpParser } from './obd2';
import { computeAmtKissPointIndex, parseAmtKissPointReply } from './vaz-transmission-params';

export type TransmissionServiceProcedureId = 'amt_kiss_point_adaptation' | 'jatco_oil_aging_reset';

export type TransmissionServicePhase =
  | 'idle'
  | 'checking_preconditions'
  | 'preconditions_failed'
  | 'reading_before'
  | 'ready_to_confirm'
  | 'running'
  | 'finishing'
  | 'reading_after'
  | 'completed'
  | 'aborted'
  | 'error';

export type PreconditionStatus = 'pass' | 'warn' | 'fail';

export interface TransmissionPreconditionItem {
  id: string;
  label: string;
  status: PreconditionStatus;
  value: string;
  detail?: string;
}

export interface AmtKissPointValue {
  rawInc: number;
  index: number;
}

export interface AmtKissPointCheckResult {
  canProceed: boolean;
  checks: TransmissionPreconditionItem[];
  initialKissPoint: AmtKissPointValue | null;
  activeDtcCount: number;
}

export interface JatcoOilCounterReadResult {
  ok: boolean;
  supported: boolean;
  counter: number | null;
  nrc?: number;
  nrcHex?: string;
  error?: string;
  sentCommands: string[];
}

export interface TransmissionServiceSnapshot {
  procedureId: TransmissionServiceProcedureId;
  phase: TransmissionServicePhase;
  progress: number;
  message: string;
  detail?: string;
  nrc?: number;
  nrcHex?: string;
  rawErrorHex?: string;
  beforeLabel?: string;
  afterLabel?: string;
  postNotice?: string;
}

export interface AmtKissPointRunOptions {
  /** Текущая скорость автомобиля (км/ч). Строго обязательна и должна быть равна 0 */
  speed: number;
  /** Явное подтверждение пользователя после проверки условий и удержания тормоза */
  confirmed: boolean;
  /** Начальное значение точки касания (если уже прочитано на этапе проверки условий) */
  initialKissPoint?: AmtKissPointValue | null;
  /** Колбэк прогресса для UI */
  onStateChange?: (snapshot: TransmissionServiceSnapshot) => void;
  /** Сигнал отмены (при срабатывании отправляется StopRoutine `32 19`) */
  signal?: AbortSignal;
  /** Задержка (переопределяется в unit-тестах) */
  delayFn?: (ms: number) => Promise<void>;
  /** Интервал опроса `31 19 01`, мс (по умолчанию 250) */
  pollIntervalMs?: number;
  /** Максимальное число циклов опроса (по умолчанию 120 ≈ 30 с) */
  maxPolls?: number;
  /** Пауза после команды перезагрузки ЭБУ `11 02`, мс (по умолчанию 1000) */
  resetDelayMs?: number;
}

export interface AmtKissPointRunResult {
  ok: boolean;
  aborted: boolean;
  phase: TransmissionServicePhase;
  message: string;
  before: AmtKissPointValue | null;
  after: AmtKissPointValue | null;
  nrc?: number;
  nrcHex?: string;
  rawErrorHex?: string;
  postNotice?: string;
  sentCommands: string[];
}

export interface JatcoOilResetRunOptions {
  /** Текущая скорость автомобиля (км/ч). Строго обязательна и должна быть равна 0 */
  speed: number;
  /** Текущие обороты ДВС (если известны). При > 0 процедура блокируется */
  rpm?: number;
  /** Явное подтверждение пользователя */
  confirmed: boolean;
  /** Предварительно прочитанное значение счётчика до сброса (если уже получено) */
  beforeCounter?: number | null;
  /** Колбэк прогресса для UI */
  onStateChange?: (snapshot: TransmissionServiceSnapshot) => void;
  /** Задержка (переопределяется в unit-тестах) */
  delayFn?: (ms: number) => Promise<void>;
  /** Пауза при ожидании NRC 78, мс (по умолчанию 350) */
  pendingDelayMs?: number;
  /** Пауза после сброса перед повторным чтением `21 03`, мс (по умолчанию 500) */
  postResetDelayMs?: number;
  /** Максимум повторов при одиночном `7F xx 78` (по умолчанию 6) */
  maxPendingRetries?: number;
}

export interface JatcoOilResetRunResult {
  ok: boolean;
  phase: TransmissionServicePhase;
  message: string;
  beforeCounter: number | null;
  afterCounter: number | null;
  verifiedZero: boolean;
  nrc?: number;
  nrcHex?: string;
  rawErrorHex?: string;
  sentCommands: string[];
}

export type CanServiceReply =
  | { kind: 'positive'; payload: Uint8Array }
  | { kind: 'pending'; sid: number; rawHex: string }
  | {
      kind: 'negative';
      sid: number;
      nrc: number;
      nrcHex: string;
      rawHex: string;
      message: string;
    }
  | { kind: 'bus_error'; message: string }
  | { kind: 'no_data' };

const TX_ID = '7E1';
const RX_ID = '7E9';

const UDS_NRC_DESCRIPTIONS: Readonly<Record<number, string>> = Object.freeze({
  16: 'Общий отказ ЭБУ',
  17: 'Сервис не поддерживается данным блоком',
  18: 'Подфункция не поддерживается',
  19: 'Некорректная длина или формат сообщения',
  20: 'Ответ превышает допустимую длину',
  33: 'Блок занят, повторите запрос',
  34: 'Условия выполнения процедуры не соблюдены',
  36: 'Нарушена последовательность команд',
  49: 'Запрос вне допустимого диапазона (функция не поддерживается)',
  51: 'Требуется доступ безопасности (Security Access)',
  53: 'Неверный ключ доступа',
  54: 'Превышено число попыток доступа',
  55: 'Таймер блокировки доступа не истёк',
  112: 'Загрузка / запись отклонена',
  114: 'Ошибка записи в энергонезависимую память',
  120: 'Ожидание ответа ЭБУ (Response Pending)',
  126: 'Подфункция не поддерживается в текущей сессии',
  127: 'Сервис не поддерживается в текущей диагностической сессии',
  129: 'Обороты двигателя слишком высоки',
  130: 'Обороты двигателя слишком низки',
  131: 'Двигатель запущен (требуется заглушить ДВС)',
  132: 'Двигатель не запущен (требуется работающий ДВС)',
  136: 'Скорость автомобиля слишком высока (требуется 0 км/ч)',
  137: 'Педаль акселератора нажата',
  138: 'Селектор КПП не в положении N / P',
  143: 'Педаль тормоза не нажата',
  146: 'Напряжение бортовой сети слишком высоко',
  147: 'Напряжение бортовой сети слишком низко'
});

/** Возвращает понятное описание кода отрицательного ответа UDS/KWP (NRC) */
export function decodeUdsNrc(nrc: number): string {
  const code = nrc & 0xff;
  const hex = code.toString(16).toUpperCase().padStart(2, '0');
  const desc = UDS_NRC_DESCRIPTIONS[code];
  return desc ? `${desc} (NRC 0x${hex})` : `Отрицательный ответ ЭБУ (NRC 0x${hex})`;
}

function cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/[\r\n>]/g, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function isCanBusFatal(raw: string | null | undefined): boolean {
  return /CAN\s*ERROR|BUS\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
    String(raw || '')
  );
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

function u16be(b: Uint8Array, off: number): number {
  return ((b[off] << 8) | b[off + 1]) >>> 0;
}

function s16be(b: Uint8Array, off: number): number {
  const v = (b[off] << 8) | b[off + 1];
  return v >= 0x8000 ? v - 0x10000 : v;
}

function u32be(b: Uint8Array, off: number): number {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

/**
 * Классифицирует CAN-ответ на диагностический сервис UDS/KWP:
 * корректно отделяет положительный ответ (включая склеенный с ведущим `7F <SID> 78`),
 * одиночный `7F <SID> 78` (ResponsePending), финальный отрицательный `7F <SID> <NRC>`,
 * ошибку шины и отсутствие данных.
 */
export function classifyCanServiceReply(
  rawResp: string | null | undefined,
  reqSidHex: string,
  rxId = RX_ID
): CanServiceReply {
  if (isCanBusFatal(rawResp)) {
    return { kind: 'bus_error', message: `Ошибка шины CAN: ${String(rawResp || '').trim()}` };
  }
  const sidUpper = reqSidHex.slice(0, 2).toUpperCase();
  const reqSidNum = Number.parseInt(sidUpper, 16);
  const posSidNum = (reqSidNum + 0x40) & 0xff;

  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) {
    return { kind: 'no_data' };
  }

  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', sidUpper);
  const preferredKeys = [rxId.toUpperCase(), 'DEFAULT'];
  const ordered: Uint8Array[] = [];
  for (const key of preferredKeys) {
    const val = parsed.get(key);
    if (val) ordered.push(val);
  }
  for (const [key, val] of parsed.entries()) {
    if (!preferredKeys.includes(key)) ordered.push(val);
  }

  // 1) Положительный ответ (IsoTpParser уже очищает ведущие 7F <SID> 78)
  for (const bytes of ordered) {
    if (bytes.length >= 1 && bytes[0] === posSidNum) {
      return { kind: 'positive', payload: bytes };
    }
  }

  // 2) Отрицательный ответ (не 0x78) из разобранных ISO-TP кадров
  for (const bytes of ordered) {
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSidNum && bytes[2] !== 0x78) {
      const nrc = bytes[2];
      const nrcHex = nrc.toString(16).toUpperCase().padStart(2, '0');
      return {
        kind: 'negative',
        sid: reqSidNum,
        nrc,
        nrcHex,
        rawHex: bytesToHex(bytes.subarray(0, 3)),
        message: decodeUdsNrc(nrc)
      };
    }
  }

  // 3) Фолбэк-поиск 7F <SID> <NRC> в сырой hex-строке
  const clean = cleanHex(rawResp);
  const reNeg = new RegExp(`7F${sidUpper}([0-9A-F]{2})`, 'g');
  let sawPending = false;
  let match = reNeg.exec(clean);
  while (match) {
    const nrcHex = match[1];
    if (nrcHex === '78') {
      sawPending = true;
    } else {
      const nrc = Number.parseInt(nrcHex, 16);
      return {
        kind: 'negative',
        sid: reqSidNum,
        nrc,
        nrcHex,
        rawHex: `7F${sidUpper}${nrcHex}`,
        message: decodeUdsNrc(nrc)
      };
    }
    match = reNeg.exec(clean);
  }

  // 4) Пришёл только 7F <SID> 78 (ResponsePending) без последующего финального кадра
  if (sawPending) {
    return {
      kind: 'pending',
      sid: reqSidNum,
      rawHex: `7F${sidUpper}78`
    };
  }

  return { kind: 'no_data' };
}

/** Инициализация CAN-канала 7E1 -> 7E9 для сервисных процедур трансмиссии */
async function initTransmissionCanChannel(
  elm: ElmTransportLike,
  options?: { extendedTimeout?: boolean; openSession?: boolean; sentCommands?: string[] }
): Promise<{ ok: boolean; nrc?: number; nrcHex?: string; rawErrorHex?: string; error?: string }> {
  const elmOpts = getActiveElmOptions();
  const spacesCmd = getSpacesAtCommand(elmOpts);
  const stVal = options?.extendedTimeout ? 'FA' : '64';

  await elm.send('AT PC', 400).catch(() => '');
  for (const cmd of [
    'AT E0',
    'AT L0',
    spacesCmd,
    'AT H1',
    'AT SP 6',
    'AT AL',
    'AT D0',
    'AT AT 1',
    `AT ST ${stVal}`,
    'AT SW 00',
    `AT SH ${TX_ID}`,
    `AT CRA ${RX_ID}`,
    `AT FCSH ${TX_ID}`,
    'AT FCSD 30 00 00',
    'AT FCSM 1',
    'AT CAF 1'
  ]) {
    await elm.send(cmd, 500).catch(() => '');
  }

  if (options?.openSession === false) {
    return { ok: true };
  }

  options?.sentCommands?.push('10C0');
  const rawSds = await elm.send('10C0', 1800).catch(() => '');
  const sdsReply = classifyCanServiceReply(rawSds, '10', RX_ID);
  if (sdsReply.kind === 'positive') {
    return { ok: true };
  }
  if (sdsReply.kind === 'negative') {
    return {
      ok: false,
      nrc: sdsReply.nrc,
      nrcHex: sdsReply.nrcHex,
      rawErrorHex: sdsReply.rawHex,
      error: `Блок трансмиссии отклонил вход в диагностическую сессию (10 C0): ${sdsReply.message}`
    };
  }
  if (sdsReply.kind === 'bus_error') {
    return { ok: false, error: sdsReply.message };
  }
  return {
    ok: false,
    error: 'Блок трансмиссии (CAN 7E1/7E9) не ответил на открытие сессии (10 C0)'
  };
}

async function closeTransmissionCanChannel(elm: ElmTransportLike): Promise<void> {
  await elm.send('AT CRA', 400).catch(() => '');
  await elm.send('AT FCSM 0', 400).catch(() => '');
  await elm.send('AT PC', 400).catch(() => '');
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Проверяет условия безопасности перед запуском адаптации точки касания сцепления АМТ ZF.
 * Читает по CAN 7E1/7E9 скорость авто, обороты ДВС, передачу/селектор, ручник/педаль тормоза,
 * обороты первичного вала, наличие активных DTC и текущую точку касания (`22 2E0C`).
 */
export async function checkAmtKissPointPreconditions(
  elm: ElmTransportLike,
  options?: { engineSpeedKmh?: number; engineRpm?: number }
): Promise<AmtKissPointCheckResult> {
  if (!elm?.isConnected) {
    throw new Error('Адаптер не подключен');
  }

  const checks: TransmissionPreconditionItem[] = [];
  let initialKissPoint: AmtKissPointValue | null = null;
  let activeDtcCount = 0;

  const init = await initTransmissionCanChannel(elm, {
    extendedTimeout: false,
    openSession: true
  });
  if (!init.ok) {
    await closeTransmissionCanChannel(elm);
    return {
      canProceed: false,
      checks: [
        {
          id: 'tcu_link',
          label: 'Связь с ЭБУ АМТ (7E1/7E9)',
          status: 'fail',
          value: 'Нет связи',
          detail: init.error
        }
      ],
      initialKissPoint: null,
      activeDtcCount: 0
    };
  }

  const readDid = async (didHex: string): Promise<Uint8Array | null> => {
    const raw = await elm.send(`22${didHex}`, 1400).catch(() => '');
    const rep = classifyCanServiceReply(raw, '22', RX_ID);
    if (rep.kind !== 'positive' || rep.payload.length < 4) return null;
    const hi = Number.parseInt(didHex.slice(0, 2), 16);
    const lo = Number.parseInt(didHex.slice(2, 4), 16);
    if (rep.payload[1] !== hi || rep.payload[2] !== lo) return null;
    return rep.payload.subarray(3);
  };

  try {
    // 1. Автомобиль неподвижен (0 км/ч)
    const dSpeed = await readDid('2003');
    const tcuSpeed = dSpeed && dSpeed.length >= 2 ? u16be(dSpeed, 0) * 0.01 : null;
    const engSpeed =
      typeof options?.engineSpeedKmh === 'number' && Number.isFinite(options.engineSpeedKmh)
        ? options.engineSpeedKmh
        : null;

    if (engSpeed !== null && engSpeed > 0) {
      checks.push({
        id: 'vehicle_stopped',
        label: 'Автомобиль неподвижен',
        status: 'fail',
        value: `${engSpeed} км/ч`,
        detail: 'Остановите автомобиль до 0 км/ч перед адаптацией.'
      });
    } else if (tcuSpeed !== null) {
      const stopped = tcuSpeed <= 0.5;
      checks.push({
        id: 'vehicle_stopped',
        label: 'Автомобиль неподвижен',
        status: stopped ? 'pass' : 'fail',
        value: `${Math.round(tcuSpeed)} км/ч`,
        detail: stopped ? undefined : 'Скорость по датчику КПП не равна нулю.'
      });
    } else if (engSpeed === 0) {
      checks.push({
        id: 'vehicle_stopped',
        label: 'Автомобиль неподвижен',
        status: 'pass',
        value: '0 км/ч (по ЭБУ ДВС)'
      });
    } else {
      checks.push({
        id: 'vehicle_stopped',
        label: 'Автомобиль неподвижен',
        status: 'fail',
        value: 'Нет данных скорости',
        detail: 'Не удалось подтвердить нулевую скорость автомобиля.'
      });
    }

    // 2. Двигатель работает на холостом ходу
    const dRpm = await readDid('2002');
    const tcuRpm = dRpm && dRpm.length >= 2 ? Math.round(u16be(dRpm, 0) * 0.25) : null;
    const rpm =
      tcuRpm ??
      (typeof options?.engineRpm === 'number' && Number.isFinite(options.engineRpm)
        ? options.engineRpm
        : null);
    if (rpm === null) {
      checks.push({
        id: 'engine_idle',
        label: 'Двигатель работает на ХХ',
        status: 'warn',
        value: 'Нет данных об/мин',
        detail: 'Убедитесь, что двигатель запущен и работает устойчиво на холостом ходу.'
      });
    } else if (rpm < 400) {
      checks.push({
        id: 'engine_idle',
        label: 'Двигатель работает на ХХ',
        status: 'fail',
        value: `${rpm} об/мин`,
        detail: 'Для обучения точки касания двигатель должен быть запущен на холостом ходу.'
      });
    } else if (rpm > 1600) {
      checks.push({
        id: 'engine_idle',
        label: 'Двигатель работает на ХХ',
        status: 'fail',
        value: `${rpm} об/мин`,
        detail: 'Отпустите педаль акселератора и дождитесь оборотов холостого хода.'
      });
    } else {
      checks.push({
        id: 'engine_idle',
        label: 'Двигатель работает на ХХ',
        status: 'pass',
        value: `${rpm} об/мин`
      });
    }

    // 3. КПП в нейтральном положении
    const dGear = await readDid('2E1D');
    const dSel = await readDid('2E2F');
    const gearCode = dGear ? dGear[0] & 0x0f : null;
    const selCode = dSel ? dSel[0] & 0x0f : null;
    const isGearNeutral =
      gearCode !== null && (gearCode === 0 || (gearCode >= 8 && gearCode <= 10));
    const isSelNeutral = selCode === null || selCode === 2;
    if (gearCode === null && selCode === null) {
      checks.push({
        id: 'gear_neutral',
        label: 'КПП в нейтрали (N)',
        status: 'warn',
        value: 'Нет данных',
        detail: 'Убедитесь, что селектор переведён в положение N.'
      });
    } else if ((gearCode === null || isGearNeutral) && isSelNeutral) {
      checks.push({
        id: 'gear_neutral',
        label: 'КПП в нейтрали (N)',
        status: 'pass',
        value: 'Нейтраль (N)'
      });
    } else {
      checks.push({
        id: 'gear_neutral',
        label: 'КПП в нейтрали (N)',
        status: 'fail',
        value: selCode !== null && selCode !== 2 ? `Селектор #${selCode}` : `Передача #${gearCode}`,
        detail: 'Переведите селектор КПП в нейтральное положение N.'
      });
    }

    // 4. Стояночный тормоз и педаль тормоза (22 2C8A)
    const dBrakes = await readDid('2C8A');
    if (dBrakes) {
      const handbrake = (dBrakes[0] & 0x02) !== 0;
      const brakePedalCode = (dBrakes[0] & 0x30) >> 4;
      const brakePressed = brakePedalCode === 1;
      checks.push({
        id: 'parking_brake',
        label: 'Стояночный тормоз (ручник)',
        status: handbrake ? 'pass' : 'fail',
        value: handbrake ? 'Затянут' : 'Отпущен',
        detail: handbrake ? undefined : 'Затяните стояночный тормоз перед запуском адаптации.'
      });
      checks.push({
        id: 'brake_pedal',
        label: 'Педаль тормоза нажата',
        status: brakePressed ? 'pass' : 'fail',
        value: brakePressed ? 'Нажата' : 'Не нажата',
        detail: brakePressed
          ? 'Не отпускайте педаль тормоза до завершения процедуры.'
          : 'Нажмите и удерживайте педаль тормоза на всё время обучения.'
      });
    } else {
      checks.push({
        id: 'parking_brake',
        label: 'Стояночный тормоз и педаль тормоза',
        status: 'warn',
        value: 'Проверьте вручную',
        detail: 'Затяните ручник и удерживайте педаль тормоза до окончания процедуры.'
      });
    }

    // 5. Первичный вал КПП остановлен (0 об/мин)
    const dInShaft = await readDid('2E1F');
    if (dInShaft && dInShaft.length >= 2) {
      const inRpm = s16be(dInShaft, 0);
      const stopped = Math.abs(inRpm) <= 20;
      checks.push({
        id: 'input_shaft_zero',
        label: 'Первичный вал КПП остановлен',
        status: stopped ? 'pass' : 'fail',
        value: `${inRpm} об/мин`,
        detail: stopped ? undefined : 'Требуется 0 об/мин первичного вала.'
      });
    }

    // 6. Отсутствие активных ошибок в памяти АМТ
    let dtcChecked = false;
    const rawUdsDtc = await elm.send('1902FF', 1800).catch(() => '');
    const udsDtcRep = classifyCanServiceReply(rawUdsDtc, '19', RX_ID);
    if (udsDtcRep.kind === 'positive' && udsDtcRep.payload.length >= 3) {
      dtcChecked = true;
      for (let i = 3; i + 3 < udsDtcRep.payload.length; i += 4) {
        const statusMask = udsDtcRep.payload[i + 3];
        if ((statusMask & 0x09) !== 0) activeDtcCount += 1;
      }
    } else {
      const rawKwpDtc = await elm.send('1802FF00', 1800).catch(() => '');
      const kwpDtcRep = classifyCanServiceReply(rawKwpDtc, '18', RX_ID);
      if (kwpDtcRep.kind === 'positive' && kwpDtcRep.payload.length >= 2) {
        dtcChecked = true;
        const count = kwpDtcRep.payload[1];
        for (let i = 0; i < count && 2 + i * 3 + 2 < kwpDtcRep.payload.length; i++) {
          const st = kwpDtcRep.payload[2 + i * 3 + 2];
          if ((st & 0x60) !== 0) activeDtcCount += 1;
        }
      }
    }
    if (dtcChecked) {
      checks.push({
        id: 'no_active_dtc',
        label: 'Отсутствие активных ошибок АМТ',
        status: activeDtcCount === 0 ? 'pass' : 'fail',
        value: activeDtcCount === 0 ? 'Активных DTC нет' : `Активных DTC: ${activeDtcCount}`,
        detail:
          activeDtcCount === 0
            ? undefined
            : 'Устраните неисправности и сбросьте коды ошибок АМТ перед адаптацией.'
      });
    }

    // 7. Текущее значение точки касания сцепления (22 2E0C)
    const rawKiss = await elm.send('222E0C', 1400).catch(() => '');
    initialKissPoint = parseAmtKissPointReply(rawKiss, RX_ID);
  } finally {
    await closeTransmissionCanChannel(elm);
  }

  const canProceed = checks.length > 0 && !checks.some((c) => c.status === 'fail');
  return {
    canProceed,
    checks,
    initialKissPoint,
    activeDtcCount
  };
}

function formatKissPoint(val: AmtKissPointValue | null): string | undefined {
  if (!val) return undefined;
  return `${val.rawInc} inc (индекс ${val.index.toFixed(2)})`;
}

/**
 * State-machine выполнения адаптации точки касания сцепления АМТ ZF (`amt_zf_can`):
 *  10 C0 -> (22 2E0C) -> 31 19 00 -> цикл 31 19 01 (при 71 19 01 или 7F 31 78)
 *  -> при 71 19 / 71 19 02: 32 19 -> 22 2E0C (после) -> 11 02 (сброс ЭБУ).
 */
export async function runAmtKissPointAdaptation(
  elm: ElmTransportLike,
  options: AmtKissPointRunOptions
): Promise<AmtKissPointRunResult> {
  const sentCommands: string[] = [];
  const delayFn = options.delayFn ?? defaultDelay;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  const maxPolls = options.maxPolls ?? 120;
  const resetDelayMs = options.resetDelayMs ?? 1000;

  const emit = (
    phase: TransmissionServicePhase,
    progress: number,
    message: string,
    extra?: Partial<TransmissionServiceSnapshot>
  ) => {
    options.onStateChange?.({
      procedureId: 'amt_kiss_point_adaptation',
      phase,
      progress,
      message,
      ...extra
    });
  };

  if (!elm?.isConnected) {
    const msg = 'Адаптер не подключен';
    emit('error', 0, msg);
    return {
      ok: false,
      aborted: false,
      phase: 'error',
      message: msg,
      before: null,
      after: null,
      sentCommands
    };
  }
  if (!options.confirmed) {
    const msg = 'Процедура отменена: требуется явное подтверждение пользователя.';
    emit('error', 0, msg);
    return {
      ok: false,
      aborted: false,
      phase: 'error',
      message: msg,
      before: null,
      after: null,
      sentCommands
    };
  }
  if (typeof options.speed !== 'number' || !Number.isFinite(options.speed) || options.speed !== 0) {
    const msg =
      'Адаптация сцепления АМТ заблокирована: автомобиль должен быть неподвижен (0 км/ч).';
    emit('error', 0, msg);
    return {
      ok: false,
      aborted: false,
      phase: 'error',
      message: msg,
      before: null,
      after: null,
      sentCommands
    };
  }

  emit('running', 5, 'Подключение к ЭБУ АМТ (7E1/7E9) и открытие сессии 10 C0...');
  const init = await initTransmissionCanChannel(elm, {
    extendedTimeout: true,
    openSession: true,
    sentCommands
  });
  if (!init.ok) {
    await closeTransmissionCanChannel(elm);
    const msg = init.error || 'Не удалось открыть сессию ЭБУ АМТ';
    emit('error', 0, msg, {
      nrc: init.nrc,
      nrcHex: init.nrcHex,
      rawErrorHex: init.rawErrorHex
    });
    return {
      ok: false,
      aborted: false,
      phase: 'error',
      message: msg,
      before: options.initialKissPoint ?? null,
      after: null,
      nrc: init.nrc,
      nrcHex: init.nrcHex,
      rawErrorHex: init.rawErrorHex,
      sentCommands
    };
  }

  let before: AmtKissPointValue | null = options.initialKissPoint ?? null;
  let after: AmtKissPointValue | null = null;
  let routineStarted = false;

  const sendStopRoutine = async (): Promise<void> => {
    if (!elm.isConnected) return;
    sentCommands.push('3219');
    await elm.send('3219', 1500).catch(() => '');
  };

  try {
    // Считываем текущую точку касания до процедуры, если ещё не была считана
    if (!before) {
      sentCommands.push('222E0C');
      const rawBefore = await elm.send('222E0C', 1400).catch(() => '');
      before = parseAmtKissPointReply(rawBefore, RX_ID);
    }

    if (options.signal?.aborted) {
      const msg = 'Процедура отменена пользователем до запуска.';
      emit('aborted', 0, msg, { beforeLabel: formatKissPoint(before) });
      return {
        ok: false,
        aborted: true,
        phase: 'aborted',
        message: msg,
        before,
        after: null,
        sentCommands
      };
    }

    emit('running', 12, 'Запуск обучения точки касания (31 19 00). Удерживайте педаль тормоза!', {
      beforeLabel: formatKissPoint(before)
    });

    routineStarted = true;
    sentCommands.push('311900');
    let rawResp = await elm.send('311900', 2500).catch(() => '');

    let completedRoutine = false;
    let pollCount = 0;

    while (pollCount <= maxPolls) {
      const reply = classifyCanServiceReply(rawResp, '31', RX_ID);

      if (reply.kind === 'positive') {
        const p = reply.payload;
        // 71 19 (len 2) или 71 19 02 -> успешное завершение
        if (p.length === 2 && p[1] === 0x19) {
          completedRoutine = true;
          break;
        }
        if (p.length >= 3 && p[1] === 0x19 && p[2] === 0x02) {
          completedRoutine = true;
          break;
        }
        // 71 19 03 -> выполнение операции невозможно
        if (p.length >= 3 && p[1] === 0x19 && p[2] === 0x03) {
          const msg =
            'ЭБУ АМТ прервал адаптацию (код 71 19 03): выполнение невозможно. Проверьте удержание тормоза, нейтраль и работу ДВС на ХХ.';
          emit('error', 0, msg, {
            beforeLabel: formatKissPoint(before),
            rawErrorHex: bytesToHex(p.subarray(0, 3))
          });
          return {
            ok: false,
            aborted: false,
            phase: 'error',
            message: msg,
            before,
            after: null,
            rawErrorHex: bytesToHex(p.subarray(0, 3)),
            sentCommands
          };
        }
        // 71 19 01 -> процедура выполняется, продолжаем опрос 31 19 01
        if (p.length >= 3 && p[1] === 0x19 && p[2] === 0x01) {
          pollCount += 1;
          if (pollCount > maxPolls) break;
          const pct = Math.min(88, 15 + Math.round((pollCount / Math.min(maxPolls, 60)) * 73));
          emit(
            'running',
            pct,
            `Обучение точки касания выполняется (шаг ${pollCount})... Удерживайте педаль тормоза!`,
            { beforeLabel: formatKissPoint(before) }
          );
          if (options.signal?.aborted) {
            await sendStopRoutine();
            const msg = 'Процедура прервана пользователем (отправлена команда остановки 32 19).';
            emit('aborted', 0, msg, { beforeLabel: formatKissPoint(before) });
            return {
              ok: false,
              aborted: true,
              phase: 'aborted',
              message: msg,
              before,
              after: null,
              sentCommands
            };
          }
          await delayFn(pollIntervalMs);
          if (options.signal?.aborted) {
            await sendStopRoutine();
            const msg = 'Процедура прервана пользователем (отправлена команда остановки 32 19).';
            emit('aborted', 0, msg, { beforeLabel: formatKissPoint(before) });
            return {
              ok: false,
              aborted: true,
              phase: 'aborted',
              message: msg,
              before,
              after: null,
              sentCommands
            };
          }
          sentCommands.push('311901');
          rawResp = await elm.send('311901', 2500).catch(() => '');
          continue;
        }
        // Неожиданный положительный кадр
        const hex = bytesToHex(p);
        const msg = `Неожиданный ответ ЭБУ АМТ во время адаптации (${hex})`;
        emit('error', 0, msg, { beforeLabel: formatKissPoint(before), rawErrorHex: hex });
        return {
          ok: false,
          aborted: false,
          phase: 'error',
          message: msg,
          before,
          after: null,
          rawErrorHex: hex,
          sentCommands
        };
      }

      if (reply.kind === 'pending') {
        // NRC 7F 31 78 (ResponsePending) — ждём и продолжаем опрос статуса 31 19 01
        pollCount += 1;
        if (pollCount > maxPolls) break;
        const pct = Math.min(88, 15 + Math.round((pollCount / Math.min(maxPolls, 60)) * 73));
        emit(
          'running',
          pct,
          `ЭБУ АМТ обрабатывает процедуру (ожидание 7F 31 78, цикл ${pollCount})...`,
          { beforeLabel: formatKissPoint(before) }
        );
        if (options.signal?.aborted) {
          await sendStopRoutine();
          const msg = 'Процедура прервана пользователем (отправлена команда остановки 32 19).';
          emit('aborted', 0, msg, { beforeLabel: formatKissPoint(before) });
          return {
            ok: false,
            aborted: true,
            phase: 'aborted',
            message: msg,
            before,
            after: null,
            sentCommands
          };
        }
        await delayFn(pollIntervalMs);
        if (options.signal?.aborted) {
          await sendStopRoutine();
          const msg = 'Процедура прервана пользователем (отправлена команда остановки 32 19).';
          emit('aborted', 0, msg, { beforeLabel: formatKissPoint(before) });
          return {
            ok: false,
            aborted: true,
            phase: 'aborted',
            message: msg,
            before,
            after: null,
            sentCommands
          };
        }
        sentCommands.push('311901');
        rawResp = await elm.send('311901', 2500).catch(() => '');
        continue;
      }

      if (reply.kind === 'negative') {
        const msg = `ЭБУ АМТ отклонил адаптацию: ${reply.message}`;
        emit('error', 0, msg, {
          beforeLabel: formatKissPoint(before),
          nrc: reply.nrc,
          nrcHex: reply.nrcHex,
          rawErrorHex: reply.rawHex
        });
        return {
          ok: false,
          aborted: false,
          phase: 'error',
          message: msg,
          before,
          after: null,
          nrc: reply.nrc,
          nrcHex: reply.nrcHex,
          rawErrorHex: reply.rawHex,
          sentCommands
        };
      }

      if (reply.kind === 'bus_error') {
        emit('error', 0, reply.message, { beforeLabel: formatKissPoint(before) });
        return {
          ok: false,
          aborted: false,
          phase: 'error',
          message: reply.message,
          before,
          after: null,
          sentCommands
        };
      }

      const msg = 'ЭБУ АМТ не ответил во время адаптации точки касания (NO DATA).';
      emit('error', 0, msg, { beforeLabel: formatKissPoint(before) });
      return {
        ok: false,
        aborted: false,
        phase: 'error',
        message: msg,
        before,
        after: null,
        sentCommands
      };
    }

    if (!completedRoutine) {
      await sendStopRoutine();
      const msg = 'Превышено время ожидания завершения адаптации точки касания АМТ.';
      emit('error', 0, msg, { beforeLabel: formatKissPoint(before) });
      return {
        ok: false,
        aborted: false,
        phase: 'error',
        message: msg,
        before,
        after: null,
        sentCommands
      };
    }

    // Финализация: 32 19 -> чтение новой точки касания 22 2E0C -> перезагрузка ЭБУ 11 02
    emit(
      'finishing',
      92,
      'Завершение процедуры (32 19) и чтение нового значения точки касания...',
      {
        beforeLabel: formatKissPoint(before)
      }
    );
    await sendStopRoutine();
    routineStarted = false;

    sentCommands.push('222E0C');
    const rawAfter = await elm.send('222E0C', 1400).catch(() => '');
    after = parseAmtKissPointReply(rawAfter, RX_ID);

    emit('finishing', 96, 'Перезагрузка ЭБУ АМТ (11 02) для фиксации результатов...', {
      beforeLabel: formatKissPoint(before),
      afterLabel: formatKissPoint(after)
    });
    sentCommands.push('1102');
    await elm.send('1102', 2000).catch(() => '');
    if (resetDelayMs > 0) {
      await delayFn(resetDelayMs);
    }

    const postNotice =
      'ОБЯЗАТЕЛЬНО: выключите зажигание и подождите не менее 60 секунд (до отключения главного реле) для сохранения точки касания в энергонезависимой памяти ЭБУ АМТ.';
    const doneMsg = 'Адаптация точки касания сцепления АМТ успешно завершена.';
    emit('completed', 100, doneMsg, {
      beforeLabel: formatKissPoint(before),
      afterLabel: formatKissPoint(after),
      postNotice
    });

    return {
      ok: true,
      aborted: false,
      phase: 'completed',
      message: doneMsg,
      before,
      after,
      postNotice,
      sentCommands
    };
  } catch (err) {
    if (routineStarted) {
      await sendStopRoutine();
    }
    const msg = err instanceof Error ? err.message : String(err);
    emit('error', 0, `Ошибка адаптации: ${msg}`, { beforeLabel: formatKissPoint(before) });
    return {
      ok: false,
      aborted: false,
      phase: 'error',
      message: msg,
      before,
      after,
      sentCommands
    };
  } finally {
    await closeTransmissionCanChannel(elm);
  }
}

// ---------- Сервисная процедура сброса счётчика старения масла CVT / АКПП Jatco ----------

function parseJatcoOilCounterPayload(payload: Uint8Array): number | null {
  // Ожидаем `61 03 <b0 b1 b2 b3>` (6 байт) либо 2-байтный вариант `61 03 <hi lo>` (4 байта)
  if (payload.length >= 6 && payload[0] === 0x61 && payload[1] === 0x03) {
    return u32be(payload, 2);
  }
  if (payload.length >= 4 && payload[0] === 0x61 && payload[1] === 0x03) {
    return u16be(payload, 2);
  }
  return null;
}

async function readJatcoCounterInSession(
  elm: ElmTransportLike,
  sentCommands: string[],
  delayFn: (ms: number) => Promise<void>,
  pendingDelayMs: number,
  maxPendingRetries: number
): Promise<JatcoOilCounterReadResult> {
  for (let attempt = 0; attempt <= maxPendingRetries; attempt++) {
    sentCommands.push('2103');
    const raw = await elm.send('2103', 1800).catch(() => '');
    const rep = classifyCanServiceReply(raw, '21', RX_ID);
    if (rep.kind === 'positive') {
      const counter = parseJatcoOilCounterPayload(rep.payload);
      if (counter !== null) {
        return { ok: true, supported: true, counter, sentCommands };
      }
      return {
        ok: false,
        supported: false,
        counter: null,
        error: `Неожиданный формат ответа 61 03 (${bytesToHex(rep.payload)})`,
        sentCommands
      };
    }
    if (rep.kind === 'pending') {
      if (attempt < maxPendingRetries) {
        await delayFn(pendingDelayMs);
        continue;
      }
      return {
        ok: false,
        supported: true,
        counter: null,
        error: 'Превышено время ожидания ответа ЭБУ (7F 21 78) при чтении счётчика масла',
        sentCommands
      };
    }
    if (rep.kind === 'negative') {
      const unsupported = rep.nrc === 0x11 || rep.nrc === 0x12 || rep.nrc === 0x31;
      return {
        ok: false,
        supported: !unsupported,
        counter: null,
        nrc: rep.nrc,
        nrcHex: rep.nrcHex,
        error: rep.message,
        sentCommands
      };
    }
    if (rep.kind === 'bus_error') {
      return {
        ok: false,
        supported: false,
        counter: null,
        error: rep.message,
        sentCommands
      };
    }
    return {
      ok: false,
      supported: false,
      counter: null,
      error: 'ЭБУ трансмиссии не ответил на чтение счётчика старения масла (21 03)',
      sentCommands
    };
  }
  return {
    ok: false,
    supported: false,
    counter: null,
    error: 'Не удалось прочитать счётчик старения масла',
    sentCommands
  };
}

/** Читает текущее значение счётчика старения масла CVT / АКПП Jatco (`21 03`) */
export async function readJatcoOilAgingCounter(
  elm: ElmTransportLike,
  options?: {
    delayFn?: (ms: number) => Promise<void>;
    pendingDelayMs?: number;
    maxPendingRetries?: number;
  }
): Promise<JatcoOilCounterReadResult> {
  if (!elm?.isConnected) {
    throw new Error('Адаптер не подключен');
  }
  const sentCommands: string[] = [];
  const delayFn = options?.delayFn ?? defaultDelay;
  const pendingDelayMs = options?.pendingDelayMs ?? 350;
  const maxPendingRetries = options?.maxPendingRetries ?? 6;

  const init = await initTransmissionCanChannel(elm, {
    extendedTimeout: false,
    openSession: true,
    sentCommands
  });
  if (!init.ok) {
    await closeTransmissionCanChannel(elm);
    return {
      ok: false,
      supported: false,
      counter: null,
      nrc: init.nrc,
      nrcHex: init.nrcHex,
      error: init.error,
      sentCommands
    };
  }

  try {
    return await readJatcoCounterInSession(
      elm,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries
    );
  } finally {
    await closeTransmissionCanChannel(elm);
  }
}

/**
 * State-machine сброса счётчика старения масла CVT / АКПП Jatco (CAN 7E1/7E9):
 *  1. Проверка условий безопасности (0 км/ч, заглушённый ДВС, явное подтверждение).
 *  2. Чтение счётчика до сброса (`21 03`, с поддержкой `7F 21 78`).
 *  3. Сброс (`10 C0` + `3B 02 00 00 00 00`, ожидание `7B 02` с поддержкой `7F 3B 78`).
 *  4. Пауза и повторное чтение счётчика после сброса (`21 03`).
 */
export async function runJatcoOilAgingReset(
  elm: ElmTransportLike,
  options: JatcoOilResetRunOptions
): Promise<JatcoOilResetRunResult> {
  const sentCommands: string[] = [];
  const delayFn = options.delayFn ?? defaultDelay;
  const pendingDelayMs = options.pendingDelayMs ?? 350;
  const postResetDelayMs = options.postResetDelayMs ?? 500;
  const maxPendingRetries = options.maxPendingRetries ?? 6;

  const emit = (
    phase: TransmissionServicePhase,
    progress: number,
    message: string,
    extra?: Partial<TransmissionServiceSnapshot>
  ) => {
    options.onStateChange?.({
      procedureId: 'jatco_oil_aging_reset',
      phase,
      progress,
      message,
      ...extra
    });
  };

  if (!elm?.isConnected) {
    const msg = 'Адаптер не подключен';
    emit('error', 0, msg);
    return {
      ok: false,
      phase: 'error',
      message: msg,
      beforeCounter: null,
      afterCounter: null,
      verifiedZero: false,
      sentCommands
    };
  }
  if (!options.confirmed) {
    const msg = 'Сброс отменён: требуется явное подтверждение пользователя.';
    emit('error', 0, msg);
    return {
      ok: false,
      phase: 'error',
      message: msg,
      beforeCounter: null,
      afterCounter: null,
      verifiedZero: false,
      sentCommands
    };
  }
  if (typeof options.speed !== 'number' || !Number.isFinite(options.speed) || options.speed !== 0) {
    const msg = 'Сброс счётчика масла заблокирован: автомобиль должен быть неподвижен (0 км/ч).';
    emit('error', 0, msg);
    return {
      ok: false,
      phase: 'error',
      message: msg,
      beforeCounter: null,
      afterCounter: null,
      verifiedZero: false,
      sentCommands
    };
  }
  if (typeof options.rpm === 'number' && Number.isFinite(options.rpm) && options.rpm > 0) {
    const msg = `Сброс счётчика масла заблокирован: двигатель работает (${options.rpm} об/мин). Заглушите двигатель и включите зажигание.`;
    emit('error', 0, msg);
    return {
      ok: false,
      phase: 'error',
      message: msg,
      beforeCounter: null,
      afterCounter: null,
      verifiedZero: false,
      sentCommands
    };
  }

  emit('reading_before', 10, 'Открытие диагностической сессии CAN 7E1/7E9 (10 C0)...');
  const init = await initTransmissionCanChannel(elm, {
    extendedTimeout: true,
    openSession: true,
    sentCommands
  });
  if (!init.ok) {
    await closeTransmissionCanChannel(elm);
    const msg = init.error || 'Не удалось открыть сессию ЭБУ Jatco';
    emit('error', 0, msg, {
      nrc: init.nrc,
      nrcHex: init.nrcHex,
      rawErrorHex: init.rawErrorHex
    });
    return {
      ok: false,
      phase: 'error',
      message: msg,
      beforeCounter: options.beforeCounter ?? null,
      afterCounter: null,
      verifiedZero: false,
      nrc: init.nrc,
      nrcHex: init.nrcHex,
      rawErrorHex: init.rawErrorHex,
      sentCommands
    };
  }

  let beforeCounter: number | null = options.beforeCounter ?? null;
  let afterCounter: number | null = null;

  try {
    // Шаг 1: чтение счётчика до сброса (если не было передано заранее)
    if (beforeCounter === null) {
      emit('reading_before', 25, 'Чтение текущего счётчика старения масла (21 03)...');
      const beforeRead = await readJatcoCounterInSession(
        elm,
        sentCommands,
        delayFn,
        pendingDelayMs,
        maxPendingRetries
      );
      if (beforeRead.ok) {
        beforeCounter = beforeRead.counter;
      }
    }

    const beforeLabel = beforeCounter !== null ? String(beforeCounter) : 'недоступно';
    emit('running', 50, 'Отправка команды сброса счётчика старения масла (3B 02 00 00 00 00)...', {
      beforeLabel
    });

    // Шаг 2: отправка команды сброса `3B 02 00 00 00 00` с обработкой NRC 78
    let resetAccepted = false;
    for (let attempt = 0; attempt <= maxPendingRetries; attempt++) {
      sentCommands.push('3B0200000000');
      const rawReset = await elm.send('3B0200000000', 2500).catch(() => '');
      const rep = classifyCanServiceReply(rawReset, '3B', RX_ID);

      if (rep.kind === 'positive') {
        if (rep.payload.length >= 2 && rep.payload[1] === 0x02) {
          resetAccepted = true;
          break;
        }
        // Некоторые ЭБУ отвечают коротким `7B`
        if (rep.payload.length === 1 && rep.payload[0] === 0x7b) {
          resetAccepted = true;
          break;
        }
        const hex = bytesToHex(rep.payload);
        const msg = `Неожиданный ответ ЭБУ на команду сброса (${hex})`;
        emit('error', 0, msg, { beforeLabel, rawErrorHex: hex });
        return {
          ok: false,
          phase: 'error',
          message: msg,
          beforeCounter,
          afterCounter: null,
          verifiedZero: false,
          rawErrorHex: hex,
          sentCommands
        };
      }

      if (rep.kind === 'pending') {
        emit(
          'running',
          62,
          `ЭБУ обрабатывает сброс (ожидание 7F 3B 78, попытка ${attempt + 1})...`,
          { beforeLabel }
        );
        await delayFn(pendingDelayMs);
        // Проверяем, не обнулился ли уже счётчик после обработки pending
        const probe = await readJatcoCounterInSession(
          elm,
          sentCommands,
          delayFn,
          pendingDelayMs,
          1
        );
        if (probe.ok && probe.counter === 0) {
          afterCounter = 0;
          resetAccepted = true;
          break;
        }
        if (attempt < maxPendingRetries) {
          continue;
        }
        const msg = 'Превышено время ожидания подтверждения сброса (7F 3B 78).';
        emit('error', 0, msg, { beforeLabel });
        return {
          ok: false,
          phase: 'error',
          message: msg,
          beforeCounter,
          afterCounter: probe.counter,
          verifiedZero: false,
          sentCommands
        };
      }

      if (rep.kind === 'negative') {
        const msg = `ЭБУ Jatco отклонил сброс счётчика масла: ${rep.message}`;
        emit('error', 0, msg, {
          beforeLabel,
          nrc: rep.nrc,
          nrcHex: rep.nrcHex,
          rawErrorHex: rep.rawHex
        });
        return {
          ok: false,
          phase: 'error',
          message: msg,
          beforeCounter,
          afterCounter: null,
          verifiedZero: false,
          nrc: rep.nrc,
          nrcHex: rep.nrcHex,
          rawErrorHex: rep.rawHex,
          sentCommands
        };
      }

      if (rep.kind === 'bus_error') {
        emit('error', 0, rep.message, { beforeLabel });
        return {
          ok: false,
          phase: 'error',
          message: rep.message,
          beforeCounter,
          afterCounter: null,
          verifiedZero: false,
          sentCommands
        };
      }

      const msg = 'ЭБУ Jatco не ответил на команду сброса счётчика старения масла (NO DATA).';
      emit('error', 0, msg, { beforeLabel });
      return {
        ok: false,
        phase: 'error',
        message: msg,
        beforeCounter,
        afterCounter: null,
        verifiedZero: false,
        sentCommands
      };
    }

    if (!resetAccepted) {
      const msg = 'Сброс счётчика старения масла не был подтверждён ЭБУ.';
      emit('error', 0, msg, { beforeLabel });
      return {
        ok: false,
        phase: 'error',
        message: msg,
        beforeCounter,
        afterCounter: null,
        verifiedZero: false,
        sentCommands
      };
    }

    // Шаг 3: пауза и контрольное чтение счётчика после сброса
    if (afterCounter === null) {
      if (postResetDelayMs > 0) {
        await delayFn(postResetDelayMs);
      }
      emit(
        'reading_after',
        85,
        'Контрольное чтение счётчика старения масла после сброса (21 03)...',
        {
          beforeLabel
        }
      );
      const afterRead = await readJatcoCounterInSession(
        elm,
        sentCommands,
        delayFn,
        pendingDelayMs,
        maxPendingRetries
      );
      if (afterRead.ok) {
        afterCounter = afterRead.counter;
      }
    }

    const afterLabel = afterCounter !== null ? String(afterCounter) : 'не прочитано';
    const verifiedZero = afterCounter === 0;
    const summaryMsg = verifiedZero
      ? `Счётчик старения масла сброшен и подтверждён (было: ${beforeLabel} → стало: 0).`
      : afterCounter !== null
        ? `Команда сброса принята ЭБУ (было: ${beforeLabel} → стало: ${afterLabel}).`
        : `Команда сброса принята ЭБУ (было: ${beforeLabel}, контрольное чтение 21 03 недоступно).`;

    emit('completed', 100, summaryMsg, {
      beforeLabel,
      afterLabel,
      postNotice:
        'Выключите зажигание на 15–30 секунд для фиксации данных в памяти блока управления.'
    });

    return {
      ok: true,
      phase: 'completed',
      message: summaryMsg,
      beforeCounter,
      afterCounter,
      verifiedZero,
      sentCommands
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit('error', 0, `Ошибка сброса счётчика масла: ${msg}`);
    return {
      ok: false,
      phase: 'error',
      message: msg,
      beforeCounter,
      afterCounter,
      verifiedZero: false,
      sentCommands
    };
  } finally {
    await closeTransmissionCanChannel(elm);
  }
}

export { computeAmtKissPointIndex, parseAmtKissPointReply };
