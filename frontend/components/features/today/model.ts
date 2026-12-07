import type { TodayItem } from "@/lib/api/activities";
import { normalizeTarget } from "@/lib/validation";

/**
 * Today screen model (P3.10, FR-401/402): pure helpers over the backend
 * today payload. THE ORDERING RULE (02_AppFlow §2 / P2.10 contract): the
 * server returns ONE array ordered `(due_at < now), due_at ASC` with a
 * per-row `overdue` flag — sections split on the FLAG, positional order is
 * preserved verbatim; the client never recomputes the today boundary (it is
 * locked to Asia/Dhaka server-side) and never re-sorts.
 */

export type TodaySections = { overdue: TodayItem[]; dueToday: TodayItem[] };

export function splitSections(items: TodayItem[]): TodaySections {
  const overdue: TodayItem[] = [];
  const dueToday: TodayItem[] = [];
  for (const item of items) (item.overdue ? overdue : dueToday).push(item);
  return { overdue, dueToday };
}

/**
 * Affordance mirror (kanban/contacts precedent): role → chip visibility ONLY;
 * enforcement stays server-side. Today's route is read-gated
 * (contacts.read OR deals.read — every role passes), but Done/undo/call-log
 * write behind contacts.write OR deals.write, which viewer lacks — its chips
 * disable up-front with a reason instead of tap→403 (a stale-role 403 still
 * lands as the §4 mapped toast).
 */
export type TodayAffordances = { canRead: boolean; canWrite: boolean };

export function todayAffordancesFor(role: string | null): TodayAffordances {
  const canRead = role === "owner" || role === "admin" || role === "member" || role === "viewer";
  const canWrite = role === "owner" || role === "admin" || role === "member";
  return { canRead, canWrite };
}

/**
 * UNDOCUMENTED link patterns, proposed (not doc authority — reported):
 * WhatsApp → https://wa.me/<primary_phone as E.164 digits, no +> (no
 * pre-filled text — docs define none), new tab; Call → tel:<E.164>. Numbers
 * normalize through lib/validation (BD locked v1); anything non-normalizable
 * renders the chips disabled with a reason, never a dead link.
 */
export function waMeHref(phone: string): string | null {
  const target = normalizeTarget(phone);
  return target.ok && target.kind === "phone"
    ? `https://wa.me/${target.target.slice(1)}`
    : null;
}

export function telHref(phone: string): string | null {
  const target = normalizeTarget(phone);
  return target.ok && target.kind === "phone" ? `tel:${target.target}` : null;
}

/**
 * Due-time rendering: Intl with timeZone "Asia/Dhaka" — the same boundary the
 * backend locks, never hand-formatted digits, no numerals-toggle involvement
 * (dates follow the locale, per lib/format.ts's P3.3 contract). Overdue rows
 * add day+month because they can be days back.
 */
export function formatDueTime(iso: string, locale: "bn" | "en", overdue: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    ...(overdue ? { day: "numeric", month: "short" } : {}),
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Dhaka",
  }).format(date);
}

/**
 * Call-log outcome quick-picks (FR-404): STABLE TOKENS stored verbatim in
 * ActivityIn.outcome (backend keeps it a free ≤40 string), rendered localized
 * via today.outcomes.<token>; unknown stored tokens render raw, never lost.
 */
export const CALL_OUTCOMES = [
  "interested",
  "callback",
  "no_answer",
  "not_interested",
  "wrong_number",
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** Duration quick-picks in seconds — a preset is one tap, typing is none. */
export const CALL_DURATIONS_SEC = [60, 180, 300, 600, 1800] as const;
