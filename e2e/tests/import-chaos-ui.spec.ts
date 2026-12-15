import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { pinLocaleEn, readOtpFromBackendLog } from "./helpers";

/**
 * P4.4 import chaos E2E — UI half (Half B). The four messy-sheet profiles of
 * backend/tests/test_import_chaos.py (Half A, API-level) driven through the
 * REAL import wizard (FR-203, 02_AppFlow §3 chain): template → raw-bytes
 * upload → mapping (auto-guess + per-row-validity preview) → run. The wizard
 * renders what Half A pinned at the service level: suggested mappings over
 * whitespace-mangled bn headers, the duplicate-phone policy matrix, empty-row
 * accounting, and formula/date/leading-zero cell degradation.
 *
 * COVERAGE BOUNDARY (disclosed, never faked — dispatch constraint 4): the
 * import pipeline dispatches a Celery task through Redis at mapping-apply
 * (contacts_service.dispatch_import). The documented local boot recipe
 * (e2e/backend-server.py) has NO Redis and NO worker, so the run step CANNOT
 * reach a terminal state here. Probed empirically on this exact boot before
 * this spec was written (probe tenant, fresh backend):
 *   POST /imports/{id}/mapping  -> 500 (apply_async raises in the
 *     after-commit hook; the job row commits as "pending" anyway)
 *   re-POST                     -> 409 ERR_IMPORT_STATE
 * The unhandled 500 carries no CORS headers, so the BROWSER fetch rejects and
 * the client lands in its network-error branch. The wizard honestly shows
 * (and this suite asserts, at its mapping step):
 *   - the ERR_NETWORK text on the first run click;
 *   - the 409 ERR_IMPORT_STATE conflict screen ("start over with a fresh
 *     upload") on the second — the landed conflict-recovery path.
 * The progress screen ("Queued" + pending hint) and the result screen (result
 * count badges, merged-with-<id> merge badges, the per-row failure table, the
 * report-CSV download) are UNREACHABLE without broker+worker and are NOT
 * asserted here — no test fakes completion. Those surfaces' split logic is
 * pinned by frontend/tests/unit/contacts-wizard.test.ts; the RESULT state's
 * rendering rules (merged rows counted in imported, never failed) stay
 * Half A's DB-level pins + the unit pins until a worker lands in the recipe.
 *
 * OTP-LIMITER BUDGET (04_TRD §4.6, 5/min/IP in-memory, zeroed by the fresh
 * backend boot this config forces): ONE owner signup per invocation (the
 * beforeAll golden path) — everything else rides its bearer (contact seeding,
 * zero OTP hits).
 *
 * Fixtures are built in-spec as raw bytes (CSV strings; the formula sheet as
 * a minimal stored-entry OOXML zip — the stdlib-zip reader needs only
 * xl/worksheets/sheet1.xml + xl/sharedStrings.xml, builder ported 1:1 from
 * test_import_chaos.py build_sheet4_xlsx). Phones stay in the brief's
 * +880191…/+880196…/017191… ranges (disjoint from other suites). In this
 * no-worker recipe no sheet ever imports a row, so the sheets' overlapping
 * phones (sheet-1 …001 / sheet-2 …001) cannot collide; if a worker ever joins
 * the recipe, re-check sheet order first.
 */
test.skip(process.env.CI, "import chaos UI e2e needs the local backend (not provisioned in CI)");

// Serial: one signup world for the whole file, and a red row cancels the rest
// (never rerun-and-pass — a red row is a defect report).
test.describe.configure({ mode: "serial" });

const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000";

/* ------------------------------------------------------------ fixtures */

// Sheet 1 — chaos-1 bn/en headers with whitespace noise (CSV twin of Half A's
// xlsx: the UI-level point is the _norm_header whitespace collapse against
// _ALIASES, identical through the CSV path).
const s1Rows = Array.from({ length: 8 }, (_, i) =>
  `ক্রেতা ${i + 1},+880191000000${i + 1},+880196000000${i + 1},kreta${i + 1}@shop.bd,দোকান ${i + 1},retail,ঢাকা ${i + 1},junk ${i + 1}`,
);
const S1_CSV = [" নাম ,Phone Number,মোবাইল  ২,E-mail, কোম্পানি,Tag,ঠিকানা,Bonus Col", ...s1Rows].join("\n");

