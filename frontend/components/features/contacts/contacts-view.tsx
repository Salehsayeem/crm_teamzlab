"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import {
  bulkContacts,
  exportAllContacts,
  listContacts,
  MAX_BULK_IDS,
  type BulkAction,
} from "@/lib/api/contacts";
import { listMembers } from "@/lib/api/directory";
import {
  createView,
  deleteView,
  filterToViewQuery,
  listViews,
  updateView,
  viewQueryToFilter,
} from "@/lib/api/views";
import { useSessionStore } from "@/lib/session";
import { isNoopNavigation } from "@/lib/url-sync";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { affordancesFor } from "./affordances";
import ContactForm from "./contact-form";
import ImportWizard, { saveBlob } from "./import-wizard";
import { SelectField, TextInput } from "./fields";
import { InboxIcon, PlusIcon, SearchIcon } from "./icons";
import { Badge, Btn, EmptyState } from "@/components/ui";
import { SkeletonRows } from "@/components/ui";
import Dialog from "@/components/ui";
import { ToastProvider, useToast } from "@/components/shell/toast";

/**
 * /app/contacts list screen (P3.8, 02_AppFlow §2): table with search +
 * owner/tag filters, saved views (personal, server-side), bulk bar above the
 * table on ≥1 selection (§5) with the 500-id cap handled by capping the
 * selection (surfaced to the owner at the UX gate), Import (write roles) and
 * Export (FR-204: every role, always visible) in the toolbar, and all four §4
 * states. Filters live in the URL so back from the detail page preserves them
 * (§6). Host wrapping components stay inside ToastProvider.
 */

export type ContactFilters = { query: string; owner_id: string; tag: string };

export function filtersFromParams(sp: URLSearchParams): ContactFilters {
  return {
    query: sp.get("q") ?? "",
    owner_id: sp.get("owner") ?? "",
    tag: sp.get("tag") ?? "",
  };
}

export function filtersToSearchParams(f: ContactFilters): URLSearchParams {
  const sp = new URLSearchParams();
  if (f.query) sp.set("q", f.query);
  if (f.owner_id) sp.set("owner", f.owner_id);
  if (f.tag) sp.set("tag", f.tag);
  return sp;
}

export function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

const PAGE_LIMIT = 25;
/** Typed confirmation word for destructive contact deletes (02_AppFlow §6) — locale-neutral. */
export const DELETE_WORD = "DELETE";

