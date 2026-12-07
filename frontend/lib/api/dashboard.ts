import { api } from "@/lib/api/client";

/**
 * Dashboard contract (FR-801/802, P2.11) over the frozen backend:
 * backend/app/api/v1/dashboard.py + app/services/dashboard_service.py.
 * Codegen types the 200 opaque (Record<string, never> — schema.d.ts), so the
 * response envelope { ok, data | error.code } is asserted here (auth.ts
 * pattern; rule 6: OpenAPI is the contract source).
 *
 * Money law (CLAUDE.md rule 2): kpi money values are fixed-point STRINGS
 * (dues_service.as_money); this module never converts to number and screens
 * render strings only through useFormatters. The Dhaka month boundary and the
 * workspace-tz day end are computed SERVER-side — never re-derived here.
 * Funnel rows arrive ordered by pipeline position then stage position with
 * empty stages retained (LEFT JOIN) — the view-model preserves payload order.
 * 403 = ERR_FORBIDDEN (role below viewer per deals.read); member aggregates
 * legitimately differ (R-P11 assigned deals only) — no client re-derivation.
 */

/** dashboard_service.dashboard().kpis — exact frozen field names. */
export type DashboardKpis = {
  /** Σ open-deal value, fixed-point string. */
  pipeline_open_value: string;
  /** Σ won-deal value with closed_at ≥ Dhaka month start (server-computed). */
  won_this_month: string;
  /** Integer count — my open tasks due before workspace-tz day end. */
  tasks_today: number;
  /** Σ derived balances over non-written-off khata (server-derived). */
  dues_outstanding: string;
};

/** dashboard_service._funnel_row — one stage row, ordered, empties retained. */
export type FunnelRow = {
  stage_id: string;
  pipeline_id: string;
  name: string;
  position: number;
  /** 0–100 (DB CHECK). */
  probability: number;
  deal_count: number;
  total_value: string;
};

export type DashboardData = { kpis: DashboardKpis; funnel: FunnelRow[] };

export type DashboardResult =
  | { ok: true; data: DashboardData }
  | { ok: false; code: string };

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

function decode(response: Response, data: unknown, error: unknown): DashboardResult {
  const envelope = (response.ok ? data : error) as Envelope<DashboardData> | undefined;
  if (envelope?.ok === true) return { ok: true, data: envelope.data };
  if (envelope?.ok === false) return { ok: false, code: envelope.error.code };
  return { ok: false, code: response.status >= 500 ? "ERR_SERVER" : "ERR_HTTP" };
}

export async function getDashboard(): Promise<DashboardResult> {
  try {
    const { data, error, response } = await api.GET("/api/v1/dashboard");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
