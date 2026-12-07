"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useSessionStore } from "@/lib/session";

export function loginRedirectPath(pathname: string): string {
  return `/login?next=${encodeURIComponent(pathname)}`;
}

/**
 * FE-2 (P4.1): the store's token is the PRE-hydration initial state during
 * the hydration render (useSyncExternalStore server snapshot), so `!token`
 * there means "not yet known", not "unauthenticated". Acting on it bounced
 * every authenticated cold load (deep link / refresh) /app/X → /login?next=
 * → /app/today. §1's WHAT is unchanged: same loginRedirectPath, ?next=
 * preserved; the P3.6 landing decision stays in lib/auth-landing + the
 * (auth) AuthGuard. Only WHEN the guard acts is gated.
 */
export function guardRedirect({
  hydrated,
  token,
  pathname,
}: {
  hydrated: boolean;
  token: string | null;
  pathname: string;
}): string | null {
  if (!hydrated) return null; // pre-hydration: token unknown — never bounce
  return token ? null : loginRedirectPath(pathname);
}

function useSessionHydrated(): boolean {
  // Deterministic false first value (SSR + hydration render agree); the mount
  // effect re-syncs with persist.hasHydrated() and, if hydration was still in
  // flight, onFinishHydration flips it — one extra tick at most.
  const [hasHydrated, setHasHydrated] = useState(false);
  useEffect(() => {
    setHasHydrated(useSessionStore.persist.hasHydrated());
    return useSessionStore.persist.onFinishHydration(() => setHasHydrated(true));
  }, []);
  return hasHydrated;
}

export default function AppGuard({ children }: { children: ReactNode }) {
  const token = useSessionStore((s) => s.token);
  const hydrated = useSessionHydrated();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    const to = guardRedirect({ hydrated, token, pathname });
    if (to) router.replace(to);
  }, [hydrated, token, pathname, router]);

  if (!hydrated || !token) return null; // §1 redirect in flight / hydration gate
  return <>{children}</>;
}
