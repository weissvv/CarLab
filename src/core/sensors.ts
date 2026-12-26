/**
 * Единый декларативный реестр датчиков CarLab.
 * Содержит метаданные, поддерживаемые группы профилей, параметры осциллографа и CSV-заголовки
 * в одном источнике правды для протокольного слоя, UI и логгера.
 */

import type {
  CsvExtraColumnDef,
  CustomPidDef,
  EcuFlagKey,
  ObdPidPredicate,
  OscChannelDefinition,
  ProfileGroup,
  ProtocolSensorHints,
  SensorCategory,
  SensorDefinition,
  TelemetryData,
  VagTp20MeasuringGroupSpec,
  VehicleProfile
} from './types';

export const obdHasMafOrSd: ObdPidPredicate = (hasPid) =>
  hasPid('10') || hasPid('66') || (hasPid('0B') && hasPid('0C'));

export const obdHasFuelRate: ObdPidPredicate = (hasPid) =>
  hasPid('5E') ||
  hasPid('9D') ||
  (hasPid('A2') && hasPid('0C')) ||
  obdHasMafOrSd(hasPid) ||
  (hasPid('43') && hasPid('0C'));

export const obdHasFuelPer100: ObdPidPredicate = (hasPid) => hasPid('0D') && obdHasFuelRate(hasPid);

const obdHasCycleOrPower: ObdPidPredicate = (hasPid) =>
  hasPid('0C') && (hasPid('10') || hasPid('0B'));

function readNumField(
  data: Partial<TelemetryData> & Record<string, unknown>,
  key: string
): number | null {
  const val = data[key];
  return typeof val === 'number' ? val : null;
}

/**
 * Полный декларативный список стандартных и расширенных датчиков CarLab.
 * Порядок CSV-колонок и параметры осциллографа синхронизированы со стандартным CSV-форматом телеметрии CarLab (66 каналов, разделитель ';', десятичная запятая ',')
 * и адаптивной приборной панелью CarLab v60.2.
 */
