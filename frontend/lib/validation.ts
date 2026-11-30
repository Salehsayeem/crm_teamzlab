/**
 * Target validation mirroring the backend contract (05_Schema §2 users: phone
 * varchar(20) / citext email; OTP target startswith "+" ⇒ phone, else email —
 * backend/app/services/auth_service.py). BD country locked v1 (PRD FR-101):
 * +8801[3-9]XXXXXXXX, normalized from the common local spellings.
 */

export const BD_PHONE_PATTERN = /^\+8801[3-9]\d{8}$/;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value);
}

export function isBdPhone(value: string): boolean {
  return BD_PHONE_PATTERN.test(value);
}

export type NormalizedTarget =
  | { ok: true; kind: "phone" | "email"; target: string }
  | { ok: false };

/** Pure normalizer, table-tested; the UI never invents formats. */
export function normalizeTarget(raw: string): NormalizedTarget {
  const trimmed = raw.trim();
  if (isEmail(trimmed)) {
    return { ok: true, kind: "email", target: trimmed.toLowerCase() };
  }
  let digits = trimmed.replace(/[^\d+]/g, "");
  if (!digits.startsWith("+")) digits = `+${digits}`;
  if (digits.startsWith("+880")) {
    // +8801… (E.164) or +880-prefixed local without the + … keep digits only
    if (BD_PHONE_PATTERN.test(digits)) {
      return { ok: true, kind: "phone", target: digits };
    }
    return { ok: false };
  }
  // 8801… | 01… | 1… (local spellings) → +880 + subscriber number (drop trunk 0)
  const subscriber = digits.slice(1).replace(/^880/, "").replace(/^0+/, "");
  const candidate = `+880${subscriber}`;
  if (BD_PHONE_PATTERN.test(candidate)) {
    return { ok: true, kind: "phone", target: candidate };
  }
  return { ok: false };
}
