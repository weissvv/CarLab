/**
 * Безопасный движок диагностических формул (без eval/new Function, совместим со строгим CSP iOS/Android)
 * и конвертер физических единиц (UnitConverter).
 */

import type {
  KeyValueStorage,
  MafUnitPref,
  ObdbBitFormat,
  PressureUnitPref,
  TempUnitPref,
  UnitPreferences
} from './types';

export type FormulaToken =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: '(' | ')' | ','; value: string };

export type RpnToken =
  | { type: 'num'; value: number }
  | { type: 'var'; value: string; byteIdx: number }
  | { type: 'op'; value: string }
  | { type: 'call'; value: string; argc: number };

type OpStackToken =
  { type: '('; value: string } | { type: 'op'; value: string } | { type: 'func'; value: string };

type BuiltinFn = (args: number[]) => number;

const _f32Buf = new ArrayBuffer(4);
const _f32View = new DataView(_f32Buf);

function _toSigned(val: number, bits = 8): number {
  const b = Math.max(1, Math.min(53, Math.round(Number(bits) || 8)));
  const raw = Number(val) || 0;
  if (b === 32) return raw | 0;
  const maxPos = 2 ** (b - 1) - 1;
  const mod = 2 ** b;
  const masked = ((raw % mod) + mod) % mod;
  return masked > maxPos ? masked - mod : masked;
}

function _safeShiftLeft(a: number, shift: number): number {
  const s = shift | 0;
  if (s < 0 || s >= 32) return 0;
  return ((a >>> 0) << s) >>> 0;
}

function _safeShiftRight(a: number, shift: number): number {
  const s = shift | 0;
  if (s < 0 || s >= 32) return 0;
  return ((a >>> 0) >>> s) >>> 0;
}

function _varNameToByteIndex(name: string): number {
  const upper = String(name || '').toUpperCase();
  // Поддержка B0..B63 (прямой 0-based индекс байта)
  if (/^B\d+$/.test(upper)) {
    return Number.parseInt(upper.slice(1), 10);
  }
  // Поддержка Torque / Car Scanner буквенных индексов: A=0 .. Z=25, AA=26 .. AZ=51, BA=52 ..
  if (/^[A-Z]{1,2}$/.test(upper)) {
    if (upper.length === 1) {
      return upper.charCodeAt(0) - 65;
    }
    return (upper.charCodeAt(0) - 64) * 26 + (upper.charCodeAt(1) - 65);
  }
  return -1;
}

