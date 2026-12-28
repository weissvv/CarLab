/**
 * Чистые парсеры базовых CAN UDS кадров ЭБУ ВАЗ (`22 00 01 / 02 / 03 / 05 / 07`).
 */

import type { Recorder2105Data, TelemetryData } from '../../types';
import { BaseProtocol } from '../base';
import { isUazMe17CanFamily, isVazMe17Family } from '../vaz-firmware-registry';
import { parseRecorder2105Bytes } from '../vaz-recorder';
import type { VazCanParse220001Options } from './catalog';
import { _extractUdsPayload, _round1, _round2, _round3, _s8, _s16be, _u16be } from './codec';

/**
 * Определяет наличие данных ДАД (MAP) в кадре `62 00 01`:
 * - М74 CAN MAP / М86: `p[62..63] / 16.0` кПа;
 * - УАЗ Bosch ME17.9.71 CAN (`wf.java`): `p[62..63] / 256.0` кПа;
 * - ВАЗ Bosch ME17.9.7(1) CAN (`se.java`, до `p[59]`): MAP отсутствует.
 */
export function detectMapFrom220001(
  rawOrBytes: string | Uint8Array,
  opts?: { familyId?: string } | null
): boolean {
  if (isVazMe17Family(opts?.familyId)) return false;
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x01);
  if (!raw || raw.length < 65) return false;
  const p = raw.subarray(1);
  const divisor = isUazMe17CanFamily(opts?.familyId) ? 256 : 16;
  const mapKpa = _u16be(p[62], p[63]) / divisor;
  return mapKpa >= 10 && mapKpa <= 260;
}

/**
 * Разбирает основной кадр `22 00 01` -> `62 00 01 ...` (М74 CAN / М74 CAN MAP / М75 / М86 / ВАЗ и УАЗ ME17.9.7 CAN).
 */
