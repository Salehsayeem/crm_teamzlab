import { expect, test } from "@playwright/test";
import { getGateSession } from "./helpers";

/**
 * P4.7 reduced-motion snapshot (D4): behavioral evidence, not pixel diffs
 * (FLAG F2 ruling). R1 computed token durations under
 * `prefers-reduced-motion: reduce`; R2 CountUp jumps to final (positive
 * control without reduce); R3 sheet/drop settles within one frame under
 * reduce; R5 the recorded snapshot table (attached + printed for the report).
 * R4 (static motion-property scan) lives in frontend/scripts/gate-scan.mjs.
 */
test.skip(process.env.CI, "reduced-motion needs the local backend (not provisioned in CI)");

test.describe.configure({ mode: "serial" });

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

/** Read the three motion tokens off :root, in ms (float). */
async function tokens(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const ms = (v: string) => (parseFloat(v) || 0) * (v.trim().endsWith("ms") ? 1 : 1000);
    return {
      fast: ms(cs.getPropertyValue("--dur-fast")),
      base: ms(cs.getPropertyValue("--dur-base")),
      slow: ms(cs.getPropertyValue("--dur-slow")),
    };
  });
}

test("R1: reduced motion collapses --dur-fast/base/slow to 1ms globally", async ({ page }) => {
  await getGateSession(page, "rm");
  const rows: Array<{ route: string; fast: string; base: string; slow: string }> = [];
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const route of ["/app", "/app/contacts", "/login"]) {
    await page.goto(route, { timeout: 90_000 });
    await page.waitForLoadState("load");
    await page.waitForTimeout(1_000);
    const t = await tokens(page);
    expect(t.fast, `${route} --dur-fast`).toBeLessThanOrEqual(1);
    expect(t.base, `${route} --dur-base`).toBeLessThanOrEqual(1);
    expect(t.slow, `${route} --dur-slow`).toBeLessThanOrEqual(1);
    rows.push({ route, fast: t.fast + "ms", base: t.base + "ms", slow: t.slow + "ms" });
  }
  // Positive control: the same tokens WITHOUT reduce are the spec values.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/app", { timeout: 90_000 });
  await page.waitForLoadState("load");
  await page.waitForTimeout(1_000);
  const t = await tokens(page);
  expect(t.fast).toBe(150);
  expect(t.base).toBe(250);
  expect(t.slow).toBe(300);
  rows.push({ route: "/app (no-preference control)", fast: t.fast + "ms", base: t.base + "ms", slow: t.slow + "ms" });
  await test.info().attach("R1-durations", { body: JSON.stringify(rows, null, 1), contentType: "application/json" });
  console.log("R1 snapshot:", JSON.stringify(rows));
});

test("R2: CountUp jumps to final under reduce; animates a real refetch without", async ({ page, request }) => {
  const token = await getGateSession(page, "rm");
  const auth = { Authorization: `Bearer ${token}` };
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await request.post(`${API}${path}`, { headers: auth, data: body });
    expect(res.status(), `${path} -> ${res.status()}`).toBe(200);
    return ((await res.json()) as { data: T }).data;
  };

  // CountUp animates ONLY on a value change of a MOUNTED component (fresh
  // mounts start at final — CountUp.tsx useState initializer). The one real
  // user flow that changes a mounted CountUp's value is the dues payment:
  // save -> invalidateQueries -> statement refetch -> balance CountUp animates
  // the save transition (statement-view.tsx). So the behavioral probe drives a
  // real payment and samples the balance text per animation frame.
  const balance = page.locator("span[aria-label='Balance']");
  const observeBalance = (ms: number) =>
    page.evaluate(
      (dur) =>
        new Promise<string[]>((resolve) => {
          const node = document.querySelector("span[aria-label='Balance']");
          if (!node) return resolve([]);
          const seen: string[] = [];
          const t0 = performance.now();
          const step = () => {
            const v = node.textContent ?? "";
            if (!seen.includes(v)) seen.push(v);
            requestAnimationFrame(() => {
              if (performance.now() - t0 > dur) resolve(seen);
              else step();
            });
          };
          step();
        }),
      ms,
    );
  const pay = async (amount: string) => {
    const form = page.getByRole("form", { name: "Add payment" });
    await form.getByLabel("Amount").fill(amount);
    await page.keyboard.press("Enter");
  };

  const contact = await post<{ id: string }>("/api/v1/contacts", { name: "P47 RM Payer" });
  const dues = await post<{ id: string }>("/api/v1/dues", {
    contact_id: contact.id,
    title: "P47 RM dues",
    total: "1000.00",
    due_date: "2027-03-01",
  });

  await page.goto(`/app/dues/${dues.id}`, { timeout: 90_000 });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
  await expect(balance).toContainText("1,000.00", { timeout: 30_000 });

  // REDUCED: pay 400 -> balance must JUMP 1,000 -> 600 with no intermediates.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reducedObs = observeBalance(2_500);
  await pay("400.00");
  const reducedStates = await reducedObs;
  expect(
    reducedStates.length,
    "reduced: at most start+final states (jump, no tween)",
  ).toBeLessThanOrEqual(2);
  expect(reducedStates.at(-1), "reduced run settles on the new balance").toContain("600.00");

  // Positive control (no reduce): same flow animates intermediates.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.reload({ timeout: 90_000 });
  await expect(balance).toContainText("600.00", { timeout: 30_000 });
  const controlObs = observeBalance(2_500);
  await pay("100.00");
  const controlStates = await controlObs;
  expect(
    controlStates.length,
    "no-preference: intermediate count-up frames observed",
  ).toBeGreaterThanOrEqual(3);
  expect(controlStates.at(-1), "control settles on the new balance").toContain("500.00");

  console.log("R2 snapshot: reducedStates=", JSON.stringify(reducedStates), " controlStates=", controlStates.length);
  await test.info().attach("R2-countup", {
    body: JSON.stringify({ reducedStates, controlStates }, null, 1),
    contentType: "application/json",
  });
});

