/**
 * Протокольный слой чтения, декодирования, безопасной read-modify-write кодировки,
 * записи и верификации конфигурации модулей ЦБКЭ / электропакета ВАЗ:
 *  - `bcm_41`: ЦБКЭ Приора (K-Line 0x41/F1, чтение `21 01` -> `61 01`, запись `3E` + `31 04 00 00` + `31 04 00 <byte>`)
 *  - `bcm_kalina_norma`: ЦБКЭ Калина НОРМА АПС-6.1 (K-Line 0x41/F1, чтение `21 30` -> `61 30`, запись `3E` + `3B <id> 0F|F0`)
 *  - `bcm_granta_can`: ЦБКЭ Granta / Priora 2 CAN (11-bit 7E7/7EF, чтение `31 03 00 01..07`, запись `31 01 00 01..07 <data>`)
 */

import type { ElmTransportLike } from '../types';
import { looksLikeKwpHeaderedFrame, parseKwpFrame, stripDataErrorTail } from './kwp-frame';
import { IsoTpParser } from './obd2';
import {
  applyBitMaskRmw,
  areBcmConfigValuesEqual,
  buildBcmConfigConfirmText,
  buildPrioraWriteByteFrom2101,
  bytesToHexUpper,
  cloneRawSlots,
  computeBcmConfigDiff,
  decodeBcmConfig,
  encodeBcmConfigRmw,
  formatBcmConfigValue,
  hexMapToRawSlots,
  hexToUint8Array,
  rawSlotsToHexMap,
  validateBcmConfigValue,
  validateBcmConfigValues
} from './vaz-bcm/codec';
import {
  BCM_CONFIG_SCHEMAS,
  type BcmConfigBooleanParam,
  type BcmConfigDiffItem,
  type BcmConfigEncodeResult,
  type BcmConfigEnumOption,
  type BcmConfigEnumParam,
  type BcmConfigMismatch,
  type BcmConfigModuleId,
  type BcmConfigNumberParam,
  type BcmConfigParamBase,
  type BcmConfigParamSpec,
  type BcmConfigReadResult,
  type BcmConfigSchema,
  type BcmConfigValue,
  type BcmConfigValues,
  type BcmConfigWriteOptions,
  type BcmConfigWriteResult,
  getBcmConfigSchema,
  isBcmConfigSupported
} from './vaz-bcm/schemas';
import { VazBodyScanner } from './vaz-body-modules';
import { decodeUdsNrc } from './vaz-transmission-service';

export type {
  BcmConfigBooleanParam,
  BcmConfigDiffItem,
  BcmConfigEncodeResult,
  BcmConfigEnumOption,
  BcmConfigEnumParam,
  BcmConfigMismatch,
  BcmConfigModuleId,
  BcmConfigNumberParam,
  BcmConfigParamBase,
  BcmConfigParamSpec,
  BcmConfigReadResult,
  BcmConfigSchema,
  BcmConfigValue,
  BcmConfigValues,
  BcmConfigWriteOptions,
  BcmConfigWriteResult
};
export {
  applyBitMaskRmw,
  areBcmConfigValuesEqual,
  BCM_CONFIG_SCHEMAS,
  buildBcmConfigConfirmText,
  buildPrioraWriteByteFrom2101,
  bytesToHexUpper,
  cloneRawSlots,
  computeBcmConfigDiff,
  decodeBcmConfig,
  encodeBcmConfigRmw,
  formatBcmConfigValue,
  getBcmConfigSchema,
  hexMapToRawSlots,
  hexToUint8Array,
  isBcmConfigSupported,
  rawSlotsToHexMap,
  validateBcmConfigValue,
  validateBcmConfigValues
};

// ---------- Протокольный парсинг K-Line и CAN ответов ----------

