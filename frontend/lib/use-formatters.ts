"use client";

import { useMemo } from "react";
import { useLocale } from "next-intl";
import { formatMoney, formatNumber, type Locale, type NumericInput } from "@/lib/format";
import { resolveNumerals, useNumeralsStore } from "@/lib/numerals";

/**
 * Binds the P3.3 formatters (lib/format.ts contract: { locale, numerals }) to
 * the live locale + FR-105 numerals preference. Screens consume this instead of
 * passing options themselves, so no component hardcodes digits.
 */
export function useFormatters() {
  const locale = useLocale() as Locale;
  const stored = useNumeralsStore((s) => s.numerals);

  return useMemo(() => {
    const numerals = resolveNumerals(stored, locale);
    return {
      /** The bound {locale, numerals} — for pure-model helpers that take opts. */
      opts: { locale, numerals },
      money: (value: NumericInput) => formatMoney(value, { locale, numerals }),
      number: (value: NumericInput) => formatNumber(value, { locale, numerals }),
    };
  }, [locale, stored]);
}
