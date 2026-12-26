/**
 * Форматирование секций отчёта для модального окна «Паспорт автомобиля».
 */

import { FUEL_METHOD_LABELS } from '../../core/fuel-calculator';
import type { VazBodyScanResult } from '../../core/protocols/vaz';
import {
  type DetectedVazBus,
  identifyEcuFirmware
} from '../../core/protocols/vaz-firmware-registry';
import type {
  DiscoveredEcu,
  EcuDetectedMeta,
  EcuInfo,
  FreezeFrameResult,
  Mode06TestResult,
  ReadinessResult
} from '../../core/types';

const BRAND_LABELS: Record<EcuDetectedMeta['brand'], string> = {
  vaz: 'ВАЗ / LADA',
  gaz: 'ГАЗ',
  uaz: 'УАЗ',
  zaz: 'ЗАЗ'
};

const BUS_TYPE_LABELS: Record<EcuDetectedMeta['bus'], string> = {
  KLINE: 'K-Line (KWP2000)',
  CAN: 'CAN (ISO 15765, 500 кбод)',
  CAN_OR_KLINE: 'CAN / K-Line',
  KLINE_9600_RAW: 'K-Line 9600 бод (RAW / Микас)'
};

const CONFIDENCE_LABELS: Record<EcuDetectedMeta['confidence'], string> = {
  high: 'Высокая (по идентификатору ПО)',
  medium: 'Средняя (по каталожному номеру)',
  low: 'Низкая (по типу шины)'
};

function _inferBusHint(busStr?: string): DetectedVazBus | null {
  if (!busStr) return null;
  if (/CAN/i.test(busStr)) return 'CAN';
  if (/K-?Line|KWP/i.test(busStr)) return 'KLINE';
  return null;
}

function _formatEuroLabel(euroClass: string): string {
  const map: Record<string, string> = {
    R83: 'Россия-83 (без ДК)',
    E2: 'Евро-2',
    E3: 'Евро-3',
    E4: 'Евро-4',
    E5: 'Евро-5',
    'R83/E2': 'Россия-83 / Евро-2',
    'E2/E3': 'Евро-2 / Евро-3',
    'E3/E4': 'Евро-3 / Евро-4',
    'E4/E5': 'Евро-4 / Евро-5'
  };
  return map[euroClass] || euroClass;
}

export type PassportRow = [string, string | number];

export interface PassportRowAction {
  kind: 'addMode06Sensor';
  sensorId: string;
  buttonLabel: string;
  test: Mode06TestResult;
}

export interface PassportClearAction {
  moduleId: string;
  moduleName: string;
  buttonLabel: string;
}

export interface PassportSection {
  title: string;
  rows: PassportRow[];
  rowActions?: Array<PassportRowAction | null>;
  clearAction?: PassportClearAction;
}

