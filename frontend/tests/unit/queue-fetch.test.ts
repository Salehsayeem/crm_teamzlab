import { beforeEach, describe, expect, it } from "vitest";

import { queuedFetch, readQueued, matchQueueable, isNoteOrTaskBody } from "@/lib/api/queue-fetch";
import { useOfflineQueueStore } from "@/lib/offline-queue";

// The production singleton reads the shared store; tests reset it.
const store = useOfflineQueueStore;

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const ENVELOPE = (data: unknown) => ({ ok: true, data });

/** inner fetch that REJECTS (the offline simulation) or replies. */
function inner(reject: boolean, status = 200) {
  return async (): Promise<Response> => {
    if (reject) throw new TypeError("Failed to fetch");
    return jsonRes(status, ENVELOPE({ id: "srv-1" }));
  };
}

function req(method: string, path: string, body?: unknown): Request {
  return new Request(`http://localhost:8000${path}`, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

beforeEach(() => {
  store.getState().clear();
});

describe("matchQueueable — the allow-list (DT-06; method + template, default deny)", () => {
  it.each([
    ["POST", "/api/v1/activities", "/api/v1/activities"],
    ["PATCH", "/api/v1/activities/a1", "/api/v1/activities/{activity_id}"],
    ["DELETE", "/api/v1/activities/a1", "/api/v1/activities/{activity_id}"],
    ["POST", "/api/v1/activities/a1/done", "/api/v1/activities/{activity_id}/done"],
    ["POST", "/api/v1/activities/a1/undo", "/api/v1/activities/{activity_id}/undo"],
    ["POST", "/api/v1/messages/send", "/api/v1/messages/send"],
  ])("%s %s → %s", (method, pathname, path) => {
    expect(matchQueueable(method, pathname)?.path).toBe(path);
  });

  it.each([
    ["POST", "/api/v1/dues/d1/payments"],
    ["POST", "/api/v1/auth/otp/request"],
    ["POST", "/api/v1/auth/refresh"],
    ["POST", "/api/v1/billing/checkout"],
    ["POST", "/api/v1/contacts"],
    ["POST", "/api/v1/files/upload"],
    ["POST", "/api/v1/inbox/e1/resolve"],
    ["POST", "/api/v1/activities/a1/comment"],
    ["POST", "/api/v1/activities/a1/done/extra"],
    ["GET", "/api/v1/activities/today"],
    ["GET", "/api/v1/messages/send"],
  ])("denies %s %s (default deny)", (method, pathname) => {
    expect(matchQueueable(method, pathname)).toBeNull();
  });

  it("extracts the activity_id param", () => {
    expect(matchQueueable("POST", "/api/v1/activities/x9/done")?.params).toEqual({
      path: { activity_id: "x9" },
    });
  });
});

describe("isNoteOrTaskBody — the notes/tasks wall on POST /activities", () => {
  it.each([
    [{ type: "note", subject: "n" }, true],
    [{ type: "task", subject: "t" }, true],
    [{ type: "call", subject: "c" }, false],
    [{ type: "meeting", subject: "m" }, false],
    [{ subject: "no type" }, false],
    [undefined, false],
  ])("%j → %s", (body, expected) => {
    expect(isNoteOrTaskBody(body)).toBe(expected);
  });
});

describe("queuedFetch — the decision table (rejection → enqueue; HTTP → passthrough)", () => {
  it.each([
    ["POST", "/api/v1/activities", { type: "note", subject: "n" }],
    ["POST", "/api/v1/activities", { type: "task", subject: "t" }],
    ["PATCH", "/api/v1/activities/a1", { subject: "edit" }],
    ["DELETE", "/api/v1/activities/a1", undefined],
    ["POST", "/api/v1/activities/a1/done", undefined],
    ["POST", "/api/v1/activities/a1/undo", undefined],
    ["POST", "/api/v1/messages/send", { contact_id: "c1", body: "hello" }],
  ])("offline %s %s → enqueued + queued envelope", async (method, path, body) => {
    const store = useOfflineQueueStore;
    const before = store.getState().entries.length;
    const wrapped = queuedFetch(inner(true));
    const res = await wrapped(req(method, path, body));
    expect(res.status).toBe(200);
    const parsed = await res.json();
    expect(parsed.ok).toBe(true);
    expect(parsed.data.__queued).toBe(true);
    expect(typeof parsed.data.queueId).toBe("string");
    expect(store.getState().entries.length).toBe(before + 1);
    const entry = store.getState().entries.at(-1);
    expect(entry?.path).toBe(matchQueueable(method, new URL("http://x" + path).pathname)?.path);
    expect(entry?.status).toBe("queued");
    expect(entry?.body).toEqual(body);
  });

  it.each([
    ["POST", "/api/v1/activities", { type: "call", subject: "c" }],
    ["POST", "/api/v1/activities", { type: "meeting", subject: "m" }],
    ["POST", "/api/v1/dues/d1/payments", { amount: "100" }],
    ["POST", "/api/v1/auth/otp/request", { identifier: "01700000000" }],
    ["POST", "/api/v1/billing/checkout", { plan_id: "pro" }],
    ["POST", "/api/v1/contacts", { name: "x" }],
    ["POST", "/api/v1/files/upload", undefined],
    ["GET", "/api/v1/activities/today", undefined],
  ])("offline %s %s → inline network error, NEVER queued", async (method, path, body) => {
    const store = useOfflineQueueStore;
    const before = store.getState().entries.length;
    const wrapped = queuedFetch(inner(true));
    await expect(wrapped(req(method, path, body))).rejects.toThrow();
    expect(store.getState().entries.length).toBe(before);
  });

  it("an HTTP 422 (server spoke) passes through untouched — no queue entry", async () => {
    const wrapped = queuedFetch(inner(false, 422));
    const res = await wrapped(req("POST", "/api/v1/messages/send", { contact_id: "c1", body: "x" }));
    expect(res.status).toBe(422);
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);
  });

  it("an online 2xx passes through unchanged — no queue entry", async () => {
    const wrapped = queuedFetch(inner(false, 200));
    const res = await wrapped(req("POST", "/api/v1/activities/a1/done", undefined));
    expect(res.status).toBe(200);
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);
  });
});

describe("readQueued — the typed queued envelope bridge", () => {
  it("lifts the marker out of the parsed 200 body", () => {
    expect(readQueued(ENVELOPE({ __queued: true, queueId: "q1" }))).toEqual({ queueId: "q1" });
  });

  it("returns null for real server payloads", () => {
    expect(readQueued(ENVELOPE({ id: "srv-1" }))).toBeNull();
    expect(readQueued(null)).toBeNull();
    expect(readQueued(undefined)).toBeNull();
  });
});
