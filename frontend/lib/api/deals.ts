import { api } from "@/lib/api/client";

/**
 * Deals contract (FR-301..307, P3.9) over the frozen backend:
 * backend/app/services/deals_service.py. Literal paths keep payloads
 * compile-checked against DealPatch/DealCreateIn (schema.d.ts — rule 6);
 * codegen types the 200 bodies opaque, so the envelope
 * { ok, data | error.code } is asserted here (auth.ts pattern).
 *
 * The board uses exactly the six verified GET /deals params (no search/q —
 * the filter surface is the API's). Money arrives as fixed-2dp strings and
 * never leaves this module as a number. `status` is the win/lose lever:
 * stages carry no won/lost type, so the Kanban's Won/Lost zones PATCH
 * {status}, stage columns PATCH {stage_id}.
 */

export type DealStatus = "open" | "won" | "lost";

/** deals_service._deal_dict (value/closed_at etc. — money and ids as strings). */
export type Deal = {
  id: string;
  tenant_id: string;
  title: string;
  value: string;
  pipeline_id: string;
  stage_id: string;
  status: DealStatus;
  owner_id: string;
  contact_id: string | null;
  source: string | null;
  expected_close_at: string | null;
  closed_at: string | null;
  lost_reason: string | null;
  custom: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

/** Exactly the list API's param set (a saved view must round-trip through it). */
export type DealListParams = {
  pipeline_id?: string;
  stage_id?: string;
  owner_id?: string;
  status?: DealStatus;
  min_value?: string;
  max_value?: string;
  limit?: number;
  cursor?: string;
};

export type DealListPage = { items: Deal[]; next_cursor: string | null };

/**
 * Filter-bar state (the GET /deals subset the bar exposes; pipeline_id is a
 * URL concern of /app/pipeline/[id]). Empty string = unset. min/max stay
 * strings — the filter bar never converts money to a number.
 */
export type DealFilters = {
  stage_id: string;
  owner_id: string;
  status: "" | DealStatus;
  min_value: string;
  max_value: string;
};

export const EMPTY_DEAL_FILTERS: DealFilters = {
  stage_id: "",
  owner_id: "",
  status: "",
  min_value: "",
  max_value: "",
};

/** DealPatch subset the board/P3.9 screens may send (extra=forbid upstream). */
export type DealMovePatch = {
  stage_id?: string;
  status?: DealStatus;
  lost_reason?: string;
};

export type DealCreateInput = {
  title: string;
  value?: string;
  pipeline_id: string;
  stage_id: string;
  owner_id?: string | null;
  contact_id?: string | null;
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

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

export async function listDeals(
  params: DealListParams = {},
): Promise<ApiResult<DealListPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/deals", {
      params: { query: { ...params } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * GET /deals/{deal_id} — single-deal fetch for Today's contact/deal
 * resolution chain (P3.10): deal-linked tasks carry only deal_id, and the
 * contact (name/phone for the Call/WhatsApp chips) hangs off the deal.
 */
export async function getDeal(dealId: string): Promise<ApiResult<Deal>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/deals/{deal_id}", {
      params: { path: { deal_id: dealId } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** deals_service._deal_dict subset the ?deal= prefill of /app/dues/new reads
 * (P3.9's won-sheet destination; P3.12 sweep-leftover moved from dues.ts). */
export type DealPrefill = {
  id: string;
  title: string;
  value: string;
  status: string;
  contact_id: string | null;
};

/** GET /deals/{deal_id} — ONLY the ?deal= prefill for /app/dues/new. */
export async function getDealForPrefill(
  dealId: string,
): Promise<ApiResult<DealPrefill>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/deals/{deal_id}", {
      params: { path: { deal_id: dealId } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** PATCH /deals/{deal_id} — body carries only the intended keys (extra=forbid). */
export async function updateDeal(
  dealId: string,
  patch: DealMovePatch,
): Promise<ApiResult<Deal>> {
  const body: Record<string, string> = {};
  if (patch.stage_id !== undefined) body.stage_id = patch.stage_id;
  if (patch.status !== undefined) body.status = patch.status;
  if (patch.lost_reason !== undefined) body.lost_reason = patch.lost_reason;
  try {
    const { data, error, response } = await api.PATCH(
      "/api/v1/deals/{deal_id}",
      { params: { path: { deal_id: dealId } }, body: body as never },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function createDeal(
  input: DealCreateInput,
): Promise<ApiResult<Deal>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/deals", {
      body: {
        title: input.title,
        value: input.value ?? "0.00",
        pipeline_id: input.pipeline_id,
        stage_id: input.stage_id,
        owner_id: input.owner_id ?? null,
        contact_id: input.contact_id ?? null,
        source: null,
        expected_close_at: null,
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
