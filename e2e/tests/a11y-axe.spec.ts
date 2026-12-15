import { expect, test, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { DEV_ORIGIN, getGateSession, pinLocaleBn, pinLocaleEn, readOtpFromBackendLog, stripDevOverlay, uniquePhone } from "./helpers";

/**
 * P4.7 a11y gate (03_UI_Spec §6): "axe-core clean on all app routes", both
 * locales (SRS §4.5 contrast "both bn/en"), plus a dark-theme subset on the
 * three data-heaviest surfaces (D2/D3 dispatch rulings). Matrix: 23 routes ×
 * bn/en (46) + dark subset 3×2 (6) = 52 axe runs, all asserted zero-violation.
 *
 * Runs on the committed dev-boot config (backend :8000 + next dev :3000), so it
 * carries the standing CI guard (CI e2e is frontend-only; the parity + scan
 * scripts are the CI-carried a11y/i18n halves).
 *
 * F5 exclusion (02_AppFlow §2 M2): /pricing is NOT landed and `/` is the bare
 * pre-M2 scaffold — the matrix sweeps the scaffold that exists; the landing
 * pages get this same gate when they land (P4.11 companion note).
 *
 * F6: axe-core 4.10.3's target-size rule is verified live in the probe test
 * below; explicit 44px box assertions pin the named §3 offenders regardless
 * (icon buttons, rail, tab bar, chips, banner controls).
 */
test.skip(process.env.CI, "a11y axe matrix needs the local backend (not provisioned in CI)");

test.describe.configure({ mode: "serial" });
// The per-locale matrix tests walk 17+ routes (dev-server compiles + axe) —
// well past the config's 120s default.
test.setTimeout(600_000);

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

type AxeResult = { violations: Array<{ id: string; nodes: unknown[] }> };

/** Navigate, let hydration settle past the skeletons, run axe, assert clean.
 * `nextjs-portal` (the Next 15 dev-tools overlay) is EXCLUDED: it is dev-mode
 * harness chrome outside the app's own DOM and does not exist in production
 * builds — scanning it would gate Next's internal UI, not Bikri. */
async function axeOn(page: Page, path: string, label: string): Promise<AxeResult> {
  const consoleErrors: string[] = [];
  const onConsole = (msg: import("@playwright/test").ConsoleMessage) => {
    if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 200));
  };
  page.on("console", onConsole);
  try {
    await page.goto(path, { timeout: 90_000 });
    await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {
      // dev-mode long-polls can hold 'load'; the settle wait below covers it
    });
    // Hydration + >300ms skeleton gate: data surfaces flip from skeletons to
    // content; axe must scan the REAL render, not the loading state.
    await page.waitForTimeout(1_500);
    const results = await new AxeBuilder({ page }).exclude("nextjs-portal").analyze();
    const summary = results.violations
      .map((v) => `${v.id}×${v.nodes.length}`)
      .join(", ");
    expect(
      results.violations,
      `${label}: axe violations ${summary}\n${JSON.stringify(
        results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3) })),
        null,
        1,
      ).slice(0, 4000)}`,
    ).toEqual([]);
    // MISSING_MESSAGE (or any console error) is i18n/gate evidence — printed
    // per route, filed in the report (I4 noise duty).
    if (consoleErrors.length > 0) {
      console.log(`CONSOLE-ERRORS ${label}:`, JSON.stringify(consoleErrors));
    }
    // Pace the matrix: the frozen backend rate-limits authed requests at
    // 60/min/user (backend/app/core/ratelimit.py); an un-paced 16-route walk
    // trips it and the gate would scan ERROR renders (whose honest error
    // branches lack an h1), not the app's real accessibility. Each route load
    // fires several API GETs plus background pollers, so 4s per route (run-8
    // evidence: even a fresh user brushes the cap at 2.5s) keeps the walk
    // comfortably under budget; load behavior is P4.8's scope.
    await page.waitForTimeout(4_000);
    return results;
  } finally {
    page.off("console", onConsole);
  }
}

async function setLocale(page: Page, locale: "bn" | "en") {
  if (locale === "bn") await pinLocaleBn(page, DEV_ORIGIN);
  else await pinLocaleEn(page, DEV_ORIGIN);
}

