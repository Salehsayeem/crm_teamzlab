import { api } from "@/lib/api/client";

/**
 * Saved views contract (wave-A3, P3.8; backend/app/api/v1/views.py) —
 * personal-scope list presets, server-side by ruling (localStorage views
 * forbidden). The contacts list API accepts only
 * {query, owner_id, tag, limit, cursor}; a saved view keeps just
 * {query, owner_id, tag} — cursor/limit are session state, never view state —
 * so every saved view serializes to exactly the params the list API accepts.
 * ViewIn.query is jsonb (codegen: Record<string, never>) → one boundary cast;
 * duplicate names are allowed (doc silent — ledgered, no uniqueness invented).
 */

import type { ContactListParams } from "./contacts";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

export type ViewQuery = { query?: string; owner_id?: string; tag?: string };

/** views_service._view_dict. */
export type SavedView = {
  id: string;
  name: string;
  entity_type: "contacts" | "deals";
  query: ViewQuery;
  created_at: string;
  updated_at: string;
};

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

function decode<T>(
  response: Response,
  data: unknown,
  error: unknown,
): ApiResult<T> {
  const envelope = (response.ok ? data : error) as Envelope<T> | undefined;
  if (envelope?.ok === true) return { ok: true, data: envelope.data };
  if (envelope?.ok === false) return { ok: false, code: envelope.error.code };
  return { ok: false, code: response.status >= 500 ? "ERR_SERVER" : "ERR_HTTP" };
}

/** Filter state → storable view query: drops cursor/limit/empties/unknown keys. */
export function filterToViewQuery(filter: ContactListParams): ViewQuery {
  const out: ViewQuery = {};
  if (filter.query) out.query = filter.query;
  if (filter.owner_id) out.owner_id = filter.owner_id;
  if (filter.tag) out.tag = filter.tag;
  return out;
}

/** Stored jsonb → filter state: keeps only the list-API subset (server data is untrusted). */
export function viewQueryToFilter(raw: unknown): ContactListParams {
  const q = (raw ?? {}) as Record<string, unknown>;
  const out: ContactListParams = {};
  if (typeof q.query === "string" && q.query) out.query = q.query;
  if (typeof q.owner_id === "string" && q.owner_id) out.owner_id = q.owner_id;
  if (typeof q.tag === "string" && q.tag) out.tag = q.tag;
  return out;
}

export async function listViews(
  entity: "contacts" | "deals" = "contacts",
): Promise<ApiResult<SavedView[]>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/views", {
      params: { query: { entity } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function createView(
  name: string,
  query: ViewQuery,
): Promise<ApiResult<SavedView>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/views", {
      body: {
        name,
        entity: "contacts",
        query: query as Record<string, never>,
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function updateView(
  viewId: string,
  patch: { name?: string; query?: ViewQuery },
): Promise<ApiResult<SavedView>> {
  try {
    const { data, error, response } = await api.PATCH("/api/v1/views/{view_id}", {
      params: { path: { view_id: viewId } },
      body: {
        name: patch.name ?? null,
        query: (patch.query ?? null) as Record<string, never> | null,
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function deleteView(
  viewId: string,
): Promise<ApiResult<{ id: string; deleted: boolean }>> {
  try {
    const { data, error, response } = await api.DELETE("/api/v1/views/{view_id}", {
      params: { path: { view_id: viewId } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
