import { createApiClient } from "@/lib/api/client";
import {
  flushQueue,
  useOfflineQueueStore,
  type QueuedEntry,
  type ReplaySend,
} from "@/lib/offline-queue";

/**
 * Replay (P3.16): queued entries go back through the same AUTH WIRING — the
 * client.ts middleware (bearer injected, 401 refresh still applies). The body
 * was typed against the schema when the caller issued it; the per-branch
 * casts below only restore that for the compiler (`as never`, updateContact
 * precedent — schema.d.ts is the contract).
 */
/** Replay rides its OWN client instance: same auth middleware (bearer
 * injection + 401 refresh), but NO queue wrapper — otherwise a replay-time
 * network rejection would re-enqueue the entry (queued envelope = fake
 * 200) and the flush would launder failures into successes. */
const replayApi = createApiClient(
  // Delegates at CALL time (not bind time) so tests can stub globalThis.fetch.
  (input, init) => globalThis.fetch(input, init),
);

const activityParams = (entry: QueuedEntry) =>
  ({ path: entry.params.path as { activity_id: string } });

const send: ReplaySend = async (entry: QueuedEntry): Promise<{ status: number }> => {
  switch (entry.path) {
    case "/api/v1/activities": {
      const { response } = await replayApi.POST("/api/v1/activities", {
        body: entry.body as never,
      });
      return { status: response.status };
    }
    case "/api/v1/activities/{activity_id}": {
      if (entry.method === "PATCH") {
        const { response } = await replayApi.PATCH("/api/v1/activities/{activity_id}", {
          params: activityParams(entry),
          body: entry.body as never,
        });
        return { status: response.status };
      }
      const { response } = await replayApi.DELETE("/api/v1/activities/{activity_id}", {
        params: activityParams(entry),
      });
      return { status: response.status };
    }
    case "/api/v1/activities/{activity_id}/done": {
      const { response } = await replayApi.POST("/api/v1/activities/{activity_id}/done", {
        params: activityParams(entry),
      });
      return { status: response.status };
    }
    case "/api/v1/activities/{activity_id}/undo": {
      const { response } = await replayApi.POST("/api/v1/activities/{activity_id}/undo", {
        params: activityParams(entry),
      });
      return { status: response.status };
    }
    case "/api/v1/messages/send": {
      const { response } = await replayApi.POST("/api/v1/messages/send", {
        body: entry.body as never,
      });
      return { status: response.status };
    }
  }
};

/** Auto triggers (shell mount + `online`) — queued entries only, online only
 * (an offline replay attempt would falsely burn entries to "failed"). */
export function flushOfflineQueue(): Promise<void> {
  // Strict === false: an unknown onLine state (non-browser runtimes) must
  // still attempt the flush.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve();
  return flushQueue(useOfflineQueueStore, send).then(() => undefined);
}

/** The banner's Retry tap: explicit user intent, so failed entries rejoin. */
export function retryFailedQueue(): Promise<void> {
  return flushQueue(useOfflineQueueStore, send, { includeFailed: true }).then(() => undefined);
}
