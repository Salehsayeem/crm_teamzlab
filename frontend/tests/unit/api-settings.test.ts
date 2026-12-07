import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  AUDIT_ACTIONS,
  AUDIT_ACTION_LABEL_KEYS,
  AUDIT_LIMIT_DEFAULT,
  changeMemberRole,
  deactivateMember,
  inviteMember,
  listAuditEvents,
  patchWorkspaceName,
} from "@/lib/api/settings";

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  PATCH: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;

const okEnvelope = (data: unknown) => ({
  data: { ok: true, data },
  error: undefined,
  response: res(true),
});

const errEnvelope = (code: string, status: number) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: res(false, status),
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.PATCH.mockReset();
  mockApi.POST.mockReset();
});

describe("PATCH /workspace (owner-only rename)", () => {
  it("sends {name} alone — never owner_onboarded, never currency/locale", async () => {
    mockApi.PATCH.mockResolvedValue(okEnvelope({}));
    const result = await patchWorkspaceName("New name");
    expect(mockApi.PATCH).toHaveBeenCalledWith("/api/v1/workspace", {
      body: { name: "New name" },
    });
    const body = mockApi.PATCH.mock.calls[0][1] as { body: Record<string, unknown> };
    expect(Object.keys(body.body)).toEqual(["name"]);
    expect(result.ok).toBe(true);
  });

  it("maps error envelopes to codes and 5xx to ERR_SERVER", async () => {
    mockApi.PATCH.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await patchWorkspaceName("x")).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.PATCH.mockResolvedValue({
      data: undefined,
      error: undefined,
      response: res(false, 502),
    });
    expect(await patchWorkspaceName("x")).toEqual({ ok: false, code: "ERR_SERVER" });
  });
});

describe("members (FR-103/104 write paths)", () => {
  it("invite sends {target, role} and decodes the token envelope", async () => {
    mockApi.POST.mockResolvedValue(okEnvelope({ invite_token: "tok-1", role: "member" }));
    const result = await inviteMember("+8801712345678", "member");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/members/invite", {
      body: { target: "+8801712345678", role: "member" },
    });
    expect(result).toEqual({ ok: true, data: { invite_token: "tok-1", role: "member" } });
  });

  it("invite surfaces seat-cap 403 and duplicate 409 as codes", async () => {
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_SEAT_LIMIT", 403));
    expect(await inviteMember("a@b.co", "member")).toEqual({ ok: false, code: "ERR_SEAT_LIMIT" });
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_ALREADY_MEMBER", 409));
    expect(await inviteMember("a@b.co", "member")).toEqual({ ok: false, code: "ERR_ALREADY_MEMBER" });
  });

  it("role PATCH rides the literal path with {role} and decodes", async () => {
    mockApi.PATCH.mockResolvedValue(okEnvelope({ membership_id: "m1", role: "viewer" }));
    const result = await changeMemberRole("m1", "viewer");
    expect(mockApi.PATCH).toHaveBeenCalledWith("/api/v1/members/{membership_id}/role", {
      params: { path: { membership_id: "m1" } },
      body: { role: "viewer" },
    });
    expect(result).toEqual({ ok: true, data: { membership_id: "m1", role: "viewer" } });
  });

  it("deactivate POST rides the literal path; owner-row 403s come back as codes", async () => {
    mockApi.POST.mockResolvedValue(okEnvelope({ membership_id: "m1", deactivated: true }));
    const result = await deactivateMember("m1");
    expect(mockApi.POST).toHaveBeenCalledWith(
      "/api/v1/members/{membership_id}/deactivate",
      { params: { path: { membership_id: "m1" } } },
    );
    expect(result).toEqual({ ok: true, data: { membership_id: "m1", deactivated: true } });
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await deactivateMember("m1")).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
  });
});

describe("audit list (FR-905 keyset contract)", () => {
  it("sends limit default + cursor verbatim + action exact; decodes next_cursor", async () => {
    mockApi.GET.mockResolvedValue(okEnvelope({ items: [], next_cursor: "next-1" }));
    const result = await listAuditEvents({ cursor: "next-1", action: "auth.login" });
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/audit", {
      params: {
        query: { limit: AUDIT_LIMIT_DEFAULT, cursor: "next-1", action: "auth.login" },
      },
    });
    expect(result).toEqual({ ok: true, data: { items: [], next_cursor: "next-1" } });
  });

  it("first page sends no cursor; null next_cursor decodes as null", async () => {
    mockApi.GET.mockResolvedValue(
      okEnvelope({ items: [{ id: "e1" }], next_cursor: null }),
    );
    const result = await listAuditEvents({});
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/audit", {
      params: {
        query: { limit: AUDIT_LIMIT_DEFAULT, cursor: null, action: null },
      },
    });
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.next_cursor).toBeNull();
  });

  it("ERR_INVALID_CURSOR surfaces as a code (view maps it + Start over)", async () => {
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_INVALID_CURSOR", 400));
    expect(await listAuditEvents({ cursor: "junk" })).toEqual({
      ok: false,
      code: "ERR_INVALID_CURSOR",
    });
  });

  it("network throw degrades to ERR_NETWORK", async () => {
    mockApi.GET.mockRejectedValue(new Error("offline"));
    expect(await listAuditEvents({})).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("audit constants (filter dropdown source)", () => {
  it("exposes exactly the six backend producers with label keys", () => {
    expect([...AUDIT_ACTIONS]).toEqual([
      "auth.login",
      "contact.delete",
      "export.run",
      "member.role_change",
      "member.deactivate",
      "impersonation.start",
    ]);
    expect(Object.keys(AUDIT_ACTION_LABEL_KEYS)).toHaveLength(6);
  });
});
