import { defineConfig } from "@playwright/test";

const backendLog = ".backend.log";

// CI runs the e2e job frontend-only (ruling: no backend/DB provisioning in CI
// — ledgered for P4 hardening): the backend webServer needs backend/.venv +
// gitignored backend/.env and a Windows selector loop, none of which exist on
// the ubuntu runner; the auth spec skips accordingly (CI=true set by Actions).
const withBackend = !process.env.CI;

// Ports come from run-battery.mjs (owner directive 2026-12-15: boot on the
// next FREE port when :3000/:8000 are held by foreign dev apps). Defaults
// keep a bare `playwright test` and CI working unchanged.
const fePort = process.env.PW_FE_PORT ?? "3000";
const bePort = process.env.PW_BE_PORT ?? "8000";
const feOrigin = `http://localhost:${fePort}`;
const beOrigin = `http://127.0.0.1:${bePort}`;

export default defineConfig({
  testDir: "tests",
  timeout: 120_000,
  use: { baseURL: feOrigin },
  // P3.5 auth golden path needs the real API (OTP request/verify + refresh
  // cookie) and the frontend dev server. The backend wrapper redirects its
  // output into .backend.log because DevConsoleSmsProvider only prints the
  // OTP there (no dev_code echo in the API, by design).
  webServer: [
    ...(withBackend
      ? [
          {
            command: `..\\backend\\.venv\\Scripts\\python.exe backend-server.py > ${backendLog} 2>&1`,
            url: `${beOrigin}/healthz`,
            reuseExistingServer: false, // boot OUR server or fail loudly: a foreign app answering must never be adopted (K1 wrong-app timeout); fresh boot is the FE-FIX-5 limiter contract
            timeout: 120_000,
            env: {
              BACKEND_PORT: bePort,
              // picked origin may differ from .env's :3000 — widen for this boot only
              CORS_ALLOW_ORIGINS: JSON.stringify([
                feOrigin,
                "http://localhost:3000",
                "http://localhost:3001",
              ]),
            },
          },
        ]
      : []),
    {
      command: "corepack pnpm --dir ../frontend dev",
      url: feOrigin,
      reuseExistingServer: false, // boot OUR server or fail loudly: a foreign app answering must never be adopted (K1 wrong-app timeout); fresh boot is the FE-FIX-5 limiter contract
      timeout: 180_000,
      env: {
        PORT: fePort,
        // the browser calls the API from the page — shift-aware base
        ...(withBackend ? { NEXT_PUBLIC_API_URL: beOrigin } : {}),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
