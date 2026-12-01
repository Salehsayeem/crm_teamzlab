import { formatMoney, type Locale, type Numerals } from "@/lib/format";
import type { TimelineItem } from "@/lib/api/contacts";

/**
 * Pure timeline helpers (FR-207 360 timeline) — kept table-testable out of
 * the JSX. The UNION payload is intentionally narrow (wave-A2 carry): money
 * arrives as text and renders via formatMoney only; stage_id/pipeline_id/
 * assignee_id/dues_account_id are bare UUIDs resolved by the screen when the
 * lookups are role-accessible (gaps reported in the completion report).
 */

/**
 * Concatenates cursor pages into one list, deduping by item id (keyset pages
 * do not overlap, but a refetch race must not double-render an event).
 */
export function accumulateTimeline(
  pages: { items: TimelineItem[]; next_cursor: string | null }[],
): TimelineItem[] {
  const seen = new Set<string>();
  const items: TimelineItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

/**
 * Money text for the two money-bearing item types (payment.amount,
 * deal.value — NUMERIC-as-text via formatMoney; negative money is ruled out,
 * the minus-prefix stays as formatMoney's defensive fallback).
 */
export function timelineMoney(
  item: TimelineItem,
  opts: { locale: Locale; numerals?: Numerals },
): string | null {
  if (item.type === "payment") return formatMoney(item.amount, opts);
  if (item.type === "deal") return formatMoney(item.value, opts);
  return null;
}