export function parseFrame220001(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  opts?: VazCanParse220001Options | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x01);
  if (!raw || raw.length < 36) return null;

  // p[0] = 0x00, p[1] = 0x01, p[2..] = данные кадра UDS 62 00 01 (после сервисного байта 0x62)
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  // Только УАЗ ME17.9.71 CAN (`wf.java`) использует компактную раскладку со сдвигом -1;
  // ВАЗ ME17.9.7(1) CAN (`se.java`) идёт в унифицированную ветку М74/М75/М86/B17.
  const isUazMe1797Can = isUazMe17CanFamily(opts?.familyId);

  if (isUazMe1797Can) {
    // УАЗ Bosch ME17.9.71 CAN VS35/VS36 (`wf.java` I1): 1-байтная температура p[4], сдвиг -1
    // Примечание: в `wf.java` `p[2]` не является счётчиком DTC.
    d.voltage = _round2(p[3] / 10);
    d.temp = _round1(p[4] * 0.75 - 48);
    d.rpm = Math.round(_u16be(p[5], p[6]) * 0.25);
    d.speed = Math.round(p[7] * 1.25);
    d.spark = _round1(_s8(p[8]) * 0.75);
    d.injTime = _round2(_u16be(p[9], p[10]) * 0.00634);
    d.throttle = _round1((_u16be(p[11], p[12]) * 100) / 4096);
    d.customSensors.pedalPos = _round1((_u16be(p[13], p[14]) * 100) / 65536);
    d.frlLoad = _round2((_u16be(p[15], p[16]) * 75) / 3200);
    // `wf.java` case 9 (`p[17..18] / 10`): массовый расход воздуха (кг/ч)
    d.maf = _round1(_u16be(p[17], p[18]) / 10);
    // `wf.java` case 10 (`p[19] / 256 + 0.5`): заданное значение коэффициента лямбда
    d.targetLambda = _round3(p[19] / 256 + 0.5);
    d.o2Volt = _round3((_u16be(p[20], p[21]) * 5) / 1000);
    d.o2Period = _round2(p[22] / 100);
    d.o2Volt2 = _round3((_u16be(p[23], p[24]) * 5) / 1000);
    // `wf.java` case 14 (`p[25..26] / 32768`): текущий коэффициент коррекции впрыска (STFT)
    d.lambdaCorr = _round3(_u16be(p[25], p[26]) / 32768);
    d.stft = _round1((d.lambdaCorr - 1) * 100);
    d.altitudeFactor = _round3(p[27] / 64);
    d.addAdapt = _round3((_s16be(p[28], p[29]) * 4) / 10000);
    // `wf.java` case 17 (`p[30..31] / 32768`): мультипликативная адаптация смеси (LTFT)
    d.multAdapt = _round3(_u16be(p[30], p[31]) / 32768);
    d.ltft = _round1((d.multAdapt - 1) * 100);
    // `wf.java` case 18 (`p[32]` s8/4096): I-часть регулирования по ДК; case 19 (`p[33]` u8/256): старение катализатора
    if (p.length > 32) d.customSensors.o2RegI = _round3(_s8(p[32]) / 4096);
    if (p.length > 33) d.customSensors.catAgingFactor = _round3(p[33] / 256);
    if (p.length > 35) d.fuelRate = _round2(_u16be(p[34], p[35]) * 0.00216);
    if (p.length > 36) d.intakeTemp = _round1(p[36] * 0.75 - 48);
    if (p.length > 38) d.airTargetIdle = _round2(_u16be(p[37], p[38]) / 640);
    // `wf.java` case 23 (`p[39..40]` s16be/16384): концентрация топлива в адсорбере (0..2.0)
    if (p.length > 40) d.customSensors.purgeFuelConc = _round3(_s16be(p[39], p[40]) / 16384);
    if (p.length > 41) d.idleTarget = p[41] * 10;
    if (p.length > 43) d.idleAdapt = _round2((_s16be(p[42], p[43]) * 100) / 32768);
    // `wf.java` case 26 (`p[44..45] / 10`): нормальная утечка воздуха через дроссель (кг/ч)
    if (p.length > 45) d.customSensors.throttleAirLeak = _round1(_u16be(p[44], p[45]) / 10);
    if (p.length > 47) d.idleTorqueI = _round2((_s16be(p[46], p[47]) * 100) / 32768);
    if (p.length > 49) d.idleTorquePD = _round2((_s16be(p[48], p[49]) * 100) / 32768);
    if (p.length > 50) d.tempAtStart = _round1(p[50] * 0.75 - 48);

    // Флаги готовности и состояния ЭБУ УАЗ ME17.9.71 CAN (`wf.java`: p[51], p[52], p[53], p[54])
    if (p.length > 51 && d.readiness) {
      const rd = p[51];
      d.readiness.cat = (rd & 0x01) !== 0;
      d.readiness.o2 = (rd & 0x20) !== 0;
      d.readiness.o2Heater = (rd & 0x40) !== 0;
    }
    if (p.length > 52 && d.flags) {
      const fRelays = p[52];
      d.flags.fuelPump = (fRelays & 0x01) !== 0;
      d.flags.acRequest = (fRelays & 0x08) !== 0;
      d.flags.acAllowed = (fRelays & 0x10) !== 0;
      d.flags.fan1 = (fRelays & 0x40) !== 0;
      d.flags.fan2 = (fRelays & 0x80) !== 0;
    }
    if (p.length > 53 && d.flags) {
      const fState = p[53];
      d.flags.idle = (fState & 0x01) !== 0;
      d.flags.purgeActive = (fState & 0x04) !== 0;
      d.flags.o2Ready = (fState & 0x08) !== 0;
      d.flags.lambda = (fState & 0x10) !== 0;
      d.flags.o2_2_ready = (fState & 0x20) !== 0;
      d.flags.o2_2_loop = (fState & 0x40) !== 0;
      d.flags.baseAdapt = (fState & 0x80) !== 0;
    }
    if (p.length > 54 && d.flags) {
      const fMon = p[54];
      d.flags.fuelCut = (fMon & 0x01) !== 0;
      d.flags.knock = (fMon & 0x02) !== 0;
      d.flags.misfirePaused = (fMon & 0x08) !== 0;
      d.flags.roughRoadFlag = (fMon & 0x10) !== 0;
      d.flags.mil = (fMon & 0x80) !== 0;
    }
    if (p.length > 56) {
      const w55 = _u16be(p[55], p[56]);
      d.timeSinceReset = w55 * 6;
      d.timeSinceResetHours = _round1(w55 / 10);
    }
    if (p.length > 58) {
      d.ecuChecksum = _u16be(p[57], p[58]);
    }
    // `wf.java` case 66 (`p[62..63] / 256.0`): абсолютное давление во впускном коллекторе ДАД (кПа)
    if (p.length > 63) {
      const mapVal = _round1(_u16be(p[62], p[63]) / 256);
      if (opts?.isMap || (mapVal >= 10 && mapVal <= 260)) {
        d.mapKpa = mapVal;
      }
      if (d.mapKpa > 0) {
        d.boostKpa = _round1(d.mapKpa - (d.baroKpa > 0 ? d.baroKpa : 101.3));
      }
    }
  } else {
    // Унифицированная карта UDS `62 00 01` для М74 CAN / М74 CAN MAP / М75 CAN / М86 / ВАЗ ME17.9.7(1) CAN (`se`/`zl`/`kl`/`dn`/`un.java`)
    d.dtcCount = p[2] || 0;
    d.voltage = _round2(p[3] / 10);
    d.temp = _round1(_u16be(p[4], p[5]) * 0.75 - 48);
    d.rpm = Math.round(_u16be(p[6], p[7]) * 0.25);
    d.speed = Math.round(p[8] * 1.25);
    d.spark = _round1(_s8(p[9]) * 0.75);
    d.injTime = _round2(_u16be(p[10], p[11]) * 0.00634);
    d.throttle = _round1((_u16be(p[12], p[13]) * 100) / 4096);
    d.customSensors.pedalPos = _round1((_u16be(p[14], p[15]) * 100) / 65536);
    d.frlLoad = _round2((_u16be(p[16], p[17]) * 75) / 3200);
    // OpenDiag `param_129` (`p[18..19] / 10`): массовый расход воздуха (кг/ч)
    d.maf = _round1(_u16be(p[18], p[19]) / 10);
    // OpenDiag `param_205` (`p[20] / 256 + 0.5`): заданное значение коэффициента лямбда
    d.targetLambda = _round3(p[20] / 256 + 0.5);
    d.o2Volt = _round3(p[21] / 200);
    d.o2Period = _round2(p[22] / 100);
    d.o2Volt2 = _round3(p[23] / 200);
    // OpenDiag `param_209` (`p[24..25] / 32768`): текущий коэффициент коррекции впрыска (STFT)
    d.lambdaCorr = _round3(_u16be(p[24], p[25]) / 32768);
    d.stft = _round1((d.lambdaCorr - 1) * 100);
    d.altitudeFactor = _round3(p[26] / 64);
    d.addAdapt = _round3((_s16be(p[27], p[28]) * 4) / 10000);
    // OpenDiag `param_211` (`p[29..30] / 32768`): мультипликативная адаптация смеси (LTFT)
    d.multAdapt = _round3(_u16be(p[29], p[30]) / 32768);
    d.ltft = _round1((d.multAdapt - 1) * 100);
    // OpenDiag `param_212` (`p[31]` s8/4096): I-часть ДК; `param_213` (`p[32]` u8/256): старение нейтрализатора
    d.customSensors.o2RegI = _round3(_s8(p[31]) / 4096);
    d.customSensors.catAgingFactor = _round3(p[32] / 256);
    d.fuelRate = _round2(_u16be(p[33], p[34]) * 0.00215);
    if (p.length > 35) d.intakeTemp = _round1(p[35] * 0.75 - 48);
    if (p.length > 37) d.purgeRate = _round1((_u16be(p[36], p[37]) * 100) / 65536);
    // OpenDiag `param_217` (`p[38..39] / 16384`): концентрация топлива в адсорбере (0..2.0)
    if (p.length > 39) d.customSensors.purgeFuelConc = _round3(_u16be(p[38], p[39]) / 16384);
    if (p.length > 40) d.sparkRetard = _round1(_s8(p[40]) * 0.75);
    if (p.length > 41) d.idleTarget = p[41] * 10;
    if (p.length > 43) d.idleAdapt = _round2((_s16be(p[42], p[43]) * 100) / 32768);
    // OpenDiag `param_220` (`p[44..45] / 10`): нормальная утечка воздуха через дроссель (кг/ч)
    if (p.length > 45) d.customSensors.throttleAirLeak = _round1(_u16be(p[44], p[45]) / 10);
    if (p.length > 47) d.idleTorqueI = _round2((_s16be(p[46], p[47]) * 100) / 32768);
    if (p.length > 49) d.idleTorquePD = _round2((_s16be(p[48], p[49]) * 100) / 32768);
    if (p.length > 50) d.tempAtStart = _round1(p[50] * 0.75 - 48);

    // Флаги готовности и состояния ЭБУ (`kl`/`se`/`zl`/`dn`/`un.java`: p[51], p[53], p[54], p[55])
    if (p.length > 51 && d.readiness) {
      const rd = p[51];
      d.readiness.cat = (rd & 0x01) !== 0;
      d.readiness.purge = (rd & 0x04) !== 0;
      d.readiness.o2 = (rd & 0x20) !== 0;
      d.readiness.o2Heater = (rd & 0x40) !== 0;
    }
    if (p.length > 53 && d.flags) {
      const fRelays = p[53];
      d.flags.fuelPump = (fRelays & 0x01) !== 0;
      d.flags.acRequest = (fRelays & 0x08) !== 0;
      d.flags.acAllowed = (fRelays & 0x10) !== 0;
      d.flags.fan1 = (fRelays & 0x40) !== 0;
      d.flags.fan2 = (fRelays & 0x80) !== 0;
    }
    if (p.length > 54 && d.flags) {
      const fState = p[54];
      d.flags.idle = (fState & 0x01) !== 0;
      d.flags.fullLoad = (fState & 0x02) !== 0;
      d.flags.purgeActive = (fState & 0x04) !== 0;
      d.flags.o2Ready = (fState & 0x08) !== 0;
      d.flags.lambda = (fState & 0x10) !== 0;
      d.flags.o2_2_ready = (fState & 0x20) !== 0;
      d.flags.o2_2_loop = (fState & 0x40) !== 0;
      d.flags.baseAdapt = (fState & 0x80) !== 0;
    }
    if (p.length > 55 && d.flags) {
      const fMon = p[55];
      d.flags.fuelCut = (fMon & 0x01) !== 0;
      d.flags.knock = (fMon & 0x02) !== 0;
      d.flags.misfirePaused = (fMon & 0x08) !== 0;
      d.flags.roughRoadFlag = (fMon & 0x10) !== 0;
      d.flags.mil = (fMon & 0x80) !== 0;
    }
    if (p.length > 57) {
      const w56 = _u16be(p[56], p[57]);
      d.timeSinceReset = w56 * 6;
      d.timeSinceResetHours = _round1(w56 / 10);
    }
    if (p.length > 59) {
      d.ecuChecksum = _u16be(p[58], p[59]);
    }

    // ДАД (М74 CAN MAP / М86): p[62..63] — абсолютное давление (кПа), p[64..65] — барометрическое (кПа)
    if (!isVazMe17Family(opts?.familyId)) {
      if (p.length > 63) {
        const mapVal = _round1(_u16be(p[62], p[63]) / 16);
        if (opts?.isMap || (mapVal >= 10 && mapVal <= 260)) {
          d.mapKpa = mapVal;
        }
      }
      if (p.length > 65) {
        const baroVal = _round1(_u16be(p[64], p[65]) / 16);
        if (baroVal >= 50 && baroVal <= 120) {
          d.baroKpa = baroVal;
        }
      }
      if (d.mapKpa > 0) {
        d.boostKpa = _round1(d.mapKpa - (d.baroKpa > 0 ? d.baroKpa : 101.3));
      }
    }
  }

  // Расчётные показатели (цикловое наполнение, мощность, момент, загрузка форсунок, мгновенный расход)
  if (d.rpm > 100 && d.maf > 0) {
    d.cycleAir = _round1((d.maf * 8333.33) / d.rpm);
    d.enginePower = _round2(d.maf / 3.49);
    d.engineTorque = d.rpm > 200 ? _round2((d.enginePower * 7016) / d.rpm) : 0;
    d.dutyCycle = _round1((d.injTime * d.rpm) / 1200);
  } else {
    d.cycleAir = 0;
    d.enginePower = 0;
    d.engineTorque = 0;
    d.dutyCycle = 0;
  }
  d.fuelInst100 =
    d.speed >= 3 && d.fuelRate > 0 ? _round1(Math.min(99.9, (d.fuelRate / d.speed) * 100)) : 0;

  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает кадр пропусков воспламенения `22 00 02` -> `62 00 02 ...` (UDS CAN: М74 / М75 / М86 / ВАЗ и УАЗ ME17.9.7).
 */
