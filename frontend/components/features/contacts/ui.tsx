"use client";

import type { ReactNode } from "react";
import { Press } from "@/components/motion";

/**
 * Shared §5 component states for the contacts feature (P3.8). Token-only
 * styling (03_UI_Spec §1); touch targets ≥44px (§3); motion exclusively via
 * components/motion primitives (rule 5). Dark-safety: brand-soft is defined
 * in .dark (§1); danger/warn soft chips keep their light hex in dark (§1 gap
 * flagged at P3.1; P3.5 ruling) — the sanctioned dark treatment for those
 * chips is surface-2 + the dark danger/warn TEXT tokens, never invented hex.
 */

/* ------------------------------------------------------------------ button */

type BtnVariant = "primary" | "secondary" | "danger" | "ghost";

export function Btn({
  variant = "primary",
  loading = false,
  className,
  children,
  type = "button",
  onClick,
  disabled,
}: {
  variant?: BtnVariant;
  loading?: boolean;
  className?: string;
  children: ReactNode;
  type?: "submit" | "button";
  onClick?: () => void;
  disabled?: boolean;
}) {
  const base =
    "flex h-11 items-center justify-center gap-2 rounded-sm px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50";
  const variants: Record<BtnVariant, string> = {
    primary: "bg-brand text-white hover:bg-brand-hover",
    secondary: "border border-border bg-surface-1 text-ink hover:bg-surface-2",
    danger: "bg-danger text-white hover:opacity-90",
    ghost: "text-ink-muted hover:bg-surface-2 hover:text-ink",
  };
  return (
    <Press
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={`${base} ${variants[variant]} ${className ?? ""}`}
    >
      {/* §5 loading: width locked (two grid-stacked spans take the wider of
          label vs spinner+label), disabled while pending. */}
      <span className="grid place-items-center [&>span]:col-start-1 [&>span]:row-start-1">
        <span className={loading ? "invisible" : undefined}>{children}</span>
        <span className={loading ? undefined : "invisible"} aria-hidden="true">
          <span className="flex items-center gap-2">
            <span className="h-4 w-4 rounded-full border-2 border-current/30 border-t-current animate-spin motion-reduce:animate-none" />
            {children}
          </span>
        </span>
      </span>
    </Press>
  );
}

/* ------------------------------------------------------------------- badge */

export function Badge({
  variant = "neutral",
  className,
  children,
}: {
  variant?: "brand" | "neutral" | "danger" | "warn";
  className?: string;
  children: ReactNode;
}) {
  const styles = {
    // brand-soft has a §1 dark row; danger/warn softs don't — dark keeps the
    // P3.5 ruling treatment (surface-2 + dark text tokens, no invented hex).
    brand: "bg-brand-soft text-brand-soft-text",
    neutral: "bg-surface-2 text-ink-muted",
    danger:
      "bg-danger-soft text-danger-soft-text dark:bg-surface-2 dark:text-danger-text",
    warn: "bg-warn-soft text-warn-soft-text dark:bg-surface-2 dark:text-warn",
  } as const;
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-xs font-medium ${styles[variant]} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

/* ------------------------------------------------------------- empty state */

/** §5 Empty = icon + teaching copy (FR-1003) + exactly one primary action. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  onAction,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <section
      aria-label={title}
      className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center"
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-brand-soft text-brand-soft-text">
        {icon}
      </span>
      <h2 className="mt-4 text-lg font-semibold text-ink">{title}</h2>
      <p className="mt-2 text-sm text-ink-muted">{body}</p>
      <Btn className="mt-4" onClick={onAction}>
        {action}
      </Btn>
      {/* Honest note: no uptime/feature claims (rule 12) — copy is data-driven. */}
    </section>
  );
}

/* --------------------------------------------------------------- skeletons */

export function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none ${className ?? ""}`}
    />
  );
}

/** Shape-matched table skeleton (§4/§5: pulse, no text, >300ms only). */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-sm border border-border bg-surface-1 p-3"
        >
          <SkeletonBlock className="h-4 w-4" />
          <SkeletonBlock className="h-4 w-40" />
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-4 flex-1" />
          <SkeletonBlock className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}
