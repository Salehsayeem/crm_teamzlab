import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { LOCALE_COOKIE_KEY, localeFromPersistCookie } from "@/i18n/config";

/**
 * Non-segment setup (next-intl "usage without i18n routing"): the locale lives
 * in a cookie that lib/locale.ts writes, so URLs stay locale-prefix-free and
 * server components read the same preference the switcher sets.
 */
export default getRequestConfig(async () => {
  const store = await cookies();
  const locale = localeFromPersistCookie(store.get(LOCALE_COOKIE_KEY)?.value);
  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
