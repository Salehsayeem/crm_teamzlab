"use client";

import { SkeletonBlock } from "@/components/ui";

/**
 * Contacts-feature skeleton shape (P3.17: the Btn/Badge/EmptyState/
 * SkeletonBlock primitives moved to the shared kit components/ui.tsx; only
 * the feature shape-matched SkeletonRows stays local).
 */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-sm border border-border bg-surface-1 p-3">
          <SkeletonBlock className="h-4 w-4" />
          <SkeletonBlock className="h-4 w-40" />
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-4 flex-1" />
          <SkeletonBlock className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}
