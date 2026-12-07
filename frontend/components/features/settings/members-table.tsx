"use client";

import { useLocale, useTranslations } from "next-intl";
import { Badge, Btn } from "@/components/features/contacts/ui";
import type { MemberRow } from "@/lib/api/directory";
import { SETTINGS_ROLES } from "@/lib/api/settings";
import { formatDate } from "./ui";

/**
 * Identity is phone/email — no display-name field exists in any members
 * payload (P3.7 ruling; R-D10 avatars are initials only).
 */
export function memberHandle(row: MemberRow): string {
  return row.phone ?? row.email ?? row.membership_id.slice(0, 8);
}

/** §6 typed-confirmation word for deactivation — locale-neutral like DELETE. */
export const DEACTIVATE_WORD = "DEACTIVATE";

/** Role label from the shared shell.roles.* keys (no duplicated catalog). */
export function RoleText({ role }: { role: string }) {
  const t = useTranslations("shell");
  const known = (SETTINGS_ROLES as readonly string[]).includes(role);
  return <>{known ? t(`roles.${role}`) : t("roles.unknown")}</>;
}

export function MembersTable({
  items,
  canChangeRole,
  canDeactivate,
  onRole,
  onDeactivate,
}: {
  items: MemberRow[];
  canChangeRole: boolean;
  canDeactivate: boolean;
  onRole: (row: MemberRow) => void;
  onDeactivate: (row: MemberRow) => void;
}) {
  const t = useTranslations("settings.members");
  const locale = useLocale();
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colContact")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colRole")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colStatus")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colJoined")}</th>
            <th scope="col" className="px-2 py-2 text-start text-xs font-medium text-ink-muted">{t("colActions")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((row) => {
            const isOwner = row.role === "owner";
            const deactivated = row.status === "deactivated";
            return (
              <tr
                key={row.membership_id}
                className={deactivated ? "border-b border-border opacity-60" : "border-b border-border"}
              >
                <td className="px-2 py-2 font-medium text-ink">{memberHandle(row)}</td>
                <td className="px-2 py-2 text-ink-muted"><RoleText role={row.role} /></td>
                <td className="px-2 py-2">
                  {deactivated ? (
                    <Badge variant="danger">{t("statusDeactivated")}</Badge>
                  ) : (
                    <Badge variant="brand">{t("statusActive")}</Badge>
                  )}
                </td>
                <td className="px-2 py-2 text-ink-muted">
                  {row.joined_at ? formatDate(row.joined_at, locale) : t("joinedNever")}
                </td>
                <td className="px-2 py-2">
                  {isOwner || deactivated ? null : (
                    <div className="flex gap-1">
                      {canChangeRole ? (
                        <Btn variant="ghost" onClick={() => onRole(row)}>
                          {t("roleChangeLabel")}
                        </Btn>
                      ) : null}
                      {canDeactivate ? (
                        <Btn variant="ghost" className="text-danger-text" onClick={() => onDeactivate(row)}>
                          {t("deactivateLabel")}
                        </Btn>
                      ) : null}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
