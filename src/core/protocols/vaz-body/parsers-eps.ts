/**
 * Парсеры живых параметров электроусилителей руля (ЭУР K-Line и CAN).
 */

import { _extractCanPayload, _extractKwpPayload, _round1, _s16be, _u16be } from './codec';
import type { VazBodyParamItem } from './types';

/** ЭУР КЭМЗ: кадр 2101 */
export function parseEpsKemz(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 24) return [];
  const rawSpd = _u16be(b, 2);
  const speed = rawSpd === 65496 ? 0 : Math.round(47200 / (rawSpd + 1));
  const rawRpm = _u16be(b, 4);
  const rpm = rawRpm === 65496 ? 0 : Math.round(2400000 / (rawRpm + 1));
  const volt = _round1(b[6] / 10.56);
  const torque = _round1(9.0 - _u16be(b, 9) * 0.0044);
  const current = _round1((_u16be(b, 17) * 100) / 256);
  const temp = _round1(105.0 - b[23] * 0.5687);
  const out: VazBodyParamItem[] = [
    {
      id: 'eps_torque',
      label: 'Крутящий момент на руле',
      value: `${torque.toFixed(1)} Н·м`,
      numericValue: torque,
      unit: 'Н·м'
    },
    {
      id: 'eps_speed',
      label: 'Скорость автомобиля',
      value: `${speed} км/ч`,
      numericValue: speed,
      unit: 'км/ч'
    },
    {
      id: 'eps_rpm',
      label: 'Обороты двигателя',
      value: `${rpm} об/мин`,
      numericValue: rpm,
      unit: 'об/мин'
    },
    {
      id: 'eps_current',
      label: 'Ток электродвигателя',
      value: `${current.toFixed(1)} А`,
      numericValue: current,
      unit: 'А'
    },
    {
      id: 'eps_temp',
      label: 'Температура усилителя руля',
      value: `${temp.toFixed(1)} °C`,
      numericValue: temp,
      unit: '°C',
      status: temp > 85 ? 'warn' : 'ok'
    },
    {
      id: 'eps_volt',
      label: 'Напряжение сети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    }
  ];
  if (b.length >= 28) {
    const modeByte = b[27];
    const modeText =
      modeByte & 0x10
        ? 'Авария (усилитель отключён)'
        : modeByte & 0x02
          ? 'Компенсация'
          : modeByte & 0x01
            ? 'Готовность'
            : 'Ожидание';
    out.push({
      id: 'eps_mode',
      label: 'Режим усилителя руля',
      value: modeText,
      status: modeByte & 0x10 ? 'warn' : 'ok'
    });
  }
  return out;
}

/** ЭУР Автоэлектроника / Автэл: кадр 2101 */
export function parseEpsAvtel(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 25) return [];
  const speed = b[2];
  const rpm = _u16be(b, 3);
  const volt = _round1(_u16be(b, 5) / 40.65);
  const torque = _round1(_u16be(b, 9) / 200.0);
  const current = _round1(_u16be(b, 17) / 10.47);
  const temp = _round1(_s16be(b, 23) / 256.0);
  return [
    {
      id: 'eps_torque',
      label: 'Крутящий момент на руле',
      value: `${torque.toFixed(1)} Н·м`,
      numericValue: torque,
      unit: 'Н·м'
    },
    {
      id: 'eps_speed',
      label: 'Скорость автомобиля',
      value: `${speed} км/ч`,
      numericValue: speed,
      unit: 'км/ч'
    },
    {
      id: 'eps_rpm',
      label: 'Обороты двигателя',
      value: `${rpm} об/мин`,
      numericValue: rpm,
      unit: 'об/мин'
    },
    {
      id: 'eps_current',
      label: 'Ток электродвигателя',
      value: `${current.toFixed(1)} А`,
      numericValue: current,
      unit: 'А'
    },
    {
      id: 'eps_temp',
      label: 'Температура усилителя руля',
      value: `${temp.toFixed(1)} °C`,
      numericValue: temp,
      unit: '°C',
      status: temp > 85 ? 'warn' : 'ok'
    },
    {
      id: 'eps_volt',
      label: 'Напряжение сети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    }
  ];
}

