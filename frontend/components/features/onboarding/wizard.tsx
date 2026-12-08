"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import SubmitButton from "@/components/auth/submit-button";
import TextField from "@/components/auth/text-field";
import { onboardingErrorText } from "./error-copy";
import { useToast } from "@/components/shell/toast";
import { AnimatePresence, Fade, Press } from "@/components/motion";
import {
  createContact,
  createSamplePipeline,
  getWorkspace,
  inviteMember,
  patchOwnerOnboarded,
  type InviteResult,
  type SamplePipeline,
} from "@/lib/api/onboarding";
import { useLocaleStore } from "@/lib/locale";
import {
  BUSINESS_TYPES,
  DEMO_CONTACTS,
  ONBOARDING_STEPS,
  canAdvanceStep,
  computeTtffSeconds,
  createDemoContacts,
  runFinalize,
  type BusinessType,
  type DemoContactResult,
  type OnboardingStep,
} from "@/lib/onboarding";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useFormatters } from "@/lib/use-formatters";
import { zodResolver } from "@/lib/forms";
import { normalizeTarget } from "@/lib/validation";

/** Network-class codes where a repeat cannot create messes; 4xx stays read-only. */
const RETRYABLE = new Set(["ERR_SERVER", "ERR_NETWORK", "ERR_HTTP", "ERR_CONFLICT"]);

const optionClasses = (selected: boolean) =>
  "flex h-11 items-center rounded-sm border px-4 text-base font-medium text-left transition-colors " +
  (selected
    ? "border-brand bg-brand-soft text-brand-soft-text"
    : "border-border bg-surface-1 text-ink hover:border-ink-muted");

/**
 * P3.6 onboarding wizard (FR-1001, 02_AppFlow §2): five steps in the locked
 * order, language mandatory, steps 2–5 skippable. Contracts: POST
 * /pipelines/sample (auto-runs on entering step 3), POST /contacts for the
 * five demo contacts (standing ruling: client-side, honest per-contact
 * results), POST /members/invite, PATCH /workspace owner_onboarded true on
 * BOTH finish and skip. TTFF computed client-side; emission/persistence
 * BLOCKED (no funnel endpoint — see lib/onboarding.ts).
 */
