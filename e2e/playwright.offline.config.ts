import { defineConfig } from "@playwright/test";

// P4.6 offline project — DERIVED config (task-p4.6-brief.md §Harness decision);
// the committed playwright.config.ts is untouched and keeps the dev-project
// behavior. This config runs the P4.6 scenarios (offline-queue matrix,
// offline-sw-cache, lcp-budget) against the PRODUCTION build, because:
//   - the SW registers production-only (lib/sw-register.ts; `next dev` never
//     registers it), and the SW-cache matrix needs a controlling worker;
//   - realistic LCP numbers need the optimized build.
//
// Boot model (P4.3 §U3 / P4.1-wave2 §2 Windows recipe): backend native boot via
// backend-server.py (BACKEND_PORT default 8000, OTP lines captured into
// .backend.log), frontend `next start` on :3001 — :3000 stays
// the dev project's port (an unrelated app may hold it on dev machines).
// CORS is widened for :3001 in THIS derived boot env only (backend/.env
// untouched). Verify ports are free before booting; kill orphans after.
//
// FE-FIX-5 fix round 1 (controller ruling): the canonical entry is
// `pnpm --dir e2e run test:offline`, which builds the frontend ONCE and then
// runs the offline project as SEQUENTIAL invocations, each with a FRESH
// backend boot — T5's per-user 60/min and the OTP 5/min/IP windows are
// in-memory and reset per boot, and the chatty suite saturates a single
// window mid-run (see task-fefix5-report.md §7). This config's frontend
// webServer is therefore start-only: the build is owned by the npm script.
// A direct `playwright test -c playwright.offline.config.ts` still works
// against a prior build (next start fails fast without one).
//
// Projects: `p46-setup` signs ONE user up (OTP limiter budget: 2 of the
// 5/min/IP hits) and saves the storageState; `offline` depends on it and runs
// every scenario against that seeded session — P4.2/P4.3's multi-boot limiter
// split, folded into a dependency project instead of separate invocations.
//
// CI: this whole config is local-only (the e2e CI job is frontend-only —
// standing P4-hardening ruling); the specs skip when CI is set.
process.env.PW_P46 = "1";
// Give service workers Playwright network emulation (setOffline / route).
// Without it context.setOffline(true) never reaches SW-initiated fetches and
// the flight-mode GET matrix cannot run against a controlling worker
// (playwright-core chromium/crServiceWorker.js gates the network manager on
// this env). Read at SW-attach time, so setting it here (before any worker
// spawns) is sufficient.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";

const backendLog = ".backend.log";
const withBackend = !process.env.CI;

export default defineConfig({
  testDir: "tests",
  timeout: 120_000,
  workers: 1,
  fullyParallel: false,
  use: { baseURL: "http://localhost:3001", trace: "off" },
  projects: [
    {
      name: "p46-setup",
      testMatch: /p46-session\.setup\.spec\.ts/,
      // one retry: on a cold boot the FIRST auth POST can race the just-healthy
      // stack (observed once live: preflight 200, SMS sent, client fetch
      // aborted) — a warm rerun passes; this keeps fresh-machine runs green
      retries: 1,
    },
    {
      name: "offline",
      testMatch: /(offline-queue|offline-sw-cache|lcp-budget)\.spec\.ts/,
      dependencies: ["p46-setup"],
      use: { storageState: "test-results/p46-state.json" },
    },
  ],
  webServer: [
    ...(withBackend
      ? [
          {
            command: `..\\backend\\.venv\\Scripts\\python.exe backend-server.py > ${backendLog} 2>&1`,
            url: "http://127.0.0.1:8000/healthz",
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
            env: {
              CORS_ALLOW_ORIGINS: '["http://localhost:3001","http://localhost:3000"]',
            },
          },
        ]
      : []),
    ...(withBackend
      ? [
          {
            command: "corepack pnpm --dir ../frontend start",
            url: "http://localhost:3001",
            reuseExistingServer: !process.env.CI,
            timeout: 600_000,
            env: { PORT: "3001", NEXT_TELEMETRY_DISABLED: "1" },
          },
        ]
      : []),
  ],
});