/** ЭУР Север / ДААЗ / Авиаагрегат 6: кадр 2101 */
export function parseEpsSever(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 25) return [];
  const speed = b[2];
  const rpm = _u16be(b, 3);
  const volt = _round1(_u16be(b, 5) / 10.0);
  const torque = _round1(_u16be(b, 9) / 10.0);
  const current = _round1(_u16be(b, 17) / 10.0);
  const temp = _s16be(b, 23);
  return [
    {
      id: 'eps_torque',
      label: 'Крутящий момент на руле',
      value: `${torque.toFixed(1)} Н·м`,
      numericValue: torque,
      unit: 'Н·м'
    },
    {
      id: 'eps_speed',
      label: 'Скорость автомобиля',
      value: `${speed} км/ч`,
      numericValue: speed,
      unit: 'км/ч'
    },
    {
      id: 'eps_rpm',
      label: 'Обороты двигателя',
      value: `${rpm} об/мин`,
      numericValue: rpm,
      unit: 'об/мин'
    },
    {
      id: 'eps_current',
      label: 'Ток электродвигателя',
      value: `${current.toFixed(1)} А`,
      numericValue: current,
      unit: 'А'
    },
    {
      id: 'eps_temp',
      label: 'Температура усилителя руля',
      value: `${temp} °C`,
      numericValue: temp,
      unit: '°C',
      status: temp > 85 ? 'warn' : 'ok'
    },
    {
      id: 'eps_volt',
      label: 'Напряжение сети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    }
  ];
}

/** ЭУР Авиаагрегат 3: кадр 2101 */
export function parseEpsAviaagr(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 23) return [];
  const volt = _round1(_u16be(b, 2) / 250.0);
  const torque = _round1(_s16be(b, 4) / 10.0);
  const rpm = b[6] * 10;
  const current = _round1(b[15] / 2.0);
  const speed = b[16];
  const temp = b[22] - 64;
  return [
    {
      id: 'eps_torque',
      label: 'Крутящий момент на руле',
      value: `${torque.toFixed(1)} Н·м`,
      numericValue: torque,
      unit: 'Н·м'
    },
    {
      id: 'eps_speed',
      label: 'Скорость автомобиля',
      value: `${speed} км/ч`,
      numericValue: speed,
      unit: 'км/ч'
    },
    {
      id: 'eps_rpm',
      label: 'Обороты двигателя',
      value: `${rpm} об/мин`,
      numericValue: rpm,
      unit: 'об/мин'
    },
    {
      id: 'eps_current',
      label: 'Ток электродвигателя',
      value: `${current.toFixed(1)} А`,
      numericValue: current,
      unit: 'А'
    },
    {
      id: 'eps_temp',
      label: 'Температура усилителя руля',
      value: `${temp} °C`,
      numericValue: temp,
      unit: '°C',
      status: temp > 85 ? 'warn' : 'ok'
    },
    {
      id: 'eps_volt',
      label: 'Напряжение сети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    }
  ];
}

/** ЭУР Mando: кадр 21C2 */
export function parseEpsMando(raw21C2: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw21C2, 0x61, 0xc2);
  if (!b || b.length < 8) return [];
  const volt = _round1(b[2] * 0.118);
  const torque = _round1((b[3] - 128) * 0.2795);
  const targetCurrent = _round1(b[4] * 0.3);
  const speed = b[5];
  const rpm = b[6] * 20;
  const actualCurrent = _round1(b[7] * 0.3);
  return [
    {
      id: 'eps_torque',
      label: 'Крутящий момент на руле',
      value: `${torque.toFixed(1)} Н·м`,
      numericValue: torque,
      unit: 'Н·м'
    },
    {
      id: 'eps_speed',
      label: 'Скорость автомобиля',
      value: `${speed} км/ч`,
      numericValue: speed,
      unit: 'км/ч'
    },
    {
      id: 'eps_rpm',
      label: 'Обороты двигателя',
      value: `${rpm} об/мин`,
      numericValue: rpm,
      unit: 'об/мин'
    },
    {
      id: 'eps_current',
      label: 'Ток электродвигателя',
      value: `${actualCurrent.toFixed(1)} А`,
      numericValue: actualCurrent,
      unit: 'А'
    },
    {
      id: 'eps_target_current',
      label: 'Желаемый ток электродвигателя',
      value: `${targetCurrent.toFixed(1)} А`,
      numericValue: targetCurrent,
      unit: 'А'
    },
    {
      id: 'eps_volt',
      label: 'Напряжение сети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    }
  ];
}

