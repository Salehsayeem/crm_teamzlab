"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { logCall, validateCallLog, type Activity, type TodayItem } from "@/lib/api/activities";
import { useFormatters } from "@/lib/use-formatters";
import { Press } from "@/components/motion";
import { useToast } from "@/components/shell/toast";
import Dialog from "@/components/ui";
import { CALL_DURATIONS_SEC, CALL_OUTCOMES } from "./model";

/**
 * FR-404 call-log sheet (P3.10): outcome quick-picks + duration quick-picks
 * + notes in ONE sheet — the mandatory path stays ≤3 taps: Call chip (1) →
 * outcome chips (2) → Save (3). Duration/notes are optional extras that
 * never gate the save. Outcome/duration are STABLE TOKENS/presets stored per
 * contract (outcome free ≤40 chars, duration integer seconds); outcome
 * tokens render localized, unknown tokens raw. Notes ride ActivityIn.body;
 * the subject defaults to "Call: <task subject>" so the required subject
 * never blocks the 3-tap path.
 */

const EMPTY = { outcome: "", duration: null as number | null, notes: "" };

/** §5 chip: 44px tall, selected state via tokens (dark-safe: bg-surface-2 + border). */
function chipClasses(selected: boolean): string {
  return selected
    ? "flex h-11 items-center rounded-full border border-brand bg-brand-soft px-3 text-sm font-medium text-brand-soft-text"
    : "flex h-11 items-center rounded-full border border-border bg-surface-1 px-3 text-sm text-ink hover:bg-surface-2";
}

export default function CallLogSheet({
  item,
  onClose,
  onLogged,
}: {
  item: TodayItem;
  onClose: () => void;
  onLogged: (activity: Activity) => void;
}) {
  const t = useTranslations("today");
  const terr = useTranslations("today.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { number } = useFormatters();
  const toast = useToast();

  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);

  // Re-arm per target: opening the sheet for a different task resets the form.
  useEffect(() => {
    setForm(EMPTY);
    setBusy(false);
  }, [item.id]);

  async function save() {
    const checked = validateCallLog({
      subject: `Call: ${item.subject}`.slice(0, 200),
      body: form.notes.trim() || null,
      contact_id: item.contact_id ?? null,
      deal_id: item.deal_id ?? null,
      outcome: form.outcome || null,
      duration_sec: form.duration,
    });
    if (!checked.ok) {
      // The mirrors make a 422 unreachable through the sheet; if the server
      // still rejects, surface it like any action error (§4 mapped toast).
      toast.show({ kind: "error", message: codeText(checked.code) });
      return;
    }
    setBusy(true);
    const res = await logCall(checked.body);
    setBusy(false);
    if (res.ok) {
      onLogged(res.data);
      onClose();
      return;
    }
    // §4: action errors surface as the mapped toast; Retry re-fires save().
    toast.show({ kind: "error", message: codeText(res.code), retry: () => void save() });
  }

  function toggleOutcome(token: string) {
    setForm((f) => ({ ...f, outcome: f.outcome === token ? "" : token }));
  }

  function toggleDuration(sec: number | null) {
    setForm((f) => ({ ...f, duration: f.duration === sec ? null : sec }));
  }

  return (
    <Dialog open onClose={onClose} title={t("callLog.title")} closeLabel={t("overlay.close")}>
      <div className="flex flex-col gap-4 pt-1">
        <p className="text-sm text-ink-muted">{t("callLog.for", { subject: item.subject })}</p>
        <div>
          <p id="call-outcome-label" className="mb-1 text-sm font-medium text-ink">
            {t("callLog.outcomeLabel")}
          </p>
          <div role="group" aria-labelledby="call-outcome-label" className="flex flex-wrap gap-2">
            {CALL_OUTCOMES.map((token) => (
              <Press
                key={token}
                onClick={() => toggleOutcome(token)}
                aria-pressed={form.outcome === token}
                className={chipClasses(form.outcome === token)}
              >
                {t(`outcomes.${token}`)}
              </Press>
            ))}
          </div>
        </div>
        <div>
          <p id="call-duration-label" className="mb-1 text-sm font-medium text-ink">
            {t("callLog.durationLabel")}
          </p>
          <div role="group" aria-labelledby="call-duration-label" className="flex flex-wrap gap-2">
            {CALL_DURATIONS_SEC.map((sec) => (
              <Press
                key={sec}
                onClick={() => toggleDuration(sec)}
                aria-pressed={form.duration === sec}
                className={chipClasses(form.duration === sec)}
              >
                {t("callLog.minutes", { count: number(sec / 60) })}
              </Press>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="call-notes" className="mb-1 block text-sm font-medium text-ink">
            {t("callLog.notesLabel")}
          </label>
          <textarea
            id="call-notes"
            value={form.notes}
            onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            rows={3}
            maxLength={2000}
            className="w-full rounded-sm border border-border bg-surface-2 px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none"
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 items-center rounded-sm border border-border bg-surface-1 px-4 text-sm font-medium text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("callLog.cancel")}
          </button>
          <Press
            type="button"
            onClick={() => void save()}
            disabled={busy}
            className="flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("callLog.save")}
            </Press>
        </div>
      </div>
    </Dialog>
  );
}

