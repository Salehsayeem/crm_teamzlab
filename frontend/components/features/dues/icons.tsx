import type { ReactElement, ReactNode } from "react";

/**
 * Inline stroke icons for the dues screens (house precedent: shell/icons.tsx,
 * contacts/icons.tsx — lucide adoption stays parked for the P3.11 R-D9
 * ritual, DT-04). 24px grid, stroke currentColor, aria-hidden by default.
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

/** Ledger/khata book for the empty state. */
export function LedgerIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 19a2 2 0 0 0 2 2h14" />
      <path d="M6 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16" />
      <path d="M9 7h6" />
      <path d="M9 11h6" />
      <path d="M9 15h4" />
    </Icon>
  );
}

export function BackIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </Icon>
  );
}

export function ReceiptIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 3h16v18l-3-2-2 2-2-2-2 2-2-2-3 2z" />
      <path d="M9 8h6" />
      <path d="M9 12h6" />
    </Icon>
  );
}

export function RefreshIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 3v6h-6" />
    </Icon>
  );
}
