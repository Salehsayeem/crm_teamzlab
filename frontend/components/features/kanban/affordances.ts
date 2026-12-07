/**
 * The kanban affordance mirror (P3.9): FR-901's deals.read / deals.write /
 * views.manage / can_manage_dues / settings.write expressed as ONE pure
 * table-tested function over the P3.5 session role — used ONLY to decide
 * visibility (drag wiring, New-deal + dues buttons, sample-pipeline CTA).
 * Enforcement stays server-side (backend/app/core/permissions.py); any
 * deep-linked/intercepted mutation renders the shared §4 denied panel on the
 * backend 403, exactly like the contacts/nav mirrors before it.
 */

export type KanbanAffordances = {
  canRead: boolean;
  canWrite: boolean; // deals.write — drag wiring, New deal
  canManageDues: boolean; // can_manage_dues — won-sheet dues action (FR-307)
  canManageViews: boolean; // views.manage — all four roles (personal scope)
  canUseSample: boolean; // settings.write — picker's empty-state sample CTA
};

export function kanbanAffordancesFor(role: string | null): KanbanAffordances {
  const canRead = role === "owner" || role === "admin" || role === "member" || role === "viewer";
  const canWrite = role === "owner" || role === "admin" || role === "member";
  const isManager = role === "owner" || role === "admin";
  return {
    canRead,
    canWrite,
    canManageDues: isManager,
    canManageViews: canRead,
    canUseSample: isManager,
  };
}
