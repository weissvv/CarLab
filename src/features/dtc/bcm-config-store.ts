/**
 * Подстор редактора конфигурации модулей ЦБКЭ (чтение, RMW-запись, верификация и откат из бэкапа).
 */

import { batch, signal } from '@preact/signals';
import {
  type BcmConfigModuleId,
  type BcmConfigValue,
  type BcmConfigValues,
  type BcmConfigWriteOptions,
  type BcmConfigWriteResult,
  buildBcmConfigConfirmText,
  cloneRawSlots,
  computeBcmConfigDiff,
  encodeBcmConfigRmw,
  hexMapToRawSlots,
  isBcmConfigSupported,
  readBcmConfig,
  validateBcmConfigValues,
  writeBcmConfig
} from '../../core/protocols/vaz-bcm-config';
import { VazBodyScanner } from '../../core/protocols/vaz-body-modules';
import {
  type BcmConfigBackupSnapshot,
  ensureInitialBcmConfigBackup,
  getBcmConfigBackup
} from './bcm-config-backup';
import { stopBodyModuleLivePollAction } from './body-store';
import {
  bcmConfigBusy,
  bodyLiveBusy,
  type DtcHost,
  restoreEngineChannelAfterBodyOp,
  transServiceBusy
} from './shared';

export const bcmConfigWriting = signal<boolean>(false);
export const bcmConfigModuleId = signal<BcmConfigModuleId | null>(null);
export const bcmConfigOriginalRaw = signal<Record<string, Uint8Array> | null>(null);
export const bcmConfigCurrentValues = signal<BcmConfigValues | null>(null);
export const bcmConfigDraftValues = signal<BcmConfigValues | null>(null);
export const bcmConfigBackup = signal<BcmConfigBackupSnapshot | null>(null);
export const bcmConfigReadAt = signal<number | null>(null);
export const bcmConfigError = signal<string>('');
export const bcmConfigStatus = signal<string>('');
export const bcmConfigLastVerified = signal<boolean | null>(null);

export function resetBcmConfigState(): void {
  batch(() => {
    bcmConfigBusy.value = false;
    bcmConfigWriting.value = false;
    bcmConfigModuleId.value = null;
    bcmConfigOriginalRaw.value = null;
    bcmConfigCurrentValues.value = null;
    bcmConfigDraftValues.value = null;
    bcmConfigBackup.value = null;
    bcmConfigReadAt.value = null;
    bcmConfigError.value = '';
    bcmConfigStatus.value = '';
    bcmConfigLastVerified.value = null;
  });
}

export function setBcmConfigDraftValueAction(paramId: string, value: BcmConfigValue): void {
  const currentDraft = bcmConfigDraftValues.value;
  if (!currentDraft) return;
  bcmConfigDraftValues.value = {
    ...currentDraft,
    [paramId]: value
  };
}

export function resetBcmConfigDraftAction(): void {
  const current = bcmConfigCurrentValues.value;
  if (!current) return;
  bcmConfigDraftValues.value = { ...current };
  bcmConfigError.value = '';
}

