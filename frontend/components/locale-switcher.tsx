"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useLocaleStore } from "@/lib/locale";

/**
 * FR-105: one control cycling bn ⇄ en. The persist store writes the cookie;
 * router.refresh() re-renders server components (and this provider's locale)
 * from it — no locale-prefixed URLs.
 */
export default function LocaleSwitcher() {
  const t = useTranslations("locale");
  const locale = useLocale();
  const setLocale = useLocaleStore((s) => s.setLocale);
  const router = useRouter();
  const next = locale === "bn" ? "en" : "bn";

  return (
    <button
      type="button"
      aria-label={t("switch")}
      title={t("switch")}
      onClick={() => {
        setLocale(next);
        router.refresh();
      }}
      className="flex h-11 items-center rounded-sm bg-surface-2 px-3 text-sm font-medium text-ink transition-colors duration-(--dur-fast) hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
    >
      {t(`names.${next}`)}
    </button>
  );
}
