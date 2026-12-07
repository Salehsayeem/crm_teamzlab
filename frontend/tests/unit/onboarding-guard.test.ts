import { describe, expect, it } from "vitest";
import { onboardingGuardPrefetch } from "@/components/features/onboarding/onboarding-guard";

/**
 * FE-FIX-2 (P4.1): node-env table test for the pure decision seam, the
 * onboarding sibling of shell-ui's guardRedirect. The defect it pins: the
 * guard routed on resolveGuard(token) computed during the hydration render,
 * where the persisted token is still the pre-hydration initial state (null),
 * so an authenticated cold load of /onboarding bounced to
 * /login?next=/onboarding before the token landed.
 *
 * Limits (same disclosure as shell-ui.test.tsx): the node harness cannot run
 * effects or reproduce browser hydration, so this pins the DECISION only —
 * the effect wiring (router.replace, GET /workspace, verdict → shell) stays
 * proven by the Wave-2 e2e onboarding spec and the derived boots.
 */
describe("onboardingGuardPrefetch (FE-FIX-2 hydration gate — decision table)", () => {
  it.each([
    // gate closed: token state unknown — never route, whatever the token is
    { hydrated: false, token: null, role: null, want: null },
    { hydrated: false, token: "tok", role: "owner", want: null },
    { hydrated: false, token: "tok", role: "member", want: null },
    // gate open: the pre-existing resolveGuard contract, verbatim
    { hydrated: true, token: null, role: null, want: "login" },
    { hydrated: true, token: "tok", role: null, want: "denied" },
    { hydrated: true, token: "tok", role: "member", want: "denied" },
    { hydrated: true, token: "tok", role: "owner", want: "allow" },
  ])(
    "$#: hydrated=$hydrated token=$token role=$role -> $want",
    ({ hydrated, token, role, want }) => {
      expect(onboardingGuardPrefetch({ hydrated, token, role })).toBe(want);
    },
  );
});