const BUILTIN_FUNCS: Record<string, BuiltinFn> = Object.assign(Object.create(null), {
  SIGNED: (args: number[]) => _toSigned(args[0], args.length > 1 ? args[1] : 8),
  SHORTSIGNED: (args: number[]) => _toSigned(args[0], 16),
  S8: (args: number[]) => _toSigned(args[0], 8),
  S16: (args: number[]) => _toSigned(((args[0] & 0xff) << 8) | (args[1] & 0xff), 16),
  S16LE: (args: number[]) => _toSigned(((args[1] & 0xff) << 8) | (args[0] & 0xff), 16),
  U16: (args: number[]) => (((args[0] & 0xff) << 8) | (args[1] & 0xff)) >>> 0,
  U16LE: (args: number[]) => (((args[1] & 0xff) << 8) | (args[0] & 0xff)) >>> 0,
  INT16: (args: number[]) => _toSigned(((args[0] & 0xff) << 8) | (args[1] & 0xff), 16),
  U24: (args: number[]) =>
    (((args[0] & 0xff) << 16) | ((args[1] & 0xff) << 8) | (args[2] & 0xff)) >>> 0,
  INT24: (args: number[]) =>
    _toSigned((((args[0] & 0xff) << 16) | ((args[1] & 0xff) << 8) | (args[2] & 0xff)) >>> 0, 24),
  U32: (args: number[]) =>
    ((args[0] & 0xff) * 16777216 +
      (((args[1] & 0xff) << 16) | ((args[2] & 0xff) << 8) | (args[3] & 0xff))) >>>
    0,
  INT32: (args: number[]) =>
    ((args[0] & 0xff) << 24) |
    ((args[1] & 0xff) << 16) |
    ((args[2] & 0xff) << 8) |
    (args[3] & 0xff) |
    0,
  F32: (args: number[]) => {
    _f32View.setUint8(0, args[0] & 0xff);
    _f32View.setUint8(1, args[1] & 0xff);
    _f32View.setUint8(2, args[2] & 0xff);
    _f32View.setUint8(3, args[3] & 0xff);
    return _f32View.getFloat32(0, false);
  },
  FLOAT32: (args: number[]) => BUILTIN_FUNCS.F32(args),
  BIT: (args: number[]) => {
    const s = args[1] | 0;
    if (s < 0 || s >= 32) return 0;
    return ((args[0] >>> 0) >>> s) & 1;
  },
  GETBIT: (args: number[]) => {
    const s = args[1] | 0;
    if (s < 0 || s >= 32) return 0;
    return ((args[0] >>> 0) >>> s) & 1;
  },
  BITS: (args: number[]) => {
    const val = args[0] >>> 0;
    const start = args[1] | 0;
    const len = args[2] | 0;
    if (start < 0 || start >= 32 || len <= 0) return 0;
    const clampedLen = Math.min(32, len);
    const mask = clampedLen === 32 ? 0xffffffff : (1 << clampedLen) - 1;
    return ((val >>> start) & mask) >>> 0;
  },
  BITAND: (args: number[]) => ((args[0] >>> 0) & (args[1] >>> 0)) >>> 0,
  BITSHL: (args: number[]) => _safeShiftLeft(args[0], args[1]),
  BITSHR: (args: number[]) => _safeShiftRight(args[0], args[1]),
  ABS: (args: number[]) => Math.abs(args[0]),
  MIN: (args: number[]) => {
    let m = args[0];
    for (let i = 1; i < args.length; i++) {
      if (args[i] < m) m = args[i];
    }
    return m;
  },
  MAX: (args: number[]) => {
    let m = args[0];
    for (let i = 1; i < args.length; i++) {
      if (args[i] > m) m = args[i];
    }
    return m;
  },
  ROUND: (args: number[]) => {
    const dec = args.length > 1 ? Math.max(0, Math.min(6, args[1] | 0)) : 0;
    const k = 10 ** dec;
    return Math.round(args[0] * k) / k;
  },
  FLOOR: (args: number[]) => Math.floor(args[0]),
  CEIL: (args: number[]) => Math.ceil(args[0]),
  CLAMP: (args: number[]) => Math.min(args[2], Math.max(args[1], args[0])),
  IF: (args: number[]) => (args[0] ? args[1] : args.length > 2 ? args[2] : 0)
});

const FUNC_ARITY: Record<string, [number, number]> = Object.assign(Object.create(null), {
  SIGNED: [1, 2],
  SHORTSIGNED: [1, 1],
  S8: [1, 1],
  S16: [2, 2],
  S16LE: [2, 2],
  U16: [2, 2],
  U16LE: [2, 2],
  INT16: [2, 2],
  U24: [3, 3],
  INT24: [3, 3],
  U32: [4, 4],
  INT32: [4, 4],
  F32: [4, 4],
  FLOAT32: [4, 4],
  BIT: [2, 2],
  GETBIT: [2, 2],
  BITS: [3, 3],
  BITAND: [2, 2],
  BITSHL: [2, 2],
  BITSHR: [2, 2],
  ABS: [1, 1],
  MIN: [1, 64],
  MAX: [1, 64],
  ROUND: [1, 2],
  FLOOR: [1, 1],
  CEIL: [1, 1],
  CLAMP: [3, 3],
  IF: [2, 3]
});

const MAX_FORMULA_LENGTH = 2048;
const MAX_FORMULA_TOKENS = 512;

const OP_PRECEDENCE: Record<string, number> = {
  '^': 8,
  'u-': 7,
  'u!': 7,
  '*': 6,
  '/': 6,
  '%': 6,
  '+': 5,
  '-': 5,
  '<<': 4,
  '>>': 4,
  '<': 3,
  '<=': 3,
  '>': 3,
  '>=': 3,
  '==': 2,
  '!=': 2,
  '&': 1,
  '|': 0
};

const RIGHT_ASSOC = new Set(['^', 'u-', 'u!']);

export class FormulaEngine {
  private _cache = new Map<string, RpnToken[]>();

