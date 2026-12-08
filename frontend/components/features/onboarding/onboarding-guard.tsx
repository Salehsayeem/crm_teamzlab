"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ToastProvider, useToast } from "@/components/shell/toast";
import { getWorkspace } from "@/lib/api/onboarding";
import { resolveGuard, type GuardVerdict } from "@/lib/onboarding";
import { useSessionStore } from "@/lib/session";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { useSessionHydrated } from "@/lib/use-session-hydrated";
import { onboardingErrorText } from "./error-copy";

/**
 * FE-FIX-2 (the onboarding sibling of FE-FIX-1's guardRedirect): the store's
 * token/role are the PRE-hydration initial state during the hydration render
 * (useSyncExternalStore server snapshot), so resolveGuard saw `!token` there
 * — "not yet known", not "unauthenticated" — and the login effect bounced
 * every authenticated cold load of /onboarding to /login?next= before the
 * persisted token landed. §2's WHAT is unchanged (same resolveGuard
 * verdicts); only WHEN the guard acts is gated.
 */
export function onboardingGuardPrefetch(input: {
  hydrated: boolean;
  token: string | null;
  role: string | null;
}): GuardVerdict | null {
  if (!input.hydrated) return null; // pre-hydration: token unknown — never route
  return resolveGuard({ token: input.token, role: input.role, ownerOnboarded: null });
}

/**
 * /onboarding gate (02_AppFlow §1/§2: auth; Owner only; once). Unauthenticated
 * → /login?next= preserved; non-Owner → §4 permission-denied panel; Owner →
 * GET /workspace, and owner_onboarded=true bounces to the default landing
 * ("/app/today", the P3.7 shell). Children mount only for an un-onboarded Owner.
 * P3.17: the §5 error surface is the ONE shared toast (the P3.14 inline
 * banner fork is retired); the provider sits here so the wizard child shares
 * it. setReady logic unchanged.
 */
export default function OnboardingGuard({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <OnboardingGuardInner>{children}</OnboardingGuardInner>
    </ToastProvider>
  );
}

function OnboardingGuardInner({ children }: { children: ReactNode }) {
  const t = useTranslations("onboarding");
  const token = useSessionStore((s) => s.token);
  const role = useSessionStore((s) => s.user?.role ?? null);
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const toast = useToast();

  const hydrated = useSessionHydrated();
  const preFetch = onboardingGuardPrefetch({ hydrated, token, role });
  const showSkeleton = useDelayedShow(preFetch === "allow" && !ready);

  useEffect(() => {
    if (preFetch === "login") router.replace("/login?next=/onboarding");
  }, [preFetch, router]);

  useEffect(() => {
    if (preFetch !== "allow") return;
    let cancelled = false;
    void (async () => {
      const result = await getWorkspace();
      if (cancelled) return;
      if (!result.ok) {
        const id = toast.show({
          kind: "error",
          message: onboardingErrorText(t, result.code),
          retry: () => {
            toast.dismiss(id);
            setAttempt((n) => n + 1);
          },
        });
        return;
      }
      const verdict = resolveGuard({
        token,
        role,
        ownerOnboarded: result.data.owner_onboarded,
      });
      if (verdict === "shell") {
        router.replace("/app/today");
        return;
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast context object is stable; t follows locale
  }, [preFetch, token, role, attempt, router]);

  if (!hydrated || !token) return null; // hydration gate / §1 redirect in flight
  if (preFetch === "denied") {
    return (
      <section
        aria-labelledby="onboarding-denied-title"
        className="mx-auto mt-4 w-full max-w-md rounded-md border border-border bg-surface-1 p-6 md:mt-8"
      >
        <h1 id="onboarding-denied-title" className="text-xl font-semibold text-ink">
          {t("denied.title")}
        </h1>
        <p className="mt-2 text-sm text-ink-muted">{t("denied.body")}</p>
      </section>
    );
  }
  return (
    <>
      {!ready && showSkeleton && (
        <section aria-busy="true" className="mx-auto mt-4 w-full max-w-md rounded-md border border-border bg-surface-1 p-6 md:mt-8">
          <div className="h-4 w-24 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-3 h-5 w-2/3 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-4 h-4 w-full animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
          <div className="mt-6 h-11 w-full animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
        </section>
      )}
      {ready ? children : null}
    </>
  );
}
