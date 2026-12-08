"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import {
  deleteContact,
  getContact,
  listTimeline,
} from "@/lib/api/contacts";
import {
  getCompany,
  listMembers,
  listPipelines,
} from "@/lib/api/directory";
import { formatDateTime } from "@/lib/format";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { affordancesFor } from "./affordances";
import ContactForm from "./contact-form";
import {
  ActivityIcon,
  BackIcon,
  DealIcon,
  EditIcon,
  MessageIcon,
  PaymentIcon,
  TrashIcon,
  type BikriIcon,
} from "./icons";
import { Badge, Btn, EmptyState, SkeletonBlock } from "@/components/ui";
import { TextInput } from "./fields";
import { ToastProvider, useToast } from "@/components/shell/toast";
import Dialog from "@/components/ui";
import { accumulateTimeline, timelineMoney } from "./timeline-model";
import type { TimelineItem } from "@/lib/api/contacts";

/**
 * /app/contacts/[id] — contact 360 (FR-207, 02_AppFlow §2): identity fields,
 * edit (≤5 visible + disclosure via ContactForm), typed-confirmation delete
 * (§6), and the UNION timeline (activities ∪ messages ∪ payments ∪ deals)
 * with cursor "load more". Money renders via formatMoney only; bare UUIDs
 * resolve when the lookup is role-accessible (members: owner/admin;
 * pipelines: all roles; dues title is not in the payload — reported gap).
 * 404 ERR_NOT_FOUND covers other-tenant AND deleted contacts by design.
 */

export const DELETE_WORD = "DELETE";

const TIMELINE_PAGE = 25;

const ITEM_ICONS: Record<TimelineItem["type"], BikriIcon> = {
  activity: ActivityIcon,
  message: MessageIcon,
  payment: PaymentIcon,
  deal: DealIcon,
};

export default function ContactDetail({ id }: { id: string }) {
  return (
    <ToastProvider>
      <ContactDetailInner id={id} />
    </ToastProvider>
  );
}

