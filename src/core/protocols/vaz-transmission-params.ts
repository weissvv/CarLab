/**
 * Парсеры живых параметров и группы оптимизированного опроса трансмиссий ВАЗ по CAN 11-bit (7E1/7E9):
 *  - АМТ ZF (`amt_zf_can`): UDS ReadDataByIdentifier `22 2001..2E2F` с разбиением на подгруппы
 *    для быстрого опроса без перегрузки CAN-шины и BLE-канала;
 *  - АКПП Jatco AY-K3 (`at_jatco_can`): KWP-over-CAN `21 01` (единый многокадровый ISO-TP пакет)
 *    с логической группировкой 56 параметров по категориям.
 */

import { IsoTpParser } from './obd2';

export interface TransmissionParamItem {
  id: string;
  label: string;
  value: string;
  numericValue?: number;
  unit?: string;
  status?: 'ok' | 'warn' | 'info' | 'neutral';
  category?: string;
}

export interface TransmissionParamGroup {
  id: string;
  label: string;
  shortLabel: string;
  paramCmds: readonly string[];
}

export const AMT_ZF_CATEGORIES = {
  clutch_wear: 'Сцепление и износ',
  kiss_point: 'Точка касания и положения',
  actuators: 'Актуаторы выбора и включения',
  shafts_gears: 'Валы, скорости и передачи',
  status_flags: 'Статусы, моменты и флаги'
} as const;

export const JATCO_AYK3_CATEGORIES = {
  overview: 'Основное',
  speeds_torque: 'Скорости, валы и моменты',
  hydraulics: 'Давление и соленоиды',
  switches_modes: 'Селектор, режимы и флаги'
} as const;

/** Группы опроса АМТ ZF: по умолчанию опрашивается компактный обзор (10 DID) вместо всех 79 DID */
export const AMT_ZF_PARAM_GROUPS: readonly TransmissionParamGroup[] = Object.freeze([
  {
    id: 'amt_overview',
    label: 'Основное (быстрый опрос)',
    shortLabel: 'Основное',
    paramCmds: [
      '222E1D',
      '222E2F',
      '222E1B',
      '222C7A',
      '222E0C',
      '222E14',
      '222E1F',
      '222D08',
      '222E11',
      '222D96'
    ]
  },
  {
    id: 'amt_clutch_wear',
    label: AMT_ZF_CATEGORIES.clutch_wear,
    shortLabel: 'Сцепление и износ',
    paramCmds: [
      '222C7A',
      '222E1B',
      '222E03',
      '222D87',
      '222E02',
      '222E16',
      '222E04',
      '222E2D',
      '222E2C',
      '222E05',
      '222E06',
      '222E2E'
    ]
  },
  {
    id: 'amt_kiss_point',
    label: AMT_ZF_CATEGORIES.kiss_point,
    shortLabel: 'Точка касания',
    paramCmds: [
      '222E0C',
      '222E14',
      '222E15',
      '222E1A',
      '222E12',
      '222E13',
      '222E2A',
      '222E2B',
      '222E11'
    ]
  },
  {
    id: 'amt_actuators',
    label: AMT_ZF_CATEGORIES.actuators,
    shortLabel: 'Актуаторы',
    paramCmds: [
      '222E0A',
      '222E0B',
      '222D8A',
      '222D8C',
      '222E17',
      '222E18',
      '222E21',
      '222E22',
      '222E23',
      '222E24',
      '222E25',
      '222E26',
      '222E27',
      '222E28',
      '222E29',
      '222DB0'
    ]
  },
  {
    id: 'amt_shafts_gears',
    label: AMT_ZF_CATEGORIES.shafts_gears,
    shortLabel: 'Валы и передачи',
    paramCmds: [
      '222E1D',
      '222E1C',
      '222D8E',
      '222E2F',
      '222C05',
      '222002',
      '222E1F',
      '222D08',
      '222003',
      '222D43',
      '222D44',
      '222D45',
      '222D46',
      '222C01',
      '222C4E'
    ]
  },
  {
    id: 'amt_status_flags',
    label: AMT_ZF_CATEGORIES.status_flags,
    shortLabel: 'Статусы и флаги',
    paramCmds: [
      '222D93',
      '222E10',
      '222E08',
      '222E07',
      '222005',
      '222D96',
      '22205E',
      '222001',
      '222C4D',
      '22202E',
      '222044',
      '222004',
      '222037',
      '222063',
      '222064',
      '222C1D',
      '222C1E',
      '222C7C',
      '222C8A',
      '222026',
      '222C34',
      '222D91',
      '222DAE',
      '222DA8',
      '222DA9',
      '222C89',
      '222E19'
    ]
  }
]);

export const AMT_ZF_ALL_PARAM_CMDS: readonly string[] = Object.freeze(
  Array.from(new Set(AMT_ZF_PARAM_GROUPS.slice(1).flatMap((g) => Array.from(g.paramCmds))))
);

/** Группы отображения АКПП Jatco AY-K3 (все данные приходят в одном многокадровом ответе `2101`) */
export const JATCO_AYK3_PARAM_GROUPS: readonly TransmissionParamGroup[] = Object.freeze([
  {
    id: 'jatco_overview',
    label: 'Основное (ключевые параметры)',
    shortLabel: 'Основное',
    paramCmds: ['2101']
  },
  {
    id: 'jatco_speeds_torque',
    label: JATCO_AYK3_CATEGORIES.speeds_torque,
    shortLabel: 'Валы и моменты',
    paramCmds: ['2101']
  },
  {
    id: 'jatco_hydraulics',
    label: JATCO_AYK3_CATEGORIES.hydraulics,
    shortLabel: 'Давление и соленоиды',
    paramCmds: ['2101']
  },
  {
    id: 'jatco_switches_modes',
    label: JATCO_AYK3_CATEGORIES.switches_modes,
    shortLabel: 'Селектор и режимы',
    paramCmds: ['2101']
  },
  {
    id: 'jatco_all',
    label: 'Все параметры (56)',
    shortLabel: 'Все',
    paramCmds: ['2101']
  }
]);

// ---------- Бинарные и CAN-утилиты ----------

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function u16be(b: Uint8Array, off: number): number {
  return ((b[off] << 8) | b[off + 1]) >>> 0;
}

function s16be(b: Uint8Array, off: number): number {
  const v = (b[off] << 8) | b[off + 1];
  return v >= 0x8000 ? v - 0x10000 : v;
}

function s8(b: Uint8Array, off: number): number {
  const v = b[off];
  return v >= 0x80 ? v - 0x100 : v;
}

function u24be(b: Uint8Array, off: number): number {
  return ((b[off] << 16) | (b[off + 1] << 8) | b[off + 2]) >>> 0;
}