/**
 * ЭУР Vesta CAN (`742`/`762`):
 * статусные DID UDS (`22 01 19`, `22 01 1A`, `22 01 BE`, `22 05 01`, `22 01 66`).
 */
export function parseEpsVestaCan(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];

  const pMode = _extractCanPayload(frames['220119'], '22', 0x62, 0x01, 0x19, '762');
  if (pMode && pMode.length >= 4) {
    const modeCode = pMode[3] & 0x07;
    const modeMap: Record<number, string> = {
      1: 'Двигатель заглушён',
      2: 'Готовность к усилению',
      3: 'Нормальный режим усиления',
      4: 'Неизвестный режим',
      5: 'Пониженное усиление',
      6: 'Сниженная мощность',
      7: 'Автопарковка'
    };
    out.push({
      id: 'eps_mode',
      label: 'Режим усилителя руля',
      value: modeMap[modeCode] || `Код ${modeCode}`,
      numericValue: modeCode,
      status: modeCode === 3 || modeCode === 2 ? 'ok' : 'info'
    });
  }

  const pFault = _extractCanPayload(frames['22011A'], '22', 0x62, 0x01, 0x1a, '762');
  if (pFault && pFault.length >= 4) {
    const faultCode = pFault[3] & 0x03;
    const faultMap: Record<number, string> = {
      0: 'Нет серьёзных неисправностей',
      1: 'Незначительная неисправность',
      2: 'Серьёзная неисправность',
      3: 'Не используется'
    };
    out.push({
      id: 'eps_fault_state',
      label: 'Состояние усилителя руля',
      value: faultMap[faultCode] || `Код ${faultCode}`,
      numericValue: faultCode,
      status: faultCode === 0 ? 'ok' : faultCode === 3 ? 'neutral' : 'warn'
    });
  }

  const pCal = _extractCanPayload(frames['2201BE'], '22', 0x62, 0x01, 0xbe, '762');
  if (pCal && pCal.length >= 4) {
    const calCode = pCal[3] & 0x03;
    const calMap: Record<number, string> = {
      0: 'Не откалибровано',
      1: 'Резерв',
      2: 'Откалибровано',
      3: 'Ошибка калибровки'
    };
    out.push({
      id: 'eps_sas_cal',
      label: 'Калибровка датчика угла руля',
      value: calMap[calCode] || `Код ${calCode}`,
      numericValue: calCode,
      status: calCode === 2 ? 'ok' : calCode === 1 ? 'neutral' : 'warn'
    });
  }

  const pEng = _extractCanPayload(frames['220501'], '22', 0x62, 0x05, 0x01, '762');
  if (pEng && pEng.length >= 4) {
    const engCode = pEng[3] & 0x03;
    const engMap: Record<number, string> = {
      0: 'Стоп',
      1: 'Резерв',
      2: 'Холостой ход',
      3: 'Рабочий ход (под нагрузкой)'
    };
    out.push({
      id: 'eps_engine_state',
      label: 'Состояние двигателя',
      value: engMap[engCode] || `Код ${engCode}`,
      numericValue: engCode,
      status: engCode === 2 || engCode === 3 ? 'ok' : 'neutral'
    });
  }

  const pComm = _extractCanPayload(frames['220166'], '22', 0x62, 0x01, 0x66, '762');
  if (pComm && pComm.length >= 4) {
    const commCode = pComm[3] & 0x03;
    const commMap: Record<number, string> = {
      0: 'Нет ошибок',
      1: 'Ошибка идентификатора ключа',
      2: 'Ошибка счётчика ключа',
      3: 'Нет связи электромотора с блоком управления'
    };
    out.push({
      id: 'eps_auth_state',
      label: 'Связь усилителя руля',
      value: commMap[commCode] || `Код ${commCode}`,
      numericValue: commCode,
      status: commCode === 0 ? 'ok' : 'warn'
    });
  }

  return out;
}
