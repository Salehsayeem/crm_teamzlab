/**
 * Pure shared i18n constants (no server-only imports — client stores and
 * i18n/request.ts both consume this). FR-105: switcher, not localized routes,
 * so there is no [locale] URL segment; bn default per PRD audience.
 */
export const locales = ["bn", "en"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "bn";

/** Stores the zustand persist envelope (same shape lib/theme.ts writes). */
export const LOCALE_COOKIE_KEY = "bikri-locale";

/** Cookie value is client input: validate against the allowlist, else default. */
export function resolveLocale(requested: unknown): Locale {
  return (locales as readonly string[]).includes(String(requested))
    ? (requested as Locale)
    : defaultLocale;
}

/** Parse the persist envelope `{ state: { locale } }` for the SSR request config. */
export function localeFromPersistCookie(raw: string | undefined | null): Locale {
  if (!raw) return defaultLocale;
  try {
    return resolveLocale(JSON.parse(raw)?.state?.locale);
  } catch {
    return defaultLocale;
  }
}
