"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

/**
 * TanStack Query for server state (04_TRD §1; brief: contacts/timeline cursor
 * pages, import-job polling). Mounted over the (app) group only. Retry is
 * capped — API errors surface as ERR_* codes with explicit Retry UI
 * (02_AppFlow §4), not silent refetch loops — and window-focus refetch is off
 * to keep the contacts hot path lean (04_TRD §5).
 */
export default function AppProviders({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