export const SENSOR_DEFINITIONS: readonly SensorDefinition[] = [
  {
    id: 'o2Volt',
    field: 'o2Volt',
    widgetId: 'o2-volt',
    title: 'Датчик кислорода 1 (до ката)',
    shortTitle: 'Лямбда 1',
    desc: 'Сигнал управляющего датчика кислорода до нейтрализатора (В)',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdPid: '14',
    obdCheck: (hasPid) => hasPid('14'),
    csvHeader: 'Сигнал датчика кислорода до нейтрализатора (В)',
    osc: {
      channelId: 'o2Volt',
      shortTitle: 'Лямбда 1',
      color: '#00F5A0',
      min: 0,
      max: 1.0,
      refLine: 0.45,
      refLabel: '0.45 В',
      extract: (d) => (d.o2Volt !== undefined ? d.o2Volt : d.adc ? d.adc.o2 : null)
    }
  },
  {
    id: 'o2Volt2',
    field: 'o2Volt2',
    widgetId: 'o2-volt2',
    title: 'Датчик кислорода 2 (после ката)',
    shortTitle: 'Лямбда 2',
    desc: 'Датчик после катализатора (В)',
    unit: 'В',
    decimals: 3,
    category: 'fuel',
    groups: ['m73', 'obd2'],
    obdPid: '15',
    obdCheck: (hasPid) => hasPid('15'),
    csvHeader: 'Сигнал датчика кислорода после нейтрализатора (В)',
    osc: {
      channelId: 'o2Volt2',
      shortTitle: 'Лямбда 2',
      color: '#00D2FF',
      min: 0,
      max: 1.0,
      refLine: 0.6,
      refLabel: '0.60 В',
      extract: (d) => (d.o2Volt2 !== undefined ? d.o2Volt2 : d.adc ? d.adc.o2_2 : null)
    }
  },
  {
    id: 'maf',
    field: 'maf',
    widgetId: 'maf',
    title: 'Расход воздуха (ДМРВ)',
    shortTitle: 'Воздух',
    desc: 'Массовый расход воздуха (ДМРВ / расчётный, кг/ч)',
    unit: 'кг/ч',
    decimals: 1,
    category: 'air',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '10',
    obdCheck: obdHasMafOrSd,
    csvHeader: 'Массовый расход воздуха (кг/ч)',
    osc: {
      channelId: 'maf',
      shortTitle: 'Воздух',
      color: '#FFD60A',
      min: 0,
      max: 45,
      refLine: 9.5,
      refLabel: 'ХХ 9.5 кг/ч',
      extract: (d) => d.maf
    }
  },
  {
    id: 'rpm',
    field: 'rpm',
    widgetId: 'hero-gauges',
    title: 'Обороты двигателя',
    shortTitle: 'Обороты',
    desc: 'Частота вращения коленчатого вала (об/мин)',
    unit: 'об/мин',
    decimals: 0,
    category: 'main',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '0C',
    obdCheck: (hasPid) => hasPid('0C'),
    csvHeader: 'Обороты двигателя (об/мин)',
    osc: {
      channelId: 'rpm',
      shortTitle: 'Обороты',
      color: '#0A84FF',
      min: 500,
      max: 4000,
      refLine: 840,
      refLabel: 'ХХ 840',
      extract: (d) => d.rpm
    }
  },
  {
    id: 'spark',
    field: 'spark',
    widgetId: 'spark',
    title: 'Угол зажигания (УОЗ)',
    shortTitle: 'Зажигание',
    desc: 'Угол опережения зажигания и отскок при детонации',
    unit: '°',
    decimals: 1,
    category: 'ignition',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '0E',
    obdCheck: (hasPid) => hasPid('0E'),
    csvHeader: 'Угол опережения зажигания (°П.К.В)',
    osc: {
      channelId: 'spark',
      shortTitle: 'Зажигание',
      color: '#BF5AF2',
      min: -5,
      max: 45,
      refLine: 10,
      refLabel: '10°',
      extract: (d) => d.spark
    }
  },
  {
    id: 'injTime',
    field: 'injTime',
    widgetId: 'inj-time',
    title: 'Время впрыска форсунок',
    shortTitle: 'Впрыск',
    desc: 'Время открытия форсунок (мс)',
    unit: 'мс',
    decimals: 2,
    category: 'fuel',
    groups: ['m73', 'vaz_kline', 'vag'],
    csvHeader: 'Длительность впрыска (мс)',
    osc: {
      channelId: 'injTime',
      shortTitle: 'Впрыск',
      color: '#FF453A',
      min: 1.0,
      max: 16.0,
      refLine: 3.8,
      refLabel: 'ХХ 3.8 мс',
      extract: (d) => d.injTime
    }
  },
  {
    id: 'throttle',
    field: 'throttle',
    widgetId: 'throttle',
    title: 'Положение дросселя',
    shortTitle: 'Дроссель',
    desc: 'Степень открытия дроссельной заслонки (%)',
    unit: '%',
    decimals: 1,
    category: 'main',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '11',
    obdCheck: (hasPid) => hasPid('11'),
    csvHeader: 'Угол открытия дроссельной заслонки (%)',
    osc: {
      channelId: 'tps',
      shortTitle: 'Дроссель',
      color: '#30D158',
      min: 0,
      max: 100,
      refLine: 0,
      refLabel: '0%',
      extract: (d) => (d.throttle !== undefined ? d.throttle : readNumField(d, 'tps'))
    }
  },
  {
    id: 'voltage',
    field: 'voltage',
    widgetId: 'voltage',
    title: 'Напряжение бортсети',
    shortTitle: 'Бортсеть',
    desc: 'Напряжение аккумулятора и генератора (В)',
    unit: 'В',
    decimals: 2,
    category: 'main',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '42',
    csvHeader: 'Напряжение питания (В)',
    osc: {
      channelId: 'volt',
      shortTitle: 'Бортсеть',
      color: '#64D2FF',
      min: 11.5,
      max: 15.0,
      refLine: 14.0,
      refLabel: '14.0 В',
      extract: (d) =>
        d.voltage !== undefined
          ? d.voltage
          : readNumField(d, 'volt') !== null
            ? readNumField(d, 'volt')
            : d.adc
              ? d.adc.volt
              : null
    }
  },
  {
    id: 'speed',
    field: 'speed',
    widgetId: 'hero-gauges',
    title: 'Скорость автомобиля',
    shortTitle: 'Скорость',
    desc: 'Текущая скорость движения автомобиля (км/ч)',
    unit: 'км/ч',
    decimals: 0,
    category: 'main',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '0D',
    obdCheck: (hasPid) => hasPid('0D'),
    csvHeader: 'Скорость автомобиля (км/ч)',
    osc: {
      channelId: 'speed',
      shortTitle: 'Скорость',
      color: '#5E5CE6',
      min: 0,
      max: 160,
      refLine: 60,
      refLabel: '60 км/ч',
      extract: (d) => d.speed
    }
  },
  {
    id: 'temp',
    field: 'temp',
    widgetId: 'temp',
    title: 'Температура двигателя',
    shortTitle: 'Темп. ОЖ',
    desc: 'Температура охлаждающей жидкости со шкалой',
    unit: '°C',
    decimals: 0,
    category: 'ignition',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '05',
    obdCheck: (hasPid) => hasPid('05'),
    csvHeader: 'Температура охлаждающей жидкости (°C)',
    osc: {
      channelId: 'temp',
      shortTitle: 'Темп. ОЖ',
      color: '#FF9F0A',
      min: -40,
      max: 120,
      refLine: 90,
      refLabel: '90°C',
      extract: (d) => d.temp
    }
  },
  {
    id: 'calcLoad',
    field: 'calcLoad',
    widgetId: 'calc-load',
    title: 'Расчётная нагрузка',
    shortTitle: 'Нагрузка',
    desc: 'Относительное наполнение воздухом (%)',
    unit: '%',
    decimals: 1,
    category: 'air',
    groups: ['m73', 'vag', 'obd2'],
    obdPid: '04',
    obdCheck: (hasPid) => hasPid('04'),
    csvHeader: 'Расчётная нагрузка (%)',
    osc: {
      channelId: 'calcLoad',
      shortTitle: 'Нагрузка',
      color: '#5E5CE6',
      min: 0,
      max: 100,
      refLine: 25,
      refLabel: '25%',
      extract: (d) => d.calcLoad
    }
  },
  {
    id: 'cycleAir',
    field: 'cycleAir',
    widgetId: 'cycle-air',
    title: 'Цикловой расход воздуха',
    shortTitle: 'Цикл. воздух',
    desc: 'Наполнение цилиндра воздухом (мг/такт)',
    unit: 'мг/т',
    decimals: 1,
    category: 'air',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: obdHasCycleOrPower,
    csvHeader: 'Цикловой расход воздуха (мг/такт)',
    osc: {
      channelId: 'cycleAir',
      shortTitle: 'Цикл. воздух',
      color: '#FF9F0A',
      min: 50,
      max: 450,
      refLine: 95,
      refLabel: 'ХХ 95 мг',
      extract: (d) => d.cycleAir
    }
  },
  {
    id: 'dutyCycle',
    field: 'dutyCycle',
    widgetId: 'duty',
    title: 'Загрузка форсунок',
    shortTitle: 'Форсунки %',
    desc: 'Процент загруженности форсунок (%)',
    unit: '%',
    decimals: 1,
    category: 'fuel',
    groups: ['m73', 'vaz_kline'],
    csvHeader: 'Загрузка форс (%)',
    osc: {
      channelId: 'duty',
      shortTitle: 'Форсунки %',
      color: '#FF375F',
      min: 0,
      max: 80,
      refLine: 15,
      refLabel: '15%',
      extract: (d) => (d.dutyCycle !== undefined ? d.dutyCycle : readNumField(d, 'duty'))
    }
  },
  {
    id: 'sparkRetard',
    field: 'sparkRetard',
    widgetId: 'spark',
    title: 'Отскок зажигания (детонация)',
    shortTitle: 'Детонация',
    desc: 'Величина отскока УОЗ при детонации',
    unit: '°',
    decimals: 2,
    category: 'ignition',
    groups: ['m73', 'vaz_kline'],
    csvHeader: 'Величина отскока УОЗ при детонации (°П.К.В)',
    osc: {
      channelId: 'sparkRetard',
      shortTitle: 'Детонация',
      color: '#FF6482',
      min: 0,
      max: 15,
      refLine: 0,
      refLabel: '0.0°',
      extract: (d) =>
        d.sparkRetard !== undefined && d.sparkRetard !== null
          ? Math.abs(Number(d.sparkRetard))
          : null
    }
  },
  {
    id: 'mapKpa',
    field: 'mapKpa',
    widgetId: 'extra-map',
    title: 'Давление во впуске',
    shortTitle: 'Давл. впуска',
    desc: 'Абсолютное давление во впускном коллекторе',
    unit: 'кПа',
    decimals: 0,
    category: 'air',
    groups: ['obd2'],
    obdPid: '0B',
    obdCheck: (hasPid) => hasPid('0B'),
    csvHeader: 'Давление во впуске MAP (кПа)',
    csvExtraObd: true,
    osc: {
      channelId: 'mapKpa',
      shortTitle: 'Давл. впуска',
      color: '#64D2FF',
      min: 20,
      max: 250,
      refLine: 101,
      refLabel: '101 кПа',
      obdExtended: true,
      extract: (d) => d.mapKpa
    }
  },
  {
    id: 'boostKpa',
    field: 'boostKpa',
    widgetId: 'extra-boost',
    title: 'Давление наддува',
    shortTitle: 'Наддув',
    desc: 'Избыточное давление наддува / разрежение во впуске',
    unit: 'кПа',
    decimals: 1,
    category: 'air',
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('0B'),
    csvHeader: 'Наддув Boost (кПа)',
    csvExtraObd: true,
    osc: {
      channelId: 'boostKpa',
      shortTitle: 'Наддув',
      color: '#FF9F0A',
      min: -80,
      max: 180,
      refLine: 0,
      refLabel: '0 кПа',
      obdExtended: true,
      extract: (d) => d.boostKpa
    }
  },
  {
    id: 'stft',
    field: 'stft',
    widgetId: 'extra-stft',
    title: 'Краткосрочная коррекция топлива',
    shortTitle: 'Корр. (кр.)',
    desc: 'Краткосрочная коррекция топливоподачи (%)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    groups: ['vag', 'obd2'],
    obdPid: '06',
    obdCheck: (hasPid) => hasPid('06'),
    csvHeader: 'Краткосрочная коррекция STFT (%)',
    csvExtraObd: true,
    osc: {
      channelId: 'stft',
      shortTitle: 'Корр. (кр.)',
      color: '#30D158',
      min: -25,
      max: 25,
      refLine: 0,
      refLabel: '0%',
      obdExtended: true,
      extract: (d) => d.stft
    }
  },
  {
    id: 'ltft',
    field: 'ltft',
    widgetId: 'extra-ltft',
    title: 'Долгосрочная коррекция топлива',
    shortTitle: 'Корр. (долг.)',
    desc: 'Долгосрочная коррекция топливоподачи (%)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    groups: ['obd2'],
    obdPid: '07',
    obdCheck: (hasPid) => hasPid('07'),
    csvHeader: 'Долгосрочная коррекция LTFT (%)',
    csvExtraObd: true,
    osc: {
      channelId: 'ltft',
      shortTitle: 'Корр. (долг.)',
      color: '#0A84FF',
      min: -25,
      max: 25,
      refLine: 0,
      refLabel: '0%',
      obdExtended: true,
      extract: (d) => d.ltft
    }
  },
  {
    id: 'oilTemp',
    field: 'oilTemp',
    widgetId: 'extra-oil-temp',
    title: 'Температура масла',
    shortTitle: 'Масло',
    desc: 'Температура моторного масла',
    unit: '°C',
    decimals: 0,
    category: 'ignition',
    groups: ['obd2'],
    obdPid: '5C',
    obdCheck: (hasPid) => hasPid('5C'),
    csvHeader: 'Температура масла (°C)',
    csvExtraObd: true,
    osc: {
      channelId: 'oilTemp',
      shortTitle: 'Масло',
      color: '#FF453A',
      min: 40,
      max: 140,
      refLine: 95,
      refLabel: '95°C',
      obdExtended: true,
      extract: (d) => d.oilTemp
    }
  },
  {
    id: 'fuelLevel',
    field: 'fuelLevel',
    widgetId: 'extra-fuel-level',
    title: 'Уровень топлива',
    shortTitle: 'Бак %',
    desc: 'Остаток топлива в баке (%)',
    unit: '%',
    decimals: 1,
    category: 'fuel',
    groups: ['obd2'],
    obdPid: '2F',
    obdCheck: (hasPid) => hasPid('2F'),
    csvHeader: 'Уровень топлива (%)',
    csvExtraObd: true,
    osc: {
      channelId: 'fuelLevel',
      shortTitle: 'Бак %',
      color: '#FFD60A',
      min: 0,
      max: 100,
      refLine: 20,
      refLabel: '20%',
      obdExtended: true,
      extract: (d) => d.fuelLevel
    }
  },
  {
    id: 'catTemp1',
    field: 'catTemp1',
    widgetId: 'extra-cat-temp',
    title: 'Температура катализатора',
    shortTitle: 'Катализатор',
    desc: 'Температура каталитического нейтрализатора',
    unit: '°C',
    decimals: 1,
    category: 'ignition',
    groups: ['obd2'],
    obdPid: '3C',
    obdCheck: (hasPid) => hasPid('3C'),
    csvHeader: 'Температура катализатора B1S1 (°C)',
    csvExtraObd: true,
    osc: {
      channelId: 'catTemp1',
      shortTitle: 'Катализатор',
      color: '#BF5AF2',
      min: 100,
      max: 900,
      refLine: 450,
      refLabel: '450°C',
      obdExtended: true,
      extract: (d) => d.catTemp1
    }
  },
  {
    id: 'fuelPressureKpa',
    field: 'fuelPressureKpa',
    widgetId: 'extra-fuel-pressure',
    title: 'Давление топлива',
    shortTitle: 'Давл. топл.',
    desc: 'Давление в топливной магистрали',
    unit: 'кПа',
    decimals: 0,
    category: 'fuel',
    groups: ['obd2'],
    obdPid: '0A',
    obdCheck: (hasPid) => hasPid('0A'),
    csvHeader: 'Давление топлива (кПа)',
    csvExtraObd: true,
    osc: {
      channelId: 'fuelPressureKpa',
      shortTitle: 'Давл. топл.',
      color: '#30D158',
      min: 0,
      max: 765,
      refLine: 350,
      refLabel: '350 кПа',
      obdExtended: true,
      extract: (d) => d.fuelPressureKpa
    }
  },
  {
    id: 'baroKpa',
    field: 'baroKpa',
    widgetId: 'extra-baro',
    title: 'Атмосферное давление',
    shortTitle: 'Атм. давл.',
    desc: 'Барометрическое давление окружающей среды',
    unit: 'кПа',
    decimals: 0,
    category: 'air',
    groups: ['obd2'],
    obdPid: '33',
    obdCheck: (hasPid) => hasPid('33'),
    csvHeader: 'Атмосферное давление (кПа)',
    osc: {
      channelId: 'baroKpa',
      shortTitle: 'Атм. давл.',
      color: '#64D2FF',
      min: 80,
      max: 110,
      refLine: 101,
      refLabel: '101 кПа',
      obdExtended: true,
      extract: (d) => d.baroKpa
    }
  },
  {
    id: 'ambientTemp',
    field: 'ambientTemp',
    widgetId: 'extra-ambient-temp',
    title: 'Наружный воздух',
    shortTitle: 'Наруж. возд.',
    desc: 'Температура воздуха за бортом',
    unit: '°C',
    decimals: 0,
    category: 'air',
    groups: ['obd2'],
    obdPid: '46',
    obdCheck: (hasPid) => hasPid('46'),
    csvHeader: 'Температура наружного воздуха (°C)',
    osc: {
      channelId: 'ambientTemp',
      shortTitle: 'Наруж. возд.',
      color: '#64D2FF',
      min: -40,
      max: 60,
      refLine: 20,
      refLabel: '20°C',
      obdExtended: true,
      extract: (d) => d.ambientTemp
    }
  },
  {
    id: 'fuelInst100',
    field: 'fuelInst100',
    widgetId: 'extra-fuel-inst',
    title: 'Мгновенный расход топлива',
    shortTitle: 'Расход л/100',
    desc: 'Мгновенный расход топлива в движении (л/100км)',
    unit: 'л/100км',
    decimals: 1,
    category: 'fuel',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasFuelPer100,
    csvHeader: 'Мгновенный расход (л/100км)',
    csvExtraObd: true,
    osc: {
      channelId: 'fuelInst100',
      shortTitle: 'Расход л/100',
      color: '#00F5A0',
      min: 0,
      max: 30,
      refLine: 8,
      refLabel: '8 л/100',
      obdExtended: true,
      extract: (d) => d.fuelInst100
    }
  },
  {
    id: 'fuelAvg100',
    field: 'fuelAvg100',
    widgetId: 'extra-fuel-avg',
    title: 'Средний расход',
    desc: 'Средний расход топлива за текущую поездку (л/100км)',
    unit: 'л/100км',
    decimals: 1,
    category: 'fuel',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasFuelPer100,
    csvHeader: 'Средний расход (л/100км)',
    csvExtraObd: true
  },
  {
    id: 'intakeTemp',
    field: 'intakeTemp',
    widgetId: 'intake-temp',
    title: 'Температура воздуха',
    desc: 'Температура воздуха на впуске',
    unit: '°C',
    decimals: 0,
    category: 'air',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '0F',
    obdCheck: (hasPid) => hasPid('0F'),
    csvHeader: 'Температура впускного воздуха (°C)'
  },
  {
    id: 'fuelRate',
    field: 'fuelRate',
    widgetId: 'fuel-rate',
    title: 'Текущий расход',
    desc: 'Мгновенный расход топлива в л/ч',
    unit: 'л/ч',
    decimals: 2,
    category: 'fuel',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdPid: '5E',
    obdCheck: obdHasFuelRate,
    csvHeader: 'Расход топлива (л/ч)'
  },
  {
    id: 'iacSteps',
    field: 'iacSteps',
    widgetId: 'iac',
    title: 'Регулятор холостого хода',
    desc: 'Положение клапана холостого хода (шаги)',
    unit: 'шаг',
    decimals: 0,
    category: 'air',
    groups: ['m73', 'vaz_kline'],
    csvHeader: 'Позиция шагового двигателя (шаг)'
  },
  {
    id: 'frlLoad',
    field: 'frlLoad',
    widgetId: 'frl-load',
    title: 'Нагрузка двигателя',
    desc: 'Текущая нагрузка на двигатель (%)',
    unit: '%',
    decimals: 1,
    category: 'air',
    groups: ['m73', 'obd2'],
    obdPid: '43',
    obdCheck: (hasPid) => hasPid('43'),
    csvHeader: 'Параметр нагрузки (%)'
  },
  {
    id: 'lambdaCorr',
    field: 'lambdaCorr',
    widgetId: 'lambda-corr',
    title: 'Коррекция смеси',
    desc: 'Текущий коэффициент регулирования топлива',
    unit: '-',
    decimals: 3,
    category: 'fuel',
    groups: ['m73', 'vaz_kline'],
    csvHeader: 'Текущий коэффициент коррекции впрыска (FR) (-)'
  },
  {
    id: 'targetLambda',
    field: 'targetLambda',
    widgetId: 'target-lambda',
    title: 'Целевой состав смеси',
    desc: 'Заданный блоком состав топливной смеси',
    unit: 'λ',
    decimals: 3,
    category: 'fuel',
    groups: ['m73', 'obd2'],
    obdPid: '44',
    obdCheck: (hasPid) => hasPid('44'),
    csvHeader: 'Заданное значение лямбда (-)'
  },
  {
    id: 'purgeRate',
    field: 'purgeRate',
    widgetId: 'purge-rate',
    title: 'Продувка адсорбера',
    desc: 'Степень открытия клапана продувки бака (%)',
    unit: '%',
    decimals: 1,
    category: 'fuel',
    groups: ['m73', 'obd2'],
    obdPid: '2E',
    obdCheck: (hasPid) => hasPid('2E'),
    csvHeader: 'Коэффициент продувки адсорбера (%)'
  },
  {
    id: 'multAdapt',
    field: 'multAdapt',
    widgetId: 'mult-adapt',
    title: 'Коррекция (под нагрузкой)',
    desc: 'Долговременная коррекция смеси в движении',
    unit: '-',
    decimals: 3,
    category: 'fuel',
    groups: ['m73'],
    csvHeader: 'Мультипликативная составляющая коррекции (FRA) (-)'
  },
  {
    id: 'addAdapt',
    field: 'addAdapt',
    widgetId: 'add-adapt',
    title: 'Коррекция (на холостых)',
    desc: 'Смещение подачи топлива на холостом ходу (%)',
    unit: '%',
    decimals: 2,
    category: 'fuel',
    groups: ['m73'],
    csvHeader: 'Аддитивная составляющая коррекции (TRA) (%)'
  },
  {
    id: 'altitudeFactor',
    field: 'altitudeFactor',
    widgetId: 'altitude',
    title: 'Поправка по высоте',
    desc: 'Коррекция топлива по атмосферному давлению',
    unit: '-',
    decimals: 3,
    category: 'air',
    groups: ['m73'],
    csvHeader: 'Фактор высотной коррекции (-)'
  },
  {
    id: 'roughRoad',
    field: 'roughRoad',
    widgetId: 'rough-road',
    title: 'Неровная дорога',
    desc: 'Датчик тряски кузова (ускорение в g)',
    unit: 'g',
    decimals: 3,
    category: 'main',
    groups: ['m73'],
    csvHeader: 'Сигнал датчика неровной дороги (g)'
  },
  {
    id: 'knockVolt',
    field: 'knockVolt',
    widgetId: 'extra-knock-volt',
    title: 'Сигнал датчика детонации',
    shortTitle: 'Датчик детон.',
    desc: 'Уровень сигнала датчика детонации (В)',
    unit: 'В',
    decimals: 2,
    category: 'ignition',
    groups: ['m73'],
    csvHeader: 'Сигнал датчика детонации (В)',
    osc: {
      channelId: 'knockVolt',
      shortTitle: 'Датчик детон.',
      color: '#FF9F0A',
      min: 0,
      max: 5.0,
      refLine: 1.0,
      refLabel: '1.0 В',
      extract: (d) => d.knockVolt
    }
  },
  {
    id: 'runTimeSec',
    field: 'runTimeSec',
    widgetId: 'extra-run-time',
    title: 'Время после пуска',
    desc: 'Время работы двигателя с момента запуска (с)',
    unit: 'с',
    decimals: 0,
    category: 'main',
    groups: ['obd2'],
    obdPid: '1F',
    obdCheck: (hasPid) => hasPid('1F'),
    csvHeader: 'Время работы после пуска (с)'
  },
  {
    id: 'enginePower',
    field: 'enginePower',
    widgetId: 'extra-power',
    title: 'Расчётная мощность',
    desc: 'Оценочная мощность двигателя по расходу воздуха (л.с.)',
    unit: 'л.с.',
    decimals: 1,
    category: 'dynamics',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: obdHasCycleOrPower,
    csvHeader: 'Мощность по ДМРВ (л.с.)'
  },
  {
    id: 'engineTorque',
    field: 'engineTorque',
    widgetId: 'extra-torque',
    title: 'Крутящий момент',
    desc: 'Оценочный крутящий момент двигателя (Н·м)',
    unit: 'Н·м',
    decimals: 1,
    category: 'dynamics',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: obdHasCycleOrPower,
    csvHeader: 'Момент по ДМРВ (Н/м)'
  },
  {
    id: 'idleTarget',
    field: 'idleTarget',
    widgetId: 'extra-idle-target',
    title: 'Желаемые обороты ХХ',
    unit: 'об/мин',
    decimals: 0,
    category: 'dynamics',
    groups: ['m73', 'vaz_kline'],
    csvHeader: 'Желаемые обороты холостого хода (об/мин)'
  },
  {
    id: 'idleRpm',
    field: 'idleRpm',
    widgetId: 'extra-idle-rpm',
    title: 'Обороты холостого хода',
    unit: 'об/мин',
    decimals: 0,
    category: 'dynamics',
    groups: ['m73', 'vaz_kline'],
    csvHeader: 'Обороты холостого хода (об/мин)'
  },
  {
    id: 'airTargetIdle',
    field: 'airTargetIdle',
    widgetId: 'extra-air-idle',
    title: 'Желаемый воздух на ХХ',
    unit: 'кг/ч',
    decimals: 2,
    category: 'air',
    groups: ['m73'],
    csvHeader: 'Желаемый расход воздуха на ХХ (кг/ч)'
  },
  {
    id: 'idleAdapt',
    field: 'idleAdapt',
    widgetId: 'extra-idle-adapt',
    title: 'Адаптация холостого хода',
    unit: '%',
    decimals: 2,
    category: 'dynamics',
    groups: ['m73'],
    csvHeader: 'Параметр адаптации регулировки ХХ (%)'
  },
  {
    id: 'idleTorqueI',
    field: 'idleTorqueI',
    widgetId: 'extra-idle-torque-i',
    title: 'Коррекция ХХ (плавная)',
    unit: '%',
    decimals: 2,
    category: 'dynamics',
    groups: ['m73'],
    csvHeader: 'Момент для регулирования ХХ: I-часть (%)'
  },
  {
    id: 'idleTorquePD',
    field: 'idleTorquePD',
    widgetId: 'extra-idle-torque-pd',
    title: 'Коррекция ХХ (быстрая)',
    unit: '%',
    decimals: 2,
    category: 'dynamics',
    groups: ['m73'],
    csvHeader: 'Момент для регулирования ХХ: PD-часть (%)'
  },
  {
    id: 'o2Period',
    field: 'o2Period',
    widgetId: 'extra-o2-period',
    title: 'Период датчика кислорода 1',
    unit: 'с',
    decimals: 2,
    category: 'fuel',
    groups: ['m73'],
    csvHeader: 'Период сигнала ДК1 (с)'
  },
  {
    id: 'o2_2_integralDelay',
    field: 'o2_2_integralDelay',
    widgetId: 'extra-o2-2-delay',
    title: 'Отклик датчика кислорода 2',
    unit: 'с',
    decimals: 2,
    category: 'fuel',
    groups: ['m73'],
    csvHeader: 'Задержка ОС по второму датчику (с)'
  },
  {
    id: 'damperAdapt',
    field: 'damperAdapt',
    widgetId: 'extra-damper-adapt',
    title: 'Адаптация коленвала',
    unit: 'об/с²',
    decimals: 1,
    category: 'dynamics',
    groups: ['m73'],
    csvHeader: 'Адаптация зубьев венца демпфера (об/с2)'
  },
  {
    id: 'unbalanceRpm',
    field: 'unbalanceRpm',
    widgetId: 'extra-unbalance-rpm',
    title: 'Неравномерность коленвала',
    unit: 'об/с²',
    decimals: 1,
    category: 'dynamics',
    groups: ['m73'],
    csvHeader: 'Неравномерность вращения коленвала (об/с2)'
  },
  {
    id: 'tempAtStart',
    field: 'tempAtStart',
    widgetId: 'extra-temp-start',
    title: 'Температура при пуске',
    unit: '°C',
    decimals: 1,
    category: 'ignition',
    groups: ['m73'],
    csvHeader: 'Температура ОЖ при пуске (°C)'
  },
  {
    id: 'timeSinceReset',
    field: 'timeSinceReset',
    widgetId: 'extra-time-reset',
    title: 'Время после сброса (мин)',
    unit: 'мин',
    decimals: 0,
    category: 'main',
    groups: ['m73'],
    csvHeader: 'Время с момента сброса контроллера (мин)'
  },
  {
    id: 'timeSinceResetHours',
    field: 'timeSinceResetHours',
    widgetId: 'extra-time-reset-hours',
    title: 'Время после сброса (ч)',
    unit: 'ч',
    decimals: 1,
    category: 'main',
    groups: ['m73'],
    csvHeader: 'Время с момента сброса контроллера (ч)'
  },
  {
    id: 'dtcCount',
    field: 'dtcCount',
    title: 'Количество ошибок DTC',
    unit: '-',
    decimals: 0,
    category: 'main',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    csvHeader: 'Количество ошибок DTC (-)'
  },
  {
    id: 'o2_2_amplitude',
    field: 'o2_2_amplitude',
    widgetId: 'extra-o2-2-amplitude',
    title: 'Амплитуда датчика кислорода 2',
    shortTitle: 'Ампл. ДК2',
    desc: 'Корректированное среднее значение амплитуды ДК2 (-)',
    unit: '-',
    decimals: 3,
    category: 'fuel',
    groups: ['m73']
  },
  {
    id: 'ecuChecksum',
    field: 'ecuChecksum',
    widgetId: 'extra-ecu-checksum',
    title: 'Контрольная сумма ЭБУ',
    shortTitle: 'КС ЭБУ',
    desc: 'Контрольная сумма прошивки ПЗУ контроллера',
    unit: '',
    decimals: 0,
    category: 'main',
    groups: ['m73', 'vaz_kline']
  },
  {
    id: 'tripDistanceKm',
    field: 'tripDistanceKm',
    widgetId: 'extra-trip-distance',
    title: 'Пробег поездки',
    shortTitle: 'Пробег',
    desc: 'Расчётный пробег за текущую поездку (км)',
    unit: 'км',
    decimals: 2,
    category: 'dynamics',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0D')
  },
  {
    id: 'tripFuelLiters',
    field: 'tripFuelLiters',
    widgetId: 'extra-trip-fuel',
    title: 'Расход топлива за поездку',
    shortTitle: 'Топливо за поездку',
    desc: 'Суммарный расход топлива за текущую поездку (л)',
    unit: 'л',
    decimals: 2,
    category: 'fuel',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: obdHasFuelRate
  }
];