// Sheet 2 — duplicate phones: in-file pair (rows 1-2), collision with the
// pre-seeded Existing Co (row 3), invalid phone (4), missing name (5).
const S2_CSV = [
  "নাম,ফোন নম্বর,ইমেইল,ঠিকানা",
  "First Guy,+8801910000001,first@x.bd,গুলশান",
  "Second Guy,+8801910000001,second@x.bd,বনানী",
  "Collide Guy,+8801910000099,collide@x.bd,মিরপুর",
  "Bad,call-084,,",
  ",+8801910000005,,",
].join("\n");

// Sheet 3 — CSV MANDATORY (blank lines survive only there; the xlsx reader
// cannot count rows the sheet omits). Blank line, whitespace-only line,
// empty name, 250-char name.
const S3_CSV = [
  "নাম,ফোন,ঠিকানা",
  "Clean Guy,+8801910000031,ধানমন্ডি",
  "",
  "   , ,  ",
  ",+8801910000034,",
  "X".repeat(250) + ",+8801910000035,",
].join("\n");

// Sheet 4 — formula cells (Half A's builder, ported). r1 cached formula value
// wins; r2 uncached formula degrades to ""; r3 REAL Excel date serial arrives
// as text "45429"; r4 numeric phone loses its leading zero; r5 shared-string
// phone keeps it.
const S4_SST =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  "<si><t>name</t></si>" +
  "<si><t>phone</t></si>" +
  "<si><t>+8801910000041</t></si>" +
  "<si><t>+8801910000042</t></si>" +
  "<si><t>Date Guy</t></si>" +
  "<si><t>Numeric Guy</t></si>" +
  "<si><t>Shared Guy</t></si>" +
  "<si><t>0171910000045</t></si>" +
  "</sst>";

const S4_SHEET =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  "<sheetData>" +
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
  '<row r="2"><c r="A2" t="str"><f>CONCAT("Md. ","Rahim")</f><v>Md. Rahim</v></c>' +
  '<c r="B2" t="s"><v>2</v></c></row>' +
  '<row r="3"><c r="A3" t="str"><f>CONCAT("Md. ","Karim")</f></c>' +
  '<c r="B3" t="s"><v>3</v></c></row>' +
  '<row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><v>45429</v></c></row>' +
  '<row r="5"><c r="A5" t="s"><v>5</v></c><c r="B5"><v>8801910000044</v></c></row>' +
  '<row r="6"><c r="A6" t="s"><v>6</v></c><c r="B6" t="s"><v>7</v></c></row>' +
  "</sheetData></worksheet>";

/** Minimal stored-entry ZIP (enough for the stdlib-zip xlsx reader). */
const CRC_TABLE = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(entries: [string, Buffer][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, "utf-8");
    const crc = crc32(data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, data);
    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 8);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

const buildSheet4Xlsx = () =>
  zipStore([
    ["[Content_Types].xml", Buffer.from("<Types/>", "utf-8")],
    ["xl/sharedStrings.xml", Buffer.from(S4_SST, "utf-8")],
    ["xl/worksheets/sheet1.xml", Buffer.from(S4_SHEET, "utf-8")],
  ]);

/* ----------------------------------------------------- shared UI helpers */

// en.json imports.* (locale pinned en below) — the strings the wizard renders.
const TXT = {
  dialogTitle: "Import contacts",
  uploadHint: "Download the template, paste your Excel rows into it, then upload the file (.xlsx or .csv).",
  templateXlsx: "Download .xlsx",
  templateCsv: "Download .csv",
  uploadCta: "Upload file",
  mappingTitle: "Map your columns",
  ignore: "Ignore this column",
  mergeRadio: "Fill in blank fields only",
  checkRows: "Check rows",
  previewTitle: "First rows preview",
  runBrokerErr: "Cannot reach Bikri. Check your internet connection.",
  conflictBody: "This import already moved past the mapping step. Start over with a fresh upload.",
  startOver: "Start over",
  rowErr: {
    dup: "Phone already exists",
    phoneInvalid: "Phone number is not valid",
    nameRequired: "Name is missing",
    nameTooLong: "Name is too long",
    emptyRow: "Empty row",
  },
} as const;

function dialog(page: Page) {
  return page.getByRole("dialog", { name: TXT.dialogTitle });
}

async function openWizard(page: Page) {
  // A fresh page load resets the wizard machine (the wizard keeps its step
  // across open/close, so each sheet gets its own page).
  await page.goto("/app/contacts");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dlg = dialog(page);
  await expect(dlg).toBeVisible();
  return dlg;
}

