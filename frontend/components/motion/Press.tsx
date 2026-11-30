"use client";

import type { ComponentProps, ReactNode } from "react";
import { motion, type MotionProps } from "framer-motion";
import { useMotionTokens } from "./tokens";

// Strip framer-motion's animation props (rule 5): Press exposes only children +
// HTML button attributes, so a screen cannot animate e.g. width through it.
// children is re-added because MotionProps declares it too.
type PressProps = Omit<ComponentProps<typeof motion.button>, keyof MotionProps> & {
  children: ReactNode;
};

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
