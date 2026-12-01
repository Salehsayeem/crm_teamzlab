import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  createContact,
  createSamplePipeline,
  getWorkspace,
  inviteMember,
  patchOwnerOnboarded,
} from "@/lib/api/onboarding";

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
  PATCH: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;

const workspaceEnvelope = (ownerOnboarded: boolean) => ({
  data: {
    ok: true,
    data: {
      id: "w1",
      name: "WS",
      currency: "BDT",
      locale_default: "bn",
      timezone: null,
      plan: "trial",
      trial_active: true,
      trial_ends_at: null,
      owner_onboarded: ownerOnboarded,
    },
  },
  error: undefined,
  response: res(true),
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
  mockApi.PATCH.mockReset();
});

describe("workspace flag (GET/PATCH /api/v1/workspace)", () => {
  it("GET decodes the ok envelope into the workspace shape", async () => {
    mockApi.GET.mockResolvedValue(workspaceEnvelope(false));
    const result = await getWorkspace();
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/workspace");
    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({ owner_onboarded: false }),
    });
  });

  it("PATCH sends exactly owner_onboarded true and decodes the envelope", async () => {
    mockApi.PATCH.mockResolvedValue(workspaceEnvelope(true));
    const result = await patchOwnerOnboarded();
    expect(mockApi.PATCH).toHaveBeenCalledWith("/api/v1/workspace", {
      body: { owner_onboarded: true },
    });
    expect(result.ok).toBe(true);
  });

  it("maps error envelopes to codes and 5xx to ERR_SERVER", async () => {
    mockApi.GET.mockResolvedValue({
      data: undefined,
      error: { ok: false, error: { code: "ERR_FORBIDDEN", message: "x" } },
      response: res(false, 403),
    });
    expect(await getWorkspace()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockResolvedValue({
      data: undefined,
      error: undefined, // no envelope: decode falls back to the status mapping
      response: res(false, 500),
    });
    expect(await getWorkspace()).toEqual({ ok: false, code: "ERR_SERVER" });
  });

  it("network throws map to ERR_NETWORK", async () => {
    mockApi.GET.mockRejectedValue(new TypeError("fail"));
    expect(await getWorkspace()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("sample pipeline + invite + demo contact (P3.6 contracts)", () => {
  it("POST /pipelines/sample sends no body", async () => {
    mockApi.POST.mockResolvedValue({
      data: { ok: true, data: { id: "p1", name: "Sales", stages: [] } },
      error: undefined,
      response: res(true),
    });
    const result = await createSamplePipeline();
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/pipelines/sample");
    expect(result.ok).toBe(true);
  });

  it("invite sends target + role member (the generated InviteIn requires role)", async () => {
    mockApi.POST.mockResolvedValue({
      data: { ok: true, data: { invite_token: "tok", role: "member" } },
      error: undefined,
      response: res(true),
    });
    const result = await inviteMember("+8801712345678");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/members/invite", {
      body: { target: "+8801712345678", role: "member" },
    });
    expect(result).toEqual({
      ok: true,
      data: { invite_token: "tok", role: "member" },
    });
  });

  it("invite 4xx surfaces the backend code", async () => {
    mockApi.POST.mockResolvedValue({
      data: undefined,
      error: { ok: false, error: { code: "ERR_ALREADY_MEMBER", message: "x" } },
      response: res(false, 409),
    });
    expect(await inviteMember("a@b.com")).toEqual({
      ok: false,
      code: "ERR_ALREADY_MEMBER",
    });
  });

  it("demo contact posts ContactIn with defaulted tags/custom; 409 surfaces the code", async () => {
    mockApi.POST.mockResolvedValueOnce({
      data: {
        ok: true,
        data: { id: "c1", name: "R", primary_phone: "+8801900000001" },
      },
      error: undefined,
      response: res(true),
    });
    const ok = await createContact({ name: "R", primary_phone: "+8801900000001" });
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/contacts", {
      body: { name: "R", primary_phone: "+8801900000001", tags: [], custom: {} },
    });
    expect(ok.ok).toBe(true);
    mockApi.POST.mockResolvedValueOnce({
      data: undefined,
      error: { ok: false, error: { code: "ERR_DUPLICATE_PHONE", message: "x" } },
      response: res(false, 409),
    });
    expect(await createContact({ name: "R", primary_phone: "+8801900000001" })).toEqual({
      ok: false,
      code: "ERR_DUPLICATE_PHONE",
    });
  });
});
