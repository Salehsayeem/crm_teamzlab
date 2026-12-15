"use client";

import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  CANONICAL_TARGETS,
  applyImportMapping,
  downloadTemplate,
  getImport,
  listImportErrors,
  previewImport,
  uploadContacts,
} from "@/lib/api/imports";
import { listCustomFields } from "@/lib/api/directory";
import { useFormatters } from "@/lib/use-formatters";
import {
  initialWizardState,
  pollDelayMs,
  splitJobErrors,
  wizardReducer,
} from "./wizard-machine";
import Dialog from "@/components/ui";
import { Badge, Btn } from "@/components/ui";
import { SelectField } from "./fields";

/**
 * Import wizard UI (FR-203, 02_AppFlow §3 chain): template download → upload
 * (raw xlsx/csv bytes) → mapping (auto-guess pre-filled, editable, with a
 * re-runnable per-row-validity preview) → dedupe choice — merge is
 * FILL-BLANKS-ONLY (OWNER-APPROVED 2026-12-01; no overwrite option exists,
 * no overwrite wording anywhere) → run (mapping-apply dispatches the async
 * worker) → progress poll → result with counts and the full row report.
 * MERGED_WITH_EXISTING rows render "merged with <contact-id>", never as
 * errors; 409 ERR_IMPORT_STATE recovers via the re-upload path.
 */

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function errorsToCsv(
  errors: { row_number: number; column_name: string | null; error_code: string; raw_value: string | null }[],
): string {
  const rows = [["row_number", "column_name", "error_code", "raw_value"]];
  for (const e of errors) {
    rows.push([String(e.row_number), e.column_name ?? "", e.error_code, e.raw_value ?? ""]);
  }
  return rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(",")).join("\r\n");
}

