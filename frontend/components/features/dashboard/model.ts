import type { DashboardData, DashboardKpis, FunnelRow } from "@/lib/api/dashboard";

/**
 * Dashboard view-model (FR-801/802, P3.11) — pure mapping from the frozen
 * payload. The server already orders funnel rows (pipeline position, then
 * stage position) and retains empty stages (LEFT JOIN); this module NEVER
 * re-sorts, never drops zero-count rows, and never touches money beyond
 * passing strings through untouched (CLAUDE.md rule 2: zero client-side
 * derivation, no computed floats).
 */

/** Zero without numeric parsing: money arrives as fixed-point strings. */
export function isZeroMoney(value: string): boolean {
  return /^0+(\.0+)?$/.test(value.trim());
}

/** True when every KPI reads zero (fresh-workspace empty rule, §4). */
export function kpisAllZero(kpis: DashboardKpis): boolean {
  return (
    isZeroMoney(kpis.pipeline_open_value) &&
    isZeroMoney(kpis.won_this_month) &&
    kpis.tasks_today === 0 &&
    isZeroMoney(kpis.dues_outstanding)
  );
}

/** Distinct pipeline_ids in first payload-appearance order (= pipeline position). */
export function pipelineIdList(rows: FunnelRow[]): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    if (!ids.includes(row.pipeline_id)) ids.push(row.pipeline_id);
  }
  return ids;
}

/**
 * Selection: the requested pipeline while it exists in the payload, else the
 * first in payload order (multi-pipeline default = first-by-position).
 */
export function resolveSelectedPipeline(
  rows: FunnelRow[],
  requested: string | null,
): string | null {
  if (requested !== null && rows.some((r) => r.pipeline_id === requested)) {
    return requested;
  }
  return rows[0]?.pipeline_id ?? null;
}

/** Rows of ONE pipeline in payload order — empty stages retained (FR-802). */
export function rowsForPipeline(rows: FunnelRow[], pipelineId: string | null): FunnelRow[] {
  if (pipelineId === null) return [];
  return rows.filter((r) => r.pipeline_id === pipelineId);
}

/**
 * Chart datum: trapezoid width = deal_count; money/probability ride along for
 * the tooltip. fill is the §1 brand CSS var — never raw hex in component code.
 */
export type FunnelDatum = {
  name: string;
  count: number;
  total: string;
  probability: number;
  fill: string;
};

export function funnelChartData(rows: FunnelRow[]): FunnelDatum[] {
  return rows.map((row) => ({
    name: row.name,
    count: row.deal_count,
    total: row.total_value,
    probability: row.probability,
    fill: "var(--brand)",
  }));
}

/** Fresh workspace: every KPI zero AND no deals anywhere in the funnel. */
export function isFreshWorkspace(data: DashboardData): boolean {
  return kpisAllZero(data.kpis) && data.funnel.every((r) => r.deal_count === 0);
}