export const SENSORS_BY_ID: ReadonlyMap<string, SensorDefinition> = new Map(
  SENSOR_DEFINITIONS.map((def) => [def.id, def])
);

export function getSensorById(id: string): SensorDefinition | null {
  return SENSORS_BY_ID.get(id) ?? null;
}

export function getSensorsForGroup(group: ProfileGroup): SensorDefinition[] {
  return SENSOR_DEFINITIONS.filter((def) => !def.groups || def.groups.includes(group));
}

export function getCsvHeaderForSensor(id: string): string | null {
  const def = SENSORS_BY_ID.get(id);
  return def?.csvHeader ?? null;
}

/**
 * Формирует словарь каналов осциллографа напрямую из декларативного реестра датчиков.
 */
export function buildOscChannelsMap(
  defs: readonly SensorDefinition[] = SENSOR_DEFINITIONS
): Record<string, OscChannelDefinition> {
  const out: Record<string, OscChannelDefinition> = {};
  for (const def of defs) {
    if (!def.osc) continue;
    const fieldName = def.field || def.id;
    const osc = def.osc;
    out[osc.channelId] = {
      id: osc.channelId,
      title: def.title,
      shortTitle: osc.shortTitle,
      unit: def.unit,
      decimals: def.decimals,
      color: osc.color,
      min: osc.min,
      max: osc.max,
      refLine: osc.refLine,
      refLabel: osc.refLabel,
      ...(osc.obdExtended ? { obdExtended: true } : {}),
      groups: def.groups ? [...def.groups] : ['m73', 'vaz_kline', 'vag', 'obd2'],
      ...(def.obdCheck ? { obdCheck: def.obdCheck } : {}),
      extract: osc.extract ?? ((d) => readNumField(d, fieldName))
    };
  }
  return out;
}

