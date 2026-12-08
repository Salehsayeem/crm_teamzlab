"use client";

import { useEffect, useState } from "react";
import { useSessionStore } from "@/lib/session";

/**
 * The ONE hydration gate (P3.17 hoist of the FE-FIX-1/FE-FIX-2 copies):
 * deterministic false first value (SSR and hydration render agree) first render;
 * the mount effect re-syncs with persist.hasHydrated() and, if hydration was
 * still in flight, onFinishHydration flips it — one extra tick at most.
 */
export function useSessionHydrated(): boolean {
  const [hasHydrated, setHasHydrated] = useState(false);
  useEffect(() => {
    setHasHydrated(useSessionStore.persist.hasHydrated());
    return useSessionStore.persist.onFinishHydration(() => setHasHydrated(true));
  }, []);
  return hasHydrated;
}
