import { getTranslations } from "next-intl/server";
import AuthCard from "@/components/auth/card";
import ForgotScreen from "@/components/auth/forgot-screen";

export default async function ForgotPasswordPage() {
  const t = await getTranslations("auth.forgot");
  return (
    <AuthCard title={t("title")} identifier="forgot">
      <ForgotScreen />
    </AuthCard>
  );
}
