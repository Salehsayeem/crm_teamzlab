import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn() },
}));

import { api } from "@/lib/api/client";
import { getDashboard } from "@/lib/api/dashboard";
import type { DashboardData } from "@/lib/api/dashboard";

type MockApi = { GET: ReturnType<typeof vi.fn> };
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

const payload: DashboardData = {
  kpis: {
    pipeline_open_value: "12345678.90",
    won_this_month: "50000.00",
    tasks_today: 7,
    dues_outstanding: "620.50",
  },
  funnel: [
    {
      stage_id: "s1",
      pipeline_id: "p1",
      name: "Lead",
      position: 0,
      probability: 10,
      deal_count: 3,
      total_value: "3000.00",
    },
  ],
};

/**
 * Dashboard contract (FR-801/802, P2.11): envelope decode per the auth.ts
 * bar; money rides the wire only as fixed-point strings and passes through
 * decode as the SAME string instance (rule 2 — decode never touches values).
 */
describe("getDashboard decode (FR-801/802)", () => {
  beforeEach(() => {
    mockApi.GET.mockReset();
  });

  it("decodes kpis + funnel on the literal path; money strings untouched", async () => {
    mockApi.GET.mockResolvedValue(envelope(payload));
    const out = await getDashboard();
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/dashboard");
    expect(out).toEqual({ ok: true, data: payload });
    if (out.ok) {
      expect(out.data.kpis.pipeline_open_value).toBe("12345678.90");
      expect(typeof out.data.kpis.pipeline_open_value).toBe("string");
      expect(typeof out.data.kpis.dues_outstanding).toBe("string");
      expect(typeof out.data.kpis.tasks_today).toBe("number");
      expect(out.data.funnel[0]?.name).toBe("Lead");
    }
  });

  it("maps error envelopes + HTTP fallbacks per the auth.ts bar", async () => {
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_FORBIDDEN", 403));
    expect(await getDashboard()).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
    mockApi.GET.mockResolvedValue({ data: undefined, error: undefined, response: res(false, 500) });
    expect(await getDashboard()).toEqual({ ok: false, code: "ERR_SERVER" });
    mockApi.GET.mockResolvedValue({ data: undefined, error: undefined, response: res(false, 400) });
    expect(await getDashboard()).toEqual({ ok: false, code: "ERR_HTTP" });
    mockApi.GET.mockRejectedValue(new Error("offline"));
    expect(await getDashboard()).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});
