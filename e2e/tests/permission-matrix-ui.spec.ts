import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinLocaleEn, readOtpFromBackendLog } from "./helpers";

/**
 * P4.2 permission matrix E2E — UI half (FR-901 / SRS §7), 7 cases across
 * THREE Playwright invocations (see the limiter split below).
 *
 * ANTI-GOAL (brief §Anti-goal, codified): this suite never asserts client-side
 * permission ENFORCEMENT and adds none. Everything here checks the UI's
 * MIRROR of the server's permission truth — 02_AppFlow §2's Roles column as
 * rendered by components/shell/nav.ts (typed map over the P3.5 session store),
 * and the ONE shared P3.7 denied panel (components/shell/permission-denied.tsx)
 * whose surfaced code is the backend ERR_* code. The server stays the sole
 * authority: every 403 itself is proved by the API half
 * (backend/tests/test_permission_matrix_e2e.py, 48 rows); a case asserting the
 * frontend "blocks" an action client-side would be a failed review.
 *
 * OTP-LIMITER SPLIT (04_TRD §4.6: 5/min/IP in-memory, zeroed by a fresh
 * backend boot, XFF not honored — sanctioned P4.3 ruling (a): multiple
 * invocations, each with its OWN fresh backend, ≤5 hits per boot):
 *   boot1  owner signup golden path = 2 hits (+ API invite/join seeding = 0)
 *   boot2  admin login 2 + member-B login 2 = 4 hits
 *   boot3  viewer login = 2 hits
 * StorageState is reused only WITHIN a boot (the panel-bn context derives
 * from the member-B context). boot1 writes the seed file this spec shares;
 * run the boot invocations in order. CI runs frontend-only: everything here
 * skips there (the API half is the CI-blocking gate; this is local proof).
 */
test.skip(process.env.CI, "permission-matrix UI e2e needs the local backend (not provisioned in CI)");

// Serial mode: one worker, the per-boot world builds exactly once, and a red
// row cancels the rest (never rerun-and-pass — a red row is a defect report).
test.describe.configure({ mode: "serial" });

// The frontend dev server does not proxy /api/v1 — seeding goes straight to
// the backend by absolute URL (the host the derived config probes /healthz).
// APIRequestContext with a bearer is test plumbing per the brief; lib/ and
// the app's own fetch are untouched (rule 6 holds).
const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

// Cross-invocation seed state lives out of the repo (OS temp): written by
// boot1, read by boot2/boot3.
const SEED_FILE = join(tmpdir(), "bikri-p42-ui-seed.json");

/* ------------------------------------------------- §2 nav mirror (rule 8) */

const NAV_HREFS = {
  today: "/app/today",
  pipeline: "/app/pipeline",
  contacts: "/app/contacts",
  inbox: "/app/inbox",
  dues: "/app/dues",
  reports: "/app/reports",
  settings: "/app/settings/workspace",
} as const;
type NavKey = keyof typeof NAV_HREFS;

// en.json shell.nav.* — the labels the en-pinned rail renders.
const NAV_LABELS: Record<NavKey, string> = {
  today: "Today",
  pipeline: "Pipeline",
  contacts: "Contacts",
  inbox: "Inbox",
  dues: "Dues",
  reports: "Reports",
  settings: "Settings",
};

/** 02_AppFlow §2 Roles column, per nav.ts NAV_ENTRIES — the exact visible set. */
const NAV_TABLE: Record<string, readonly NavKey[]> = {
  owner: ["today", "pipeline", "contacts", "inbox", "dues", "reports", "settings"],
  admin: ["today", "pipeline", "contacts", "inbox", "dues", "reports", "settings"],
  member: ["today", "pipeline", "contacts", "inbox"],
  viewer: ["today", "pipeline", "contacts", "inbox", "dues"],
};

/** The §2 rows the role must NOT have, asserted as named absences. */
const NAV_ABSENT: Record<string, readonly NavKey[]> = {
  owner: [],
  admin: [],
  member: ["dues", "reports", "settings"],
  viewer: ["reports", "settings"],
};

/**
 * The desktop rail is the only nav surface ≥1024px; its <nav> holds ONLY the
 * role-filtered links (the collapse control sits outside it), so a count of
 * exactly NAV_TABLE[role] links IS the exact-set mirror assert.
 */
async function expectNavSet(page: Page, role: string) {
  const rail = page.locator("aside nav");
  for (const key of NAV_TABLE[role]) {
    await expect(
      rail.locator(`a[href="${NAV_HREFS[key]}"]`),
      `§2 grants ${role} the ${key} entry`,
    ).toBeVisible();
  }
  for (const key of NAV_ABSENT[role]) {
    await expect(
      rail.locator(`a[href="${NAV_HREFS[key]}"]`),
      `§2 withholds ${key} from ${role}`,
    ).toHaveCount(0);
  }
  await expect(
    rail.locator("a"),
    `the ${role} rail carries EXACTLY the §2 set — nothing extra`,
  ).toHaveCount(NAV_TABLE[role].length);
}

