import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  addPayment,
  createDues,
  getDealForPrefill,
  getStatement,
  listDues,
} from "@/lib/api/dues";

type MockApi = { GET: ReturnType<typeof vi.fn>; POST: ReturnType<typeof vi.fn> };
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;
const envelope = (data: unknown) => ({
  data: { ok: true, data },
  error: undefined,
  response: res(true),
});
const errEnvelope = (code: string, status = 400) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: res(false, status),
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
});

/**
 * Dues contract (FR-601–603, P3.12): envelope decode per the auth.ts bar;
 * money rides the wire ONLY as decimal strings (CLAUDE.md rule 2) — the POST
 * bodies below prove no JS number ever reaches the wire for money fields.
 */

describe("listDues decode (FR-603)", () => {
  it("decodes summary + items on the literal path", async () => {
    const page = {
      summary: {
        outstanding: "12345678.90",
        overdue: "500.00",
        current: "100.00",
        "1_30": "200.00",
        "31_60": "0.00",
        "61_90": "0.00",
        "90_plus": "200.00",
      },
      items: [],
    };
    mockApi.GET.mockResolvedValue(envelope(page));
    const out = await listDues();
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/dues");
    expect(out).toEqual({ ok: true, data: page });
    expect(out.ok && out.data.summary.outstanding).toBe("12345678.90");
  });

  it("maps error envelopes and HTTP fallbacks per the auth.ts bar", async () => {
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await listDues()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockResolvedValue({ data: undefined, error: undefined, response: res(false, 500) });
    expect(await listDues()).toEqual({ ok: false, code: "ERR_SERVER" });
    mockApi.GET.mockResolvedValue({ data: undefined, error: undefined, response: res(false, 400) });
    expect(await listDues()).toEqual({ ok: false, code: "ERR_HTTP" });
    mockApi.GET.mockRejectedValue(new Error("offline"));
    expect(await listDues()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("getStatement decode (FR-601/602)", () => {
  it("decodes DuesRow + ascending payments; 404 passes through", async () => {
    const statement = {
      id: "d1",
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
          method: "bkash",
          paid_at: null,
          receipt_file_id: null,
          note: null,
          entered_by: "u1",
          created_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "p2",
          amount: "0.55",
          method: "cash",
          paid_at: "2026-12-02",
          receipt_file_id: "f1",
          note: "part",
          entered_by: "u1",
          created_at: "2026-12-02T10:00:00Z",
        },
      ],
    };
    mockApi.GET.mockResolvedValue(envelope(statement));
    const out = await getStatement("d1");
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/dues/{dues_id}", {
      params: { path: { dues_id: "d1" } },
    });
    expect(out.ok && out.data.payments[0].id).toBe("p1");
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_NOT_FOUND", 404));
    expect(await getStatement("zz")).toEqual({ ok: false, code: "ERR_NOT_FOUND" });
  });
});

describe("createDues body — money as decimal STRINGS only", () => {
  it("sends the string total/advance untouched (never a JS number)", async () => {
    mockApi.POST.mockResolvedValue(envelope({ id: "d9" }));
    await createDues({
      contact_id: "c1",
      title: "Bulk order",
      total: "125000.55",
      advance: "0.55",
      advance_method: "bkash",
      due_date: "2026-12-31",
    });
    const [path, opts] = mockApi.POST.mock.calls[0];
    expect(path).toBe("/api/v1/dues");
    expect(opts.body).toEqual({
      contact_id: "c1",
      title: "Bulk order",
      total: "125000.55",
      deal_id: null,
      due_date: "2026-12-31",
      advance: "0.55",
      advance_method: "bkash",
    });
    expect(typeof opts.body.total).toBe("string");
    expect(typeof opts.body.advance).toBe("string");
  });

  it("defaults due_date/advance to null and advance_method to cash", async () => {
    mockApi.POST.mockResolvedValue(envelope({ id: "d9" }));
    await createDues({ contact_id: "c1", title: "x", total: "10" });
    expect(mockApi.POST.mock.calls[0][1].body).toEqual({
      contact_id: "c1",
      title: "x",
      total: "10",
      deal_id: null,
      due_date: null,
      advance: null,
      advance_method: "cash",
    });
  });

  it("maps the create-path ERR_OVERPAY (advance > total trips the backend trigger)", async () => {
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_OVERPAY", 400));
    expect(
      await createDues({
        contact_id: "c1",
        title: "x",
        total: "100",
        advance: "150",
      }),
    ).toEqual({ ok: false, code: "ERR_OVERPAY" });
  });
});

describe("addPayment body + ERR_OVERPAY mapping", () => {
  it("sends amount as a string with path param; decodes the derived balance", async () => {
    mockApi.POST.mockResolvedValue(
      envelope({ payment_id: "p9", dues_id: "d1", balance: "124999.45", status: "open" }),
    );
    const out = await addPayment("d1", {
      amount: "500.25",
      method: "nagad",
      paid_at: "2026-12-03",
      receipt_file_id: "f1",
      note: "note",
    });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/dues/{dues_id}/payments", {
      params: { path: { dues_id: "d1" } },
      body: {
        amount: "500.25",
        method: "nagad",
        paid_at: "2026-12-03",
        receipt_file_id: "f1",
        note: "note",
      },
    });
    expect(out.ok && out.data.balance).toBe("124999.45");
    expect(typeof (mockApi.POST.mock.calls[0][1].body.amount)).toBe("string");
  });

  it("maps 400 ERR_OVERPAY (both app pre-check and DB trigger surface it)", async () => {
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_OVERPAY", 400));
    expect(await addPayment("d1", { amount: "1", method: "cash" })).toEqual({
      ok: false,
      code: "ERR_OVERPAY",
    });
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await addPayment("d1", { amount: "1", method: "cash" })).toEqual({
      ok: false,
      code: "ERR_FORBIDDEN",
    });
  });
});

describe("getDealForPrefill (?deal= contract)", () => {
  it("decodes the prefill fields on the literal path", async () => {
    mockApi.GET.mockResolvedValue(
      envelope({
        id: "dl1",
        title: "Bulk order",
        value: "125000.55",
        status: "won",
        contact_id: "c1",
      }),
    );
    const out = await getDealForPrefill("dl1");
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/deals/{deal_id}", {
      params: { path: { deal_id: "dl1" } },
    });
    expect(out.ok && out.data.value).toBe("125000.55");
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_NOT_FOUND", 404));
    expect(await getDealForPrefill("zz")).toEqual({ ok: false, code: "ERR_NOT_FOUND" });
  });
});