import { describe, expect, it } from "vitest";
import {
  LOST_ZONE,
  WON_ZONE,
  buildZones,
  type Zone,
} from "@/components/features/kanban/board-model";
import {
  initialMoveState,
  reduceMove,
  type MoveState,
} from "@/components/features/kanban/move-machine";
import type { Deal } from "@/lib/api/deals";

/**
 * P3.9 optimistic-move state machine (02_AppFlow §3 Kanban drag contract):
 * table-driven per CLAUDE.md rule 8 — move/commit, revert-on-error, stale 409,
 * idempotent same-stage noop, lost-without-reason guard, won→sheet trigger
 * incl. closed_at, cancel-revert, retry.
 */

const STAGES = [
  { id: "s1", name: "New Lead", position: 1, probability: 10 },
  { id: "s2", name: "Contacted", position: 2, probability: 30 },
];

let seq = 0;
const deal = (over: Partial<Deal> = {}): Deal => ({
  id: `d${++seq}`,
  tenant_id: "t",
  title: `Deal ${seq}`,
  value: "150000.00",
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

const zonesOf = (...deals: Deal[]): Zone[] => buildZones(STAGES, deals);
const cards = (state: MoveState, key: string): Deal[] =>
  state.zones.find((z) => z.key === key)?.deals ?? [];

const start = (...deals: Deal[]): MoveState => initialMoveState(zonesOf(...deals));

describe("stage move: optimistic apply → commit", () => {
  it("applies the move optimistically and arms the PATCH {stage_id} immediately", () => {
    const a = deal();
    const b = deal({ stage_id: "s2" });
    const s = reduceMove(start(a, b), { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    expect(cards(s, "s1")).toHaveLength(0);
    expect(cards(s, "s2").map((d) => d.id)).toEqual([b.id, a.id]);
    expect(s.pending?.patch).toEqual({ stage_id: "s2" });
    expect(s.pending?.sent).toBe(true);
    expect(s.overlay).toBeNull();
  });

  it("COMMITTED replaces the card with server truth (keeps server closed_at/updated_at)", () => {
    const a = deal();
    const s1 = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    const server = { ...a, stage_id: "s2", updated_at: "2026-12-02T09:00:00Z" };
    const s2 = reduceMove(s1, { type: "COMMITTED", deal: server });
    expect(cards(s2, "s2")[0]).toEqual(server);
    expect(s2.pending).toBeNull();
  });
});

describe("revert on error (02_AppFlow §3 step 3)", () => {
  it("FORBIDDEN reverts the card and leaves a persistent mapped toast + intent", () => {
    const a = deal();
    const before = start(a);
    const s1 = reduceMove(before, { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    const s2 = reduceMove(s1, { type: "FAILED", code: "ERR_FORBIDDEN" });
    expect(s2.zones).toEqual(before.zones);
    expect(s2.pending).toBeNull();
    expect(s2.toast?.code).toBe("ERR_FORBIDDEN");
    expect(s2.toast?.intent.patch).toEqual({ stage_id: "s2" });
  });

  it("stale closed-elsewhere conflict (409 ERR_INVALID_TRANSITION) reverts the same way", () => {
    const a = deal();
    const before = start(a);
    const s1 = reduceMove(before, { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    const s2 = reduceMove(s1, { type: "FAILED", code: "ERR_INVALID_TRANSITION" });
    expect(s2.zones).toEqual(before.zones);
    expect(s2.toast?.code).toBe("ERR_INVALID_TRANSITION");
  });

  it("RETRY re-applies the optimistic move and re-arms a fresh pending op", () => {
    const a = deal();
    const s0 = start(a);
    const failed = reduceMove(
      reduceMove(s0, { type: "DROPPED", dealId: a.id, targetKey: "s2" }),
      { type: "FAILED", code: "ERR_NETWORK" },
    );
    const retried = reduceMove(failed, { type: "RETRY" });
    expect(cards(retried, "s2").map((d) => d.id)).toEqual([a.id]);
    expect(retried.pending?.patch).toEqual({ stage_id: "s2" });
    expect(retried.pending?.sent).toBe(true);
    expect(retried.toast).toBeNull();
  });

  it("DISMISS_TOAST clears the persistent toast", () => {
    const a = deal();
    const s = reduceMove(
      reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: "s2" }),
      { type: "FAILED", code: "ERR_NETWORK" },
    );
    expect(reduceMove(s, { type: "DISMISS_TOAST" }).toast).toBeNull();
  });
});

describe("idempotent same-stage drop (P2.8 carry)", () => {
  it("noop: no pending, no overlay, zones untouched", () => {
    const a = deal({ stage_id: "s2" });
    const s = start(a);
    const next = reduceMove(s, { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    expect(next).toBe(s);
    expect(next.pending).toBeNull();
  });
});

describe("guards", () => {
  it("ignores drops on closed cards (they are terminal server-side)", () => {
    const a = deal({ status: "won" });
    const s = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    expect(s.pending).toBeNull();
    expect(s.overlay).toBeNull();
  });

  it("ignores a second drop while a move is in flight", () => {
    const a = deal();
    const b = deal();
    const once = reduceMove(start(a, b), { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    const twice = reduceMove(once, { type: "DROPPED", dealId: b.id, targetKey: "s2" });
    expect(twice).toBe(once);
  });

  it("SYNC adopts refetched zones only while idle", () => {
    const a = deal();
    const busy = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: "s2" });
    const server = zonesOf(deal({ id: a.id, title: "Renamed" }));
    expect(reduceMove(busy, { type: "SYNC", zones: server }).zones).toBe(busy.zones);
    const idle = initialMoveState(zonesOf(a));
    expect(reduceMove(idle, { type: "SYNC", zones: server }).zones).toBe(server);
  });
});

describe("won drop → confirm sheet (FR-307)", () => {
  it("optimistically parks the card in the won zone but does NOT send until confirmed", () => {
    const a = deal();
    const s = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: WON_ZONE });
    expect(cards(s, WON_ZONE).map((d) => d.id)).toEqual([a.id]);
    expect(s.overlay?.kind).toBe("won");
    expect(s.pending?.patch).toEqual({ status: "won" });
    expect(s.pending?.sent).toBe(false);
  });

  it("CONFIRM_WON sends; COMMITTED surfaces server closed_at via lastWon", () => {
    const a = deal();
    const s1 = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: WON_ZONE });
    const s2 = reduceMove(s1, { type: "CONFIRM_WON" });
    expect(s2.pending?.sent).toBe(true);
    expect(s2.overlay).toBeNull();
    const won = { ...a, status: "won" as const, closed_at: "2026-12-02T08:00:00Z" };
    const s3 = reduceMove(s2, { type: "COMMITTED", deal: won });
    expect(s3.lastWon).toEqual({ dealId: a.id, closed_at: "2026-12-02T08:00:00Z" });
    expect(cards(s3, WON_ZONE)[0]?.closed_at).toBe("2026-12-02T08:00:00Z");
  });

  it("cancel (Esc/backdrop) reverts the card and clears the sheet", () => {
    const a = deal();
    const before = start(a);
    const s1 = reduceMove(before, { type: "DROPPED", dealId: a.id, targetKey: WON_ZONE });
    const s2 = reduceMove(s1, { type: "CANCEL_OVERLAY" });
    expect(s2.overlay).toBeNull();
    expect(s2.pending).toBeNull();
    expect(s2.zones).toEqual(before.zones);
  });
});

describe("lost drop → required reason (FR-306)", () => {
  it("parks in the lost zone and refuses a blank reason (guard, nothing sent)", () => {
    const a = deal();
    const s1 = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: LOST_ZONE });
    expect(cards(s1, LOST_ZONE).map((d) => d.id)).toEqual([a.id]);
    expect(s1.overlay?.kind).toBe("lost");
    expect(s1.pending?.sent).toBe(false);
    const blank = reduceMove(s1, { type: "SUBMIT_LOST" });
    expect(blank.overlay?.kind).toBe("lost");
    expect(blank.pending?.sent).toBe(false);
    expect(blank.zones).toBe(s1.zones);
  });

  it("SUBMIT_LOST with a reason sends {status:'lost', lost_reason} and closes the dialog", () => {
    const a = deal();
    const s1 = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: LOST_ZONE });
    const s2 = reduceMove(s1, { type: "SET_REASON", reason: "price", custom: "" });
    const s3 = reduceMove(s2, { type: "SUBMIT_LOST" });
    expect(s3.pending?.patch).toEqual({ status: "lost", lost_reason: "price" });
    expect(s3.pending?.sent).toBe(true);
    expect(s3.overlay).toBeNull();
  });

  it("whitespace-only custom text stays guarded; 'other' uses the custom text; 40 chars max", () => {
    const a = deal();
    const s1 = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: LOST_ZONE });
    const ws = reduceMove(s1, { type: "SET_REASON", reason: "other", custom: "   " });
    expect(reduceMove(ws, { type: "SUBMIT_LOST" }).pending?.sent).toBe(false);

    const other = reduceMove(s1, { type: "SET_REASON", reason: "other", custom: "  বাসায় চলে গেছে  " });
    const sent = reduceMove(other, { type: "SUBMIT_LOST" });
    expect(sent.pending?.patch).toEqual({ status: "lost", lost_reason: "বাসায় চলে গেছে" });

    const long = reduceMove(s1, { type: "SET_REASON", reason: "other", custom: "x".repeat(60) });
    const trimmed = reduceMove(long, { type: "SUBMIT_LOST" });
    expect((trimmed.pending?.patch as { lost_reason: string }).lost_reason).toHaveLength(40);
  });

  it("backdrop/Esc cancel reverts the card (02_AppFlow §3)", () => {
    const a = deal();
    const before = start(a);
    const s1 = reduceMove(before, { type: "DROPPED", dealId: a.id, targetKey: LOST_ZONE });
    const s2 = reduceMove(s1, { type: "CANCEL_OVERLAY" });
    expect(s2.zones).toEqual(before.zones);
    expect(s2.overlay).toBeNull();
  });
});

