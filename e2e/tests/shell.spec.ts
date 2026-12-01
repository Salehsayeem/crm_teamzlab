import { expect, test, type Page } from "@playwright/test";
import { pinLocaleEn, readOtpFromBackendLog } from "./helpers";

// The shell golden path needs the real backend, which CI does not provision
// (frontend-only e2e job; ledgered for P4 hardening) — same guard as
// auth-signup.
test.skip(process.env.CI, "shell e2e needs the local backend (not provisioned in CI)");

// Unique number per run: the OTP cooldown is 60s per target (config.py).
const phone = `+8801 7${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`.replace(
  / /g,
  "",
);

/** Signup → OTP → wizard (language mandatory, steps 2–5 skipped) → the shell. */
async function signupIntoShell(page: Page): Promise<void> {
  await pinLocaleEn(page);
  await page.goto("/signup");
  await page.getByLabel("Phone (Bangladesh) or email").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/verify\?target=/);
  const code = await readOtpFromBackendLog(phone);
  await page.getByLabel("6-digit code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Verify & continue" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  // FR-1001: language mandatory, steps 2–5 skippable. The last step's left
  // "Skip for now" button is finish(): it finalizes owner_onboarded and
  // routes into the P3.7 shell.
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Skip for now" }).click();
  }
  await expect(page).toHaveURL(/\/app\/today$/);
}

test("shell smoke: rail, collapse, bottom tabs, More sheet, offline banner", async ({
  page,
}) => {
  await signupIntoShell(page);
  await expect(page).toHaveURL(/\/app\/today$/);

  await test.step("desktop rail: seven owner entries, collapse 268<->76", async () => {
    const rail = page.locator("aside");
    await expect(rail).toBeVisible();
    for (const name of ["Today", "Pipeline", "Contacts", "Inbox", "Dues", "Reports", "Settings"]) {
      await expect(rail.getByRole("link", { name, exact: true })).toBeVisible();
    }
    const width = () => rail.evaluate((el) => el.getBoundingClientRect().width);
    expect(await width()).toBe(268);
    // do-not #4: the collapse toggle really collapses (and labels hide,
    // names survive via the title attribute).
    await page.getByRole("button", { name: "Collapse menu" }).click();
    expect(await width()).toBe(76);
    await expect(rail.getByRole("link", { name: "Today", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Expand menu" }).click();
    expect(await width()).toBe(268);
    // active nav item = brand-soft pill on the current section (§7)
    await expect(rail.getByRole("link", { name: "Today", exact: true })).toHaveClass(
      /bg-brand-soft/,
    );
  });

  await test.step("mobile: five tab slots, More sheet opens and closes", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "More" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Today", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "More" }).click();
    // The Sheet primitive's dialog wrapper is unpositioned (hosts place their
    // panels fixed inside it), so visibility is asserted on the panel.
    const sheet = page.getByRole("dialog");
    const panel = sheet.locator("section");
    await expect(panel).toBeVisible();
    for (const name of ["Dues", "Reports", "Settings"]) {
      await expect(panel.getByRole("link", { name, exact: true })).toBeVisible();
    }
    // §5 sheet duties: Esc closes; backdrop click closes (non-destructive).
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.getByRole("button", { name: "More" }).click();
    await expect(panel).toBeVisible();
    await page.mouse.click(20, 120);
    await expect(sheet).toHaveCount(0);
  });

  await test.step("offline banner: presence-only on the browser signal", async () => {
    await page.context().setOffline(true);
    await expect(page.getByRole("status")).toContainText("Offline");
    await page.context().setOffline(false);
    await expect(page.getByRole("status")).toHaveCount(0);
  });
});

test("unauthenticated /app/* redirects to /login with next preserved", async ({ page }) => {
  await pinLocaleEn(page);
  await page.goto("/app/today");
  await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Ftoday$/);
  // no redirect loop: the login screen stays interactive
  await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
});
