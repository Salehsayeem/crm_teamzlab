"use client";

import type { ReactNode } from "react";

interface ErrorBannerProps {
  children: ReactNode;
}

/**
 * Error presentation for API errors on auth screens (02_AppFlow §4).
 * role="alert" only (P4.7): the paired aria-live="polite" was a conflicting
 * live-region declaration (role=alert is implicitly assertive) — the P3.15
 * ledgered minor.
 *
 * DARK-TOKEN GAP (P3.1 carryover, controller ruling 2): 03_UI_Spec section 1
 * has no .dark values for --danger-soft / --danger-soft-text. Dark-safe
 * treatment chosen here (locked tokens only): light theme keeps the spec pair
 * (danger-soft bg + danger-soft-text), dark theme swaps to surface-2 bg +
 * danger-text ink + danger border. Owner to finalize at the UX gate.
 */
export default function ErrorBanner({ children }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="rounded-sm border border-danger bg-danger-soft p-3 text-sm text-danger-soft-text dark:bg-surface-2 dark:text-danger-text"
    >
      {children}
    </div>
  );
}