  tokenize(expr: string): FormulaToken[] {
    const src = String(expr || '').trim();
    if (src.length > MAX_FORMULA_LENGTH) {
      throw new Error(`Формула слишком длинная (${src.length} > ${MAX_FORMULA_LENGTH})`);
    }
    const tokens: FormulaToken[] = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      if (tokens.length >= MAX_FORMULA_TOKENS) {
        throw new Error(`Слишком много токенов в формуле (> ${MAX_FORMULA_TOKENS})`);
      }
      const ch = src[i];
      if (ch <= ' ') {
        i++;
        continue;
      }
      // Число (десятичное или 0xHEX)
      if (
        (ch >= '0' && ch <= '9') ||
        (ch === '.' && i + 1 < n && src[i + 1] >= '0' && src[i + 1] <= '9')
      ) {
        if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
          let j = i + 2;
          while (j < n && /[0-9a-fA-F]/.test(src[j])) j++;
          if (j === i + 2) {
            throw new Error(`Некорректный hex-литерал в формуле: ${src}`);
          }
          tokens.push({ type: 'num', value: Number.parseInt(src.slice(i + 2, j), 16) });
          i = j;
          continue;
        }
        let j = i;
        let dotSeen = false;
        while (j < n && ((src[j] >= '0' && src[j] <= '9') || (!dotSeen && src[j] === '.'))) {
          if (src[j] === '.') dotSeen = true;
          j++;
        }
        if (j < n && (src[j] === 'e' || src[j] === 'E')) {
          let expPos = j + 1;
          if (expPos < n && (src[expPos] === '+' || src[expPos] === '-')) expPos++;
          const expDigitStart = expPos;
          while (expPos < n && src[expPos] >= '0' && src[expPos] <= '9') expPos++;
          if (expPos > expDigitStart) {
            j = expPos;
          }
        }
        tokens.push({ type: 'num', value: Number.parseFloat(src.slice(i, j)) });
        i = j;
        continue;
      }
      // Идентификатор / переменная / функция
      if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
        tokens.push({ type: 'ident', value: src.slice(i, j).toUpperCase() });
        i = j;
        continue;
      }
      // Двухсимвольные операторы
      const two = src.slice(i, i + 2);
      if (
        two === '<<' ||
        two === '>>' ||
        two === '<=' ||
        two === '>=' ||
        two === '==' ||
        two === '!='
      ) {
        tokens.push({ type: 'op', value: two });
        i += 2;
        continue;
      }
      if (ch === '(' || ch === ')' || ch === ',') {
        tokens.push({ type: ch, value: ch });
        i++;
        continue;
      }
      if ('+-*/%^<>!&|'.includes(ch)) {
        tokens.push({ type: 'op', value: ch });
        i++;
        continue;
      }
      throw new Error(`Недопустимый символ '${ch}' в формуле: ${src}`);
    }
    return tokens;
  }

  compile(expr: string): RpnToken[] {
    const key = String(expr || '').trim();
    if (!key) throw new Error('Пустая формула');
    const cached = this._cache.get(key);
    if (cached) return cached;

    const tokens = this.tokenize(key);
    const output: RpnToken[] = [];
    const ops: OpStackToken[] = [];
    const argCountStack: number[] = [];
    const parenIsFuncStack: boolean[] = [];
    let prevType: 'start' | 'value' | 'func' | 'comma' | '(' | 'op' = 'start';

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;

      if (tok.type === 'num') {
        if (prevType === 'value') {
          throw new Error('Ожидался оператор между значениями в формуле');
        }
        output.push(tok);
        prevType = 'value';
      } else if (tok.type === 'ident') {
        if (prevType === 'value') {
          throw new Error('Ожидался оператор перед идентификатором в формуле');
        }
        if (nextTok && nextTok.type === '(') {
          if (!Object.hasOwn(BUILTIN_FUNCS, tok.value)) {
            throw new Error(`Неизвестная функция '${tok.value}' в формуле`);
          }
          ops.push({ type: 'func', value: tok.value });
          prevType = 'func';
        } else {
          const byteIdx = _varNameToByteIndex(tok.value);
          output.push({ type: 'var', value: tok.value, byteIdx });
          prevType = 'value';
        }
      } else if (tok.type === ',') {
        if (prevType !== 'value') {
          throw new Error('Пустой аргумент перед запятой в формуле');
        }
        while (ops.length > 0 && ops[ops.length - 1].type !== '(') {
          const popped = ops.pop();
          if (popped && popped.type === 'op') {
            output.push(popped);
          }
        }
        if (
          ops.length === 0 ||
          argCountStack.length === 0 ||
          parenIsFuncStack.length === 0 ||
          !parenIsFuncStack[parenIsFuncStack.length - 1]
        ) {
          throw new Error('Лишняя запятая вне аргументов функции');
        }
        argCountStack[argCountStack.length - 1] += 1;
        prevType = 'comma';
      } else if (tok.type === '(') {
        if (prevType === 'value') {
          throw new Error('Ожидался оператор перед скобкой в формуле');
        }
        ops.push({ type: '(', value: '(' });
        const isFuncCall = prevType === 'func';
        parenIsFuncStack.push(isFuncCall);
        if (isFuncCall) {
          argCountStack.push(nextTok && nextTok.type === ')' ? 0 : 1);
        }
        prevType = '(';
      } else if (tok.type === ')') {
        while (ops.length > 0 && ops[ops.length - 1].type !== '(') {
          const popped = ops.pop();
          if (popped && popped.type === 'op') {
            output.push(popped);
          }
        }
        if (ops.length === 0 || parenIsFuncStack.length === 0) {
          throw new Error('Несогласованная закрывающая скобка в формуле');
        }
        ops.pop(); // '('
        const isFuncCall = parenIsFuncStack.pop();
        if (isFuncCall) {
          const fnTok = ops.pop();
          const argc = argCountStack.pop() ?? 0;
          if (fnTok?.type !== 'func') {
            throw new Error('Некорректный вызов функции в формуле');
          }
          if (argc > 0 && prevType !== 'value') {
            throw new Error(`Некорректный список аргументов функции '${fnTok.value}'`);
          }
          const arity = FUNC_ARITY[fnTok.value];
          if (arity && (argc < arity[0] || argc > arity[1])) {
            throw new Error(
              `Функция '${fnTok.value}' ожидает от ${arity[0]} до ${arity[1]} арг., передано ${argc}`
            );
          }
          output.push({ type: 'call', value: fnTok.value, argc });
        } else if (prevType !== 'value') {
          throw new Error('Пустые или незавершённые скобки в формуле');
        }
        prevType = 'value';
      } else if (tok.type === 'op') {
        let op = tok.value;
        const isUnary =
          prevType === 'start' || prevType === 'op' || prevType === '(' || prevType === 'comma';
        let isPrefixOp = false;
        if (isUnary && (op === '-' || op === '+')) {
          if (op === '+') {
            prevType = 'op';
            continue;
          }
          op = 'u-';
          isPrefixOp = true;
        } else if (isUnary && op === '!') {
          op = 'u!';
          isPrefixOp = true;
        } else if (isUnary) {
          throw new Error(`Неожиданный бинарный оператор '${op}'`);
        } else if (op === '!') {
          throw new Error('Некорректное положение оператора !');
        }
        if (!isPrefixOp) {
          const prec = OP_PRECEDENCE[op];
          while (ops.length > 0 && ops[ops.length - 1].type === 'op') {
            const topOp = ops[ops.length - 1].value;
            const topPrec = OP_PRECEDENCE[topOp];
            if (
              (RIGHT_ASSOC.has(op) && prec < topPrec) ||
              (!RIGHT_ASSOC.has(op) && prec <= topPrec)
            ) {
              const popped = ops.pop();
              if (popped && popped.type === 'op') {
                output.push(popped);
              }
            } else {
              break;
            }
          }
        }
        ops.push({ type: 'op', value: op });
        prevType = 'op';
      }
    }

    if (prevType !== 'value') {
      throw new Error('Незавершённое выражение в формуле');
    }

    while (ops.length > 0) {
      const top = ops.pop();
      if (!top) break;
      if (top.type === '(') {
        throw new Error('Несогласованные скобки в формуле');
      }
      if (top.type === 'op') {
        output.push(top);
      }
    }

    // Валидация баланса стека RPN
    let depth = 0;
    for (let i = 0; i < output.length; i++) {
      const t = output[i];
      if (t.type === 'num' || t.type === 'var') {
        depth += 1;
      } else if (t.type === 'op') {
        if (t.value === 'u-' || t.value === 'u!') {
          if (depth < 1) throw new Error('Недостаточно операндов для унарного оператора');
        } else {
          if (depth < 2) throw new Error(`Недостаточно операндов для оператора '${t.value}'`);
          depth -= 1;
        }
      } else if (t.type === 'call') {
        if (depth < t.argc) throw new Error(`Недостаточно аргументов для функции '${t.value}'`);
        depth = depth - t.argc + 1;
      }
    }
    if (depth !== 1) {
      throw new Error('Несбалансированное выражение в формуле');
    }

    if (this._cache.size < 512) {
      this._cache.set(key, output);
    }
    return output;
  }

  evaluate(
    expr: string | RpnToken[],
    bytes: ArrayLike<number> | null | undefined,
    extraVars: Record<string, number> | null = null
  ): number | null {
    const rpn = Array.isArray(expr) ? expr : this.compile(expr);
    const stack: number[] = [];
    const byteArr = bytes || [];

    for (let i = 0; i < rpn.length; i++) {
      const tok = rpn[i];
      if (tok.type === 'num') {
        stack.push(tok.value);
      } else if (tok.type === 'var') {
        if (extraVars && Object.hasOwn(extraVars, tok.value)) {
          stack.push(Number(extraVars[tok.value]) || 0);
        } else if (tok.value === 'BYTES' || tok.value === 'LEN') {
          stack.push(byteArr.length || 0);
        } else if (tok.byteIdx >= 0 && tok.byteIdx < byteArr.length) {
          stack.push(byteArr[tok.byteIdx] & 0xff);
        } else {
          stack.push(0);
        }
      } else if (tok.type === 'op') {
        if (tok.value === 'u-') {
          stack.push(-(stack.pop() ?? 0));
          continue;
        }
        if (tok.value === 'u!') {
          stack.push(stack.pop() ? 0 : 1);
          continue;
        }
        const b = stack.pop() ?? 0;
        const a = stack.pop() ?? 0;
        switch (tok.value) {
          case '+':
            stack.push(a + b);
            break;
          case '-':
            stack.push(a - b);
            break;
          case '*':
            stack.push(a * b);
            break;
          case '/':
            stack.push(b === 0 ? Number.NaN : a / b);
            break;
          case '%':
            stack.push(b === 0 ? Number.NaN : a % b);
            break;
          case '^':
            stack.push(a ** b);
            break;
          case '&':
            stack.push(((a >>> 0) & (b >>> 0)) >>> 0);
            break;
          case '|':
            stack.push(((a >>> 0) | (b >>> 0)) >>> 0);
            break;
          case '<<':
            stack.push(_safeShiftLeft(a, b));
            break;
          case '>>':
            stack.push(_safeShiftRight(a, b));
            break;
          case '<':
            stack.push(a < b ? 1 : 0);
            break;
          case '<=':
            stack.push(a <= b ? 1 : 0);
            break;
          case '>':
            stack.push(a > b ? 1 : 0);
            break;
          case '>=':
            stack.push(a >= b ? 1 : 0);
            break;
          case '==':
            stack.push(a === b ? 1 : 0);
            break;
          case '!=':
            stack.push(a !== b ? 1 : 0);
            break;
          default:
            throw new Error(`Неизвестный оператор ${tok.value}`);
        }
      } else if (tok.type === 'call') {
        const args = new Array<number>(tok.argc);
        for (let k = tok.argc - 1; k >= 0; k--) {
          args[k] = stack.pop() ?? 0;
        }
        const fn = BUILTIN_FUNCS[tok.value];
        stack.push(fn(args));
      }
    }

    const result = stack.length > 0 ? stack[stack.length - 1] : Number.NaN;
    return Number.isFinite(result) ? result : null;
  }

  /**
   * Декодирование сигнала формата OBDb (bix, len, mul, div, add, sign, endianness).
   */
  evaluateBitSignal(
    bytes: ArrayLike<number> | null | undefined,
    fmt: Partial<ObdbBitFormat> | null | undefined
  ): number | null {
    if (!bytes || !fmt) return null;
    const bix = Number(fmt.bix) || 0;
    const rawLen = Number(fmt.len);
    const len = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(53, Math.round(rawLen)) : 8;
    const totalBits = bytes.length * 8;
    if (bix < 0 || bix + len > totalBits) return null;

    let raw = 0;
    if (fmt.endian === 'little') {
      if (bix % 8 === 0 && len % 8 === 0) {
        const byteStart = bix >>> 3;
        const byteCount = len >>> 3;
        for (let i = 0; i < byteCount; i++) {
          raw += (bytes[byteStart + i] & 0xff) * 256 ** i;
        }
      } else {
        // Intel LSB-first битовая нумерация для невыровненных little-endian сигналов
        for (let i = 0; i < len; i++) {
          const bitPos = bix + i;
          const byteIdx = bitPos >>> 3;
          const bitInByte = bitPos & 7;
          const bitVal = ((bytes[byteIdx] & 0xff) >>> bitInByte) & 1;
          raw += bitVal * 2 ** i;
        }
      }
    } else {
      // Big-endian MSB-first (стандарт SAE J1979 / OBDb / CAN Motorola)
      for (let i = 0; i < len; i++) {
        const bitPos = bix + i;
        const byteIdx = bitPos >>> 3;
        const bitInByte = 7 - (bitPos & 7);
        const bitVal = ((bytes[byteIdx] & 0xff) >>> bitInByte) & 1;
        raw = raw * 2 + bitVal;
      }
    }

    if (fmt.sign) {
      raw = _toSigned(raw, len);
    }

    const mul = fmt.mul !== undefined && fmt.mul !== null ? Number(fmt.mul) : 1;
    const div = fmt.div !== undefined && fmt.div !== null ? Number(fmt.div) : 1;
    const add = fmt.add !== undefined && fmt.add !== null ? Number(fmt.add) : 0;
    if (!Number.isFinite(mul) || !Number.isFinite(div) || !Number.isFinite(add) || div === 0) {
      return null;
    }
    const val = (raw * mul) / div + add;
    return Number.isFinite(val) ? val : null;
  }
}

