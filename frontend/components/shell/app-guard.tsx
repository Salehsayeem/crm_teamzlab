"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useSessionStore } from "@/lib/session";

/**
 * 02_AppFlow §1: an unauthenticated hit on any /app/* route goes to /login
 * with ?next= preserved. The session itself is P3.5's persisted store; the
 * 401-dead branch (silent-refresh exhaustion) routes via SessionBridge.
 */
export function loginRedirectPath(pathname: string): string {
  return `/login?next=${encodeURIComponent(pathname)}`;
}

export default function AppGuard({ children }: { children: ReactNode }) {
  const token = useSessionStore((s) => s.token);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (!token) router.replace(loginRedirectPath(pathname));
  }, [token, pathname, router]);

  if (!token) return null; // §1 redirect in flight
  return <>{children}</>;
}
