"use client";

import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Btn, EmptyState } from "@/components/ui";
import { SkeletonRows } from "@/components/features/contacts/ui";
import PermissionDenied from "@/components/shell/permission-denied";
import { SettingsIcon } from "@/components/shell/icons";
import { listMembers, type MemberRow } from "@/lib/api/directory";
import { inviteMember, changeMemberRole, deactivateMember, type SettingsRole } from "@/lib/api/settings";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { settingsAffordances } from "./roles";
import { StateError } from "./ui";
import { MembersTable } from "./members-table";
import { DeactivateDialog, InviteDialog, InviteTokenCard, RoleDialog } from "./members-dialogs";

/**
 * 02_AppFlow §2: /app/settings/members (Owner/Admin). List from GET /members
 * (no pagination), invite (owner/admin) that hands over the returned token —
 * nothing is "sent" (rule 12) — role change (owner-ONLY backend, so admin
 * gets no control), deactivate with typed confirmation (02_AppFlow §6
 * destructive: backdrop click does NOT close), owner row protected (no
 * doomed calls), deactivated rows shown with status. No reactivate endpoint
 * exists, so deactivated rows carry no actions.
 */

function MembersContainer() {
  const t = useTranslations("settings.members");
  const terr = useTranslations("settings.errors");
  const codeText = (code: string): string =>
    terr.has(code) ? terr(code) : terr("ERR_HTTP");
  const queryClient = useQueryClient();
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = settingsAffordances(role);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteResult, setInviteResult] = useState<{
    invite_token: string;
    role: string;
  } | null>(null);
  const [roleRow, setRoleRow] = useState<MemberRow | null>(null);
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [deactRow, setDeactRow] = useState<MemberRow | null>(null);
  const [deactBusy, setDeactBusy] = useState(false);
  const [deactError, setDeactError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["members"],
    queryFn: async () => {
      const res = await listMembers();
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    retry: 1,
  });
  const showSkeleton = useDelayedShow(list.isPending);

  async function submitInvite(target: string, role: SettingsRole) {
    setInviteBusy(true);
    setInviteError(null);
    const res = await inviteMember(target, role);
    setInviteBusy(false);
    if (!res.ok) {
      setInviteError(codeText(res.code));
      return;
    }
    // The token is the invite — hand it over; nothing was sent (rule 12).
    setInviteOpen(false);
    setInviteResult(res.data);
  }

  async function submitRole(roleValue: SettingsRole) {
    if (!roleRow) return;
    setRoleBusy(true);
    setRoleError(null);
    const res = await changeMemberRole(roleRow.membership_id, roleValue);
    setRoleBusy(false);
    if (!res.ok) {
      setRoleError(codeText(res.code));
      return;
    }
    setRoleRow(null);
    void queryClient.invalidateQueries({ queryKey: ["members"] });
  }

  async function submitDeactivate() {
    if (!deactRow) return;
    setDeactBusy(true);
    setDeactError(null);
    const res = await deactivateMember(deactRow.membership_id);
    setDeactBusy(false);
    if (!res.ok) {
      setDeactError(codeText(res.code));
      return;
    }
    setDeactRow(null);
    void queryClient.invalidateQueries({ queryKey: ["members"] });
  }

  const rows = list.data?.items ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h1 className="text-lg font-semibold text-ink">{t("title")}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t("subtitle")}</p>
        </div>
        {aff.canInvite ? (
          <div className="ms-auto">
            <Btn onClick={() => { setInviteError(null); setInviteOpen(true); }}>
              {t("inviteCta")}
            </Btn>
          </div>
        ) : null}
      </div>

      {list.isError ? (
        (() => {
          const code = list.error instanceof Error ? list.error.message : "ERR_HTTP";
          if (code === "ERR_FORBIDDEN") return <PermissionDenied code={code} ask="admin" />;
          return (
            <StateError
              message={codeText(code)}
              onRetry={() => void list.refetch()}
              retryLabel={t("retry")}
            />
          );
        })()
      ) : list.isPending && !showSkeleton ? null : list.isPending ? (
        <SkeletonRows />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<SettingsIcon />}
          title={t("emptyTitle")}
          body={t("emptyBody")}
          action={t("inviteCta")}
          onAction={() => { setInviteError(null); setInviteOpen(true); }}
        />
      ) : (
        <MembersTable
          items={rows}
          canChangeRole={aff.canChangeRole}
          canDeactivate={aff.canDeactivate}
          onRole={(row) => { setRoleError(null); setRoleRow(row); }}
          onDeactivate={(row) => { setDeactError(null); setDeactRow(row); }}
        />
      )}

      <InviteDialog
        open={inviteOpen}
        busy={inviteBusy}
        error={inviteError}
        onClose={() => setInviteOpen(false)}
        onSubmit={(target, roleValue) => void submitInvite(target, roleValue)}
      />
      <RoleDialog
        open={roleRow !== null}
        row={roleRow}
        busy={roleBusy}
        error={roleError}
        onClose={() => setRoleRow(null)}
        onConfirm={(roleValue) => void submitRole(roleValue)}
      />
      <DeactivateDialog
        open={deactRow !== null}
        row={deactRow}
        busy={deactBusy}
        error={deactError}
        onClose={() => setDeactRow(null)}
        onConfirm={() => void submitDeactivate()}
      />
      {inviteResult ? (
        <InviteTokenCard
          token={inviteResult.invite_token}
          onClose={() => setInviteResult(null)}
        />
      ) : null}
    </div>
  );
}

export default function MembersView() {
  const role = useSessionStore((s) => s.user?.role ?? null);
  const aff = settingsAffordances(role);
  // §2 page-entry gate (client mirror): member/viewer never fetch.
  if (!aff.tabs.includes("members")) return <PermissionDenied code="ERR_FORBIDDEN" ask="admin" />;
  return <MembersContainer />;
}
