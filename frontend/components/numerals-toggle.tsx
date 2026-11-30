"use client";

import { useTranslations } from "next-intl";
import { useNumeralsStore } from "@/lib/numerals";
import { useFormatters } from "@/lib/use-formatters";

/**
 * FR-105 numerals toggle (Latin ⇄ Bengali digits). The visible sample is the
 * live preference rendered through the formatters — the one util that may
 * produce digits — so the button itself never hardcodes display digits.
 */
export default function NumeralsToggle() {
  const t = useTranslations("numerals");
  const toggle = useNumeralsStore((s) => s.toggle);
  const { number } = useFormatters();

  return (
    <button
      type="button"
      aria-label={t("toggle")}
      title={t("toggle")}
      onClick={toggle}
      className="grid h-11 w-11 place-items-center rounded-sm bg-surface-2 text-sm font-medium text-ink transition-colors duration-(--dur-fast) hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
    >
      {number("123")}
    </button>
  );
}
