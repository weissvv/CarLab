/**
 * Типы и декларативные схемы конфигурации модулей ЦБКЭ (Приора, Калина НОРМА, Гранта CAN).
 */

export type BcmConfigModuleId = 'bcm_41' | 'bcm_kalina_norma' | 'bcm_granta_can';

export type BcmConfigValue = boolean | number | string;
export type BcmConfigValues = Record<string, BcmConfigValue>;

export interface BcmConfigParamBase {
  id: string;
  label: string;
  description: string;
  section: string;
  readSlot: string;
  readByteOffset: number;
  writeSlot: string;
  writeByteOffset: number;
  /** Проверяется ли параметр при повторном чтении после записи (по умолчанию true) */
  verifiable?: boolean;
  /** Команда записи для модулей с пофлаговой записью (например 3B 31 0F / F0) */
  writeCmdOn?: string;
  writeCmdOff?: string;
}

export interface BcmConfigBooleanParam extends BcmConfigParamBase {
  kind: 'boolean';
  readMask: number;
  writeMask: number;
  onLabel?: string;
  offLabel?: string;
}

export interface BcmConfigEnumOption {
  value: string;
  label: string;
  rawBits: number;
}

export interface BcmConfigEnumParam extends BcmConfigParamBase {
  kind: 'enum';
  readMask: number;
  writeMask: number;
  options: readonly BcmConfigEnumOption[];
  defaultValue: string;
}

export interface BcmConfigNumberParam extends BcmConfigParamBase {
  kind: 'number';
  byteLength: 1 | 2;
  endianness: 'be' | 'le';
  scale: number;
  min: number;
  max: number;
  step: number;
  decimals: number;
  unit: string;
}

export type BcmConfigParamSpec = BcmConfigBooleanParam | BcmConfigEnumParam | BcmConfigNumberParam;

export interface BcmConfigSchema {
  moduleId: BcmConfigModuleId;
  title: string;
  bus: 'KLINE' | 'CAN';
  notice?: string;
  params: readonly BcmConfigParamSpec[];
}

export interface BcmConfigDiffItem {
  paramId: string;
  label: string;
  beforeValue: BcmConfigValue;
  afterValue: BcmConfigValue;
  beforeFormatted: string;
  afterFormatted: string;
  slotKey: string;
  rawBeforeHex?: string;
  rawAfterHex?: string;
}

export interface BcmConfigMismatch {
  paramId: string;
  label: string;
  expected: string;
  actual: string;
}

export interface BcmConfigReadResult {
  moduleId: BcmConfigModuleId;
  rawSlots: Record<string, Uint8Array>;
  rawHexSlots: Record<string, string>;
  values: BcmConfigValues;
  readAt: number;
  sentCommands: string[];
}

export interface BcmConfigWriteOptions {
  /** Задержка перед контрольным повторным чтением, мс (по умолчанию 150) */
  verifyDelayMs?: number;
  /** Задержка при ожидании NRC 78 (ResponsePending), мс (по умолчанию 300) */
  pendingDelayMs?: number;
  /** Максимум повторов при NRC 78 (по умолчанию 5) */
  maxPendingRetries?: number;
  /** Кастомная функция ожидания (удобно для unit-тестов) */
  delayFn?: (ms: number) => Promise<void>;
  /** Принудительная запись всех слотов (например при откате) */
  forceWriteAll?: boolean;
}

export interface BcmConfigWriteResult {
  ok: boolean;
  verified: boolean;
  moduleId: BcmConfigModuleId;
  writtenRawSlots: Record<string, Uint8Array>;
  writtenHexSlots: Record<string, string>;
  verifiedRawSlots: Record<string, Uint8Array> | null;
  verifiedHexSlots: Record<string, string> | null;
  verifiedValues: BcmConfigValues | null;
  mismatches: BcmConfigMismatch[];
  sentCommands: string[];
  error?: string;
}

export interface BcmConfigEncodeResult {
  nextRawSlots: Record<string, Uint8Array>;
  validationErrors: Record<string, string>;
  changedSlotKeys: string[];
  changedParamIds: string[];
}

