"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import TextField from "@/components/auth/text-field";
import ErrorBanner from "@/components/auth/error-banner";
import SubmitButton from "@/components/auth/submit-button";
import { requestOtp, type OtpPurpose } from "@/lib/api/auth";
import { zodResolver } from "@/lib/forms";
import { normalizeTarget } from "@/lib/validation";

/**
 * Shared phone/email → request-OTP form for /signup, /login, and the first
 * phase of /forgot-password. Copy comes from `ns` so each screen keeps its
 * own voice; the request contract is identical (POST /auth/otp/request).
 */
export default function IdentifierForm({
  purpose,
  ns,
  onSent,
  footer,
}: {
  purpose: OtpPurpose;
  ns: "signup" | "login" | "forgot";
  /** Phase-based screens (forgot) take the target instead of navigating. */
  onSent?: (target: string) => void;
  footer?: ReactNode;
}) {
  const t = useTranslations(`auth.${ns}`);
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const schema = z.object({
    identifier: z
      .string()
      .refine((v) => normalizeTarget(v).ok, t("invalidTarget")),
  });
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { identifier: "" },
  });

  const onSubmit = handleSubmit(async (values) => {
    const parsed = normalizeTarget(values.identifier);
    if (!parsed.ok) return;
    setPending(true);
    setFailure(null);
    const result = await requestOtp(parsed.target, purpose);
    if (result.ok) {
      if (onSent) {
        onSent(parsed.target);
        setPending(false);
        return;
      }
      router.push(`/verify?target=${encodeURIComponent(parsed.target)}&purpose=${purpose}`);
      return;
    }
    setPending(false);
    setFailure(result.code);
  });

  return (
    <form
      className="mt-4 flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit();
      }}
      noValidate
    >
      <TextField
        label={t("identifierLabel")}
        htmlFor="identifier"
        type="text"
        autoComplete="username"
        placeholder={t("identifierPlaceholder")}
        hint={t("identifierHint")}
        error={errors.identifier?.message}
        {...register("identifier")}
      />
      {failure && <ErrorBanner>{t(`errors.${failure}`)}</ErrorBanner>}
      <SubmitButton pending={pending} label={t("submit")} />
      {footer}
    </form>
  );
}
