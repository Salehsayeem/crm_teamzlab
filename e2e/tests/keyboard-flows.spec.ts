import { expect, test, type Page } from "@playwright/test";
import { DEV_ORIGIN, getGateSession, pinLocaleEn, stripDevOverlay, uniquePhone } from "./helpers";

/**
 * P4.7 keyboard-only core flows (D3): the 03_UI_Spec section 6 duties — full
 * keyboard path for nav, kanban (arrow-key move mode), forms, sheets; focus
 * order matches visual order; no keyboard traps; form errors announced.
 * Serial: one shared session world (getGateSession) for the whole file.
 */
test.skip(process.env.CI, "keyboard flows need the local backend (not provisioned in CI)");

test.describe.configure({ mode: "serial" });

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

/** Anchored at K1's start — approximates the shared per-IP OTP window anchor
 * (kb's signup send, the first IP-limited hit). K6 waits out its remainder:
 * kb send+verify + kb5 send+verify + K6 send+wrong-verify = 6 hits, one over
 * the 5/60s cap if they land in one window (battery-evidenced 429s). */
let kbT0 = 0;

/** Keyboard-only focus walk: Tab up to max times until the probe hits.
 * The predicate runs NODE-SIDE on serializable {label, tag} data — a function
 * cannot cross page.evaluate's serialization boundary. */
/** Accessible-descriptor approximation: aria-label, else textContent with
 * aria-hidden subtrees stripped (the shared Btn renders an aria-hidden
 * spinner+label twin in the same grid cell — raw textContent doubles every
 * label; the accessible name, like getByRole's, excludes it). */
const DESCRIBE = () => {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return { label: "", tag: "BODY" };
  let label = el.getAttribute("aria-label");
  if (label == null) {
    // Native label[for=id] association (TextInput/SelectField name form
    // controls via htmlFor — the input itself has no textContent).
    const id = el.getAttribute("id");
    const lab = id ? document.querySelector(`label[for='${CSS.escape(id)}']`) : null;
    if (lab) label = lab.textContent;
  }
  if (label == null) {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("[aria-hidden='true']").forEach((n) => n.remove());
    label = clone.textContent ?? "";
  }
  return { label: label.trim(), tag: el.tagName };
};

async function tabTo(page: Page, probe: (label: string, tag: string) => boolean, max = 40) {
  const visited: string[] = [];
  for (let i = 0; i < max; i++) {
    const el = await page.evaluate(DESCRIBE);
    visited.push(`${el.tag}:${el.label.slice(0, 40)}`);
    if (probe(el.label, el.tag)) return;
    await page.keyboard.press("Tab");
  }
  // The visited ring is the failure evidence: a walk that cycles a trap (or a
  // dev-overlay remount) shows exactly which stops it looped through.
  throw new Error(`tabTo: predicate never hit; visited: ${[...new Set(visited)].join(" | ")}`);
}

/** Focused-element accessible descriptor for assertions. */
async function focused(page: Page): Promise<string> {
  const el = await page.evaluate(DESCRIBE);
  return el.label || el.tag;
}

/* ------------------------------------------------------------------ K1 */

test("K1 shell nav: rail, collapse, toggles, focus order, no trap", async ({ page }) => {
  await getGateSession(page, "kb");
  kbT0 = Date.now();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/today", { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: "Today", exact: true, level: 1 })).toBeVisible({ timeout: 30_000 });
  await stripDevOverlay(page); // dev-tools button is tabbable in dev builds; absent in prod

  // First Tab stop is the first rail link (focus order = visual order:
  // rail, header, content — section 6).
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Today");

  // Rail links reachable; the collapse toggle works by keyboard.
  for (const name of ["Pipeline", "Contacts", "Inbox", "Dues", "Reports", "Settings"]) {
    await tabTo(page, (label) => label === name);
    expect(await focused(page)).toBe(name);
  }
  await tabTo(page, (label) => label === "Collapse menu");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Expand menu" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Collapse menu" })).toBeFocused();
  expect(await page.locator("aside").evaluate((el) => el.getBoundingClientRect().width)).toBe(268);

  // Header controls in DOM order: locale switcher, then theme, then avatar.
  await tabTo(page, (label) => label === "Switch language");
  expect(await focused(page)).toBe("Switch language");
  await page.keyboard.press("Tab"); // next stop: the theme toggle
  await tabTo(page, (label) => label === "Toggle theme");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  // No trap: Tab from the avatar moves into main content.
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("Account menu");
  await page.keyboard.press("Tab");
  const inMain = await page.evaluate(() => !!document.activeElement?.closest("main"));
  expect(inMain, "focus leaves the header into main content").toBe(true);
});

