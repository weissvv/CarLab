/**
 * Реактивный стор и диагностические операции модального окна «Паспорт ЭБУ»:
 *  - Паспорт ЭБУ и регистратор М73 (кадр 21 05)
 *  - Сканер кузовных блоков ВАЗ (K-Line) и сброс их DTC
 *  - Мониторы готовности OBD-II (01 01), бортовые тесты (Mode 06), стоп-кадр (Mode 02)
 *  - Сканер CAN / UDS блоков (7E0–7E7)
 */

import { batch, signal } from '@preact/signals';
import { ensureDtcCatalogLoaded } from '../../core/dtc-catalog';
import { createCustomPidFromMode06Test } from '../../core/protocols/obd2';
import { VazBodyScanner } from '../../core/protocols/vaz-body-modules';
import type {
  CustomPidDef,
  DiscoveredEcu,
  EcuInfo,
  ElmTransportLike,
  FreezeFrameResult,
  Mode06TestResult,
  ProtocolCapabilities,
  ReadinessResult,
  VehicleProfile
} from '../../core/types';
import { registerLazyFeatureHooks } from '../../state/feature-hooks';
import { type ConfirmOptions, closeModal, openModal } from '../../state/modals';
import {
  buildCanScanSections,
  buildEcuInfoSections,
  buildFreezeFrameSections,
  buildMode06Sections,
  buildReadinessSections,
  buildVazBodySections,
  type PassportClearAction,
  type PassportRow,
  type PassportRowAction,
  type PassportSection
} from './sections';

export type { PassportClearAction, PassportRow, PassportRowAction, PassportSection };

export interface PassportProtocolLike {
  isInitialized?: boolean;
  capabilities?: Partial<ProtocolCapabilities>;
  customPids?: Array<{ id?: string }>;
  initEcu?(options?: unknown): Promise<unknown>;
  readEcuInfo?(): Promise<EcuInfo>;
  readReadinessMonitors?(): Promise<ReadinessResult>;
  readMode06Tests?(): Promise<Mode06TestResult[]>;
  readFreezeFrame?(): Promise<FreezeFrameResult>;
  scanSupportedEcus?(): Promise<DiscoveredEcu[]>;
}

export interface PassportHost {
  getElm(): ElmTransportLike | null | undefined;
  getActiveProtocol(): PassportProtocolLike | null | undefined;
  isObd2Mode(): boolean;
  isEcuChannelReady(): boolean;
  isActuatorBusy(): boolean;
  isDisconnectingOrReconnecting(): boolean;
  isPollingOrShouldBeConnected(): boolean;
  beginBusyOperation(): void;
  stopPolling(): Promise<void>;
  finishBusy(
    prevPolling: boolean,
    options?: { forceRestartPolling?: boolean } | null
  ): Promise<void>;
  showToast(message: string, durationMs?: number): void;
  showConfirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  addCustomPidToActiveProfile?(
    pid: CustomPidDef
  ): { profile: VehicleProfile; pid: CustomPidDef; alreadyExists: boolean } | null;
}

export type PassportViewMode = 'idle' | 'loading' | 'sections';

export const passportViewMode = signal<PassportViewMode>('idle');
export const passportMessage = signal<string>('Нажмите «Обновить» для чтения данных автомобиля');
export const passportSections = signal<PassportSection[]>([]);
export const addedMode06SensorIds = signal<Record<string, boolean>>({});

let _passportOpSeq = 0;

function setLoading(message: string): void {
  batch(() => {
    passportMessage.value = message;
    passportSections.value = [];
    passportViewMode.value = 'loading';
  });
}

function setSections(sections: PassportSection[]): void {
  batch(() => {
    passportSections.value = sections;
    passportViewMode.value = 'sections';
  });
}

export function openEcuPassportModalAction(host: PassportHost): void {
  openModal('ecuPassport');
  if (host.isEcuChannelReady()) {
    void refreshEcuPassportAction(host);
  } else {
    batch(() => {
      passportMessage.value = 'Подключитесь к адаптеру для чтения паспорта автомобиля';
      passportSections.value = [];
      passportViewMode.value = 'idle';
    });
  }
}

export function closeEcuPassportModalAction(): void {
  closeModal('ecuPassport');
}

