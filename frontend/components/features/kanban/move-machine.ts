import type { Deal } from "@/lib/api/deals";
import { LOST_ZONE, WON_ZONE, moveDeal, replaceDeal, type Zone } from "./board-model";
import { normalizeLostReason } from "./lost-reasons";

/**
 * Optimistic-move state machine (02_AppFlow §3 Kanban drag contract) — pure,
 * table-tested, no timing inputs. The machine owns the board's zone truth
 * and a single in-flight move; the host screen mirrors `zones` into the
 * TanStack cache (the optimistic cache patch) and fires the PATCH when
 * `pending.sent` arms (keyed by `op`, so the effect never races).
 *
 * Per-zone semantics (backend = the authority):
 *   stage drop  → PATCH {stage_id}; sent immediately (optimistic move).
 *   Won drop    → optimistic park + confirm sheet; PATCH {status:"won"} only
 *                 on CONFIRM_WON (FR-307); cancel reverts.
 *   Lost drop   → optimistic park + reason dialog; PATCH {status:"lost",
 *                 lost_reason} only after a non-blank reason (FR-306);
 *                 backdrop/Esc cancel reverts the card.
 *   same stage  → idempotent noop (P2.8 carry), no request at all.
 *   FAILED(code)→ revert to snapshot + persistent mapped toast with Retry.
 */

/** Reason codes are frontend-defined (FR-306) — see lost-reasons.ts. */

export type MovePatch =
  | { stage_id: string }
  | { status: "won" }
  | { status: "lost"; lost_reason: string };

export type MoveIntent = {
  dealId: string;
  targetKey: string;
  /** null only while a lost move awaits its required reason. */
  patch: MovePatch | null;
};

export type Overlay =
  | { kind: "won"; dealId: string }
  | { kind: "lost"; dealId: string; reason: string; custom: string; error: boolean }
  | null;

export type PendingMove = {
  intent: MoveIntent;
  patch: MovePatch | null;
  /** Zones as they were BEFORE the optimistic apply — the revert source. */
  snapshot: Zone[];
  /** PATCH should fire (or refire on RETRY) exactly when this flips true. */
  sent: boolean;
  /** Monotonic op id: the host effect keys the API call on this. */
  op: number;
};

export type MoveToast = { code: string; intent: MoveIntent } | null;

export type MoveState = {
  zones: Zone[];
  overlay: Overlay;
  pending: PendingMove | null;
  toast: MoveToast;
  /** Server truth of the latest committed win — the sheet/route effect reads it. */
  lastWon: { dealId: string; closed_at: string | null } | null;
  /** Monotonic counter so op ids never collide across retries. */
  opSeq: number;
};

export type MoveEvent =
  | { type: "DROPPED"; dealId: string; targetKey: string }
  | { type: "CONFIRM_WON" }
  | { type: "CANCEL_OVERLAY" }
  | { type: "SET_REASON"; reason: string; custom: string }
  | { type: "SUBMIT_LOST" }
  | { type: "COMMITTED"; deal: Deal }
  | { type: "FAILED"; code: string }
  | { type: "RETRY" }
  | { type: "DISMISS_TOAST" }
  | { type: "SYNC"; zones: Zone[] };

export function initialMoveState(zones: Zone[]): MoveState {
  return { zones, overlay: null, pending: null, toast: null, lastWon: null, opSeq: 0 };
}

const findDeal = (zones: Zone[], dealId: string): Deal | undefined =>
  zones.flatMap((z) => z.deals).find((d) => d.id === dealId);

function applyIntent(zones: Zone[], intent: MoveIntent): Zone[] {
  if (intent.targetKey === WON_ZONE || intent.targetKey === LOST_ZONE) {
    return moveDeal(zones, intent.dealId, intent.targetKey) ?? zones;
  }
  return moveDeal(zones, intent.dealId, intent.targetKey) ?? zones;
}

