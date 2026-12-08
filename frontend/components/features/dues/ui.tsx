"use client";

import { Btn, SkeletonBlock } from "@/components/ui";

/**
 * Dues-feature pieces (P3.17: Btn/Badge/EmptyState/SkeletonBlock moved to
 * the shared kit components/ui.tsx). Kept local: the dues SkeletonRows shape
 * (aging-bucket rows) and the §4 page-level ErrorBanner (inline error state,
 * not a toast — §4 error stays a rendered page state with Retry).
 */

/** Shape-matched skeleton for the dues rows (§4: pulse, no text, >300ms only). */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-sm border border-border bg-surface-1 p-3">
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-4 flex-1" />
          <SkeletonBlock className="h-4 w-24" />
          <SkeletonBlock className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

/**
 * §4 error state: inline page banner, role=alert, machine-code copy + Retry.
 * NOT a toast — the error REPLACES the page content; the shared §5 toast is
 * for action feedback. (Sweep ruling: unify components, not inline-vs-toast
 * semantics.)
 */
export function ErrorBanner({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <section
      role="alert"
      className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6">
      <p className="text-sm text-danger-text">{message}</p>
      <Btn variant="secondary" className="mt-3" onClick={onRetry}>
        {retryLabel}
      </Btn>
    </section>
  );
}
