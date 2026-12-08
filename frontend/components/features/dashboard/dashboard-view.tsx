"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CountUp, Press } from "@/components/motion";
import PermissionDenied from "@/components/shell/permission-denied";
import { ToastProvider, useToast } from "@/components/shell/toast";
import { getDashboard } from "@/lib/api/dashboard";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { DuesIcon, PipelineValueIcon, TasksIcon, WonIcon } from "./icons";
import {
  funnelChartData,
  isFreshWorkspace,
  pipelineIdList,
  resolveSelectedPipeline,
  rowsForPipeline,
} from "./model";
import FunnelChartView from "./funnel-chart";
import { ResponsiveContainer } from "recharts";

/**
 * /app dashboard (FR-801, P3.11 — DT-03 ruling: this screen IS the shell
 * index). Exactly 4 KPI tiles + ONE funnel chart (Epic G1); every aggregate
 * renders untouched server strings through useFormatters (rule 2 — zero
 * client-side derivation). All four states: skeleton (>300ms, shape-matched,
 * pulse 1.5s), empty (fresh workspace: teaching copy + ONE primary action,
 * FR-1003), error (toast persists with Retry; inline fallback keeps a
 * post-dismiss recovery affordance), 403 → the P3.7 shared denied panel.
 * Count-up reuses the P3.12 CountUp primitive: money tiles animate in
 * integer paisa and settle on the exact formatter output; the tasks tile
 * animates integer units (the paisa stepper's constant ".00" fraction on an
 * integer string is stripped via string ops — no float math).
 */

const TILE_GRID = "grid grid-cols-2 gap-3 lg:grid-cols-4";
const CHART_HEIGHT = 280;

/** Skeleton: shape-matched (4 tile rects + chart block), pulse 1.5s, no text. */
export function DashboardSkeleton() {
  return (
    <section aria-hidden="true" className="flex flex-col gap-6">
      <div className={TILE_GRID}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-md border border-border bg-surface-1 p-4">
            <div className="h-4 w-16 animate-pulse rounded-sm bg-surface-2 [animation-duration:1.5s] motion-reduce:animate-none" />
            <div className="mt-3 h-8 w-28 animate-pulse rounded-sm bg-surface-2 [animation-duration:1.5s] motion-reduce:animate-none" />
          </div>
        ))}
      </div>
      <div className="rounded-md border border-border bg-surface-1 p-4">
        <div className="h-4 w-32 animate-pulse rounded-sm bg-surface-2 [animation-duration:1.5s] motion-reduce:animate-none" />
        <div className="mt-4 h-56 w-full animate-pulse rounded-sm bg-surface-2 [animation-duration:1.5s] motion-reduce:animate-none" />
      </div>
    </section>
  );
}

function KpiTile({
  icon,
  label,
  value,
  format,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  format: (decimalString: string) => string;
}) {
  return (
    <div className="rounded-md border border-border bg-surface-1 p-4">
      <div className="flex items-center gap-1.5 text-ink-muted">
        {icon}
        <p className="text-xs font-medium">{label}</p>
      </div>
      {/* Dashboard numbers: text-2xl at 700 (spec section 2); the count-up
          primitive settles on the exact formatter output (section 4). */}
      <p className="mt-1 text-2xl font-bold text-ink">
        <CountUp value={value} format={format} aria-label={label} />
      </p>
    </div>
  );
}

function errorText(code: string, terr: ReturnType<typeof useTranslations>): string {
  return terr.has(code) ? terr(code) : terr("ERR_HTTP");
}

export default function DashboardView() {
  return (
    <ToastProvider>
      <DashboardScreen />
    </ToastProvider>
  );
}

