import { getTranslations } from "next-intl/server";
import { NAV_ICONS } from "./icons";
import type { NavKey } from "./nav";

/**
 * Placeholder content for nav targets whose pages land in P3.8+ (brief: a
 * nav item must never be a dead link). Honest copy per rule 12 — no fake
 * CTA, no claims of shipped features; the dashboard /app index decision
 * stays parked for P3.11, so no bare /app route is created here.
 */
export default async function NotBuilt({ screen }: { screen: NavKey }) {
  const t = await getTranslations("shell");
  const Icon = NAV_ICONS[screen];
  return (
    <section
      aria-labelledby="not-built-title"
      className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center"
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-brand-soft text-brand-soft-text">
        <Icon />
      </span>
      <h1 id="not-built-title" className="mt-4 text-lg font-semibold text-ink">
        {t("placeholder.title", { screen: t(`nav.${screen}`) })}
      </h1>
      <p className="mt-2 text-sm text-ink-muted">{t("placeholder.body")}</p>
    </section>
  );
}
