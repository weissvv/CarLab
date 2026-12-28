/**
 * Типы, таблицы UDS PID/DID и карты исполнительных механизмов CAN 11-bit ЭБУ ВАЗ (М74 / М75 / М86 / ME17.9.7).
 */

import type {
  ActuatorDef,
  CustomPidDef,
  EcuDetectedMeta,
  TelemetryData,
  UdsEcuTarget
} from '../../types';

export type VazCanResetResult = 'ok' | 'uncertain' | 'failed';
export type VazCanIoControlPrefix = '2F00' | '2FA8' | '30';

/** Стандартные поля из `22 00 01`, скрытые в базовой группе `m73`. */
export const VAZ_CAN_NATIVE_EXTRA_SENSOR_IDS: readonly string[] = Object.freeze([
  'mapKpa',
  'baroKpa',
  'boostKpa',
  'stft',
  'ltft'
]);

const CNG_FUEL_MODE_VALUE_MAP = Object.freeze({
  '0': 'Бензин',
  '1': 'Газ'
});

const CNG_VALVE_STATE_VALUE_MAP = Object.freeze({
  '0': 'Закрыт',
  '1': 'Открыт'
});

const ME17_GEAR_VALUE_MAP = Object.freeze({
  '0': 'Нейтр.',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6'
});

const ME17_TRANSFER_CASE_VALUE_MAP = Object.freeze({
  '0': '4×2 High',
  '1': '4×4 High',
  '2': '4×4 Low',
  '3': 'Не исп.',
  '4': 'Неисправность'
});

/** Пользовательские параметры из основного кадра `22 00 01` / `21 01` (М74 / М75 / М86 / ME17.9.7). */
export const VAZ_CAN_220001_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'pedalPos',
    title: 'Положение педали газа',
    shortTitle: 'Педаль газа',
    cmd: '220001',
    unit: '%',
    decimals: 1
  },
  {
    id: 'throttleAirLeak',
    title: 'Утечка воздуха через дроссель',
    shortTitle: 'Утечка ДЗ',
    cmd: '220001',
    unit: 'кг/ч',
    decimals: 1
  },
  {
    id: 'o2RegI',
    title: 'I-часть регулирования по ДК',
    shortTitle: 'I-часть ДК',
    cmd: '220001',
    unit: '',
    decimals: 3
  },
  {
    id: 'catAgingFactor',
    title: 'Фактор старения нейтрализатора',
    shortTitle: 'Стар. кат.',
    cmd: '220001',
    unit: '',
    decimals: 3
  },
  {
    id: 'purgeFuelConc',
    title: 'Концентрация топлива в адсорбере',
    shortTitle: 'Конц. адс.',
    cmd: '220001',
    unit: '',
    decimals: 3
  }
]);

/** Неравномерность вращения по цилиндрам из кадра `22 00 02`. */
export const VAZ_CAN_220002_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'roughCyl1',
    title: 'Неравномерность работы цилиндра 1',
    shortTitle: 'Цилиндр 1',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl2',
    title: 'Неравномерность работы цилиндра 2',
    shortTitle: 'Цилиндр 2',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl3',
    title: 'Неравномерность работы цилиндра 3',
    shortTitle: 'Цилиндр 3',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  },
  {
    id: 'roughCyl4',
    title: 'Неравномерность работы цилиндра 4',
    shortTitle: 'Цилиндр 4',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  }
]);

/** Референсный канал неравномерности УАЗ ME17.9.71 CAN из кадра `22 00 02` (`p[17..18]`). */
export const VAZ_CAN_220002_UAZ_ME17_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'roughRef',
    title: 'Общая неравномерность вращения',
    shortTitle: 'Неравн. общ.',
    cmd: '220002',
    unit: 'рад/с²',
    decimals: 3
  }
]);

