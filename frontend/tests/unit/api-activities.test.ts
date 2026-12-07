import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  completeActivity,
  isActivity,
  isTodayItem,
  listToday,
  logCall,
  undoActivity,
  validateCallFields,
  validateCallLog,
} from "@/lib/api/activities";

type MockApi = {
  GET: ReturnType<typeof vi.fn>;
  POST: ReturnType<typeof vi.fn>;
};
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status, headers: new Headers() }) as unknown as Response;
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

const row = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  tenant_id: "t",
  type: "task",
  subject: "Follow up",
  body: null,
  status: "open",
  due_at: "2026-12-07T04:30:00Z",
  done_at: null,
  duration_sec: null,
  outcome: null,
  assignee_id: "u1",
  contact_id: "c1",
  deal_id: null,
  created_by: "u1",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  overdue: false,
  ...over,
});

describe("today contract (FR-401/402): envelope + TodayItem runtime asserts", () => {
  it("listToday uses the literal path and decodes the flat TodayItem[]", async () => {
    mockApi.GET.mockResolvedValue(envelope([row(), row({ id: "a2", overdue: true })]));
    const out = await listToday();
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/activities/today");
    expect(out).toEqual({
      ok: true,
      data: [row(), row({ id: "a2", overdue: true })],
    });
  });

  it("contract drift on the 200 body → ERR_HTTP (never a bad shape downstream)", async () => {
    mockApi.GET.mockResolvedValue(envelope([row({ overdue: undefined })]));
    expect((await listToday()).ok).toBe(false);
    const bad = await listToday();
    expect(bad).toEqual({ ok: false, code: "ERR_HTTP" });
    mockApi.GET.mockResolvedValue(envelope({ not: "an array" }));
    expect((await listToday()).ok).toBe(false);
    mockApi.GET.mockResolvedValue(envelope([row({ status: "cancelled" })]));
    expect((await listToday()).ok).toBe(false);
  });

  it("error envelopes surface the backend ERR_* code", async () => {
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await listToday()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockRejectedValue(new TypeError("fetch failed"));
    expect(await listToday()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });

  it("shape asserts: isActivity/isTodayItem table", () => {
    expect(isActivity(row())).toBe(true);
    expect(isTodayItem(row())).toBe(true);
    expect(isTodayItem(row({ overdue: "yes" }))).toBe(false);
    expect(isActivity(row({ type: "party" }))).toBe(false);
    expect(isActivity(row({ status: "cancelled" }))).toBe(false);
    expect(isActivity(row({ duration_sec: "90" }))).toBe(false);
    expect(isActivity(null)).toBe(false);
    expect(isActivity("x")).toBe(false);
  });

  it("done/undo use literal paths and assert the item shape", async () => {
    const activity = row();
    delete (activity as Record<string, unknown>).overdue; // done/undo return the bare activity dict
    mockApi.POST.mockResolvedValue(envelope({ ...activity, status: "done", done_at: "2026-12-07T05:00:00Z" }));
    const done = await completeActivity("a1");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/activities/{activity_id}/done", {
      params: { path: { activity_id: "a1" } },
    });
    expect(done.ok).toBe(true);
    mockApi.POST.mockResolvedValue(envelope(activity));
    expect((await undoActivity("a1")).ok).toBe(true);
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/activities/{activity_id}/undo", {
      params: { path: { activity_id: "a1" } },
    });
    mockApi.POST.mockResolvedValue(envelope({ status: "done" }));
    expect(await completeActivity("a1")).toEqual({ ok: false, code: "ERR_HTTP" });
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_NOT_TASK", 409));
    expect(await completeActivity("a1")).toEqual({ ok: false, code: "ERR_NOT_TASK" });
    mockApi.POST.mockRejectedValue(new Error("boom"));
    expect(await undoActivity("a1")).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("call-log mirrors (FR-404 backend validators)", () => {
  it("validateCallFields: ERR_CALL_FIELDS outside calls", () => {
    expect(validateCallFields("task", { outcome: "x" })).toBe("ERR_CALL_FIELDS");
    expect(validateCallFields("task", { duration_sec: 10 })).toBe("ERR_CALL_FIELDS");
    expect(validateCallFields("task", {})).toBeNull();
    expect(validateCallFields("task", { outcome: null, duration_sec: null })).toBeNull();
    expect(validateCallFields("call", { outcome: "x", duration_sec: 10 })).toBeNull();
  });

  it("table: subject / link / outcome / duration mirrors with exact codes", () => {
    const base = { subject: "Call: demo", contact_id: "c1" };
    const cases: { input: Record<string, unknown>; code: string | null }[] = [
      { input: base, code: null },
      { input: { ...base, deal_id: null }, code: null },
      { input: { ...base, subject: "" }, code: "ERR_VALIDATION" },
      { input: { ...base, subject: "   " }, code: "ERR_VALIDATION" },
      { input: { ...base, subject: "x".repeat(201) }, code: "ERR_VALIDATION" },
      { input: { ...base, outcome: "x".repeat(41) }, code: "ERR_VALIDATION" },
      { input: { ...base, duration_sec: -1 }, code: "ERR_VALIDATION" },
      { input: { ...base, duration_sec: 1.5 }, code: "ERR_VALIDATION" },
      { input: { ...base, duration_sec: 0 }, code: null },
      { input: { subject: "s" }, code: "ERR_LINK_REQUIRED" },
      { input: { subject: "s", contact_id: null, deal_id: "d1" }, code: null },
    ];
    for (const c of cases) {
      const out = validateCallLog(c.input as never);
      expect(out.ok ? null : out.code).toBe(c.code);
    }
  });

  it("valid log builds the ActivityIn body: notes ride body, subject trimmed ≤200", async () => {
    mockApi.POST.mockResolvedValue(envelope(row({ type: "call" })));
    const checked = validateCallLog({
      subject: `Call: ${"x".repeat(300)}`.slice(0, 200),
      body: "asked for a callback next week",
      contact_id: "c1",
      deal_id: null,
      outcome: "callback",
      duration_sec: 300,
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    await logCall(checked.body);
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/activities", {
      body: expect.objectContaining({
        type: "call",
        contact_id: "c1",
        outcome: "callback",
        duration_sec: 300,
      }),
    });
  });
});
