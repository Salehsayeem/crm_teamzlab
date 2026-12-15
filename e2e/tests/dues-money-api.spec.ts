import { expect, test, type APIRequestContext } from "@playwright/test";
import { formatMoney } from "../../frontend/lib/format";
import { readOtpFromBackendLog } from "./helpers";

// Money e2e needs the real backend + DB, which CI does not provision
// (frontend-only e2e job; ledgered for P4 hardening) — P3.5 standing ruling,
// same guard shape as auth-signup/shell.
test.skip(process.env.CI, "money e2e needs the local backend (not provisioned in CI)");

// The config's use.baseURL is the FRONTEND dev server (localhost:3000), which
// does not proxy /api/v1 — Half A has no browser, so every call here targets
// the backend by absolute URL (the same host the config's backend webServer
// probes on /healthz).
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

// CLAUDE.md rule 2 made falsifiable over real HTTP: money is NUMERIC/Decimal —
// on the wire it is decimal STRINGS (as_money quantizes to 2 places) and every
// assertion below is an exact string equality. No Number()/parseFloat/
// toBeCloseTo anywhere in this file: converting any money value to a JS number
// here would be a bug, not a shortcut. Balance is never stored — the server
// derives it (total − Σ payments) and is the sole authority; the overpayment
// guard is the locked payments_no_overpay trigger + its app-side mirror
// (05_Schema §2, FR-602). Isolation/authorization are P4.1/P4.2's scope —
// each run signs up a fresh tenant only so single-row arithmetic makes every
// summary equality exact; no RLS/permission re-testing here (SRS §7).

type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

interface PaymentEntry {
  id: string;
  amount: string;
  method: string;
}

interface DuesRow {
  id: string;
  contact_id: string;
  title: string;
  total: string;
  paid: string;
  balance: string;
  status: string;
  due_date: string | null;
  aging: string;
  payments?: PaymentEntry[];
}

interface AddPaymentResult {
  payment_id: string;
  dues_id: string;
  balance: string;
  status: string;
}

