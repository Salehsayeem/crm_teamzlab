import { getTranslations } from "next-intl/server";
import LocaleSwitcher from "@/components/locale-switcher";
import NumeralsToggle from "@/components/numerals-toggle";
import ThemeToggle from "@/components/theme-toggle";
import { APP_NAME } from "@/lib/brand";

export default async function HomePage() {
  const t = await getTranslations();
  // Marketing landing lands at M2 (02_AppFlow §2); scaffold keeps a bare shell.
  return (
    <main className="min-h-dvh">
      <header className="flex items-center justify-between p-4">
        <span className="text-lg font-semibold">{APP_NAME}</span>
        <div className="flex items-center gap-2">
          <LocaleSwitcher />
          <NumeralsToggle />
          <ThemeToggle label={t("theme.toggle")} />
        </div>
      </header>
    </main>
  );
}
