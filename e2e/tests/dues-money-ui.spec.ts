import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { formatMoney, type Locale, type Numerals } from "../../frontend/lib/format";
import { readOtpFromBackendLog } from "./helpers";

// Money e2e needs the real backend + frontend dev server, which CI does not
// provision (frontend-only e2e job; ledgered for P4 hardening) — P3.5 standing
// ruling, same guard shape as auth-signup/shell.
test.skip(process.env.CI, "money e2e needs the local backend (not provisioned in CI)");

// The config's use.baseURL is the FRONTEND dev server, which does not proxy
// /api/v1 (no rewrites in next.config.ts) — browser pages call the backend
// directly via NEXT_PUBLIC_API_URL, and every API seeding call here targets
// the backend by absolute URL (the same host the config's webServer probes).
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

// Half B of P4.3: the paisa duty (SRS §7 "statement matches UI to the paisa" —
// the authoritative scope is the statement/dashboard DATA surfaces; no PDF is
// invented, doc tension flagged in the ledger). Money is decimal STRINGS on
// the wire and decimal STRINGS in the DOM: no Number()/parseFloat/
// toBeCloseTo anywhere in this file. The frontend renders server strings
// through lib/format.ts only (03_UI_Spec §2: no component hardcodes digits),
// so every rendered money node must equal BOTH the API decimal string
// (normalization: strip ৳/commas, map Bengali digits, string-compare) AND the
// real formatMoney output (round-trip: the formatter is imported here so no
// grouping logic is duplicated). Isolation/authorization are P4.1/P4.2's
// scope; the race is the API half's — this spec owns the RENDERED money.
//
// OTP-limiter budget (04_TRD §4.6, 5/min/IP, in-memory): ONE signup per run
// (2 hits: request+verify), spent on the UI golden path so the browser also
// holds the refresh cookie. Combined with the API half (2 signups) the full
// money suite runs as two Playwright invocations — each boots its OWN fresh
// backend, and a fresh boot zeroes the limiter.

type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

interface DuesRow {
  id: string;
  total: string;
  paid: string;
  balance: string;
  status: string;
  aging: string;
}

interface AddPaymentResult {
  payment_id: string;
  dues_id: string;
  balance: string;
  status: string;
}