/** Upload raw bytes through the wizard's file input and land on mapping. */
async function uploadBytes(page: Page, dlg: ReturnType<typeof dialog>, name: string, mime: string, bytes: Buffer) {
  await dlg.locator('input[type="file"]').setInputFiles({ name, mimeType: mime, buffer: bytes });
  await dlg.getByRole("button", { name: TXT.uploadCta }).click();
  await expect(dlg.getByText(TXT.mappingTitle)).toBeVisible();
}

/** The mapping screen's per-column target select (aria-label carries the column). */
function targetSelect(dlg: ReturnType<typeof dialog>, column: string) {
  return dlg.getByRole("combobox", { name: `Target for column ${column}` });
}

async function expectValidity(dlg: ReturnType<typeof dialog>, total: number, valid: number, invalid: number) {
  await expect(dlg.getByText(`${total} rows`, { exact: true })).toBeVisible();
  await expect(dlg.getByText(`${valid} look good`, { exact: true })).toBeVisible();
  await expect(dlg.getByText(`${invalid} have problems`, { exact: true })).toBeVisible();
}

/** The preview error list — one exact li per non-imported row (quad as rendered). */
async function expectErrorRows(dlg: ReturnType<typeof dialog>, lines: string[]) {
  const items = dlg.locator("ul > li");
  if (lines.length === 0) {
    await expect(items).toHaveCount(0);
    return;
  }
  await expect(items).toHaveCount(lines.length);
  for (const [i, line] of lines.entries()) {
    await expect(items.nth(i)).toHaveText(line);
  }
}

/* ------------------------------------------------------- session world */

type Session = { ctx: BrowserContext; token: string };

function sessionFrom(ctx: BrowserContext, raw: string | null): Session {
  const parsed = JSON.parse(raw ?? "{}") as { state?: { token?: string } };
  expect(parsed.state?.token, "bearer in localStorage session envelope").toBeTruthy();
  return { ctx, token: parsed.state!.token! };
}

