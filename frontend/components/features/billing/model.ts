import type {
  ApiResult,
  Invoice,
  InvoiceStatus,
  PaidPlan,
  Subscription,
  UsageEntry,
} from "@/lib/api/billing";

/**
 * Pure billing display/state model (P3.15) — kept out of the component so the
 * boundary states (03_UI_Spec §4; brief test targets) are table-testable
 * without a renderer. Rendering never computes beyond these helpers: limits
 * and predictions stay server-side (brief: render as returned).
 */

/** 03_UI_Spec §4 usage rows: unlimited / at-cap / under, from the payload only. */
export type UsageState = "unlimited" | "at-cap" | "under";

export function usageState(entry: UsageEntry): UsageState {
  if (entry.limit === null) return "unlimited";
  return entry.used >= entry.limit ? "at-cap" : "under";
}

/** Bar fill percent for a capped row — trivial display arithmetic, clamped. */
export function usagePercent(entry: UsageEntry): number | null {
  if (entry.limit === null || entry.limit <= 0) return null;
  return Math.min(100, Math.round((entry.used / entry.limit) * 100));
}

/**
 * Backend PAIDABLE_STATUSES (billing_service): pending|failed can be marked
 * paid; paid/refunded cannot (refunded never resurrects). Drives whether the
 * Mark-paid action renders; the backend 409 stays the authority.
 */
export function isPayable(status: InvoiceStatus): boolean {
  return status === "pending" || status === "failed";
}

/** Narrow a plan-card id to the CheckoutIn/ManualInvoiceIn union (no "free"). */
export function isPaidPlan(id: string): id is PaidPlan {
  return id === "starter" || id === "pro" || id === "business";
}

/**
 * Per-row mark-paid error state (I2): the pure decision unit behind the
 * invoice row render. The handler maps the API outcome through
 * `markPaidOutcome`; each row asks `markErrorForRow` whether THIS row shows
 * the banner. `retryable` is always false — re-marking a settled invoice
 * would just 409 again (§5: Retry only where safe).
 */
export type MarkError = { id: string; code: string; retryable: false };

/** API outcome → row-error state: every !ok code surfaces, ok clears it. */
export function markPaidOutcome(
  invoiceId: string,
  result: ApiResult<Invoice>,
): MarkError | null {
  return result.ok ? null : { id: invoiceId, code: result.code, retryable: false };
}

/** Render condition: the banner shows only on the row that owns the error. */
export function markErrorForRow(
  markError: MarkError | null,
  invoiceId: string,
): MarkError | null {
  return markError !== null && markError.id === invoiceId ? markError : null;
}

/** Card highlight input: the subscription's effective plan, as returned. */
export function isCurrentPlan(planId: string, subscription: Subscription): boolean {
  return planId === subscription.plan;
}
