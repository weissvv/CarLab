/**
 * DashboardWidgetManager — Модульная система кастомизации приборной панели в стиле виджетов iOS.
 * Поддерживает:
 *  - Режим редактирования (Jiggle / Wiggle Mode)
 *  - Переключение размеров карточек (1 колонка ↔ во всю ширину на 2 колонки)
 *  - Плавный Touch Drag & Drop для изменения порядка блоков на iPhone
 *  - Удаление / добавление любых датчиков ЭБУ М73 через галерею виджетов
 *  - Универсальный живой осциллограф (Canvas) с переключением любого датчика ЭБУ
 *  - Сохранение пользовательской раскладки в LocalStorage и сброс по умолчанию
 */

function hexToRgba(hex, alpha = 1) {
  let c = (typeof hex === 'string' && hex.trim()) ? hex.trim().replace('#', '') : '00F5A0';
  if (c.length === 3) c = c.split('').map(x => x + x).join('');
  const num = parseInt(c, 16);
  if (!Number.isFinite(num)) return `rgba(0, 245, 160, ${alpha})`;
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

const PROFILE_GROUP_STORAGE_KEYS = {
  m73: 'carlab_dashboard_layout_v2',
  vaz_kline: 'carlab_dashboard_layout_v3_vaz_kline',
  vag: 'carlab_dashboard_layout_v3_vag',
  obd2: 'carlab_dashboard_layout_v3_obd2'
};

const REMOVED_CUSTOM_STORAGE_KEY = 'carlab_dashboard_removed_custom_v1';

function getObdProtocolSource(protocol) {
  if (!protocol) return null;
  if (protocol._canDelegate) return protocol._canDelegate;
  return protocol;
}

function resolveProfileGroup(profile, protocol = null) {
  const prof = profile || {};
  const pType = prof.protocolType || 'm73';
  if (pType === 'm73') return 'm73';
  if (pType === 'vag_tp20') return 'vag';
  if (pType === 'vaz_ext') {
    if (protocol && protocol.isInitialized) {
      const famId = protocol.detectedFamily && protocol.detectedFamily.id;
      if (famId === 'vaz_m73') return 'm73';
      if (protocol.detectedBus === 'CAN' || protocol._canDelegate) return 'obd2';
      return 'vaz_kline';
    }
    const fam = prof.ecuFamily || 'auto';
    if (fam === 'vaz_m74_can' || fam === 'vaz_m75' || fam === 'vaz_m86') return 'obd2';
    return 'vaz_kline';
  }
  return 'obd2';
}

function _obdHasMafOrSd(hasPid) {
  return hasPid('10') || (hasPid('0B') && hasPid('0C'));
}

function _obdHasFuelRate(hasPid) {
  return hasPid('5E') || _obdHasMafOrSd(hasPid);
}

function _obdHasFuelPer100(hasPid) {
  return hasPid('0D') && _obdHasFuelRate(hasPid);
}

const OSC_CHANNELS = {
  'o2Volt': {
    id: 'o2Volt',
    title: 'Датчик кислорода 1 (до ката)',
    shortTitle: 'Лямбда 1',
    unit: 'В',
    decimals: 3,
    color: '#00F5A0',
    min: 0,
    max: 1.0,
    refLine: 0.45,
    refLabel: '0.45 В',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: (hasPid) => hasPid('14'),
    extract: (d) => d.o2Volt !== undefined ? d.o2Volt : (d.adc ? d.adc.o2 : null)
  },
  'o2Volt2': {
    id: 'o2Volt2',
    title: 'Датчик кислорода 2 (после ката)',
    shortTitle: 'Лямбда 2',
    unit: 'В',
    decimals: 3,
    color: '#00D2FF',
    min: 0,
    max: 1.0,
    refLine: 0.60,
    refLabel: '0.60 В',
    groups: ['m73', 'obd2'],
    obdCheck: (hasPid) => hasPid('15'),
    extract: (d) => d.o2Volt2 !== undefined ? d.o2Volt2 : (d.adc ? d.adc.o2_2 : null)
  },
  'maf': {
    id: 'maf',
    title: 'Расход воздуха (ДМРВ)',
    shortTitle: 'Воздух',
    unit: 'кг/ч',
    decimals: 1,
    color: '#FFD60A',
    min: 0,
    max: 45,
    refLine: 9.5,
    refLabel: 'ХХ 9.5 кг/ч',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: _obdHasMafOrSd,
    extract: (d) => d.maf
  },
  'rpm': {
    id: 'rpm',
    title: 'Обороты двигателя',
    shortTitle: 'Обороты',
    unit: 'об/мин',
    decimals: 0,
    color: '#0A84FF',
    min: 500,
    max: 4000,
    refLine: 840,
    refLabel: 'ХХ 840',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0C'),
    extract: (d) => d.rpm
  },
  'spark': {
    id: 'spark',
    title: 'Угол зажигания (УОЗ)',
    shortTitle: 'Зажигание',
    unit: '°',
    decimals: 1,
    color: '#BF5AF2',
    min: -5,
    max: 45,
    refLine: 10,
    refLabel: '10°',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0E'),
    extract: (d) => d.spark
  },
  'injTime': {
    id: 'injTime',
    title: 'Время впрыска форсунок',
    shortTitle: 'Впрыск',
    unit: 'мс',
    decimals: 2,
    color: '#FF453A',
    min: 1.0,
    max: 16.0,
    refLine: 3.8,
    refLabel: 'ХХ 3.8 мс',
    groups: ['m73', 'vaz_kline', 'vag'],
    extract: (d) => d.injTime
  },
  'tps': {
    id: 'tps',
    title: 'Положение дросселя',
    shortTitle: 'Дроссель',
    unit: '%',
    decimals: 1,
    color: '#30D158',
    min: 0,
    max: 100,
    refLine: 0,
    refLabel: '0%',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('11'),
    extract: (d) => d.throttle !== undefined ? d.throttle : d.tps
  },
  'volt': {
    id: 'volt',
    title: 'Напряжение бортсети',
    shortTitle: 'Бортсеть',
    unit: 'В',
    decimals: 2,
    color: '#64D2FF',
    min: 11.5,
    max: 15.0,
    refLine: 14.0,
    refLabel: '14.0 В',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    extract: (d) => d.voltage !== undefined ? d.voltage : (d.volt !== undefined ? d.volt : (d.adc ? d.adc.volt : null))
  },
  'speed': {
    id: 'speed',
    title: 'Скорость автомобиля',
    shortTitle: 'Скорость',
    unit: 'км/ч',
    decimals: 0,
    color: '#5E5CE6',
    min: 0,
    max: 160,
    refLine: 60,
    refLabel: '60 км/ч',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('0D'),
    extract: (d) => d.speed
  },
  'temp': {
    id: 'temp',
    title: 'Температура двигателя',
    shortTitle: 'Темп. ОЖ',
    unit: '°C',
    decimals: 0,
    color: '#FF9F0A',
    min: 0,
    max: 120,
    refLine: 90,
    refLabel: '90°C',
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('05'),
    extract: (d) => d.temp
  },
  'calcLoad': {
    id: 'calcLoad',
    title: 'Расчётная нагрузка',
    shortTitle: 'Нагрузка',
    unit: '%',
    decimals: 1,
    color: '#5E5CE6',
    min: 0,
    max: 100,
    refLine: 25,
    refLabel: '25%',
    groups: ['m73', 'vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('04'),
    extract: (d) => d.calcLoad
  },
  'cycleAir': {
    id: 'cycleAir',
    title: 'Цикловой расход воздуха',
    shortTitle: 'Цикл. воздух',
    unit: 'мг/т',
    decimals: 1,
    color: '#FF9F0A',
    min: 50,
    max: 450,
    refLine: 95,
    refLabel: 'ХХ 95 мг',
    groups: ['m73', 'vaz_kline', 'obd2'],
    obdCheck: (hasPid) => hasPid('0C') && (hasPid('10') || hasPid('0B')),
    extract: (d) => d.cycleAir
  },
  'duty': {
    id: 'duty',
    title: 'Загрузка форсунок',
    shortTitle: 'Форсунки %',
    unit: '%',
    decimals: 1,
    color: '#FF375F',
    min: 0,
    max: 80,
    refLine: 15,
    refLabel: '15%',
    groups: ['m73', 'vaz_kline'],
    extract: (d) => d.dutyCycle !== undefined ? d.dutyCycle : d.duty
  },
  'sparkRetard': {
    id: 'sparkRetard',
    title: 'Отскок зажигания (детонация)',
    shortTitle: 'Детонация',
    unit: '°',
    decimals: 2,
    color: '#FF6482',
    min: 0,
    max: 15,
    refLine: 0,
    refLabel: '0.0°',
    groups: ['m73', 'vaz_kline'],
    extract: (d) => (d.sparkRetard !== undefined && d.sparkRetard !== null) ? Math.abs(Number(d.sparkRetard)) : null
  },
  'mapKpa': {
    id: 'mapKpa',
    title: 'Давление во впуске',
    shortTitle: 'Давл. впуска',
    unit: 'кПа',
    decimals: 0,
    color: '#64D2FF',
    min: 20,
    max: 250,
    refLine: 101,
    refLabel: '101 кПа',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('0B'),
    extract: (d) => d.mapKpa
  },
  'boostKpa': {
    id: 'boostKpa',
    title: 'Давление наддува',
    shortTitle: 'Наддув',
    unit: 'кПа',
    decimals: 1,
    color: '#FF9F0A',
    min: -80,
    max: 180,
    refLine: 0,
    refLabel: '0 кПа',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('0B'),
    extract: (d) => d.boostKpa
  },
  'stft': {
    id: 'stft',
    title: 'Краткосрочная коррекция топлива',
    shortTitle: 'Корр. (кр.)',
    unit: '%',
    decimals: 2,
    color: '#30D158',
    min: -25,
    max: 25,
    refLine: 0,
    refLabel: '0%',
    obdExtended: true,
    groups: ['vag', 'obd2'],
    obdCheck: (hasPid) => hasPid('06'),
    extract: (d) => d.stft
  },
  'ltft': {
    id: 'ltft',
    title: 'Долгосрочная коррекция топлива',
    shortTitle: 'Корр. (долг.)',
    unit: '%',
    decimals: 2,
    color: '#0A84FF',
    min: -25,
    max: 25,
    refLine: 0,
    refLabel: '0%',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('07'),
    extract: (d) => d.ltft
  },
  'oilTemp': {
    id: 'oilTemp',
    title: 'Температура масла',
    shortTitle: 'Масло',
    unit: '°C',
    decimals: 0,
    color: '#FF453A',
    min: 40,
    max: 140,
    refLine: 95,
    refLabel: '95°C',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('5C'),
    extract: (d) => d.oilTemp
  },
  'fuelLevel': {
    id: 'fuelLevel',
    title: 'Уровень топлива',
    shortTitle: 'Бак %',
    unit: '%',
    decimals: 1,
    color: '#FFD60A',
    min: 0,
    max: 100,
    refLine: 20,
    refLabel: '20%',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('2F'),
    extract: (d) => d.fuelLevel
  },
  'catTemp1': {
    id: 'catTemp1',
    title: 'Температура катализатора',
    shortTitle: 'Катализатор',
    unit: '°C',
    decimals: 1,
    color: '#BF5AF2',
    min: 100,
    max: 900,
    refLine: 450,
    refLabel: '450°C',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('3C'),
    extract: (d) => d.catTemp1
  },
  'fuelPressureKpa': {
    id: 'fuelPressureKpa',
    title: 'Давление топлива',
    shortTitle: 'Давл. топл.',
    unit: 'кПа',
    decimals: 0,
    color: '#30D158',
    min: 0,
    max: 765,
    refLine: 350,
    refLabel: '350 кПа',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('0A'),
    extract: (d) => d.fuelPressureKpa
  },
  'baroKpa': {
    id: 'baroKpa',
    title: 'Атмосферное давление',
    shortTitle: 'Атм. давл.',
    unit: 'кПа',
    decimals: 0,
    color: '#64D2FF',
    min: 80,
    max: 110,
    refLine: 101,
    refLabel: '101 кПа',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('33'),
    extract: (d) => d.baroKpa
  },
  'ambientTemp': {
    id: 'ambientTemp',
    title: 'Наружный воздух',
    shortTitle: 'Наруж. возд.',
    unit: '°C',
    decimals: 0,
    color: '#64D2FF',
    min: -40,
    max: 60,
    refLine: 20,
    refLabel: '20°C',
    obdExtended: true,
    groups: ['obd2'],
    obdCheck: (hasPid) => hasPid('46'),
    extract: (d) => d.ambientTemp
  },
  'fuelInst100': {
    id: 'fuelInst100',
    title: 'Мгновенный расход топлива',
    shortTitle: 'Расход л/100',
    unit: 'л/100км',
    decimals: 1,
    color: '#00F5A0',
    min: 0,
    max: 30,
    refLine: 8,
    refLabel: '8 л/100',
    obdExtended: true,
    groups: ['m73', 'vaz_kline', 'vag', 'obd2'],
    obdCheck: _obdHasFuelPer100,
    extract: (d) => d.fuelInst100
  }
};

const STANDARD_WIDGETS_CATALOG = [
  { id: 'hero-gauges', title: 'Спидометр и Тахометр', category: 'main', desc: 'Главные цифровые приборы скорости и оборотов', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], defaultSize: 'wide' },
  { id: 'misfires', title: 'Пропуски зажигания', category: 'main', desc: 'Счётчики пропусков по всем 4 цилиндрам', groups: ['m73'], defaultSize: 'wide' },
  { id: 'maf', title: 'Расход воздуха', category: 'air', desc: 'Массовый расход воздуха (ДМРВ / расчётный, кг/ч)', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: _obdHasMafOrSd },
  { id: 'cycle-air', title: 'Цикловой воздух', category: 'air', desc: 'Наполнение цилиндра воздухом (мг/такт)', groups: ['m73', 'vaz_kline', 'obd2'], obdCheck: (hasPid) => hasPid('0C') && (hasPid('10') || hasPid('0B')) },
  { id: 'inj-time', title: 'Время впрыска', category: 'fuel', desc: 'Время открытия форсунок (мс)', groups: ['m73', 'vaz_kline', 'vag'] },
  { id: 'duty', title: 'Загрузка форсунок', category: 'fuel', desc: 'Процент загруженности форсунок (%)', groups: ['m73', 'vaz_kline'] },
  { id: 'mult-adapt', title: 'Коррекция (под нагрузкой)', category: 'fuel', desc: 'Долговременная коррекция смеси в движении', groups: ['m73'] },
  { id: 'add-adapt', title: 'Коррекция (на холостых)', category: 'fuel', desc: 'Смещение подачи топлива на холостом ходу (%)', groups: ['m73'] },
  { id: 'spark', title: 'Зажигание и детонация', category: 'ignition', desc: 'Угол опережения зажигания и отскок при детонации', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: (hasPid) => hasPid('0E') },
  { id: 'throttle', title: 'Дроссельная заслонка', category: 'main', desc: 'Степень открытия дроссельной заслонки (%)', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: (hasPid) => hasPid('11') },
  { id: 'temp', title: 'Температура двигателя', category: 'ignition', desc: 'Температура охлаждающей жидкости со шкалой', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: (hasPid) => hasPid('05') },
  { id: 'intake-temp', title: 'Температура воздуха', category: 'air', desc: 'Температура воздуха на впуске', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: (hasPid) => hasPid('0F') },
  { id: 'voltage', title: 'Бортовая сеть', category: 'main', desc: 'Напряжение аккумулятора и генератора (В)', groups: ['m73', 'vaz_kline', 'vag', 'obd2'] },
  { id: 'rough-road', title: 'Неровная дорога', category: 'main', desc: 'Датчик тряски кузова (ускорение в g)', groups: ['m73'] },
  { id: 'fuel-rate', title: 'Текущий расход', category: 'fuel', desc: 'Мгновенный расход топлива в л/ч', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: _obdHasFuelRate },
  { id: 'iac', title: 'Регулятор холостого хода', category: 'air', desc: 'Положение клапана холостого хода (шаги)', groups: ['m73', 'vaz_kline'] },
  { id: 'frl-load', title: 'Нагрузка двигателя', category: 'air', desc: 'Текущая нагрузка на двигатель (%)', groups: ['m73', 'obd2'], obdCheck: (hasPid) => hasPid('43') },
  { id: 'calc-load', title: 'Расчётная нагрузка', category: 'air', desc: 'Относительное наполнение воздухом (%)', groups: ['m73', 'vag', 'obd2'], obdCheck: (hasPid) => hasPid('04') },
  { id: 'o2-volt', title: 'График датчиков (Осциллограф)', category: 'fuel', desc: 'Живой график любого выбранного датчика', groups: ['m73', 'vaz_kline', 'vag', 'obd2'] },
  { id: 'o2-volt2', title: 'Датчик кислорода 2', category: 'fuel', desc: 'Датчик после катализатора (В)', groups: ['m73', 'obd2'], obdCheck: (hasPid) => hasPid('15') },
  { id: 'lambda-corr', title: 'Коррекция смеси', category: 'fuel', desc: 'Текущий коэффициент регулирования топлива', groups: ['m73', 'vaz_kline'] },
  { id: 'target-lambda', title: 'Целевой состав смеси', category: 'fuel', desc: 'Заданный блоком состав топливной смеси', groups: ['m73', 'obd2'], obdCheck: (hasPid) => hasPid('44') },
  { id: 'purge-rate', title: 'Продувка адсорбера', category: 'fuel', desc: 'Степень открытия клапана продувки бака (%)', groups: ['m73', 'obd2'], obdCheck: (hasPid) => hasPid('2E') },
  { id: 'altitude', title: 'Поправка по высоте', category: 'air', desc: 'Коррекция топлива по атмосферному давлению', groups: ['m73'] },
  { id: 'ecu-flags', title: 'Режимы работы двигателя', category: 'main', desc: 'Индикаторы холостого хода, вентиляторов и Check Engine', groups: ['m73', 'vaz_kline'], defaultSize: 'wide' },
  { id: 'logger-card', title: 'Запись поездки (CSV)', category: 'main', desc: 'Запись поездки, автозапись и экспорт в CSV', groups: ['m73', 'vaz_kline', 'vag', 'obd2'], defaultSize: 'wide', system: true }
];

const DEFAULT_GROUP_LAYOUTS = {
  m73: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'misfires', size: 'wide' },
    { id: 'maf', size: 'compact' },
    { id: 'cycle-air', size: 'compact' },
    { id: 'inj-time', size: 'compact' },
    { id: 'duty', size: 'compact' },
    { id: 'mult-adapt', size: 'compact' },
    { id: 'add-adapt', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'rough-road', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'iac', size: 'compact' },
    { id: 'frl-load', size: 'compact' },
    { id: 'calc-load', size: 'compact' },
    { id: 'o2-volt', size: 'compact' },
    { id: 'o2-volt2', size: 'compact' },
    { id: 'lambda-corr', size: 'compact' },
    { id: 'target-lambda', size: 'compact' },
    { id: 'purge-rate', size: 'compact' },
    { id: 'altitude', size: 'compact' },
    { id: 'ecu-flags', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ],
  vaz_kline: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'maf', size: 'compact' },
    { id: 'cycle-air', size: 'compact' },
    { id: 'inj-time', size: 'compact' },
    { id: 'duty', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'iac', size: 'compact' },
    { id: 'o2-volt', size: 'compact' },
    { id: 'ecu-flags', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ],
  vag: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'maf', size: 'compact' },
    { id: 'inj-time', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'calc-load', size: 'compact' },
    { id: 'extra-stft', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'extra-fuel-inst', size: 'compact' },
    { id: 'o2-volt', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ],
  obd2: [
    { id: 'hero-gauges', size: 'wide' },
    { id: 'temp', size: 'compact' },
    { id: 'intake-temp', size: 'compact' },
    { id: 'maf', size: 'compact' },
    { id: 'throttle', size: 'compact' },
    { id: 'voltage', size: 'compact' },
    { id: 'spark', size: 'compact' },
    { id: 'calc-load', size: 'compact' },
    { id: 'fuel-rate', size: 'compact' },
    { id: 'extra-fuel-inst', size: 'compact' },
    { id: 'extra-fuel-avg', size: 'compact' },
    { id: 'extra-map', size: 'compact' },
    { id: 'extra-boost', size: 'compact' },
    { id: 'extra-stft', size: 'compact' },
    { id: 'extra-ltft', size: 'compact' },
    { id: 'extra-fuel-level', size: 'compact' },
    { id: 'extra-oil-temp', size: 'compact' },
    { id: 'extra-cat-temp', size: 'compact' },
    { id: 'extra-ambient-temp', size: 'compact' },
    { id: 'extra-fuel-pressure', size: 'compact' },
    { id: 'extra-baro', size: 'compact' },
    { id: 'o2-volt', size: 'wide' },
    { id: 'logger-card', size: 'wide' }
  ]
};

