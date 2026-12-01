import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  createView,
  deleteView,
  filterToViewQuery,
  listViews,
  updateView,
  viewQueryToFilter,
} from "@/lib/api/views";

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
  PATCH: ReturnType<typeof vi.fn>;
  DELETE: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;
const envelope = (data: unknown) => ({ data: { ok: true, data }, error: undefined, response: res(true) });

beforeEach(() => {
  for (const k of ["GET", "POST", "PATCH", "DELETE"] as const) mockApi[k].mockReset();
});

describe("view query subset (must round-trip the list API)", () => {
  it.each([
    [{ query: "ra", owner_id: "u1", tag: "vip", limit: 25, cursor: "x" } as never, { query: "ra", owner_id: "u1", tag: "vip" }],
    [{ query: "", owner_id: "", tag: "vip" } as never, { tag: "vip" }],
    [{}, {}],
    [{ query: "a", extra: 1 } as never, { query: "a" }],
  ])("filterToViewQuery(%j) drops cursor/limit/empties/unknown", (input, expected) => {
    expect(filterToViewQuery(input)).toEqual(expected);
  });

  it.each([
    [{ query: "ra", junk: true, cursor: "x", limit: 5 }, { query: "ra" }],
    [null, {}],
    [{ owner_id: "u2" }, { owner_id: "u2" }],
  ])("viewQueryToFilter(%j) keeps only the list-API subset", (input, expected) => {
    expect(viewQueryToFilter(input)).toEqual(expected);
  });

  it("round-trips: filter -> view -> filter stays on the subset", () => {
    const f = { query: "q", owner_id: "u", tag: "t", limit: 25, cursor: "c" } as never;
    expect(viewQueryToFilter(filterToViewQuery(f))).toEqual({ query: "q", owner_id: "u", tag: "t" });
  });
});

describe("views contract (personal scope)", () => {
  it("list passes entity=contacts and decodes the array envelope", async () => {
    mockApi.GET.mockResolvedValue(
      envelope([{ id: "v1", name: "VIP", entity_type: "contacts", query: { tag: "vip" } }]),
    );
    const out = await listViews();
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/views", { params: { query: { entity: "contacts" } } });
    expect(out).toEqual({
      ok: true,
      data: [{ id: "v1", name: "VIP", entity_type: "contacts", query: { tag: "vip" } }],
    });
  });

  it("create sends entity=contacts and the restricted query", async () => {
    mockApi.POST.mockResolvedValue(envelope({ id: "v2" }));
    await createView("Mine", { tag: "vip" });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/views", {
      body: { name: "Mine", entity: "contacts", query: { tag: "vip" } },
    });
  });

  it("patch and delete use literal paths", async () => {
    mockApi.PATCH.mockResolvedValue(envelope({ id: "v1" }));
    await updateView("v1", { query: { query: "x" } });
    expect(mockApi.PATCH).toHaveBeenCalledWith("/api/v1/views/{view_id}", {
      params: { path: { view_id: "v1" } },
      body: { name: null, query: { query: "x" } },
    });
    mockApi.DELETE.mockResolvedValue(envelope({ id: "v1", deleted: true }));
    expect(await deleteView("v1")).toEqual({ ok: true, data: { id: "v1", deleted: true } });
  });

  it("maps failures to codes and network throws to ERR_NETWORK", async () => {
    mockApi.GET.mockResolvedValue({
      data: undefined,
      error: { ok: false, error: { code: "ERR_FORBIDDEN", message: "x" } },
      response: res(false, 403),
    });
    expect(await listViews()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockRejectedValue(new Error("offline"));
    expect(await listViews()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});
