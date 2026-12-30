/**
 * Парсеры живых параметров блоков АБС / ESP (K-Line и CAN).
 */

import {
  _decodeFillStatus,
  _extractCanPayload,
  _extractKwpPayload,
  _onOff,
  _round1,
  _round2,
  _s16be,
  _u16be,
  _yesNo
} from './codec';
import type { VazBodyParamItem } from './types';

/** АБС Bosch 5.3 (Niva / Viva, OpenDiag bh.java): кадр 2101 -> 6101 */
export function parseAbsB53(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const p = _extractKwpPayload(frames['2101'], 0x61, 0x01);
  if (!p) return out;
  if (p.length >= 17) {
    const fl = _round1(_u16be(p, 9) / 16.0);
    const fr = _round1(_u16be(p, 11) / 16.0);
    const rl = _round1(_u16be(p, 13) / 16.0);
    const rr = _round1(_u16be(p, 15) / 16.0);
    out.push(
      {
        id: 'wheel_fl',
        label: 'Скорость переднего левого колеса',
        value: `${fl.toFixed(1)} км/ч`,
        numericValue: fl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_fr',
        label: 'Скорость переднего правого колеса',
        value: `${fr.toFixed(1)} км/ч`,
        numericValue: fr,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rl',
        label: 'Скорость заднего левого колеса',
        value: `${rl.toFixed(1)} км/ч`,
        numericValue: rl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rr',
        label: 'Скорость заднего правого колеса',
        value: `${rr.toFixed(1)} км/ч`,
        numericValue: rr,
        unit: 'км/ч'
      }
    );
  }
  if (p.length >= 23) {
    const volt = _round2(p[22] * 0.071);
    const sensorVolt = _round2(p[21] * 0.02);
    out.push(
      {
        id: 'voltage',
        label: 'Напряжение питания',
        value: `${volt.toFixed(2)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      },
      {
        id: 'sensor_voltage',
        label: 'Напряжение питания датчиков',
        value: `${sensorVolt.toFixed(2)} В`,
        numericValue: sensorVolt,
        unit: 'В'
      }
    );
  }
  if (p.length >= 20) {
    const brake = (p[17] & 0x01) !== 0;
    const pump = (p[18] & 0x01) !== 0;
    const valveRelay = (p[18] & 0x02) !== 0;
    const valvesActiveCount = p[19].toString(2).replace(/0/g, '').length;
    out.push(
      {
        id: 'brake_pedal',
        label: 'Датчик педали тормоза',
        value: _yesNo(brake),
        numericValue: brake ? 1 : 0,
        status: brake ? 'info' : 'neutral'
      },
      {
        id: 'pump_motor',
        label: 'Мотор насоса АБС',
        value: _yesNo(pump),
        numericValue: pump ? 1 : 0,
        status: pump ? 'warn' : 'ok'
      },
      {
        id: 'valve_relay',
        label: 'Реле клапанов',
        value: _yesNo(valveRelay),
        numericValue: valveRelay ? 1 : 0,
        status: valveRelay ? 'ok' : 'warn'
      },
      {
        id: 'valves_mask',
        label: 'Активные клапаны (из 8)',
        value: `${valvesActiveCount} / 8`,
        numericValue: valvesActiveCount
      }
    );
  }
  return out;
}

/** АБС Bosch 8.0 / Largus: кадры 21C0 + 21C2 */
export function parseAbsB80(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const c0 = _extractKwpPayload(frames['21C0'], 0x61, 0xc0);
  if (c0 && c0.length >= 10) {
    const fl = _round2(_u16be(c0, 2) * 0.01);
    const fr = _round2(_u16be(c0, 4) * 0.01);
    const rl = _round2(_u16be(c0, 6) * 0.01);
    const rr = _round2(_u16be(c0, 8) * 0.01);
    out.push(
      {
        id: 'wheel_fl',
        label: 'Скорость переднего левого колеса',
        value: `${fl.toFixed(2)} км/ч`,
        numericValue: fl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_fr',
        label: 'Скорость переднего правого колеса',
        value: `${fr.toFixed(2)} км/ч`,
        numericValue: fr,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rl',
        label: 'Скорость заднего левого колеса',
        value: `${rl.toFixed(2)} км/ч`,
        numericValue: rl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rr',
        label: 'Скорость заднего правого колеса',
        value: `${rr.toFixed(2)} км/ч`,
        numericValue: rr,
        unit: 'км/ч'
      }
    );
    if (c0.length >= 12) {
      const veh = _round2(_u16be(c0, 10) * 0.01);
      out.push({
        id: 'veh_speed',
        label: 'Скорость автомобиля',
        value: `${veh.toFixed(2)} км/ч`,
        numericValue: veh,
        unit: 'км/ч'
      });
    }
  }
  const c2 = _extractKwpPayload(frames['21C2'], 0x61, 0xc2);
  if (c2 && c2.length >= 3) {
    const volt = _round2(c2[2] * 0.08);
    out.push({
      id: 'voltage',
      label: 'Напряжение питания',
      value: `${volt.toFixed(2)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    });
    if (c2.length >= 5) {
      const brakePressed = (_s16be(c2, 3) & 0x80) !== 0;
      out.push({
        id: 'brake_pedal',
        label: 'Педаль тормоза',
        value: _onOff(brakePressed),
        numericValue: brakePressed ? 1 : 0,
        status: brakePressed ? 'info' : 'neutral'
      });
    }
  }
  return out;
}

/** АБС Bosch 5.3 / 8.0 / 8.1: кадры 2102 + 2103 + 2104 + 21BF */
export function parseAbsB81(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const p02 = _extractKwpPayload(frames['2102'], 0x61, 0x02);
  if (p02 && p02.length >= 10) {
    const fl = _round2(_u16be(p02, 2) * 0.05625);
    const fr = _round2(_u16be(p02, 4) * 0.05625);
    const rl = _round2(_u16be(p02, 6) * 0.05625);
    const rr = _round2(_u16be(p02, 8) * 0.05625);
    out.push(
      {
        id: 'wheel_fl',
        label: 'Скорость переднего левого колеса',
        value: `${fl.toFixed(2)} км/ч`,
        numericValue: fl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_fr',
        label: 'Скорость переднего правого колеса',
        value: `${fr.toFixed(2)} км/ч`,
        numericValue: fr,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rl',
        label: 'Скорость заднего левого колеса',
        value: `${rl.toFixed(2)} км/ч`,
        numericValue: rl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rr',
        label: 'Скорость заднего правого колеса',
        value: `${rr.toFixed(2)} км/ч`,
        numericValue: rr,
        unit: 'км/ч'
      }
    );
  }
  const p03 = _extractKwpPayload(frames['2103'], 0x61, 0x03);
  if (p03 && p03.length >= 3) {
    const volt = _round2(p03[2] * 0.0796875);
    out.push({
      id: 'voltage',
      label: 'Напряжение питания',
      value: `${volt.toFixed(2)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    });
  }
  const p04 = _extractKwpPayload(frames['2104'], 0x61, 0x04);
  if (p04 && p04.length >= 5) {
    const brake = (p04[4] & 0x20) !== 0;
    const pump = (p04[4] & 0x40) !== 0;
    const valveRelay = (p04[4] & 0x80) !== 0;
    const valvesActiveCount = p04[3].toString(2).replace(/0/g, '').length;
    out.push(
      {
        id: 'brake_pedal',
        label: 'Датчик педали тормоза',
        value: _yesNo(brake),
        numericValue: brake ? 1 : 0,
        status: brake ? 'info' : 'neutral'
      },
      {
        id: 'pump_motor',
        label: 'Мотор насоса АБС',
        value: _yesNo(pump),
        numericValue: pump ? 1 : 0,
        status: pump ? 'warn' : 'ok'
      },
      {
        id: 'valve_relay',
        label: 'Реле клапанов',
        value: _yesNo(valveRelay),
        numericValue: valveRelay ? 1 : 0,
        status: valveRelay ? 'ok' : 'warn'
      },
      {
        id: 'valves_mask',
        label: 'Активные клапаны (из 8)',
        value: `${valvesActiveCount} / 8`,
        numericValue: valvesActiveCount
      }
    );
  }
  const pbf = _extractKwpPayload(frames['21BF'], 0x61, 0xbf);
  if (pbf && pbf.length >= 3) {
    out.push({
      id: 'hydro_fill',
      label: 'Заполнение гидросистемы',
      value: _decodeFillStatus(pbf[2]),
      numericValue: pbf[2]
    });
  }
  return out;
}

/** АБС Bosch 9.0 K-Line: кадры 2102 + 2103 + 2104 + 21C0 + 21BF */
export function parseAbsB90(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const p02 = _extractKwpPayload(frames['2102'], 0x61, 0x02);
  if (p02 && p02.length >= 10) {
    const fl = _round1(_u16be(p02, 2) / 16.0);
    const fr = _round1(_u16be(p02, 4) / 16.0);
    const rl = _round1(_u16be(p02, 6) / 16.0);
    const rr = _round1(_u16be(p02, 8) / 16.0);
    out.push(
      {
        id: 'wheel_fl',
        label: 'Скорость переднего левого колеса',
        value: `${fl.toFixed(1)} км/ч`,
        numericValue: fl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_fr',
        label: 'Скорость переднего правого колеса',
        value: `${fr.toFixed(1)} км/ч`,
        numericValue: fr,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rl',
        label: 'Скорость заднего левого колеса',
        value: `${rl.toFixed(1)} км/ч`,
        numericValue: rl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rr',
        label: 'Скорость заднего правого колеса',
        value: `${rr.toFixed(1)} км/ч`,
        numericValue: rr,
        unit: 'км/ч'
      }
    );
    if (p02.length >= 12) {
      const veh = _round1(_u16be(p02, 10) / 16.0);
      out.push({
        id: 'veh_speed',
        label: 'Скорость автомобиля',
        value: `${veh.toFixed(1)} км/ч`,
        numericValue: veh,
        unit: 'км/ч'
      });
    }
  }
  const p03 = _extractKwpPayload(frames['2103'], 0x61, 0x03);
  if (p03 && p03.length >= 4) {
    const volt = _round2(p03[3] * 0.08);
    const pwrOn = p03[2] !== 0;
    out.push(
      {
        id: 'voltage',
        label: 'Напряжение питания',
        value: `${volt.toFixed(2)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      },
      {
        id: 'relay_status',
        label: 'Питание / реле АБС',
        value: _onOff(pwrOn),
        numericValue: pwrOn ? 1 : 0,
        status: pwrOn ? 'ok' : 'warn'
      }
    );
  }
  const p04 = _extractKwpPayload(frames['2104'], 0x61, 0x04);
  if (p04 && p04.length >= 5) {
    const pump = (p04[4] & 0x40) !== 0;
    const valveRelay = (p04[4] & 0x80) !== 0;
    out.push(
      {
        id: 'pump_motor',
        label: 'Мотор насоса АБС',
        value: _yesNo(pump),
        numericValue: pump ? 1 : 0,
        status: pump ? 'warn' : 'ok'
      },
      {
        id: 'valve_relay',
        label: 'Реле клапанов',
        value: _yesNo(valveRelay),
        numericValue: valveRelay ? 1 : 0,
        status: valveRelay ? 'ok' : 'warn'
      }
    );
  }
  const pc0 = _extractKwpPayload(frames['21C0'], 0x61, 0xc0);
  if (pc0 && pc0.length >= 4) {
    const brake = (pc0[2] & 0x01) !== 0;
    const ebd = (pc0[3] & 0x01) !== 0;
    out.push(
      {
        id: 'brake_pedal',
        label: 'Педаль тормоза',
        value: _onOff(brake),
        numericValue: brake ? 1 : 0,
        status: brake ? 'info' : 'neutral'
      },
      {
        id: 'ebd_status',
        label: 'Распределение тормозов (EBD)',
        value: _yesNo(ebd),
        numericValue: ebd ? 1 : 0
      }
    );
  }
  const pbf = _extractKwpPayload(frames['21BF'], 0x61, 0xbf);
  if (pbf && pbf.length >= 3) {
    out.push({
      id: 'hydro_fill',
      label: 'Заполнение гидросистемы',
      value: _decodeFillStatus(pbf[2]),
      numericValue: pbf[2]
    });
  }
  return out;
}

/**
 * АБС Bosch 9.0 / 9.1 CAN (`7E3`/`7EB`):
 *  - Bosch 9.0 CAN: `22 FD 00` (скорость авто + 4 колеса, ×0.05625 км/ч) + `22 FD 01` (напряжение питания, ×0.08 В)
 *  - Bosch 9.1 CAN: `22 01 02` (аналогично) + `22 01 03` (аналогично)
 */
export function parseAbsB90Can(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const speedPayload =
    _extractCanPayload(frames['22FD00'], '22', 0x62, 0xfd, 0x00, '7EB') ||
    _extractCanPayload(frames['220102'], '22', 0x62, 0x01, 0x02, '7EB');
  if (speedPayload && speedPayload.length >= 13) {
    const d = speedPayload.subarray(3);
    const veh = _round1(_u16be(d, 0) * 0.05625);
    const fl = _round1(_u16be(d, 2) * 0.05625);
    const fr = _round1(_u16be(d, 4) * 0.05625);
    const rl = _round1(_u16be(d, 6) * 0.05625);
    const rr = _round1(_u16be(d, 8) * 0.05625);
    out.push(
      {
        id: 'wheel_fl',
        label: 'Скорость переднего левого колеса',
        value: `${fl.toFixed(1)} км/ч`,
        numericValue: fl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_fr',
        label: 'Скорость переднего правого колеса',
        value: `${fr.toFixed(1)} км/ч`,
        numericValue: fr,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rl',
        label: 'Скорость заднего левого колеса',
        value: `${rl.toFixed(1)} км/ч`,
        numericValue: rl,
        unit: 'км/ч'
      },
      {
        id: 'wheel_rr',
        label: 'Скорость заднего правого колеса',
        value: `${rr.toFixed(1)} км/ч`,
        numericValue: rr,
        unit: 'км/ч'
      },
      {
        id: 'veh_speed',
        label: 'Скорость автомобиля',
        value: `${veh.toFixed(1)} км/ч`,
        numericValue: veh,
        unit: 'км/ч'
      }
    );
  }

  const voltPayload =
    _extractCanPayload(frames['22FD01'], '22', 0x62, 0xfd, 0x01, '7EB') ||
    _extractCanPayload(frames['220103'], '22', 0x62, 0x01, 0x03, '7EB');
  if (voltPayload && voltPayload.length >= 4) {
    const volt = _round2(voltPayload[3] * 0.08);
    out.push({
      id: 'voltage',
      label: 'Напряжение питания',
      value: `${volt.toFixed(2)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    });
    if (voltPayload.length >= 5) {
      const brakePedal = voltPayload[4] !== 0;
      out.push({
        id: 'brake_pedal',
        label: 'Переключатель стоп-сигнала (педаль тормоза)',
        value: _onOff(brakePedal),
        numericValue: brakePedal ? 1 : 0,
        status: brakePedal ? 'info' : 'neutral',
        category: 'Тормоз и клапаны'
      });
    }
    if (voltPayload.length >= 6) {
      const parkBrake = voltPayload[5] !== 0;
      out.push({
        id: 'parking_brake',
        label: 'Переключатель стояночного тормоза',
        value: _onOff(parkBrake),
        numericValue: parkBrake ? 1 : 0,
        status: parkBrake ? 'info' : 'neutral',
        category: 'Тормоз и клапаны'
      });
    }
  }

  // OpenDiag nh.java C1(): 22 FD 02 — реле клапанов, насос, 8 колёсных клапанов, 4 клапана ESP, время замедления насоса
  const pFd02 =
    _extractCanPayload(frames['22FD02'], '22', 0x62, 0xfd, 0x02, '7EB') ||
    _extractCanPayload(frames['220104'], '22', 0x62, 0x01, 0x04, '7EB');
  if (pFd02 && pFd02.length >= 5) {
    const valveRelay = (pFd02[3] & 0x01) !== 0;
    const pumpMotor = (pFd02[4] & 0x01) !== 0;
    out.push(
      {
        id: 'valve_relay',
        label: 'Реле клапанов',
        value: _onOff(valveRelay),
        numericValue: valveRelay ? 1 : 0,
        status: valveRelay ? 'ok' : 'neutral',
        category: 'Тормоз и клапаны'
      },
      {
        id: 'pump_motor',
        label: 'Электродвигатель насоса АБС',
        value: _yesNo(pumpMotor),
        numericValue: pumpMotor ? 1 : 0,
        status: pumpMotor ? 'info' : 'neutral',
        category: 'Тормоз и клапаны'
      }
    );
    if (pFd02.length >= 6) {
      const vByte = pFd02[5];
      const wheelValves: ReadonlyArray<{ id: string; label: string; mask: number }> = [
        { id: 'valve_fl_in', label: 'ПЛ впускной клапан', mask: 0x01 },
        { id: 'valve_fl_out', label: 'ПЛ выпускной клапан', mask: 0x02 },
        { id: 'valve_fr_in', label: 'ПП впускной клапан', mask: 0x04 },
        { id: 'valve_fr_out', label: 'ПП выпускной клапан', mask: 0x08 },
        { id: 'valve_rl_in', label: 'ЗЛ впускной клапан', mask: 0x10 },
        { id: 'valve_rl_out', label: 'ЗЛ выпускной клапан', mask: 0x20 },
        { id: 'valve_rr_in', label: 'ЗП впускной клапан', mask: 0x40 },
        { id: 'valve_rr_out', label: 'ЗП выпускной клапан', mask: 0x80 }
      ];
      for (const v of wheelValves) {
        const active = (vByte & v.mask) !== 0;
        out.push({
          id: v.id,
          label: v.label,
          value: _onOff(active),
          numericValue: active ? 1 : 0,
          status: active ? 'info' : 'neutral',
          category: 'Тормоз и клапаны'
        });
      }
    }
    if (pFd02.length >= 7) {
      const espByte = pFd02[6];
      const espValves: ReadonlyArray<{ id: string; label: string; mask: number }> = [
        { id: 'valve_usv1', label: 'Клапан USV 1 (ESP)', mask: 0x01 },
        { id: 'valve_usv2', label: 'Клапан USV 2 (ESP)', mask: 0x02 },
        { id: 'valve_hsv1', label: 'Клапан HSV 1 (ESP)', mask: 0x04 },
        { id: 'valve_hsv2', label: 'Клапан HSV 2 (ESP)', mask: 0x08 }
      ];
      for (const v of espValves) {
        const active = (espByte & v.mask) !== 0;
        out.push({
          id: v.id,
          label: v.label,
          value: _yesNo(active),
          numericValue: active ? 1 : 0,
          status: active ? 'info' : 'neutral',
          category: 'Тормоз и клапаны'
        });
      }
    }
    if (pFd02.length >= 9) {
      const pumpDecel = _u16be(pFd02, 7) * 5;
      out.push({
        id: 'pump_decel_ms',
        label: 'Время замедления насоса',
        value: `${pumpDecel} мс`,
        numericValue: pumpDecel,
        unit: 'мс',
        category: 'Тормоз и клапаны'
      });
    }
  }

  // OpenDiag nh.java D1(): 22 FD 03 — датчики ESP (давление, угол руля, рыскание, ускорения)
  const pFd03 = _extractCanPayload(frames['22FD03'], '22', 0x62, 0xfd, 0x03, '7EB');
  if (pFd03 && pFd03.length >= 13) {
    const brakePressure = _round1(_s16be(pFd03, 3) * 0.0153);
    const steeringAngle = _round1(_s16be(pFd03, 5) / 10);
    const yawRate = _round2(_s16be(pFd03, 7) * 0.00213);
    const longAccel = _round1(_s16be(pFd03, 9) * 0.02712);
    const latAccel = _round1(_s16be(pFd03, 11) * 0.02712);
    out.push(
      {
        id: 'brake_pressure',
        label: 'Давление в главном цилиндре (ESP)',
        value: `${brakePressure.toFixed(1)} бар`,
        numericValue: brakePressure,
        unit: 'бар',
        category: 'Датчики ESP'
      },
      {
        id: 'steering_angle',
        label: 'Угол поворота руля (ESP)',
        value: `${steeringAngle.toFixed(1)} °`,
        numericValue: steeringAngle,
        unit: '°',
        category: 'Датчики ESP'
      },
      {
        id: 'yaw_rate',
        label: 'Угловая скорость рыскания (ESP)',
        value: `${yawRate.toFixed(2)} рад/с`,
        numericValue: yawRate,
        unit: 'рад/с',
        category: 'Датчики ESP'
      },
      {
        id: 'long_accel',
        label: 'Продольное ускорение (ESP)',
        value: `${longAccel.toFixed(1)} м/с²`,
        numericValue: longAccel,
        unit: 'м/с²',
        category: 'Датчики ESP'
      },
      {
        id: 'lat_accel',
        label: 'Поперечное ускорение (ESP)',
        value: `${latAccel.toFixed(1)} м/с²`,
        numericValue: latAccel,
        unit: 'м/с²',
        category: 'Датчики ESP'
      }
    );
  }

  // OpenDiag nh.java E1(): 22 FD 04 — статусы контроллеров EBD / ABS / VDC (ESP)
  const pFd04 = _extractCanPayload(frames['22FD04'], '22', 0x62, 0xfd, 0x04, '7EB');
  if (pFd04 && pFd04.length >= 6) {
    const ebdActive = (pFd04[3] & 0x01) !== 0;
    const absActive = (pFd04[4] & 0x01) !== 0;
    const espActive = (pFd04[5] & 0x01) !== 0;
    out.push(
      {
        id: 'ebd_status',
        label: 'Статус контроллера EBD',
        value: _onOff(ebdActive),
        numericValue: ebdActive ? 1 : 0,
        status: ebdActive ? 'info' : 'neutral',
        category: 'Статусы систем'
      },
      {
        id: 'abs_status',
        label: 'Статус контроллера ABS',
        value: _yesNo(absActive),
        numericValue: absActive ? 1 : 0,
        status: absActive ? 'info' : 'neutral',
        category: 'Статусы систем'
      },
      {
        id: 'vdc_esp_status',
        label: 'Статус контроллера ESP / VDC',
        value: _onOff(espActive),
        numericValue: espActive ? 1 : 0,
        status: espActive ? 'info' : 'neutral',
        category: 'Статусы систем'
      }
    );
  }
  return out;
}

/**
 * АБС / ESP Vesta / XRay / Largus 2 (`740`/`760`):
 *  - `22 4B 00..03`: скорости колёс (uint16 BE × 0.01 км/ч)
 *  - `22 4B 04`: скорость автомобиля (uint16 BE × 0.01 км/ч)
 *  - `22 01 2F`: напряжение питания блока (uint8 × 0.1 В)
 */
export function parseAbsEspVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const wheelDefs: Array<{ cmd: string; lo: number; id: string; label: string }> = [
    { cmd: '224B00', lo: 0x00, id: 'wheel_fl', label: 'Скорость переднего левого колеса' },
    { cmd: '224B01', lo: 0x01, id: 'wheel_fr', label: 'Скорость переднего правого колеса' },
    { cmd: '224B02', lo: 0x02, id: 'wheel_rl', label: 'Скорость заднего левого колеса' },
    { cmd: '224B03', lo: 0x03, id: 'wheel_rr', label: 'Скорость заднего правого колеса' },
    { cmd: '224B04', lo: 0x04, id: 'veh_speed', label: 'Скорость автомобиля' }
  ];
  for (const def of wheelDefs) {
    const p = _extractCanPayload(frames[def.cmd], '22', 0x62, 0x4b, def.lo, '760');
    if (p && p.length >= 5) {
      const val = _round1(_u16be(p, 3) * 0.01);
      out.push({
        id: def.id,
        label: def.label,
        value: `${val.toFixed(1)} км/ч`,
        numericValue: val,
        unit: 'км/ч'
      });
    }
  }
  const pVolt = _extractCanPayload(frames['22012F'], '22', 0x62, 0x01, 0x2f, '760');
  if (pVolt && pVolt.length >= 4) {
    const volt = _round1(pVolt[3] * 0.1);
    out.push({
      id: 'voltage',
      label: 'Напряжение питания',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    });
  }
  return out;
}
