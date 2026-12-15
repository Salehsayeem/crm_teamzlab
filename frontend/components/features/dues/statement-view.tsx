"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CountUp, Fade } from "@/components/motion";
import PermissionDenied from "@/components/shell/permission-denied";
import { getStatement, type PaymentRow } from "@/lib/api/dues";
import { getContact } from "@/lib/api/contacts";
import { getDownloadUrl } from "@/lib/api/files";
import { formatDateTime } from "@/lib/format";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { agingBadgeVariant, bucketLabelKey } from "./model";
import { BackIcon } from "./icons";
import PaymentForm from "./payment-form";
import { statusBadgeVariant } from "./dues-view";
import { Badge, Btn } from "@/components/ui";
import { ErrorBanner, SkeletonRows } from "./ui";

/**
 * /app/dues/[id] statement (FR-601/602, 02_AppFlow §2): account header +
 * payment entries ASCENDING (server order — the backend already sorts by
 * created_at). Balance renders from the server's decimal string through
 * useFormatters; the CountUp primitive animates the save transition and
 * settles exactly on the server string (P4.3 paisa duty). Receipts open via
 * on-demand download-url (signed ≤15 min — never stale). 403 → shared
 * denied panel; the UI adds NO client-side blocking beyond backend 403s
 * (viewers CAN read statements per the frozen backend — doc tension flagged,
 * not resolved). All four §4 states.
 */
export default function StatementView({ id }: { id: string }) {
  const t = useTranslations("dues.statement");
  const tc = useTranslations("dues");
  const terr = useTranslations("dues.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { money } = useFormatters();
  const locale = useLocale() as "bn" | "en";
  const router = useRouter();
  const queryClient = useQueryClient();
  const canManage = useSessionStore((s) => {
    const role = s.user?.role ?? null;
    return role === "owner" || role === "admin";
  });
  const [receiptError, setReceiptError] = useState<string | null>(null);

  const statement = useQuery({
    queryKey: ["dues", id],
    queryFn: async () => {
      const res = await getStatement(id);
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });
  const contactId = statement.data?.contact_id ?? null;
  const contact = useQuery({
    queryKey: ["contact", contactId],
    queryFn: async () => {
      const res = await getContact(contactId as string);
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    enabled: contactId !== null,
    retry: false,
    staleTime: 60_000,
  });

  const showSkeleton = useDelayedShow(statement.isPending);

  async function openReceipt(fileId: string) {
    setReceiptError(null);
    const res = await getDownloadUrl(fileId);
    if (!res.ok) {
      setReceiptError(res.code);
      return;
    }
    window.open(res.data.url, "_blank", "noopener,noreferrer");
  }

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["dues", id] });
    void queryClient.invalidateQueries({ queryKey: ["dues"] });
  }

  const s = statement.data;
  const payments = s?.payments ?? [];
  const contactName = contact.data?.name ?? null;

  const bucket = s?.aging ?? "current";
  const bucketKey = bucketLabelKey(bucket);
  const statusKey = s ? `status.${s.status}` : "status.open";

  return (
    <div className="flex flex-col gap-4" data-testid="dues-statement">
      <div className="flex items-center gap-2">
        <Btn variant="ghost" onClick={() => router.push("/app/dues")}>
          <BackIcon className="h-4 w-4" />
          {t("back")}
        </Btn>
      </div>

      {/* §4 states on the statement query: error / skeleton / data. The
          statement screen has no true empty (a fetched id exists) — the
          payments list carries the teaching empty instead. */}
      {statement.isError ? (
        (() => {
          const code = statement.error instanceof Error ? statement.error.message : "ERR_HTTP";
          if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} ask="admin" />;
          return (
            <ErrorBanner message={codeText(code)} retryLabel={terr("retry")} onRetry={refresh} />
          );
        })()
      ) : statement.isPending ? (
        showSkeleton ? (
          <SkeletonRows />
        ) : null
      ) : s ? (
        <>
          {/* Account header: identity + status/aging badges. */}
          <section
            aria-label={t("accountHeading")}
            className="rounded-md border border-border bg-surface-1 p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="me-auto text-lg font-semibold text-ink">{s.title}</h1>
              <Badge variant={statusBadgeVariant(s.status)}>{tc(statusKey)}</Badge>
              <Badge variant={agingBadgeVariant(bucket)}>
                {bucketKey ? tc(bucketKey) : bucket}
              </Badge>
            </div>
            <p className="mt-1 text-sm text-ink-muted">
              {contactName ?? s.contact_id.slice(0, 8)}
              {s.due_date ? ` · ${t("due")} ${s.due_date}` : null}
            </p>
          </section>

          {/* Balance card (FR-602): balance derived server-side — CountUp
              animates the save transition and settles on the exact string. */}
          <section
            aria-label={t("balanceHeading")}
            className="rounded-md border border-border bg-surface-1 p-4"
          >
            <p className="text-xs font-medium text-ink-muted">{t("balanceHeading")}</p>
            <CountUp
              value={s.balance}
              format={money}
              aria-label={t("balanceHeading")}
            />
            <p className="mt-1 text-xs text-ink-muted">
              {t("totalPaid", { total: money(s.total), paid: money(s.paid) })}
            </p>
          </section>

          {/* Payments ASCENDING (server order). Per-row receipt via on-demand
              download-url; errors surface inline with the button as Retry. */}
          <Fade>
            <section aria-label={t("paymentsHeading")} className="flex flex-col gap-2">
              <h2 className="text-sm font-semibold text-ink">{t("paymentsHeading")}</h2>
              {payments.length === 0 ? (
                <p className="rounded-md border border-border bg-surface-1 p-4 text-sm text-ink-muted">
                  {t("paymentsEmpty")}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {payments.map((row: PaymentRow) => (
                    <li
                      key={row.id}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-1 p-3 text-sm"
                    >
                      <span className="font-medium text-ink">{money(row.amount)}</span>
                      <span className="text-ink-muted">{tc(`methods.${row.method}`)}</span>
                      <span className="text-xs text-ink-muted">
                        {formatDateTime(row.created_at, locale)}
                      </span>
                      {row.note ? (
                        <span className="min-w-0 truncate text-xs text-ink-muted">{row.note}</span>
                      ) : null}
                      {row.receipt_file_id ? (
                        <button
                          type="button"
                          className="ms-auto h-11 rounded-sm px-3 text-xs font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                          onClick={() => void openReceipt(row.receipt_file_id as string)}
                        >
                          {t("receiptView")}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {receiptError ? (
                <p role="alert" className="text-xs text-danger-text">
                  {codeText(receiptError)}
                </p>
              ) : null}
            </section>
          </Fade>

          {/* Payment entry (manage roles; server remains the authority — a
              deep-linked viewer submitting gets the shared denied panel on
              the backend 403). */}
          {canManage ? (
            <PaymentForm duesId={id} balance={s.balance} onSaved={refresh} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}