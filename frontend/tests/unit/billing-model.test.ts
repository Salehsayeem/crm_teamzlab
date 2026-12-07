import { describe, expect, it } from "vitest";
import {
  isCurrentPlan,
  isPaidPlan,
  isPayable,
  markErrorForRow,
  markPaidOutcome,
  usagePercent,
  usageState,
} from "@/components/features/billing/model";
import type { ApiResult, Invoice, UsageEntry } from "@/lib/api/billing";

// TABLE-DRIVEN: usage-limit boundary states (03_UI_Spec §4; brief test target).
describe("usageState boundary table", () => {
  const cases: { entry: UsageEntry; want: string }[] = [
    { entry: { used: 0, limit: 250 }, want: "under" },
    { entry: { used: 249, limit: 250 }, want: "under" },
    { entry: { used: 250, limit: 250 }, want: "at-cap" },
    { entry: { used: 300, limit: 250 }, want: "at-cap" }, // TTL lag can overshoot
    { entry: { used: 1, limit: null }, want: "unlimited" },
    { entry: { used: 100000, limit: null }, want: "unlimited" },
  ];
  for (const { entry, want } of cases) {
    it(`${JSON.stringify(entry)} -> ${want}`, () => {
      expect(usageState(entry)).toBe(want);
    });
  }
});

describe("usagePercent (display arithmetic only)", () => {
  it("null limit -> no bar", () => {
    expect(usagePercent({ used: 5, limit: null })).toBeNull();
  });

  it("clamps to 100", () => {
    expect(usagePercent({ used: 300, limit: 250 })).toBe(100);
  });

  it("mid value rounds", () => {
    expect(usagePercent({ used: 125, limit: 250 })).toBe(50);
  });
});

// TABLE-DRIVEN: mark-paid availability = backend PAIDABLE_STATUSES exactly.
describe("isPayable table (PAIDABLE_STATUSES: pending|failed)", () => {
  const cases = [
    { status: "pending", want: true },
    { status: "failed", want: true },
    { status: "paid", want: false },
    { status: "refunded", want: false },
  ] as const;
  for (const { status, want } of cases) {
    it(`${status} -> ${want}`, () => {
      expect(isPayable(status)).toBe(want);
    });
  }
});

describe("isPaidPlan (CheckoutIn union — no free)", () => {
  const cases = [
    { id: "free", want: false },
    { id: "starter", want: true },
    { id: "pro", want: true },
    { id: "business", want: true },
  ] as const;
  for (const { id, want } of cases) {
    it(`${id} -> ${want}`, () => {
      expect(isPaidPlan(id)).toBe(want);
    });
  }
});

describe("isCurrentPlan (highlight from the subscription payload only)", () => {
  const sub = (plan: string) =>
    ({
      plan,
      trial_active: false,
      trial_ends_at: null,
      usage: {},
    }) as never;
  it("matches the effective plan as returned", () => {
    expect(isCurrentPlan("pro", sub("pro"))).toBe(true);
    expect(isCurrentPlan("free", sub("pro"))).toBe(false);
  });
});

// I2: the FR-903/904 double-mark SURFACING decision as pure units the render
// branch consumes — state → error mapping → per-row render condition.
describe("markPaidOutcome table (API outcome → row-error state)", () => {
  const inv: Invoice = {
    id: "inv-1",
    subscription_id: "s1",
    provider: "manual",
    amount: "2499.00",
    status: "pending",
    external_id: null,
    paid_at: null,
    created_at: "2026-12-07T00:00:00Z",
  };
  const ok = (invoice: Invoice): ApiResult<Invoice> => ({ ok: true, data: invoice });
  const fail = (code: string): ApiResult<Invoice> => ({ ok: false, code });

  const cases: { name: string; result: ApiResult<Invoice>; want: MarkErrorOr }[] = [
    { name: "ok clears any stale row error", result: ok(inv), want: null },
    {
      name: "double-mark 409 ERR_CONFLICT surfaces",
      result: fail("ERR_CONFLICT"),
      want: { id: "inv-1", code: "ERR_CONFLICT", retryable: false },
    },
    {
      name: "unknown invoice 404 ERR_NOT_FOUND surfaces",
      result: fail("ERR_NOT_FOUND"),
      want: { id: "inv-1", code: "ERR_NOT_FOUND", retryable: false },
    },
    {
      name: "network error surfaces (no silent no-op)",
      result: fail("ERR_NETWORK"),
      want: { id: "inv-1", code: "ERR_NETWORK", retryable: false },
    },
    {
      name: "5xx ERR_SERVER surfaces",
      result: fail("ERR_SERVER"),
      want: { id: "inv-1", code: "ERR_SERVER", retryable: false },
    },
  ];
  type MarkErrorOr = Awaited<ReturnType<typeof markPaidOutcome>>;

  for (const { name, result, want } of cases) {
    it(name, () => {
      expect(markPaidOutcome("inv-1", result)).toEqual(want);
    });
  }

  it("double-mark sequence: first mark clears, second mark surfaces the 409", () => {
    // FR-903/904 flow: mark paid (ok) → the SAME invoice re-marked (409)
    const first = markPaidOutcome("inv-1", ok({ ...inv, status: "paid" }));
    expect(first).toBeNull();
    const second = markPaidOutcome("inv-1", fail("ERR_CONFLICT"));
    expect(second).toEqual({ id: "inv-1", code: "ERR_CONFLICT", retryable: false });
    // the 409 is the row's banner; it is explicitly NOT retryable
    expect(second?.retryable).toBe(false);
  });
});

describe("markErrorForRow (render condition: banner only on the owning row)", () => {
  const err = (): MarkErrorOr => ({ id: "inv-1", code: "ERR_CONFLICT", retryable: false });
  type MarkErrorOr = ReturnType<typeof markErrorForRow>;

  it("owning row shows the error", () => {
    expect(markErrorForRow(err(), "inv-1")).toEqual(err());
  });
  it("sibling rows stay clean (no cross-row bleed)", () => {
    expect(markErrorForRow(err(), "inv-2")).toBeNull();
  });
  it("no error anywhere when state is clear", () => {
    expect(markErrorForRow(null, "inv-1")).toBeNull();
  });
});