// ---------- Декларативные схемы конфигурации 3 блоков ЦБКЭ ----------

const BCM_PRIORA_SCHEMA: BcmConfigSchema = {
  moduleId: 'bcm_41',
  title: 'Настройки электропакета Приора',
  bus: 'KLINE',
  notice:
    'Блок сообщает текущие настройки охраны и замков, но не подсказывает вашу комплектацию («Норма» или «Люкс»). Перед сохранением проверьте, что выбрана правильная комплектация.',
  params: [
    {
      id: 'auto_arm',
      label: 'Автопостановка на охрану',
      description: 'Автоматический возврат в охрану при случайном снятии без открытия дверей',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x01,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'auto_unlock_ign_off',
      label: 'Автоотпирание при выключении зажигания',
      description: 'Открытие центрального замка после выключения зажигания',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x02,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x02,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'siren_enabled',
      label: 'Работа сирены в режиме охраны',
      description: 'Звуковой сигнал штатной сирены при срабатывании тревоги',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x04,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x04,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'alarm_disabled',
      label: 'Отключить штатную сигнализацию',
      description: 'Выключить охранные функции блока, оставив только центральный замок',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x20,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x08,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'siren_monotone',
      label: 'Монотонный сигнал сирены',
      description: 'Непрерывный тон сирены вместо прерывистого сигнала тревоги',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x40,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x10,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'step_unlock',
      label: 'Раздельное отпирание дверей',
      description: 'Первое нажатие на пульте открывает дверь водителя, второе — остальные двери',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2101',
      readByteOffset: 9,
      readMask: 0x80,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0x20,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'trim_level',
      label: 'Комплектация электропакета',
      description: 'Выбор версии электропакета вашего автомобиля: «Норма» или «Люкс»',
      section: 'Комплектация',
      kind: 'enum',
      readSlot: 'write_cfg',
      readByteOffset: 0,
      readMask: 0xc0,
      writeSlot: 'write_cfg',
      writeByteOffset: 0,
      writeMask: 0xc0,
      verifiable: false,
      defaultValue: 'norma',
      options: [
        { value: 'norma', label: 'Норма', rawBits: 0x40 },
        { value: 'lux', label: 'Люкс', rawBits: 0x80 }
      ]
    }
  ]
};

const BCM_KALINA_NORMA_SCHEMA: BcmConfigSchema = {
  moduleId: 'bcm_kalina_norma',
  title: 'Настройки электропакета Калина НОРМА (АПС-6.1)',
  bus: 'KLINE',
  params: [
    {
      id: 'siren_enabled',
      label: 'Охранная сирена',
      description: 'Включить звуковой сигнал штатной охранной сигнализации',
      section: 'Охрана и сирена',
      kind: 'boolean',
      readSlot: 'frame_2130',
      readByteOffset: 9,
      readMask: 0x08,
      writeSlot: 'frame_2130',
      writeByteOffset: 9,
      writeMask: 0x08,
      writeCmdOn: '3B310F',
      writeCmdOff: '3B31F0',
      onLabel: 'Вкл',
      offLabel: 'Выкл'
    },
    {
      id: 'step_unlock',
      label: 'Раздельное отпирание дверей',
      description: 'Переключение режима отпирания центрального замка',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2130',
      readByteOffset: 0,
      readMask: 0x10,
      writeSlot: 'frame_2130',
      writeByteOffset: 0,
      writeMask: 0x10,
      writeCmdOn: '3B360F',
      writeCmdOff: '3B36F0',
      onLabel: 'Вкл',
      offLabel: 'Выкл'
    },
    {
      id: 'auto_relock',
      label: 'Автовозврат блокировки дверей',
      description:
        'Автоматическое запирание замков, если после снятия с охраны двери не открывались',
      section: 'Центральный замок',
      kind: 'boolean',
      readSlot: 'frame_2130',
      readByteOffset: 0,
      readMask: 0x20,
      writeSlot: 'frame_2130',
      writeByteOffset: 0,
      writeMask: 0x20,
      writeCmdOn: '3B370F',
      writeCmdOff: '3B37F0',
      onLabel: 'Вкл',
      offLabel: 'Выкл'
    }
  ]
};

