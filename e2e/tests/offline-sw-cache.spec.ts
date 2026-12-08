import { expect, test, type Page } from "@playwright/test";
import { OFFLINE_ORIGIN, bearer, cacheScan, pinLocaleBn, pinLocaleEn, uniquePhone } from "./helpers";

// P4.6 SW-cache GET matrix (02_AppFlow §5 "GETs served from SW cache").
// Runs ONLY in the `offline` production-build project: the SW registers
// production-only (lib/sw-register.ts), so `next dev` never exercises it.
// Offline emulation covers the WORKER too — playwright.offline.config.ts sets
// PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1, without which
// context.setOffline(true) never reaches SW-initiated fetches.
test.skip(
  !!process.env.CI || !process.env.PW_P46,
  "P4.6 offline project only; CI is frontend-only (no backend, no production boot)",
);

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";
const TAG = "P46B";

/** Load /app/today online and wait until the SW is registered AND controlling,
 * then navigate once more UNDER the controlling worker — the FIRST load's
 * navigation response predates SW control (registration happens after load),
 * so a second navigation is what actually lands the route HTML in
 * SHELL_CACHE for the offline reloads below. */
async function loadWithSW(page: Page): Promise<void> {
  await pinLocaleEn(page, OFFLINE_ORIGIN);
  await page.goto("/app/today");
  await expect(page).toHaveURL(/\/app\/today$/);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 10_000 })
    .toBe(true);
  await page.goto("/app/contacts");
  await expect(page).toHaveURL(/\/app\/contacts$/);
  await page.goto("/app/today");
  await expect(page).toHaveURL(/\/app\/today$/);
}

test("B1: offline reload of a visited route renders from the SW — statics cache-first", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loadWithSW(page);
  await page.context().setOffline(true);
  await page.reload();
  // the page itself renders from the cached shell + cached API GETs
  await expect(page.getByRole("heading", { name: "Today", exact: true, level: 1 })).toBeVisible({
    timeout: 30_000,
  });

  // cache-first statics: every /_next/static resource served with zero transfer
  const statics = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((r) => r as PerformanceResourceTiming)
      .filter((r) => r.name.includes("/_next/static/"))
      .map((r) => ({ name: r.name, transferSize: r.transferSize })),
  );
  expect(statics.length).toBeGreaterThan(0);
  expect(statics.every((s) => s.transferSize === 0)).toBe(true);

  // and the buckets exist in Cache Storage
  const scan = await cacheScan(page);
  expect(scan.buckets.some((b) => b.name.startsWith("bikri-static") && b.urls.length > 0)).toBe(true);
  expect(scan.buckets.some((b) => b.name.startsWith("bikri-shell") && b.urls.length > 0)).toBe(true);
});

test("B2: offline navigation to an unvisited route renders the precached /offline fallback, locale-correct", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loadWithSW(page);
  await page.context().setOffline(true);
  // never visited in this context: the SW's network-first navigation fails and
  // falls through to the precached /offline response
  await page.goto("/app/settings/audit");
  await expect(page.getByRole("heading", { name: "You're offline", level: 1 })).toBeVisible({
    timeout: 30_000,
  });
});

test("B2bn: the same fallback is locale-correct in bn", async ({ page }) => {
  test.setTimeout(180_000);
  await pinLocaleBn(page, OFFLINE_ORIGIN);
  await page.goto("/app/today");
  await expect(page).toHaveURL(/\/app\/today$/);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 10_000 })
    .toBe(true);
  await page.context().setOffline(true);
  await page.goto("/app/settings/audit");
  await expect(page.getByRole("heading", { name: "আপনি অফলাইনে আছেন", level: 1 })).toBeVisible({
    timeout: 30_000,
  });
});

test("B3: offline contacts access — offline banner, honest fallback, never stale data", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loadWithSW(page);
  const auth = { Authorization: `Bearer ${await bearer(page)}` };
  const contact = await page.request.post(`${API}/api/v1/contacts`, {
    headers: auth,
    data: { name: `${TAG} b3 contact`, primary_phone: uniquePhone(), tags: [], custom: {} },
  });
  expect(contact.ok()).toBeTruthy();
  await page.goto("/app/contacts");
  await expect(page.getByText(`${TAG} b3 contact`)).toBeVisible(); // fresh from the network

  // TWO BOUNDARIES (verified live, disclosed in the tick note):
  // (1) In this boot the API is CROSS-ORIGIN (frontend :3001 / API :8000 — the
  //     committed topology) and sw.js passes cross-origin GETs through BY
  //     DESIGN (`url.origin !== self.location.origin` — the tenant-hygiene
  //     guard): API responses never enter Cache Storage, so the brief's
  //     "data renders from the cached API GET" premise is unreachable here —
  //     the app's honest offline behavior is what ships, and it is what is
  //     asserted (never stale data is the stronger hygiene claim).
  // (2) An offline (app)-route document load is unstable in next 15.1.3: the
  //     router's failed RSC fetches fall back to hard navigations that the SW
  //     answers from SHELL_CACHE — a same-URL reload loop (observed live),
  //     FLAGGED as a defect-class finding for the controller. Stable offline
  //     surfaces only: the in-place banner state and never-visited URLs.
  await page.context().setOffline(true);
  const banner = page.getByTestId("offline-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Offline — notes and tasks are saved");

  // opening a contacts URL offline (never-visited variant: the SW's navigation
  // cache matches exact URLs) lands the precached /offline fallback — the
  // honest state, and structurally free of any stale tenant rows
  await page.goto("/app/contacts?offline-probe=1");
  await expect(page.getByRole("heading", { name: "You're offline", level: 1 })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(`${TAG} b3 contact`)).toHaveCount(0);

  // and Cache Storage holds no API responses at all (nothing to serve stale)
  const scan = await cacheScan(page);
  expect(scan.buckets.flatMap((b) => b.urls).some((u) => u.includes("/api/v1/"))).toBe(false);
});

