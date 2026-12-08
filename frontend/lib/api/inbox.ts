import { api } from "@/lib/api/client";
import { readQueued, type ApiQueued } from "@/lib/api/queue-fetch";

/**
 * Inbox + outbound-message contract (FR-501–503, P3.13) over the frozen
 * backend: backend/app/api/v1/inbox.py + app/services/whatsapp_service.py.
 * Literal paths keep payloads compile-checked against ConvertIn/SendIn
 * (schema.d.ts — rule 6: OpenAPI is the contract source). Codegen types the
 * 200 bodies opaque, so the response envelope { ok, data | error.code } is
 * asserted here (auth.ts/contacts.ts pattern). All lists are keyset pages:
 * newest first, `next_cursor` null on the last page.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

/** Exactly the API's status enum (list_inbox `status` param / entry.status). */
export const INBOX_STATUSES = ["new", "done", "dismissed"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

/** whatsapp_service.list_inbox item shape (ids as strings per contract). */
export type InboxEntry = {
  id: string;
  status: InboxStatus;
  suggested_name: string | null;
  snippet: string | null;
  contact_id: string;
  contact_name: string | null;
  contact_phone: string | null;
  message_id: string | null;
  created_at: string;
};

export type InboxListPage = { items: InboxEntry[]; next_cursor: string | null };

/** whatsapp_service.get_thread item shape (sent_at is nullable upstream). */
export type ThreadMessage = {
  id: string;
  direction: string;
  body: string | null;
  status: string;
  template_name: string | null;
  sent_at: string | null;
  created_at: string;
};

export type ThreadPage = { items: ThreadMessage[]; next_cursor: string | null };

export type ConvertResult = { deal_id: string; entry_id: string; status: "done" };
export type TriageResult = { id: string; status: InboxStatus };
export type SendResult = {
  id: string;
  contact_id: string;
  direction: "out";
  status: string;
  wa_message_id: string;
};

/** ConvertIn maxLength (backend/app/api/v1/inbox.py). */
export const NAME_MAX = 200;
/** SendIn bounds (backend/app/api/v1/inbox.py). */
export const BODY_MIN = 1;
export const BODY_MAX = 4096;

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

function decode<T>(
  response: Response,
  data: unknown,
  error: unknown,
): ApiResult<T> {
  const envelope = (response.ok ? data : error) as Envelope<T> | undefined;
  if (envelope?.ok === true) return { ok: true, data: envelope.data };
  if (envelope?.ok === false) return { ok: false, code: envelope.error.code };
  return { ok: false, code: response.status >= 500 ? "ERR_SERVER" : "ERR_HTTP" };
}

export type ListInboxParams = {
  status?: InboxStatus;
  limit?: number;
  cursor?: string;
};

export async function listInbox(
  params: ListInboxParams = {},
): Promise<ApiResult<InboxListPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/inbox", {
      params: { query: { ...params } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function getInboxThread(
  entryId: string,
  params: { limit?: number; cursor?: string } = {},
): Promise<ApiResult<ThreadPage>> {
  try {
    const { data, error, response } = await api.GET(
      "/api/v1/inbox/{entry_id}/thread",
      { params: { path: { entry_id: entryId }, query: { ...params } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * POST /inbox/{entry_id}/convert. A cleared/blank name submits null — the
 * backend then falls through its own chain (parked suggestion → phone), so
 * the frontend never re-derives the suggestion (FR-503).
 */
export async function convertEntry(
  entryId: string,
  name: string | null,
): Promise<ApiResult<ConvertResult>> {
  // Normalize at the boundary: trim, blank → null (backend fallback chain:
  // request name → parked suggestion → phone re-derivation server-side).
  const trimmed = name?.trim() ?? "";
  if (trimmed.length > NAME_MAX) {
    // Client-side mirror of ConvertIn's maxLength — no API call.
    return { ok: false, code: "ERR_VALIDATION" };
  }
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/inbox/{entry_id}/convert",
      { params: { path: { entry_id: entryId } }, body: { name: trimmed === "" ? null : trimmed } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function resolveEntry(
  entryId: string,
): Promise<ApiResult<TriageResult>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/inbox/{entry_id}/resolve",
      { params: { path: { entry_id: entryId } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function dismissEntry(
  entryId: string,
): Promise<ApiResult<TriageResult>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/inbox/{entry_id}/dismiss",
      { params: { path: { entry_id: entryId } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * POST /messages/send — the thread reply path. An empty/blank body is
 * refused here without hitting the API (backend 400 ERR_VALIDATION).
 * Offline (P3.16 queue) resolves as the typed queued envelope — the
 * composer keeps the text; the shell banner owns the queued state.
 */
export async function sendInboxMessage(input: {
  contactId: string;
  body: string;
}): Promise<ApiResult<SendResult> | ApiQueued> {
  const body = input.body.trim();
  if (body.length < BODY_MIN || body.length > BODY_MAX) {
    return { ok: false, code: "ERR_VALIDATION" };
  }
  try {
    const { data, error, response } = await api.POST("/api/v1/messages/send", {
      body: { contact_id: input.contactId, body },
    });
    const queued = readQueued(data);
    if (queued) return { ok: true, queued };
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
