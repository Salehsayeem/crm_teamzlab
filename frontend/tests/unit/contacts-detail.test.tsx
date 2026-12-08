import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ContactDetail from "@/components/features/contacts/contact-detail";
import type { Contact, TimelineItem } from "@/lib/api/contacts";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const ID = "c1";

const contact: Contact = {
  id: ID,
  name: "Rahim",
  primary_phone: "01700000000",
  secondary_phone: null,
  email: null,
  address: null,
  company_id: null,
  owner_id: "u1",
  tags: [],
  custom: {},
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  deleted_at: null,
};

const item = (overrides: Partial<TimelineItem> & { id: string }): TimelineItem =>
  ({ event_at: "2026-12-01T10:00:00Z", ...overrides }) as TimelineItem;

function clientWith(): QueryClient {
  // retryOnMount:false keeps an error-seeded query observable under
  // renderToStaticMarkup — TanStack's optimistic mount path otherwise rewrites
  // an error (no data) query to pending/fetching for the SSR render.
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  qc.setQueryData(["contact", ID], contact);
  return qc;
}

function renderDetail(qc: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <ContactDetail id={ID} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

// §4 state exclusivity (F1 fix): a failed FIRST fetch must surface as the
// error surface with Retry; the teaching empty shows only on success.
describe("timeline error vs teaching empty (03_UI_Spec §4 exclusivity)", () => {
  it("failed first fetch -> Retry alert, never the teaching empty", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["timeline", ID] })
      .setState({ status: "error", error: new Error("ERR_HTTP"), fetchStatus: "idle" });
    const html = renderDetail(qc);
    expect(html).toContain("Retry");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Nothing on the timeline yet");
  });

  it("successful fetch with zero items -> teaching empty, no alert", () => {
    const qc = clientWith();
    qc.setQueryData(["timeline", ID], {
      pages: [{ items: [], next_cursor: null }],
      pageParams: [null],
    });
    const html = renderDetail(qc);
    expect(html).toContain("Nothing on the timeline yet");
    expect(html).not.toContain('role="alert"');
  });
});

// F2 fix: payment rows render the amount exactly once.
describe("timeline row money renders exactly once", () => {
  it("payment headline is the money, no ৳X · ৳X duplication", () => {
    const qc = clientWith();
    qc.setQueryData(["timeline", ID], {
      pages: [
        {
          items: [
            item({
              id: "p1",
              type: "payment",
              amount: "500",
              method: "cash",
              paid_at: "2026-12-01T10:00:00Z",
              note: null,
              dues_account_id: "d1",
            }),
          ],
          next_cursor: null,
        },
      ],
      pageParams: [null],
    });
    const html = renderDetail(qc);
    expect((html.match(/৳500\.00/g) ?? []).length).toBe(1);
    expect(html).not.toContain("৳500.00 · ৳500.00");
  });

  it("deal keeps title · money", () => {
    const qc = clientWith();
    qc.setQueryData(["timeline", ID], {
      pages: [
        {
          items: [
            item({
              id: "d1",
              type: "deal",
              title: "Bulk order",
              value: "90000",
              status: "open",
              stage_id: null,
              pipeline_id: null,
            }),
          ],
          next_cursor: null,
        },
      ],
      pageParams: [null],
    });
    const html = renderDetail(qc);
    expect(html).toContain("Bulk order · ৳90,000.00");
  });
});
