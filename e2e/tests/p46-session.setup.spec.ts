import { expect, test } from "@playwright/test";
import { OFFLINE_ORIGIN, pinLocaleEn, readOtpFromBackendLog, uniquePhone } from "./helpers";

// Provisioning project for the P4.6 offline config: signs ONE user up (the
// OTP limiter is 5/min/IP, in-memory — one hit per boot) and saves the
// storageState the `offline` project consumes. Runs only in that project
// (testMatch) — the PW_P46 guard below is belt-and-braces for the dev config,
// whose testDir glob also picks this file up.
test.skip(!process.env.PW_P46, "P4.6 setup project only (playwright.offline.config.ts)");

const phone = uniquePhone();

test("p46 setup: signup → OTP → onboarding → seeded storageState for the offline project", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await pinLocaleEn(page, OFFLINE_ORIGIN);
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

  // Session + locale survive into the `offline` project's contexts.
  await page.context().storageState({ path: "test-results/p46-state.json" });
});
