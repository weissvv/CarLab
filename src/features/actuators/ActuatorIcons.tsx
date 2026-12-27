/**
 * SVG-иконки регуляторов и релейных исполнительных механизмов вкладки «Тесты ИМ».
 */

import type { RegulatorKey, RelayActuatorTestId } from './catalog';

export function RegulatorIcon({ regKey }: { regKey: RegulatorKey }) {
  if (regKey === 'idleRpm') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 2a10 10 0 1 0 10 10" />
        <path d="m12 12 4-4" />
        <circle cx="12" cy="12" r="2" />
      </svg>
    );
  }
  if (regKey === 'rxx' || regKey === 'throttleOpen') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="6" width="8" height="12" rx="2" fill="currentColor" fillOpacity="0.18" />
        <path d="M11 10h5l4 2-4 2h-5" />
        <path d="M20 7v10" strokeOpacity="0.45" />
        <path d="M6 9.5h2M6 12h2M6 14.5h2" />
      </svg>
    );
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 8v8l8-4-8-4z" fill="currentColor" fillOpacity="0.18" />
      <path d="M20 8v8l-8-4 8-4z" fill="currentColor" fillOpacity="0.18" />
      <line x1="12" y1="12" x2="12" y2="6" />
      <rect x="8.5" y="3" width="7" height="3.5" rx="1" />
    </svg>
  );
}

export function RelayIcon({ id }: { id: RelayActuatorTestId }) {
  switch (id) {
    case 'fan1_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9.5" strokeOpacity="0.35" />
          <path d="M10.8 16.4a6 6 0 0 1-8.6-7l5.4 1.4a6 6 0 0 1 7-8.6l-1.4 5.4a6 6 0 0 1 8.6 7l-5.4-1.4a6 6 0 0 1-7 8.6l1.4-5.4Z" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" />
        </svg>
      );
    case 'fan2_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2a10 10 0 0 1 9.5 7" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M12 22a10 10 0 0 1-9.5-7" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M10.8 16.4a6 6 0 0 1-8.6-7l5.4 1.4a6 6 0 0 1 7-8.6l-1.4 5.4a6 6 0 0 1 8.6 7l-5.4-1.4a6 6 0 0 1-7 8.6l1.4-5.4Z" />
          <circle cx="12" cy="12" r="1.8" fill="currentColor" />
          <path d="M22 8l-.5-3.5-3.5.5" strokeWidth="1.5" />
          <path d="M2 16l.5 3.5 3.5-.5" strokeWidth="1.5" />
        </svg>
      );
    case 'pump_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 22v-17a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v17" />
          <path d="M7 8h4" />
          <path d="M15 9h2a2 2 0 0 1 2 2v3a1.5 1.5 0 0 0 3 0V9l-2-2" />
          <circle cx="18" cy="18" r="0.5" />
        </svg>
      );
    case 'ac_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="12" y1="2" x2="12" y2="22" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="m20 16-4-4 4-4" />
          <path d="m4 8 4 4-4 4" />
          <path d="m16 4-4 4-4-4" />
          <path d="m8 20 4-4 4 4" />
        </svg>
      );
    case 'mil_test':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="6" y="9" width="12" height="9" rx="2" />
          <path d="M2 13h4M18 13h4M9 6v3M15 6v3M6 18v2M18 18v2M10 6h4" />
        </svg>
      );
    case 'starter_on':
    case 'lever_lock_on':
    case 'diff_lock_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
        </svg>
      );
    case 'intake_valve_on':
    case 'purge_valve_on':
    case 'gas_valve1_on':
    case 'gas_valve2_on':
    case 'gas_valve3_on':
    case 'gas_reducer_valve_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 8v8l8-4-8-4z" fill="currentColor" fillOpacity="0.18" />
          <path d="M20 8v8l-8-4 8-4z" fill="currentColor" fillOpacity="0.18" />
          <line x1="12" y1="12" x2="12" y2="6" />
          <rect x="8.5" y="3" width="7" height="3.5" rx="1" />
        </svg>
      );
    case 'gas_switch_gas':
    case 'gas_switch_petrol':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 3l4 4-4 4" />
          <path d="M20 7H4" />
          <path d="M8 21l-4-4 4-4" />
          <path d="M4 17h16" />
        </svg>
      );
    case 'o2_heater1_on':
    case 'o2_heater2_on':
    case 'overheat_lamp_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" />
        </svg>
      );
    case 'adapt_throttle':
    case 'iac_valve_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="8" />
          <path d="M8 12h8" />
          <path d="M12 8v8" strokeOpacity="0.45" />
        </svg>
      );
  }
}
