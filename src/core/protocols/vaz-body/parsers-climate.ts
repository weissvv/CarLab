/**
 * Парсеры живых параметров систем климата / САУО (K-Line и CAN).
 */

import {
  _decodeTempSelectorKalina,
  _extractCanPayload,
  _extractKwpPayload,
  _onOff,
  _round1,
  _round2,
  _s16le,
  _u16be
} from './codec';
import type { VazBodyParamItem } from './types';

/** САУО 2110 / Калина: кадр 2101 */
export function parseCcsKalina(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 11) return [];
  const dtvsRaw = ((b[5] & 0x7f) << 7) | (b[4] & 0x7f);
  const cabinTemp = _round1(dtvsRaw * -0.04073126 + 138.0);
  const evapTemp = _round1(_s16le(b, 8) / 10.0);
  const flapPos = ((b[7] & 0x7f) << 7) | (b[6] & 0x7f);
  const tempSet = _decodeTempSelectorKalina((b[2] >>> 4) & 0x0f);
  const acClutch = (b[10] & 0x01) !== 0;
  const fanBits = b[10] & 0xf0;
  const fanSpeed =
    fanBits === 0x10
      ? 'Авто'
      : fanBits === 0x20
        ? '1'
        : fanBits === 0x40
          ? '2'
          : fanBits === 0x80
            ? '3'
            : 'Выкл (0)';
  return [
    {
      id: 'cabin_temp',
      label: 'Температура в салоне',
      value: `${cabinTemp.toFixed(1)} °C`,
      numericValue: cabinTemp,
      unit: '°C'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C'
    },
    { id: 'temp_target', label: 'Задатчик температуры', value: tempSet },
    {
      id: 'flap_pos',
      label: 'Положение заслонки смешения (тепло/холод)',
      value: `${flapPos} Ом`,
      numericValue: flapPos,
      unit: 'Ом'
    },
    { id: 'fan_speed', label: 'Скорость вентилятора', value: fanSpeed },
    {
      id: 'ac_clutch',
      label: 'Муфта кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral'
    }
  ];
}

/** Отопитель Приора: кадр 2101 (температура салона по OpenDiag gi.java:127) */
export function parseCcsPriora(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 12) return [];
  const cabinTemp = (((b[5] & 0x7f) << 7) | (b[4] & 0x7f)) - 50;
  const evapTemp = _round1(_s16le(b, 8) / 10.0);
  const flapPos = ((b[7] & 0x7f) << 7) | (b[6] & 0x7f);
  const fanSpeed = b[10] >>> 5;
  const acClutch = (b[10] & 0x01) !== 0;
  const dirCode = b[11] & 0x0f;
  const dirLabel =
    dirCode === 1
      ? 'Обогрев'
      : dirCode === 5
        ? 'Ветровое стекло'
        : dirCode === 9
          ? 'Вентиляция'
          : '—';
  return [
    {
      id: 'cabin_temp',
      label: 'Температура в салоне',
      value: `${cabinTemp} °C`,
      numericValue: cabinTemp,
      unit: '°C'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C'
    },
    {
      id: 'temp_target',
      label: 'Задатчик температуры',
      value: _decodeTempSelectorKalina((b[2] >>> 4) & 0x0f)
    },
    {
      id: 'flap_pos',
      label: 'Положение заслонки смешения (тепло/холод)',
      value: `${flapPos}`,
      numericValue: flapPos
    },
    {
      id: 'fan_speed',
      label: 'Скорость вентилятора',
      value: `${fanSpeed}`,
      numericValue: fanSpeed
    },
    { id: 'air_dir', label: 'Направление обдува', value: dirLabel },
    {
      id: 'ac_clutch',
      label: 'Муфта кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral'
    }
  ];
}

/** Климат Panasonic Приора: кадр 2101 */
export function parseCcsPanasonic(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 34) return [];
  const evapTemp = _round1(_s16le(b, 8) / 10.0);
  const cabinTemp = _round1(_s16le(b, 17) / 10.0);
  const outsideTemp = _round1(_s16le(b, 19) / 10.0);
  const acClutch = (b[10] & 0x01) !== 0;
  const fanSpeed = b[30];
  const flapDeg = Math.round(b[33] / 2.0);
  const out: VazBodyParamItem[] = [
    {
      id: 'cabin_temp',
      label: 'Температура в салоне',
      value: `${cabinTemp.toFixed(1)} °C`,
      numericValue: cabinTemp,
      unit: '°C'
    },
    {
      id: 'outside_temp',
      label: 'Температура наружного воздуха',
      value: `${outsideTemp.toFixed(1)} °C`,
      numericValue: outsideTemp,
      unit: '°C'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C'
    },
    {
      id: 'flap_pos',
      label: 'Положение заслонки смешения (тепло/холод)',
      value: `${flapDeg} °`,
      numericValue: flapDeg,
      unit: '°'
    },
    {
      id: 'fan_speed',
      label: 'Скорость вентилятора',
      value: `${fanSpeed}`,
      numericValue: fanSpeed
    },
    {
      id: 'ac_clutch',
      label: 'Муфта кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral'
    }
  ];
  if (b.length >= 35) {
    const fanVolt = _round1(b[34] / 10.0);
    out.push({
      id: 'fan_volt',
      label: 'Напряжение вентилятора',
      value: `${fanVolt.toFixed(1)} В`,
      numericValue: fanVolt,
      unit: 'В'
    });
  }
  return out;
}