export function buildEcuInfoSections(info: EcuInfo): PassportSection[] {
  const generalRows: PassportRow[] = [
    ['Профиль', info.protocol || '—'],
    ['Шина', info.bus || '—']
  ];
  if (info.telemetryModeLabel) {
    generalRows.push(['Режим телеметрии', info.telemetryModeLabel]);
  }
  if (info.fuelCalcMethod && info.fuelCalcMethod !== 'none') {
    generalRows.push([
      'Расчёт расхода топлива',
      FUEL_METHOD_LABELS[info.fuelCalcMethod] || info.fuelCalcMethod
    ]);
  }
  generalRows.push(['VIN', info.vin || '—'], ['Калибровка / Прошивка', info.calibrationId || '—']);
  if (info.hardwareId && info.hardwareId !== '—') {
    generalRows.push(['Каталожный номер ЭБУ', info.hardwareId]);
  }
  generalRows.push(['Блок управления', info.ecuName || '—']);

  const sections: PassportSection[] = [
    {
      title: 'Общие сведения ЭБУ',
      rows: generalRows
    }
  ];

  const resolvedMeta: EcuDetectedMeta | null =
    info.ecuMeta ||
    identifyEcuFirmware({
      softwareId: info.calibrationId && info.calibrationId !== '—' ? info.calibrationId : undefined,
      hardwareId: info.hardwareId && info.hardwareId !== '—' ? info.hardwareId : undefined,
      busHint: _inferBusHint(info.bus)
    });

  if (resolvedMeta) {
    sections.push({
      title: 'Классификация ЭБУ (реестр)',
      rows: [
        ['Марка', BRAND_LABELS[resolvedMeta.brand] || resolvedMeta.brand.toUpperCase()],
        ['Семейство ЭБУ', resolvedMeta.name],
        ['Экокласс', _formatEuroLabel(resolvedMeta.euroClass)],
        [
          'Привод дросселя',
          resolvedMeta.throttleType === 'electronic'
            ? 'Электронный (E-Gas)'
            : 'Механический (тросик)'
        ],
        ['Шина семейства', BUS_TYPE_LABELS[resolvedMeta.bus] || resolvedMeta.bus],
        [
          'Точность определения',
          CONFIDENCE_LABELS[resolvedMeta.confidence] || resolvedMeta.confidence
        ]
      ]
    });
  }

  if (info.recorder) {
    const r = info.recorder;
    const isCanRecorder =
      /CAN|UDS|22\s*00/i.test(String(info.protocol || '')) || /CAN/i.test(String(info.bus || ''));
    const isM73Recorder =
      /М73|M73/i.test(String(info.protocol || '')) || /М73|M73/i.test(String(info.ecuName || ''));
    const recorderTitle = isCanRecorder
      ? 'Регистратор ЭБУ (Кадр 22 00 05)'
      : isM73Recorder
        ? 'Регистратор М73 (Кадр 21 05)'
        : 'Регистратор ЭБУ (Кадр 21 05)';
    sections.push({
      title: recorderTitle,
      rows: [
        ['Код двигателя', r.engineCode || '—'],
        ['Дата программирования', r.programDate || '—'],
        ['Общий пробег', r.totalMileageKm !== null ? `${r.totalMileageKm} км` : '—'],
        ['Общий расход топлива', r.totalFuelLiters !== null ? `${r.totalFuelLiters} л` : '—'],
        ['Наработка ДВС', r.totalEngineTimeMin !== null ? `${r.totalEngineTimeMin} мин` : '—'],
        ['Число пусков', r.engineStartsCount !== null ? r.engineStartsCount : '—'],
        ['Время с перегревом', r.overheatTimeMin !== null ? `${r.overheatTimeMin} мин` : '—'],
        ['Время с детонацией', r.knockTimeMin !== null ? `${r.knockTimeMin} мин` : '—'],
        ['Превышения оборотов', r.overRevCount !== null ? r.overRevCount : '—'],
        ['Время с лампой MIL', r.milTimeMin !== null ? `${r.milTimeMin} мин` : '—'],
        ['Время с пропусками', r.misfireTimeMin !== null ? `${r.misfireTimeMin} мин` : '—'],
        ['Время с неисправным ДК', r.o2FaultTimeMin != null ? `${r.o2FaultTimeMin} мин` : '—'],
        ['Время с прочими ошибками', r.auxFaultTimeMin != null ? `${r.auxFaultTimeMin} мин` : '—'],
        ['Отключения АКБ', r.batteryDisconnects !== null ? r.batteryDisconnects : '—'],
        ['Время на высоких оборотах', r.highRpmTimeMin != null ? `${r.highRpmTimeMin} мин` : '—'],
        ['Время на полной нагрузке', r.fullLoadTimeMin != null ? `${r.fullLoadTimeMin} мин` : '—'],
        [
          'Критический перегрев',
          r.criticalOverheatMin != null ? `${r.criticalOverheatMin} мин` : '—'
        ],
        [
          'Критические пропуски',
          r.criticalMisfireMin != null ? `${r.criticalMisfireMin} мин` : '—'
        ],
        ['Регистратор активен', r.recorderActive === null ? '—' : r.recorderActive ? 'Да' : 'Нет']
      ]
    });
  }

  if (info.catalystWear) {
    const cw = info.catalystWear;
    const rows: PassportRow[] = [];
    if (cw.wearIndex !== undefined && cw.wearIndex !== null) {
      rows.push(['Индекс износа катализатора', cw.wearIndex.toFixed(2)]);
    }
    if (cw.oscRatios && cw.oscRatios.length > 0) {
      cw.oscRatios.forEach((v, idx) => {
        rows.push([`Коэффициент осцилляции ДК #${idx + 1}`, v.toFixed(3)]);
      });
    }
    if (cw.me17CatDelta !== undefined && cw.me17CatDelta !== null) {
      rows.push(['Параметр катализатора (ME17 22 00 0B)', cw.me17CatDelta.toFixed(3)]);
    }
    if (cw.me17Counter !== undefined && cw.me17Counter !== null) {
      rows.push(['Счётчик проверок (22 00 0B)', cw.me17Counter]);
    }
    if (rows.length > 0) {
      sections.push({
        title: 'Износ катализатора (Кадр 22 00 0B)',
        rows
      });
    }
  }

  if (info.emsConfigFlags && info.emsConfigFlags.length > 0) {
    sections.push({
      title: 'Комплектация EMS3132 (блок 21 AE)',
      rows: info.emsConfigFlags.map((item) => [item.label, item.value])
    });
  }

  if (info.m86ExtraDids && Object.keys(info.m86ExtraDids).length > 0) {
    const rows: PassportRow[] = Object.entries(info.m86ExtraDids).map(([k, v]) => [
      k,
      typeof v === 'boolean' ? (v ? 'Да' : 'Нет') : v
    ]);
    sections.push({
      title: 'Доп. параметры M86 (UDS DID)',
      rows
    });
  }

  if (typeof info.supportedPidCount === 'number') {
    sections.push({
      title: 'Параметры OBD-II',
      rows: [
        ['Поддерживаемых PID Mode 01', info.supportedPidCount],
        ['Пакетный Multi-PID (CAN)', info.multiPidActive ? 'Активен' : 'Одиночные запросы'],
        [
          'Найденные блоки',
          info.discoveredEcus?.length
            ? info.discoveredEcus.map((e) => e.rx || e.tx || '').join(', ')
            : '—'
        ]
      ]
    });
  }

  if (info.adapter) {
    const errParts: string[] = [];
    if (info.adapter.adapterResets > 0) {
      errParts.push(`сбросов: ${info.adapter.adapterResets}`);
    }
    if (info.adapter.atCommandFailures > 0) {
      errParts.push(`отказов AT: ${info.adapter.atCommandFailures}`);
    }
    if ((info.adapter.truncatedMultiFrames || 0) > 0) {
      errParts.push(`неполных CAN-кадров: ${info.adapter.truncatedMultiFrames}`);
    }
    if ((info.adapter.promptFramingErrors || 0) > 0) {
      errParts.push(`сбоев кадрирования: ${info.adapter.promptFramingErrors}`);
    }
    sections.push({
      title: 'Адаптер ELM327 / STN',
      rows: [
        [
          'Чип / Версия',
          info.adapter.vlinkerVersion ||
            info.adapter.stnVersion ||
            info.adapter.elmVersion ||
            'ELM327'
        ],
        [
          'Команды STN / vLinker',
          `ST: ${info.adapter.supportsST ? 'да' : 'нет'} • VT: ${info.adapter.supportsVT ? 'да' : 'нет'}`
        ],
        [
          'Качество связи адаптера',
          errParts.length > 0 ? `Замечания (${errParts.join(', ')})` : 'Отлично (0 ошибок)'
        ]
      ]
    });
  }

  return sections;
}