describe("lost failure RETRY (review I1 — the lost patch must survive into the toast)", () => {
  it("SUBMIT_LOST carries the effective patch into the intent; FAILED stores it; RETRY re-arms and resends", () => {
    const a = deal();
    const dropped = reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: LOST_ZONE });
    const reasoned = reduceMove(dropped, { type: "SET_REASON", reason: "price", custom: "" });
    const submitted = reduceMove(reasoned, { type: "SUBMIT_LOST" });
    expect(submitted.pending?.patch).toEqual({ status: "lost", lost_reason: "price" });
    const failed = reduceMove(submitted, { type: "FAILED", code: "ERR_NETWORK" });
    // The toast carries the EFFECTIVE patch (not the patch:null from DROPPED).
    expect(failed.toast?.intent.patch).toEqual({ status: "lost", lost_reason: "price" });
    expect(cards(failed, "s1").map((d) => d.id)).toEqual([a.id]); // revert parked the card back
    expect(cards(failed, LOST_ZONE)).toHaveLength(0);
    const retried = reduceMove(failed, { type: "RETRY" });
    expect(retried.pending?.patch).toEqual({ status: "lost", lost_reason: "price" });
    expect(retried.pending?.sent).toBe(true);
    expect(cards(retried, LOST_ZONE).map((d) => d.id)).toEqual([a.id]);
    expect(retried.toast).toBeNull();
  });

  it("RETRY keeps the persistent toast when it cannot act (no silent dismiss)", () => {
    const a = deal();
    const failed = reduceMove(
      reduceMove(start(a), { type: "DROPPED", dealId: a.id, targetKey: "s2" }),
      { type: "FAILED", code: "ERR_NETWORK" },
    );
    // Force the (today unreachable) null-patch toast: RETRY must keep the
    // toast rather than silently dismissing it (review I1's breach class).
    const poisoned = { ...failed, toast: failed.toast ? { ...failed.toast, intent: { ...failed.toast.intent, patch: null } } : null };
    const retried = reduceMove(poisoned, { type: "RETRY" });
    expect(retried.toast).not.toBeNull();
    expect(retried.pending).toBeNull();
  });
});
