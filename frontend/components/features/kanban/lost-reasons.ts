/**
 * FR-306 lost-reason "code select": the backend stores a free-text
 * varchar(40) and keeps no canonical list (verified — model CHECK only
 * requires non-blank when lost), so this is the FRONTEND-defined i18n list
 * of BD-sales reasons proposed for the owner's UX confirmation. We submit
 * stable ASCII slugs as the stored string (locale-independent data);
 * "other" submits the typed custom reason instead. Flagged in the report —
 * not silently treated as backend data.
 */

/** Backend lost_reason is varchar(40). */
export const LOST_REASON_MAX = 40;

export const LOST_REASONS = [
  "price",
  "competitor",
  "budget",
  "postponed",
  "no_response",
  "not_a_fit",
  "other", // submits the typed custom text
] as const;

export type LostReasonValue = (typeof LOST_REASONS)[number];

export function normalizeLostReason(
  reason: string,
  custom: string,
): string | null {
  const trimmed = custom.trim();
  const value =
    reason === "other" ? trimmed.slice(0, LOST_REASON_MAX) : reason || null;
  if (!value) return null;
  return value.slice(0, LOST_REASON_MAX);
}
