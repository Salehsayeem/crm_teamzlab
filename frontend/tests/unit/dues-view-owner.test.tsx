import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import DuesView from "@/components/features/dues/dues-view";
import type { DuesListPage } from "@/lib/api/dues";

// Owner-visibility variant file: zustand's SSR snapshot reads the store's
// INITIAL state, so a pre-render setState isn't visible under
// renderToStaticMarkup — this file swaps the session store for a controlled
// one created WITH the owner session (getInitialState sees it).
vi.mock("@/lib/session", async () => {
  const { create } = await import("zustand");
  const useFakeSession = create<{
    token: string | null;
    user: { userId: string; workspaceId: string; role: string } | null;
  }>()(() => ({
    token: "t",
    user: { userId: "u1", workspaceId: "w1", role: "owner" },
  }));
  return { useSessionStore: useFakeSession };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const ownerPage: DuesListPage = {
  summary: {
    outstanding: "0.00",
    overdue: "0.00",
    current: "0.00",
    "1_30": "0.00",
    "31_60": "0.00",
    "61_90": "0.00",
    "90_plus": "0.00",
  },
  items: [],
};

function renderOwnerDashboard(): string {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  qc.setQueryData(["dues"], ownerPage);
  qc.setQueryData(["contacts", "names"], []);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <DuesView />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

// FR-901 nav-mirror duty: the "New dues" affordance follows the session role
// for VISIBILITY only — the create POST stays server-gated (deep-linked
// viewers get the shared denied panel on the backend 403).
describe("dues dashboard as owner (role-mirrored affordances)", () => {
  it("shows the New dues toolbar affordance and the teaching CTA on empty", () => {
    const html = renderOwnerDashboard();
    expect(html).toContain("New dues");
    expect(html).toContain("No dues yet");
    expect(html).toContain("Record your first sale");
  });
});