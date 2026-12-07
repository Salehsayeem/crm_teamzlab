"use client";

import { useEffect, useRef, useState } from "react";
import { useMotionTokens } from "./tokens";

/**
 * §4 count-up (02_AppFlow §3 payment contract): animates a decimal-STRING
 * value from the previous render's value to the new one over the motion
 * tokens, settling EXACTLY on the latest string. Money stays a string
 * end-to-end (CLAUDE.md rule 2): interpolation runs over integer paisa
 * (digit-split into an exact integer <=1e14, string ops only, no float), and
 * the settled render is always format(value) of the exact server string, so
 * the P4.3 paisa-exact duty holds. Reduced motion: skipped outright — the
 * final value shows immediately (non-negotiable).
 *
 * Freeze-proof wiring (review C1, fix round 1): useMotionTokens() returns a
 * NEW object with new function identities every render; a per-frame
 * setDisplay re-render used to cancel + restart the effect, whose guard then
 * early-returned (from === value) and stranded the display at an intermediate
 * frame. Both mutable hook identities now ride REFS; the effect deps are
 * [value] ONLY — the only re-trigger is a real value change, so the settle
 * path is structurally reachable.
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
  // Mutable hook identities ride refs (review C1): NEVER in the deps.
  const formatRef = useRef(format);
  formatRef.current = format;
  const tokensRef = useRef(t);
  tokensRef.current = t;

  useEffect(() => {
    const from = fromRef.current;
    if (from === value) return;
    fromRef.current = value;
    const fmt = formatRef.current;
    const settle = () => setDisplay(fmt(value));
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fromPaisa = decimalToPaisa(from);
    const toPaisa = decimalToPaisa(value);
    if (reduce || Number.isNaN(fromPaisa) || Number.isNaN(toPaisa) || fromPaisa === toPaisa) {
      settle();
      return;
    }
    const durationMs = tokensRef.current.duration("--dur-slow") * 1000;
    const start = performance.now();
    const tick = (now: number) => {
      const step = countUpStep(fromPaisa, toPaisa, now - start, durationMs);
      if (step.settled) {
        settle(); // final frame is ALWAYS format(serverString) — paisa-exact
        rafRef.current = null;
        return;
      }
      setDisplay(fmt(step.text));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
    // Freeze fix (review C1): [value] only — format/tokens ride refs above
    // (refs are dep-exempt; fmt is effect-local).
  }, [value]);

  return (
    <span aria-label={ariaLabel} aria-live="polite">
      {display}
    </span>
  );
}

const PAISA_RE = /^(\d+)(?:\.(\d{1,2}))?$/;

/** Decimal string -> exact integer paisa via string ops (no float parse). */
export function decimalToPaisa(d: string): number {
  const m = PAISA_RE.exec(d.trim());
  if (!m) return Number.NaN;
  return Number(m[1] + (m[2] ?? "").padEnd(2, "0"));
}

/** Exact integer paisa -> "0.00"-style decimal string (string ops only). */
export function decimalStringOfPaisa(paisa: number): string {
  const digits = String(Math.abs(paisa)).padStart(3, "0");
  return digits.slice(0, -2).replace(/^0+(?=\d)/, "") + "." + digits.slice(-2);
}

/**
 * Pure animation stepper (table-tested, review C1): returns the intermediate
 * decimal string, or settled:true whose contract is "render format(value) of
 * the EXACT target string". Static-markup harness limits: effects never run
 * under renderToStaticMarkup, so a real browser frame loop cannot be asserted
 * here — the freeze PREVENTION is structural ([value]-only deps), and this
 * stepper table proves the frame math itself reaches the exact settle.
 */
export function countUpStep(
  fromPaisa: number,
  toPaisa: number,
  elapsedMs: number,
  durationMs: number,
): { text: string; settled: boolean } {
  if (elapsedMs >= durationMs) {
    return { text: decimalStringOfPaisa(toPaisa), settled: true };
  }
  const p = Math.min(1, Math.max(0, elapsedMs) / Math.max(1, durationMs));
  const paisa = Math.round(fromPaisa + (toPaisa - fromPaisa) * p);
  return { text: decimalStringOfPaisa(paisa), settled: false };
}