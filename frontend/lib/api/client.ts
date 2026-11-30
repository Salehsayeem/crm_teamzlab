import createClient from "openapi-fetch";

import type { paths } from "./schema";

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/**
 * Token source is injectable: the P3.5 auth session store calls
 * `setAuthTokenGetter` once at boot; until then the client is anonymous.
 * CLAUDE.md rule 6 — all frontend fetches go through this client; no
 * hand-written fetch anywhere else.
 */
let getAuthToken: () => string | null = () => null;

export function setAuthTokenGetter(getter: () => string | null): void {
  getAuthToken = getter;
}

export function createApiClient(fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const client = createClient<paths>({
    baseUrl,
    ...(fetch ? { fetch } : {}),
  });
  client.use({
    onRequest({ request }) {
      const token = getAuthToken();
      if (token) request.headers.set("Authorization", `Bearer ${token}`);
      return request;
    },
  });
  return client;
}

export const api = createApiClient();