export const OSC_CHANNELS: Record<string, OscChannelDefinition> = buildOscChannelsMap();

/**
 * Расширенная схема CSV-колонок для OBD-II профилей (строится из единого реестра датчиков).
 */
export function getObdExtraCsvSchema(
  defs: readonly SensorDefinition[] = SENSOR_DEFINITIONS
): CsvExtraColumnDef[] {
  const schema: CsvExtraColumnDef[] = [];
  for (const def of defs) {
    if (!def.csvExtraObd) continue;
    schema.push({
      key: def.field || def.id,
      title: def.csvHeader || (def.unit ? `${def.title} (${def.unit})` : def.title),
      isCustom: false
    });
  }
  return schema;
}

export interface ProfileGroupProtocolHint {
  isInitialized?: boolean;
  detectedFamily?: { id?: string } | null;
  detectedBus?: string;
  _canDelegate?: unknown;
  _ems31xxDelegate?: unknown;
  _legacyDelegate?: unknown;
  _m73Delegate?: unknown;
  nativeUdsActive?: boolean;
}

export interface ProtocolHintSource extends ProfileGroupProtocolHint, ProtocolSensorHints {
  _canDelegate?: ProtocolHintSource | null;
  _ems31xxDelegate?: ProtocolHintSource | null;
  _legacyDelegate?: ProtocolHintSource | null;
  _m73Delegate?: ProtocolHintSource | null;
}

