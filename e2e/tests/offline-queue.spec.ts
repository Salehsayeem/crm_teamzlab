import { expect, test, type Page } from "@playwright/test";
import {
  OFFLINE_ORIGIN,
  bearer,
  cacheScan,
  loadTodayShell,
  queueSnapshot,
  readOtpFromBackendLog, // golden-path local signup still uses this
  signupIntoShell as p46Signup,
  uniquePhone,
} from "./helpers";

// The offline-queue golden path (TECH §12) needs the real backend, which CI
// does not provision (frontend-only e2e job) — same guard as shell.spec.
test.skip(process.env.CI, "offline-queue e2e needs the local backend (not provisioned in CI)");

const phone = `+8801 7${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`.replace(
  / /g,
  "",
);
// API base follows the derived local config (E2E_API_URL); committed config
// default stays the native 8000 boot.
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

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
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Skip for now" }).click();
  }
  await expect(page).toHaveURL(/\/app\/today$/, { timeout: 30000 });
}

/** Bearer from the session store — the same token the app's client injects.
 * P4.6: the shared helper (helpers.ts) is byte-identical; the local copy is
 * gone so the golden path and the A-matrix read the same source. */

test("offline queue golden path: done offline → queued banner → online → flushed server-side", async ({
  page,
}) => {
  // P4.6's offline project shares ONE seeded session (storageState), which
  // would bounce this test's own /signup off the auth guard. The same
  // contract runs there through A1–A7; the golden path keeps its own signup
  // in the dev (default) project.
  test.skip(process.env.PW_P46 === "1", "golden path keeps its own signup — dev project only");
  test.setTimeout(180_000);
  await signupIntoShell(page);
  const auth = { Authorization: `Bearer ${await bearer(page)}` };

  // Seed the fixture server-side: a contact + an open task due now (today's
  // set). No task-creation UI has landed yet (P3.11 pending), so the e2e
  // drives the queue through the landed done path; the queue's note row is
  // covered exhaustively by the unit decision table.
  const contact = await page.request.post(`${API}/api/v1/contacts`, {
    headers: auth,
    data: { name: "Offline Golden", primary_phone: "+8801712345678", tags: [], custom: {} },
  });
  expect(contact.ok()).toBeTruthy();
  const contactId = (await contact.json()).data.id as string;
  const task = await page.request.post(`${API}/api/v1/activities`, {
    headers: auth,
    data: { type: "task", subject: "Offline golden path task", contact_id: contactId, due_at: new Date().toISOString() },
  });
  expect(task.ok()).toBeTruthy();
  const taskId = (await task.json()).data.id as string;

  await page.reload();
  await expect(page.getByText("Offline golden path task")).toBeVisible();
  await expect(page.getByTestId("offline-banner")).toHaveCount(0); // hidden online, queue empty

  // OFFLINE: the done POST network-rejects → queued envelope → banner count.
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Done" }).click();
  const banner = page.getByTestId("offline-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("1 saved — will send on reconnect");

  // BACK ONLINE: the `online` event auto-flushes FIFO; the banner flips to
  // the transient success copy while the entry leaves the store.
  await page.context().setOffline(false);
  await expect(banner).toContainText("sent", { timeout: 15_000 });
  await expect(banner).toBeHidden({ timeout: 12_000 }); // flushed auto-dismisses (§5)

  // SERVER TRUTH: the replayed done reached the backend — the task is done
  // (out of today's open set; fetched directly, not through the UI).
  await page.request.get(`${API}/api/v1/activities/today`, { headers: auth }).then(async (res) => {
    expect(res.ok()).toBeTruthy();
    const ids = ((await res.json()).data as Array<{ id: string }>).map((r) => r.id);
    expect(ids).not.toContain(taskId);
  });
});

// ---------------------------------------------------------------------------
// P4.6 — the offline-queue matrix (task-p4.6-brief.md §Decided). Runs ONLY in
// the `offline` production-build project (playwright.offline.config.ts): the
// scenarios share ONE seeded session (OTP limiter budget, 1 hit per boot) and
// exercise the LANDED P3.16 contract incl. the workspaceId-stamp amendment
// (fix 6ccd60d). The brief's rows are driven through the landed UI where one
// exists (done/undo, payments, call-log, billing, auth); rows with no landed
// trigger (note/task POST bodies, PATCH/DELETE, messages/send) are arranged at
// the queue's persistence boundary (seeded queued entries) or replaced by the
// nearest landed equivalent — each deviation is noted inline and in the report.
// ---------------------------------------------------------------------------

test.describe("P4.6 offline queue matrix (production-build project)", () => {
  test.skip(!process.env.PW_P46, "runs in the `offline` project only (playwright.offline.config.ts)");

  const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";
  const TAG = "P46Q";

  type Seed = { contactId: string; taskIds: string[]; subject: (i: number) => string };

  /** Contact + N open tasks (due an hour ago → overdue section, Done-able). */
  async function seedTasks(page: Page, count: number, tag = TAG): Promise<Seed> {
    const auth = { Authorization: `Bearer ${await bearer(page)}` };
    const contact = await page.request.post(`${API}/api/v1/contacts`, {
      headers: auth,
      data: { name: `${tag} contact`, primary_phone: uniquePhone(), tags: [], custom: {} },
    });
    expect(contact.ok()).toBeTruthy();
    const contactId = (await contact.json()).data.id as string;
    const taskIds: string[] = [];
    for (let i = 0; i < count; i++) {
      const task = await page.request.post(`${API}/api/v1/activities`, {
        headers: auth,
        data: {
          type: "task",
          subject: `${tag} task ${i + 1}`,
          contact_id: contactId,
          due_at: new Date(Date.now() - 3_600_000).toISOString(),
        },
      });
      expect(task.ok()).toBeTruthy();
      taskIds.push((await task.json()).data.id as string);
    }
    return { contactId, taskIds, subject: (i: number) => `${tag} task ${i + 1}` };
  }

  async function taskCard(page: Page, subject: string) {
    return page.locator("li", { hasText: subject });
  }

  async function doneTask(page: Page, subject: string): Promise<void> {
    await (await taskCard(page, subject)).getByRole("button", { name: "Done" }).click();
  }

  const banner = (page: Page) => page.getByTestId("offline-banner");

  test("A1: offline enqueues walk the banner 1→2→3, envelopes resolve, no error toast, entries stamped", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadTodayShell(page);
    const wsA = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("bikri-session") ?? "null") as
        | { state?: { user?: { workspaceId?: string } } }
        | null;
      return raw?.state?.user?.workspaceId ?? "";
    });
    expect(wsA).not.toBe("");
    const seed = await seedTasks(page, 3);
    await page.reload();
    for (let i = 0; i < 3; i++) {
      await expect(await taskCard(page, seed.subject(i))).toBeVisible({ timeout: 20_000 });
    }

    await page.context().setOffline(true);
    await expect(banner(page)).toBeVisible();
    await expect(banner(page)).toContainText("Offline — notes and tasks are saved");

    // done → queued envelope resolves the caller (LANDED contract: NO done
    // toast when queued — "the shell banner owns the queued announcement") and
    // the banner walks 1 → 2 → 3
    for (let i = 0; i < 3; i++) {
      await doneTask(page, seed.subject(i));
      await expect(banner(page)).toContainText(`${i + 1} saved — will send on reconnect`);
    }
    await expect(page.getByText("Task done", { exact: true })).toHaveCount(0);

    // no error toast anywhere; the queued envelopes resolved every time
    await expect(page.getByText("Network problem - check your connection and retry")).toHaveCount(0);
    await expect(banner(page)).not.toContainText("failed to send");

    // allow-list rows in FIFO order + the amendment's enqueue-time workspace stamp
    const q = await queueSnapshot(page);
    expect(q).toHaveLength(3);
    expect(q.map((e) => e.path)).toEqual([
      "/api/v1/activities/{activity_id}/done",
      "/api/v1/activities/{activity_id}/done",
      "/api/v1/activities/{activity_id}/done",
    ]);
    expect(q.every((e) => e.status === "queued")).toBe(true);
    expect(q.every((e) => e.workspaceId === wsA)).toBe(true);
  });

  test("A2: never-queue rows surface inline and never enqueue (table-driven)", async ({ page }) => {
    test.setTimeout(180_000);
    await loadTodayShell(page);
    const seed = await seedTasks(page, 1, `${TAG}A2`);
    const auth = { Authorization: `Bearer ${await bearer(page)}` };
    const dues = await page.request.post(`${API}/api/v1/dues`, {
      headers: auth,
      data: { contact_id: seed.contactId, title: `${TAG}A2 khata`, total: "500.00" },
    });
    expect(dues.ok()).toBeTruthy();
    const duesId = (await dues.json()).data.id as string;
    await page.reload();
    await expect(await taskCard(page, seed.subject(0))).toBeVisible({ timeout: 20_000 });

    const neverQueued = async (note: string) => {
      expect(await queueSnapshot(page), note).toHaveLength(0);
      const b = banner(page);
      if ((await b.count()) > 0) await expect(b).toContainText("Offline — notes and tasks are saved");
    };

    // Data-driven screens (dues form, today cards) must go offline IN PLACE:
    // API GETs are cross-origin in this boot (frontend :3001 / API :8000) and
    // the SW passes cross-origin through by design, so an offline reload can
    // re-mount the shell but never the data. Each row acts on a mounted screen.
    await page.context().setOffline(true);

    // row: POST /activities with a CALL body (the notes/tasks wall — allow-list
    // path matches, body-type deny keeps it out of the queue). The Call chip is
    // an <a href="tel:"> link (canWrite + contact phone) that also opens the sheet.
    await (await taskCard(page, seed.subject(0))).getByRole("link", { name: "Call" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Network problem - check your connection and retry")).toBeVisible();
    await neverQueued("call body");

    // row: POST /dues/{id}/payments — visit the form online, submit offline
    await page.context().setOffline(false);
    await page.goto(`/app/dues/${duesId}`);
    await expect(page.getByRole("form", { name: "Add payment" })).toBeVisible({ timeout: 30_000 });
    await page.context().setOffline(true);
    await page.getByLabel("Amount").fill("100");
    await page.getByRole("button", { name: "Save payment" }).click();
    await expect(page.getByText("Cannot reach Bikri. Check your internet connection.")).toBeVisible();
    await neverQueued("payments");

    // row: POST /billing/checkout (denylist; owner-only page — signup user is owner)
    await page.context().setOffline(false);
    await page.goto("/app/settings/billing");
    await expect(page.getByRole("button", { name: "bKash" })).toBeVisible({ timeout: 30_000 });
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "bKash" }).click();
    // billing maps ERR_NETWORK → the ERR_SERVER copy line (billing-view codeText)
    await expect(page.getByText("Something went wrong on our side. Try again.")).toBeVisible();
    await neverQueued("billing checkout");

    // row: POST /auth/* (request-otp) — logged-out device, offline login attempt.
    // The logout lands on /login as a CLIENT-side route with the form already
    // mounted — the attempt goes offline IN PLACE (an offline navigation to
    // /login would miss SHELL_CACHE: the cached entry carries the ?next=
    // query, and the SW's network-first cache match is exact-URL).
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
    await expect(page.getByLabel("Phone or email")).toBeVisible({ timeout: 15_000 });
    await page.context().setOffline(true);
    await page.getByLabel("Phone or email").fill("+8801711111111");
    await page.getByRole("button", { name: "Send code" }).click();
    await expect(page.getByText("Cannot reach Bikri. Check your internet connection.")).toBeVisible();
    expect(await queueSnapshot(page)).toHaveLength(0);
  });

  test("A3: reconnect flush is FIFO (wire order + server truth) with flushing→flushed banner", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadTodayShell(page);
    const seed = await seedTasks(page, 1, `${TAG}A3`);
    await page.reload();
    await expect(await taskCard(page, seed.subject(0))).toBeVisible({ timeout: 20_000 });

    // ONLINE done first (2xx + the undo toast's 4s window), then OFFLINE undo
    // within the window — the queued envelope fires NO toast, so this is the
    // only UI path to an offline undo. Then done again offline: the queue
    // holds [undo t1, done t1] and the flush order decides the server state.
    await doneTask(page, seed.subject(0));
    await expect(page.getByText("Task done", { exact: true })).toBeVisible({ timeout: 5_000 });
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Undo" }).click({ timeout: 3_000 });
    await expect(banner(page)).toContainText("1 saved — will send on reconnect");
    await expect(await taskCard(page, seed.subject(0))).toBeVisible({ timeout: 5_000 });
    await doneTask(page, seed.subject(0));
    await expect(banner(page)).toContainText("2 saved — will send on reconnect");

    // recorder + a one-time delay so the transient flushing state is observable
    const wire: string[] = [];
    await page.route("**/api/v1/activities/**", async (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        wire.push(`${req.method()} ${new URL(req.url()).pathname}`);
        if (wire.length === 1) await new Promise((r) => setTimeout(r, 1200));
      }
      await route.continue();
    });

    await page.context().setOffline(false);
    await expect(banner(page)).toContainText("Sending saved items…");
    await expect(banner(page)).toContainText("2 sent", { timeout: 15_000 });
    await expect(banner(page)).toBeHidden({ timeout: 12_000 }); // flushed auto-dismisses (§5)

    // FIFO on the wire: undo t1 → done t1
    expect(wire).toEqual([
      `POST /api/v1/activities/${seed.taskIds[0]}/undo`,
      `POST /api/v1/activities/${seed.taskIds[0]}/done`,
    ]);
    // server truth proves the ORDER: undo (noop) THEN done → done. A reversed
    // replay (done before undo) would leave the task open.
    const auth = { Authorization: `Bearer ${await bearer(page)}` };
    const t1 = await page.request.get(`${API}/api/v1/activities/${seed.taskIds[0]}`, { headers: auth });
    expect(((await t1.json()).data as { status: string }).status).toBe("done");
    expect((await queueSnapshot(page))).toHaveLength(0);
  });

  test("A4: 500 on replay keeps the entry FAILED with Retry; a clean Retry flushes", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadTodayShell(page);
    const seed = await seedTasks(page, 1, `${TAG}A4`);
    await page.reload();
    await expect(await taskCard(page, seed.subject(0))).toBeVisible({ timeout: 20_000 });

    await page.context().setOffline(true);
    await doneTask(page, seed.subject(0));
    await expect(banner(page)).toContainText("1 saved — will send on reconnect");

    // online with a 500 stub on the replayed done — the auto-flush fails once
    await page.route("**/api/v1/activities/*/done", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      return route.fulfill({ status: 500 });
    });
    await page.context().setOffline(false);
    await expect(banner(page)).toContainText("1 failed to send", { timeout: 15_000 });
    await expect(banner(page).getByRole("button", { name: "Retry" })).toBeVisible();

    // entry KEPT (never dropped), marked failed with the honest code
    let q = await queueSnapshot(page);
    expect(q).toHaveLength(1);
    expect(q[0].status).toBe("failed");
    expect(q[0].lastCode).toBe("ERR_HTTP_500");
    expect(q[0].attempts).toBe(1);

    // the once-per-cycle bound: no auto-loop — nothing changes while we wait
    await page.waitForTimeout(7_000);
    q = await queueSnapshot(page);
    expect(q[0].attempts).toBe(1);
    const auth = { Authorization: `Bearer ${await bearer(page)}` };
    const st = await page.request.get(`${API}/api/v1/activities/${seed.taskIds[0]}`, { headers: auth });
    expect(((await st.json()).data as { status: string }).status).toBe("open"); // 500 was never applied

    // remove the stub → manual Retry → 2xx → flushed, queue empty, server done
    await page.unroute("**/api/v1/activities/*/done");
    await banner(page).getByRole("button", { name: "Retry" }).click();
    await expect(banner(page)).toContainText("1 sent", { timeout: 15_000 });
    await expect(banner(page)).toBeHidden({ timeout: 12_000 });
    expect((await queueSnapshot(page))).toHaveLength(0);
    const done = await page.request.get(`${API}/api/v1/activities/${seed.taskIds[0]}`, { headers: auth });
    expect(((await done.json()).data as { status: string }).status).toBe("done");
  });

  test("A5: outcome table — 2xx/404/409 flush, 422 keeps; send row 404s honestly (seeded entries)", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadTodayShell(page);
    const auth = { Authorization: `Bearer ${await bearer(page)}` };
    const wsA = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("bikri-session") ?? "null") as
        | { state?: { user?: { workspaceId?: string } } }
        | null;
      return raw?.state?.user?.workspaceId ?? "";
    });
    const seed = await seedTasks(page, 1, `${TAG}A5`);
    // a real CALL activity: done on it is the natural 409 (ERR_NOT_TASK)
    const call = await page.request.post(`${API}/api/v1/activities`, {
      headers: auth,
      data: { type: "call", subject: `${TAG}A5 call`, contact_id: seed.contactId },
    });
    expect(call.ok()).toBeTruthy();
    const callId = (await call.json()).data.id as string;
    const missing = "00000000-0000-4000-8000-000000000000";

    // The brief's stub plan, replaced with REAL backend outcomes (stronger):
    // note/task POST bodies, PATCH, DELETE and messages/send have no landed UI
    // trigger, so their queued entries are seeded at the queue's persistence
    // boundary (the zustand persist envelope) and replayed by the real flush.
    const entries = [
      {
        id: crypto.randomUUID(),
        method: "POST",
        path: "/api/v1/activities",
        params: { path: {} },
        body: { type: "note", subject: `${TAG}A5 note`, body: "offline note", contact_id: seed.contactId },
        workspaceId: wsA,
        enqueuedAt: Date.now(),
        status: "queued",
        attempts: 0,
      },
      {
        id: crypto.randomUUID(),
        method: "PATCH",
        path: "/api/v1/activities/{activity_id}",
        params: { path: { activity_id: missing } },
        body: { subject: "edited offline" },
        workspaceId: wsA,
        enqueuedAt: Date.now(),
        status: "queued",
        attempts: 0,
      },
      {
        id: crypto.randomUUID(),
        method: "DELETE",
        path: "/api/v1/activities/{activity_id}",
        params: { path: { activity_id: missing } },
        workspaceId: wsA,
        enqueuedAt: Date.now(),
        status: "queued",
        attempts: 0,
      },
      {
        id: crypto.randomUUID(),
        method: "POST",
        path: "/api/v1/activities/{activity_id}/done",
        params: { path: { activity_id: callId } },
        workspaceId: wsA,
        enqueuedAt: Date.now(),
        status: "queued",
        attempts: 0,
      },
      {
        id: crypto.randomUUID(),
        method: "POST",
        path: "/api/v1/messages/send",
        params: { path: {} },
        body: { contact_id: seed.contactId, body: `${TAG}A5 offline reply` },
        workspaceId: wsA,
        enqueuedAt: Date.now(),
        status: "queued",
        attempts: 0,
      },
      {
        id: crypto.randomUUID(),
        method: "POST",
        path: "/api/v1/activities",
        params: { path: {} },
        body: { type: "note", subject: `${TAG}A5 bad`, contact_id: null, deal_id: null },
        workspaceId: wsA,
        enqueuedAt: Date.now(),
        status: "queued",
        attempts: 0,
      },
    ];
    await page.addInitScript((seeded) => {
      localStorage.setItem(
        "bikri-offline-queue",
        JSON.stringify({ state: { entries: seeded }, version: 0 }),
      );
    }, entries);
    await page.reload();
    await expect(banner(page)).toContainText("1 failed to send", { timeout: 20_000 });

    // 422 row: KEPT (user data never silently dropped); the other five flushed
    const q = await queueSnapshot(page);
    expect(q).toHaveLength(1);
    expect(q[0].status).toBe("failed");
    expect(q[0].lastCode).toBe("ERR_HTTP_422");
    expect(q[0].body).toMatchObject({ subject: `${TAG}A5 bad` });

    // server truth: the note EXISTS (2xx row flushed for real), the call was
    // never done'd (409 flushed-as-noop), and the offline WhatsApp body never
    // landed (404 — no connected channel — flushed-as-noop, honest noop)
    const timeline = await page.request.get(`${API}/api/v1/contacts/${seed.contactId}/timeline`, {
      headers: auth,
    });
    expect(timeline.ok()).toBeTruthy();
    // timeline items are FLAT: {type: "activity"|"message"|..., subject?, body?}
    const items = (await timeline.json()).data.items as Array<{ type?: string; subject?: string; body?: string }>;
    expect(items.some((i) => i.subject === `${TAG}A5 note`)).toBe(true);
    expect(items.some((i) => i.body === `${TAG}A5 offline reply`)).toBe(false);
    const callRow = await page.request.get(`${API}/api/v1/activities/${callId}`, { headers: auth });
    expect((await callRow.json()).data.status).toBeNull();

    // manual Retry on the kept 422 → replayed once more, still kept
    await banner(page).getByRole("button", { name: "Retry" }).click();
    await expect(banner(page)).toContainText("1 failed to send", { timeout: 15_000 });
    const q2 = await queueSnapshot(page);
    expect(q2).toHaveLength(1);
    expect(q2[0].attempts).toBe(2); // auto cycle 1 + the manual Retry
  });

  test("A6: one auto-replay per cycle, no auto-loop, manual Retry fires exactly once more", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await loadTodayShell(page);
    const seed = await seedTasks(page, 1, `${TAG}A6`);
    await page.reload();
    await expect(await taskCard(page, seed.subject(0))).toBeVisible({ timeout: 20_000 });

    await page.context().setOffline(true);
    await doneTask(page, seed.subject(0));
    await expect(banner(page)).toContainText("1 saved — will send on reconnect");

    // counter + blocking 500 — registered AFTER the offline enqueue: a route
    // live during the enqueue would fulfill the POST and the fetch would never
    // REJECT, so nothing would queue
    let fires = 0;
    let block = true;
    await page.route("**/api/v1/activities/*/done", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      fires += 1;
      if (block) return route.fulfill({ status: 500 });
      return route.continue();
    });

    await page.context().setOffline(false);
    await expect(banner(page)).toContainText("1 failed to send", { timeout: 15_000 });
    expect(fires).toBe(1); // exactly ONE auto-replay of the queued entry

    // no auto-loop: the count is stable across a wait; no second cycle runs
    await page.waitForTimeout(7_000);
    expect(fires).toBe(1);

    // unblock → manual Retry → exactly one more fire → flushed, queue empty
    block = false;
    await banner(page).getByRole("button", { name: "Retry" }).click();
    await expect(banner(page)).toContainText("1 sent", { timeout: 15_000 });
    expect(fires).toBe(2);
    expect((await queueSnapshot(page))).toHaveLength(0);
    const auth = { Authorization: `Bearer ${await bearer(page)}` };
    const st = await page.request.get(`${API}/api/v1/activities/${seed.taskIds[0]}`, { headers: auth });
    expect(((await st.json()).data as { status: string }).status).toBe("done");
  });

  test("A7: two-workspace isolation — enqueue stamp, flush refusal, purge on workspace change, logout purge", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loadTodayShell(page);
    const auth = { Authorization: `Bearer ${await bearer(page)}` }; // workspace A's token
    const wsA = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("bikri-session") ?? "null") as
        | { state?: { user?: { workspaceId?: string } } }
        | null;
      return raw?.state?.user?.workspaceId ?? "";
    });
    const seed = await seedTasks(page, 1, `${TAG}A7`);

    // visit A's contacts online (the screen A's cache would have held)
    await page.goto("/app/contacts");
    await expect(page.getByText(`${TAG}A7 contact`).first()).toBeVisible();
    // BOUNDARY (boundary 2 of the report): the API is cross-origin in this boot
    // and sw.js passes cross-origin GETs through BY DESIGN, so bikri-api-*
    // buckets never hold entries here — the purge-on-workspace-change hook is
    // NOT observable via Cache Storage in this topology (it is unit-covered:
    // session.test.ts asserts the purge wiring; sw-register.test.ts the delete
    // behavior). Its OBSERVABLE tenant proof is behavioral below: no A data can
    // reach B (flush refusal + offline fallback + server truths).

    // OFFLINE: the done enqueues, stamped with workspace A AT ENQUEUE (amendment)
    // — load the card ONLINE first (offline reloads carry no data: the API is
    // cross-origin in this boot and the SW passes it through by design)
    await page.goto("/app/today");
    await expect(await taskCard(page, seed.subject(0))).toBeVisible({ timeout: 20_000 });
    await page.context().setOffline(true);
    await doneTask(page, seed.subject(0));
    await expect(banner(page)).toContainText("1 saved — will send on reconnect");
    const q = await queueSnapshot(page);
    expect(q).toHaveLength(1);
    expect(q[0].workspaceId).toBe(wsA);

    // drop the session WITHOUT the logout hook (the shared-device switch
    // arrangement: stale cache + no live session) and reload offline — the
    // guard correctly bounces the sessionless reload to /login and the queue
    // SURVIVES in storage (never silently dropped), while the entry stays
    // QUEUED: no shell is mounted, so no flush can fire without a workspace
    await page.evaluate(() => localStorage.removeItem("bikri-session"));
    await page.reload();
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    const qAfterDrop = await queueSnapshot(page);
    expect(qAfterDrop).toHaveLength(1);
    expect(qAfterDrop[0].status).toBe("queued");
    expect(qAfterDrop[0].workspaceId).toBe(wsA);

    // a different workspace signs in on the same device → setSession sees a
    // workspace change → purgeApiCache() fires. In THIS topology it is
    // unobservable via Cache Storage (no bikri-api-* buckets ever hold entries
    // — cross-origin passthrough, boundary 2); the structural scan below pins
    // that state, and the purge wiring itself is unit-covered (session.test.ts
    // / sw-register.test.ts). B never sees A's data: proven behaviorally below.
    // (Back online first: no banner is mounted on /login, so the reconnect
    // fires no flush — the entry stays QUEUED for B's shell mount.)
    await page.context().setOffline(false);
    await p46Signup(page, { phone: uniquePhone(), origin: OFFLINE_ORIGIN });
    const purged = await cacheScan(page);
    expect(purged.buckets.filter((b) => b.name.startsWith("bikri-api"))).toHaveLength(0);

    // foreign-workspace flush: B's shell mount auto-flushes the still-queued
    // A-stamped entry → the stamp does not match B's workspace → FAILED-KEPT
    // (never sent into B's tenant — a wrongly-sent replay would 404/200
    // cross-tenant and the entry would NOT read ERR_WORKSPACE_CHANGED)
    await expect(banner(page)).toContainText("1 failed to send", { timeout: 20_000 });
    const q2 = await queueSnapshot(page);
    expect(q2).toHaveLength(1);
    expect(q2[0].status).toBe("failed");
    expect(q2[0].lastCode).toBe("ERR_WORKSPACE_CHANGED");
    expect(q2[0].workspaceId).toBe(wsA);

    // Retry under B's session keeps it failed while the mismatch persists
    await banner(page).getByRole("button", { name: "Retry" }).click();
    await expect(banner(page)).toContainText("1 failed to send", { timeout: 15_000 });
    const q3 = await queueSnapshot(page);
    expect(q3[0].attempts).toBe(2);
    const still = await page.request.get(`${API}/api/v1/activities/${seed.taskIds[0]}`, { headers: auth });
    expect(((await still.json()).data as { status: string }).status).toBe("open"); // NEVER sent

    // offline on B's session: no workspace-A rows anywhere — an offline
    // navigation to a never-visited route lands the precached /offline
    // fallback (the honest state; the reload-loop boundary of B3 keeps the
    // visited-route offline check out of here), and no A data can render
    await page.context().setOffline(true);
    await page.goto("/app/reports");
    await expect(page.getByRole("heading", { name: "You're offline", level: 1 })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(`${TAG}A7 contact`)).toHaveCount(0);
    await page.context().setOffline(false);

    // logout variant: UI logout (session clear → purgeApiCache, same
    // unobservability as above) → session gone from storage, no bikri-api
    // buckets before or after (cross-origin topology), shell buckets retained
    await page.goto("/app/today");
    await expect(page.getByRole("heading", { name: "Today", exact: true, level: 1 })).toBeVisible({
      timeout: 30_000,
    });
    const beforeLogout = await cacheScan(page);
    expect(beforeLogout.buckets.some((b) => b.name.startsWith("bikri-shell"))).toBe(true);
    expect(beforeLogout.buckets.filter((b) => b.name.startsWith("bikri-api"))).toHaveLength(0);
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
    const afterLogout = await cacheScan(page);
    expect(afterLogout.buckets.filter((b) => b.name.startsWith("bikri-api"))).toHaveLength(0);
    // the session store's persist tombstone: token and user are GONE (zustand
    // keeps the envelope with nulls — startedAt anchors TTFF by design)
    const sessionState = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("bikri-session") ?? "null") as
        | { state?: { token?: string | null; user?: unknown } }
        | null;
      return { token: raw?.state?.token ?? null, user: raw?.state?.user ?? null };
    });
    expect(sessionState.token).toBeNull();
    expect(sessionState.user).toBeNull();
  });
});