/* ------------------------------------------------------------------ K2 */

test("K2 contacts: create, edit, typed-confirm delete — keyboard-only", async ({ page }) => {
  await getGateSession(page, "kb");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/contacts", { timeout: 90_000 });
  await expect(page.getByRole("button", { name: "New contact" })).toBeVisible({ timeout: 60_000 });
  // Settle the list (skeleton out, empty-state/rows in) before walking: tab
  // keydowns dispatched during first-compile hydration are silently lost and
  // starve the walk budget (run-5 K2 failure).
  await expect(
    page.getByRole("table").or(page.getByRole("heading", { name: "No contacts yet" })),
  ).toBeVisible({ timeout: 60_000 });
  await stripDevOverlay(page);

  await tabTo(page, (label) => label === "New contact");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New contact" });
  await expect(dialog).toBeVisible();
  await expect.poll(() => focused(page), "first focusable (close button) gets focus").toContain("Close");

  // Caret must survive typing (the shared Dialog focus lifecycle fix).
  await tabTo(page, (label, tag) => tag === "INPUT" && label.includes("Name"));
  await page.keyboard.type("P47 KB Contact");
  await tabTo(page, (label, tag) => tag === "INPUT" && label.includes("Phone"));
  await page.keyboard.type("+8801700000042");
  await page.keyboard.press("Enter"); // form submit
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => focused(page), "focus returns to the New contact trigger").toBe("New contact");

  const row = page.getByRole("link", { name: "P47 KB Contact" });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await tabTo(page, (label) => label === "P47 KB Contact");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/contacts\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  // exact: true — the detail page also renders an "Edit contact" submit;
  // role-name matching is substring by default and would hit both.
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible({ timeout: 30_000 });
  await stripDevOverlay(page);

  await tabTo(page, (label) => label === "Edit");
  await page.keyboard.press("Enter");
  const editDialog = page.getByRole("dialog", { name: "Edit contact" });
  await expect(editDialog).toBeVisible();
  await tabTo(page, (label, tag) => tag === "INPUT" && label.includes("Name"));
  await page.keyboard.type(" (edited)");
  await tabTo(page, (label) => label === "Save changes");
  await page.keyboard.press("Enter");
  await expect(editDialog).toHaveCount(0);
  await expect.poll(() => focused(page), "focus returns to the Edit trigger").toBe("Edit");

  // Typed confirmation (02_AppFlow section 6): caret survives typing while the
  // parent re-renders — the exact defect the focus lifecycle fix removes.
  await tabTo(page, (label) => label === "Delete");
  await page.keyboard.press("Enter");
  const delDialog = page.getByRole("dialog", { name: "Delete contact" });
  await expect(delDialog).toBeVisible();
  const typedInput = delDialog.getByLabel("Type DELETE to confirm");
  await typedInput.click();
  await page.keyboard.type("DELETE");
  await expect(typedInput).toHaveValue("DELETE");
  await expect.poll(() => focused(page), "focus survives typing (no mid-typing re-focus)").toContain("Type DELETE");
  await page.keyboard.press("Escape");
  await expect(delDialog).toHaveCount(0);
  await expect.poll(() => focused(page), "focus returns to the Delete trigger").toBe("Delete");

  await tabTo(page, (label) => label === "Delete");
  await page.keyboard.press("Enter");
  await expect(delDialog).toBeVisible();
  await typedInput.click();
  await page.keyboard.type("DELETE");
  // Inside the trap the only "Delete"-named control is the confirm button.
  await tabTo(page, (label) => label === "Delete", 8);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/contacts$/, { timeout: 15_000 });
});

/* ------------------------------------------------------------------ K3 */

