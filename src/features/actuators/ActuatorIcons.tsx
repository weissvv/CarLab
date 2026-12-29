/**
 * SVG-иконки регуляторов и релейных исполнительных механизмов вкладки «Тесты ИМ».
 */

import type { RegulatorKey, RelayActuatorTestId } from './catalog';

export type RegulatorIconKey = RegulatorKey | 'rco';

function RxxValveSvg() {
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
      <rect x="2.5" y="6.5" width="8" height="11" rx="2" fill="currentColor" fillOpacity="0.18" />
      <path d="M5.2 9.5h2.6M5.2 12h2.6M5.2 14.5h2.6" strokeOpacity="0.75" />
      <path d="M10.5 10.2h3.8M10.5 13.8h3.8" />
      <path d="M14.3 9l5.2 3-5.2 3V9Z" fill="currentColor" fillOpacity="0.24" />
      <path d="M20.8 6.5v3.2M20.8 14.3v3.2" strokeWidth="2" strokeOpacity="0.65" />
    </svg>
  );
}

function PurgeValveSvg() {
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
      <rect
        x="7.8"
        y="3.2"
        width="8.4"
        height="4.8"
        rx="1.4"
        fill="currentColor"
        fillOpacity="0.2"
      />
      <path d="M10.4 5.6h3.2" strokeOpacity="0.7" />
      <path d="M12 8v6.5" />
      <path d="M3.5 11v7l8.5-3.5-8.5-3.5Z" fill="currentColor" fillOpacity="0.18" />
      <path d="M20.5 11v7L12 14.5l8.5-3.5Z" fill="currentColor" fillOpacity="0.18" />
      <path d="M12 18.5v2" strokeOpacity="0.5" />
    </svg>
  );
}

