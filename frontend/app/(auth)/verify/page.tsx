import { getTranslations } from "next-intl/server";
import AuthCard from "@/components/auth/card";
import VerifyScreen from "@/components/auth/verify-screen";

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ target?: string; purpose?: string }>;
}) {
  const t = await getTranslations("auth.verify");
  const params = await searchParams;
  return (
    <AuthCard title={t("title")} identifier="verify">
      <VerifyScreen target={params.target ?? ""} purpose={params.purpose ?? ""} />
    </AuthCard>
  );
}
