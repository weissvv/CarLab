/**
 * Форматирование секций отчёта для модального окна «Паспорт автомобиля».
 */

import { FUEL_METHOD_LABELS } from '../../core/fuel-calculator';
import type { VazBodyScanResult } from '../../core/protocols/vaz-body-modules';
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
  vaz: 'ВАЗ / LADA'
};

const BUS_TYPE_LABELS: Record<EcuDetectedMeta['bus'], string> = {
  KLINE: 'K-Line',
  CAN: 'CAN (высокоскоростная)',
  CAN_OR_KLINE: 'CAN / K-Line'
};

const CONFIDENCE_LABELS: Record<EcuDetectedMeta['confidence'], string> = {
  high: 'Высокая (по версии прошивки)',
  medium: 'Средняя (по номеру блока)',
  low: 'Низкая (по типу связи)'
};

function _inferBusHint(busStr?: string): DetectedVazBus | null {
  if (!busStr) return null;
  if (/CAN/i.test(busStr)) return 'CAN';
  if (/K-?Line|KWP/i.test(busStr)) return 'KLINE';
  return null;
}

function _formatEuroLabel(euroClass: string): string {
  const map: Record<string, string> = {
    R83: 'Россия-83 (без датчика кислорода)',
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

function formatRecorderSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const total = Math.max(0, Math.round(sec));
  if (total < 60) return `${total} с`;
  const h = Math.floor(total / 3600);
  const rem = total % 3600;
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  if (h > 0) return `${h} ч ${m} мин ${s} с`;
  return `${m} мин ${s} с`;
}

function formatRecorderMinutes(min: number | null | undefined, includeYears = false): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return '—';
  const total = Math.max(0, Math.round(min));
  if (total < 60) return `${total} мин`;
  if (includeYears && total >= 525960) {
    const y = Math.floor(total / 525960);
    const remY = total % 525960;
    const d = Math.floor(remY / 1440);
    const remD = remY % 1440;
    const h = Math.floor(remD / 60);
    const m = remD % 60;
    return `${y} г ${d} д ${h} ч ${m} мин`;
  }
  if (total >= 1440) {
    const d = Math.floor(total / 1440);
    const remD = total % 1440;
    const h = Math.floor(remD / 60);
    const m = remD % 60;
    return `${d} д ${h} ч ${m} мин`;
  }
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h} ч ${m} мин`;
}

export function buildEcuInfoSections(info: EcuInfo): PassportSection[] {
  const generalRows: PassportRow[] = [
    ['Профиль', info.protocol || '—'],
    ['Тип связи', info.bus || '—']
  ];
  if (info.telemetryModeLabel) {
    generalRows.push(['Режим чтения данных', info.telemetryModeLabel]);
  }
  if (info.fuelCalcMethod && info.fuelCalcMethod !== 'none') {
    generalRows.push([
      'Расчёт расхода топлива',
      FUEL_METHOD_LABELS[info.fuelCalcMethod] || info.fuelCalcMethod
    ]);
  }
  generalRows.push(['VIN', info.vin || '—'], ['Калибровка / Прошивка', info.calibrationId || '—']);
  if (info.hardwareId && info.hardwareId !== '—') {
    generalRows.push(['Каталожный номер блока', info.hardwareId]);
  }
  generalRows.push(['Блок управления', info.ecuName || '—']);

  const sections: PassportSection[] = [
    {
      title: 'Общие сведения',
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
      title: 'Определение блока управления',
      rows: [
        ['Марка', BRAND_LABELS[resolvedMeta.brand] || resolvedMeta.brand.toUpperCase()],
        ['Модель блока', resolvedMeta.name],
        ['Экокласс', _formatEuroLabel(resolvedMeta.euroClass)],
        [
          'Привод дросселя',
          resolvedMeta.throttleType === 'electronic'
            ? 'Электронная педаль газа'
            : 'Механический (тросик)'
        ],
        ['Тип связи', BUS_TYPE_LABELS[resolvedMeta.bus] || resolvedMeta.bus],
        [
          'Точность определения',
          CONFIDENCE_LABELS[resolvedMeta.confidence] || resolvedMeta.confidence
        ]
      ]
    });
  }

  if (info.passport1A80) {
    const p80 = info.passport1A80;
    const rows80: PassportRow[] = [];
    const seenValues = new Set<string>();
    const pushUnique = (label: string, value?: string) => {
      const trimmed = String(value || '').trim();
      if (!trimmed) return;
      const key = `${label}::${trimmed}`;
      if (seenValues.has(key)) return;
      seenValues.add(key);
      rows80.push([label, trimmed]);
    };
    pushUnique('Модель автомобиля', p80.vehicleModel);
    pushUnique('Каталожный номер ЭБУ', p80.hardwareId);
    pushUnique('Номер версии ЭБУ поставщика', p80.hardwareVersion);
    pushUnique('Система / тип двигателя', p80.engineType);
    pushUnique('Код ЭБУ поставщика', p80.supplierCode);
    pushUnique('Код программы поставщика', p80.softwareCode);
    pushUnique('Версия программы поставщика', p80.softwareVersion);
    pushUnique('Версия данных / калибровки', p80.dataVersion);
    pushUnique('Контрольная сумма ПЗУ', p80.romChecksum);
    pushUnique('Идентификатор загрузчика (Boot)', p80.bootSoftwareId);
    pushUnique('Версия диагностики (VDIAG)', p80.vdiag);
    pushUnique('Код тестера / СТО', p80.testerCode);
    pushUnique('Код для запасных частей', p80.sparePartCode);
    pushUnique('Дата подготовки прошивки ПЗУ', p80.programDate);
    if (p80.diagDataId && p80.diagDataId !== info.calibrationId) {
      pushUnique('Идентификатор диагн. данных', p80.diagDataId);
    }
    pushUnique('Номер утверждения', p80.approvalNumber);
    pushUnique('Запись иммобилайзера', p80.immoRecord);
    if (p80.bodySerial && p80.bodySerial !== info.vin) {
      pushUnique('Серийный № кузова', p80.bodySerial);
    }
    pushUnique('Серийный № двигателя', p80.engineSerial);
    pushUnique('Дата изготовления автомобиля', p80.manufactureDate);
    if (rows80.length > 0) {
      const busStr = String(info.bus || '');
      const protoStr = `${info.protocol || ''} ${info.ecuName || ''}`;
      const identTitle = /CAN/i.test(busStr)
        ? 'Идентификация ЭБУ (22 00)'
        : /\b(М74|M74|М75|M75|ME17\.9\.7|ME17\.9\.71)\b/i.test(protoStr)
          ? 'Идентификация ЭБУ (1A 90)'
          : 'Идентификация ЭБУ (1A 80)';
      sections.push({
        title: identTitle,
        rows: rows80
      });
    }
  }

  if (info.recorder) {
    const r = info.recorder;
    const isJ72Ecu =
      /Январь\s*7\.2|J72|Я7\.2/i.test(String(info.protocol || '')) ||
      /Январь\s*7\.2|J72|Я7\.2/i.test(String(info.ecuName || ''));
    const isM73Recorder =
      /М73|M73/i.test(String(info.protocol || '')) || /М73|M73/i.test(String(info.ecuName || ''));
    const hasOpenDiagLayout =
      r.schema === 'j72' ||
      r.startAttemptsCount !== undefined ||
      r.overRevTimeMin !== undefined ||
      r.breakInOverspeed1Min !== undefined;
    if (hasOpenDiagLayout) {
      const recRows: PassportRow[] = [
        ['Дата изготовления автомобиля', r.manufactureDate || r.programDate || '—'],
        ['Код для запасных частей', r.sparePartCode || r.firmwareId || '—'],
        ['Серийный номер двигателя', r.engineSerial || r.engineCode || '—'],
        ['Общий пробег', r.totalMileageKm !== null ? `${r.totalMileageKm} км` : '—'],
        ['Общий расход топлива', r.totalFuelLiters !== null ? `${r.totalFuelLiters} л` : '—'],
        ['Время работы двигателя', formatRecorderMinutes(r.totalEngineTimeMin, true)],
        ['Время с перегревом ОЖ', formatRecorderSeconds(r.overheatTimeSec)],
        ['Время на заниженных УОЗ (детонация)', formatRecorderMinutes(r.knockTimeMin)],
        [
          'Попыток пуска двигателя',
          r.startAttemptsCount !== null && r.startAttemptsCount !== undefined
            ? r.startAttemptsCount
            : '—'
        ],
        ['Удачных пусков двигателя', r.engineStartsCount !== null ? r.engineStartsCount : '—'],
        ['Время превышения макс. оборотов', formatRecorderMinutes(r.overRevTimeMin)],
        ['Превышение скорости (обкатка 1)', formatRecorderMinutes(r.breakInOverspeed1Min)],
        ['Превышение скорости (обкатка 2)', formatRecorderMinutes(r.breakInOverspeed2Min)],
        ['Время работы без датчика скорости', formatRecorderMinutes(r.noSpeedSensorMin)],
        ['Отключения клеммы 30 (АКБ)', r.batteryDisconnects !== null ? r.batteryDisconnects : '—'],
        ['Время с пропусками зажигания', formatRecorderMinutes(r.misfireTimeMin)],
        ['Время без датчика детонации', formatRecorderMinutes(r.noKnockSensorMin)],
        ['Время без датчика кислорода', formatRecorderMinutes(r.o2FaultTimeMin)],
        ['Время с лампой Check Engine (MIL)', formatRecorderMinutes(r.milTimeMin)],
        [
          'Изменение сервисных записей',
          (r.serviceRecordsModified ?? r.recorderActive) === null
            ? '—'
            : (r.serviceRecordsModified ?? r.recorderActive)
              ? 'Да'
              : 'Нет'
        ]
      ];
      if (r.starterDriveBefore5KmSec !== null && r.starterDriveBefore5KmSec !== undefined) {
        recRows.push([
          'Езда на стартере (до 5 км)',
          formatRecorderSeconds(r.starterDriveBefore5KmSec)
        ]);
      }
      if (r.starterDriveAfter5KmSec !== null && r.starterDriveAfter5KmSec !== undefined) {
        recRows.push([
          'Езда на стартере (после 5 км)',
          formatRecorderSeconds(r.starterDriveAfter5KmSec)
        ]);
      }
      sections.push({
        title: isJ72Ecu
          ? 'Бортовой регистратор Январь 7.2'
          : isM73Recorder
            ? 'Бортовой регистратор М73'
            : 'Бортовой регистратор',
        rows: recRows
      });
    } else {
      const isM73Recorder =
        /М73|M73/i.test(String(info.protocol || '')) || /М73|M73/i.test(String(info.ecuName || ''));
      const recorderTitle = isM73Recorder ? 'Бортовой регистратор М73' : 'Бортовой регистратор';
      sections.push({
        title: recorderTitle,
        rows: [
          ['Код двигателя', r.engineCode || '—'],
          ['Дата программирования', r.programDate || '—'],
          ['Общий пробег', r.totalMileageKm !== null ? `${r.totalMileageKm} км` : '—'],
          ['Общий расход топлива', r.totalFuelLiters !== null ? `${r.totalFuelLiters} л` : '—'],
          ['Время работы двигателя', formatRecorderMinutes(r.totalEngineTimeMin, true)],
          ['Число пусков', r.engineStartsCount !== null ? r.engineStartsCount : '—'],
          ['Время с перегревом', formatRecorderSeconds(r.overheatTimeSec)],
          ['Время с детонацией', formatRecorderMinutes(r.knockTimeMin)],
          ['Превышения оборотов', r.overRevCount !== null ? r.overRevCount : '—'],
          ['Время с Check Engine', formatRecorderMinutes(r.milTimeMin)],
          ['Время с пропусками', formatRecorderMinutes(r.misfireTimeMin)],
          ['Время с неисправным датчиком кислорода', formatRecorderMinutes(r.o2FaultTimeMin)],
          ['Время с прочими ошибками', formatRecorderMinutes(r.auxFaultTimeMin)],
          ['Отключения аккумулятора', r.batteryDisconnects !== null ? r.batteryDisconnects : '—'],
          ['Время на высоких оборотах', formatRecorderMinutes(r.highRpmTimeMin)],
          ['Время на полной нагрузке', formatRecorderMinutes(r.fullLoadTimeMin)],
          ['Критический перегрев', formatRecorderMinutes(r.criticalOverheatMin)],
          ['Критические пропуски', formatRecorderMinutes(r.criticalMisfireMin)],
          [
            'Изменение сервисных записей',
            (r.serviceRecordsModified ?? r.recorderActive) === null
              ? '—'
              : (r.serviceRecordsModified ?? r.recorderActive)
                ? 'Да'
                : 'Нет'
          ]
        ]
      });
    }
  }

  if (info.catalystWear) {
    const cw = info.catalystWear;
    const rows: PassportRow[] = [];
    if (cw.wearIndex !== undefined && cw.wearIndex !== null) {
      rows.push(['Индекс износа катализатора', cw.wearIndex.toFixed(2)]);
    }
    if (cw.oscRatios && cw.oscRatios.length > 0) {
      cw.oscRatios.forEach((v, idx) => {
        rows.push([`Коэффициент датчика кислорода #${idx + 1}`, v.toFixed(3)]);
      });
    }
    if (cw.me17CatDelta !== undefined && cw.me17CatDelta !== null) {
      rows.push(['Эффективность катализатора', cw.me17CatDelta.toFixed(3)]);
    }
    if (cw.me17Counter !== undefined && cw.me17Counter !== null) {
      rows.push(['Количество проверок катализатора', cw.me17Counter]);
    }
    if (rows.length > 0) {
      sections.push({
        title: 'Состояние катализатора',
        rows
      });
    }
  }

  if (info.emsConfigFlags && info.emsConfigFlags.length > 0) {
    sections.push({
      title: 'Комплектация EMS3132',
      rows: info.emsConfigFlags.map((item) => [item.label, item.value])
    });
  }

  if (info.m86ExtraDids && Object.keys(info.m86ExtraDids).length > 0) {
    const rows: PassportRow[] = Object.entries(info.m86ExtraDids).map(([k, v]) => [
      k,
      typeof v === 'boolean' ? (v ? 'Да' : 'Нет') : v
    ]);
    sections.push({
      title: 'Дополнительные параметры M86',
      rows
    });
  }

  if (typeof info.supportedPidCount === 'number') {
    sections.push({
      title: 'Возможности диагностики',
      rows: [
        ['Доступных датчиков', info.supportedPidCount],
        ['Ускоренное чтение пакетами', info.multiPidActive ? 'Активно' : 'Стандартный режим'],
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
      errParts.push(`отклонённых команд: ${info.adapter.atCommandFailures}`);
    }
    if ((info.adapter.truncatedMultiFrames || 0) > 0) {
      errParts.push(`неполных ответов: ${info.adapter.truncatedMultiFrames}`);
    }
    if ((info.adapter.promptFramingErrors || 0) > 0) {
      errParts.push(`ошибок приёма: ${info.adapter.promptFramingErrors}`);
    }
    sections.push({
      title: 'Диагностический адаптер',
      rows: [
        [
          'Модель / Версия',
          info.adapter.vlinkerVersion ||
            info.adapter.stnVersion ||
            info.adapter.elmVersion ||
            'ELM327'
        ],
        [
          'Ускоренный чип (vLinker / STN)',
          info.adapter.supportsST || info.adapter.supportsVT
            ? 'Поддерживается'
            : 'Стандартный ELM327'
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
        title: 'Кузовные блоки ВАЗ',
        rows: [['Результат', 'Дополнительные блоки автомобиля не ответили']]
      }
    ];
  }
  return results.map((item) => {
    const addrText =
      item.module.bus === 'CAN'
        ? `CAN ${(item.module.txId || item.module.radr).toUpperCase()}/${(item.module.rxId || item.module.tadr).toUpperCase()}`
        : `K-Line 0x${item.module.radr}`;
    const rows: PassportRow[] = [
      ['Подключение', item.module.bus === 'CAN' ? 'CAN' : 'K-Line'],
      ['Идентификатор', item.ident || 'Ответил']
    ];
    let clearAction: PassportClearAction | undefined;
    if (item.dtcError) {
      rows.push(['Ошибки', item.dtcError]);
    } else if (!item.dtcs || item.dtcs.length === 0) {
      rows.push(['Ошибки', 'Ошибок нет (0)']);
    } else {
      for (const dtc of item.dtcs) {
        rows.push([`${dtc.code} (${dtc.statusText})`, dtc.desc]);
      }
      clearAction = {
        moduleId: item.module.id,
        moduleName: item.module.name,
        buttonLabel: `Сбросить ошибки (${item.module.group})`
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
      title: 'Сводка состояния систем',
      rows: [
        ['Лампа Check Engine', r.milOn ? 'Горит (ВКЛ)' : 'Выключена'],
        ['Количество сохранённых ошибок', r.dtcCount],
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
        title: 'Бортовые тесты',
        rows: [['Результат', 'Автомобиль не вернул результатов бортовых тестов']]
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
  return [{ title: 'Стоп-кадр ошибки', rows }];
}

export function buildCanScanSections(ecus: DiscoveredEcu[]): PassportSection[] {
  const rows: PassportRow[] =
    ecus.length > 0
      ? ecus.map((e) => [e.name || `${e.tx || ''}/${e.rx}`, e.partNumber || 'Ответил'])
      : [['Результат', 'Дополнительные блоки управления не обнаружены']];
  return [{ title: 'Найденные блоки управления', rows }];
}
