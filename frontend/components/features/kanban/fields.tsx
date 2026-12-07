"use client";

import type { ComponentProps, ReactNode } from "react";

/**
 * §5 Input/Select states (03_UI_Spec): surface-2 bg, focus border-brand,
 * error = danger border + inline text-xs message with aria wiring. h-11 with
 * text-base (16px, §2 mobile zoom rule); touch targets >=44px (§3). Kanban's
 * local copy of the contacts field chrome (feature modules stay
 * self-contained; unification is the P3.17 sweep's).
 */

const FIELD =
  "w-full h-11 rounded-sm border bg-surface-2 px-3 text-base text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none";

function FieldMessage({ htmlFor, error, hint }: { htmlFor: string; error?: string; hint?: string }) {
  if (error) {
    return (
      <p id={`${htmlFor}-error`} className="text-xs text-danger-text">{error}</p>
    );
  }
  if (hint) {
    return (
      <p id={`${htmlFor}-hint`} aria-live="polite" className="text-xs text-ink-muted">{hint}</p>
    );
  }
  return null;
}

export function TextInput({
  label,
  htmlFor,
  error,
  hint,
  className,
  ...props
}: Omit<ComponentProps<"input">, "id"> & {
  label?: string;
  htmlFor: string;
  error?: string;
  hint?: string;
}) {
  const describedby = error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1">
      {label ? (
        <label htmlFor={htmlFor} className="text-sm font-medium text-ink">{label}</label>
      ) : null}
      <input
        id={htmlFor}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedby}
        className={`${FIELD} ${error ? "border-danger" : "border-border"} ${className ?? ""}`}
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
  const describedby = error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1">
      {label ? (
        <label htmlFor={htmlFor} className="text-sm font-medium text-ink">{label}</label>
      ) : null}
      <select
        id={htmlFor}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedby}
        className={`${FIELD} ${error ? "border-danger" : "border-border"} ${className ?? ""}`}
        {...props}
      >
        {children}
      </select>
      <FieldMessage htmlFor={htmlFor} error={error} hint={hint} />
    </div>
  );
}
