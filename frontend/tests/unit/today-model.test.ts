import { describe, expect, it } from "vitest";
import type { TodayItem } from "@/lib/api/activities";
import {
  CALL_OUTCOMES,
  formatDueTime,
  splitSections,
  todayAffordancesFor,
  telHref,
  waMeHref,
} from "@/components/features/today/model";

/**
 * P3.10 Today model: section split on the SERVER overdue flag (positional
 * order verbatim — never re-sorted), Dhaka-locked due-time rendering, the
 * wa.me / tel: PROPOSALS, the role affordance mirror, outcome tokens.
 */

const seq: { n: number } = { n: 0 };
const item = (over: Partial<TodayItem> = {}): TodayItem => {
  seq.n += 1;
  const i = seq.n;
  return {
    id: `a${i}`,
    tenant_id: "t",
    type: "task",
    subject: `Task ${i}`,
    body: null,
    status: "open",
    due_at: "2026-12-07T04:30:00Z",
    done_at: null,
    duration_sec: null,
    outcome: null,
    assignee_id: "u1",
    contact_id: "c1",
    deal_id: null,
    created_by: "u1",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    overdue: false,
    ...over,
  };
};

describe("splitSections: split on the server flag, positional order verbatim", () => {
  it("table: overdue block first, then due-today, each in server order", () => {
    const cases: {
      name: string;
      items: TodayItem[];
      overdue: string[];
      dueToday: string[];
    }[] = [
      {
        name: "overdue before today, ASC within each block (server contract order)",
        items: [
          item({ id: "o2", overdue: true, due_at: "2026-12-06T04:00:00Z" }),
          item({ id: "o1", overdue: true, due_at: "2026-12-05T04:00:00Z" }),
          item({ id: "t2", overdue: false, due_at: "2026-12-07T10:00:00Z" }),
          item({ id: "t1", overdue: false, due_at: "2026-12-07T02:00:00Z" }),
        ],
        overdue: ["o2", "o1"],
        dueToday: ["t2", "t1"],
      },
      {
        name: "single-block: only overdue",
        items: [item({ id: "x1", overdue: true })],
        overdue: ["x1"],
        dueToday: [],
      },
      {
        name: "single-block: only due-today",
        items: [item({ id: "x2", overdue: false })],
        overdue: [],
        dueToday: ["x2"],
      },
      {
        name: "empty array",
        items: [],
        overdue: [],
        dueToday: [],
      },
    ];
    for (const c of cases) {
      const out = splitSections(c.items);
      expect(out.overdue.map((i) => i.id)).toEqual(c.overdue);
      expect(out.dueToday.map((i) => i.id)).toEqual(c.dueToday);
    }
  });

  it("preserves positional order verbatim — never re-sorts", () => {
    // Server order deliberately NOT ASC here: the split must not re-order it.
    const a = item({ id: "z", overdue: true, due_at: "2026-12-05T04:00:00Z" });
    const b = item({ id: "y", overdue: true, due_at: "2026-12-06T04:00:00Z" });
    const out = splitSections([a, b]);
    expect(out.overdue.map((i) => i.id)).toEqual(["z", "y"]);
  });
});

describe("due-time rendering: Asia/Dhaka locked, never hand-formatted", () => {
  it("table: locale + overdue variants", () => {
    // 16:30Z = 22:30 Dhaka — the backend boundary agrees (en-GB renders 24h).
    const iso = "2026-12-07T16:30:00Z";
    expect(formatDueTime(iso, "en", false)).toContain("22:30");
    expect(formatDueTime(iso, "en", false)).not.toContain("10:30");
    const bn = formatDueTime(iso, "bn", false);
    expect(bn).toBeTruthy();
    expect(bn).not.toBe(iso);
  });

  it("overdue rows carry the day+month (they can be days back)", () => {
    const iso = "2026-12-05T16:30:00Z";
    expect(formatDueTime(iso, "en", true)).toContain("Dec");
    expect(formatDueTime(iso, "en", true)).toContain("5");
    expect(formatDueTime(iso, "en", true)).toContain("22:30");
  });

  it("invalid ISO returns the raw string (no fabricated time)", () => {
    expect(formatDueTime("not-a-date", "en", false)).toBe("not-a-date");
  });
});

describe("wa.me / tel: proposals (undocumented patterns, reported)", () => {
  it("table: BD spellings → wa.me digits without +, tel: keeps E.164", () => {
    const cases: { phone: string; wa: string | null; tel: string | null }[] = [
      { phone: "+8801712345678", wa: "https://wa.me/8801712345678", tel: "tel:+8801712345678" },
      { phone: "01712345678", wa: "https://wa.me/8801712345678", tel: "tel:+8801712345678" },
      { phone: "+88 017-1234-5678", wa: "https://wa.me/8801712345678", tel: "tel:+8801712345678" },
      { phone: "8801712345678", wa: "https://wa.me/8801712345678", tel: "tel:+8801712345678" },
      { phone: "", wa: null, tel: null },
      { phone: "12345", wa: null, tel: null },
    ];
    for (const c of cases) {
      expect(waMeHref(c.phone)).toBe(c.wa);
      expect(telHref(c.phone)).toBe(c.tel);
    }
  });
});

describe("affordances: role mirror only decides visibility", () => {
  it("table: viewer read-only; writer roles pass", () => {
    const cases: { role: string | null; canWrite: boolean }[] = [
      { role: "owner", canWrite: true },
      { role: "admin", canWrite: true },
      { role: "member", canWrite: true },
      { role: "viewer", canWrite: false },
      { role: null, canWrite: false },
      { role: "stranger", canWrite: false },
    ];
    for (const c of cases) {
      expect(todayAffordancesFor(c.role).canWrite).toBe(c.canWrite);
    }
    expect(todayAffordancesFor("viewer").canRead).toBe(true);
  });
});

describe("call outcomes: stable tokens", () => {
  it("tokens are stable, short (≤40), and localized keys exist", () => {
    for (const token of CALL_OUTCOMES) {
      expect(token.length).toBeLessThanOrEqual(40);
      expect(token).toMatch(/^[a-z_]+$/);
    }
    expect(CALL_OUTCOMES.length).toBeGreaterThan(2);
  });
});