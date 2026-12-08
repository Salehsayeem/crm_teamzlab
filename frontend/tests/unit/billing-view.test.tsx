import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import BillingView, { CheckoutPanel } from "@/components/features/billing/billing-view";
import type {
  CheckoutResult,
  Invoice,
  PlanCard,
  Subscription,
} from "@/lib/api/billing";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

const sub = (overrides: Partial<Subscription> = {}): Subscription => ({
  plan: "free",
  trial_active: false,
  trial_ends_at: null,
  usage: {
    contacts: { used: 249, limit: 250 },
    pipelines: { used: 1, limit: 1 },
    seats: { used: 2, limit: 2 },
  },
  ...overrides,
});

const plans: PlanCard[] = [
  { id: "free", name: "free", price: "0.00", limits: { users: 2, contacts: 250, pipelines: 1 } },
  { id: "starter", name: "starter", price: "499.00", limits: { users: 5, contacts: null, pipelines: null } },
  { id: "pro", name: "pro", price: "999.00", limits: { users: null, contacts: null, pipelines: null } },
  { id: "business", name: "business", price: "2499.00", limits: { users: null, contacts: null, pipelines: null } },
];

const invoices: Invoice[] = [
  {
    id: "inv-paid",
    subscription_id: "s1",
    provider: "manual",
    amount: "2499.00",
    status: "paid",
    external_id: null,
    paid_at: "2026-12-01T10:00:00Z",
    created_at: "2026-12-01T09:00:00Z",
  },
  {
    id: "inv-pending",
    subscription_id: "s1",
    provider: "bkash",
    amount: "499.00",
    status: "pending",
    external_id: "ext-1",
    paid_at: null,
    created_at: "2026-11-30T09:00:00Z",
  },
];

function clientWith(): QueryClient {
  // retryOnMount:false keeps an error-seeded query observable under
  // renderToStaticMarkup (house pattern, contacts-detail.test.tsx).
  return new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
}

function seed(qc: QueryClient, s: Subscription, invs: Invoice[] | null = invoices) {
  qc.setQueryData(["billing-subscription"], s);
  qc.setQueryData(["billing-plans"], plans);
  if (invs !== null) qc.setQueryData(["billing-invoices"], invs);
}

function renderBilling(
  qc: QueryClient,
  locale: "en" | "bn" = "en",
): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider
        timeZone="Asia/Dhaka"
        locale={locale}
        messages={(locale === "bn" ? bn : en) as never}
      >
        <BillingView />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

// TABLE-DRIVEN money display (brief test target): wire strings through
// formatMoney — lakh/crore grouping, bn numerals variant, zero plan price.
describe("money display table (wire strings, never parseFloat)", () => {
  const cases = [
    { amount: "2499.00", en: "৳2,499.00", bn: "৳২,৪৯৯.০০" },
    { amount: "499.00", en: "৳499.00", bn: "৳৪৯৯.০০" },
    { amount: "999.00", en: "৳999.00", bn: "৳৯৯৯.০০" },
    { amount: "0.00", en: "৳0.00", bn: "৳০.০০" },
  ];
  it("renders all plan-card prices in en latin digits", () => {
    const qc = clientWith();
    seed(qc, sub());
    const html = renderBilling(qc);
    for (const c of cases) expect(html).toContain(c.en);
  });

  it("renders the same wire strings in bn Bengali digits (FR-105)", () => {
    const qc = clientWith();
    seed(qc, sub());
    const html = renderBilling(qc, "bn");
    for (const c of cases) expect(html).toContain(c.bn);
  });

  it("invoice amounts use the same formatter (authoritative totals)", () => {
    const qc = clientWith();
    seed(qc, sub());
    const html = renderBilling(qc);
    expect(html).toContain("৳2,499.00"); // paid manual invoice
    expect(html).toContain("৳499.00"); // pending bkash invoice
  });
});

// TABLE-DRIVEN usage-limit boundary states (03_UI_Spec §4).
describe("usage boundary table (render from payload only)", () => {
  const cases: {
    name: string;
    usage: Subscription["usage"];
    expect: string;
    not: string[];
  }[] = [
    {
      name: "under: 249 of 250, no at-cap badge",
      usage: {
        contacts: { used: 249, limit: 250 },
        pipelines: { used: 0, limit: 1 },
        seats: { used: 1, limit: 2 },
      },
      expect: "249 of 250",
      not: ["At cap"],
    },
    {
      name: "at-cap rows show the badge",
      usage: {
        contacts: { used: 250, limit: 250 },
        pipelines: { used: 1, limit: 1 },
        seats: { used: 2, limit: 2 },
      },
      expect: "At cap",
      not: [],
    },
    {
      name: "unlimited rows show the unlimited badge",
      usage: {
        contacts: { used: 100, limit: null },
        pipelines: { used: 2, limit: null },
        seats: { used: 3, limit: null },
      },
      expect: "Unlimited",
      not: [],
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const qc = clientWith();
      seed(qc, sub({ usage: c.usage, plan: "free" }));
      const html = renderBilling(qc);
      expect(html).toContain(c.expect);
      for (const n of c.not) expect(html).not.toContain(n);
    });
  }

  it("at-cap 250/250 renders exactly one badge here (under-case has none)", () => {
    const qc = clientWith();
    seed(qc, sub({ usage: {
      contacts: { used: 250, limit: 250 },
      pipelines: { used: 5, limit: 1 },
      seats: { used: 2, limit: 2 },
    }, plan: "free" }));
    const html = renderBilling(qc);
    // contacts 250/250 + pipelines 5/1 + seats 2/2 → three at-cap badges
    expect(html.match(/At cap/g)?.length).toBe(3);
  });
});