test("K3 kanban: arrow-key move mode incl. won/lost overlays", async ({ page, request }) => {
  const token = await getGateSession(page, "kb");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/pipeline", { timeout: 90_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });

  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await request.post(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: body,
    });
    expect(res.status(), `${path} -> ${res.status()}`).toBe(200);
    return ((await res.json()) as { data: T }).data;
  };
  const pipeline = await post<{ id: string; stages: Array<{ id: string }> }>("/api/v1/pipelines", {
    name: "P47 KB Pipeline",
    stages: [
      { name: "Qualify", probability: 20 },
      { name: "Negotiate", probability: 60 },
      { name: "Closing", probability: 90 },
    ],
  });
  const [stage1, stage2] = pipeline.stages;
  const deal1 = await post<{ id: string }>("/api/v1/deals", {
    title: "KB deal one", value: "10000.00", pipeline_id: pipeline.id, stage_id: stage1.id,
  });
  const deal2 = await post<{ id: string }>("/api/v1/deals", {
    title: "KB deal two", value: "20000.00", pipeline_id: pipeline.id, stage_id: stage1.id,
  });

  await page.goto(`/app/pipeline/${pipeline.id}`, { timeout: 90_000 });
  await stripDevOverlay(page);
  const card = page.locator(`[data-card-id="${deal1.id}"]`);
  await expect(card).toBeVisible({ timeout: 30_000 });

  // Enter lifts the focused card into keyboard move mode (section 6 entry).
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(card).toHaveClass(/opacity-\[0\.95\]/, "card lifts into the drag-ghost state");

  // ArrowRight steers to the next zone; Enter commits.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(
    page.locator(`[data-zone-key="${stage2.id}"] [data-card-id="${deal1.id}"]`),
  ).toBeVisible({ timeout: 15_000 });
  await expect(card).not.toHaveClass(/opacity-\[0\.95\]/);

  // Won path (FR-307): zones order = stage1, stage2, Won, Lost.
  const card2 = page.locator(`[data-card-id="${deal2.id}"]`);
  await expect(card2).toBeVisible({ timeout: 15_000 });
  await card2.focus();
  await page.keyboard.press("Enter");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight"); // -> Won
  await page.keyboard.press("Enter");
  const wonSheet = page.getByRole("dialog", { name: "Deal won" });
  await expect(wonSheet).toBeVisible();
  await expect.poll(() => focused(page), "won sheet grabs focus").toContain("Close");
  await tabTo(page, (label) => label === "Save as won");
  await page.keyboard.press("Enter");
  await expect(
    page.locator(`[data-zone-key="won"] [data-card-id="${deal2.id}"]`),
  ).toBeVisible({ timeout: 15_000 });

  // Lost path (FR-306): required-reason dialog, completable keyboard-only.
  await card.focus();
  await page.keyboard.press("Enter");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight"); // -> Lost
  await page.keyboard.press("Enter");
  const lostDialog = page.getByRole("dialog", { name: "Lost reason" });
  await expect(lostDialog).toBeVisible();
  await expect.poll(() => focused(page), "lost dialog grabs focus").toContain("Close");
  await tabTo(page, (label, tag) => tag === "SELECT");
  await page.keyboard.press("ArrowDown"); // native select keyboard: first reason
  await tabTo(page, (label) => label === "Mark as lost");
  await page.keyboard.press("Enter");
  await expect(
    page.locator(`[data-zone-key="lost"] [data-card-id="${deal1.id}"]`),
  ).toBeVisible({ timeout: 15_000 });
});

/* ------------------------------------------------------------------ K4 */

test("K4 payment entry: overpay error announced inline, save keyboard-only", async ({ page, request }) => {
  // kb user: a second signup here would charge the auth 5/min/IP bucket
  // twice inside the same fixed 60s window as the kb signup (run-9: the
  // verify 429'd as hit #6); kb's walker budget has room for the seeding.
  const token = await getGateSession(page, "kb");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/dues", { timeout: 90_000 });

  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await request.post(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: body,
    });
    expect(res.status(), `${path} -> ${res.status()}`).toBe(200);
    return ((await res.json()) as { data: T }).data;
  };
  const contact = await post<{ id: string }>("/api/v1/contacts", { name: "P47 KB Payer" });
  const dues = await post<{ id: string }>("/api/v1/dues", {
    contact_id: contact.id,
    title: "P47 KB dues",
    total: "1000.00",
    due_date: "2027-02-01",
  });

  await page.goto(`/app/dues/${dues.id}`, { timeout: 90_000 });
  const form = page.getByRole("form", { name: "Add payment" });
  await expect(form).toBeVisible({ timeout: 30_000 });
  const amount = form.getByLabel("Amount");
  await expect(amount).toBeVisible();

  // Overpay: the SERVER is the authority (ERR_OVERPAY) — the inline error
  // must appear AND be announced (aria-live polite, section 5 form rule).
  await amount.click();
  await page.keyboard.type("5000.00");
  await page.keyboard.press("Enter");
  const err = page.locator("#payment-amount-error");
  await expect(err).toBeVisible({ timeout: 15_000 });
  await expect(err).toHaveText("This payment exceeds the remaining balance.");
  await expect(err).toHaveAttribute("aria-live", "polite");
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await expect(amount).toHaveAttribute("aria-describedby", "payment-amount-error");

  // Values preserved; correct the amount and save — keyboard-only. Balance is
  // derived (total − Σ payments): 1000.00 − 400.00 = 600.00.
  await expect(amount).toHaveValue("5000.00");
  await amount.fill("400.00");
  await page.keyboard.press("Enter");
  await expect(page.getByText("600.00")).toBeVisible({ timeout: 15_000 });
});

