import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { Numerals } from "@/lib/format";
import { useLocaleStore } from "@/lib/locale";

export const NUMERALS_STORAGE_KEY = "bikri-numerals";

/** null = follow the locale (bn → Bengali digits), like theme's null = follow system. */
export function resolveNumerals(
  stored: Numerals | null,
  locale: "bn" | "en",
): Numerals {
  return stored ?? (locale === "bn" ? "bengali" : "latin");
}

/** Toggle semantics, pure so it is table-testable. */
export function nextNumerals(current: Numerals): Numerals {
  return current === "bengali" ? "latin" : "bengali";
}

type NumeralsState = {
  /** null = no stored choice yet (follow locale). */
  numerals: Numerals | null;
  toggle: () => void;
};

export const createNumeralsStore = () =>
  create<NumeralsState>()(
    persist(
      (set, get) => ({
        numerals: null,
        toggle: () => {
          const locale = useLocaleStore.getState().locale;
          set({ numerals: nextNumerals(resolveNumerals(get().numerals, locale)) });
        },
      }),
      {
        name: NUMERALS_STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
      },
    ),
  );

export const useNumeralsStore = createNumeralsStore();
