"use client";

import { useTranslations } from "next-intl";
import { type DealFilters, type DealStatus } from "@/lib/api/deals";
import type { MemberRow, Pipeline } from "@/lib/api/directory";
import { SelectField, TextInput } from "./fields";

/**
 * The six-param filter bar (02_AppFlow §2: Kanban ↔ list toggle; filters +
 * saved views) over the verified GET /deals surface: stage, owner, status,
 * min/max value (pipeline_id is the route param). Money inputs stay strings —
 * invalid input shows an inline hint and the screen never sends it. Saved
 * views (select + save/update/delete) live on the host screen next to the
 * views query, exactly like the contacts list does.
 */

const STATUSES: ("" | DealStatus)[] = ["", "open", "won", "lost"];

export function DealFilterBar({
  filters,
  onFilter,
  stages,
  members,
  views,
  activeViewId,
  onApplyView,
  onSaveView,
  onUpdateView,
  onDeleteView,
  canManageViews,
}: {
  filters: DealFilters;
  onFilter: (patch: Partial<DealFilters>) => void;
  stages: Pipeline["stages"];
  members: MemberRow[];
  views: { id: string; name: string }[];
  activeViewId: string;
  onApplyView: (id: string) => void;
  onSaveView: () => void;
  onUpdateView: () => void;
  onDeleteView: () => void;
  canManageViews: boolean;
}) {
  const t = useTranslations("kanban");
  const minValid = filters.min_value === "" || /^[0-9]+(?:[.][0-9]{1,2})?$/.test(filters.min_value.trim());
  const maxValid = filters.max_value === "" || /^[0-9]+(?:[.][0-9]{1,2})?$/.test(filters.max_value.trim());
  const activeView = views.find((v) => v.id === activeViewId) ?? null;

  return (
    <div className="flex flex-wrap items-end gap-2">
      <SelectField
        htmlFor="deals-stage"
        aria-label={t("filter.stage")}
        className="w-40"
        value={filters.stage_id}
        onChange={(e) => onFilter({ stage_id: e.target.value })}
      >
        <option value="">{t("filter.stageAll")}</option>
        {stages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      {members.length > 0 ? (
        <SelectField
          htmlFor="deals-owner"
          aria-label={t("filter.owner")}
          className="w-44"
          value={filters.owner_id}
          onChange={(e) => onFilter({ owner_id: e.target.value })}
        >
          <option value="">{t("filter.ownerAll")}</option>
          {members
            .filter((m) => m.status === "active")
            .map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.phone ?? m.email ?? m.user_id.slice(0, 8)}
              </option>
            ))}
        </SelectField>
      ) : null}
      <SelectField
        htmlFor="deals-status"
        aria-label={t("filter.status")}
        className="w-36"
        value={filters.status}
        onChange={(e) => onFilter({ status: e.target.value as DealFilters["status"] })}
      >
        {STATUSES.map((s) => (
          <option key={s || "all"} value={s}>
            {t(s === "" ? "filter.statusAll" : `status.${s}`)}
          </option>
        ))}
      </SelectField>
      <div className="w-36">
        <TextInput
          htmlFor="deals-min"
          aria-label={t("filter.min")}
          inputMode="decimal"
          placeholder={t("filter.minPlaceholder")}
          value={filters.min_value}
          error={minValid ? undefined : t("filter.moneyInvalid")}
          onChange={(e) => onFilter({ min_value: e.target.value })}
        />
      </div>
      <div className="w-36">
        <TextInput
          htmlFor="deals-max"
          aria-label={t("filter.max")}
          inputMode="decimal"
          placeholder={t("filter.maxPlaceholder")}
          value={filters.max_value}
          error={maxValid ? undefined : t("filter.moneyInvalid")}
          onChange={(e) => onFilter({ max_value: e.target.value })}
        />
      </div>
      {canManageViews ? (
        <div className="flex flex-wrap items-center gap-2">
          <SelectField
            htmlFor="deals-views"
            aria-label={t("views.label")}
            className="w-44"
            value={activeViewId}
            onChange={(e) => onApplyView(e.target.value)}
          >
            <option value="">{t("views.none")}</option>
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </SelectField>
          <button
            type="button"
            onClick={onSaveView}
            className="flex h-11 items-center rounded-sm px-3 text-sm font-medium text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("views.save")}
          </button>
          {activeView ? (
            <>
              <button
                type="button"
                onClick={onUpdateView}
                className="flex h-11 items-center rounded-sm px-3 text-sm font-medium text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("views.update")}
              </button>
              <button
                type="button"
                onClick={onDeleteView}
                className="flex h-11 items-center rounded-sm px-3 text-sm font-medium text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("views.delete")}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
