import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BODY_MAX,
  NAME_MAX,
  convertEntry,
  dismissEntry,
  getInboxThread,
  listInbox,
  resolveEntry,
  sendInboxMessage,
} from "@/lib/api/inbox";
import type { InboxListPage, ThreadPage } from "@/lib/api/inbox";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

import { api } from "@/lib/api/client";

type MockApi = { GET: ReturnType<typeof vi.fn>; POST: ReturnType<typeof vi.fn> };
const mockApi = api as unknown as MockApi;

/** openapi-fetch returns the parsed body: the envelope { ok, data } itself. */
const ok = (data: unknown) => ({
  data: { ok: true, data },
  error: undefined,
  response: { ok: true, status: 200 } as Response,
});

const fail = (status: number, code: string) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: { ok: false, status } as Response,
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
});

describe("listInbox (GET /api/v1/inbox)", () => {
  it("sends the status filter + keyset params and decodes the page", async () => {
    const page: InboxListPage = {
      items: [
        {
          id: "e1",
          status: "new",
          suggested_name: "পাইপ লিক",
          snippet: "পানি পড়ছে",
          contact_id: "c1",
          contact_name: "রহিম",
          contact_phone: "+8801700000000",
          message_id: "m1",
          created_at: "2026-12-07T10:00:00+00:00",
        },
      ],
      next_cursor: "cur-2",
    };
    mockApi.GET.mockResolvedValue(ok(page));
    const res = await listInbox({ status: "new", limit: 25, cursor: "cur-1" });
    expect(api.GET).toHaveBeenCalledWith("/api/v1/inbox", {
      params: { query: { status: "new", limit: 25, cursor: "cur-1" } },
    });
    expect(res).toEqual({ ok: true, data: page });
  });

  it("maps a 403 envelope to ERR_FORBIDDEN", async () => {
    mockApi.GET.mockResolvedValue(fail(403, "ERR_FORBIDDEN"));
    const res = await listInbox();
    expect(res).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
  });

  it("surfaces network failure as ERR_NETWORK", async () => {
    mockApi.GET.mockRejectedValue(new Error("offline"));
    const res = await listInbox();
    expect(res).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("getInboxThread (GET /inbox/{entry_id}/thread)", () => {
  it("passes the entry path param and cursor", async () => {
    const page: ThreadPage = { items: [], next_cursor: null };
    mockApi.GET.mockResolvedValue(ok(page));
    await getInboxThread("e1", { limit: 25, cursor: "cur-9" });
    expect(api.GET).toHaveBeenCalledWith("/api/v1/inbox/{entry_id}/thread", {
      params: { path: { entry_id: "e1" }, query: { limit: 25, cursor: "cur-9" } },
    });
  });
});

describe("convertEntry (POST /inbox/{entry_id}/convert, FR-503)", () => {
  it.each([
    ["edited name", { name: "edited name" }],
    [null, { name: null }],
    ["", { name: null }],
    ["  padded  ", { name: "padded" }],
  ])("body %j submits through the backend fallback chain", async (input, expectedBody) => {
    mockApi.POST.mockResolvedValue(
      ok({ deal_id: "d1", entry_id: "e1", status: "done" }),
    );
    const res = await convertEntry("e1", input);
    expect(api.POST).toHaveBeenCalledWith("/api/v1/inbox/{entry_id}/convert", {
      params: { path: { entry_id: "e1" } },
      body: expectedBody,
    });
    expect(res.ok).toBe(true);
  });

  it(`rejects a name over ConvertIn maxLength (${NAME_MAX}) client-side`, async () => {
    const res = await convertEntry("e1", "x".repeat(NAME_MAX + 1));
    expect(res).toEqual({ ok: false, code: "ERR_VALIDATION" });
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("maps the 409 already-triaged conflict", async () => {
    mockApi.POST.mockResolvedValue(fail(409, "ERR_CONFLICT"));
    const res = await convertEntry("e1", null);
    expect(res).toEqual({ ok: false, code: "ERR_CONFLICT" });
  });
});

describe("resolveEntry / dismissEntry (POST, no body)", () => {
  it.each([
    ["resolve" as const, "/api/v1/inbox/{entry_id}/resolve"],
    ["dismiss" as const, "/api/v1/inbox/{entry_id}/dismiss"],
  ])("%s posts with no body and decodes the triage result", async (op, path) => {
    mockApi.POST.mockResolvedValue(ok({ id: "e1", status: "done" }));
    const fn = op === "resolve" ? resolveEntry : dismissEntry;
    const res = await fn("e1");
    expect(api.POST).toHaveBeenCalledWith(path, {
      params: { path: { entry_id: "e1" } },
    });
    expect(res).toEqual({ ok: true, data: { id: "e1", status: "done" } });
  });
});

describe("sendInboxMessage (POST /api/v1/messages/send)", () => {
  it("sends contact_id + trimmed body and decodes the outbound", async () => {
    const sent = {
      id: "m9",
      contact_id: "c1",
      direction: "out" as const,
      status: "sent",
      wa_message_id: "wamid.X",
    };
    mockApi.POST.mockResolvedValue(ok(sent));
    const res = await sendInboxMessage({ contactId: "c1", body: "  আচ্ছা  " });
    expect(api.POST).toHaveBeenCalledWith("/api/v1/messages/send", {
      body: { contact_id: "c1", body: "আচ্ছা" },
    });
    expect(res).toEqual({ ok: true, data: sent });
  });

  it("refuses blank bodies client-side (SendIn min 1)", async () => {
    const res = await sendInboxMessage({ contactId: "c1", body: "   " });
    expect(res).toEqual({ ok: false, code: "ERR_VALIDATION" });
    expect(api.POST).not.toHaveBeenCalled();
  });

  it(`refuses bodies over SendIn max ${BODY_MAX} client-side`, async () => {
    const res = await sendInboxMessage({ contactId: "c1", body: "x".repeat(BODY_MAX + 1) });
    expect(res).toEqual({ ok: false, code: "ERR_VALIDATION" });
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("maps 404 no-connected-channel and 502 provider failure", async () => {
    mockApi.POST.mockResolvedValueOnce(fail(404, "ERR_NOT_FOUND"));
    expect(await sendInboxMessage({ contactId: "c1", body: "hi" })).toEqual({
      ok: false,
      code: "ERR_NOT_FOUND",
    });
    mockApi.POST.mockResolvedValueOnce(fail(502, "ERR_PROVIDER"));
    expect(await sendInboxMessage({ contactId: "c1", body: "hi" })).toEqual({
      ok: false,
      code: "ERR_PROVIDER",
    });
  });
});
