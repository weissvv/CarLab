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
    'Вентилятор датчика температуры салона',
    'Проверка микровентилятора датчика температуры в салоне'
  ),
  _makeCcsFlap(
    '02',
    '01',
    'climate_kalina_mmp_plus',
    'Заслонка температуры (теплее)',
    'Перемещение заслонки печки в сторону тепла'
  ),
  _makeCcsFlap(
    '02',
    '02',
    'climate_kalina_mmp_minus',
    'Заслонка температуры (холоднее)',
    'Перемещение заслонки печки в сторону холода'
  ),
  _makeCcsToggle(
    '03',
    'climate_kalina_fan_relay',
    'Реле вентилятора печки',
    'Кратковременное включение вентилятора отопителя'
  ),
  _makeCcsToggle(
    '04',
    'climate_kalina_ac_comp',
    'Компрессор кондиционера',
    'Проверка включения муфты кондиционера'
  )
]);

export const CCS_PRIORA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeCcsToggle(
    '01',
    'climate_priora_dtvs',
    'Вентилятор датчика температуры салона',
    'Проверка микровентилятора датчика температуры в салоне'
  ),
  _makeCcsFlap(
    '02',
    '01',
    'climate_priora_mmp_plus',
    'Заслонка температуры (теплее)',
    'Перемещение заслонки смешивания воздуха в сторону тепла'
  ),
  _makeCcsFlap(
    '02',
    '02',
    'climate_priora_mmp_minus',
    'Заслонка температуры (холоднее)',
    'Перемещение заслонки смешивания воздуха в сторону холода'
  ),
  _makeCcsFlap(
    '05',
    '01',
    'climate_priora_mbp_plus',
    'Заслонка направления обдува (+)',
    'Перемещение заслонки распределения потоков воздуха'
  ),
  _makeCcsFlap(
    '05',
    '02',
    'climate_priora_mbp_minus',
    'Заслонка направления обдува (−)',
    'Перемещение заслонки распределения потоков в обратную сторону'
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
    label: 'Вентилятор печки (1-я скорость)',
    description: 'Кратковременное включение 1-й скорости вентилятора',
    enterCmd: '300A01',
    onCmd: '300A0602',
    offCmd: '300A0600',
    releaseCmd: '300A00',
    durationMs: 2000
  },
  {
    id: 'climate_halla_fan_speed_2',
    label: 'Вентилятор печки (2-я скорость)',
    description: 'Кратковременное включение 2-й скорости вентилятора',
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
    label: 'Замок двери водителя (закрыть / открыть)',
    description: 'Проверка привода замка водительской двери',
    onCmd: '31010200010000',
    offCmd: '31010200020000',
    durationMs: 1200
  },
  {
    id: 'bcm_priora_lock_pass',
    label: 'Замки пассажирских дверей (закрыть / открыть)',
    description: 'Проверка приводов замков пассажирских дверей',
    onCmd: '31010200040000',
    offCmd: '31010200080000',
    durationMs: 1200
  },
  {
    id: 'bcm_priora_trunk',
    label: 'Замок багажника',
    description: 'Кратковременное срабатывание привода замка багажника',
    onCmd: '31010200100000',
    offCmd: '31010200000000',
    durationMs: 1000
  },
  {
    id: 'bcm_priora_win_fl_down',
    label: 'Переднее левое стекло (вниз)',
    description: 'Кратковременное опускание переднего левого стекла (0.8 с)',
    onCmd: '31010202000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fl_up',
    label: 'Переднее левое стекло (вверх)',
    description: 'Кратковременный подъём переднего левого стекла (0.8 с)',
    onCmd: '31010201000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fr_down',
    label: 'Переднее правое стекло (вниз)',
    description: 'Кратковременное опускание переднего правого стекла (0.8 с)',
    onCmd: '31010208000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_fr_up',
    label: 'Переднее правое стекло (вверх)',
    description: 'Кратковременный подъём переднего правого стекла (0.8 с)',
    onCmd: '31010204000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rl_down',
    label: 'Заднее левое стекло (вниз)',
    description: 'Кратковременное опускание заднего левого стекла (0.8 с)',
    onCmd: '31010220000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rl_up',
    label: 'Заднее левое стекло (вверх)',
    description: 'Кратковременный подъём заднего левого стекла (0.8 с)',
    onCmd: '31010210000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rr_down',
    label: 'Заднее правое стекло (вниз)',
    description: 'Кратковременное опускание заднего правого стекла (0.8 с)',
    onCmd: '31010280000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_win_rr_up',
    label: 'Заднее правое стекло (вверх)',
    description: 'Кратковременный подъём заднего правого стекла (0.8 с)',
    onCmd: '31010240000000',
    offCmd: '3201',
    durationMs: 800
  },
  {
    id: 'bcm_priora_turn_left',
    label: 'Левый поворотник',
    description: 'Включение левых указателей поворота на 2 с',
    onCmd: '31020201',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_turn_right',
    label: 'Правый поворотник',
    description: 'Включение правых указателей поворота на 2 с',
    onCmd: '31020202',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_fog_front',
    label: 'Передние противотуманные фары',
    description: 'Проверка реле передних противотуманных фар',
    onCmd: '31020204',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_fog_rear',
    label: 'Задние противотуманные фонари',
    description: 'Проверка задних противотуманных фонарей и габаритов',
    onCmd: '31020208',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_dome_light',
    label: 'Плафон освещения салона',
    description: 'Кратковременное включение света в салоне',
    onCmd: '31020210',
    offCmd: '3202',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_mirror_heat',
    label: 'Обогрев зеркал',
    description: 'Проверка реле обогрева боковых зеркал',
    onCmd: '31010200200000',
    offCmd: '31010200000000',
    durationMs: 2000
  },
  {
    id: 'bcm_priora_siren',
    label: 'Сирена сигнализации',
    description: 'Кратковременный звуковой сигнал штатной сирены',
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
    'Заслонка температуры (теплее)',
    'Кратковременный перевод заслонки печки в сторону тепла с автовозвратом'
  ),
  _makeVisteonFlapActuator(
    '01',
    '1A',
    'visteon_lux_mix_cool',
    'Заслонка температуры (холоднее)',
    'Кратковременный перевод заслонки печки в сторону холода с автовозвратом'
  ),
  _makeVisteonToggleActuator(
    '05',
    'visteon_lux_ac_comp',
    'Компрессор кондиционера',
    'Кратковременное включение муфты кондиционера с автоотключением'
  )
]);

