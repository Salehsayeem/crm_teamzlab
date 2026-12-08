import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import DuesView from "@/components/features/dues/dues-view";
import type { DuesListPage } from "@/lib/api/dues";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const duesPage: DuesListPage = {
  summary: {
    outstanding: "12345678.90",
    overdue: "500.00",
    current: "122.00",
    "1_30": "378.00",
    "31_60": "0.00",
    "61_90": "0.00",
    "90_plus": "500.00",
  },
  items: [
    {
      id: "d1",
      contact_id: "c1",
      deal_id: null,
      title: "Bulk order",
      total: "500.00",
      paid: "0.00",
      balance: "500.00",
      status: "open",
      due_date: "2026-11-01",
      aging: "90_plus",
    },
    {
      id: "d2",
      contact_id: "c1",
      deal_id: null,
      title: "Installment plan",
      total: "1000.00",
      paid: "1000.00",
      balance: "0.00",
      status: "settled",
      due_date: null,
      aging: "current",
    },
    {
      id: "d3",
      contact_id: "c2",
      deal_id: null,
      title: "Wholesale ledger",
      total: "800.00",
      paid: "420.00",
      balance: "380.00",
      status: "open",
      due_date: "2026-11-20",
      aging: "1_30",
    },
  ],
};

const contacts = [
  { id: "c1", name: "Rahim" },
  { id: "c2", name: "Karim" },
];

function clientWith(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  return qc;
}

function renderDashboard(qc: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <DuesView />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("dues dashboard (FR-603) — tiles, buckets, per-customer groups", () => {
  it("renders summary tiles paisa-exact through the one money util (crore grouping)", () => {
    const qc = clientWith();
    qc.setQueryData(["dues"], duesPage);
    qc.setQueryData(["contacts", "names"], contacts);
    const html = renderDashboard(qc);
    expect(html).toContain("Total outstanding");
    expect(html).toContain("৳1,23,45,678.90"); // crore grouping, server string untouched
    expect(html).toContain("৳500.00");
    expect((html.match(/৳1,23,45,678\.90/g) ?? []).length).toBe(1);
  });

  it("renders all five aging bucket tiles with localized labels + money", () => {
    const qc = clientWith();
    qc.setQueryData(["dues"], duesPage);
    qc.setQueryData(["contacts", "names"], contacts);
    const html = renderDashboard(qc);
    for (const label of ["Current", "1–30 days", "31–60 days", "61–90 days", "90+ days"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("৳122.00");
    expect(html).toContain("৳378.00");
  });

  it("groups rows per customer with aging + status badges (FR-603)", () => {
    const qc = clientWith();
    qc.setQueryData(["dues"], duesPage);
    qc.setQueryData(["contacts", "names"], contacts);
    const html = renderDashboard(qc);
    expect(html).toContain("Rahim");
    expect(html).toContain("Karim");
    expect(html).toContain("Bulk order");
    expect(html).toContain("90+ days");
    expect(html).toContain(">Open</");
    expect(html).toContain("Settled");
    expect(html).toContain("/app/dues/d1");
    expect(html).toContain("/app/contacts/c1");
  });

  it("empty state teaches without a write CTA for read-only roles (FR-1003)", () => {
    const qc = clientWith();
    qc.setQueryData(["dues"], { summary: {}, items: [] });
    qc.setQueryData(["contacts", "names"], []);
    const html = renderDashboard(qc);
    expect(html).toContain("No dues yet");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Record your first sale");
    expect(html).not.toContain("New dues");
  });

  it("failed first fetch surfaces the inline banner with Retry, never the empty", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["dues"] })
      .setState({ status: "error", error: new Error("ERR_NETWORK"), fetchStatus: "idle" });
    const html = renderDashboard(qc);
    expect(html).toContain("Retry");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("No dues yet");
  });

  it("403 renders the shared permission-denied panel (P3.7 surface)", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["dues"] })
      .setState({ status: "error", error: new Error("ERR_FORBIDDEN"), fetchStatus: "idle" });
    const html = renderDashboard(qc);
    expect(html).toContain("Permission needed");
    expect(html).toContain("ERR_FORBIDDEN");
  });

  it("pending under 300ms renders nothing (skeleton gate)", () => {
    const qc = clientWith();
    const html = renderDashboard(qc);
    expect(html).not.toContain("No dues yet");
    expect(html).not.toContain("role=\"alert\"");
  });
});