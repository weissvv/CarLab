/**
 * Форматирование секций отчёта для модального окна «Паспорт автомобиля».
 */

import type { VazBodyScanResult } from '../../core/protocols/vaz';
import type {
  DiscoveredEcu,
  EcuInfo,
  FreezeFrameResult,
  Mode06TestResult,
  ReadinessResult
} from '../../core/types';

export type PassportRow = [string, string | number];

export interface PassportClearAction {
  moduleId: string;
  moduleName: string;
  buttonLabel: string;
}

export interface PassportSection {
  title: string;
  rows: PassportRow[];
  clearAction?: PassportClearAction;
}

export function buildEcuInfoSections(info: EcuInfo): PassportSection[] {
  const sections: PassportSection[] = [
    {
      title: 'Общие сведения ЭБУ',
      rows: [
        ['Профиль', info.protocol || '—'],
        ['Шина', info.bus || '—'],
        ['VIN', info.vin || '—'],
        ['Калибровка / Прошивка', info.calibrationId || '—'],
        ['Блок управления', info.ecuName || '—']
      ]
    }
  ];

  if (info.recorder) {
    const r = info.recorder;
    sections.push({
      title: 'Регистратор М73 (Кадр 21 05)',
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
        ['Отключения АКБ', r.batteryDisconnects !== null ? r.batteryDisconnects : '—'],
        ['Регистратор активен', r.recorderActive === null ? '—' : r.recorderActive ? 'Да' : 'Нет']
      ]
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
        title: 'Кузовные блоки ВАЗ (K-Line)',
        rows: [['Результат', 'Кузовные блоки на K-Line (01/04/22/2C/30/41/60) не ответили']]
      }
    ];
  }
  return results.map((item) => {
    const rows: PassportRow[] = [['Идентификатор', item.ident || 'Ответил OK']];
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
      title: `${item.module.name} (0x${item.module.radr})`,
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
  const grouped = new Map<string, PassportRow[]>();
  for (const t of list) {
    const rows = grouped.get(t.midName) || [];
    const u = t.unit ? ` ${t.unit}` : '';
    const status = t.passed ? 'OK' : 'ВНЕ НОРМЫ';
    rows.push([t.tidName, `${t.value}${u} [${t.min}..${t.max}] • ${status}`]);
    grouped.set(t.midName, rows);
  }
  return Array.from(grouped.entries()).map(([title, rows]) => ({ title, rows }));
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