/** ИМ Климат Visteon SuperLux CAN (`7E4`/`7EC`, UDS IOControl `2F 00 <ID>`) */
export const CCS_VISTEON_SUPERLUX_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeVisteonFlapActuator(
    '01',
    'E6',
    'visteon_sl_mix_warm',
    'Заслонка температуры (теплее)',
    'Перемещение заслонки смешивания воздуха в сторону тепла'
  ),
  _makeVisteonFlapActuator(
    '01',
    '1A',
    'visteon_sl_mix_cool',
    'Заслонка температуры (холоднее)',
    'Перемещение заслонки смешивания воздуха в сторону холода'
  ),
  _makeVisteonFlapActuator(
    '02',
    'E6',
    'visteon_sl_dist_max',
    'Заслонка направления обдува (положение 1)',
    'Перемещение заслонки распределения потоков воздуха'
  ),
  _makeVisteonFlapActuator(
    '02',
    '1A',
    'visteon_sl_dist_min',
    'Заслонка направления обдува (положение 2)',
    'Перемещение заслонки распределения потоков в другое крайнее положение'
  ),
  _makeVisteonFlapActuator(
    '03',
    'E6',
    'visteon_sl_intake_rec',
    'Заслонка рециркуляции (воздух из салона)',
    'Перевод забора воздуха в режим рециркуляции с автовозвратом'
  ),
  _makeVisteonFlapActuator(
    '03',
    '1A',
    'visteon_sl_intake_fresh',
    'Заслонка рециркуляции (воздух с улицы)',
    'Перевод забора воздуха на приток с улицы с автовозвратом'
  ),
  _makeVisteonToggleActuator(
    '04',
    'visteon_sl_ac_comp',
    'Компрессор кондиционера',
    'Кратковременное включение кондиционера с автоотключением'
  ),
  {
    id: 'visteon_sl_blower_1',
    label: 'Вентилятор печки (1-я скорость)',
    description: 'Кратковременное включение 1-й скорости вентилятора с автовозвратом',
    enterCmd: '2F000502',
    onCmd: '2F00050302',
    offCmd: '2F00050300',
    releaseCmd: '2F000500',
    durationMs: 2000
  },
  {
    id: 'visteon_sl_blower_2',
    label: 'Вентилятор печки (2-я скорость)',
    description: 'Кратковременное включение 2-й скорости вентилятора с автовозвратом',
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
    'Заслонка направления обдува',
    'Проверка привода распределения потоков воздуха с автовозвратом'
  ),
  _makeCcsVestaActuator(
    '03',
    'ccs_vesta_mixer',
    'Заслонка температуры',
    'Проверка заслонки смешивания воздуха (холод ↔ тепло) с автовозвратом'
  ),
  _makeCcsVestaActuator(
    '04',
    'ccs_vesta_recirc',
    'Заслонка рециркуляции',
    'Переключение забора воздуха (улица ↔ салон) с автовозвратом'
  ),
  _makeCcsVestaActuator(
    '17',
    'ccs_vesta_fan',
    'Вентилятор печки',
    'Кратковременный запуск вентилятора отопителя с автовыключением'
  ),
  _makeCcsVestaActuator(
    '1C',
    'ccs_vesta_panel_lamps',
    'Подсветка панели климата',
    'Проверка индикаторов на передней панели климат-контроля'
  ),
  _makeCcsVestaActuator(
    '23',
    'ccs_vesta_relay',
    'Реле климат-контроля',
    'Кратковременное срабатывание управляемого реле климата'
  ),
  _makeCcsVestaActuator(
    '28',
    'ccs_vesta_comp_valve',
    'Клапан компрессора кондиционера',
    'Проверка управляющего клапана кондиционера с автоотключением'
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
    'Стеклоочистители',
    'Кратковременное включение дворников с автоотключением',
    1500
  ),
  _makeBcmGrantaCanActuator(
    '0A',
    'bcm_can_wipers_speed',
    'Повышенная скорость дворников',
    'Кратковременное включение быстрой скорости стеклоочистителей',
    1500
  ),
  _makeBcmGrantaCanActuator(
    '11',
    'bcm_can_windshield_heat',
    'Обогрев лобового стекла',
    'Кратковременное включение реле обогрева лобового стекла',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '12',
    'bcm_can_rear_heat',
    'Обогрев заднего стекла и зеркал',
    'Кратковременное включение реле обогрева заднего стекла и зеркал',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '13',
    'bcm_can_turn_left',
    'Левый поворотник',
    'Включение левых указателей поворота на 2 с',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '14',
    'bcm_can_turn_right',
    'Правый поворотник',
    'Включение правых указателей поворота на 2 с',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '15',
    'bcm_can_hazard',
    'Аварийная сигнализация',
    'Включение аварийки на 2 с с автоотключением',
    2000
  ),
  _makeBcmGrantaCanActuator(
    '16',
    'bcm_can_trunk',
    'Открытие багажника',
    'Кратковременное срабатывание привода замка багажника',
    1000
  ),
  _makeBcmGrantaCanActuator(
    '17',
    'bcm_can_unlock_driver',
    'Отпирание двери водителя',
    'Кратковременный импульс открытия замка водительской двери',
    1000
  )
]);

export const BCM_KALINA_NORMA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'bcm_kalina_siren',
    label: 'Охранная сирена (вкл / выкл)',
    description: 'Проверка срабатывания штатной охранной сирены',
    preCmd: '3E',
    onCmd: '3B310F',
    offCmd: '3B31F0',
    durationMs: 1200
  },
  {
    id: 'bcm_kalina_unlock_doors',
    label: 'Отпирание дверей',
    description: 'Проверка режима разблокировки центрального замка',
    preCmd: '3E',
    onCmd: '3B360F',
    offCmd: '3B36F0',
    durationMs: 1200
  },
  {
    id: 'bcm_kalina_relock_doors',
    label: 'Автовозврат блокировки дверей',
    description: 'Проверка режима автоматического запирания дверей',
    preCmd: '3E',
    onCmd: '3B370F',
    offCmd: '3B37F0',
    durationMs: 1200
  }
]);