/** Климат VIS / Halla Приора: кадр 2101 */
export function parseCcsHalla(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 34) return [];
  const evapTemp = _round1(_s16le(b, 8) / 10.0);
  const cabinTemp = _round1(_s16le(b, 17) / 10.0);
  const outsideTemp = _round1(_s16le(b, 19) / 10.0);
  const acClutch = (b[10] & 0x01) !== 0;
  const recirc = (b[23] & 0x04) !== 0;
  const fanModeMap = ['Выкл', 'Авто', '1', '2', '3', '4'];
  const fanMode = fanModeMap[b[15] & 0x07] || '—';
  const dirMap = ['Вентиляция', 'Тело / Ноги', 'Пол', 'Стекло / Пол', 'Стекло'];
  const airDir = dirMap[b[11]] || '—';
  const flapDeg = Math.round(b[33] / 2.0);
  return [
    {
      id: 'cabin_temp',
      label: 'Температура в салоне',
      value: `${cabinTemp.toFixed(1)} °C`,
      numericValue: cabinTemp,
      unit: '°C'
    },
    {
      id: 'outside_temp',
      label: 'Температура наружного воздуха',
      value: `${outsideTemp.toFixed(1)} °C`,
      numericValue: outsideTemp,
      unit: '°C'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C'
    },
    {
      id: 'flap_pos',
      label: 'Положение заслонки смешения (тепло/холод)',
      value: `${flapDeg} °`,
      numericValue: flapDeg,
      unit: '°'
    },
    {
      id: 'fan_speed',
      label: 'Скорость вентилятора',
      value: fanMode,
      numericValue: b[15] & 0x07
    },
    { id: 'air_dir', label: 'Направление обдува', value: airDir },
    {
      id: 'ac_clutch',
      label: 'Муфта кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral'
    },
    { id: 'recirc', label: 'Рециркуляция', value: _onOff(recirc), numericValue: recirc ? 1 : 0 }
  ];
}

/**
 * Климат Visteon Lux CAN (`7E4`/`7EC`, кадр UDS `22 00 01` -> `62 00 01 ...`, OpenDiag `mi.java`):
 * 8 параметров: температуры салона/улицы/испарителя/ОЖ, задатчик температуры,
 * скорость авто, напряжение заслонки смешения, муфта компрессора A/C.
 */
export function parseCcsVisteonLuxCan(frames: Record<string, string>): VazBodyParamItem[] {
  const p = _extractCanPayload(frames['220001'], '22', 0x62, 0x00, 0x01, '7EC');
  if (!p || p.length < 14) return [];

  const cabinTemp = _round1(p[3] / 2 - 40);
  const outsideTemp = _round1(p[4] / 2 - 40);
  const evapTemp = _round1(p[5] / 2 - 40);
  const tempSwitch = p[7];
  const vehSpeed = p[11];
  const coolantTemp = _round1(p[12] - 40);
  const mixFlapVolt = _round2(p[13] * 0.019607844);

  const out: VazBodyParamItem[] = [
    {
      id: 'cabin_temp',
      label: 'Температура в салоне',
      value: `${cabinTemp.toFixed(1)} °C`,
      numericValue: cabinTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'outside_temp',
      label: 'Температура наружного воздуха',
      value: `${outsideTemp.toFixed(1)} °C`,
      numericValue: outsideTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'ccs_coolant_temp',
      label: 'Температура ОЖ (CAN)',
      value: `${coolantTemp.toFixed(1)} °C`,
      numericValue: coolantTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'ccs_temp_switch',
      label: 'Переключатель температуры',
      value: `${tempSwitch}`,
      numericValue: tempSwitch,
      category: 'Управление'
    },
    {
      id: 'ccs_veh_speed',
      label: 'Скорость автомобиля (CAN)',
      value: `${vehSpeed} км/ч`,
      numericValue: vehSpeed,
      unit: 'км/ч',
      category: 'Датчики'
    },
    {
      id: 'ccs_mix_flap_volt',
      label: 'Положение заслонки смешения',
      value: `${mixFlapVolt.toFixed(2)} В`,
      numericValue: mixFlapVolt,
      unit: 'В',
      category: 'Заслонки'
    }
  ];

  if (p.length >= 17) {
    const acClutch = (p[16] & 0x01) !== 0;
    out.push({
      id: 'ac_clutch',
      label: 'Компрессор кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral',
      category: 'Управление'
    });
  }

  return out;
}

