"use client";

import { useLocale, useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Btn, SkeletonBlock } from "@/components/ui";
import PermissionDenied from "@/components/shell/permission-denied";
import { getWorkspace, type Workspace } from "@/lib/api/onboarding";
import { patchWorkspaceName } from "@/lib/api/settings";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { settingsAffordances } from "./roles";
import { formatDate, StateError } from "./ui";

/**
 * 02_AppFlow §2: /app/settings/workspace (Owner/Admin). Currency and
 * locale_default are strictly read-only displays (05_Schema §1 v1 lock — no
 * update path exists, so there is no editor and no PATCH carries them);
 * `name` is editable by the Owner only (PATCH /workspace is owner-only
 * backend; an Admin sees the name read-only). `owner_onboarded` (P3.6's
 * flag) is never sent. Member/Viewer direct-URL → the shared denied panel
 * (client mirror; the backend backstops the write).
 */

export function WorkspaceDetails({
  workspace,
  locale,
  nameEditor,
}: {
  workspace: Workspace;
  locale: string;
  /** Present only for the Owner — admin renders the name as plain text. */
  nameEditor?: React.ReactNode;
}) {
  const t = useTranslations("settings.workspace");
  return (
    <div className="flex flex-col gap-4">
      <dl className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface-1">
        <div className="flex flex-wrap items-center gap-2 p-4">
          <dt className="text-sm font-medium text-ink">{t("nameLabel")}</dt>
          <dd className="ms-auto min-w-0 truncate text-sm text-ink-muted">
            {workspace.name ?? t("nameFallback")}
          </dd>
          {nameEditor ? <dd className="w-full pt-2">{nameEditor}</dd> : null}
        </div>
        <div className="flex items-center gap-2 p-4">
          <dt className="text-sm font-medium text-ink">{t("currencyLabel")}</dt>
          <dd className="ms-auto text-sm text-ink-muted">
            {workspace.currency} — {t("currencyHint")}
          </dd>
        </div>
        <div className="flex items-center gap-2 p-4">
          <dt className="text-sm font-medium text-ink">{t("localeLabel")}</dt>
          <dd className="ms-auto text-sm text-ink-muted">
            {workspace.locale_default} — {t("localeHint")}
          </dd>
        </div>
        {workspace.trial_active && workspace.trial_ends_at ? (
          <div className="flex items-center gap-2 p-4">
            <dt className="text-sm font-medium text-ink">{t("trialLabel")}</dt>
            <dd className="ms-auto text-sm text-ink-muted">
              {formatDate(workspace.trial_ends_at, locale)}
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}

/** Single-field name editor (Owner only); whitespace-only is refused client-side. */
export function NameEditor({
  current,
  error,
  busy,
  onChange,
  onSubmit,
  onCancel,
}: {
  current: string;
  error: string | null;
  busy: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("settings.workspace");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {error ? <StateError message={error} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          className="h-11 min-w-48 flex-1 rounded-sm border border-border bg-surface-0 px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          aria-label={t("nameLabel")}
          defaultValue={current}
          onChange={(e) => onChange(e.target.value)}
          maxLength={120}
        />
        <Btn type="submit" loading={busy}>
          {t("nameSave")}
        </Btn>
        <Btn variant="ghost" onClick={onCancel}>
          {t("nameCancel")}
        </Btn>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------- page container */

function WorkspaceContainer() {
  const t = useTranslations("settings.workspace");
  const terr = useTranslations("settings.errors");
  const codeText = (code: string): string =>
    terr.has(code) ? terr(code) : terr("ERR_HTTP");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = settingsAffordances(role);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["workspace"],
    queryFn: async () => {
      const res = await getWorkspace();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
  });
  const showSkeleton = useDelayedShow(list.isPending);

  async function saveName() {
    const name = draft.trim();
    if (!name) {
      setBanner(terr("ERR_VALIDATION"));
      return;
    }
    setBusy(true);
    setBanner(null);
    const res = await patchWorkspaceName(name);
    setBusy(false);
    if (!res.ok) {
      setBanner(codeText(res.code));
      return;
    }
    setEditing(false);
    void queryClient.refetchQueries({ queryKey: ["workspace"] });
  }

  return (
    <div className="flex flex-col gap-4">
      {/* P4.7 axe gate: the page h1 (the shell header h1 is mobile-only). */}
      <h1 className="sr-only">{t("title")}</h1>
      {list.isError ? (
        (() => {
          const code = list.error instanceof Error ? list.error.message : "ERR_HTTP";
          if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} ask="admin" />;
          return (
            <StateError
              message={codeText(code)}
              onRetry={() => void list.refetch()}
              retryLabel={t("retry")}
            />
          );
        })()
      ) : list.isPending ? (
        showSkeleton ? <SkeletonBlock className="h-64 w-full" /> : null
      ) : (
        <>
          {banner && !editing ? (
            <StateError message={banner} />
          ) : null}
          <WorkspaceDetails
            workspace={list.data}
            locale={locale}
            nameEditor={
              editing ? (
                <NameEditor
                  current={list.data.name ?? ""}
                  error={banner ?? null}
                  busy={busy}
                  onChange={setDraft}
                  onSubmit={() => void saveName()}
                  onCancel={() => {
                    setEditing(false);
                    setBanner(null);
                  }}
                />
              ) : aff.canEditWorkspaceName ? (
                <Btn variant="ghost" onClick={() => setEditing(true)}>
                  {t("nameEdit")}
                </Btn>
                ) : null
            }
          />
        </>
      )}
    </div>
  );
}

export default function WorkspaceView() {
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = settingsAffordances(role);
  // §2 page-entry gate (client mirror): member/viewer never fetch.
  if (!aff.tabs.includes("workspace")) return <PermissionDenied code="ERR_FORBIDDEN" ask="admin" />;
  return <WorkspaceContainer />;
}
