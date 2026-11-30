"use client";

import { useEffect, useReducer } from "react";
import type { Easing } from "framer-motion";

/*
 * Motion token readers (03_UI_Spec §4). Durations and easings live in globals.css
 * (--dur-fast/--dur-base/--dur-slow, --ease-*) so the reduced-motion media query
 * collapses them to 1ms globally; framer-motion cannot take var() for transition
 * options, so the primitive layer resolves the vars instead of duplicating raw ms in TS.
 */
export type DurToken = "--dur-fast" | "--dur-base" | "--dur-slow";
export type EaseToken = "--ease-fast" | "--ease-base" | "--ease-slow" | "--ease-exit";

export interface MotionTokens {
  duration: (token: DurToken) => number;
  ease: (token: EaseToken) => Easing;
}

/** Pure resolver over a getPropertyValue fn — hook wraps computed style; tests wrap fixtures. */
export function readMotionTokens(get: (name: string) => string): MotionTokens {
  return {
    duration: (token) => {
      const raw = get(token).trim();
      const ms = raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000;
      return Number.isNaN(ms) ? 0 : ms / 1000;
    },
    ease: (token) => {
      const raw = get(token).trim();
      const cubic = raw.match(/^cubic-bezier\(([^)]+)\)$/);
      if (cubic) return cubic[1].split(",").map(Number) as [number, number, number, number];
      if (raw === "ease-out") return "easeOut";
      if (raw === "ease-in") return "easeIn";
      return "linear";
    },
  };
}

/** Resolves tokens from :root at render time; re-reads when prefers-reduced-motion flips. */
export function useMotionTokens(): MotionTokens {
  const rerender = useReducer((n: number) => n + 1, 0)[1];
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    mq.addEventListener("change", rerender);
    return () => mq.removeEventListener("change", rerender);
  }, [rerender]);
  // Read during render so the transition prop is correct before the first animation starts.
  const styles = typeof window === "undefined" ? null : getComputedStyle(document.documentElement);
  return readMotionTokens((name) => (styles ? styles.getPropertyValue(name) : ""));
}