/**
 * Климат Visteon SuperLux CAN (`7E4`/`7EC`, кадр UDS `22 00 01` -> `62 00 01 ...`, OpenDiag `ti.java`):
 * все 14 параметров (4 температуры, фотодатчик, 2 заслонки, скорость, режимы обдува/рециркуляции/вентилятора, муфта A/C).
 */
export function parseCcsVisteonSuperluxCan(frames: Record<string, string>): VazBodyParamItem[] {
  const p = _extractCanPayload(frames['220001'], '22', 0x62, 0x00, 0x01, '7EC');
  if (!p || p.length < 16) return [];

  const cabinTemp = _round1(p[3] / 2 - 40);
  const outsideTemp = _round1(p[4] / 2 - 40);
  const evapTemp = _round1(p[5] / 2 - 40);
  const sunSensorVolt = _round2(p[6] * 0.019607844);
  const tempSwitch = p[7];
  const distVal = p[8];
  const distMap: Record<number, string> = {
    0: 'В лицо',
    1: 'Лицо и ноги',
    2: 'В ноги',
    3: 'Ноги и стекло',
    4: 'На лобовое стекло'
  };

  const recircOn = (p[9] & 0x01) !== 0;

  const blowerReq = p[10];
  const blowerReqMap: Record<number, string> = {
    0: 'Выкл',
    1: 'Авто',
    2: 'Скорость 1',
    3: 'Скорость 2',
    4: 'Скорость 3',
    5: 'Скорость 4'
  };

  const vehSpeed = p[11];
  const coolantTemp = _round1(p[12] - 40);
  const mixFlapVolt = _round2(p[13] * 0.019607844);
  const distFlapVolt = _round2(p[14] * 0.019607844);

  const blowerAct = p[15];
  const blowerActMap: Record<number, string> = {
    0: 'Выкл',
    1: 'Не используется',
    2: 'Скорость 1',
    3: 'Скорость 2',
    4: 'Скорость 3',
    5: 'Скорость 4'
  };

  const out: VazBodyParamItem[] = [
    {
      id: 'cabin_temp',
      label: 'Температура в салоне',
      value: `${cabinTemp.toFixed(1)} °C`,
      numericValue: cabinTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'outside_temp',
      label: 'Температура наружного воздуха',
      value: `${outsideTemp.toFixed(1)} °C`,
      numericValue: outsideTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'ccs_coolant_temp',
      label: 'Температура ОЖ (CAN)',
      value: `${coolantTemp.toFixed(1)} °C`,
      numericValue: coolantTemp,
      unit: '°C',
      category: 'Температуры'
    },
    {
      id: 'ccs_sun_sensor',
      label: 'Фотодатчик',
      value: `${sunSensorVolt.toFixed(2)} В`,
      numericValue: sunSensorVolt,
      unit: 'В',
      category: 'Датчики'
    },
    {
      id: 'ccs_temp_switch',
      label: 'Переключатель температуры',
      value: `${tempSwitch}`,
      numericValue: tempSwitch,
      category: 'Управление'
    },
    {
      id: 'ccs_air_dist',
      label: 'Направление обдува',
      value: distMap[distVal] || `Режим ${distVal}`,
      numericValue: distVal,
      category: 'Управление'
    },
    {
      id: 'ccs_recirc',
      label: 'Забор воздуха',
      value: recircOn ? 'Из салона (рециркуляция)' : 'С улицы',
      numericValue: recircOn ? 1 : 0,
      status: recircOn ? 'info' : 'ok',
      category: 'Управление'
    },
    {
      id: 'ccs_blower_req',
      label: 'Режим вентилятора (задано)',
      value: blowerReqMap[blowerReq] || `Код ${blowerReq}`,
      numericValue: blowerReq,
      category: 'Управление'
    },
    {
      id: 'ccs_blower_act',
      label: 'Скорость вентилятора (факт)',
      value: blowerActMap[blowerAct] || `Код ${blowerAct}`,
      numericValue: blowerAct,
      category: 'Управление'
    },
    {
      id: 'ccs_veh_speed',
      label: 'Скорость автомобиля (CAN)',
      value: `${vehSpeed} км/ч`,
      numericValue: vehSpeed,
      unit: 'км/ч',
      category: 'Датчики'
    },
    {
      id: 'ccs_mix_flap_volt',
      label: 'Положение заслонки смешения',
      value: `${mixFlapVolt.toFixed(2)} В`,
      numericValue: mixFlapVolt,
      unit: 'В',
      category: 'Заслонки'
    },
    {
      id: 'ccs_dist_flap_volt',
      label: 'Положение заслонки распределения',
      value: `${distFlapVolt.toFixed(2)} В`,
      numericValue: distFlapVolt,
      unit: 'В',
      category: 'Заслонки'
    }
  ];

  if (p.length >= 17) {
    const acClutch = (p[16] & 0x01) !== 0;
    out.push({
      id: 'ac_clutch',
      label: 'Компрессор кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral',
      category: 'Управление'
    });
  }

  return out;
}

