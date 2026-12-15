"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Fade, Press, Sheet } from "@/components/motion";

/** Close glyph (the feature icon files' CloseIcon path, shared-copy). */
function CloseIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

/**
 * Shared §5 primitives kit (P3.17 consolidation of the feature-local ui.tsx
 * copies — P3.8 contacts, P3.12 dues, P3.13 inbox, P3.15 billing). Token-only
 * styling (03_UI_Spec §1); touch targets ≥44px (§3); motion exclusively via
 * components/motion primitives (rule 5). Dark-safety per the P3.5 ruling:
 * brand-soft has a §1 .dark row; danger/warn soft chips keep the sanctioned
 * dark treatment (surface-2 bg + the dark text token, never invented hex).
 * Feature-shaped skeletons (SkeletonRows/SkeletonThread) and inline error
 * banners stay feature-local — they are shape-matched, not duplicates.
 */

/* ------------------------------------------------------------------ button */

type BtnVariant = "primary" | "secondary" | "danger" | "ghost";

export function Btn({
  variant = "primary",
  loading = false,
  className,
  children,
  type = "button",
  onClick,
  disabled,
}: {
  variant?: BtnVariant;
  loading?: boolean;
  className?: string;
  children: ReactNode;
  type?: "submit" | "button";
  onClick?: () => void;
  disabled?: boolean;
}) {
  const base =
    "flex h-11 items-center justify-center gap-2 rounded-sm px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50";
  const variants: Record<BtnVariant, string> = {
    primary: "bg-brand text-white hover:bg-brand-hover",
    secondary: "border border-border bg-surface-1 text-ink hover:bg-surface-2",
    danger: "bg-danger text-white hover:opacity-90",
    ghost: "text-ink-muted hover:bg-surface-2 hover:text-ink",
  };
  return (
    <Press
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={`${base} ${variants[variant]} ${className ?? ""}`}
    >
      {/* §5 loading: width locked (two grid-stacked spans take the wider of
          label vs spinner+label), disabled while pending. */}
      <span className="grid place-items-center [&>span]:col-start-1 [&>span]:row-start-1">
        <span className={loading ? "invisible" : undefined}>{children}</span>
        <span className={loading ? undefined : "invisible"} aria-hidden="true">
          <span className="flex items-center gap-2">
            <span className="h-4 w-4 rounded-full border-2 border-current/30 border-t-current animate-spin motion-reduce:animate-none" />
            {children}
          </span>
        </span>
      </span>
    </Press>
  );
}

/* ------------------------------------------------------------------- badge */