function DashboardScreen() {
  const t = useTranslations("dashboard");
  const terr = useTranslations("dashboard.errors");
  const { money, number } = useFormatters();
  const { show } = useToast();
  const dash = useQuery({
    queryKey: ["dashboard"],
    queryFn: async () => {
      const res = await getDashboard();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });

  const showSkeleton = useDelayedShow(dash.isPending);
  const [requestedId, setRequestedId] = useState<string | null>(null);
  const refetch = dash.refetch;
  const code = dash.error instanceof Error ? dash.error.message : "ERR_HTTP";

  // Error toast (persists with Retry = refetch). Idempotent per error code:
  // the effect re-runs while errored but re-shows only on a code change — and
  // 403 never toasts (the denied panel owns it). Effects never run under the
  // static-markup harness, so the toast path is browser-only (CountUp precedent).
  const lastErrorCode = useRef<string | null>(null);
  useEffect(() => {
    if (!dash.isError || code === "ERR_FORBIDDEN") {
      lastErrorCode.current = null;
      return;
    }
    if (lastErrorCode.current === code) return;
    lastErrorCode.current = code;
    show({
      kind: "error",
      message: errorText(code, terr),
      retry: () => {
        void refetch();
      },
    });
  }, [dash.isError, code, show, refetch, terr]);

  if (dash.isError) {
    if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} />;
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-3 rounded-sm border border-danger bg-danger-soft p-3 text-sm text-danger-soft-text dark:bg-surface-2 dark:text-danger-text"
      >
        <span className="min-w-0 flex-1">{errorText(code, terr)}</span>
        <span className="rounded-sm bg-surface-2 px-2 py-1 font-mono text-xs text-ink-muted">{code}</span>
        <Press onClick={() => void refetch()}>{t("errors.retry")}</Press>
      </div>
    );
  }

  if (dash.isPending && showSkeleton) return <DashboardSkeleton />;
  if (!dash.data) return null; // pending <300ms — spec section 4 gate (dues-view precedent)

  const data = dash.data;
  const rows = data.funnel;
  const ids = pipelineIdList(rows);
  const selectedId = resolveSelectedPipeline(rows, requestedId);
  const selectedRows = rowsForPipeline(rows, selectedId);
  const chartData = funnelChartData(selectedRows);
  const hasFunnelDeals = chartData.some((d) => d.count > 0);

  if (isFreshWorkspace(data)) {
    return (
      // Empty = icon + teaching copy + exactly ONE primary action (FR-1003).
      <section
        aria-labelledby="dash-empty-title"
        className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center"
      >
        <span className="grid h-12 w-12 place-items-center rounded-full bg-brand-soft text-brand-soft-text">
          <PipelineValueIcon className="h-6 w-6" />
        </span>
        <h1 id="dash-empty-title" className="mt-4 text-lg font-semibold text-ink">
          {t("empty.title")}
        </h1>
        <p className="mt-2 text-sm text-ink-muted">{t("empty.body")}</p>
        <Link
          href="/app/pipeline"
          className="mt-4 flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("empty.cta")}
        </Link>
      </section>
    );
  }

  // Tasks tile: CountUp interpolates in integer paisa, so an integer count's
  // mid-frames can carry paisa ("3.50") — the fraction is stripped by string
  // ops (visual-only approximation; the settled frame is the exact integer).
  const countFormat = (s: string) => number(s.split(".")[0]);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-lg font-semibold text-ink">{t("title")}</h1>

      <section aria-label={t("kpis.heading")} className={TILE_GRID}>
        <KpiTile icon={<PipelineValueIcon />} label={t("kpis.pipeline")} value={data.kpis.pipeline_open_value} format={money} />
        <KpiTile icon={<WonIcon />} label={t("kpis.won")} value={data.kpis.won_this_month} format={money} />
        <KpiTile icon={<TasksIcon />} label={t("kpis.tasks")} value={String(data.kpis.tasks_today)} format={countFormat} />
        <KpiTile icon={<DuesIcon />} label={t("kpis.dues")} value={data.kpis.dues_outstanding} format={money} />
      </section>

      <section aria-label={t("funnel.heading")} className="rounded-md border border-border bg-surface-1 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="me-auto text-sm font-semibold text-ink">{t("funnel.heading")}</h2>
          {ids.length > 1 && (
            <div role="group" aria-label={t("funnel.switcherLabel")} className="flex gap-1">
              {ids.map((id, i) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={id === selectedId}
                  onClick={() => setRequestedId(id)}
                  className={`h-11 rounded-sm px-3 text-xs font-medium transition-colors duration-(--dur-fast) ${
                    id === selectedId
                      ? "bg-brand-soft text-brand-soft-text"
                      : "text-ink-muted hover:bg-surface-2 hover:text-ink"
                  }`}
                >
                  {t("funnel.pipelineN", { n: number(String(i + 1)) })}
                </button>
              ))}
            </div>
          )}
        </div>
        {hasFunnelDeals ? (
          <div style={{ height: CHART_HEIGHT }}>
            <ResponsiveContainer width="100%" height="100%">
              <FunnelChartView data={chartData} />
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="mt-4 rounded-sm border border-border bg-surface-2 p-3 text-sm text-ink-muted">
            {t("funnel.empty")}
          </p>
        )}
      </section>
    </div>
  );
}
