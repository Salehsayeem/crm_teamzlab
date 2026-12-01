"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import LocaleSwitcher from "@/components/locale-switcher";
import ThemeToggle from "@/components/theme-toggle";
import { logoutAll } from "@/lib/api/auth";
import { getWorkspace, type Workspace } from "@/lib/api/onboarding";
import { APP_NAME } from "@/lib/brand";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { LogOutIcon } from "./icons";
import { ROLES, workspaceInitials } from "./nav";

/**
 * Shell header (03_UI_Spec §7 / ui-direction §3, R-D8): 72px sticky desktop /
 * 64px mobile. Left: workspace identity (name, plan, trial-end — the brief's
 * four allowed /workspace fields; trial date via Intl so no digits are
 * hardcoded). Right: locale switcher, theme toggle, avatar menu. The search
 * and bell slots land with their features (search → P3.8 contact data; bell
 * → M2 per the annex) — shipping them empty would violate do-not #1.
 */
export default function ShellHeader({ title }: { title: string }) {
  const t = useTranslations("shell");
  const tRoot = useTranslations();
  const locale = useLocale();
  const [result, setResult] = useState<{
    status: "loading" | "ok" | "error";
    workspace: Workspace | null;
    code: string | null;
  }>({ status: "loading", workspace: null, code: null });
  const [attempt, setAttempt] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const role = useSessionStore((s) => s.user?.role ?? null);
  const clearSession = useSessionStore((s) => s.clear);
  const showSkeleton = useDelayedShow(result.status === "loading");
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setResult({ status: "loading", workspace: null, code: null });
    void getWorkspace().then((outcome) => {
      if (cancelled) return;
      if (outcome.ok) setResult({ status: "ok", workspace: outcome.data, code: null });
      else setResult({ status: "error", workspace: null, code: outcome.code });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Avatar menu: Esc + click-outside close (§5 dropdown semantics).
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [menuOpen]);

  async function logout() {
    setLoggingOut(true);
    await logoutAll(); // revokes the refresh family; local session drops either way
    clearSession(); // AppGuard then routes to /login?next=…
  }

  const formatDate = (iso: string): string => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
      day: "numeric",
      month: "short",
    }).format(date);
  };

  const roleLabel =
    role !== null && (ROLES as readonly string[]).includes(role)
      ? t(`roles.${role}`)
      : t("roles.unknown");
  const initials = workspaceInitials(result.workspace?.name ?? APP_NAME);

  return (
    <header className="sticky top-0 z-(--z-dropdown) flex h-16 shrink-0 items-center gap-3 border-b border-border bg-surface-0 px-4 lg:h-[72px] lg:px-6">
      <div className="min-w-0 flex-1">
        {/* Mobile (annex): logo + page title. Desktop: workspace identity. */}
        <div className="min-w-0 lg:hidden">
          <h1 className="truncate text-base font-semibold text-ink">
            <span className="text-ink-muted">{APP_NAME}</span>
            {" · "}
            {title}
          </h1>
        </div>
        <div className="hidden min-w-0 lg:block">
          {result.status === "ok" && result.workspace ? (
            <div className="min-w-0">
              <p className="truncate text-base font-semibold leading-5 text-ink">
                {result.workspace.name ?? t("header.workspaceFallback")}
              </p>
              <p className="mt-0.5 truncate text-xs text-ink-muted">
                <span>
                  {t("header.planLabel")}: {result.workspace.plan}
                </span>
                {result.workspace.trial_active && result.workspace.trial_ends_at ? (
                  <span>
                    {" · "}
                    {t("header.trialEnds", {
                      date: formatDate(result.workspace.trial_ends_at),
                    })}
                  </span>
                ) : null}
                {" · "}
                <span>
                  {t("header.roleLabel")}: {roleLabel}
                </span>
              </p>
            </div>
          ) : result.status === "error" ? (
            <div className="flex items-center gap-2">
              <p className="text-sm text-danger-text">{t("header.workspaceError")}</p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="h-11 rounded-sm px-3 text-sm font-medium text-ink-muted transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("header.retry")}
              </button>
            </div>
          ) : showSkeleton ? (
            <div aria-hidden="true" className="flex flex-col gap-1">
              <div className="h-4 w-36 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
              <div className="h-3 w-24 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <LocaleSwitcher />
        <ThemeToggle label={tRoot("theme.toggle")} />
        <div ref={menuRef} className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t("header.accountMenu")}
            onClick={() => setMenuOpen((v) => !v)}
            className="grid h-11 w-11 place-items-center rounded-full bg-brand-soft text-sm font-semibold text-brand-soft-text transition-colors duration-(--dur-fast) hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {initials}
          </button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute right-0 top-full z-(--z-dropdown) mt-2 w-56 rounded-md border border-border bg-surface-1 p-2 shadow-md"
            >
              <p className="truncate px-2 py-1 text-sm font-medium text-ink">
                {result.workspace?.name ?? t("header.workspaceFallback")}
              </p>
              <p className="px-2 pb-1 text-xs text-ink-muted">
                {t("header.roleLabel")}: {roleLabel}
              </p>
              <button
                type="button"
                role="menuitem"
                onClick={() => void logout()}
                disabled={loggingOut}
                className="flex h-11 w-full items-center gap-2 rounded-sm px-2 text-sm text-ink transition-colors duration-(--dur-fast) hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                <LogOutIcon className="h-4 w-4" />
                {loggingOut ? t("header.loggingOut") : t("header.logout")}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
