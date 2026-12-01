/**
 * The contacts affordance mirror (P3.8): FR-901's contacts.read /
 * contacts.write / views.manage expressed as ONE pure table-tested function
 * over the P3.5 session role — used ONLY to decide visibility, exactly like
 * the P3.7 nav mirror. Enforcement stays server-side
 * (backend/app/core/permissions.py); any deep-linked/intercepted mutation
 * renders the shared §4 denied panel on the backend 403.
 *
 * FR-204 keeps Export visible for every role (read-surface, anti-lock-in).
 * Import is a write (POST /imports is contacts.write) so it follows the
 * write gate — surfaced to the owner at the UX gate.
 */

export type Affordances = {
  canRead: boolean;
  canWrite: boolean;
  canImport: boolean;
  canExport: boolean;
  canManageViews: boolean;
};

export function affordancesFor(role: string | null): Affordances {
  const canRead = role === "owner" || role === "admin" || role === "member" || role === "viewer";
  const canWrite = role === "owner" || role === "admin" || role === "member";
  return {
    canRead,
    canWrite,
    canImport: canWrite,
    canExport: canRead,
    canManageViews: canRead, // views.manage = all four roles (personal scope)
  };
}
