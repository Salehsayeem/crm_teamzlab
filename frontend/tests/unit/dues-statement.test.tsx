import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import StatementView from "@/components/features/dues/statement-view";
import PaymentForm from "@/components/features/dues/payment-form";
import {
  initialPaymentForm,
  paymentFormReducer,
} from "@/components/features/dues/model";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const ID = "d1";

const statement = {
  id: ID,
  contact_id: "c1",
  deal_id: null,
  title: "Bulk order",
  total: "125000.55",
  paid: "1.10",
  balance: "124999.45",
  status: "open",
  due_date: "2026-12-31",
  aging: "current",
  payments: [
    {
      id: "p1",
      amount: "0.55",
      method: "cash",
      paid_at: "2026-12-01",
      receipt_file_id: "f1",
      note: "advance",
      entered_by: "u1",
      created_at: "2026-12-01T10:00:00Z",
    },
    {
      id: "p2",
      amount: "0.55",
      method: "bkash",
      paid_at: null,
      receipt_file_id: null,
      note: null,
      entered_by: "u1",
      created_at: "2026-12-02T10:00:00Z",
    },
  ],
};

const contact = { id: "c1", name: "Rahim" };

function clientWith(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  qc.setQueryData(["dues", ID], statement);
  qc.setQueryData(["contact", "c1"], contact);
  return qc;
}

function renderStatement(qc: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <StatementView id={ID} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

function renderFormWithOverpay(): string {
  // The hard block is the SERVER's ERR_OVERPAY; the static render proves the
  // mapped reducer state surfaces INLINE under the amount with values kept.
  const seeded = paymentFormReducer(
    { ...initialPaymentForm, amount: "1500", note: "part payment" },
    { type: "SAVE_FAILED", code: "ERR_OVERPAY" },
  );
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
      <PaymentForm duesId={ID} balance="124999.45" onSaved={() => undefined} initialState={seeded} />
    </NextIntlClientProvider>,
  );
}

// §4 state exclusivity + paisa-exact balance (P4.3 duty).
describe("statement (FR-601/602)", () => {
  it("renders the server balance paisa-exact exactly once, no client math", () => {
    const html = renderStatement(clientWith());
    // BD lakh grouping through the one util — the wire string "124999.45".
    expect(html).toContain("৳1,24,999.45");
    expect((html.match(/৳1,24,999\.45/g) ?? []).length).toBe(1);
    expect(html).toContain("Total ৳1,25,000.55 · Paid ৳1.10");
  });

  it("lists payments in the server's ASCENDING order (no client re-sort)", () => {
    const html = renderStatement(clientWith());
    const cashIndex = html.indexOf("Cash");
    const bkashIndex = html.indexOf("bKash");
    expect(cashIndex).toBeGreaterThan(-1);
    expect(bkashIndex).toBeGreaterThan(-1);
    expect(cashIndex).toBeLessThan(bkashIndex); // p1 (12-01) renders before p2 (12-02)
  });

  it("receipt rows offer the signed download-url button (on-demand)", () => {
    const html = renderStatement(clientWith());
    expect(html).toContain("View receipt");
  });

  it("viewer (no session role) sees no payment form — manage-only affordance", () => {
    const html = renderStatement(clientWith());
    expect(html).not.toContain("Add payment");
  });
});

// 02_AppFlow §3: over-amount payment → INLINE error under amount, form
// values preserved, blocked — never toast-only.
describe("payment form ERR_OVERPAY mapping (static render of the reducer state)", () => {
  it("ERR_OVERPAY renders inline under the amount with every value preserved", () => {
    const html = renderFormWithOverpay();
    expect(html).toContain("This payment exceeds the remaining balance.");
    expect(html).toContain('value="1500"'); // form preserved
    expect(html).toContain("part payment");
    expect(html).toContain("aria-invalid");
    expect(html).toContain('id="payment-amount-error"');
  });

  it("submit stays available to correct the amount (blocked save, not dead form)", () => {
    const html = renderFormWithOverpay();
    expect(html).toContain("Save payment");
  });

  it("upload error codes map inline under the receipt field", () => {
    const seeded = paymentFormReducer(
      { ...initialPaymentForm, amount: "10", receipt: { name: "x.gif", sizeBytes: 5 } },
      { type: "UPLOAD_FAILED", code: "ERR_MIME" },
    );
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <PaymentForm duesId={ID} balance="124999.45" onSaved={() => undefined} initialState={seeded} />
      </NextIntlClientProvider>,
    );
    expect(html).toContain("That file type is not allowed. Use PDF, PNG, JPEG, or WEBP.");
    expect(html).toContain('id="payment-receipt-error"');
    expect(html).toContain('value="10"');
  });

  it("count-up settles exactly on the server string (initial static display)", () => {
    const html = renderStatement(clientWith());
    expect((html.match(/৳1,24,999\.45/g) ?? []).length).toBe(1);
  });
});