"use client";

import { useTranslations } from "next-intl";
import { AnimatePresence, Fade, Press } from "@/components/motion";

export type ToastState = { code: string; retry?: () => void } | null;

/** Codes with copy in messages/*.json; anything unknown falls back to ERR_SERVER. */
const KNOWN_CODES = new Set([
  "ERR_SERVER",
  "ERR_NETWORK",
  "ERR_HTTP",
  "ERR_FORBIDDEN",
  "ERR_VALIDATION",
  "ERR_DUPLICATE_PHONE",
  "ERR_PHONE_INVALID",
  "ERR_CONTACT_LIMIT",
  "ERR_PIPELINE_LIMIT",
  "ERR_SEAT_LIMIT",
  "ERR_ALREADY_MEMBER",
  "ERR_NOT_FOUND",
  "ERR_CONFLICT",
]);

/** Shared code→copy mapping — the toast and inline per-contact failures. */
export function onboardingErrorText(
  t: ReturnType<typeof useTranslations>,
  code: string,
): string {
  return KNOWN_CODES.has(code) ? t(`errors.${code}`) : t("errors.ERR_SERVER");
}

/**
 * §5 Toast (error variant): fixed top on mobile / bottom-right on desktop,
 * dark-safe tokens only (surface-1/danger/ink all have .dark values), persists
 * until dismissed, Retry only where the caller marked the action safe (§4).
 * API errors surface here; form errors stay inline at the field.
 */
export default function ErrorToast({
  toast,
  onDismiss,
}: {
  toast: ToastState;
  onDismiss: () => void;
}) {
  const t = useTranslations("onboarding");
  return (
    <AnimatePresence>
      {toast && (
        <Fade>
          <div
            role="alert"
            className="fixed inset-x-4 top-4 md:inset-x-auto md:bottom-4 md:right-4 md:top-auto"
            style={{ zIndex: "var(--z-toast)" }}
          >
            <div className="flex items-center gap-2 rounded-md border border-danger bg-surface-1 p-3 shadow-sm">
              <p className="min-w-0 flex-1 text-sm text-ink">
                {onboardingErrorText(t, toast.code)}
              </p>
              {toast.retry && (
                <Press
                  type="button"
                  onClick={toast.retry}
                  className="h-11 shrink-0 rounded-sm px-3 text-sm font-medium text-brand-text hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("retry")}
                </Press>
              )}
              <Press
                type="button"
                onClick={onDismiss}
                aria-label={t("dismiss")}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-lg text-ink-muted hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                ×
              </Press>
            </div>
          </div>
        </Fade>
      )}
    </AnimatePresence>
  );
}
