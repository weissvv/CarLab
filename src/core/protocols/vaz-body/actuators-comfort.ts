/**
 * Каталоги исполнительных механизмов блоков комфорта (Климат / САУО и ЦБКЭ / Электропакет).
 */

import type { VazBodyActuatorAction } from './types';

function _makeCcsToggle(
  idHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `30${idHex}01`,
    onCmd: `30${idHex}0601`,
    offCmd: `30${idHex}0600`,
    releaseCmd: `30${idHex}00`,
    durationMs: 2000
  };
}

function _makeCcsFlap(
  idHex: string,
  dirHex: '01' | '02',
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `30${idHex}01`,
    onCmd: `30${idHex}06${dirHex}`,
    offCmd: `30${idHex}0600`,
    releaseCmd: `30${idHex}00`,
    durationMs: 1500
  };
}

export const CCS_KALINA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsToggle(
    '01',
    'climate_kalina_dtvs',
    'Вентилятор датчика ДТВС',
    'Проверка микровентилятора датчика температуры салона'
  ),
  _makeCcsFlap(
    '02',
    '01',
    'climate_kalina_mmp_plus',
    'Заслонка ММР (+ тепло)',
    'Перемещение моторедуктора заслонки в сторону тепла'
  ),
  _makeCcsFlap(
    '02',
    '02',
    'climate_kalina_mmp_minus',
    'Заслонка ММР (− холод)',
    'Перемещение моторедуктора заслонки в сторону холода'
  ),
  _makeCcsToggle(
    '03',
    'climate_kalina_fan_relay',
    'Реле вентилятора отопителя',
    'Кратковременное включение вентилятора отопителя'
  ),
  _makeCcsToggle(
    '04',
    'climate_kalina_ac_comp',
    'Муфта компрессора A/C',
    'Проверка включения компрессора кондиционера'
  )
]);

export const CCS_PRIORA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsToggle(
    '01',
    'climate_priora_dtvs',
    'Вентилятор датчика ДТВС',
    'Проверка микровентилятора ДТВС'
  ),
  _makeCcsFlap(
    '02',
    '01',
    'climate_priora_mmp_plus',
    'Заслонка ММР (+ тепло)',
    'Движение заслонки воздухосмещения (+)'
  ),
  _makeCcsFlap(
    '02',
    '02',
    'climate_priora_mmp_minus',
    'Заслонка ММР (− холод)',
    'Движение заслонки воздухосмещения (−)'
  ),
  _makeCcsFlap(
    '05',
    '01',
    'climate_priora_mbp_plus',
    'Заслонка МВР (+)',
    'Движение заслонки воздухораспределения (+)'
  ),
  _makeCcsFlap(
    '05',
    '02',
    'climate_priora_mbp_minus',
    'Заслонка МВР (−)',
    'Движение заслонки воздухораспределения (−)'
  ),
  _makeCcsToggle(
    '04',
    'climate_priora_ac_comp',
    'Компрессор кондиционера',
    'Проверка муфты кондиционера'
  )
]);

export const CCS_HALLA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  ...CCS_PRIORA_ACTUATORS,
  _makeCcsToggle(
    '06',
    'climate_halla_recirc',
    'Заслонка рециркуляции',
    'Переключение режима рециркуляции воздуха'
  ),
  {
    id: 'climate_halla_fan_speed_1',
    label: 'Вентилятор отопителя (1 скор.)',
    description: 'Включение 1-й скорости вентилятора (30 0A 06 02)',
    enterCmd: '300A01',
    onCmd: '300A0602',
    offCmd: '300A0600',
    releaseCmd: '300A00',
    durationMs: 2000
  },
  {
    id: 'climate_halla_fan_speed_2',
    label: 'Вентилятор отопителя (2 скор.)',
    description: 'Включение 2-й скорости вентилятора (30 0A 06 03)',
    enterCmd: '300A01',
    onCmd: '300A0603',
    offCmd: '300A0600',
    releaseCmd: '300A00',
    durationMs: 2000
  }
]);

