"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import { ToastProvider, useToast } from "@/components/shell/toast";
import { createSamplePipeline, listPipelines, type Pipeline } from "@/lib/api/directory";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { kanbanAffordancesFor } from "./affordances";
import { PipelineIcon } from "@/components/shell/icons";

/**
 * /app/pipeline - the pipeline picker (02_AppFlow §2, all roles). Reads the
 * shared ["pipelines"] query (the board reuses it). All four §4 states.
 * Empty state: owner/admin get the sample-pipeline CTA (POST /pipelines/
 * sample, settings.write - the same pipeline P3.6 onboarding creates);
 * member/viewer get teaching copy with a Retry action. Stage names are
 * editable data - rendered verbatim in both locales.
 */

export function PickerSkeleton() {
  return (
    <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-md border border-border bg-surface-1 p-4">
          <div className="h-5 w-32 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-3 h-4 w-24 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-3 flex gap-2">
            <div className="h-6 w-20 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" />
            <div className="h-6 w-20 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function PipelineCard({ pipeline }: { pipeline: Pipeline }) {
  const t = useTranslations("kanban.picker");
  const { number } = useFormatters();
  return (
    <Link
      href={`/app/pipeline/${pipeline.id}`}
      className="block rounded-md border border-border bg-surface-1 p-4 transition-colors duration-(--dur-fast) hover:border-brand hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
    >
      <span className="flex items-center gap-2 text-lg font-semibold text-ink">
        <PipelineIcon className="h-5 w-5 text-brand-text" />
        {pipeline.name}
      </span>
      <p className="mt-2 text-sm text-ink-muted">
        {t("stagesCount", { count: number(pipeline.stages.length) })}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {pipeline.stages.map((s) => (
          <span
            key={s.id}
            className="inline-flex max-w-full items-center truncate rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-muted"
          >
            {s.name}
          </span>
        ))}
      </div>
    </Link>
  );
}

function PickerInner() {
  const t = useTranslations("kanban.picker");
  const terr = useTranslations("kanban.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = kanbanAffordancesFor(role);
  const qc = useQueryClient();
  const toast = useToast();
  const [creating, setCreating] = useState(false);

  const pipelines = useQuery({
    queryKey: ["pipelines"],
    queryFn: async () => {
      const res = await listPipelines();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });
  const showSkeleton = useDelayedShow(pipelines.isPending);

  async function runSample() {
    setCreating(true);
    const res = await createSamplePipeline();
    setCreating(false);
    if (!res.ok) {
      toast.show({ kind: "error", message: codeText(res.code), retry: runSample });
      return;
    }
    void qc.invalidateQueries({ queryKey: ["pipelines"] });
    toast.show({ kind: "success", message: t("sampleCreated") });
  }

  return (
    <div className="flex flex-col gap-6">
        <h1 className="text-2xl font-semibold text-ink">{t("title")}</h1>
        {pipelines.isError ? (
          (() => {
            const code = pipelines.error instanceof Error ? pipelines.error.message : "ERR_HTTP";
            if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} />;
            return (
              <section role="alert" className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6">
                <p className="text-sm text-danger-text">{codeText(code)}</p>
                <button
                  type="button"
                  onClick={() => void pipelines.refetch()}
                  className="mt-3 flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("retry")}
                </button>
              </section>
            );
          })()
        ) : pipelines.isPending ? (
          showSkeleton ? <PickerSkeleton /> : null
        ) : (pipelines.data ?? []).length === 0 ? (
          <section aria-label={t("emptyTitle")} className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-brand-soft text-brand-soft-text">
              <PipelineIcon />
            </span>
            <h2 className="mt-4 text-lg font-semibold text-ink">{t("emptyTitle")}</h2>
            <p className="mt-2 text-sm text-ink-muted">{t("emptyBody")}</p>
            {aff.canUseSample ? (
              <button
                type="button"
                onClick={() => void runSample()}
                disabled={creating}
                className="mt-4 flex h-11 items-center justify-center gap-2 rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {creating ? t("creating") : t("ctaSample")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void pipelines.refetch()}
                className="mt-4 flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("ctaRetry")}
              </button>
            )}
          </section>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {(pipelines.data ?? []).map((p) => (
              <PipelineCard key={p.id} pipeline={p} />
            ))}
          </div>
        )}
      </div>
  );
}

export default function PipelinePicker() {
  return (
    <ToastProvider>
      <PickerInner />
    </ToastProvider>
  );
}
