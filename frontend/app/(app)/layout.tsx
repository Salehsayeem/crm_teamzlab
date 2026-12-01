import type { ReactNode } from "react";
import AppShell from "@/components/shell/app-shell";

/** 02_AppFlow §2 App shell block: /app/* implies auth — the P3.7 frame. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
