/**
 * Парсеры живых параметров электропакета и ЦБКЭ (Приора, Калина, Гранта CAN).
 */

import {
  _extractCanPayload,
  _extractKwpPayload,
  _onOff,
  _openClosed,
  _round1,
  _round2,
  _u16be,
  _windowDir,
  _yesNo
} from './codec';
import type { PrioraMdvState, VazBodyParamItem } from './types';

/**
 * ЦБКЭ / Электропакет Приора: разбор 16 кнопок МДВ (модуля двери водителя)
 * и концевиков из кадра `61 01 ...` (KWP2000, адрес 0x41).
 * Требует минимум 6 байт полезной нагрузки после `61 01` (d[0]..d[5]).
 */
export function parseBcmPrioraMdvButtons(raw2101: string): PrioraMdvState | null {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 8) return null;
  const d = b.subarray(2);
  return {
    mirrorLeft: (d[5] & 0x40) !== 0,
    mirrorRight: (d[5] & 0x80) !== 0,
    mirrorUp: (d[5] & 0x10) !== 0,
    mirrorDown: (d[5] & 0x20) !== 0,
    mirrorSelectLeft: (d[5] & 0x01) !== 0,
    mirrorSelectRight: (d[5] & 0x02) !== 0,
    winFlUp: (d[4] & 0x02) !== 0,
    winFlDown: (d[4] & 0x01) !== 0,
    winFrUp: (d[4] & 0x08) !== 0,
    winFrDown: (d[4] & 0x04) !== 0,
    winRlUp: (d[4] & 0x20) !== 0,
    winRlDown: (d[4] & 0x10) !== 0,
    winRrUp: (d[4] & 0x80) !== 0,
    winRrDown: (d[4] & 0x40) !== 0,
    centralLock: (d[3] & 0x04) !== 0,
    rearWindowLock: (d[3] & 0x08) !== 0,
    ignition: (d[0] & 0x01) !== 0,
    doorDriver: (d[0] & 0x02) !== 0,
    doorPass: (d[0] & 0x04) !== 0,
    doorRear: (d[0] & 0x08) !== 0,
    hood: (d[0] & 0x10) !== 0,
    trunk: (d[0] & 0x20) !== 0,
    driverLockUnlocked: (d[0] & 0x80) !== 0
  };
}

