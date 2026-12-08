import type { TodayItem } from "@/lib/api/activities";

/**
 * Optimistic-done state machine (P3.10, FR-402) — the P3.9 move-machine
 * pattern applied to the today list: pure, table-tested, no timing inputs.
 * The machine owns the list truth and ONE in-flight done; the host screen
 * mirrors `items` into the TanStack cache (the optimistic cache patch) and
 * fires POST /activities/{id}/done when `pending.sent` arms (keyed by `op`,
 * so the effect never races).
 *
 * Per-event semantics (backend = the authority; done/undo are idempotent
 * server-side, the machine still coalesces in-flight double-taps):
 *   MARK_DONE  → APPLY: snapshot the exact server order, remove the card
 *                positionally, arm the POST immediately.
 *   COMMITTED  → the removal stands (a done task is out of today's set);
 *                reconcile by id, clear the pending.
 *   FAILED     → REVERT to the snapshot — the EXACT prior list, positional
 *                reinsert by index (the order is the server's, not
 *                re-derivable by sort) — + a persistent mapped toast with
 *                Retry (403 viewer / 409 not-a-task / network all land here).
 *   RETRY      → re-apply from the CURRENT list (or drop the toast action
 *                when the row is gone — SYNC refreshes instead).
 *   UNDO       → P3.17: the success toast's undo action — the committed item
 *                reinserts at its pre-removal position (host fired POST
 *                /undo first; idempotent noop when already open). Noop while
 *                a pending exists or the item is already back in the list.
 *   SYNC       → adopt server truth only while idle (a pending/reverted
 *                list wins).
 */

export type PendingDone = {
  id: string;
  /** The list as it was BEFORE the optimistic removal — the revert source. */
  snapshot: TodayItem[];
  /** POST should fire (or refire on RETRY) exactly when this flips true. */
  sent: boolean;
  /** Monotonic op id: the host effect keys the API call on this. */
  op: number;
};

export type DoneToast = { code: string; id: string } | null;

export type DoneState = {
  items: TodayItem[];
  pending: PendingDone | null;
  toast: DoneToast;
  /** Monotonic counter so op ids never collide across retries. */
  opSeq: number;
};

export type DoneEvent =
  | { type: "MARK_DONE"; id: string }
  | { type: "COMMITTED"; id: string }
  | { type: "FAILED"; code: string }
  | { type: "RETRY" }
  | { type: "UNDO"; item: TodayItem; index: number }
  | { type: "DISMISS_TOAST" }
  | { type: "SYNC"; items: TodayItem[] };

export function initialDoneState(items: TodayItem[]): DoneState {
  return { items, pending: null, toast: null, opSeq: 0 };
}

export function reduceDone(state: DoneState, event: DoneEvent): DoneState {
  switch (event.type) {
    case "MARK_DONE": {
      if (state.pending) return state; // coalesce in-flight double-taps
      const item = state.items.find((i) => i.id === event.id);
      if (!item || item.type !== "task" || item.status !== "open") return state;
      return {
        ...state,
        items: state.items.filter((i) => i.id !== event.id),
        toast: null,
        pending: {
          id: event.id,
          snapshot: state.items,
          sent: true,
          op: state.opSeq + 1,
        },
        opSeq: state.opSeq + 1,
      };
    }
    case "COMMITTED": {
      const p = state.pending;
      if (!p || !p.sent) return state;
      return {
        ...state,
        items: state.items.filter((i) => i.id !== event.id),
        pending: null,
      };
    }
    case "FAILED": {
      const p = state.pending;
      if (!p || !p.sent) return state;
      return {
        ...state,
        items: p.snapshot, // positional restore: membership AND order (§3)
        pending: null,
        toast: { code: event.code, id: p.id },
      };
    }
    case "RETRY": {
      const t = state.toast;
      if (!t || state.pending) return state;
      const item = state.items.find((i) => i.id === t.id);
      if (!item) {
        return { ...state, toast: null }; // row left the list; SYNC refreshes
      }
      return {
        ...state,
        toast: null,
        items: state.items.filter((i) => i.id !== item.id),
        pending: {
          id: item.id,
          snapshot: state.items,
          sent: true,
          op: state.opSeq + 1,
        },
        opSeq: state.opSeq + 1,
      };
    }
    case "DISMISS_TOAST":
      return state.toast ? { ...state, toast: null } : state;
    case "UNDO": {
      if (state.pending) return state; // an in-flight move wins
      if (state.items.some((i) => i.id === event.item.id)) return state;
      const items = [...state.items];
      const index = Math.min(Math.max(event.index, 0), items.length);
      items.splice(index, 0, event.item);
      return { ...state, items };
    }
    case "SYNC":
      return state.pending ? state : { ...state, items: event.items };
    default:
      return state;
  }
}
