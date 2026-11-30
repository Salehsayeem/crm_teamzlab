import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type ThemeChoice = "light" | "dark";
export type ResolvedTheme = ThemeChoice;

export const THEME_STORAGE_KEY = "bikri-theme";

/** Stored choice wins; otherwise follow prefers-color-scheme (03_UI_Spec §1 theme rules). */
export function resolveTheme(
  choice: ThemeChoice | null,
  prefersDark: boolean,
): ResolvedTheme {
  return choice ?? (prefersDark ? "dark" : "light");
}

type ThemeState = {
  /** null = no stored choice yet (follow system). */
  theme: ThemeChoice | null;
  toggle: () => void;
};

/**
 * Fresh store factory so tests (and future shells) can build isolated instances.
 * Node/SSR has no localStorage: createJSONStorage catches the missing global and
 * persist degrades to in-memory (zustand logs a console warning - harmless on server).
 */
export const createThemeStore = () =>
  create<ThemeState>()(
    persist(
      (set, get) => ({
        theme: null,
        toggle: () => {
          const prefersDark =
            typeof window !== "undefined" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches;
          set({
            theme:
              resolveTheme(get().theme, prefersDark) === "dark"
                ? "light"
                : "dark",
          });
        },
      }),
      {
        name: THEME_STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
      },
    ),
  );

export const useThemeStore = createThemeStore();

/** DOM sync after interaction; pre-paint application is the inline script in app/layout.tsx. */
export function applyTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", resolved === "dark");
}