/**
 * Конвертер физических величин (каноническая база СИ <-> отображаемые единицы)
 * и хранение пользовательских предпочтений единиц (кПа/бар/psi, кг/ч ↔ г/с, °C/°F).
 */
const UNIT_PREFS_STORAGE_KEY = 'carlab_unit_prefs_v1';
const DEFAULT_UNIT_PREFS: UnitPreferences = {
  pressure: 'kPa',
  maf: 'kg/h',
  temp: 'C'
};

function getGlobalStorage(): KeyValueStorage | null {
  const g = globalThis as { localStorage?: KeyValueStorage };
  return g.localStorage ?? null;
}

function sanitizeUnitPrefs(prefs: Partial<UnitPreferences> | null | undefined): UnitPreferences {
  const pressure: PressureUnitPref =
    prefs?.pressure === 'kPa' || prefs?.pressure === 'bar' || prefs?.pressure === 'psi'
      ? prefs.pressure
      : 'kPa';
  const maf: MafUnitPref = prefs?.maf === 'kg/h' || prefs?.maf === 'g/s' ? prefs.maf : 'kg/h';
  const temp: TempUnitPref = prefs?.temp === 'C' || prefs?.temp === 'F' ? prefs.temp : 'C';
  return { pressure, maf, temp };
}

