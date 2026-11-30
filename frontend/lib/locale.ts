import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { LOCALE_COOKIE_KEY, type Locale } from "@/i18n/config";

type LocaleState = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
};

/**
 * Cookie-backed storage so the SSR request (i18n/request.ts) reads the same
 * preference the switcher writes — localStorage would be invisible to the
 * server. Same persist pattern as lib/theme.ts.
 */
const cookieStorage = {
  getItem: (key: string): string | null => {
    if (typeof document === "undefined") return null;
    const match = document.cookie.match(new RegExp(`(?:^|; )${key}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  },
  setItem: (key: string, value: string): void => {
    if (typeof document === "undefined") return;
    document.cookie = `${key}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
  },
  removeItem: (key: string): void => {
    cookieStorage.setItem(key, "");
  },
};

export const createLocaleStore = () =>
  create<LocaleState>()(
    persist(
      (set) => ({
        locale: "bn",
        setLocale: (locale) => set({ locale }),
      }),
      {
        name: LOCALE_COOKIE_KEY,
        storage: createJSONStorage(() => cookieStorage),
      },
    ),
  );

export const useLocaleStore = createLocaleStore();
