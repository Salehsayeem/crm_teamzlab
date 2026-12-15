"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Fade } from "@/components/motion";
import { flushOfflineQueue, retryFailedQueue } from "@/lib/api/replay";
import { useOfflineQueueStore } from "@/lib/offline-queue";
import { useFormatters } from "@/lib/use-formatters";
import { WifiOffIcon } from "./icons";

/**
 * Queue-backed offline banner (P3.16) — replaces P3.7's presence-only banner
 * in the SAME shell slot (02_AppFlow §5): offline (honest about scope) / N
 * queued / flushing / flushed (transient success, auto-dismiss 4s per §5) /
 * failed + Retry (persists until dismissed; entries are KEPT — user data is
 * never silently dropped). Counts interpolate localized digits via
 * useFormatters — no hardcoded digits (CLAUDE.md rule 4).
 */

export type BannerInput = {
  offline: boolean;
  flushing: boolean;
  queuedCount: number;
  failedCount: number;
  /** Set from the store's lastFlush — drives the transient flushed state. */
  showFlushed: boolean;
  /** Count captured when the flushed state armed (store.lastFlush.count). */
  flushedCount: number | null;
  /** A dismissed failure stays hidden until the next failure arrives. */
  failedDismissedFor: number;
};

export type BannerView = {
  kind: "offline" | "queued" | "flushing" | "flushed" | "failed";
  count?: number;
};

/** State precedence, pure + table-tested (03_UI_Spec §5 semantics):
 * flushing > failed > queued > flushed > the offline copy. */
export function bannerView(input: BannerInput): BannerView | null {
  if (input.flushing) return { kind: "flushing" };
  if (input.failedCount > input.failedDismissedFor) return { kind: "failed", count: input.failedCount };
  if (input.queuedCount > 0) return { kind: "queued", count: input.queuedCount };
  if (input.showFlushed) return { kind: "flushed", count: input.flushedCount ?? 0 };
  if (input.offline) return { kind: "offline" };
  return null;
}

/** The browser online/offline signal (P3.7 hook, kept — the banner's
 * offline-zero-queued state rides it). */
export function useOffline(): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return offline;
}

/** Injectable `input` (tests): hooks stay unconditional; when given, the
 * pure bannerView drives the render directly. */
export default function OfflineBanner({ input }: { input?: BannerInput }) {
  const t = useTranslations("offline.banner");
  const { number } = useFormatters();
  const offline = useOffline();
  const entries = useOfflineQueueStore((s) => s.entries);
  const flushing = useOfflineQueueStore((s) => s.flushing);
  const lastFlush = useOfflineQueueStore((s) => s.lastFlush);
  const [showFlushed, setShowFlushed] = useState(false);
  const [failedDismissedFor, setFailedDismissedFor] = useState(0);

  const queuedCount = entries.filter((e) => e.status === "queued").length;
  const failedCount = entries.filter((e) => e.status === "failed").length;

  // Transient flushed state: success auto-dismisses after 4s (03_UI_Spec §5).
  useEffect(() => {
    if (!lastFlush) return;
    if (queuedCount + failedCount > 0) return;
    setShowFlushed(true);
    const id = setTimeout(() => setShowFlushed(false), 4000);
    return () => clearTimeout(id);
  }, [lastFlush, queuedCount, failedCount]);

  // Auto-replay: on shell mount (online + queued entries) and on `online`
  // events. Auto cycles NEVER take failed entries — Retry is a user tap
  // (never an auto-loop). replay.ts guards re-entrancy.
  useEffect(() => {
    if (!offline && queuedCount > 0) void flushOfflineQueue();
  }, [offline, queuedCount]);
  useEffect(() => {
    const go = () => void flushOfflineQueue();
    window.addEventListener("online", go);
    return () => window.removeEventListener("online", go);
  }, []);
  const onRetry = () => void retryFailedQueue();

  const live: BannerInput = {
    offline,
    flushing,
    queuedCount,
    failedCount,
    showFlushed,
    flushedCount: lastFlush?.count ?? null,
    failedDismissedFor,
  };
  const view = bannerView(input ?? live);
  if (!view) return null;
  const text =
    view.count === undefined
      ? t(view.kind)
      : t(view.kind, { count: number(view.count) });
  const isError = view.kind === "failed";
  return (
    <Fade>
      <div
        role="status"
        aria-live="polite"
        data-testid="offline-banner"
        className={
          isError
            ? "flex items-center gap-2 border-b border-danger bg-danger-soft px-4 py-2 text-sm font-medium text-danger-soft-text dark:border-border dark:bg-surface-1 dark:text-danger-text"
            : "flex items-center gap-2 border-b border-border bg-warn-soft px-4 py-2 text-sm font-medium text-warn-soft-text dark:border-border dark:bg-surface-2 dark:text-warn"
        }
      >
        <WifiOffIcon className="h-4 w-4 shrink-0" />
        <p className="min-w-0 flex-1">{text}</p>
        {isError ? (
          <>
            <button
              type="button"
              onClick={onRetry}
              className="h-11 shrink-0 rounded-sm px-3 text-sm font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2"
            >
              {t("retry")}
            </button>
            <button
              type="button"
              aria-label={t("dismiss")}
              onClick={() => setFailedDismissedFor(failedCount)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-sm text-current transition-colors duration-(--dur-fast) hover:bg-surface-2"
            >
              ×
            </button>
          </>
        ) : null}
      </div>
    </Fade>
  );
}
