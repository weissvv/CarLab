/**
 * Read-only парсеры живых параметров блоков подушек безопасности SRS (K-Line и CAN).
 * Исполнительные механизмы для всех блоков SRS строго отключены ради безопасности.
 *
 * Эталоны OpenDiag 2.17.27:
 *  - `srs_acu3`: `xd.java` (`2185`, `218A`, `2189`)
 *  - `srs_largus`: `ck.java` (`21C4`, `21C2`, `21C6`)
 *  - `srs_takata_can` / `srs_takata_vesta_can`: `kr.java` (`225910..225917`, `22D100`, `22C957` + Vesta DID)
 *  - `srs_xray_largus2_can`: `or.java` (`2104`, `2102`, `2106`)
 */

import {
  _extractCanPayload,
  _extractKwpPayload,
  _onOff,
  _round1,
  _round2,
  _u16be,
  _yesNo
} from './codec';
import type { VazBodyParamItem } from './types';

function _resStatus(ohm: number): 'ok' | 'warn' {
  return ohm >= 1.2 && ohm <= 4.5 ? 'ok' : 'warn';
}

/** SRS Autoliv ACU3 (K-Line `0x2C`, OpenDiag `xd.java`): `2185`, `218A`, `2189` */
export function parseSrsAcu3(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];

  const p85 = _extractKwpPayload(frames['2185'], 0x61, 0x85);
  if (p85 && p85.length >= 6) {
    const circuits: ReadonlyArray<{ idx: number; id: string; label: string }> = [
      { idx: 2, id: 'srs_res_pretens_pass', label: 'Сопротивление РБ пассажира' },
      { idx: 3, id: 'srs_res_pretens_drv', label: 'Сопротивление РБ водителя' },
      { idx: 4, id: 'srs_res_ab_drv', label: 'Сопротивление ПБ водителя' },
      { idx: 5, id: 'srs_res_ab_pass', label: 'Сопротивление ПБ пассажира' }
    ];
    for (const c of circuits) {
      const ohm = _round1(p85[c.idx] / 14.367);
      out.push({
        id: c.id,
        label: c.label,
        value: `${ohm.toFixed(1)} Ом`,
        numericValue: ohm,
        unit: 'Ом',
        status: _resStatus(ohm),
        category: 'Цепи пиропатронов'
      });
    }
  }

  const p8a = _extractKwpPayload(frames['218A'], 0x61, 0x8a);
  if (p8a && p8a.length >= 10) {
    const permCnt = p8a[2];
    const tempCnt = p8a[3];
    const diagAfterCrash = (p8a[4] & 0x10) !== 0;
    const ecuConfig = (p8a[6] & 0x10) !== 0;
    const diagLamp = (p8a[7] & 0x10) !== 0;
    const crashCnt = p8a[9];
    out.push(
      {
        id: 'srs_perm_dtc_cnt',
        label: 'Кол-во постоянных ошибок',
        value: `${permCnt}`,
        numericValue: permCnt,
        status: permCnt > 0 ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_temp_dtc_cnt',
        label: 'Кол-во временных ошибок',
        value: `${tempCnt}`,
        numericValue: tempCnt,
        status: tempCnt > 0 ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_crash_count',
        label: 'Кол-во зарегистрированных ударов',
        value: `${crashCnt}`,
        numericValue: crashCnt,
        status: crashCnt > 0 ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_diag_lamp',
        label: 'Лампа диагностики SRS',
        value: _yesNo(diagLamp),
        numericValue: diagLamp ? 1 : 0,
        status: diagLamp ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_diag_after_crash',
        label: 'Сигнал диагностики после удара',
        value: _yesNo(diagAfterCrash),
        numericValue: diagAfterCrash ? 1 : 0,
        status: diagAfterCrash ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_ecu_config',
        label: 'Конфигурация блока',
        value: _yesNo(ecuConfig),
        numericValue: ecuConfig ? 1 : 0,
        category: 'Статус и удары'
      }
    );

    if (p8a.length >= 19) {
      const fireAll = (p8a[10] & 0x10) !== 0;
      const firePretPass = (p8a[15] & 0x01) !== 0;
      const firePretDrv = (p8a[15] & 0x02) !== 0;
      const fireAbPass = (p8a[15] & 0x08) !== 0;
      const diagActive = (p8a[16] & 0x10) !== 0;
      const fireAbDrv = (p8a[17] & 0x04) !== 0;
      const crashConfirmed = (p8a[18] & 0x10) !== 0;
      out.push(
        {
          id: 'srs_crash_confirmed',
          label: 'Подтверждение удара',
          value: _yesNo(crashConfirmed),
          numericValue: crashConfirmed ? 1 : 0,
          status: crashConfirmed ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_fire_all',
          label: 'Запуск всех запалов',
          value: _yesNo(fireAll),
          numericValue: fireAll ? 1 : 0,
          status: fireAll ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_fire_ab_drv',
          label: 'Запуск ПБ водителя',
          value: _yesNo(fireAbDrv),
          numericValue: fireAbDrv ? 1 : 0,
          status: fireAbDrv ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_fire_ab_pass',
          label: 'Запуск ПБ пассажира',
          value: _yesNo(fireAbPass),
          numericValue: fireAbPass ? 1 : 0,
          status: fireAbPass ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_fire_pretens_drv',
          label: 'Запуск РБ водителя',
          value: _yesNo(firePretDrv),
          numericValue: firePretDrv ? 1 : 0,
          status: firePretDrv ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_fire_pretens_pass',
          label: 'Запуск РБ пассажира',
          value: _yesNo(firePretPass),
          numericValue: firePretPass ? 1 : 0,
          status: firePretPass ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_diag_active',
          label: 'Диагностика активна',
          value: _yesNo(diagActive),
          numericValue: diagActive ? 1 : 0,
          category: 'Статус и удары'
        }
      );
    }

    if (p8a.length >= 26) {
      const noSafing = (p8a[20] & 0x10) !== 0;
      const resetCnt = p8a[21];
      const passAbDisabled = (p8a[25] & 0x02) !== 0;
      out.push(
        {
          id: 'srs_no_safing',
          label: 'Отсутствие страхующей функции',
          value: _yesNo(noSafing),
          numericValue: noSafing ? 1 : 0,
          status: noSafing ? 'warn' : 'ok',
          category: 'Статус и удары'
        },
        {
          id: 'srs_fault_reset_cnt',
          label: 'Перезагрузки счётчиков неисправностей',
          value: `${resetCnt}`,
          numericValue: resetCnt,
          category: 'Статус и удары'
        },
        {
          id: 'srs_pass_ab_state',
          label: 'Состояние ПБ пассажира',
          value: _onOff(!passAbDisabled),
          numericValue: passAbDisabled ? 0 : 1,
          status: passAbDisabled ? 'info' : 'ok',
          category: 'Статус и удары'
        }
      );
    }
  }

  const p89 = _extractKwpPayload(frames['2189'], 0x61, 0x89);
  if (p89 && p89.length >= 5) {
    const ignOk = p89[4] === 0;
    out.push({
      id: 'srs_ign_config',
      label: 'Конфигурация ключа зажигания',
      value: _yesNo(ignOk),
      numericValue: p89[4],
      category: 'Статус и удары'
    });
  }

  return out;
}