export function RegulatorIcon({ regKey }: { regKey: RegulatorIconKey }) {
  if (regKey === 'idleRpm') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path
          d="M5.2 18.2a9 9 0 1 1 13.6 0H5.2Z"
          fill="currentColor"
          fillOpacity="0.16"
          stroke="none"
        />
        <path d="M4.8 18.2a9.3 9.3 0 1 1 14.4 0" />
        <path d="M12 5.4v1.5M6.8 7.8l1 1M17.2 7.8l-1 1" strokeWidth="1.6" strokeOpacity="0.65" />
        <path d="M12 13.5l4-4" strokeWidth="2.1" />
        <circle cx="12" cy="13.5" r="2" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (regKey === 'rxx') {
    return <RxxValveSvg />;
  }
  if (regKey === 'rco') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path
          d="M9.2 4C9.2 4 4 9.8 4 13.8a5.2 5.2 0 0 0 10.4 0C14.4 9.8 9.2 4 9.2 4Z"
          fill="currentColor"
          fillOpacity="0.2"
        />
        <path d="M16.2 9.2h4.6M18.5 6.9v4.6" />
        <path d="M16.2 15.2h4.6" />
      </svg>
    );
  }
  return <PurgeValveSvg />;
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
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9.8" strokeOpacity="0.3" />
          <path
            d="M12 9.8C10.3 8.1 9.8 5.2 12.1 4c2.4-1.1 4.2 1.6 2.3 4.3-.6.9-1.3 1.4-1.9 1.7"
            fill="currentColor"
            fillOpacity="0.18"
          />
          <path
            d="M12 9.8C10.3 8.1 9.8 5.2 12.1 4c2.4-1.1 4.2 1.6 2.3 4.3-.6.9-1.3 1.4-1.9 1.7"
            fill="currentColor"
            fillOpacity="0.18"
            transform="rotate(90 12 12)"
          />
          <path
            d="M12 9.8C10.3 8.1 9.8 5.2 12.1 4c2.4-1.1 4.2 1.6 2.3 4.3-.6.9-1.3 1.4-1.9 1.7"
            fill="currentColor"
            fillOpacity="0.18"
            transform="rotate(180 12 12)"
          />
          <path
            d="M12 9.8C10.3 8.1 9.8 5.2 12.1 4c2.4-1.1 4.2 1.6 2.3 4.3-.6.9-1.3 1.4-1.9 1.7"
            fill="currentColor"
            fillOpacity="0.18"
            transform="rotate(270 12 12)"
          />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" fillOpacity="0.28" />
          <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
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
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2.2A9.8 9.8 0 0 1 19.6 6" strokeOpacity="0.72" strokeWidth="1.8" />
          <path
            d="M12 2.2A9.8 9.8 0 0 1 19.6 6"
            strokeOpacity="0.72"
            strokeWidth="1.8"
            transform="rotate(120 12 12)"
          />
          <path
            d="M12 2.2A9.8 9.8 0 0 1 19.6 6"
            strokeOpacity="0.72"
            strokeWidth="1.8"
            transform="rotate(240 12 12)"
          />
          <path
            d="M12 9.8C11 7.9 11.4 5.4 13.4 4.6c1.5-.6 2.1 1.4.7 3.5-.5.8-1.1 1.4-1.6 1.7"
            fill="currentColor"
            fillOpacity="0.22"
          />
          <path
            d="M12 9.8C11 7.9 11.4 5.4 13.4 4.6c1.5-.6 2.1 1.4.7 3.5-.5.8-1.1 1.4-1.6 1.7"
            fill="currentColor"
            fillOpacity="0.22"
            transform="rotate(60 12 12)"
          />
          <path
            d="M12 9.8C11 7.9 11.4 5.4 13.4 4.6c1.5-.6 2.1 1.4.7 3.5-.5.8-1.1 1.4-1.6 1.7"
            fill="currentColor"
            fillOpacity="0.22"
            transform="rotate(120 12 12)"
          />
          <path
            d="M12 9.8C11 7.9 11.4 5.4 13.4 4.6c1.5-.6 2.1 1.4.7 3.5-.5.8-1.1 1.4-1.6 1.7"
            fill="currentColor"
            fillOpacity="0.22"
            transform="rotate(180 12 12)"
          />
          <path
            d="M12 9.8C11 7.9 11.4 5.4 13.4 4.6c1.5-.6 2.1 1.4.7 3.5-.5.8-1.1 1.4-1.6 1.7"
            fill="currentColor"
            fillOpacity="0.22"
            transform="rotate(240 12 12)"
          />
          <path
            d="M12 9.8C11 7.9 11.4 5.4 13.4 4.6c1.5-.6 2.1 1.4.7 3.5-.5.8-1.1 1.4-1.6 1.7"
            fill="currentColor"
            fillOpacity="0.22"
            transform="rotate(300 12 12)"
          />
          <circle cx="12" cy="12" r="2.1" fill="currentColor" />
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
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d="M4 20V5.6A2.2 2.2 0 0 1 6.2 3.4h6.6A2.2 2.2 0 0 1 15 5.6V20"
            fill="currentColor"
            fillOpacity="0.12"
          />
          <path d="M2.5 20h14" />
          <rect x="6.5" y="6" width="6" height="4" rx="1" fill="currentColor" fillOpacity="0.25" />
          <path
            d="M9.5 12.6s1.8 2 1.8 3.1a1.8 1.8 0 1 1-3.6 0c0-1.1 1.8-3.1 1.8-3.1Z"
            fill="currentColor"
            fillOpacity="0.3"
            strokeWidth="1.4"
          />
          <path d="M15 11.5h1.5a1.6 1.6 0 0 1 1.6 1.6v3.7a1.6 1.6 0 0 0 3.2 0V9.5a2 2 0 0 0-.6-1.4L18.2 5.6" />
          <path d="M19.8 9.2v2.1" />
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
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="2.3" fill="currentColor" fillOpacity="0.24" />
          <path d="M12 9.7V2.6M9.7 5.2L12 7.2l2.3-2" />
          <path d="M12 9.7V2.6M9.7 5.2L12 7.2l2.3-2" transform="rotate(60 12 12)" />
          <path d="M12 9.7V2.6M9.7 5.2L12 7.2l2.3-2" transform="rotate(120 12 12)" />
          <path d="M12 9.7V2.6M9.7 5.2L12 7.2l2.3-2" transform="rotate(180 12 12)" />
          <path d="M12 9.7V2.6M9.7 5.2L12 7.2l2.3-2" transform="rotate(240 12 12)" />
          <path d="M12 9.7V2.6M9.7 5.2L12 7.2l2.3-2" transform="rotate(300 12 12)" />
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
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d="M5.6 10.2h2l1.5-1.8h5.8l1.4 1.8h2.2a1.2 1.2 0 0 1 1.2 1.2v1.3h1.4v3.8h-1.4v1.1a1.2 1.2 0 0 1-1.2 1.2h-3.1l-1.4-1.3H9.2l-1.4-1.3H5.6a1.1 1.1 0 0 1-1.1-1.1v-3.8a1.1 1.1 0 0 1 1.1-1.1Z"
            fill="currentColor"
            fillOpacity="0.2"
          />
          <path d="M2.5 11.2v4.4M2.5 13.4h2M9.5 6h5M12 6v2.4" />
          <path d="M6.2 5.6 4.8 4.2M17.8 5.6 19.2 4.2" strokeOpacity="0.7" strokeWidth="1.6" />
        </svg>
      );
    case 'starter_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20.2 11.2a8.2 8.2 0 1 0-1.9 6.2" />
          <path d="M20.6 7.5v3.8h-3.8" />
          <path
            d="M12.6 7.8L9.3 12.6h2.8l-1 3.6 3.5-4.8h-2.8l.8-3.6Z"
            fill="currentColor"
            fillOpacity="0.28"
            strokeWidth="1.5"
          />
        </svg>
      );
    case 'lever_lock_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="7.5" cy="6.5" r="2.7" fill="currentColor" fillOpacity="0.22" />
          <path d="M7.5 9.2V19M4.2 19h6.6" />
          <rect
            x="13"
            y="12.2"
            width="7.8"
            height="6.8"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.24"
          />
          <path d="M14.8 12.2V10a2.1 2.1 0 0 1 4.2 0v2.2" />
        </svg>
      );
    case 'intake_valve_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect
            x="3"
            y="6.8"
            width="18"
            height="10.4"
            rx="2"
            fill="currentColor"
            fillOpacity="0.12"
            stroke="none"
          />
          <path d="M3 6.8h18M3 17.2h18" />
          <path d="M9 15l6-6" strokeWidth="2.1" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <path d="M3.2 12h3.6M5.2 10.4L6.8 12l-1.6 1.6" strokeWidth="1.6" strokeOpacity="0.8" />
          <path d="M17.2 12h3.6M19.2 10.4L20.8 12l-1.6 1.6" strokeWidth="1.6" strokeOpacity="0.8" />
        </svg>
      );
    case 'purge_valve_on':
      return <PurgeValveSvg />;
    case 'o2_heater1_on':
    case 'o2_heater2_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M7.5 2.8v2.4M10.5 2.8v2.4" />
          <rect
            x="6.5"
            y="5.2"
            width="5"
            height="3.8"
            rx="1"
            fill="currentColor"
            fillOpacity="0.18"
          />
          <rect x="5" y="9" width="8" height="3" rx="0.8" fill="currentColor" fillOpacity="0.28" />
          <path d="M6.8 12v6.6a2.2 2.2 0 0 0 4.4 0V12" />
          <path d="M6.8 14.6h4.4" strokeOpacity="0.65" />
          <path d="M16.2 15.6c.9-1.1-.9-2.2 0-3.3s-.9-2.2 0-3.3" strokeWidth="1.7" />
          <path
            d="M19.5 15.6c.9-1.1-.9-2.2 0-3.3s-.9-2.2 0-3.3"
            strokeWidth="1.7"
            strokeOpacity="0.72"
          />
        </svg>
      );
    case 'overheat_lamp_on':
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3.2v9.6" />
          <path d="M12 5.8h3M12 8.8h2.4" />
          <circle cx="12" cy="14.6" r="2.2" fill="currentColor" fillOpacity="0.32" />
          <path d="M3.5 16.8c1.5-.9 3-.9 4.5 0M16 16.8c1.5-.9 3-.9 4.5 0" />
          <path d="M3.5 20.2c1.7-1.1 3.4-1.1 5.1 0 1.7 1.1 3.4 1.1 5.1 0 1.7-1.1 3.4-1.1 5.1 0" />
        </svg>
      );
    case 'iac_valve_on':
      return <RxxValveSvg />;
  }
}
