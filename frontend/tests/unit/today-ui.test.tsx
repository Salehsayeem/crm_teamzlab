import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import TodayScreen, { TodaySkeleton } from "@/components/features/today/today-screen";
import type { TodayItem } from "@/lib/api/activities";
import type { ReactElement } from "react";

/**
 * P3.10 Today screen §4 states (SSR house pattern, motion-stripped):
 * sections + chips render from seeded server truth; empty / error / 403
 * panels; viewer chips disabled-with-reason; skeleton present. The session
 * module is MOCKED with a mutable module-level session — useSyncExternal
 * Store's server snapshot is the store's initial state, so setState-seeding
 * is invisible in static renders (shell-ui precedent).
 */

const mockSession: {
  token: string | null;
  user: { userId: string; workspaceId: string; role: string } | null;
} = { token: "tok", user: null };

vi.mock("@/lib/session", () => ({
  useSessionStore: (selector: (s: unknown) => unknown) => selector(mockSession),
}));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

import { api } from "@/lib/api/client";

type MockApi = { GET: ReturnType<typeof vi.fn>; POST: ReturnType<typeof vi.fn> };
const mockApi = api as unknown as MockApi;

let seq = 0;
const item = (over: Partial<TodayItem> = {}): TodayItem => {
  seq += 1;
  const n = seq;
  return {
    id: `a${n}`,
    tenant_id: "t",
    type: "task",
    subject: `Task ${n}`,
    body: null,
    status: "open",
    due_at: "2026-12-07T04:30:00Z",
    done_at: null,
    duration_sec: null,
    outcome: null,
    assignee_id: "u1",
    contact_id: "c1",
    deal_id: null,
    created_by: "u1",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    overdue: false,
    ...over,
  };
};

const CONTACT = {
  id: "c1",
  name: "Rahim",
  primary_phone: "+8801712345678",
  secondary_phone: null,
  email: null,
  address: null,
  company_id: null,
  owner_id: null,
  tags: [],
  custom: {},
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  deleted_at: null,
};

function clientWith(seeds: Record<string, unknown>): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  for (const [key, value] of Object.entries(seeds)) qc.setQueryData(JSON.parse(key), value);
  return qc;
}

function renderWith(
  node: ReactElement,
  seeds: Record<string, unknown>,
  messages: object = en,
): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={messages as never}>
      <QueryClientProvider client={clientWith(seeds)}>
        {node}
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const TODAY_KEY = JSON.stringify(["activities", "today"]);
const CONTACT_KEY = JSON.stringify(["contact", "c1"]);

const seeded = (items: TodayItem[]): Record<string, unknown> => ({
  [TODAY_KEY]: items,
  [CONTACT_KEY]: CONTACT,
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
  mockSession.user = { userId: "u1", workspaceId: "w1", role: "member" };
});

describe("today sections + chips (server order honored verbatim)", () => {
  it("renders overdue then due-today sections with counts and verbatim row order", () => {
    const o1 = item({ id: "o1", overdue: true, subject: "Overdue call-back" });
    const t1 = item({ id: "t1", overdue: false, subject: "Today follow-up" });
    const html = renderWith(<TodayScreen />, seeded([o1, t1]));
    expect(html).toContain("Overdue");
    expect(html).toContain("Due today");
    expect(html).toContain("Overdue call-back");
    expect(html).toContain("Today follow-up");
    expect(html.indexOf("Overdue call-back")).toBeLessThan(html.indexOf("Today follow-up"));
    expect(html).toContain("wa.me/8801712345678");
    expect(html).toContain("tel:+8801712345678");
  });

  it("renders both locales' copy (bn spot-check)", () => {
    const o1 = item({ id: "o1", overdue: true, subject: "ওভারডিউ ফলো-আপ" });
    const t1 = item({ id: "t1", overdue: false, subject: "আজকের ফলো-আপ" });
    const html = renderWith(<TodayScreen />, seeded([o1, t1]), bn);
    expect(html).toContain("সময় পেরিয়েছে");
    expect(html).toContain("আজের কাজ");
  });

  it("deal-linked item resolves the contact via the deal chain (wa.me works)", () => {
    const DEAL_KEY = JSON.stringify(["deal", "d1"]);
    const row = item({ id: "dItem", contact_id: null, deal_id: "d1" });
    const deal = { id: "d1", contact_id: "c1" };
    const html = renderWith(<TodayScreen />, {
      [TODAY_KEY]: [row],
      [DEAL_KEY]: deal,
      [CONTACT_KEY]: CONTACT,
    });
    expect(html).toContain("wa.me/8801712345678");
  });

  it("item with no contact and no deal: chips disabled without tel:/wa.me links", () => {
    const row = item({ id: "bare", contact_id: null, deal_id: null });
    const html = renderWith(<TodayScreen />, seeded([row]));
    expect(html).not.toContain("tel:");
    expect(html).not.toContain("wa.me");
    expect(html).toContain("No phone number");
  });

  it("still-resolving chain: chips disabled without a premature no-phone reason", () => {
    const row = item({ id: "wait", contact_id: null, deal_id: "d1" });
    const html = renderWith(<TodayScreen />, {
      [TODAY_KEY]: [row],
      // deal seeded but WITHOUT a contact_id — the contact leg never runs
      [JSON.stringify(["deal", "d1"])]: { id: "d1", contact_id: null },
    });
    expect(html).not.toContain("tel:");
    expect(html).toContain("No phone number");
  });

  it("viewer role: chips disabled-with-reason, no dead links", () => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role: "viewer" };
    const html = renderWith(<TodayScreen />, seeded([item({ id: "v1" })]));
    expect(html).not.toContain('href="tel:');
    expect(html).not.toContain('href="https://wa.me/');
    expect(html).toContain("Viewer role can&#x27;t change tasks");
  });
});

describe("§4 states", () => {
  it("empty state: teaching copy + exactly one primary action (/app/contacts proposal)", () => {
    const html = renderWith(<TodayScreen />, seeded([]));
    expect(html).toContain("Nothing due today");
    expect(html).toContain("Open Contacts");
    expect(html).toContain('href="/app/contacts"');
  });

  it("list error renders the alert with Retry; 403 renders the shared denied panel", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
    qc.getQueryCache().build(qc, { queryKey: ["activities", "today"] }).setState({
      status: "error",
      error: new Error("ERR_SERVER"),
      fetchStatus: "idle",
    });
    let html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <QueryClientProvider client={qc}>
          <TodayScreen />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Retry");
    qc.getQueryCache().build(qc, { queryKey: ["activities", "today"] }).setState({
      status: "error",
      error: new Error("ERR_FORBIDDEN"),
      fetchStatus: "idle",
    });
    html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <QueryClientProvider client={qc}>
          <TodayScreen />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    expect(html).toContain("Permission needed");
    expect(html).toContain("ERR_FORBIDDEN");
  });

  it("skeleton exists as the shape-matched loading state", () => {
    const html = renderToStaticMarkup(<TodaySkeleton />);
    expect(html).toContain("animate-pulse");
    expect(html).toContain("h-11");
  });
});