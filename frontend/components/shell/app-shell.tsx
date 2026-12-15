"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { APP_NAME } from "@/lib/brand";
import { useSessionStore } from "@/lib/session";
import AppGuard from "./app-guard";
import { CollapseIcon, ExpandIcon, MoreIcon, NAV_ICONS } from "./icons";
import MoreSheet from "./more-sheet";
import { isActiveEntry, splitNav, type NavEntry } from "./nav";
import InstallPrompt from "./install-prompt";
import OfflineBanner from "./offline-banner";
import ShellHeader from "./shell-header";

/**
 * P3.7 app shell (02_AppFlow §2 App shell block): desktop left rail 268/76px
 * collapsible (R-D8, ≥1024px — do-not #4: the toggle really collapses),
 * header 72/64px, mobile/tablet bottom tabs + More sheet below 1024px, the
 * presence-only offline banner, 24px content gutters (§7). Nav = the seven
 * §6 entries, role-filtered reactively from the P3.5 session store, so a
 * mid-session role change re-renders the nav without a reload.
 */
export default function AppShell({ children }: { children: ReactNode }) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const role = useSessionStore((s) => s.user?.role ?? null);
  const [collapsed, setCollapsed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const { tabs, sheet } = splitNav(role);
  const active = [...tabs, ...sheet].find((e) => isActiveEntry(e, pathname, role));

  const railLink = (entry: NavEntry) => {
    const Icon = NAV_ICONS[entry.key];
    const label = t(`nav.${entry.key}`);
    const activeNow = isActiveEntry(entry, pathname, role);
    return (
      <Link
        key={entry.key}
        href={entry.href}
        aria-current={activeNow ? "page" : undefined}
        title={label}
        className={`flex h-11 items-center gap-3 rounded-sm px-3 text-sm font-medium transition-colors duration-(--dur-fast) ${
          activeNow
            ? "bg-brand-soft text-brand-soft-text"
            : "text-ink-muted hover:bg-surface-2 hover:text-ink"
        }`}
      >
        <Icon />
        {collapsed ? null : label}
      </Link>
    );
  };

  return (
    <AppGuard>
      <div className="flex min-h-dvh">
        {/* Desktop rail (R-D8): ≥1024px, 268px expanded / 76px icon-collapsed, sticky. */}
        <aside
          aria-label={t("nav.primary")}
          className="sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-border bg-surface-1 lg:flex"
          style={{ width: collapsed ? 76 : 268 }}
        >
          <div
            className={`flex h-[72px] shrink-0 items-center border-b border-border ${
              collapsed ? "justify-center px-2" : "px-4"
            }`}
          >
            <span className="text-lg font-semibold text-ink">
              {collapsed ? APP_NAME.charAt(0) : APP_NAME}
            </span>
          </div>
          <nav aria-label={t("nav.primary")} className="flex-1 overflow-y-auto p-2">
            {tabs.length > 0 ? (
              <div>
                <p
                  className={`px-3 pb-1 text-xs font-medium uppercase text-ink-muted ${
                    collapsed ? "sr-only" : ""
                  }`}
                >
                  {t("nav.work")}
                </p>
                <div className="flex flex-col gap-1">{tabs.map(railLink)}</div>
                {sheet.length > 0 ? (
                  <>
                    <p
                      className={`px-3 pb-1 pt-4 text-xs font-medium uppercase text-ink-muted ${
                        collapsed ? "sr-only" : ""
                      }`}
                    >
                      {t("nav.manage")}
                    </p>
                    <div className="flex flex-col gap-1">{sheet.map(railLink)}</div>
                  </>
                ) : null}
              </div>
            ) : sheet.length > 0 ? (
              <div>
                <p
                  className={`px-3 pb-1 text-xs font-medium uppercase text-ink-muted ${
                    collapsed ? "sr-only" : ""
                  }`}
                >
                  {t("nav.manage")}
                </p>
                {sheet.map(railLink)}
              </div>
            ) : null}
          </nav>
          <div className="border-t border-border p-2">
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-expanded={!collapsed}
              aria-label={collapsed ? t("rail.expand") : t("rail.collapse")}
              className="flex h-11 w-full items-center justify-center rounded-sm text-ink-muted transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {collapsed ? <ExpandIcon /> : <CollapseIcon />}
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <ShellHeader title={active ? t(`nav.${active.key}`) : APP_NAME} />
          <OfflineBanner />
          <InstallPrompt />
          <main className="flex-1 p-6 pb-24 lg:pb-6">{children}</main>

          {/* Mobile/tablet bottom tabs (R-D8: <1024px, tablet = mobile pattern). */}
          <nav
            aria-label={t("nav.primary")}
            className="fixed inset-x-0 bottom-0 z-(--z-dropdown) flex border-t border-border bg-surface-1 lg:hidden"
          >
            {tabs.map((entry) => {
              const Icon = NAV_ICONS[entry.key];
              const label = t(`nav.${entry.key}`);
              const activeNow = isActiveEntry(entry, pathname, role);
              return (
                <Link
                  key={entry.key}
                  href={entry.href}
                  aria-current={activeNow ? "page" : undefined}
                  className="flex h-14 flex-1 min-w-11 flex-col items-center justify-center gap-0.5 px-1"
                >
                  <span
                    className={`grid h-9 w-9 place-items-center rounded-sm transition-colors duration-(--dur-fast) ${
                      activeNow
                        ? "bg-brand-soft text-brand-soft-text"
                        : "text-ink-muted"
                    }`}
                  >
                    <Icon />
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      activeNow ? "text-brand-soft-text" : "text-ink-muted"
                    }`}
                  >
                    {label}
                  </span>
                </Link>
              );
            })}
            {sheet.length > 0 ? (
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(true)}
                className="flex h-14 flex-1 min-w-11 flex-col items-center justify-center gap-0.5 px-1"
              >
                <span className="grid h-9 w-9 place-items-center rounded-sm text-ink-muted">
                  <MoreIcon />
                </span>
                <span className="text-xs font-medium text-ink-muted">{t("nav.more")}</span>
              </button>
            ) : null}
          </nav>
          <MoreSheet
            open={moreOpen}
            entries={sheet}
            role={role}
            onDismiss={() => setMoreOpen(false)}
          />
        </div>
      </div>
    </AppGuard>
  );
}