export default function ImportWizard({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  /** Called when a run reaches a terminal state so the host refetches the list. */
  onImported: () => void;
}) {
  const t = useTranslations("imports");
  const terr = useTranslations("imports.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { number } = useFormatters();
  const [state, dispatch] = useReducer(wizardReducer, undefined, initialWizardState);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [templateErr, setTemplateErr] = useState<string | null>(null);

  const customFields = useQuery({
    queryKey: ["custom-fields", "contact"],
    queryFn: async () => {
      const res = await listCustomFields("contact");
      return res.ok ? res.data : [];
    },
    staleTime: 60_000,
  });
  const targets = useMemo(
    () => [
      ...CANONICAL_TARGETS.map((c) => ({ value: c, label: t(`targets.${c}`) })),
      ...(customFields.data ?? []).map((f) => ({
        value: `custom.${f.key}`,
        label: `${t("targets.customPrefix")}${f.label}`,
      })),
    ],
    [t, customFields.data],
  );

  const jobId =
    state.step === "progress" || state.step === "result" ? state.job.job_id : null;
  const jobPoll = useQuery({
    queryKey: ["import-job", jobId],
    queryFn: async () => {
      const res = await getImport(jobId as string);
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    enabled: state.step === "progress",
    refetchInterval: () => (state.step === "progress" ? pollDelayMs(state.pollCount) : false),
  });
  useEffect(() => {
    if (jobPoll.data && state.step === "progress") {
      dispatch({ type: "JOB_POLLED", job: jobPoll.data });
    }
  }, [jobPoll.data, state.step]);

  // Result entry: pull the full row report once (MERGED rows included).
  const resultJob = state.step === "result" ? state.job : null;
  const resultErrorsLoaded = state.step === "result" ? state.errorsLoaded : false;
  useEffect(() => {
    if (!resultJob || resultErrorsLoaded) return;
    let cancelled = false;
    void listImportErrors(resultJob.job_id).then((res) => {
      if (cancelled) return;
      if (res.ok) dispatch({ type: "ERRORS_LOADED", errors: res.data });
      else dispatch({ type: "ERRORS_FAILED", code: res.code });
    });
    return () => {
      cancelled = true;
    };
  }, [resultJob, resultErrorsLoaded]);

  const notified = useRef(false);
  useEffect(() => {
    if (state.step === "result" && !notified.current) {
      notified.current = true;
      onImported();
    }
  }, [state.step, onImported]);

  async function downloadTemplateFile(fmt: "xlsx" | "csv") {
    setTemplateErr(null);
    const res = await downloadTemplate(fmt);
    if (res.ok) saveBlob(res.data.blob, res.data.filename);
    else setTemplateErr(res.code);
  }

  async function upload() {
    if (!file || uploading) return;
    setUploading(true);
    const res = await uploadContacts(file);
    setUploading(false);
    if (res.ok) {
      dispatch({ type: "UPLOADED", result: res.data });
      setFile(null);
    } else {
      dispatch({ type: "UPLOAD_FAILED", code: res.code });
    }
  }

  async function checkRows() {
    if (state.step !== "mapping") return;
    dispatch({ type: "PREVIEW_STARTED" });
    const res = await previewImport(state.job.job_id, state.mapping, state.onDuplicate);
    if (res.ok) dispatch({ type: "PREVIEW_OK", validity: res.data });
    else dispatch({ type: "PREVIEW_FAILED", code: res.code });
  }

  async function run() {
    if (state.step !== "mapping") return;
    const res = await applyImportMapping(state.job.job_id, state.mapping, state.onDuplicate);
    if (res.ok) dispatch({ type: "RUN_ACCEPTED", job: res.data });
    else dispatch({ type: "RUN_FAILED", code: res.code });
  }

  const trow = useTranslations("imports.rowErrors");

  if (state.step === "upload") {
    return (
      <Dialog open={open} onClose={onClose} title={t("wizardTitle")} closeLabel={t("dialog.close")}>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-muted">{t("uploadHint")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink">{t("templateLabel")}</span>
            <Btn variant="ghost" onClick={() => void downloadTemplateFile("xlsx")}>
              {t("templateXlsx")}
            </Btn>
            <Btn variant="ghost" onClick={() => void downloadTemplateFile("csv")}>
              {t("templateCsv")}
            </Btn>
          </div>
          {templateErr ? (
            <p role="alert" className="text-sm text-danger-text">{codeText(templateErr)}</p>
          ) : null}
          <input
            type="file"
            accept=".xlsx,.csv"
            aria-label={t("fileLabel")}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full rounded-sm border border-border bg-surface-2 p-2 text-sm text-ink file:mr-3 file:h-11 file:rounded-sm file:border-0 file:bg-brand file:px-3 file:text-sm file:font-medium file:text-white"
          />
          {state.error ? (
            <p role="alert" className="text-sm text-danger-text">{codeText(state.error)}</p>
          ) : null}
          <div className="flex justify-end">
            <Btn onClick={() => void upload()} loading={uploading} disabled={!file}>
              {t("uploadCta")}
            </Btn>
          </div>
        </div>
      </Dialog>
    );
  }

  if (state.step === "mapping") {
    const v = state.validity;
    return (
      <Dialog open={open} onClose={onClose} title={t("wizardTitle")} closeLabel={t("dialog.close")}>
        <div className="flex flex-col gap-4">
          <div>
            <h3 className="text-base font-semibold text-ink">{t("mappingTitle")}</h3>
            <p className="mt-1 text-sm text-ink-muted">{t("mappingHint")}</p>
          </div>
          <div className="flex flex-col gap-2">
            {state.job.columns.map((column) => (
              <div key={column} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-40 flex-1 truncate text-sm text-ink">{column}</span>
                <SelectField
                  htmlFor={`map-${column}`}
                  className="w-56"
                  aria-label={t("mappingColumnLabel", { column })}
                  value={state.mapping[column] ?? ""}
                  onChange={(e) => dispatch({ type: "SET_TARGET", column, target: e.target.value })}
                >
                  <option value="">{t("targetIgnore")}</option>
                  {targets.map((tg) => (
                    <option key={tg.value} value={tg.value}>{tg.label}</option>
                  ))}
                </SelectField>
              </div>
            ))}
          </div>
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-medium text-ink">{t("duplicateTitle")}</legend>
            {(["skip", "merge", "error"] as const).map((policy) => (
              <label key={policy} className="flex min-h-11 items-center gap-2 text-sm text-ink">
                <input
                  type="radio"
                  name="on_duplicate"
                  className="h-4 w-4 accent-(--brand)"
                  checked={state.onDuplicate === policy}
                  onChange={() => dispatch({ type: "SET_DUPLICATE", policy })}
                />
                <span>
                  {t(`dup.${policy}`)}
                  <span className="block text-xs text-ink-muted">{t(`dupHint.${policy}`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="rounded-sm border border-border bg-surface-1 p-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-ink-muted">{t("validityTotal", { count: number(v.total_rows) })}</span>
              <Badge variant="brand">{t("validityValid", { count: number(v.valid) })}</Badge>
              <Badge variant={v.invalid > 0 ? "danger" : "neutral"}>
                {t("validityInvalid", { count: number(v.invalid) })}
              </Badge>
              {v.errors_truncated ? <span className="text-xs text-warn">{t("validityTruncated")}</span> : null}
            </div>
            {v.errors.length > 0 ? (
              <ul className="mt-2 flex max-h-32 flex-col gap-1 overflow-y-auto text-xs">
                {v.errors.map((e, i) => (
                  <li key={`${e.row_number}-${i}`} className="text-ink-muted">
                    {t("errorRow", { row: number(e.row_number) })} · {e.column_name ?? "—"} ·{" "}
                    {trow.has(e.error_code) ? trow(e.error_code) : e.error_code}
                    {e.raw_value ? ` · ${e.raw_value}` : ""}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="overflow-x-auto">
            <h3 className="pb-1 text-sm font-medium text-ink">{t("previewTitle")}</h3>
            <table className="w-full min-w-max border-collapse text-xs">
              <thead>
                <tr>
                  {state.job.columns.map((c) => (
                    <th key={c} className="border border-border bg-surface-2 px-2 py-1 text-start font-medium text-ink-muted">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {state.job.preview.map((row, i) => (
                  <tr key={i}>
                    {state.job.columns.map((c) => (
                      <td key={c} className="border border-border px-2 py-1 text-ink">{row[c] ?? ""}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {state.error ? <p role="alert" className="text-sm text-danger-text">{codeText(state.error)}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Btn variant="secondary" onClick={() => void checkRows()} loading={state.previewing}>
              {t("checkRows")}
            </Btn>
            <Btn onClick={() => void run()} disabled={state.previewing}>
              {t("runCta", { count: number(v.valid) })}
            </Btn>
          </div>
        </div>
      </Dialog>
    );
  }

  if (state.step === "progress") {
    const job = jobPoll.data ?? state.job;
    return (
      <Dialog open={open} onClose={onClose} title={t("wizardTitle")} closeLabel={t("dialog.close")}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={job.status === "running" ? "brand" : "neutral"}>
              {t(`status.${job.status}`)}
            </Badge>
            <span className="text-sm text-ink-muted">
              {t("progressCounts", {
                imported: number(job.imported_rows),
                skipped: number(job.skipped_rows),
                failed: number(job.failed_rows),
                total: number(job.total_rows),
              })}
            </span>
          </div>
          <p aria-live="polite" className="sr-only">{t(`status.${job.status}`)}</p>
          {job.status === "pending" && state.pollCount >= 3 ? (
            <p className="text-sm text-warn">{t("pendingHint")}</p>
          ) : null}
          {jobPoll.isError ? (
            <div className="flex items-center gap-2">
              <p className="text-sm text-danger-text">
                {codeText(jobPoll.error instanceof Error ? jobPoll.error.message : "ERR_HTTP")}
              </p>
              <Btn variant="ghost" onClick={() => void jobPoll.refetch()}>{t("retry")}</Btn>
            </div>
          ) : null}
        </div>
      </Dialog>
    );
  }

  if (state.step === "result") {
    const job = state.job;
    const { merged, failures } = splitJobErrors(state.errors);
    return (
      <Dialog open={open} onClose={onClose} title={t("wizardTitle")} closeLabel={t("dialog.close")}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-3 text-sm">
            <Badge variant="brand">{t("resultImported", { count: number(job.imported_rows) })}</Badge>
            <Badge variant="neutral">{t("resultSkipped", { count: number(job.skipped_rows) })}</Badge>
            <Badge variant={job.failed_rows > 0 ? "danger" : "neutral"}>
              {t("resultFailed", { count: number(job.failed_rows) })}
            </Badge>
          </div>
          {merged.length > 0 ? (
            <div>
              <p className="text-sm text-ink">{t("resultMerged", { count: number(merged.length) })}</p>
              <ul className="mt-1 flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                {merged.map((e) => (
                  <li key={e.row_number}>
                    <Badge variant="brand">{t("mergedWith", { id: e.raw_value ?? "" })}</Badge>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-ink-muted">{t("mergeNote")}</p>
            </div>
          ) : null}
          {failures.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-max border-collapse text-xs">
                <thead>
                  <tr>
                    <th className="border border-border bg-surface-2 px-2 py-1 text-start font-medium text-ink-muted">{t("colRow")}</th>
                    <th className="border border-border bg-surface-2 px-2 py-1 text-start font-medium text-ink-muted">{t("colColumn")}</th>
                    <th className="border border-border bg-surface-2 px-2 py-1 text-start font-medium text-ink-muted">{t("colError")}</th>
                    <th className="border border-border bg-surface-2 px-2 py-1 text-start font-medium text-ink-muted">{t("colValue")}</th>
                  </tr>
                </thead>
                <tbody>
                  {failures.map((e) => (
                    <tr key={e.row_number}>
                      <td className="border border-border px-2 py-1 text-ink">{number(e.row_number)}</td>
                      <td className="border border-border px-2 py-1 text-ink">{e.column_name ?? "—"}</td>
                      <td className="border border-border px-2 py-1 text-ink">
                        {trow.has(e.error_code) ? trow(e.error_code) : e.error_code}
                      </td>
                      <td className="border border-border px-2 py-1 text-ink">{e.raw_value ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {state.error ? (
            <div className="flex items-center gap-2">
              <p className="text-sm text-danger-text">{codeText(state.error)}</p>
              <Btn variant="ghost" onClick={() => dispatch({ type: "ERRORS_RETRY" })}>
                {t("retry")}
              </Btn>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Btn
              variant="ghost"
              disabled={state.errors.length === 0}
              onClick={() =>
                saveBlob(
                  new Blob(["\uFEFF" + errorsToCsv(state.errors)], { type: "text/csv;charset=utf-8" }),
                  "import-report.csv",
                )
              }
            >
              {t("reportDownload")}
            </Btn>
            <Btn variant="secondary" onClick={onClose}>{t("done")}</Btn>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={onClose} title={t("wizardTitle")} closeLabel={t("dialog.close")}>
      <div className="flex flex-col gap-3">
        <p role="alert" className="text-sm text-danger-text">{t("conflictBody")}</p>
        <div className="flex justify-end gap-2">
          <Btn variant="secondary" onClick={() => dispatch({ type: "RESTART" })}>{t("restart")}</Btn>
          <Btn variant="ghost" onClick={onClose}>{t("done")}</Btn>
        </div>
      </div>
    </Dialog>
  );
}
