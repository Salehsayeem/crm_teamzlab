import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  createDeal,
  getDealForPrefill,
  listDeals,
  updateDeal,
  type Deal,
} from "@/lib/api/deals";
import {
  createView,
  dealFilterToViewQuery,
  dealViewQueryToFilter,
  listViews,
} from "@/lib/api/views";

/**
 * P3.9 API wrappers (frozen backend contract): literal paths compile-checked
 * against DealPatch/DealCreateIn/ViewIn; the opaque 200 envelope is asserted
 * here (auth.ts pattern). Patch bodies must carry ONLY the keys the board
 * intends (DealPatch is extra=forbid); money rides strings only.
 */

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
  PATCH: ReturnType<typeof vi.fn>;
  DELETE: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;
const envelope = (data: unknown) => ({
  data: { ok: true, data },
  error: undefined,
  response: res(true),
});
const errorEnvelope = (code: string, status = 400) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: res(false, status),
});

beforeEach(() => {
  for (const k of ["GET", "POST", "PATCH", "DELETE"] as const) mockApi[k].mockReset();
});

describe("listDeals (GET /deals — the six verified params)", () => {
  it("passes pipeline/stage/owner/status/min/max as strings + limit/cursor", async () => {
    mockApi.GET.mockResolvedValue(envelope({ items: [], next_cursor: "c2" }));
    const out = await listDeals({
      pipeline_id: "p1",
      stage_id: "s1",
      owner_id: "u1",
      status: "open",
      min_value: "100",
      max_value: "5000.50",
      limit: 200,
      cursor: "c1",
    });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/deals", {
      params: {
        query: {
          pipeline_id: "p1",
          stage_id: "s1",
          owner_id: "u1",
          status: "open",
          min_value: "100",
          max_value: "5000.50",
          limit: 200,
          cursor: "c1",
        },
      },
    });
    expect(out).toEqual({ ok: true, data: { items: [], next_cursor: "c2" } });
  });

  it("maps error envelopes to codes and throws to ERR_NETWORK offline", async () => {
    mockApi.GET.mockResolvedValue(errorEnvelope("ERR_FORBIDDEN", 403));
    expect(await listDeals({ pipeline_id: "p1" })).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockRejectedValue(new Error("offline"));
    expect(await listDeals({})).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("updateDeal (PATCH /deals/{id} — extra=forbid body)", () => {
  it.each([
    [{ stage_id: "s2" }, { stage_id: "s2" }],
    [{ status: "won" }, { status: "won" }],
    [{ status: "lost", lost_reason: "price" }, { status: "lost", lost_reason: "price" }],
  ] as [import("@/lib/api/deals").DealMovePatch, object][])(
    "body %j carries exactly the intended keys",
    async (patch, body) => {
      mockApi.PATCH.mockResolvedValue(envelope({ id: "d1" }));
      await updateDeal("d1", patch);
      expect(mockApi.PATCH).toHaveBeenCalledWith("/api/v1/deals/{deal_id}", {
        params: { path: { deal_id: "d1" } },
        body,
      });
    },
  );

  it("decodes the updated deal and falls back to ERR_NETWORK", async () => {
    const server: Deal = {
      id: "d1",
      tenant_id: "t",
      title: "T",
      value: "1.00",
      pipeline_id: "p",
      stage_id: "s2",
      status: "open",
      owner_id: "u",
      contact_id: null,
      source: null,
      expected_close_at: null,
      closed_at: null,
      lost_reason: null,
      custom: {},
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    };
    mockApi.PATCH.mockResolvedValue(envelope(server));
    expect(await updateDeal("d1", { stage_id: "s2" })).toEqual({ ok: true, data: server });
    mockApi.PATCH.mockRejectedValue(new Error("offline"));
    expect(await updateDeal("d1", { stage_id: "s2" })).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("createDeal (POST /deals — empty-state 'first deal' path)", () => {
  it("sends title/value-as-string/pipeline/stage (≤5 visible fields)", async () => {
    mockApi.POST.mockResolvedValue(envelope({ id: "d9" }));
    await createDeal({ title: "New kitchen", value: "25000", pipeline_id: "p1", stage_id: "s1" });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/deals", {
      body: {
        title: "New kitchen",
        value: "25000",
        pipeline_id: "p1",
        stage_id: "s1",
        owner_id: null,
        contact_id: null,
        source: null,
        expected_close_at: null,
      },
    });
  });
});

describe("getDealForPrefill (?deal= contract — moved here from dues.ts in FE-FIX-5)", () => {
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
    mockApi.GET.mockResolvedValue(errorEnvelope("ERR_NOT_FOUND", 404));
    expect(await getDealForPrefill("zz")).toEqual({ ok: false, code: "ERR_NOT_FOUND" });
  });
});

describe("saved views for deals (extends the P3.8 module — entity=deals)", () => {
  it("list passes entity=deals", async () => {
    mockApi.GET.mockResolvedValue(envelope([]));
    await listViews("deals");
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/views", {
      params: { query: { entity: "deals" } },
    });
  });

  it("createView keeps entity contacts by default and honors the deals override", async () => {
    mockApi.POST.mockResolvedValue(envelope({ id: "v1" }));
    await createView("Hot", { owner_id: "u1" });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/views", {
      body: { name: "Hot", entity: "contacts", query: { owner_id: "u1" } },
    });
    await createView("Open deals", { status: "open" }, "deals");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/views", {
      body: { name: "Open deals", entity: "deals", query: { status: "open" } },
    });
  });

  it("deal view blob keeps exactly the GET /deals subset and round-trips", () => {
    const filter = {
      stage_id: "s1",
      owner_id: "u2",
      status: "open" as const,
      min_value: "100",
      max_value: "",
    };
    const blob = dealFilterToViewQuery(filter);
    expect(blob).toEqual({ stage_id: "s1", owner_id: "u2", status: "open", min_value: "100" });
    expect(dealViewQueryToFilter({ ...blob, junk: true, cursor: "x" })).toEqual({
      stage_id: "s1",
      owner_id: "u2",
      status: "open",
      min_value: "100",
      max_value: "",
    });
    expect(dealViewQueryToFilter(null)).toEqual({
      stage_id: "",
      owner_id: "",
      status: "",
      min_value: "",
      max_value: "",
    });
  });
});
