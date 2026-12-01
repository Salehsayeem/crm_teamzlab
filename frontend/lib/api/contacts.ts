import { api } from "@/lib/api/client";

/**
 * Contacts contract (FR-201/204/206, P3.8) over the frozen backend:
 * backend/app/api/v1/contacts.py + app/services/contacts_service.py. Literal
 * paths keep payloads compile-checked against ContactIn/ContactPatch/BulkIn
 * (schema.d.ts — rule 6: OpenAPI is the contract source). Codegen types the
 * 200 bodies opaque (Record<string, never>), so the response envelope
 * { ok, data | error.code } is asserted here (auth.ts pattern).
 *
 * Export is the one non-envelope surface: raw text/csv with the continuation
 * cursor riding the X-Next-Cursor response header. openapi-fetch hands the
 * raw body back via parseAs "text" and the untouched Response — read both
 * here, still through the generated client (brief ruling; no hand-written
 * fetch anywhere).
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

/** contacts_service._contact_dict (ids/money are strings per contract). */
export type Contact = {
  id: string;
  name: string;
  primary_phone: string | null;
  secondary_phone: string | null;
  email: string | null;
  address: string | null;
  company_id: string | null;
  owner_id: string | null;
  tags: string[];
  custom: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

/** Exactly the list API's param set (a saved view must round-trip through it). */
export type ContactListParams = {
  query?: string;
  owner_id?: string;
  tag?: string;
  limit?: number;
  cursor?: string;
};

export type ContactListPage = { items: Contact[]; next_cursor: string | null };

export type BulkAction = "assign_owner" | "tag" | "delete";
export type BulkResult = { updated: number };
export type DeleteResult = { id: string; deleted: boolean };

/** Backend validate_bulk cap (contacts_service.MAX_BULK_IDS). */
export const MAX_BULK_IDS = 500;

/** Timeline item payload (FR-207; 05_Schema §3 UNION, timeline_service). */
export type TimelineItem = (
  | {
      type: "activity";
      activity_type: string;
      subject: string;
      status: string | null;
      due_at: string | null;
      assignee_id: string | null;
    }
  | {
      type: "message";
      direction: string;
      body: string;
      status: string;
      template_name: string | null;
    }
  | {
      type: "payment";
      amount: string;
      method: string;
      paid_at: string | null;
      note: string | null;
      dues_account_id: string;
    }
  | {
      type: "deal";
      title: string;
      value: string;
      status: string;
      stage_id: string | null;
      pipeline_id: string | null;
    }
) & { id: string; event_at: string };

export type TimelinePage = { items: TimelineItem[]; next_cursor: string | null };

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

export async function listContacts(
  params: ContactListParams = {},
): Promise<ApiResult<ContactListPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/contacts", {
      params: { query: { ...params } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function getContact(id: string): Promise<ApiResult<Contact>> {
  try {
    const { data, error, response } = await api.GET(
      "/api/v1/contacts/{contact_id}",
      { params: { path: { contact_id: id } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export type ContactInput = {
  name: string;
  primary_phone?: string | null;
  secondary_phone?: string | null;
  email?: string | null;
  address?: string | null;
  company_id?: string | null;
  owner_id?: string | null;
  tags?: string[];
  custom?: Record<string, unknown>;
};

export async function createContact(
  input: ContactInput,
): Promise<ApiResult<Contact>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/contacts", {
      body: {
        name: input.name,
        primary_phone: input.primary_phone ?? null,
        secondary_phone: input.secondary_phone ?? null,
        email: input.email ?? null,
        address: input.address ?? null,
        company_id: input.company_id ?? null,
        owner_id: input.owner_id ?? null,
        tags: input.tags ?? [],
        // Codegen narrows jsonb to Record<string, never>; a cast at this one
        // boundary keeps real payloads flowing (auth.ts envelope pattern's
        // documented codegen gap, same as onboarding.ts).
        custom: (input.custom ?? {}) as Record<string, never>,
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function updateContact(
  id: string,
  patch: Partial<ContactInput>,
): Promise<ApiResult<Contact>> {
  try {
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) body[key] = value;
    }
    const { data, error, response } = await api.PATCH(
      "/api/v1/contacts/{contact_id}",
      { params: { path: { contact_id: id } }, body: body as never },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function deleteContact(
  id: string,
): Promise<ApiResult<DeleteResult>> {
  try {
    const { data, error, response } = await api.DELETE(
      "/api/v1/contacts/{contact_id}",
      { params: { path: { contact_id: id } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * POST /contacts/bulk. The wrapper refuses empty/oversized id lists without
 * hitting the API (backend 400 ERR_INVALID_BULK_ACTION — MAX_BULK_IDS 500);
 * the bulk bar additionally caps selection so this is defense in depth.
 */
export async function bulkContacts(
  action: BulkAction,
  ids: string[],
  opts: { owner_id?: string; tags?: string[] } = {},
): Promise<ApiResult<BulkResult>> {
  if (ids.length === 0 || ids.length > MAX_BULK_IDS) {
    return { ok: false, code: "ERR_INVALID_BULK_ACTION" };
  }
  try {
    const { data, error, response } = await api.POST("/api/v1/contacts/bulk", {
      body: {
        action,
        ids,
        owner_id: opts.owner_id ?? null,
        tags: opts.tags ?? null,
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export type ExportPage = { csv: string; nextCursor: string | null };

/**
 * One raw text/csv export page (≤10k rows). The cursor rides the
 * X-Next-Cursor header (absent = last page); parseAs "text" avoids
 * openapi-fetch's JSON parse of a CSV body.
 */
export async function exportContactsPage(
  params: { limit?: number; cursor?: string } = {},
): Promise<ApiResult<ExportPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/contacts/export", {
      params: { query: { ...params } },
      parseAs: "text",
    });
    if (!response.ok) return decode(response, undefined, error);
    return {
      ok: true,
      data: {
        csv: typeof data === "string" ? data : "",
        nextCursor: response.headers.get("X-Next-Cursor"),
      },
    };
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * Chunked export chain (FR-204 anti-lock-in promise): follows X-Next-Cursor
 * until the header disappears and joins the raw CSV chunks (BOM already on
 * the first chunk from the backend).
 */
export async function exportAllContacts(): Promise<ApiResult<{ csv: string }>> {
  const chunks: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await exportContactsPage(cursor ? { cursor } : {});
    if (!page.ok) return page;
    chunks.push(page.data.csv);
    cursor = page.data.nextCursor;
    if (!cursor) return { ok: true, data: { csv: chunks.join("") } };
  }
}

/** 360 timeline page (timeline_service.contact_timeline). */
export async function listTimeline(
  contactId: string,
  params: { limit?: number; cursor?: string } = {},
): Promise<ApiResult<TimelinePage>> {
  try {
    const { data, error, response } = await api.GET(
      "/api/v1/contacts/{contact_id}/timeline",
      { params: { path: { contact_id: contactId }, query: { ...params } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