function dataOf<T>(envelope: Envelope<T>): T {
  if (!envelope.ok) {
    throw new Error(`unexpected error envelope: ${JSON.stringify(envelope.error)}`);
  }
  return envelope.data;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function postOk<T>(
  request: APIRequestContext,
  path: string,
  token: string,
  body: unknown,
): Promise<T> {
  const response = await request.post(path, { headers: bearer(token), data: body });
  expect(response.status(), `${path} -> ${response.status()}`).toBe(200);
  return dataOf<T>((await response.json()) as Envelope<T>);
}

/** Defensive only (DOMAIN ruling: negatives cannot occur — a minus = defect, fail loud). */
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";

function normalizeMoney(rendered: string, scope: string): string {
  const latin = rendered.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
  expect(
    latin.includes("-"),
    `${scope}: money "${rendered}" carries a minus sign`,
  ).toBe(false);
  return latin.replace(/[৳, \s]/g, "");
}

type MoneyOpts = { locale: Locale; numerals?: Numerals };

/**
 * Paisa-exact rendered-money assert, independent of the formatter AND of the
 * formatter (both, per the brief): toHaveText waits out the skeleton and any
 * CountUp frames (mid-animation strings never equal the settled target —
 * the stepper only renders format(value) of the exact server string at
 * settle, P3.12 fix 1164673), then the settled DOM text must string-equal
 * formatMoney(apiString) and normalize back to the API decimal string.
 */
async function assertMoney(node: Locator, api: string, opts: MoneyOpts, scope: string) {
  const display = formatMoney(api, opts);
  await expect(node, `${scope}: rendered text`).toHaveText(display);
  const text = (await node.textContent()) as string;
  expect(normalizeMoney(text, scope)).toBe(api);
}

/** Pin the locale cookie (same persist envelope lib/locale.ts writes). */
async function pinLocale(page: Page, locale: "bn" | "en") {
  await page.context().addCookies([
    {
      name: "bikri-locale",
      value: encodeURIComponent(JSON.stringify({ state: { locale }, version: 0 })),
      url: "http://localhost:3001",
    },
  ]);
}

const randPhone = () => `+88017${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

/**
 * Signup via the UI golden path (the proven shell.spec/auth-signup strings),
 * then read the bearer out of localStorage["bikri-session"] (frontend/lib/
 * session.ts zustand persist envelope) as the API seeding token — the
 * tenant-leak seed-driver pattern. One signup = one tenant = one dues
 * account, so every dashboard tile is exact single-row arithmetic.
 */
async function signupTenant(page: Page): Promise<string> {
  await pinLocale(page, "en");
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
    state?: { token?: string; user?: { role?: string } };
  };
  expect(parsed.state?.token, "bearer in localStorage session envelope").toBeTruthy();
  expect(parsed.state?.user?.role, "fresh signup is workspace owner").toBe("owner");
  return parsed.state!.token!;
}

/** One contact + one dues account (no advance: the explicit payments are entries #1..#3). */
async function seedDues(request: APIRequestContext, token: string): Promise<DuesRow> {
  const contact = await postOk<{ id: string }>(request, `${API}/api/v1/contacts`, token, {
    name: "Money UI E2E Contact",
  });
  return postOk<DuesRow>(request, `${API}/api/v1/dues`, token, {
    contact_id: contact.id,
    title: DUES_TITLE,
    total: LIFECYCLE.total,
    due_date: LIFECYCLE.dueDate,
  });
}

async function addPayment(
  request: APIRequestContext,
  token: string,
  duesId: string,
  amount: string,
  method: string,
): Promise<AddPaymentResult> {
  return postOk<AddPaymentResult>(
    request,
    `${API}/api/v1/dues/${duesId}/payments`,
    token,
    { amount, method },
  );
}

// SRS §7 lifecycle case, identical to the API half's: paisa-level partials ×2
// + the exact remainder. The fixed far-past due_date pins bucket 90_plus
// deterministically (days overdue only grows — no midnight flake). The MID/
// FINAL tables below are literal server-derived strings: the table IS the
// test (rule 8) — the UI must render exactly these, never recompute.
const LIFECYCLE = {
  total: "125000.55",
  dueDate: "2026-01-01",
  steps: [
    { amount: "0.55", method: "cash", balanceAfter: "125000.00" },
    { amount: "0.55", method: "bkash", balanceAfter: "124999.45" },
    { amount: "124999.45", method: "bank", balanceAfter: "0.00" },
  ],
} as const;

interface UiState {
  label: string;
  paid: string;
  balance: string;
  status: "open" | "settled";
  aging: "current" | "90_plus";
  entries: string[];
  methods: string[];
  /** all five dashboard bucket tiles, keyed like the API summary object */
  buckets: Record<"current" | "1_30" | "31_60" | "61_90" | "90_plus", string>;
}

const MID: UiState = {
  label: "mid-flow (past due_date, balance > 0)",
  paid: "1.10",
  balance: "124999.45",
  status: "open",
  aging: "90_plus",
  entries: ["0.55", "0.55"],
  methods: ["cash", "bkash"],
  buckets: { current: "0.00", "1_30": "0.00", "31_60": "0.00", "61_90": "0.00", "90_plus": "124999.45" },
};

const FINAL: UiState = {
  label: "settled (exact remainder paid)",
  paid: "125000.55",
  balance: "0.00",
  status: "settled",
  aging: "current",
  entries: ["0.55", "0.55", "124999.45"],
  methods: ["cash", "bkash", "bank"],
  buckets: { current: "0.00", "1_30": "0.00", "31_60": "0.00", "61_90": "0.00", "90_plus": "0.00" },
};

// Localized label literals (messages/{en,bn}.json, pinned here so a copy drift
// fails loud): tile headers, bucket/status/method labels, and the statement
// sections' aria-labels — the accessible anchors the money nodes hang on.
interface Labels {
  outstanding: string;
  overdue: string;
  buckets: UiState["buckets"];
  status: Record<UiState["status"], string>;
  methods: Record<"cash" | "bkash" | "bank", string>;
  accountHeading: string;
  balanceHeading: string;
  paymentsHeading: string;
  numeralsToggle: string;
}

const EN: Labels = {
  outstanding: "Total outstanding",
  overdue: "Overdue",
  buckets: { current: "Current", "1_30": "1–30 days", "31_60": "31–60 days", "61_90": "61–90 days", "90_plus": "90+ days" },
  status: { open: "Open", settled: "Settled" },
  methods: { cash: "Cash", bkash: "bKash", bank: "Bank" },
  accountHeading: "Account",
  balanceHeading: "Balance",
  paymentsHeading: "Payments",
  numeralsToggle: "Toggle Bengali numerals",
};

const BN: Labels = {
  outstanding: "মোট বাকি",
  overdue: "সময় পেরিয়েছে",
  buckets: { current: "চলতি", "1_30": "১–৩০ দিন", "31_60": "৩১–৬০ দিন", "61_90": "৬১–৯০ দিন", "90_plus": "৯০+ দিন" },
  status: { open: "খোলা", settled: "পরিশোধিত" },
  methods: { cash: "ক্যাশ", bkash: "বিকাশ", bank: "ব্যাংক" },
  accountHeading: "হিসাব",
  balanceHeading: "ব্যালেন্স",
  paymentsHeading: "লেনদেন",
  numeralsToggle: "বাংলা সংখ্যা পরিবর্তন করুন",
};

// Paisa matrix (brief Half B row 2): en+latin default · bn+Bengali default ·
// bn with the numerals toggled to latin via a REAL UI click on the FR-105
// toggle (components/numerals-toggle.tsx on the landing page). The third row's
// expected display strings are computed by the imported formatMoney — bn
// locale + latin numerals.
const MATRIX = [
  { name: "en + latin (default)", locale: "en" as Locale, numerals: undefined as Numerals | undefined, L: EN, viaToggle: false },
  { name: "bn + Bengali (default)", locale: "bn" as Locale, numerals: undefined as Numerals | undefined, L: BN, viaToggle: false },
  { name: "bn + numerals toggled to latin", locale: "bn" as Locale, numerals: "latin" as Numerals, L: BN, viaToggle: true },
];

const DUES_TITLE = "Money UI E2E dues";

/** Summary/bucket tile: div.grid > div[header] > p(amount) — the tile's second p. */
function tileAmount(root: Locator, L: Labels, header: string): Locator {
  return root.locator("div.grid > div").filter({ hasText: header }).locator("p").nth(1);
}

async function walkDashboard(page: Page, L: Labels, opts: MoneyOpts, state: UiState) {
  const root = page.getByTestId("dues-dashboard");
  await expect(root).toBeVisible();
  // outstanding + overdue tiles (both equal the row balance: mid-flow the only
  // bucket is 90_plus; settled everything is 0.00)
  await assertMoney(tileAmount(root, L, L.outstanding), state.balance, opts, "dashboard outstanding tile");
  await assertMoney(tileAmount(root, L, L.overdue), state.balance, opts, "dashboard overdue tile");
  // all five aging buckets — server-assigned, FE never recomputes
  for (const [bucket, amount] of Object.entries(state.buckets)) {
    await assertMoney(
      tileAmount(root, L, L.buckets[bucket as keyof UiState["buckets"]]),
      amount,
      opts,
      `dashboard bucket ${bucket}`,
    );
  }
  // the per-customer row: balance + server-assigned status/aging badges
  const row = root.locator("tr").filter({ hasText: DUES_TITLE });
  await assertMoney(row.locator("td").nth(1), state.balance, opts, "dashboard row balance");
  await expect(row.locator("td").nth(2)).toHaveText(L.status[state.status]);
  await expect(row.locator("td").nth(3)).toHaveText(L.buckets[state.aging]);
}

async function walkStatement(page: Page, L: Labels, opts: MoneyOpts, state: UiState, duesId: string) {
  await page.goto(`/app/dues/${duesId}`);
  const root = page.getByTestId("dues-statement");
  await expect(root).toBeVisible();

  // header badges: the server's status/aging, rendered verbatim
  const header = root.locator(`section[aria-label="${L.accountHeading}"]`);
  await expect(header).toContainText(L.status[state.status]);
  await expect(header).toContainText(L.buckets[state.aging]);

  // balance card: CountUp settles on the exact server string (fresh load has
  // no animation; toHaveText would wait one out anyway)
  const balanceSection = root.locator(`section[aria-label="${L.balanceHeading}"]`);
  await assertMoney(
    balanceSection.locator(`span[aria-label="${L.balanceHeading}"]`),
    state.balance,
    opts,
    "statement balance",
  );
  // total/paid line: both formatted strings present paisa-exact, no minus
  const paidLine = balanceSection.locator("p").last();
  await expect(paidLine).toContainText(formatMoney(state.paid, opts));
  await expect(paidLine).toContainText(formatMoney(LIFECYCLE.total, opts));
  const lineText = (await paidLine.textContent()) as string;
  expect(normalizeMoney(lineText, "statement total/paid line").includes("-")).toBe(false);

  // payment entries ASCENDING with per-payment amounts + method labels
  const entries = root.locator(`section[aria-label="${L.paymentsHeading}"] ul > li`);
  await expect(entries).toHaveCount(state.entries.length);
  for (const [index, amount] of state.entries.entries()) {
    await assertMoney(entries.nth(index).locator("span").first(), amount, opts, `statement entry #${index + 1}`);
    await expect(entries.nth(index)).toContainText(L.methods[state.methods[index] as "cash" | "bkash" | "bank"]);
  }
}

