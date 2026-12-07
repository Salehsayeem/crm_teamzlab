/**
 * The inbox affordance mirror (P3.13), same discipline as the contacts
 * mirror: FR-901 expressed over the P3.5 session role — used ONLY to decide
 * visibility. Enforcement stays server-side (backend/app/core/permissions.py);
 * any deep-linked/intercepted mutation renders the shared §4 denied panel on
 * the backend 403.
 *
 * Backend gates: list + thread = contacts.read (all four roles); convert =
 * deals.write; resolve/dismiss/send = contacts.write. Over the four FR-901
 * roles both write gates collapse to "not viewer" — kept as two flags so a
 * matrix change in permissions.py surfaces here as a table diff, not silently.
 */

export type InboxAffordances = {
  canRead: boolean;
  canTriage: boolean;
  canSend: boolean;
};

export function affordancesFor(role: string | null): InboxAffordances {
  const canRead =
    role === "owner" || role === "admin" || role === "member" || role === "viewer";
  const canWrite = role === "owner" || role === "admin" || role === "member";
  return { canRead, canTriage: canWrite, canSend: canWrite };
}
