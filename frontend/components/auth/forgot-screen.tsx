"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import IdentifierForm from "@/components/auth/identifier-form";
import OtpForm from "@/components/auth/otp-form";

/**
 * /forgot-password (controller ruling 1: OTP-only re-issue + verify with its
 * own copy; backend has no password/reset routes by standing ruling). Phase 1
 * requests a reset-purpose OTP; phase 2 verifies it inline. Success stores the
 * session exactly like login (02_AppFlow §1).
 */
export default function ForgotScreen() {
  const t = useTranslations("auth.forgot");
  const [target, setTarget] = useState<string | null>(null);
  if (!target) {
    return <IdentifierForm purpose="reset" ns="forgot" onSent={setTarget} />;
  }
  return (
    <>
      <p className="mt-2 text-sm text-ink-muted">
        {t("sentSubtitle", { target })}
      </p>
      <OtpForm target={target} purpose="reset" />
      <button
        type="button"
        onClick={() => setTarget(null)}
        className="mt-4 text-sm text-brand-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        {t("backToIdentifier")}
      </button>
    </>
  );
}
