import { useOfflineQueueStore, type QueueablePath } from "@/lib/offline-queue";

/**
 * The queue's interception seam (P3.16): a fetch wrapper AROUND the client's
 * fetch. openapi-fetch middleware onResponse never fires when fetch rejects
 * (network failure) — so the allow-list decision is made HERE, on the
 * rejection path only. An HTTP response (any status) passes through untouched:
 * the server spoke, the caller surfaces it inline (never queued).
 *
 * Applied ONLY to the production singleton in client.ts — test-injected
 * fetches stay pure, keeping every existing api-*.test.ts mock semantics.
 */

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** The typed queued envelope (house pattern, never `any`): an allow-listed
 * mutation accepted offline. Resolves the CALLER instead of false-toasting;
 * carries no fake data — there is no server id until replay. */
export type ApiQueued = { ok: true; queued: { queueId: string } };

/** Marker inside the synthetic 200 the wrapper returns; readQueued() lifts it
 * back out of openapi-fetch's parsed body (queueId survives as a string). */
type QueuedPayload = { __queued: true; queueId: string };

/** True when the parsed 200 body is the queue's synthetic envelope. */
export function readQueued(data: unknown): ApiQueued["queued"] | null {
  const inner = (data as { data?: unknown } | null)?.data;
  if (
    typeof inner === "object" &&
    inner !== null &&
    (inner as QueuedPayload).__queued === true &&
    typeof (inner as QueuedPayload).queueId === "string"
  ) {
    return { queueId: (inner as QueuedPayload).queueId };
  }
  return null;
}

/** The allow-list (DT-06): keyed on method + schemaPath template, DEFAULT DENY.
 * GETs are the SW's job, never the queue's. */
type Rule = {
  method: "POST" | "PATCH" | "DELETE";
  path: QueueablePath;
  pattern: RegExp;
  keys: string[];
};

const RULES: Rule[] = [
  { method: "POST", path: "/api/v1/activities", pattern: /^\/api\/v1\/activities$/, keys: [] },
  {
    method: "PATCH",
    path: "/api/v1/activities/{activity_id}",
    pattern: /^\/api\/v1\/activities\/([^/]+)$/,
    keys: ["activity_id"],
  },
  {
    method: "DELETE",
    path: "/api/v1/activities/{activity_id}",
    pattern: /^\/api\/v1\/activities\/([^/]+)$/,
    keys: ["activity_id"],
  },
  {
    method: "POST",
    path: "/api/v1/activities/{activity_id}/done",
    pattern: /^\/api\/v1\/activities\/([^/]+)\/done$/,
    keys: ["activity_id"],
  },
  {
    method: "POST",
    path: "/api/v1/activities/{activity_id}/undo",
    pattern: /^\/api\/v1\/activities\/([^/]+)\/undo$/,
    keys: ["activity_id"],
  },
  { method: "POST", path: "/api/v1/messages/send", pattern: /^\/api\/v1\/messages\/send$/, keys: [] },
];

export type QueueableMatch = {
  path: QueueablePath;
  params: { path: Record<string, string> };
};

/** method + URL pathname → queueable template + extracted params, or null. */
export function matchQueueable(method: string, pathname: string): QueueableMatch | null {
  for (const rule of RULES) {
    if (rule.method !== method) continue;
    const m = rule.pattern.exec(pathname);
    if (!m) continue;
    const params: Record<string, string> = {};
    rule.keys.forEach((key, i) => {
      params[key] = decodeURIComponent(m[i + 1]);
    });
    return { path: rule.path, params: { path: params } };
  }
  return null;
}

/** The notes/tasks wall: POST /activities queues ONLY note/task bodies —
 * offline call/meeting logging gets the honest inline error. */
export function isNoteOrTaskBody(body: unknown): boolean {
  const type = (body as { type?: unknown } | null)?.type;
  return type === "note" || type === "task";
}

async function parseBody(req: Request): Promise<unknown> {
  try {
    return await req.clone().json();
  } catch {
    return undefined;
  }
}

function queuedResponse(queueId: string): Response {
  const payload: { ok: true; data: QueuedPayload } = {
    ok: true,
    data: { __queued: true, queueId },
  };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** Wrap a fetch so allow-listed mutations that REJECT off the network are
 * enqueued and resolved as the typed queued envelope; everything else
 * rethrows untouched (inline ERR_NETWORK per §4). */
export function queuedFetch(inner: FetchLike): FetchLike {
  return async (input, init) => {
    let req: Request;
    try {
      req = input instanceof Request ? input : new Request(input, init);
    } catch {
      return inner(input, init);
    }
    try {
      return await inner(input, init);
    } catch (err) {
      const match = matchQueueable(req.method, new URL(req.url).pathname);
      if (!match) throw err;
      if (match.path === "/api/v1/activities") {
        const body = await parseBody(req);
        if (!isNoteOrTaskBody(body)) throw err;
        const id = useOfflineQueueStore.getState().enqueue({
          method: "POST",
          path: match.path,
          params: match.params,
          body,
        });
        return queuedResponse(id);
      }
      const id = useOfflineQueueStore.getState().enqueue({
        method: req.method as "PATCH" | "DELETE" | "POST",
        path: match.path,
        params: match.params,
        body: await parseBody(req),
      });
      return queuedResponse(id);
    }
  };
}