export function reduceMove(state: MoveState, event: MoveEvent): MoveState {
  switch (event.type) {
    case "DROPPED": {
      if (state.pending) return state; // one in-flight move at a time
      const deal = findDeal(state.zones, event.dealId);
      if (!deal || deal.status !== "open") return state; // closed deals are terminal
      const from = state.zones.find((z) => z.deals.some((d) => d.id === deal.id));
      if (!from || from.key === event.targetKey) return state; // idempotent noop
      const patch: MovePatch | null =
        event.targetKey === WON_ZONE
          ? { status: "won" }
          : event.targetKey === LOST_ZONE
            ? null // armed at SUBMIT_LOST, once the reason exists
            : { stage_id: event.targetKey };
      const intent: MoveIntent = { dealId: deal.id, targetKey: event.targetKey, patch };
      const zones = applyIntent(state.zones, intent);
      return {
        ...state,
        zones,
        toast: null,
        overlay:
          event.targetKey === WON_ZONE
            ? { kind: "won", dealId: deal.id }
            : event.targetKey === LOST_ZONE
              ? { kind: "lost", dealId: deal.id, reason: "", custom: "", error: false }
              : null,
        pending: {
          intent,
          patch,
          snapshot: state.zones,
          // Only a plain stage drop sends immediately. Won sends after
          // CONFIRM_WON (the sheet IS the confirm); lost waits for its
          // required reason at SUBMIT_LOST.
          sent: patch !== null && event.targetKey !== WON_ZONE,
          op: state.opSeq + 1,
        },
        opSeq: state.opSeq + 1,
      };
    }
    case "CONFIRM_WON": {
      const p = state.pending;
      if (!p || state.overlay?.kind !== "won" || p.patch === null) return state;
      return {
        ...state,
        overlay: null,
        pending: { ...p, sent: true, op: state.opSeq + 1 },
        opSeq: state.opSeq + 1,
      };
    }
    case "CANCEL_OVERLAY": {
      const p = state.pending;
      if (!state.overlay) return state;
      if (!p || p.sent) return { ...state, overlay: null };
      // Nothing sent yet: revert the optimistic park (won/lost cancel).
      return { ...state, zones: p.snapshot, overlay: null, pending: null };
    }
    case "SET_REASON": {
      const overlay = state.overlay;
      if (overlay?.kind !== "lost") return state;
      return {
        ...state,
        overlay: { ...overlay, reason: event.reason, custom: event.custom, error: false },
      };
    }
    case "SUBMIT_LOST": {
      const overlay = state.overlay;
      const p = state.pending;
      if (overlay?.kind !== "lost" || !p) return state;
      const reason = normalizeLostReason(overlay.reason, overlay.custom);
      if (!reason) {
        return { ...state, overlay: { ...overlay, error: true } };
      }
      // The reason completes the intent's patch: FAILED stores toast.intent
      // from the pending, so a lost move that fails later must RETRY with the
      // same effective patch (review I1 — patch:null here broke Retry).
      const patch = { status: "lost", lost_reason: reason } as const;
      const intent = { ...p.intent, patch };
      return {
        ...state,
        overlay: null,
        pending: {
          ...p,
          intent,
          patch,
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
        zones: replaceDeal(state.zones, event.deal),
        pending: null,
        lastWon:
          event.deal.status === "won"
            ? { dealId: event.deal.id, closed_at: event.deal.closed_at }
            : state.lastWon,
      };
    }
    case "FAILED": {
      const p = state.pending;
      if (!p || !p.sent) return state;
      return {
        ...state,
        zones: p.snapshot, // revert the optimistic move (02_AppFlow §3 step 3)
        pending: null,
        overlay: null,
        toast: { code: event.code, intent: p.intent },
      };
    }
    case "RETRY": {
      const t = state.toast;
      if (!t || state.pending) return state;
      const deal = findDeal(state.zones, t.intent.dealId);
      if (!deal || deal.status !== "open") {
        return { ...state, toast: null }; // nothing left to retry; SYNC refreshes the board
      }
      if (t.intent.patch === null) return state; // unreachable today; a persistent toast never silently dismisses (review I1)
      return {
        ...state,
        toast: null,
        zones: applyIntent(state.zones, t.intent),
        pending: {
          intent: t.intent,
          patch: t.intent.patch,
          snapshot: state.zones,
          sent: true,
          op: state.opSeq + 1,
        },
        opSeq: state.opSeq + 1,
      };
    }
    case "DISMISS_TOAST":
      return state.toast ? { ...state, toast: null } : state;
    case "SYNC":
      // Adopt server truth only while idle (a pending/reverted board wins).
      return state.pending || state.overlay ? state : { ...state, zones: event.zones };
    default:
      return state;
  }
}