export interface UnitConverterService {
  getDefaultPreferences(): UnitPreferences;
  getPreferences(): UnitPreferences;
  savePreferences(prefs?: Partial<UnitPreferences> | null): UnitPreferences;
  getDisplayUnit(canonicalUnit: string, prefs?: UnitPreferences | null): string;
  getDisplayDecimals(
    canonicalUnit: string,
    defaultDecimals?: number,
    prefs?: UnitPreferences | null
  ): number;
  convertForDisplay<T extends number | null | undefined>(
    value: T,
    canonicalUnit: string,
    prefs?: UnitPreferences | null
  ): T extends number ? number : T;
  convert<T extends number | null | undefined>(
    value: T,
    fromUnit: string,
    toUnit: string
  ): T extends number ? number : T;
}

export function createUnitConverter(
  storageProvider: () => KeyValueStorage | null = getGlobalStorage
): UnitConverterService {
  return {
    getDefaultPreferences(): UnitPreferences {
      return { ...DEFAULT_UNIT_PREFS };
    },

    getPreferences(): UnitPreferences {
      try {
        const storage = storageProvider();
        if (!storage) return { ...DEFAULT_UNIT_PREFS };
        const raw = storage.getItem(UNIT_PREFS_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_UNIT_PREFS };
        const parsed = JSON.parse(raw) as Partial<UnitPreferences> | null;
        return sanitizeUnitPrefs(parsed);
      } catch {
        return { ...DEFAULT_UNIT_PREFS };
      }
    },

    savePreferences(prefs?: Partial<UnitPreferences> | null): UnitPreferences {
      const clean = sanitizeUnitPrefs(prefs);
      try {
        const storage = storageProvider();
        if (storage) {
          storage.setItem(UNIT_PREFS_STORAGE_KEY, JSON.stringify(clean));
        }
      } catch {
        // ignore storage errors
      }
      return clean;
    },

    getDisplayUnit(canonicalUnit: string, prefs: UnitPreferences | null = null): string {
      const p = prefs || this.getPreferences();
      const u = String(canonicalUnit || '')
        .trim()
        .toLowerCase();
      if (u === 'кпа' || u === 'kpa') {
        if (p.pressure === 'bar') return 'бар';
        if (p.pressure === 'psi') return 'psi';
        return 'кПа';
      }
      if (u === 'кг/ч' || u === 'kg/h') {
        return p.maf === 'g/s' ? 'г/с' : 'кг/ч';
      }
      if (u === '°c' || u === 'c') {
        return p.temp === 'F' ? '°F' : '°C';
      }
      return canonicalUnit;
    },

    getDisplayDecimals(
      canonicalUnit: string,
      defaultDecimals = 1,
      prefs: UnitPreferences | null = null
    ): number {
      const p = prefs || this.getPreferences();
      const u = String(canonicalUnit || '')
        .trim()
        .toLowerCase();
      if (u === 'кпа' || u === 'kpa') {
        if (p.pressure === 'bar') return 2;
        if (p.pressure === 'psi') return 1;
        return defaultDecimals;
      }
      if (u === 'кг/ч' || u === 'kg/h') {
        return p.maf === 'g/s' ? 2 : defaultDecimals;
      }
      return defaultDecimals;
    },

    convertForDisplay<T extends number | null | undefined>(
      value: T,
      canonicalUnit: string,
      prefs: UnitPreferences | null = null
    ): T extends number ? number : T {
      const targetUnit = this.getDisplayUnit(canonicalUnit, prefs);
      return this.convert(value, canonicalUnit, targetUnit);
    },

    convert<T extends number | null | undefined>(
      value: T,
      fromUnit: string,
      toUnit: string
    ): T extends number ? number : T {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) {
        return value as T extends number ? number : T;
      }
      const v = Number(value);
      const from = String(fromUnit || '')
        .trim()
        .toLowerCase();
      const to = String(toUnit || '')
        .trim()
        .toLowerCase();
      if (!from || !to || from === to) return v as T extends number ? number : T;

      // Температура
      if ((from === '°c' || from === 'c') && (to === '°f' || to === 'f')) {
        return (v * 1.8 + 32) as T extends number ? number : T;
      }
      if ((from === '°f' || from === 'f') && (to === '°c' || to === 'c')) {
        return ((v - 32) / 1.8) as T extends number ? number : T;
      }

      // Скорость
      if ((from === 'км/ч' || from === 'km/h' || from === 'kph') && to === 'mph') {
        return (v * 0.621371) as T extends number ? number : T;
      }
      if (from === 'mph' && (to === 'км/ч' || to === 'km/h' || to === 'kph')) {
        return (v / 0.621371) as T extends number ? number : T;
      }

      // Массовый расход воздуха (г/с <-> кг/ч)
      if ((from === 'g/s' || from === 'г/с') && (to === 'кг/ч' || to === 'kg/h')) {
        return (v * 3.6) as T extends number ? number : T;
      }
      if ((from === 'кг/ч' || from === 'kg/h') && (to === 'g/s' || to === 'г/с')) {
        return (v / 3.6) as T extends number ? number : T;
      }

      // Давление (кПа <-> bar <-> psi) — без прототипа, чтобы защититься от ключей вроде 'constructor'/'toString'
      const toKpa: Record<string, number> = Object.assign(Object.create(null), {
        kpa: 1,
        кпа: 1,
        bar: 100,
        бар: 100,
        psi: 6.894757
      });
      if (toKpa[from] !== undefined && toKpa[to] !== undefined) {
        return ((v * toKpa[from]) / toKpa[to]) as T extends number ? number : T;
      }

      // Мощность (л.с. <-> кВт)
      if ((from === 'л.с.' || from === 'hp') && (to === 'квт' || to === 'kw')) {
        return (v * 0.735499) as T extends number ? number : T;
      }
      if ((from === 'квт' || from === 'kw') && (to === 'л.с.' || to === 'hp')) {
        return (v / 0.735499) as T extends number ? number : T;
      }

      return v as T extends number ? number : T;
    }
  };
}

export const UnitConverter: UnitConverterService = createUnitConverter();