function cleanHex(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/[\r\n>]/g, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function isBusFatalError(raw: string | null | undefined): boolean {
  return /CAN\s*ERROR|BUS\s*ERROR|BUS\s*INIT\s*:?.*ERROR|UNABLE\s*TO\s*CONNECT|FB\s*ERROR/i.test(
    String(raw || '')
  );
}

function extractKwpReply(
  rawResp: string | null | undefined,
  reqSid: number,
  expectedSubByte?: number
):
  | { kind: 'positive'; payload: Uint8Array }
  | { kind: 'negative'; nrc: number; rawHex: string }
  | { kind: 'no_data' } {
  const posSid = (reqSid + 0x40) & 0xff;
  const reqSidHex = reqSid.toString(16).toUpperCase().padStart(2, '0');
  const posSidHex = posSid.toString(16).toUpperCase().padStart(2, '0');
  const subHex =
    expectedSubByte !== undefined
      ? expectedSubByte.toString(16).toUpperCase().padStart(2, '0')
      : null;

  const { text: stripped, hadDataError } = stripDataErrorTail(rawResp);
  if (looksLikeKwpHeaderedFrame(hadDataError ? rawResp : stripped)) {
    const parsed = parseKwpFrame(rawResp);
    if (parsed.ok && parsed.payloadBytes.length >= 1) {
      if (parsed.payloadBytes[0] === posSid) {
        if (expectedSubByte === undefined || parsed.payloadBytes[1] === expectedSubByte) {
          return { kind: 'positive', payload: parsed.payloadBytes };
        }
      }
      if (
        parsed.payloadBytes[0] === 0x7f &&
        parsed.payloadBytes[1] === reqSid &&
        parsed.payloadBytes.length >= 3 &&
        parsed.payloadBytes[2] !== 0x78
      ) {
        return {
          kind: 'negative',
          nrc: parsed.payloadBytes[2],
          rawHex: bytesToHexUpper(parsed.payloadBytes.subarray(0, 3))
        };
      }
    }
    if (hadDataError) {
      return { kind: 'no_data' };
    }
  }

  let clean = cleanHex(stripped);
  clean = clean.replace(new RegExp(`^(?:7F${reqSidHex}78)+`), '');
  if (!clean || clean.length < 2) return { kind: 'no_data' };

  const negPrefix = `7F${reqSidHex}`;
  if (clean.startsWith(negPrefix) && clean.length >= 6) {
    const nrcHex = clean.slice(4, 6);
    if (nrcHex !== '78') {
      const nrc = Number.parseInt(nrcHex, 16);
      return { kind: 'negative', nrc, rawHex: `7F${reqSidHex}${nrcHex}` };
    }
  }

  for (let pos = 0; pos + 1 < clean.length; pos += 2) {
    if (clean.slice(pos, pos + 2) === posSidHex) {
      if (subHex && clean.slice(pos + 2, pos + 4) !== subHex) continue;
      return { kind: 'positive', payload: hexToUint8Array(clean.slice(pos)) };
    }
  }

  if (clean.length <= 18) {
    for (let pos = 0; pos + 5 < clean.length; pos += 2) {
      if (clean.slice(pos, pos + 4) === negPrefix) {
        const nrcHex = clean.slice(pos + 4, pos + 6);
        if (nrcHex === '78') continue;
        const nrc = Number.parseInt(nrcHex, 16);
        return { kind: 'negative', nrc, rawHex: `7F${reqSidHex}${nrcHex}` };
      }
    }
  }
  return { kind: 'no_data' };
}

function extractCanReply(
  rawResp: string | null | undefined,
  reqSid: number,
  rxId = '7EF'
):
  | { kind: 'positive'; payload: Uint8Array }
  | { kind: 'pending'; rawHex: string }
  | { kind: 'negative'; nrc: number; rawHex: string }
  | { kind: 'bus_error'; message: string }
  | { kind: 'no_data' } {
  if (isBusFatalError(rawResp)) {
    return { kind: 'bus_error', message: `Ошибка шины CAN: ${String(rawResp || '').trim()}` };
  }
  if (!rawResp || IsoTpParser.isNegativeOrEmpty(rawResp)) {
    return { kind: 'no_data' };
  }
  const reqSidHex = reqSid.toString(16).toUpperCase().padStart(2, '0');
  const posSid = (reqSid + 0x40) & 0xff;
  const parsed = IsoTpParser.parse(rawResp, 'CAN_11BIT', reqSidHex);

  const ordered: Uint8Array[] = [];
  const rxUpper = rxId.toUpperCase();
  const rxVal = parsed.get(rxUpper);
  if (rxVal) ordered.push(rxVal);
  const defVal = parsed.get('DEFAULT');
  if (defVal) ordered.push(defVal);
  for (const [k, v] of parsed.entries()) {
    if (k !== rxUpper && k !== 'DEFAULT') ordered.push(v);
  }

  for (const bytes of ordered) {
    if (bytes.length >= 1 && bytes[0] === posSid) {
      return { kind: 'positive', payload: bytes };
    }
  }
  for (const bytes of ordered) {
    if (bytes.length >= 3 && bytes[0] === 0x7f && bytes[1] === reqSid) {
      const nrc = bytes[2];
      const rawHex = bytesToHexUpper(bytes.subarray(0, 3));
      if (nrc === 0x78) return { kind: 'pending', rawHex };
      return { kind: 'negative', nrc, rawHex };
    }
  }

  const clean = cleanHex(rawResp);
  const negRe = new RegExp(`7F${reqSidHex}([0-9A-F]{2})`, 'g');
  let sawPending = false;
  let m = negRe.exec(clean);
  while (m) {
    if (m[1] === '78') {
      sawPending = true;
    } else {
      return {
        kind: 'negative',
        nrc: Number.parseInt(m[1], 16),
        rawHex: `7F${reqSidHex}${m[1]}`
      };
    }
    m = negRe.exec(clean);
  }
  if (sawPending) return { kind: 'pending', rawHex: `7F${reqSidHex}78` };
  return { kind: 'no_data' };
}

/**
 * Извлекает начальный байт конфигурации Приоры (write_cfg) из кадра 61 01 <d0..d17>,
 * сохраняя биты комплектации из prevWriteByte (по умолчанию 0x40 = «Норма»).
 */

const CAN_GRANTA_SLOTS: readonly { slot: string; ridHex: string; minDataLen: number }[] = [
  { slot: 'r01', ridHex: '0001', minDataLen: 1 },
  { slot: 'r02', ridHex: '0002', minDataLen: 1 },
  { slot: 'r03', ridHex: '0003', minDataLen: 2 },
  { slot: 'r04', ridHex: '0004', minDataLen: 2 },
  { slot: 'r05', ridHex: '0005', minDataLen: 1 },
  { slot: 'r06', ridHex: '0006', minDataLen: 1 },
  { slot: 'r07', ridHex: '0007', minDataLen: 1 }
];

// ---------- Внутренние хелперы чтения/записи внутри открытой сессии ----------

async function sendKlineStep(
  elm: ElmTransportLike,
  mod: NonNullable<ReturnType<typeof VazBodyScanner.getModuleById>>,
  cmdHex: string,
  sentCommands: string[],
  timeoutMs = 1800
): Promise<string> {
  const hdrOk = await VazBodyScanner._setKlineHeaderForCmd(elm, mod, cmdHex);
  if (!hdrOk) {
    throw new Error(`Адаптер не подтвердил заголовок K-Line перед командой ${cmdHex}`);
  }
  sentCommands.push(cmdHex);
  const raw = await elm.send(cmdHex, timeoutMs);
  return String(raw || '');
}

async function sendCanWithPending(
  elm: ElmTransportLike,
  cmdHex: string,
  reqSid: number,
  rxId: string,
  sentCommands: string[],
  delayFn: (ms: number) => Promise<void>,
  pendingDelayMs: number,
  maxPendingRetries: number,
  timeoutMs = 2000
): Promise<Uint8Array> {
  const isIdempotentRead = cmdHex.toUpperCase().startsWith('3103');
  sentCommands.push(cmdHex);
  let raw = String((await elm.send(cmdHex, timeoutMs)) || '');
  let waitingAfterTesterPresent = false;
  for (let attempt = 0; attempt <= maxPendingRetries; attempt++) {
    const reply = extractCanReply(raw, reqSid, rxId);
    if (reply.kind === 'positive') {
      return reply.payload;
    }
    if (reply.kind === 'bus_error') {
      throw new Error(reply.message);
    }
    if (reply.kind === 'negative') {
      throw new Error(
        `Блок отклонил команду ${cmdHex}: ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
      );
    }
    const isTesterPresentAckOnly =
      waitingAfterTesterPresent && extractCanReply(raw, 0x3e, rxId).kind === 'positive';
    if ((reply.kind === 'pending' || isTesterPresentAckOnly) && attempt < maxPendingRetries) {
      await delayFn(pendingDelayMs);
      if (isIdempotentRead) {
        waitingAfterTesterPresent = false;
        sentCommands.push(cmdHex);
        raw = String((await elm.send(cmdHex, timeoutMs).catch(() => '')) || '');
        continue;
      }
      if (waitingAfterTesterPresent) {
        waitingAfterTesterPresent = false;
        sentCommands.push(cmdHex);
        raw = String((await elm.send(cmdHex, timeoutMs).catch(() => '')) || '');
        continue;
      }
      waitingAfterTesterPresent = true;
      sentCommands.push('3E00');
      raw = String((await elm.send('3E00', 1200).catch(() => '')) || '');
      continue;
    }
    throw new Error(`Блок не ответил на команду ${cmdHex}`);
  }
  throw new Error(`Превышено ожидание ответа блока на команду ${cmdHex}`);
}

async function readRawSlotsInSession(
  elm: ElmTransportLike,
  moduleId: BcmConfigModuleId,
  mod: NonNullable<ReturnType<typeof VazBodyScanner.getModuleById>>,
  sentCommands: string[],
  delayFn: (ms: number) => Promise<void>,
  pendingDelayMs: number,
  maxPendingRetries: number,
  prevPrioraWriteByte?: number
): Promise<Record<string, Uint8Array>> {
  if (moduleId === 'bcm_41') {
    const raw = await sendKlineStep(elm, mod, '2101', sentCommands, 1800);
    const reply = extractKwpReply(raw, 0x21, 0x01);
    if (reply.kind === 'negative') {
      throw new Error(
        `ЦБКЭ Приора отклонил чтение 21 01: ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
      );
    }
    if (reply.kind !== 'positive' || reply.payload.length < 12) {
      throw new Error('ЦБКЭ Приора не вернул корректный кадр конфигурации (61 01)');
    }
    const d = reply.payload.subarray(2);
    const writeByte = buildPrioraWriteByteFrom2101(d, prevPrioraWriteByte ?? 0x40);
    return {
      frame_2101: new Uint8Array(d),
      write_cfg: new Uint8Array([writeByte])
    };
  }

  if (moduleId === 'bcm_kalina_norma') {
    const raw = await sendKlineStep(elm, mod, '2130', sentCommands, 1800);
    const reply = extractKwpReply(raw, 0x21, 0x30);
    if (reply.kind === 'negative') {
      throw new Error(
        `ЦБКЭ Калина НОРМА отклонил чтение 21 30: ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
      );
    }
    if (reply.kind !== 'positive' || reply.payload.length < 12) {
      throw new Error('ЦБКЭ Калина НОРМА не вернул корректный кадр конфигурации (61 30)');
    }
    const d = reply.payload.subarray(2);
    return {
      frame_2130: new Uint8Array(d)
    };
  }

  // bcm_granta_can (CAN 7E7/7EF): 31 03 00 01 .. 31 03 00 07
  const rxId = (mod.rxId || mod.tadr || '7EF').toUpperCase();
  const rawSlots: Record<string, Uint8Array> = {};
  for (const item of CAN_GRANTA_SLOTS) {
    const cmd = `3103${item.ridHex}`;
    const payload = await sendCanWithPending(
      elm,
      cmd,
      0x31,
      rxId,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries,
      2000
    );
    const expectedRidHi = Number.parseInt(item.ridHex.slice(0, 2), 16);
    const expectedRidLo = Number.parseInt(item.ridHex.slice(2, 4), 16);
    if (
      payload.length < 4 + item.minDataLen ||
      payload[1] !== 0x03 ||
      payload[2] !== expectedRidHi ||
      payload[3] !== expectedRidLo
    ) {
      throw new Error(`Некорректный формат ответа ЦБКЭ CAN на ${cmd}: ${bytesToHexUpper(payload)}`);
    }
    rawSlots[item.slot] = new Uint8Array(payload.subarray(4));
  }
  return rawSlots;
}

// ---------- Публичные протокольные функции чтения и записи ----------

/**
 * Чтение сырых байтов и декодирование конфигурации ЦБКЭ.
 */
export async function readBcmConfig(
  elm: ElmTransportLike,
  moduleId: BcmConfigModuleId,
  options?: {
    delayFn?: (ms: number) => Promise<void>;
    pendingDelayMs?: number;
    maxPendingRetries?: number;
    prevPrioraWriteByte?: number;
  }
): Promise<BcmConfigReadResult> {
  if (!elm?.isConnected) throw new Error('Адаптер не подключён');
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) throw new Error(`Неизвестный блок электропакета: ${moduleId}`);

  const delayFn = options?.delayFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pendingDelayMs = options?.pendingDelayMs ?? 300;
  const maxPendingRetries = options?.maxPendingRetries ?? 5;
  const sentCommands: string[] = [];

  const alive = await VazBodyScanner._initTarget(elm, mod);
  if (!alive) {
    await VazBodyScanner._closeTarget(elm, mod);
    throw new Error(`Блок «${mod.shortName}» не ответил при подключении`);
  }

  try {
    const rawSlots = await readRawSlotsInSession(
      elm,
      moduleId,
      mod,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries,
      options?.prevPrioraWriteByte
    );
    const values = decodeBcmConfig(moduleId, rawSlots);
    return {
      moduleId,
      rawSlots,
      rawHexSlots: rawSlotsToHexMap(rawSlots),
      values,
      readAt: Date.now(),
      sentCommands
    };
  } finally {
    await VazBodyScanner._closeTarget(elm, mod);
  }
}

/**
 * Безопасная read-modify-write запись конфигурации ЦБКЭ с обязательной верификацией
 * повторным чтением блока и сравнением записанных значений/байтов.
 */
export async function writeBcmConfig(
  elm: ElmTransportLike,
  moduleId: BcmConfigModuleId,
  baseRawSlots: Record<string, Uint8Array>,
  targetValues: BcmConfigValues,
  options?: BcmConfigWriteOptions
): Promise<BcmConfigWriteResult> {
  if (!elm?.isConnected) throw new Error('Адаптер не подключён');
  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) throw new Error(`Неизвестный блок электропакета: ${moduleId}`);

  const encoded = encodeBcmConfigRmw(moduleId, baseRawSlots, targetValues);
  const errorMessages = Object.values(encoded.validationErrors);
  if (errorMessages.length > 0) {
    throw new Error(`Проверьте введённые значения: ${errorMessages[0]}`);
  }

  const schema = BCM_CONFIG_SCHEMAS[moduleId];
  const delayFn = options?.delayFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const verifyDelayMs = options?.verifyDelayMs ?? 150;
  const pendingDelayMs = options?.pendingDelayMs ?? 300;
  const maxPendingRetries = options?.maxPendingRetries ?? 5;
  const sentCommands: string[] = [];

  const alive = await VazBodyScanner._initTarget(elm, mod);
  if (!alive) {
    await VazBodyScanner._closeTarget(elm, mod);
    throw new Error(`Блок «${mod.shortName}» не ответил при подключении`);
  }

  try {
    if (moduleId === 'bcm_41') {
      const cfgByte = encoded.nextRawSlots.write_cfg?.[0];
      if (cfgByte === undefined) {
        throw new Error('Отсутствует целевой байт конфигурации ЦБКЭ Приора');
      }
      const cfgHex = cfgByte.toString(16).toUpperCase().padStart(2, '0');
      await sendKlineStep(elm, mod, '3E', sentCommands, 1200);

      const rawReset = await sendKlineStep(elm, mod, '31040000', sentCommands, 1800);
      const resetReply = extractKwpReply(rawReset, 0x31);
      if (resetReply.kind === 'negative') {
        throw new Error(
          `ЦБКЭ Приора отклонил подготовку записи (31 04 00 00): ${decodeUdsNrc(resetReply.nrc)} (${resetReply.rawHex})`
        );
      }
      if (resetReply.kind !== 'positive') {
        throw new Error('ЦБКЭ Приора не подтвердил подготовку записи (31 04 00 00)');
      }

      const writeCmd = `310400${cfgHex}`;
      const rawWrite = await sendKlineStep(elm, mod, writeCmd, sentCommands, 2000);
      const writeReply = extractKwpReply(rawWrite, 0x31);
      if (writeReply.kind === 'negative') {
        throw new Error(
          `ЦБКЭ Приора отклонил запись (${writeCmd}): ${decodeUdsNrc(writeReply.nrc)} (${writeReply.rawHex})`
        );
      }
      if (writeReply.kind !== 'positive') {
        throw new Error(`ЦБКЭ Приора не подтвердил запись конфигурации (${writeCmd})`);
      }
    } else if (moduleId === 'bcm_kalina_norma') {
      const paramsToWrite = options?.forceWriteAll
        ? schema.params
        : schema.params.filter((p) => encoded.changedParamIds.includes(p.id));

      for (const param of paramsToWrite) {
        const val = Boolean(targetValues[param.id]);
        const cmd = val ? param.writeCmdOn : param.writeCmdOff;
        if (!cmd) continue;
        await sendKlineStep(elm, mod, '3E', sentCommands, 1200);
        const rawWrite = await sendKlineStep(elm, mod, cmd, sentCommands, 1800);
        const reply = extractKwpReply(rawWrite, 0x3b);
        if (reply.kind === 'negative') {
          throw new Error(
            `ЦБКЭ Калина НОРМА отклонил запись «${param.label}» (${cmd}): ${decodeUdsNrc(reply.nrc)} (${reply.rawHex})`
          );
        }
        if (reply.kind !== 'positive') {
          throw new Error(`ЦБКЭ Калина НОРМА не подтвердил запись «${param.label}» (${cmd})`);
        }
      }
    } else {
      // bcm_granta_can: 31 01 00 0N <rmwData>
      const rxId = (mod.rxId || mod.tadr || '7EF').toUpperCase();
      const slotsToWrite = options?.forceWriteAll
        ? CAN_GRANTA_SLOTS
        : CAN_GRANTA_SLOTS.filter((s) => encoded.changedSlotKeys.includes(s.slot));

      for (const item of slotsToWrite) {
        const dataBuf = encoded.nextRawSlots[item.slot];
        if (!dataBuf) continue;
        const cmd = `3101${item.ridHex}${bytesToHexUpper(dataBuf)}`;
        const payload = await sendCanWithPending(
          elm,
          cmd,
          0x31,
          rxId,
          sentCommands,
          delayFn,
          pendingDelayMs,
          maxPendingRetries,
          2000
        );
        if (payload.length < 2 || payload[1] !== 0x01) {
          throw new Error(
            `Неожиданный ответ ЦБКЭ CAN на запись ${cmd}: ${bytesToHexUpper(payload)}`
          );
        }
      }
    }

    // Верификация после записи: пауза и повторное чтение из блока
    if (verifyDelayMs > 0) {
      await delayFn(verifyDelayMs);
    }

    const prioraWriteByte = moduleId === 'bcm_41' ? encoded.nextRawSlots.write_cfg?.[0] : undefined;
    const verifiedRawSlots = await readRawSlotsInSession(
      elm,
      moduleId,
      mod,
      sentCommands,
      delayFn,
      pendingDelayMs,
      maxPendingRetries,
      prioraWriteByte
    );
    const verifiedValues = decodeBcmConfig(moduleId, verifiedRawSlots);

    const mismatches: BcmConfigMismatch[] = [];
    for (const param of schema.params) {
      if (param.verifiable === false) continue;
      const expected = targetValues[param.id];
      const actual = verifiedValues[param.id];
      if (!areBcmConfigValuesEqual(param, expected, actual)) {
        mismatches.push({
          paramId: param.id,
          label: param.label,
          expected: formatBcmConfigValue(param, expected),
          actual: formatBcmConfigValue(param, actual)
        });
      }
    }

    // Дополнительная побайтная проверка для CAN слотов, которые записывались
    if (moduleId === 'bcm_granta_can') {
      const slotsChecked = options?.forceWriteAll
        ? CAN_GRANTA_SLOTS
        : CAN_GRANTA_SLOTS.filter((s) => encoded.changedSlotKeys.includes(s.slot));
      for (const item of slotsChecked) {
        const expectedHex = bytesToHexUpper(encoded.nextRawSlots[item.slot] || new Uint8Array(0));
        const actualHex = bytesToHexUpper(verifiedRawSlots[item.slot] || new Uint8Array(0));
        if (expectedHex !== actualHex) {
          const alreadyReported = mismatches.some((m) => {
            const p = schema.params.find((sp) => sp.id === m.paramId);
            return p?.writeSlot === item.slot;
          });
          if (!alreadyReported) {
            mismatches.push({
              paramId: item.slot,
              label: `Слот ${item.ridHex}`,
              expected: expectedHex,
              actual: actualHex
            });
          }
        }
      }
    }

    const verified = mismatches.length === 0;
    return {
      ok: true,
      verified,
      moduleId,
      writtenRawSlots: encoded.nextRawSlots,
      writtenHexSlots: rawSlotsToHexMap(encoded.nextRawSlots),
      verifiedRawSlots,
      verifiedHexSlots: rawSlotsToHexMap(verifiedRawSlots),
      verifiedValues,
      mismatches,
      sentCommands,
      ...(verified
        ? {}
        : {
            error: `Настройки записаны, но при проверке обнаружены расхождения (${mismatches.length})`
          })
    };
  } finally {
    await VazBodyScanner._closeTarget(elm, mod);
  }
}