function u32be(b: Uint8Array, off: number): number {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

/** Смещённое 16-битное беззнаковое значение (ноль закодирован как 0x8000) */
function offsetU16be(b: Uint8Array, off: number): number {
  return (u16be(b, off) ^ 0x8000) & 0xffff;
}

/** Смещённое 32-битное беззнаковое значение (ноль закодирован как 0x80000000) */
function offsetU32be(b: Uint8Array, off: number): number {
  return (u32be(b, off) ^ 0x80000000) >>> 0;
}

function onOff(v: boolean): string {
  return v ? 'Вкл' : 'Выкл';
}

function yesNo(v: boolean): string {
  return v ? 'Да' : 'Нет';
}

function extractCanFrame(
  rawResp: string | null | undefined,
  reqSidHex: string,
  expectedRespSid: number,
  sub1?: number,
  sub2?: number,
  preferredRxId = '7E9'
): Uint8Array | null {
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) return null;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidHex);
  const preferredKeys = [preferredRxId.toUpperCase(), 'DEFAULT'];
  const ordered: Uint8Array[] = [];
  for (const key of preferredKeys) {
    const val = parsed.get(key);
    if (val) ordered.push(val);
  }
  for (const [key, val] of parsed.entries()) {
    if (!preferredKeys.includes(key)) ordered.push(val);
  }
  for (const bytes of ordered) {
    if (!bytes || bytes.length < 1) continue;
    if (bytes[0] !== expectedRespSid) continue;
    if (sub1 !== undefined && (bytes.length < 2 || bytes[1] !== sub1)) continue;
    if (sub2 !== undefined && (bytes.length < 3 || bytes[2] !== sub2)) continue;
    return bytes;
  }
  return null;
}

/** Индекс точки касания сцепления АМТ по значению DID 22 2E0C (нормальный диапазон ~491..810) */
export function computeAmtKissPointIndex(rawInc: number): number {
  return round2((rawInc + 35340) / 93);
}

/** Извлекает сырое значение точки касания сцепления из ответа на `22 2E0C` */
export function parseAmtKissPointReply(
  rawResp: string | null | undefined,
  rxId = '7E9'
): { rawInc: number; index: number } | null {
  const p = extractCanFrame(rawResp, '22', 0x62, 0x2e, 0x0c, rxId);
  if (!p || p.length < 5) return null;
  const rawInc = u16be(p, 3);
  return { rawInc, index: computeAmtKissPointIndex(rawInc) };
}

// ---------- Декодеры перечислений АМТ ZF ----------

function decodeAmtGearBasic(code: number): string {
  switch (code & 0x07) {
    case 0:
      return 'Нейтраль (N)';
    case 1:
      return '1-я передача';
    case 2:
      return '2-я передача';
    case 3:
      return '3-я передача';
    case 4:
      return '4-я передача';
    case 5:
      return '5-я передача';
    case 6:
      return 'Задняя (R)';
    default:
      return 'Недостоверно';
  }
}

function decodeAmtGearActual(code: number): string {
  const c = code & 0x0f;
  if (c <= 7) return decodeAmtGearBasic(c);
  if (c === 8) return 'Нейтраль (линия 1–2)';
  if (c === 9) return 'Нейтраль (линия 3–4)';
  if (c === 10) return 'Нейтраль (линия 5–R)';
  return `Код ${c}`;
}

function decodeAmtSelector(code: number): string {
  switch (code & 0x0f) {
    case 0:
      return 'Паркинг (P)';
    case 1:
      return 'Задний ход (R)';
    case 2:
      return 'Нейтраль (N)';
    case 3:
      return 'Автомат (A / D)';
    case 4:
      return 'Ручной режим (M)';
    case 5:
      return 'Ручной (+)';
    case 6:
      return 'Ручной (−)';
    default:
      return 'Недоступно';
  }
}

function decodeAmtShiftRod(code: number): string {
  switch (code) {
    case 0:
      return 'Паркинг (P)';
    case 1:
      return 'Задняя (R)';
    case 2:
      return 'Нейтраль (N)';
    case 3:
      return 'Движение (D)';
    case 4:
      return '4-я передача';
    case 5:
      return '3-я передача';
    case 6:
      return '2-я передача';
    case 7:
      return '1-я передача';
    case 8:
      return 'Промежуточное (P/R–N/R)';
    case 9:
      return 'Промежуточное (N/D)';
    case 10:
      return 'Промежуточное';
    case 11:
      return 'Ручной режим';
    case 12:
      return '6-я передача';
    case 13:
      return '7-я передача';
    case 14:
      return '5-я передача';
    case 15:
      return 'Недоступно';
    default:
      return `Код ${code}`;
  }
}

function decodeAmtDirection(code: number): string {
  switch (code & 0x0f) {
    case 0:
      return 'Вперёд';
    case 1:
      return 'Назад';
    case 2:
      return 'Нейтраль';
    case 3:
      return 'Не определено';
    case 4:
      return 'Ошибка выбора';
    default:
      return `Код ${code & 0x0f}`;
  }
}

function decodeAmtTcuMode(code: number): {
  text: string;
  status: 'ok' | 'warn' | 'info' | 'neutral';
} {
  switch (code & 0x0f) {
    case 0:
      return { text: 'Штатная работа', status: 'ok' };
    case 1:
      return { text: 'Ожидание', status: 'neutral' };
    case 2:
      return { text: 'Инициализация', status: 'info' };
    case 3:
      return { text: 'Аварийный режим', status: 'warn' };
    case 4:
      return { text: 'Выключение', status: 'info' };
    case 5:
      return { text: 'Отключён', status: 'neutral' };
    case 6:
      return { text: 'Заводской режим (EOL)', status: 'info' };
    default:
      return { text: `Код ${code & 0x0f}`, status: 'neutral' };
  }
}

function decodeAmtClutchActuatorStatus(d: Uint8Array): { text: string; warn: boolean } {
  const flags: string[] = [];
  let warn = false;
  const b0 = d[0] ?? 0;
  const b1 = d[1] ?? 0;
  const b2 = d[2] ?? 0;

  if (b0 & 0x01) flags.push('инициализация завершена');
  if (b0 & 0x02) flags.push('разомкнуто');
  if (b0 & 0x04) flags.push('в покое');
  if (b0 & 0x08) flags.push('идёт инициализация');
  if (b0 & 0x10) flags.push('движение привода');
  if (b0 & 0x20) flags.push('сомкнуто');
  if (b0 & 0x80) {
    flags.push('ошибка положения');
    warn = true;
  }

  if (b1 & 0x01) flags.push('отклонение регулятора');
  if (b1 & 0x02) {
    flags.push('ошибка отклонения');
    warn = true;
  }
  if (b1 & 0x08) flags.push('регулятор активен');

  if (b2 & 0x01) flags.push('обучено выкл.');
  if (b2 & 0x02) flags.push('обучено вкл.');

  return {
    text: flags.length > 0 ? flags.join(', ') : 'Норма (нет активных флагов)',
    warn
  };
}

function decodeAmtBlockedGear(mask: number): { text: string; warn: boolean } {
  const m = mask & 0x7f;
  if (m === 0) return { text: 'Нет блокировок', warn: false };
  const blocked: string[] = [];
  if (m & 0x01) blocked.push('R');
  if (m & 0x02) blocked.push('N');
  if (m & 0x04) blocked.push('1');
  if (m & 0x08) blocked.push('2');
  if (m & 0x10) blocked.push('3');
  if (m & 0x20) blocked.push('4');
  if (m & 0x40) blocked.push('5');
  return { text: `Блокировка: ${blocked.join(', ')}`, warn: true };
}

