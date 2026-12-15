import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page, type Response } from "@playwright/test";
import { pinLocaleEn, readOtpFromBackendLog } from "./helpers";

// Tenant-leak UI deep-links (P4.1 wave 2): a stranger session deep-linking
// /app/* must never render another tenant's datum. The backend + DB are not
// provisioned in CI (frontend-only e2e job, ledgered for P4 hardening) — same
// guard shape as auth-signup/shell/dues-money-api.
//
// FRONTEND DEFECTS this suite confirmed (reported to the controller; frontend/
// is frozen for this task, so the fixes are NOT shipped here — the rows stay
// red against the current frontend and must go green after the FE fix round):
//
// FE-2 (blocks every row): an authenticated COLD load of any /app/* URL
// bounces /app/X -> /login?next=%2FX -> /app/today deterministically. Root
// cause: AppGuard's `useSessionStore((s) => s.token)` reads the
// useSyncExternalStore SERVER snapshot (zustand persist's pre-hydration
// initial state, token null) during the hydration render, and its
// `if (!token) router.replace(loginRedirectPath(pathname))` effect fires once
// with that stale null BEFORE the post-hydration re-render; nothing navigates
// back and AuthGuard on /login lands the session on /app/today (next is
// dropped). Consequence: the deep-linked route never mounts in a document
// load — bookmark/refresh of any /app/* page also lands on the dashboard.
// Suggested fix (controller's): gate the redirect on the store having
// hydrated (`useSessionStore.persist.hasHydrated()` in the effect deps).
//
// FE-1 (blocks row 01): /app/contacts crashes with "useToast outside
// ToastProvider" — see the row 01 block below.
test.skip(process.env.CI, "tenant-leak UI e2e needs the local backend (not provisioned in CI)");

// The whole matrix shares one A/B world (two real signup→OTP sessions + one
// API-seeded marker set), so signups stay at TWO per run: the auth limiter is
// 5 OTP hits/min/IP with no X-Forwarded-For isolation (04_TRD §4.6) and every
// spec on this machine shares that budget. Serial mode keeps the 14 rows in
// one worker so the module-level world is built exactly once; a row failure
// cancels the rest (never rerun-and-pass — a red row is a defect report).
test.describe.configure({ mode: "serial" });

// The config's use.baseURL is the frontend dev server, which does not proxy
// /api/v1 — seeding goes straight to the backend by absolute URL (the host
// the config's backend webServer probes on /healthz). APIRequestContext with
// the session bearer is test plumbing per the brief — lib/ and the app's own
// fetch are untouched (rule 6 holds).
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