/** Real signup → OTP → onboarding → shell (permission-matrix proven golden path). */
async function signupSession(browser: Browser): Promise<Session> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await pinLocaleEn(page);
  const phone = `+88017${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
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
  await expect(page).toHaveURL(/\/app\/today$/);
  const raw = await page.evaluate((key) => localStorage.getItem(key), "bikri-session");
  await page.close();
  return sessionFrom(ctx, raw);
}

async function api<T>(
  request: APIRequestContext,
  method: "GET" | "POST",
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
  return ((await res.json()) as { ok: true; data: T }).data;
}

let session: Session | null = null;

/**
 * The per-run world, built EXACTLY once (serial mode -> the first test builds
 * it; later tests reuse): ONE owner signup (the 2 OTP hits of this run) +
 * sheet 2's pre-existing collision target via the bearer (zero OTP hits).
 * beforeAll cannot take the test-scoped `request` fixture, hence the
 * memoized-in-first-test shape (permission-matrix precedent).
 */
async function world(request: APIRequestContext, browser: Browser): Promise<Session> {
  if (!session) {
    session = await signupSession(browser);
    await api(request, "POST", "/api/v1/contacts", session.token, {
      name: "Existing Co",
      primary_phone: "+8801910000099",
    });
  }
  return session;
}

/* --------------------------------------------------------------- specs */

test("template leg: the wizard opens from the contacts toolbar and both templates download", async ({ browser, request }) => {
  const { ctx } = await world(request, browser);
  const page = await ctx.newPage();
  const dlg = await openWizard(page);
  await expect(dlg.getByText(TXT.uploadHint)).toBeVisible();
  await expect(dlg.locator('input[type="file"]')).toBeVisible();
  await dlg.getByRole("button", { name: TXT.templateXlsx }).click();
  let dl = await page.waitForEvent("download");
  expect(dl.suggestedFilename(), "the xlsx template filename").toBe("contacts-template.xlsx");
  await dlg.getByRole("button", { name: TXT.templateCsv }).click();
  dl = await page.waitForEvent("download");
  expect(dl.suggestedFilename(), "the csv template filename").toBe("contacts-template.csv");
  await page.close();
});

test("sheet 1 (bn/en whitespace-mangled headers): all 7 canonical targets auto-map, the junk column is ignored", async ({ browser, request }) => {
  const { ctx } = await world(request, browser);
  const page = await ctx.newPage();
  const dlg = await openWizard(page);
  await uploadBytes(page, dlg, "chaos-1-bn-en-headers.csv", "text/csv", Buffer.from(S1_CSV, "utf-8"));

  // suggest_mapping found every canonical target under whitespace noise and
  // dropped the unmappable "Bonus Col" (col_for whitespace variants collapse).
  const expectedTargets: [string, string][] = [
    [" নাম ", "name"],
    ["Phone Number", "primary_phone"],
    ["মোবাইল  ২", "secondary_phone"],
    ["E-mail", "email"],
    [" কোম্পানি", "company"],
    ["Tag", "tags"],
    ["ঠিকানা", "address"],
    ["Bonus Col", ""], // "" = the Ignore option — the junk column is dropped
  ];
  for (const [column, target] of expectedTargets) {
    await expect(
      targetSelect(dlg, column),
      `column ${column} auto-maps to ${target || "ignore"}`,
    ).toHaveValue(target);
  }

  // 8 clean rows: everything valid, nothing to report.
  await expectValidity(dlg, 8, 8, 0);
  await expectErrorRows(dlg, []);
  await expect(dlg.getByRole("button", { name: "Import 8 rows" })).toBeVisible();

  // The preview table echoes the parsed sheet as a SAMPLE: the upload payload
  // caps it at the first 5 rows (contacts_service rows[:5]) of the 8. Header
  // cells via RAW textContent (allTextContents) — toHaveText collapses
  // whitespace, and the verbatim mangling IS the fixture's point.
  await expect(dlg.getByText(TXT.previewTitle)).toBeVisible();
  const heads = await dlg.locator("table thead th").allTextContents();
  expect(heads, "the mangled headers land verbatim in the preview table").toEqual([
    " নাম ", "Phone Number", "মোবাইল  ২", "E-mail", " কোম্পানি", "Tag", "ঠিকানা", "Bonus Col",
  ]);
  await expect(dlg.locator("table tbody tr"), "preview sample cap: first 5 of 8").toHaveCount(5);
  await expect(dlg.locator("table tbody tr").first().locator("td")).toHaveText([
    "ক্রেতা 1", "+8801910000001", "+8801960000001", "kreta1@shop.bd", "দোকান 1", "retail", "ঢাকা 1", "junk 1",
  ]);
  await page.close();
});

test("sheet 2 (duplicate phones): the policy matrix re-classifies per row-validity preview", async ({ browser, request }) => {
  const { ctx } = await world(request, browser);
  const page = await ctx.newPage();
  const dlg = await openWizard(page);
  await uploadBytes(page, dlg, "chaos-2-duplicates.csv", "text/csv", Buffer.from(S2_CSV, "utf-8"));

  // The full matrix on ONE job (rule 8): each policy's preview counts +
  // EXACT rendered quads. The skip/error rows carry the SHEET column
  // ("ফোন নম্বর") — the classify-level convention Half A pinned.
  const skipErrors = [
    "Row 2 · ফোন নম্বর · Phone already exists · +8801910000001",
    "Row 4 · ফোন নম্বর · Phone number is not valid · call-084",
    "Row 5 · নাম · Name is missing",
  ];
  const mergeErrors = [
    "Row 4 · ফোন নম্বর · Phone number is not valid · call-084",
    "Row 5 · নাম · Name is missing",
  ];
  const cases: { radio: RegExp; cta: string; valid: number; invalid: number; errors: string[] }[] = [
    // upload's default (validity.on_duplicate = skip from the upload call)
    { radio: /Skip the new row/, cta: "Import 2 rows", valid: 2, invalid: 3, errors: skipErrors },
    // fill-blanks-only ruling at the UI: BOTH dup rows (in-file pair AND the
    // pre-existing collision) pass classify as import candidates
    { radio: new RegExp(TXT.mergeRadio), cta: "Import 3 rows", valid: 3, invalid: 2, errors: mergeErrors },
    { radio: /Stop that row with an error/, cta: "Import 2 rows", valid: 2, invalid: 3, errors: skipErrors },
  ];
  for (const [i, c] of cases.entries()) {
    if (i > 0) {
      await dlg.getByRole("radio", { name: c.radio }).check();
      await dlg.getByRole("button", { name: TXT.checkRows }).click();
    }
    await expectValidity(dlg, 5, c.valid, c.invalid);
    await expectErrorRows(dlg, c.errors);
    await expect(dlg.getByRole("button", { name: c.cta })).toBeVisible();
  }
  await page.close();
});

test("sheet 3 (empty/whitespace rows): blank CSV lines are accounted, never silently dropped", async ({ browser, request }) => {
  const { ctx } = await world(request, browser);
  const page = await ctx.newPage();
  const dlg = await openWizard(page);
  await uploadBytes(page, dlg, "chaos-3-empty-rows.csv", "text/csv", Buffer.from(S3_CSV, "utf-8"));

  // (5, 1 import, 2 skip, 2 fail): the blank + whitespace-only lines survive
  // parsing as all-empty rows (CSV path), skipped ERR_EMPTY_ROW with no
  // column/value; the 250-char name carries its full raw value.
  await expectValidity(dlg, 5, 1, 4);
  await expectErrorRows(dlg, [
    "Row 2 · — · Empty row",
    "Row 3 · — · Empty row",
    "Row 4 · নাম · Name is missing",
    `Row 5 · নাম · Name is too long · ${"X".repeat(250)}`,
  ]);
  // The preview table keeps the empty rows as rows (nothing vanishes).
  await expect(dlg.locator("table tbody tr")).toHaveCount(5);
  await expect(dlg.locator("table tbody tr").nth(1).locator("td")).toHaveText(["", "", ""]);
  await expect(dlg.locator("table tbody tr").nth(4).locator("td").first()).toHaveText("X".repeat(250));
  await page.close();
});

test("sheet 4 (formula cells): cached text wins, uncached degrades, date serial + leading-zero phones land as text", async ({ browser, request }) => {
  const { ctx } = await world(request, browser);
  const page = await ctx.newPage();
  const dlg = await openWizard(page);
  await uploadBytes(page, dlg, "chaos-4-formulas.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buildSheet4Xlsx());

  // Degradation-not-crash: the formula sheet parses to the full 5-row table.
  await expectValidity(dlg, 5, 3, 2);
  await expectErrorRows(dlg, [
    "Row 2 · name · Name is missing",
    "Row 3 · phone · Phone number is not valid · 45429",
  ]);
  const rows = dlg.locator("table tbody tr");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0).locator("td")).toHaveText(["Md. Rahim", "+8801910000041"]);
  await expect(rows.nth(1).locator("td")).toHaveText(["", "+8801910000042"]);
  await expect(rows.nth(2).locator("td")).toHaveText(["Date Guy", "45429"]);
  // Numeric cell: leading zero GONE; shared-string cell: leading zero KEPT.
  await expect(rows.nth(3).locator("td")).toHaveText(["Numeric Guy", "8801910000044"]);
  await expect(rows.nth(4).locator("td")).toHaveText(["Shared Guy", "0171910000045"]);
  await page.close();
});

test("run boundary: without the local broker the run fails honestly at the mapping step and recovers via re-upload", async ({ browser, request }) => {
  test.info().annotations.push({
    type: "boundary",
    description:
      "dispatch_import needs Redis+Celery (absent in this boot recipe). Probed: mapping-apply 500s after committing the job as pending; re-apply 409s. The Queued/result screens are unreachable and are NOT faked.",
  });
  const { ctx } = await world(request, browser);
  const page = await ctx.newPage();
  const dlg = await openWizard(page);
  await uploadBytes(page, dlg, "chaos-2-duplicates.csv", "text/csv", Buffer.from(S2_CSV, "utf-8"));
  await dlg.getByRole("radio", { name: new RegExp(TXT.mergeRadio) }).check();
  await dlg.getByRole("button", { name: TXT.checkRows }).click();
  await expectValidity(dlg, 5, 3, 2);

  // Run click 1: the dispatch raises (no broker) AFTER the job commits — the
  // API 500s (probed server-side), and because the unhandled 500 carries no
  // CORS headers the browser fetch rejects: the wizard's honest rendered
  // state is its ERR_NETWORK branch, still on the mapping step.
  await dlg.getByRole("button", { name: "Import 3 rows" }).click();
  await expect(dlg.locator('p[role="alert"]')).toHaveText(TXT.runBrokerErr);

  // Run click 2: the job is already "pending" server-side -> 409
  // ERR_IMPORT_STATE -> the landed conflict-recovery screen.
  await dlg.getByRole("button", { name: "Import 3 rows" }).click();
  await expect(dlg.getByText(TXT.conflictBody)).toBeVisible();
  await dlg.getByRole("button", { name: TXT.startOver }).click();
  await expect(dlg.getByText(TXT.uploadHint)).toBeVisible();
  await expect(dlg.getByRole("button", { name: TXT.uploadCta })).toBeDisabled();
  await page.close();
});