/**
 * Возвращает активный внутренний делегат протокола (EMS31xx / CAN UDS / Legacy K-Line / M73)
 * или сам протокол, если делегатов нет.
 */
export function getActiveProtocolDelegate<T extends ProtocolHintSource>(
  protocol?: T | null
): T | null {
  if (!protocol) return null;
  const delegate = (protocol._ems31xxDelegate ||
    protocol._canDelegate ||
    protocol._legacyDelegate ||
    protocol._m73Delegate) as T | null | undefined;
  return delegate || protocol;
}

/**
 * Строит список `CustomPidDef` из групп измерений VAG TP 2.0 (`vagMeasuringGroups`).
 */
export function buildVagMeasuringGroupCustomPids(
  groups?: readonly VagTp20MeasuringGroupSpec[] | null
): CustomPidDef[] {
  if (!Array.isArray(groups) || groups.length === 0) return [];
  const defs: CustomPidDef[] = [];
  for (const grp of groups) {
    if (!grp || !Array.isArray(grp.cells)) continue;
    const grpHex = (grp.group & 0xff).toString(16).toUpperCase().padStart(2, '0');
    for (const cell of grp.cells) {
      if (!cell?.id) continue;
      defs.push({
        id: cell.id,
        title: cell.title,
        shortTitle: cell.shortTitle || cell.title,
        cmd: `21${grpHex}`,
        unit: cell.unit || '',
        decimals: cell.decimals ?? 1,
        skipCyclesTarget: grp.skipCyclesTarget,
        targetField: cell.targetField ?? null,
        supported: true
      });
    }
  }
  return defs;
}