/** The full en-pinned mirror: §2 link set + the en labels for every entry. */
async function expectNavMirror(page: Page, role: string) {
  await expectNavSet(page, role);
  const rail = page.locator("aside nav");
  for (const key of NAV_TABLE[role]) {
    await expect(rail.locator(`a[href="${NAV_HREFS[key]}"]`)).toHaveText(NAV_LABELS[key]);
  }
}

/* ------------------------------------------- shared denied panel (P3.7) */

// messages/{en,bn}.json shell.denied.* with role=Member + ask=owner (the
// panel's static ask map: owner-only surface → Owner). Exact strings — the
// wording source is 02_AppFlow §4 via P3.7's parity-gated keys; P4.2 adds no
// user-visible string of its own.
const PANEL = {
  en: {
    title: "Permission needed",
    body: "The Member role doesn't include this area. Ask your workspace Owner to grant access.",
  },
  bn: {
    title: "অনুমতি দরকার",
    body: "সদস্য ভূমিকায় এই অংশটি নেই। আপনার ওয়ার্কস্পেস মালিক এর সঙ্গে যোগাযোগ করুন।",
  },
} as const;
// The surfaced backend code (the server's denial authority, quoted verbatim).
const DENIED_CODE = "ERR_FORBIDDEN";

async function expectAuditDenied(page: Page, lang: "en" | "bn") {
  await page.goto("/app/settings/audit");
  const panel = page.locator('section[aria-labelledby="shell-denied-title"]');
  await expect(
    panel,
    "the ONE shared P3.7 denied panel renders — never a raw error, never a blank",
  ).toBeVisible();
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText(PANEL[lang].title);
  await expect(panel.locator("p").first()).toHaveText(PANEL[lang].body);
  await expect(panel, "the surfaced backend code is the server's 403 code").toContainText(
    DENIED_CODE,
  );
  // The denial is the whole page body: no audit data table either way, and the
  // member shell is alive around the panel (friendly panel, not a crash).
  // Locale-neutral nav set: the bn context renders bn labels (আজ…), so the
  // en-label mirror assert stays in the dedicated nav-mirror cases.
  await expect(page.locator("table")).toHaveCount(0);
  await expectNavSet(page, "member");
}

/* -------------------------------------------------------- session helpers */

async function api<T>(
  request: APIRequestContext,
  method: "GET" | "POST" | "PATCH",
  path: string,
  token: string,
  body?: unknown,
): Promise<T> {
  const res = await request.fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { data: body }),
  });
  expect(res.ok(), `${method} ${path} -> ${res.status()}: ${await res.text()}`).toBe(true);
  return ((await res.json()) as { ok: true; data: T }).data;
}

type Session = {
  ctx: BrowserContext;
  token: string;
  userId: string;
  phone: string;
};

