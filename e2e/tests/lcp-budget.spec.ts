import { expect, test, devices } from "@playwright/test";
import { OFFLINE_ORIGIN, bearer, pinLocaleEn, uniquePhone } from "./helpers";

// P4.6 C1 — the 3G-throttled LCP budget gate (04_TRD §5 "app LCP < 2.5s
// mid-range Android/3G"; SRS NFR-01 names the profile: 3G Fast = 150ms RTT /
// 1.6Mbps down / 750Kbps up). Measured with raw CDP (Network.emulateNetworkConditions
// + Emulation.setCPUThrottlingRate) + PerformanceObserver — NO Lighthouse
// dependency (brief §LCP method; zero new deps). A miss is a FAILED GATE:
// the delta + heaviest element are reported, the budget is never loosened.
//
// Determinism: the context blocks the service worker (`serviceWorkers: "block"`).
// On a first load the worker is not yet controlling anyway (registration is
// post-hydration), so blocking it only removes an activation race — the
// measurement stays a cold first-load LCP with every request on the throttled
// page session.
test.skip(
  !!process.env.CI || !process.env.PW_P46,
  "P4.6 offline project only; CI is frontend-only (no backend, no production boot)",
);

test.use({ ...devices["Pixel 5"], serviceWorkers: "block" });

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";
const TAG = "P46C";

test("C1: dashboard /app LCP < 2500ms (3G Fast + 4x CPU, Pixel 5 descriptor)", async ({ page }) => {
  test.setTimeout(180_000);

  // the seeding needs a loaded page (bearer comes from the session store, and
  // a rotated access token only lands there after an in-app call). This
  // navigation is UNTHROTTLED and separate — the measured document below is
  // the /app load, whose performance entries start fresh.
  await pinLocaleEn(page, OFFLINE_ORIGIN);
  await page.goto("/app/today");
  await expect(page.getByRole("heading", { name: "Today", exact: true, level: 1 })).toBeVisible({
    timeout: 30_000,
  });

  // representative payload: sample pipeline + deals + contacts + dues so the
  // dashboard renders the 4 KPI tiles + the funnel (not the empty state).
  // The sample-pipeline call is idempotent-in-practice: 200 on first create,
  // 409-conflict is tolerated when this workspace already has one (reruns).
  const auth = { Authorization: `Bearer ${await bearer(page)}` };
  await page.request.post(`${API}/api/v1/pipelines/sample`, { headers: auth });
  const pipelines = await page.request.get(`${API}/api/v1/pipelines`, { headers: auth });
  const stageId = ((await pipelines.json()).data as Array<{ stages: Array<{ id: string }> }>)[0]
    .stages[0].id as string;
  const pipelineId = ((await pipelines.json()).data as Array<{ id: string }>)[0].id as string;
  for (let i = 0; i < 3; i++) {
    const contact = await page.request.post(`${API}/api/v1/contacts`, {
      headers: auth,
      data: { name: `${TAG} contact ${i + 1}`, primary_phone: uniquePhone(), tags: [], custom: {} },
    });
    expect(contact.ok()).toBeTruthy();
    const contactId = (await contact.json()).data.id as string;
    const deal = await page.request.post(`${API}/api/v1/deals`, {
      headers: auth,
      data: {
        title: `${TAG} deal ${i + 1}`,
        value: `${100000 + i * 5000}.00`,
        pipeline_id: pipelineId,
        stage_id: stageId,
        contact_id: contactId,
      },
    });
    expect(deal.ok()).toBeTruthy();
    const dues = await page.request.post(`${API}/api/v1/dues`, {
      headers: auth,
      data: { contact_id: contactId, title: `${TAG} khata ${i + 1}`, total: `${5000 + i * 500}.00` },
    });
    expect(dues.ok()).toBeTruthy();
  }

  // throttle BEFORE navigation: 3G Fast + 4x CPU (mid-range Android class)
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });

  await page.goto("/app");

  // the dashboard payload painted (tiles render from the aggregate endpoint)
  await expect(page.getByText("Pipeline value")).toBeVisible({ timeout: 60_000 });
  // settle: LCP candidates stop arriving shortly after the last content paint
  await page.waitForTimeout(2_000);

  const lcp = await page.evaluate(
    () =>
      new Promise<{ ms: number; tag: string; id: string; url: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no LCP entry within 10s")), 10_000);
        try {
          const po = new PerformanceObserver((list) => {
            const entries = list.getEntries() as LargestContentfulPaint[];
            const last = entries[entries.length - 1];
            clearTimeout(timer);
            resolve({
              ms: Math.round(last.startTime),
              tag: last.element?.tagName.toLowerCase() ?? "unknown",
              id: last.id ?? "",
              url: last.url || "",
            });
          });
          po.observe({ type: "largest-contentful-paint", buffered: true } as PerformanceObserverInit);
        } catch (err) {
          clearTimeout(timer);
          reject(err as Error);
        }
      }),
  );

  // the gate: budget from 04_TRD §5 / SRS NFR-01 — never loosened
  console.log(
    `[P4.6 C1] LCP=${lcp.ms}ms (budget 2500ms) heaviest=${lcp.tag}#${lcp.id} ${lcp.url} ` +
      `profile=3G Fast 150ms/1.6Mbps-down/750Kbps-up CPU=4x device=Pixel5 build=production`,
  );
  expect(lcp.ms).toBeLessThan(2500);
});
