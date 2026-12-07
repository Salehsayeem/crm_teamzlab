import { describe, expect, it } from "vitest";
import {
  LOST_ZONE,
  VIRTUALIZE_THRESHOLD,
  WON_ZONE,
  buildZones,
  moveDeal,
  replaceDeal,
  validMoneyInput,
  windowBounds,
  type Zone,
} from "@/components/features/kanban/board-model";
import { buildDuesHandoff } from "@/components/features/kanban/dues-handoff";
import { normalizeLostReason } from "@/components/features/kanban/lost-reasons";
import { kanbanAffordancesFor } from "@/components/features/kanban/affordances";
import type { Deal } from "@/lib/api/deals";
import type { Pipeline } from "@/lib/api/directory";

/**
 * P3.9 pure board model: zone grouping (open→stage, won→won zone, lost→lost
 * zone), hand-rolled windowing (04_TRD §5: virtualize beyond 200 — zero-dep),
 * dues handoff payload builder (string money, contact guard), FR-306 lost
 * reason normalization, and the kanban affordance mirror (FR-901, visibility
 * only — enforcement stays server-side).
 */

const STAGES: Pipeline["stages"] = [
  { id: "s1", name: "New Lead", position: 1, probability: 10 },
  { id: "s2", name: "Contacted", position: 2, probability: 30 },
];

let seq = 0;
const deal = (over: Partial<Deal> = {}): Deal => ({
  id: `d${++seq}`,
  tenant_id: "t",
  title: `Deal ${seq}`,
  value: "250000.00",
  pipeline_id: "p1",
  stage_id: "s1",
  status: "open",
  owner_id: "u1",
  contact_id: null,
  source: null,
  expected_close_at: null,
  closed_at: null,
  lost_reason: null,
  custom: {},
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...over,
});

const cards = (zones: Zone[], key: string) =>
  zones.find((z) => z.key === key)?.deals ?? [];

describe("buildZones (board grouping)", () => {
  it("buckets open deals by stage, won/lost into terminal zones, in order", () => {
    const open1 = deal();
    const open2 = deal({ stage_id: "s2" });
    const won = deal({ status: "won", stage_id: "s2", closed_at: "2026-12-02T00:00:00Z" });
    const lost = deal({ status: "lost", lost_reason: "price" });
    const zones = buildZones(STAGES, [open1, won, open2, lost]);
    expect(zones.map((z) => z.key)).toEqual(["s1", "s2", WON_ZONE, LOST_ZONE]);
    expect(cards(zones, "s1").map((d) => d.id)).toEqual([open1.id]);
    expect(cards(zones, "s2").map((d) => d.id)).toEqual([open2.id]);
    expect(cards(zones, WON_ZONE).map((d) => d.id)).toEqual([won.id]);
    expect(cards(zones, LOST_ZONE).map((d) => d.id)).toEqual([lost.id]);
  });

  it("keeps server order (created desc) inside a zone; falls unknown stages into the first zone", () => {
    const a = deal({ stage_id: "nope" });
    const zones = buildZones(STAGES, [a]);
    expect(cards(zones, "s1").map((d) => d.id)).toEqual([a.id]);
  });

  it("won/lost zones exist even when empty (always-present drop targets)", () => {
    const zones = buildZones(STAGES, []);
    expect(zones.map((z) => z.key)).toEqual(["s1", "s2", WON_ZONE, LOST_ZONE]);
    expect(zones.every((z) => z.deals.length === 0)).toBe(true);
  });
});

describe("optimistic zone ops", () => {
  it("moveDeal relocates the card and appends to the target zone; same zone → null (noop)", () => {
    const a = deal();
    const b = deal({ stage_id: "s2" });
    const zones = buildZones(STAGES, [a, b]);
    const moved = moveDeal(zones, a.id, "s2");
    expect(moved && cards(moved, "s2").map((d) => d.id)).toEqual([b.id, a.id]);
    expect(moveDeal(zones, a.id, "s1")).toBeNull();
    expect(moveDeal(zones, "ghost", "s2")).toBeNull();
  });

  it("replaceDeal re-buckets by the SERVER truth (won with a stale stage_id lands in the won zone)", () => {
    const a = deal();
    const zones = buildZones(STAGES, [a]);
    const committed = replaceDeal(zones, { ...a, status: "won", stage_id: "s2", closed_at: "2026-12-03T00:00:00Z" });
    expect(cards(committed, WON_ZONE)).toHaveLength(1);
    expect(cards(committed, "s2")).toHaveLength(0);
  });
});