/**
 * Единообразно считывает список `customPids` с активного делегата, самого протокола или профиля.
 */
export function getProtocolCustomPids(
  protocol?: ProtocolHintSource | null,
  profile?: Partial<VehicleProfile> | null
): readonly CustomPidDef[] {
  const delegate = getActiveProtocolDelegate(protocol);
  if (Array.isArray(delegate?.customPids)) {
    return delegate.customPids;
  }
  if (delegate !== protocol && Array.isArray(protocol?.customPids)) {
    return protocol.customPids;
  }
  if (Array.isArray(profile?.customPids) && profile.customPids.length > 0) {
    return profile.customPids;
  }
  if (Array.isArray(profile?.vagMeasuringGroups) && profile.vagMeasuringGroups.length > 0) {
    return buildVagMeasuringGroupCustomPids(profile.vagMeasuringGroups);
  }
  if (Array.isArray(profile?.customPids)) {
    return profile.customPids;
  }
  return [];
}

/**
 * Собирает дополнительные стандартные ID датчиков (`SENSOR_DEFINITIONS` и `'misfires'`),
 * которые протокол или его активный делегат отдаёт сверх базовой `ProfileGroup`.
 */
export function getProtocolExtraSensorIds(
  protocol?: ProtocolHintSource | null
): ReadonlySet<string> {
  const out = new Set<string>();
  if (!protocol) return out;
  const delegate = getActiveProtocolDelegate(protocol);
  const sources = delegate && delegate !== protocol ? [delegate, protocol] : [protocol];
  for (const src of sources) {
    if (typeof src.getExtraSupportedSensorIds !== 'function') continue;
    const ids = src.getExtraSupportedSensorIds();
    if (!Array.isArray(ids)) continue;
    for (const id of ids) {
      if (typeof id === 'string' && id) out.add(id);
    }
  }
  return out;
}