function ContactsViewInner() {
  const t = useTranslations("contacts");
  const terr = useTranslations("contacts.errors");
  const tn = useTranslations("shell");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { number } = useFormatters();
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = affordancesFor(role);
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();

  const [filters, setFilters] = useState<ContactFilters>(() =>
    filtersFromParams(new URLSearchParams(searchParams.toString())),
  );
  const debouncedQuery = useDebounced(filters.query, 300);

  // §6: filters ride the URL so back from a detail page preserves them.
  useEffect(() => {
    const sp = filtersToSearchParams({ ...filters, query: debouncedQuery });
    const qs = sp.toString();
    const target = qs ? `/app/contacts?${qs}` : "/app/contacts";
    if (isNoopNavigation(target, window.location)) return;
    router.replace(target, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debouncedQuery intentionally stands in for filters.query
  }, [debouncedQuery, filters.owner_id, filters.tag, router]);

  const [selection, setSelection] = useState<string[]>([]);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewName, setViewName] = useState("");
  const [activeViewId, setActiveViewId] = useState("");
  const [assignOpen, setAssignOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [assignee, setAssignee] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [busy, setBusy] = useState(false);

  const list = useInfiniteQuery({
    queryKey: ["contacts", debouncedQuery, filters.owner_id, filters.tag],
    queryFn: async ({ pageParam }) => {
      const res = await listContacts({
        query: debouncedQuery || undefined,
        owner_id: filters.owner_id || undefined,
        tag: filters.tag || undefined,
        limit: PAGE_LIMIT,
        cursor: pageParam ?? undefined,
      });
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const views = useQuery({
    queryKey: ["views"],
    queryFn: async () => {
      const res = await listViews();
      return res.ok ? res.data : [];
    },
    enabled: aff.canManageViews,
  });
  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => {
      const res = await listMembers();
      return res.ok ? res.data : { items: [] };
    },
    retry: false, // member/viewer 403 is an expected degrade (bare ids shown)
    staleTime: 60_000,
  });

  const rows = useMemo(
    () => (list.data?.pages ?? []).flatMap((p) => p.items),
    [list.data],
  );
  const tagOptions = useMemo(
    () => Array.from(new Set(rows.flatMap((c) => c.tags))).sort(),
    [rows],
  );
  const memberById = useMemo(
    () => new Map((members.data?.items ?? []).map((m) => [m.user_id, m])),
    [members.data],
  );
  const activeView = (views.data ?? []).find((v) => v.id === activeViewId);
  const overCap = selection.length > MAX_BULK_IDS;
  const showSkeleton = useDelayedShow(list.isPending);

  function setFilter(patch: Partial<ContactFilters>) {
    setFilters((f) => ({ ...f, ...patch }));
    setSelection([]); // selection never survives a filter change
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelection((sel) =>
      checked
        ? sel.includes(id) || sel.length >= MAX_BULK_IDS
          ? sel
          : [...sel, id]
        : sel.filter((x) => x !== id),
    );
  }

  async function runExport() {
    setExporting(true);
    const res = await exportAllContacts();
    setExporting(false);
    if (!res.ok) {
      toast.show({ kind: "error", message: codeText(res.code), retry: runExport });
      return;
    }
    const lines = res.data.csv.trimEnd().split("\n");
    saveBlob(new Blob([res.data.csv], { type: "text/csv" }), "contacts.csv");
    toast.show({
      kind: "success",
      message: t("toasts.exported", { count: number(Math.max(0, lines.length - 1)) }),
    });
  }

  function applyView(id: string) {
    setActiveViewId(id);
    const v = (views.data ?? []).find((x) => x.id === id);
    const f = v ? viewQueryToFilter(v.query) : {};
    setFilters({ query: f.query ?? "", owner_id: f.owner_id ?? "", tag: f.tag ?? "" });
  }

  async function saveCurrentView() {
    const name = viewName.trim();
    if (!name) return;
    const res = await createView(name, filterToViewQuery({ ...filters, query: debouncedQuery }));
    if (res.ok) {
      setActiveViewId(res.data.id);
      setSaveViewOpen(false);
      setViewName("");
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      toast.show({ kind: "success", message: t("toasts.viewSaved") });
    } else {
      toast.show({ kind: "error", message: codeText(res.code), retry: saveCurrentView });
    }
  }

  async function updateCurrentView() {
    if (!activeView) return;
    const res = await updateView(activeView.id, {
      query: filterToViewQuery({ ...filters, query: debouncedQuery }),
    });
    if (res.ok) {
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      toast.show({ kind: "success", message: t("toasts.viewUpdated") });
    } else {
      toast.show({ kind: "error", message: codeText(res.code), retry: updateCurrentView });
    }
  }

  async function removeCurrentView() {
    if (!activeView) return;
    const res = await deleteView(activeView.id);
    if (res.ok) {
      setActiveViewId("");
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      toast.show({ kind: "success", message: t("toasts.viewDeleted") });
    } else {
      toast.show({ kind: "error", message: codeText(res.code), retry: removeCurrentView });
    }
  }

  async function applyBulk(
    action: BulkAction,
    opts: { owner_id?: string; tags?: string[] } = {},
  ) {
    setBusy(true);
    const res = await bulkContacts(action, selection, opts);
    setBusy(false);
    if (!res.ok) {
      toast.show({
        kind: "error",
        message: codeText(res.code),
        retry: () => void applyBulk(action, opts),
      });
      return;
    }
    setAssignOpen(false);
    setTagOpen(false);
    setDeleteOpen(false);
    setTyped("");
    setSelection([]);
    void list.refetch();
    toast.show({
      kind: "success",
      message: t("toasts.bulkUpdated", { count: number(res.data.updated) }),
    });
  }

  const hasAnyFilter = Boolean(filters.owner_id || filters.tag || debouncedQuery);

  return (
    <div className="flex flex-col gap-4">
        {/* P4.7 axe gate: the page h1 (the shell header h1 is mobile-only). */}
        <h1 className="sr-only">{tn("nav.contacts")}</h1>
        {/* Toolbar: search, filters, saved views, New/Import/Export. Export is
            always visible (FR-204, all roles); Import follows contacts.write. */}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <TextInput
              htmlFor="contacts-search"
              type="search"
              placeholder={t("list.searchPlaceholder")}
              aria-label={t("list.searchLabel")}
              value={filters.query}
              onChange={(e) => setFilter({ query: e.target.value })}
            />
          </div>
          {memberById.size > 0 ? (
            <SelectField htmlFor="contacts-owner" aria-label={t("list.filterOwner")} className="w-44" value={filters.owner_id} onChange={(e) => setFilter({ owner_id: e.target.value })}>
              <option value="">{t("list.filterOwnerAll")}</option>
              {(members.data?.items ?? [])
                .filter((m) => m.status === "active")
                .map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.phone ?? m.email ?? m.user_id.slice(0, 8)}
                  </option>
                ))}
            </SelectField>
          ) : null}
          <SelectField htmlFor="contacts-tag" aria-label={t("list.filterTag")} className="w-40" value={filters.tag} onChange={(e) => setFilter({ tag: e.target.value })}>
            <option value="">{t("list.filterTagAll")}</option>
            {tagOptions.map((tag) => (
              <option key={tag} value={tag}>{tag}</option>
            ))}
          </SelectField>
          {aff.canManageViews ? (
            <div className="flex flex-wrap items-center gap-2">
              <SelectField htmlFor="contacts-views" aria-label={t("views.label")} className="w-44" value={activeViewId} onChange={(e) => applyView(e.target.value)}>
                <option value="">{t("views.none")}</option>
                {(views.data ?? []).map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </SelectField>
              <Btn variant="ghost" onClick={() => { setViewName(""); setSaveViewOpen(true); }}>
                {t("views.save")}
              </Btn>
              {activeView ? (
                <>
                  <Btn variant="ghost" onClick={() => void updateCurrentView()}>{t("views.update")}</Btn>
                  <Btn variant="ghost" onClick={() => void removeCurrentView()}>{t("views.delete")}</Btn>
                </>
              ) : null}
            </div>
          ) : null}
          <div className="ms-auto flex gap-2">
            {aff.canWrite ? (
              <Btn variant="secondary" onClick={() => setNewOpen(true)}>
                <PlusIcon className="h-4 w-4" />
                {t("toolbar.new")}
              </Btn>
            ) : null}
            {aff.canImport ? (
              <Btn variant="secondary" onClick={() => setWizardOpen(true)}>
                {t("toolbar.import")}
              </Btn>
            ) : null}
            <Btn variant="secondary" loading={exporting} onClick={() => void runExport()}>
              {t("toolbar.export")}
            </Btn>
          </div>
        </div>

        {/* §5: bulk bar appears ABOVE the table on ≥1 selection. */}
        {aff.canWrite && selection.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-1 p-2">
            <span className="text-sm font-medium text-ink">
              {t("bulk.selected", { count: number(selection.length) })}
            </span>
            <Btn variant="secondary" disabled={overCap || busy} onClick={() => setAssignOpen(true)}>
              {t("bulk.assignOwner")}
            </Btn>
            <Btn variant="secondary" disabled={overCap || busy} onClick={() => setTagOpen(true)}>
              {t("bulk.addTags")}
            </Btn>
            <Btn variant="danger" disabled={overCap || busy} onClick={() => { setTyped(""); setDeleteOpen(true); }}>
              {t("bulk.delete")}
            </Btn>
            {overCap ? <span className="text-xs text-warn">{t("bulk.capHint", { count: number(MAX_BULK_IDS) })}</span> : null}
            <Btn variant="ghost" onClick={() => setSelection([])}>{t("bulk.clear")}</Btn>
          </div>
        ) : null}

        {/* §4 states: error / loading skeleton / empty (teaching) / table. */}
        {list.isError ? (
          (() => {
            const code = list.error instanceof Error ? list.error.message : "ERR_HTTP";
            if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} />;
            return (
              <section
                role="alert"
                className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6"
              >
                <p className="text-sm text-danger-text">{codeText(code)}</p>
                <Btn variant="secondary" className="mt-3" onClick={() => void list.refetch()}>
                  {t("list.retry")}
                </Btn>
              </section>
            );
          })()
        ) : list.isPending ? (
          showSkeleton ? <SkeletonRows /> : null
        ) : rows.length === 0 ? (
          hasAnyFilter ? (
            <EmptyState
              icon={<SearchIcon />}
              title={t("empty.noMatchTitle")}
              body={t("empty.noMatchBody")}
              action={t("empty.noMatchCta")}
              onAction={() => setFilter({ query: "", owner_id: "", tag: "" })}
            />
          ) : (
            <EmptyState
              icon={<InboxIcon />}
              title={t("empty.title")}
              body={t("empty.body")}
              action={aff.canWrite ? t("empty.ctaImport") : t("empty.ctaExport")}
              onAction={aff.canWrite ? () => setWizardOpen(true) : () => void runExport()}
            />
          )
        ) : (
          <>
            <p className="text-xs text-ink-muted">
              {t("list.showingCount", { count: number(rows.length) })}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface-2">
                    {aff.canWrite ? (
                      <th scope="col" className="px-2 py-2">
                        <input
                          type="checkbox"
                          aria-label={t("list.selectAll")}
                          className="h-4 w-4 accent-(--brand)"
                          checked={rows.length > 0 && rows.every((r) => selection.includes(r.id))}
                          onChange={(e) =>
                            setSelection(
                              e.target.checked
                                ? rows
                                    .filter((r) => selection.includes(r.id) || selection.length < MAX_BULK_IDS)
                                    .map((r) => r.id)
                                : [],
                            )
                          }
                        />
                      </th>
                    ) : null}
                    <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("list.colName")}</th>
                    <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("list.colPhone")}</th>
                    <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("list.colEmail")}</th>
                    <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("list.colTags")}</th>
                    <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("list.colOwner")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const selected = selection.includes(row.id);
                    return (
                      <tr
                        key={row.id}
                        className={`border-b border-border transition-colors duration-(--dur-fast) ${
                          selected ? "bg-brand-soft text-brand-soft-text" : "hover:bg-surface-2"
                        }`}
                      >
                        {aff.canWrite ? (
                          <td className="px-2">
                            <input
                              type="checkbox"
                              aria-label={t("list.selectRow", { name: row.name })}
                              className="h-4 w-4 accent-(--brand)"
                              checked={selected}
                              onChange={(e) => toggleSelected(row.id, e.target.checked)}
                            />
                          </td>
                        ) : null}
                        <td className="px-2 py-2 font-medium">
                          <Link
                            href={`/app/contacts/${row.id}`}
                            className="text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                          >
                            {row.name}
                          </Link>
                        </td>
                        <td className="px-2 py-2 text-ink">{row.primary_phone ?? "—"}</td>
                        <td className="px-2 py-2 text-ink">{row.email ?? "—"}</td>
                        <td className="px-2 py-2">
                          <div className="flex flex-wrap gap-1">
                            {row.tags.slice(0, 3).map((tag) => (
                              <Badge key={tag} variant="neutral">{tag}</Badge>
                            ))}
                            {row.tags.length > 3 ? (
                              <Badge variant="neutral">+{number(row.tags.length - 3)}</Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-ink-muted">
                          {row.owner_id
                            ? memberById.get(row.owner_id)?.phone ??
                              memberById.get(row.owner_id)?.email ??
                              row.owner_id.slice(0, 8)
                            : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {list.hasNextPage ? (
              <Btn
                variant="secondary"
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t("list.loadMore")}
              </Btn>
            ) : null}
          </>
        )}

        <Dialog open={newOpen} onClose={() => setNewOpen(false)} title={t("form.createTitle")} closeLabel={t("dialog.close")}>
          <ContactForm
            onSaved={() => {
              setNewOpen(false);
              void queryClient.invalidateQueries({ queryKey: ["contacts"] });
              toast.show({ kind: "success", message: t("toasts.created") });
            }}
          />
        </Dialog>
        <ImportWizard
          open={wizardOpen}
          onClose={() => setWizardOpen(false)}
          onImported={() => void queryClient.invalidateQueries({ queryKey: ["contacts"] })}
        />
        <Dialog open={saveViewOpen} onClose={() => setSaveViewOpen(false)} title={t("views.saveTitle")} closeLabel={t("dialog.close")}>
          <div className="flex flex-col gap-3">
            <TextInput
              htmlFor="view-name"
              label={t("views.nameLabel")}
              maxLength={120}
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
            />
            <p className="text-xs text-ink-muted">{t("views.saveHint")}</p>
            <div className="flex justify-end">
              <Btn onClick={() => void saveCurrentView()} disabled={!viewName.trim()}>
                {t("views.save")}
              </Btn>
            </div>
          </div>
        </Dialog>
        <Dialog open={assignOpen} onClose={() => setAssignOpen(false)} title={t("bulk.assignTitle")} closeLabel={t("dialog.close")}>
          <div className="flex flex-col gap-3">
            {memberById.size > 0 ? (
              <SelectField
                htmlFor="bulk-assignee"
                label={t("bulk.assigneeLabel")}
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              >
                <option value="">{t("bulk.assigneePick")}</option>
                {(members.data?.items ?? [])
                  .filter((m) => m.status === "active")
                  .map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.phone ?? m.email ?? m.user_id.slice(0, 8)}
                    </option>
                  ))}
              </SelectField>
            ) : (
              <p className="text-sm text-ink-muted">{t("bulk.assignUnavailable")}</p>
            )}
            <div className="flex justify-end gap-2">
              <Btn variant="secondary" onClick={() => setAssignOpen(false)}>{t("bulk.cancel")}</Btn>
              <Btn
                disabled={!assignee || busy}
                loading={busy}
                onClick={() => void applyBulk("assign_owner", { owner_id: assignee })}
              >
                {t("bulk.apply")}
              </Btn>
            </div>
          </div>
        </Dialog>
        <Dialog open={tagOpen} onClose={() => setTagOpen(false)} title={t("bulk.tagTitle")} closeLabel={t("dialog.close")}>
          <div className="flex flex-col gap-3">
            <TextInput
              htmlFor="bulk-tags"
              label={t("bulk.tagLabel")}
              hint={t("bulk.tagHint")}
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Btn variant="secondary" onClick={() => setTagOpen(false)}>{t("bulk.cancel")}</Btn>
              <Btn
                disabled={!tagInput.trim() || busy}
                loading={busy}
                onClick={() =>
                  void applyBulk("tag", {
                    tags: tagInput.split(",").map((s) => s.trim()).filter(Boolean),
                  })
                }
              >
                {t("bulk.apply")}
              </Btn>
            </div>
          </div>
        </Dialog>
        <Dialog
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          title={t("bulk.deleteTitle")} closeLabel={t("dialog.close")}
          backdropCloses={false}
        >
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink-muted">{t("bulk.deleteBody", { count: number(selection.length) })}</p>
            <TextInput
              htmlFor="bulk-delete-typed"
              label={t("bulk.typedConfirmLabel")}
              placeholder={DELETE_WORD}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Btn variant="secondary" onClick={() => setDeleteOpen(false)}>{t("bulk.cancel")}</Btn>
              <Btn
                variant="danger"
                disabled={typed !== DELETE_WORD || busy}
                loading={busy}
                onClick={() => void applyBulk("delete")}
              >
                {t("bulk.delete")}
              </Btn>
            </div>
          </div>
        </Dialog>
      </div>
  );
}

/** FE-1: the provider lives HERE — useToast() in Inner's body needs an ancestor provider on first mount. */
export default function ContactsView() {
  return (
    <ToastProvider>
      <ContactsViewInner />
    </ToastProvider>
  );
}