const PUBLIC_ROUTES = [
  "/",
  "/offline",
  "/login",
  "/signup",
  // A target param is required for the verify form to render (02_AppFlow §2).
  "/verify?target=%2B8801700000000",
  "/forgot-password",
];

test("axe: public routes are clean in en", async ({ page }) => {
  await pinLocaleEn(page, DEV_ORIGIN);
  for (const path of PUBLIC_ROUTES) {
    await axeOn(page, path, `public ${path} en`);
  }
});

test("axe: public routes are clean in bn", async ({ page }) => {
  await setLocale(page, "bn");
  for (const path of PUBLIC_ROUTES) {
    await axeOn(page, path, `public ${path} bn`);
  }
});

/* ------------------------------------------------- authed app half */

let ids: { contact: string; pipeline: string; deal: string; dues: string } | null = null;

/** Signup, but STOP on /onboarding (wizard step 1) — the axe surface there
 * needs the pre-completion render the golden path otherwise skips past. */
async function signupToOnboarding(page: Page): Promise<void> {
  const phone = uniquePhone();
  await pinLocaleEn(page, DEV_ORIGIN);
  await page.goto("/signup");
  await page.getByLabel("Phone (Bangladesh) or email").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  // 30s: next dev compiles each landing route on first hit (see helpers.ts).
  await expect(page).toHaveURL(/\/verify\?target=/, { timeout: 30_000 });
  const code = await readOtpFromBackendLog(phone);
  await page.getByLabel("6-digit code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Verify & continue" }).click();
  await expect(page).toHaveURL(/\/onboarding$/, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "English" })).toBeVisible({ timeout: 30_000 });
}

const APP_ROUTES = (id: { contact: string; pipeline: string; deal: string; dues: string }) => [
  "/app",
  "/app/today",
  "/app/contacts",
  `/app/contacts/${id.contact}`,
  "/app/dues",
  "/app/dues/new",
  `/app/dues/${id.dues}`,
  "/app/inbox",
  "/app/pipeline",
  `/app/pipeline/${id.pipeline}`,
  "/app/reports",
  "/app/settings/workspace",
  "/app/settings/members",
  "/app/settings/billing",
  "/app/settings/integrations",
  "/app/settings/audit",
];