interface DuesDashboard {
  summary: Record<string, string>;
  items: DuesRow[];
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

async function getOk<T>(request: APIRequestContext, path: string, token: string): Promise<T> {
  const response = await request.get(path, { headers: bearer(token) });
  expect(response.status(), `${path} -> ${response.status()}`).toBe(200);
  return dataOf<T>((await response.json()) as Envelope<T>);
}

/** Defensive only (DOMAIN ruling: negatives cannot occur — a minus = defect, fail loud). */
function expectNoMinus(scope: string, values: string[]) {
  for (const value of values) {
    expect(value.startsWith("-"), `${scope}: money string "${value}" carries a minus sign`).toBe(
      false,
    );
  }
}

/** Ascending compare for non-negative fixed-2dp decimal strings — string math only. */
function byDecimal(a: string, b: string): number {
  const [intA] = a.split(".");
  const [intB] = b.split(".");
  if (intA.length !== intB.length) return intA.length - intB.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Fresh tenant per test (unique random phone: the OTP cooldown is 60s per target). */
async function signupTenant(request: APIRequestContext): Promise<string> {
  const phone = `+88017${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
  const requested = await request.post(`${API}/api/v1/auth/otp/request`, {
    data: { target: phone, purpose: "signup" },
  });
  expect(requested.status(), "otp request").toBe(200);
  const code = await readOtpFromBackendLog(phone);
  const verified = await request.post(`${API}/api/v1/auth/otp/verify`, {
    data: { target: phone, purpose: "signup", code, workspace_name: "Money E2E" },
  });
  expect(verified.status(), "otp verify").toBe(200);
  return dataOf<{ access_token: string }>(
    (await verified.json()) as Envelope<{ access_token: string }>,
  ).access_token;
}

/** One contact + one dues account (no advance: the explicit payments are entries #1..#n). */
async function seedDues(
  request: APIRequestContext,
  token: string,
  total: string,
  dueDate?: string,
): Promise<DuesRow> {
  const contact = await postOk<{ id: string }>(request, `${API}/api/v1/contacts`, token, {
    name: "Money E2E Contact",
  });
  return postOk<DuesRow>(request, `${API}/api/v1/dues`, token, {
    contact_id: contact.id,
    title: "Money E2E dues",
    total,
    ...(dueDate ? { due_date: dueDate } : {}),
  });
}

// SRS §7 lifecycle case: paisa-level partials ×2 + the exact remainder. The
// fixed far-past due_date pins bucket 90_plus deterministically (days overdue
// only grows — no midnight flake). Every paid/balance string below is literal:
// the table IS the test (rule 8).
const LIFECYCLE = {
  total: "125000.55",
  dueDate: "2026-01-01",
  steps: [
    {
      amount: "0.55",
      method: "cash",
      paid: "0.55",
      balance: "125000.00",
      status: "open",
      aging: "90_plus",
    },
    {
      amount: "0.55",
      method: "bkash",
      paid: "1.10",
      balance: "124999.45",
      status: "open",
      aging: "90_plus",
    },
    {
      amount: "124999.45",
      method: "bank",
      paid: "125000.55",
      balance: "0.00",
      status: "settled",
      aging: "current",
    },
  ],
} as const;

// Paisa matrix (API-level rows of the statement↔UI duty): the presentation pin
// for the exact decimal strings this lifecycle returned — the REAL frontend
// formatter, imported so no grouping logic is duplicated. Half B re-asserts the
// same mapping against rendered nodes (gated on P3.12; not this dispatch).
const NUMERAL_MATRIX = [
  {
    label: "en + latin (default)",
    locale: "en",
    numerals: undefined,
    expected: {
      "125000.55": "৳1,25,000.55",
      "125000.00": "৳1,25,000.00",
      "124999.45": "৳1,24,999.45",
      "1.10": "৳1.10",
      "0.55": "৳0.55",
      "0.00": "৳0.00",
    },
  },
  {
    label: "bn + Bengali (default)",
    locale: "bn",
    numerals: undefined,
    expected: {
      "125000.55": "৳১,২৫,০০০.৫৫",
      "125000.00": "৳১,২৫,০০০.০০",
      "124999.45": "৳১,২৪,৯৯৯.৪৫",
      "1.10": "৳১.১০",
      "0.55": "৳০.৫৫",
      "0.00": "৳০.০০",
    },
  },
  {
    label: "bn + numerals toggled to latin",
    locale: "bn",
    numerals: "latin",
    expected: {
      "125000.55": "৳1,25,000.55",
      "125000.00": "৳1,25,000.00",
      "124999.45": "৳1,24,999.45",
      "1.10": "৳1.10",
      "0.55": "৳0.55",
      "0.00": "৳0.00",
    },
  },
] as const;

test("dues lifecycle: 3 partial payments keep every balance paisa-exact (SRS §7)", async ({
  request,
}) => {
  const token = await signupTenant(request);
  const dues = await seedDues(request, token, LIFECYCLE.total, LIFECYCLE.dueDate);

  // pre-payment state: derived balance at zero paid, aging deterministic
  expect(dues.total).toBe(LIFECYCLE.total);
  expect(dues.paid).toBe("0.00");
  expect(dues.balance).toBe(LIFECYCLE.total);
  expect(dues.status).toBe("open");
  expect(dues.aging).toBe("90_plus");
  expect(dues.due_date).toBe(LIFECYCLE.dueDate);
  expectNoMinus("create dues", [dues.total, dues.paid, dues.balance]);

  const apiMoney = new Set<string>([dues.total, dues.paid, dues.balance]);

  for (const [index, step] of LIFECYCLE.steps.entries()) {
    await test.step(`payment #${index + 1}: ${step.amount} via ${step.method}`, async () => {
      const paid = await postOk<AddPaymentResult>(
        request,
        `${API}/api/v1/dues/${dues.id}/payments`,
        token,
        { amount: step.amount, method: step.method },
      );
      expect(paid.payment_id).toBeTruthy();
      expect(paid.dues_id).toBe(dues.id);
      expect(paid.balance).toBe(step.balance);
      expect(paid.status).toBe(step.status);
      expectNoMinus(`payment #${index + 1} response`, [paid.balance]);

      // statement (the API's own derived balance — server is the authority)
      const statement = await getOk<DuesRow>(request, `${API}/api/v1/dues/${dues.id}`, token);
      expect(statement.paid).toBe(step.paid);
      expect(statement.balance).toBe(step.balance);
      expect(statement.status).toBe(step.status);
      expect(statement.aging).toBe(step.aging);
      const entries = statement.payments ?? [];
      expect(entries).toHaveLength(index + 1);
      expect(entries.map((entry) => entry.amount)).toEqual(
        LIFECYCLE.steps.slice(0, index + 1).map((row) => row.amount),
      );
      expect(entries.map((entry) => entry.method)).toEqual(
        LIFECYCLE.steps.slice(0, index + 1).map((row) => row.method),
      );
      expectNoMinus("statement", [
        statement.total,
        statement.paid,
        statement.balance,
        ...entries.map((entry) => entry.amount),
      ]);

      // dashboard: one fresh tenant, exactly one account — every summary total exact
      const dashboard = await getOk<DuesDashboard>(request, `${API}/api/v1/dues`, token);
      expect(dashboard.items).toHaveLength(1);
      expect(dashboard.items[0].balance).toBe(step.balance);
      const expectedSummary =
        step.balance === "0.00"
          ? { outstanding: "0.00", overdue: "0.00", current: "0.00" }
          : { outstanding: step.balance, overdue: step.balance, "90_plus": step.balance };
      expect(dashboard.summary).toEqual(expect.objectContaining(expectedSummary));
      expectNoMinus("dashboard summary", Object.values(dashboard.summary));

      apiMoney.add(step.amount);
      apiMoney.add(step.paid);
      apiMoney.add(step.balance);
    });
  }

  // formatMoney round-trip: per locale × numerals row, the frontend formatter
  // maps each API decimal string to the pinned display string — paisa-exact,
  // independent of any UI (and of any Number() normalization).
  for (const row of NUMERAL_MATRIX) {
    for (const [money, display] of Object.entries(row.expected)) {
      expect(
        apiMoney.has(money),
        `matrix money "${money}" must be a string the API actually returned`,
      ).toBe(true);
      expect(formatMoney(money, { locale: row.locale, numerals: row.numerals })).toBe(display);
    }
  }
});

