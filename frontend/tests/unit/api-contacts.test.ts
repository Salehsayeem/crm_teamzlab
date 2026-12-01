import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  bulkContacts,
  createContact,
  deleteContact,
  exportAllContacts,
  exportContactsPage,
  getContact,
  listContacts,
  listTimeline,
  MAX_BULK_IDS,
  updateContact,
} from "@/lib/api/contacts";

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
  PATCH: ReturnType<typeof vi.fn>;
  DELETE: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400, headers = new Headers()) =>
  ({ ok, status, headers }) as unknown as Response;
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
  for (const k of ["GET", "POST", "PATCH", "DELETE"] as const) mockApi[k].mockReset();
});

describe("contacts contract (FR-201/204/206)", () => {
  it("list decodes {items, next_cursor} and passes params", async () => {
    mockApi.GET.mockResolvedValue(envelope({ items: [{ id: "c1" }], next_cursor: "cur" }));
    const out = await listContacts({ query: "ra", tag: "vip", limit: 25 });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/contacts", {
      params: { query: { query: "ra", tag: "vip", limit: 25 } },
    });
    expect(out).toEqual({ ok: true, data: { items: [{ id: "c1" }], next_cursor: "cur" } });
  });

  it("get/post/patch/delete use literal paths and decode envelopes", async () => {
    mockApi.GET.mockResolvedValue(envelope({ id: "c1", name: "R" }));
    expect((await getContact("c1")).ok).toBe(true);
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/contacts/{contact_id}", {
      params: { path: { contact_id: "c1" } },
    });
    mockApi.POST.mockResolvedValue(envelope({ id: "c2" }));
    await createContact({ name: "N", tags: [] });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/contacts", {
      body: expect.objectContaining({ name: "N", tags: [], custom: {} }),
    });
    mockApi.PATCH.mockResolvedValue(envelope({ id: "c1" }));
    await updateContact("c1", { name: "X", email: undefined });
    expect(mockApi.PATCH).toHaveBeenCalledWith("/api/v1/contacts/{contact_id}", {
      params: { path: { contact_id: "c1" } },
      body: { name: "X" },
    });
    mockApi.DELETE.mockResolvedValue(envelope({ id: "c1", deleted: true }));
    expect(await deleteContact("c1")).toEqual({ ok: true, data: { id: "c1", deleted: true } });
  });

  it("error envelopes map to codes; 5xx to ERR_SERVER; network throws to ERR_NETWORK", async () => {
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await listContacts()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockResolvedValue({ data: undefined, error: undefined, response: res(false, 503) });
    expect(await listContacts()).toEqual({ ok: false, code: "ERR_SERVER" });
    mockApi.GET.mockRejectedValue(new Error("x"));
    expect(await listContacts()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });

  it("bulk guards the 500-id cap client-side (table-driven, rule 8)", async () => {
    expect(await bulkContacts("tag", [])).toEqual({ ok: false, code: "ERR_INVALID_BULK_ACTION" });
    expect(
      await bulkContacts("tag", Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => String(i))),
    ).toEqual({ ok: false, code: "ERR_INVALID_BULK_ACTION" });
    expect(mockApi.POST).not.toHaveBeenCalled();
    mockApi.POST.mockResolvedValue(envelope({ updated: 2 }));
    const ids = Array.from({ length: MAX_BULK_IDS }, (_, i) => String(i));
    expect(await bulkContacts("assign_owner", ids, { owner_id: "u1" })).toEqual({
      ok: true,
      data: { updated: 2 },
    });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/contacts/bulk", {
      body: { action: "assign_owner", ids, owner_id: "u1", tags: null },
    });
  });

  it("export page reads the raw CSV + X-Next-Cursor through the client", async () => {
    mockApi.GET.mockResolvedValue({
      data: "name,phone\r\nA,1\r\n",
      error: undefined,
      response: res(true, 200, new Headers({ "X-Next-Cursor": "n1" })),
    });
    const out = await exportContactsPage({ limit: 10 });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/contacts/export", {
      params: { query: { limit: 10 } },
      parseAs: "text",
    });
    expect(out).toEqual({ ok: true, data: { csv: "name,phone\r\nA,1\r\n", nextCursor: "n1" } });
  });

  it("export chains X-Next-Cursor until the header disappears", async () => {
    mockApi.GET.mockResolvedValueOnce({
      data: "a\r\n",
      error: undefined,
      response: res(true, 200, new Headers({ "X-Next-Cursor": "c2" })),
    });
    mockApi.GET.mockResolvedValueOnce({
      data: "b\r\n",
      error: undefined,
      response: res(true, 200, new Headers()),
    });
    const out = await exportAllContacts();
    expect(mockApi.GET).toHaveBeenCalledTimes(2);
    expect(mockApi.GET).toHaveBeenNthCalledWith(2, "/api/v1/contacts/export", {
      params: { query: { cursor: "c2" } },
      parseAs: "text",
    });
    expect(out).toEqual({ ok: true, data: { csv: "a\r\nb\r\n" } });
  });

  it("export chain failure mid-way surfaces the code", async () => {
    mockApi.GET.mockResolvedValueOnce({
      data: "a\r\n",
      error: undefined,
      response: res(true, 200, new Headers({ "X-Next-Cursor": "c2" })),
    });
    mockApi.GET.mockResolvedValueOnce(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await exportAllContacts()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
  });

  it("timeline decodes pages with limit/cursor params", async () => {
    mockApi.GET.mockResolvedValue(envelope({ items: [{ id: "t1", type: "deal" }], next_cursor: null }));
    const out = await listTimeline("c1", { limit: 50, cursor: "z" });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/contacts/{contact_id}/timeline", {
      params: { path: { contact_id: "c1" }, query: { limit: 50, cursor: "z" } },
    });
    expect(out).toEqual({ ok: true, data: { items: [{ id: "t1", type: "deal" }], next_cursor: null } });
  });
});