test("R3: sheet settles within one frame under reduce; tokens drive transitions", async ({ page }) => {
  await getGateSession(page, "rm");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/contacts", { timeout: 90_000 });
  await expect(page.getByRole("button", { name: "More" })).toBeVisible({ timeout: 30_000 });

  // The more-sheet slide (framer-motion, --dur-base): under reduce it must sit
  // at its final position by the second frame after the click. The Sheet
  // primitive renders a 0x0 motion.div[role=dialog] wrapper whose fixed
  // panel child carries the box — visibility asserts the panel; the motion
  // transform/opacity live on the wrapper.
  await page.getByRole("button", { name: "More" }).click();
  await page.waitForTimeout(50); // ~3 frames
  const panel = page.locator("[role='dialog'] > div");
  await expect(panel).toBeVisible();
  const settled = await page.evaluate(() => {
    const el = document.querySelector("[role='dialog']") as HTMLElement | null;
    if (!el) return null;
    const cs = getComputedStyle(el);
    const box = el.querySelector(":scope > div")?.getBoundingClientRect();
    return { transform: cs.transform, opacity: Number(cs.opacity), y: box?.y ?? null };
  });
  expect(settled).not.toBeNull();
  // Final position: identity transform (or none) and fully opaque, with the
  // panel docked at the viewport bottom (no mid-slide offset this far past
  // the 1ms collapse).
  expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(settled!.transform);
  expect(settled!.opacity).toBe(1);
  expect(settled!.y! + 0.5).toBeGreaterThanOrEqual(844 - 400); // panel rides the bottom half, not mid-slide

  // The transition token chain end-to-end on a real control: kanban card
  // transition-duration under reduce vs the 150ms positive control.
  const probe = await page.evaluate(() => {
    const el = document.createElement("button");
    el.className = "transition-colors duration-(--dur-fast)";
    document.body.appendChild(el);
    const d = getComputedStyle(el).transitionDuration;
    el.remove();
    return d;
  });
  // Chrome normalizes transitionDuration to seconds ("0.15s") or milliseconds
  // ("1ms") depending on the declared value — normalize before comparing.
  const toMs = (v: string) => (parseFloat(v) || 0) * (v.trim().endsWith("ms") ? 1 : 1000);
  expect(toMs(probe), "transition duration under reduce").toBeLessThanOrEqual(2);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const probeNormal = await page.evaluate(() => {
    const el = document.createElement("button");
    el.className = "transition-colors duration-(--dur-fast)";
    document.body.appendChild(el);
    const d = getComputedStyle(el).transitionDuration;
    el.remove();
    return d;
  });
  expect(toMs(probeNormal), "transition duration without reduce (--dur-fast)").toBe(150);
  console.log("R3 snapshot: reduce transition=", probe, " normal=", probeNormal, " sheet settled transform=", settled!.transform);
});
