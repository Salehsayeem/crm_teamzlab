import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createOfflineQueueStore,
  flushQueue,
  outcomeFor,
  QUEUE_STORAGE_KEY,
  type ReplaySend,
  useOfflineQueueStore,
} from "@/lib/offline-queue";

const OK = { status: 200 };

describe("outcomeFor — the replay outcome table (P3.16 brief)", () => {
  it.each([
    [200, "flushed"],
    [201, "flushed"],
    [204, "flushed"],
    [404, "flushed"],
    [409, "flushed"],
    [400, "failed"],
    [403, "failed"],
    [422, "failed"],
    [500, "failed"],
    [503, "failed"],
  ])("%s → %s", (status, expected) => {
    expect(outcomeFor(status)).toBe(expected);
  });
});

describe("flushQueue — FIFO, outcomes, auto-once + manual Retry bound", () => {
  let store: ReturnType<typeof createOfflineQueueStore>;

  beforeEach(() => {
    store = createOfflineQueueStore();
    store.getState().clear();
  });

  it("flushes FIFO in enqueue order", async () => {
    for (const id of ["a0", "a1", "a2"]) {
      store.getState().enqueue({
        method: "POST",
        path: "/api/v1/activities/{activity_id}/done",
        params: { path: { activity_id: id } },
      });
    }
    const order: string[] = [];
    const send: ReplaySend = async (e) => {
      order.push(e.params.path.activity_id);
      return OK;
    };
    const report = await flushQueue(store, send);
    expect(report).toEqual({ flushed: 3, failed: 0, attempted: 3 });
    expect(order).toEqual(["a0", "a1", "a2"]);
    expect(store.getState().entries).toHaveLength(0);
    expect(store.getState().lastFlush?.count).toBe(3);
  });

  it.each([
    [200, "removed"],
    [204, "removed"],
    [404, "removed"],
    [409, "removed"],
    [422, "kept"],
    [500, "kept"],
  ])("replay %s → entry %s", async (status, expected) => {
    store.getState().enqueue({
      method: "POST",
      path: "/api/v1/messages/send",
      params: { path: {} },
      body: { contact_id: "c1", body: "hi" },
    });
    const report = await flushQueue(store, async () => ({ status }));
    expect(store.getState().entries).toHaveLength(expected === "removed" ? 0 : 1);
    if (expected === "kept") {
      expect(store.getState().entries[0].status).toBe("failed");
      expect(store.getState().entries[0].lastCode).toBe(`ERR_HTTP_${status}`);
    } else {
      expect(report.flushed).toBe(1);
    }
  });

  it("replay network rejection keeps the entry as failed ERR_NETWORK", async () => {
    store.getState().enqueue({
      method: "POST",
      path: "/api/v1/activities",
      params: { path: {} },
      body: { type: "note", subject: "n" },
    });
    await flushQueue(store, async () => {
      throw new TypeError("fetch failed");
    });
    expect(store.getState().entries).toHaveLength(1);
    expect(store.getState().entries[0].status).toBe("failed");
    expect(store.getState().entries[0].lastCode).toBe("ERR_NETWORK");
    expect(store.getState().flushing).toBe(false);
  });

  it("auto cycles run queued entries ONCE — failed entries stay failed", async () => {
    store.getState().enqueue({
      method: "POST",
      path: "/api/v1/messages/send",
      params: { path: {} },
      body: { contact_id: "c1", body: "hi" },
    });
    const send = vi.fn(async () => ({ status: 422 }));
    await flushQueue(store, send);
    expect(send).toHaveBeenCalledTimes(1);
    await flushQueue(store, send); // auto trigger again — failed is NOT retried
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("manual Retry (includeFailed) re-attempts failed entries", async () => {
    store.getState().enqueue({
      method: "POST",
      path: "/api/v1/messages/send",
      params: { path: {} },
      body: { contact_id: "c1", body: "hi" },
    });
    const send = vi.fn(async () => ({ status: 422 }));
    await flushQueue(store, send);
    send.mockResolvedValueOnce({ status: 200 });
    await flushQueue(store, send, { includeFailed: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.getState().entries).toHaveLength(0);
  });

  it("re-entrant flush is ignored while a cycle is in flight", async () => {
    store.getState().enqueue({
      method: "POST",
      path: "/api/v1/messages/send",
      params: { path: {} },
      body: { contact_id: "c1", body: "hi" },
    });
    const resolvers: Array<() => void> = [];
    const gate = new Promise<void>((r) => resolvers.push(r));
    const send: ReplaySend = async () => {
      await gate;
      return OK;
    };
    const first = flushQueue(store, send);
    const second = await flushQueue(store, send);
    expect(second.attempted).toBe(0);
    resolvers[0]?.();
    const report = await first;
    expect(report.flushed).toBe(1);
  });

  it("an entry removed mid-send (session clear) does not crash the cycle", async () => {
    const id = store.getState().enqueue({
      method: "POST",
      path: "/api/v1/messages/send",
      params: { path: {} },
      body: { contact_id: "c1", body: "hi" },
    });
    const send: ReplaySend = async () => {
      store.getState().remove(id); // e.g. session clear mid-flush
      return OK;
    };
    const report = await flushQueue(store, send);
    expect(report.attempted).toBe(1);
    expect(report.flushed).toBe(1); // the send still succeeded
  });

  it("persists entries under the bikri-offline-queue key", async () => {
    expect(QUEUE_STORAGE_KEY).toBe("bikri-offline-queue");
  });
});

describe("replay regression — no queue recursion (P3.16)", () => {
  it("a replay-time network rejection marks FAILED, never re-enqueues", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    // flushOfflineQueue drives the real production path against the SINGLETON
    // store; replay.ts sends through its own queue-free client — if it rode
    // the queued singleton client, this rejection would come back as a fake
    // 200 queued envelope (entry re-enqueued, flush laundering failures).
    const store = useOfflineQueueStore;
    store.getState().clear();
    const id = store.getState().enqueue({
      method: "POST",
      path: "/api/v1/activities/{activity_id}/done",
      params: { path: { activity_id: "a1" } },
    });
    const { flushOfflineQueue } = await import("@/lib/api/replay");
    await flushOfflineQueue();
    const entries = store.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe(id); // same entry, no duplicate appended
    expect(entries[0].status).toBe("failed");
    vi.unstubAllGlobals();
  });
});
