"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import Dialog from "@/components/ui";
import { Btn } from "@/components/ui";
import type { MemberRow } from "@/lib/api/directory";
import { SETTINGS_ROLES, type SettingsRole } from "@/lib/api/settings";
import { normalizeTarget } from "@/lib/validation";
import { DEACTIVATE_WORD, memberHandle } from "./members-table";
import { StateError } from "./ui";

/**
 * §5 dialogs for the members tab. The §5 sheet duties (focus trap + Esc +
 * backdrop rules) come from the shared contacts Dialog; DESTRUCTIVE content
 * sets backdropCloses={false} (02_AppFlow §6: backdrop click does NOT close
 * a typed confirmation). Role choices are the backend's exact enum —
 * SETTINGS_ROLES mirrors backend ROLES verbatim, nothing invented.
 */

export function InviteDialog({
  open,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (target: string, role: SettingsRole) => void;
}) {
  const t = useTranslations("settings.members");
  const tshell = useTranslations("shell");
  const [target, setTarget] = useState("");
  const [role, setRole] = useState<SettingsRole>("member");
  const targetOk = normalizeTarget(target).ok;

  function submit() {
    // The submit button is disabled unless the target normalizes; this guard
    // keeps Enter-key submits honest too (server re-validates either way).
    const parsed = normalizeTarget(target);
    if (!parsed.ok) return;
    onSubmit(parsed.target, role);
  }

  return (
    <Dialog open={open} onClose={onClose} title={t("inviteTitle")} closeLabel={t("close")}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {error ? <StateError message={error} /> : null}
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink">{t("inviteTargetLabel")}</span>
          <input
            type="text"
            className="h-11 rounded-sm border border-border bg-surface-0 px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            value={target}
            placeholder={t("inviteTargetPlaceholder")}
            onChange={(e) => setTarget(e.target.value)}
          />
          <span className="text-xs text-ink-muted">{t("inviteTargetHint")}</span>
          {target.trim() && !targetOk ? (
            <span className="text-xs text-danger-text">{t("inviteInvalidTarget")}</span>
          ) : null}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink">{t("inviteRoleLabel")}</span>
          <select
            className="h-11 rounded-sm border border-border bg-surface-0 px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            value={role}
            onChange={(e) => setRole(e.target.value as SettingsRole)}
          >
            {SETTINGS_ROLES.map((r) => (
              <option key={r} value={r}>
                {tshell(`roles.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Btn>
          <Btn type="submit" loading={busy} disabled={!normalizeTarget(target).ok}>
            {busy ? t("invitePending") : t("inviteSubmit")}
          </Btn>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Role change (Owner-only): confirm dialog, backdrop closes (non-destructive
 * — §6 destructive typing is reserved for deactivate). The role picker is
 * the backend enum verbatim.
 */
export function RoleDialog({
  open,
  row,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  row: MemberRow | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (role: SettingsRole) => void;
}) {
  const t = useTranslations("settings.members");
  const tshell = useTranslations("shell");
  const [role, setRole] = useState<SettingsRole>("member");

  return (
    <Dialog open={open} onClose={onClose} title={t("roleChangeTitle")} closeLabel={t("close")}>
      <div className="flex flex-col gap-3">
        {error ? <StateError message={error} /> : null}
        <p className="text-sm text-ink-muted">
          {t("roleChangeBody", { contact: row ? memberHandle(row) : "" })}
        </p>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink">{t("roleChangeLabel")}</span>
          <select
            className="h-11 rounded-sm border border-border bg-surface-0 px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            value={role}
            onChange={(e) => setRole(e.target.value as SettingsRole)}
          >
            {SETTINGS_ROLES.map((r) => (
              <option key={r} value={r}>
                {tshell(`roles.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Btn>
          <Btn loading={busy} onClick={() => onConfirm(role)}>
            {t("roleChangeConfirm")}
          </Btn>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * §6 DESTRUCTIVE: typed confirmation (DEACTIVATE), backdrop click does NOT
 * close (backdropCloses=false — the Dialog drops its X too). Esc still
 * closes (§5 excludes only the backdrop for destructive content).
 */
export function DeactivateDialog({
  open,
  row,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  row: MemberRow | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("settings.members");
  const [typed, setTyped] = useState("");

  return (
    <Dialog open={open} onClose={onClose} title={t("deactivateTitle")} closeLabel={t("close")} backdropCloses={false}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed === DEACTIVATE_WORD) onConfirm();
        }}
      >
        {error ? <StateError message={error} /> : null}
        <p className="text-sm text-ink-muted">
          {t("deactivateBody", { contact: row ? memberHandle(row) : "" })}
        </p>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink">{t("deactivateTypedLabel")}</span>
          <input
            type="text"
            className="h-11 rounded-sm border border-border bg-surface-0 px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            value={typed}
            autoComplete="off"
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <div className="flex justify-end gap-2">
          <Btn variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Btn>
          <Btn variant="danger" type="submit" loading={busy} disabled={typed !== DEACTIVATE_WORD}>
            {t("deactivateConfirm")}
          </Btn>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Token handover (brief DoD 3): the invite sends NOTHING — the returned
 * token IS the invite. Copy must not claim an email/SMS was sent (rule 12).
 */
export function InviteTokenCard({
  token,
  onClose,
}: {
  token: string;
  onClose: () => void;
}) {
  const t = useTranslations("settings.members");
  const [copied, setCopied] = useState(false);

  function copy() {
    // Clipboard write can reject (permissions/insecure context); degrade honestly.
    navigator.clipboard?.writeText(token).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }

  return (
    <Dialog open onClose={onClose} title={t("tokenTitle")} closeLabel={t("close")}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-ink-muted">{t("tokenBody")}</p>
        <code className="break-all rounded-sm border border-border bg-surface-2 p-3 font-mono text-xs text-ink">
          {token}
        </code>
        <div className="flex justify-end gap-2">
          {typeof navigator !== "undefined" && navigator.clipboard ? (
            <Btn variant="secondary" onClick={copy}>
              {copied ? t("copied") : t("copyToken")}
            </Btn>
          ) : null}
          <Btn variant="ghost" onClick={onClose}>
            {t("close")}
          </Btn>
        </div>
      </div>
    </Dialog>
  );
}