/**
 * Климат-контроль Vesta CAN (`744`/`764`, OpenDiag `li.java`):
 * живые датчики (`21 21`, `21 43`) + статусные/конфигурационные кадры (`21 04`, `21 06`, `21 07`, `21 7D`).
 */
export function parseCcsVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];

  const p21 = _extractCanPayload(frames['2121'], '21', 0x61, 0x21, undefined, '764');
  if (p21 && p21.length >= 4) {
    const evapTemp = _round1(((_u16be(p21, 2) & 0xffc0) >> 6) / 10 - 40);
    out.push({
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp.toFixed(1)} °C`,
      numericValue: evapTemp,
      unit: '°C',
      category: 'Датчики'
    });
    if (p21.length >= 5) {
      const cabinTemp = _round1(((_u16be(p21, 3) & 0x3ff0) >> 4) / 10 - 40);
      out.push({
        id: 'cabin_temp',
        label: 'Температура в салоне',
        value: `${cabinTemp.toFixed(1)} °C`,
        numericValue: cabinTemp,
        unit: '°C',
        category: 'Датчики'
      });
    }
    if (p21.length >= 6) {
      const humidity = _round1(((_u16be(p21, 4) & 0x0ff0) >> 4) / 2);
      out.push({
        id: 'ccs_humidity',
        label: 'Влажность в салоне',
        value: `${humidity.toFixed(1)} %`,
        numericValue: humidity,
        unit: '%',
        category: 'Датчики'
      });
    }
  }

  const p43 = _extractCanPayload(frames['2143'], '21', 0x61, 0x43, undefined, '764');
  if (p43 && p43.length >= 15) {
    const outsideTemp = _round1(((_u16be(p43, 13) & 0x03fc) >> 2) - 40);
    out.push({
      id: 'outside_temp',
      label: 'Температура наружного воздуха',
      value: `${outsideTemp.toFixed(1)} °C`,
      numericValue: outsideTemp,
      unit: '°C',
      category: 'Датчики'
    });
    if (p43.length >= 18) {
      const pressureBar = _round1(((_u16be(p43, 16) & 0x03fe) >> 1) / 10);
      out.push({
        id: 'ccs_ac_pressure',
        label: 'Давление хладагента',
        value: `${pressureBar.toFixed(1)} бар`,
        numericValue: pressureBar,
        unit: 'бар',
        category: 'Датчики'
      });
    }
  }

  const p04 = _extractCanPayload(frames['2104'], '21', 0x61, 0x04, undefined, '764');
  if (p04 && p04.length >= 3) {
    const v = p04[2];
    const text =
      v === 1 ? 'Нет' : v === 9 ? '900 / 1000 Вт' : v === 21 ? '1500 / 1800 Вт' : `Код ${v}`;
    out.push({
      id: 'ccs_vesta_ptc',
      label: 'Электродогреватель салона (PTC)',
      value: text,
      numericValue: v
    });
  }

  const p06 = _extractCanPayload(frames['2106'], '21', 0x61, 0x06, undefined, '764');
  if (p06 && p06.length >= 3) {
    const v = p06[2];
    out.push({
      id: 'ccs_vesta_drive_side',
      label: 'Расположение руля',
      value: v === 1 ? 'Правое' : v === 2 ? 'Левое' : `Код ${v}`,
      numericValue: v
    });
  }

  const p07 = _extractCanPayload(frames['2107'], '21', 0x61, 0x07, undefined, '764');
  if (p07 && p07.length >= 3) {
    const v = p07[2];
    const map: Record<number, string> = {
      1: 'Внешнее управление + муфта',
      33: 'Электрокомпрессор',
      67: 'Внутреннее управление + муфта',
      68: 'Фиксированный объём + муфта'
    };
    out.push({
      id: 'ccs_vesta_comp_type',
      label: 'Тип компрессора кондиционера',
      value: map[v] || `Код ${v}`,
      numericValue: v
    });
  }

  const p7d = _extractCanPayload(frames['217D'], '21', 0x61, 0x7d, undefined, '764');
  if (p7d && p7d.length >= 3) {
    const v = p7d[2];
    out.push({
      id: 'ccs_vesta_panel_type',
      label: 'Тип панели управления',
      value: v === 1 ? 'Панель' : v === 2 ? 'Панель + дисплей' : `Код ${v}`,
      numericValue: v
    });
  }

  return out;
}
