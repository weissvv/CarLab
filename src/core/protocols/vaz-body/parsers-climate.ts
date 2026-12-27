/**
 * Парсеры живых параметров систем климата / САУО (K-Line и CAN).
 */

import {
  _decodeTempSelectorKalina,
  _extractCanPayload,
  _extractKwpPayload,
  _onOff,
  _round1,
  _s16le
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
      label: 'Положение заслонки печки',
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

/** Отопитель Приора: кадр 2101 */
export function parseCcsPriora(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 12) return [];
  const dtvsRaw = ((b[5] & 0x7f) << 7) | (b[4] & 0x7f);
  const cabinTemp = _round1(dtvsRaw * -0.04073126 + 138.0);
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
    {
      id: 'temp_target',
      label: 'Задатчик температуры',
      value: _decodeTempSelectorKalina((b[2] >>> 4) & 0x0f)
    },
    {
      id: 'flap_pos',
      label: 'Положение заслонки температуры',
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
      label: 'Положение заслонки смешения',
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
      label: 'Положение заслонки смешения',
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

/** Климат УАЗ до 2016: кадр 2101 */
export function parseCcsUaz(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 21) return [];
  const volt = _round1(b[2] / 10.0);
  const flapMix = b[5];
  const flapDist = b[6];
  const fanLevel = b[10];
  const fanPwm = Math.round((b[11] * 100) / 255);
  const acClutch = (b[12] & 0x80) !== 0;
  const evapTemp = b[15] - 60;
  const cabinTemp = b[16] - 60;
  const modeMap: Record<number, string> = {
    1: 'Ручной',
    2: 'Auto',
    3: 'Лобовое стекло',
    4: 'Обогрев салона'
  };
  const mode = modeMap[b[20] & 0x07] || '—';
  return [
    {
      id: 'cabin_temp',
      label: 'Температура салона',
      value: `${cabinTemp} °C`,
      numericValue: cabinTemp,
      unit: '°C'
    },
    {
      id: 'evap_temp',
      label: 'Температура испарителя',
      value: `${evapTemp} °C`,
      numericValue: evapTemp,
      unit: '°C'
    },
    {
      id: 'flap_pos',
      label: 'Положение заслонки подмешивания',
      value: `${flapMix}`,
      numericValue: flapMix
    },
    {
      id: 'flap_dist',
      label: 'Положение заслонки распределения',
      value: `${flapDist}`,
      numericValue: flapDist
    },
    {
      id: 'fan_speed',
      label: 'Скорость вентилятора',
      value: `${fanLevel} (${fanPwm}%)`,
      numericValue: fanPwm,
      unit: '%'
    },
    {
      id: 'ac_clutch',
      label: 'Муфта кондиционера',
      value: _onOff(acClutch),
      numericValue: acClutch ? 1 : 0,
      status: acClutch ? 'info' : 'neutral'
    },
    { id: 'ccs_mode', label: 'Режим работы', value: mode },
    {
      id: 'voltage',
      label: 'Напряжение сети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В'
    }
  ];
}

/**
 * Климат Visteon SuperLux CAN (`7E4`/`7EC`, кадр UDS `22 00 01` -> `62 00 01 ...`):
 * декодируются направление обдува (`p[8]`), забор/рециркуляция (`p[9]`),
 * заданный режим вентилятора (`p[10]`) и фактическая скорость (`p[15]`).
 */
export function parseCcsVisteonSuperluxCan(frames: Record<string, string>): VazBodyParamItem[] {
  const p = _extractCanPayload(frames['220001'], '22', 0x62, 0x00, 0x01, '7EC');
  if (!p || p.length < 16) return [];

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

  const blowerAct = p[15];
  const blowerActMap: Record<number, string> = {
    0: 'Выкл',
    1: 'Не используется',
    2: 'Скорость 1',
    3: 'Скорость 2',
    4: 'Скорость 3',
    5: 'Скорость 4'
  };

  return [
    {
      id: 'ccs_air_dist',
      label: 'Направление обдува',
      value: distMap[distVal] || `Режим ${distVal}`,
      numericValue: distVal
    },
    {
      id: 'ccs_recirc',
      label: 'Забор воздуха',
      value: recircOn ? 'Из салона (рециркуляция)' : 'С улицы',
      numericValue: recircOn ? 1 : 0,
      status: recircOn ? 'info' : 'ok'
    },
    {
      id: 'ccs_blower_req',
      label: 'Режим вентилятора (задано)',
      value: blowerReqMap[blowerReq] || `Код ${blowerReq}`,
      numericValue: blowerReq
    },
    {
      id: 'ccs_blower_act',
      label: 'Скорость вентилятора (факт)',
      value: blowerActMap[blowerAct] || `Код ${blowerAct}`,
      numericValue: blowerAct
    }
  ];
}

/**
 * Климат-контроль Vesta CAN (`744`/`764`):
 * статусные и конфигурационные кадры `21 04`, `21 06`, `21 07`, `21 7D`.
 */
export function parseCcsVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];

  const p04 = _extractCanPayload(frames['2104'], '21', 0x61, 0x04, undefined, '764');
  if (p04 && p04.length >= 3) {
    const v = p04[2];
    const text =
      v === 1 ? 'Нет' : v === 9 ? '900 / 1000 Вт' : v === 21 ? '1500 / 1800 Вт' : `Код ${v}`;
    out.push({
      id: 'ccs_vesta_ptc',
      label: 'Электродогреватель печки',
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
