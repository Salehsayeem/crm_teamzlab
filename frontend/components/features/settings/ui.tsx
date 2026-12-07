"use client";

import type { ReactNode } from "react";
import ErrorBanner from "@/components/auth/error-banner";
import { Btn } from "@/components/features/contacts/ui";

/**
 * Shared presentational bits for the settings tabs (P3.14). Dates ride Intl
 * with the bn-BD/en-GB pick (shell-header precedent — no hardcoded digits);
 * the inline error-banner pattern (controller ruling 2) reuses the auth
 * screen's dark-safe banner (OWNER GATE CLOSED treatment: surface-2 +
 * danger-text in dark, never invented hex).
 */

export function formatDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatDateTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** §4 error branch: mapped machine-code message + Retry where safe. */
export function StateError({
  message,
  onRetry,
  retryLabel,
  children,
}: {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  children?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3" role="alert">
      <ErrorBanner>{message}</ErrorBanner>
      {children}
      {onRetry && retryLabel ? (
        <div>
          <Btn variant="secondary" onClick={onRetry}>
            {retryLabel}
          </Btn>
        </div>
      ) : null}
    </section>
  );
}