export default function OnboardingWizard() {
  const t = useTranslations("onboarding");
  const tRoot = useTranslations();
  const { number } = useFormatters();
  const router = useRouter();
  const setLocale = useLocaleStore((s) => s.setLocale);
  const startedAt = useSessionStore((s) => s.startedAt);

  const [stepIndex, setStepIndex] = useState(0);
  const step: OnboardingStep = ONBOARDING_STEPS[stepIndex];
  const [language, setLanguage] = useState<"bn" | "en" | null>(null);
  const [businessType, setBusinessType] = useState<BusinessType | null>(null);
  const [pipeline, setPipeline] = useState<SamplePipeline | null>(null);
  const [pipelinePhase, setPipelinePhase] = useState<
    "idle" | "loading" | "done" | "error"
  >("idle");
  const [contactResults, setContactResults] = useState<DemoContactResult[] | null>(null);
  const [contactsRunning, setContactsRunning] = useState(false);
  const [invite, setInvite] = useState<InviteResult | null>(null);
  const [finishing, setFinishing] = useState(false);
  const toast = useToast();

  const answers = { language, businessType };
  const showPipelineSkeleton = useDelayedShow(pipelinePhase === "loading");
  const isLast = stepIndex === ONBOARDING_STEPS.length - 1;

  const inviteForm = useForm<{ target: string }>({
    resolver: zodResolver(
      z.object({
        target: z.string().refine((v) => normalizeTarget(v).ok, t("invite.invalidTarget")),
      }),
    ),
    defaultValues: { target: "" },
  });

  function showError(code: string, retry?: () => void) {
    toast.show({ kind: "error", message: onboardingErrorText(t, code), retry });
  }

  function advance() {
    if (!canAdvanceStep(step, answers)) return;
    const next = stepIndex + 1;
    setStepIndex(next);
    // Step 3 auto-creates the sample pipeline on first entry (02_AppFlow 2).
    if (ONBOARDING_STEPS[next] === "pipeline" && pipelinePhase === "idle") {
      void runSamplePipeline();
    }
  }

  async function runSamplePipeline() {
    setPipelinePhase("loading");
    const result = await createSamplePipeline();
    if (result.ok) {
      setPipeline(result.data);
      setPipelinePhase("done");
    } else {
      setPipelinePhase("error");
      // Retry is safe modulo no idempotency key backend-side: a timed-out
      // success could duplicate the pipeline.
      showError(result.code, RETRYABLE.has(result.code) ? () => void runSamplePipeline() : undefined);
    }
  }

  async function runDemoContacts() {
    setContactsRunning(true);
    const results = await createDemoContacts({ createContact });
    setContactResults(results); // honest per-contact report; no fake progress
    setContactsRunning(false);
  }

  async function submitInvite(values: { target: string }) {
    const result = await inviteMember(values.target);
    if (result.ok) {
      setInvite(result.data);
      return;
    }
    showError(
      result.code,
      RETRYABLE.has(result.code) ? () => void submitInvite(values) : undefined,
    );
  }

  async function finish() {
    setFinishing(true);
    const outcome = await runFinalize({ getWorkspace, patchOwnerOnboarded });
    if (!outcome.ok) {
      // runFinalize re-checks the flag first, so Retry cannot double-set.
      setFinishing(false);
      showError(outcome.code, () => void finish());
      return;
    }
    // TTFF (session start to done/skip), computed and kept local. Emission
    // and persistence are BLOCKED: no funnel/analytics path exists in
    // openapi.json; PRD 4 defines B1 as week-1 activation - tension flagged
    // in the report, not resolved here.
    computeTtffSeconds(startedAt, Date.now());
    router.replace("/app/today"); // done/skip routes into the P3.7 app shell
  }

  const setLanguageChoice = (lang: "bn" | "en") => {
    setLanguage(lang);
    setLocale(lang); // FR-105 instant switch, LocaleSwitcher pattern
    router.refresh();
  };

  return (
    <section
      aria-labelledby="onboarding-title"
      className="mx-auto mt-4 w-full max-w-md rounded-md border border-border bg-surface-1 p-6 md:mt-8"
    >
      <p className="text-xs font-medium text-ink-muted">
        {t("stepCounter", {
          current: number(stepIndex + 1),
          total: number(ONBOARDING_STEPS.length),
        })}
      </p>
      <h1 id="onboarding-title" className="mt-1 text-xl font-semibold text-ink">
        {t(`steps.${step}`)}
      </h1>
      <AnimatePresence mode="wait" initial={false}>
        <Fade key={step}>
          <div className="mt-4">
            {step === "language" && (
              <>
                <p className="text-sm text-ink-muted">{t("language.teaser")}</p>
                <div className="mt-3 flex flex-col gap-2">
                  {(["bn", "en"] as const).map((lang) => (
                    <Press
                      key={lang}
                      type="button"
                      aria-pressed={language === lang}
                      onClick={() => setLanguageChoice(lang)}
                      className={optionClasses(language === lang)}
                    >
                      {tRoot(`locale.names.${lang}`)}
                    </Press>
                  ))}
                </div>
              </>
            )}
            {step === "business" && (
              <>
                <p className="text-sm text-ink-muted">{t("business.teaser")}</p>
                <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label={t("steps.business")}>
                  {BUSINESS_TYPES.map((bt) => (
                    <Press
                      key={bt}
                      type="button"
                      role="radio"
                      aria-checked={businessType === bt}
                      onClick={() => setBusinessType(bt)}
                      className={optionClasses(businessType === bt)}
                    >
                      {t(`business.options.${bt}`)}
                    </Press>
                  ))}
                </div>
              </>
            )}
            {step === "pipeline" && (
              <>
                <p className="text-sm text-ink-muted">{t("pipeline.teaser")}</p>
                {pipelinePhase === "loading" && showPipelineSkeleton && (
                  <div aria-busy="true" className="mt-3 flex flex-col gap-2">
                    {[0, 1, 2, 3, 4].map((row) => (
                      <div key={row} className="h-9 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
                    ))}
                  </div>
                )}
                {pipelinePhase === "done" && pipeline && (
                  <>
                    <div className="mt-3 rounded-sm border border-border bg-surface-2 p-4">
                      <p className="text-base font-medium text-ink">{pipeline.name}</p>
                      <ol className="mt-2 flex flex-col gap-1">
                        {pipeline.stages.map((stage) => (
                          <li key={stage.id} className="text-sm text-ink">
                            <span className="text-xs text-ink-muted">
                              {number(stage.position)}.{" "}
                            </span>
                            {stage.name}
                          </li>
                        ))}
                      </ol>
                    </div>
                    <p className="mt-2 text-sm text-ink-muted">
                      {t("pipeline.created", { name: pipeline.name, count: number(pipeline.stages.length) })}
                    </p>
                  </>
                )}
              </>
            )}
            {step === "contacts" && (
              <>
                {contactResults === null && !contactsRunning && (
                  <>
                    <p className="text-sm text-ink-muted">{t("contacts.teaser")}</p>
                    <Press
                      type="button"
                      onClick={() => void runDemoContacts()}
                      className="mt-3 flex h-11 w-full items-center justify-center rounded-sm bg-brand px-4 text-base font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {t("contacts.demoCta", { count: number(DEMO_CONTACTS.length) })}
                    </Press>
                    <Press
                      type="button"
                      onClick={advance}
                      className="mt-2 flex h-11 w-full items-center justify-center rounded-sm px-4 text-sm font-medium text-ink-muted hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {t("contacts.importCta")}
                    </Press>
                    <p className="mt-2 text-xs text-ink-muted">{t("contacts.importDeferred")}</p>
                  </>
                )}
                {contactsRunning && (
                  <p aria-busy="true" className="mt-3 flex items-center gap-2 text-sm text-ink-muted">
                    <span className="h-4 w-4 rounded-full border-2 border-brand/40 border-t-brand animate-spin motion-reduce:animate-none" />
                    {t("contacts.running")}
                  </p>
                )}
                {contactResults !== null && (
                  <>
                    <ul className="mt-3 flex flex-col gap-1">
                      {contactResults.map((r) => (
                        <li
                          key={r.name}
                          className="flex items-center justify-between gap-2 rounded-sm border border-border px-3 py-2 text-sm"
                        >
                          <span className="text-ink">{r.name}</span>
                          {r.ok ? (
                            <span className="text-xs font-medium text-brand-text">
                              {t("contacts.added")}
                            </span>
                          ) : (
                            <span className="text-xs font-medium text-danger-text">
                              {t("contacts.failed")}: {onboardingErrorText(t, r.code)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-ink-muted">{t("contacts.doneNote")}</p>
                  </>
                )}
              </>
            )}
            {step === "invite" &&
              (invite === null ? (
                <>
                  <p className="text-sm text-ink-muted">{t("invite.teaser")}</p>
                  <form
                    className="mt-3 flex flex-col gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void inviteForm.handleSubmit(submitInvite)();
                    }}
                    noValidate
                  >
                    <TextField
                      label={t("invite.targetLabel")}
                      htmlFor="invite-target"
                      type="text"
                      autoComplete="username"
                      placeholder={t("invite.targetPlaceholder")}
                      hint={t("invite.targetHint")}
                      error={inviteForm.formState.errors.target?.message}
                      {...inviteForm.register("target")}
                    />
                    <SubmitButton
                      pending={inviteForm.formState.isSubmitting}
                      label={t("invite.submit")}
                      pendingLabel={t("invite.pending")}
                      type="submit"
                    />
                  </form>
                </>
              ) : (
                <>
                  <p className="text-sm text-ink-muted">{t("invite.successBody")}</p>
                  <p className="mt-3 break-all rounded-sm border border-border bg-surface-2 p-3 font-mono text-sm text-ink">
                    {invite.invite_token}
                  </p>
                </>
              ))}
          </div>
        </Fade>
      </AnimatePresence>
      <div className="mt-6 flex items-center justify-between gap-3">
        {isLast ? (
          <Press
            type="button"
            onClick={() => void finish()}
            disabled={finishing}
            className="h-11 rounded-sm px-3 text-sm font-medium text-ink-muted hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("skip")}
          </Press>
        ) : (
          step !== "language" && (
            <Press
              type="button"
              onClick={advance}
              className="h-11 rounded-sm px-3 text-sm font-medium text-ink-muted hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("skip")}
            </Press>
          )
        )}
        {isLast ? (
          <SubmitButton
            pending={finishing}
            label={t("finish")}
            pendingLabel={t("finishPending")}
            type="button"
            onClick={() => void finish()}
          />
        ) : (
          <Press
            type="button"
            onClick={advance}
            disabled={!canAdvanceStep(step, answers)}
            className="ml-auto flex h-11 items-center rounded-sm bg-brand px-6 text-base font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("continue")}
          </Press>
        )}
      </div>
    </section>
  );
}