function decodeAmtGearboxPhase(code: number): string {
  switch (code) {
    case 0x00:
      return 'Передача включена';
    case 0x10:
      return 'Преднатяг';
    case 0x20:
      return 'Выключение передачи';
    case 0x30:
      return 'Передача выключена';
    case 0x40:
      return 'Синхронизация';
    case 0x50:
      return 'Включение передачи';
    case 0x60:
      return 'Заблокирована';
    case 0x70:
      return 'Двойной выжим';
    case 0x80:
      return 'Включена (без передачи)';
    default:
      return `Фаза 0x${code.toString(16).toUpperCase().padStart(2, '0')}`;
  }
}

function decodeAmtDrivingState(code: number): string {
  const map: Record<number, string> = {
    0: 'Нет разрешения системы',
    1: 'ДВС заглушен, авто стоит',
    2: 'Сцепление замкнуто',
    3: 'Угроза остановки ДВС',
    4: 'Торможение до остановки',
    5: 'Буксировка',
    6: 'Отключение',
    7: 'Срабатывание АБС',
    11: 'Запуск',
    12: 'Отключение без разрешения',
    13: 'Двойной выжим',
    14: 'Конец двойного выжима',
    16: 'Включение (накат вниз)',
    17: 'Включение (накат вверх)',
    18: 'Синхронное включение',
    19: 'Превышение оборотов',
    21: 'Активное включение вверх',
    22: 'Активное включение вниз',
    27: 'Плавное включение',
    32: 'Трогание',
    33: 'Обычное трогание',
    34: 'Трогание кикдаун',
    35: 'Синхронное трогание',
    36: 'Быстрое трогание',
    40: 'Подготовка к троганию',
    42: 'Трогание в движении',
    44: 'Подготовка быстрого старта',
    45: 'Быстрый старт',
    48: 'Переключение',
    64: 'Нейтраль (без обуч. касания)',
    65: 'Обучение точки касания',
    66: 'Конец обучения касания',
    67: 'Остановка на нейтрали',
    69: 'Температурная компенсация',
    80: 'Аварийное переключение',
    81: 'Экстренное переключение',
    96: 'Движение накатом',
    114: 'Отключение системы',
    160: 'Обучение характеристики сцепления',
    176: 'Стоп-старт',
    192: 'Ползучий режим'
  };
  return map[code] ?? `Состояние #${code}`;
}

/**
 * Структурированный парсер UDS DID АМТ ZF (`amt_zf_can`, CAN 7E1/7E9).
 * Принимает карту сырых ответов по ключам команд (`222E0C`, `222C7A`, ...) и возвращает
 * декодированный список параметров с назначенной категорией.
 */
