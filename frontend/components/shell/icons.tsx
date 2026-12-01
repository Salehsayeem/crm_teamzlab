import type { ReactElement, ReactNode } from "react";
import type { NavKey } from "./nav";

/**
 * Inline stroke icons for the shell (no directive: server- and client-safe).
 * R-D2 rules icons bundled locally — lucide-react adoption is parked for the
 * P3.11 R-D9 ritual, so these follow the house precedent (theme-toggle.tsx
 * inlines SVG) until then; swapping to lucide later is mechanical.
 */

function Icon({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? "h-5 w-5"}
    >
      {children}
    </svg>
  );
}

export type BikriIcon = (props: { className?: string }) => ReactElement;

export function TodayIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 11h18" />
    </Icon>
  );
}

export function PipelineIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <rect x="3" y="4" width="5" height="16" rx="1" />
      <rect x="10" y="4" width="5" height="11" rx="1" />
      <rect x="17" y="4" width="4" height="8" rx="1" />
    </Icon>
  );
}

export function ContactsIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
      <circle cx="17.5" cy="9.5" r="2.5" />
      <path d="M17 14.5c2.4.3 4 1.9 4.5 4.5" />
    </Icon>
  );
}

export function InboxIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M5 4h14l2.5 8v6a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-6L5 4z" />
      <path d="M2.5 12H8l2 3h4l2-3h5.5" />
    </Icon>
  );
}

export function DuesIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M5.5 9.5h.01M18.5 14.5h.01" />
    </Icon>
  );
}

export function ReportsIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M3 21h18" />
      <path d="M6 21v-7M11 21V6M16 21v-10" />
    </Icon>
  );
}

export function SettingsIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h12M20 18h0" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </Icon>
  );
}

export const NAV_ICONS: Record<NavKey, BikriIcon> = {
  today: TodayIcon,
  pipeline: PipelineIcon,
  contacts: ContactsIcon,
  inbox: InboxIcon,
  dues: DuesIcon,
  reports: ReportsIcon,
  settings: SettingsIcon,
};

export function MoreIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Icon>
  );
}

export function LogOutIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </Icon>
  );
}

export function CollapseIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="m11 17-5-5 5-5" />
      <path d="m18 17-5-5 5-5" />
    </Icon>
  );
}

export function ExpandIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="m13 17 5-5-5-5" />
      <path d="m6 17 5-5-5-5" />
    </Icon>
  );
}

export function WifiOffIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="m2 2 20 20" />
      <path d="M8.5 16.5a5 5 0 0 1 7 0" />
      <path d="M5 12.5a10 10 0 0 1 3-2" />
      <path d="M19 12.5a10 10 0 0 0-3.5-2.3" />
      <path d="M2 8.8A15 15 0 0 1 7 6" />
      <path d="M22 8.8a15 15 0 0 0-8.5-2.8" />
      <path d="M12 20h.01" />
    </Icon>
  );
}