/** ЦБКЭ / Электропакет Приора: кадр 2101 (offset 0 после '6101' = byte 2) */
export function parseBcmPriora(raw2101: string): VazBodyParamItem[] {
  const b = _extractKwpPayload(raw2101, 0x61, 0x01);
  if (!b || b.length < 17) return [];
  const d = b.subarray(2);
  const ign = (d[0] & 0x01) !== 0;
  const doorDrv = (d[0] & 0x02) !== 0;
  const doorPass = (d[0] & 0x04) !== 0;
  const doorRear = (d[0] & 0x08) !== 0;
  const hood = (d[0] & 0x10) !== 0;
  const trunk = (d[0] & 0x20) !== 0;
  const drvLockOpen = (d[0] & 0x80) !== 0;
  const winFr = _windowDir((d[1] >>> 2) & 0x03);
  const winRl = _windowDir((d[1] >>> 4) & 0x03);
  const winRr = _windowDir((d[1] >>> 6) & 0x03);
  const markers = (d[2] & 0x01) !== 0;
  const lowBeam = (d[2] & 0x02) !== 0;
  const mdvWinActive = d[4] !== 0;
  const winFlMdv = d[4] & 0x02 ? 'Вверх' : d[4] & 0x01 ? 'Вниз' : 'Стоп';
  const powerOutputsActive = d[6] !== 0;
  const volt = _round1(d[14] / 20.0 + 5.2);
  return [
    {
      id: 'bcm_volt',
      label: 'Напряжение бортсети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    },
    {
      id: 'bcm_ign',
      label: 'Зажигание (Кл. 15)',
      value: _onOff(ign),
      numericValue: ign ? 1 : 0,
      status: ign ? 'ok' : 'neutral'
    },
    {
      id: 'door_driver',
      label: 'Дверь водителя',
      value: _openClosed(doorDrv),
      numericValue: doorDrv ? 1 : 0,
      status: doorDrv ? 'warn' : 'ok'
    },
    {
      id: 'door_pass',
      label: 'Дверь пассажира',
      value: _openClosed(doorPass),
      numericValue: doorPass ? 1 : 0,
      status: doorPass ? 'warn' : 'ok'
    },
    {
      id: 'door_rear',
      label: 'Задние двери',
      value: _openClosed(doorRear),
      numericValue: doorRear ? 1 : 0,
      status: doorRear ? 'warn' : 'ok'
    },
    {
      id: 'hood',
      label: 'Капот',
      value: _openClosed(hood),
      numericValue: hood ? 1 : 0,
      status: hood ? 'warn' : 'ok'
    },
    {
      id: 'trunk',
      label: 'Багажник',
      value: _openClosed(trunk),
      numericValue: trunk ? 1 : 0,
      status: trunk ? 'warn' : 'ok'
    },
    {
      id: 'lock_driver',
      label: 'Замок двери водителя',
      value: drvLockOpen ? 'Разблокирован' : 'Заблокирован',
      numericValue: drvLockOpen ? 1 : 0
    },
    {
      id: 'win_buttons',
      label: 'Кнопки ЭСП (ПЛ / ПП / ЗЛ / ЗП)',
      value: `${winFlMdv} / ${winFr} / ${winRl} / ${winRr}`,
      numericValue: mdvWinActive ? 1 : 0
    },
    {
      id: 'lights',
      label: 'Габариты / Ближний свет',
      value: `${_onOff(markers)} / ${_onOff(lowBeam)}`
    },
    {
      id: 'bcm_power',
      label: 'Питание выходов (ЭСП / замки)',
      value: powerOutputsActive ? 'Активно' : 'Выкл',
      numericValue: d[6]
    }
  ];
}

/** ЦБКЭ / Электропакет Калина НОРМА: кадры 2130 + 3110 */
export function parseBcmKalinaNorma(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const p3110 = _extractKwpPayload(frames['3110'], 0x71, 0x10);
  if (p3110 && p3110.length >= 6) {
    const d = p3110.subarray(2);
    const ign = (d[0] & 0x01) !== 0;
    const btnLock = (d[0] & 0x02) !== 0;
    const btnUnlock = (d[0] & 0x04) !== 0;
    const doorDrv = (d[0] & 0x08) !== 0;
    const doorRear = (d[0] & 0x10) !== 0;
    const doorPass = (d[0] & 0x20) !== 0;
    const trunk = (d[0] & 0x40) !== 0;
    const hood = (d[0] & 0x80) !== 0;
    const drvLockSensor = (d[1] & 0x01) !== 0;
    const motorCurrent = d[2];
    const volt = _round2(d[3] * 0.08);
    out.push(
      {
        id: 'bcm_volt',
        label: 'Напряжение питания блока',
        value: `${volt.toFixed(2)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
      },
      {
        id: 'bcm_ign',
        label: 'Зажигание (Кл. 15)',
        value: _onOff(ign),
        numericValue: ign ? 1 : 0,
        status: ign ? 'ok' : 'neutral'
      },
      {
        id: 'door_driver',
        label: 'Дверь водителя',
        value: _openClosed(doorDrv),
        numericValue: doorDrv ? 1 : 0,
        status: doorDrv ? 'warn' : 'ok'
      },
      {
        id: 'door_pass',
        label: 'Дверь пассажира',
        value: _openClosed(doorPass),
        numericValue: doorPass ? 1 : 0,
        status: doorPass ? 'warn' : 'ok'
      },
      {
        id: 'door_rear',
        label: 'Задние двери',
        value: _openClosed(doorRear),
        numericValue: doorRear ? 1 : 0,
        status: doorRear ? 'warn' : 'ok'
      },
      {
        id: 'hood',
        label: 'Капот',
        value: _openClosed(hood),
        numericValue: hood ? 1 : 0,
        status: hood ? 'warn' : 'ok'
      },
      {
        id: 'trunk',
        label: 'Багажник',
        value: _openClosed(trunk),
        numericValue: trunk ? 1 : 0,
        status: trunk ? 'warn' : 'ok'
      },
      {
        id: 'lock_buttons',
        label: 'Кнопки замков (Блок / Разблок)',
        value: `${btnLock ? 'Нажата' : '—'} / ${btnUnlock ? 'Нажата' : '—'}`
      },
      {
        id: 'lock_driver',
        label: 'Датчик блокировки вод. двери',
        value: _onOff(drvLockSensor),
        numericValue: drvLockSensor ? 1 : 0
      },
      {
        id: 'motor_current',
        label: 'Ток через моторедукторы',
        value: `${motorCurrent} А`,
        numericValue: motorCurrent,
        unit: 'А'
      }
    );
  }
  const p2130 = _extractKwpPayload(frames['2130'], 0x61, 0x30);
  if (p2130 && p2130.length >= 10) {
    const d = p2130.subarray(2);
    const guardMode = (d[0] & 0x01) !== 0;
    const lastMotorCurrent = _round1(d[4] / 10.0);
    const lastMotorVolt = _round2(d[5] * 0.08);
    out.push(
      {
        id: 'guard_mode',
        label: 'Режим охранной сигнализации',
        value: _yesNo(guardMode),
        numericValue: guardMode ? 1 : 0
      },
      {
        id: 'last_motor_pwr',
        label: 'Моторедукторы (ток / напр.)',
        value: `${lastMotorCurrent.toFixed(1)} А / ${lastMotorVolt.toFixed(2)} В`
      }
    );
  }
  return out;
}

/**
 * ЦБКЭ CAN Granta / Priora 2 (`7E7`/`7EF`, кадр UDS `22 00 01` -> `62 00 01 <d0..d20>`):
 *  - `u16be(d, 11) * 0.0234` — напряжение бортсети (В)
 *  - `d[3] & 0x01` — состояние входа зажигания
 *  - `d[5] & 0x80` — блокировка замков дверей
 *  - `d[5] & 0x70` — состояние концевиков дверей/кузова
 *  - `d[9]` / `d[10] & 0x0F` — активность выходов ЭСП/приводов
 */
export function parseBcmGrantaCan(frames: Record<string, string>): VazBodyParamItem[] {
  const p = _extractCanPayload(frames['220001'], '22', 0x62, 0x00, 0x01, '7EF');
  if (!p || p.length < 16) return [];
  const d = p.subarray(3);
  const volt = _round1(_u16be(d, 11) * 0.0234);
  const ign = (d[3] & 0x01) !== 0;
  const doorsLocked = (d[5] & 0x80) !== 0;
  const switchesBits = (d[5] >> 4) & 0x07;
  const allClosed = switchesBits === 0x07;
  const anyOpen = switchesBits !== 0x07;
  const powerOutputsActive = d[9] !== 0 || (d[10] & 0x0f) !== 0;

  return [
    {
      id: 'bcm_volt',
      label: 'Напряжение бортсети',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.5 && volt <= 15.2 ? 'ok' : 'warn'
    },
    {
      id: 'bcm_ign',
      label: 'Зажигание (Кл. 15)',
      value: _onOff(ign),
      numericValue: ign ? 1 : 0,
      status: ign ? 'ok' : 'neutral'
    },
    {
      id: 'bcm_door_lock',
      label: 'Блокировка замков дверей',
      value: doorsLocked ? 'Заблокированы' : 'Разблокированы',
      numericValue: doorsLocked ? 1 : 0,
      status: doorsLocked ? 'info' : 'ok'
    },
    {
      id: 'bcm_switches',
      label: 'Концевики кузова (биты 4..6)',
      value: allClosed ? 'Все закрыты' : 'Есть открытая зона',
      numericValue: anyOpen ? 1 : 0,
      status: anyOpen ? 'warn' : 'ok'
    },
    {
      id: 'bcm_power',
      label: 'Активность выходов ЭСП / замков',
      value: powerOutputsActive ? 'Активно' : 'Выкл',
      numericValue: powerOutputsActive ? 1 : 0
    }
  ];
}
