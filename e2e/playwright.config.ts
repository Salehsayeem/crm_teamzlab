import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  // No webServer yet: golden paths (P3.5+) will boot the app against local compose.
});
