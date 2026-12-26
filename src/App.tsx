/**
 * Корневой компонент приложения CarLab (Preact + Signals).
 * Объединяет шапку, 5 вкладок, Liquid Dock и глобальные модальные окна.
 */

import { Component, type ComponentChildren } from 'preact';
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
  AllSensorsModal,
  DashboardTab,
  FlagsEditorModal,
  isEditMode,
  OscilloscopeModal,
  TripHistoryModal,
  TripViewerModal,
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

interface AppErrorBoundaryProps {
  children: ComponentChildren;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error ?? 'Неизвестная ошибка')
    };
  }

  componentDidCatch(error: unknown): void {
    try {
      console.error('[CarLab] Render error:', error);
    } catch {
      // ignore console errors
    }
  }

  private handleReload = (): void => {
    try {
      if (typeof window !== 'undefined' && window.location) {
        window.location.reload();
        return;
      }
    } catch {
      // ignore reload error
    }
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          class="app-shell"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px'
          }}
        >
          <div class="glass-modal" style={{ maxWidth: '420px', width: '100%', padding: '20px' }}>
            <div class="modal-title" style={{ marginBottom: '10px' }}>
              Ошибка интерфейса CarLab
            </div>
            <div class="empty-state-card" style={{ marginBottom: '16px', textAlign: 'left' }}>
              {this.state.message || 'Произошла непредвиденная ошибка отображения.'}
            </div>
            <button type="button" class="glass-btn btn-primary-glass" onClick={this.handleReload}>
              Перезагрузить
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppContent({ runtime }: AppProps) {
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
      <TripViewerModal host={hosts.logger} />
      <WidgetGalleryModal />
      <AllSensorsModal />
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

export function App({ runtime }: AppProps) {
  return (
    <AppErrorBoundary>
      <AppContent runtime={runtime} />
    </AppErrorBoundary>
  );
}
