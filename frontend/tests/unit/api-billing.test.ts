import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  createManualInvoice,
  getPlans,
  getSubscription,
  listInvoices,
  markInvoicePaid,
  startCheckout,
} from "@/lib/api/billing";

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;

const okEnv = (data: unknown) => ({
  data: { ok: true, data },
  error: undefined,
  response: res(true),
});
const errEnv = (code: string, status: number) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: res(false, status),
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
});

describe("GET /billing/plans + /billing/subscription (envelope unwrap)", () => {
  it("plans decode with NUMERIC wire strings untouched (rule 2: no parseFloat)", async () => {
    mockApi.GET.mockResolvedValue(
      okEnv([
        {
          id: "business",
          name: "business",
          price: "2499.00",
          limits: { users: null, contacts: null, pipelines: null },
        },
      ]),
    );
    const result = await getPlans();
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/billing/plans");
    expect(result).toEqual({
      ok: true,
      data: [
        {
          id: "business",
          name: "business",
          price: "2499.00",
          limits: { users: null, contacts: null, pipelines: null },
        },
      ],
    });
  });

  it("subscription decodes usage entries and null limits as returned", async () => {
    const data = {
      plan: "pro",
      trial_active: true,
      trial_ends_at: "2026-12-21T00:00:00Z",
      usage: {
        contacts: { used: 100, limit: null },
        pipelines: { used: 2, limit: null },
        seats: { used: 3, limit: null },
      },
    };
    mockApi.GET.mockResolvedValue(okEnv(data));
    expect(await getSubscription()).toEqual({ ok: true, data });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/billing/subscription");
  });

  it("non-owner 403 maps to ERR_FORBIDDEN", async () => {
    mockApi.GET.mockResolvedValue(errEnv("ERR_FORBIDDEN", 403));
    expect(await getSubscription()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
  });

  it("5xx without an envelope maps to ERR_SERVER; network throws map to ERR_NETWORK", async () => {
    mockApi.GET.mockResolvedValue({
      data: undefined,
      error: undefined,
      response: res(false, 500),
    });
    expect(await getSubscription()).toEqual({ ok: false, code: "ERR_SERVER" });
    mockApi.GET.mockRejectedValue(new TypeError("fail"));
    expect(await getPlans()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("checkout + manual-invoice (POST bodies compile-checked by schema)", () => {
  it("checkout sends provider+plan exactly and passes the response through", async () => {
    const data = {
      id: "i1",
      subscription_id: "s1",
      provider: "bkash",
      amount: "499.00",
      status: "pending",
      external_id: "cs_1",
      paid_at: null,
      created_at: "2026-12-07T00:00:00Z",
      plan: "starter",
      checkout_url: "https://bkash.checkout.invalid/pay",
    };
    mockApi.POST.mockResolvedValue(okEnv(data));
    const result = await startCheckout("bkash", "starter");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/billing/checkout", {
      body: { provider: "bkash", plan: "starter" },
    });
    expect(result).toEqual({ ok: true, data });
  });

  it("manual-invoice sends { plan } only (provider/external_id are backend-set)", async () => {
    mockApi.POST.mockResolvedValue(
      okEnv({ id: "i2", provider: "manual", amount: "0.00", status: "pending" }),
    );
    await createManualInvoice("pro");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/billing/manual-invoice", {
      body: { plan: "pro" },
    });
  });

  it("mark-paid rides the path param; double-mark 409 -> ERR_CONFLICT; unknown -> ERR_NOT_FOUND", async () => {
    mockApi.POST.mockResolvedValue(okEnv({ id: "i1", status: "paid" }));
    const ok = await markInvoicePaid("i1");
    expect(mockApi.POST).toHaveBeenCalledWith(
      "/api/v1/billing/manual-invoice/{invoice_id}/mark-paid",
      { params: { path: { invoice_id: "i1" } } },
    );
    expect(ok.ok).toBe(true);

    mockApi.POST.mockResolvedValue(errEnv("ERR_CONFLICT", 409));
    expect(await markInvoicePaid("i1")).toEqual({ ok: false, code: "ERR_CONFLICT" });

    mockApi.POST.mockResolvedValue(errEnv("ERR_NOT_FOUND", 404));
    expect(await markInvoicePaid("zz")).toEqual({ ok: false, code: "ERR_NOT_FOUND" });
  });

  it("invoices decode newest-first array with wire-string amounts", async () => {
    const data = [
      {
        id: "i2",
        subscription_id: null,
        provider: "manual",
        amount: "2499.00",
        status: "pending",
        external_id: null,
        paid_at: null,
        created_at: "2026-12-07T00:00:00Z",
      },
    ];
    mockApi.GET.mockResolvedValue(okEnv(data));
    expect(await listInvoices()).toEqual({ ok: true, data });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/billing/invoices");
  });
});
