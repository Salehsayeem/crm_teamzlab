"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import ErrorBanner from "@/components/auth/error-banner";
import TextField from "@/components/auth/text-field";
import OtpInput from "@/components/auth/otp-input";
import SubmitButton from "@/components/auth/submit-button";
import { Shake } from "@/components/motion";
import { requestOtp, verifyOtp, type OtpPurpose } from "@/lib/api/auth";
import { useFormatters } from "@/lib/use-formatters";
import { useSessionStore } from "@/lib/session";

type CooldownState = { endsAt: number; now: number };

/** 60s per target (config.py otp_cooldown_seconds); re-armed on every send. */
function useCooldown(initialSeconds: number): [number, () => void] {
  const [state, setState] = useState<CooldownState>({
    endsAt: Date.now() + initialSeconds * 1000,
    now: Date.now(),
  });
  const secondsLeft = Math.max(0, Math.ceil((state.endsAt - state.now) / 1000));
  const active = secondsLeft > 0;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setState((s) => ({ ...s, now: Date.now() })), 1000);
    return () => clearInterval(id);
  }, [active]);
  const arm = () => setState({ endsAt: Date.now() + initialSeconds * 1000, now: Date.now() });
  return [secondsLeft, arm];
}

const RESEND_COOLDOWN_SECONDS = 60;

export default function OtpForm({
  target,
  purpose,
  withWorkspaceName = false,
}: {
  target: string;
  purpose: OtpPurpose;
  /** FR-102: signup creates the workspace; optional name rides the verify call. */
  withWorkspaceName?: boolean;
}) {
  const t = useTranslations("auth.otp");
  const router = useRouter();
  const { number } = useFormatters();
  const setSession = useSessionStore((s) => s.setSession);

  const [code, setCode] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [verifyPending, setVerifyPending] = useState(false);
  const [resendPending, setResendPending] = useState(false);
  const [secondsLeft, armCooldown] = useCooldown(RESEND_COOLDOWN_SECONDS);

  async function resend() {
    setResendPending(true);
    setFailure(null);
    const result = await requestOtp(target, purpose);
    setResendPending(false);
    if (result.ok) {
      armCooldown();
      return;
    }
    // we cannot read the server-remaining seconds; restart the local window
    if (result.code === "ERR_OTP_COOLDOWN") armCooldown();
    setFailure(result.code);
    setShakeKey((k) => k + 1);
  }

  async function submitVerify() {
    if (code.length !== 6) {
      setFailure("ERR_OTP_INCOMPLETE");
      setShakeKey((k) => k + 1);
      return;
    }
    setVerifyPending(true);
    setFailure(null);
    const result = await verifyOtp({
      target,
      purpose,
      code,
      workspaceName: withWorkspaceName ? workspaceName.trim() : null,
    });
    setVerifyPending(false);
    if (result.ok) {
      setSession({
        token: result.data.access_token,
        user: {
          userId: result.data.user_id,
          workspaceId: result.data.workspace_id,
          role: result.data.role,
        },
      });
      // 02_AppFlow §1: a fresh Owner lands in the onboarding wizard (the
      // /onboarding guard bounces already-onboarded owners onward); everyone
      // else goes to the default landing ("/" until the P3.7 shell).
      router.replace(result.data.role === "owner" ? "/onboarding" : "/");
      return;
    }
    setFailure(result.code);
    setShakeKey((k) => k + 1);
  }

  const cooldownActive = secondsLeft > 0;

  return (
    <form
      className="mt-4 flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submitVerify();
      }}
    >
      {withWorkspaceName && (
        <TextField
          label={t("workspaceLabel")}
          htmlFor="workspace-name"
          name="workspaceName"
          type="text"
          autoComplete="organization"
          placeholder={t("workspacePlaceholder")}
          value={workspaceName}
          onChange={(e) => setWorkspaceName(e.target.value)}
        />
      )}
      <Shake shakeKey={shakeKey}>
        <OtpInput
          label={t("codeLabel")}
          value={code}
          onChange={setCode}
          error={failure !== null}
        />
      </Shake>
      {failure === "ERR_NO_WORKSPACE" ? (
        <div
          role="alert"
          className="rounded-sm border border-border bg-surface-2 p-3 text-sm"
        >
          <p className="font-medium text-ink">{t("forbidden.title")}</p>
          <p className="mt-1 text-ink-muted">{t("forbidden.body")}</p>
        </div>
      ) : failure ? (
        <ErrorBanner>{t(`errors.${failure}`)}</ErrorBanner>
      ) : null}
      <SubmitButton pending={verifyPending} label={t("submit")} />
      <div className="flex items-center justify-between text-sm">
        <button
          type="button"
          onClick={() => void resend()}
          disabled={cooldownActive || resendPending}
          className="text-brand-text hover:underline disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          aria-live="polite"
        >
          {cooldownActive
            ? t("resendIn", { seconds: number(secondsLeft) })
            : t("resend")}
        </button>
      </div>
    </form>
  );
}
