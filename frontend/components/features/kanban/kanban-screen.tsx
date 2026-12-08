"use client";

import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer, useState } from "react";
import { ToastProvider, useToast } from "@/components/shell/toast";
import PermissionDenied from "@/components/shell/permission-denied";
import { EMPTY_DEAL_FILTERS, listDeals, updateDeal, type DealFilters } from "@/lib/api/deals";
import { listMembers, listPipelines, type Pipeline } from "@/lib/api/directory";
import { createView, dealFilterToViewQuery, dealViewQueryToFilter, deleteView, listViews, updateView } from "@/lib/api/views";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { buildZones, validMoneyInput, type Zone } from "./board-model";
import { kanbanAffordancesFor } from "./affordances";
import { buildDuesHandoff } from "./dues-handoff";
import { initialMoveState, reduceMove } from "./move-machine";
import { DealFilterBar } from "./filter-bar";
import { isNoopNavigation } from "@/lib/url-sync";
import { KanbanView } from "./kanban-view";
import { DealsTable } from "./list-view";
import Dialog from "@/components/ui";
import { LostDialogBody, WonSheetBody } from "./overlays";
import DealForm from "./deal-form";
import { BoardIcon, ListIcon, PlusIcon } from "./icons";
import { TextInput } from "./fields";

/**
 * /app/pipeline/[id] (02_AppFlow §2, all roles): Kanban (drag) <-> list
 * toggle; filters + saved views. The optimistic-move host: the move machine
 * owns zone truth, the host mirrors it into the TanStack cache (the
 * optimistic cache patch), fires PATCH /deals/{id} on pending.sent (op-
 * keyed so effects never race), and on failure the machine reverts while a
 * persistent mapped-error toast with Retry appears (§3 contract). All four
 * §4 states; filters ride the URL so back preserves them (§6).
 */

const PAGE_LIMIT = 200; // server-clamped; remaining pages chain below

export function filtersFromParams(sp: URLSearchParams): DealFilters {
  const status = sp.get("status");
  return {
    stage_id: sp.get("stage") ?? "",
    owner_id: sp.get("owner") ?? "",
    status: status === "open" || status === "won" || status === "lost" ? status : "",
    min_value: sp.get("min") ?? "",
    max_value: sp.get("max") ?? "",
  };
}

export function filtersToSearchParams(f: DealFilters): URLSearchParams {
  const sp = new URLSearchParams();
  if (f.stage_id) sp.set("stage", f.stage_id);
  if (f.owner_id) sp.set("owner", f.owner_id);
  if (f.status) sp.set("status", f.status);
  if (f.min_value) sp.set("min", f.min_value);
  if (f.max_value) sp.set("max", f.max_value);
  return sp;
}

/** Mirrors machine zones back into the infinite-query cache pages by id. */
function patchDealsCache(
  qc: QueryClient,
  key: readonly unknown[],
  zones: Zone[],
) {
  const byId = new Map(zones.flatMap((z) => z.deals).map((d) => [d.id, d]));
  qc.setQueryData<{ pages: { items: { id: string }[] }[]; pageParams: unknown[] }>(key, (prev) =>
    prev
      ? {
          ...prev,
          pages: prev.pages.map((page) => ({
            ...page,
            items: page.items.map((item) => byId.get(item.id) ?? item),
          })),
        }
      : prev,
  );
}

