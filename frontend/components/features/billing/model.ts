import type {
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

/** Card highlight input: the subscription's effective plan, as returned. */
export function isCurrentPlan(planId: string, subscription: Subscription): boolean {
  return planId === subscription.plan;
}
