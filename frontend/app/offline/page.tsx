import { getTranslations } from "next-intl/server";
import { APP_NAME } from "@/lib/brand";

/**
 * /offline — the SW's precached navigation fallback (P3.16, 02_AppFlow §5).
 * Static + zero client JS on purpose: when the network is down, hashed JS
 * chunks may not be cached yet, so this page must render from the precache
 * HTML alone. The plain link back re-attempts the navigation honestly —
 * online it loads fresh, offline it lands back here.
 */
export const metadata = { title: "Offline" };

export default async function OfflinePage() {
  const t = await getTranslations("offline.page");
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface-0 p-6 text-center">
      <span className="text-lg font-semibold text-ink">{APP_NAME}</span>
      <div className="flex w-full max-w-sm flex-col items-center gap-2 rounded-md border border-border bg-surface-1 p-8">
        <h1 className="text-lg font-semibold text-ink">{t("title")}</h1>
        <p className="text-sm text-ink-muted">{t("body")}</p>
        <a
          href="/app/today"
          className="mt-4 flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("retry")}
        </a>
      </div>
    </main>
  );
}
