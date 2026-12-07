import { expect, test, type Page } from "@playwright/test";
import { pinLocaleEn, readOtpFromBackendLog } from "./helpers";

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

/** Bearer from the session store — the same token the app's client injects. */
async function bearer(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("bikri-session") ?? "null") as
      | { state?: { token?: string } }
      | null;
    return raw?.state?.token ?? "";
  });
  expect(token).not.toBe("");
  return token;
}

test("offline queue golden path: done offline → queued banner → online → flushed server-side", async ({
  page,
}) => {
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
