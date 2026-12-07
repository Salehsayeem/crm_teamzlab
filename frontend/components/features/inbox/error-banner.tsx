"use client";

import { useTranslations } from "next-intl";
import { CloseIcon } from "./icons";

/**
 * Inline error banner for the inbox feature (02_AppFlow §4): the §5 toast
 * semantics (error persists until dismissed, Retry when the action is
 * retryable) delivered as an inline banner. Controller note 3 keeps this
 * feature toast-free; error-surface unification is flagged for the phase
 * sweep. Dark-safe per the P3.5 ruling (danger-soft light pair; dark swaps to
 * surface-2 + danger-text — no invented hex).
 */
export default function ErrorBanner({
  kind = "error",
  message,
  retry,
  onDismiss,
}: {
  kind?: "error" | "info";
  message: string;
  retry?: () => void;
  onDismiss?: () => void;
}) {
  const t = useTranslations("inbox.errors");
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      aria-live="polite"
      className={
        "flex items-start gap-2 rounded-sm border p-3 text-sm " +
        (kind === "error"
          ? "border-danger bg-danger-soft text-danger-soft-text dark:border-border dark:bg-surface-2 dark:text-danger-text"
          : "border-border bg-surface-1 text-ink")
      }
    >
      <p className="min-w-0 flex-1">{message}</p>
      {retry ? (
        <button
          type="button"
          onClick={retry}
          className="h-11 shrink-0 rounded-sm px-2 text-sm font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("retry")}
        </button>
      ) : null}
      {onDismiss ? (
        <button
          type="button"
          aria-label={t("dismiss")}
          onClick={onDismiss}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-sm transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <CloseIcon className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}