/** Параметры детонации и поцилиндровых отскоков УОЗ из кадра `22 00 07` (без дублей `egasCh1..4`). */
export const VAZ_CAN_220007_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'knockLevelCyl1',
    title: 'Сигнал детонации (цилиндр 1)',
    shortTitle: 'Детон. ц1',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockLevelCyl2',
    title: 'Сигнал детонации (цилиндр 2)',
    shortTitle: 'Детон. ц2',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockLevelCyl3',
    title: 'Сигнал детонации (цилиндр 3)',
    shortTitle: 'Детон. ц3',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockLevelCyl4',
    title: 'Сигнал детонации (цилиндр 4)',
    shortTitle: 'Детон. ц4',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'knockNoiseAvg',
    title: 'Фоновый шум детонации',
    shortTitle: 'Шум детон.',
    cmd: '220007',
    unit: 'В',
    decimals: 3
  },
  {
    id: 'sparkRetardCyl1',
    title: 'Сдвиг зажигания (цилиндр 1)',
    shortTitle: 'Сдвиг ц1',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'sparkRetardCyl2',
    title: 'Сдвиг зажигания (цилиндр 2)',
    shortTitle: 'Сдвиг ц2',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'sparkRetardCyl3',
    title: 'Сдвиг зажигания (цилиндр 3)',
    shortTitle: 'Сдвиг ц3',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'sparkRetardCyl4',
    title: 'Сдвиг зажигания (цилиндр 4)',
    shortTitle: 'Сдвиг ц4',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'knockRetardBase',
    title: 'Базовый сдвиг зажигания',
    shortTitle: 'Баз. сдвиг',
    cmd: '220007',
    unit: '°',
    decimals: 2
  },
  {
    id: 'knockRetardMax',
    title: 'Максимальный сдвиг зажигания',
    shortTitle: 'Макс. сдвиг',
    cmd: '220007',
    unit: '°',
    decimals: 2
  }
]);