export async function refreshEcuPassportAction(host: PassportHost): Promise<void> {
  if (!host.isEcuChannelReady()) {
    host.showToast('Сначала подключитесь к автомобилю');
    return;
  }
  if (host.isActuatorBusy()) {
    host.showToast('Адаптер занят другой операцией, подождите');
    return;
  }

  const myOpSeq = ++_passportOpSeq;
  host.beginBusyOperation();
  setLoading('Чтение паспорта автомобиля...');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const proto = host.getActiveProtocol();
    if (!proto?.readEcuInfo) {
      throw new Error('Активный протокол не поддерживает чтение паспорта');
    }
    const info = await proto.readEcuInfo();
    if (myOpSeq !== _passportOpSeq) return;
    setSections(buildEcuInfoSections(info));
  } catch (err) {
    if (myOpSeq !== _passportOpSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      passportMessage.value = `Ошибка чтения паспорта: ${msg}`;
      passportSections.value = [];
      passportViewMode.value = 'idle';
    });
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function runVazBodyScanAction(host: PassportHost): Promise<void> {
  const elm = host.getElm();
  if (!elm || !host.isEcuChannelReady() || host.isActuatorBusy()) return;

  const myOpSeq = ++_passportOpSeq;
  host.beginBusyOperation();
  setLoading('Поиск кузовных блоков ВАЗ (усилитель руля, АБС, подушки, блок комфорта)...');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    await ensureDtcCatalogLoaded();
    const results = await VazBodyScanner.scanAllBodyModules(elm);
    if (myOpSeq !== _passportOpSeq) return;
    setSections(buildVazBodySections(results));
  } catch (err) {
    if (myOpSeq !== _passportOpSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка сканера кузова ВАЗ: ${msg}`);
    setSections([{ title: 'Сканер кузова ВАЗ', rows: [['Ошибка', msg]] }]);
  } finally {
    let restored = true;
    if (elm.isConnected && !host.isDisconnectingOrReconnecting()) {
      const proto = host.getActiveProtocol();
      if (proto?.initEcu) {
        try {
          const res = await proto.initEcu();
          if (res === false) {
            proto.isInitialized = false;
            restored = false;
          }
        } catch {
          proto.isInitialized = false;
          restored = false;
        }
      }
    }
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function clearVazBodyModuleAction(
  host: PassportHost,
  moduleId: string,
  moduleName: string
): Promise<void> {
  const elm = host.getElm();
  if (!elm || !host.isEcuChannelReady() || host.isActuatorBusy()) return;

  const confirmed = await host.showConfirm(`Сбросить ошибки в блоке «${moduleName}»?`, {
    title: 'Сброс ошибок кузовного блока',
    confirmText: 'Сбросить',
    danger: true
  });
  if (!confirmed) return;
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;

  host.beginBusyOperation();
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const ok = await VazBodyScanner.clearBodyModuleDtc(elm, moduleId);
    host.showToast(
      ok ? `Ошибки «${moduleName}» сброшены` : `Блок «${moduleName}» не подтвердил сброс`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка сброса ошибок блока: ${msg}`);
  } finally {
    let restored = true;
    if (elm.isConnected && !host.isDisconnectingOrReconnecting()) {
      const proto = host.getActiveProtocol();
      if (proto?.initEcu) {
        try {
          const res = await proto.initEcu();
          if (res === false) {
            proto.isInitialized = false;
            restored = false;
          }
        } catch {
          proto.isInitialized = false;
          restored = false;
        }
      }
    }
    await host.finishBusy(prevPolling, { forceRestartPolling: !restored });
  }
}