/** SRS Largus (K-Line `0x2C`, OpenDiag `ck.java`): `21C4`, `21C2`, `21C6` */
export function parseSrsLargus(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];

  const pc4 = _extractKwpPayload(frames['21C4'], 0x61, 0xc4);
  if (pc4 && pc4.length >= 9) {
    const circuits: ReadonlyArray<{ idx: number; id: string; label: string }> = [
      { idx: 6, id: 'srs_res_ab_pass', label: 'Сопротивление передней ПБ пассажира' },
      { idx: 8, id: 'srs_res_ab_drv', label: 'Сопротивление передней ПБ водителя' },
      { idx: 12, id: 'srs_res_side_pass', label: 'Сопротивление боковой ПБ пассажира' },
      { idx: 13, id: 'srs_res_side_drv', label: 'Сопротивление боковой ПБ водителя' },
      { idx: 19, id: 'srs_res_pretens_drv', label: 'Сопротивление преднатяжителя водителя' },
      { idx: 20, id: 'srs_res_pretens_pass', label: 'Сопротивление преднатяжителя пассажира' }
    ];
    for (const c of circuits) {
      if (pc4.length <= c.idx) continue;
      const ohm = _round2(pc4[c.idx] * 0.1);
      out.push({
        id: c.id,
        label: c.label,
        value: `${ohm.toFixed(2)} Ом`,
        numericValue: ohm,
        unit: 'Ом',
        status: _resStatus(ohm),
        category: 'Цепи пиропатронов'
      });
    }
  }

  const pc2 = _extractKwpPayload(frames['21C2'], 0x61, 0xc2);
  if (pc2 && pc2.length >= 6) {
    // Используем истинные битовые маски из ck.java C0[] (0x08 / 0x10 / 0x04 / 0x08)
    const ecuLocked = (pc2[2] & 0x08) !== 0;
    const passLocked = (pc2[3] & 0x10) !== 0;
    const passLamp = (pc2[3] & 0x04) !== 0;
    const faultLamp = (pc2[3] & 0x08) !== 0;
    const lockTypeCode = pc2[5];
    const lockTypeMap: Record<number, string> = {
      1: 'Состояние 1',
      3: 'Состояние 2',
      9: 'Состояние 3',
      11: 'Состояние 4',
      17: 'Состояние 5',
      19: 'Состояние 6',
      25: 'Состояние 7',
      27: 'Состояние 8',
      255: 'Неактивно'
    };
    out.push(
      {
        id: 'srs_ecu_locked',
        label: 'ЭБУ заблокирован сканером',
        value: _yesNo(ecuLocked),
        numericValue: ecuLocked ? 1 : 0,
        status: ecuLocked ? 'warn' : 'ok',
        category: 'Статус блока'
      },
      {
        id: 'srs_pass_ab_locked',
        label: 'Подушка пассажира заблокирована',
        value: _yesNo(passLocked),
        numericValue: passLocked ? 1 : 0,
        status: passLocked ? 'info' : 'ok',
        category: 'Статус блока'
      },
      {
        id: 'srs_pass_ab_lamp',
        label: 'Индикатор отключения ПБ пассажира',
        value: _yesNo(passLamp),
        numericValue: passLamp ? 1 : 0,
        category: 'Статус блока'
      },
      {
        id: 'srs_fault_lamp',
        label: 'Индикатор неисправности SRS',
        value: _yesNo(faultLamp),
        numericValue: faultLamp ? 1 : 0,
        status: faultLamp ? 'warn' : 'ok',
        category: 'Статус блока'
      },
      {
        id: 'srs_pass_lock_type',
        label: 'Тип блокировки ПБ пассажира',
        value: lockTypeMap[lockTypeCode] || 'Не определено',
        numericValue: lockTypeCode,
        category: 'Статус блока'
      }
    );
  }

  const pc6 = _extractKwpPayload(frames['21C6'], 0x61, 0xc6);
  if (pc6 && pc6.length >= 16) {
    const lockRes = pc6[15] * 10;
    out.push({
      id: 'srs_pass_lock_res',
      label: 'Сопротивление цепи блокировки ПБ пассажира',
      value: `${lockRes} Ом`,
      numericValue: lockRes,
      unit: 'Ом',
      category: 'Питание и цепи'
    });
    if (pc6.length >= 23) {
      const volt = _round1(pc6[22] * 0.1);
      out.push({
        id: 'voltage',
        label: 'Напряжение питания ЭБУ',
        value: `${volt.toFixed(1)} В`,
        numericValue: volt,
        unit: 'В',
        status: volt >= 11.0 && volt <= 15.2 ? 'ok' : 'warn',
        category: 'Питание и цепи'
      });
    }
  }

  return out;
}

