"use client";

import type { ReactNode } from "react";
import { Press } from "@/components/motion";

/**
 * §5 component states for the inbox feature (P3.13). Token-only styling
 * (03_UI_Spec §1); touch targets ≥44px (§3); motion exclusively via
 * components/motion primitives (rule 5). Feature-local copies of the contacts
 * §5 components (onboarding precedent: features don't import across each
 * other) — flagged for the phase sweep's shared-component unification.
 * Dark-safety follows the P3.5 ruling: brand-soft has a §1 dark row; danger
 * chips use surface-2 + the dark danger TEXT token, never invented hex.
 */

type BtnVariant = "primary" | "secondary" | "ghost";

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
    </section>
  );
}

function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none ${className ?? ""}`}
    />
  );
}

/** Shape-matched list skeleton (§4/§5: pulse, no text, >300ms only). */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex flex-col gap-2 rounded-sm border border-border bg-surface-1 p-3"
        >
          <div className="flex items-center gap-3">
            <SkeletonBlock className="h-4 w-32" />
            <SkeletonBlock className="h-4 w-24" />
            <SkeletonBlock className="ml-auto h-4 w-16" />
          </div>
          <SkeletonBlock className="h-4 w-full" />
          <SkeletonBlock className="h-11 w-44" />
        </div>
      ))}
    </div>
  );
}

/** Chat-bubble skeleton for the thread pane (>300ms only). */
export function SkeletonThread() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {Array.from({ length: 4 }, (_, i) => (
        <SkeletonBlock
          key={i}
          className={`h-10 ${i % 2 === 0 ? "mr-auto w-3/4" : "ml-auto w-2/3"}`}
        />
      ))}
    </div>
  );
}