/** Газовые параметры М86 CNG / УАЗ М86 ГБО из кадра `22 00 0C`. */
export const VAZ_CAN_22000C_CNG_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'cngActiveFuelMode',
    title: 'Активное топливо (ГБО)',
    shortTitle: 'Топливо ГБО',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_FUEL_MODE_VALUE_MAP
  },
  {
    id: 'cngTankPressBar',
    title: 'Давление газа в баллоне (ГБО)',
    shortTitle: 'Баллон ГБО',
    cmd: '22000C',
    unit: 'бар',
    decimals: 1
  },
  {
    id: 'cngLowPressMbar',
    title: 'Давление газа в рампе (ГБО)',
    shortTitle: 'Рампа ГБО',
    cmd: '22000C',
    unit: 'мбар',
    decimals: 0
  },
  {
    id: 'cngGasTemp',
    title: 'Температура газа (ГБО)',
    shortTitle: 'Т газа ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'cngReducerTemp',
    title: 'Температура редуктора (ГБО)',
    shortTitle: 'Т ред. ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'cngGasLevelPct',
    title: 'Уровень газа (ГБО)',
    shortTitle: 'Уров. газа',
    cmd: '22000C',
    unit: '%',
    decimals: 1
  },
  {
    id: 'cngPetrolLevelPct',
    title: 'Уровень бензина (ГБО)',
    shortTitle: 'Уров. бенз.',
    cmd: '22000C',
    unit: '%',
    decimals: 1
  },
  {
    id: 'cngGasInjTimeMs',
    title: 'Время газового впрыска (ГБО)',
    shortTitle: 'Впрыск ГБО',
    cmd: '22000C',
    unit: 'мс',
    decimals: 2
  },
  {
    id: 'cngGasMassMg',
    title: 'Цикловая подача газа (ГБО)',
    shortTitle: 'Подача ГБО',
    cmd: '22000C',
    unit: 'мг',
    decimals: 1
  },
  {
    id: 'cngGasMixPct',
    title: 'Доля газа в смеси (ГБО)',
    shortTitle: 'Доля газа',
    cmd: '22000C',
    unit: '%',
    decimals: 0
  },
  {
    id: 'cngRelAirFillPct',
    title: 'Относ. наполнение воздухом (ГБО)',
    shortTitle: 'Наполн. ГБО',
    cmd: '22000C',
    unit: '%',
    decimals: 1
  },
  {
    id: 'cngFuelTypeReq',
    title: 'Запрос вида топлива (ГБО)',
    shortTitle: 'Запр. топл.',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_FUEL_MODE_VALUE_MAP
  },
  {
    id: 'cngReducerValveState',
    title: 'Клапан редуктора (ГБО)',
    shortTitle: 'Кл. редукт.',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'cngShutoffValveState',
    title: 'Запорный клапан баллона (ГБО)',
    shortTitle: 'Кл. баллона',
    cmd: '22000C',
    unit: '',
    decimals: 0,
    valueMap: CNG_VALVE_STATE_VALUE_MAP
  },
  {
    id: 'cngGasAddAdapt',
    title: 'Аддитивная коррекция газа (ГБО)',
    shortTitle: 'Адд. ГБО',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasMultAdapt',
    title: 'Мультипликативная коррекция газа (ГБО)',
    shortTitle: 'Мульт. ГБО',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl1',
    title: 'Дисбаланс газа Ц1 (ГБО)',
    shortTitle: 'Дисб. ГБО 1',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl2',
    title: 'Дисбаланс газа Ц2 (ГБО)',
    shortTitle: 'Дисб. ГБО 2',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl3',
    title: 'Дисбаланс газа Ц3 (ГБО)',
    shortTitle: 'Дисб. ГБО 3',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngGasImbalanceCyl4',
    title: 'Дисбаланс газа Ц4 (ГБО)',
    shortTitle: 'Дисб. ГБО 4',
    cmd: '22000C',
    unit: '',
    decimals: 3
  },
  {
    id: 'cngVoltage',
    title: 'Напряжение сети (ГБО)',
    shortTitle: 'Сеть ГБО',
    cmd: '22000C',
    unit: 'В',
    decimals: 1
  },
  {
    id: 'cngRpm',
    title: 'Обороты двигателя (ГБО)',
    shortTitle: 'Обороты ГБО',
    cmd: '22000C',
    unit: 'об/мин',
    decimals: 0
  },
  {
    id: 'cngCoolantTemp',
    title: 'Температура двигателя (ГБО)',
    shortTitle: 'Темп. ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  },
  {
    id: 'cngIntakeTemp',
    title: 'Температура впуска (ГБО)',
    shortTitle: 'Т вп. ГБО',
    cmd: '22000C',
    unit: '°C',
    decimals: 1
  }
]);

/** Базовые доп. параметры УАЗ Bosch ME17.9.71 CAN VS35 (`wf.java`, `22 00 06`, без `p[6..10]`). */
export const VAZ_CAN_220006_ME17_VS35_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  {
    id: 'me17Gear',
    title: 'Передача',
    shortTitle: 'Передача',
    cmd: '220006',
    unit: '',
    decimals: 0,
    valueMap: ME17_GEAR_VALUE_MAP
  },
  {
    id: 'me17TransferCaseMode',
    title: 'Режим раздаточной коробки',
    shortTitle: 'Раздатка',
    cmd: '220006',
    unit: '',
    decimals: 0,
    valueMap: ME17_TRANSFER_CASE_VALUE_MAP
  },
  {
    id: 'me17FuelRate06',
    title: 'Расход топлива (доп.)',
    shortTitle: 'Расход доп.',
    cmd: '220006',
    unit: 'л/ч',
    decimals: 2
  },
  {
    id: 'me17Flags06',
    title: 'Дополнительные статусы',
    shortTitle: 'Статусы',
    cmd: '220006',
    unit: '',
    decimals: 0
  }
]);