/**
 * Собирает дополнительные ключи флагов (`EcuFlagKey`), которые протокол или его активный делегат
 * заполняет сверх базовой `ProfileGroup`.
 */
export function getProtocolExtraFlagKeys(
  protocol?: ProtocolHintSource | null
): ReadonlySet<EcuFlagKey> {
  const out = new Set<EcuFlagKey>();
  if (!protocol) return out;
  const delegate = getActiveProtocolDelegate(protocol);
  const sources = delegate && delegate !== protocol ? [delegate, protocol] : [protocol];
  for (const src of sources) {
    if (typeof src.getExtraSupportedFlagKeys !== 'function') continue;
    const keys = src.getExtraSupportedFlagKeys();
    if (!Array.isArray(keys)) continue;
    for (const key of keys) {
      if (key) out.add(key);
    }
  }
  return out;
}

export function resolveProfileGroup(
  profile?: Partial<VehicleProfile> | null,
  protocol?: ProfileGroupProtocolHint | null
): ProfileGroup {
  const pType = profile?.protocolType || 'm73';
  if (pType === 'm73') return 'm73';
  if (pType === 'vag_tp20') return 'vag';
  if (pType === 'mikas_kwp') return 'vaz_kline';
  if (pType === 'vaz_ext') {
    if (protocol?.isInitialized) {
      const famId = protocol.detectedFamily?.id;
      if (famId === 'vaz_m73' || famId === 'vaz_b797') return 'm73';
      const emsDelegate = protocol._ems31xxDelegate as
        | { telemetryMode?: string; detectedBus?: string }
        | null
        | undefined;
      if (emsDelegate) {
        return emsDelegate.telemetryMode === 'obd2_fallback' ? 'obd2' : 'vaz_kline';
      }
      const canDelegate = protocol._canDelegate as { nativeUdsActive?: boolean } | null | undefined;
      const isNativeCanUds = Boolean(protocol.nativeUdsActive || canDelegate?.nativeUdsActive);
      if (isNativeCanUds) return 'm73';
      if (protocol.detectedBus === 'CAN' || protocol._canDelegate) return 'obd2';
      return 'vaz_kline';
    }
    const fam = profile?.ecuFamily || 'auto';
    if (fam === 'vaz_b797') return 'm73';
    if (
      fam === 'vaz_m74_can' ||
      fam === 'vaz_m74_can_map' ||
      fam === 'vaz_m75' ||
      fam === 'vaz_m86' ||
      fam === 'vaz_ems31xx'
    ) {
      return 'obd2';
    }
    return 'vaz_kline';
  }
  return 'obd2';
}

