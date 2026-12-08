"use client";

import { Btn } from "@/components/ui";

/**
 * Billing-feature piece (P3.17: Btn/Badge/EmptyState/SkeletonBlock moved to
 * the shared kit). ErrorNote is the billing action-error inline banner.
 */

/** Inline §4 error surface for billing actions (not a toast; stays inline). */
export function ErrorNote({
  code,
  text,
  retryLabel,
  onRetry,
}: {
  code: string;
  text: string;
  retryLabel: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      aria-live="polite"
      className="flex flex-wrap items-center gap-3 rounded-sm border border-danger bg-danger-soft p-3 text-sm text-danger-soft-text dark:bg-surface-2 dark:text-danger-text">
      <span className="min-w-0 flex-1">{text}</span>
      <span className="rounded-sm bg-surface-2 px-2 py-1 font-mono text-xs text-ink-muted">
        {code}
      </span>
      {onRetry && (
        <Btn variant="secondary" onClick={onRetry}>
          {retryLabel}
        </Btn>
      )}
    </div>
  );
}
