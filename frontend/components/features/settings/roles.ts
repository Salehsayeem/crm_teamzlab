/**
 * P3.14 mirror of 02_AppFlow §2's settings rows + the stricter per-action
 * gates (FR-901 backend truth): workspace/members/integrations pages are
 * Owner/Admin, audit is Owner-only; PATCH /workspace and PATCH role are
 * Owner-only server-side. Visibility/affordance decisions ONLY — enforcement
 * stays server-side (nav.ts pattern: one typed map, no scattered role
 * checks). Unknown/absent roles are deny-by-default.
 */
export type SettingsTab = "workspace" | "members" | "integrations" | "audit";

export type SettingsAffordances = {
  /** §2 page-entry gates — a tab outside this list renders the denied panel. */
  tabs: readonly SettingsTab[];
  /** PATCH /workspace with a name (owner-only backend; admin sees read-only). */
  canEditWorkspaceName: boolean;
  /** POST /members/invite (owner/admin backend). */
  canInvite: boolean;
  /** PATCH /members/{id}/role (owner-ONLY backend — stricter than the page). */
  canChangeRole: boolean;
  /** POST /members/{id}/deactivate (owner/admin backend). */
  canDeactivate: boolean;
};

const OWNER_ADMIN: readonly SettingsTab[] = [
  "workspace",
  "members",
  "integrations",
];

export function settingsAffordances(role: string | null): SettingsAffordances {
  if (role === "owner") {
    return {
      tabs: [...OWNER_ADMIN, "audit"],
      canEditWorkspaceName: true,
      canInvite: true,
      canChangeRole: true,
      canDeactivate: true,
    };
  }
  if (role === "admin") {
    return {
      tabs: OWNER_ADMIN,
      canEditWorkspaceName: false,
      canInvite: true,
      canChangeRole: false,
      canDeactivate: true,
    };
  }
  return {
    tabs: [],
    canEditWorkspaceName: false,
    canInvite: false,
    canChangeRole: false,
    canDeactivate: false,
  };
}