/**
 * Реестр метаданных датчиков для активного профиля ЭБУ.
 */
export class SensorRegistry {
  private _byId = new Map<string, SensorDefinition>();

  constructor(defs: readonly SensorDefinition[] = []) {
    this.setDefinitions(defs);
  }

  setDefinitions(defs: readonly SensorDefinition[] | null | undefined): void {
    this._byId.clear();
    if (!Array.isArray(defs)) return;
    for (const d of defs) {
      if (d?.id) {
        this._byId.set(d.id, d);
      }
    }
  }

  register(def: SensorDefinition | null | undefined): void {
    if (def?.id) {
      this._byId.set(def.id, def);
    }
  }

  get(id: string): SensorDefinition | null {
    return this._byId.get(id) ?? null;
  }

  getAll(): SensorDefinition[] {
    return Array.from(this._byId.values());
  }

  getByCategory(category: SensorCategory): SensorDefinition[] {
    return this.getAll().filter((d) => d.category === category);
  }

  getByGroup(group: ProfileGroup): SensorDefinition[] {
    return this.getAll().filter((d) => !d.groups || d.groups.includes(group));
  }

  getOscChannels(): Record<string, OscChannelDefinition> {
    return buildOscChannelsMap(this.getAll());
  }

  getObdExtraCsvSchema(): CsvExtraColumnDef[] {
    return getObdExtraCsvSchema(this.getAll());
  }
}