test("B4: auth/billing denylist — zero cache entries ever; offline billing errors honestly", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loadWithSW(page);
  // owner-only page (signup user is owner): three billing GETs go through the
  // SW's passthrough branch — they must NEVER touch Cache Storage
  await page.goto("/app/settings/billing");
  await expect(page.getByText("Pay online")).toBeVisible();
  const scan = await cacheScan(page);
  const urls = scan.buckets.flatMap((b) => b.urls);
  expect(urls.some((u) => u.includes("/api/v1/auth/"))).toBe(false);
  expect(urls.some((u) => u.includes("/api/v1/billing/"))).toBe(false);
  // positive control: the scan works — same-origin shell/static responses ARE
  // cached by the same worker
  expect(urls.some((u) => u.includes("/_next/static/"))).toBe(true);
  // and with the cross-origin API topology, NO API responses are cached at all
  expect(urls.some((u) => u.includes("/api/v1/"))).toBe(false);

  // offline billing: with ZERO billing GETs cached, no offline arrival at this
  // screen can ever serve stale data (structural). The honest error surface is
  // exercised in place (same offline-reload loop boundary as B3): the manual
  // invoice POST rejects and the mapped inline error renders.
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Create invoice" }).click();
  await expect(page.getByText("Something went wrong on our side. Try again.")).toBeVisible({
    timeout: 30_000,
  });
  const offlineScan = await cacheScan(page);
  const offlineUrls = offlineScan.buckets.flatMap((b) => b.urls);
  expect(offlineUrls.some((u) => u.includes("/api/v1/auth/") || u.includes("/api/v1/billing/"))).toBe(false);
});

// FE-FIX-5 live proof (P4.6 §6.3's defect-class finding, fixed in the product
// tree): /app/contacts is a URL-sync screen — on boot its effect
// router.replace()s the CURRENT URL (§6 round-trip). Offline, next 15.1.3's
// failed RSC fetch fell back to an MPA navigation (fetch-server-response.js
// catch -> string flightData -> mpaNavigation -> window.location.replace)
// that the SW answered from SHELL_CACHE, rebooting the page and re-firing
// the effect — a same-URL reload loop observed live across a full 30s
// window. This test was impossible pre-fix: the visited contacts URL is
// exactly what looped (B1's /app/today has no URL-sync effect and never
// looped). The anti-loop guard (lib/url-sync.ts) must keep the offline
// reboot at EXACTLY one navigation.
test("B5: offline reboot of a visited URL-sync screen is stable — no same-URL reload loop (FE-FIX-5)", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // boot counter in sessionStorage: incremented per document init, survives
  // same-tab reloads — the precise loop detector (framenavigated also fires
  // for same-document replaceState, which is not a reload)
  await page.addInitScript(() => {
    sessionStorage.setItem("b5boots", String(Number(sessionStorage.getItem("b5boots") ?? "0") + 1));
  });
  await pinLocaleEn(page, OFFLINE_ORIGIN);
  await page.goto("/app/today");
  await expect(page).toHaveURL(/\/app\/today$/);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 10_000 })
    .toBe(true);
  // the URL-sync screen itself, under the controlling worker — its HTML is
  // what lands in SHELL_CACHE for the offline reload below
  await page.goto("/app/contacts");
  await expect(page).toHaveURL(/\/app\/contacts$/);
  await page.evaluate(() => sessionStorage.setItem("b5boots", "0")); // count from the reload only

  await page.context().setOffline(true);
  const navLog: string[] = [];
  const onNavigate = (frame: { url(): string }): void => {
    navLog.push(frame.url());
  };
  page.on("framenavigated", onNavigate);
  await page.reload();
  // the cached shell renders the screen (data-plane errors are in-place and
  // irrelevant here — the toolbar is data-state independent)
  await expect(page.getByLabel("Search contacts")).toBeVisible({ timeout: 30_000 });
  // the old loop cycled in well under a second (SW-cached HTML); a 3s quiet
  // window is the stability claim
  await page.waitForTimeout(3_000);
  page.off("framenavigated", onNavigate);
  const boots = await page.evaluate(() => sessionStorage.getItem("b5boots"));
  expect(boots, `document boots in the offline window (navs seen: ${navLog.join(" | ") || "none"})`).toBe("1");
});
