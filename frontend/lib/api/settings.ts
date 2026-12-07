import { api } from "@/lib/api/client";

/**
 * Settings contracts (P3.14) over the frozen backend: PATCH /workspace (name
 * only — currency/locale have NO update path, 05_Schema §1 v1 lock), members
 * management (FR-103/104) and the FR-905 audit view. Literal paths keep
 * payloads compile-checked against schema.d.ts (rule 6); codegen types the
 * 200s opaque, so the { ok, data | error.code } envelope is asserted here
 * (auth.ts pattern); data shapes mirror app/services/{workspace,members,
 * audit}_service. Members listing reuses directory.ts listMembers; workspace
 * reading reuses onboarding.ts getWorkspace — no second fetcher.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

/**
 * Role enum — the backend's own tuple (backend/app/core/permissions.py
 * ROLES), mirrored verbatim. No fifth value, no other casing anywhere.
 */
export const SETTINGS_ROLES = ["owner", "admin", "member", "viewer"] as const;
export type SettingsRole = (typeof SETTINGS_ROLES)[number];

/** members_service.invite / change_role results. */
export type InviteCreated = { invite_token: string; role: string };
export type RoleChanged = { membership_id: string; role: string };
export type MemberDeactivated = { membership_id: string; deactivated: boolean };

/** audit_service._event_dict, trimmed to what the view renders. */
export type AuditEvent = {
  id: string;
  actor_id: string | null;
  actor_type: "user" | "staff";
  action: string;
  entity: string | null;
  entity_id: string | null;
  diff: Record<string, unknown> | null;
  ip: string | null;
  created_at: string;
};

export type AuditPage = { items: AuditEvent[]; next_cursor: string | null };

/**
 * The six producers backend-side (audit_service ACTION_* constants) — the
 * only safe filter-dropdown source; never invented.
 */
export const AUDIT_ACTIONS = [
  "auth.login",
  "contact.delete",
  "export.run",
  "member.role_change",
  "member.deactivate",
  "impersonation.start",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** audit_service.list_events clamps to max(1, min(limit || 50, 200)). */
export const AUDIT_LIMIT_DEFAULT = 50;

/** i18n keys live nested (next-intl splits on "."), so codes map to labels. */
export const AUDIT_ACTION_LABEL_KEYS: Record<AuditAction, string> = {
  "auth.login": "login",
  "contact.delete": "contactDelete",
  "export.run": "exportRun",
  "member.role_change": "roleChange",
  "member.deactivate": "deactivate",
  "impersonation.start": "impersonationStart",
};

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

function decode<T>(
  response: Response,
  data: unknown,
  error: unknown,
): ApiResult<T> {
  const envelope = (response.ok ? data : error) as Envelope<T> | undefined;
  if (envelope?.ok === true) return { ok: true, data: envelope.data };
  if (envelope?.ok === false) return { ok: false, code: envelope.error.code };
  return { ok: false, code: response.status >= 500 ? "ERR_SERVER" : "ERR_HTTP" };
}

/**
 * Owner-only rename. Body carries `name` alone — the server patches only
 * non-null keys (model_dump(exclude_none=True)), so owner_onboarded (P3.6's
 * flag) is never touched, and currency/locale_default have no field to send.
 */
export async function patchWorkspaceName(
  name: string,
): Promise<ApiResult<Record<string, never>>> {
  try {
    const { data, error, response } = await api.PATCH("/api/v1/workspace", {
      body: { name },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * The invite sends NOTHING — the returned token IS the invite; the UI hands
 * it over. Errors: 403 ERR_SEAT_LIMIT (plan seat cap), 409 ERR_ALREADY_MEMBER.
 */
export async function inviteMember(
  target: string,
  role: SettingsRole,
): Promise<ApiResult<InviteCreated>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/members/invite", {
      body: { target, role },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Owner-only; the backend 403s the owner membership ("cannot change the owner role"). */
export async function changeMemberRole(
  membershipId: string,
  role: SettingsRole,
): Promise<ApiResult<RoleChanged>> {
  try {
    const { data, error, response } = await api.PATCH(
      "/api/v1/members/{membership_id}/role",
      { params: { path: { membership_id: membershipId } }, body: { role } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Owner/admin; backend 403s the owner membership ("cannot deactivate the owner"). */
export async function deactivateMember(
  membershipId: string,
): Promise<ApiResult<MemberDeactivated>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/members/{membership_id}/deactivate",
      { params: { path: { membership_id: membershipId } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * FR-905 list — owner-only backend (403 otherwise). Keyset cursor: pass
 * `next_cursor` back verbatim; it is a string only when the page returned
 * exactly `limit` rows. Malformed cursor → 400 ERR_INVALID_CURSOR.
 */
export async function listAuditEvents(
  params: { limit?: number; cursor?: string; action?: string } = {},
): Promise<ApiResult<AuditPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/audit", {
      params: {
        query: {
          limit: params.limit ?? AUDIT_LIMIT_DEFAULT,
          cursor: params.cursor ?? null,
          action: params.action ?? null,
        },
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