export function Badge({
  variant = "neutral",
  className,
  children,
}: {
  variant?: "brand" | "neutral" | "danger" | "warn";
  className?: string;
  children: ReactNode;
}) {
  const styles = {
    // brand-soft has a §1 dark row; danger/warn softs don't — dark keeps the
    // P3.5 ruling treatment (surface-2 + dark text tokens, no invented hex).
    brand: "bg-brand-soft text-brand-soft-text",
    neutral: "bg-surface-2 text-ink-muted",
    danger:
      "bg-danger-soft text-danger-soft-text dark:bg-surface-2 dark:text-danger-text",
    warn: "bg-warn-soft text-warn-soft-text dark:bg-surface-2 dark:text-warn",
  } as const;
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-xs font-medium ${styles[variant]} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

/* ------------------------------------------------------------- empty state */

/** §5 Empty = icon + teaching copy (FR-1003) + exactly one primary action. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  onAction,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <section
      aria-label={title}
      className="mx-auto flex w-full max-w-md flex-col items-center rounded-md border border-border bg-surface-1 p-8 text-center"
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-brand-soft text-brand-soft-text">
        {icon}
      </span>
      <h2 className="mt-4 text-lg font-semibold text-ink">{title}</h2>
      <p className="mt-2 text-sm text-ink-muted">{body}</p>
      <Btn className="mt-4" onClick={onAction}>
        {action}
      </Btn>
    </section>
  );
}

/* --------------------------------------------------------------- skeleton */

export function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none ${className ?? ""}`}
    />
  );
}

/** Shape-matched table-row skeleton (§4/§5: pulse, no text, >300ms only). */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-sm border border-border bg-surface-1 p-3"
        >
          <SkeletonBlock className="h-4 w-4" />
          <SkeletonBlock className="h-4 w-40" />
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-4 flex-1" />
          <SkeletonBlock className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ dialog */

/** §5 focus-trap query (shared by Dialog + MoreSheet — the two sheet hosts). */
export function focusablesIn(root: HTMLElement | null): HTMLElement[] {
  return root
    ? Array.from(
        root.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
        ),
      ).filter(
        // framer-motion's whileTap sets tabindex="0" even on disabled buttons,
        // so [tabindex] matches <button disabled>; browsers also skip
        // aria-disabled controls — exclude both so `last` is always tabbable.
        (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true",
      )
    : [];
}

export function useIsDesktop() {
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

/**
 * §5 Modal / bottom-sheet (the ONE host; P3.17 consolidation of the contacts
 * / inbox / kanban / today copies): desktop centered modal, mobile bottom
 * sheet on the motion Sheet primitive (drag-to-dismiss). The §5 sheet duties
 * live on the host: focus trap + Esc here; backdrop click closes EXCEPT for
 * destructive content (backdropCloses=false — typed confirmations,
 * 02_AppFlow §6). Scrim = a §1 token with alpha (MoreSheet precedent,
 * dark-safe in both themes). closeLabel names the icon-only close button.
 */
export default function Dialog({
  open,
  onClose,
  title,
  closeLabel,
  backdropCloses = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  closeLabel: string;
  backdropCloses?: boolean;
  children: ReactNode;
}) {
  const desktop = useIsDesktop();
  const panelRef = useRef<HTMLDivElement>(null);

  // §5 focus lifecycle (P4.7 gate fix): capture the trigger on open, restore
  // on close. Runs ONLY on open transitions — the previous single effect
  // re-ran on every parent re-render (inline onClose identities change per
  // render), re-focusing the first focusable mid-typing: a keyboard focus
  // hijack the P4.7 keyboard gate exposed by deps analysis.
  const restoreRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (open) {
      restoreRef.current = document.activeElement as HTMLElement | null;
      focusablesIn(panelRef.current)[0]?.focus();
    } else {
      restoreRef.current?.focus();
    }
  }, [open]);

  // Focus trap + Esc (§5). Escape closes even for destructive dialogs — the
  // §5 rule only excludes the backdrop click for destructive content. The
  // listener installs once per open transition; trap reads live panel and
  // onClose through refs.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusablesIn(panelRef.current);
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

  const scrim = (
    <div
      aria-hidden="true"
      onClick={backdropCloses ? onClose : undefined}
      className="fixed inset-0 z-(--z-bottom-sheet) bg-surface-0/80"
    />
  );

  // §5 mobile: the Sheet WRAPPER is the one dialog (P3.17); a role here too
  // doubled it for AT — K7 strict-mode caught the duplicate (P4.7).
  const panel = (
    <div
      ref={panelRef}
      role={desktop ? "dialog" : undefined}
      aria-modal={desktop ? true : undefined}
      aria-label={title}
      className="max-h-[85dvh] w-full overflow-y-auto rounded-md border border-border bg-surface-1 p-4 shadow-md"
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onClose}
          className="grid h-11 w-11 place-items-center rounded-sm text-ink-muted transition-colors duration-(--dur-fast) hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <CloseIcon />
        </button>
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
      <Sheet
        open={open}
        label={title}
        onDismiss={backdropCloses ? onClose : undefined}
      >
        <div className="fixed inset-x-0 bottom-0 z-(--z-bottom-sheet)">
          <section className="mx-auto max-w-lg px-2 pb-2">{panel}</section>
        </div>
      </Sheet>
    </>
  );
}