export async function readBcmConfigAction(
  host: DtcHost,
  moduleId: string,
  options?: { delayFn?: (ms: number) => Promise<void> }
): Promise<boolean> {
  if (!isBcmConfigSupported(moduleId)) {
    host.showToast('Редактор конфигурации не поддерживается данным блоком');
    return false;
  }
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return false;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return false;
  }
  if (
    host.isActuatorBusy() ||
    bodyLiveBusy.value ||
    transServiceBusy.value ||
    bcmConfigBusy.value
  ) {
    host.showToast('Шина занята другой операцией, подождите');
    return false;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return false;

  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  batch(() => {
    bcmConfigBusy.value = true;
    bcmConfigWriting.value = false;
    bcmConfigError.value = '';
    bcmConfigStatus.value = `Чтение конфигурации «${mod.shortName}»...`;
  });
  host.logSys('sys', `ACTION readBcmConfig(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const prevWriteByte =
      moduleId === 'bcm_41' && bcmConfigModuleId.value === 'bcm_41'
        ? bcmConfigOriginalRaw.value?.write_cfg?.[0]
        : undefined;
    const res = await readBcmConfig(elm, moduleId, {
      ...(options?.delayFn ? { delayFn: options.delayFn } : {}),
      ...(prevWriteByte !== undefined ? { prevPrioraWriteByte: prevWriteByte } : {})
    });
    const backup = getBcmConfigBackup(moduleId);
    batch(() => {
      bcmConfigModuleId.value = moduleId;
      bcmConfigOriginalRaw.value = cloneRawSlots(res.rawSlots);
      bcmConfigCurrentValues.value = { ...res.values };
      bcmConfigDraftValues.value = { ...res.values };
      bcmConfigBackup.value = backup;
      bcmConfigReadAt.value = res.readAt;
      bcmConfigError.value = '';
      bcmConfigStatus.value = `Конфигурация «${mod.shortName}» считана`;
      bcmConfigLastVerified.value = null;
    });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      bcmConfigError.value = msg;
      bcmConfigStatus.value = '';
    });
    host.showToast(`Ошибка чтения конфигурации: ${msg}`);
    return false;
  } finally {
    bcmConfigBusy.value = false;
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

async function verifyZeroSpeedForBcmConfig(
  host: DtcHost,
  actionLabel: string
): Promise<string | null> {
  if (typeof host.readFresh2101ForSafety !== 'function') {
    return `Невозможно проверить текущую скорость автомобиля. ${actionLabel} заблокирована в целях безопасности.`;
  }
  const fresh = await host.readFresh2101ForSafety({ checkRegCancel: false }).catch(() => null);
  if (!fresh || !Number.isFinite(fresh.speed)) {
    return `Не удалось проверить текущую скорость автомобиля (нет ответа от ЭБУ). ${actionLabel} заблокирована в целях безопасности.`;
  }
  if (fresh.speed !== 0) {
    return `${actionLabel} заблокирована: автомобиль в движении (${fresh.speed} км/ч)!`;
  }
  return null;
}

export async function writeBcmConfigAction(
  host: DtcHost,
  moduleId: string,
  options?: BcmConfigWriteOptions
): Promise<BcmConfigWriteResult | null> {
  if (!isBcmConfigSupported(moduleId)) return null;
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return null;
  }
  if (
    host.isActuatorBusy() ||
    bodyLiveBusy.value ||
    transServiceBusy.value ||
    bcmConfigBusy.value
  ) {
    host.showToast('Шина занята другой операцией, подождите');
    return null;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  const originalRaw = bcmConfigOriginalRaw.value;
  const currentValues = bcmConfigCurrentValues.value;
  const draftValues = bcmConfigDraftValues.value;
  if (
    !mod ||
    bcmConfigModuleId.value !== moduleId ||
    !originalRaw ||
    !currentValues ||
    !draftValues
  ) {
    host.showToast('Сначала считайте текущую конфигурацию блока');
    return null;
  }

  const validationErrors = validateBcmConfigValues(moduleId, draftValues);
  const firstErr = Object.values(validationErrors)[0];
  if (firstErr) {
    bcmConfigError.value = firstErr;
    host.showToast(firstErr);
    return null;
  }

  const previewEncoded = encodeBcmConfigRmw(moduleId, originalRaw, draftValues);
  const diff = computeBcmConfigDiff(
    moduleId,
    currentValues,
    draftValues,
    originalRaw,
    previewEncoded.nextRawSlots
  );
  if (diff.length === 0) {
    host.showToast('Нет изменений для записи в блок');
    return null;
  }

  const confirmMessage = buildBcmConfigConfirmText(mod.name, diff, 'write');
  const confirmed = await host.showConfirm(confirmMessage, {
    title: `Запись конфигурации: ${mod.shortName}`,
    confirmText: 'Записать в блок',
    cancelText: 'Отмена',
    danger: true
  });
  if (!confirmed) return null;
  if (
    !elm.isConnected ||
    !host.isEcuChannelReady() ||
    host.isActuatorBusy() ||
    bodyLiveBusy.value ||
    transServiceBusy.value ||
    bcmConfigBusy.value ||
    bcmConfigModuleId.value !== moduleId
  ) {
    return null;
  }

  // Автоматически сохраняем снимок исходных байтов перед первой записью
  const { snapshot: initialBackup, created: backupCreated } = ensureInitialBcmConfigBackup({
    moduleId,
    moduleName: mod.name,
    rawSlots: originalRaw,
    values: currentValues
  });
  bcmConfigBackup.value = initialBackup;
  if (backupCreated) {
    host.logSys(
      'sys',
      `Saved initial BCM config backup for ${moduleId} (${initialBackup.savedAtIso})`
    );
  }

  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  batch(() => {
    bcmConfigBusy.value = true;
    bcmConfigWriting.value = true;
    bcmConfigError.value = '';
    bcmConfigStatus.value = `Запись и верификация конфигурации «${mod.shortName}»...`;
  });
  host.logSys(
    'sys',
    `ACTION writeBcmConfig(${moduleId}, changed=${diff.map((d) => d.paramId).join(',')})`
  );
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  try {
    const safetyBlockReason = await verifyZeroSpeedForBcmConfig(host, 'Запись конфигурации ЦБКЭ');
    if (safetyBlockReason) {
      batch(() => {
        bcmConfigError.value = safetyBlockReason;
        bcmConfigStatus.value = '';
      });
      pendingAlert = safetyBlockReason;
      return null;
    }

    const res = await writeBcmConfig(elm, moduleId, originalRaw, draftValues, options);
    batch(() => {
      if (res.verifiedRawSlots) {
        bcmConfigOriginalRaw.value = cloneRawSlots(res.verifiedRawSlots);
      }
      if (res.verifiedValues) {
        bcmConfigCurrentValues.value = { ...res.verifiedValues };
        bcmConfigDraftValues.value = { ...res.verifiedValues };
      }
      bcmConfigReadAt.value = Date.now();
      bcmConfigLastVerified.value = res.verified;
      if (res.verified) {
        bcmConfigError.value = '';
        bcmConfigStatus.value = `Конфигурация «${mod.shortName}» записана и верифицирована`;
      } else {
        const details = res.mismatches
          .map((m) => `• ${m.label}: ожидалось «${m.expected}», считано «${m.actual}»`)
          .join('\n');
        bcmConfigError.value = res.error || 'Верификация выявила расхождения';
        bcmConfigStatus.value = 'Требуется проверка конфигурации после записи';
        pendingAlert = `Команда записи выполнена, но повторное чтение выявило расхождения:\n\n${details}`;
      }
    });
    host.showToast(
      res.verified
        ? `Конфигурация «${mod.shortName}» записана и подтверждена`
        : `Внимание: верификация «${mod.shortName}» выявила расхождения`
    );
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      bcmConfigError.value = msg;
      bcmConfigStatus.value = '';
      bcmConfigLastVerified.value = false;
    });
    pendingAlert = `Не удалось записать конфигурацию «${mod.shortName}»:\n\n${msg}`;
    return null;
  } finally {
    batch(() => {
      bcmConfigBusy.value = false;
      bcmConfigWriting.value = false;
    });
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: `Конфигурация ЦБКЭ: ${mod.shortName}` });
    }
  }
}

export async function restoreBcmConfigBackupAction(
  host: DtcHost,
  moduleId: string,
  options?: BcmConfigWriteOptions
): Promise<BcmConfigWriteResult | null> {
  if (!isBcmConfigSupported(moduleId)) return null;
  const elm = host.getElm();
  if (!elm?.isConnected) {
    host.showToast('Сначала подключитесь к адаптеру');
    return null;
  }
  if (!host.isEcuChannelReady()) {
    host.showToast('Идёт инициализация или переподключение ЭБУ, подождите');
    return null;
  }
  if (
    host.isActuatorBusy() ||
    bodyLiveBusy.value ||
    transServiceBusy.value ||
    bcmConfigBusy.value
  ) {
    host.showToast('Шина занята другой операцией, подождите');
    return null;
  }

  const mod = VazBodyScanner.getModuleById(moduleId);
  if (!mod) return null;

  const backup = getBcmConfigBackup(moduleId);
  if (!backup) {
    host.showToast('Исходный снимок конфигурации для этого блока ещё не сохранён');
    return null;
  }

  // Если текущая конфигурация блока ещё не считывалась в этой сессии — сначала читаем реальные байты из ЭБУ,
  // иначе сравнение backup с самим собой ошибочно выдаст diff.length === 0 и отменит откат.
  if (
    bcmConfigModuleId.value !== moduleId ||
    !bcmConfigOriginalRaw.value ||
    !bcmConfigCurrentValues.value
  ) {
    const readOk = await readBcmConfigAction(host, moduleId, {
      delayFn: options?.delayFn
    });
    if (!readOk) return null;
  }

  const baseRaw =
    bcmConfigModuleId.value === moduleId && bcmConfigOriginalRaw.value
      ? bcmConfigOriginalRaw.value
      : hexMapToRawSlots(backup.rawHexSlots);
  const currentValues =
    bcmConfigModuleId.value === moduleId && bcmConfigCurrentValues.value
      ? bcmConfigCurrentValues.value
      : backup.values;

  const encodedRestore = encodeBcmConfigRmw(moduleId, baseRaw, backup.values);
  const diff = computeBcmConfigDiff(
    moduleId,
    currentValues,
    backup.values,
    baseRaw,
    encodedRestore.nextRawSlots
  );

  if (diff.length === 0) {
    bcmConfigDraftValues.value = { ...currentValues };
    host.showToast('Текущая конфигурация блока уже совпадает с исходным снимком');
    return null;
  }

  const confirmMessage = buildBcmConfigConfirmText(mod.name, diff, 'restore');
  const confirmed = await host.showConfirm(confirmMessage, {
    title: `Восстановление исходной конфигурации: ${mod.shortName}`,
    confirmText: 'Восстановить',
    cancelText: 'Отмена',
    danger: true
  });
  if (!confirmed) return null;
  if (
    !elm.isConnected ||
    !host.isEcuChannelReady() ||
    host.isActuatorBusy() ||
    bodyLiveBusy.value ||
    transServiceBusy.value ||
    bcmConfigBusy.value
  ) {
    return null;
  }

  stopBodyModuleLivePollAction();
  host.beginBusyOperation();
  batch(() => {
    bcmConfigBusy.value = true;
    bcmConfigWriting.value = true;
    bcmConfigError.value = '';
    bcmConfigStatus.value = `Восстановление исходной конфигурации «${mod.shortName}»...`;
  });
  host.logSys('sys', `ACTION restoreBcmConfigBackup(${moduleId})`);
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  let pendingAlert: string | null = null;
  try {
    const safetyBlockReason = await verifyZeroSpeedForBcmConfig(
      host,
      'Восстановление конфигурации ЦБКЭ'
    );
    if (safetyBlockReason) {
      batch(() => {
        bcmConfigError.value = safetyBlockReason;
        bcmConfigStatus.value = '';
      });
      pendingAlert = safetyBlockReason;
      return null;
    }

    const res = await writeBcmConfig(elm, moduleId, baseRaw, backup.values, options);
    batch(() => {
      bcmConfigModuleId.value = moduleId;
      if (res.verifiedRawSlots) {
        bcmConfigOriginalRaw.value = cloneRawSlots(res.verifiedRawSlots);
      }
      if (res.verifiedValues) {
        bcmConfigCurrentValues.value = { ...res.verifiedValues };
        bcmConfigDraftValues.value = { ...res.verifiedValues };
      }
      bcmConfigBackup.value = backup;
      bcmConfigReadAt.value = Date.now();
      bcmConfigLastVerified.value = res.verified;
      if (res.verified) {
        bcmConfigError.value = '';
        bcmConfigStatus.value = `Исходная конфигурация «${mod.shortName}» восстановлена и верифицирована`;
      } else {
        const details = res.mismatches
          .map((m) => `• ${m.label}: ожидалось «${m.expected}», считано «${m.actual}»`)
          .join('\n');
        bcmConfigError.value = res.error || 'Верификация отката выявила расхождения';
        bcmConfigStatus.value = 'Требуется проверка конфигурации после отката';
        pendingAlert = `Откат выполнен, но верификация выявила расхождения:\n\n${details}`;
      }
    });
    host.showToast(
      res.verified
        ? `Исходная конфигурация «${mod.shortName}» восстановлена`
        : `Внимание: верификация отката «${mod.shortName}» выявила расхождения`
    );
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      bcmConfigError.value = msg;
      bcmConfigStatus.value = '';
      bcmConfigLastVerified.value = false;
    });
    pendingAlert = `Ошибка восстановления конфигурации «${mod.shortName}»:\n\n${msg}`;
    return null;
  } finally {
    batch(() => {
      bcmConfigBusy.value = false;
      bcmConfigWriting.value = false;
    });
    const restored = await restoreEngineChannelAfterBodyOp(host);
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
    if (pendingAlert) {
      host.showAlert(pendingAlert, { title: `Откат ЦБКЭ: ${mod.shortName}` });
    }
  }
}