export const BCM_PRIORA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'bcm_priora_lock_driver',
    label: 'Замок вод. двери (блок / разблок)',
    description: 'Проверка моторедуктора замка двери водителя (31 01 02)',
    onCmd: '31010200010000',
    offCmd: '31010200020000',
    durationMs: 1200
  },
  {
    id: 'bcm_priora_lock_pass',
    label: 'Замки пасс. дверей (блок / разблок)',
    description: 'Проверка моторедукторов пассажирских дверей (31 01 02)',
    onCmd: '31010200040000',
    offCmd: '31010200080000',
    durationMs: 1200
  },
  {
    id: 'bcm_priora_trunk',
    label: 'Замок багажника',
    description: 'Кратковременное срабатывание моторедуктора багажника',
    onCmd: '31010200100000',
    offCmd: '31010200000000',
    durationMs: 1000
  },
  {
    id: 'bcm_priora_win_fl_down',
    label: 'Стеклоподъёмник ПЛ (вниз)',
    description: 'Кратковременное опускание переднего левого стекла (0.8 с)',
    onCmd: '31010202000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fl_up',
    label: 'Стеклоподъёмник ПЛ (вверх)',
    description: 'Кратковременный подъём переднего левого стекла (0.8 с)',
    onCmd: '31010201000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fr_down',
    label: 'Стеклоподъёмник ПП (вниз)',
    description: 'Кратковременное опускание переднего правого стекла (0.8 с)',
    onCmd: '31010208000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fr_up',
    label: 'Стеклоподъёмник ПП (вверх)',
    description: 'Кратковременный подъём переднего правого стекла (0.8 с)',
    onCmd: '31010204000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rl_down',
    label: 'Стеклоподъёмник ЗЛ (вниз)',
    description: 'Кратковременное опускание заднего левого стекла (0.8 с)',
    onCmd: '31010220000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rl_up',
    label: 'Стеклоподъёмник ЗЛ (вверх)',
    description: 'Кратковременный подъём заднего левого стекла (0.8 с)',
    onCmd: '31010210000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rr_down',
    label: 'Стеклоподъёмник ЗП (вниз)',
    description: 'Кратковременное опускание заднего правого стекла (0.8 с)',
    onCmd: '31010280000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rr_up',
    label: 'Стеклоподъёмник ЗП (вверх)',
    description: 'Кратковременный подъём заднего правого стекла (0.8 с)',
    onCmd: '31010240000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_turn_left',
    label: 'Указатель поворота левый',
    description: 'Включение левых указателей поворота на 2 с (31 02 02 01)',
    onCmd: '31020201',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_turn_right',
    label: 'Указатель поворота правый',
    description: 'Включение правых указателей поворота на 2 с (31 02 02 02)',
    onCmd: '31020202',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_fog_front',
    label: 'Противотуманные фары (ПТФ)',
    description: 'Проверка реле передних ПТФ (31 02 02 04)',
    onCmd: '31020204',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_fog_rear',
    label: 'Задние противотуманные огни',
    description: 'Проверка задних ПТФ / габаритной группы (31 02 02 08)',
    onCmd: '31020208',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_dome_light',
    label: 'Плафон освещения салона',
    description: 'Проверка плафона салона (31 02 02 10)',
    onCmd: '31020210',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_mirror_heat',
    label: 'Обогрев зеркал',
    description: 'Проверка реле обогрева наружных зеркал (31 01 02 00 20 00 00)',
    onCmd: '31010200200000',
    offCmd: '31010200000000',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_siren',
    label: 'Сирена сигнализации',
    description: 'Кратковременная проверка штатной сирены ЦБКЭ (31 02 02 20)',
    onCmd: '31020220',
    offCmd: '3202',
    durationMs: 1000
  }
]);

function _makeVisteonFlapActuator(
  idHex: string,
  valHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `2F00${idHex}02`,
    onCmd: `2F00${idHex}03${valHex}`,
    releaseCmd: `2F00${idHex}00`,
    durationMs: 2000
  };
}

function _makeVisteonToggleActuator(
  idHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `2F00${idHex}02`,
    onCmd: `2F00${idHex}0601`,
    offCmd: `2F00${idHex}0600`,
    releaseCmd: `2F00${idHex}00`,
    durationMs: 2000
  };
}

/** ИМ Климат Visteon Lux CAN (`7E4`/`7EC`, UDS IOControl `2F 00 <ID>`) */
export const CCS_VISTEON_LUX_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeVisteonFlapActuator(
    '01',
    'E6',
    'visteon_lux_mix_warm',
    'Привод заслонки температуры (тепло)',
    'Кратковременный перевод заслонки подмешивания в тепло (~4.5 В, 2F 00 01 03 E6) с возвратом ЭБУ'
  ),
  _makeVisteonFlapActuator(
    '01',
    '1A',
    'visteon_lux_mix_cool',
    'Привод заслонки температуры (холод)',
    'Кратковременный перевод заслонки подмешивания в холод (~0.5 В, 2F 00 01 03 1A) с возвратом ЭБУ'
  ),
  _makeVisteonToggleActuator(
    '05',
    'visteon_lux_ac_comp',
    'Муфта компрессора A/C',
    'Кратковременное включение муфты компрессора A/C (2F 00 05 06 01) с автоотключением'
  )
]);

