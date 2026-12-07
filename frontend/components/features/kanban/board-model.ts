import type { Deal } from "@/lib/api/deals";
import type { Pipeline } from "@/lib/api/directory";

/**
 * Pure board model (P3.9) — table-testable out of the JSX:
 * zone grouping, optimistic zone ops, and hand-rolled windowing
 * (04_TRD §5: "Kanban virtualizes beyond 200 deals" — zero-dependency per
 * the wave ruling; no virtualizer package).
 *
 * The backend has no won/lost stage type (Stage = name/position/probability,
 * verified app/models/pipelines.py), so the board renders the pipeline's
 * stages as columns plus two always-present terminal zones: Won and Lost.
 * A stage drop PATCHes {stage_id}; a Won/Lost zone drop PATCHes {status}
 * (the win/lose lever the API actually exposes).
 */

export const WON_ZONE = "won";
export const LOST_ZONE = "lost";

export type ZoneKind = "stage" | "won" | "lost";

export type Zone = {
  key: string; // stage id | WON_ZONE | LOST_ZONE
  kind: ZoneKind;
  /** Stage name is editable data (FR-301) — rendered verbatim in both locales. */
  name: string | null;
  probability: number | null;
  deals: Deal[];
};

/**
 * Groups deals into zones: open → their stage (in server order, created desc),
 * won → the Won zone, lost → the Lost zone. Won/lost zones exist even when
 * empty so they are always reachable as drop targets. An open deal whose
 * stage_id is unknown (stage deleted server-side between fetches) falls into
 * the first zone rather than silently vanishing.
 */
export function buildZones(stages: Pipeline["stages"], deals: Deal[]): Zone[] {
  const buckets = new Map<string, Deal[]>();
  for (const d of deals) {
    const key = d.status === "open" ? d.stage_id : d.status === "won" ? WON_ZONE : LOST_ZONE;
    const list = buckets.get(key);
    if (list) list.push(d);
    else buckets.set(key, [d]);
  }
  const stageZones: Zone[] = stages.map((s) => ({
    key: s.id,
    kind: "stage",
    name: s.name,
    probability: s.probability,
    deals: buckets.get(s.id) ?? [],
  }));
  // Unknown-stage open deals: append to the first zone (kept visible, honest).
  const known = new Set(stages.map((s) => s.id));
  for (const d of deals) {
    if (d.status === "open" && !known.has(d.stage_id)) stageZones[0]?.deals.push(d);
  }
  return [
    ...stageZones,
    { key: WON_ZONE, kind: "won", name: null, probability: null, deals: buckets.get(WON_ZONE) ?? [] },
    { key: LOST_ZONE, kind: "lost", name: null, probability: null, deals: buckets.get(LOST_ZONE) ?? [] },
  ];
}

/** Optimistic stage/zone move: returns new zones, or null when it is a noop. */
export function moveDeal(zones: Zone[], dealId: string, targetKey: string): Zone[] | null {
  const from = zones.find((z) => z.deals.some((d) => d.id === dealId));
  if (!from || from.key === targetKey) return null;
  const deal = from.deals.find((d) => d.id === dealId);
  if (!deal) return null;
  return zones.map((zone) => {
    if (zone.key === from.key) {
      return { ...zone, deals: zone.deals.filter((d) => d.id !== dealId) };
    }
    if (zone.key === targetKey) {
      return { ...zone, deals: [...zone.deals, deal] };
    }
    return zone;
  });
}

/** Re-buckets a committed deal by the SERVER truth (status + stage). */
export function replaceDeal(zones: Zone[], deal: Deal): Zone[] {
  const without = zones.map((z) => ({ ...z, deals: z.deals.filter((d) => d.id !== deal.id) }));
  const key =
    deal.status === "open"
      ? deal.stage_id
      : deal.status === "won"
        ? WON_ZONE
        : LOST_ZONE;
  const target = without.find((z) => z.key === key) ?? without[0];
  return without.map((z) => (z.key === target.key ? { ...z, deals: [...z.deals, deal] } : z));
}

/* ------------------------------------------------------------- windowing */

/** 04_TRD §5: the board virtualizes beyond 200 deals (client-side). */
export const VIRTUALIZE_THRESHOLD = 200;

/** Fixed card slot height (76px card + 8px gap) so window math is pure px. */
export const CARD_STRIDE = 84;

/**
 * Hand-rolled window slice for a scrolled column: [start, end) clamped to
 * the item count, with `overscan` slots rendered beyond the viewport on both
 * sides. Engages per column when the board total exceeds the threshold.
 */
export function windowBounds(
  scrollTop: number,
  viewportH: number,
  count: number,
  stride = CARD_STRIDE,
  overscan = 6,
): { start: number; end: number } {
  if (count <= 0 || viewportH <= 0) return { start: 0, end: 0 };
  const first = Math.floor(scrollTop / stride);
  const slots = Math.ceil(viewportH / stride);
  const start = Math.min(Math.max(0, first - overscan), count);
  const end = Math.min(count, first + slots + overscan);
  return { start, end };
}

/* ------------------------------------------------------------ validation */

/**
 * Filter-bar money (min/max): a plain non-negative decimal with ≤2 fraction
 * digits, trimmed. Returns the cleaned string or null (invalid/empty) —
 * the bar never converts money to a float.
 */
export function validMoneyInput(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  return /^(?:\d+)(?:\.\d{1,2})?$/.test(s) ? s : null;
}
