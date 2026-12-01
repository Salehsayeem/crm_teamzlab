import { getTranslations } from "next-intl/server";
import OnboardingGuard from "@/components/features/onboarding/onboarding-guard";
import OnboardingWizard from "@/components/features/onboarding/wizard";
import ThemeToggle from "@/components/theme-toggle";
import { APP_NAME } from "@/lib/brand";

// 02_AppFlow §2 Onboarding block: auth (OnboardingGuard), Owner only, once.
export default async function OnboardingPage() {
  const t = await getTranslations();
  return (
    <main className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between p-4">
        <span className="text-lg font-semibold">{APP_NAME}</span>
        <ThemeToggle label={t("theme.toggle")} />
      </header>
      <OnboardingGuard>
        <OnboardingWizard />
      </OnboardingGuard>
    </main>
  );
}