export function buildVazBodySections(results: VazBodyScanResult[]): PassportSection[] {
  if (results.length === 0) {
    return [
      {
        title: 'Кузовные и CAN-блоки ВАЗ',
        rows: [['Результат', 'Кузовные и CAN-блоки на опрошенных адресах не ответили']]
      }
    ];
  }
  return results.map((item) => {
    const addrText =
      item.module.bus === 'CAN'
        ? `CAN ${(item.module.txId || item.module.radr).toUpperCase()}/${(item.module.rxId || item.module.tadr).toUpperCase()}`
        : `K-Line 0x${item.module.radr}`;
    const rows: PassportRow[] = [
      ['Шина / Адрес', addrText],
      ['Идентификатор', item.ident || 'Ответил OK']
    ];
    let clearAction: PassportClearAction | undefined;
    if (!item.dtcs || item.dtcs.length === 0) {
      rows.push(['Ошибки DTC', 'Ошибок нет (0)']);
    } else {
      for (const dtc of item.dtcs) {
        rows.push([`${dtc.code} (${dtc.statusText})`, dtc.desc]);
      }
      clearAction = {
        moduleId: item.module.id,
        moduleName: item.module.name,
        buttonLabel: `Сбросить DTC (${item.module.group})`
      };
    }
    return {
      title: `${item.module.name} (${addrText})`,
      rows,
      clearAction
    };
  });
}