/** Дополнительные параметры УАЗ Bosch ME17.9.71 CAN VS36 (`wf.java`, `22 00 06`, полный набор включая `p[6..10]`). */
export const VAZ_CAN_220006_ME17_CUSTOM_PIDS: readonly CustomPidDef[] = Object.freeze([
  ...VAZ_CAN_220006_ME17_VS35_CUSTOM_PIDS,
  {
    id: 'me17BatteryChargePct',
    title: 'Заряд аккумулятора',
    shortTitle: 'Заряд батареи',
    cmd: '220006',
    unit: '%',
    decimals: 1
  },
  {
    id: 'me17AltLoad',
    title: 'Нагрузка генератора',
    shortTitle: 'Нагр. ген.',
    cmd: '220006',
    unit: '',
    decimals: 2
  },
  {
    id: 'me17AirTargetIdle',
    title: 'Желаемый воздух на холостых',
    shortTitle: 'Воздух хол.',
    cmd: '220006',
    unit: 'кг/ч',
    decimals: 2
  }
]);

/** Дополнительные UDS DID ЭБУ М86 / М86 CNG (ISO 14229). */
export const M86_EXTRA_DIDS: readonly string[] = Object.freeze([
  '2035',
  '2039',
  '203A',
  '203B',
  '203C',
  '203E',
  '2041',
  '2042',
  '2043',
  '2093',
  '222A',
  '222F',
  '2A00',
  '2A01'
]);

export interface VazCanUdsOptions {
  id?: string;
  name?: string;
  ecuFamily?: string;
  firmwareId?: string;
  hardwareId?: string;
  detectedMatch?: EcuDetectedMeta | null;
  customPids?: CustomPidDef[];
  udsEcus?: UdsEcuTarget[];
  ioControlPrefix?: VazCanIoControlPrefix;
}

export interface VazCanSetpointOptions {
  keepBusConfig?: boolean;
  isCancelled?: () => boolean;
  skipSafetyRead?: boolean;
  forceSafetyRead?: boolean;
}

export interface VazCanActuatorRunOptions {
  skipSafetyRead?: boolean;
  allowIdleCylinderBalance?: boolean;
  durationMs?: number;
  onSample?: (sample: TelemetryData) => boolean | undefined;
}

export interface VazCanParse220001Options {
  familyId?: string;
  isMap?: boolean;
}

export interface ExplicitRejectError extends Error {
  isExplicitReject?: boolean;
}

export const M74_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  inj1_test: { id: '01', duration: 2500, name: 'Форсунка цилиндра 1' },
  inj2_test: { id: '02', duration: 2500, name: 'Форсунка цилиндра 2' },
  inj3_test: { id: '03', duration: 2500, name: 'Форсунка цилиндра 3' },
  inj4_test: { id: '04', duration: 2500, name: 'Форсунка цилиндра 4' },
  coil1_test: { id: '05', duration: 2500, name: 'Катушка зажигания 1' },
  coil2_test: { id: '06', duration: 2500, name: 'Катушка зажигания 2' },
  coil3_test: { id: '07', duration: 2500, name: 'Катушка зажигания 3' },
  coil4_test: { id: '08', duration: 2500, name: 'Катушка зажигания 4' },
  pump_on: { id: '09', duration: 3000, name: 'Реле бензонасоса' },
  fan1_on: { id: '0A', duration: 4000, name: 'Вентилятор охлаждения 1' },
  ac_on: { id: '0B', duration: 3500, name: 'Муфта кондиционера' },
  mil_test: { id: '0C', duration: 3500, name: 'Лампа Check Engine' },
  fan2_on: { id: '0D', duration: 4000, name: 'Вентилятор охлаждения 2' },
  starter_on: { id: '0E', duration: 2500, name: 'Реле блокировки стартера' }
});

/** Итэлма М74.8 / М74.9 CAN: префикс `2F A8`, доп. ИМ `0F` и `10`. */
export const M7489_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  ...M74_ACTUATOR_MAP,
  intake_valve_on: { id: '0F', duration: 3000, name: 'Клапан впускного коллектора' },
  lever_lock_on: { id: '10', duration: 2500, name: 'Соленоид блокировки рычага КПП' }
});

