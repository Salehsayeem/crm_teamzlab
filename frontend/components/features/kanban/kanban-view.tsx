"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { useFormatters } from "@/lib/use-formatters";
import {
  CARD_STRIDE,
  VIRTUALIZE_THRESHOLD,
  windowBounds,
  type Zone,
} from "./board-model";
import { useDragStore } from "./drag-store";
import { TrophyIcon, XCircleIcon } from "./icons";

/**
 * The Kanban board render (P3.9, 02_AppFlow §3): stage columns + always-present
 * Won/Lost terminal zones, whole-card drag handle (>=44px, §3), pointer ghost
 * (0.95 opacity + md shadow + rotate 2deg, §5) + brand-soft drop-target
 * highlight, and the keyboard move mode (§6): Enter/space lifts, arrows move
 * the insertion cursor (announced via aria-live on the host), Enter commits,
 * Esc/blur cancels. Windowing engages per column beyond 200 board deals
 * (04_TRD §5, hand-rolled: spacer + absolute slice, transform-only).
 */

export type KanbanViewProps = {
  zones: Zone[];
  total: number;
  canWrite: boolean;
  onIntent: (dealId: string, targetKey: string) => void;
};

export function KanbanView({ zones, total, canWrite, onIntent }: KanbanViewProps) {
  const t = useTranslations("kanban");
  const drag = useDragStore();
  const boardRef = useRef<HTMLDivElement>(null);

  const dragging = drag.phase === "dragging";
  const mode = dragging ? drag.mode : null;
  const zoneKeys = zones.map((z) => z.key);
  const activeZoneIdx = dragging ? drag.cursor.zoneIdx : -1;
  // 04_TRD §5: virtualize beyond 200 board deals (client-side windowing).
  const { money, number: numberFmt } = useFormatters();
  const virtualizeAll = total > VIRTUALIZE_THRESHOLD;
  const dragged = dragging ? zones.flatMap((z) => z.deals).find((x) => x.id === drag.dealId) : undefined;
  const ghostTitle = dragged?.title ?? "";
  const ghostMoney = dragged ? money(dragged.value) : "";

  // Global pointer listeners while a pointer drag is live: the machine gets
  // POINTER_MOVE (ghost position) and HOVER from an elementFromPoint hit-test.
  useEffect(() => {
    if (!dragging || mode !== "pointer") return;
    const onMove = (e: PointerEvent) => {
      useDragStore.getState().dispatch({ type: "POINTER_MOVE", x: e.clientX, y: e.clientY });
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const zoneEl = el?.closest("[data-zone-idx]");
      // Hover must be EXPLICIT: a miss (empty space, header, outside the
      // board) drops the target so a release over the gap cancels instead of
      // silently committing the last-hovered zone (review I2).
      let hover: { zoneIdx: number; pos: number } | null = null;
      if (zoneEl) {
        const zoneIdx = Number(zoneEl.getAttribute("data-zone-idx"));
        const body = zoneEl.querySelector("[data-zone-body]");
        const scroller = zoneEl.querySelector("[data-zone-scroller]");
        const rect = body?.getBoundingClientRect();
        if (rect) {
          const zone = zones[zoneIdx];
          const offset = scroller ? scroller.scrollTop / CARD_STRIDE : 0;
          const pos = Math.min(
            Math.max(0, Math.floor(offset + (e.clientY - rect.top) / CARD_STRIDE)),
            zone.deals.length,
          );
          hover = { zoneIdx, pos };
        }
      }
      useDragStore
        .getState()
        .dispatch(hover ? { type: "HOVER", ...hover } : { type: "HOVER", zoneIdx: -1, pos: 0 });
    };
    const onUp = () => {
      const d = useDragStore.getState();
      if (d.phase === "dragging" && d.mode === "pointer") {
        if (d.cursor.zoneIdx >= 0) {
          d.dispatch({ type: "COMMIT", targetKeys: zoneKeys });
        } else {
          d.dispatch({ type: "CANCEL" }); // released over no zone: no move
        }
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") useDragStore.getState().dispatch({ type: "CANCEL" });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.removeEventListener("keydown", onKey);
    };
  }, [dragging, mode, zoneKeys, zones]);

  // Keyboard path (§6): Enter/space lifts, arrows steer the cursor,
  // Enter commits, Esc/blur cancels. Focus never leaves the card, so
  // focus return is trivial (still on it).
  function handleCardKeyDown(e: React.KeyboardEvent, dealId: string, zoneIdx: number, pos: number) {
    if (!canWrite) return;
    const d = useDragStore.getState();
    const lifted = d.phase === "dragging" && d.mode === "keyboard" && d.dealId === dealId;
    if (!lifted && (e.key === "Enter" || e.key === " ")) {
      // §6 entry: Enter/space lifts the focused card into keyboard move mode.
      e.preventDefault();
      d.dispatch({ type: "LIFT", mode: "keyboard", dealId, zoneIdx, pos });
      return;
    }
    if (lifted && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      const dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
      d.dispatch({ type: "ARROW", dx, dy, zoneCount: zones.length, zoneSizes: zones.map((z) => z.deals.length) });
      return;
    }
    if (lifted && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      d.dispatch({ type: "COMMIT", targetKeys: zoneKeys });
      return;
    }
    if (lifted && e.key === "Escape") {
      e.preventDefault();
      d.dispatch({ type: "CANCEL" });
      return;
    }
  }

  function handleCardPointerDown(e: React.PointerEvent, dealId: string, zoneIdx: number, pos: number) {
    if (!canWrite) return;
    // Whole card is the drag handle (>=44px tall, §3). The machine lifts on
    // pointerdown; CANCEL (below) unwinds a no-move drag.
    e.preventDefault();
    useDragStore.getState().dispatch({
      type: "LIFT",
      mode: "pointer",
      dealId,
      zoneIdx,
      pos,
      x: e.clientX,
      y: e.clientY,
    });
  }

  // Consume the drag machine's committed/cancelled outcomes: a commit feeds
  // the move machine; a cancel is a no-op (nothing was applied yet).
  useEffect(() => {
    if (drag.phase === "committed") {
      onIntent(drag.intent.dealId, drag.intent.targetKey);
      useDragStore.getState().dispatch({ type: "RESET" });
    }
    if (drag.phase === "cancelled") {
      useDragStore.getState().dispatch({ type: "RESET" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intent is read only when the phase flips to committed
  }, [drag.phase, onIntent]);

  return (
    <div ref={boardRef} className="flex gap-4 overflow-x-auto pb-2">
      {zones.map((zone, zoneIdx) => {
        const isTarget = dragging && zones[drag.cursor.zoneIdx]?.key === zone.key;
        return (
          <div
            key={zone.key}
            data-zone-key={zone.key}
            data-zone-idx={zoneIdx}
            className={`w-64 shrink-0 flex flex-col rounded-md border ${isTarget ? "border-brand bg-brand-soft" : "border-border bg-surface-2"}`}
          >
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
              {zone.kind === "won" ? (
                <TrophyIcon className="h-4 w-4 text-brand-text" />
              ) : zone.kind === "lost" ? (
                <XCircleIcon className="h-4 w-4 text-danger-text" />
              ) : null}
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                {zone.kind === "won" ? t("zones.won") : zone.kind === "lost" ? t("zones.lost") : zone.name}
              </span>
              <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-muted">
                {t("zoneCount", { count: numberFmt(zone.deals.length) })}
              </span>
            </div>
            <div data-zone-body className="relative h-[420px]">
              <ZoneCards zone={zone} zoneIdx={zoneIdx} virtualize={virtualizeAll} onCardPointerDown={handleCardPointerDown} onCardKeyDown={handleCardKeyDown} canWrite={canWrite} />
              {dragging && mode === "keyboard" && activeZoneIdx === zoneIdx ? (
                <div
                  aria-hidden="true"
                  className="absolute inset-x-3 h-0.5 rounded-full bg-brand"
                  style={{ top: drag.cursor.pos * CARD_STRIDE + 38 }}
                />
              ) : null}
            </div>
          </div>
        );
      })}
      {dragging && drag.pointer ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-(--z-dropdown) w-56 rotate-2 rounded-sm border border-border bg-surface-1 p-3 opacity-[0.95] shadow-md"
          style={{ transform: `translate3d(${drag.pointer.x + 8}px, ${drag.pointer.y + 8}px, 0)` }}
        >
          <p className="truncate text-sm font-medium text-ink">{ghostTitle}</p>
          <p className="text-xs text-ink-muted">{ghostMoney}</p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Windowed card stack for one zone. Below the threshold: plain flow. At or
 * above it: fixed-stride slots, a spacer, and an absolutely positioned
 * translated slice (transform-only, reduced-motion safe).
 */
function ZoneCards({
  zone,
  zoneIdx,
  virtualize,
  canWrite,
  onCardPointerDown,
  onCardKeyDown,
}: {
  zone: Zone;
  zoneIdx: number;
  virtualize: boolean;
  canWrite: boolean;
  onCardPointerDown: (e: React.PointerEvent, dealId: string, zoneIdx: number, pos: number) => void;
  onCardKeyDown: (e: React.KeyboardEvent, dealId: string, zoneIdx: number, pos: number) => void;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(480);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !virtualize) return;
    setViewportH(el.clientHeight || 480);
  }, [virtualize]);

  const { start, end } = virtualize
    ? windowBounds(scrollTop, viewportH, zone.deals.length)
    : { start: 0, end: zone.deals.length };
  const slice = zone.deals.slice(start, end);
  const liftedId = useDragStore((d) => (d.phase === "dragging" ? d.dealId : null));

  if (!virtualize) {
    return (
      <div ref={bodyRef} className="absolute inset-0 overflow-y-auto" data-zone-scroller>
        {zone.deals.map((deal, pos) => (
          <DealCard key={deal.id} deal={deal} pos={pos} zoneIdx={zoneIdx} canWrite={canWrite} ghost={liftedId === deal.id} onPointerDown={onCardPointerDown} onKeyDown={onCardKeyDown} />
        ))}
      </div>
    );
  }
  return (
    <div ref={bodyRef} className="absolute inset-0 overflow-y-auto" data-zone-scroller onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      <div aria-hidden="true" style={{ height: zone.deals.length * CARD_STRIDE }} />
      <div className="absolute inset-x-0 top-0" style={{ transform: `translateY(${start * CARD_STRIDE}px)` }}>
        {slice.map((deal, i) => (
          <div key={deal.id} style={{ height: CARD_STRIDE }}>
            <DealCard deal={deal} pos={start + i} zoneIdx={zoneIdx} canWrite={canWrite} ghost={liftedId === deal.id} onPointerDown={onCardPointerDown} onKeyDown={onCardKeyDown} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** One deal card: idle or drag-ghost (S5: 0.95 opacity, md shadow, rotate 2deg). */
function DealCard({
  deal,
  pos,
  zoneIdx,
  canWrite,
  ghost,
  onPointerDown,
  onKeyDown,
}: {
  deal: { id: string; title: string; value: string };
  pos: number;
  zoneIdx: number;
  canWrite: boolean;
  ghost: boolean;
  onPointerDown: (e: React.PointerEvent, dealId: string, zoneIdx: number, pos: number) => void;
  onKeyDown: (e: React.KeyboardEvent, dealId: string, zoneIdx: number, pos: number) => void;
}) {
  const { money } = useFormatters();
  const inner = (
    <>
      <p className="truncate text-sm font-medium text-ink">{deal.title}</p>
      <p className="mt-1 text-xs text-ink-muted">{money(deal.value)}</p>
    </>
  );
  const classes = `h-[76px] w-full rounded-sm border p-3 text-start transition-colors duration-(--dur-fast) ${
    ghost ? "border-brand bg-surface-1 opacity-[0.95] shadow-md rotate-2" : "border-border bg-surface-1 hover:bg-surface-2"
  }`;
  if (!canWrite) {
    return (
      <div data-card-id={deal.id} className={`mb-2 ${classes}`}>
        {inner}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-card-id={deal.id}
      aria-label={deal.title}
      className={`mb-2 cursor-grab active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${classes}`}
      onPointerDown={(e) => onPointerDown(e, deal.id, zoneIdx, pos)}
      onKeyDown={(e) => onKeyDown(e, deal.id, zoneIdx, pos)}
      onBlur={() => {
        const d = useDragStore.getState();
        if (d.phase === "dragging" && d.mode === "keyboard" && d.dealId === deal.id) {
          d.dispatch({ type: "CANCEL" });
        }
      }}
    >
      {inner}
    </button>
  );
}
