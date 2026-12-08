/**
 * Kanban overlay BODIES (won-confirm + lost-reason) — the §5 host is the
 * shared Dialog in components/ui.tsx (P3.17 consolidation). FR-306/FR-307.
 */
import { useTranslations } from "next-intl";
import { LOST_REASON_MAX, LOST_REASONS } from "./lost-reasons";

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
