import path from "node:path";
import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";
import config from "@/eslint.config.mjs";

// Proves the P3.2 lint gate: framer-motion imports fail lint everywhere except
// components/motion (CLAUDE.md rule 5, 03_UI_Spec §4).
const eslint = new ESLint({
  cwd: path.resolve(import.meta.dirname, "../.."),
  overrideConfigFile: true, // flat config is supplied below, not from disk
  overrideConfig: config,
});

describe("no-direct-framer-motion lint rule", () => {
  it("errors when a component imports framer-motion directly", async () => {
    const [result] = await eslint.lintText(
      'import { motion } from "framer-motion";\nexport default () => null;\n',
      { filePath: "app/page.tsx" },
    );
    expect(
      result.messages.some(
        (m) => m.ruleId === "no-restricted-imports" && /framer-motion/.test(m.message),
      ),
    ).toBe(true);
  });

  it("allows framer-motion inside components/motion", async () => {
    const [result] = await eslint.lintText(
      'import { motion } from "framer-motion";\nexport default () => null;\n',
      { filePath: "components/motion/Fade.tsx" },
    );
    expect(result.messages.some((m) => m.ruleId === "no-restricted-imports")).toBe(false);
  });
});
