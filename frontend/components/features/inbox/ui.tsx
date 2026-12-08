"use client";

import { SkeletonBlock } from "@/components/ui";

/**
 * Inbox-feature skeleton shapes (P3.17: Btn/EmptyState/SkeletonBlock moved
 * to the shared kit components/ui.tsx). Kept local: the inbox list-row and
 * chat-bubble skeleton shapes.
 */

/** Shape-matched list skeleton (§4/§5: pulse, no text, >300ms only). */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex flex-col gap-2 rounded-sm border border-border bg-surface-1 p-3">
          <div className="flex items-center gap-3">
            <SkeletonBlock className="h-4 w-32" />
            <SkeletonBlock className="h-4 w-24" />
            <SkeletonBlock className="ml-auto h-4 w-16" />
          </div>
          <SkeletonBlock className="h-4 w-full" />
          <SkeletonBlock className="h-11 w-44" />
        </div>
      ))}
    </div>
  );
}

/** Chat-bubble skeleton for the thread pane (>300ms only). */
export function SkeletonThread() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {Array.from({ length: 4 }, (_, i) => (
        <SkeletonBlock
          key={i}
          className={`h-10 ${i % 2 === 0 ? "mr-auto w-3/4" : "ml-auto w-2/3"}`}
        />
      ))}
    </div>
  );
}
