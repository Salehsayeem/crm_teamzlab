import { describe, expect, it, vi } from "vitest";
import {
  BUSINESS_TYPES,
  DEMO_CONTACTS,
  ONBOARDING_STEPS,
  canAdvanceStep,
  computeTtffSeconds,
  createDemoContacts,
  resolveGuard,
  runFinalize,
} from "@/lib/onboarding";
import type { Workspace } from "@/lib/api/onboarding";

const ws = (ownerOnboarded: boolean): Workspace => ({
  id: "w1",
  name: "WS",
  currency: "BDT",
  locale_default: "bn",
  timezone: null,
  plan: "trial",
  trial_active: true,
  trial_ends_at: null,
  owner_onboarded: ownerOnboarded,
});

describe("wizard step machine (FR-1001, 02_AppFlow §2)", () => {
  it("keeps the locked step order: language → business → pipeline → contacts → invite", () => {
    expect([...ONBOARDING_STEPS]).toEqual([
      "language",
      "business",
      "pipeline",
      "contacts",
      "invite",
    ]);
  });

  it("language step is gated until a language is chosen", () => {
    expect(canAdvanceStep("language", { language: null, businessType: null })).toBe(false);
    expect(canAdvanceStep("language", { language: "bn", businessType: null })).toBe(true);
    expect(canAdvanceStep("language", { language: "en", businessType: null })).toBe(true);
  });

  it("steps 2–5 are always skippable (advance without an answer)", () => {
    const noAnswers = { language: null, businessType: null };
    for (const step of ["business", "pipeline", "contacts", "invite"] as const) {
      expect(canAdvanceStep(step, noAnswers)).toBe(true);
    }
  });

  it("business menu matches the PRD persona set", () => {
    expect([...BUSINESS_TYPES]).toEqual(["realestate", "coaching", "import", "agency"]);
  });
});

describe("guard table (02_AppFlow §1/§2: auth; Owner only; once)", () => {
  it("bounces the unauthenticated to the login verdict", () => {
    expect(resolveGuard({ token: null, role: null, ownerOnboarded: null })).toBe("login");
  });

  it("denies every non-owner role (§4 panel, not the wizard)", () => {
    for (const role of ["admin", "member", "viewer", null]) {
      expect(resolveGuard({ token: "t", role, ownerOnboarded: null })).toBe("denied");
    }
  });

  it("already-onboarded owner routes to the shell; unknown flag lets the wizard mount", () => {
    expect(resolveGuard({ token: "t", role: "owner", ownerOnboarded: true })).toBe("shell");
    expect(resolveGuard({ token: "t", role: "owner", ownerOnboarded: false })).toBe("allow");
    expect(resolveGuard({ token: "t", role: "owner", ownerOnboarded: null })).toBe("allow");
  });
});

describe("finalize (done AND skip; no stale double-set)", () => {
  it("re-checks first: already-onboarded → no PATCH", async () => {
    const deps = {
      getWorkspace: vi.fn().mockResolvedValue({ ok: true, data: ws(true) }),
      patchOwnerOnboarded: vi.fn(),
    };
    const outcome = await runFinalize(deps);
    expect(outcome).toEqual({ ok: true, patched: false });
    expect(deps.patchOwnerOnboarded).not.toHaveBeenCalled();
  });

  it("not-onboarded → PATCH { owner_onboarded: true } exactly once", async () => {
    const deps = {
      getWorkspace: vi.fn().mockResolvedValue({ ok: true, data: ws(false) }),
      patchOwnerOnboarded: vi.fn().mockResolvedValue({ ok: true, data: ws(true) }),
    };
    const outcome = await runFinalize(deps);
    expect(outcome).toEqual({ ok: true, patched: true });
    expect(deps.patchOwnerOnboarded).toHaveBeenCalledTimes(1);
  });

  it("re-check failure surfaces the code and never PATCHes", async () => {
    const deps = {
      getWorkspace: vi.fn().mockResolvedValue({ ok: false, code: "ERR_NETWORK" }),
      patchOwnerOnboarded: vi.fn(),
    };
    expect(await runFinalize(deps)).toEqual({ ok: false, code: "ERR_NETWORK" });
    expect(deps.patchOwnerOnboarded).not.toHaveBeenCalled();
  });

  it("PATCH failure surfaces the code", async () => {
    const deps = {
      getWorkspace: vi.fn().mockResolvedValue({ ok: true, data: ws(false) }),
      patchOwnerOnboarded: vi.fn().mockResolvedValue({ ok: false, code: "ERR_FORBIDDEN" }),
    };
    expect(await runFinalize(deps)).toEqual({ ok: false, code: "ERR_FORBIDDEN" });
  });
});

describe("demo contacts (standing ruling: client-side, honest per-contact results)", () => {
  it("carries five unique demo phones", () => {
    expect(DEMO_CONTACTS).toHaveLength(5);
    const phones = DEMO_CONTACTS.map((c) => c.primary_phone);
    expect(new Set(phones).size).toBe(5);
    for (const phone of phones) expect(phone).toMatch(/^\+[0-9]{13}$/);
  });

  it("creates sequentially and reports every contact", async () => {
    const order: string[] = [];
    const deps = {
      createContact: vi.fn().mockImplementation(
        async (input: { name: string; primary_phone: string }) => {
          order.push(input.name);
        return {
          ok: true,
          data: { id: "c", name: input.name, primary_phone: input.primary_phone },
        };
      }),
    };
    const results = await createDemoContacts(deps);
    expect(order).toEqual(DEMO_CONTACTS.map((c) => c.name));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(deps.createContact).toHaveBeenCalledTimes(5);
  });

  it("keeps going after a failure and reports code + name honestly", async () => {
    const deps = {
      createContact: vi.fn().mockImplementation(
        async (input: { name: string; primary_phone: string }) =>
          input.name === DEMO_CONTACTS[1].name
            ? { ok: false, code: "ERR_DUPLICATE_PHONE" }
            : {
                ok: true,
                data: { id: "c", name: input.name, primary_phone: input.primary_phone },
              },
      ),
    };
    const results = await createDemoContacts(deps);
    expect(results).toHaveLength(5);
    expect(results[1]).toEqual({
      name: DEMO_CONTACTS[1].name,
      ok: false,
      code: "ERR_DUPLICATE_PHONE",
    });
    expect(results.filter((r) => r.ok)).toHaveLength(4);
    expect(deps.createContact).toHaveBeenCalledTimes(5);
  });
});

describe("TTFF (client-side; persistence BLOCKED — no funnel endpoint)", () => {
  it("five minutes = 300s (the PRD I1 bar)", () => {
    expect(computeTtffSeconds(1_000, 1_000 + 5 * 60 * 1000)).toBe(300);
  });

  it("rounds to seconds and clamps skew to null", () => {
    expect(computeTtffSeconds(1_000, 1_500)).toBe(1);
    expect(computeTtffSeconds(2_000, 1_000)).toBeNull();
    expect(computeTtffSeconds(null, 9_999)).toBeNull();
  });
});
