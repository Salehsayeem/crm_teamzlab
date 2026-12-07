import { describe, expect, it } from "vitest";
import {
  isCurrentPlan,
  isPaidPlan,
  isPayable,
  usagePercent,
  usageState,
} from "@/components/features/billing/model";
import type { UsageEntry } from "@/lib/api/billing";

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
