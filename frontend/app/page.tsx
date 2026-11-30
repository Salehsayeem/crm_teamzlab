import ThemeToggle from "@/components/theme-toggle";
import { APP_NAME } from "@/lib/brand";
import messages from "@/messages/en.json";

export default function HomePage() {
  // Marketing landing lands at M2 (02_AppFlow §2); scaffold keeps a bare shell.
  return (
    <main className="min-h-dvh">
      <header className="flex items-center justify-between p-4">
        <span className="text-lg font-semibold">{APP_NAME}</span>
        <ThemeToggle label={messages.theme.toggle} />
      </header>
    </main>
  );
}
