"use client";

import type { ComponentProps, ReactNode } from "react";

/**
 * §5 Input/Select states (03_UI_Spec) — dues-local copy of the house
 * contacts/fields.tsx pattern (per-feature primitives; the shared kit is
 * contacts-scoped). Surface-2 bg, focus border-brand, error = danger border +
 * inline text-xs message with aria wiring. h-11 inputs with text-base (16px,
 * §2 mobile zoom rule); touch targets ≥44px (§3).
 */

const FIELD =
  "w-full rounded-sm border bg-surface-2 px-3 text-base text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none";

function FieldMessage({
  htmlFor,
  error,
  hint,
  live,
}: {
  htmlFor: string;
  error?: string;
  hint?: string;
  /** §5: async post-submit errors (ERR_OVERPAY) must be announced at insertion
   * (03_UI_Spec §5 form rule: "errors announced via aria-live=polite"). */
  live?: boolean;
}) {
  if (error) {
    return (
      <p
        id={`${htmlFor}-error`}
        aria-live={live ? "polite" : undefined}
        className="text-xs text-danger-text"
      >
        {error}
      </p>
    );
  }
  if (hint) {
    return (
      <p
        id={`${htmlFor}-hint`}
        aria-live="polite"
        className="text-xs text-ink-muted"
      >
        {hint}
      </p>
    );
  }
  return null;
}

export function TextInput({
  label,
  htmlFor,
  error,
  hint,
  live,
  className,
  ...props
}: Omit<ComponentProps<"input">, "id"> & {
  label?: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  live?: boolean;
}) {
  const describedby = error
    ? `${htmlFor}-error`
    : hint
      ? `${htmlFor}-hint`
      : undefined;
  return (
    <div className="flex flex-col gap-1">
      {label ? (
        <label htmlFor={htmlFor} className="text-sm font-medium text-ink">
          {label}
        </label>
      ) : null}
      <input
        id={htmlFor}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedby}
        className={`h-11 ${FIELD} ${error ? "border-danger" : "border-border"} ${className ?? ""}`}
        {...props}
      />
      <FieldMessage htmlFor={htmlFor} error={error} hint={hint} live={live} />
    </div>
  );
}

export function TextArea({
  label,
  htmlFor,
  error,
  hint,
  className,
  ...props
}: Omit<ComponentProps<"textarea">, "id"> & {
  label?: string;
  htmlFor: string;
  error?: string;
  hint?: string;
}) {
  const describedby = error
    ? `${htmlFor}-error`
    : hint
      ? `${htmlFor}-hint`
      : undefined;
  return (
    <div className="flex flex-col gap-1">
      {label ? (
        <label htmlFor={htmlFor} className="text-sm font-medium text-ink">
          {label}
        </label>
      ) : null}
      <textarea
        id={htmlFor}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedby}
        className={`min-h-20 py-2 ${FIELD} ${error ? "border-danger" : "border-border"} ${className ?? ""}`}
        {...props}
      />
      <FieldMessage htmlFor={htmlFor} error={error} hint={hint} />
    </div>
  );
}

export function SelectField({
  label,
  htmlFor,
  error,
  hint,
  className,
  children,
  ...props
}: Omit<ComponentProps<"select">, "id" | "children"> & {
  label?: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  const describedby = error
    ? `${htmlFor}-error`
    : hint
      ? `${htmlFor}-hint`
      : undefined;
  return (
    <div className="flex flex-col gap-1">
      {label ? (
        <label htmlFor={htmlFor} className="text-sm font-medium text-ink">
          {label}
        </label>
      ) : null}
      <select
        id={htmlFor}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedby}
        className={`h-11 ${FIELD} ${error ? "border-danger" : "border-border"} ${className ?? ""}`}
        {...props}
      >
        {children}
      </select>
      <FieldMessage htmlFor={htmlFor} error={error} hint={hint} />
    </div>
  );
}

/** ≥44px checkbox row (§3); accent uses the brand token. */
export function Checkbox({
  label,
  className,
  ...props
}: Omit<ComponentProps<"input">, "id" | "type"> & { label: string }) {
  return (
    <label
      className={`flex h-11 min-w-11 cursor-pointer items-center gap-2 rounded-sm px-1 text-sm text-ink ${className ?? ""}`}
    >
      <input type="checkbox" className="h-4 w-4 accent-(--brand)" {...props} />
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
}
