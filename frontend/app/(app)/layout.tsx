import type { ReactNode } from "react";
import AppProviders from "@/components/app-providers";
import AppShell from "@/components/shell/app-shell";

/**
 * 02_AppFlow §2 App shell block: /app/* implies auth — the P3.7 frame.
 * AppProviders (P3.8) adds TanStack Query for app-group server state.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <AppProviders>
      <AppShell>{children}</AppShell>
    </AppProviders>
  );
}