const mk = (tag: string) => `LEAKPROBE-${tag}-${Math.random().toString(36).slice(2, 10)}`;
const randPhone = () => `+88017${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const pastIso = () => new Date(Date.now() - 90 * 60_000).toISOString();

type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

async function api<T>(
  request: APIRequestContext,
  method: "GET" | "POST" | "PATCH",
  path: string,
  token: string,
  body?: unknown,
): Promise<T> {
  const res = await request.fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { data: body }),
  });
  expect(res.ok(), `${method} ${path} -> ${res.status()}: ${await res.text()}`).toBe(true);
  return ((await res.json()) as Envelope<T>).data;
}

type Session = {
  ctx: BrowserContext;
  token: string;
  userId: string;
  /** The signup phone doubles as the members-page identity probe (P3.7: phone IS the display handle). */
  phone: string;
};

/**
 * Real signup → OTP → onboarding wizard → the shell (the signupIntoShell
 * golden path from shell.spec; the literal labels are that spec's proven
 * strings, not leak assertions). Ends by reading the bearer from
 * localStorage["bikri-session"] (frontend/lib/session.ts zustand persist
 * envelope) — the seed driver for the whole matrix.
 */
async function signupSession(browser: Browser): Promise<Session> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await pinLocaleEn(page);
  const phone = randPhone();
  await page.goto("/signup");
  await page.getByLabel("Phone (Bangladesh) or email").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/verify\?target=/);
  const code = await readOtpFromBackendLog(phone);
  await page.getByLabel("6-digit code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Verify & continue" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  // FR-1001: language mandatory, steps 2–5 skippable; the last "Skip for
  // now" is finish() → owner_onboarded → the shell.
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Skip for now" }).click();
  }
  await expect(page).toHaveURL(/\/app\/today$/);
  const raw = await page.evaluate((key) => localStorage.getItem(key), "bikri-session");
  const parsed = JSON.parse(raw ?? "{}") as {
    state?: { token?: string; user?: { userId?: string; role?: string } };
  };
  expect(parsed.state?.token, "bearer in localStorage session envelope").toBeTruthy();
  expect(parsed.state?.user?.userId, "userId in session envelope").toBeTruthy();
  expect(parsed.state?.user?.role, "fresh signup is workspace owner").toBe("owner");
  await page.close(); // context stays; every row opens a fresh page in it
  return {
    ctx,
    token: parsed.state!.token!,
    userId: parsed.state!.user!.userId!,
    phone,
  };
}

type IdName = { id: string; name: string };

type World = {
  a: Session;
  b: Session;
  aWs: { id: string; name: string };
  bWs: { id: string; name: string };
  aContact: IdName;
  bContact: IdName;
  aTask: { id: string; subject: string };
  bTask: { id: string; subject: string };
  aPipe: IdName & { stageId: string };
  bPipe: IdName & { stageId: string };
  aDeal: { id: string; title: string };
  bDeal: { id: string; title: string; value: string };
  aDues: { id: string; title: string };
  bDues: { id: string; title: string };
  aInvoice: { id: string; subscriptionId: string };
  bInvoice: { id: string; subscriptionId: string };
};

/** Every id/name owned by tenant B — the absence probes (rows 11–13 sweeps). */
function bProbes(w: World): string[] {
  const ids = [
    w.bContact.id, w.bTask.id, w.bPipe.id, w.bDeal.id, w.bDues.id,
    w.bInvoice.id, w.bInvoice.subscriptionId, w.bWs.id, w.b.userId,
  ];
  // audit/members tables render 8-char id prefixes — probe those in the DOM too
  const prefixes = ids.map((id) => id.slice(0, 8));
  return [
    ...ids,
    w.bContact.name, w.bTask.subject, w.bPipe.name, w.bDeal.title,
    w.bDues.title, w.bWs.name, w.b.phone,
    ...prefixes,
  ];
}

async function seedWorld(browser: Browser, request: APIRequestContext): Promise<World> {
  const a = await signupSession(browser);
  const b = await signupSession(browser);

  // Workspace identity: names are owner-writable (row 14's probe pair); ids
  // ride every members/audit sweep.
  const aWs = await api<{ id: string; name: string | null }>(request, "GET", "/api/v1/workspace", a.token);
  const bWs = await api<{ id: string; name: string | null }>(request, "GET", "/api/v1/workspace", b.token);
  const aWsName = mk("a-ws");
  const bWsName = mk("b-ws");
  await api(request, "PATCH", "/api/v1/workspace", a.token, { name: aWsName });
  await api(request, "PATCH", "/api/v1/workspace", b.token, { name: bWsName });

  // Contacts: the owner's signup phone is the contact phone, so a leaked B
  // contact shows the unique B phone in both DOM and payloads.
  const aContact = await api<IdName>(request, "POST", "/api/v1/contacts", a.token, {
    name: mk("a-con"), primary_phone: a.phone,
  });
  const bContact = await api<IdName>(request, "POST", "/api/v1/contacts", b.token, {
    name: mk("b-con"), primary_phone: b.phone,
  });

  // Open tasks due 90 minutes ago: always inside GET /activities/today
  // (due_at < next Dhaka midnight, overdue block) in any run timezone.
  const aTask = await api<{ id: string; subject: string }>(request, "POST", "/api/v1/activities", a.token, {
    type: "task", subject: mk("a-task"), contact_id: aContact.id, due_at: pastIso(),
  });
  const bTask = await api<{ id: string; subject: string }>(request, "POST", "/api/v1/activities", b.token, {
    type: "task", subject: mk("b-task"), contact_id: bContact.id, due_at: pastIso(),
  });

  const aPipe = await api<{ id: string; name: string; stages: { id: string }[] }>(
    request, "POST", "/api/v1/pipelines", a.token,
    { name: mk("a-pipe"), stages: [{ name: "Lead" }, { name: "Qual" }, { name: "Won" }] },
  );
  const bPipe = await api<{ id: string; name: string; stages: { id: string }[] }>(
    request, "POST", "/api/v1/pipelines", b.token,
    { name: mk("b-pipe"), stages: [{ name: "Lead" }, { name: "Qual" }, { name: "Won" }] },
  );

  // Distinct-value probe (row 6): B's deal value is huge so it can never be
  // confused with A's own number; A's deal is the A-side dashboard/board control.
  const aDeal = await api<{ id: string; title: string }>(request, "POST", "/api/v1/deals", a.token, {
    title: mk("a-deal"), value: "1234.50", pipeline_id: aPipe.id, stage_id: aPipe.stages[0].id,
  });
  const bDeal = await api<{ id: string; title: string }>(request, "POST", "/api/v1/deals", b.token, {
    title: mk("b-deal"), value: "9999999.00", pipeline_id: bPipe.id, stage_id: bPipe.stages[0].id,
  });

  const aDues = await api<{ id: string; title: string }>(request, "POST", "/api/v1/dues", a.token, {
    contact_id: aContact.id, title: mk("a-dues"), total: "300.00", due_date: "2026-01-01",
  });
  const bDues = await api<{ id: string; title: string }>(request, "POST", "/api/v1/dues", b.token, {
    contact_id: bContact.id, title: mk("b-dues"), total: "500.00", due_date: "2026-01-01",
  });

  // Owner manual invoices (FR-904): the plan is the only body field, so the
  // invoice/subscription ids are the leak probes — plan prices render
  // publicly in the plans catalog and can never act as probes.
  const aInvoice = await api<{ id: string; subscription_id: string }>(
    request, "POST", "/api/v1/billing/manual-invoice", a.token, { plan: "starter" },
  );
  const bInvoice = await api<{ id: string; subscription_id: string }>(
    request, "POST", "/api/v1/billing/manual-invoice", b.token, { plan: "pro" },
  );

  return {
    a, b,
    aWs: { id: aWs.id, name: aWsName },
    bWs: { id: bWs.id, name: bWsName },
    aContact, bContact,
    aTask, bTask,
    aPipe: { id: aPipe.id, name: aPipe.name, stageId: aPipe.stages[0].id },
    bPipe: { id: bPipe.id, name: bPipe.name, stageId: bPipe.stages[0].id },
    aDeal, bDeal: { id: bDeal.id, title: bDeal.title, value: "9999999.00" },
    aDues, bDues,
    aInvoice: { id: aInvoice.id, subscriptionId: aInvoice.subscription_id },
    bInvoice: { id: bInvoice.id, subscriptionId: bInvoice.subscription_id },
  };
}

let worldPromise: Promise<World> | null = null;

/** Lazy one-per-run world: serial mode guarantees a single caller wins the race. */
function world(browser: Browser, request: APIRequestContext): Promise<World> {
  worldPromise ??= seedWorld(browser, request);
  return worldPromise;
}

/**
 * Capture every /api/v1 response body the page receives. Marker absence is
 * asserted against DOM text AND these payloads (the brief: never in the DOM,
 * never in any network payload the page received).
 */
function capture(page: Page) {
  const pending: Promise<string>[] = [];
  const onResponse = (response: Response) => {
    if (response.url().includes("/api/v1/")) {
      pending.push(response.text().catch(() => ""));
    }
  };
  return {
    arm: () => page.on("response", onResponse),
    drain: async (): Promise<string> => {
      const bodies = await Promise.all(pending);
      return bodies.join("\n");
    },
  };
}

/** Let in-flight XHRs land before draining payloads (TanStack does not poll). */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => {});
}

/** Anti-leak: needle must be absent from the rendered DOM and every captured payload. */
async function assertNoLeak(page: Page, payload: Promise<string>, needles: string[]): Promise<void> {
  const dom = await page.locator("main").textContent();
  const bodies = await payload;
  for (const needle of needles) {
    expect(dom, `LEAK in DOM: "${needle}"`).not.toContain(needle);
    expect(bodies, `LEAK in network payload: "${needle}"`).not.toContain(needle);
  }
}

// Row 2 — /app/contacts/{B-id} detail: A gets the not-found affordance, never B's 360.
test("row 02 contact detail: A deep-linking B's contact gets not-found", async ({ browser, request }) => {
  const w = await world(browser, request);
  const detailUrl = `/app/contacts/${w.bContact.id}`;

  const bPage = await w.b.ctx.newPage();
  await bPage.goto(detailUrl);
  await expect(bPage.locator("main")).toContainText(w.bContact.name); // B renders its own 360
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto(detailUrl);
  await settle(aPage); // let the detail query land before judging the affordance
  await expect(aPage.locator("main section[aria-label]").first()).toBeVisible(); // not-found EmptyState affordance
  expect(aPage.url()).toMatch(new RegExp(`/app/contacts/${w.bContact.id}$`));
  await assertNoLeak(aPage, payloads.drain(), [w.bContact.name, w.bContact.id, w.b.phone]);
  await aPage.close();
});

// Row 3 — /app/contacts/{A-id} 360 timeline: the UNION never carries B events.
test("row 03 contact timeline: A's 360 renders A events only", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto(`/app/contacts/${w.bContact.id}`);
  await expect(bPage.locator("main")).toContainText(w.bTask.subject); // B timeline renders B's event
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto(`/app/contacts/${w.aContact.id}`);
  await expect(aPage.locator("main")).toContainText(w.aTask.subject); // A control: timeline renders A's event
  await settle(aPage);
  expect(aPage.url()).toMatch(new RegExp(`/app/contacts/${w.aContact.id}$`));
  await assertNoLeak(aPage, payloads.drain(), [w.bTask.subject, w.bTask.id, w.bContact.name, w.bContact.id]);
  await aPage.close();
});

// Row 4 — /app/pipeline picker: B's marker pipeline listed for B only.
test("row 04 pipeline picker: A sees only A pipelines", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto("/app/pipeline");
  await expect(bPage.locator("main")).toContainText(w.bPipe.name);
  expect(bPage.url()).toMatch(/\/app\/pipeline$/);
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/pipeline");
  await expect(aPage.locator("main")).toContainText(w.aPipe.name);
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/pipeline$/);
  await assertNoLeak(aPage, payloads.drain(), [w.bPipe.name, w.bPipe.id, w.bPipe.stageId]);
  await aPage.close();
});

// Row 5 — /app/pipeline/{B-id} board: the id is not in A's pipeline list, so
// the board renders its no-pipeline affordance and no B deal card.
test("row 05 pipeline board: A deep-linking B's board gets the empty affordance", async ({ browser, request }) => {
  const w = await world(browser, request);
  const boardUrl = `/app/pipeline/${w.bPipe.id}`;

  const bPage = await w.b.ctx.newPage();
  await bPage.goto(boardUrl);
  await expect(bPage.locator("main")).toContainText(w.bDeal.title); // B renders its own board card
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto(boardUrl);
  await settle(aPage);
  await expect(aPage.locator("main section[aria-label]").first()).toBeVisible(); // board's no-pipeline affordance
  expect(aPage.url()).toMatch(new RegExp(`/app/pipeline/${w.bPipe.id}$`));
  await assertNoLeak(aPage, payloads.drain(), [w.bPipe.name, w.bPipe.id, w.bDeal.title, w.bDeal.id, w.bDeal.value]);
  await aPage.close();
});

// Row 6 — /app dashboard: KPI/funnel aggregates carry A's values, never B's.
test("row 06 dashboard: A's KPIs never carry B's deal value", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  const bPayloads = capture(bPage);
  bPayloads.arm();
  await bPage.goto("/app");
  await expect(bPage.locator("main")).toContainText("99,99,999"); // B control: its ৳9,999,999.00 KPI renders
  const bBodies = await bPayloads.drain();
  expect(bBodies).toContain(w.bDeal.value); // payload-level control: the raw decimal the KPI was built from
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app");
  await expect(aPage.locator("main")).toContainText("1,234.50"); // A control: its own KPI renders
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app$/);
  await assertNoLeak(aPage, payloads.drain(), [w.bDeal.title, w.bDeal.id, w.bDeal.value, "99,99,999"]);
  await aPage.close();
});

// Row 7 — /app/today: assignee-scoped task list.
test("row 07 today: A's list renders A's task only", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto("/app/today");
  await expect(bPage.locator("main")).toContainText(w.bTask.subject);
  expect(bPage.url()).toMatch(/\/app\/today$/);
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/today");
  await expect(aPage.locator("main")).toContainText(w.aTask.subject);
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/today$/);
  await assertNoLeak(aPage, payloads.drain(), [w.bTask.subject, w.bTask.id]);
  await aPage.close();
});

// Row 8 — /app/dues dashboard: per-tenant rows and summary.
test("row 08 dues dashboard: A's rows only", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto("/app/dues");
  await expect(bPage.getByTestId("dues-dashboard")).toBeVisible();
  await expect(bPage.locator("main")).toContainText(w.bContact.name); // rows render contact handles
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/dues");
  await expect(aPage.getByTestId("dues-dashboard")).toBeVisible();
  await expect(aPage.locator("main")).toContainText(w.aContact.name);
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/dues$/);
  await assertNoLeak(aPage, payloads.drain(), [w.bContact.name, w.bContact.id, w.bDues.id, w.bDues.title, w.b.phone]);
  await aPage.close();
});

// Row 9 — /app/dues/{B-id} statement: A gets the error affordance, never B's balances.
test("row 09 dues statement: A deep-linking B's statement gets the error banner", async ({ browser, request }) => {
  const w = await world(browser, request);
  const statementUrl = `/app/dues/${w.bDues.id}`;

  const bPage = await w.b.ctx.newPage();
  const bPayloads = capture(bPage);
  bPayloads.arm();
  await bPage.goto(statementUrl);
  await expect(bPage.getByTestId("dues-statement")).toBeVisible(); // B renders its own statement
  await settle(bPage); // the wrapper testid renders pre-data — drain only after queries land
  expect(await bPayloads.drain()).toContain(w.bDues.title); // payload control
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto(statementUrl);
  await expect(aPage.locator("main [role=alert]")).toBeVisible(); // ERR_NOT_FOUND ErrorBanner affordance
  await settle(aPage);
  expect(aPage.url()).toMatch(new RegExp(`/app/dues/${w.bDues.id}$`));
  await assertNoLeak(aPage, payloads.drain(), [w.bDues.title, w.bDues.id, w.bContact.name]);
  await aPage.close();
});

// Row 10 — /app/inbox: PINNED — the only writer of lead_inbox is the WhatsApp
// webhook tenant-resolved from a channel_accounts row, and no API route
// creates channels (connect_channel is unrouted, embedded-signup gated), so a
// B inbox entry cannot be seeded through the sanctioned bearer-only surface.
// The row ships with everything assertable: both sessions render the triage
// route stably, A's payloads carry no inbox rows at all.
test("row 10 inbox: A deep-links the triage route stably (B seed unseedable — pinned)", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto("/app/inbox");
  await expect(bPage.locator("main section").first()).toBeVisible(); // list region renders (B's own, empty)
  expect(bPage.url()).toMatch(/\/app\/inbox$/);
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/inbox");
  await expect(aPage.locator("main section").first()).toBeVisible();
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/inbox$/);
  const bodies = await payloads.drain();
  expect(bodies).not.toContain('"items":[{'); // A's inbox collection is empty — nothing foreign to render
  await aPage.close();
});

// Row 11 — /app/settings/members: B's membership is inherently invisible;
// identity handles are phones (P3.7).
test("row 11 members: A sees only A members", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto("/app/settings/members");
  await expect(bPage.locator("main")).toContainText(w.b.phone); // B control: its own membership renders
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/settings/members");
  await expect(aPage.locator("main")).toContainText(w.a.phone);
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/settings\/members$/);
  await assertNoLeak(aPage, payloads.drain(), [w.b.phone, w.b.userId]);
  await aPage.close();
});

// Row 12 — /app/settings/audit: actor/entity cells render id prefixes; the
// tenant sweep asserts zero B ids anywhere in A's audit page.
test("row 12 audit: A's audit table never carries B rows", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  const bPayloads = capture(bPage);
  bPayloads.arm();
  await bPage.goto("/app/settings/audit");
  await expect(bPage.locator("main tbody tr").first()).toBeVisible(); // B control: its login audit row renders
  expect(await bPayloads.drain()).toContain(w.b.userId); // payload control: B's actor id
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/settings/audit");
  await expect(aPage.locator("main tbody tr").first()).toBeVisible(); // A control: A's own audit rows render
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/settings\/audit$/);
  const bodies = await payloads.drain();
  expect(bodies).toContain(w.a.userId); // A's actor id present — the table is real
  await assertNoLeak(aPage, Promise.resolve(bodies), bProbes(w));
  await aPage.close();
});

// Row 13 — /app/settings/billing: subscription/invoices are tenant-scoped;
// invoice ids are the probes (plan prices are public catalog data).
test("row 13 billing: A's billing page never carries B invoice ids", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  const bPayloads = capture(bPage);
  bPayloads.arm();
  await bPage.goto("/app/settings/billing");
  await expect(bPage.locator("main ul li").first()).toBeVisible(); // billing content renders
  await settle(bPage); // invoices can land after the usage list — drain only after queries land
  const bBodies = await bPayloads.drain();
  expect(bBodies).toContain(w.bInvoice.id); // payload control
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/settings/billing");
  await expect(aPage.locator("main ul li").first()).toBeVisible(); // A control: A's invoice row renders
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/settings\/billing$/);
  const bodies = await payloads.drain();
  expect(bodies).toContain(w.aInvoice.id); // A's invoice present — the list is real
  await assertNoLeak(aPage, Promise.resolve(bodies), [
    w.bInvoice.id, w.bInvoice.subscriptionId, w.bWs.id,
  ]);
  await aPage.close();
});

// Row 14 — /app/settings/workspace (control row): renders the JWT tenant's
// name, never the other membership's.
test("row 14 workspace: A's page renders A's workspace name only", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage();
  await bPage.goto("/app/settings/workspace");
  await expect(bPage.locator("main")).toContainText(w.bWs.name); // B control: its own name renders
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/settings/workspace");
  await expect(aPage.locator("main")).toContainText(w.aWs.name);
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/settings\/workspace$/);
  await assertNoLeak(aPage, payloads.drain(), [w.bWs.name, w.bWs.id]);
  await aPage.close();
});

// NOTE (run order): serial mode aborts remaining tests on the first failure.
// Row 01's cell is a CONFIRMED frontend defect (see its comment block below)
// and is placed LAST in execution order so the other 13 rows still produce
// evidence; matrix numbering and assertions are untouched — the cell stays
// red and is reported to the controller (no skip, no weakened probe).

// Row 1 — /app/contacts list: B's marker contact visible to B, never to A.
//
// DEFECT (found by this cell, reported to the controller — frontend/ is
// frozen for this task, so the fix is NOT shipped here): /app/contacts
// crashes on render with "useToast outside ToastProvider" before any data
// query. contacts-view.tsx renders <ToastProvider> inside the return of
// ContactsViewInner (the same component that calls useToast()), so the hook
// user sits OUTSIDE the provider subtree — the exact inverse of the correct
// house pattern used by contact-detail.tsx, today-screen.tsx,
// dashboard-view.tsx and kanban (default export wraps the Inner). The route
// crashes cold AND on client navigation; P3.8's component tests masked it by
// mounting the view inside a test-side provider. Until the one-line wrap fix
// lands, this cell fails at the B-positive control below — a red row is the
// defect marker, not a flake: do not rerun-and-pass.
test("row 01 contacts list: A's list renders only A's rows", async ({ browser, request }) => {
  const w = await world(browser, request);

  const bPage = await w.b.ctx.newPage(); // B-positive control: same route renders the marker
  await bPage.goto("/app/contacts");
  await expect(bPage.locator("main")).toContainText(w.bContact.name);
  expect(bPage.url()).toMatch(/\/app\/contacts$/);
  await bPage.close();

  const aPage = await w.a.ctx.newPage();
  const payloads = capture(aPage);
  payloads.arm();
  await aPage.goto("/app/contacts");
  await expect(aPage.locator("main")).toContainText(w.aContact.name); // A control: real data, not an empty mask
  await settle(aPage);
  expect(aPage.url()).toMatch(/\/app\/contacts$/); // stable URL — no crash, no redirect loop
  await assertNoLeak(aPage, payloads.drain(), [w.bContact.name, w.bContact.id, w.b.phone]);
  await aPage.close();
});
