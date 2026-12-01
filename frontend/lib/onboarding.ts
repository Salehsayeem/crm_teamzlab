import type { ApiResult, ContactCreated, Workspace } from "@/lib/api/onboarding";

/**
 * P3.6 wizard core as pure functions (vitest runs in node, no DOM): the
 * 02_AppFlow §2 step order + FR-1001 gating, the §1/§4 guard verdict table,
 * the no-stale-double-set finalize, sequential demo-contact creation with
 * honest per-contact results, and the client-side TTFF measurement.
 * Persisting the B1 funnel event is BLOCKED (no funnel/analytics path exists
 * in openapi.json) — the interval is computed and dropped until a backend
 * lands; PRD §4's B1 is week-1 activation, a labeling tension flagged in the
 * report rather than resolved here.
 */

export const ONBOARDING_STEPS = [
  "language",
  "business",
  "pipeline",
  "contacts",
  "invite",
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * Step-2 menu from PRD §1 personas. Kept client-side only — the backend has
 * no business_type field anywhere (reported in the P3.6 report, not invented).
 */
export const BUSINESS_TYPES = [
  "realestate",
  "coaching",
  "import",
  "agency",
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export type WizardAnswers = {
  language: "bn" | "en" | null;
  businessType: BusinessType | null;
};

/** FR-1001: every step skippable except language. */
export function canAdvanceStep(
  step: OnboardingStep,
  answers: WizardAnswers,
): boolean {
  return step !== "language" || answers.language !== null;
}

export type GuardInput = {
  token: string | null;
  role: string | null;
  /** null = GET /workspace hasn't answered yet (still checking). */
  ownerOnboarded: boolean | null;
};

export type GuardVerdict = "login" | "denied" | "shell" | "allow";

/** 02_AppFlow §1/§2: auth; Owner only; once. */
export function resolveGuard(input: GuardInput): GuardVerdict {
  if (!input.token) return "login";
  if (input.role !== "owner") return "denied";
  if (input.ownerOnboarded === true) return "shell";
  return "allow";
}

export type FinalizeDeps = {
  getWorkspace: () => Promise<ApiResult<Workspace>>;
  patchOwnerOnboarded: () => Promise<ApiResult<Workspace>>;
};

export type FinalizeOutcome =
  | { ok: true; patched: boolean }
  | { ok: false; code: string };

/**
 * Done AND skip land here (02_AppFlow §1): re-check the flag first so a stale
 * wizard can never double-set, then PATCH { owner_onboarded: true }.
 */
export async function runFinalize(deps: FinalizeDeps): Promise<FinalizeOutcome> {
  const current = await deps.getWorkspace();
  if (!current.ok) return { ok: false, code: current.code };
  if (current.data.owner_onboarded) return { ok: true, patched: false };
  const patched = await deps.patchOwnerOnboarded();
  if (!patched.ok) return { ok: false, code: patched.code };
  return { ok: true, patched: true };
}

/**
 * Demo contacts (standing ruling: CLIENT-SIDE via POST /contacts — no
 * endpoint exists or will be built). Names are sample data — locale-invariant
 * proper nouns (owner ruling 7, P3.4); phones are throwaway 019-prefixed BD
 * numbers, unique so a clean run never 409s and a re-run reports
 * ERR_DUPLICATE_PHONE honestly instead of faking success.
 */
export const DEMO_CONTACTS: readonly { name: string; primary_phone: string }[] = [
  { name: "রহিম উদ্দিন", primary_phone: "+8801900000001" },
  { name: "ফাতেমা বেগম", primary_phone: "+8801900000002" },
  { name: "কামাল হোসেন", primary_phone: "+8801900000003" },
  { name: "নুসরাত জাহান", primary_phone: "+8801900000004" },
  { name: "সাইফুল ইসলাম", primary_phone: "+8801900000005" },
];

export type DemoContactResult =
  | { name: string; ok: true; contact: ContactCreated }
  | { name: string; ok: false; code: string };

export type DemoContactDeps = {
  createContact: (input: {
    name: string;
    primary_phone: string;
  }) => Promise<ApiResult<ContactCreated>>;
};

/** Sequential on purpose — the brief mandates honest per-contact reporting. */
export async function createDemoContacts(
  deps: DemoContactDeps,
): Promise<DemoContactResult[]> {
  const results: DemoContactResult[] = [];
  for (const demo of DEMO_CONTACTS) {
    const result = await deps.createContact({
      name: demo.name,
      primary_phone: demo.primary_phone,
    });
    results.push(
      result.ok
        ? { name: demo.name, ok: true, contact: result.data }
        : { name: demo.name, ok: false, code: result.code },
    );
  }
  return results;
}

/** Session start (lib/session.ts setSession stamps it) → done/skip, seconds. */
export function computeTtffSeconds(
  startedAt: number | null,
  endedAt: number,
): number | null {
  if (startedAt === null || endedAt < startedAt) return null;
  return Math.round((endedAt - startedAt) / 1000);
}
