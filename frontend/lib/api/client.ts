import createClient from "openapi-fetch";

import { queuedFetch } from "./queue-fetch";
import type { paths } from "./schema";

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/**
 * Token source is injectable: the P3.5 auth session store calls
 * `setAuthTokenGetter` once at boot; until then the client is anonymous.
 * CLAUDE.md rule 6 — all frontend fetches go through this client; no
 * hand-written fetch anywhere else.
 *
 * 401 wiring (02_AppFlow §1: max 1 refresh retry, then logout, never a
 * silent loop): a 401 outside /api/v1/auth/* triggers a single-flight
 * POST /auth/refresh (refresh token rides an httpOnly cookie, so every
 * request is sent with credentials: "include"). The request is re-issued once
 * with the new bearer; refresh failure — or a 401 on the retried request —
 * notifies onUnauthorized (session cleared, routed to /login).
 */
let getAuthToken: () => string | null = () => null;
let onTokenRefreshed: ((token: string) => void) | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAuthTokenGetter(getter: () => string | null): void {
  getAuthToken = getter;
}

export function setAuthCallbacks(callbacks: {
  onToken?: (token: string) => void;
  onUnauthorized?: () => void;
}): void {
  if (callbacks.onToken) onTokenRefreshed = callbacks.onToken;
  if (callbacks.onUnauthorized) onUnauthorized = callbacks.onUnauthorized;
}

const AUTH_PREFIX = "/api/v1/auth/";

/** In-flight refresh shared app-wide so parallel 401s rotate the token once. */
let refreshInFlight: Promise<string | null> | null = null;

export function createApiClient(fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const doFetch = fetch ?? globalThis.fetch.bind(globalThis);
  const client = createClient<paths>({
    baseUrl,
    ...(fetch ? { fetch } : {}),
  });
  client.use({
    onRequest({ request }) {
      const token = getAuthToken();
      const headers = new Headers(request.headers);
      if (token) headers.set("Authorization", `Bearer ${token}`);
      // refresh_token is an httpOnly cookie (path /api/v1/auth) — include it
      return new Request(request, { credentials: "include", headers });
    },
    async onResponse({ request, schemaPath, response }) {
      if (response.status !== 401) return;
      // auth endpoints own their 401s (e.g. expired refresh) — surface, never loop
      if (schemaPath.startsWith(AUTH_PREFIX)) return;
      refreshInFlight ??= doFetch(
        new Request(`${baseUrl}/api/v1/auth/refresh`, {
          method: "POST",
          credentials: "include",
        }),
      )
        .then(async (res) => {
          if (!res.ok) return null;
          // envelope per backend app.core.responses: { ok, data }
          const body = (await res.json()) as { data?: { access_token?: string } };
          return body?.data?.access_token ?? null;
        })
        .finally(() => {
          refreshInFlight = null;
        });
      const token = await refreshInFlight;
      if (!token) {
        onUnauthorized?.();
        return;
      }
      onTokenRefreshed?.(token);
      // Retry exactly once (02_AppFlow §1). openapi-fetch does not re-run
      // middleware on a returned Response, so the retry's status is inspected
      // HERE: if even the fresh token is rejected, the session is exhausted —
      // logout (onUnauthorized) AND surface the 401 to the caller.
      const retry = new Request(request);
      retry.headers.set("Authorization", `Bearer ${token}`);
      const retryResponse = await doFetch(retry);
      if (retryResponse.status === 401) onUnauthorized?.();
      return retryResponse;
    },
  });
  return client;
}

// The singleton rides the offline-queue seam (P3.16): allow-listed mutations
// that REJECT off the network enqueue and resolve queued. Test-injected
// fetches (createApiClient(fetch)) stay queue-free — mock semantics intact.
export const api = createApiClient(queuedFetch(globalThis.fetch.bind(globalThis)));
