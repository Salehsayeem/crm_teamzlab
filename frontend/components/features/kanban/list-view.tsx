"use client";

import { useTranslations, useLocale } from "next-intl";
import { type Deal } from "@/lib/api/deals";
import { formatDateTime, type Locale } from "@/lib/format";
import { useFormatters } from "@/lib/use-formatters";
import type { Pipeline } from "@/lib/api/directory";

/**
 * The Kanban <-> list toggle's list half (02_AppFlow §2). Same query, same
 * filters as the board - only the presentation flips. Stage names are data
 * (verbatim); status labels are i18n; money via the formatters (never
 * hardcoded digits); expected close via formatDateTime.
 */

const STATUS_BADGE: Record<string, string> = {
  open: "bg-surface-2 text-ink-muted",
  won: "bg-brand-soft text-brand-soft-text",
  lost: "bg-danger-soft text-danger-soft-text dark:bg-surface-2 dark:text-danger-text",
};

export function DealsTable({ deals, stages }: { deals: Deal[]; stages: Pipeline["stages"] }) {
  const t = useTranslations("kanban.list");
  const ts = useTranslations("kanban.status");
  const { money } = useFormatters();
  const locale = useLocale();
  const stageName = (id: string) => stages.find((s) => s.id === id)?.name ?? "-";

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colTitle")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colStage")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colValue")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colStatus")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colClose")}</th>
          </tr>
        </thead>
        <tbody>
          {deals.map((d) => (
            <tr key={d.id} className="border-b border-border hover:bg-surface-2">
              <td className="px-2 py-2 font-medium text-ink">{d.title}</td>
              <td className="px-2 py-2 text-ink">{stageName(d.stage_id)}</td>
              <td className="px-2 py-2 text-ink">{money(d.value)}</td>
              <td className="px-2 py-2">
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[d.status]}`}>
                  {ts(d.status)}
                </span>
              </td>
              <td className="px-2 py-2 text-ink-muted">{d.expected_close_at ? formatDateTime(d.expected_close_at, locale as Locale) : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
