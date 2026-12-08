import { expect, type Page } from "@playwright/test";

/** Pin the locale cookie (same persist envelope lib/locale.ts writes).
 * P4.6: origin parametrized — the offline (production-build) project serves
 * :3001, the committed dev project stays :3000. */
export async function pinLocaleEn(page: Page, origin = "http://localhost:3000") {
  await page.context().addCookies([
    {
      name: "bikri-locale",
      value: encodeURIComponent(JSON.stringify({ state: { locale: "en" }, version: 0 })),
      url: origin,
    },
  ]);
}

/** bn variant for the P4.6 locale-correctness runs (B2). */
export async function pinLocaleBn(page: Page, origin = "http://localhost:3001") {
  await page.context().addCookies([
    {
      name: "bikri-locale",
      value: encodeURIComponent(JSON.stringify({ state: { locale: "bn" }, version: 0 })),
      url: origin,
    },
  ]);
}

/** The offline (production-build) project's origin — playwright.offline.config.ts. */
export const OFFLINE_ORIGIN = "http://localhost:3001";

/** Random BD phone for signup fixtures (same shape the golden path generates). */
export function uniquePhone(): string {
  return `+8801${Math.floor(7 + Math.random() * 2)}${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;
}

/** Bearer from the session store — the same token the app's client injects. */
export async function bearer(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("bikri-session") ?? "null") as
      | { state?: { token?: string } }
      | null;
    return raw?.state?.token ?? "";
  });
  expect(token).not.toBe("");
  return token;
}

/** Parsed offline queue entries from localStorage (zustand persist envelope:
 * {"state":{"entries":[…]},"version":0} — lifted to the entries array). */
export async function queueSnapshot(page: Page): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(() => {
    const parsed = JSON.parse(
      localStorage.getItem("bikri-offline-queue") ?? '{"state":{"entries":[]},"version":0}',
    ) as { state?: { entries?: Array<Record<string, unknown>> } };
    return parsed.state?.entries ?? [];
  });
}

/** Cache Storage scan of this origin: bucket names + every request URL. */
export async function cacheScan(page: Page): Promise<{ buckets: Array<{ name: string; urls: string[] }> }> {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const buckets = [];
    for (const name of names) {
      const cache = await caches.open(name);
      const urls = (await cache.keys()).map((r) => r.url);
      buckets.push({ name, urls });
    }
    return { buckets };
  });
}

/**
 * Signup → OTP → wizard (language mandatory, steps 2–5 skipped) → the shell.
 * P4.6 shared version: phone + origin injectable (setup project on :3001, the
 * A7 second-workspace signup inline).
 */
export async function signupIntoShell(
  page: Page,
  opts: { phone?: string; origin?: string } = {},
): Promise<string> {
  const phone = opts.phone ?? uniquePhone();
  const origin = opts.origin ?? OFFLINE_ORIGIN;
  await pinLocaleEn(page, origin);
  await page.goto("/signup");
  await page.getByLabel("Phone (Bangladesh) or email").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/verify\?target=/);
  const code = await readOtpFromBackendLog(phone);
  await page.getByLabel("6-digit code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Verify & continue" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Skip for now" }).click();
  }
  await expect(page).toHaveURL(/\/app\/today$/, { timeout: 30000 });
  return phone;
}

/**
 * P4.6 shell load for a seeded storageState session: /app/today rendered —
 * reading the bearer AFTER a successful in-app call so a rotated access token
 * (401 silent refresh) is what the test picks up. `exact: true` keeps the
 * locator off the shell header's "Bikri · Today" mobile h1 (visible on the
 * Pixel-5 viewport). The two extra navigations land the route HTML in the SW's
 * SHELL_CACHE: the FIRST load's navigation predates SW control (registration
 * happens after load), so offline navigations to /app/today + /app/contacts
 * in the tests below must hit responses cached under a controlling worker.
 */
export async function loadTodayShell(page: Page, origin = OFFLINE_ORIGIN): Promise<void> {
  await pinLocaleEn(page, origin);
  await page.goto("/app/contacts");
  await expect(page).toHaveURL(/\/app\/contacts$/);
  await page.goto("/app/today");
  await expect(page).toHaveURL(/\/app\/today$/);
  // The list has settled: either a task card/section or the empty state.
  await expect(page.getByRole("heading", { name: "Today", exact: true, level: 1 })).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Poll the backend log for the DevConsoleSmsProvider OTP line
 * ("SMS to <target>: <code>") — the only dev-retrievable OTP surface
 * (there is no dev_code echo in the API, by design).
 */
export async function readOtpFromBackendLog(
  target: string,
  logPath = ".backend.log",
): Promise<string> {
  const { readFileSync } = await import("node:fs");
  const deadline = Date.now() + 20_000;
  const re = new RegExp("SMS to " + target.replace("+", "[+]") + ": ([0-9]{6})", "g");
  while (Date.now() < deadline) {
    try {
      const log = readFileSync(logPath, "utf-8");
      const matches = [...log.matchAll(re)];
      if (matches.length > 0) return matches[matches.length - 1][1];
    } catch {
      // log file may not exist until the first write — retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`OTP for ${target} not found in ${logPath} within 20s`);
}