/* ------------------------------------------------------------------ K5 */

test("K5 today: done + undo via the toast action, keyboard-only", async ({ page, request }) => {
  // OWN user: the kb walker's 60/min fixed window is exhausted by K1–K4's
  // density (two battery runs 429'd K5's reads even 62s in — the server-side
  // window anchors at the user's FIRST AUTHED request, mid-signup, later than
  // any client-side t0). A fresh session user starts a fresh window; its
  // ~25 requests cannot reach the cap.
  const token = await getGateSession(page, "kb5");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/today", { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: "Today", exact: true, level: 1 })).toBeVisible({ timeout: 30_000 });
  await stripDevOverlay(page);

  const contactRes = await request.post(`${API}/api/v1/contacts`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: "P47 KB Follow-up" },
  });
  expect(contactRes.status()).toBe(200);
  const contact = ((await contactRes.json()) as { data: { id: string } }).data;
  const res = await request.post(`${API}/api/v1/activities`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      type: "task",
      subject: "P47 KB follow-up",
      due_at: new Date().toISOString(),
      contact_id: contact.id, // FR-401: an activity needs a contact or a deal
    },
  });
  expect(res.status()).toBe(200);
  const item = ((await res.json()) as { data: { id: string } }).data;

  // The today list has NO poll (refetchOnWindowFocus false, staleTime 15s):
  // a background API seed is invisible until the query remounts. Reload for a
  // deterministic refetch instead of racing the initial fetch's commit order
  // (K5's earlier passes won that race; this run lost it).
  await page.reload({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Mark task done" })).toBeVisible({ timeout: 30_000 });
  await tabTo(page, (label) => label.startsWith("Mark task done"));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Mark task done" })).toHaveCount(0);

  // The success toast carries the undo affordance (P3.17); it must be
  // reachable and fireable keyboard-only (the 2-click rule, SRS 4.1).
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible({ timeout: 15_000 });
  await tabTo(page, (label) => label === "Undo");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Mark task done" })).toBeVisible({ timeout: 15_000 });
  void item;
});

/* ------------------------------------------------------------------ K6 */

