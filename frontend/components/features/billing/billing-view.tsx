"use client";

import { useLocale, useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import {
  createManualInvoice,
  getPlans,
  getSubscription,
  listInvoices,
  markInvoicePaid,
  startCheckout,
} from "@/lib/api/billing";
import { formatDateTime, type Locale } from "@/lib/format";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import type {
  CheckoutProvider,
  CheckoutResult,
  Invoice,
  PaidPlan,
} from "@/lib/api/billing";
import {
  isCurrentPlan,
  isPaidPlan,
  isPayable,
  markErrorForRow,
  markPaidOutcome,
  usagePercent,
  usageState,
  type MarkError,
} from "./model";
import { Badge, Btn, EmptyState, SkeletonBlock } from "@/components/ui";
import { ErrorNote } from "./ui";

/**
 * P3.15 Billing (02_AppFlow §2: /app/settings/billing, Owner only). Server
 * data via TanStack Query over lib/api/billing.ts (envelope asserted there).
 * Owner guard: a 403 ERR_FORBIDDEN on the subscription fetch renders the one
 * shared PermissionDenied panel — permission is never client-derived (FR-901).
 *
 * Checkout honesty (frozen payment_providers.py): every checkout returns 200
 * with a stub URL under the unresolvable .invalid TLD, so the response is
 * rendered as a PENDING invoice with copy that online payment isn't live yet,
 * routing the owner to the manual-invoice path. checkout_url is deliberately
 * never rendered — a 200 does not mean a payment can complete, and a dead
 * .invalid link helps no one (brief: stub URLs are never a success frame).
 *
 * COPY LAW (rule 12 / BRS §11.7 / task brief): every user-visible claim comes
 * from API data or the verified trial facts (14 days, Pro during trial, no
 * card required, Free-tier limits after, data kept). No SLA, no email-sync /
 * automation / API-access feature bullets, no annual-billing claims, no "pay
 * instantly" promises — provider buttons state payment isn't live yet.
 */

const USAGE_ORDER = ["contacts", "pipelines", "seats"] as const;

/** plans payload `users` renders under the "Seats" label — same cap as usage.seats. */
const PLAN_LIMIT_KEYS = ["users", "contacts", "pipelines"] as const;
const PLAN_LIMIT_LABEL: Record<
  (typeof PLAN_LIMIT_KEYS)[number],
  "cards.seats" | "cards.contacts" | "cards.pipelines"
> = {
  users: "cards.seats",
  contacts: "cards.contacts",
  pipelines: "cards.pipelines",
};

/** 5xx/network/HTTP share one copy line (§5); specific codes pass through. */
function codeText(code: string): string {
  if (code === "ERR_NETWORK" || code === "ERR_HTTP") return "ERR_SERVER";
  return code;
}

export default function BillingView() {
  const t = useTranslations("billing");
  const { money, number } = useFormatters();
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();

  const sub = useQuery({
    queryKey: ["billing-subscription"],
    queryFn: async () => {
      const res = await getSubscription();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    retry: false, // 403 (non-owner) is deterministic — explicit Retry button instead
  });
  const plans = useQuery({
    queryKey: ["billing-plans"],
    queryFn: async () => {
      const res = await getPlans();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });
  const invoices = useQuery({
    queryKey: ["billing-invoices"],
    queryFn: async () => {
      const res = await listInvoices();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });

  const [checkout, setCheckout] = useState<CheckoutResult | null>(null);
  const [checkoutError, setCheckoutError] = useState<{ code: string; provider: CheckoutProvider } | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState<CheckoutProvider | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [markBusyId, setMarkBusyId] = useState<string | null>(null);
  const [markError, setMarkError] = useState<MarkError | null>(null);
  const [planChoice, setPlanChoice] = useState<PaidPlan>("starter");

  const showSkeleton = useDelayedShow(sub.isPending || plans.isPending);
  // I1: the invoices payload is the largest and can outlast sub+plans — its
  // skeleton gate tracks ITS OWN query, or the section renders blank after
  // the others settle (no required state = DoD 2 violation).
  const invoicesSkeleton = useDelayedShow(invoices.isPending);

  async function runCheckout(provider: CheckoutProvider) {
    setCheckoutBusy(provider);
    setCheckout(null);
    const res = await startCheckout(provider, planChoice);
    setCheckoutBusy(null);
    // !ok → persistent inline banner (§5); Retry re-runs the SAME provider
    if (!res.ok) {
      setCheckoutError({ code: res.code, provider });
      return;
    }
    setCheckout(res.data);
    void queryClient.invalidateQueries({ queryKey: ["billing-invoices"] });
  }

  async function runManualCreate() {
    setManualBusy(true);
    setManualError(null);
    const res = await createManualInvoice(planChoice);
    setManualBusy(false);
    void queryClient.invalidateQueries({ queryKey: ["billing-invoices"] });
    if (!res.ok) setManualError(res.code);
  }

  async function runMarkPaid(inv: Invoice) {
    setMarkBusyId(inv.id);
    setMarkError(null);
    const res = await markInvoicePaid(inv.id);
    setMarkBusyId(null);
    // pure mapping (I2): every !ok — incl. the double-mark 409 ERR_CONFLICT —
    // surfaces per-row; ok clears. Never a silent no-op (§5).
    const outcome = markPaidOutcome(inv.id, res);
    setMarkError(outcome);
    if (outcome !== null) return;
    // plan flip renders from the refetched subscription — never client-computed
    void queryClient.invalidateQueries({ queryKey: ["billing-subscription"] });
    void queryClient.invalidateQueries({ queryKey: ["billing-invoices"] });
    // a settled invoice clears the honest-pending checkout panel
    setCheckout(null);
  }

  if (sub.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 md:p-6">
        <SkeletonBlock className="h-7 w-32" />
        {showSkeleton && (
          <>
            <SkeletonBlock className="h-24 w-full" />
            <SkeletonBlock className="h-48 w-full" />
          </>
        )}
      </div>
    );
  }

  if (sub.error) {
    const code = sub.error.message; // queryFn throws the ApiResult code
    // 403 → the one shared denied panel (02_AppFlow §4); never client-derived
    if (code === "ERR_FORBIDDEN") {
      return <PermissionDenied code={code} ask="owner" />;
    }
    return (
      <div className="mx-auto w-full max-w-2xl p-4 md:p-6">
        <ErrorNote
          code={code}
          text={t(`errors.${codeText(code)}`)}
          retryLabel={t("retry")}
          onRetry={() => void sub.refetch()}
        />
      </div>
    );
  }

  const subscription = sub.data;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 md:p-6">
      <header>
        <h1 className="text-lg font-semibold text-ink">{t("title")}</h1>
        <p className="mt-1 text-sm text-ink-muted">{t("subtitle")}</p>
      </header>

      {/* ---------------- current plan + trial banner (subscription payload) */}
      <section aria-labelledby="billing-current-title">
        <h2 id="billing-current-title" className="text-base font-semibold text-ink">
          {t("plan.title")}
        </h2>
        <div className="mt-3 rounded-md border border-border bg-surface-1 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-lg font-semibold text-ink">{subscription.plan}</span>
            {subscription.trial_active && (
              <Badge variant="brand">{t("trial.badge")}</Badge>
            )}
          </div>
          {subscription.trial_active && subscription.trial_ends_at && (
            <p className="mt-2 text-sm text-ink-muted">
              {t("trial.banner", {
                date: formatDateTime(subscription.trial_ends_at, locale),
              })}
            </p>
          )}
        </div>
      </section>

      {/* ---------------- usage vs limits (usage payload only) */}
      <section aria-labelledby="billing-usage-title">
        <h2 id="billing-usage-title" className="text-base font-semibold text-ink">
          {t("usage.title")}
        </h2>
        <ul className="mt-3 flex flex-col gap-4 rounded-md border border-border bg-surface-1 p-4">
          {USAGE_ORDER.map((key) => {
            const entry = subscription.usage[key];
            const state = usageState(entry);
            const pct = usagePercent(entry);
            return (
              <li key={key}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">
                    {t(`usage.${key}`)}
                  </span>
                  <span className="text-sm text-ink-muted">
                    {entry.limit === null
                      ? t("usage.usedOfUnlimited", { used: number(entry.used) })
                      : t("usage.of", {
                          used: number(entry.used),
                          limit: number(entry.limit),
                        })}
                  </span>
                </div>
                {pct !== null && (
                  <div className="mt-1 h-1.5 w-full rounded-full bg-surface-2">
                    <div
                      className="h-1.5 rounded-full bg-brand"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
                {state === "at-cap" && (
                  <Badge variant="warn" className="mt-1">
                    {t("usage.atCap")}
                  </Badge>
                )}
                {state === "unlimited" && (
                  <Badge variant="neutral" className="mt-1">
                    {t("usage.unlimited")}
                  </Badge>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs text-ink-muted">{t("usage.lagNote")}</p>
      </section>

      {/* ---------------- plan cards (plans payload; limits data only) */}
      <section aria-labelledby="billing-plans-title">
        <h2 id="billing-plans-title" className="text-base font-semibold text-ink">
          {t("cards.title")}
        </h2>
        {plans.isPending ? (
          showSkeleton ? (
            <div className="mt-3 flex flex-col gap-3">
              <SkeletonBlock className="h-40 w-full" />
              <SkeletonBlock className="h-40 w-full" />
            </div>
          ) : null
        ) : plans.error ? (
          <div className="mt-3">
            <ErrorNote
              code={plans.error.message}
              text={t(`errors.${codeText(plans.error.message)}`)}
              retryLabel={t("retry")}
              onRetry={() => void plans.refetch()}
            />
          </div>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(plans.data ?? []).map((card) => (
              <article
                key={card.id}
                className={`rounded-md border p-4 ${
                  isCurrentPlan(card.id, subscription)
                    ? "border-brand"
                    : "border-border"
                }`}
                aria-current={isCurrentPlan(card.id, subscription) ? "true" : undefined}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-ink">{card.name}</h3>
                  {isCurrentPlan(card.id, subscription) && (
                    <Badge variant="brand">{t("plan.current")}</Badge>
                  )}
                </div>
                <p className="mt-2 text-lg font-semibold text-ink">{money(card.price)}</p>
                <p className="text-xs text-ink-muted">{t("cards.perSeat")}</p>
                <ul className="mt-3 flex flex-col gap-1">
                  {PLAN_LIMIT_KEYS.map((k) => {
                    const value = card.limits[k];
                    return (
                      <li key={k} className="text-sm text-ink-muted">
                        {t(PLAN_LIMIT_LABEL[k])}:{" "}
                        {value === null ? t("cards.unlimited") : number(value)}
                      </li>
                    );
                  })}
                </ul>
                {card.id !== "free" && (
                  <div className="mt-3">
                    <Btn
                      variant={planChoice === card.id ? "primary" : "secondary"}
                      aria-pressed={planChoice === card.id}
                      onClick={() => {
                        if (isPaidPlan(card.id)) setPlanChoice(card.id);
                      }}
                    >
                      {planChoice === card.id ? t("cards.chosen") : t("cards.choose")}
                    </Btn>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* ---------------- checkout — honest pending/unavailable (honesty facts) */}
      <section aria-labelledby="billing-checkout-title">
        <h2 id="billing-checkout-title" className="text-base font-semibold text-ink">
          {t("checkout.title")}
        </h2>
        <div className="mt-3 rounded-md border border-border bg-surface-1 p-4">
          {/* paid-plan picker shared with the manual-invoice section (planChoice) */}
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("checkout.forPlan")}>
            {(["starter", "pro", "business"] as PaidPlan[]).map((p) => (
              <Btn
                key={p}
                variant={planChoice === p ? "primary" : "secondary"}
                aria-pressed={planChoice === p}
                onClick={() => setPlanChoice(p)}
              >
                {p}
              </Btn>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {(["bkash", "nagad", "stripe"] as CheckoutProvider[]).map((provider) => (
              <Btn
                key={provider}
                loading={checkoutBusy === provider}
                disabled={checkoutBusy !== null && checkoutBusy !== provider}
                onClick={() => void runCheckout(provider)}
              >
                {t(`providers.${provider}`)}
              </Btn>
            ))}
          </div>
          {checkoutError && (
            <div className="mt-3">
              <ErrorNote
                code={checkoutError.code}
                text={t(`errors.${codeText(checkoutError.code)}`)}
                retryLabel={t("retry")}
                onRetry={() => {
                  setCheckoutError(null);
                  void runCheckout(checkoutError.provider);
                }}
              />
            </div>
          )}
          <p className="mt-3 text-xs text-ink-muted">{t("checkout.note")}</p>
          {checkout && <CheckoutPanel result={checkout} />}
        </div>
      </section>

      {/* ---------------- manual invoice (FR-903/904) — the working path today */}
      <section aria-labelledby="billing-manual-title">
        <h2 id="billing-manual-title" className="text-base font-semibold text-ink">
          {t("manual.title")}
        </h2>
        <div className="mt-3 rounded-md border border-border bg-surface-1 p-4">
          <p className="text-sm text-ink-muted">{t("manual.note")}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn loading={manualBusy} onClick={() => void runManualCreate()}>
              {t("manual.create")}
            </Btn>
          </div>
          {manualError && (
            <div className="mt-3">
              <ErrorNote
                code={manualError}
                text={t(`errors.${codeText(manualError)}`)}
                retryLabel={t("retry")}
                onRetry={() => {
                  setManualError(null);
                  void runManualCreate();
                }}
              />
            </div>
          )}
        </div>
      </section>

      {/* ---------------- invoices: loading / empty / error / rows — all four §4 states */}
      <section aria-labelledby="billing-invoices-title">
        <h2 id="billing-invoices-title" className="text-base font-semibold text-ink">
          {t("invoices.title")}
        </h2>
        {invoices.isPending ? (
          invoicesSkeleton ? (
            <div className="mt-3 flex flex-col gap-2">
              <SkeletonBlock className="h-14 w-full" />
              <SkeletonBlock className="h-14 w-full" />
              <SkeletonBlock className="h-14 w-full" />
            </div>
          ) : null
        ) : invoices.error ? (
          <div className="mt-3">
            <ErrorNote
              code={invoices.error.message}
              text={t(`errors.${codeText(invoices.error.message)}`)}
              retryLabel={t("retry")}
              onRetry={() => void invoices.refetch()}
            />
          </div>
        ) : (invoices.data ?? []).length === 0 ? (
          <div className="mt-3">
            <EmptyState
              icon={<ReceiptIcon />}
              title={t("invoices.emptyTitle")}
              body={t("invoices.emptyBody")}
              action={t("invoices.emptyCta")}
              onAction={() => void runManualCreate()}
            />
          </div>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {(invoices.data ?? []).map((inv) => (
              <li
                key={inv.id}
                className="flex flex-col gap-2 rounded-md border border-border bg-surface-1 p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="neutral">{t(`providers.${inv.provider}`)}</Badge>
                  <span className="text-sm font-medium text-ink">{money(inv.amount)}</span>
                  <Badge
                    variant={
                      inv.status === "paid"
                        ? "brand"
                        : inv.status === "failed"
                          ? "danger"
                          : inv.status === "refunded"
                            ? "neutral"
                            : "warn"
                    }
                  >
                    {t(`invoices.status.${inv.status}`)}
                  </Badge>
                  <span className="ml-auto text-xs text-ink-muted">
                    {inv.created_at &&
                      t("invoices.createdLabel", {
                        date: formatDateTime(inv.created_at, locale),
                      })}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {isPayable(inv.status) && (
                    <span className="flex flex-wrap items-center gap-2">
                      <Btn
                        variant="secondary"
                        loading={markBusyId === inv.id}
                        onClick={() => void runMarkPaid(inv)}
                      >
                        {t("invoices.markPaid")}
                      </Btn>
                      {(() => {
                        // pure render condition (I2): banner only on the owning row
                        const rowError = markErrorForRow(markError, inv.id);
                        return rowError && (
                          <ErrorNote
                            code={rowError.code}
                            text={t(`errors.${codeText(rowError.code)}`)}
                            retryLabel={t("retry")}
                          />
                        );
                      })()}
                    </span>
                  )}
                  {/* no Retry on the row error: re-marking would just 409 again (retry only where safe, §5) */}
                </div>
                {inv.paid_at && (
                  <p className="text-xs text-ink-muted">
                    {t("invoices.paidLabel", { date: formatDateTime(inv.paid_at, locale) })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * Checkout honesty surface — pure render over the checkout response. The
 * invoice stays PENDING (never a success frame); checkout_url is deliberately
 * not rendered anywhere (stub .invalid URLs, frozen payment_providers.py).
 */
export function CheckoutPanel({ result }: { result: CheckoutResult }) {
  const t = useTranslations("billing");
  const { money } = useFormatters();
  return (
    <section
      aria-label={t("checkout.createdTitle")}
      className="mt-3 rounded-md border border-border bg-surface-1 p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="warn">{t("checkout.pending")}</Badge>
      </div>
      <p className="mt-2 text-lg font-semibold text-ink">{money(result.amount)}</p>
      <p className="mt-2 text-sm text-ink-muted">
        {t("checkout.notLive", { provider: t(`providers.${result.provider}`) })}
      </p>
      <p className="mt-2 text-sm text-ink-muted">{t("checkout.manualHint")}</p>
    </section>
  );
}

/** Inline stroke receipt icon (house inline-SVG precedent, shell/icons.tsx). */
function ReceiptIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-6 w-6"
    >
      <path d="M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21V3z" />
      <path d="M9 8h6" />
      <path d="M9 12h6" />
    </svg>
  );
}