export async function runReadinessAction(host: PassportHost): Promise<void> {
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;
  const proto = host.getActiveProtocol();
  const allowed = proto?.capabilities ? Boolean(proto.capabilities.readiness) : host.isObd2Mode();
  if (!allowed && !host.isObd2Mode()) return;
  if (!proto?.readReadinessMonitors || !allowed) {
    host.showToast('Проверка готовности систем не поддерживается выбранным профилем');
    return;
  }

  const myOpSeq = ++_passportOpSeq;
  host.beginBusyOperation();
  setLoading('Проверка готовности систем автомобиля...');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const readiness = await proto.readReadinessMonitors();
    if (myOpSeq !== _passportOpSeq) return;
    setSections(buildReadinessSections(readiness));
  } catch (err) {
    if (myOpSeq !== _passportOpSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка проверки готовности: ${msg}`);
    setSections([{ title: 'Готовность систем', rows: [['Ошибка', msg]] }]);
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function runMode06Action(host: PassportHost): Promise<void> {
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;
  const proto = host.getActiveProtocol();
  const allowed = proto?.capabilities ? Boolean(proto.capabilities.mode06) : host.isObd2Mode();
  if (!allowed && !host.isObd2Mode()) return;
  if (!proto?.readMode06Tests || !allowed) {
    host.showToast('Бортовые тесты не поддерживаются этим профилем');
    return;
  }

  const myOpSeq = ++_passportOpSeq;
  host.beginBusyOperation();
  setLoading('Чтение бортовых тестов (пропуски, катализатор, датчики кислорода)...');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const existingMap: Record<string, boolean> = {};
    if (Array.isArray(proto.customPids)) {
      for (const cp of proto.customPids) {
        if (cp?.id) existingMap[cp.id] = true;
      }
    }
    const mode06Tests = await proto.readMode06Tests();
    if (myOpSeq !== _passportOpSeq) return;
    addedMode06SensorIds.value = existingMap;
    setSections(buildMode06Sections(mode06Tests));
  } catch (err) {
    if (myOpSeq !== _passportOpSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка бортовых тестов: ${msg}`);
    setSections([{ title: 'Бортовые тесты', rows: [['Ошибка', msg]] }]);
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function runFreezeFrameAction(host: PassportHost): Promise<void> {
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;
  const proto = host.getActiveProtocol();
  const allowed = proto?.capabilities ? Boolean(proto.capabilities.freezeFrame) : host.isObd2Mode();
  if (!allowed && !host.isObd2Mode()) return;
  if (!proto?.readFreezeFrame || !allowed) {
    host.showToast('Стоп-кадр ошибки не поддерживается этим профилем');
    return;
  }

  const myOpSeq = ++_passportOpSeq;
  host.beginBusyOperation();
  setLoading('Чтение стоп-кадра ошибки...');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const ff = await proto.readFreezeFrame();
    if (myOpSeq !== _passportOpSeq) return;
    setSections(buildFreezeFrameSections(ff));
  } catch (err) {
    if (myOpSeq !== _passportOpSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка стоп-кадра: ${msg}`);
    setSections([{ title: 'Стоп-кадр ошибки', rows: [['Ошибка', msg]] }]);
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export async function runCanEcuScanAction(host: PassportHost): Promise<void> {
  if (!host.isEcuChannelReady() || host.isActuatorBusy()) return;
  const proto = host.getActiveProtocol();
  const allowed = proto?.capabilities ? Boolean(proto.capabilities.canScan) : host.isObd2Mode();
  if (!allowed && !host.isObd2Mode()) return;
  if (!proto?.scanSupportedEcus || !allowed) {
    host.showToast('Сканер блоков не поддерживается выбранным профилем');
    return;
  }

  const myOpSeq = ++_passportOpSeq;
  host.beginBusyOperation();
  setLoading('Поиск блоков управления автомобиля...');
  const prevPolling = host.isPollingOrShouldBeConnected();
  await host.stopPolling();

  try {
    const ecus = await proto.scanSupportedEcus();
    if (myOpSeq !== _passportOpSeq) return;
    setSections(buildCanScanSections(ecus));
  } catch (err) {
    if (myOpSeq !== _passportOpSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка сканера блоков: ${msg}`);
    setSections([{ title: 'Сканер блоков управления', rows: [['Ошибка', msg]] }]);
  } finally {
    await host.finishBusy(prevPolling);
  }
}

export function addMode06TestAsSensorAction(
  host: PassportHost,
  test: Mode06TestResult
): CustomPidDef | null {
  try {
    const pid = createCustomPidFromMode06Test(test);
    if (typeof host.addCustomPidToActiveProfile !== 'function') {
      host.showToast('Сохранение датчика недоступно в текущем режиме');
      return null;
    }
    const saved = host.addCustomPidToActiveProfile(pid);
    if (!saved) {
      host.showToast('Не удалось добавить датчик в активный профиль');
      return null;
    }
    addedMode06SensorIds.value = {
      ...addedMode06SensorIds.value,
      [saved.pid.id]: true
    };
    const label = saved.pid.shortTitle || saved.pid.title;
    host.showToast(
      saved.alreadyExists
        ? `Датчик «${label}» обновлён в профиле и доступен в галерее виджетов`
        : `Датчик «${label}» добавлен в профиль и доступен в галерее виджетов`
    );
    return saved.pid;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.showToast(`Ошибка добавления датчика: ${msg}`);
    return null;
  }
}

export function resetPassportFeatureState(): void {
  _passportOpSeq += 1;
  batch(() => {
    passportViewMode.value = 'idle';
    passportMessage.value = 'Нажмите «Обновить» для чтения данных автомобиля';
    passportSections.value = [];
    addedMode06SensorIds.value = {};
  });
}

registerLazyFeatureHooks({
  resetPassportFeatureState
});
