import type { ReactElement, ReactNode } from "react";

/**
 * Inline stroke icons for the P3.11 KPI tiles — DT-04 ruling: NO lucide-react
 * (zero new dependencies); same house pattern as components/shell/icons.tsx.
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
      className={className ?? "h-4 w-4"}
    >
      {children}
    </svg>
  );
}

export type DashboardIcon = (props: { className?: string }) => ReactElement;

/** KPI 1 — pipeline value (coin stack). */
export function PipelineValueIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <ellipse cx="12" cy="6" rx="8" ry="3" />
      <path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6" />
      <path d="M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
    </Icon>
  );
}

/** KPI 2 — won this month (trophy). */
export function WonIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M8 4h8v5a4 4 0 0 1-8 0z" />
      <path d="M8 5H5a3 3 0 0 0 3.2 4M16 5h3a3 3 0 0 1-3.2 4" />
      <path d="M12 13v4M9 20h6M10 17h4" />
    </Icon>
  );
}

/** KPI 3 — tasks today (checked box). */
export function TasksIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 12l3 3 5-6" />
    </Icon>
  );
}

/** KPI 4 — outstanding dues (ledger book). */
export function DuesIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M5 4h11a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z" />
      <path d="M5 4v14" />
      <path d="M10 9h4M12 9v6" />
    </Icon>
  );
}