test("axe: onboarding + the full app matrix in en", async ({ page, request }) => {
  await signupToOnboarding(page);

  await test.step("onboarding wizard renders axe-clean (en)", async () => {
    await axeOn(page, "/onboarding", "/onboarding en");
  });

  await test.step("finish the wizard into the shell", async () => {
    await page.getByRole("button", { name: "English" }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    for (let i = 0; i < 4; i++) {
      await page.getByRole("button", { name: "Skip for now" }).click();
    }
    await expect(page).toHaveURL(/\/app\/today$/, { timeout: 30_000 });
  });

  await test.step("seed one row of each data surface via the API", async () => {
    const raw = await page.evaluate((k) => localStorage.getItem(k), "bikri-session");
    const token = (JSON.parse(raw ?? "{}") as { state?: { token?: string } }).state?.token;
    expect(token).toBeTruthy();
    const auth = { Authorization: `Bearer ${token}` };
    const post = async <T>(path: string, body: unknown): Promise<T> => {
      const res = await request.post(`${API}${path}`, { headers: auth, data: body });
      expect(res.status(), `${path} -> ${res.status()}`).toBe(200);
      const envelope = (await res.json()) as { data: T };
      return envelope.data;
    };
    const contact = await post<{ id: string }>("/api/v1/contacts", { name: "P47 Axe Contact" });
    const pipeline = await post<{ id: string; stages: Array<{ id: string }> }>("/api/v1/pipelines", {
      name: "P47 Axe Pipeline",
      stages: [
        { name: "Qualify", probability: 20 },
        { name: "Negotiate", probability: 60 },
        { name: "Closing", probability: 90 },
      ],
    });
    const deal = await post<{ id: string }>("/api/v1/deals", {
      title: "P47 axe deal",
      value: "50000.00",
      pipeline_id: pipeline.id,
      stage_id: pipeline.stages[0].id,
    });
    const dues = await post<{ id: string }>("/api/v1/dues", {
      contact_id: contact.id,
      title: "P47 axe dues",
      total: "20000.00",
      due_date: "2027-01-15",
    });
    await post("/api/v1/activities", {
      type: "task",
      subject: "P47 axe follow-up",
      due_at: new Date().toISOString(),
      contact_id: contact.id, // FR-401: an activity needs a contact or a deal
    });
    ids = { contact: contact.id, pipeline: pipeline.id, deal: deal.id, dues: dues.id };
  });

  await test.step("16 app routes × en", async () => {
    for (const path of APP_ROUTES(ids!)) {
      await axeOn(page, path, `${path} en`);
    }
  });

  await test.step("publish this session as the shared gate user", async () => {
    // `ids` belongs to THIS signup's tenant; the serial followers (bn matrix,
    // dark subset, I4/I5) must adopt the SAME user or they scan the
    // permission-denied render of cross-tenant ids (no h1) — run-8/9
    // page-has-heading-one at /app/contacts/[id] bn.
    const fs = await import("node:fs");
    const storage = await page.context().storageState();
    const entry = storage.origins.flatMap((o) => o.localStorage).find((e) => e.name === "bikri-session");
    expect(entry, "bikri-session in localStorage").toBeTruthy();
    const token = (JSON.parse(entry!.value) as { state?: { token?: string } }).state?.token;
    expect(token).toBeTruthy();
    fs.writeFileSync(
      "test-results/.gate-session-shared.json",
      JSON.stringify({ cookies: storage.cookies, sessionEntry: entry, token }),
    );
  });
});

test("axe: the full app matrix in bn", async ({ page }) => {
  // Serial mode: ids came from the previous test — test 3 published its
  // session as the shared gate user, so this adopts the SAME tenant the ids
  // live in (a different user would scan permission-denied renders).
  await getGateSession(page);
  await pinLocaleBn(page, DEV_ORIGIN);
  for (const path of APP_ROUTES(ids!)) {
    await axeOn(page, path, `${path} bn`);
  }
});

test("axe: onboarding renders clean in bn (fresh bn-pinned signup)", async ({ page }) => {
  // The onboarding guard bounces completed sessions to /app/today, so the bn
  // onboarding surface needs its own pre-shell signup. Labels are the bn
  // catalog strings (auth.signup.identifierLabel / submit, auth.otp.*) — copy
  // drift fails loudly here, which is the gate's job anyway.
  const phone = uniquePhone();
  await pinLocaleBn(page, DEV_ORIGIN);
  await page.goto("/signup", { timeout: 90_000 });
  await page.getByLabel("ফোন (বাংলাদেশ) বা ইমেইল").fill(phone);
  await page.getByRole("button", { name: "কোড পাঠান" }).click();
  await expect(page).toHaveURL(/\/verify\?target=/, { timeout: 30_000 });
  const code = await readOtpFromBackendLog(phone);
  await page.getByLabel("৬ ডিজিটের কোড", { exact: true }).fill(code);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/onboarding$/, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "বাংলা" })).toBeVisible({ timeout: 30_000 });
  await axeOn(page, "/onboarding", "/onboarding bn");
});

test("axe: dark-theme subset (3 data-heaviest routes × 2 locales)", async ({ page }) => {
  // Per-test context: seed the session (see the bn-matrix note above).
  await getGateSession(page);
  // Dark via prefers-color-scheme — the stored-choice-null path of lib/theme.
  await page.emulateMedia({ colorScheme: "dark" });
  for (const locale of ["en", "bn"] as const) {
    await setLocale(page, locale);
    for (const path of ["/app", `/app/pipeline/${ids!.pipeline}`, `/app/dues/${ids!.dues}`]) {
      await axeOn(page, path, `${path} dark/${locale}`);
    }
  }
});

