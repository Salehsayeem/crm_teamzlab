"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useSessionStore } from "@/lib/session";

/**
 * 02_AppFlow §1: valid session hitting /login|/signup|/verify|/forgot-password
 * → redirect to the default landing. /today doesn't exist until the app shell
 * lands (M1), so the default landing is "/" for now (marketing state).
 */
export default function AuthGuard({ children }: { children: ReactNode }) {
  const token = useSessionStore((s) => s.token);
  const router = useRouter();

  useEffect(() => {
    if (token) router.replace("/");
  }, [token, router]);

  if (token) return null;
  return <>{children}</>;
}
