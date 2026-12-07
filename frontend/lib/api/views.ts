import { api } from "@/lib/api/client";

/**
 * Saved views contract (wave-A3, P3.8; backend/app/api/v1/views.py) —
 * personal-scope list presets, server-side by ruling (localStorage views
 * forbidden). A saved view keeps only the params its entity's list API
 * accepts — cursor/limit are session state, never view state — so every
 * saved view serializes to exactly those params:
 *   contacts (P3.8): {query, owner_id, tag}
 *   deals    (P3.9): {stage_id, owner_id, status, min_value, max_value}
 * ViewIn.query is jsonb (codegen: Record<string, never>) → one boundary cast;
 * duplicate names are allowed (doc silent — ledgered, no uniqueness invented).
 */

import type { ContactListParams } from "./contacts";
import { EMPTY_DEAL_FILTERS, type DealFilters, type DealStatus } from "./deals";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

/** Contacts list preset (P3.8). */
export type ContactViewQuery = { query?: string; owner_id?: string; tag?: string };

/**
 * Deals list preset (P3.9): exactly the GET /deals params the filter bar
 * exposes — stage_id/owner_id/status/min_value/max_value (pipeline_id stays
 * a URL concern of /app/pipeline/[id]). Money rides strings so the jsonb
 * blob never carries floats.
 */
export type DealViewQuery = {
  stage_id?: string;
  owner_id?: string;
  status?: DealStatus;
  min_value?: string;
  max_value?: string;
};

export type ViewQuery = ContactViewQuery | DealViewQuery;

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
export function filterToViewQuery(filter: ContactListParams): ContactViewQuery {
  const out: ContactViewQuery = {};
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

const DEAL_STATUSES: readonly DealStatus[] = ["open", "won", "lost"];

/** Deals filter state → storable view blob: drops empties/unknown keys. */
export function dealFilterToViewQuery(filter: DealFilters): DealViewQuery {
  const out: DealViewQuery = {};
  if (filter.stage_id) out.stage_id = filter.stage_id;
  if (filter.owner_id) out.owner_id = filter.owner_id;
  if (filter.status) out.status = filter.status;
  if (filter.min_value) out.min_value = filter.min_value;
  if (filter.max_value) out.max_value = filter.max_value;
  return out;
}

/** Stored jsonb → deals filter state (full DealFilters shape; untrusted server data). */
export function dealViewQueryToFilter(raw: unknown): DealFilters {
  const q = (raw ?? {}) as Record<string, unknown>;
  const out: DealFilters = { ...EMPTY_DEAL_FILTERS };
  if (typeof q.stage_id === "string" && q.stage_id) out.stage_id = q.stage_id;
  if (typeof q.owner_id === "string" && q.owner_id) out.owner_id = q.owner_id;
  if (
    typeof q.status === "string" &&
    (DEAL_STATUSES as readonly string[]).includes(q.status)
  ) {
    out.status = q.status as DealStatus;
  }
  if (typeof q.min_value === "string" && q.min_value) out.min_value = q.min_value;
  if (typeof q.max_value === "string" && q.max_value) out.max_value = q.max_value;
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
  entity: "contacts" | "deals" = "contacts",
): Promise<ApiResult<SavedView>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/views", {
      body: {
        name,
        entity,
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