function ContactDetailInner({ id }: { id: string }) {
  const t = useTranslations("contacts");
  const terr = useTranslations("contacts.errors");
  const tt = useTranslations("contacts.timeline");
  const { money, number } = useFormatters();
  const locale = useLocale() as "bn" | "en";
  const toast = useToast();
  const router = useRouter();
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = affordancesFor(role);

  const contact = useQuery({
    queryKey: ["contact", id],
    queryFn: async () => {
      const res = await getContact(id);
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });
  const timeline = useInfiniteQuery({
    queryKey: ["timeline", id],
    queryFn: async ({ pageParam }) => {
      const res = await listTimeline(id, { limit: TIMELINE_PAGE, cursor: pageParam ?? undefined });
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => {
      const res = await listMembers();
      return res.ok ? res.data : { items: [] };
    },
    retry: false,
    staleTime: 60_000,
  });
  const pipelines = useQuery({
    queryKey: ["pipelines"],
    queryFn: async () => {
      const res = await listPipelines();
      return res.ok ? res.data : [];
    },
    retry: false,
    staleTime: 60_000,
  });
  const companyId = contact.data?.company_id ?? null;
  const company = useQuery({
    queryKey: ["company", companyId],
    queryFn: async () => {
      const res = await getCompany(companyId as string);
      return res.ok ? res.data : null;
    },
    enabled: Boolean(companyId),
  });

  const memberById = useMemo(
    () => new Map((members.data?.items ?? []).map((m) => [m.user_id, m])),
    [members.data],
  );
  const stageNames = useMemo(() => {
    const stages = new Map<string, string>();
    const pipelinesMap = new Map<string, string>();
    for (const pl of pipelines.data ?? []) {
      pipelinesMap.set(pl.id, pl.name);
      for (const st of pl.stages) stages.set(st.id, st.name);
    }
    return { stages, pipelines: pipelinesMap };
  }, [pipelines.data]);

  const handleFor = (userId: string | null): string => {
    if (!userId) return "";
    const m = memberById.get(userId);
    return m?.phone ?? m?.email ?? userId.slice(0, 8);
  };

  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function doDelete() {
    setDeleting(true);
    const res = await deleteContact(id);
    setDeleting(false);
    if (res.ok) {
      toast.show({ kind: "success", message: t("toasts.deleted") });
      router.push("/app/contacts");
    } else {
      toast.show({
        kind: "error",
        message: terr.has(res.code) ? terr(res.code) : terr("ERR_HTTP"),
        retry: doDelete,
      });
    }
  }

  const showSkeleton = useDelayedShow(contact.isPending);

  if (contact.isPending && showSkeleton) {
    return (
      <div className="flex flex-col gap-4">
        <SkeletonBlock className="h-8 w-56" />
        <SkeletonBlock className="h-4 w-40" />
        <SkeletonBlock className="h-4 w-64" />
        <div className="mt-4 flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <SkeletonBlock key={i} className="h-14 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (contact.isPending) return null;

  if (contact.isError) {
    const code = contact.error instanceof Error ? contact.error.message : "ERR_HTTP";
    if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} />;
    if (code === "ERR_NOT_FOUND") {
      // Other-tenant AND deleted contacts are indistinguishable by design.
      return (
        <EmptyState
          icon={<BackIcon />}
          title={t("detail.notFoundTitle")}
          body={t("detail.notFoundBody")}
          action={t("detail.back")}
          onAction={() => router.push("/app/contacts")}
        />
      );
    }
    return (
      <section
        role="alert"
        className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6"
      >
        <p className="text-sm text-danger-text">
          {terr.has(code) ? terr(code) : terr("ERR_HTTP")}
        </p>
        <Btn variant="secondary" className="mt-3" onClick={() => void contact.refetch()}>
          {t("detail.retry")}
        </Btn>
      </section>
    );
  }

  const c = contact.data;
  const items = accumulateTimeline(timeline.data?.pages ?? []);
  const timelineErrMsg =
    timeline.error instanceof Error && terr.has(timeline.error.message)
      ? terr(timeline.error.message)
      : terr("ERR_HTTP");

  function itemTitle(item: TimelineItem): string {
    switch (item.type) {
      case "activity":
        return item.subject;
      case "message":
        return item.template_name ?? item.body;
      case "payment":
        return money(item.amount);
      case "deal":
        return item.title;
    }
  }

  /** Row headline: "title · money" for deal rows; payment's title IS the
   *  money (no other title in the payload), so it must never get the
   *  suffix — appending amount would print ৳X · ৳X. */
  function itemHeadline(item: TimelineItem): string {
    const amount = timelineMoney(item, { locale });
    return amount && item.type !== "payment"
      ? `${itemTitle(item)} · ${amount}`
      : itemTitle(item);
  }

  function itemMeta(item: TimelineItem): string {
    switch (item.type) {
      case "activity": {
        const parts = [tt(`activityType.${item.activity_type}`)];
        if (item.status === "done") parts.push(tt("statusDone"));
        if (item.due_at) parts.push(formatDateTime(item.due_at, locale));
        const who = handleFor(item.assignee_id);
        if (who) parts.push(who);
        return parts.join(" · ");
      }
      case "message":
        return [
          item.direction === "in" ? tt("directionIn") : tt("directionOut"),
          tt(`msgStatus.${item.status}`),
        ].join(" · ");
      case "payment":
        return [
          tt(`method.${item.method}`),
          item.paid_at ? formatDateTime(item.paid_at, locale) : "",
          item.note ?? "",
        ]
          .filter(Boolean)
          .join(" · ");
      case "deal": {
        const stage = item.stage_id ? stageNames.stages.get(item.stage_id) : undefined;
        const pipeline = item.pipeline_id
          ? stageNames.pipelines.get(item.pipeline_id)
          : undefined;
        return [
          tt(`dealStatus.${item.status}`),
          stage ?? tt("unresolvedStage"),
          pipeline ?? tt("unresolvedPipeline"),
        ].join(" · ");
      }
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href="/app/contacts"
          className="flex h-11 w-11 items-center justify-center rounded-sm text-ink-muted transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          aria-label={t("detail.back")}
        >
          <BackIcon />
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-ink">{c.name}</h1>
          {aff.canWrite ? (
            <div className="flex gap-2">
              <Btn variant="secondary" onClick={() => setEditOpen(true)}>
                <EditIcon className="h-4 w-4" />
                {t("detail.edit")}
              </Btn>
              <Btn
                variant="danger"
                onClick={() => {
                  setTyped("");
                  setDeleteOpen(true);
                }}
              >
                <TrashIcon className="h-4 w-4" />
                {t("detail.delete")}
              </Btn>
            </div>
          ) : null}
        </div>
        <div className="mt-2 flex flex-col gap-1 text-sm">
          {c.primary_phone ? (
            <p className="text-ink"><span className="text-ink-muted">{t("detail.phoneLabel")}: </span>{c.primary_phone}</p>
          ) : null}
          {c.secondary_phone ? (
            <p className="text-ink"><span className="text-ink-muted">{t("detail.phone2Label")}: </span>{c.secondary_phone}</p>
          ) : null}
          {c.email ? (
            <p className="text-ink"><span className="text-ink-muted">{t("detail.emailLabel")}: </span>{c.email}</p>
          ) : null}
          {c.address ? (
            <p className="text-ink"><span className="text-ink-muted">{t("detail.addressLabel")}: </span>{c.address}</p>
          ) : null}
          {company.data ? (
            <p className="text-ink"><span className="text-ink-muted">{t("detail.companyLabel")}: </span>{company.data.name}</p>
          ) : null}
          {c.owner_id ? (
            <p className="text-ink">
              <span className="text-ink-muted">{t("detail.ownerLabel")}: </span>
              {handleFor(c.owner_id)}
            </p>
          ) : null}
          {c.tags.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {c.tags.map((tag) => (
                <Badge key={tag} variant="brand">{tag}</Badge>
              ))}
            </div>
          ) : null}
          <p className="mt-1 text-xs text-ink-muted">
            {t("detail.createdLabel", { date: formatDateTime(c.created_at, locale) })}
          </p>
        </div>
      </div>
      <section aria-label={t("detail.timelineTitle")} className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold text-ink">{t("detail.timelineTitle")}</h2>
        {timeline.isPending && showSkeleton ? (
          <div className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <SkeletonBlock key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : timeline.isError && items.length === 0 ? (
          // §4 exclusivity: a failed FIRST fetch is an error, never the
          // teaching empty (list screen precedent, contacts-view.tsx).
          <section
            role="alert"
            className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6"
          >
            <p className="text-sm text-danger-text">{timelineErrMsg}</p>
            <Btn variant="secondary" className="mt-3" onClick={() => void timeline.refetch()}>
              {t("detail.retry")}
            </Btn>
          </section>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<BackIcon />}
            title={t("timelineEmpty.title")}
            body={t("timelineEmpty.body")}
            action={aff.canWrite ? t("timelineEmpty.ctaEdit") : t("timelineEmpty.ctaBack")}
            onAction={aff.canWrite ? () => setEditOpen(true) : () => router.push("/app/contacts")}
          />
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {items.map((item) => {
                const ItemIcon = ITEM_ICONS[item.type];
                return (
                  <li
                    key={item.id}
                    className="flex items-start gap-3 rounded-sm border border-border bg-surface-1 p-3"
                  >
                    <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-soft text-brand-soft-text">
                      <ItemIcon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">
                        {itemHeadline(item)}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-ink-muted">{itemMeta(item)}</p>
                    </div>
                    <span className="shrink-0 text-xs text-ink-muted">
                      {formatDateTime(item.event_at, locale)}
                    </span>
                  </li>
                );
              })}
            </ul>
            {timeline.hasNextPage ? (
              <Btn
                variant="secondary"
                loading={timeline.isFetchingNextPage}
                onClick={() => void timeline.fetchNextPage()}
              >
                {t("detail.loadMore", { count: number(items.length) })}
              </Btn>
            ) : null}
            {timeline.isError ? (
              <p role="alert" className="text-sm text-danger-text">
                {timelineErrMsg}
              </p>
            ) : null}
          </>
        )}
      </section>

      <Dialog open={editOpen} onClose={() => setEditOpen(false)} title={t("form.editTitle")} closeLabel={t("dialog.close")}>
        <ContactForm
          contact={c}
          onSaved={() => {
            setEditOpen(false);
            toast.show({ kind: "success", message: t("toasts.updated") });
            void contact.refetch();
          }}
        />
      </Dialog>
      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={t("detail.deleteTitle")}
        closeLabel={t("dialog.close")}
        backdropCloses={false}
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-muted">{t("detail.deleteBody", { name: c.name })}</p>
          <TextInput
            htmlFor="delete-typed"
            label={t("detail.typedConfirmLabel")}
            placeholder={DELETE_WORD}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Btn variant="secondary" onClick={() => setDeleteOpen(false)}>{t("detail.cancel")}</Btn>
            <Btn
              variant="danger"
              disabled={typed !== DELETE_WORD || deleting}
              loading={deleting}
              onClick={() => void doDelete()}
            >
              {t("detail.delete")}
            </Btn>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