// FR-602 race rows: two add_payment calls fired IN PARALLEL over real HTTP
// (Promise.all — true concurrency against the booted uvicorn, no browser).
// Assertions are sorted outcome MULTISETS — never which call won and never
// which guard fired (the app-side would_overpay pre-check and the DB trigger
// are wire-identical; interleaving decides who surfaces, the invariant is the
// contract). A flake here is a real finding — never rerun-and-pass.
const RACES = [
  {
    name: "over-balance: exactly one commits, one 400 ERR_OVERPAY",
    total: "1000.00",
    amounts: ["600.00", "600.00"],
    committedBalances: ["400.00"],
    committedStatuses: ["open"],
    overpayFailures: 1,
    statementPaid: "600.00",
    statementBalance: "400.00",
    statementStatus: "open",
    entryAmounts: ["600.00"],
  },
  {
    name: "exact balance: both commit (an exact settling payment passes)",
    total: "100.00",
    amounts: ["50.00", "50.00"],
    committedBalances: ["0.00", "50.00"],
    committedStatuses: ["open", "settled"],
    overpayFailures: 0,
    statementPaid: "100.00",
    statementBalance: "0.00",
    statementStatus: "settled",
    entryAmounts: ["50.00", "50.00"],
  },
] as const;

// One tenant hosts BOTH race rows: race assertions are statement-scoped (per
// dues id), so no cross-row isolation is needed — and the run then spends only
// two OTP request+verify pairs, staying under the 5/min/IP login limiter
// (04_TRD §4.6) that three same-IP signups within one minute would trip.
test("concurrent double-pay races keep the balance exact (FR-602)", async ({ request }) => {
  const token = await signupTenant(request);

  for (const [index, race] of RACES.entries()) {
    await test.step(`race ${index + 1} — ${race.name}`, async () => {
      const dues = await seedDues(request, token, race.total);

      // true HTTP concurrency (Promise.all — no serialization)
      const responses = await Promise.all(
        race.amounts.map((amount) =>
          request.post(`${API}/api/v1/dues/${dues.id}/payments`, {
            headers: bearer(token),
            data: { amount, method: "cash" },
          }),
        ),
      );

      const committed: AddPaymentResult[] = [];
      const rejected: string[] = [];
      for (const response of responses) {
        const body = (await response.json()) as Envelope<AddPaymentResult>;
        if (body.ok) {
          expect(response.status()).toBe(200);
          expectNoMinus("race commit", [body.data.balance]);
          committed.push(body.data);
        } else {
          expect(response.status()).toBe(400);
          rejected.push(body.error.code);
        }
      }

      // sorted outcome multisets — which call produced which outcome is unasserted
      expect(committed.map((result) => result.balance).sort(byDecimal)).toEqual([
        ...race.committedBalances,
      ]);
      expect(committed.map((result) => result.status).sort()).toEqual([...race.committedStatuses]);
      expect(rejected).toHaveLength(race.overpayFailures);
      for (const code of rejected) expect(code).toBe("ERR_OVERPAY");

      // the invariant the race exists for: the server-derived final state is exact
      const statement = await getOk<DuesRow>(request, `${API}/api/v1/dues/${dues.id}`, token);
      expect(statement.paid).toBe(race.statementPaid);
      expect(statement.balance).toBe(race.statementBalance);
      expect(statement.status).toBe(race.statementStatus);
      const entries = statement.payments ?? [];
      expect(entries).toHaveLength(race.entryAmounts.length);
      expect(entries.map((entry) => entry.amount).sort(byDecimal)).toEqual([...race.entryAmounts]);
      expectNoMinus("race statement", [
        statement.total,
        statement.paid,
        statement.balance,
        ...entries.map((entry) => entry.amount),
      ]);
    });
  }
});
