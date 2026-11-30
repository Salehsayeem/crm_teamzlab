import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({
  baseDirectory: import.meta.dirname,
});

const eslintConfig = [
  {
    ignores: [".next/**", "node_modules/**"],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    // CLAUDE.md rule 5 / 03_UI_Spec §4: only components/motion imports framer-motion.
    files: ["**/*.{js,cjs,mjs,ts,cts,mts,jsx,tsx}"],
    ignores: ["components/motion/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "framer-motion",
              message: "Animate only via components/motion primitives (03_UI_Spec §4).",
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
