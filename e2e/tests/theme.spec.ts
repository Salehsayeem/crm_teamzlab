import { expect, test, type Page } from "@playwright/test";

// bn is the SSR default (FR-105), so a fresh context renders Bengali labels.
// Pin the locale cookie (same persist envelope lib/locale.ts writes) to keep
// this theme test locale-independent and its locator meaningful.
async function pinLocaleEn(page: Page) {
  await page.context().addCookies([
    {
      name: "bikri-locale",
      value: encodeURIComponent(JSON.stringify({ state: { locale: "en" }, version: 0 })),
      url: `http://localhost:${process.env.PW_FE_PORT ?? "3000"}`,
    },
  ]);
}

// P3.1 visual smoke (03_UI_Spec §1): the .dark toggle flips the surface token
// and the choice survives a reload (zustand persist + pre-paint script).
test("theme toggle flips html.dark, the surface token, and persists", async ({
  page,
}) => {
  await pinLocaleEn(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const html = page.locator("html");
  const bodyBg = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await expect(html).not.toHaveClass(/dark/);
  const light = await bodyBg();

  // The dev server compiles on demand; retry the click in case it lands before
  // React hydration attaches the handler.
  const toggle = page.getByRole("button", { name: "Toggle theme" });
  await expect(async () => {
    await toggle.click();
    await expect(html).toHaveClass(/dark/, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  const dark = await bodyBg();
  expect(dark).not.toBe(light);

  await page.reload();
  await expect(html).toHaveClass(/dark/);
  expect(await bodyBg()).toBe(dark);
});
