import { describe, expect, it } from "vitest";
import type { TodayItem } from "@/lib/api/activities";
import {
  initialDoneState,
  reduceDone,
  type DoneState,
} from "@/components/features/today/done-machine";

/**
 * P3.10 optimistic-done machine (FR-402), the P3.9 move-machine pattern:
 * table-driven per CLAUDE.md rule 8 — apply→confirm, error→revert restoring
 * the EXACT server list (order + membership), 403/409/network branches,
 * double-tap coalescing, retry, SYNC-while-idle/pending.
 */

let seq = 0;
const item = (over: Partial<TodayItem> = {}): TodayItem => {
  seq += 1;
  const n = seq;
  return {
    id: `a${n}`,
    tenant_id: "t",
    type: "task",
    subject: `Task ${n}`,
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

const start = (...items: TodayItem[]): DoneState => initialDoneState(items);
const ids = (s: DoneState) => s.items.map((i) => i.id);

describe("MARK_DONE: apply → confirm", () => {
  it("removes the card optimistically and arms the POST (sent, op-keyed)", () => {
    const a = item();
    const b = item();
    const s = reduceDone(start(a, b), { type: "MARK_DONE", id: a.id });
    expect(ids(s)).toEqual([b.id]);
    expect(s.pending).toEqual({
      id: a.id,
      snapshot: [a.id, b.id].map((id) => [a, b].find((i) => i.id === id)),
      sent: true,
      op: 1,
    });
  });

  it("COMMITTED reconciles: row stays out, pending clears", () => {
    const a = item();
    const b = item();
    const s0 = reduceDone(start(a, b), { type: "MARK_DONE", id: a.id });
    const s1 = reduceDone(s0, { type: "COMMITTED", id: a.id });
    expect(ids(s1)).toEqual([b.id]);
    expect(s1.pending).toBeNull();
  });

  it("double-tap coalesces: second MARK_DONE while in-flight is a noop", () => {
    const a = item();
    const b = item();
    const s0 = reduceDone(start(a, b), { type: "MARK_DONE", id: a.id });
    const s1 = reduceDone(s0, { type: "MARK_DONE", id: b.id });
    expect(ids(s1)).toEqual([b.id]);
    expect(s1.pending?.id).toBe(a.id);
    expect(s1.pending?.op).toBe(1);
  });

  it("noop guards: unknown id, already-done, non-task never arm a POST", () => {
    const a = item();
    const doneRow = item({ id: "zz", status: "done" });
    const call = item({ id: "cc", type: "call", status: "open" });
    const s0 = start(a, doneRow, call);
    expect(reduceDone(s0, { type: "MARK_DONE", id: "missing" })).toBe(s0);
    expect(reduceDone(s0, { type: "MARK_DONE", id: doneRow.id })).toBe(s0);
    expect(reduceDone(s0, { type: "MARK_DONE", id: call.id })).toBe(s0);
  });
});

describe("FAILED: positional revert to the exact server list", () => {
  it("table: 403 / 409 / network all revert membership AND order, toast carries the code", () => {
    const o1 = item({ id: "o1", overdue: true });
    const o2 = item({ id: "o2", overdue: true });
    const t1 = item({ id: "t1", overdue: false });
    const t2 = item({ id: "t2", overdue: false });
    const base = start(o1, o2, t1, t2);
    const cases = [
      { code: "ERR_FORBIDDEN" },
      { code: "ERR_NOT_TASK" },
      { code: "ERR_NETWORK" },
      { code: "ERR_SERVER" },
    ];
    for (const c of cases) {
      const s0 = reduceDone(base, { type: "MARK_DONE", id: o2.id });
      // Optimistic removal landed...
      expect(ids(s0)).toEqual(["o1", "t1", "t2"]);
      const s1 = reduceDone(s0, { type: "FAILED", code: c.code });
      // ...and the revert restores the EXACT server order.
      expect(ids(s1)).toEqual(["o1", "o2", "t1", "t2"]);
      expect(s1.items).toEqual(base.items);
      expect(s1.pending).toBeNull();
      expect(s1.toast).toEqual({ code: c.code, id: "o2" });
    }
  });

  it("FAILED without a pending is a noop", () => {
    const s = start(item());
    expect(reduceDone(s, { type: "FAILED", code: "ERR_FORBIDDEN" })).toBe(s);
  });
});

describe("RETRY: re-apply from the current list", () => {
  it("re-applies with a new op and clears the toast", () => {
    const a = item({ id: "x1" });
    const b = item({ id: "x2" });
    const s0 = reduceDone(start(a, b), { type: "MARK_DONE", id: a.id });
    const s1 = reduceDone(s0, { type: "FAILED", code: "ERR_NETWORK" });
    // FAILED reverts x1 back to its exact position.
    expect(ids(s1)).toEqual(["x1", "x2"]);
    const s2 = reduceDone(s1, { type: "RETRY" });
    expect(ids(s2)).toEqual(["x2"]);
    expect(s2.pending?.id).toBe("x1");
    expect(s2.pending?.op).toBeGreaterThan(s0.pending!.op);
    expect(s2.toast).toBeNull();
  });

  it("drops the toast when the row already left the list (SYNC owns refresh)", () => {
    const a = item({ id: "x1" });
    const s0 = reduceDone(start(a), { type: "MARK_DONE", id: "x1" });
    const s1 = reduceDone(s0, { type: "FAILED", code: "ERR_FORBIDDEN" });
    const s2 = reduceDone(s1, { type: "SYNC", items: [] });
    expect(s2.items).toEqual([]);
    const s3 = reduceDone(s2, { type: "RETRY" });
    expect(s3.toast).toBeNull();
    expect(s3.pending).toBeNull();
  });

  it("RETRY while pending is a noop", () => {
    const a = item();
    const s0 = reduceDone(start(a), { type: "MARK_DONE", id: a.id });
    expect(reduceDone(s0, { type: "RETRY" })).toBe(s0);
  });
});

describe("SYNC: adopt server truth only while idle", () => {
  it("pending blocks adoption; idle adopts verbatim", () => {
    const a = item({ id: "k1" });
    const b = item({ id: "k2" });
    const pending = reduceDone(start(a, b), { type: "MARK_DONE", id: "k1" });
    const fresh = [b];
    expect(reduceDone(pending, { type: "SYNC", items: fresh })).toBe(pending);
    const idle = start(a, b);
    const adopted = reduceDone(idle, { type: "SYNC", items: fresh });
    expect(ids(adopted)).toEqual(["k2"]);
  });

  it("DISMISS_TOAST clears a standing toast only", () => {
    const a = item({ id: "k1" });
    const s0 = reduceDone(start(a), { type: "MARK_DONE", id: "k1" });
    const s1 = reduceDone(s0, { type: "FAILED", code: "ERR_SERVER" });
    const s2 = reduceDone(s1, { type: "DISMISS_TOAST" });
    expect(s2.toast).toBeNull();
    const clean = start(a);
    expect(reduceDone(clean, { type: "DISMISS_TOAST" })).toBe(clean);
  });
});

describe("UNDO: P3.17 toast-action undo reinserts positionally", () => {
  it("reinserts the committed item at its pre-removal index", () => {
    const a = item({ id: "u1" });
    const b = item({ id: "u2" });
    const c = item({ id: "u3" });
    const s = reduceDone(start(a, b, c), { type: "UNDO", item: b, index: 1 });
    expect(ids(s)).toEqual(["u1", "u2", "u3"]);
    expect(s.pending).toBeNull();
    expect(s.toast).toBeNull();
  });

  it("clamps an out-of-range index to the current list bounds", () => {
    const a = item({ id: "u1" });
    expect(
      ids(reduceDone(start(a), { type: "UNDO", item: item({ id: "u2" }), index: 99 })),
    ).toEqual(["u1", "u2"]);
    expect(
      ids(reduceDone(start(a), { type: "UNDO", item: item({ id: "u9" }), index: -3 })),
    ).toEqual(["u9", "u1"]);
  });

  it("is a noop while an optimistic move is in flight", () => {
    const a = item({ id: "u1" });
    const s0 = reduceDone(start(a, item({ id: "u2" })), { type: "MARK_DONE", id: "u1" });
    expect(reduceDone(s0, { type: "UNDO", item: a, index: 0 })).toBe(s0);
  });

  it("is a noop when the item is already back in the list", () => {
    const a = item({ id: "u1" });
    const s = start(a);
    expect(reduceDone(s, { type: "UNDO", item: a, index: 0 })).toBe(s);
  });
});
