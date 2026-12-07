import { describe, expect, it } from "vitest";
import { NAME_MAX, type InboxListPage, type ThreadPage } from "@/lib/api/inbox";
import {
  accumulateThread,
  appendSent,
  convertName,
  INBOX_TABS,
  messageTime,
  removeEntry,
  sendBody,
  sendErrorKey,
  threadToChat,
  triageErrorKind,
} from "@/components/features/inbox/model";
import { affordancesFor } from "@/components/features/inbox/affordances";

const entry = (id: string): InboxListPage["items"][number] =>
  ({
    id,
    status: "new",
    suggested_name: null,
    snippet: null,
    contact_id: `c-${id}`,
    contact_name: `contact-${id}`,
    contact_phone: null,
    message_id: null,
    created_at: "2026-12-07T10:00:00+00:00",
  }) as InboxListPage["items"][number];

const msg = (id: string, direction: string): ThreadPage["items"][number] =>
  ({
    id,
    direction,
    body: `body-${id}`,
    status: direction === "out" ? "sent" : "received",
    template_name: null,
    sent_at: `2026-12-07T10:0${id.length}:00+00:00`,
    created_at: `2026-12-07T09:0${id.length}:00+00:00`,
  }) as ThreadPage["items"][number];

describe("convertName (FR-503 chip payload; backend fallback chain)", () => {
  it.each([
    ["untouched suggestion passes through", "পাইপ লিক", { ok: true, value: "পাইপ লিক" }],
    ["edited value is trimmed", "  edited  ", { ok: true, value: "edited" }],
    ["cleared field submits null (server re-derives)", "", { ok: true, value: null }],
    ["whitespace-only submits null", "   ", { ok: true, value: null }],
  ])("%s", (_name, input, expected) => {
    expect(convertName(input)).toEqual(expected);
  });

  it(`accepts exactly ConvertIn maxLength (${NAME_MAX}) and rejects over it`, () => {
    expect(convertName("x".repeat(NAME_MAX)).ok).toBe(true);
    expect(convertName("x".repeat(NAME_MAX + 1))).toEqual({
      ok: false,
      code: "ERR_VALIDATION",
    });
  });
});

describe("sendBody (SendIn bounds 1–4096)", () => {
  it.each([
    ["normal text", "hello", { ok: true, value: "hello" }],
    ["trim", "  hi  ", { ok: true, value: "hi" }],
    ["blank refused", "   ", { ok: false, code: "ERR_VALIDATION" }],
    ["empty refused", "", { ok: false, code: "ERR_VALIDATION" }],
  ])("%s", (_name, input, expected) => {
    expect(sendBody(input)).toEqual(expected);
  });

  it("accepts the 4096 boundary, rejects 4097", () => {
    expect(sendBody("x".repeat(4096)).ok).toBe(true);
    expect(sendBody("x".repeat(4097)).ok).toBe(false);
  });
});

describe("removeEntry (optimistic triage removal)", () => {
  const pages = [
    { items: [entry("a"), entry("b")], next_cursor: "c" },
    { items: [entry("c")], next_cursor: null },
  ];

  it("drops only the triaged entry, preserving page structure", () => {
    const out = removeEntry(pages, "b");
    expect(out.map((p) => p.items.map((i) => i.id))).toEqual([["a"], ["c"]]);
    expect(out.map((p) => p.next_cursor)).toEqual(["c", null]);
    expect(pages[0].items.map((i) => i.id)).toEqual(["a", "b"]); // original untouched
  });

  it("unknown id is a no-op", () => {
    expect(removeEntry(pages, "zz")[0].items).toHaveLength(2);
  });
});

describe("thread reversal + accumulation (FR-502)", () => {
  it("reverses the newest-first payload for chat display", () => {
    // API order: newest → oldest. Display must read oldest → newest.
    const payload = [msg("m3", "in"), msg("m2", "out"), msg("m1", "in")];
    expect(threadToChat(payload).map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(payload.map((m) => m.id)).toEqual(["m3", "m2", "m1"]); // input untouched
  });

  it("concatenates load-older pages and dedupes refetch races", () => {
    const pages: { items: ThreadPage["items"]; next_cursor: string | null }[] = [
      { items: [msg("m3", "in")], next_cursor: "cur" },
      { items: [msg("m3", "in"), msg("m2", "out")], next_cursor: null },
    ];
    // newest-first across pages; display order oldest → newest
    expect(accumulateThread(pages as ThreadPage[]).map((m) => m.id)).toEqual(["m3", "m2"]);
    expect(threadToChat(accumulateThread(pages as ThreadPage[])).map((m) => m.id)).toEqual([
      "m2",
      "m3",
    ]);
  });

  it("messageTime mirrors the backend coalesce(sent_at, created_at)", () => {
    const m = msg("m1", "in");
    expect(messageTime(m)).toBe(m.sent_at);
    expect(messageTime({ ...m, sent_at: null })).toBe(m.created_at);
  });
});

describe("appendSent (send success inserts the outbound)", () => {
  it("prepends to the newest page (newest-first cache)", () => {
    const pages: ThreadPage[] = [
      { items: [msg("m3", "in")], next_cursor: null },
    ];
    const out = appendSent(pages, { id: "m9", status: "sent" }, "reply");
    expect(out[0].items[0]).toMatchObject({ id: "m9", direction: "out", body: "reply" });
    expect(out[0].items.map((m) => m.id)).toEqual(["m9", "m3"]);
    expect(threadToChat(accumulateThread(out)).map((m) => m.id)).toEqual(["m3", "m9"]);
  });

  it("seeds a page when the cache is empty", () => {
    const out = appendSent([], { id: "m9", status: "sent" }, "reply");
    expect(out).toHaveLength(1);
    expect(out[0].items).toHaveLength(1);
  });
});

describe("triage error classes (02_AppFlow §4 mapping)", () => {
  it.each([
    ["ERR_FORBIDDEN", "denied"],
    ["ERR_CONFLICT", "conflict"],
    ["ERR_NO_PIPELINE", "retryable"],
    ["ERR_NETWORK", "retryable"],
    ["ERR_SERVER", "retryable"],
  ])("%s -> %s", (code, expected) => {
    expect(triageErrorKind(code)).toBe(expected);
  });

  it("maps send-404 to the no-channel copy key, not thread-404", () => {
    expect(sendErrorKey("ERR_NOT_FOUND")).toBe("noChannel");
    expect(sendErrorKey("ERR_PROVIDER")).toBe("ERR_PROVIDER");
  });
});

describe("inbox affordance mirror (FR-901 over the session role)", () => {
  it.each([
    ["owner", { canRead: true, canTriage: true, canSend: true }],
    ["admin", { canRead: true, canTriage: true, canSend: true }],
    ["member", { canRead: true, canTriage: true, canSend: true }],
    ["viewer", { canRead: true, canTriage: false, canSend: false }],
    [null, { canRead: false, canTriage: false, canSend: false }],
    ["ghost", { canRead: false, canTriage: false, canSend: false }],
  ])("role %j -> %j", (role, expected) => {
    expect(affordancesFor(role as string | null)).toEqual(expected);
  });

  it("tabs keep the triage order with 'new' as the default queue", () => {
    expect([...INBOX_TABS]).toEqual(["new", "done", "dismissed"]);
  });
});