export function buildReadinessSections(r: ReadinessResult): PassportSection[] {
  return [
    {
      title: 'Сводка OBD-II (01 01)',
      rows: [
        ['Лампа Check Engine (MIL)', r.milOn ? 'Горит (ВКЛ)' : 'Выключена'],
        ['Счётчик сохранённых DTC', r.dtcCount],
        ['Тип двигателя', r.ignitionType]
      ]
    },
    {
      title: 'Мониторы готовности',
      rows: (r.monitors || []).map((m) => [m.name, m.statusText])
    }
  ];
}

export function buildMode06Sections(list: Mode06TestResult[]): PassportSection[] {
  if (!list || list.length === 0) {
    return [
      {
        title: 'Бортовые тесты (Mode 06)',
        rows: [['Результат', 'ЭБУ не вернул результатов Mode 06']]
      }
    ];
  }
  const grouped = new Map<
    string,
    { rows: PassportRow[]; rowActions: Array<PassportRowAction | null> }
  >();
  for (const t of list) {
    const bucket = grouped.get(t.midName) || { rows: [], rowActions: [] };
    const u = t.unit ? ` ${t.unit}` : '';
    const status = t.passed ? 'OK' : 'ВНЕ НОРМЫ';
    const midHex = String(t.mid || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toLowerCase()
      .padStart(2, '0');
    const tidHex = String(t.tid || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toLowerCase()
      .padStart(2, '0');
    bucket.rows.push([t.tidName, `${t.value}${u} [${t.min}..${t.max}] • ${status}`]);
    bucket.rowActions.push({
      kind: 'addMode06Sensor',
      sensorId: `m6_${midHex}_${tidHex}`,
      buttonLabel: 'Добавить как датчик',
      test: t
    });
    grouped.set(t.midName, bucket);
  }
  return Array.from(grouped.entries()).map(([title, bucket]) => ({
    title,
    rows: bucket.rows,
    rowActions: bucket.rowActions
  }));
}

export function buildFreezeFrameSections(ff: FreezeFrameResult): PassportSection[] {
  const rows: PassportRow[] = [['Код ошибки стоп-кадра', ff.dtc || 'Нет сохранённого стоп-кадра']];
  for (const [k, v] of Object.entries(ff.params || {})) {
    rows.push([k, v]);
  }
  return [{ title: 'Стоп-кадр OBD-II (Mode 02)', rows }];
}

export function buildCanScanSections(ecus: DiscoveredEcu[]): PassportSection[] {
  const rows: PassportRow[] =
    ecus.length > 0
      ? ecus.map((e) => [`${e.tx || ''}/${e.rx} — ${e.name}`, e.partNumber || 'Ответил OK'])
      : [['Результат', 'CAN-блоки не обнаружены (или шина не CAN 11-bit)']];
  return [{ title: 'Найденные блоки управления CAN / UDS', rows }];
}
