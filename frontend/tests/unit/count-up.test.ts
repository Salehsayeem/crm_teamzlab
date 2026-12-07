import { describe, expect, it } from "vitest";
import {
  countUpStep,
  decimalToPaisa,
  decimalStringOfPaisa,
} from "@/components/motion/CountUp";

/**
 * CountUp pure frame math (review C1, fix round 1).
 *
 * WHAT THESE TESTS PROVE: the frame stepper always reaches the exact settle
 * (settled:true carries the EXACT target decimal; intermediate frames move
 * monotonically toward it over integer paisa, no float drift), and the
 * decimal<->paisa conversion is lossless — so a settled render is the exact
 * server string.
 *
 * LIMITS: the house vitest harness is node + renderToStaticMarkup — effects
 * never run, so a live browser frame loop cannot be asserted here. The freeze
 * itself is prevented STRUCTURALLY, not by this table: the effect deps are
 * [value] only (useMotionTokens/format identities ride refs — see
 * CountUp.tsx), so a per-frame setDisplay re-render cannot cancel + restart
 * the effect; the only re-trigger is a real value change.
 */

describe("decimal<->paisa — exact, lossless (money law)", () => {
  it("splits decimal strings into exact integer paisa and back", () => {
    const cases: Array<[string, number]> = [
      ["0", 0],
      ["0.00", 0],
      ["0.05", 5],
      ["0.1", 10],
      ["124999.45", 12499945],
      ["125000.55", 12500055],
      ["12345678.90", 1234567890],
      ["999999999999.99", 99999999999999], // NUMERIC(14,2) max — still exact
    ];
    for (const [input, expected] of cases) {
      expect(decimalToPaisa(input)).toBe(expected);
      // Lossless in BOTH directions: the paisa int round-trips to a canonical
      // 2-dp decimal string that re-splits to the same int.
      expect(decimalToPaisa(decimalStringOfPaisa(expected))).toBe(expected);
    }
    expect(decimalStringOfPaisa(12499945)).toBe("124999.45");
    expect(decimalStringOfPaisa(5)).toBe("0.05");
    expect(decimalStringOfPaisa(10)).toBe("0.10");
  });

  it("NaN on non-money shapes (caller settles on the raw string)", () => {
    for (const bad of ["abc", "1.234", "-5", "1e3", ""]) {
      expect(Number.isNaN(decimalToPaisa(bad))).toBe(true);
    }
  });
});

describe("countUpStep — settle is exact and monotone (freeze math)", () => {
  it("settles on the EXACT target once elapsed reaches the duration", () => {
    const cases: Array<[number, number, number, number, string, boolean]> = [
      // from, to, elapsedMs, durationMs, expected text, settled
      [0, 12499945, 300, 300, "124999.45", true],
      [0, 12499945, 301, 300, "124999.45", true],
      [0, 12499945, 0, 0, "124999.45", true], // zero duration -> immediate settle
      [12499945, 0, 300, 300, "0.00", true],
      [0, 1, 0, 300, "0.00", false], // first frame at elapsed 0
      [12499945, 12499945, 0, 300, "124999.45", false], // from==to mid-anim: text exact, not yet settled (effect guard settles first)
    ];
    for (const [from, to, elapsed, duration, expected, settled] of cases) {
      expect(countUpStep(from, to, elapsed, duration)).toEqual({
        text: expected,
        settled,
      });
    }
  });

  it("intermediate frames approach the target monotonically and never overshoot", () => {
    const FROM = 0;
    const TO = 12499945;
    const DURATION = 300;
    let lastPaisa = -1;
    for (let elapsed = 0; elapsed < DURATION; elapsed += 7) {
      const step = countUpStep(FROM, TO, elapsed, DURATION);
      expect(step.settled).toBe(false);
      const paisa = decimalToPaisa(step.text);
      expect(paisa).toBeGreaterThanOrEqual(lastPaisa); // monotone non-decreasing
      expect(paisa).toBeLessThanOrEqual(TO); // never overshoots the target
      lastPaisa = paisa;
    }
    // One frame past the end is the exact settle.
    expect(countUpStep(FROM, TO, DURATION, DURATION)).toEqual({
      text: "124999.45",
      settled: true,
    });
  });

  it("halfway frame is the midpoint (sanity of the interpolation)", () => {
    expect(countUpStep(0, 100, 150, 300)).toEqual({ text: "0.50", settled: false });
  });
});