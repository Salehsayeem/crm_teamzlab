"use client";

import { useId } from "react";
import { OTP_LENGTH, otpCells, sanitizeOtp } from "@/lib/otp";

/**
 * /verify OTP input (02_AppFlow §2): 6 boxes, paste support, auto-advance.
 * ONE accessible input transparently divided by six rendered cells — typing,
 * paste, and backspace behave natively; autocomplete="one-time-code" lets iOS
 * autofill an SMS code. §5: error state comes from the parent (shake +
 * banner), not from the input itself.
 */
export default function OtpInput({
  value,
  onChange,
  label,
  error,
  autoFocus,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
  error?: boolean;
  /** Re-focus on Shake remount (P4.7): the wrong-code shake re-keys the
   * wrapper and previously dropped focus (P3.5 ledgered minor) — the parent
   * flips this on failure so the caret survives. */
  autoFocus?: boolean;
}) {
  const cells = otpCells(value);
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="text-sm font-medium text-ink">
        {label}
      </span>
      <div className="relative">
        <input
          aria-labelledby={id}
          aria-invalid={error ? true : undefined}
          autoFocus={autoFocus}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={OTP_LENGTH}
          value={value}
          onChange={(e) => onChange(sanitizeOtp(e.target.value))}
          className="h-11 w-full rounded-sm border border-border bg-surface-2 text-center text-base text-transparent caret-transparent focus:border-brand focus:outline-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex gap-2 px-2"
        >
          {cells.map((cell, i) => (
            <span
              key={i}
              className="flex h-full flex-1 items-center justify-center border-x border-border"
            >
              {cell}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