export function parseFrame220002(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  opts?: { familyId?: string } | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x02);
  const isUazMe1797Can = isUazMe17CanFamily(opts?.familyId);
  if (!raw || raw.length < (isUazMe1797Can ? 38 : 45)) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  if (isUazMe1797Can) {
    // УАЗ ME17.9.71 CAN (`wf.java` J1): p[17..18] референсная неравномерность, p[19..26] цилиндры 1..4 (signed * 0.00710545)
    d.customSensors.roughRef = _round3(_s16be(p[17], p[18]) * 5.8306887e-5 - 2.8125);
    d.customSensors.roughCyl1 = _round3(_s16be(p[19], p[20]) * 0.00710545);
    d.customSensors.roughCyl2 = _round3(_s16be(p[21], p[22]) * 0.00710545);
    d.customSensors.roughCyl3 = _round3(_s16be(p[23], p[24]) * 0.00710545);
    d.customSensors.roughCyl4 = _round3(_s16be(p[25], p[26]) * 0.00710545);

    const cyl1 = _u16be(p[27], p[28]);
    const cyl2 = _u16be(p[29], p[30]);
    const cyl3 = _u16be(p[31], p[32]);
    const cyl4 = _u16be(p[33], p[34]);
    const total = _u16be(p[35], p[36]);
    d.misfires.cyl1 = cyl1;
    d.misfires.cyl2 = cyl2;
    d.misfires.cyl3 = cyl3;
    d.misfires.cyl4 = cyl4;
    d.misfires.cylSum = cyl1 + cyl2 + cyl3 + cyl4;
    d.misfires.total = total;

    if (p.length > 45) {
      const t1 = _u16be(p[38], p[39]);
      const t2 = _u16be(p[40], p[41]);
      const t3 = _u16be(p[42], p[43]);
      const t4 = _u16be(p[44], p[45]);
      d.misfires.cycle = t1 + t2 + t3 + t4;
    }

    d.timestamp = Date.now();
    return d;
  }

  // Неравномерность вращения по цилиндрам 1..4 (рад/с²):
  // в `se.java` (ВАЗ ME17.9.7 CAN) — signed `_s16be`; в `kl.java`/`dn.java`/`un.java` (М74/М75/М86) — unsigned `_u16be`.
  if (p.length > 31) {
    const readRough = isVazMe17Family(opts?.familyId) ? _s16be : _u16be;
    d.customSensors.roughCyl1 = _round3(readRough(p[18], p[19]) * 8.583069e-5 - 2.8125);
    d.customSensors.roughCyl2 = _round3(readRough(p[22], p[23]) * 8.583069e-5 - 2.8125);
    d.customSensors.roughCyl3 = _round3(readRough(p[26], p[27]) * 8.583069e-5 - 2.8125);
    d.customSensors.roughCyl4 = _round3(readRough(p[30], p[31]) * 8.583069e-5 - 2.8125);
  }

  // Счётчики пропусков воспламенения (u16BE: cyl1..cyl4, total)
  const cyl1 = _u16be(p[34], p[35]);
  const cyl2 = _u16be(p[36], p[37]);
  const cyl3 = _u16be(p[38], p[39]);
  const cyl4 = _u16be(p[40], p[41]);
  const total = _u16be(p[42], p[43]);
  d.misfires.cyl1 = cyl1;
  d.misfires.cyl2 = cyl2;
  d.misfires.cyl3 = cyl3;
  d.misfires.cyl4 = cyl4;
  d.misfires.cylSum = cyl1 + cyl2 + cyl3 + cyl4;
  d.misfires.total = total;

  // Счётчики пропусков за текущую поездку (u16BE: cyl1..cyl4)
  if (p.length > 53) {
    const t1 = _u16be(p[46], p[47]);
    const t2 = _u16be(p[48], p[49]);
    const t3 = _u16be(p[50], p[51]);
    const t4 = _u16be(p[52], p[53]);
    d.misfires.cycle = t1 + t2 + t3 + t4;
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает кадр АЦП CAN-блоков `22 00 03` -> `62 00 03 ...` (UDS CAN: М74 / М75 / М86 / ВАЗ и УАЗ ME17.9.7).
 */
export function parseFrame220003(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  opts?: { isMap?: boolean; familyId?: string } | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x03);
  if (!raw || raw.length < 16) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  d.adc.volt = _round2(p[2] / 10.616);
  d.adc.temp = _round3((p[3] * 5) / 256);
  d.adc.airTemp = _round3((p[4] * 5) / 256);

  // OpenDiag `param_278`/`279`: ДПДЗ-1 и ДПДЗ-2 (p[7..10], * 1.25 / 1024 В)
  const tps1V = _round3((_u16be(p[7], p[8]) * 1.25) / 1024);
  const tps2V = _round3((_u16be(p[9], p[10]) * 1.25) / 1024);
  d.adc.tps = tps1V;
  d.customSensors.adcTps1 = tps1V;
  d.customSensors.adcTps2 = tps2V;

  // OpenDiag `param_280`/`281`: Педаль газа 1 и 2 (p[11..14], / 310.3 В)
  d.customSensors.adcPedal1 = _round3(_u16be(p[11], p[12]) / 310.3);
  d.customSensors.adcPedal2 = _round3(_u16be(p[13], p[14]) / 310.3);

  // В кадрах 22 00 03 (М74/М75/М86/ME17) датчика неровной дороги и клапана КПА нет
  d.adc.roughRoad = null;
  d.adc.roughRoadG = null;
  d.adc.valvePurge = null;

  if (isUazMe17CanFamily(opts?.familyId)) {
    // УАЗ ME17.9.71 CAN (`wf.java` K1): p[5..6] АЦП ДАД (* 5/1024 В), 2-байтные ДК1 p[15..16] и ДК2 p[19..20] (* 5/1000 В),
    // сопротивления нагревателей p[17..18] и p[21..22] (* 2 Ом), ДД p[23..24] (* 5/8192 В), доп. канал p[25..26] (* 5/1024 В).
    d.adc.maf = _round3((_u16be(p[5], p[6]) * 5) / 1024);
    if (p.length > 16) d.adc.o2 = _round3((_u16be(p[15], p[16]) * 5) / 1000);
    d.adc.o2Resist1 = p.length > 18 ? _u16be(p[17], p[18]) * 2 : null;
    if (p.length > 20) d.adc.o2_2 = _round3((_u16be(p[19], p[20]) * 5) / 1000);
    d.adc.o2Resist2 = p.length > 22 ? _u16be(p[21], p[22]) * 2 : null;
    if (p.length > 24) {
      d.customSensors.adcKnockBg = _round3((_u16be(p[23], p[24]) * 5) / 8192);
    }
    if (p.length > 26) {
      d.customSensors.adcHumidityV = _round3((_u16be(p[25], p[26]) * 5) / 1024);
    }
    d.timestamp = Date.now();
    return d;
  }

  // Канал ДМРВ / ДАД (p[5..6]): для MAP/М86 — 10-бит АЦП (5/1023 В); для частотного ДМРВ (М74/М75/ВАЗ ME17.9.7 CAN) — период / 10.0 (мкс)
  const rawAirAdc = _u16be(p[5], p[6]);
  const useVoltsScale =
    Boolean(opts?.isMap) ||
    opts?.familyId === 'vaz_m74_can_map' ||
    opts?.familyId === 'vaz_m86' ||
    opts?.familyId === 'vaz_m86_cng' ||
    opts?.familyId === 'uaz_m86';
  d.adc.maf = useVoltsScale ? _round3((rawAirAdc * 5) / 1023) : _round3(rawAirAdc / 10);

  // OpenDiag `param_282..286`: ДК1 (p[15]*0.025 В), R ДК1 (p[16..17]*2 Ом), ДК2 (p[18]*0.025 В), R ДК2 (p[19..20]*2 Ом), ДД (p[21..22]/13107 В)
  if (p.length > 15) d.adc.o2 = _round3(p[15] * 0.025);
  d.adc.o2Resist1 = p.length > 17 ? _u16be(p[16], p[17]) * 2 : null;
  if (p.length > 18) d.adc.o2_2 = _round3(p[18] * 0.025);
  d.adc.o2Resist2 = p.length > 20 ? _u16be(p[19], p[20]) * 2 : null;
  if (p.length > 22) {
    d.customSensors.adcKnockBg = _round3(_u16be(p[21], p[22]) / 13107);
  }
  // OpenDiag `param_2230` (p[23]*0.0942 В): напряжение средней точки вентиляторов; `param_2231` (p[24]): сигнал генератора
  if (p.length > 23) {
    d.customSensors.adcFanMidpointV = _round3(p[23] * 0.0942);
  }
  if (p.length > 24) {
    d.customSensors.adcAltSignal = p[24];
  }
  if (isVazMe17Family(opts?.familyId) || opts?.familyId === 'vaz_m75') {
    // ВАЗ Bosch ME17.9.7(1) CAN (`se.java` J1 L2340-2382) и М75 CAN (`zl.java` J1): концевики лежат в p[26] (биты 0..3)
    if (p.length > 26) {
      const sw = p[26];
      d.customSensors.adcBrakeSwitch1 = (sw & 0x01) !== 0 ? 1 : 0;
      d.customSensors.adcBrakeSwitch2 = (sw & 0x02) !== 0 ? 1 : 0;
      d.customSensors.adcClutchSwitch = (sw & 0x04) !== 0 ? 1 : 0;
      d.customSensors.adcAcSwitch = (sw & 0x08) !== 0 ? 1 : 0;
    }
  } else {
    if (p.length > 25) {
      const sw = p[25];
      d.customSensors.adcBrakeSwitch1 = (sw & 0x01) !== 0 ? 1 : 0;
      d.customSensors.adcBrakeSwitch2 = (sw & 0x02) !== 0 ? 1 : 0;
      d.customSensors.adcClutchSwitch = (sw & 0x04) !== 0 ? 1 : 0;
      d.customSensors.adcAcSwitch = (sw & 0x08) !== 0 ? 1 : 0;
      d.customSensors.adcDiagFlag4 = (sw & 0x10) !== 0 ? 1 : 0;
      d.customSensors.adcDiagFlag5 = (sw & 0x20) !== 0 ? 1 : 0;
    }
    if (p.length > 26) {
      d.customSensors.adcAcPressureV = _round3((p[26] * 5) / 256);
    }
    if (p.length > 27) {
      d.customSensors.adcAcPressureBar = _round2(p[27] / 10);
    }
    if (p.length > 28) {
      d.customSensors.adcExtraTemp = p[28] - 40;
    }
    if (p.length > 29) {
      d.customSensors.adcExtraRpm = p[29] * 40;
    }
    if (p.length > 30) {
      d.customSensors.adcHumidityV = _round3((p[30] * 5) / 256);
    }
  }

  d.timestamp = Date.now();
  return d;
}