test("I4/I5: bn<->en switch is a soft refresh with no MISSING_MESSAGE noise; numerals re-render money", async ({ page }) => {
  const noise: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && /MISSING_MESSAGE|MISSING_LOCALE_DATA|INVALID_MESSAGE/i.test(msg.text())) {
      noise.push(msg.text().slice(0, 300));
    }
  });
  await getGateSession(page);
  // The 3 representative D5-I4 surfaces: contacts table, pipeline board, dues detail.
  const surfaces = ["/app/contacts", `/app/pipeline/${ids!.pipeline}`, `/app/dues/${ids!.dues}`];

  for (const path of surfaces) {
    await test.step(`soft-refresh switch on ${path}`, async () => {
      await pinLocaleEn(page, DEV_ORIGIN);
      await page.goto(path, { timeout: 90_000 });
      await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1_200);
      // Realm marker survives router.refresh() but dies with a document reload:
      // SRS §7 "without reload artifacts" evidence.
      await page.evaluate(() => {
        (window as unknown as { p47Marker?: number }).p47Marker = 1;
      });
      const labelBefore = await page
        .getByRole("button", { name: "Switch language" })
        .textContent({ timeout: 30_000 });
      await page.getByRole("button", { name: "Switch language" }).click({ timeout: 30_000 });
      await page.waitForTimeout(2_500); // RSC refresh settle
      const realm = await page.evaluate(() => (window as unknown as { p47Marker?: number }).p47Marker ?? 0);
      expect(realm, `${path}: locale switch caused a document reload`).toBe(1);
      // The switch just flipped the UI locale, so the button's own accessible
      // name re-rendered into the other catalog: en "Switch language" ->
      // bn "ভাষা পরিবর্তন করুন" (shell.locale.switch). Match either.
      const labelAfter = await page
        .getByRole("button", { name: /Switch language|ভাষা পরিবর্তন/ })
        .textContent({ timeout: 30_000 });
      expect(
        labelAfter,
        `${path}: switched-locale UI string did not re-render`,
      ).not.toBe(labelBefore);
    });
  }
  expect(noise, "MISSING_MESSAGE/ICU console noise during bn<->en switching").toEqual([]);

  // I5: numerals spot-check on a money surface — dues statement, en locale
  // (numerals null default follows locale -> latin), toggle -> Bengali digits.
  // The numerals PREFERENCE is global (lib/numerals, zustand-persist) but the
  // toggle CONTROL lives on the `/` scaffold header — the pre-M2 app shell
  // carries no numerals control — so flip it there and re-assert the money
  // surface (the real user flow: toggle global chrome, money re-renders).
  await pinLocaleEn(page, DEV_ORIGIN);
  await page.goto(`/app/dues/${ids!.dues}`, { timeout: 90_000 });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(1_200);
  const digitsBefore = await page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      latin: /[0-9]/.test(main?.textContent ?? ""),
      bengali: /[০-৯]/.test(main?.textContent ?? ""),
      sample: main?.textContent?.match(/[0-9][0-9,.]*/)?.[0] ?? "",
    };
  });
  expect(digitsBefore.latin, "dues money renders Latin digits by default (en)").toBe(true);
  await page.goto("/", { timeout: 90_000 });
  await page.getByRole("button", { name: "Toggle Bengali numerals" }).click({ timeout: 30_000 });
  await page.waitForTimeout(400);
  await page.goto(`/app/dues/${ids!.dues}`, { timeout: 90_000 });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(1_200);
  const digitsAfter = await page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      bengali: /[০-৯]/.test(main?.textContent ?? ""),
      sample: main?.textContent?.match(/[০-৯][০-৯,.]*/)?.[0] ?? "",
    };
  });
  expect(digitsAfter.bengali, "numerals toggle re-renders the money surface in Bengali digits").toBe(true);
  console.log("I5 numerals spot-check:", JSON.stringify({ before: digitsBefore.sample, after: digitsAfter.sample }));
});

