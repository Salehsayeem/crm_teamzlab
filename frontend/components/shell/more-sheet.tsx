"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { Sheet } from "@/components/motion";
import { focusablesIn } from "@/components/ui";
import { NAV_ICONS, type BikriIcon } from "./icons";
import { isActiveEntry, type NavEntry } from "./nav";

/**
 * 02_AppFlow §6's mobile More sheet (dues/reports/settings, role-filtered).
 * §5 sheet duties live on the host (P3.2 carry): focus trap + Esc + backdrop
 * click closes (non-destructive), drag-to-dismiss comes from the primitive.
 */
export default function MoreSheet({
  open,
  entries,
  role,
  onDismiss,
}: {
  open: boolean;
  entries: NavEntry[];
  /** P3.14 carry: the settings active-prefix is role-scoped (nav.ts). */
  role: string | null;
  onDismiss: () => void;
}) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // Focus lifecycle (P4.7): capture the trigger on open, restore on close.
  // Per open transition only. Declared BEFORE the trap effect below: effects
  // run in declaration order, and the trap focuses the sheet's first link on
  // open — capturing after it would store the link (not the trigger) and the
  // close-restore would .focus() a detached node (K7 gate caught exactly that).
  useEffect(() => {
    if (open) {
      restoreRef.current = document.activeElement as HTMLElement | null;
    } else {
      restoreRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const focusables = () => focusablesIn(panel);
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onDismissRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      {/* Frosted page-bg scrim: a §1 token with alpha, dark-safe in both themes
          (no scrim token exists in §1 and no hex may be invented). */}
      {open && (
        <div
          aria-hidden="true"
          onClick={onDismiss}
          className="fixed inset-0 z-(--z-bottom-sheet) bg-surface-0/80"
        />
      )}
      <Sheet open={open} onDismiss={onDismiss} label={t("nav.more")}>
        <div ref={panelRef} className="fixed inset-x-0 bottom-0 z-(--z-bottom-sheet)">
          <section className="mx-auto max-w-md rounded-t-md border border-border bg-surface-1 p-4 pb-8 shadow-md">
            <h2 className="px-1 text-base font-semibold text-ink">{t("nav.more")}</h2>
            <nav aria-label={t("nav.more")} className="mt-2 flex flex-col gap-1">
              {entries.map((entry) => {
                const Icon = NAV_ICONS[entry.key] as BikriIcon;
                const label = t(`nav.${entry.key}`);
                const active = isActiveEntry(entry, pathname, role);
                return (
                  <Link
                    key={entry.key}
                    href={entry.href}
                    onClick={onDismiss}
                    aria-current={active ? "page" : undefined}
                    className={`flex h-11 items-center gap-3 rounded-sm px-3 text-sm font-medium transition-colors duration-(--dur-fast) ${
                      active
                        ? "bg-brand-soft text-brand-soft-text"
                        : "text-ink-muted hover:bg-surface-2 hover:text-ink"
                    }`}
                  >
                    <Icon />
                    {label}
                  </Link>
                );
              })}
            </nav>
          </section>
        </div>
      </Sheet>
    </>
  );
}
