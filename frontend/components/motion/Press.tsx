"use client";

import type { ComponentProps } from "react";
import { motion } from "framer-motion";
import { useMotionTokens } from "./tokens";

type PressProps = ComponentProps<typeof motion.button>;

/** §5 Button active state: press scales to 0.98 at 150ms ease-out (§4 --dur-fast). */
export function Press({ children, className, ...props }: PressProps) {
  const t = useMotionTokens();
  return (
    <motion.button
      whileTap={{ scale: 0.98 }}
      transition={{ duration: t.duration("--dur-fast"), ease: t.ease("--ease-fast") }}
      className={className}
      {...props}
    >
      {children}
    </motion.button>
  );
}
