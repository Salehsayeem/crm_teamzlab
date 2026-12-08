/**
 * Shared code->copy mapping for onboarding API errors (the copy half of the
 * retired P3.14 ErrorToast; the surface half is the ONE shared toast from
 * P3.17's unification). Codes with copy in messages/*.json; anything unknown
 * falls back to ERR_SERVER.
 */
import type { useTranslations } from "next-intl";

export const KNOWN_CODES = new Set([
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

/** Shared code->copy mapping — the toast and inline per-contact failures. */
export function onboardingErrorText(
  t: ReturnType<typeof useTranslations>,
  code: string,
): string {
  return KNOWN_CODES.has(code) ? t(`errors.${code}`) : t("errors.ERR_SERVER");
}
