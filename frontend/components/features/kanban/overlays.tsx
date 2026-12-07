"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Fade, Sheet } from "@/components/motion";
import { CloseIcon } from "./icons";
import { LOST_REASON_MAX, LOST_REASONS } from "./lost-reasons";

/**
 * Overlay host for the board (§5 Modal/Bottom-sheet): desktop centered
 * modal, mobile bottom sheet via the motion Sheet primitive (drag-to-
 * dismiss). Host-screen duties live here: focus trap + Esc + backdrop.
 * `destructive` semantics per contract: for the lost-reason dialog and the
 * won-confirm sheet, backdrop click AND Esc both CANCEL the drop (the
 * host passes onDismiss = cancel). The Sheet wrapper keeps its children
 * fixed-positioned (the known deferred minor is sidestepped, unfixed).
 */

export default function Overlay({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const t = useTranslations("kanban.overlay");
  const desktop = useIsDesktop();
  const panelRef = useRef<HTMLDivElement>(null);

  // Focus trap + Esc (§5). Esc cancels the drop for BOTH overlays (the
  // reason is required before a lost move may stand; the won sheet is the
  // win confirm) - the host onClose reverts the optimistic park.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const focusables = () =>
      panel
        ? Array.from(
            panel.querySelectorAll<HTMLElement>(
              "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])",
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
    <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-(--z-bottom-sheet) bg-surface-0/80" />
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
        <button
          type="button"
          aria-label={t("close")}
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
      <Sheet open={open} onDismiss={onClose}>
        <div className="fixed inset-x-0 bottom-0 z-(--z-bottom-sheet)">
          <section className="mx-auto max-w-lg px-2 pb-2">{panel}</section>
        </div>
      </Sheet>
    </>
  );
}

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

/** §5 Won-confirm sheet body ("deal won" + optional dues action, FR-307). */
export function WonSheetBody({
  titleText,
  money,
  contactHint,
  canManageDues,
  busy,
  onConfirm,
  onConfirmDues,
  onCancel,
}: {
  titleText: string;
  money: string;
  contactHint: string | null;
  canManageDues: boolean;
  busy: boolean;
  onConfirm: () => void;
  onConfirmDues: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("kanban.won");
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-muted">
        {titleText} - {money}
      </p>
      {contactHint ? <p className="text-xs text-warn">{contactHint}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex h-11 items-center rounded-sm px-4 text-sm font-medium text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("cancel")}
        </button>
        {canManageDues ? (
          <button
            type="button"
            disabled={busy}
            onClick={onConfirmDues}
            className="flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("confirmDues")}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className="flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("confirm")}
        </button>
      </div>
    </div>
  );
}

/** §5 lost-reason dialog body (FR-306): required i18n reason select. */
export function LostDialogBody({
  dealTitle,
  reason,
  custom,
  error,
  onReason,
  onSubmit,
  onCancel,
}: {
  dealTitle: string;
  reason: string;
  custom: string;
  error: boolean;
  onReason: (reason: string, custom: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("kanban.lost");
  const tr = useTranslations("kanban.lostReasons");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <p className="text-sm text-ink-muted">{t("body", { title: dealTitle })}</p>
      <div className="flex flex-col gap-1">
        <label htmlFor="lost-reason" className="text-sm font-medium text-ink">
          {t("reasonLabel")}
        </label>
        <select
          id="lost-reason"
          required
          value={reason}
          onChange={(e) => onReason(e.target.value, custom)}
          className="h-11 w-full rounded-sm border border-border bg-surface-2 px-3 text-base text-ink focus:border-brand focus:outline-none"
        >
          <option value="">{t("reasonPick")}</option>
          {LOST_REASONS.map((r) => (
            <option key={r} value={r}>
              {tr(r)}
            </option>
          ))}
        </select>
        {reason === "other" ? (
          <input
            id="lost-reason-custom"
            maxLength={LOST_REASON_MAX}
            value={custom}
            onChange={(e) => onReason(reason, e.target.value)}
            placeholder={t("customPlaceholder")}
            className="h-11 w-full rounded-sm border border-border bg-surface-2 px-3 text-base text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none"
          />
        ) : null}
        {error ? (
          <p className="text-xs text-danger-text" role="alert">
            {t("errorRequired")}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex h-11 items-center rounded-sm px-4 text-sm font-medium text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("cancel")}
        </button>
        <button
          type="submit"
          className="flex h-11 items-center rounded-sm bg-danger px-4 text-sm font-medium text-white hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("submit")}
        </button>
      </div>
    </form>
  );
}
