"use client";

import { useTranslations, useLocale } from "next-intl";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { formatDateTime } from "@/lib/format";
import {
  convertEntry,
  dismissEntry,
  listInbox,
  resolveEntry,
  type ApiResult,
  type ConvertResult,
  type InboxEntry,
  type InboxListPage,
  type InboxStatus,
} from "@/lib/api/inbox";
import { affordancesFor } from "./affordances";
import CaptureDialog from "./capture-dialog";
import Dialog, { useIsDesktop } from "@/components/ui";
import { Press } from "@/components/motion";
import ErrorBanner from "./error-banner";
import { CheckIcon, InboxIcon, XCircleIcon } from "./icons";
import { INBOX_TABS, removeEntry, triageErrorKind } from "./model";
import ThreadPanel from "./thread-panel";
import { Btn, EmptyState } from "@/components/ui";
import { SkeletonRows } from "./ui";

/**
 * /app/inbox (P3.13, 02_AppFlow §2): lead-inbox triage (FR-305/FR-501) +
 * WhatsApp threads (FR-502) + capture-to-deal chip with the editable
 * server-supplied suggestion (FR-503). Two-pane desktop, §5 sheet on mobile;
 * all four §4 states; optimistic triage removal with revert-on-error (P3.9
 * discipline, feature-local; sweep flag). Viewer keeps the read-only inbox
 * (list + thread read = contacts.read, all roles) — triage/send affordances
 * hidden by the role mirror; any backend 403 renders the shared §4 denied
 * panel. Copy never claims WhatsApp connectivity or live delivery (rule 12);
 * the suggestion is a suggestion, never "AI" (01_PRD §5).
 */

const PAGE_LIMIT = 25;

