"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useMotionTokens } from "./tokens";

/** §5: mobile bottom sheet — slides up 250ms cubic-bezier(0.2,0,0,1), exit 150ms ease-in, drag-to-dismiss. */
export function Sheet({
  open,
  onDismiss,
  children,
}: {
  open: boolean;
  onDismiss?: () => void;
  children: ReactNode;
}) {
  const t = useMotionTokens();
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          initial={{ y: "100%" }}
          animate={{
            y: 0,
            transition: { duration: t.duration("--dur-base"), ease: t.ease("--ease-base") },
          }}
          exit={{
            y: "100%",
            transition: { duration: t.duration("--dur-fast"), ease: t.ease("--ease-exit") },
          }}
          drag="y"
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.5 }}
          dragMomentum={false}
          onDragEnd={(_, info) => {
            if (info.offset.y > 80) onDismiss?.(); // dismiss past ~80px pull-down
          }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
