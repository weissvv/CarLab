/**
 * Каталоги исполнительных механизмов блоков шасси (АБС / ESP).
 */

import type { VazBodyActuatorAction } from './types';

// ---------- Каталоги ИМ кузовных блоков (KWP2000 IOControl / RoutineControl) ----------

export const ABS_B80_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  {
    id: 'abs80_valve_fl',
    label: 'Клапаны переднего левого колеса',
    description: 'Проверка клапанов давления переднего левого колеса',
    onCmd: '31032001',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_valve_fr',
    label: 'Клапаны переднего правого колеса',
    description: 'Проверка клапанов давления переднего правого колеса',
    onCmd: '31032002',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_valve_rl',
    label: 'Клапаны заднего левого колеса',
    description: 'Проверка клапанов давления заднего левого колеса',
    onCmd: '31032003',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_valve_rr',
    label: 'Клапаны заднего правого колеса',
    description: 'Проверка клапанов давления заднего правого колеса',
    onCmd: '31032004',
    offCmd: '320380',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_sensors_pwr',
    label: 'Питание датчиков колёс',
    description: 'Проверка питания датчиков скорости колёс',
    onCmd: '300400FF',
    offCmd: '30040105',
    durationMs: 1500,
    requiresDoubleParkingWarning: true
  },
  {
    id: 'abs80_pump',
    label: 'Электродвигатель насоса АБС',
    description: 'Кратковременный запуск насоса гидроблока АБС',
    onCmd: '308000FFFFFA01F41601F401F4',
    offCmd: '308001FFFF0501F41601F401F4',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  }
]);