/** Базовая карта ИМ УАЗ Bosch ME17.9.71 CAN (`b18c_im_menu.xml`): порядок цилиндров 1-3-4-2, без стартера `0E`, + адаптация дросселя `50`. */
export const ME1797_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  inj1_test: { id: '01', duration: 2500, name: 'Форсунка цилиндра 1' },
  inj3_test: { id: '02', duration: 2500, name: 'Форсунка цилиндра 3' },
  inj4_test: { id: '03', duration: 2500, name: 'Форсунка цилиндра 4' },
  inj2_test: { id: '04', duration: 2500, name: 'Форсунка цилиндра 2' },
  coil1_test: { id: '05', duration: 2500, name: 'Катушка зажигания 1' },
  coil3_test: { id: '06', duration: 2500, name: 'Катушка зажигания 3' },
  coil4_test: { id: '07', duration: 2500, name: 'Катушка зажигания 4' },
  coil2_test: { id: '08', duration: 2500, name: 'Катушка зажигания 2' },
  pump_on: { id: '09', duration: 3000, name: 'Реле бензонасоса' },
  fan1_on: { id: '0A', duration: 4000, name: 'Вентилятор охлаждения 1' },
  ac_on: { id: '0B', duration: 3500, name: 'Муфта кондиционера' },
  mil_test: { id: '0C', duration: 3500, name: 'Лампа Check Engine' },
  fan2_on: { id: '0D', duration: 4000, name: 'Вентилятор охлаждения 2' },
  adapt_throttle: { id: '50', duration: 4000, name: 'Адаптация дроссельной заслонки' }
});

/** УАЗ Bosch ME17.9.71 CAN (`b18c_im_menu.xml`): порядок цилиндров 1-3-4-2 + блокировка заднего дифференциала `60`. */
export const UAZ_ME1797_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  ...ME1797_ACTUATOR_MAP,
  diff_lock_on: { id: '60', duration: 4000, name: 'Блокировка дифференциала' }
});

/** УАЗ Bosch ME17.9.7 / ME17.9.71 K-Line (`b18_im_menu.xml`): порядок цилиндров 1-2-3-4, без стартера `0E`, без `50`/`55`/`60`. */
export const UAZ_ME1797_KLINE_ACTUATOR_MAP: Readonly<Record<string, ActuatorDef>> = Object.freeze({
  inj1_test: { id: '01', duration: 2500, name: 'Форсунка цилиндра 1' },
  inj2_test: { id: '02', duration: 2500, name: 'Форсунка цилиндра 2' },
  inj3_test: { id: '03', duration: 2500, name: 'Форсунка цилиндра 3' },
  inj4_test: { id: '04', duration: 2500, name: 'Форсунка цилиндра 4' },
  coil1_test: { id: '05', duration: 2500, name: 'Катушка зажигания 1' },
  coil2_test: { id: '06', duration: 2500, name: 'Катушка зажигания 2' },
  coil3_test: { id: '07', duration: 2500, name: 'Катушка зажигания 3' },
  coil4_test: { id: '08', duration: 2500, name: 'Катушка зажигания 4' },
  pump_on: { id: '09', duration: 3000, name: 'Реле бензонасоса' },
  fan1_on: { id: '0A', duration: 4000, name: 'Вентилятор охлаждения 1' },
  ac_on: { id: '0B', duration: 3500, name: 'Муфта кондиционера' },
  mil_test: { id: '0C', duration: 3500, name: 'Лампа Check Engine' },
  fan2_on: { id: '0D', duration: 4000, name: 'Вентилятор охлаждения 2' }
});

export const ALLOWED_ON_RUNNING_ACTUATORS = new Set<string>(['fan1_on', 'fan2_on', 'mil_test']);

/**
 * Чистые парсеры CAN UDS кадров ВАЗ (`62 00 01`, `62 00 02`, `62 00 03`, `62 00 05`, `62 00 07`, `59 02`).
 */
