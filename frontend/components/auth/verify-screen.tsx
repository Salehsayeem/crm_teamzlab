"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import OtpForm from "@/components/auth/otp-form";
import { normalizeTarget } from "@/lib/validation";

/**
 * /verify content: validates the deep-link params (target + purpose) and
 * renders the shared OtpForm. Signup adds the optional FR-102 workspace-name
 * field. Invalid params render a friendly dead-end with both exits.
 */
export default function VerifyScreen({
  target,
  purpose,
}: {
  target: string;
  purpose: string;
}) {
  const t = useTranslations("auth.verify");
  const purposeOk = purpose === "signup" || purpose === "login";
  const parsed = normalizeTarget(target);
  if (!purposeOk || !parsed.ok) {
    return (
      <div className="mt-4 flex flex-col gap-3 text-sm">
        <p className="text-ink-muted">{t("invalidLinkBody")}</p>
        <Link href="/signup" className="text-brand-text hover:underline">
          {t("invalidLinkSignup")}
        </Link>
        <Link href="/login" className="text-brand-text hover:underline">
          {t("invalidLinkLogin")}
        </Link>
      </div>
    );
  }
  return (
    <>
      <p className="mt-2 text-sm text-ink-muted">
        {t("subtitle", { target: parsed.target })}
      </p>
      <OtpForm target={parsed.target} purpose={purpose} withWorkspaceName={purpose === "signup"} />
    </>
  );
}
