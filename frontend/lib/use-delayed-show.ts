"use client";

import { useEffect, useState } from "react";

/** SRS §4.4: skeletons appear only if a fetch exceeds 300ms. */
const SKELETON_DELAY_MS = 300;

/** True only after `active` has held for `delayMs`; resets when active drops. */
export function useDelayedShow(
  active: boolean,
  delayMs: number = SKELETON_DELAY_MS,
): boolean {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!active) {
      setShow(false);
      return;
    }
    const id = setTimeout(() => setShow(true), delayMs);
    return () => clearTimeout(id);
  }, [active, delayMs]);
  return show;
}
