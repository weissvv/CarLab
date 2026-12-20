/**
 * Корневой компонент приложения CarLab (Preact + Signals).
 * Объединяет шапку, 5 вкладок, Liquid Dock и глобальные модальные окна.
 */

import { useEffect } from 'preact/hooks';
import type { CarLabRuntime } from './app-runtime';
import { ActuatorsTab } from './features/actuators/index';
import { AdcTab } from './features/adc/index';
import {
  AdapterPickerModal,
  GlobalDialogs,
  LiquidDock,
  NavbarHeader
} from './features/connection/index';
import {
  DashboardTab,
  FlagsEditorModal,
  isEditMode,
  OscilloscopeModal,
  TripHistoryModal,
  WidgetGalleryModal
} from './features/dashboard/index';
import { DtcTab } from './features/dtc/index';
import { EcuPassportModal } from './features/passport/index';
import { VehicleProfileModal } from './features/profiles/index';
import { SpeedTestModal } from './features/speed-test/index';
import { TerminalTab } from './features/terminal/index';
import { activeTab } from './state/session';

export interface AppProps {
  runtime: CarLabRuntime;
}

export function App({ runtime }: AppProps) {
  const { hosts } = runtime;
  const currentTab = activeTab.value;
  const editMode = isEditMode.value;

  useEffect(() => runtime.mountLifecycle(), [runtime]);

  return (
    <>
      <div class="app-shell">
        <NavbarHeader host={hosts.connection} isEditMode={editMode} />

        <main class="app-scroll-view">
          <DashboardTab loggerHost={hosts.logger} />

          <section id="tab-dtc" class={currentTab === 'tab-dtc' ? 'tab-pane active' : 'tab-pane'}>
            <DtcTab host={hosts.dtc} />
          </section>

          <section id="tab-adc" class={currentTab === 'tab-adc' ? 'tab-pane active' : 'tab-pane'}>
            <AdcTab host={hosts.adc} />
          </section>

          <section
            id="tab-actuators"
            class={currentTab === 'tab-actuators' ? 'tab-pane active' : 'tab-pane'}
          >
            <ActuatorsTab host={hosts.actuators} />
          </section>

          <section
            id="tab-terminal"
            class={currentTab === 'tab-terminal' ? 'tab-pane active' : 'tab-pane'}
          >
            <TerminalTab host={hosts.terminal} />
          </section>
        </main>

        <LiquidDock host={hosts.connection} />
      </div>

      <TripHistoryModal host={hosts.logger} />
      <WidgetGalleryModal />
      <OscilloscopeModal />
      <FlagsEditorModal />
      <GlobalDialogs />
      <AdapterPickerModal />
      <VehicleProfileModal host={hosts.profiles} />
      <SpeedTestModal />
      <EcuPassportModal host={hosts.passport} />
    </>
  );
}
