"use client";

import type { ComponentProps, ReactNode } from "react";

/**
 * §5 Input states: surface-2 bg, focus border-brand (no shadow), error
 * (danger border + text-xs message under field, aria-describedby). Inputs are
 * h-11 (44px touch target, §3) with text-base (16px, §2 mobile rule).
 */
export default function TextField({
  label,
  htmlFor,
  error,
  hint,
  trailing,
  ...props
}: Omit<ComponentProps<"input">, "id"> & {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  trailing?: ReactNode;
}) {
  const describedby = error
    ? `${htmlFor}-error`
    : hint
      ? `${htmlFor}-hint`
      : undefined;
  const message = error ? (
    <p id={`${htmlFor}-error`} className="text-xs text-danger-text">
      {error}
    </p>
  ) : hint ? (
    <p id={`${htmlFor}-hint`} aria-live="polite" className="text-xs text-ink-muted">
      {hint}
    </p>
  ) : null;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="text-sm font-medium text-ink">
        {label}
      </label>
      <div className="relative">
        <input
          id={htmlFor}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedby}
          className={
            "h-11 w-full rounded-sm border bg-surface-2 px-3 text-base text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none " +
            (error ? "border-danger" : "border-border")
          }
          {...props}
        />
        {trailing}
      </div>
      {message}
    </div>
  );
}
