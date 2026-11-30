"use client";

import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { useMotionTokens } from "./tokens";

/**
 * §5 error presentation: horizontal shake for a rejected input (OTP
 * mismatch). Transform-only; re-trigger by changing the `shakeKey` prop.
 * Reduced motion collapses the duration to 1ms via the global token.
 */
export function Shake({
  children,
  shakeKey,
}: {
  children: ReactNode;
  shakeKey: number | string;
}) {
  const t = useMotionTokens();
  return (
    <motion.div
      key={shakeKey}
      initial={{ x: 0 }}
      animate={{ x: [0, -8, 8, -6, 6, -2, 0] }}
      transition={{ duration: t.duration("--dur-base"), ease: t.ease("--ease-base") }}
    >
      {children}
    </motion.div>
  );
}
