import { getTranslations } from "next-intl/server";
import Link from "next/link";
import AuthCard from "@/components/auth/card";
import IdentifierForm from "@/components/auth/identifier-form";

export default async function LoginPage() {
  const t = await getTranslations("auth.login");
  return (
    <AuthCard title={t("title")} identifier="login">
      <IdentifierForm
        purpose="login"
        ns="login"
        footer={
          <>
            <p className="mt-1 text-sm text-ink-muted">
              {t("switchPrompt")}{" "}
              <Link href="/signup" className="font-medium text-brand-text hover:underline">
                {t("switchLink")}
              </Link>
            </p>
            <p className="mt-1 text-sm text-ink-muted">
              <Link href="/forgot-password" className="font-medium text-brand-text hover:underline">
                {t("forgotLink")}
              </Link>
            </p>
          </>
        }
      />
    </AuthCard>
  );
}
