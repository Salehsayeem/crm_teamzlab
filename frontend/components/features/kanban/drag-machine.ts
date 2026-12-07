/**
 * Drag machine (P3.9) — pure, timing-free, ONE machine for both input modes
 * (03_UI_Spec §6 keyboard move mode + §5 pointer ghost flow). The host does
 * all DOM work (hit-testing, focus, pointer capture); the machine tracks
 * cursor state and produces the commit/cancel outcomes, so keyboard
 * correctness never depends on animation callbacks or timings (no timers,
 * no frames in this module).
 *
 * Cursor = insertion slot within a zone column (zoneIdx + pos 0..len).
 * LIFT (Enter/space on a card, or pointerdown) -> ARROW/HOVER -> COMMIT
 * (Enter or pointerup over a zone) -> the host feeds reduceMove({DROPPED});
 * CANCEL (Esc/blur/pointerup-over-nothing) -> the host returns focus to the
 * source card. No traps: Tab/blur cancels.
 */

export type DragCursor = { zoneIdx: number; pos: number };

export type DragState =
  | { phase: "idle" }
  | {
      phase: "dragging";
      mode: "pointer" | "keyboard";
      dealId: string;
      /** Insertion slot under the card - the keyboard target / pointer hover. */
      cursor: DragCursor;
      /** Where the drag started (focus return + cancel indicator). */
      source: DragCursor;
      /** Live pointer position (pointer mode) for the floating ghost. */
      pointer: { x: number; y: number } | null;
    }
  | {
      phase: "committed";
      intent: { dealId: string; targetKey: string };
      source: DragCursor;
    }
  | { phase: "cancelled"; source: DragCursor };

export type DragEvent =
  | {
      type: "LIFT";
      mode: "pointer" | "keyboard";
      dealId: string;
      zoneIdx: number;
      pos: number;
      x?: number;
      y?: number;
    }
  | { type: "POINTER_MOVE"; x: number; y: number }
  | { type: "HOVER"; zoneIdx: number; pos: number }
  | { type: "ARROW"; dx: number; dy: number; zoneCount: number; zoneSizes: number[] }
  | { type: "COMMIT"; targetKeys: string[] }
  | { type: "CANCEL" }
  | { type: "RESET" };

export function initialDragState(): DragState {
  return { phase: "idle" };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function reduceDrag(state: DragState, event: DragEvent): DragState {
  switch (event.type) {
    case "LIFT": {
      if (state.phase !== "idle") return state;
      return {
        phase: "dragging",
        mode: event.mode,
        dealId: event.dealId,
        cursor: { zoneIdx: event.zoneIdx, pos: event.pos },
        source: { zoneIdx: event.zoneIdx, pos: event.pos },
        pointer: event.x === undefined ? null : { x: event.x, y: event.y ?? 0 },
      };
    }
    case "POINTER_MOVE": {
      if (state.phase !== "dragging" || state.mode !== "pointer" || !state.pointer) return state;
      return { ...state, pointer: { x: event.x, y: event.y } };
    }
    case "HOVER": {
      if (state.phase !== "dragging" || state.mode !== "pointer") return state;
      return { ...state, cursor: { zoneIdx: event.zoneIdx, pos: event.pos } };
    }
    case "ARROW": {
      if (state.phase !== "dragging" || state.mode !== "keyboard") return state;
      const zoneIdx = clamp(state.cursor.zoneIdx + event.dx, 0, event.zoneCount - 1);
      const pos = clamp(state.cursor.pos + event.dy, 0, event.zoneSizes[zoneIdx]);
      return { ...state, cursor: { zoneIdx, pos } };
    }
    case "COMMIT": {
      if (state.phase !== "dragging") return state;
      const targetKey = event.targetKeys[state.cursor.zoneIdx];
      if (!targetKey) return { phase: "cancelled", source: state.source };
      return {
        phase: "committed",
        intent: { dealId: state.dealId, targetKey },
        source: state.source,
      };
    }
    case "CANCEL": {
      if (state.phase !== "dragging") return state;
      return { phase: "cancelled", source: state.source };
    }
    case "RESET": {
      return initialDragState();
    }
    default:
      return state;
  }
}