/**
 * SRS Takata CAN (`7E5`/`7ED` Granta/Kalina 2/Priora 2 и `752`/`772` Vesta, OpenDiag `kr.java`):
 *  - базовые DID: `225910`, `225911`, `225914`, `225915`, `225916`, `225917` (×0.01 Ом), `22D100` (режим 0x5A), `22C957` (ремень)
 *  - расширенные DID Vesta: `22C953` (напряжение ×0.02433 В), `22C950..52`, `22C95B..5D`, `22C991` (циклы зажигания)
 */
export function parseSrsTakataCan(
  frames: Record<string, string>,
  rxId?: string
): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];
  const resDefs: ReadonlyArray<{ cmd: string; lo: number; id: string; label: string }> = [
    { cmd: '225910', lo: 0x10, id: 'srs_res_ab_drv', label: 'Сопротивление ПБ водителя' },
    { cmd: '225911', lo: 0x11, id: 'srs_res_ab_pass', label: 'Сопротивление ПБ пассажира' },
    { cmd: '225914', lo: 0x14, id: 'srs_res_pretens_drv', label: 'Сопротивление РБ водителя' },
    { cmd: '225915', lo: 0x15, id: 'srs_res_pretens_pass', label: 'Сопротивление РБ пассажира' },
    {
      cmd: '225916',
      lo: 0x16,
      id: 'srs_res_side_drv',
      label: 'Сопротивление боковой ПБ водителя'
    },
    {
      cmd: '225917',
      lo: 0x17,
      id: 'srs_res_side_pass',
      label: 'Сопротивление боковой ПБ пассажира'
    }
  ];
  for (const def of resDefs) {
    const p = _extractCanPayload(frames[def.cmd], '22', 0x62, 0x59, def.lo, rxId);
    if (p && p.length >= 5) {
      const ohm = _round2(_u16be(p, 3) * 0.01);
      out.push({
        id: def.id,
        label: def.label,
        value: `${ohm.toFixed(2)} Ом`,
        numericValue: ohm,
        unit: 'Ом',
        status: _resStatus(ohm),
        category: 'Цепи пиропатронов'
      });
    }
  }

  const pMode = _extractCanPayload(frames['22D100'], '22', 0x62, 0xd1, 0x00, rxId);
  if (pMode && pMode.length >= 4) {
    const isFactoryLocked = pMode[3] === 0x5a;
    out.push({
      id: 'srs_ecu_mode',
      label: 'Режим работы ЭБУ',
      value: isFactoryLocked ? 'Заводской режим / блокировка (0x5A)' : 'Нормальный режим',
      numericValue: pMode[3],
      status: isFactoryLocked ? 'warn' : 'ok',
      category: 'Статус блока'
    });
  }

  const pBelt = _extractCanPayload(frames['22C957'], '22', 0x62, 0xc9, 0x57, rxId);
  if (pBelt && pBelt.length >= 4) {
    const buckled = (pBelt[3] & 0x01) !== 0;
    out.push({
      id: 'srs_drv_buckle',
      label: 'Пряжка ремня водителя',
      value: buckled ? 'Пристёгнут' : 'Отстёгнут',
      numericValue: buckled ? 1 : 0,
      status: buckled ? 'ok' : 'info',
      category: 'Ремни и индикаторы'
    });
  }

  const pVolt = _extractCanPayload(frames['22C953'], '22', 0x62, 0xc9, 0x53, rxId);
  if (pVolt && pVolt.length >= 5) {
    const volt = _round2(_u16be(pVolt, 3) * 0.02433);
    out.push({
      id: 'voltage',
      label: 'Напряжение бортсети',
      value: `${volt.toFixed(2)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.0 && volt <= 15.2 ? 'ok' : 'warn',
      category: 'Питание и статус'
    });
  }

  const pDrvSw = _extractCanPayload(frames['22C950'], '22', 0x62, 0xc9, 0x50, rxId);
  if (pDrvSw && pDrvSw.length >= 4) {
    const buckled = (pDrvSw[3] & 0x01) !== 0;
    out.push({
      id: 'srs_drv_buckle_sw',
      label: 'Переключатель пряжки ремня водителя',
      value: buckled ? 'Пристёгнут' : 'Отстёгнут',
      numericValue: buckled ? 1 : 0,
      category: 'Ремни и индикаторы'
    });
  }

  const pPassSw = _extractCanPayload(frames['22C951'], '22', 0x62, 0xc9, 0x51, rxId);
  if (pPassSw && pPassSw.length >= 4) {
    const normal = (pPassSw[3] & 0x01) !== 0;
    out.push({
      id: 'srs_pass_buckle_sw',
      label: 'Переключатель пряжки пассажира (SBRS)',
      value: normal ? 'Норма' : 'Предупреждение',
      numericValue: normal ? 1 : 0,
      status: normal ? 'ok' : 'info',
      category: 'Ремни и индикаторы'
    });
  }

  const pPassOffSw = _extractCanPayload(frames['22C952'], '22', 0x62, 0xc9, 0x52, rxId);
  if (pPassOffSw && pPassOffSw.length >= 4) {
    const active = (pPassOffSw[3] & 0x01) !== 0;
    out.push({
      id: 'srs_pass_off_sw',
      label: 'Переключатель отключения ПБ пассажира',
      value: _onOff(active),
      numericValue: active ? 1 : 0,
      category: 'Ремни и индикаторы'
    });
  }

  const pLamp = _extractCanPayload(frames['22C95B'], '22', 0x62, 0xc9, 0x5b, rxId);
  if (pLamp && pLamp.length >= 4) {
    const code = pLamp[3] & 0x03;
    const lampMap: Record<number, string> = {
      0: 'Выкл',
      1: 'Вкл',
      2: 'Мигает',
      3: 'Неизвестно'
    };
    out.push({
      id: 'srs_warn_lamp',
      label: 'Индикатор неисправности SRS',
      value: lampMap[code] || `Код ${code}`,
      numericValue: code,
      status: code === 0 ? 'ok' : 'warn',
      category: 'Ремни и индикаторы'
    });
  }

  const pEvent = _extractCanPayload(frames['22C95C'], '22', 0x62, 0xc9, 0x5c, rxId);
  if (pEvent && pEvent.length >= 4) {
    const active = (pEvent[3] & 0x01) !== 0;
    out.push({
      id: 'srs_crash_event_sig',
      label: 'Сигнал сообщения о событии (удар)',
      value: _onOff(active),
      numericValue: active ? 1 : 0,
      status: active ? 'warn' : 'ok',
      category: 'Статус блока'
    });
  }

  const pPassLamp = _extractCanPayload(frames['22C95D'], '22', 0x62, 0xc9, 0x5d, rxId);
  if (pPassLamp && pPassLamp.length >= 4) {
    const active = (pPassLamp[3] & 0x01) !== 0;
    out.push({
      id: 'srs_pass_off_lamp',
      label: 'Индикатор отключения ПБ пассажира',
      value: _onOff(active),
      numericValue: active ? 1 : 0,
      category: 'Ремни и индикаторы'
    });
  }

  const pCycles = _extractCanPayload(frames['22C991'], '22', 0x62, 0xc9, 0x91, rxId);
  if (pCycles && pCycles.length >= 5) {
    const cycles = _u16be(pCycles, 3);
    out.push({
      id: 'srs_ign_cycles',
      label: 'Счётчик циклов зажигания',
      value: `${cycles}`,
      numericValue: cycles,
      category: 'Питание и статус'
    });
  }

  return out;
}

/** SRS XRay / Largus 2 CAN (`752`/`772`, OpenDiag `or.java`): `2104`, `2102`, `2106` */
export function parseSrsXrayLargus2Can(frames: Record<string, string>): VazBodyParamItem[] {
  const out: VazBodyParamItem[] = [];

  const p04 = _extractCanPayload(frames['2104'], '21', 0x61, 0x04, undefined, '772');
  if (p04 && p04.length >= 5) {
    const lines: ReadonlyArray<{ idx: number; id: string; label: string }> = [
      { idx: 4, id: 'srs_line_3', label: 'Сопротивление линии 3' },
      { idx: 6, id: 'srs_line_1', label: 'Сопротивление линии 1' },
      { idx: 10, id: 'srs_line_6', label: 'Сопротивление линии 6' },
      { idx: 11, id: 'srs_line_8', label: 'Сопротивление линии 8' },
      { idx: 12, id: 'srs_line_5', label: 'Сопротивление линии 5' },
      { idx: 13, id: 'srs_line_7', label: 'Сопротивление линии 7' },
      { idx: 16, id: 'srs_line_15', label: 'Сопротивление линии 15' },
      { idx: 17, id: 'srs_line_16', label: 'Сопротивление линии 16' },
      { idx: 30, id: 'srs_line_13', label: 'Сопротивление линии 13' },
      { idx: 31, id: 'srs_line_14', label: 'Сопротивление линии 14' }
    ];
    for (const line of lines) {
      if (p04.length <= line.idx) continue;
      const ohm = _round2(p04[line.idx] * 0.04);
      out.push({
        id: line.id,
        label: line.label,
        value: `${ohm.toFixed(2)} Ом`,
        numericValue: ohm,
        unit: 'Ом',
        status: _resStatus(ohm),
        category: 'Цепи пиропатронов'
      });
    }
  }

  const p02 = _extractCanPayload(frames['2102'], '21', 0x61, 0x02, undefined, '772');
  if (p02 && p02.length >= 4) {
    // Используем истинные битовые маски из or.java C0[]
    const ecuLocked = (p02[2] & 0x08) !== 0;
    const hasActiveDtc = (p02[2] & 0x01) !== 0;
    const hasStoredDtc = (p02[2] & 0x02) !== 0;
    const crashDetected = (p02[2] & 0x04) !== 0;
    const ecuReplace = (p02[3] & 0x02) !== 0;
    const faultLamp = (p02[3] & 0x08) !== 0;
    const passLamp = (p02[3] & 0x04) !== 0;
    const passLocked = (p02[3] & 0x10) !== 0;
    out.push(
      {
        id: 'srs_ecu_locked',
        label: 'Модуль заблокирован сканером',
        value: _yesNo(ecuLocked),
        numericValue: ecuLocked ? 1 : 0,
        status: ecuLocked ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_crash_detected',
        label: 'Обнаружен удар',
        value: _yesNo(crashDetected),
        numericValue: crashDetected ? 1 : 0,
        status: crashDetected ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_ecu_replace',
        label: 'Модуль подлежит замене',
        value: _yesNo(ecuReplace),
        numericValue: ecuReplace ? 1 : 0,
        status: ecuReplace ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_has_active_dtc',
        label: 'Активные коды неисправностей',
        value: _yesNo(hasActiveDtc),
        numericValue: hasActiveDtc ? 1 : 0,
        status: hasActiveDtc ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_has_stored_dtc',
        label: 'Сохранённые коды неисправностей',
        value: _yesNo(hasStoredDtc),
        numericValue: hasStoredDtc ? 1 : 0,
        category: 'Статус и удары'
      },
      {
        id: 'srs_fault_lamp',
        label: 'Управление лампой неисправности',
        value: _onOff(faultLamp),
        numericValue: faultLamp ? 1 : 0,
        status: faultLamp ? 'warn' : 'ok',
        category: 'Статус и удары'
      },
      {
        id: 'srs_pass_ab_lamp',
        label: 'Управление лампой ПБ пассажира',
        value: _onOff(passLamp),
        numericValue: passLamp ? 1 : 0,
        category: 'Статус и удары'
      },
      {
        id: 'srs_pass_ab_locked',
        label: 'Блокировка ПБ пассажира',
        value: _yesNo(passLocked),
        numericValue: passLocked ? 1 : 0,
        category: 'Статус и удары'
      }
    );

    if (p02.length >= 12) {
      const side = p02[11];
      out.push({
        id: 'srs_drive_side',
        label: 'Сторона рулевого управления',
        value: side === 0x5a ? 'Левый руль' : side === 0xa5 ? 'Правый руль' : 'Не определено',
        numericValue: side,
        category: 'Статус и удары'
      });
    }
    if (p02.length >= 14) {
      const pres = p02[13] & 0x30;
      out.push({
        id: 'srs_pass_present',
        label: 'Присутствие пассажира',
        value:
          pres === 0x10
            ? 'Открыто'
            : pres === 0x20
              ? 'Закрыто'
              : pres === 0x30
                ? 'Неисправность'
                : 'Не определено',
        numericValue: pres,
        status: pres === 0x30 ? 'warn' : 'neutral',
        category: 'Ремни и пассажир'
      });
    }
    if (p02.length >= 15) {
      const decodeBelt = (code: number): string =>
        code === 1 ? 'Открыто' : code === 2 ? 'Закрыто' : 'Отсутствует';
      const rl = p02[14] & 0x03;
      const rc = (p02[14] & 0x0c) >> 2;
      const rr = (p02[14] & 0x30) >> 4;
      out.push(
        {
          id: 'srs_belt_rl',
          label: 'Задний левый ремень',
          value: decodeBelt(rl),
          numericValue: rl,
          category: 'Ремни и пассажир'
        },
        {
          id: 'srs_belt_rc',
          label: 'Задний центральный ремень',
          value: decodeBelt(rc),
          numericValue: rc,
          category: 'Ремни и пассажир'
        },
        {
          id: 'srs_belt_rr',
          label: 'Задний правый ремень',
          value: decodeBelt(rr),
          numericValue: rr,
          category: 'Ремни и пассажир'
        }
      );
    }
  }

  const p06 = _extractCanPayload(frames['2106'], '21', 0x61, 0x06, undefined, '772');
  if (p06 && p06.length >= 10) {
    const volt = _round1(p06[9] * 0.1);
    out.push({
      id: 'voltage',
      label: 'Напряжение питания ЭБУ',
      value: `${volt.toFixed(1)} В`,
      numericValue: volt,
      unit: 'В',
      status: volt >= 11.0 && volt <= 15.2 ? 'ok' : 'warn',
      category: 'Питание и цепи'
    });
    if (p06.length >= 12) {
      out.push(
        {
          id: 'srs_belt_fl',
          label: 'Датчик переднего левого РБ',
          value: `${p06[10]}`,
          numericValue: p06[10],
          category: 'Ремни и пассажир'
        },
        {
          id: 'srs_belt_fr',
          label: 'Датчик переднего правого РБ',
          value: `${p06[11]}`,
          numericValue: p06[11],
          category: 'Ремни и пассажир'
        }
      );
    }
    if (p06.length >= 14) {
      const passRes = p06[12] * 25;
      const lockRes = p06[13] * 25;
      out.push(
        {
          id: 'srs_pass_sensor_res',
          label: 'Сопротивление датчика присутствия пассажира',
          value: `${passRes} Ом`,
          numericValue: passRes,
          unit: 'Ом',
          category: 'Питание и цепи'
        },
        {
          id: 'srs_pass_lock_res',
          label: 'Сопротивление цепи блокировки ПБ',
          value: `${lockRes} Ом`,
          numericValue: lockRes,
          unit: 'Ом',
          category: 'Питание и цепи'
        }
      );
    }
  }

  return out;
}
