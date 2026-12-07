"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/features/contacts/ui";
import PermissionDenied from "@/components/shell/permission-denied";
import { useSessionStore } from "@/lib/session";
import { settingsAffordances } from "./roles";

/**
 * 02_AppFlow §2: /app/settings/integrations (Owner/Admin). The verified API
 * surface has NO connect/status/disconnect endpoint (DoD #1 gap-diff), so
 * this tab ships the stub-state WhatsApp card only: no connect button wired
 * to an invented endpoint, no copy promising in-app connect (rule 12).
 * Email/calendar are M3 — not rendered as available.
 */
export default function IntegrationsView() {
  const t = useTranslations("settings.integrations");
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = settingsAffordances(role);
  // §2 page-entry gate (client mirror).
  if (!aff.tabs.includes("integrations")) {
    return <PermissionDenied code="ERR_FORBIDDEN" />;
  }
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold text-ink">{t("title")}</h1>
        <p className="mt-1 text-sm text-ink-muted">{t("subtitle")}</p>
      </div>
      <section
        aria-labelledby="integrations-whatsapp-title"
        className="flex flex-col gap-2 rounded-md border border-border bg-surface-1 p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="integrations-whatsapp-title" className="text-base font-semibold text-ink">
            {t("whatsappTitle")}
          </h2>
          <Badge variant="neutral">{t("whatsappBadge")}</Badge>
        </div>
        <p className="text-sm text-ink-muted">{t("whatsappBody")}</p>
      </section>
    </div>
  );
}
