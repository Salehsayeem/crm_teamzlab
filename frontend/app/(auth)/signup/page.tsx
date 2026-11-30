import { getTranslations } from "next-intl/server";
import Link from "next/link";
import AuthCard from "@/components/auth/card";
import IdentifierForm from "@/components/auth/identifier-form";

export default async function SignupPage() {
  const t = await getTranslations("auth.signup");
  return (
    <AuthCard title={t("title")} identifier="signup">
      <IdentifierForm
        purpose="signup"
        ns="signup"
        footer={
          <p className="mt-1 text-sm text-ink-muted">
            {t("switchPrompt")}{" "}
            <Link href="/login" className="font-medium text-brand-text hover:underline">
              {t("switchLink")}
            </Link>
          </p>
        }
      />
    </AuthCard>
  );
}