/**
 * Разбирает кадр регистратора ЭБУ `22 00 05` -> `62 00 05 ...` (UDS CAN: М74 / М75 / М86 / ВАЗ ME17.9.7).
 * По OpenDiag (`se`/`zl`/`jl`/`dn`/`un.java`) использует схему `'j72'` + 2 поля BE `82..85` (езда на стартере).
 */
export function parseFrame220005(rawOrBytes: string | Uint8Array): Recorder2105Data | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x05);
  if (!raw || raw.length < 48) return null;
  const p = raw.subarray(1);
  return parseRecorder2105Bytes(p, p.length, 'j72');
}

/**
 * Разбирает кадр детонации `22 00 07` -> `62 00 07 ...` (UDS CAN: М74 / М74.8 / М74.9 / М75 / М86 / ВАЗ и УАЗ ME17.9.7):
 *  - ВАЗ (`se.java`/`kl.java`/`un.java`): уровни ДД `p[18..25]` (u16be / 13107), отскоки `p[26..31]` (u8 * 0.75 °ПКВ);
 *  - УАЗ ME17.9.71 CAN (`wf.java` N1): уровни ДД `p[17..24]` (u16be * 5 / 8192 В), отскоки `p[25..30]` (u8 * 0.75 °ПКВ), флаги `p[31]`.
 */
