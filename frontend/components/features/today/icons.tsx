import type { ReactNode } from "react";

/**
 * Inline stroke icons for the Today feature (P3.10). House precedent: no
 * lucide-react (zero-new-dependency ruling) — icons bundle locally like the
 * shell/kanban icons modules until the lucide ritual (P3.11 R-D9) lands.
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
    >{children}</svg>
  );
}

export function CheckIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M4 12.5 9.5 18 20 6.5" />
    </Icon>
  );
}

export function PhoneIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" />
    </Icon>
  );
}

export function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3Z" />
      <path d="M8.8 9.2c.3 2.6 3.4 5.7 6 6l1.4-1.4-2-1.3-1 .7a7 7 0 0 1-1.4-1.4l.7-1-1.3-2Z" />
    </Icon>
  );
}

export function CloseIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Icon>
  );
}
