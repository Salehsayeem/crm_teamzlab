"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import { listDues, type DuesRow, type DuesStatus } from "@/lib/api/dues";
import { listContacts } from "@/lib/api/contacts";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import {
  BUCKET_ORDER,
  agingBadgeVariant,
  bucketLabelKey,
  groupRowsByContact,
} from "./model";
import { LedgerIcon } from "./icons";
import { Badge, Btn, EmptyState } from "@/components/ui";
import { ErrorBanner, SkeletonRows } from "./ui";

/**
 * /app/dues dashboard (FR-603, 02_AppFlow §2: Owner/Admin/Viewer): summary
 * tiles (outstanding + overdue), the five backend-assigned aging buckets as
 * tiles, and account rows grouped per customer (FR-603 "per-customer aging"
 * — grouping is presentational only; buckets are NEVER recomputed from
 * dates). Money renders only through useFormatters from the server's decimal
 * strings; the ONE list endpoint feeds the whole screen. All four §4 states.
 * Loading/error gate on the dues query only; contact names are a best-effort
 * enrich (truncated-id fallback, P3.8 bare-UUID precedent — first list page
 * only, flagged for the report).
 */

const NAME_PAGE_LIMIT = 100;

export function statusBadgeVariant(status: DuesStatus): "brand" | "neutral" | "warn" {
  if (status === "settled") return "brand";
  if (status === "written_off") return "warn";
  return "neutral";
}

/** Per the domain ruling negative money will not occur; the formatters keep the defensive fallback. */
function Tile({
  label,
  amount,
  emphasis = false,
}: {
  label: string;
  amount: string;
  emphasis?: boolean;
}) {
  const { money } = useFormatters();
  return (
    <div
      className={`rounded-md border border-border bg-surface-1 p-4 ${emphasis ? "border-warn" : ""}`}
    >
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${emphasis ? "text-warn" : "text-ink"}`}>
        {money(amount)}
      </p>
    </div>
  );
}

export default function DuesView() {
  const t = useTranslations("dues.dashboard");
  const tc = useTranslations("dues");
  const terr = useTranslations("dues.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { money } = useFormatters();
  const router = useRouter();
  const canManage = useSessionStore((s) => {
    const role = s.user?.role ?? null;
    return role === "owner" || role === "admin";
  });
  const queryClient = useQueryClient();

  const dues = useQuery({
    queryKey: ["dues"],
    queryFn: async () => {
      const res = await listDues();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });

  // FR-603 per-customer labels: ONE best-effort contacts page (cap 100),
  // truncated-id fallback when a name is missing (P3.8 bare-UUID precedent).
  const contacts = useQuery({
    queryKey: ["contacts", "names"],
    queryFn: async () => {
      const res = await listContacts({ limit: NAME_PAGE_LIMIT });
      return res.ok ? res.data.items : [];
    },
    staleTime: 60_000,
    retry: false,
  });
  const nameById = useMemo(
    () => new Map((contacts.data ?? []).map((c) => [c.id, c.name])),
    [contacts.data],
  );
  const groups = useMemo(
    () => groupRowsByContact(dues.data?.items ?? []),
    [dues.data],
  );

  const showSkeleton = useDelayedShow(dues.isPending);
  const summary = dues.data?.summary;

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["dues"] });
  }

  const rows = dues.data?.items ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="dues-dashboard">
      {/* Toolbar: title + New dues (manage roles only — deep-linked viewers still get the server 403). */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="me-auto text-lg font-semibold text-ink">{t("title")}</h1>
        {canManage ? (
          <Btn onClick={() => router.push("/app/dues/new")}>{t("newDues")}</Btn>
        ) : null}
      </div>

      {/* §4 states on the dues query: error / skeleton / empty / data. */}
      {dues.isError ? (
        (() => {
          const code = dues.error instanceof Error ? dues.error.message : "ERR_HTTP";
          if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} ask="admin" />;
          return (
            <ErrorBanner message={codeText(code)} retryLabel={terr("retry")} onRetry={refresh} />
          );
        })()
      ) : dues.isPending ? (
        showSkeleton ? (
          <SkeletonRows />
        ) : null
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<LedgerIcon />}
          title={t("empty.title")}
          body={t("empty.body")}
          action={canManage ? t("empty.cta") : terr("retry")}
          onAction={canManage ? () => router.push("/app/dues/new") : refresh}
        />
      ) : (
        <>
          {/* Summary tiles: outstanding + overdue (FR-603), then the five buckets. */}
          <div className="grid gap-2 sm:grid-cols-2">
            <Tile label={t("summary.outstanding")} amount={summary?.outstanding ?? "0"} />
            <Tile label={t("summary.overdue")} amount={summary?.overdue ?? "0"} emphasis />
            {BUCKET_ORDER.map((bucket) => {
              const key = bucketLabelKey(bucket);
              return (
                <div
                  key={bucket}
                  className="rounded-md border border-border bg-surface-1 p-3"
                >
                  <p className="text-xs font-medium text-ink-muted">
                    {key ? tc(key) : bucket}
                  </p>
                  <p className="mt-1 text-sm font-medium text-ink">
                    {money(summary?.[bucket] ?? "0")}
                  </p>
                </div>
              );
            })}
          </div>

          {/* FR-603 per-customer aging: presentational grouping by contact_id;
              buckets stay the server's. Names resolve best-effort (id fallback). */}
          {groups.map((group) => {
            const name = nameById.get(group.contactId) ?? group.contactId.slice(0, 8);
            return (
              <section
                key={group.contactId}
                aria-label={name}
                className="flex flex-col gap-1"
              >
                <h2 className="mt-2 text-sm font-semibold text-ink">
                  <Link
                    href={`/app/contacts/${group.contactId}`}
                    className="underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    {name}
                  </Link>
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-border bg-surface-2">
                        <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colAccount")}</th>
                        <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colBalance")}</th>
                        <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colStatus")}</th>
                        <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colAging")}</th>
                        <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colDue")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.rows.map((row: DuesRow) => (
                        <tr
                          key={row.id}
                          className="border-b border-border transition-colors duration-(--dur-fast) hover:bg-surface-2"
                        >
                          <td className="px-2 py-2 font-medium">
                            <Link
                              href={`/app/dues/${row.id}`}
                              className="text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                            >
                              {row.title}
                            </Link>
                          </td>
                          <td className="px-2 py-2 font-medium text-ink">{money(row.balance)}</td>
                          <td className="px-2 py-2">
                            <Badge variant={statusBadgeVariant(row.status)}>
                              {tc(`status.${row.status}`)}
                            </Badge>
                          </td>
                          <td className="px-2 py-2">
                            <Badge variant={agingBadgeVariant(row.aging)}>
                              {bucketLabelKey(row.aging)
                                ? tc(bucketLabelKey(row.aging) as string)
                                : row.aging}
                            </Badge>
                          </td>
                          <td className="px-2 py-2 text-ink-muted">{row.due_date ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}