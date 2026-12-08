import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/**
 * Offline mutation queue (P3.16, TECH §8 — the WHOLE of the offline scope,
 * PRD §5 wall). Allow-list ONLY (DT-06 ruling; key = method + path template,
 * default deny — see lib/api/queue-fetch.ts for the URL matching):
 *   POST /activities (body.type ∈ {note, task}), PATCH/DELETE
 *   /activities/{activity_id}, POST …/done, POST …/undo, POST /messages/send.
 * Enqueue happens ONLY on fetch network rejection — an HTTP status means the
 * server spoke and surfaces inline (never queued). Replay is FIFO with the
 * outcome table: 2xx flushed · 404 flushed-as-noop · 409 flushed (natural
 * idempotency, no backend keys — standing ruling) · 422/5xx/anything else
 * KEPT as failed (user data never silently dropped) for a manual Retry.
 * Each entry auto-replays once per flush cycle; further attempts are explicit
 * Retry taps, never an auto-loop.
 */

export type QueueablePath =
  | "/api/v1/activities"
  | "/api/v1/activities/{activity_id}"
  | "/api/v1/activities/{activity_id}/done"
  | "/api/v1/activities/{activity_id}/undo"
  | "/api/v1/messages/send";

export type QueuedEntry = {
  id: string;
  method: "POST" | "PATCH" | "DELETE";
  path: QueueablePath;
  /** Extracted {activity_id} template params. */
  params: { path: Record<string, string> };
  /** Parsed JSON request body (unknown here; typed per-branch at replay). */
  body?: unknown;
  /** Workspace stamped AT ENQUEUE (I1, review fix 1): flush refuses entries
   * whose stamp differs from the CURRENT session's workspace — queued data
   * never replays into another tenant on a shared device (FAILED-KEPT,
   * visible with dismiss — never silently dropped, never sent). */
  workspaceId: string | null;
  enqueuedAt: number;
  status: "queued" | "failed";
  attempts: number;
  lastCode?: string;
};

/** Callers never pass the stamp — the store reads the workspace source. */
export type QueuedInput = Omit<
  QueuedEntry,
  "id" | "enqueuedAt" | "status" | "attempts" | "lastCode" | "workspaceId"
>;

export type ReplaySend = (entry: QueuedEntry) => Promise<{ status: number }>;

export type FlushReport = { flushed: number; failed: number; attempted: number };

/** The replay outcome table — pure, table-tested. */
export function outcomeFor(status: number): "flushed" | "failed" {
  if (status >= 200 && status < 300) return "flushed";
  // 404 = row deleted meanwhile (flushed-as-noop); 409 = already done/undone
  // (natural idempotency). Everything else — 422/5xx/ambiguous — keeps the
  // entry for a manual Retry.
  return status === 404 || status === 409 ? "flushed" : "failed";
}

export const QUEUE_STORAGE_KEY = "bikri-offline-queue";

/**
 * Workspace source for the enqueue stamp + flush comparison (the client.ts
 * `setAuthTokenGetter` injectable-seam pattern — avoids a session→queue
 * import cycle; session.ts plugs the real source in connectSession). Null =
 * no live session (anonymous), which can never match a stamped entry.
 */
let getWorkspaceId: () => string | null = () => null;

export function setQueueWorkspaceSource(source: () => string | null): void {
  getWorkspaceId = source;
}

type QueueState = {
  entries: QueuedEntry[];
  /** True only while a flush cycle is in flight (not persisted). */
  flushing: boolean;
  /** Last cycle that actually flushed entries — drives the banner's
   * transient success state (not persisted). */
  lastFlush: { count: number; at: number } | null;
  enqueue: (input: QueuedInput) => string;
  markFailed: (id: string, code: string) => void;
  remove: (id: string) => void;
  beginFlush: () => void;
  endFlush: () => void;
  setLastFlush: (count: number) => void;
  clear: () => void;
};

/** Fresh store factory so tests build isolated instances (session.ts pattern). */
export const createOfflineQueueStore = () =>
  create<QueueState>()(
    persist(
      (set) => ({
        entries: [],
        flushing: false,
        lastFlush: null,
        enqueue: (input) => {
          const id =
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random()}`;
          set((s) => ({
            entries: [
              ...s.entries,
              {
                ...input,
                id,
                workspaceId: getWorkspaceId(),
                enqueuedAt: Date.now(),
                status: "queued",
                attempts: 0,
              },
            ],
          }));
          return id;
        },
        markFailed: (id, code) =>
          set((s) => ({
            entries: s.entries.map((e) =>
              e.id === id ? { ...e, status: "failed", attempts: e.attempts + 1, lastCode: code } : e,
            ),
          })),
        remove: (id) => set((s) => ({ entries: s.entries.filter((e) => e.id !== id) })),
        beginFlush: () => set({ flushing: true }),
        endFlush: () => set({ flushing: false }),
        setLastFlush: (count) => set({ lastFlush: { count, at: Date.now() } }),
        clear: () => set({ entries: [], flushing: false, lastFlush: null }),
      }),
      {
        name: QUEUE_STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
        // Only the entries survive reloads; a persisted flushing=true would
        // wedge future flushes after a mid-flush reload.
        partialize: (s) => ({ entries: s.entries }) as unknown as QueueState,
      },
    ),
  );

export const useOfflineQueueStore = createOfflineQueueStore();

/**
 * One FIFO flush cycle over the store: only "queued" entries (failed entries
 * auto-replay NEVER — retry is the user's tap), sequentially awaited. A
 * replay network rejection marks the entry failed (kept). Re-entrant calls
 * are ignored — auto (online/mount) and manual triggers share this guard.
 */
export async function flushQueue(
  store: ReturnType<typeof createOfflineQueueStore>,
  send: ReplaySend,
  opts: { includeFailed?: boolean } = {},
): Promise<FlushReport> {
  if (store.getState().flushing) return { flushed: 0, failed: 0, attempted: 0 };
  const ids = store
    .getState()
    .entries.filter((e) => e.status === "queued" || opts.includeFailed)
    .map((e) => e.id);
  if (ids.length === 0) return { flushed: 0, failed: 0, attempted: 0 };
  store.getState().beginFlush();
  let flushed = 0;
  let failed = 0;
  try {
    for (const id of ids) {
      const entry = store.getState().entries.find((e) => e.id === id);
      if (!entry) continue; // removed mid-cycle (e.g. session clear)
      // Cross-session guard (review fix I1): an entry stamped for a DIFFERENT
      // workspace than the current session is NEVER sent and NEVER silently
      // dropped — it transitions to FAILED-KEPT (visible, dismissable). Manual
      // Retry keeps it failed while the mismatch persists and works again on a
      // same-workspace relogin.
      if (entry.workspaceId !== getWorkspaceId()) {
        store.getState().markFailed(entry.id, "ERR_WORKSPACE_CHANGED");
        failed += 1;
        continue;
      }
      let status: number;
      try {
        ({ status } = await send(entry));
      } catch {
        // Replay itself rejected (still offline / server down) — kept, failed.
        store.getState().markFailed(entry.id, "ERR_NETWORK");
        failed += 1;
        continue;
      }
      if (outcomeFor(status) === "flushed") {
        store.getState().remove(entry.id);
        flushed += 1;
      } else {
        store.getState().markFailed(entry.id, `ERR_HTTP_${status}`);
        failed += 1;
      }
    }
  } finally {
    store.getState().endFlush();
  }
  if (flushed > 0) store.getState().setLastFlush(flushed);
  return { flushed, failed, attempted: ids.length };
}
