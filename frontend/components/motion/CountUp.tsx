"use client";

import { useEffect, useRef, useState } from "react";
import { useMotionTokens } from "./tokens";

/**
 * §4 count-up (02_AppFlow §3 payment contract): animates a decimal-STRING
 * value from the previous render's value to the new one over the motion
 * tokens, settling EXACTLY on the latest string. Money stays a string
 * end-to-end (CLAUDE.md Conventions/Money law): interpolation runs over
 * integer paisa (digit-split into an exact integer <=1e14 via string ops,
 * never parseFloat/Number on the money string), and the settled render is
 * always format(value) of the exact server string, so the P4.3 paisa-exact
 * duty holds. Reduced motion: skipped outright — the final value shows
 * immediately (non-negotiable).
 */
export function CountUp({
  value,
  format,
  "aria-label": ariaLabel,
}: {
  value: string;
  format: (decimalString: string) => string;
  "aria-label"?: string;
}) {
  const t = useMotionTokens();
  const [display, setDisplay] = useState(() => format(value));
  const fromRef = useRef(value);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    fromRef.current = value;
    if (from === value) return;
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const settle = () => {
      setDisplay(format(value));
    };
    if (reduce) {
      settle();
      return;
    }
    const fromPaisa = decimalToPaisa(from);
    if (Number.isNaN(fromPaisa)) {
      settle();
      return;
    }
    const toPaisa = decimalToPaisa(value);
    if (Number.isNaN(toPaisa) || fromPaisa === toPaisa) {
      settle();
      return;
    }
    const durationMs = t.duration("--dur-slow") * 1000;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / Math.max(1, durationMs));
      if (p < 1) {
        const paisa = Math.round(fromPaisa + (toPaisa - fromPaisa) * p);
        setDisplay(format(decimalStringOfPaisa(paisa)));
        rafRef.current = requestAnimationFrame(tick);
      } else {
        settle();
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [value, format, t]);

  return (
    <span aria-label={ariaLabel} aria-live="polite">
      {display}
    </span>
  );
}

const PAISA_RE = /^(\d+)(?:\.(\d{1,2}))?$/;

/** Decimal string -> exact integer paisa via string ops (no float parse). */
function decimalToPaisa(d: string): number {
  const m = PAISA_RE.exec(d.trim());
  if (!m) return Number.NaN;
  return Number(m[1] + (m[2] ?? "").padEnd(2, "0"));
}

/** Exact integer paisa -> "0.00"-style decimal string (string ops only). */
function decimalStringOfPaisa(paisa: number): string {
  const digits = String(Math.abs(paisa)).padStart(3, "0");
  return digits.slice(0, -2).replace(/^0+(?=\d)/, "") + "." + digits.slice(-2);
}
