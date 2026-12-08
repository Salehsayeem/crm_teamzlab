"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ApiResult, ConvertResult, InboxEntry } from "@/lib/api/inbox";
import { NAME_MAX } from "@/lib/api/inbox";
import { convertName, triageErrorKind } from "./model";
import Dialog from "@/components/ui";
import ErrorBanner from "./error-banner";
import { Btn } from "@/components/ui";

/**
 * Capture-to-deal dialog (FR-503, 02_AppFlow §3): opens from the triage chip
 * with the SERVER-supplied suggestion prefilled and editable — the frontend
 * never re-derives it. Cleared field submits null (backend fallback chain:
 * request name → parked suggestion → phone). Retryable convert failures keep
 * the dialog open with the edit intact; 409/denied close it and hand the
 * result to the list area (handled-elsewhere refresh / denied panel).
 */
export default function CaptureDialog({
  entry,
  onConvert,
  onClose,
}: {
  entry: InboxEntry;
  onConvert: (name: string | null) => Promise<ApiResult<ConvertResult>>;
  onClose: () => void;
}) {
  const t = useTranslations("inbox.dialog");
  const terr = useTranslations("inbox.errors");
  const codeText = (code: string) =>
    terr.has(code) ? terr(code) : terr("ERR_HTTP");
  const [name, setName] = useState(entry.suggested_name ?? "");
  const [busy, setBusy] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  async function submit() {
    const parsed = convertName(name);
    if (!parsed.ok) {
      setErrorCode(parsed.code);
      return;
    }
    setBusy(true);
    const res = await onConvert(parsed.value);
    setBusy(false);
    if (res.ok || triageErrorKind(res.code) !== "retryable") {
      onClose();
      return;
    }
    setErrorCode(res.code);
  }

  const hintText = entry.suggested_name
    ? t("suggestionHint")
    : t("noSuggestionHint");

  return (
    <Dialog open onClose={onClose} title={t("title")} closeLabel={t("close")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-3 pt-1"
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="inbox-capture-name" className="text-sm font-medium text-ink">
            {t("nameLabel")}
          </label>
          <input
            id="inbox-capture-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={NAME_MAX}
            aria-invalid={errorCode === "ERR_VALIDATION" ? true : undefined}
            aria-describedby={errorCode === "ERR_VALIDATION" ? "inbox-capture-name-error" : undefined}
            className={
              "h-11 w-full rounded-sm border bg-surface-2 px-3 text-base text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none " +
              (errorCode === "ERR_VALIDATION" ? "border-danger" : "border-border")
            }
          />
          {errorCode === "ERR_VALIDATION" ? (
            <p id="inbox-capture-name-error" className="text-xs text-danger-text">
              {codeText("ERR_VALIDATION")}
            </p>
          ) : (
            <p id="inbox-capture-name-hint" className="text-xs text-ink-muted">
              {hintText}
            </p>
          )}
        </div>
        {errorCode && errorCode !== "ERR_VALIDATION" ? (
          <ErrorBanner message={codeText(errorCode)} retry={() => void submit()} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Btn>
          <Btn type="submit" loading={busy}>
            {t("create")}
          </Btn>
        </div>
      </form>
    </Dialog>
  );
}