const randPhone = () => `+88017${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const mkTag = () => Math.random().toString(36).slice(2, 10);

function sessionFrom(
  ctx: BrowserContext,
  raw: string | null,
  expectRole: string,
  phone: string,
): Session {
  const parsed = JSON.parse(raw ?? "{}") as {
    state?: { token?: string; user?: { userId?: string; role?: string } };
  };
  expect(parsed.state?.token, "bearer in localStorage session envelope").toBeTruthy();
  expect(parsed.state?.user?.userId, "userId in session envelope").toBeTruthy();
  expect(
    parsed.state?.user?.role,
    "the landed session's role is the invited role (JWT↔membership binding, mirrored into the store)",
  ).toBe(expectRole);
  return {
    ctx,
    token: parsed.state!.token!,
    userId: parsed.state!.user!.userId!,
    phone,
  };
}

/**
 * Real signup → OTP → onboarding wizard → the shell (signupSession golden
 * path from tenant-leak/shell.spec — the labels are those specs' proven
 * strings). Ends by reading the bearer from localStorage["bikri-session"].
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
  // now" is finish() → owner_onboarded → the shell (members then land
  // /app/today on login).
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Skip for now" }).click();
  }
  await expect(page).toHaveURL(/\/app\/today$/);
  const raw = await page.evaluate((key) => localStorage.getItem(key), "bikri-session");
  await page.close(); // context stays; each row opens a fresh page in it
  return sessionFrom(ctx, raw, "owner", phone);
}

/** Real login → OTP → /app/today (resolveAuthLanding: existing membership). */
async function loginSession(browser: Browser, phone: string, expectRole: string): Promise<Session> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await pinLocaleEn(page); // context-wide: later pages in it stay en-pinned
  await page.goto("/login");
  await page.getByLabel("Phone or email").fill(phone);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/verify\?target=/);
  const code = await readOtpFromBackendLog(phone);
  await page.getByLabel("6-digit code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Verify & continue" }).click();
  await expect(page).toHaveURL(/\/app\/today$/);
  const raw = await page.evaluate((key) => localStorage.getItem(key), "bikri-session");
  await page.close();
  return sessionFrom(ctx, raw, expectRole, phone);
}

/* ------------------------------------------------------------- seed world */

type Seed = {
  createdAt: string;
  phones: { owner: string; admin: string; memberA: string; memberB: string; viewer: string };
  pipelineId: string;
  stageId: string;
  stageName: string;
  /** Assigned to member-A (the other rep) — the deal member-B must NOT see. */
  dealA: { id: string; title: string };
  /** Assigned to member-B — the session the mirror walks; the control card. */
  dealB: { id: string; title: string };
};

function readSeed(): Seed {
  if (!existsSync(SEED_FILE)) {
    throw new Error(
      `seed file ${SEED_FILE} missing — run the boot1 invocation first (OTP-limiter split, see the spec header)`,
    );
  }
  return JSON.parse(readFileSync(SEED_FILE, "utf-8")) as Seed;
}

function writeSeed(seed: Seed) {
  writeFileSync(SEED_FILE, JSON.stringify(seed, null, 2));
}

/**
 * boot1 API seeding, zero OTP hits: one pipeline with stages, four invited
 * memberships (admin / member-A / member-B / viewer) joined via tokens, and
 * the two rep-scope deals. The owner create path honors DealCreateIn.owner_id
 * (create_deal: member forces actor_id, owner accepts body.owner_id) — the
 * same rows the API half's S2 proved member-creator assignment produces.
 */
async function seedWorld(
  request: APIRequestContext,
  token: string,
  phones: Seed["phones"],
): Promise<Seed> {
  const pipe = await api<{ id: string; stages: { id: string; name: string }[] }>(
    request,
    "POST",
    "/api/v1/pipelines",
    token,
    {
      name: `P42 perm matrix ${mkTag()}`,
      stages: [
        { name: "Discovery", probability: 30 },
        { name: "Proposal", probability: 60 },
        { name: "Commit", probability: 80 },
      ],
    },
  );
  const joinAs = async (target: string, role: string) => {
    const invite = await api<{ invite_token: string }>(
      request,
      "POST",
      "/api/v1/members/invite",
      token,
      { target, role },
    );
    await api<{ membership_id: string }>(
      request,
      "POST",
      "/api/v1/members/join",
      "", // join is pre-auth: the token is the credential
      { token: invite.invite_token },
    );
  };
  await joinAs(phones.admin, "admin");
  await joinAs(phones.memberA, "member");
  await joinAs(phones.memberB, "member");
  await joinAs(phones.viewer, "viewer");

  const members = await api<{ items: { user_id: string; phone: string | null }[] }>(
    request,
    "GET",
    "/api/v1/members",
    token,
  );
  const userIdOf = (phone: string, role: string) => {
    const hit = members.items.find((m) => m.phone === phone);
    expect(hit, `user_id for the joined ${role} (${phone})`).toBeTruthy();
    return hit!.user_id;
  };
  const dealA = await api<{ id: string; title: string; owner_id: string }>(
    request,
    "POST",
    "/api/v1/deals",
    token,
    {
      title: `P42-A-rep-${mkTag()}`,
      value: "45000.50",
      pipeline_id: pipe.id,
      stage_id: pipe.stages[0].id,
      owner_id: userIdOf(phones.memberA, "member-A"),
    },
  );
  const dealB = await api<{ id: string; title: string; owner_id: string }>(
    request,
    "POST",
    "/api/v1/deals",
    token,
    {
      title: `P42-B-rep-${mkTag()}`,
      value: "12000.00",
      pipeline_id: pipe.id,
      stage_id: pipe.stages[0].id,
      owner_id: userIdOf(phones.memberB, "member-B"),
    },
  );
  expect(dealA.owner_id).toBe(userIdOf(phones.memberA, "member-A"));
  expect(dealB.owner_id).toBe(userIdOf(phones.memberB, "member-B"));
  return {
    createdAt: new Date().toISOString(),
    phones,
    pipelineId: pipe.id,
    stageId: pipe.stages[0].id,
    stageName: pipe.stages[0].name,
    dealA: { id: dealA.id, title: dealA.title },
    dealB: { id: dealB.id, title: dealB.title },
  };
}

/* ------------------------------------------------------------ boot worlds */

let ownerWorldP: Promise<Session> | null = null;
let adminMemberP: Promise<{ admin: Session; member: Session }> | null = null;
let viewerP: Promise<Session> | null = null;

/* ------------------------------------------------- boot1 — owner (2 hits) */

test("boot1 owner: signup golden path lands the shell with the full §2 nav mirror, then seeds the 4-role world", async ({
  browser,
  request,
}) => {
  ownerWorldP ??= (async () => {
    const owner = await signupSession(browser); // OTP hit 1+2
    const page = await owner.ctx.newPage(); // en-pinned context
    await page.goto("/app/today");
    await expectNavMirror(page, "owner");
    await page.close();

    const phones = {
      owner: owner.phone,
      admin: randPhone(),
      memberA: randPhone(),
      memberB: randPhone(),
      viewer: randPhone(),
    };
    const seed = await seedWorld(request, owner.token, phones); // 0 OTP hits
    writeSeed(seed);
    return owner;
  })();
  await ownerWorldP;
});

/* ------------------- boot2 — admin + member-B sessions (4 hits, ≤5/boot) */

function adminMember(browser: Browser): Promise<{ admin: Session; member: Session }> {
  adminMemberP ??= (async () => {
    const seed = readSeed();
    const admin = await loginSession(browser, seed.phones.admin, "admin"); // OTP hit 1+2
    const member = await loginSession(browser, seed.phones.memberB, "member"); // OTP hit 3+4
    return { admin, member };
  })();
  return adminMemberP;
}

test("boot2 admin: §2 nav mirror matches owner's seven entries", async ({ browser }) => {
  const { admin } = await adminMember(browser);
  const page = await admin.ctx.newPage();
  await page.goto("/app/today");
  await expectNavMirror(page, "admin");
  await page.close();
});

test("boot2 member: §2 nav mirror keeps the read routes and withholds Dues, Reports, Settings", async ({
  browser,
}) => {
  const { member } = await adminMember(browser);
  const page = await member.ctx.newPage();
  await page.goto("/app/today");
  await expectNavMirror(page, "member");
  await page.close();
});

test("boot2 member deep-link /app/settings/audit renders the shared denied panel (en), backend code surfaced", async ({
  browser,
}) => {
  const { member } = await adminMember(browser);
  const page = await member.ctx.newPage(); // en-pinned context
  await expectAuditDenied(page, "en");
  await page.close();
});

test("boot2 member deep-link /app/settings/audit renders the shared denied panel (bn default locale)", async ({
  browser,
}) => {
  const { member } = await adminMember(browser);
  // Same boot, same session: derive the bn context from the member
  // storageState minus the locale cookie — a fresh context default reads bn.
  const state = await member.ctx.storageState();
  const bnCtx = await browser.newContext({
    storageState: {
      cookies: state.cookies.filter((c) => c.name !== "bikri-locale"),
      origins: state.origins,
    },
  });
  const page = await bnCtx.newPage();
  await expectAuditDenied(page, "bn");
  await bnCtx.close();
});

test("boot2 board omission (SRS §7): member-B's board and list render their own deal and never member-A's", async ({
  browser,
}) => {
  const { member } = await adminMember(browser);
  const seed = readSeed();
  const page = await member.ctx.newPage();

  await page.goto(`/app/pipeline/${seed.pipelineId}`);
  await expect(
    page.locator(`[data-card-id="${seed.dealB.id}"]`),
    "the server-scoped list still carries member-B's own deal — the omission is not an empty board",
  ).toBeVisible();
  await expect(
    page.locator(`[data-card-id="${seed.dealA.id}"]`),
    "member-A's deal is absent from member-B's board",
  ).toHaveCount(0);
  await expect(page.getByText(seed.dealA.title)).toHaveCount(0);

  // The list view reads the same server-scoped GET /deals — mirror holds there
  // too (brief: board/list does not show it).
  await page.goto(`/app/pipeline/${seed.pipelineId}?view=list`);
  await expect(page.getByText(seed.dealB.title)).toBeVisible();
  await expect(page.getByText(seed.dealA.title)).toHaveCount(0);
  await page.close();
});

/* -------------------------------------------------- boot3 — viewer (2 hits) */

test("boot3 viewer: §2 nav mirror keeps the read routes incl. Dues and withholds Reports, Settings", async ({
  browser,
}) => {
  viewerP ??= (async () => {
    const seed = readSeed();
    return loginSession(browser, seed.phones.viewer, "viewer"); // OTP hit 1+2
  })();
  const viewer = await viewerP;
  const page = await viewer.ctx.newPage();
  await page.goto("/app/today");
  await expectNavMirror(page, "viewer");
  await page.close();
});
