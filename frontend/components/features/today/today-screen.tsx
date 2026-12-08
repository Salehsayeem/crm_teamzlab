"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer, useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import { ToastProvider, useToast } from "@/components/shell/toast";
import { completeActivity, listToday, undoActivity, type TodayItem } from "@/lib/api/activities";
import { getContact } from "@/lib/api/contacts";
import { getDeal } from "@/lib/api/deals";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { initialDoneState, reduceDone } from "./done-machine";
import { formatDueTime, splitSections, todayAffordancesFor, telHref, waMeHref } from "./model";
import CallLogSheet from "./call-log-sheet";
import { CheckIcon, PhoneIcon, WhatsAppIcon } from "./icons";

/**
 * /app/today (02_AppFlow §2, all roles — the Rep default screen, FR-402).
 * The optimistic-done host: the done machine owns the list truth, the host
 * mirrors it into the TanStack cache (the optimistic cache patch), fires
 * POST /activities/{id}/done when the machine arms it (op-keyed), and on
 * failure the machine reverts positionally while a persistent mapped-error
 * toast with Retry appears (§4). All four §4 states.
 */

function TodayScreenInner() {
  const t = useTranslations("today");
  const terr = useTranslations("today.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = todayAffordancesFor(role);
  const toast = useToast();
  const qc = useQueryClient();

  const list = useQuery({
    queryKey: ["activities", "today"],
    queryFn: async () => {
      const res = await listToday();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });

  // Adopt refetched server truth while the machine is idle; mirror every
  // machine transition into the cache (the optimistic TanStack patch).
  const serverItems = useMemo(() => list.data ?? [], [list.data]);
  const [done, dispatchDone] = useReducer(reduceDone, serverItems, initialDoneState);
  useEffect(() => {
    dispatchDone({ type: "SYNC", items: serverItems });
  }, [serverItems]);
   
  useEffect(() => {
    qc.setQueryData(["activities", "today"], done.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- qc is stable; the mirror must run on every machine transition
  }, [done.items]);

  // Fire POST /done when (and only when) the machine arms a done (op-keyed).
  const pendingOp = done.pending?.sent ? done.pending.op : null;
   
  useEffect(() => {
    const p = done.pending;
    if (pendingOp === null || !p) return;
    let alive = true;
    void (async () => {
      const res = await completeActivity(p.id);
      if (!alive) return;
      if (res.ok) {
        // Capture the undo source BEFORE the commit clears the pending: the
        // snapshot holds the item at its exact pre-removal position (§3).
        const item = p.snapshot.find((i) => i.id === p.id);
        const index = p.snapshot.findIndex((i) => i.id === p.id);
        dispatchDone({ type: "COMMITTED", id: p.id });
        // Queued offline (P3.16): the removal stands (flush replays later);
        // NO "done" toast yet — the shell banner owns the queued announcement.
        if ("queued" in res) return;
        const undo = () => {
          void (async () => {
            const r = await undoActivity(p.id);
            if (r.ok) {
              dispatchDone({ type: "UNDO", item: item as TodayItem, index });
            } else {
              toast.show({
                kind: "error",
                message: codeText(r.code),
                retry: undo,
              });
            }
          })();
        };
        toast.show({
          kind: "success",
          message: t("toasts.done"),
          action: { label: t("toasts.undo"), onAction: undo },
        });
      } else {
        dispatchDone({ type: "FAILED", code: res.code });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- op-keyed: refires only on a NEW armed done
  }, [pendingOp]);

  // §4 step: failure reverts (machine) + persistent mapped toast with Retry;
  // success toasts on the commit itself.
   
  useEffect(() => {
    if (!done.toast) return;
    toast.show({
      kind: "error",
      message: codeText(done.toast.code),
      retry: () => dispatchDone({ type: "RETRY" }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- announce each new failure once
  }, [done.toast]);

  // Call-log sheet state (FR-404); the Call chip opens the dialer AND the sheet.
  const [logTarget, setLogTarget] = useState<TodayItem | null>(null);

  const sections = useMemo(() => splitSections(done.items), [done.items]);
  const showSkeleton = useDelayedShow(list.isPending);
  const listError = list.isError ? ((list.error as Error)?.message ?? "ERR_HTTP") : null;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold text-ink">{t("title")}</h1>

      {/* §4 states: error / skeleton / empty / sections. */}
      {listError ? (
        listError === "ERR_FORBIDDEN"
          ? <PermissionDenied code={listError} />
          : (
            <section role="alert" className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6">
              <p className="text-sm text-danger-text">{codeText(listError)}</p>
              <button
                type="button"
                onClick={() => void list.refetch()}
                className="mt-3 flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("retry")}
              </button>
            </section>
          )
      ) : showSkeleton ? (
        <TodaySkeleton />
      ) : done.items.length === 0 && !list.isPending && !done.pending ? (
        <section aria-label={t("empty.title")} className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center">
          <h2 className="text-lg font-semibold text-ink">{t("empty.title")}</h2>
          <p className="mt-2 text-sm text-ink-muted">{t("empty.body")}</p>
          <Link
            href="/app/contacts"
            className="mt-4 flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("empty.cta")}
          </Link>
        </section>
      ) : (
        <div className="flex flex-col gap-6">
          {sections.overdue.length > 0 ? (
            <TodaySection
              kind="overdue"
              count={sections.overdue.length}
              items={sections.overdue}
              canWrite={aff.canWrite}
              onDone={(item) => dispatchDone({ type: "MARK_DONE", id: item.id })}
              onCall={setLogTarget}
            />
          ) : null}
          {sections.dueToday.length > 0 ? (
            <TodaySection
              kind="dueToday"
              count={sections.dueToday.length}
              items={sections.dueToday}
              canWrite={aff.canWrite}
              onDone={(item) => dispatchDone({ type: "MARK_DONE", id: item.id })}
              onCall={setLogTarget}
            />
          ) : null}
        </div>
      )}

      {logTarget ? (
        <CallLogSheet
          item={logTarget}
          onClose={() => setLogTarget(null)}
          onLogged={() => toast.show({ kind: "success", message: t("toasts.callLogged") })}
        />
      ) : null}
    </div>
  );
}

function TodaySection({
  kind,
  count,
  items,
  canWrite,
  onDone,
  onCall,
}: {
  kind: "overdue" | "dueToday";
  count: number;
  items: TodayItem[];
  canWrite: boolean;
  onDone: (item: TodayItem) => void;
  onCall: (item: TodayItem) => void;
}) {
  const t = useTranslations("today");
  const { number } = useFormatters();
  return (
    <section aria-labelledby={`today-${kind}-heading`}>
      <div className="mb-2 flex items-center gap-2">
        <h2
          id={`today-${kind}-heading`}
          className={kind === "overdue" ? "text-lg font-semibold text-warn" : "text-lg font-semibold text-ink"}
        >
          {t(`sections.${kind}`)}
        </h2>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${kind === "overdue" ? "bg-warn-soft text-warn-soft-text dark:bg-surface-2 dark:text-warn" : "bg-surface-2 text-ink-muted"}`}
        >
          {number(count)}
        </span>
      </div>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <TodayCard
            key={item.id}
            item={item}
            canWrite={canWrite}
            onDone={onDone}
            onCall={onCall}
          />
        ))}
      </ul>
    </section>
  );
}

function TodayCard({
  item,
  canWrite,
  onDone,
  onCall,
}: {
  item: TodayItem;
  canWrite: boolean;
  onDone: (item: TodayItem) => void;
  onCall: (item: TodayItem) => void;
}) {
  const t = useTranslations("today");
  const locale = useLocale();

  // Contract gap (reported): the today payload is activity-only — contact
  // name/phone resolve per item through the verified chain
  // contact_id → contact, deal_id → deal → contact_id → contact.
  const deal = useQuery({
    queryKey: ["deal", item.deal_id],
    enabled: !item.contact_id && item.deal_id !== null,
    queryFn: async () => {
      const r = await getDeal(item.deal_id as string);
      if (!r.ok) throw new Error(r.code);
      return r.data;
    },
    retry: false,
    staleTime: 60_000,
  });
  const resolvedContactId = item.contact_id ?? deal.data?.contact_id ?? null;
  const contact = useQuery({
    queryKey: ["contact", resolvedContactId],
    enabled: resolvedContactId !== null,
    queryFn: async () => {
      const r = await getContact(resolvedContactId as string);
      if (!r.ok) throw new Error(r.code);
      return r.data;
    },
    retry: false,
    staleTime: 60_000,
  });
  const phone = contact.data?.primary_phone ?? null;
  const tel = phone ? telHref(phone) : null;
  const wa = phone ? waMeHref(phone) : null;
  // While the chain resolves, phone state is unknown — disabled without a
  // reason; once settled, disabled chips carry the accessible reason.
  const resolving = item.contact_id
    ? contact.isLoading
    : item.deal_id
      ? deal.isLoading || contact.isLoading
      : false;
  const phoneReason = resolving ? undefined : t("noPhone");
  return (
    <li className="rounded-md border border-border bg-surface-1 p-3">
      <p className="font-medium text-ink">{item.subject}</p>
      {contact.data?.name ? (
        <p className="mt-0.5 text-sm text-ink-muted">{contact.data.name}</p>
      ) : null}
      {item.due_at ? (
        <p className={`mt-0.5 text-xs ${item.overdue ? "text-warn" : "text-ink-muted"}`}>
          {formatDueTime(item.due_at, locale === "bn" ? "bn" : "en", item.overdue)}
        </p>
      ) : null}
      {item.body ? (
        <p className="mt-1 line-clamp-2 text-sm text-ink-muted">{item.body}</p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={!canWrite}
          onClick={() => onDone(item)}
          title={canWrite ? undefined : t("readOnly")}
          className="flex h-11 min-w-[44px] items-center gap-1.5 rounded-sm border border-border bg-surface-2 px-3 text-sm font-medium text-ink hover:bg-surface-2/70 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <CheckIcon />
          <span className="sr-only">{t("aria.done")}</span>
          {t("chips.done")}
        </button>
        {canWrite && tel ? (
          <a
            href={tel}
            onClick={() => onCall(item)}
            className="flex h-11 min-w-[44px] items-center gap-1.5 rounded-sm border border-border bg-surface-2 px-3 text-sm font-medium text-ink hover:bg-surface-2/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <PhoneIcon />
            {t("chips.call")}
          </a>
        ) : (
          <button
            type="button"
            disabled
            title={!canWrite ? t("readOnly") : phoneReason}
            className="flex h-11 min-w-[44px] items-center gap-1.5 rounded-sm border border-border bg-surface-2 px-3 text-sm font-medium text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <PhoneIcon />
            <span className="sr-only">{!canWrite ? t("readOnly") : phoneReason}</span>
            {t("chips.call")}
          </button>
        )}
        {canWrite && wa ? (
          <a
            href={wa}
            target="_blank"
            rel="noreferrer"
            className="flex h-11 min-w-[44px] items-center gap-1.5 rounded-sm border border-border bg-surface-2 px-3 text-sm font-medium text-ink hover:bg-surface-2/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <WhatsAppIcon />
            {t("chips.whatsapp")}
          </a>
        ) : (
          <button
            type="button"
            disabled
            title={!canWrite ? t("readOnly") : phoneReason}
            className="flex h-11 min-w-[44px] items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50 rounded-sm border border-border bg-surface-2 px-3 text-sm font-medium text-ink"
          >
            <WhatsAppIcon />
            <span className="sr-only">{!canWrite ? t("readOnly") : phoneReason}</span>
            {t("chips.whatsapp")}
          </button>
        )}
      </div>
    </li>
  );
}

export function TodaySkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="rounded-md border border-border bg-surface-1 p-3">
          <div className="h-4 w-40 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-2 h-3 w-24 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-3 h-11 w-64 rounded-sm bg-surface-2" />
        </div>
      ))}
    </div>
  );
}

export default function TodayScreen() {
  return (
    <ToastProvider>
      <TodayScreenInner />
    </ToastProvider>
  );
}

