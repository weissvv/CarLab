/**
 * Чистые stateless-декодеры OBD-II (SAE J1979): форматирование 2-байтовых DTC
 * и разбор мониторов готовности (PID 01 01).
 */

import type { BusFormat, DtcCode, ReadinessMonitor, ReadinessResult } from '../../types';

export function formatObdDtcBytes(b1: number, b2: number): string {
  const prefix = ['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03];
  const d1 = (b1 >> 4) & 0x03;
  const d2 = (b1 & 0x0f).toString(16);
  const d3 = ((b2 >> 4) & 0x0f).toString(16);
  const d4 = (b2 & 0x0f).toString(16);
  return `${prefix}${d1}${d2}${d3}${d4}`.toUpperCase();
}

export function extractStandardObdDtcs(
  parsedMap: Map<string, Uint8Array>,
  busFormat: BusFormat,
  positiveSid: number,
  statusText: string,
  isActive: boolean,
  lookupDesc: (code: string) => string
): DtcCode[] {
  const list: DtcCode[] = [];
  const isCan = busFormat === 'CAN_11BIT' || busFormat === 'CAN_29BIT';
  for (const [ecuId, bytes] of parsedMap.entries()) {
    if (!bytes || bytes.length < 2 || bytes[0] !== positiveSid) continue;
    // В CAN (ISO 15765-4 / SAE J1979) байт [1] ответа Mode 03/07/0A всегда является счётчиком DTC
    const maxCount = isCan ? bytes[1] : Number.POSITIVE_INFINITY;
    if (isCan && maxCount === 0) continue;
    const start = isCan ? 2 : 1;
    let ecuDecoded = 0;
    for (let i = start; i + 1 < bytes.length && ecuDecoded < maxCount; i += 2) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      if (b1 === 0x00 && b2 === 0x00) continue;
      const code = formatObdDtcBytes(b1, b2);
      list.push({
        code,
        desc: lookupDesc(code),
        ecu: ecuId,
        statusByte: isActive ? 0x40 : 0x20,
        statusFormat: 'obd',
        isActive,
        statusText
      });
      ecuDecoded += 1;
    }
  }
  return list;
}

export function decodeReadinessBytes(a: number, b: number, c: number, d: number): ReadinessResult {
  const milOn = (a & 0x80) !== 0;
  const dtcCount = a & 0x7f;
  const isDiesel = (b & 0x08) !== 0;
  const monitors: ReadinessMonitor[] = [];

  const addMon = (id: string, name: string, supported: boolean, incomplete: boolean): void => {
    monitors.push({
      id,
      name,
      supported: Boolean(supported),
      ready: Boolean(supported && !incomplete),
      statusText: !supported ? 'Не поддерживается' : !incomplete ? 'Готов (OK)' : 'Не завершён'
    });
  };

  // Непрерывные мониторы (Byte B: биты 0..2 supported, биты 4..6 incomplete)
  addMon('misfire', 'Пропуски воспламенения', (b & 0x01) !== 0, (b & 0x10) !== 0);
  addMon('fuel', 'Топливная система', (b & 0x02) !== 0, (b & 0x20) !== 0);
  addMon('components', 'Комплексные компоненты', (b & 0x04) !== 0, (b & 0x40) !== 0);

  // Периодические мониторы (Byte C supported, Byte D incomplete)
  const periodicDefs: Array<[string, string, number]> = isDiesel
    ? [
        ['nmhc', 'Катализатор NMHC', 0],
        ['nox', 'Монитор NOx / SCR', 1],
        ['boost', 'Давление наддува', 3],
        ['exhaustGas', 'Датчик отработавших газов', 5],
        ['pmFilter', 'Сажевый фильтр (DPF / PM)', 6],
        ['egrVvt', 'Система EGR / VVT', 7]
      ]
    : [
        ['catalyst', 'Катализатор', 0],
        ['heatedCat', 'Нагрев катализатора', 1],
        ['evap', 'Система EVAP (пары топлива)', 2],
        ['secAir', 'Вторичный воздух', 3],
        ['acRefrig', 'Хладагент кондиционера', 4],
        ['o2Sensor', 'Датчики кислорода (O2)', 5],
        ['o2Heater', 'Нагреватели датчиков O2', 6],
        ['egrVvt', 'Система EGR / VVT', 7]
      ];

  for (const [id, name, bit] of periodicDefs) {
    const mask = 1 << bit;
    addMon(id, name, (c & mask) !== 0, (d & mask) !== 0);
  }

  return {
    milOn,
    dtcCount,
    ignitionType: isDiesel ? 'Дизель (CI)' : 'Бензин (SI)',
    isDiesel,
    monitors
  };
}
