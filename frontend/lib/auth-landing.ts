/**
 * 02_AppFlow §1 — the ONE post-auth landing decision, applied by the
 * auth-boundary guard for every success path (verify-ok, login-ok): a
 * first-time Owner lands the onboarding wizard; everyone else lands the
 * default ("/" until the P3.7 shell). owner_onboarded is in NO auth payload
 * — the caller must read it from GET /workspace; an unknown flag degrades to
 * the default landing (never a fabricated /onboarding).
 */

export type AuthLandingInput = {
  /** Session role (store `user.role`); null = corrupt session → default. */
  role: string | null;
  /** GET /workspace's owner_onboarded; null = lookup failed → default. */
  ownerOnboarded: boolean | null;
};

export function resolveAuthLanding({
  role,
  ownerOnboarded,
}: AuthLandingInput): string {
  return role === "owner" && ownerOnboarded === false ? "/onboarding" : "/";
}