/** ИМ Климат Visteon SuperLux CAN (`7E4`/`7EC`, UDS IOControl `2F 00 <ID>`) */
export const CCS_VISTEON_SUPERLUX_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeVisteonFlapActuator(
    '01',
    'E6',
    'visteon_sl_mix_warm',
    'Привод заслонки температуры (тепло)',
    'Перемещение заслонки подмешивания в сторону тепла (~4.5 В, 2F 00 01 03 E6)'
  ),
  _makeVisteonFlapActuator(
    '01',
    '1A',
    'visteon_sl_mix_cool',
    'Привод заслонки температуры (холод)',
    'Перемещение заслонки подмешивания в сторону холода (~0.5 В, 2F 00 01 03 1A)'
  ),
  _makeVisteonFlapActuator(
    '02',
    'E6',
    'visteon_sl_dist_max',
    'Привод распределения потоков (поз. 1)',
    'Перемещение заслонки распределения потоков (~4.5 В, 2F 00 02 03 E6)'
  ),
  _makeVisteonFlapActuator(
    '02',
    '1A',
    'visteon_sl_dist_min',
    'Привод распределения потоков (поз. 2)',
    'Перемещение заслонки распределения потоков (~0.5 В, 2F 00 02 03 1A)'
  ),
  _makeVisteonFlapActuator(
    '03',
    'E6',
    'visteon_sl_intake_rec',
    'Привод рециркуляции (салон)',
    'Перевод заслонки забора воздуха в рециркуляцию (~4.5 В, 2F 00 03 03 E6) с возвратом ЭБУ'
  ),
  _makeVisteonFlapActuator(
    '03',
    '1A',
    'visteon_sl_intake_fresh',
    'Привод рециркуляции (приток)',
    'Перевод заслонки забора воздуха на приток (~0.5 В, 2F 00 03 03 1A) с возвратом ЭБУ'
  ),
  _makeVisteonToggleActuator(
    '04',
    'visteon_sl_ac_comp',
    'Муфта компрессора A/C',
    'Кратковременное включение компрессора кондиционера (2F 00 04 06 01) с автоотключением'
  ),
  {
    id: 'visteon_sl_blower_1',
    label: 'Вентилятор отопителя (ступень 1)',
    description: 'Включение 1-й скорости вентилятора отопителя (2F 00 05 03 02) с автовозвратом',
    enterCmd: '2F000502',
    onCmd: '2F00050302',
    offCmd: '2F00050300',
    releaseCmd: '2F000500',
    durationMs: 2000
  },
  {
    id: 'visteon_sl_blower_2',
    label: 'Вентилятор отопителя (ступень 2)',
    description: 'Включение 2-й скорости вентилятора отопителя (2F 00 05 03 03) с автовозвратом',
    enterCmd: '2F000502',
    onCmd: '2F00050303',
    offCmd: '2F00050300',
    releaseCmd: '2F000500',
    durationMs: 2000
  }
]);

function _makeCcsVestaActuator(
  idHex: string,
  id: string,
  label: string,
  description: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    enterCmd: `30${idHex}01`,
    onCmd: `30${idHex}0001`,
    offCmd: `30${idHex}0002`,
    releaseCmd: `30${idHex}11`,
    durationMs: 2000
  };
}

/** ИМ Климат-контроль Vesta CAN (`744`/`764`, IOControl `30 <ID>`) */
export const CCS_VESTA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsVestaActuator(
    '01',
    'ccs_vesta_dist',
    'Привод распределения потоков',
    'Проверка привода распределения потоков (Max → Min, 30 01) с возвратом управления ЭБУ (30 01 11)'
  ),
  _makeCcsVestaActuator(
    '03',
    'ccs_vesta_mixer',
    'Привод заслонки температуры',
    'Проверка заслонки смешивания воздуха (Холод → Тепло, 30 03) с возвратом управления ЭБУ'
  ),
  _makeCcsVestaActuator(
    '04',
    'ccs_vesta_recirc',
    'Привод заслонки рециркуляции',
    'Переключение заслонки рециркуляции (Снаружи → Рециркуляция, 30 04) с возвратом ЭБУ'
  ),
  _makeCcsVestaActuator(
    '17',
    'ccs_vesta_fan',
    'Выходной каскад вентилятора',
    'Кратковременная активация выходного каскада вентилятора (30 17) с автовыключением'
  ),
  _makeCcsVestaActuator(
    '1C',
    'ccs_vesta_panel_lamps',
    'Индикация блока управления климатом',
    'Проверка светодиодов/индикации передней панели климата (30 1C) с автоотключением'
  ),
  _makeCcsVestaActuator(
    '23',
    'ccs_vesta_relay',
    'Реле климатической установки',
    'Кратковременное срабатывание управляемого реле климатической установки (30 23)'
  ),
  _makeCcsVestaActuator(
    '28',
    'ccs_vesta_comp_valve',
    'Регулирующий клапан компрессора A/C',
    'Проверка управляющего клапана компрессора A/C (30 28) с автоотключением и возвратом ЭБУ'
  )
]);