test("K6 auth: OTP auto-advance + paste, wrong-code error announced, cooldown", async ({ page }) => {
  // Fresh context — no session (this flow is pre-auth). The app defaults to
  // bn; this flow asserts the en copy, so pin en for the context. Phone MUST
  // be the BD-shaped uniquePhone() helper: a hand-rolled 8-digit roll is one
  // digit short of +8801XXXXXXXXX and the identifier form rejects it
  // client-side (battery run: 30s URL timeout parked on /signup; backend log
  // shows exactly 4 otp/request POSTs for 5 signups).
  const phone = uniquePhone();
  await pinLocaleEn(page, DEV_ORIGIN);
  // The shared per-IP OTP window (5 hits/60s, counts sends AND verifies,
  // auth_service.py:41/:138) anchors at kb's signup send ~kbT0: kb send+verify
  // (2) + K5's kb5 send+verify (2) = 4 hits; K6's send+wrong-verify must land
  // in the NEXT window or its verify 429s as hit 6. Wait out the remainder.
  await page.waitForTimeout(Math.max(0, 65_000 - (Date.now() - kbT0)));
  await page.goto("/signup", { timeout: 90_000 });
  await page.getByLabel("Phone (Bangladesh) or email").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/verify\?target=/, { timeout: 30_000 });

  // Auto-advance: the single accessible input accumulates typed digits.
  const code = page.getByLabel("6-digit code", { exact: true });
  await code.pressSequentially("11");
  await expect(code).toHaveValue("11");
  // Paste-equivalent (the OTP input treats a set value the same way).
  const { readOtpFromBackendLog } = await import("./helpers");
  const realCode = await readOtpFromBackendLog(phone);
  await code.fill(realCode);
  await expect(code).toHaveValue(realCode);

  // Wrong-code path: the error banner (role=alert) announces; focus must stay
  // usable on the OTP input after the Shake remount (P4.7 gate assertion).
  // Exclude Next's __next-route-announcer__ — framework chrome that ALSO
  // carries role=alert (strict-mode ambiguity: the unscoped locator resolves
  // to 2 elements once the banner renders).
  await code.fill("000000");
  await page.keyboard.press("Enter");
  const alert = page.locator("[role='alert']:not(#__next-route-announcer__)");
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await expect(alert).toContainText("code");
  await expect(code).toBeFocused({ timeout: 10_000 });

  // Resend cooldown is perceivable keyboard-only: the button renders the
  // countdown copy and sits disabled during the window.
  await expect(page.getByRole("button", { name: /Resend/ })).toBeDisabled();
});

/* ------------------------------------------------------------------ K7 */

test("K7 sheet/modal discipline: traps, Esc, backdrop rules app-wide", async ({ page, request }) => {
  const token = await getGateSession(page, "kb");
  await page.setViewportSize({ width: 390, height: 844 });

  await test.step("More sheet: focus trapped, Esc + backdrop close, focus returns", async () => {
    await page.goto("/app/contacts", { timeout: 90_000 });
    await expect(page.getByRole("button", { name: "More" })).toBeVisible({ timeout: 30_000 });
    await stripDevOverlay(page);
    const more = page.getByRole("button", { name: "More" });
    await more.focus();
    await page.keyboard.press("Enter");
    // The Sheet primitive renders a 0x0 motion.div[role=dialog] WRAPPER (its
    // fixed-position panel child carries the box) — visibility asserts target
    // the panel; trap logic targets the wrapper subtree.
    const sheet = page.locator("[role='dialog'] > div");
    await expect(sheet).toBeVisible();
    // Focus lives inside the sheet; tabbing never escapes (trap loop).
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => !!document.activeElement?.closest("[role='dialog']"));
      expect(inside, `tab ${i + 1} stays inside the sheet`).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(more).toBeFocused();
    // Backdrop click closes the non-destructive sheet.
    await more.click();
    await expect(sheet).toBeVisible();
    await page.mouse.click(20, 120);
    await expect(sheet).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  await test.step("destructive typed-confirm dialog: backdrop does NOT close", async () => {
    const res = await request.post(`${API}/api/v1/contacts`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: "P47 KB Disposable" },
    });
    expect(res.status()).toBe(200);
    const contact = ((await res.json()) as { data: { id: string } }).data;
    await page.goto(`/app/contacts/${contact.id}`, { timeout: 90_000 });
    await stripDevOverlay(page);
    const del = page.getByRole("button", { name: "Delete" });
    await expect(del).toBeVisible({ timeout: 30_000 });
    await del.click();
    const delDialog = page.getByRole("dialog", { name: "Delete contact" });
    // The dialog ROLE lives on the 0x0 motion wrapper (house Sheet pattern;
    // the P4.7 ui.tsx fix removed the panel's duplicate role) — visibility
    // asserts target the visible box, the wrapper's direct child.
    const delPanel = delDialog.locator("> div");
    await expect(delPanel).toBeVisible();
    // Destructive: backdrop click must NOT close (02_AppFlow section 6).
    await page.mouse.click(20, 120);
    await expect(delPanel).toBeVisible();
    // Esc still closes (only the backdrop is excluded), focus returns.
    await page.keyboard.press("Escape");
    await expect(delDialog).toHaveCount(0);
    await expect(del).toBeFocused();
    // Trap: tabbing inside the fresh dialog never escapes.
    await del.click();
    await expect(delPanel).toBeVisible();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => !!document.activeElement?.closest("[role='dialog']"));
      expect(inside, `tab ${i + 1} stays inside the dialog`).toBe(true);
    }
  });
});
