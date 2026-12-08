"use client";

import { useTranslations } from "next-intl";
import { useSessionStore } from "@/lib/session";
import { ROLES } from "./nav";

/**
 * 02_AppFlow §4 permission-denied panel — the ONE shared panel (ui-direction
 * §4). It reports what the backend denied (the ERR_* code), who to ask
 * (P3.17: the lowest role that holds the permission — owner-only surfaces →
 * Owner; admin-reachable → Admin; member/viewer surfaces → member context,
 * i.e. the workspace Admin), and it never re-derives permission client-side
 * (FR-901 stays server-only — pages render this on any 403, regardless of
 * what the nav mirror showed).
 */
export default function PermissionDenied({
  code,
  ask = "member",
}: {
  code: string;
  /** Lowest role that holds the denied permission (ruled static map). */
  ask?: "owner" | "admin" | "member";
}) {
  const t = useTranslations("shell");
  const role = useSessionStore((s) => s.user?.role ?? null);
  const roleLabel =
    role !== null && (ROLES as readonly string[]).includes(role)
      ? t(`roles.${role}`)
      : t("roles.unknown");

  return (
    <section
      aria-labelledby="shell-denied-title"
      className="mx-auto my-6 w-full max-w-md rounded-md border border-border bg-surface-1 p-6"
    >
      <h1 id="shell-denied-title" className="text-lg font-semibold text-ink">
        {t("denied.title")}
      </h1>
      <p className="mt-2 text-sm text-ink-muted">
        {t("denied.body", { role: roleLabel, ask: t(`denied.ask.${ask}`) })}
      </p>
      <p className="mt-3 inline-block rounded-sm bg-surface-2 px-2 py-1 font-mono text-xs text-ink-muted">
        <span className="sr-only">{t("denied.codeLabel")}: </span>
        {code}
      </p>
    </section>
  );
}
