"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Fade, Sheet } from "@/components/motion";
import { CloseIcon } from "./icons";

/**
 * §5 Modal / bottom-sheet: desktop centered modal, mobile bottom sheet with
 * the Sheet primitive's drag-to-dismiss. The §5 sheet duties (P3.2 carry)
 * live on the host: focus trap + Esc here; backdrop click closes EXCEPT for
 * destructive content (backdropCloses=false — e.g. typed confirmations,
 * 02_AppFlow §6). Scrim = a §1 token with alpha (MoreSheet precedent,
 * dark-safe in both themes).
 */

function useIsDesktop() {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const update = () => setDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return desktop;
}

export default function Dialog({
  open,
  onClose,
  title,
  backdropCloses = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  backdropCloses?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("contacts.dialog");
  const desktop = useIsDesktop();
  const panelRef = useRef<HTMLDivElement>(null);

  // Focus trap + Esc (§5). Escape closes even for destructive dialogs — the
  // §5 rule only excludes the backdrop click for destructive content.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const focusables = () =>
      panel
        ? Array.from(
            panel.querySelectorAll<HTMLElement>(
              "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
            ),
          )
        : [];
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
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
  }, [open, onClose]);

  const scrim = (
    <div
      aria-hidden="true"
      onClick={backdropCloses ? onClose : undefined}
      className="fixed inset-0 z-(--z-bottom-sheet) bg-surface-0/80"
    />
  );

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="max-h-[85dvh] w-full overflow-y-auto rounded-md border border-border bg-surface-1 p-4 shadow-md"
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        {backdropCloses ? (
          <button
            type="button"
            aria-label={t("close")}
            onClick={onClose}
            className="grid h-11 w-11 place-items-center rounded-sm text-ink-muted transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <CloseIcon />
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );

  if (desktop) {
    return open ? (
      <Fade>
        {scrim}
        <div className="fixed inset-0 z-(--z-modal) flex items-center justify-center p-4">
          <div className="w-full max-w-lg">{panel}</div>
        </div>
      </Fade>
    ) : null;
  }

  return (
    <>
      {open ? scrim : null}
      <Sheet open={open} onDismiss={backdropCloses ? onClose : undefined}>
        <div className="fixed inset-x-0 bottom-0 z-(--z-bottom-sheet)">
          <section className="mx-auto max-w-lg px-2 pb-2">{panel}</section>
        </div>
      </Sheet>
    </>
  );
}
