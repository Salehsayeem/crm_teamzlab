import { defineConfig } from "@playwright/test";

const backendLog = ".backend.log";

// CI runs the e2e job frontend-only (ruling: no backend/DB provisioning in CI
// — ledgered for P4 hardening): the backend webServer needs backend/.venv +
// gitignored backend/.env and a Windows selector loop, none of which exist on
// the ubuntu runner; the auth spec skips accordingly (CI=true set by Actions).
const withBackend = !process.env.CI;

export default defineConfig({
  testDir: "tests",
  timeout: 120_000,
  use: { baseURL: "http://localhost:3000" },
  // P3.5 auth golden path needs the real API (OTP request/verify + refresh
  // cookie) and the frontend dev server. The backend wrapper redirects its
  // output into .backend.log because DevConsoleSmsProvider only prints the
  // OTP there (no dev_code echo in the API, by design).
  webServer: [
    ...(withBackend
      ? [
          {
            command: `..\\backend\\.venv\\Scripts\\python.exe backend-server.py > ${backendLog} 2>&1`,
            url: "http://127.0.0.1:8000/healthz",
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
          },
        ]
      : []),
    {
      command: "corepack pnpm --dir ../frontend dev",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
});
