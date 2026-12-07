/**
 * The nav model (P3.7): 02_AppFlow §6's seven entries expressed over §2's
 * per-route Roles column as ONE typed map — the frontend mirror of FR-901
 * used ONLY to decide visibility. Enforcement stays server-side
 * (backend/app/core/permissions.py); role comes only from the P3.5 session
 * store (`user.role`), never from a fetch. No scattered role checks anywhere
 * else in the shell.
 */

export const ROLES = ["owner", "admin", "member", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export type NavKey =
  | "today"
  | "pipeline"
  | "contacts"
  | "inbox"
  | "dues"
  | "reports"
  | "settings";

export type NavEntry = {
  key: NavKey;
  /** §2 route, exact. */
  href: string;
  /** §2 Roles column over the four FR-901 roles. */
  roles: readonly Role[];
  /** Route prefix that marks the entry active (defaults to href). */
  match?: string;
  /**
   * P3.14 carry: prefixes that deactivate the entry for roles OUTSIDE the
   * given list — the settings active-prefix must not span §2's Owner-only
   * children (audit, billing) for an Admin sitting on a server-denied page,
   * while the Owner keeps "Settings" active there.
   */
  exclude?: readonly { prefix: string; roles: readonly Role[] }[];
};

const ALL_ROLES: readonly Role[] = ROLES;

export const NAV_ENTRIES: readonly NavEntry[] = [
  { key: "today", href: "/app/today", roles: ALL_ROLES },
  { key: "pipeline", href: "/app/pipeline", roles: ALL_ROLES },
  { key: "contacts", href: "/app/contacts", roles: ALL_ROLES },
  { key: "inbox", href: "/app/inbox", roles: ALL_ROLES },
  // §2: "/app/dues | Dues dashboard | Owner/Admin/Viewer" — member excluded
  { key: "dues", href: "/app/dues", roles: ["owner", "admin", "viewer"] },
  { key: "reports", href: "/app/reports", roles: ["owner", "admin"] },
  // §2 has no bare /app/settings row; the nav target is the first settings
  // page, and /app/settings/* marks the entry active — EXCEPT the §2
  // Owner-only children (audit, billing), which only keep it active for the
  // Owner.
  {
    key: "settings",
    href: "/app/settings/workspace",
    roles: ["owner", "admin"],
    match: "/app/settings",
    exclude: [
      { prefix: "/app/settings/audit", roles: ["owner"] },
      { prefix: "/app/settings/billing", roles: ["owner"] },
    ],
  },
];

/**
 * Mirror of §2's Roles column. Deny-by-default: absent or unknown roles see
 * nothing (matches FR-901 `allowed()`'s treatment of unknown roles).
 */
export function visibleNav(role: string | null): NavEntry[] {
  return NAV_ENTRIES.filter(
    (entry) => role !== null && (entry.roles as readonly string[]).includes(role),
  );
}

/** 02_AppFlow §6 mobile tabs: the first four entries; the More sheet carries the rest. */
export const MOBILE_TAB_KEYS = [
  "today",
  "pipeline",
  "contacts",
  "inbox",
] as const;

export function splitNav(role: string | null): {
  tabs: NavEntry[];
  sheet: NavEntry[];
} {
  const visible = visibleNav(role);
  const isTab = (entry: NavEntry) =>
    (MOBILE_TAB_KEYS as readonly string[]).includes(entry.key);
  return {
    tabs: visible.filter(isTab),
    sheet: visible.filter((entry) => !isTab(entry)),
  };
}

export function isActiveEntry(
  entry: NavEntry,
  pathname: string,
  role: string | null = null,
): boolean {
  if (
    entry.exclude?.some(
      ({ prefix, roles }) =>
        (pathname === prefix || pathname.startsWith(`${prefix}/`)) &&
        (role === null || !(roles as readonly string[]).includes(role)),
    )
  ) {
    return false;
  }
  const prefix = entry.match ?? entry.href;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** R-D10 avatar initials (workspace name; no user-name field exists in any payload). */
export function workspaceInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  return words.map((word) => word[0].toUpperCase()).join("");
}
