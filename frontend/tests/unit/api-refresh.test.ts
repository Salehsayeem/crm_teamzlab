import { describe, expect, it } from "vitest";

import {
  createApiClient,
  setAuthCallbacks,
  setAuthTokenGetter,
} from "@/lib/api/client";

type Call = {
  url: string;
  auth: string | null;
  retry: string | null;
  credentials: RequestCredentials;
};

/** Records each request; answers from a script keyed by url substring. */
function makeFetch(script: {
  resource?: (Response | number)[];
  refresh?: Response | number;
}) {
  const calls: Call[] = [];
  let resourceIndex = 0;
  const fetchFn = async (input: RequestInfo | URL): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input);
    calls.push({
      url: req.url,
      auth: req.headers.get("Authorization"),
      retry: req.headers.get("x-bikri-auth-retry"),
      credentials: req.credentials,
    });
    const key = req.url.includes("/auth/refresh") ? "refresh" : "resource";
    const entry = script[key];
    const raw = Array.isArray(entry)
      ? entry[Math.min(resourceIndex++, entry.length - 1)]
      : entry;
    const res =
      typeof raw === "number"
        ? new Response("{}", { status: raw })
        : (raw ?? new Response("{}", { status: 404 }));
    return res;
  };
  return { calls, fetchFn };
}

const OK_JSON = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

const REFRESH_OK = () =>
  OK_JSON({ ok: true, data: { access_token: "tok-2" } });

describe("401 -> refresh -> retry wiring (app-wide, P3.5)", () => {
  it("refreshes once and retries with the new bearer", async () => {
    const { calls, fetchFn } = makeFetch({
      resource: [new Response("{}", { status: 401 }), OK_JSON({ ok: true, data: [] })],
      refresh: REFRESH_OK(),
    });
    setAuthTokenGetter(() => "tok-1");
    const client = createApiClient(fetchFn);
    const { response } = await client.GET("/api/v1/contacts");
    expect(response.status).toBe(200);
    const isRefresh = calls.map((c) => c.url.includes("/auth/refresh"));
    expect(isRefresh).toEqual([false, true, false]);
    expect(calls[0].auth).toBe("Bearer tok-1");
    expect(calls[2].auth).toBe("Bearer tok-2");
    expect(calls[2].retry).toBe("1");
  });

  it("restores a session on reload: 401 with no stored token still refreshes", async () => {
    const { calls, fetchFn } = makeFetch({
      resource: [new Response("{}", { status: 401 }), OK_JSON({ ok: true, data: [] })],
      refresh: REFRESH_OK(),
    });
    setAuthTokenGetter(() => null);
    let refreshedToken = "";
    setAuthCallbacks({ onToken: (t) => void (refreshedToken = t) });
    const client = createApiClient(fetchFn);
    const { response } = await client.GET("/api/v1/contacts");
    expect(response.status).toBe(200);
    expect(refreshedToken).toBe("tok-2");
    expect(calls[0].auth).toBeNull();
    expect(calls[2].auth).toBe("Bearer tok-2");
  });

  it("requests carry credentials: include (refresh cookie needs it)", async () => {
    const { calls, fetchFn } = makeFetch({ resource: [OK_JSON({})] });
    const client = createApiClient(fetchFn);
    await client.GET("/api/v1/contacts");
    expect(calls[0].credentials).toBe("include");
  });

  it("refresh failure: notifies onUnauthorized once and does not retry", async () => {
    const { calls, fetchFn } = makeFetch({ resource: [401], refresh: 401 });
    let unauthorized = 0;
    setAuthCallbacks({ onUnauthorized: () => void unauthorized++ });
    const client = createApiClient(fetchFn);
    const { response } = await client.GET("/api/v1/contacts");
    expect(response.status).toBe(401);
    expect(calls.length).toBe(2);
    expect(unauthorized).toBe(1);
  });

  it("single-flight: parallel 401s share one refresh", async () => {
    const { calls, fetchFn } = makeFetch({
      resource: [new Response("{}", { status: 401 }), new Response("{}", { status: 401 }), OK_JSON({}), OK_JSON({})],
      refresh: REFRESH_OK(),
    });
    setAuthTokenGetter(() => "tok-1");
    const client = createApiClient(fetchFn);
    const [a, b] = await Promise.all([
      client.GET("/api/v1/contacts"),
      client.GET("/api/v1/deals"),
    ]);
    expect(a.response.status).toBe(200);
    expect(b.response.status).toBe(200);
    const refreshCalls = calls.filter((c) => c.url.includes("/auth/refresh"));
    expect(refreshCalls.length).toBe(1);
    expect(calls.length).toBe(5);
  });

  it("max 1 retry: the retried 401 surfaces without a second refresh", async () => {
    const { calls, fetchFn } = makeFetch({
      resource: [401, 401],
      refresh: REFRESH_OK(),
    });
    let unauthorized = 0;
    setAuthCallbacks({ onUnauthorized: () => void unauthorized++ });
    const client = createApiClient(fetchFn);
    const { response } = await client.GET("/api/v1/contacts");
    // openapi-fetch does not re-run middleware on a returned retry Response,
    // so the surfaced 401 goes to the caller; the header guard keeps us safe
    // even if that semantics changes (never more than one refresh+retry).
    expect(response.status).toBe(401);
    expect(calls.filter((c) => c.url.includes("/auth/refresh")).length).toBe(1);
    expect(calls.length).toBe(3);
    expect(unauthorized).toBe(0);
  });

  it("auth endpoints own their 401s (no refresh attempt, no loop)", async () => {
    const { calls, fetchFn } = makeFetch({ refresh: 401 });
    let unauthorized = 0;
    setAuthCallbacks({ onUnauthorized: () => void unauthorized++ });
    const client = createApiClient(fetchFn);
    const { response } = await client.POST("/api/v1/auth/refresh", { body: undefined });
    expect(response.status).toBe(401);
    expect(calls.length).toBe(1);
    expect(unauthorized).toBe(0);
  });
});
