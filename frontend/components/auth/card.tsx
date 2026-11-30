"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import LocaleSwitcher from "@/components/locale-switcher";
import ThemeToggle from "@/components/theme-toggle";
import { Fade } from "@/components/motion";
import { APP_NAME } from "@/lib/brand";

/**
 * Shared auth-screen chrome (02_AppFlow §2 Auth block): centered card, brand
 * mark, and the global FR-105/FR-105.1 controls (locale, theme) reused from
 * P3.1/P3.4 rather than restyled. The session guard lives in AuthGuard; this
 * component only lays out.
 */
export default function AuthCard({
  title,
  identifier,
  children,
}: {
  title: string;
  /** Screen id for the page heading — keeps tests deterministic. */
  identifier: string;
  children: ReactNode;
}) {
  const t = useTranslations();
  return (
    <main className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between p-4">
        <span className="text-lg font-semibold">{APP_NAME}</span>
        <div className="flex items-center gap-2">
          <LocaleSwitcher />
          <ThemeToggle label={t("theme.toggle")} />
        </div>
      </header>
      <Fade>
        <section
          aria-labelledby={`${identifier}-title`}
          className="mx-auto mt-8 w-full max-w-sm rounded-md border border-border bg-surface-1 p-6 shadow-sm md:mt-16"
        >
          <h1 id={`${identifier}-title`} className="text-xl font-semibold">
            {title}
          </h1>
          {children}
        </section>
      </Fade>
    </main>
  );
}