const CUSTOM_OSC_PALETTE = ['#00F5A0', '#64D2FF', '#FFD60A', '#FF9F0A', '#BF5AF2', '#30D158', '#FF6482', '#0A84FF'];

class DashboardWidgetManager {
  constructor(app) {
    this.app = app;
    this.container = null;
    this.editBar = null;
    this.galleryModal = null;
    this.isEditMode = false;
    this._activeProfile = (app && app.activeProfile) || null;
    this._activeProtocol = (app && typeof app.getActiveProtocol === 'function') ? app.getActiveProtocol() : null;
    this.activeProfileGroup = resolveProfileGroup(this._activeProfile, this._activeProtocol);
    this.storageKey = this.getStorageKeyForGroup(this.activeProfileGroup);
    this._hiddenByCapability = [];
    this.customWidgetsCatalog = [];
    this._removedCustomIds = this._loadRemovedCustomIds();
    this._liveLoggerCard = null;
    this.standardWidgetsCatalog = STANDARD_WIDGETS_CATALOG;
    
    // Универсальный осциллограф (динамический словарь: базовые + OBD-II + импортированные OBDb/Torque)
    this.oscChannels = { ...OSC_CHANNELS };
    let savedChannel = 'o2Volt';
    let savedPoints = 90;
    let savedAutoScale = true;
    try {
      savedChannel = localStorage.getItem('carlab_osc_channel') || 'o2Volt';
      if (savedChannel === 'knockVolt') {
        savedChannel = 'sparkRetard';
        localStorage.setItem('carlab_osc_channel', savedChannel);
      } else if (!this.oscChannels[savedChannel] && !String(savedChannel).startsWith('custom:')) {
        savedChannel = 'o2Volt';
        localStorage.setItem('carlab_osc_channel', savedChannel);
      }
      const parsedPts = parseInt(localStorage.getItem('carlab_osc_points') || '90', 10);
      savedPoints = (parsedPts === 45 || parsedPts === 90 || parsedPts === 180) ? parsedPts : 90;
      savedAutoScale = localStorage.getItem('carlab_osc_autoscale') !== 'false';
    } catch (e) {}
    this._savedOscChannel = savedChannel;
    this.oscChannel = this.oscChannels[savedChannel] ? savedChannel : 'o2Volt';
    this.maxOscPoints = savedPoints;
    this.isOscPaused = false;
    this.isOscAutoScale = savedAutoScale;
    this.oscHistory = [];
    
    // Совместимость с предыдущим O2
    this.o2History = this.oscHistory;
    this.maxO2Points = this.maxOscPoints;
    this.o2Canvas = null;
    this.o2Ctx = null;
    this.modalCanvas = null;
    this.modalCtx = null;
    this.lastOscRender = 0;
    this._dashPaneEl = null;
    this._oscTileSize = { w: 0, h: 0 };
    this._oscModalSize = { w: 0, h: 0 };
    this._oscPointsX = new Float32Array(256);
    this._oscPointsY = new Float32Array(256);
    this._oscColorCache = new Map();
    this._oscGradCache = { tile: null, modal: null };

    // Каталог дополнительных и OBD-II датчиков, доступных для единой сетки #dashboardGrid и галереи
    this.extraSensorsCatalog = [
      { id: 'extra-fuel-inst', title: 'Мгновенный расход', desc: 'Мгновенный расход топлива в движении (л/100км)', unit: 'л/100км', field: 'fuelInst100', category: 'fuel', decimals: 1, groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: _obdHasFuelPer100 },
      { id: 'extra-fuel-avg', title: 'Средний расход', desc: 'Средний расход топлива за текущую поездку (л/100км)', unit: 'л/100км', field: 'fuelAvg100', category: 'fuel', decimals: 1, groups: ['m73', 'vaz_kline', 'vag', 'obd2'], obdCheck: _obdHasFuelPer100 },
      { id: 'extra-map', title: 'Давление впуска', desc: 'Абсолютное давление во впускном коллекторе', unit: 'кПа', field: 'mapKpa', category: 'air', decimals: 0, groups: ['obd2'], obdCheck: (hasPid) => hasPid('0B') },
      { id: 'extra-boost', title: 'Наддув', desc: 'Избыточное давление наддува / разрежение во впуске', unit: 'кПа', field: 'boostKpa', category: 'air', decimals: 1, groups: ['obd2'], obdCheck: (hasPid) => hasPid('0B') },
      { id: 'extra-stft', title: 'Коррекция (кр.)', desc: 'Краткосрочная коррекция топливоподачи (%)', unit: '%', field: 'stft', category: 'fuel', decimals: 2, groups: ['vag', 'obd2'], obdCheck: (hasPid) => hasPid('06') },
      { id: 'extra-ltft', title: 'Коррекция (долг.)', desc: 'Долгосрочная коррекция топливоподачи (%)', unit: '%', field: 'ltft', category: 'fuel', decimals: 2, groups: ['obd2'], obdCheck: (hasPid) => hasPid('07') },
      { id: 'extra-fuel-level', title: 'Уровень топлива', desc: 'Остаток топлива в баке (%)', unit: '%', field: 'fuelLevel', category: 'fuel', decimals: 1, groups: ['obd2'], obdCheck: (hasPid) => hasPid('2F') },
      { id: 'extra-oil-temp', title: 'Температура масла', desc: 'Температура моторного масла', unit: '°C', field: 'oilTemp', category: 'ignition', decimals: 0, groups: ['obd2'], obdCheck: (hasPid) => hasPid('5C') },
      { id: 'extra-cat-temp', title: 'Катализатор', desc: 'Температура каталитического нейтрализатора', unit: '°C', field: 'catTemp1', category: 'ignition', decimals: 1, groups: ['obd2'], obdCheck: (hasPid) => hasPid('3C') },
      { id: 'extra-ambient-temp', title: 'Наружный воздух', desc: 'Температура воздуха за бортом', unit: '°C', field: 'ambientTemp', category: 'air', decimals: 0, groups: ['obd2'], obdCheck: (hasPid) => hasPid('46') },
      { id: 'extra-fuel-pressure', title: 'Давление топлива', desc: 'Давление в топливной магистрали', unit: 'кПа', field: 'fuelPressureKpa', category: 'fuel', decimals: 0, groups: ['obd2'], obdCheck: (hasPid) => hasPid('0A') },
      { id: 'extra-baro', title: 'Атмосф. давление', desc: 'Барометрическое давление окружающей среды', unit: 'кПа', field: 'baroKpa', category: 'air', decimals: 0, groups: ['obd2'], obdCheck: (hasPid) => hasPid('33') },
      { id: 'extra-run-time', title: 'Время после пуска', desc: 'Время работы двигателя с момента запуска (с)', unit: 'с', field: 'runTimeSec', category: 'main', decimals: 0, groups: ['obd2'], obdCheck: (hasPid) => hasPid('1F') },
      { id: 'extra-power', title: 'Расчётная мощность', desc: 'Оценочная мощность двигателя по расходу воздуха (л.с.)', unit: 'л.с.', field: 'enginePower', category: 'dynamics', decimals: 1, groups: ['m73', 'vaz_kline', 'obd2'], obdCheck: (hasPid) => hasPid('0C') && (hasPid('10') || hasPid('0B')) },
      { id: 'extra-torque', title: 'Крутящий момент', desc: 'Оценочный крутящий момент двигателя (Н·м)', unit: 'Н·м', field: 'engineTorque', category: 'dynamics', decimals: 1, groups: ['m73', 'vaz_kline', 'obd2'], obdCheck: (hasPid) => hasPid('0C') && (hasPid('10') || hasPid('0B')) },
      { id: 'extra-idle-target', title: 'Желаемые обороты ХХ', unit: 'об/мин', field: 'idleTarget', category: 'dynamics', decimals: 0, groups: ['m73', 'vaz_kline'] },
      { id: 'extra-idle-rpm', title: 'Обороты холостого хода', unit: 'об/мин', field: 'idleRpm', category: 'dynamics', decimals: 0, groups: ['m73', 'vaz_kline'] },
      { id: 'extra-air-idle', title: 'Желаемый воздух на ХХ', unit: 'кг/ч', field: 'airTargetIdle', category: 'air', decimals: 2, groups: ['m73'] },
      { id: 'extra-idle-adapt', title: 'Адаптация холостого хода', unit: '%', field: 'idleAdapt', category: 'dynamics', decimals: 2, groups: ['m73'] },
      { id: 'extra-idle-torque-i', title: 'Коррекция ХХ (плавная)', unit: '%', field: 'idleTorqueI', category: 'dynamics', decimals: 2, groups: ['m73'] },
      { id: 'extra-idle-torque-pd', title: 'Коррекция ХХ (быстрая)', unit: '%', field: 'idleTorquePD', category: 'dynamics', decimals: 2, groups: ['m73'] },
      { id: 'extra-o2-period', title: 'Период датчика кислорода 1', unit: 'с', field: 'o2Period', category: 'fuel', decimals: 2, groups: ['m73'] },
      { id: 'extra-o2-2-delay', title: 'Отклик датчика кислорода 2', unit: 'с', field: 'o2_2_integralDelay', category: 'fuel', decimals: 2, groups: ['m73'] },
      { id: 'extra-damper-adapt', title: 'Адаптация коленвала', unit: 'об/с²', field: 'damperAdapt', category: 'dynamics', decimals: 1, groups: ['m73'] },
      { id: 'extra-unbalance-rpm', title: 'Неравномерность коленвала', unit: 'об/с²', field: 'unbalanceRpm', category: 'dynamics', decimals: 1, groups: ['m73'] },
      { id: 'extra-temp-start', title: 'Температура при пуске', unit: '°C', field: 'tempAtStart', category: 'ignition', decimals: 1, groups: ['m73'] },
      { id: 'extra-time-reset', title: 'Время после сброса (мин)', unit: 'мин', field: 'timeSinceReset', category: 'main', decimals: 0, groups: ['m73'] },
      { id: 'extra-time-reset-hours', title: 'Время после сброса (ч)', unit: 'ч', field: 'timeSinceResetHours', category: 'main', decimals: 1, groups: ['m73'] }
    ];

    this.flagsStorageKey = 'carlab_flags_layout_v1';
    this.flagsModal = null;
    this.flagsCatalog = [
      { id: 'flagIdle', label: 'Холостой ход', groups: ['m73', 'vaz_kline'] },
      { id: 'flagLambda', label: 'Контроль смеси', groups: ['m73', 'vaz_kline'] },
      { id: 'flagKnock', label: 'Датчик детонации', groups: ['m73', 'vaz_kline'] },
      { id: 'flagFuelCut', label: 'Отсечка топлива', groups: ['m73', 'vaz_kline'] },
      { id: 'flagPump', label: 'Бензонасос', groups: ['m73', 'vaz_kline'] },
      { id: 'flagFan1', label: 'Вентилятор 1', groups: ['m73', 'vaz_kline'] },
      { id: 'flagFan2', label: 'Вентилятор 2', groups: ['m73', 'vaz_kline'] },
      { id: 'flagMil', label: 'Check Engine', alert: true, groups: ['m73', 'vaz_kline'] },
      { id: 'flagO2Ready', label: 'Лямбда 1 готова', groups: ['m73'] },
      { id: 'flagAc', label: 'Кондиционер', groups: ['m73'] },
      { id: 'flagFullLoad', label: 'Полная нагрузка', groups: ['m73', 'vaz_kline'] },
      { id: 'flagPurgeActive', label: 'Продувка бака', groups: ['m73'] },
      { id: 'flagRoughRoad', label: 'Неровная дорога', groups: ['m73'] },
      { id: 'flagO2Loop2', label: 'Контроль ката', groups: ['m73'] }
    ];
    this.flagsLayout = this._loadFlagsLayout();

    // Перерисовка canvas осциллографа при смене ориентации или размера окна (debounce 120 мс)
    this._resizeTimer = null;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onResize = () => {
        if (this._resizeTimer) clearTimeout(this._resizeTimer);
        this._resizeTimer = setTimeout(() => {
          this._resizeTimer = null;
          this._invalidateOscLayoutCache();
          if (this.o2Canvas || this.modalCanvas) {
            this.drawOscilloscope();
          }
        }, 120);
      };
      window.addEventListener('resize', onResize, { passive: true });
      window.addEventListener('orientationchange', onResize, { passive: true });
    }
  }

  init() {
    if (this._initialized) return;
    this.container = document.getElementById('dashboardGrid');
    this._dashPaneEl = document.getElementById('tab-dashboard');
    this.editBar = document.getElementById('dashboardEditBar');
    this.galleryModal = document.getElementById('modalWidgetGallery');
    this.o2Canvas = document.getElementById('canvasO2');
    if (this.o2Canvas) {
      this.o2Ctx = this.o2Canvas.getContext('2d');
    }

    if (!this.container) return;
    this._initialized = true;

    // Сохраняем заводские шаблоны всех стандартных виджетов прямо из DOM перед любыми изменениями
    this.standardTemplates = new Map();
    Array.from(this.container.querySelectorAll('.dashboard-widget')).forEach(w => {
      const id = w.getAttribute('data-widget-id');
      if (id) {
        if (id === 'logger-card') {
          this._liveLoggerCard = w;
        }
        const clone = w.cloneNode ? w.cloneNode(true) : null;
        if (clone) {
          clone.querySelectorAll('.widget-action-btn').forEach(b => b.remove());
          clone.classList.remove('is-dragging', 'widget-entering', 'widget-leaving');
        }
        this.standardTemplates.set(id, {
          html: clone ? clone.innerHTML : w.innerHTML,
          defaultSize: w.classList.contains('widget-wide') ? 'wide' : 'compact',
          title: w.getAttribute('data-title') || id
        });
      }
    });

    // Инициализация виджетов и добавление кнопок управления
    this._setupWidgets();

    // Привязка событий взаимодействия
    this._bindEvents();

    // Инициализация универсального осциллографа
    this._initOscilloscope();

    // Загрузка раскладки и фильтрация виджетов/осциллографа под активный профиль
    const initProfile = (this.app && this.app.activeProfile) || this._activeProfile;
    const initProto = (this.app && typeof this.app.getActiveProtocol === 'function')
      ? this.app.getActiveProtocol()
      : this._activeProtocol;
    if (this.standardTemplates.size > 0 || initProfile) {
      this.applyProfileContext(initProfile, initProto, { initialInit: true });
    } else {
      this._loadSavedLayout();
      this.applyFlagsLayout(true);
    }
  }

  getStorageKeyForGroup(group) {
    return PROFILE_GROUP_STORAGE_KEYS[group] || PROFILE_GROUP_STORAGE_KEYS.m73;
  }

  _loadRemovedCustomIds() {
    try {
      if (typeof localStorage === 'undefined') return new Set();
      const raw = localStorage.getItem(REMOVED_CUSTOM_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.filter(x => typeof x === 'string')) : new Set();
    } catch (e) {
      return new Set();
    }
  }

  _saveRemovedCustomIds() {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(REMOVED_CUSTOM_STORAGE_KEY, JSON.stringify(Array.from(this._removedCustomIds)));
    } catch (e) {}
  }

  _getObdFilterPredicate(group, protocol = null) {
    if (group !== 'obd2') return null;
    const obdProto = getObdProtocolSource(protocol);
    if (obdProto && obdProto.isInitialized && obdProto.supportedMode01Pids && obdProto.supportedMode01Pids.size > 0) {
      const pids = obdProto.supportedMode01Pids;
      return (hex) => pids.has(hex);
    }
    return null;
  }

  _rebuildCustomWidgetsCatalog(profile = null, protocol = null) {
    const group = resolveProfileGroup(profile, protocol);
    if (group !== 'obd2') {
      this.customWidgetsCatalog = [];
      return this.customWidgetsCatalog;
    }
    const obdProto = getObdProtocolSource(protocol);
    const customList = (obdProto && Array.isArray(obdProto.customPids))
      ? obdProto.customPids
      : ((profile && Array.isArray(profile.customPids)) ? profile.customPids : []);

    const out = [];
    const seen = new Set();
    for (const cp of customList) {
      if (!cp || !cp.id || seen.has(cp.id)) continue;
      seen.add(cp.id);
      const id = `custom:${cp.id}`;
      out.push({
        id,
        customId: cp.id,
        title: String(cp.shortTitle || cp.title || cp.id),
        desc: String(cp.title || `Пользовательский датчик${cp.unit ? ` (${cp.unit})` : ''}`),
        unit: String(cp.unit || ''),
        decimals: Number.isFinite(cp.decimals) ? cp.decimals : 2,
        category: 'custom',
        groups: ['obd2'],
        isCustom: true,
        supported: cp.supported !== false
      });
    }
    this.customWidgetsCatalog = out;
    return out;
  }

  getWidgetMeta(widgetId) {
    if (!widgetId) return null;
    const std = this.standardWidgetsCatalog.find(w => w.id === widgetId);
    if (std) return std;
    const extra = this.extraSensorsCatalog.find(w => w.id === widgetId);
    if (extra) return extra;
    const custom = this.customWidgetsCatalog.find(w => w.id === widgetId);
    if (custom) return custom;
    return null;
  }

  isWidgetSupported(widgetId, profile = this._activeProfile, protocol = this._activeProtocol) {
    const group = resolveProfileGroup(profile, protocol);
    const meta = this.getWidgetMeta(widgetId);
    if (!meta) return false;
    if (meta.isCustom) {
      return group === 'obd2' && meta.supported !== false;
    }
    if (Array.isArray(meta.groups) && !meta.groups.includes(group)) {
      return false;
    }
    if (group === 'obd2' && typeof meta.obdCheck === 'function') {
      const hasPid = this._getObdFilterPredicate(group, protocol);
      if (hasPid && !meta.obdCheck(hasPid)) {
        return false;
      }
    }
    return true;
  }

  getSupportedWidgetsCatalog(profile = this._activeProfile, protocol = this._activeProtocol) {
    const all = [
      ...this.standardWidgetsCatalog,
      ...this.extraSensorsCatalog,
      ...this.customWidgetsCatalog
    ];
    return all.filter(item => this.isWidgetSupported(item.id, profile, protocol));
  }

  _clearContainerChildren() {
    if (!this.container) return;
    if (this._liveLoggerCard && this._liveLoggerCard.parentNode === this.container) {
      this._liveLoggerCard.remove();
    }
    Array.from(this.container.children || []).forEach(ch => {
      if (ch && typeof ch.remove === 'function') ch.remove();
    });
    this.container.innerHTML = '';
  }

  _buildWidgetElement(item, size = 'compact') {
    if (item.id === 'logger-card' && this._liveLoggerCard) {
      this._liveLoggerCard.className = `dashboard-widget ${size === 'wide' ? 'widget-wide' : 'widget-compact'}`;
      this._liveLoggerCard.setAttribute('data-widget-id', 'logger-card');
      this._attachWidgetControls(this._liveLoggerCard);
      return this._liveLoggerCard;
    }

    const widgetEl = document.createElement('div');
    const resolvedSize = size || item.defaultSize || 'compact';
    widgetEl.className = `dashboard-widget ${resolvedSize === 'wide' ? 'widget-wide' : 'widget-compact'}`;
    widgetEl.setAttribute('data-widget-id', item.id);
    widgetEl.setAttribute('data-title', item.title || item.id);

    const isExtraOrCustom = Boolean(item.isCustom || this.extraSensorsCatalog.some(s => s.id === item.id));
    if (isExtraOrCustom) {
      const card = document.createElement('div');
      card.className = 'glass-card metric-tile';
      const lbl = document.createElement('span');
      lbl.className = 'tile-label';
      lbl.textContent = String(item.title || '');
      const valWrap = document.createElement('div');
      valWrap.className = 'tile-val-wrap';
      const valSpan = document.createElement('span');
      valSpan.className = 'tile-num';
      valSpan.id = item.isCustom ? `val_custom_${item.customId}` : `val_${item.id}`;
      valSpan.textContent = item.isCustom ? '—' : '0';
      const unitSpan = document.createElement('span');
      unitSpan.className = 'tile-unit';
      let dispUnit = String(item.unit || '');
      if (dispUnit && typeof window !== 'undefined' && window.UnitConverter && typeof window.UnitConverter.getDisplayUnit === 'function') {
        const prefs = (this.app && this.app.unitPrefs) || null;
        dispUnit = window.UnitConverter.getDisplayUnit(dispUnit, prefs);
      }
      unitSpan.textContent = dispUnit;
      valWrap.appendChild(valSpan);
      valWrap.appendChild(unitSpan);
      card.appendChild(lbl);
      card.appendChild(valWrap);
      widgetEl.appendChild(card);
    } else {
      const tpl = this.standardTemplates && this.standardTemplates.get(item.id);
      if (tpl) {
        widgetEl.innerHTML = tpl.html;
      } else {
        const card = document.createElement('div');
        card.className = 'glass-card metric-tile';
        const lbl = document.createElement('span');
        lbl.className = 'tile-label';
        lbl.textContent = String(item.title || item.id);
        const valWrap = document.createElement('div');
        valWrap.className = 'tile-val-wrap';
        const valSpan = document.createElement('span');
        valSpan.className = 'tile-num';
        valSpan.textContent = '—';
        valWrap.appendChild(valSpan);
        card.appendChild(lbl);
        card.appendChild(valWrap);
        widgetEl.appendChild(card);
      }
    }

    this._attachWidgetControls(widgetEl);
    return widgetEl;
  }

  _readSavedLayoutForGroup(group) {
    const key = this.getStorageKeyForGroup(group);
    let raw = null;
    let saved = null;
    try {
      raw = localStorage.getItem(key);
      if (!raw) return null;
      saved = JSON.parse(raw);
    } catch (e) {
      try { localStorage.removeItem(key); } catch (err) {}
      return null;
    }
    if (!Array.isArray(saved) || saved.length === 0) {
      try { localStorage.removeItem(key); } catch (e) {}
      return null;
    }

    const hasAddAdaptInSaved = saved.some(item => item && item.id === 'add-adapt');
    const seenIds = new Set();
    const cleaned = [];

    for (const item of saved) {
      if (!item || typeof item.id !== 'string') continue;
      let targetId = item.id;
      if (group === 'm73' && targetId === 'extra-idle-air-offset') {
        if (hasAddAdaptInSaved) continue;
        targetId = 'add-adapt';
      }
      if (seenIds.has(targetId)) continue;
      const isCustomId = targetId.startsWith('custom:');
      const meta = this.getWidgetMeta(targetId);
      if (!meta && !(group === 'obd2' && isCustomId)) continue;
      if (meta && !meta.isCustom && Array.isArray(meta.groups) && !meta.groups.includes(group)) continue;
      seenIds.add(targetId);
      cleaned.push({
        id: targetId,
        size: item.size === 'wide' ? 'wide' : 'compact'
      });
    }

    if (cleaned.length === 0) {
      try { localStorage.removeItem(key); } catch (e) {}
      return null;
    }
    return cleaned;
  }

  /**
   * Перестраивает #dashboardGrid, галерею, флаги и осциллограф под активный профиль и возможности ЭБУ.
   * Не перезаписывает сохранённые раскладки других групп и не стирает временно скрытые по PID виджеты.
   */
  applyProfileContext(profile = null, protocol = null, options = null) {
    const opts = options || {};
    if (this._pendingRemovals && this._pendingRemovals.size > 0) {
      this._pendingRemovals.forEach(entry => entry.cancel());
      this._pendingRemovals.clear();
    }

    this._activeProfile = profile || this._activeProfile || null;
    this._activeProtocol = protocol || this._activeProtocol || null;

    const group = resolveProfileGroup(this._activeProfile, this._activeProtocol);
    this.activeProfileGroup = group;
    this.storageKey = this.getStorageKeyForGroup(group);

    this._rebuildCustomWidgetsCatalog(this._activeProfile, this._activeProtocol);

    if (this.container) {
      const savedLayout = opts.forceDefault ? null : this._readSavedLayoutForGroup(group);
      const baseLayout = savedLayout
        ? savedLayout.map(x => ({ id: x.id, size: x.size }))
        : (DEFAULT_GROUP_LAYOUTS[group] || DEFAULT_GROUP_LAYOUTS.m73).map(x => ({ id: x.id, size: x.size }));

      // Гарантируем наличие системной карточки логгера
      if (!baseLayout.some(x => x.id === 'logger-card')) {
        baseLayout.push({ id: 'logger-card', size: 'wide' });
      }

      // В режиме OBD-II автоматически добавляем новые поддерживаемые custom:* PID (если пользователь их не удалял)
      if (group === 'obd2' && this.customWidgetsCatalog.length > 0) {
        const presentIds = new Set(baseLayout.map(x => x.id));
        const toInsert = [];
        for (const cw of this.customWidgetsCatalog) {
          if (cw.supported === false) continue;
          if (!presentIds.has(cw.id) && !this._removedCustomIds.has(cw.id)) {
            toInsert.push({ id: cw.id, size: 'compact' });
            presentIds.add(cw.id);
          }
        }
        if (toInsert.length > 0) {
          let insertIdx = baseLayout.findIndex(x => x.id === 'o2-volt' || x.id === 'logger-card');
          if (insertIdx < 0) insertIdx = baseLayout.length;
          baseLayout.splice(insertIdx, 0, ...toInsert);
        }
      }

      const visibleItems = [];
      const hiddenItems = [];
      for (const entry of baseLayout) {
        if (this.isWidgetSupported(entry.id, this._activeProfile, this._activeProtocol)) {
          visibleItems.push(entry);
        } else {
          // Сохраняем временно скрытый по возможностям конкретного ЭБУ (или другого custom-профиля) виджет
          hiddenItems.push({ id: entry.id, size: entry.size });
        }
      }
      this._hiddenByCapability = hiddenItems;

      this._clearContainerChildren();
      for (const entry of visibleItems) {
        const meta = this.getWidgetMeta(entry.id) || { id: entry.id, title: entry.id };
        const el = this._buildWidgetElement(meta, entry.size);
        this.container.appendChild(el);
      }

      this._activeSensorsDirty = true;
      this._cachedActiveSensors = null;
      this._valO2VoltEl = null;
      this._hudElements = null;

      this.o2Canvas = document.getElementById('canvasO2');
      this.o2Ctx = this.o2Canvas ? this.o2Canvas.getContext('2d') : null;
      this._invalidateOscLayoutCache();
      this._bindOscWidgetEvents(this.container);
      this.applyFlagsLayout(true);
    }

    this.syncOscChannelsForProfile(this._activeProfile, this._activeProtocol);

    if (this.galleryModal && this.galleryModal.classList.contains('open')) {
      this._populateGallery();
    }

    if (!opts.initialInit && this.app && typeof this.app.initElements === 'function') {
      this.app.initElements();
      const activeProto = this._activeProtocol || (typeof this.app.getActiveProtocol === 'function' ? this.app.getActiveProtocol() : this.app.m73);
      if (activeProto && activeProto.latestData && ((this.app.elm && this.app.elm.isConnected) || (activeProto._lastFrame2101At > 0) || (activeProto.latestData.timestamp > 0))) {
        this.app.updateDashboardUI(activeProto.latestData, { skipOscFeed: true });
      }
    }
  }

  refreshUnits() {
    this._activeSensorsDirty = true;
    const allDynamic = [...this.extraSensorsCatalog, ...this.customWidgetsCatalog];
    const prefs = (this.app && this.app.unitPrefs) || null;
    for (const s of allDynamic) {
      if (!s.unit) continue;
      const elId = s.isCustom ? `val_custom_${s.customId}` : `val_${s.id}`;
      const el = document.getElementById(elId);
      if (!el) continue;
      const unitEl = el.parentNode && el.parentNode.querySelector ? el.parentNode.querySelector('.tile-unit') : null;
      if (unitEl && typeof window !== 'undefined' && window.UnitConverter && typeof window.UnitConverter.getDisplayUnit === 'function') {
        unitEl.textContent = window.UnitConverter.getDisplayUnit(s.unit, prefs);
      }
    }
  }

  _setupWidgets() {
    const widgets = Array.from(this.container.querySelectorAll('.dashboard-widget'));
    widgets.forEach(w => {
      this._attachWidgetControls(w);
      if (w.getAttribute('data-widget-id') === 'o2-volt') {
        this._bindOscWidgetEvents(w);
      }
    });
  }

  _attachWidgetControls(widgetEl) {
    if (widgetEl.querySelector('.widget-btn-resize')) return;

    // Кнопка переключения размера (1 колонка ↔ во всю ширину)
    const btnResize = document.createElement('button');
    btnResize.className = 'widget-action-btn widget-btn-resize';
    btnResize.setAttribute('type', 'button');
    btnResize.setAttribute('aria-label', 'Изменить размер');
    btnResize.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
    btnResize.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleWidgetSize(widgetEl);
    });

    // Карточка логгера является системной — запрещаем её случайное удаление
    if (widgetEl.getAttribute('data-widget-id') === 'logger-card') {
      widgetEl.appendChild(btnResize);
      return;
    }

    if (!widgetEl.querySelector('.widget-btn-remove')) {
      // Кнопка удаления (скрытия)
      const btnRemove = document.createElement('button');
      btnRemove.className = 'widget-action-btn widget-btn-remove';
      btnRemove.setAttribute('type', 'button');
      btnRemove.setAttribute('aria-label', 'Скрыть виджет');
      btnRemove.innerHTML = '✕';
      btnRemove.addEventListener('click', (e) => {
        e.stopPropagation();
        this.removeWidget(widgetEl);
      });
      widgetEl.appendChild(btnRemove);
    }

    widgetEl.appendChild(btnResize);
  }

  _bindEvents() {
    // Кнопка включения режима кастомизации в шапке
    const btnCustomize = document.getElementById('btnCustomizeDash');
    if (btnCustomize) {
      btnCustomize.addEventListener('click', () => this.toggleEditMode());
    }

    // Кнопка «Готово»
    const btnDone = document.getElementById('btnDoneDashboard');
    if (btnDone) {
      btnDone.addEventListener('click', () => this.exitEditMode());
    }

    // Кнопка «+ Добавить датчик»
    const btnAdd = document.getElementById('btnAddWidget');
    if (btnAdd) {
      btnAdd.addEventListener('click', () => this.openGallery());
    }

    // Кнопка «Сброс»
    const btnReset = document.getElementById('btnResetDashboard');
    if (btnReset) {
      btnReset.addEventListener('click', async () => {
        const msg = 'Сбросить расположение и состав виджетов к заводскому виду?';
        const ok = (this.app && typeof this.app.showConfirm === 'function')
          ? await this.app.showConfirm(msg, { title: 'Сброс панели', confirmText: 'Сбросить', danger: true })
          : confirm(msg);
        if (ok) {
          this.resetLayout();
        }
      });
    }

    // Закрытие модального окна галереи
    const btnCloseGallery = document.getElementById('btnCloseGallery');
    if (btnCloseGallery) {
      btnCloseGallery.addEventListener('click', () => this.closeGallery());
    }
    if (this.galleryModal) {
      this.galleryModal.addEventListener('click', (e) => {
        if (e.target === this.galleryModal) this.closeGallery();
      });
    }

    // Поиск по галерее виджетов
    const gallerySearch = document.getElementById('gallerySearchInput');
    if (gallerySearch) {
      gallerySearch.addEventListener('input', (e) => this._filterGallery(e.target.value));
    }

    // Нажатие и удержание для входа в режим редактирования как в iOS
    this._bindLongPress();

    // Touch Drag & Drop перетаскивание на iPhone с задержкой 0.5с и прямым обменом
    this._bindTouchDrag();

    // Настройка порядка и состава флагов ЭБУ
    this._bindFlagsModalEvents();
  }

  _bindLongPress() {
    let pressTimer = null;
    let startX = 0;
    let startY = 0;

    this.container.addEventListener('touchstart', (e) => {
      if (this.isEditMode) return;
      if (e.touches.length > 1) {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        return;
      }
      if (e.target.closest('button, input, a, select')) return;

      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }

      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;

      pressTimer = setTimeout(() => {
        pressTimer = null;
        const dashPane = document.getElementById('tab-dashboard');
        if (!dashPane || !dashPane.classList.contains('active')) return;
        if (navigator.vibrate) navigator.vibrate(50);
        this.enterEditMode();
      }, 700);
    }, { passive: true });

    this.container.addEventListener('touchmove', (e) => {
      if (pressTimer) {
        const touch = e.touches[0];
        if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > 10) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      }
    }, { passive: true });

    this.container.addEventListener('touchend', () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    }, { passive: true });

    this.container.addEventListener('touchcancel', () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    }, { passive: true });
  }

  _bindTouchDrag() {
    let draggedEl = null;
    let initialX = 0;
    let initialY = 0;
    let touchTarget = null;
    let holdTimer = null;
    let canDrag = false;
    let currentDropTarget = null;
    let mouseTarget = null;
    let mouseHoldTimer = null;
    let isMouseDragging = false;
    let mouseInitialX = 0;
    let mouseInitialY = 0;
    let autoScrollTimer = null;
    let lastClientX = 0;
    let lastClientY = 0;

    const stopAutoScroll = () => {
      if (autoScrollTimer) {
        clearInterval(autoScrollTimer);
        autoScrollTimer = null;
      }
    };

    const startAutoScrollIfNeeded = (isMouse) => {
      const scrollView = this.container.closest('.app-scroll-view') || document.querySelector('.app-scroll-view');
      if (!scrollView) return;
      const stepScroll = () => {
        if (!draggedEl || !this.isEditMode) {
          stopAutoScroll();
          return;
        }
        let deltaY = 0;
        if (lastClientY > window.innerHeight - 115) deltaY = 10;
        else if (lastClientY < 115) deltaY = -10;
        if (deltaY === 0) {
          stopAutoScroll();
          return;
        }
        const prevTop = scrollView.scrollTop;
        scrollView.scrollBy({ top: deltaY, behavior: 'auto' });
        const scrolled = scrollView.scrollTop - prevTop;
        if (scrolled !== 0) {
          if (isMouse) {
            mouseInitialY -= scrolled;
            draggedEl.style.transform = `translate3d(${lastClientX - mouseInitialX}px, ${lastClientY - mouseInitialY}px, 0) scale(1.06)`;
          } else {
            initialY -= scrolled;
            draggedEl.style.transform = `translate3d(${lastClientX - initialX}px, ${lastClientY - initialY}px, 0) scale(1.06)`;
          }
        }
      };
      if (lastClientY > window.innerHeight - 115 || lastClientY < 115) {
        if (!autoScrollTimer) {
          autoScrollTimer = setInterval(stepScroll, 24);
        }
      } else {
        stopAutoScroll();
      }
    };

    const cleanupDrag = () => {
      stopAutoScroll();
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (mouseHoldTimer) {
        clearTimeout(mouseHoldTimer);
        mouseHoldTimer = null;
      }
      if (currentDropTarget) {
        currentDropTarget.classList.remove('is-drop-target');
        currentDropTarget = null;
      }
      if (draggedEl) {
        draggedEl.classList.remove('is-dragging');
        draggedEl.style.transform = '';
        draggedEl.style.zIndex = '';
        draggedEl.style.pointerEvents = '';
        draggedEl = null;
      }
      touchTarget = null;
      mouseTarget = null;
      canDrag = false;
      isMouseDragging = false;
    };
    this._cleanupDrag = cleanupDrag;

    const handleDragEnd = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }

      if (canDrag && draggedEl) {
        if (currentDropTarget && currentDropTarget !== draggedEl && currentDropTarget.parentNode === this.container) {
          // Прямой обмен местами (Swap) двух блоков без промежуточных скачков!
          const parent = this.container;
          const nextDragged = draggedEl.nextSibling;
          const nextTarget = currentDropTarget.nextSibling;

          if (nextDragged === currentDropTarget) {
            parent.insertBefore(currentDropTarget, draggedEl);
          } else if (nextTarget === draggedEl) {
            parent.insertBefore(draggedEl, currentDropTarget);
          } else {
            parent.insertBefore(draggedEl, nextTarget);
            parent.insertBefore(currentDropTarget, nextDragged);
          }

          // Анимация фиксации на новой позиции
          const d = draggedEl;
          const t = currentDropTarget;
          d.classList.add('widget-entering');
          t.classList.add('widget-entering');
          setTimeout(() => {
            d.classList.remove('widget-entering');
            t.classList.remove('widget-entering');
          }, 280);

          if (navigator.vibrate) navigator.vibrate(40);
          this._saveLayout();
        }
      }

      cleanupDrag();
    };

    // ================== TOUCH GESTURES (iOS) ==================
    this.container.addEventListener('touchstart', (e) => {
      if (!this.isEditMode) return;
      if (e.touches.length > 1) {
        if (!canDrag) cleanupDrag();
        return;
      }
      const widget = e.target.closest('.dashboard-widget');
      if (!widget || e.target.closest('.widget-action-btn, .flags-edit-btn')) return;

      cleanupDrag();

      touchTarget = widget;
      const touch = e.touches[0];
      initialX = touch.clientX;
      initialY = touch.clientY;
      canDrag = false;

      // 0.5 секунды удержания пальца для захвата блока
      holdTimer = setTimeout(() => {
        if (!this.isEditMode || !touchTarget) return;
        canDrag = true;
        draggedEl = touchTarget;
        draggedEl.classList.add('is-dragging');
        draggedEl.style.transform = 'translate3d(0, 0, 0) scale(1.06)';
        if (navigator.vibrate) {
          navigator.vibrate([40, 30, 40]);
        }
      }, 500);
    }, { passive: true });

    this.container.addEventListener('touchmove', (e) => {
      if (!this.isEditMode || !touchTarget) return;
      if (e.touches.length > 1 && !canDrag) {
        cleanupDrag();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - initialX;
      const dy = touch.clientY - initialY;
      const dist = Math.hypot(dx, dy);

      // Если 0.5 сек еще не прошло:
      if (!canDrag) {
        if (dist > 12) {
          if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
          }
          touchTarget = null;
        }
        return;
      }

      // Виджет активен и следует за пальцем (примагничен к нему):
      if (draggedEl) {
        if (e.cancelable) e.preventDefault();
        lastClientX = touch.clientX;
        lastClientY = touch.clientY;
        draggedEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.06)`;
        startAutoScrollIfNeeded(false);

        // Поиск целевого виджета под пальцем
        const elemBelow = document.elementFromPoint(touch.clientX, touch.clientY);
        const targetWidget = elemBelow ? elemBelow.closest('.dashboard-widget') : null;

        if (targetWidget && targetWidget !== draggedEl && targetWidget.parentNode === this.container) {
          if (currentDropTarget !== targetWidget) {
            if (currentDropTarget) currentDropTarget.classList.remove('is-drop-target');
            currentDropTarget = targetWidget;
            currentDropTarget.classList.add('is-drop-target');
            if (navigator.vibrate) navigator.vibrate(12);
          }
        } else {
          if (currentDropTarget) {
            currentDropTarget.classList.remove('is-drop-target');
            currentDropTarget = null;
          }
        }
      }
    }, { passive: false });

    this.container.addEventListener('touchend', handleDragEnd);
    this.container.addEventListener('touchcancel', cleanupDrag);

    // ================== MOUSE DRAG (DESKTOP) ==================
    this.container.addEventListener('mousedown', (e) => {
      if (!this.isEditMode || e.button !== 0) return;
      const widget = e.target.closest('.dashboard-widget');
      if (!widget || e.target.closest('.widget-action-btn, .flags-edit-btn')) return;

      cleanupDrag();

      mouseTarget = widget;
      mouseInitialX = e.clientX;
      mouseInitialY = e.clientY;
      isMouseDragging = false;

      mouseHoldTimer = setTimeout(() => {
        if (!this.isEditMode || !mouseTarget) return;
        isMouseDragging = true;
        canDrag = true;
        draggedEl = mouseTarget;
        draggedEl.classList.add('is-dragging');
        draggedEl.style.transform = 'translate3d(0, 0, 0) scale(1.06)';
      }, 350);
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isEditMode || !mouseTarget) return;
      const dx = e.clientX - mouseInitialX;
      const dy = e.clientY - mouseInitialY;

      if (!isMouseDragging) {
        if (Math.hypot(dx, dy) > 8) {
          clearTimeout(mouseHoldTimer);
          mouseHoldTimer = null;
          mouseTarget = null;
        }
        return;
      }

      if (draggedEl) {
        e.preventDefault();
        lastClientX = e.clientX;
        lastClientY = e.clientY;
        draggedEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.06)`;
        startAutoScrollIfNeeded(true);

        const elemBelow = document.elementFromPoint(e.clientX, e.clientY);
        const targetWidget = elemBelow ? elemBelow.closest('.dashboard-widget') : null;

        if (targetWidget && targetWidget !== draggedEl && targetWidget.parentNode === this.container) {
          if (currentDropTarget !== targetWidget) {
            if (currentDropTarget) currentDropTarget.classList.remove('is-drop-target');
            currentDropTarget = targetWidget;
            currentDropTarget.classList.add('is-drop-target');
          }
        } else {
          if (currentDropTarget) {
            currentDropTarget.classList.remove('is-drop-target');
            currentDropTarget = null;
          }
        }
      }
    });

    window.addEventListener('mouseup', () => {
      if (!mouseTarget && !isMouseDragging && !draggedEl && !mouseHoldTimer) return;
      if (mouseHoldTimer) {
        clearTimeout(mouseHoldTimer);
        mouseHoldTimer = null;
      }
      if (isMouseDragging) {
        handleDragEnd();
      } else {
        cleanupDrag();
      }
    });
    window.addEventListener('blur', cleanupDrag);
    window.addEventListener('contextmenu', () => {
      if (isMouseDragging || canDrag) cleanupDrag();
    });
  }

  toggleEditMode() {
    if (this.isEditMode) {
      this.exitEditMode();
    } else {
      this.enterEditMode();
    }
  }

  enterEditMode() {
    this.isEditMode = true;
    this.container.classList.add('edit-mode');
    if (this.editBar) {
      this.editBar.style.display = 'flex';
    }
    const btnCustomize = document.getElementById('btnCustomizeDash');
    if (btnCustomize) btnCustomize.classList.add('active');
  }

  exitEditMode() {
    this.isEditMode = false;
    if (this._cleanupDrag) this._cleanupDrag();
    this.container.classList.remove('edit-mode');
    if (this.editBar) {
      this.editBar.style.display = 'none';
    }
    const btnCustomize = document.getElementById('btnCustomizeDash');
    if (btnCustomize) btnCustomize.classList.remove('active');
    this._saveLayout();
  }

  toggleWidgetSize(widgetEl) {
    if (widgetEl.classList.contains('widget-wide')) {
      widgetEl.classList.remove('widget-wide');
      widgetEl.classList.add('widget-compact');
    } else {
      widgetEl.classList.remove('widget-compact');
      widgetEl.classList.add('widget-wide');
    }
    if (navigator.vibrate) navigator.vibrate(20);
    this._saveLayout();

    // Если это виджет осциллографа — перерисовываем график под новую ширину
    if (widgetEl.getAttribute('data-widget-id') === 'o2-volt') {
      this._invalidateOscLayoutCache();
      setTimeout(() => {
        this._invalidateOscLayoutCache();
        this.drawOscilloscope();
      }, 50);
    }
  }

  removeWidget(widgetEl, immediate = false) {
    const removedId = widgetEl ? widgetEl.getAttribute('data-widget-id') : null;
    if (!widgetEl || removedId === 'logger-card') return;
    if (!this._pendingRemovals) this._pendingRemovals = new Set();
    if (removedId === 'o2-volt') {
      this.o2Canvas = null;
      this.o2Ctx = null;
      this._valO2VoltEl = null;
      this._invalidateOscLayoutCache();
    }
    if (removedId && removedId.startsWith('custom:')) {
      this._removedCustomIds.add(removedId);
      this._saveRemovedCustomIds();
    }
    widgetEl.removeAttribute('data-widget-id');
    // Снимаем id со всех дочерних элементов уходящего виджета, чтобы быстрое повторное добавление не породило дублей ID
    widgetEl.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    widgetEl.classList.add('widget-leaving');
    // Сохраняем раскладку сразу, чтобы закрытие вкладки в течение 200 мс не потеряло удаление
    this._saveLayout();

    let done = false;
    const finalizeRemoval = () => {
      if (done) return;
      done = true;
      widgetEl.remove();
      this._activeSensorsDirty = true;
      if (this.app && typeof this.app.initElements === 'function') {
        this.app.initElements();
      }
    };

    if (immediate) {
      finalizeRemoval();
    } else {
      const entry = { timer: null, cancel: () => { done = true; clearTimeout(entry.timer); } };
      entry.timer = setTimeout(() => {
        this._pendingRemovals.delete(entry);
        finalizeRemoval();
      }, 200);
      this._pendingRemovals.add(entry);
    }
    if (navigator.vibrate) navigator.vibrate(30);
  }

  openGallery() {
    if (!this.galleryModal) {
      this.galleryModal = document.getElementById('modalWidgetGallery');
    }
    if (!this.galleryModal) return;

    const searchInput = document.getElementById('gallerySearchInput');
    if (searchInput) searchInput.value = '';

    this._populateGallery();
    this.galleryModal.classList.add('open');
  }

  closeGallery() {
    if (!this.galleryModal) {
      this.galleryModal = document.getElementById('modalWidgetGallery');
    }
    if (!this.galleryModal) return;

    this.galleryModal.classList.remove('open');
  }

  _populateGallery() {
    const listContainer = document.getElementById('galleryList');
    if (!listContainer) return;

    listContainer.innerHTML = '';
    const activeIds = new Set(
      Array.from(this.container.querySelectorAll('.dashboard-widget')).map(w => w.getAttribute('data-widget-id'))
    );

    const allItems = this.getSupportedWidgetsCatalog(this._activeProfile, this._activeProtocol);

    allItems.forEach(item => {
      const isAlreadyAdded = activeIds.has(item.id);
      const row = document.createElement('div');
      row.className = `gallery-item ${isAlreadyAdded ? 'item-added' : ''}`;
      row.setAttribute('data-id', item.id);
      row.setAttribute('data-title', item.title.toLowerCase());

      const infoDiv = document.createElement('div');
      infoDiv.className = 'gallery-info';
      const titleDiv = document.createElement('div');
      titleDiv.className = 'gallery-title';
      titleDiv.textContent = String(item.title || '');
      const subDiv = document.createElement('div');
      subDiv.className = 'gallery-sub';
      subDiv.textContent = String(item.desc || ('Канал ЭБУ: ' + (item.unit || '')));
      infoDiv.appendChild(titleDiv);
      infoDiv.appendChild(subDiv);

      const actionWrap = document.createElement('div');
      actionWrap.className = 'gallery-action';
      if (item.id === 'logger-card') {
        const badge = document.createElement('span');
        badge.className = 'badge-system';
        badge.textContent = 'Системный';
        actionWrap.appendChild(badge);
      } else {
        const btn = document.createElement('button');
        btn.className = isAlreadyAdded
          ? 'glass-btn btn-compact btn-gallery-remove'
          : 'glass-btn btn-compact btn-gallery-add';
        btn.type = 'button';
        btn.textContent = isAlreadyAdded ? '✕ Удалить' : '＋ Добавить';
        actionWrap.appendChild(btn);
      }
      row.appendChild(infoDiv);
      row.appendChild(actionWrap);

      const toggleAction = (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (item.id === 'logger-card') return;

        const currentlyAdded = row.classList.contains('item-added');
        if (currentlyAdded) {
          // Удалить датчик с панели прямо из галереи
          const widgetEl = this.container.querySelector(`[data-widget-id="${item.id}"]`);
          if (widgetEl) {
            this.removeWidget(widgetEl, true);
          }
          row.classList.remove('item-added');
          actionWrap.innerHTML = '<button class="glass-btn btn-compact btn-gallery-add" type="button">＋ Добавить</button>';
        } else {
          // Добавить датчик на панель прямо из галереи
          this._createAndAddWidget(item);
          row.classList.add('item-added');
          actionWrap.innerHTML = '<button class="glass-btn btn-compact btn-gallery-remove" type="button">✕ Удалить</button>';
        }
      };

      row.style.cursor = 'pointer';
      row.addEventListener('click', toggleAction);

      listContainer.appendChild(row);
    });
  }

  _filterGallery(query) {
    const q = (query || '').toLowerCase().trim();
    const rows = document.querySelectorAll('#galleryList .gallery-item');
    rows.forEach(r => {
      const title = r.getAttribute('data-title') || '';
      if (!q || title.includes(q)) {
        r.style.display = 'flex';
      } else {
        r.style.display = 'none';
      }
    });
  }

  _createAndAddWidget(item, skipSave = false) {
    const existing = this.container.querySelector(`[data-widget-id="${item.id}"]`);
    if (existing) return;

    if (item && typeof item.id === 'string' && item.id.startsWith('custom:') && this._removedCustomIds.has(item.id)) {
      this._removedCustomIds.delete(item.id);
      this._saveRemovedCustomIds();
    }

    const meta = this.getWidgetMeta(item.id) || item;
    const tpl = this.standardTemplates && this.standardTemplates.get(item.id);
    const defaultSize = (tpl && tpl.defaultSize) || meta.defaultSize || 'compact';
    const widgetEl = this._buildWidgetElement(meta, defaultSize);
    widgetEl.classList.add('widget-entering');

    this.container.appendChild(widgetEl);
    setTimeout(() => widgetEl.classList.remove('widget-entering'), 280);
    this._activeSensorsDirty = true;
    if (!skipSave) this._saveLayout();

    // Обновляем контекст canvas и список OBD-II/custom каналов, если вернули виджет осциллографа
    if (item.id === 'o2-volt') {
      this.o2Canvas = document.getElementById('canvasO2');
      this.o2Ctx = this.o2Canvas ? this.o2Canvas.getContext('2d') : null;
      this._valO2VoltEl = null;
      this._invalidateOscLayoutCache();
      this._rebuildOscSelectElements();
      this._bindOscWidgetEvents(widgetEl);
      this._updateOscUIElements();
      this._syncOscDisplaysFromHistory();
      setTimeout(() => {
        this._invalidateOscLayoutCache();
        this.drawOscilloscope();
      }, 50);
    }

    if (item.id === 'ecu-flags') {
      this.applyFlagsLayout(true);
    }

    // Повторно инициализируем кэшированные элементы в приложении и сразу заполняем последними данными активного протокола
    if (!skipSave && this.app && typeof this.app.initElements === 'function') {
      this.app.initElements();
      const proto = typeof this.app.getActiveProtocol === 'function' ? this.app.getActiveProtocol() : this.app.m73;
      if (proto && proto.latestData && (this.app.elm.isConnected || (proto._lastFrame2101At > 0) || (proto.latestData.timestamp > 0))) {
        this.app.updateDashboardUI(proto.latestData, { skipOscFeed: true });
      }
    }

    // Плавная прокрутка к добавленному виджету только если галерея закрыта
    if (!skipSave && (!this.galleryModal || !this.galleryModal.classList.contains('open'))) {
      setTimeout(() => {
        widgetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 120);
    }

    if (!skipSave && navigator.vibrate) navigator.vibrate(40);
  }

  _saveLayout() {
    if (!this.container) return;
    const widgets = Array.from(this.container.querySelectorAll('.dashboard-widget:not(.widget-leaving)'));
    const layout = widgets
      .map(w => ({
        id: w.getAttribute('data-widget-id'),
        size: w.classList.contains('widget-wide') ? 'wide' : 'compact'
      }))
      .filter(item => Boolean(item.id));

    // Сохраняем также временно скрытые из-за отсутствия PID на текущем ЭБУ карточки, чтобы не затереть раскладку для других авто
    if (Array.isArray(this._hiddenByCapability) && this._hiddenByCapability.length > 0) {
      const present = new Set(layout.map(x => x.id));
      for (const hidden of this._hiddenByCapability) {
        if (hidden && hidden.id && !present.has(hidden.id)) {
          layout.push({ id: hidden.id, size: hidden.size === 'wide' ? 'wide' : 'compact' });
          present.add(hidden.id);
        }
      }
    }

    try {
      localStorage.setItem(this.storageKey, JSON.stringify(layout));
    } catch (e) {}
  }

  _loadSavedLayout() {
    let saved = null;
    let raw = null;
    try {
      raw = localStorage.getItem(this.storageKey);
      if (raw) saved = JSON.parse(raw);
    } catch (e) {
      try { localStorage.removeItem(this.storageKey); } catch (err) {}
      return;
    }

    if (!raw) return;
    if (!saved || !Array.isArray(saved) || saved.length === 0) {
      try { localStorage.removeItem(this.storageKey); } catch (e) {}
      return;
    }

    // Восстанавливаем порядок и размеры (с мягкой миграцией дубля extra-idle-air-offset -> add-adapt)
    const existingMap = new Map();
    Array.from(this.container.querySelectorAll('.dashboard-widget')).forEach(w => {
      existingMap.set(w.getAttribute('data-widget-id'), w);
    });

    const validExtraIds = new Set(this.extraSensorsCatalog.map(s => s.id));
    const hasKnownWidget = saved.some(item => {
      if (!item || typeof item.id !== 'string') return false;
      const targetId = item.id === 'extra-idle-air-offset' ? 'add-adapt' : item.id;
      return existingMap.has(targetId) || validExtraIds.has(targetId);
    });
    if (!hasKnownWidget) {
      try { localStorage.removeItem(this.storageKey); } catch (e) {}
      return;
    }

    const hasAddAdaptInSaved = saved.some(item => item && item.id === 'add-adapt');
    const seenIds = new Set();

    saved.forEach(item => {
      if (!item || !item.id) return;
      let targetId = item.id;
      if (targetId === 'extra-idle-air-offset') {
        if (hasAddAdaptInSaved) return;
        targetId = 'add-adapt';
      }
      if (seenIds.has(targetId)) return;
      seenIds.add(targetId);

      let widget = existingMap.get(targetId);
      if (widget) {
        widget.classList.remove('widget-compact', 'widget-wide');
        widget.classList.add(item.size === 'wide' ? 'widget-wide' : 'widget-compact');
        this.container.appendChild(widget);
        existingMap.delete(targetId);
      } else {
        // Проверяем, был ли это сохраненный дополнительный датчик
        const extra = this.extraSensorsCatalog.find(s => s.id === targetId);
        if (extra) {
          this._createAndAddWidget(extra, true);
          const newW = this.container.querySelector(`[data-widget-id="${targetId}"]`);
          if (newW && item.size === 'wide') {
            newW.classList.remove('widget-compact');
            newW.classList.add('widget-wide');
          }
        }
      }
    });

    // Скрытые виджеты, которых нет в сохраненном layout (системный logger-card не удаляется никогда)
    existingMap.forEach((widget, id) => {
      if (id === 'logger-card') {
        this.container.appendChild(widget);
        return;
      }
      widget.remove();
    });
    this._activeSensorsDirty = true;

    // Однократная инициализация элементов после полной сборки сохраненной раскладки
    if (this.app && typeof this.app.initElements === 'function') {
      this.app.initElements();
    }
  }

  resetLayout() {
    if (this._pendingRemovals && this._pendingRemovals.size > 0) {
      this._pendingRemovals.forEach(entry => entry.cancel());
      this._pendingRemovals.clear();
    }
    try {
      localStorage.removeItem(this.storageKey);
    } catch (e) {}

    if (this.activeProfileGroup === 'obd2') {
      this._removedCustomIds.clear();
      this._saveRemovedCustomIds();
    }

    if (!this.container) {
      window.location.reload();
      return;
    }

    this.applyProfileContext(this._activeProfile, this._activeProtocol, { forceDefault: true });
    this.drawOscilloscope();
    if (navigator.vibrate) navigator.vibrate(25);
  }

  /**
   * =========================================================================
   * УНИВЕРСАЛЬНЫЙ ЖИВОЙ ОСЦИЛЛОГРАФ (CANVAS WAVEFORM PRO)
   * =========================================================================
   */

  _initOscilloscope() {
    this.modalOsc = document.getElementById('modalOscilloscope');
    this.modalCanvas = document.getElementById('canvasOscModal');
    if (this.modalCanvas) {
      this.modalCtx = this.modalCanvas.getContext('2d');
    }

    // Привязка селектора канала на плитке виджета
    this._bindOscWidgetEvents(document);

    // Привязка селектора в модальном окне
    const modalSelect = document.getElementById('oscChannelSelect');
    if (modalSelect) {
      modalSelect.value = this.oscChannel;
      modalSelect.addEventListener('change', (e) => {
        this.setOscChannel(e.target.value);
      });
    }

    // Закрытие модального окна
    const btnClose = document.getElementById('btnCloseOscModal');
    if (btnClose) {
      btnClose.addEventListener('click', () => this.closeOscModal());
    }

    if (this.modalOsc) {
      this.modalOsc.addEventListener('click', (e) => {
        if (e.target === this.modalOsc) this.closeOscModal();
      });
    }

    // Кнопка Пауза / Запуск
    const btnPause = document.getElementById('btnOscPause');
    if (btnPause) {
      btnPause.addEventListener('click', () => this.toggleOscPause());
    }

    // Кнопка Сброс
    const btnClear = document.getElementById('btnOscClear');
    if (btnClear) {
      btnClear.addEventListener('click', () => this.clearOscHistory());
    }

    // Кнопка Автомасштаб
    const btnScale = document.getElementById('btnOscAutoScale');
    if (btnScale) {
      btnScale.addEventListener('click', () => this.toggleOscAutoScale());
      this._renderOscScaleButton(btnScale);
    }

    // Кнопки буфера точек (45 / 90 / 180)
    const pill = document.getElementById('oscBufferPill');
    if (pill) {
      pill.querySelectorAll('.seg-btn').forEach(btn => {
        const pts = parseInt(btn.getAttribute('data-pts'), 10);
        btn.classList.toggle('active', pts === this.maxOscPoints);
        btn.addEventListener('click', () => {
          pill.querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          this.maxOscPoints = pts;
          this.maxO2Points = pts;
          try { localStorage.setItem('carlab_osc_points', pts); } catch (e) {}
          while (this.oscHistory.length > this.maxOscPoints) this.oscHistory.shift();
          this._syncOscDisplaysFromHistory();
          this.drawOscilloscope();
        });
      });
    }

    this._updateOscUIElements();
    this._syncOscDisplaysFromHistory();
  }

  _getActiveOscChannel() {
    if (this.oscChannels && this.oscChannels[this.oscChannel]) {
      return this.oscChannels[this.oscChannel];
    }
    if (this.oscChannels && this.oscChannels['rpm']) {
      return this.oscChannels['rpm'];
    }
    const vals = this.oscChannels ? Object.values(this.oscChannels) : [];
    return vals[0] || OSC_CHANNELS['rpm'];
  }

  /**
   * Синхронизирует каналы осциллографа с активным профилем ЭБУ, поддерживаемыми Mode 01 PID и импортированными OBDb / Torque PID.
   */
  syncOscChannelsForProfile(profile, protocol = null) {
    const activeProfile = profile || this._activeProfile || null;
    const activeProtocol = protocol || this._activeProtocol || null;
    const group = resolveProfileGroup(activeProfile, activeProtocol);
    const hasPid = this._getObdFilterPredicate(group, activeProtocol);
    const prevChannel = this.oscChannel;

    const nextChannels = {};
    for (const [id, ch] of Object.entries(OSC_CHANNELS)) {
      if (Array.isArray(ch.groups) && !ch.groups.includes(group)) continue;
      if (group === 'obd2' && hasPid && typeof ch.obdCheck === 'function' && !ch.obdCheck(hasPid)) {
        continue;
      }
      nextChannels[id] = ch;
    }

    if (group === 'obd2') {
      const obdProto = getObdProtocolSource(activeProtocol);
      const customList = (obdProto && Array.isArray(obdProto.customPids))
        ? obdProto.customPids
        : ((activeProfile && Array.isArray(activeProfile.customPids)) ? activeProfile.customPids : []);

      let colorIdx = 0;
      for (const cp of customList) {
        if (!cp || !cp.id || cp.supported === false) continue;
        const key = `custom:${cp.id}`;
        const col = CUSTOM_OSC_PALETTE[colorIdx % CUSTOM_OSC_PALETTE.length];
        colorIdx += 1;
        const cid = cp.id;
        nextChannels[key] = {
          id: key,
          title: cp.title || cp.shortTitle || cid,
          shortTitle: (cp.shortTitle || cp.title || cid).slice(0, 14),
          unit: cp.unit || '',
          decimals: Number.isFinite(cp.decimals) ? cp.decimals : 2,
          color: col,
          min: 0,
          max: 100,
          isCustom: true,
          customId: cid,
          groups: ['obd2'],
          extract: (d) => (d && d.customSensors && d.customSensors[cid] !== undefined) ? d.customSensors[cid] : null
        };
      }
    }

    // Гарантируем хотя бы один канал (Обороты) при любых минимальных моках/профилях
    if (Object.keys(nextChannels).length === 0) {
      nextChannels.rpm = OSC_CHANNELS.rpm;
    }

    this.oscChannels = nextChannels;

    // Если пользовательский сохранённый канал снова доступен — восстанавливаем его
    if (this._savedOscChannel && this.oscChannels[this._savedOscChannel]) {
      this.oscChannel = this._savedOscChannel;
    }
    // Если текущий канал стал недоступен для профиля/ЭБУ — автоматически переключаем на «Обороты» или первый доступный
    if (!this.oscChannels[this.oscChannel]) {
      this.oscChannel = this.oscChannels.rpm ? 'rpm' : Object.keys(this.oscChannels)[0];
    }

    const channelChanged = this.oscChannel !== prevChannel;
    if (channelChanged) {
      this.oscHistory = [];
      this.o2History = this.oscHistory;
      this._lastPointTime = 0;
    }

    this._rebuildOscSelectElements();
    this._updateOscUIElements();
    if (channelChanged) {
      this._resetOscHudDisplays();
      this.drawOscilloscope();
    }
  }

  _rebuildOscSelectElements() {
    const rebuildSelect = (sel, isFull) => {
      if (!sel || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
      sel.innerHTML = '';
      for (const ch of Object.values(this.oscChannels)) {
        const opt = document.createElement('option');
        opt.value = ch.id;
        const dispUnit = this._getOscDisplayUnit(ch);
        opt.textContent = isFull
          ? `${ch.title}${dispUnit ? ` (${dispUnit})` : ''}`
          : ch.shortTitle;
        sel.appendChild(opt);
      }
      sel.value = this.oscChannel;
    };

    rebuildSelect(document.getElementById('oscWidgetChannelSelect'), false);
    rebuildSelect(document.getElementById('oscChannelSelect'), true);
  }

  clearOscHistoryOnUnitChange() {
    this.oscHistory = [];
    this.o2History = this.oscHistory;
    this._lastPointTime = 0;
    this._rebuildOscSelectElements();
    this._updateOscUIElements();
    this._resetOscHudDisplays();
    this.drawOscilloscope();
  }

  _getOscDisplayUnit(ch) {
    if (!ch || !ch.unit) return '';
    if (typeof window !== 'undefined' && window.UnitConverter && typeof window.UnitConverter.getDisplayUnit === 'function') {
      const prefs = (this.app && this.app.unitPrefs) || null;
      return window.UnitConverter.getDisplayUnit(ch.unit, prefs);
    }
    return ch.unit;
  }

  _getOscDisplayDecimals(ch) {
    if (!ch) return 2;
    if (typeof window !== 'undefined' && window.UnitConverter && typeof window.UnitConverter.getDisplayDecimals === 'function') {
      const prefs = (this.app && this.app.unitPrefs) || null;
      return window.UnitConverter.getDisplayDecimals(ch.unit, ch.decimals, prefs);
    }
    return ch.decimals;
  }

  _convertOscValue(ch, rawVal) {
    if (!ch || rawVal === null || rawVal === undefined) return rawVal;
    if (typeof window !== 'undefined' && window.UnitConverter && typeof window.UnitConverter.convertForDisplay === 'function') {
      const prefs = (this.app && this.app.unitPrefs) || null;
      return window.UnitConverter.convertForDisplay(rawVal, ch.unit, prefs);
    }
    return rawVal;
  }

  _bindOscWidgetEvents(scopeEl = document) {
    const tileSelect = scopeEl.querySelector('#oscWidgetChannelSelect');
    if (tileSelect) {
      tileSelect.value = this.oscChannel;
      tileSelect.onchange = (e) => {
        this.setOscChannel(e.target.value);
      };
    }

    const btnExpand = scopeEl.querySelector('#btnOpenOscModalFromTile');
    if (btnExpand) {
      btnExpand.onclick = (e) => {
        if (this.isEditMode) return;
        e.stopPropagation();
        this.openOscModal();
      };
    }

    const canvas = scopeEl.querySelector('#canvasO2');
    if (canvas) {
      canvas.onclick = () => {
        if (this.isEditMode) return;
        this.openOscModal();
      };
    }
  }

  _renderOscScaleButton(btn) {
    if (!btn) return;
    btn.classList.toggle('active', this.isOscAutoScale);
    btn.innerHTML = this.isOscAutoScale
      ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/></svg><span>Авто</span>'
      : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span>Фикс</span>';
  }

  _resetOscHudDisplays() {
    const ch = this._getActiveOscChannel();
    const dec = this._getOscDisplayDecimals(ch);
    const zeroText = (0).toFixed(dec);

    const valEl = document.getElementById('valO2Volt');
    if (valEl) {
      valEl.textContent = zeroText;
      valEl._lastText = zeroText;
      valEl.style.color = '';
      valEl._lastStyle_color = '';
    }
    const currEl = document.getElementById('oscHudCurr');
    const minEl = document.getElementById('oscHudMin');
    const maxEl = document.getElementById('oscHudMax');
    const deltaEl = document.getElementById('oscHudDelta');
    if (currEl) { currEl.textContent = zeroText; currEl._lastText = zeroText; }
    if (minEl) { minEl.textContent = zeroText; minEl._lastText = zeroText; }
    if (maxEl) { maxEl.textContent = zeroText; maxEl._lastText = zeroText; }
    if (deltaEl) { deltaEl.textContent = zeroText; deltaEl._lastText = zeroText; }
  }

  _syncOscDisplaysFromHistory() {
    if (!this.oscHistory || this.oscHistory.length === 0) {
      this._resetOscHudDisplays();
      return;
    }
    const ch = this._getActiveOscChannel();
    let minVal = this.oscHistory[0];
    let maxVal = this.oscHistory[0];
    for (let i = 1; i < this.oscHistory.length; i++) {
      const v = this.oscHistory[i];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const curVal = this.oscHistory[this.oscHistory.length - 1];
    const delta = maxVal - minVal;
    const dec = this._getOscDisplayDecimals(ch);
    const sCur = curVal.toFixed(dec);

    const valEl = document.getElementById('valO2Volt');
    if (valEl) {
      valEl.textContent = sCur;
      valEl._lastText = sCur;
      const col = this.oscChannel === 'o2Volt'
        ? (curVal >= 0.6 ? 'var(--apple-green)' : (curVal <= 0.3 ? 'var(--apple-blue)' : 'var(--text-primary)'))
        : 'var(--text-primary)';
      valEl.style.color = col;
      valEl._lastStyle_color = col;
      this._valO2VoltEl = valEl;
    }

    const currEl = document.getElementById('oscHudCurr');
    const minEl = document.getElementById('oscHudMin');
    const maxEl = document.getElementById('oscHudMax');
    const deltaEl = document.getElementById('oscHudDelta');
    const sMin = minVal.toFixed(dec);
    const sMax = maxVal.toFixed(dec);
    const sDel = delta.toFixed(dec);
    if (currEl) { currEl.textContent = sCur; currEl._lastText = sCur; }
    if (minEl) { minEl.textContent = sMin; minEl._lastText = sMin; }
    if (maxEl) { maxEl.textContent = sMax; maxEl._lastText = sMax; }
    if (deltaEl) { deltaEl.textContent = sDel; deltaEl._lastText = sDel; }
  }

  setOscChannel(chId) {
    if (!this.oscChannels[chId]) return;
    this.oscChannel = chId;
    this._savedOscChannel = chId;
    try { localStorage.setItem('carlab_osc_channel', chId); } catch (e) {}

    this.oscHistory = [];
    this.o2History = this.oscHistory;
    this._lastPointTime = 0;

    if (this.isOscPaused) {
      this.toggleOscPause();
    }

    const tileSelect = document.getElementById('oscWidgetChannelSelect');
    if (tileSelect) tileSelect.value = chId;

    const modalSelect = document.getElementById('oscChannelSelect');
    if (modalSelect) modalSelect.value = chId;

    this._updateOscUIElements();
    this._resetOscHudDisplays();
    this.drawOscilloscope();
  }

  _updateOscUIElements() {
    const ch = this._getActiveOscChannel();
    const dispUnit = this._getOscDisplayUnit(ch);
    const unitEl = document.getElementById('unitOscTile');
    if (unitEl) unitEl.textContent = dispUnit;

    const modalTitle = document.getElementById('oscModalActiveTitle');
    if (modalTitle) modalTitle.textContent = dispUnit ? `${ch.title} (${dispUnit})` : ch.title;

    const hudUnit = document.getElementById('oscHudUnit');
    if (hudUnit) hudUnit.textContent = dispUnit;
  }

  openOscModal(channelId) {
    if (channelId && this.oscChannels[channelId]) {
      this.setOscChannel(channelId);
    }
    if (this.modalOsc) {
      this.modalOsc.classList.add('open');
      this.modalCanvas = document.getElementById('canvasOscModal');
      if (this.modalCanvas) this.modalCtx = this.modalCanvas.getContext('2d');
      this._invalidateOscLayoutCache();
      this._updateOscUIElements();
      this._syncOscDisplaysFromHistory();
      requestAnimationFrame(() => this.drawOscilloscope());
      setTimeout(() => {
        this._invalidateOscLayoutCache();
        this.drawOscilloscope();
      }, 60);
    }
  }

  closeOscModal() {
    if (this.modalOsc) {
      this.modalOsc.classList.remove('open');
    }
  }

  toggleOscPause() {
    this.isOscPaused = !this.isOscPaused;
    if (!this.isOscPaused) {
      this._lastPointTime = 0;
    }
    const btn = document.getElementById('btnOscPause');
    const txt = document.getElementById('btnOscPauseText');
    const icon = document.getElementById('btnOscPauseIcon');
    if (btn) btn.classList.toggle('is-paused', this.isOscPaused);
    if (txt) txt.textContent = this.isOscPaused ? 'Запуск' : 'Пауза';
    if (icon) {
      icon.innerHTML = this.isOscPaused
        ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>'
        : '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
    }
    this.drawOscilloscope();
    if (!this.isOscPaused) {
      this.ensureOscLoop();
    }
  }

  clearOscHistory() {
    this.oscHistory = [];
    this.o2History = this.oscHistory;
    this._lastPointTime = 0;

    if (this.isOscPaused) {
      this.toggleOscPause();
    }
    this._resetOscHudDisplays();
    this.drawOscilloscope();
  }

  toggleOscAutoScale() {
    this.isOscAutoScale = !this.isOscAutoScale;
    try { localStorage.setItem('carlab_osc_autoscale', this.isOscAutoScale); } catch (e) {}
    this._renderOscScaleButton(document.getElementById('btnOscAutoScale'));
    this.drawOscilloscope();
  }

  /**
   * Совместимость со старым API ДК1
   */
  updateO2(volt) {
    if (typeof volt !== 'number' || !Number.isFinite(volt)) return;
    if (this.oscChannel === 'o2Volt') {
      if (!this.isOscPaused) {
        const now = performance.now();
        if (this._lastPointTime > 0) {
          const delta = now - this._lastPointTime;
          this._pointInterval = Math.max(60, Math.min(600, delta));
        }
        this._lastPointTime = now;
        this.oscHistory.push(volt);
        if (this.oscHistory.length > this.maxOscPoints) this.oscHistory.shift();
      }
      if (!this.isOscPaused) {
        this.ensureOscLoop();
      }
    }
  }

  feedOscilloscope(data) {
    if (!data || this.isOscPaused) return;
    const ch = this._getActiveOscChannel();
    const rawVal = ch.extract(data);

    if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
      const numRaw = Number(rawVal);
      if (!Number.isFinite(numRaw)) return;
      const num = Number(this._convertOscValue(ch, numRaw));
      if (!Number.isFinite(num)) return;
      const dec = this._getOscDisplayDecimals(ch);

      // Обновляем мини-значение на плитке виджета (кэшированный элемент + JS dirty check)
      if (!this._valO2VoltEl || !this._valO2VoltEl.isConnected) {
        this._valO2VoltEl = document.getElementById('valO2Volt');
      }
      if (this._valO2VoltEl) {
        const str = num.toFixed(dec);
        if (this._valO2VoltEl._lastText !== str) {
          this._valO2VoltEl._lastText = str;
          this._valO2VoltEl.textContent = str;
        }
        const col = this.oscChannel === 'o2Volt'
          ? (num >= 0.6 ? 'var(--apple-green)' : (num <= 0.3 ? 'var(--apple-blue)' : 'var(--text-primary)'))
          : 'var(--text-primary)';
        if (this._valO2VoltEl._lastStyle_color !== col) {
          this._valO2VoltEl._lastStyle_color = col;
          this._valO2VoltEl.style.color = col;
        }
      }

      // Добавляем точку в буфер
      if (!this.isOscPaused) {
        const now = performance.now();
        if (this._lastPointTime > 0) {
          const delta = now - this._lastPointTime;
          this._pointInterval = Math.max(60, Math.min(600, delta));
        }
        this._lastPointTime = now;

        this.oscHistory.push(num);
        if (this.oscHistory.length > this.maxOscPoints) {
          this.oscHistory.shift();
        }
      }

      // Обновляем телеметрию HUD ТОЛЬКО когда модальное окно осциллографа открыто (0 холостой работы на дашборде)
      const isModalOpen = Boolean(this.modalOsc && this.modalOsc.classList.contains('open'));
      if (isModalOpen && this.oscHistory.length > 0) {
        let minVal = this.oscHistory[0];
        let maxVal = this.oscHistory[0];
        for (let i = 1; i < this.oscHistory.length; i++) {
          const v = this.oscHistory[i];
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
        }
        const curVal = this.oscHistory[this.oscHistory.length - 1];
        const delta = maxVal - minVal;

        if (!this._hudElements || !this._hudElements.curr || !this._hudElements.curr.isConnected) {
          this._hudElements = {
            curr: document.getElementById('oscHudCurr'),
            min: document.getElementById('oscHudMin'),
            max: document.getElementById('oscHudMax'),
            delta: document.getElementById('oscHudDelta')
          };
        }

        const h = this._hudElements;
        const hudDec = this._getOscDisplayDecimals(ch);
        const sCur = curVal.toFixed(hudDec);
        const sMin = minVal.toFixed(hudDec);
        const sMax = maxVal.toFixed(hudDec);
        const sDel = delta.toFixed(hudDec);

        if (h.curr && h.curr._lastText !== sCur) { h.curr._lastText = sCur; h.curr.textContent = sCur; }
        if (h.min && h.min._lastText !== sMin) { h.min._lastText = sMin; h.min.textContent = sMin; }
        if (h.max && h.max._lastText !== sMax) { h.max._lastText = sMax; h.max.textContent = sMax; }
        if (h.delta && h.delta._lastText !== sDel) { h.delta._lastText = sDel; h.delta.textContent = sDel; }
      }

      if (!this.isOscPaused) {
        this.ensureOscLoop();
      }
    }
  }

  _invalidateOscLayoutCache() {
    this._oscTileSize.w = 0;
    this._oscTileSize.h = 0;
    this._oscModalSize.w = 0;
    this._oscModalSize.h = 0;
    this._oscGradCache.tile = null;
    this._oscGradCache.modal = null;
  }

  _getOscChannelColors(hexColor) {
    let cached = this._oscColorCache.get(hexColor);
    if (!cached) {
      cached = {
        glowTile: hexToRgba(hexColor, 0.24),
        glowModal: hexToRgba(hexColor, 0.28),
        fillTile: hexToRgba(hexColor, 0.26),
        fillModal: hexToRgba(hexColor, 0.35),
        fillZero: hexToRgba(hexColor, 0.0),
        halo: hexToRgba(hexColor, 0.32)
      };
      this._oscColorCache.set(hexColor, cached);
    }
    return cached;
  }

  _getCanvasSize(canvas, isModal) {
    const bucket = isModal ? this._oscModalSize : this._oscTileSize;
    if (bucket.w > 0 && bucket.h > 0) {
      return bucket;
    }
    const parent = canvas.parentElement;
    if (!parent) return null;
    const w = parent.clientWidth || (isModal ? 340 : 260);
    const h = parent.clientHeight || (isModal ? 220 : 46);
    if (parent.clientWidth > 0 && parent.clientHeight > 0) {
      bucket.w = w;
      bucket.h = h;
      return bucket;
    }
    return { w, h };
  }

  ensureOscLoop() {
    if (this._oscAnimId) return;
    const animate = (ts) => {
      if (!this._dashPaneEl || !this._dashPaneEl.isConnected) {
        this._dashPaneEl = document.getElementById('tab-dashboard');
      }
      const isDashActive = Boolean(this._dashPaneEl && this._dashPaneEl.classList.contains('active'));
      const isModalOpen = Boolean(this.modalOsc && this.modalOsc.classList.contains('open'));
      if (!this.o2Canvas || !this.o2Canvas.isConnected) {
        this.o2Canvas = document.getElementById('canvasO2');
        this.o2Ctx = this.o2Canvas ? this.o2Canvas.getContext('2d') : null;
      }
      const hasVisibleCanvas = (isDashActive && Boolean(this.o2Canvas && this.o2Canvas.isConnected)) || isModalOpen;

      if (hasVisibleCanvas && this.oscHistory.length >= 2 && !this.isOscPaused) {
        // Мини-плитку на панели ограничиваем ~20 FPS (снижает нагрев и расход батареи iPhone на 120 Гц экране),
        // а в полноэкранном модале рисуем на полной плавности 60 FPS
        const minFrameInterval = isModalOpen ? 16 : 50;
        const nowTs = ts || performance.now();
        if (!this.lastOscRender || (nowTs - this.lastOscRender) >= minFrameInterval) {
          this.lastOscRender = nowTs;
          this.drawOscilloscope();
        }
        if (this._lastPointTime <= 0) {
          this._oscAnimId = null;
          return;
        }
        const elapsed = performance.now() - this._lastPointTime;
        const maxInterval = (this._pointInterval || 240) + 25;
        if (elapsed <= maxInterval) {
          this._oscAnimId = requestAnimationFrame(animate);
        } else {
          this._oscAnimId = null;
        }
      } else {
        this._oscAnimId = null;
      }
    };
    this._oscAnimId = requestAnimationFrame(animate);
  }

  stopOscLoop() {
    if (this._oscAnimId) {
      cancelAnimationFrame(this._oscAnimId);
      this._oscAnimId = null;
    }
  }

  drawOscilloscope() {
    // 1. Отрисовка на плитке дашборда (без чтения offsetParent, исключая Forced Synchronous Layout)
    if (!this._dashPaneEl || !this._dashPaneEl.isConnected) {
      this._dashPaneEl = document.getElementById('tab-dashboard');
    }
    const isDashActive = Boolean(this._dashPaneEl && this._dashPaneEl.classList.contains('active'));
    if (isDashActive) {
      if (!this.o2Canvas || !this.o2Canvas.isConnected) {
        this.o2Canvas = document.getElementById('canvasO2');
        this.o2Ctx = this.o2Canvas ? this.o2Canvas.getContext('2d') : null;
        this._oscTileSize.w = 0;
        this._oscTileSize.h = 0;
      }
      if (this.o2Canvas && this.o2Canvas.isConnected && this.o2Ctx) {
        this._drawCanvasWave(this.o2Canvas, this.o2Ctx, false);
      }
    }

    // 2. Отрисовка в модальном окне (если открыто)
    if (this.modalOsc && (this.modalOsc.classList.contains('open') || this.modalOsc.style.display === 'flex')) {
      if (!this.modalCanvas) {
        this.modalCanvas = document.getElementById('canvasOscModal');
        if (this.modalCanvas) this.modalCtx = this.modalCanvas.getContext('2d');
      }
      if (this.modalCanvas && this.modalCtx) {
        this._drawCanvasWave(this.modalCanvas, this.modalCtx, true);
      }
    }
  }

  _drawCanvasWave(canvas, ctx, isModal = false) {
    if (!canvas || !ctx) return;
    const size = this._getCanvasSize(canvas, isModal);
    if (!size) return;

    const w = size.w;
    const h = size.h;
    const dpr = Math.min(window.devicePixelRatio || 2, 2);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      if (isModal) this._oscGradCache.modal = null;
      else this._oscGradCache.tile = null;
    }

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(dpr, dpr);

    const ch = this._getActiveOscChannel();
    const colors = this._getOscChannelColors(ch.color);
    const padTop = isModal ? 16 : 4;
    const padBottom = isModal ? 18 : 4;
    const padLeft = isModal ? 38 : 0;
    const padRight = isModal ? 12 : 8;
    const drawW = Math.max(10, w - padLeft - padRight);
    const drawH = Math.max(10, h - padTop - padBottom);

    // Расчет пределов шкалы Y с учётом текущих единиц отображения (UnitConverter)
    const dispDec = this._getOscDisplayDecimals(ch);
    const dispUnit = this._getOscDisplayUnit(ch);
    const baseMin = this._convertOscValue(ch, ch.min);
    const baseMax = this._convertOscValue(ch, ch.max);
    let yMin = Number.isFinite(baseMin) ? baseMin : ch.min;
    let yMax = Number.isFinite(baseMax) ? baseMax : ch.max;
    const histLen = this.oscHistory.length;

    if (this.isOscAutoScale && histLen >= 2) {
      let histMin = this.oscHistory[0];
      let histMax = this.oscHistory[0];
      for (let i = 1; i < histLen; i++) {
        const v = this.oscHistory[i];
        if (v < histMin) histMin = v;
        if (v > histMax) histMax = v;
      }
      const delta = histMax - histMin;
      const minSpan = Math.max((yMax - yMin) * 0.05, Math.pow(10, -dispDec) * 5);
      if (delta < minSpan) {
        const mid = (histMin + histMax) / 2;
        yMin = mid - minSpan / 2;
        yMax = mid + minSpan / 2;
      } else {
        const margin = delta * 0.16;
        yMin = histMin - margin;
        yMax = histMax + margin;
      }
      if (baseMin >= 0 && yMin < 0) {
        const shift = -yMin;
        yMin = 0;
        yMax += shift;
      }
    }
    if (yMax <= yMin) yMax = yMin + 1.0;

    // Сетка и масштабные деления в модальном окне
    if (isModal) {
      const gridRows = 4;
      ctx.lineWidth = 1;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, "SF Pro Text", monospace';

      for (let r = 0; r <= gridRows; r++) {
        const ratio = r / gridRows;
        const gy = padTop + drawH * (1.0 - ratio);
        const valAtGrid = yMin + ratio * (yMax - yMin);

        ctx.beginPath();
        ctx.strokeStyle = r === 0 || r === gridRows ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.07)';
        ctx.moveTo(padLeft, gy);
        ctx.lineTo(w - padRight, gy);
        ctx.stroke();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.fillText(valAtGrid.toFixed(dispDec > 1 ? 2 : dispDec), padLeft - 6, gy);
      }

      // Вертикальные линии развертки времени
      const gridCols = 6;
      for (let c = 1; c < gridCols; c++) {
        const gx = padLeft + (drawW / gridCols) * c;
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.moveTo(gx, padTop);
        ctx.lineTo(gx, padTop + drawH);
        ctx.stroke();
      }
    }

    // Опорная контрольная линия датчика (в текущих единицах отображения)
    const refVal = ch.refLine !== undefined ? this._convertOscValue(ch, ch.refLine) : undefined;
    if (refVal !== undefined && Number.isFinite(refVal) && refVal >= yMin && refVal <= yMax) {
      const normRef = (refVal - yMin) / (yMax - yMin);
      const yRef = padTop + drawH * (1.0 - normRef);
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.moveTo(padLeft, yRef);
      ctx.lineTo(w - padRight, yRef);
      ctx.stroke();
      ctx.setLineDash([]);

      if (isModal && histLen >= 2) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.font = '9px -apple-system, sans-serif';
        ctx.textAlign = 'left';
        const refText = (dispUnit === ch.unit && ch.refLabel)
          ? ch.refLabel
          : `${refVal.toFixed(dispDec)}${dispUnit ? ' ' + dispUnit : ''}`;
        ctx.fillText(refText, padLeft + 6, yRef - 6);
      }
    }

    // Если нет достаточного числа точек
    if (histLen < 2) {
      if (isModal) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.textAlign = 'center';
        ctx.font = '12px -apple-system, sans-serif';
        ctx.fillText('Ожидание потока данных датчика...', w / 2, h / 2);
      }
      ctx.restore();
      return;
    }

    // Расчет экранных координат точек в плоские Float32Array (0 аллокаций объектов на кадр)
    const stepX = drawW / (this.maxOscPoints - 1);

    // Плавный субпиксельный сдвиг ленты по времени (интерполяция шага)
    let subpixelShift = 0;
    if (!this.isOscPaused && this._lastPointTime > 0) {
      const elapsed = performance.now() - this._lastPointTime;
      const interval = this._pointInterval || 120;
      const progress = Math.min(1.0, elapsed / interval);
      subpixelShift = progress * stepX;
    }

    if (this._oscPointsX.length < histLen) {
      this._oscPointsX = new Float32Array(histLen + 64);
      this._oscPointsY = new Float32Array(histLen + 64);
    }
    const ptsX = this._oscPointsX;
    const ptsY = this._oscPointsY;
    const startOffset = padLeft + (this.maxOscPoints - histLen) * stepX - subpixelShift;
    const invSpan = 1.0 / (yMax - yMin);

    for (let i = 0; i < histLen; i++) {
      const v = this.oscHistory[i];
      let norm = (v - yMin) * invSpan;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      ptsX[i] = startOffset + i * stepX;
      ptsY[i] = padTop + drawH * (1.0 - norm);
    }

    // Область отсечения волны
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop - 2, drawW, drawH + 4);
    ctx.clip();

    // Плавный сплайн Безье
    ctx.beginPath();
    ctx.moveTo(ptsX[0], ptsY[0]);
    for (let i = 1; i < histLen; i++) {
      const prevX = ptsX[i - 1];
      const prevY = ptsY[i - 1];
      ctx.quadraticCurveTo(prevX, prevY, (prevX + ptsX[i]) * 0.5, (prevY + ptsY[i]) * 0.5);
    }
    const lastX = ptsX[histLen - 1];
    const lastY = ptsY[histLen - 1];
    ctx.lineTo(lastX, lastY);

    // Лёгкое двухпроходное свечение вместо тяжёлого shadowBlur (высокий FPS на Retina/iPhone)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isModal ? colors.glowModal : colors.glowTile;
    ctx.lineWidth = isModal ? 6.5 : 5.0;
    ctx.stroke();

    ctx.strokeStyle = ch.color;
    ctx.lineWidth = isModal ? 2.5 : 2.2;
    ctx.stroke();

    // Кэшированная градиентная заливка под графиком
    const gradSlot = isModal ? 'modal' : 'tile';
    let gradEntry = this._oscGradCache[gradSlot];
    if (!gradEntry || gradEntry.ctx !== ctx || gradEntry.color !== ch.color || gradEntry.drawH !== drawH) {
      const g = ctx.createLinearGradient(0, padTop, 0, padTop + drawH);
      g.addColorStop(0, isModal ? colors.fillModal : colors.fillTile);
      g.addColorStop(1, colors.fillZero);
      gradEntry = { ctx, color: ch.color, drawH, grad: g };
      this._oscGradCache[gradSlot] = gradEntry;
    }
    ctx.lineTo(lastX, padTop + drawH);
    ctx.lineTo(ptsX[0], padTop + drawH);
    ctx.closePath();
    ctx.fillStyle = gradEntry.grad;
    ctx.fill();

    ctx.restore();

    // Неоновый маркер текущего значения (ореол + яркий центр без shadowBlur)
    ctx.beginPath();
    ctx.arc(lastX, lastY, isModal ? 8.5 : 6.5, 0, Math.PI * 2);
    ctx.fillStyle = colors.halo;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(lastX, lastY, isModal ? 4.2 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    // Индикатор паузы в модалке
    if (isModal && this.isOscPaused) {
      ctx.fillStyle = 'rgba(255, 69, 58, 0.85)';
      ctx.font = 'bold 11px -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('ПАУЗА · ЗАМОРОЗКА', w - padRight - 8, padTop + 14);
    }

    ctx.restore();
  }

  drawO2Oscilloscope() {
    this.drawOscilloscope();
  }

  /**
   * Обновление динамически добавленных датчиков из каталога и осциллографа
   * Использует кэширование активных DOM-узлов и JS dirty-check для устранения фризов UI
   */
  updateDynamicWidgets(data, options = null) {
    if (!data) return;

    // Подаем данные в универсальный осциллограф (кроме синхронизации UI при смене вкладки/раскладки)
    if (!(options && options.skipOscFeed)) {
      this.feedOscilloscope(data);
    }

    // Кэш только РЕАЛЬНО отображаемых на панели дополнительных и пользовательских датчиков
    if (
      !this._cachedActiveSensors ||
      this._activeSensorsDirty ||
      (this._cachedActiveSensors.length > 0 && !this._cachedActiveSensors[0].el.isConnected)
    ) {
      this._cachedActiveSensors = [];
      this.extraSensorsCatalog.forEach(s => {
        const el = document.getElementById(`val_${s.id}`);
        if (el) this._cachedActiveSensors.push({ s, el });
      });
      this.customWidgetsCatalog.forEach(cw => {
        const el = document.getElementById(`val_custom_${cw.customId}`);
        if (el) this._cachedActiveSensors.push({ s: cw, el });
      });
      this._activeSensorsDirty = false;
    }

    for (let i = 0; i < this._cachedActiveSensors.length; i++) {
      const item = this._cachedActiveSensors[i];
      const s = item.s;
      const el = item.el;
      const rawVal = s.isCustom
        ? (data.customSensors && data.customSensors[s.customId] !== undefined ? data.customSensors[s.customId] : undefined)
        : data[s.field];

      if (rawVal !== undefined && rawVal !== null) {
        let val = Number(rawVal);
        let dec = s.decimals;
        if (Number.isFinite(val) && typeof window !== 'undefined' && window.UnitConverter && s.unit) {
          const prefs = (this.app && this.app.unitPrefs) || null;
          val = Number(window.UnitConverter.convertForDisplay(val, s.unit, prefs));
          dec = window.UnitConverter.getDisplayDecimals(s.unit, s.decimals, prefs);
          const unitEl = el.parentNode && el.parentNode.querySelector ? el.parentNode.querySelector('.tile-unit') : null;
          if (unitEl) {
            const du = window.UnitConverter.getDisplayUnit(s.unit, prefs);
            if (unitEl.textContent !== du) unitEl.textContent = du;
          }
        }
        const str = Number.isFinite(val) ? val.toFixed(dec) : '—';
        if (el._lastText !== str) {
          el._lastText = str;
          el.textContent = str;
        }
      } else if (s.isCustom) {
        if (el._lastText !== '—') {
          el._lastText = '—';
          el.textContent = '—';
        }
      }
    }
  }

  // ================== НАСТРОЙКА ФЛАГОВ СОСТОЯНИЯ ЭБУ ==================
  _defaultFlagsLayout() {
    return this.flagsCatalog.map(f => ({ id: f.id, enabled: true }));
  }

  _normalizeFlagsLayout(rawList) {
    const knownMap = new Map(this.flagsCatalog.map(f => [f.id, f]));
    const seen = new Set();
    const enabled = [];
    const disabled = [];

    if (Array.isArray(rawList)) {
      rawList.forEach(item => {
        if (!item || typeof item.id !== 'string' || !knownMap.has(item.id) || seen.has(item.id)) return;
        seen.add(item.id);
        const entry = { id: item.id, enabled: item.enabled !== false };
        if (entry.enabled) enabled.push(entry);
        else disabled.push(entry);
      });
    }

    // Новые флаги из будущих версий автоматически попадают в активный список
    this.flagsCatalog.forEach(f => {
      if (!seen.has(f.id)) {
        enabled.push({ id: f.id, enabled: true });
      }
    });

    return [...enabled, ...disabled];
  }

  _loadFlagsLayout() {
    try {
      const raw = localStorage.getItem(this.flagsStorageKey);
      if (raw) {
        return this._normalizeFlagsLayout(JSON.parse(raw));
      }
    } catch (e) {}
    return this._defaultFlagsLayout();
  }

  _saveFlagsLayout() {
    try {
      localStorage.setItem(this.flagsStorageKey, JSON.stringify(this.flagsLayout));
    } catch (e) {}
  }

  _getSupportedFlagsCatalog() {
    const grp = this.activeProfileGroup || 'm73';
    return this.flagsCatalog.filter(f => !Array.isArray(f.groups) || f.groups.includes(grp));
  }

  applyFlagsLayout(skipAppSync = false) {
    const grid = this.container
      ? this.container.querySelector('.dashboard-widget[data-widget-id="ecu-flags"] .glass-chips-grid')
      : document.querySelector('.dashboard-widget[data-widget-id="ecu-flags"] .glass-chips-grid');
    if (!grid) return;

    const catalogMap = new Map(this._getSupportedFlagsCatalog().map(f => [f.id, f]));
    const enabled = this.flagsLayout.filter(x => x.enabled && catalogMap.has(x.id));

    grid.innerHTML = '';
    if (enabled.length === 0) {
      const hint = document.createElement('div');
      hint.className = 'flags-empty-hint';
      hint.textContent = 'Все флаги скрыты. Нажмите «Настроить», чтобы вернуть нужные.';
      grid.appendChild(hint);
    } else {
      const frag = document.createDocumentFragment();
      enabled.forEach(item => {
        const meta = catalogMap.get(item.id);
        const chip = document.createElement('div');
        chip.className = meta.alert ? 'glass-chip chip-alert' : 'glass-chip';
        chip.id = meta.id;
        const dot = document.createElement('span');
        dot.className = 'chip-beacon';
        const lbl = document.createElement('span');
        lbl.textContent = meta.label;
        chip.appendChild(dot);
        chip.appendChild(lbl);
        frag.appendChild(chip);
      });
      grid.appendChild(frag);
    }

    if (!skipAppSync && this.app && typeof this.app.initElements === 'function') {
      this.app.initElements();
      const proto = typeof this.app.getActiveProtocol === 'function' ? this.app.getActiveProtocol() : this.app.m73;
      if (proto && proto.latestData && (this.app.elm.isConnected || (proto._lastFrame2101At > 0) || (proto.latestData.timestamp > 0))) {
        this.app.updateDashboardUI(proto.latestData, { skipOscFeed: true });
      }
    }
  }

  _bindFlagsModalEvents() {
    document.addEventListener('click', (e) => {
      if (e.target.closest('#btnEditFlags')) {
        e.stopPropagation();
        this.openFlagsModal();
        return;
      }

      if (e.target.closest('#btnCloseFlagsModal, #btnDoneFlagsModal')) {
        this.closeFlagsModal();
        return;
      }

      if (e.target.closest('#btnResetFlagsLayout')) {
        this.resetFlagsLayout();
        return;
      }

      const flagBtn = e.target.closest('#flagsEditorList .flag-ctrl-btn');
      if (flagBtn) {
        const action = flagBtn.dataset.action;
        const flagId = flagBtn.dataset.flagId;
        if (!flagId) return;
        if (action === 'up') this._moveFlag(flagId, -1);
        else if (action === 'down') this._moveFlag(flagId, 1);
        else if (action === 'remove') this._setFlagEnabled(flagId, false);
        else if (action === 'add') this._setFlagEnabled(flagId, true);
        return;
      }
    });

    // Прямой обработчик на подложке: iOS Safari не всплывает click от некликабельных div до document
    const modalEl = document.getElementById('modalFlagsEditor');
    if (modalEl) {
      this.flagsModal = modalEl;
      modalEl.addEventListener('click', (e) => {
        if (e.target === modalEl) this.closeFlagsModal();
      });
    }
  }

  openFlagsModal() {
    if (!this.flagsModal) {
      this.flagsModal = document.getElementById('modalFlagsEditor');
    }
    if (!this.flagsModal) return;

    this._renderFlagsEditor();
    this.flagsModal.classList.add('open');
  }

  closeFlagsModal() {
    if (!this.flagsModal) {
      this.flagsModal = document.getElementById('modalFlagsEditor');
    }
    if (!this.flagsModal) return;

    this.flagsModal.classList.remove('open');
  }

  _renderFlagsEditor() {
    const listEl = document.getElementById('flagsEditorList');
    if (!listEl) return;

    const catalogMap = new Map(this._getSupportedFlagsCatalog().map(f => [f.id, f]));
    const enabled = this.flagsLayout.filter(x => x.enabled && catalogMap.has(x.id));
    const disabled = this.flagsLayout.filter(x => !x.enabled && catalogMap.has(x.id));

    listEl.innerHTML = '';
    const frag = document.createDocumentFragment();

    const makeCtrlBtn = (action, flagId, text, title, extraClass = '', isDisabled = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = extraClass ? `flag-ctrl-btn ${extraClass}` : 'flag-ctrl-btn';
      btn.dataset.action = action;
      btn.dataset.flagId = flagId;
      btn.textContent = text;
      btn.title = title;
      if (isDisabled) btn.disabled = true;
      return btn;
    };

    const activeTitle = document.createElement('div');
    activeTitle.className = 'flags-editor-section-lbl';
    activeTitle.textContent = `Отображаемые флаги (${enabled.length})`;
    frag.appendChild(activeTitle);

    if (enabled.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'flags-empty-hint';
      empty.textContent = 'Нет активных флагов. Верните нужные из списка ниже.';
      frag.appendChild(empty);
    } else {
      enabled.forEach((item, idx) => {
        const meta = catalogMap.get(item.id);
        const row = document.createElement('div');
        row.className = 'flags-editor-row';

        const name = document.createElement('span');
        name.className = 'flags-editor-name';
        name.textContent = meta.label;

        const controls = document.createElement('div');
        controls.className = 'flags-editor-controls';
        controls.appendChild(makeCtrlBtn('up', item.id, '↑', 'Поднять выше', '', idx === 0));
        controls.appendChild(makeCtrlBtn('down', item.id, '↓', 'Опустить ниже', '', idx === enabled.length - 1));
        controls.appendChild(makeCtrlBtn('remove', item.id, '✕', 'Удалить с панели', 'flag-ctrl-remove', false));

        row.appendChild(name);
        row.appendChild(controls);
        frag.appendChild(row);
      });
    }

    if (disabled.length > 0) {
      const hiddenTitle = document.createElement('div');
      hiddenTitle.className = 'flags-editor-section-lbl';
      hiddenTitle.textContent = `Скрытые (${disabled.length})`;
      frag.appendChild(hiddenTitle);

      disabled.forEach(item => {
        const meta = catalogMap.get(item.id);
        const row = document.createElement('div');
        row.className = 'flags-editor-row is-hidden-flag';

        const name = document.createElement('span');
        name.className = 'flags-editor-name';
        name.textContent = meta.label;

        const controls = document.createElement('div');
        controls.className = 'flags-editor-controls';
        controls.appendChild(makeCtrlBtn('add', item.id, '＋', 'Вернуть на панель', 'flag-ctrl-add', false));

        row.appendChild(name);
        row.appendChild(controls);
        frag.appendChild(row);
      });
    }

    listEl.appendChild(frag);
  }

  _moveFlag(flagId, delta) {
    const enabled = this.flagsLayout.filter(x => x.enabled);
    const disabled = this.flagsLayout.filter(x => !x.enabled);
    const idx = enabled.findIndex(x => x.id === flagId);
    const targetIdx = idx + delta;
    if (idx === -1 || targetIdx < 0 || targetIdx >= enabled.length) return;

    [enabled[idx], enabled[targetIdx]] = [enabled[targetIdx], enabled[idx]];
    this.flagsLayout = [...enabled, ...disabled];
    this._saveFlagsLayout();
    this.applyFlagsLayout();
    this._renderFlagsEditor();
    if (navigator.vibrate) navigator.vibrate(10);
  }

  _setFlagEnabled(flagId, enabledState) {
    const target = this.flagsLayout.find(x => x.id === flagId);
    if (!target) return;

    const enabled = this.flagsLayout.filter(x => x.enabled && x.id !== flagId);
    const disabled = this.flagsLayout.filter(x => !x.enabled && x.id !== flagId);
    const nextItem = { id: flagId, enabled: Boolean(enabledState) };

    if (nextItem.enabled) enabled.push(nextItem);
    else disabled.push(nextItem);

    this.flagsLayout = [...enabled, ...disabled];
    this._saveFlagsLayout();
    this.applyFlagsLayout();
    this._renderFlagsEditor();
    if (navigator.vibrate) navigator.vibrate(15);
  }

  resetFlagsLayout() {
    this.flagsLayout = this._defaultFlagsLayout();
    this._saveFlagsLayout();
    this.applyFlagsLayout();
    this._renderFlagsEditor();
    if (navigator.vibrate) navigator.vibrate(25);
  }
}

DashboardWidgetManager.resolveProfileGroup = resolveProfileGroup;
DashboardWidgetManager.DEFAULT_GROUP_LAYOUTS = DEFAULT_GROUP_LAYOUTS;
DashboardWidgetManager.PROFILE_GROUP_STORAGE_KEYS = PROFILE_GROUP_STORAGE_KEYS;
DashboardWidgetManager.STANDARD_WIDGETS_CATALOG = STANDARD_WIDGETS_CATALOG;
window.DashboardWidgetManager = DashboardWidgetManager;