export function parseAmtZfCanFrames(frames: Record<string, string>): TransmissionParamItem[] {
  const out: TransmissionParamItem[] = [];

  const getDid = (didHex: string): Uint8Array | null => {
    const key = `22${didHex.toUpperCase()}`;
    const raw = frames[key];
    if (!raw) return null;
    const hi = Number.parseInt(didHex.slice(0, 2), 16);
    const lo = Number.parseInt(didHex.slice(2, 4), 16);
    const payload = extractCanFrame(raw, '22', 0x62, hi, lo, '7E9');
    if (!payload || payload.length < 4) return null;
    return payload.subarray(3);
  };

  // --- Категория 1: Сцепление и износ ---
  const cWear = AMT_ZF_CATEGORIES.clutch_wear;
  {
    const d = getDid('2C7A');
    if (d) {
      const temp = d.length >= 2 ? s16be(d, 0) : d[0] - 50;
      out.push({
        id: 'amt_clutch_temp',
        label: 'Температура сцепления',
        value: `${temp} °C`,
        numericValue: temp,
        unit: '°C',
        status: temp >= 180 ? 'warn' : temp >= 120 ? 'info' : 'ok',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E1B');
    if (d) {
      const c = d[0];
      const map: Record<number, string> = {
        1: 'Разомкнуто',
        2: 'Замкнуто',
        3: 'Пробуксовка',
        4: 'Синхронизация'
      };
      out.push({
        id: 'amt_clutch_state',
        label: 'Состояние сцепления',
        value: map[c] ?? 'Не определено',
        numericValue: c,
        status: c === 3 ? 'warn' : c === 1 || c === 2 ? 'ok' : 'info',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E03');
    if (d && d.length >= 3) {
      const decoded = decodeAmtClutchActuatorStatus(d);
      const rawVal = d.length >= 4 ? u32be(d, 0) : u24be(d, 0);
      out.push({
        id: 'amt_clutch_act_status',
        label: 'Состояние привода сцепления',
        value: decoded.text,
        numericValue: rawVal,
        status: decoded.warn ? 'warn' : 'ok',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2D87');
    if (d && d.length >= 2) {
      const val = round1(s16be(d, 0) * 0.01);
      out.push({
        id: 'amt_clutch_current',
        label: 'Ток привода сцепления',
        value: `${val.toFixed(1)} А`,
        numericValue: val,
        unit: 'А',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E02');
    if (d && d.length >= 2) {
      const val = Math.round(s16be(d, 0) * 0.1);
      out.push({
        id: 'amt_clutch_pwm',
        label: 'ШИМ привода сцепления',
        value: `${val} %`,
        numericValue: val,
        unit: '%',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E16');
    if (d && d.length >= 2) {
      const val = Math.round(s16be(d, 0) * 0.1);
      out.push({
        id: 'amt_clutch_cur_pwm',
        label: 'ШИМ тока привода сцепления',
        value: `${val} %`,
        numericValue: val,
        unit: '%',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E04');
    if (d) {
      const c = d[0];
      const map: Record<number, string> = { 0: 'Норма', 1: 'SK0', 2: 'SK1', 3: 'SK2', 4: 'SK3' };
      out.push({
        id: 'amt_clutch_prot_cat',
        label: 'Категория защиты сцепления',
        value: map[c] ?? `Код ${c}`,
        numericValue: c,
        status: c >= 2 ? 'warn' : 'ok',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E2D');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_clutch_prot_c1',
        label: 'Счётчик защиты сцепления (кат. 1)',
        value: String(val),
        numericValue: val,
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E2C');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_clutch_prot_c2',
        label: 'Счётчик защиты сцепления (кат. 2)',
        value: String(val),
        numericValue: val,
        status: val > 0 ? 'info' : 'ok',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E05');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_clutch_prot_c3',
        label: 'Счётчик защиты сцепления (кат. 3)',
        value: String(val),
        numericValue: val,
        status: val > 0 ? 'warn' : 'ok',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E06');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_clutch_prot_t3',
        label: 'Время защиты сцепления (кат. 3)',
        value: `${val} с`,
        numericValue: val,
        unit: 'с',
        status: val > 0 ? 'warn' : 'ok',
        category: cWear
      });
    }
  }
  {
    const d = getDid('2E2E');
    if (d && d.length >= 4) {
      const val = u32be(d, 0);
      out.push({
        id: 'amt_clutch_engage_cnt',
        label: 'Счётчик включений сцепления',
        value: String(val),
        numericValue: val,
        category: cWear
      });
    }
  }

  // --- Категория 2: Точка касания и положения ---
  const cKiss = AMT_ZF_CATEGORIES.kiss_point;
  {
    const d = getDid('2E0C');
    if (d && d.length >= 2) {
      const raw = u16be(d, 0);
      const idx = computeAmtKissPointIndex(raw);
      out.push({
        id: 'amt_kiss_point',
        label: 'Точка касания сцепления',
        value: `${raw} inc (${idx.toFixed(2)})`,
        numericValue: raw,
        unit: 'inc',
        status: 'info',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E14');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_clutch_phys_pos',
        label: 'Фактическое положение сцепления',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E15');
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: 'amt_clutch_phys_end',
        label: 'Физическое конечное положение',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E1A');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_clutch_end_pos',
        label: 'Конечное положение сцепления',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E12');
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: 'amt_clutch_mech_open',
        label: 'Механическое положение (выкл.)',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E13');
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: 'amt_clutch_mech_closed',
        label: 'Механическое положение (вкл.)',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E2A');
    if (d && d.length >= 2) {
      const val = offsetU16be(d, 0);
      out.push({
        id: 'amt_clutch_learned_open',
        label: 'Обученное положение (выкл.)',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E2B');
    if (d && d.length >= 2) {
      const val = offsetU16be(d, 0);
      out.push({
        id: 'amt_clutch_learned_closed',
        label: 'Обученное положение (вкл.)',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cKiss
      });
    }
  }
  {
    const d = getDid('2E11');
    if (d && d.length >= 2) {
      const code = u16be(d, 0);
      const text =
        code === 0
          ? 'Не обучена'
          : code === 173
            ? 'Обучена'
            : code === 218
              ? 'Заводские установки'
              : `Код 0x${code.toString(16).toUpperCase()}`;
      out.push({
        id: 'amt_teach_status',
        label: 'Статус обучения КПП',
        value: text,
        numericValue: code,
        status: code === 173 ? 'ok' : code === 218 ? 'info' : 'warn',
        category: cKiss
      });
    }
  }

  // --- Категория 3: Актуаторы выбора и включения ---
  const cAct = AMT_ZF_CATEGORIES.actuators;
  {
    const d = getDid('2E0A');
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: 'amt_sel_pos',
        label: 'Положение актуатора выбора',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cAct
      });
    }
  }
  {
    const d = getDid('2E0B');
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: 'amt_shift_pos',
        label: 'Положение актуатора включения',
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cAct
      });
    }
  }
  {
    const d = getDid('2D8A');
    if (d && d.length >= 2) {
      const val = round1(s16be(d, 0) * 0.01);
      out.push({
        id: 'amt_sel_current',
        label: 'Ток привода выбора',
        value: `${val.toFixed(1)} А`,
        numericValue: val,
        unit: 'А',
        category: cAct
      });
    }
  }
  {
    const d = getDid('2D8C');
    if (d && d.length >= 2) {
      const val = round1(s16be(d, 0) * 0.01);
      out.push({
        id: 'amt_shift_current',
        label: 'Ток привода включения',
        value: `${val.toFixed(1)} А`,
        numericValue: val,
        unit: 'А',
        category: cAct
      });
    }
  }
  {
    const d = getDid('2E17');
    if (d && d.length >= 2) {
      const val = Math.round(s16be(d, 0) * 0.1);
      out.push({
        id: 'amt_sel_pwm',
        label: 'ШИМ привода выбора',
        value: `${val} %`,
        numericValue: val,
        unit: '%',
        category: cAct
      });
    }
  }
  {
    const d = getDid('2E18');
    if (d && d.length >= 2) {
      const val = Math.round(s16be(d, 0) * 0.1);
      out.push({
        id: 'amt_shift_pwm',
        label: 'ШИМ привода включения',
        value: `${val} %`,
        numericValue: val,
        unit: '%',
        category: cAct
      });
    }
  }
  const learnedGearDids: ReadonlyArray<{ did: string; id: string; label: string }> = [
    { did: '2E21', id: 'amt_pos_g1', label: 'Позиция 1-й передачи' },
    { did: '2E22', id: 'amt_pos_g2', label: 'Позиция 2-й передачи' },
    { did: '2E23', id: 'amt_pos_g3', label: 'Позиция 3-й передачи' },
    { did: '2E24', id: 'amt_pos_g4', label: 'Позиция 4-й передачи' },
    { did: '2E25', id: 'amt_pos_g5', label: 'Позиция 5-й передачи' },
    { did: '2E26', id: 'amt_pos_gr', label: 'Позиция передачи R' },
    { did: '2E27', id: 'amt_pos_n12', label: 'Нейтральная линия 1–2' },
    { did: '2E28', id: 'amt_pos_n34', label: 'Нейтральная линия 3–4' },
    { did: '2E29', id: 'amt_pos_n5r', label: 'Нейтральная линия 5–R' }
  ];
  for (const item of learnedGearDids) {
    const d = getDid(item.did);
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: item.id,
        label: item.label,
        value: `${val} inc`,
        numericValue: val,
        unit: 'inc',
        category: cAct
      });
    }
  }
  {
    const d = getDid('2DB0');
    if (d && d.length >= 28) {
      const labels = ['1-й', '2-й', '3-й', '4-й', '5-й', 'N', 'R'];
      const ids = ['g1', 'g2', 'g3', 'g4', 'g5', 'gn', 'gr'];
      for (let i = 0; i < 7; i++) {
        const cnt = offsetU32be(d, i * 4);
        out.push({
          id: `amt_cnt_${ids[i]}`,
          label: `Включений передачи ${labels[i]}`,
          value: String(cnt),
          numericValue: cnt,
          category: cAct
        });
      }
    }
  }

  // --- Категория 4: Валы, скорости и передачи ---
  const cShafts = AMT_ZF_CATEGORIES.shafts_gears;
  {
    const d = getDid('2E1D');
    if (d) {
      const c = d[0] & 0x0f;
      out.push({
        id: 'amt_gear_actual',
        label: 'Актуальная передача',
        value: decodeAmtGearActual(c),
        numericValue: c,
        status: c === 7 ? 'warn' : 'ok',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2E1C');
    if (d) {
      const c = d[0] & 0x07;
      out.push({
        id: 'amt_gear_target',
        label: 'Заданная передача',
        value: decodeAmtGearBasic(c),
        numericValue: c,
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2D8E');
    if (d) {
      const val = s8(d, 0);
      out.push({
        id: 'amt_gear_requested',
        label: 'Требуемая передача КПП',
        value: val === -1 ? 'R' : val === 0 ? 'N' : String(val),
        numericValue: val,
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2E2F');
    if (d) {
      const c = d[0] & 0x0f;
      out.push({
        id: 'amt_selector_pos',
        label: 'Положение селектора КПП',
        value: decodeAmtSelector(c),
        numericValue: c,
        status: 'info',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2C05');
    if (d) {
      const c = d[0];
      out.push({
        id: 'amt_shift_rod',
        label: 'Положение штока КПП',
        value: decodeAmtShiftRod(c),
        numericValue: c,
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2002');
    if (d && d.length >= 2) {
      const val = Math.round(u16be(d, 0) * 0.25);
      out.push({
        id: 'amt_engine_rpm',
        label: 'Обороты двигателя',
        value: `${val} об/мин`,
        numericValue: val,
        unit: 'об/мин',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2E1F');
    if (d && d.length >= 2) {
      const val = s16be(d, 0);
      out.push({
        id: 'amt_input_shaft_rpm',
        label: 'Обороты первичного вала',
        value: `${val} об/мин`,
        numericValue: val,
        unit: 'об/мин',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2D08');
    if (d && d.length >= 2) {
      const val = u16be(d, 0);
      out.push({
        id: 'amt_output_shaft_rpm',
        label: 'Обороты выходного вала',
        value: `${val} об/мин`,
        numericValue: val,
        unit: 'об/мин',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2003');
    if (d && d.length >= 2) {
      const val = round1(u16be(d, 0) * 0.01);
      out.push({
        id: 'amt_veh_speed',
        label: 'Скорость автомобиля',
        value: `${Math.round(val)} км/ч`,
        numericValue: val,
        unit: 'км/ч',
        category: cShafts
      });
    }
  }
  const wheelDids: ReadonlyArray<{ did: string; id: string; label: string }> = [
    { did: '2D44', id: 'amt_wheel_fl', label: 'Скорость колеса ПЛ' },
    { did: '2D43', id: 'amt_wheel_fr', label: 'Скорость колеса ПП' },
    { did: '2D46', id: 'amt_wheel_rl', label: 'Скорость колеса ЗЛ' },
    { did: '2D45', id: 'amt_wheel_rr', label: 'Скорость колеса ЗП' }
  ];
  for (const w of wheelDids) {
    const d = getDid(w.did);
    if (d && d.length >= 2) {
      const val = Math.round(u16be(d, 0) * 0.0625);
      out.push({
        id: w.id,
        label: w.label,
        value: `${val} км/ч`,
        numericValue: val,
        unit: 'км/ч',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2C01');
    if (d && d.length >= 2) {
      const val = Math.round(u16be(d, 0) * 0.1 - 273);
      out.push({
        id: 'amt_oil_temp',
        label: 'Температура масла КПП',
        value: `${val} °C`,
        numericValue: val,
        unit: '°C',
        status: val >= 115 ? 'warn' : 'ok',
        category: cShafts
      });
    }
  }
  {
    const d = getDid('2C4E');
    if (d && d.length >= 3) {
      const val = u24be(d, 0);
      out.push({
        id: 'amt_odometer',
        label: 'Пробег (память TCU)',
        value: `${val} км`,
        numericValue: val,
        unit: 'км',
        category: cShafts
      });
    }
  }

  // --- Категория 5: Статусы, моменты и флаги ---
  const cStatus = AMT_ZF_CATEGORIES.status_flags;
  {
    const d = getDid('2D93');
    if (d) {
      const mode = decodeAmtTcuMode(d[0]);
      out.push({
        id: 'amt_tcu_mode',
        label: 'Режим работы TCU',
        value: mode.text,
        numericValue: d[0] & 0x0f,
        status: mode.status,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2E10');
    if (d) {
      const c = d[0];
      out.push({
        id: 'amt_gearbox_phase',
        label: 'Состояние КПП',
        value: decodeAmtGearboxPhase(c),
        numericValue: c,
        status: c === 0x60 ? 'warn' : 'info',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2E08');
    if (d) {
      const c = d[0];
      out.push({
        id: 'amt_driving_state',
        label: 'Состояние движения',
        value: decodeAmtDrivingState(c),
        numericValue: c,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2E07');
    if (d) {
      const blk = decodeAmtBlockedGear(d[0]);
      out.push({
        id: 'amt_blocked_gear',
        label: 'Блокировка передач',
        value: blk.text,
        numericValue: d[0] & 0x7f,
        status: blk.warn ? 'warn' : 'ok',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2005');
    if (d && d.length >= 2) {
      const v = round1(u16be(d, 0) * 0.01);
      out.push({
        id: 'amt_batt_volt',
        label: 'Напряжение АКБ',
        value: `${v.toFixed(1)} В`,
        numericValue: v,
        unit: 'В',
        status: v >= 11.5 && v <= 15.2 ? 'ok' : 'warn',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2D96');
    if (d && d.length >= 2) {
      const v = round1(u16be(d, 0) * 0.001);
      out.push({
        id: 'amt_kl15_volt',
        label: 'Напряжение клеммы 15',
        value: `${v.toFixed(1)} В`,
        numericValue: v,
        unit: 'В',
        status: v >= 10.5 && v <= 15.2 ? 'ok' : 'warn',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('205E');
    if (d && d.length >= 2) {
      const t = Math.round(u16be(d, 0) * 0.1 - 273);
      out.push({
        id: 'amt_ecu_temp',
        label: 'Внутренняя температура ЭБУ',
        value: `${t} °C`,
        numericValue: t,
        unit: '°C',
        status: t >= 95 ? 'warn' : 'ok',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2001');
    if (d && d.length >= 2) {
      const t = Math.round(u16be(d, 0) * 0.1 - 273);
      out.push({
        id: 'amt_coolant_temp',
        label: 'Температура ОЖ (CAN)',
        value: `${t} °C`,
        numericValue: t,
        unit: '°C',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2C4D');
    if (d) {
      const t = d[0] - 40;
      out.push({
        id: 'amt_ambient_temp',
        label: 'Наружная температура',
        value: `${t} °C`,
        numericValue: t,
        unit: '°C',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('202E');
    if (d && d.length >= 2) {
      const pct = Math.round(u16be(d, 0) * 0.125);
      out.push({
        id: 'amt_accel_pedal',
        label: 'Педаль акселератора',
        value: `${pct} %`,
        numericValue: pct,
        unit: '%',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2044');
    if (d && d.length >= 2) {
      const pct = Math.round(u16be(d, 0) * 0.00125);
      out.push({
        id: 'amt_accel_filtered',
        label: 'Педаль акселератора (фильтр.)',
        value: `${pct} %`,
        numericValue: pct,
        unit: '%',
        category: cStatus
      });
    }
  }
  const torqueDids: ReadonlyArray<{ did: string; id: string; label: string }> = [
    { did: '2004', id: 'amt_tq_est', label: 'Расчётный крутящий момент' },
    { did: '2037', id: 'amt_tq_req_no_gb', label: 'Запрос момента без КПП' },
    { did: '2063', id: 'amt_tq_min', label: 'Минимальный крутящий момент' },
    { did: '2064', id: 'amt_tq_max', label: 'Максимальный крутящий момент' },
    { did: '2C1D', id: 'amt_tq_slow', label: 'Задание момента (медл.)' },
    { did: '2C1E', id: 'amt_tq_fast', label: 'Задание момента (быстр.)' }
  ];
  for (const tq of torqueDids) {
    const d = getDid(tq.did);
    if (d && d.length >= 2) {
      const nm = Math.round(u16be(d, 0) * 0.03125 - 400);
      out.push({
        id: tq.id,
        label: tq.label,
        value: `${nm} Н·м`,
        numericValue: nm,
        unit: 'Н·м',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2C7C');
    if (d && d.length >= 2) {
      const rpm = Math.round(u16be(d, 0) * 0.125);
      out.push({
        id: 'amt_idle_rpm_req',
        label: 'Требуемые обороты ХХ',
        value: `${rpm} об/мин`,
        numericValue: rpm,
        unit: 'об/мин',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2C8A');
    if (d) {
      const handbrake = (d[0] & 0x02) !== 0;
      const brakeBits = (d[0] & 0x30) >> 4;
      const brakeMap: Record<number, string> = {
        0: 'Не нажата',
        1: 'Нажата',
        2: 'Резерв',
        3: 'Ошибка'
      };
      out.push({
        id: 'amt_handbrake',
        label: 'Стояночный тормоз',
        value: onOff(handbrake),
        numericValue: handbrake ? 1 : 0,
        status: handbrake ? 'info' : 'neutral',
        category: cStatus
      });
      out.push({
        id: 'amt_brake_can',
        label: 'Педаль тормоза (CAN)',
        value: brakeMap[brakeBits] ?? `Код ${brakeBits}`,
        numericValue: brakeBits,
        status: brakeBits === 3 ? 'warn' : brakeBits === 1 ? 'info' : 'neutral',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2026');
    if (d) {
      const c = d[0] & 0x03;
      const val = c === 2 ? 'Вкл' : c === 1 ? 'Выкл' : 'Недоступно';
      out.push({
        id: 'amt_brake_switch',
        label: 'Концевик сигнала тормоза',
        value: val,
        numericValue: c,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2C34');
    if (d) {
      const eco = (d[0] & 0x01) !== 0;
      out.push({
        id: 'amt_eco_mode',
        label: 'Экономичный режим',
        value: yesNo(eco),
        numericValue: eco ? 1 : 0,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2D91');
    if (d) {
      out.push({
        id: 'amt_dir_actual',
        label: 'Фактическое направление',
        value: decodeAmtDirection(d[0]),
        numericValue: d[0] & 0x0f,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2DAE');
    if (d) {
      out.push({
        id: 'amt_dir_requested',
        label: 'Запрошенное направление',
        value: decodeAmtDirection(d[0]),
        numericValue: d[0] & 0x0f,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2DA8');
    if (d) {
      const active = d[0] !== 0;
      out.push({
        id: 'amt_abs_active',
        label: 'Флаг активности АБС',
        value: active ? 'Активна' : 'Нет',
        numericValue: d[0],
        status: active ? 'info' : 'neutral',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2DA9');
    if (d) {
      const active = d[0] !== 0;
      out.push({
        id: 'amt_esp_active',
        label: 'Флаг активности ESP',
        value: active ? 'Активна' : 'Нет',
        numericValue: d[0],
        status: active ? 'info' : 'neutral',
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2C89');
    if (d) {
      const asr = (d[0] & 0x80) !== 0;
      const msr = (d[0] & 0x40) !== 0;
      out.push({
        id: 'amt_asr_active',
        label: 'Противобуксовочная система (ASR)',
        value: onOff(asr),
        numericValue: asr ? 1 : 0,
        category: cStatus
      });
      out.push({
        id: 'amt_msr_active',
        label: 'Противопроскальзывание (MSR)',
        value: onOff(msr),
        numericValue: msr ? 1 : 0,
        category: cStatus
      });
    }
  }
  {
    const d = getDid('2E19');
    if (d) {
      const c = d[0];
      out.push({
        id: 'amt_lv2_monitor',
        label: 'Мониторинг безопасности TCU',
        value: c === 0 ? 'Норма (нет ошибок)' : `Событие LV2 #${c}`,
        numericValue: c,
        status: c === 0 ? 'ok' : 'warn',
        category: cStatus
      });
    }
  }

  return out;
}

// ---------- Парсер АКПП Jatco AY-K3 (KWP-over-CAN 21 01 -> 61 01 ...) ----------

function decodeJatcoRangeSwitch(val: number): string {
  const m = val & 0xfc;
  if (m & 0x80) return 'P';
  if (m & 0x40) return 'R';
  if (m & 0x20) return 'N';
  if (m & 0x10) return 'D';
  if (m & 0x08) return '2';
  if (m & 0x04) return '1';
  return '—';
}

function decodeJatcoIndicator(val: number): string {
  switch (val) {
    case 0:
      return 'Выкл';
    case 1:
      return 'P';
    case 2:
      return 'R';
    case 3:
      return 'N';
    case 4:
      return 'D';
    case 8:
      return '1';
    case 9:
      return '2';
    case 10:
      return '3';
    default:
      return '—';
  }
}

function decodeJatcoLever(val: number): string {
  if (val === 0) return 'P';
  if (val & 0x01) return 'R';
  if (val & 0x02) return 'N';
  if (val & 0x04) return 'D';
  if (val & 0x20) return '3';
  if (val & 0x40) return '2';
  if (val & 0x80) return '1';
  return '—';
}

function decodeJatcoShiftMode(val: number): {
  text: string;
  status: 'ok' | 'warn' | 'info' | 'neutral';
} {
  switch (val) {
    case 0:
      return { text: 'Заводской', status: 'ok' };
    case 2:
      return { text: 'Режим 1', status: 'info' };
    case 3:
      return { text: 'Аварийный режим', status: 'warn' };
    case 4:
      return { text: 'Ручной', status: 'info' };
    case 5:
      return { text: 'Авт. мощность', status: 'info' };
    case 6:
      return { text: 'Режим 2', status: 'info' };
    case 7:
      return { text: 'Буксировка', status: 'info' };
    case 8:
      return { text: 'Ошибка ручного режима', status: 'warn' };
    case 9:
      return { text: 'Экономичный', status: 'ok' };
    default:
      return { text: `Режим #${val}`, status: 'neutral' };
  }
}

function decodeJatcoLockup(val: number): {
  text: string;
  status: 'ok' | 'warn' | 'info' | 'neutral';
} {
  switch (val & 0x03) {
    case 0:
      return { text: 'Разблокирован', status: 'neutral' };
    case 1:
      return { text: 'Проскальзывание', status: 'info' };
    case 2:
      return { text: 'Заблокирован', status: 'ok' };
    default:
      return { text: 'Недоступно', status: 'neutral' };
  }
}

const JATCO_OVERVIEW_IDS = new Set<string>([
  'jatco_atf_temp',
  'jatco_lever',
  'jatco_cur_gear',
  'jatco_next_gear',
  'jatco_lockup',
  'jatco_shift_mode',
  'jatco_in_rpm',
  'jatco_out_rpm',
  'jatco_eng_rpm',
  'jatco_tc_slip',
  'jatco_speed_calc',
  'jatco_press_line',
  'jatco_sol_line_meas',
  'jatco_ecu_volt',
  'jatco_warn_lamp'
]);

/**
 * Парсер телеметрии АКПП Jatco AY-K3 (`at_jatco_can`, CAN 7E1/7E9).
 * Декодирует ответ `61 01 <83+ байт>` на команду `2101`.
 * Опционально фильтрует по `groupId` (`jatco_overview`, `jatco_speeds_torque`, `jatco_hydraulics`,
 * `jatco_switches_modes`, `jatco_all`).
 */
export function parseJatcoAyk3CanFrames(
  frames: Record<string, string>,
  groupId?: string
): TransmissionParamItem[] {
  const p = extractCanFrame(frames['2101'], '21', 0x61, 0x01, undefined, '7E9');
  if (!p || p.length < 22) return [];

  const all: TransmissionParamItem[] = [];
  const cSpeeds = JATCO_AYK3_CATEGORIES.speeds_torque;
  const cHyd = JATCO_AYK3_CATEGORIES.hydraulics;
  const cSw = JATCO_AYK3_CATEGORIES.switches_modes;

  // --- Скорости, валы и моменты ---
  if (p.length > 5) {
    all.push({
      id: 'jatco_speed_sensor',
      label: 'Датчик скорости автомобиля',
      value: `${p[5]} км/ч`,
      numericValue: p[5],
      unit: 'км/ч',
      category: cSpeeds
    });
  }
  if (p.length > 6) {
    all.push({
      id: 'jatco_speed_calc',
      label: 'Расчётная скорость авто',
      value: `${p[6]} км/ч`,
      numericValue: p[6],
      unit: 'км/ч',
      category: cSpeeds
    });
  }
  if (p.length > 8) {
    const outRpm = u16be(p, 7);
    all.push({
      id: 'jatco_out_rpm',
      label: 'Обороты выходного вала КПП',
      value: `${outRpm} об/мин`,
      numericValue: outRpm,
      unit: 'об/мин',
      category: cSpeeds
    });
  }
  if (p.length > 10) {
    const inRpm = u16be(p, 9);
    all.push({
      id: 'jatco_in_rpm',
      label: 'Обороты входного вала КПП',
      value: `${inRpm} об/мин`,
      numericValue: inRpm,
      unit: 'об/мин',
      category: cSpeeds
    });
  }
  if (p.length > 12) {
    const engRpm = u16be(p, 11);
    all.push({
      id: 'jatco_eng_rpm',
      label: 'Обороты двигателя',
      value: `${engRpm} об/мин`,
      numericValue: engRpm,
      unit: 'об/мин',
      category: cSpeeds
    });
  }
  if (p.length > 14) {
    const slip = u16be(p, 13);
    all.push({
      id: 'jatco_tc_slip',
      label: 'Проскальзывание ГТ',
      value: `${slip} об/мин`,
      numericValue: slip,
      unit: 'об/мин',
      category: cSpeeds
    });
  }
  if (p.length > 15) {
    const tps = Math.round(p[15] / 2.55);
    all.push({
      id: 'jatco_tps',
      label: 'Положение дросселя',
      value: `${tps} %`,
      numericValue: tps,
      unit: '%',
      category: cSpeeds
    });
  }
  if (p.length > 16) {
    const app = Math.round(p[16] / 2.55);
    all.push({
      id: 'jatco_pedal',
      label: 'Положение педали газа',
      value: `${app} %`,
      numericValue: app,
      unit: '%',
      category: cSpeeds
    });
  }
  if (p.length > 17) {
    const tpsInv = Math.round(p[17] / 2.55);
    all.push({
      id: 'jatco_tps_inv',
      label: 'Инверсия положения дросселя',
      value: `${tpsInv} %`,
      numericValue: tpsInv,
      unit: '%',
      category: cSpeeds
    });
  }
  if (p.length > 47) {
    const ratio = round1(u16be(p, 46) / 1000);
    all.push({
      id: 'jatco_gear_ratio',
      label: 'Передаточное отношение',
      value: ratio.toFixed(1),
      numericValue: ratio,
      category: cSpeeds
    });
  }
  if (p.length > 49) {
    const nm = Math.round(u16be(p, 48) / 10);
    all.push({
      id: 'jatco_eng_torque',
      label: 'Крутящий момент ДВС',
      value: `${nm} Н·м`,
      numericValue: nm,
      unit: 'Н·м',
      category: cSpeeds
    });
  }
  if (p.length > 51) {
    const nm = Math.round(u16be(p, 50) / 10);
    all.push({
      id: 'jatco_eng_torque_corr',
      label: 'Момент ДВС (после коррекции)',
      value: `${nm} Н·м`,
      numericValue: nm,
      unit: 'Н·м',
      category: cSpeeds
    });
  }
  if (p.length > 53) {
    const nm = Math.round(u16be(p, 52) / 10);
    all.push({
      id: 'jatco_in_torque_shift',
      label: 'Сдвиг момента на входе КПП',
      value: `${nm} Н·м`,
      numericValue: nm,
      unit: 'Н·м',
      category: cSpeeds
    });
  }
  if (p.length > 55) {
    const nm = Math.round(u16be(p, 54) / 10);
    all.push({
      id: 'jatco_in_torque_line',
      label: 'Момент расчёта линейного давления',
      value: `${nm} Н·м`,
      numericValue: nm,
      unit: 'Н·м',
      category: cSpeeds
    });
  }
  if (p.length > 69) {
    all.push({
      id: 'jatco_veh_speed',
      label: 'Скорость автомобиля',
      value: `${p[69]} км/ч`,
      numericValue: p[69],
      unit: 'км/ч',
      category: cSpeeds
    });
  }

  // --- Температура ATF, питание, давления и токи соленоидов ---
  if (p.length > 18) {
    const atf = p[18] - 55;
    all.push({
      id: 'jatco_atf_temp',
      label: 'Температура масла ATF',
      value: `${atf} °C`,
      numericValue: atf,
      unit: '°C',
      status: atf >= 115 ? 'warn' : atf >= 50 && atf <= 105 ? 'ok' : 'info',
      category: cHyd
    });
  }
  if (p.length > 19) {
    const atfV = round2(p[19] * 0.009803922);
    all.push({
      id: 'jatco_atf_volt',
      label: 'Напряжение датчика ATF',
      value: `${atfV.toFixed(2)} В`,
      numericValue: atfV,
      unit: 'В',
      category: cHyd
    });
  }
  if (p.length > 21) {
    const ecuV = round2(u16be(p, 20) * 0.078431375);
    all.push({
      id: 'jatco_ecu_volt',
      label: 'Напряжение питания ЭБУ АКПП',
      value: `${ecuV.toFixed(2)} В`,
      numericValue: ecuV,
      unit: 'В',
      status: ecuV >= 11.5 && ecuV <= 15.2 ? 'ok' : 'warn',
      category: cHyd
    });
  }
  const pressureFields: ReadonlyArray<{ off: number; id: string; label: string }> = [
    { off: 56, id: 'jatco_press_line', label: 'Желаемое линейное давление' },
    { off: 58, id: 'jatco_press_tcc', label: 'Давление муфты ГТ (цел.)' },
    { off: 60, id: 'jatco_press_low', label: 'Давление муфты низших передач' },
    { off: 62, id: 'jatco_press_high', label: 'Давление муфты высших передач' },
    { off: 64, id: 'jatco_press_b24', label: 'Давление тормоза 2–4 передач' },
    { off: 66, id: 'jatco_press_blr', label: 'Давление тормоза Low / Rev' }
  ];
  for (const pf of pressureFields) {
    if (p.length > pf.off + 1) {
      const kpa = u16be(p, pf.off);
      all.push({
        id: pf.id,
        label: pf.label,
        value: `${kpa} кПа`,
        numericValue: kpa,
        unit: 'кПа',
        category: cHyd
      });
    }
  }
  const solenoidFields: ReadonlyArray<{ off: number; id: string; label: string }> = [
    { off: 22, id: 'jatco_sol_line_des', label: 'Ток соленоида лин. давления (цел.)' },
    { off: 34, id: 'jatco_sol_line_meas', label: 'Ток соленоида лин. давления (факт)' },
    { off: 24, id: 'jatco_sol_tcc_des', label: 'Ток соленоида ГТ (цел.)' },
    { off: 36, id: 'jatco_sol_tcc_meas', label: 'Ток соленоида ГТ (факт)' },
    { off: 26, id: 'jatco_sol_low_des', label: 'Ток соленоида муфты Low (цел.)' },
    { off: 38, id: 'jatco_sol_low_meas', label: 'Ток соленоида муфты Low (факт)' },
    { off: 28, id: 'jatco_sol_high_des', label: 'Ток соленоида муфты High (цел.)' },
    { off: 40, id: 'jatco_sol_high_meas', label: 'Ток соленоида муфты High (факт)' },
    { off: 30, id: 'jatco_sol_b24_des', label: 'Ток соленоида тормоза 2–4 (цел.)' },
    { off: 42, id: 'jatco_sol_b24_meas', label: 'Ток соленоида тормоза 2–4 (факт)' },
    { off: 32, id: 'jatco_sol_blr_des', label: 'Ток соленоида Low/Rev (цел.)' },
    { off: 44, id: 'jatco_sol_blr_meas', label: 'Ток соленоида Low/Rev (факт)' }
  ];
  for (const sf of solenoidFields) {
    if (p.length > sf.off + 1) {
      const ma = u16be(p, sf.off);
      all.push({
        id: sf.id,
        label: sf.label,
        value: `${ma} мА`,
        numericValue: ma,
        unit: 'мА',
        category: cHyd
      });
    }
  }
  if (p.length > 76) {
    const solOut = (p[76] & 0x08) !== 0;
    const solMon = (p[76] & 0x04) !== 0;
    all.push({
      id: 'jatco_onoff_sol_out',
      label: 'Выход соленоида Вкл/Выкл',
      value: onOff(solOut),
      numericValue: solOut ? 1 : 0,
      category: cHyd
    });
    all.push({
      id: 'jatco_onoff_sol_mon',
      label: 'Монитор соленоида Вкл/Выкл',
      value: onOff(solMon),
      numericValue: solMon ? 1 : 0,
      category: cHyd
    });
  }

  // --- Селектор, передачи, режимы и флаги ---
  if (p.length > 77) {
    const lever = decodeJatcoLever(p[77]);
    all.push({
      id: 'jatco_lever',
      label: 'Положение рычага селектора',
      value: lever,
      numericValue: p[77],
      status: 'info',
      category: cSw
    });
  }
  if (p.length > 70) {
    const range = decodeJatcoRangeSwitch(p[70]);
    all.push({
      id: 'jatco_range_sw',
      label: 'Переключатель диапазона',
      value: range,
      numericValue: p[70] & 0xfc,
      category: cSw
    });
  }
  if (p.length > 75) {
    all.push({
      id: 'jatco_gear_ind',
      label: 'Индикатор передач (панель)',
      value: decodeJatcoIndicator(p[75]),
      numericValue: p[75],
      category: cSw
    });
  }
  if (p.length > 78) {
    const curGear = p[78] & 0x07;
    all.push({
      id: 'jatco_cur_gear',
      label: 'Текущая передача',
      value: curGear === 0 ? 'N / P' : `${curGear}-я`,
      numericValue: curGear,
      status: 'ok',
      category: cSw
    });
  }
  if (p.length > 79) {
    const nextGear = p[79] & 0x07;
    all.push({
      id: 'jatco_next_gear',
      label: 'Следующая передача',
      value: nextGear === 0 ? 'N / P' : `${nextGear}-я`,
      numericValue: nextGear,
      category: cSw
    });
  }
  if (p.length > 80) {
    const shiftGear = p[80] & 0x07;
    all.push({
      id: 'jatco_shift_gear',
      label: 'Переключаемая передача',
      value: String(shiftGear),
      numericValue: shiftGear,
      category: cSw
    });
  }
  if (p.length > 68) {
    all.push({
      id: 'jatco_shift_seq',
      label: 'Последовательность переключения',
      value: String(p[68]),
      numericValue: p[68],
      category: cSw
    });
  }
  if (p.length > 81) {
    const mode = decodeJatcoShiftMode(p[81]);
    all.push({
      id: 'jatco_shift_mode',
      label: 'Режим переключения',
      value: mode.text,
      numericValue: p[81],
      status: mode.status,
      category: cSw
    });
  }
  if (p.length > 82) {
    const lockup = decodeJatcoLockup(p[82]);
    all.push({
      id: 'jatco_lockup',
      label: 'Блокировка гидротрансформатора',
      value: lockup.text,
      numericValue: p[82] & 0x03,
      status: lockup.status,
      category: cSw
    });
  }
  if (p.length > 72) {
    const odOff = (p[72] & 0x80) !== 0;
    const brakeSw = (p[72] & 0x40) !== 0;
    const shiftSw = (p[72] & 0x20) !== 0;
    all.push({
      id: 'jatco_od_off',
      label: 'Кнопка O/D OFF',
      value: onOff(odOff),
      numericValue: odOff ? 1 : 0,
      status: odOff ? 'info' : 'neutral',
      category: cSw
    });
    all.push({
      id: 'jatco_brake_sw',
      label: 'Выключатель тормоза',
      value: onOff(brakeSw),
      numericValue: brakeSw ? 1 : 0,
      category: cSw
    });
    all.push({
      id: 'jatco_shift_sw',
      label: 'Сигнал переключения',
      value: onOff(shiftSw),
      numericValue: shiftSw ? 1 : 0,
      category: cSw
    });
  }
  if (p.length > 73) {
    const absSig = (p[73] & 0x80) !== 0;
    all.push({
      id: 'jatco_abs_sig',
      label: 'Сигнал АБС',
      value: onOff(absSig),
      numericValue: absSig ? 1 : 0,
      category: cSw
    });
  }
  if (p.length > 74) {
    const wot = (p[74] & 0x80) !== 0;
    const idleSw = (p[74] & 0x40) !== 0;
    const coast = (p[74] & 0x20) !== 0;
    all.push({
      id: 'jatco_wot',
      label: 'Полная нагрузка (WOT)',
      value: onOff(wot),
      numericValue: wot ? 1 : 0,
      category: cSw
    });
    all.push({
      id: 'jatco_idle_sw',
      label: 'Признак холостого хода',
      value: onOff(idleSw),
      numericValue: idleSw ? 1 : 0,
      category: cSw
    });
    all.push({
      id: 'jatco_drive_coast',
      label: 'Режим тяга / накат',
      value: coast ? 'Накат (Coast)' : 'Тяга (Drive)',
      numericValue: coast ? 1 : 0,
      category: cSw
    });
  }
  if (p.length > 76) {
    const lamp = (p[76] & 0x40) !== 0;
    all.push({
      id: 'jatco_warn_lamp',
      label: 'Лампа предупреждения АКПП',
      value: onOff(lamp),
      numericValue: lamp ? 1 : 0,
      status: lamp ? 'warn' : 'ok',
      category: cSw
    });
  }
  if (p.length > 84) {
    const tpsErr = (p[84] & 0x80) !== 0;
    all.push({
      id: 'jatco_tps_err',
      label: 'Ошибка сигнала дросселя',
      value: yesNo(tpsErr),
      numericValue: tpsErr ? 1 : 0,
      status: tpsErr ? 'warn' : 'ok',
      category: cSw
    });
  }

  // Фильтрация по выбранной подгруппе отображения
  if (!groupId || groupId === 'jatco_all' || groupId === 'ALL') {
    return all;
  }
  if (groupId === 'jatco_overview') {
    return all.filter((item) => JATCO_OVERVIEW_IDS.has(item.id));
  }
  if (groupId === 'jatco_speeds_torque') {
    return all.filter((item) => item.category === cSpeeds);
  }
  if (groupId === 'jatco_hydraulics') {
    return all.filter((item) => item.category === cHyd);
  }
  if (groupId === 'jatco_switches_modes') {
    return all.filter((item) => item.category === cSw);
  }
  return all;
}
