import type { Page } from "@playwright/test";

/** Pin the locale cookie (same persist envelope lib/locale.ts writes). */
export async function pinLocaleEn(page: Page) {
  await page.context().addCookies([
    {
      name: "bikri-locale",
      value: encodeURIComponent(JSON.stringify({ state: { locale: "en" }, version: 0 })),
      url: "http://localhost:3000",
    },
  ]);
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