export default function InboxView() {
  const t = useTranslations("inbox");
  const terr = useTranslations("inbox.errors");
  const tn = useTranslations("shell");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = affordancesFor(role);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<InboxStatus>("new");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState<InboxEntry | null>(null);
  const [banner, setBanner] = useState<{
    kind: "error" | "info";
    message: string;
    retry?: () => void;
  } | null>(null);
  const [denied, setDenied] = useState(false);
  const isDesktop = useIsDesktop();

  const list = useInfiniteQuery({
    // Triage list (FR-305/FR-501): newest first, keyset cursor, status filter
    // mapping 1:1 to the API status enum.
    queryKey: ["inbox", status],
    queryFn: async ({ pageParam }) => {
      const res = await listInbox({
        status,
        limit: PAGE_LIMIT,
        cursor: pageParam ?? undefined,
      });
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const showSkeleton = useDelayedShow(list.isPending);
  const rows = list.data ? list.data.pages.flatMap((p) => p.items) : [];
  const selected = rows.find((e) => e.id === selectedId) ?? null;

  function openEntry(entry: InboxEntry) {
    setSelectedId(entry.id);
    // Non-desktop opens the §5 sheet; desktop swaps the aside pane.
    if (!isDesktop) setMobileOpen(true);
  }

  function switchTab(tab: InboxStatus) {
    setStatus(tab);
    setBanner(null);
  }

  function handleTriageError(code: string, retry: () => void) {
    const kind = triageErrorKind(code);
    if (kind === "denied") {
      setDenied(true);
      return;
    }
    if (kind === "conflict") {
      // 409 already-triaged maps to a handled-elsewhere refresh, NOT Retry.
      void queryClient.invalidateQueries({ queryKey: ["inbox"] });
      setBanner({ kind: "info", message: terr("ERR_CONFLICT") });
      return;
    }
    setBanner({ kind: "error", message: codeText(code), retry });
  }

  async function withOptimisticRemoval<T>(
    entry: InboxEntry,
    act: (id: string) => Promise<ApiResult<T>>,
  ): Promise<ApiResult<T>> {
    const key = ["inbox", status];
    const prev = queryClient.getQueryData<InfiniteData<InboxListPage>>(key);
    if (prev) {
      queryClient.setQueryData(key, { ...prev, pages: removeEntry(prev.pages, entry.id) });
    }
    const res = await act(entry.id);
    if (!res.ok) {
      if (prev) queryClient.setQueryData(key, prev);
      handleTriageError(res.code, () => void withOptimisticRemoval(entry, act));
      return res;
    }
    void queryClient.invalidateQueries({ queryKey: ["inbox"] });
    return res;
  }

  async function runTriage(
    entry: InboxEntry,
    act: (id: string) => Promise<ApiResult<unknown>>,
    successKey?: "resolved" | "dismissed",
  ) {
    const res = await withOptimisticRemoval(entry, act);
    if (res.ok && successKey) {
      setBanner({ kind: "info", message: t(`banners.${successKey}`) });
    }
  }

  async function runConvert(name: string | null): Promise<ApiResult<ConvertResult>> {
    const entry = convertTarget;
    if (!entry) return { ok: false, code: "ERR_HTTP" };
    const res = await withOptimisticRemoval(entry, (id) => convertEntry(id, name));
    if (res.ok) {
      setBanner({ kind: "info", message: t("banners.dealCreated") });
    }
    return res;
  }

  const hasOlderList = list.hasNextPage;


  const dialogTitle = selected
    ? selected.contact_name ?? selected.contact_phone ?? t("entry.unnamed")
    : t("thread.unnamed");

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
      {/* P4.7 axe gate: the page h1 (the shell header h1 is mobile-only). */}
      <h1 className="sr-only">{tn("nav.inbox")}</h1>
      <section aria-label={t("list.aria")} className="flex flex-col gap-3">
        {denied ? (
          <PermissionDenied code="ERR_FORBIDDEN" />
        ) : (
          <>
            {banner ? (
              <ErrorBanner
                kind={banner.kind}
                message={banner.message}
                retry={banner.retry}
                onDismiss={() => { setBanner(null); }}
              />
            ) : null}
            <div role="group" aria-label={t("tabs.aria")} className="flex gap-2">
              {INBOX_TABS.map((tab) => (
                <Press
                  key={tab}
                  onClick={() => { switchTab(tab); }}
                  aria-pressed={status === tab}
                  className={
                    "h-11 rounded-sm px-3 text-sm font-medium transition-colors duration-(--dur-fast) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring " +
                    (status === tab
                      ? "bg-surface-2 text-ink"
                      : "text-ink-muted hover:bg-surface-2 hover:text-ink")
                  }
                >
                  {t(`tabs.${tab}`)}
                </Press>
              ))}
            </div>
            {showSkeleton ? (
              <SkeletonRows />
            ) : list.isError ? (
              (list.error as Error).message === "ERR_FORBIDDEN" ? (
                <PermissionDenied code={(list.error as Error).message} />
              ) : (
                <ErrorBanner
                  message={codeText((list.error as Error).message)}
                  retry={() => { void list.refetch(); }}
                />
              )
            ) : rows.length === 0 ? (
              <EmptyState
                icon={<InboxIcon className="h-6 w-6" />}
                title={t(`empty.${status}Title`)}
                body={t(`empty.${status}Body`)}
                action={t("empty.refresh")}
                onAction={() => { void list.refetch(); }}
              />
            ) : (
              <ul className="flex flex-col gap-2">
                {rows.map((entry) => (
                  <EntryRow
                    key={entry.id}
                    entry={entry}
                    canTriage={aff.canTriage}
                    onOpen={() => { openEntry(entry); }}
                    onConvertOpen={() => { setConvertTarget(entry); }}
                    onResolve={() => { void runTriage(entry, resolveEntry, "resolved"); }}
                    onDismiss={() => { void runTriage(entry, dismissEntry, "dismissed"); }}
                  />
                ))}
              </ul>
            )}
            {hasOlderList && !list.isError ? (
              <div className="flex justify-center">
                <Btn
                  variant="secondary"
                  loading={list.isFetchingNextPage}
                  onClick={() => { void list.fetchNextPage(); }}
                >
                  {t("list.loadMore")}
                </Btn>
              </div>
            ) : null}
          </>
        )}
      </section>
      {/* P4.7 axe gate: label the pane so it is a distinguishable
          complementary landmark (shell rail aside carries nav.primary). */}
      <aside aria-label={t("thread.aria")} className="hidden lg:block">
        {selected ? (
          <ThreadPanel entry={selected} canSend={aff.canSend} />
        ) : (
          <div className="rounded-md border border-border bg-surface-1 p-8 text-center text-sm text-ink-muted">
            {t("thread.placeholder")}
          </div>
        )}
      </aside>
      {convertTarget ? (
        <CaptureDialog
          key={convertTarget.id}
          entry={convertTarget}
          onConvert={runConvert}
          onClose={() => { setConvertTarget(null); }}
        />
      ) : null}
      <Dialog
        open={mobileOpen && selected !== null && !isDesktop}
        title={dialogTitle} closeLabel={t("dialog.close")}
        onClose={() => { setMobileOpen(false); }}
      >
        {selected ? <ThreadPanel entry={selected} canSend={aff.canSend} chromeless /> : null}
      </Dialog>
    </div>
  );
}
/** One triage row: contact, snippet, time, and (new + canTriage) the §3 chips. */
export function EntryRow({
  entry,
  canTriage,
  onOpen,
  onConvertOpen,
  onResolve,
  onDismiss,
}: {
  entry: InboxEntry;
  canTriage: boolean;
  onOpen: () => void;
  onConvertOpen: () => void;
  onResolve: () => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("inbox");
  const locale = useLocale() as "bn" | "en";
  const name =
    entry.contact_name ?? entry.contact_phone ?? t("entry.unnamed");
  return (
    <li className="flex flex-col gap-2 rounded-sm border border-border bg-surface-1 p-3">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-col items-start gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        <span className="flex w-full items-center gap-2">
          <span className="truncate text-sm font-medium text-ink">{name}</span>
          <span className="ml-auto shrink-0 text-xs text-ink-muted">
            {formatDateTime(entry.created_at, locale)}
          </span>
        </span>
        {entry.contact_phone ? (
          <span className="text-xs text-ink-muted">{entry.contact_phone}</span>
        ) : null}
        {entry.snippet ? (
          <span className="line-clamp-2 text-sm text-ink-muted">{entry.snippet}</span>
        ) : null}
      </button>
      {entry.status === "new" && canTriage ? (
        <div className="flex flex-wrap gap-2">
          <Press
            onClick={onConvertOpen}
            className="flex h-11 items-center rounded-sm bg-brand px-3 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("entry.createDeal")}
          </Press>
          <Press
            onClick={onResolve}
            aria-label={t("entry.resolve")}
            className="flex h-11 items-center gap-1.5 rounded-sm border border-border px-3 text-sm text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <CheckIcon className="h-4 w-4" />
            <span>{t("entry.resolve")}</span>
          </Press>
          <Press
            onClick={onDismiss}
            aria-label={t("entry.dismiss")}
            className="flex h-11 items-center gap-1.5 rounded-sm border border-border px-3 text-sm text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <XCircleIcon className="h-4 w-4" />
            <span>{t("entry.dismiss")}</span>
          </Press>
        </div>
      ) : null}
    </li>
  );
}
