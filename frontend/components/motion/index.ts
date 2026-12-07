/*
 * The only allowed framer-motion surface (CLAUDE.md rule 5, 03_UI_Spec §4).
 * Screens import motion from here, never from "framer-motion" directly
 * (eslint no-restricted-imports fires elsewhere).
 */
export { AnimatePresence } from "framer-motion";
export { CountUp } from "./CountUp";
export { Fade } from "./Fade";
export { Press } from "./Press";
export { Sheet } from "./Sheet";
export { Shake } from "./Shake";
export {
  readMotionTokens,
  useMotionTokens,
  type DurToken,
  type EaseToken,
  type MotionTokens,
} from "./tokens";
