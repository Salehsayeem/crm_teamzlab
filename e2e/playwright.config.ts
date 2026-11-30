import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  timeout: 120_000,
  use: { baseURL: "http://localhost:3000" },
  // Theme smoke (P3.1) boots the frontend dev server; golden paths (P3.5+) will
  // switch this to local compose.
  webServer: {
    command: "corepack pnpm --dir ../frontend dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
