import { describe, expect, it } from "vitest";
import {
  initialDragState,
  reduceDrag,
  type DragState,
} from "@/components/features/kanban/drag-machine";

/**
 * P3.9 keyboard move mode + pointer drag machine (03_UI_Spec §6). Pure
 * state machine — correctness NEVER depends on animation callbacks or
 * timings (motion is stripped here by construction: no timers, no frames).
 *
 * Board model for the table: 3 zones with 2 / 0 / 1 cards, so insertion
 * slots are 3 / 1 / 2 (pos ranges over 0..len).
 */

const KEYS = ["s1", "s2", "s3"];
const SIZES = [2, 0, 1];

const lift = (over: Partial<Extract<DragState, { phase: "dragging" }>> = {}) =>
  reduceDrag(initialDragState(), {
    type: "LIFT",
    mode: "keyboard",
    dealId: "d1",
    zoneIdx: 0,
    pos: 1,
    ...over,
  });

describe("keyboard move mode (§6 arrow-key move)", () => {
  it.each([
    // from s1/pos1: right, right, right (clamped at last zone), left
    [
      [{ dx: 1, dy: 0 }, { dx: 1, dy: 0 }, { dx: 1, dy: 0 }],
      { zoneIdx: 2, pos: 0 },
    ],
    [
      [{ dx: -1, dy: 0 }, { dx: -1, dy: 0 }],
      { zoneIdx: 0, pos: 1 }, // clamped at first zone
    ],
    [
      [{ dx: 1, dy: 0 }, { dx: 0, dy: -1 }],
      { zoneIdx: 1, pos: 0 }, // pos clamped into the empty zone
    ],
    [
      [{ dx: 0, dy: -1 }, { dx: 0, dy: -1 }],
      { zoneIdx: 0, pos: 0 },
    ],
    [
      [{ dx: 2, dy: 0 }],
      { zoneIdx: 2, pos: 1 }, // dx beyond the end lands on the last zone; pos survives (clamped)
    ],
  ])("arrows %j land on %j with clamped bounds (no traps)", (arrows, cursor) => {
    let s = lift();
    for (const a of arrows as { dx: number; dy: number }[]) {
      s = reduceDrag(s, { type: "ARROW", dx: a.dx, dy: a.dy, zoneCount: KEYS.length, zoneSizes: SIZES });
    }
    expect(s.phase).toBe("dragging");
    if (s.phase === "dragging") expect(s.cursor).toEqual(cursor);
  });

  it("Enter commits: intent resolves the target zone key and remembers the source", () => {
    let s = lift();
    s = reduceDrag(s, { type: "ARROW", dx: 1, dy: 0, zoneCount: KEYS.length, zoneSizes: SIZES });
    const done = reduceDrag(s, { type: "COMMIT", targetKeys: KEYS });
    expect(done.phase).toBe("committed");
    if (done.phase === "committed") {
      expect(done.intent).toEqual({ dealId: "d1", targetKey: "s2" });
      expect(done.source).toEqual({ zoneIdx: 0, pos: 1 });
    }
  });

  it("Esc cancels back to the source cursor; the host returns focus there", () => {
    const s = reduceDrag(lift(), { type: "CANCEL" });
    expect(s.phase).toBe("cancelled");
    if (s.phase === "cancelled") expect(s.source).toEqual({ zoneIdx: 0, pos: 1 });
  });

  it("lift requires idle; a second LIFT while dragging is ignored", () => {
    const busy = lift();
    expect(reduceDrag(busy, { type: "LIFT", mode: "keyboard", dealId: "d2", zoneIdx: 1, pos: 0 })).toBe(busy);
    expect(reduceDrag(busy, { type: "COMMIT", targetKeys: KEYS }).phase).toBe("committed");
    const idle = initialDragState();
    expect(reduceDrag(idle, { type: "COMMIT", targetKeys: KEYS })).toBe(idle);
  });
});

describe("pointer drag (§5 ghost flow, DOM hit-testing stays on the host)", () => {
  it("LIFT(pointer) tracks the pointer; ARROW is keyboard-only and ignored", () => {
    let s = reduceDrag(initialDragState(), {
      type: "LIFT",
      mode: "pointer",
      dealId: "d1",
      zoneIdx: 0,
      pos: 0,
      x: 10,
      y: 20,
    });
    s = reduceDrag(s, { type: "POINTER_MOVE", x: 30, y: 40 });
    expect(s.phase).toBe("dragging");
    if (s.phase === "dragging") expect(s.pointer).toEqual({ x: 30, y: 40 });
    expect(reduceDrag(s, { type: "ARROW", dx: 1, dy: 0, zoneCount: 3, zoneSizes: SIZES })).toBe(s);
  });

  it("HOVER (host hit-test result) moves the cursor; pointerup commits onto it", () => {
    let s = reduceDrag(initialDragState(), {
      type: "LIFT",
      mode: "pointer",
      dealId: "d1",
      zoneIdx: 0,
      pos: 0,
      x: 0,
      y: 0,
    });
    s = reduceDrag(s, { type: "HOVER", zoneIdx: 2, pos: 1 });
    const done = reduceDrag(s, { type: "COMMIT", targetKeys: KEYS });
    expect(done.phase).toBe("committed");
    if (done.phase === "committed") expect(done.intent.targetKey).toBe("s3");
  });

  it("release over the GAP cancels: HOVER(-1) on a hit-test miss, COMMIT at -1 resolves cancelled (review I2)", () => {
    let s = reduceDrag(initialDragState(), {
      type: "LIFT",
      mode: "pointer",
      dealId: "d1",
      zoneIdx: 0,
      pos: 0,
      x: 0,
      y: 0,
    });
    // The view dispatches HOVER zoneIdx -1 whenever the hit-test misses.
    s = reduceDrag(s, { type: "HOVER", zoneIdx: -1, pos: 0 });
    expect(s.phase).toBe("dragging");
    if (s.phase === "dragging") expect(s.cursor.zoneIdx).toBe(-1);
    // pointerup: the view only COMMITs at >= 0; and even a direct COMMIT at
    // -1 is a machine-level backstop that cancels (no target key resolves).
    const done = reduceDrag(s, { type: "COMMIT", targetKeys: KEYS });
    expect(done.phase).toBe("cancelled");
    if (done.phase === "cancelled") expect(done.source).toEqual({ zoneIdx: 0, pos: 0 });
  });

  it("release over a zone AFTER the gap commits that zone (explicit hover is the only target)", () => {
    let s = reduceDrag(initialDragState(), {
      type: "LIFT",
      mode: "pointer",
      dealId: "d1",
      zoneIdx: 0,
      pos: 0,
      x: 0,
      y: 0,
    });
    s = reduceDrag(s, { type: "HOVER", zoneIdx: -1, pos: 0 }); // over the gap
    s = reduceDrag(s, { type: "HOVER", zoneIdx: 2, pos: 1 }); // back over s3
    const done = reduceDrag(s, { type: "COMMIT", targetKeys: KEYS });
    expect(done.phase).toBe("committed");
    if (done.phase === "committed") expect(done.intent.targetKey).toBe("s3");
  });
});
