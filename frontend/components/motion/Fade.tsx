"use client";

import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { useMotionTokens } from "./tokens";

/** §4: opacity fade-in at 250ms cubic-bezier(0.2,0,0,1); exit 150ms ease-in. */
export function Fade({ children }: { children: ReactNode }) {
  const t = useMotionTokens();
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{
        opacity: 1,
        transition: { duration: t.duration("--dur-base"), ease: t.ease("--ease-base") },
      }}
      exit={{
        opacity: 0,
        transition: { duration: t.duration("--dur-fast"), ease: t.ease("--ease-exit") },
      }}
    >
      {children}
    </motion.div>
  );
}
