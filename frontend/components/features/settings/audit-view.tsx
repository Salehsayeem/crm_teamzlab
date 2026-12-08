"use client";

import { useLocale, useTranslations } from "next-intl";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Btn, EmptyState } from "@/components/ui";
import { SkeletonRows } from "@/components/features/contacts/ui";
import PermissionDenied from "@/components/shell/permission-denied";
import { ReportsIcon } from "@/components/shell/icons";
import {
  AUDIT_ACTIONS,
  AUDIT_LIMIT_DEFAULT,
  AUDIT_ACTION_LABEL_KEYS,
  listAuditEvents,
  type AuditAction,
  type AuditEvent,
} from "@/lib/api/settings";
import type { Locale } from "@/lib/format";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { settingsAffordances } from "./roles";
import { StateError } from "./ui";
import { formatDateTime } from "@/lib/format";

/**
 * 02_AppFlow §2: /app/settings/audit — FR-905 display, OWNER-only (§2 row +
 * backend audit.read). Display-only: no export button, no aggregation — the
 * endpoint's `next_cursor` chains via keyset (a string only when the page
 * returned exactly `limit` rows), the action filter sources from the six
 * verified constants, ERR_INVALID_CURSOR gets its mapped line + Start over.
 * Since/until inclusive bounds exist on the endpoint but the tab doesn't
 * need them (report note) — no UI for them.
 */

/** Map a filter value to its i18n label key (next-intl splits on "."). */
export function actionLabelKey(action: string): string {
  return (AUDIT_ACTIONS as readonly string[]).includes(action)
    ? AUDIT_ACTION_LABEL_KEYS[action as AuditAction]
    : "unknown";
}

export function AuditTable({ items, locale }: { items: AuditEvent[]; locale: Locale }) {
  const t = useTranslations("settings.audit");
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colTime")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colAction")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colEntity")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colActor")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colIp")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((event) => (
            <tr key={event.id} className="border-b border-border">
              <td className="px-2 py-2 text-ink-muted">{formatDateTime(event.created_at, locale)}</td>
              <td className="px-2 py-2 font-medium text-ink">
                <span title={event.diff ? JSON.stringify(event.diff) : undefined}>
                  {actionLabelKey(event.action) === "unknown"
                    ? event.action
                    : t(`actions.${actionLabelKey(event.action)}`)}
                </span>
              </td>
              <td className="px-2 py-2 text-ink-muted">
                {event.entity ? `${event.entity} ${event.entity_id ? `#${event.entity_id.slice(0, 8)}` : ""}` : "—"}
              </td>
              <td className="px-2 py-2 text-ink-muted">
                {event.actor_type === "staff" ? t("actorStaff") : t("actorUser")}
                {event.actor_id ? ` · ${event.actor_id.slice(0, 8)}` : ""}
              </td>
              <td className="px-2 py-2 font-mono text-xs text-ink-muted">{event.ip ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------------------------------------- page container */

function AuditContainer() {
  const t = useTranslations("settings.audit");
  const terr = useTranslations("settings.errors");
  const codeText = (code: string): string =>
    terr.has(code) ? terr(code) : terr("ERR_HTTP");
  const queryClient = useQueryClient();
  const locale = useLocale() as Locale;
  const { number } = useFormatters();
  const [action, setAction] = useState("");

  const list = useInfiniteQuery({
    queryKey: ["audit", action],
    queryFn: async ({ pageParam }) => {
      const res = await listAuditEvents({
        limit: AUDIT_LIMIT_DEFAULT,
        cursor: pageParam ?? undefined,
        action: action || undefined,
      });
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const showSkeleton = useDelayedShow(list.isPending);
  const rows = (list.data?.pages ?? []).flatMap((p) => p.items);
  const filtered = action !== "";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h1 className="text-lg font-semibold text-ink">{t("title")}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t("subtitle")}</p>
        </div>
        <label className="ms-auto flex items-center gap-2 text-sm">
          <span className="font-medium text-ink">{t("filterLabel")}</span>
          <select
            className="h-11 rounded-sm border border-border bg-surface-0 px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            value={action}
            onChange={(e) => setAction(e.target.value)}
          >
            <option value="">{t("filterAll")}</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {actionLabelKey(a) === "unknown" ? a : t(`actions.${actionLabelKey(a)}`)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {list.isError ? (
        (() => {
          const code = list.error instanceof Error ? list.error.message : "ERR_HTTP";
          if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} ask="owner" />;
          return (
            <StateError
              message={codeText(code)}
              onRetry={
                code === "ERR_INVALID_CURSOR"
                  ? () => void queryClient.resetQueries({ queryKey: ["audit"] })
                  : () => void list.refetch()
              }
              retryLabel={code === "ERR_INVALID_CURSOR" ? t("startOver") : t("retry")}
            />
          );
        })()
      ) : list.isPending && !showSkeleton ? null : list.isPending ? (
        <SkeletonRows />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            icon={<ReportsIcon />}
            title={t("emptyFilteredTitle")}
            body={t("emptyFilteredBody")}
            action={t("emptyFilteredCta")}
            onAction={() => setAction("")}
          />
        ) : (
          <EmptyState
            icon={<ReportsIcon />}
            title={t("emptyTitle")}
            body={t("emptyBody")}
            action={t("emptyCta")}
            onAction={() => void list.refetch()}
          />
        )
      ) : (
        <>
          <p className="text-xs text-ink-muted">
            {t("loadedCount", { count: number(rows.length) })}
          </p>
          <AuditTable items={rows} locale={locale} />
          {list.hasNextPage ? (
            <div>
              <Btn
                variant="secondary"
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t("loadMore")}
              </Btn>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export default function AuditView() {
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = settingsAffordances(role);
  // §2 page-entry gate (client mirror): only the Owner fetches.
  if (!aff.tabs.includes("audit")) return <PermissionDenied code="ERR_FORBIDDEN" ask="owner" />;
  return <AuditContainer />;
}