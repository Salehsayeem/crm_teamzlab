/**
 * Pure OTP-input logic (02_AppFlow §2 /verify: 6-digit, paste support,
 * auto-advance). The component uses ONE accessible input over six rendered
 * cells, so typing/paste/backspace need no per-box focus juggling.
 */

export const OTP_LENGTH = 6;

/** Digits only, capped at 6 — paste ("1 2-3a456") degrades to digits ("123456"). */
export function sanitizeOtp(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, OTP_LENGTH);
}

/** Cell contents for the six-box render: filled chars then empty strings. */
export function otpCells(code: string): string[] {
  return Array.from({ length: OTP_LENGTH }, (_, i) => code[i] ?? "");
}