function _makeAbs81Actuator(idHex: string, id: string, label: string): VazBodyActuatorAction {
  return {
    id,
    label,
    description: 'Кратковременная проверка элемента системы АБС',
    preCmd: '31FBFF',
    onCmd: `31FB0600FFFF00${idHex}000000000064000000${idHex}00000000`,
    offCmd: `31FB0600000000${idHex}000000000064000000${idHex}00000000`,
    releaseCmd: '31FBFF',
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

export const ABS_B81_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbs81Actuator('02', 'abs81_lamp_abs', 'Лампа неисправности АБС'),
  _makeAbs81Actuator('0E', 'abs81_lamp_ebd', 'Лампа тормозной системы'),
  _makeAbs81Actuator('22', 'abs81_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbs81Actuator('30', 'abs81_fl_in', 'Впускной клапан (переднее левое колесо)'),
  _makeAbs81Actuator('32', 'abs81_fl_out', 'Выпускной клапан (переднее левое колесо)'),
  _makeAbs81Actuator('34', 'abs81_fr_in', 'Впускной клапан (переднее правое колесо)'),
  _makeAbs81Actuator('36', 'abs81_fr_out', 'Выпускной клапан (переднее правое колесо)'),
  _makeAbs81Actuator('38', 'abs81_rr_in', 'Впускной клапан (заднее правое колесо)'),
  _makeAbs81Actuator('3A', 'abs81_rr_out', 'Выпускной клапан (заднее правое колесо)'),
  _makeAbs81Actuator('3C', 'abs81_rl_in', 'Впускной клапан (заднее левое колесо)'),
  _makeAbs81Actuator('3E', 'abs81_rl_out', 'Выпускной клапан (заднее левое колесо)')
]);

function _makeAbs90Actuator(
  idHex: string,
  durHex: string,
  id: string,
  label: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description: 'Кратковременная проверка элемента системы АБС',
    onCmd: `31FB0600FFFF00${idHex}00000000${durHex}0000000000000000`,
    offCmd: `31FB0600000000${idHex}00000000${durHex}0000000000000000`,
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

export const ABS_B90_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbs90Actuator('02', '0400', 'abs90_lamp_abs', 'Лампа неисправности АБС'),
  _makeAbs90Actuator('0E', '0400', 'abs90_lamp_ebd', 'Лампа тормозной системы'),
  _makeAbs90Actuator('22', '0400', 'abs90_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbs90Actuator('30', '0064', 'abs90_fl_in', 'Впускной клапан (переднее левое колесо)'),
  _makeAbs90Actuator('32', '0064', 'abs90_fl_out', 'Выпускной клапан (переднее левое колесо)'),
  _makeAbs90Actuator('34', '0064', 'abs90_fr_in', 'Впускной клапан (переднее правое колесо)'),
  _makeAbs90Actuator('36', '0064', 'abs90_fr_out', 'Выпускной клапан (переднее правое колесо)'),
  _makeAbs90Actuator('38', '0064', 'abs90_rr_in', 'Впускной клапан (заднее правое колесо)'),
  _makeAbs90Actuator('3A', '0064', 'abs90_rr_out', 'Выпускной клапан (заднее правое колесо)'),
  _makeAbs90Actuator('3C', '0064', 'abs90_rl_in', 'Впускной клапан (заднее левое колесо)'),
  _makeAbs90Actuator('3E', '0064', 'abs90_rl_out', 'Выпускной клапан (заднее левое колесо)')
]);

/**
 * ИМ АБС Bosch 9.0 / 9.1 CAN (`7E3`/`7EB`)
 * (UDS RoutineControl `31 01 F0 04` для Bosch 9.0 CAN; для части 9.1 CAN УАЗ используется `31 01 02 04`).
 */
function _makeAbs90CanActuator(
  idHex: string,
  durHex: string,
  id: string,
  label: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description: 'Кратковременная проверка элемента системы АБС/ESP',
    onCmd: `3101F004FFFF00${idHex}00000000${durHex}0000000000000000`,
    offCmd: `3101F004000000${idHex}00000000${durHex}0000000000000000`,
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

export const ABS_B90_CAN_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbs90CanActuator('02', '0400', 'abs90c_lamp_abs', 'Лампа неисправности АБС'),
  _makeAbs90CanActuator('03', '0400', 'abs90c_lamp_ebd', 'Лампа тормозной системы'),
  _makeAbs90CanActuator('22', '0400', 'abs90c_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbs90CanActuator('30', '0064', 'abs90c_fl_in', 'Впускной клапан (переднее левое колесо)'),
  _makeAbs90CanActuator('32', '0064', 'abs90c_fl_out', 'Выпускной клапан (переднее левое колесо)'),
  _makeAbs90CanActuator('34', '0064', 'abs90c_fr_in', 'Впускной клапан (переднее правое колесо)'),
  _makeAbs90CanActuator('36', '0064', 'abs90c_fr_out', 'Выпускной клапан (переднее правое колесо)'),
  _makeAbs90CanActuator('38', '0064', 'abs90c_rr_in', 'Впускной клапан (заднее правое колесо)'),
  _makeAbs90CanActuator('3A', '0064', 'abs90c_rr_out', 'Выпускной клапан (заднее правое колесо)'),
  _makeAbs90CanActuator('3C', '0064', 'abs90c_rl_in', 'Впускной клапан (заднее левое колесо)'),
  _makeAbs90CanActuator('3E', '0064', 'abs90c_rl_out', 'Выпускной клапан (заднее левое колесо)'),
  _makeAbs90CanActuator('4E', '0064', 'abs90c_usv1', 'Переключающий клапан тормозного контура 1'),
  _makeAbs90CanActuator('50', '0064', 'abs90c_usv2', 'Переключающий клапан тормозного контура 2'),
  _makeAbs90CanActuator('52', '0064', 'abs90c_hsv1', 'Клапан подкачки тормозного контура 1'),
  _makeAbs90CanActuator('54', '0064', 'abs90c_hsv2', 'Клапан подкачки тормозного контура 2')
]);

/**
 * ИМ АБС/ESP Vesta / XRay / Largus 2 (`740`/`760`) по UDS/KWP IOControl
 * (шаблон `30 <on/off> 00 <ID> 00000000 <dur> 0000000000000000`).
 * Примечание: поддержка конкретных команд ИМ зависит от ревизии прошивки блока Bosch 9.0V.
 */
function _makeAbsEspVestaActuator(
  idHex: string,
  durHex: string,
  onVal: string,
  offVal: string,
  id: string,
  label: string
): VazBodyActuatorAction {
  return {
    id,
    label,
    description: 'Кратковременная проверка элемента системы АБС/ESP',
    onCmd: `30${onVal}00${idHex}00000000${durHex}0000000000000000`,
    offCmd: `30${offVal}00${idHex}00000000${durHex}0000000000000000`,
    durationMs: 1200,
    requiresDoubleParkingWarning: true
  };
}

export const ABS_ESP_VESTA_ACTUATORS: readonly VazBodyActuatorAction[] = Object.freeze([
  _makeAbsEspVestaActuator('03', '01', '00', '11', 'abs90v_lamp_abs', 'Лампа неисправности АБС'),
  _makeAbsEspVestaActuator('05', '01', '00', '11', 'abs90v_lamp_ebd', 'Лампа тормозной системы'),
  _makeAbsEspVestaActuator('01', '01', 'FFFF', '0000', 'abs90v_pump_relay', 'Реле гидронасоса АБС'),
  _makeAbsEspVestaActuator(
    '30',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fl_in',
    'Впускной клапан (переднее левое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '32',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fl_out',
    'Выпускной клапан (переднее левое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '34',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fr_in',
    'Впускной клапан (переднее правое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '36',
    '0064',
    'FFFF',
    '0000',
    'abs90v_fr_out',
    'Выпускной клапан (переднее правое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '38',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rr_in',
    'Впускной клапан (заднее правое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '3A',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rr_out',
    'Выпускной клапан (заднее правое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '3C',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rl_in',
    'Впускной клапан (заднее левое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '3E',
    '0064',
    'FFFF',
    '0000',
    'abs90v_rl_out',
    'Выпускной клапан (заднее левое колесо)'
  ),
  _makeAbsEspVestaActuator(
    '4E',
    '0064',
    'FFFF',
    '0000',
    'abs90v_usv1',
    'Переключающий клапан тормозного контура 1'
  ),
  _makeAbsEspVestaActuator(
    '50',
    '0064',
    'FFFF',
    '0000',
    'abs90v_usv2',
    'Переключающий клапан тормозного контура 2'
  ),
  _makeAbsEspVestaActuator(
    '52',
    '0064',
    'FFFF',
    '0000',
    'abs90v_hsv1',
    'Клапан подкачки тормозного контура 1'
  ),
  _makeAbsEspVestaActuator(
    '54',
    '0064',
    'FFFF',
    '0000',
    'abs90v_hsv2',
    'Клапан подкачки тормозного контура 2'
  )
]);