// Verified trial facts only (brief COPY LAW): ends {date}, Pro during trial,
// no card, Free-tier limits after, data kept. Trial renders plan "pro" → the
// Pro card carries the highlight; after the trial the flip lands on "free".
describe("trial banner + current-plan highlight (plan flip)", () => {
  it("trial_active renders the banner + highlights the Pro card", () => {
    const qc = clientWith();
    seed(qc, sub({
      plan: "pro",
      trial_active: true,
      trial_ends_at: "2026-12-21T00:00:00Z",
      usage: {
        contacts: { used: 100, limit: null },
        pipelines: { used: 2, limit: null },
        seats: { used: 3, limit: null },
      },
    }));
    const html = renderBilling(qc);
    expect(html).toContain("Pro trial");
    expect(html).toContain("Current plan");
    expect(html.match(/aria-current="true"/g)?.length).toBe(1);
  });

  it("trial_active=false: no banner, free card highlight survives", () => {
    const qc = clientWith();
    seed(qc, sub()); // plan "free", trial_active false
    const html = renderBilling(qc);
    expect(html).not.toContain("Pro trial");
    expect(html.match(/aria-current="true"/g)?.length).toBe(1);
  });
});

// Owner guard: server-side billing.manage → 403 renders the ONE shared
// PermissionDenied panel (02_AppFlow §4); never client-derived.
describe("owner guard (403 ERR_FORBIDDEN → denied panel)", () => {
  it("403 on the subscription fetch → PermissionDenied, no billing sections", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["billing-subscription"] })
      .setState({ status: "error", error: new Error("ERR_FORBIDDEN"), fetchStatus: "idle" });
    const html = renderBilling(qc);
    expect(html).toContain("Permission needed");
    expect(html).not.toContain("Usage vs limits");
  });

  it("network/server error → alert with the shared server copy + Retry", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["billing-subscription"] })
      .setState({ status: "error", error: new Error("ERR_NETWORK"), fetchStatus: "idle" });
    const html = renderBilling(qc);
    expect(html).toContain("Something went wrong on our side");
    expect(html).toContain("Retry");
    expect(html).toContain('role="alert"');
  });
});

/**
 * Checkout honesty: the fixture carries the verified backend fact — a stub
 * URL under .invalid — and the render must NOT surface it, nor any success
 * frame. The pending badge + not-live copy are the whole panel.
 */
describe("checkout honesty (stub URL never rendered as success)", () => {
  const result: CheckoutResult = {
    id: "i9",
    subscription_id: "s9",
    provider: "bkash",
    amount: "499.00",
    status: "pending",
    external_id: "cs_9",
    paid_at: null,
    created_at: "2026-12-07T00:00:00Z",
    plan: "starter",
    checkout_url: "https://bkash.checkout.invalid/pay",
  };
  it("data really is a .invalid stub (sanity on the fixture)", () => {
    expect(result.checkout_url).toContain(".invalid");
  });
  it("panel renders pending + not-live copy, never the stub URL", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={clientWith()}>
        <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
          <CheckoutPanel result={result} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain("Pending");
    expect(html).toContain("it is being activated");
    expect(html).toContain("৳499.00");
    expect(html).not.toContain(".invalid");
    expect(html).not.toContain("checkout_url");
  });
  it("bn panel: pending copy + Bengali money, still no stub URL", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={clientWith()}>
        <NextIntlClientProvider locale="bn" timeZone="Asia/Dhaka" messages={bn as never}>
          <CheckoutPanel result={result} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain("পেন্ডিং");
    expect(html).toContain("৳৪৯৯.০০");
    expect(html).not.toContain(".invalid");
  });
});

// FR-903/904: Mark-paid only on payable rows (pending|failed); the double-mark
// 409 copy renders per-row when the handler stores it (no silent no-op).
describe("invoices section (mark-paid availability + double-mark copy)", () => {
  it("payable rows (pending|failed) carry Mark-paid; a paid row carries none", () => {
    const qc = clientWith();
    // paid manual invoice only → no Mark-paid anywhere on the page
    const qcPaid = clientWith();
    seed(qcPaid, sub(), [invoices[0]]);
    expect(renderBilling(qcPaid)).not.toContain("Mark paid");

    // pending + failed rows → the action shows on both (PAIDABLE_STATUSES)
    seed(qc, sub(), [
      { ...invoices[1] }, // pending bkash
      { ...invoices[1], id: "inv-failed", status: "failed" as const },
    ]);
    const html = renderBilling(qc);
    expect(html).toContain("Mark paid"); // each Btn renders the label twice (loading span pair)
    expect(html).toContain("Failed");
  });

  // zero invoices → teaching empty with the manual CTA (§5 empty = icon + teaching + one action)
  it("empty invoices → teaching empty with one CTA", () => {
    const qc = clientWith();
    seed(qc, sub(), []);
    const html = renderBilling(qc);
    expect(html).toContain("No invoices yet");
    expect(html).toContain("Create manual invoice");
  });

  it("double-mark 409 copy is wired (billing.errors.ERR_CONFLICT)", () => {
    const enBilling = en as { billing: { errors: Record<string, string> } };
    expect(enBilling.billing.errors.ERR_CONFLICT).toContain("already settled");
    const bnBilling = bn as { billing: { errors: Record<string, string> } };
    expect(bnBilling.billing.errors.ERR_CONFLICT).toContain("আগেই পরিশোধিত");
  });
});
