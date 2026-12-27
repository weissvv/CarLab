/**
 * Корневой компонент приложения CarLab (Preact + Signals).
 * Объединяет шапку, 5 вкладок, Liquid Dock и глобальные модальные окна.
 */

import { Component, type ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import type { CarLabRuntime } from './app-runtime';
import { GlobalDialogs } from './features/connection/GlobalDialogs';
import { LiquidDock } from './features/connection/LiquidDock';
import { NavbarHeader } from './features/connection/NavbarHeader';
import { DashboardTab } from './features/dashboard/DashboardTab';
import { isEditMode } from './features/dashboard/store';
import { createLazyComponent } from './lazy-component';
import { isModalOpen } from './state/modals';
import { activeTab } from './state/session';

const LazyDtcTab = createLazyComponent(() => import('./features/dtc/DtcTab').then((m) => m.DtcTab));
const LazyAdcTab = createLazyComponent(() => import('./features/adc/AdcTab').then((m) => m.AdcTab));
const LazyActuatorsTab = createLazyComponent(() =>
  import('./features/actuators/ActuatorsTab').then((m) => m.ActuatorsTab)
);
const LazyTerminalTab = createLazyComponent(() =>
  import('./features/terminal/TerminalTab').then((m) => m.TerminalTab)
);
const LazyTripHistoryModal = createLazyComponent(() =>
  import('./features/dashboard/TripHistoryModal').then((m) => m.TripHistoryModal)
);
const LazyTripViewerModal = createLazyComponent(() =>
  import('./features/dashboard/TripViewerModal').then((m) => m.TripViewerModal)
);
const LazyWidgetGalleryModal = createLazyComponent(() =>
  import('./features/dashboard/WidgetGalleryModal').then((m) => m.WidgetGalleryModal)
);
const LazyOscilloscopeModal = createLazyComponent(() =>
  import('./features/dashboard/OscilloscopeModal').then((m) => m.OscilloscopeModal)
);
const LazyFlagsEditorModal = createLazyComponent(() =>
  import('./features/dashboard/FlagsEditorModal').then((m) => m.FlagsEditorModal)
);
const LazyAdapterPickerModal = createLazyComponent(() =>
  import('./features/connection/AdapterPickerModal').then((m) => m.AdapterPickerModal)
);
const LazyVehicleProfileModal = createLazyComponent(() =>
  import('./features/profiles/VehicleProfileModal').then((m) => m.VehicleProfileModal)
);
const LazySpeedTestModal = createLazyComponent(() =>
  import('./features/speed-test/SpeedTestModal').then((m) => m.SpeedTestModal)
);
const LazyEcuPassportModal = createLazyComponent(() =>
  import('./features/passport/EcuPassportModal').then((m) => m.EcuPassportModal)
);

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
            {currentTab === 'tab-dtc' ? <LazyDtcTab host={hosts.dtc} /> : null}
          </section>

          <section id="tab-adc" class={currentTab === 'tab-adc' ? 'tab-pane active' : 'tab-pane'}>
            {currentTab === 'tab-adc' ? <LazyAdcTab host={hosts.adc} /> : null}
          </section>

          <section
            id="tab-actuators"
            class={currentTab === 'tab-actuators' ? 'tab-pane active' : 'tab-pane'}
          >
            {currentTab === 'tab-actuators' ? <LazyActuatorsTab host={hosts.actuators} /> : null}
          </section>

          <section
            id="tab-terminal"
            class={currentTab === 'tab-terminal' ? 'tab-pane active' : 'tab-pane'}
          >
            {currentTab === 'tab-terminal' ? <LazyTerminalTab host={hosts.terminal} /> : null}
          </section>
        </main>

        <LiquidDock host={hosts.connection} />
      </div>

      {isModalOpen('history') ? <LazyTripHistoryModal host={hosts.logger} /> : null}
      {isModalOpen('tripViewer') ? <LazyTripViewerModal host={hosts.logger} /> : null}
      {isModalOpen('widgetGallery') ? <LazyWidgetGalleryModal /> : null}
      {isModalOpen('oscilloscope') ? <LazyOscilloscopeModal /> : null}
      {isModalOpen('flagsEditor') ? <LazyFlagsEditorModal /> : null}
      <GlobalDialogs />
      {isModalOpen('bleDevice') ? <LazyAdapterPickerModal /> : null}
      {isModalOpen('vehicleProfile') ? <LazyVehicleProfileModal host={hosts.profiles} /> : null}
      {isModalOpen('speedTest') ? <LazySpeedTestModal /> : null}
      {isModalOpen('ecuPassport') ? <LazyEcuPassportModal host={hosts.passport} /> : null}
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