function KanbanSkeleton() {
  return (
    <div className="flex gap-4 overflow-x-auto" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((col) => (
        <div key={col} className="w-64 shrink-0 rounded-md border border-border bg-surface-2 p-2">
          <div className="mb-3 h-5 w-24 animate-pulse rounded-sm bg-surface-1 motion-reduce:animate-none" />
          <div className="flex flex-col gap-2">
            {[0, 1, 2].map((row) => (
              <div key={row} className="h-[76px] rounded-sm border border-border bg-surface-1 p-3">
                <div className="h-4 w-32 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
                <div className="mt-2 h-3 w-20 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function KanbanScreenInner({ pipelineId }: { pipelineId: string }) {
  const t = useTranslations("kanban");
  const terr = useTranslations("kanban.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { money: moneyFmt } = useFormatters();
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = kanbanAffordancesFor(role);
  const toast = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const searchParams = useSearchParams();

  const [filters, setFilters] = useState<DealFilters>(() =>
    filtersFromParams(new URLSearchParams(searchParams.toString())),
  );
  const listView = searchParams.get("view") === "list";
  const [activeViewId, setActiveViewId] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewName, setViewName] = useState("");
  const [duesAfterWin, setDuesAfterWin] = useState<string | null>(null);

  // §6: filters + view mode ride the URL so back preserves them.
  useEffect(() => {
    const sp = filtersToSearchParams(filters);
    const qs = sp.toString();
    const view = listView ? "list" : "";
    const viewQs = view ? `${qs ? `${qs}&` : ""}view=${view}` : qs;
    const target = viewQs
      ? `/app/pipeline/${pipelineId}?${viewQs}`
      : `/app/pipeline/${pipelineId}`;
    if (isNoopNavigation(target, window.location)) return;
    router.replace(target, { scroll: false });
  }, [filters, listView, pipelineId, router]);

  const pipelines = useQuery({
    queryKey: ["pipelines"],
    queryFn: async () => {
      const res = await listPipelines();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });
  const pipeline: Pipeline | undefined = (pipelines.data ?? []).find((p) => p.id === pipelineId);

  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => {
      const res = await listMembers();
      return res.ok ? res.data : { items: [] };
    },
    retry: false,
    staleTime: 60_000,
  });

  const views = useQuery({
    queryKey: ["views", "deals"],
    queryFn: async () => {
      const res = await listViews("deals");
      return res.ok ? res.data : [];
    },
    enabled: aff.canManageViews,
  });

  const dealsKey = ["deals", pipelineId, filters.stage_id, filters.owner_id, filters.status, filters.min_value, filters.max_value] as const;
  const list = useInfiniteQuery({
    queryKey: dealsKey,
    queryFn: async ({ pageParam }) => {
      const res = await listDeals({
        pipeline_id: pipelineId,
        stage_id: filters.stage_id || undefined,
        owner_id: filters.owner_id || undefined,
        status: filters.status || undefined,
        // invalid money never reaches the API (§5 inline hint stays instead)
        min_value: validMoneyInput(filters.min_value) ?? undefined,
        max_value: validMoneyInput(filters.max_value) ?? undefined,
        limit: PAGE_LIMIT,
        cursor: pageParam ?? undefined,
      });
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  const allDeals = useMemo(() => (list.data?.pages ?? []).flatMap((p) => p.items), [list.data]);
  // Full-board behavior (wave-A2 ruling): chain the remaining 200-clamped
  // pages client-side; rendering is windowed when the total passes 200.
  useEffect(() => {
    if (list.hasNextPage && !list.isFetchingNextPage && !list.isPending) {
      void list.fetchNextPage();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chained paging: list identity is stable per key
  }, [list.hasNextPage, list.isFetchingNextPage, list.isPending, list.data]);

  const serverZones = useMemo(
    () => buildZones(pipeline?.stages ?? [], allDeals),
    [pipeline, allDeals],
  );
  const [move, dispatchMove] = useReducer(reduceMove, serverZones, initialMoveState);

  // Adopt refetched server zones while the machine is idle; mirror every
  // machine transition into the cache (the optimistic TanStack patch).
  useEffect(() => {
    dispatchMove({ type: "SYNC", zones: serverZones });
  }, [serverZones]);
  useEffect(() => {
    patchDealsCache(qc, dealsKey, move.zones);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dealsKey is derived from the filters that own this cache
  }, [move.zones]);

  // Fire the PATCH when (and only when) the machine arms a move (op-keyed).
  const pendingOp = move.pending?.sent ? move.pending.op : null;
  useEffect(() => {
    const p = move.pending;
    if (pendingOp === null || !p?.patch) return;
    let alive = true;
    void (async () => {
      const res = await updateDeal(p.intent.dealId, p.patch as { stage_id?: string; status?: "open" | "won" | "lost"; lost_reason?: string });
      if (!alive) return;
      if (res.ok) {
        dispatchMove({ type: "COMMITTED", deal: res.data });
        void qc.invalidateQueries({ queryKey: ["deals", pipelineId] });
      } else {
        dispatchMove({ type: "FAILED", code: res.code });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- op-keyed: refires only on a NEW armed move
  }, [pendingOp]);

  // §3 step 3: failure reverts (machine) + a persistent mapped toast with
  // Retry. Success needs no toast - the settle IS the feedback.
  useEffect(() => {
    if (!move.toast) return;
    toast.show({
      kind: "error",
      message: codeText(move.toast.code),
      retry: () => dispatchMove({ type: "RETRY" }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- announce each new failure once
  }, [move.toast]);

  // FR-307: "win + create dues" routes to /app/dues/new?deal= (P3.12 owns
  // that page - until it lands the route 404s, per the flagged contract gap).
  useEffect(() => {
    if (duesAfterWin && move.lastWon?.dealId === duesAfterWin) {
      setDuesAfterWin(null);
      router.push(`/app/dues/new?deal=${duesAfterWin}`);
    }
  }, [duesAfterWin, move.lastWon, router]);

  function runIntent(dealId: string, targetKey: string) {
    dispatchMove({ type: "DROPPED", dealId, targetKey });
  }

  function setFilter(patch: Partial<DealFilters>) {
    setFilters((f) => ({ ...f, ...patch }));
  }

  function applyView(id: string) {
    setActiveViewId(id);
    const v = (views.data ?? []).find((x) => x.id === id);
    setFilters(v ? dealViewQueryToFilter(v.query) : { ...EMPTY_DEAL_FILTERS });
  }

  async function saveCurrentView() {
    const name = viewName.trim();
    if (!name) return;
    const res = await createView(name, dealFilterToViewQuery(filters), "deals");
    if (res.ok) {
      setActiveViewId(res.data.id);
      setSaveViewOpen(false);
      setViewName("");
      void qc.invalidateQueries({ queryKey: ["views"] });
      toast.show({ kind: "success", message: t("toasts.viewSaved") });
    } else {
      toast.show({ kind: "error", message: codeText(res.code), retry: saveCurrentView });
    }
  }

  async function updateCurrentView() {
    const v = (views.data ?? []).find((x) => x.id === activeViewId);
    if (!v) return;
    const res = await updateView(v.id, { query: dealFilterToViewQuery(filters) });
    if (res.ok) {
      void qc.invalidateQueries({ queryKey: ["views"] });
      toast.show({ kind: "success", message: t("toasts.viewUpdated") });
    } else {
      toast.show({ kind: "error", message: codeText(res.code), retry: updateCurrentView });
    }
  }

  async function removeCurrentView() {
    const v = (views.data ?? []).find((x) => x.id === activeViewId);
    if (!v) return;
    const res = await deleteView(v.id);
    if (res.ok) {
      setActiveViewId("");
      void qc.invalidateQueries({ queryKey: ["views"] });
      toast.show({ kind: "success", message: t("toasts.viewDeleted") });
    } else {
      toast.show({ kind: "error", message: codeText(res.code), retry: removeCurrentView });
    }
  }

  const overlay = move.overlay;
  const overlayDeal = overlay ? move.zones.flatMap((z) => z.deals).find((d) => d.id === overlay.dealId) : undefined;
  const handoff = overlayDeal ? buildDuesHandoff(overlayDeal) : null;
  const showSkeleton = useDelayedShow(list.isPending || pipelines.isPending);
  const hasAnyFilter = Boolean(filters.stage_id || filters.owner_id || filters.status || filters.min_value || filters.max_value);
  const boardError =
    pipelines.isError ? pipelines.error : list.isError ? list.error : null;

  return (
    <div className="flex flex-col gap-4">
      {/* Aria-live: keyboard move narration (§6) - pure text, no timing. */}
      <p aria-live="polite" className="sr-only">
        {move.overlay?.kind === "won"
          ? t("aria.wonConfirm")
          : move.overlay?.kind === "lost"
            ? t("aria.lostReason")
            : ""}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-2xl font-semibold text-ink">
          {pipeline?.name ?? t("board.titleFallback")}
        </h1>
        {aff.canWrite ? (
          <button
            type="button"
            onClick={() => setNewOpen(true)}
            className="flex h-11 items-center gap-2 rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <PlusIcon className="h-4 w-4" />
            {t("board.newDeal")}
          </button>
        ) : (
          <span className="text-xs text-ink-muted">{t("board.readOnlyHint")}</span>
        )}
        <div className="flex overflow-hidden rounded-sm border border-border" role="group" aria-label={t("board.viewToggle")}>
          <button
            type="button"
            aria-pressed={!listView}
            onClick={() => {
              if (listView) router.replace(`/app/pipeline/${pipelineId}?${filtersToSearchParams(filters).toString()}`, { scroll: false });
            }}
            className={`flex h-11 items-center gap-2 px-3 text-sm font-medium ${!listView ? "bg-brand-soft text-brand-soft-text" : "bg-surface-1 text-ink-muted hover:bg-surface-2"}`}
          >
            <BoardIcon className="h-4 w-4" />
            {t("board.viewBoard")}
          </button>
          <button
            type="button"
            aria-pressed={listView}
            onClick={() => {
              if (!listView) router.replace(`/app/pipeline/${pipelineId}?${(() => { const sp = filtersToSearchParams(filters); sp.set("view", "list"); return sp.toString(); })()}`, { scroll: false });
            }}
            className={`flex h-11 items-center gap-2 px-3 text-sm font-medium ${listView ? "bg-brand-soft text-brand-soft-text" : "bg-surface-1 text-ink-muted hover:bg-surface-2"}`}
          >
            <ListIcon className="h-4 w-4" />
            {t("board.viewList")}
          </button>
        </div>
      </div>

      <DealFilterBar
        filters={filters}
        onFilter={setFilter}
        stages={pipeline?.stages ?? []}
        members={members.data?.items ?? []}
        views={(views.data ?? []).map((v) => ({ id: v.id, name: v.name }))}
        activeViewId={activeViewId}
        onApplyView={applyView}
        onSaveView={() => {
          setViewName("");
          setSaveViewOpen(true);
        }}
        onUpdateView={() => void updateCurrentView()}
        onDeleteView={() => void removeCurrentView()}
        canManageViews={aff.canManageViews}
      />

      {/* §4 states: error / skeleton / empty / board or list. */}
      {boardError ? (
        (() => {
          const code = boardError instanceof Error ? boardError.message : "ERR_HTTP";
          if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} />;
          return (
            <section role="alert" className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6">
              <p className="text-sm text-danger-text">{codeText(code)}</p>
              <button
                type="button"
                onClick={() => void list.refetch()}
                className="mt-3 flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("board.retry")}
              </button>
            </section>
          );
        })()
      ) : showSkeleton ? (
        <KanbanSkeleton />
      ) : !pipeline ? (
        <section aria-label={t("picker.emptyTitle")} className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-8 text-center">
          <h2 className="text-lg font-semibold text-ink">{t("picker.emptyTitle")}</h2>
          <p className="mt-2 text-sm text-ink-muted">{t("picker.emptyBody")}</p>
        </section>
      ) : allDeals.length === 0 ? (
        hasAnyFilter ? (
          <section aria-label={t("empty.noMatchTitle")} className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center">
            <h2 className="text-lg font-semibold text-ink">{t("empty.noMatchTitle")}</h2>
            <p className="mt-2 text-sm text-ink-muted">{t("empty.noMatchBody")}</p>
            <button
              type="button"
              onClick={() => setFilters({ ...EMPTY_DEAL_FILTERS })}
              className="mt-4 flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("empty.noMatchCta")}
            </button>
          </section>
        ) : (
          <section aria-label={t("empty.title")} className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center">
            <h2 className="text-lg font-semibold text-ink">{t("empty.title")}</h2>
            <p className="mt-2 text-sm text-ink-muted">{t("empty.body")}</p>
            {aff.canWrite ? (
              <button
                type="button"
                onClick={() => setNewOpen(true)}
                className="mt-4 flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("empty.cta")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void list.refetch()}
                className="mt-4 flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("board.retry")}
              </button>
            )}
          </section>
        )
      ) : listView ? (
        <DealsTable deals={allDeals} stages={pipeline.stages} />
      ) : (
        <KanbanView zones={move.zones} total={allDeals.length} canWrite={aff.canWrite} onIntent={runIntent} />
      )}

      {/* Won-confirm sheet (FR-307). Close/cancel = revert (nothing sent yet). */}
      <Dialog open={overlay?.kind === "won"} onClose={() => dispatchMove({ type: "CANCEL_OVERLAY" })} title={t("won.title")} closeLabel={t("overlay.close")}>
        {overlay?.kind === "won" && handoff ? (
          <WonSheetBody
            titleText={overlayDeal?.title ?? ""}
            money={moneyFmt(handoff.total)}
            contactHint={handoff.needsContact ? t("won.contactHint") : null}
            canManageDues={aff.canManageDues}
            busy={move.pending?.sent ?? false}
            onConfirm={() => dispatchMove({ type: "CONFIRM_WON" })}
            onConfirmDues={() => {
              setDuesAfterWin(overlay.dealId);
              dispatchMove({ type: "CONFIRM_WON" });
            }}
            onCancel={() => dispatchMove({ type: "CANCEL_OVERLAY" })}
          />
        ) : null}
      </Dialog>

      {/* Lost-reason dialog (FR-306): backdrop/Esc CANCELS the drop and reverts. */}
      <Dialog open={overlay?.kind === "lost"} onClose={() => dispatchMove({ type: "CANCEL_OVERLAY" })} title={t("lost.title")} closeLabel={t("overlay.close")}>
        {overlay?.kind === "lost" ? (
          <LostDialogBody
            dealTitle={overlayDeal?.title ?? ""}
            reason={overlay.reason}
            custom={overlay.custom}
            error={overlay.error}
            onReason={(reason, custom) => dispatchMove({ type: "SET_REASON", reason, custom })}
            onSubmit={() => dispatchMove({ type: "SUBMIT_LOST" })}
            onCancel={() => dispatchMove({ type: "CANCEL_OVERLAY" })}
          />
        ) : null}
      </Dialog>

      {/* New-deal dialog (empty-state path, <=5 visible fields). */}
      <Dialog open={newOpen} onClose={() => setNewOpen(false)} title={t("dealForm.title")} closeLabel={t("overlay.close")}>
        <DealForm
          pipelineId={pipelineId}
          stages={pipeline?.stages ?? []}
          onCreated={() => {
            setNewOpen(false);
            void qc.invalidateQueries({ queryKey: ["deals", pipelineId] });
            toast.show({ kind: "success", message: t("toasts.created") });
          }}
        />
      </Dialog>

      {/* Save-view dialog. */}
      <Dialog open={saveViewOpen} onClose={() => setSaveViewOpen(false)} title={t("views.saveTitle")} closeLabel={t("overlay.close")}>
        <div className="flex flex-col gap-3">
          <TextInput
            htmlFor="deal-view-name"
            label={t("views.nameLabel")}
            maxLength={120}
            value={viewName}
            onChange={(e) => setViewName(e.target.value)}
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!viewName.trim()}
              onClick={() => void saveCurrentView()}
              className="flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("views.save")}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

export default function KanbanScreen({ pipelineId }: { pipelineId: string }) {
  return (
    <ToastProvider>
      <KanbanScreenInner pipelineId={pipelineId} />
    </ToastProvider>
  );
}