test("F6 probe: axe rule set + explicit 44px touch-target assertions", async ({ page }) => {
  // Authed session FIRST: /app bounces anonymous contexts to /login
  // (app-guard renders null + router.replace), and every 44px target below
  // lives in the app shell. Serial mode: test 3 published `shared`.
  await getGateSession(page);
  await pinLocaleEn(page, DEV_ORIGIN);
  await page.goto("/app", { timeout: 90_000 });
  await page.waitForLoadState("load");
  await page.waitForTimeout(1_500);

  // Rule-set probe (F6): which axe-core rules ship, and is target-size in the
  // default run? AxeBuilder injects axe-core into the page at analyze time, so
  // run one analyze first, then drive the metadata API.
  await new AxeBuilder({ page }).analyze();
  const probe = await page.evaluate(() => {
    const axe = (window as unknown as { axe?: { getRules: () => Array<{ ruleId: string; tags: string[] }> } }).axe;
    if (!axe) return null;
    const rules = axe.getRules();
    const targetSize = rules.find((r) => r.ruleId === "target-size");
    return {
      total: rules.length,
      targetSizeTags: targetSize?.tags ?? null,
      // Default AxeBuilder run tags (axe-core defaults minus experimental).
      defaultRunsTargetSize: (targetSize?.tags ?? []).some(
        (t) => ["wcag2aa", "wcag21aa", "best-practice", "wcag2a", "wcag21a"].includes(t) && !t.includes("experimental"),
      ),
    };
  });
  // Report evidence (F6) — printed for the report file.
  console.log("F6 axe rule probe:", JSON.stringify(probe));

  // F6 focus-ring half: axe-core 4.10.3 ships NO focus-ring/focus-visible
  // rule (verified against the installed bundle), so ring visibility gets an
  // explicit behavioral assertion: a keyboard-focused control must show a
  // non-zero, non-transparent outline (§6 "focus rings never removed").
  await stripDevOverlay(page);
  await page.keyboard.press("Tab");
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    return {
      outlineWidth: cs.outlineWidth,
      outlineStyle: cs.outlineStyle,
      outlineColor: cs.outlineColor,
      label: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24),
    };
  });
  expect(ring, "keyboard focus lands on a control").not.toBeNull();
  expect(parseFloat(ring!.outlineWidth), "focus ring has non-zero width").toBeGreaterThan(0);
  expect(ring!.outlineStyle, "focus ring style present").not.toBe("none");

  // Explicit §3 44px assertions on the named worst offenders (icon buttons,
  // rail, tab bar, chips) — independent of axe's target-size coverage.
  const min44 = async (selector: string, scope: string) => {
    const boxes = await page.locator(selector).evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent ?? "").trim().slice(0, 20) };
      }),
    );
    expect(boxes.length, `${scope}: elements found`).toBeGreaterThan(0);
    for (const b of boxes) {
      expect(
        Math.min(b.w, b.h) >= 44,
        `${scope}: ${JSON.stringify(b)} is below the 44px touch-target minimum (§3)`,
      ).toBe(true);
    }
  };

  await test.step("shell header icon buttons (locale, theme, avatar)", async () => {
    await min44("header button[aria-label='Switch language']", "header locale switcher");
    await min44("header button[aria-label='Toggle theme']", "header theme toggle");
    await min44("header button[aria-label='Account menu']", "header avatar menu");
  });

  await test.step("desktop rail links + collapse toggle", async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    await min44("aside nav a", "desktop rail links");
    await min44("aside > div:last-child button", "rail collapse toggle");
  });

  await test.step("mobile bottom tab bar", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    // Both navs share aria-label "Primary menu"; the rail subtree is hidden at
    // mobile width, so :visible isolates the bottom tab bar.
    await min44(
      "nav[aria-label='Primary menu'] a:visible, nav[aria-label='Primary menu'] button:visible",
      "bottom tab bar",
    );
  });

  await test.step("offline-banner controls (reachable via setOffline)", async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.context().setOffline(true);
    const banner = page.getByRole("status").filter({ hasText: "Offline" });
    await banner.waitFor({ state: "visible", timeout: 15_000 });
    await banner.locator("button").evaluateAll((els, scope) => {
      for (const el of els) {
        const r = el.getBoundingClientRect();
        const box = { w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent ?? "").trim().slice(0, 20) };
        if (Math.min(box.w, box.h) < 44) {
          throw new Error(`${scope}: ${JSON.stringify(box)} is below the 44px touch-target minimum (§3)`);
        }
      }
    }, "offline banner retry + dismiss");
    await page.context().setOffline(false);
  });

  await test.step("today chips (Done / Call / WhatsApp)", async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/app/today", { timeout: 90_000 });
    await page.waitForLoadState("load");
    await page.waitForTimeout(1_500);
    await min44("section button", "today card chips");
  });

  await test.step("kanban deal cards (whole-card drag handle)", async () => {
    await page.goto(`/app/pipeline/${ids!.pipeline}`, { timeout: 90_000 });
    await page.waitForLoadState("load");
    await page.waitForTimeout(1_500);
    await min44("[data-card-id]", "kanban cards");
  });
});
