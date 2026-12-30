/**
 * Типы и группы диагностики кузовных, шасси и трансмиссионных блоков ВАЗ / LADA.
 */

import type { DtcSubSystem } from '../../dtc-catalog';
import type { DtcCode } from '../../types';
import type { TransmissionParamGroup } from '../vaz-transmission-params';
import type { TransmissionServiceProcedureId } from '../vaz-transmission-service';

export type VazBodyParamGroup = TransmissionParamGroup;

export type VazBodyBus = 'KLINE' | 'CAN';
export type VazBodyBusFilter = 'ALL' | VazBodyBus;
export type VazBodyDtcProtocol = 'kwp18' | 'uds19' | 'renault17';

export type VazBodyGroup =
  | 'АБС'
  | 'ЭУР'
  | 'SRS'
  | 'КПП / Трансмиссия'
  | 'Климат / САУО'
  | 'Электропакет / ЦБКЭ'
  | 'Приборная панель'
  | 'Шлюз / Питание'
  | 'Мультимедиа / Ассистенты';

export const VAZ_BODY_GROUPS: readonly VazBodyGroup[] = Object.freeze([
  'АБС',
  'ЭУР',
  'SRS',
  'КПП / Трансмиссия',
  'Климат / САУО',
  'Электропакет / ЦБКЭ',
  'Приборная панель',
  'Шлюз / Питание',
  'Мультимедиа / Ассистенты'
]);

export type VazBodyBrand = 'ВАЗ';

export type VazBodyParserKind =
  | 'abs_b53'
  | 'abs_b80'
  | 'abs_b81'
  | 'abs_b90'
  | 'abs_b90_can'
  | 'abs_esp_vesta_can'
  | 'srs_acu3'
  | 'srs_largus'
  | 'srs_takata_can'
  | 'srs_xray_largus2_can'
  | 'srs_none'
  | 'trans_none'
  | 'amt_zf_can'
  | 'at_jatco_can'
  | 'eps_kemz'
  | 'eps_avtel'
  | 'eps_sever'
  | 'eps_aviaagr'
  | 'eps_mando'
  | 'eps_vesta_can'
  | 'eps_none'
  | 'ccs_kalina'
  | 'ccs_priora'
  | 'ccs_panasonic'
  | 'ccs_halla'
  | 'ccs_visteon_lux_can'
  | 'ccs_visteon_lux_none'
  | 'ccs_visteon_superlux_can'
  | 'ccs_vesta_can'
  | 'bcm_priora'
  | 'bcm_kalina_norma'
  | 'bcm_granta_can'
  | 'uds_ident_can';

export interface VazBodyParamItem {
  id: string;
  label: string;
  value: string;
  numericValue?: number;
  unit?: string;
  status?: 'ok' | 'warn' | 'info' | 'neutral';
  category?: string;
}

export interface PrioraMdvState {
  /** 0: джойстик зеркала влево (d[5] & 0x40) */
  mirrorLeft: boolean;
  /** 1: джойстик зеркала вправо (d[5] & 0x80) */
  mirrorRight: boolean;
  /** 2: джойстик зеркала вверх (d[5] & 0x10) */
  mirrorUp: boolean;
  /** 3: джойстик зеркала вниз (d[5] & 0x20) */
  mirrorDown: boolean;
  /** 4: выбор левого зеркала (d[5] & 0x01) */
  mirrorSelectLeft: boolean;
  /** 5: выбор правого зеркала (d[5] & 0x02) */
  mirrorSelectRight: boolean;
  /** 6: ЭСП передний левый вверх (d[4] & 0x02) */
  winFlUp: boolean;
  /** 7: ЭСП передний левый вниз (d[4] & 0x01) */
  winFlDown: boolean;
  /** 8: ЭСП передний правый вверх (d[4] & 0x08) */
  winFrUp: boolean;
  /** 9: ЭСП передний правый вниз (d[4] & 0x04) */
  winFrDown: boolean;
  /** 10: ЭСП задний левый вверх (d[4] & 0x20) */
  winRlUp: boolean;
  /** 11: ЭСП задний левый вниз (d[4] & 0x10) */
  winRlDown: boolean;
  /** 12: ЭСП задний правый вверх (d[4] & 0x80) */
  winRrUp: boolean;
  /** 13: ЭСП задний правый вниз (d[4] & 0x40) */
  winRrDown: boolean;
  /** 14: кнопка центрального замка ЦЗ (d[3] & 0x04) */
  centralLock: boolean;
  /** 15: кнопка блокировки задних ЭСП (d[3] & 0x08) */
  rearWindowLock: boolean;
  /** Концевики дверей/капота/багажника, зажигание и статус замка водителя (d[0]) */
  ignition: boolean;
  doorDriver: boolean;
  doorPass: boolean;
  doorRear: boolean;
  hood: boolean;
  trunk: boolean;
  driverLockUnlocked: boolean;
}

export interface VazBodyLiveData {
  moduleId: string;
  moduleName: string;
  group: VazBodyGroup;
  timestamp: number;
  params: VazBodyParamItem[];
  rawFrames: Record<string, string>;
  paramGroupId?: string;
  prioraMdv?: PrioraMdvState;
}

