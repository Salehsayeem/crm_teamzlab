"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { getWorkspace } from "@/lib/api/onboarding";
import { resolveAuthLanding } from "@/lib/auth-landing";
import { useSessionStore } from "@/lib/session";

/**
 * 02_AppFlow §2: a valid session on /login|/signup|/verify|/forgot-password
 * never stays — and §1 decides where it lands (resolveAuthLanding: the ONE
 * auth-boundary routing decision, shared by verify-ok and login-ok). The flag
 * is not in any auth payload, so the guard reads GET /workspace; a failed
 * lookup falls back to the default landing. Success screens only setSession.
 */
export default function AuthGuard({ children }: { children: ReactNode }) {
  const token = useSessionStore((s) => s.token);
  const role = useSessionStore((s) => s.user?.role ?? null);
  const router = useRouter();

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void getWorkspace().then((result) => {
      // a mid-flight 401 logout clears the store — stay put; the unauth
      // branch below takes over instead of routing a dead session onward
      if (cancelled || !useSessionStore.getState().token) return;
      router.replace(
        resolveAuthLanding({
          role,
          ownerOnboarded: result.ok ? result.data.owner_onboarded : null,
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [token, role, router]);

  if (token) return null;
  return <>{children}</>;
}