export function parseFrame220007(
  rawOrBytes: string | Uint8Array,
  target?: TelemetryData | null,
  opts?: { familyId?: string } | null
): TelemetryData | null {
  const raw = _extractUdsPayload(rawOrBytes, '22', 0x62, 0x00, 0x07);
  const isUazMe1797Can = isUazMe17CanFamily(opts?.familyId);
  if (!raw || raw.length < (isUazMe1797Can ? 26 : 27)) return null;
  const p = raw.subarray(1);
  const d = target || BaseProtocol.createEmptyData();
  if (!d.customSensors) d.customSensors = {};

  const k1 = isUazMe1797Can
    ? _round3((_u16be(p[17], p[18]) * 5) / 8192)
    : _round3(_u16be(p[18], p[19]) / 13107);
  const k2 = isUazMe1797Can
    ? _round3((_u16be(p[19], p[20]) * 5) / 8192)
    : _round3(_u16be(p[20], p[21]) / 13107);
  const k3 = isUazMe1797Can
    ? _round3((_u16be(p[21], p[22]) * 5) / 8192)
    : _round3(_u16be(p[22], p[23]) / 13107);
  const k4 = isUazMe1797Can
    ? _round3((_u16be(p[23], p[24]) * 5) / 8192)
    : _round3(_u16be(p[24], p[25]) / 13107);
  const knockAvg = _round3((k1 + k2 + k3 + k4) / 4);

  // Обратная совместимость + явные ключи фонового шума / АЦП детонации по цилиндрам
  d.customSensors.egasCh1 = k1;
  d.customSensors.egasCh2 = k2;
  d.customSensors.egasCh3 = k3;
  d.customSensors.egasCh4 = k4;
  d.customSensors.knockLevelCyl1 = k1;
  d.customSensors.knockLevelCyl2 = k2;
  d.customSensors.knockLevelCyl3 = k3;
  d.customSensors.knockLevelCyl4 = k4;
  d.customSensors.knockNoiseAvg = knockAvg;
  d.customSensors.adcKnockBg = knockAvg;
  if (d.knockVolt === 0 && knockAvg > 0) {
    d.knockVolt = knockAvg;
  }

  const rOff = isUazMe1797Can ? 25 : 26;
  if (p.length > rOff + 3) {
    const r1 = _round2(p[rOff] * 0.75);
    const r2 = _round2(p[rOff + 1] * 0.75);
    const r3 = _round2(p[rOff + 2] * 0.75);
    const r4 = _round2(p[rOff + 3] * 0.75);
    d.customSensors.sparkRetardCyl1 = r1;
    d.customSensors.sparkRetardCyl2 = r2;
    d.customSensors.sparkRetardCyl3 = r3;
    d.customSensors.sparkRetardCyl4 = r4;
    const maxRetard = Math.max(r1, r2, r3, r4);
    if (maxRetard > 0 && d.sparkRetard === 0) {
      d.sparkRetard = _round1(maxRetard);
    }
  }
  if (p.length > rOff + 4) {
    d.customSensors.knockRetardBase = _round2(p[rOff + 4] * 0.75);
  }
  if (p.length > rOff + 5) {
    d.customSensors.knockRetardMax = _round2(p[rOff + 5] * 0.75);
  }

  d.timestamp = Date.now();
  return d;
}