export interface VazBodyActuatorAction {
  id: string;
  label: string;
  description: string;
  /** Команда-предподготовка перед включением (например 3E для Калины НОРМА или 31FBFF для АБС 8.1) */
  preCmd?: string;
  /** Команда активации ИМ */
  onCmd: string;
  /** Команда выключения ИМ (после удержания) */
  offCmd?: string;
  /** Дополнительная команда возврата управления ЭБУ (например 30 <ID> 00 или 31FBFF) */
  releaseCmd?: string;
  /** Команда входа в режим управления ИМ KWP 30 (30 <ID> 01) */
  enterCmd?: string;
  /** Время удержания до автоотключения, мс */
  durationMs: number;
  /** Для клапанов/насоса АБС требуется двойное предупреждение о стоянке */
  requiresDoubleParkingWarning?: boolean;
  /** Команда KWP2000 длиннее 7 байт: стандартный ELM327 её отклоняет (требуется STN/vLinker или прямой K-Line) */
  requiresLongKwpTx?: boolean;
}

export interface VazBodyModule {
  id: string;
  name: string;
  shortName: string;
  group: VazBodyGroup;
  brands: readonly VazBodyBrand[];
  bus: VazBodyBus;
  /** Для K-Line: физический адрес блока (RADR). Для CAN: дублирует txId для обратной совместимости */
  radr: string;
  /** Для K-Line: адрес тестера (TADR, обычно F1/F0). Для CAN: дублирует rxId для обратной совместимости */
  tadr: string;
  /** 11-bit CAN TX ID (заголовок запроса AT SH / AT FCSH), например 7E3 / 740 / 7E5 / 752 / 7E1 */
  txId?: string;
  /** 11-bit CAN RX ID (фильтр ответа AT CRA), например 7EB / 760 / 7ED / 772 / 7E9 */
  rxId?: string;
  sds: string | null;
  /** Резервные команды StartDiagnosticSession (например 10 C0 для XRay/Largus 2 поверх 10 03 на 752/772) */
  sdsFallbacks?: readonly string[];
  /** Не прерывать перебор sdsFallbacks при NO DATA на первом SDS даже в режиме fastScan (для общих адресов 752/772) */
  alwaysTrySdsFallbacks?: boolean;
  tp: string;
  /** Протокол чтения/разбора ошибок: KWP 18/58, UDS 19/59 (+ FTB) или Renault 17/57 */
  dtcProtocol?: VazBodyDtcProtocol;
  /** Уточнённый словарь DTC подварианта блока (разделение коллизий SRS/EPS/BCM по OpenDiag) */
  dtcSubSystem?: DtcSubSystem;
  identCmd: string;
  /** Дополнительные команды идентификации (проверяются по порядку до первого непустого ответа или все при collectAllIdents) */
  identCmds?: readonly string[];
  /** Собирать все доступные DID идентификации (22 F187 / F190 / F194 / F195) с грациозным пропуском неподдержанных */
  collectAllIdents?: boolean;
  /** Короткий ELM327 таймаут AT ST (hex, в шагах по 4 мс) для быстрого автосканирования отсутствующих CAN-блоков */
  fastScanAtSt?: string;
  dtcCmds: string[];
  /** Команды чтения DTC, ответы которых нужно объединять и дедуплицировать (например 17FF00 + 17FFFF в ABS 8.0 / Largus) */
  dtcBankCmds?: readonly string[];
  clearCmds: string[];
  paramCmds: string[];
  /** Подгруппы оптимизированного опроса / фильтрации живых параметров (например для АМТ ZF и АКПП Jatco) */
  paramGroups?: readonly VazBodyParamGroup[];
  /** Идентификатор активной по умолчанию подгруппы параметров */
  defaultParamGroupId?: string;
  /** Безопасные сервисные процедуры блока (адаптация точки касания АМТ, сброс счётчика масла Jatco) */
  serviceProcedures?: readonly TransmissionServiceProcedureId[];
  parserKind: VazBodyParserKind;
  /** Пояснение в UI, если живые параметры отключены по безопасности или не подтверждены открытыми источниками */
  paramsNote?: string;
  /** Представитель уникальной физической пары RADR/TADR или TX/RX для быстрого автоскана */
  scanRepresentative?: boolean;
  actuators: readonly VazBodyActuatorAction[];
}

export interface VazBodyScanResult {
  module: VazBodyModule;
  online: boolean;
  ident: string;
  /** Детализация успешно прочитанных UDS DID / K-Line идентификации (например 22F187, 1AE0) */
  identDetails?: Record<string, string>;
  dtcs: DtcCode[];
  /** Сообщение, если блок вышел на связь, но чтение DTC отклонено (например 7F1822 / 7F1811) */
  dtcError?: string;
}

export interface VazBodyActuatorRunOptions {
  /** Текущая скорость авто (км/ч). При > 0 выполнение жёстко блокируется */
  speed?: number;
  /** Переопределение длительности удержания (для тестов или точной настройки) */
  holdMs?: number;
  /** Опциональная задержка для детерминированных unit-тестов */
  delayFn?: (ms: number) => Promise<void>;
}

export interface VazBodyActuatorRunResult {
  ok: boolean;
  moduleId: string;
  actuatorId: string;
  sentCommands: string[];
  response: string;
}