const BCM_GRANTA_CAN_SCHEMA: BcmConfigSchema = {
  moduleId: 'bcm_granta_can',
  title: 'Настройки электропакета Granta / Priora 2',
  bus: 'CAN',
  params: [
    {
      id: 'wiper_washer_delay',
      label: 'Задержка стеклоочистителей после омывателя',
      description: 'Пауза между подачей воды и первым взмахом щёток (0.00–2.55 с)',
      section: 'Таймеры и комфорт',
      kind: 'number',
      readSlot: 'r01',
      readByteOffset: 0,
      writeSlot: 'r01',
      writeByteOffset: 0,
      byteLength: 1,
      endianness: 'be',
      scale: 100,
      min: 0,
      max: 2.55,
      step: 0.05,
      decimals: 2,
      unit: 'сек'
    },
    {
      id: 'dome_light_ign_off',
      label: 'Плафон после выключения зажигания',
      description: 'Автоматическое включение света в салоне после выключения зажигания',
      section: 'Освещение салона',
      kind: 'boolean',
      readSlot: 'r02',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r02',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'dome_light_off_delay',
      label: 'Задержка выключения плафона салона',
      description: 'Время плавного гашения света в салоне после закрытия дверей (0–60 с)',
      section: 'Освещение салона',
      kind: 'number',
      readSlot: 'r03',
      readByteOffset: 0,
      writeSlot: 'r03',
      writeByteOffset: 0,
      byteLength: 2,
      endianness: 'le',
      scale: 100,
      min: 0,
      max: 60,
      step: 0.5,
      decimals: 1,
      unit: 'сек'
    },
    {
      id: 'power_save_delay',
      label: 'Задержка режима энергосбережения',
      description:
        'Время до автоматического отключения электроприборов салона после выключения зажигания (0–10 мин)',
      section: 'Таймеры и комфорт',
      kind: 'number',
      readSlot: 'r04',
      readByteOffset: 0,
      writeSlot: 'r04',
      writeByteOffset: 0,
      byteLength: 2,
      endianness: 'le',
      scale: 6000,
      min: 0,
      max: 10,
      step: 0.5,
      decimals: 1,
      unit: 'мин'
    },
    {
      id: 'step_unlock',
      label: 'Раздельное отпирание дверей',
      description: 'Сначала открывается дверь водителя, вторым нажатием — все остальные двери',
      section: 'Центральный замок и стёкла',
      kind: 'boolean',
      readSlot: 'r05',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r05',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'auto_unlock_ign_off',
      label: 'Автоотпирание дверей при выключении зажигания',
      description: 'Автоматическое отпирание замков дверей после выключения зажигания',
      section: 'Центральный замок и стёкла',
      kind: 'boolean',
      readSlot: 'r06',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r06',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    },
    {
      id: 'auto_windows',
      label: 'Автоматический подъём и опускание стёкол',
      description: 'Управление стеклоподъёмниками «в одно касание»',
      section: 'Центральный замок и стёкла',
      kind: 'boolean',
      readSlot: 'r07',
      readByteOffset: 0,
      readMask: 0x01,
      writeSlot: 'r07',
      writeByteOffset: 0,
      writeMask: 0x01,
      onLabel: 'Да',
      offLabel: 'Нет'
    }
  ]
};

export const BCM_CONFIG_SCHEMAS: Readonly<Record<BcmConfigModuleId, BcmConfigSchema>> =
  Object.freeze({
    bcm_41: BCM_PRIORA_SCHEMA,
    bcm_kalina_norma: BCM_KALINA_NORMA_SCHEMA,
    bcm_granta_can: BCM_GRANTA_CAN_SCHEMA
  });

export function isBcmConfigSupported(
  moduleId: string | null | undefined
): moduleId is BcmConfigModuleId {
  return moduleId === 'bcm_41' || moduleId === 'bcm_kalina_norma' || moduleId === 'bcm_granta_can';
}

export function getBcmConfigSchema(moduleId: string): BcmConfigSchema | undefined {
  return isBcmConfigSupported(moduleId) ? BCM_CONFIG_SCHEMAS[moduleId] : undefined;
}
