import type { ReactElement, ReactNode } from "react";

/**
 * Inline stroke icons for the contacts screens (house precedent: shell
 * icons.tsx / theme-toggle.tsx — lucide adoption stays parked for the P3.11
 * R-D9 ritual). 24px grid, stroke currentColor, aria-hidden by default.
 */

function Icon({ children, className }: { children: ReactNode; className?: string }) {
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

export function PlusIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  );
}

export function UploadIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M12 16V4m0 0 4 4m-4-4L8 8" />
      <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
    </Icon>
  );
}

export function DownloadIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M12 4v12m0 0 4-4m-4 4-4-4" />
      <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
    </Icon>
  );
}

export function SearchIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Icon>
  );
}

export function TrashIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3" />
    </Icon>
  );
}

export function EditIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17l-1 3Z" />
    </Icon>
  );
}

export function UserIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </Icon>
  );
}

export function UsersIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c1.2-3.2 3.8-5 6.5-5s5.3 1.8 6.5 5" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 15.4c1.6.8 2.7 2.3 3 4.6" />
    </Icon>
  );
}

export function TagIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M3 11V4a1 1 0 0 1 1-1h7l10 10-8 8L3 11Z" />
      <circle cx="8" cy="8" r="1.5" />
    </Icon>
  );
}

export function InboxIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 13V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v8" />
      <path d="M4 13h4l2 3h4l2-3h4v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-6Z" />
    </Icon>
  );
}

export function ClockIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </Icon>
  );
}

export function MessageIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z" />
    </Icon>
  );
}

export function DealIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 17c3 0 4-4 7-4s4 3 9-5" />
      <path d="M4 21h16" />
    </Icon>
  );
}

export function PaymentIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M3 10h18M7 15h4" />
    </Icon>
  );
}

export function ActivityIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 12h4l2-6 4 12 2-6h4" />
    </Icon>
  );
}

export function CloseIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="m6 6 12 12M18 6 6 18" />
    </Icon>
  );
}

export function BackIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M19 12H5m0 0 6-6m-6 6 6 6" />
    </Icon>
  );
}

export function CheckIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="m5 13 4 4L19 7" />
    </Icon>
  );
}
