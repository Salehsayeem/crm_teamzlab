"use client";

import type { ReactNode } from "react";
import { useSessionStore } from "@/lib/session";
import { visibleNav, type NavKey } from "./nav";
import PermissionDenied from "./permission-denied";

/**
 * Client mirror of a 02_AppFlow §2 route's Roles column for server-rendered
 * pages that would otherwise deep-link past the nav mirror (P3.17 fix round 1:
 * /app/reports rendered NotBuilt for every role). visibleNav() is the ONE
 * frontend mirror of FR-901 used ONLY to decide visibility; enforcement stays
 * server-side. Pages whose views already gate on their own fetch (all fetch
 * views render PermissionDenied from their ERR_FORBIDDEN branch) keep that
 * path; this gate is for pages with NO fetch to deny them.
 */
export default function RoleGate({
  navKey,
  ask,
  children,
}: {
  navKey: NavKey;
  ask: "owner" | "admin" | "member";
  children: ReactNode;
}) {
  const role = useSessionStore((s) => s.user?.role ?? null);
  const allowed = visibleNav(role).some((entry) => entry.key === navKey);
  if (!allowed) {
    return <PermissionDenied code="ERR_FORBIDDEN" ask={ask} />;
  }
  return <>{children}</>;
}
