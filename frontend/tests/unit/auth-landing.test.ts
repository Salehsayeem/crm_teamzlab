import { describe, expect, it } from "vitest";
import { resolveAuthLanding } from "@/lib/auth-landing";

/**
 * 02_AppFlow §1, table-driven: {role x owner_onboarded} → landing. The same
 * verdict applies on every (auth) screen (/login, /signup, /verify,
 * /forgot-password) — the decision lives once in the layout-level AuthGuard.
 * That also covers the login path end to end: there is no dedicated e2e leg
 * for login-ok because the backend OTP cooldown is per target (60s,
 * config.py), so a same-phone login inside one spec run would 409.
 */
describe("resolveAuthLanding (02_AppFlow §1 — the auth-boundary routing decision)", () => {
  it.each([
    { role: "owner", ownerOnboarded: false, expected: "/onboarding" },
    { role: "owner", ownerOnboarded: true, expected: "/" },
    { role: "admin", ownerOnboarded: false, expected: "/" },
    { role: "admin", ownerOnboarded: true, expected: "/" },
    { role: "member", ownerOnboarded: false, expected: "/" },
    { role: "member", ownerOnboarded: true, expected: "/" },
    { role: "viewer", ownerOnboarded: true, expected: "/" },
    // degraded: GET /workspace failed (flag unknown) → default, never /onboarding
    { role: "owner", ownerOnboarded: null, expected: "/" },
    // corrupt session (token without a role) → default
    { role: null, ownerOnboarded: null, expected: "/" },
  ])(
    "role=$role + owner_onboarded=$ownerOnboarded -> $expected",
    ({ role, ownerOnboarded, expected }) => {
      expect(resolveAuthLanding({ role, ownerOnboarded })).toBe(expected);
    },
  );
});
