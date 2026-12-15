#!/usr/bin/env node
// Owner directive 2026-12-15: never block on an occupied port — probe the next
// free one when :3000/:8000 are held by foreign dev apps, then hand the ports
// to Playwright via env (playwright.config.ts baseURL/webServers, helpers.ts
// DEV_ORIGIN and the specs' E2E_API_URL all read them; defaults keep a bare
// `playwright test` working on a clean machine and in CI).
import net from "node:net";
import { spawnSync } from "node:child_process";

function findFreePort(start) {
  return new Promise((resolve, reject) => {
    let p = start;
    const tryNext = () => {
      if (p >= start + 20) return reject(new Error(`no free port in [${start}, ${start + 20})`));
      const srv = net.createServer();
      srv.once("error", () => { p += 1; tryNext(); });
      srv.once("listening", () => srv.close(() => resolve(p)));
      srv.listen(p); // wildcard bind — a 127.0.0.1 bind reports FREE on Windows even when a foreign app holds 0.0.0.0 (no SO_EXCLUSIVEADDRUSE)
    };
    tryNext();
  });
}

const fePort = await findFreePort(Number(process.env.PW_FE_BASE ?? 3000));
const bePort = await findFreePort(Number(process.env.PW_BE_BASE ?? 8000));
console.log(`[run-battery] frontend :${fePort}  backend :${bePort}`);
const env = {
  ...process.env,
  PW_FE_PORT: String(fePort),
  PW_BE_PORT: String(bePort),
  E2E_API_URL: `http://127.0.0.1:${bePort}`,
};
const res = spawnSync(`corepack pnpm exec playwright test ${process.argv.slice(2).join(" ")}`, {
  stdio: "inherit",
  shell: true,
  env,
});
process.exit(res.status ?? 1);