describe("windowBounds (hand-rolled windowing, engages beyond 200 deals)", () => {
  const STRIDE = 84; // px per card slot; viewport 840 → 10 slots
  it.each([
    // [scrollTop, viewport, count, expectedStart, expectedEnd]
    [0, 840, 500, 0, 16], // 10 slots + 6 overscan
    [8400, 840, 500, 94, 116], // scrolled: 100 - 6 overscan .. 110 + 6
    [0, 840, 5, 0, 5], // small column: whole list, no phantom rows
    [99999, 840, 20, 20, 20], // past the end: clamped to an empty slice
    [0, 840, 0, 0, 0],
  ])("scrollTop=%i viewport=%i count=%i → [%i, %i]", (top, vh, count, start, end) => {
    expect(windowBounds(top, vh, count, STRIDE, 6)).toEqual({ start, end });
  });

  it("exports the 200-deal threshold from 04_TRD §5", () => {
    expect(VIRTUALIZE_THRESHOLD).toBe(200);
  });
});

describe("buildDuesHandoff (FR-307 preflight for /app/dues/new?deal=)", () => {
  it("carries the money string untouched (never a float) and the deal id", () => {
    const d = deal({ value: "1234567.89", contact_id: "c1" });
    const handoff = buildDuesHandoff(d);
    expect(handoff.total).toBe("1234567.89");
    expect(typeof handoff.total).toBe("string");
    expect(handoff.dealId).toBe(d.id);
    expect(handoff.contactId).toBe("c1");
    expect(handoff.needsContact).toBe(false);
  });

  it("flags the missing contact (DuesCreateIn requires contact_id — P3.12 must collect it)", () => {
    const handoff = buildDuesHandoff(deal({ contact_id: null }));
    expect(handoff.needsContact).toBe(true);
    expect(handoff.contactId).toBeNull();
  });
});

describe("normalizeLostReason (FR-306 — backend varchar(40), blank refused)", () => {
  it.each([
    ["price", "", "price"],
    ["price", "  ignored  ", "price"], // custom text only applies to "other"
    ["other", "  বাসায় চলে গেছে  ", "বাসায় চলে গেছে"],
    ["other", "   ", null],
    ["", "", null],
    ["other", "x".repeat(60), "x".repeat(40)], // clamped to varchar(40)
  ])("(%s, %s) → %s", (reason, custom, expected) => {
    expect(normalizeLostReason(reason, custom)).toBe(expected);
  });
});

describe("validMoneyInput (filter bar min/max)", () => {
  it.each([
    ["", null],
    ["1200", "1200"],
    ["1200.5", "1200.5"],
    ["1200.55", "1200.55"],
    ["1200.555", null], // sub-paisa is not money
    ["1,200", null],
    ["-5", null],
    ["abc", null],
    [" 2500 ", "2500"],
  ])("%s → %s", (input, expected) => {
    expect(validMoneyInput(input)).toBe(expected);
  });
});

describe("kanbanAffordancesFor (visibility mirror over §2 Roles)", () => {
  it.each([
    ["owner", { canRead: true, canWrite: true, canManageDues: true, canManageViews: true, canUseSample: true }],
    ["admin", { canRead: true, canWrite: true, canManageDues: true, canManageViews: true, canUseSample: true }],
    ["member", { canRead: true, canWrite: true, canManageDues: false, canManageViews: true, canUseSample: false }],
    ["viewer", { canRead: true, canWrite: false, canManageDues: false, canManageViews: true, canUseSample: false }],
    [null, { canRead: false, canWrite: false, canManageDues: false, canManageViews: false, canUseSample: false }],
    ["ghost", { canRead: false, canWrite: false, canManageDues: false, canManageViews: false, canUseSample: false }],
  ])("role %s", (role, expected) => {
    expect(kanbanAffordancesFor(role as string | null)).toEqual(expected);
  });
});
