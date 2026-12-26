/**
 * Строгая TypeScript-схема ленивого каталога расширенных профилей иномарок CarLab.
 * Индекс (`PROFILE_CATALOG_INDEX`) загружается синхронно (<15 КБ), а полные определения
 * профилей с UDS/Mode 21/22 PID и формулами Formula Engine v2 подгружаются по требованию
 * через динамический `import()` шарда выбранной марки.
 */

import type {
  CustomPidDef,
  ProfileCategory,
  ProtocolType,
  UdsEcuTarget,
  VagTp20MeasuringGroupSpec,
  VehicleProfile
} from '../types';

export type ProfileCatalogShardId =
  | 'vag'
  | 'hyundai-kia'
  | 'toyota-lexus'
  | 'renault-nissan'
  | 'gm-opel-chevrolet'
  | 'ford-mazda'
  | 'honda-acura'
  | 'mitsubishi'
  | 'subaru'
  | 'psa'
  | 'bmw'
  | 'mercedes'
  | 'chery-group'
  | 'geely-belgee'
  | 'haval-gwm';

export interface ProfileCatalogIndexEntry {
  readonly id: string;
  readonly shardId: ProfileCatalogShardId;
  readonly name: string;
  readonly shortBadge: string;
  readonly brand: string;
  readonly models: readonly string[];
  readonly years: string;
  readonly busLabel: string;
  readonly category: ProfileCategory;
  readonly protocolType: ProtocolType;
  readonly protocolCode: string;
  readonly defaultHeader: string;
  readonly moduleAddr?: number;
  readonly recommended?: boolean;
  readonly description: string;
  /** Краткий список названий ECU для превью карточки без загрузки шарда. */
  readonly ecuPreview: readonly string[];
  readonly ecuCount: number;
  /** Количество расширенных профильных PID / групп измерений. */
  readonly pidCount: number;
  /** Ключевые возможности профиля для превью (АКПП/CVT/DSG, TPMS, AWD, DPF, Hybrid и т.д.). */
  readonly highlights: readonly string[];
}

export interface CatalogProfileDefinition extends VehicleProfile {
  id: string;
  name: string;
  shortBadge: string;
  brand: string;
  models: string[];
  years: string;
  busLabel: string;
  catalogShard: ProfileCatalogShardId;
  category: ProfileCategory;
  group: string;
  description: string;
  protocolType: ProtocolType;
  protocolCode: string;
  defaultHeader: string;
  useObd2: boolean;
  enableUdsScan: boolean;
  autoTestCustomPids: boolean;
  udsEcus: UdsEcuTarget[];
  customPids: CustomPidDef[];
  vagMeasuringGroups?: VagTp20MeasuringGroupSpec[];
  builtin: true;
}