async function walkMatrixRow(
  page: Page,
  row: (typeof MATRIX)[number],
  state: UiState,
  duesId: string,
) {
  await test.step(`matrix row "${row.name}" — ${state.label}`, async () => {
    await pinLocale(page, row.locale);
    // start every row from "follow the locale" (null), so defaults and the
    // toggle click are deterministic across the repeated walks
    await page.evaluate((key) => localStorage.removeItem(key), "bikri-numerals");
    if (row.viaToggle) {
      // FR-105 via the real control: the landing toggle's sample digits are
      // the live preference (bn default → Bengali sample; after the click the
      // persisted preference is latin and the sample flips to 123).
      await page.goto("/");
      const toggle = page.getByRole("button", { name: row.L.numeralsToggle, exact: true });
      await expect(toggle).toHaveText("১২৩");
      await toggle.click();
      await expect(toggle).toHaveText("123");
    }
    await page.goto("/app/dues");
    await walkDashboard(page, row.L, { locale: row.locale, numerals: row.numerals }, state);
    await walkStatement(page, row.L, { locale: row.locale, numerals: row.numerals }, state, duesId);
  });
}

test("statement matches UI to the paisa across the locale × numerals matrix (SRS §7)", async ({
  page,
  request,
}) => {
  const token = await signupTenant(page);
  const dues = await seedDues(request, token);
  expect(dues.total).toBe(LIFECYCLE.total);
  expect(dues.paid).toBe("0.00");
  expect(dues.balance).toBe(LIFECYCLE.total);
  expect(dues.status).toBe("open");
  expect(dues.aging).toBe("90_plus");

  // payments #1–#2 via API (seed through the request context per the brief):
  // each response balance is a literal table string, asserted before the UI walk
  for (const step of LIFECYCLE.steps.slice(0, 2)) {
    const paid = await addPayment(request, token, dues.id, step.amount, step.method);
    expect(paid.balance).toBe(step.balanceAfter);
    expect(paid.status).toBe("open");
  }
  for (const row of MATRIX) await walkMatrixRow(page, row, MID, dues.id);

  // payment #3: the exact remainder → settled; response pins the FINAL strings
  const settleStep = LIFECYCLE.steps[2];
  const settle = await addPayment(request, token, dues.id, settleStep.amount, settleStep.method);
  expect(settle.balance).toBe(settleStep.balanceAfter);
  expect(settle.status).toBe(FINAL.status);
  for (const row of MATRIX) await walkMatrixRow(page, row, FINAL, dues.id);
});
