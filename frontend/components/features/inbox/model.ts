import {
  BODY_MAX,
  BODY_MIN,
  NAME_MAX,
  type InboxListPage,
  type InboxStatus,
  type ThreadMessage,
  type ThreadPage,
} from "@/lib/api/inbox";

/**
 * Pure inbox helpers (P3.13) — table-testable out of the JSX, same split as
 * the contacts timeline-model. The capture suggestion is SERVER-DERIVED
 * (whatsapp_service.suggest_deal_name parks it at webhook time); the frontend
 * only renders and forwards edits, never re-derives (FR-503).
 */

/**
 * ConvertIn payload from the editable chip field: trim, blank → null so the
 * backend falls through its own chain (parked suggestion → phone). Over-long
 * input is rejected client-side matching ConvertIn's maxLength.
 */
export function convertName(input: string):
  | { ok: true; value: string | null }
  | { ok: false; code: "ERR_VALIDATION" } {
  const value = input.trim();
  if (value.length > NAME_MAX) return { ok: false, code: "ERR_VALIDATION" };
  return { ok: true, value: value === "" ? null : value };
}

/** SendIn body: trimmed, 1–4096 (backend ERR_VALIDATION bounds). */
export function sendBody(input: string):
  | { ok: true; value: string }
  | { ok: false; code: "ERR_VALIDATION" } {
  const value = input.trim();
  if (value.length < BODY_MIN || value.length > BODY_MAX) {
    return { ok: false, code: "ERR_VALIDATION" };
  }
  return { ok: true, value };
}

/** Optimistic triage removal: drop the entry from cached pages immutably. */
export function removeEntry(
  pages: InboxListPage[],
  entryId: string,
): InboxListPage[] {
  return pages.map((page) => ({
    ...page,
    items: page.items.filter((item) => item.id !== entryId),
  }));
}

/**
 * Concatenates cursor pages (newest-first) deduping by message id — a
 * refetch race must not double-render an event (timeline-model precedent).
 */
export function accumulateThread(pages: ThreadPage[]): ThreadMessage[] {
  const seen = new Set<string>();
  const items: ThreadMessage[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

/** The thread payload is newest-first; chat display runs oldest → newest. */
export function threadToChat(items: ThreadMessage[]): ThreadMessage[] {
  return [...items].reverse();
}

/**
 * Send success inserts the outbound message into the newest-first cache
 * (page 0 is the newest page); the following refetch true-ups sent_at.
 */
export function appendSent(
  pages: ThreadPage[],
  sent: { id: string; status: string },
  body: string,
): ThreadPage[] {
  const message: ThreadMessage = {
    id: sent.id,
    direction: "out",
    body,
    status: sent.status,
    template_name: null,
    sent_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };
  if (pages.length === 0) {
    return [{ items: [message], next_cursor: null }];
  }
  const [first, ...rest] = pages;
  return [{ ...first, items: [message, ...first.items] }, ...rest];
}

/** The backend sorts on coalesce(sent_at, created_at) — mirror it for display. */
export function messageTime(message: ThreadMessage): string {
  return message.sent_at ?? message.created_at;
}

/**
 * Triage/write error classes (02_AppFlow §4): a 403 renders the denied
 * panel, a 409 (already triaged) maps to a "handled elsewhere" refresh —
 * NOT a Retry loop — everything else is a retryable error banner.
 */
export type TriageErrorKind = "denied" | "conflict" | "retryable";

export function triageErrorKind(code: string): TriageErrorKind {
  if (code === "ERR_FORBIDDEN") return "denied";
  if (code === "ERR_CONFLICT") return "conflict";
  return "retryable";
}

/**
 * Send errors need context-specific copy: on the reply path ERR_NOT_FOUND
 * means "no connected whatsapp channel" (whatsapp_service.send_message), not
 * a missing thread.
 */
export function sendErrorKey(code: string): string {
  return code === "ERR_NOT_FOUND" ? "noChannel" : code;
}

/** Tab order is the triage workflow: the "new" queue is the default. */
export const INBOX_TABS: readonly InboxStatus[] = ["new", "done", "dismissed"];
