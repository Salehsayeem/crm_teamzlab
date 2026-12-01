import { describe, expect, it } from "vitest";
import { formatDateTime, formatMoney } from "@/lib/format";
import { accumulateTimeline, timelineMoney } from "@/components/features/contacts/timeline-model";
import type { TimelineItem } from "@/lib/api/contacts";

const item = (overrides: Partial<TimelineItem> & { id: string }): TimelineItem =>
  ({
    event_at: "2026-12-01T10:00:00Z",
    ...overrides,
  }) as TimelineItem;

describe("accumulateTimeline (cursor pages, FR-207)", () => {
  it("concatenates pages in order", () => {
    const pages = [
      { items: [item({ id: "a", type: "deal" }), item({ id: "b", type: "payment" })], next_cursor: "c" },
      { items: [item({ id: "c", type: "message" })], next_cursor: null },
    ];
    expect(accumulateTimeline(pages).map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("dedupes by id across a refetch race (keyset pages must not double-render)", () => {
    const pages = [
      { items: [item({ id: "a", type: "deal" })], next_cursor: "c" },
      { items: [item({ id: "a", type: "deal" }), item({ id: "b", type: "payment" })], next_cursor: null },
    ];
    expect(accumulateTimeline(pages).map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("empty pages -> empty list", () => {
    expect(accumulateTimeline([])).toEqual([]);
  });
});

describe("timeline money renders through formatMoney only (rule 4 table)", () => {
  const cases: {
    name: string;
    item: TimelineItem;
    opts: { locale: "bn" | "en"; numerals?: "bengali" | "latin" };
    expected: string | null;
  }[] = [
    {
      name: "payment en latin",
      item: item({ id: "p1", type: "payment", amount: "1250000.50", method: "bkash" }),
      opts: { locale: "en", numerals: "latin" },
      expected: "৳12,50,000.50",
    },
    {
      name: "payment bn bengali digits",
      item: item({ id: "p2", type: "payment", amount: "1250.00", method: "cash" }),
      opts: { locale: "bn", numerals: "bengali" },
      expected: "৳১,২৫০.০০",
    },
    {
      name: "deal value en",
      item: item({ id: "d1", type: "deal", value: "90000", status: "open" }),
      opts: { locale: "en", numerals: "latin" },
      expected: "৳90,000.00",
    },
    {
      name: "defensive minus (ruled out upstream, fallback stays)",
      item: item({ id: "d2", type: "deal", value: "-500", status: "lost" }),
      opts: { locale: "en", numerals: "latin" },
      expected: "-৳500.00",
    },
    {
      name: "activity carries no money",
      item: item({ id: "a1", type: "activity", subject: "Follow up", activity_type: "task" }),
      opts: { locale: "en" },
      expected: null,
    },
    {
      name: "message carries no money",
      item: item({ id: "m1", type: "message", body: "hi", direction: "in", status: "received" }),
      opts: { locale: "bn" },
      expected: null,
    },
  ];
  it.each(cases)("$name", ({ item: i, opts, expected }) => {
    expect(timelineMoney(i, opts)).toBe(expected);
  });

  it("raw formatMoney still backs the table (regression guard)", () => {
    expect(formatMoney("10", { locale: "en", numerals: "latin" })).toBe("৳10.00");
  });
});

describe("formatDateTime (dates are not money — Intl, locale-driven)", () => {
  it("renders en-GB and bn-BD via Intl; passthrough on garbage", () => {
    const en = formatDateTime("2026-12-01T10:00:00Z", "en");
    expect(en).toMatch(/Dec/);
    const bn = formatDateTime("2026-12-01T10:00:00Z", "bn");
    expect(bn).not.toEqual(en);
    expect(formatDateTime("not-a-date", "en")).toBe("not-a-date");
  });
});