function _makeBcmGrantaCanActuator(
  idHex: string,
  id: string,
  label: string,
  description: string,
  durationMs = 2000
): VazBodyActuatorAction {
  return {
    id,
    label,
    description,
    onCmd: `2F00${idHex}0601`,
    offCmd: `2F00${idHex}0600`,
    releaseCmd: '2F000000',
    durationMs
  };
}

/**
 * ИМ ЦБКЭ CAN Granta / Priora 2 (`7E7`/`7EF`, UDS IOControl `2F 00 <ID>`).
 * Каждый тест автоматически отключается по таймеру `durationMs` (`2F 00 <ID> 06 00`)
 * и возвращает управление ЭБУ командой `2F 00 00 00` в блоке `finally`.
 */
export const BCM_GRANTA_CAN_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeBcmGrantaCanActuator(
    '09',
    'bcm_can_wipers',
    'Стеклоочистители (включение)',
    'Кратковременное включение стеклоочистителей (2F 00 09 06 01) с автоотключением',
    1500
  ),
  _makeBcmGrantaCanActuator(
    '0A',
    'bcm_can_wipers_speed',
    'Скорость стеклоочистителей',
    'Переключение повышенной скорости стеклоочистителей (2F 00 0A 06 01) с автовозвратом',
    1500
  ),
  _makeBcmGrantaCanActuator(
    '11',
    'bcm_can_windshield_heat',
    'Обогрев ветрового стекла',
    'Кратковременное включение реле обогрева лобового стекла (2F 00 11 06 01)',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '12',
    'bcm_can_rear_heat',
    'Обогрев заднего стекла',
    'Кратковременное включение реле обогрева заднего стекла и зеркал (2F 00 12 06 01)',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '13',
    'bcm_can_turn_left',
    'Указатель поворота левый',
    'Включение левых указателей поворота на 2 с (2F 00 13 06 01) с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '14',
    'bcm_can_turn_right',
    'Указатель поворота правый',
    'Включение правых указателей поворота на 2 с (2F 00 14 06 01) с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '15',
    'bcm_can_hazard',
    'Аварийная сигнализация',
    'Включение аварийной сигнализации на 2 с (2F 00 15 06 01) с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '16',
    'bcm_can_trunk',
    'Открывание багажника',
    'Кратковременное срабатывание привода замка багажника (2F 00 16 06 01)',
    1000
  ),
  _makeBcmGrantaCanActuator(
    '17',
    'bcm_can_unlock_driver',
    'Разблокировка двери водителя',
    'Кратковременная подача импульса разблокировки замка двери водителя (2F 00 17 06 01)',
    1000
  )
]);

export const BCM_KALINA_NORMA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'bcm_kalina_siren',
    label: 'Охранная сирена (вкл / выкл)',
    description: 'Проверка конфигурации / срабатывания сирены (3B 31 0F / F0)',
    preCmd: '3E',
    onCmd: '3B310F',
    offCmd: '3B31F0',
    durationMs: 1200
  },
  {
    id: 'bcm_kalina_unlock_doors',
    label: 'Разблокировка дверей',
    description: 'Режим разблокировки дверей (3B 36 0F / F0)',
    preCmd: '3E',
    onCmd: '3B360F',
    offCmd: '3B36F0',
    durationMs: 1200
  },
  {
    id: 'bcm_kalina_relock_doors',
    label: 'Возврат в заблокированное состояние',
    description: 'Режим автовозврата блокировки дверей (3B 37 0F / F0)',
    preCmd: '3E',
    onCmd: '3B370F',
    offCmd: '3B37F0',
    durationMs: 1200
  }
]);
