import { api } from "@/lib/api/client";
import { readQueued, type ApiQueued } from "@/lib/api/queue-fetch";

/**
 * Activities contract (FR-401/402/404, P3.10) over the frozen backend:
 * backend/app/api/v1/activities.py + app/services/activities_service.py.
 * Literal paths keep payloads compile-checked against ActivityIn (schema.d.ts
 * — rule 6: OpenAPI is the contract source). Codegen types EVERY activities
 * 200 body opaque (Record<string, never> — same gap class as P3.7's
 * /workspace), so the envelope { ok, data | error.code } AND the row shapes
 * are asserted here (auth.ts pattern; activities_service._serialize is the
 * shape source — ids/money-adjacent fields are strings, never numbers).
 *
 * Today (GET /activities/today) returns ONE flat array: open tasks assigned to
 * the JWT subject with due_at < next Dhaka midnight, ordered
 * `(due_at < now), due_at ASC` — overdue block first. The `overdue` flag and
 * that order ARE the backend contract (P2.10 single query); the frontend
 * never recomputes the today boundary and never re-sorts.
 */

/** activities_service._serialize (type per the activities CHECK constraint). */
export type ActivityType = "task" | "call" | "note" | "meeting";
export type ActivityStatus = "open" | "done";

export type Activity = {
  id: string;
  tenant_id: string;
  type: ActivityType;
  subject: string;
  body: string | null;
  status: ActivityStatus;
  due_at: string | null;
  done_at: string | null;
  duration_sec: number | null;
  outcome: string | null;
  assignee_id: string;
  contact_id: string | null;
  deal_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** today() = _serialize + the server-computed overdue flag (contract field). */
export type TodayItem = Activity & { overdue: boolean };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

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

/** Runtime shape assert for the opaque 200 bodies (contract drift → ERR_HTTP). */
export function isActivity(value: unknown): value is Activity {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.tenant_id === "string" &&
    (v.type === "task" || v.type === "call" || v.type === "note" || v.type === "meeting") &&
    typeof v.subject === "string" &&
    (v.status === "open" || v.status === "done") &&
    (typeof v.due_at === "string" || v.due_at === null) &&
    (typeof v.done_at === "string" || v.done_at === null) &&
    (typeof v.duration_sec === "number" || v.duration_sec === null) &&
    (typeof v.outcome === "string" || v.outcome === null) &&
    typeof v.assignee_id === "string" &&
    (typeof v.contact_id === "string" || v.contact_id === null) &&
    (typeof v.deal_id === "string" || v.deal_id === null) &&
    typeof v.created_by === "string" &&
    typeof v.created_at === "string" &&
    typeof v.updated_at === "string"
  );
}

export function isTodayItem(value: unknown): value is TodayItem {
  return isActivity(value) && typeof (value as { overdue?: unknown }).overdue === "boolean";
}

/** GET /activities/today — flat TodayItem[]; order/flag honored verbatim. */
export async function listToday(): Promise<ApiResult<TodayItem[]>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/activities/today");
    const decoded = decode<unknown[]>(response, data, error);
    if (!decoded.ok) return decoded;
    if (!Array.isArray(decoded.data) || !decoded.data.every(isTodayItem)) {
      return { ok: false, code: "ERR_HTTP" };
    }
    return { ok: true, data: decoded.data };
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** POST /activities/{id}/done — idempotent server-side; noop when already
 * done. Offline (P3.16 queue) resolves as the typed queued envelope — the
 * host commits optimistically; the banner owns the queued state. */
export async function completeActivity(id: string): Promise<ApiResult<Activity> | ApiQueued> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/activities/{activity_id}/done",
      { params: { path: { activity_id: id } } },
    );
    const queued = readQueued(data);
    if (queued) return { ok: true, queued };
    return decodeItem(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** POST /activities/{id}/undo — idempotent; noop when already open; queued
 * envelope offline (same as completeActivity). */
export async function undoActivity(id: string): Promise<ApiResult<Activity> | ApiQueued> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/activities/{activity_id}/undo",
      { params: { path: { activity_id: id } } },
    );
    const queued = readQueued(data);
    if (queued) return { ok: true, queued };
    return decodeItem(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

function decodeItem(
  response: Response,
  data: unknown,
  error: unknown,
): ApiResult<Activity> {
  const decoded = decode<unknown>(response, data, error);
  if (!decoded.ok) return decoded;
  return isActivity(decoded.data)
    ? { ok: true, data: decoded.data }
    : { ok: false, code: "ERR_HTTP" };
}

/**
 * Call-log mirrors of the frozen backend validators (activities_service
 * validate_fields/validate_link + the ActivityIn schema) — pure, table-tested;
 * the sheet calls these BEFORE the network so 422s never leave the client.
 * Codes match the backend exactly: ERR_CALL_FIELDS 422 (duration/outcome are
 * calls-only), ERR_LINK_REQUIRED 422, ERR_VALIDATION 422 (subject 1..200,
 * outcome ≤40, duration_sec ≥0 integer).
 */
export type CallLogInput = {
  subject: string;
  /** FR-404 notes ride the ActivityIn body field. */
  body?: string | null;
  contact_id?: string | null;
  deal_id?: string | null;
  outcome?: string | null;
  duration_sec?: number | null;
};

/** The calls-only field rule, isolated so the mirror is testable for ANY type. */
export function validateCallFields(
  type: ActivityType,
  fields: { outcome?: string | null; duration_sec?: number | null },
): string | null {
  const hasCallFields = fields.outcome !== null && fields.outcome !== undefined
    || fields.duration_sec !== null && fields.duration_sec !== undefined;
  return type !== "call" && hasCallFields ? "ERR_CALL_FIELDS" : null;
}

export type CallLogValidation =
  | { ok: true; body: CallLogInput & { type: "call" } }
  | { ok: false; code: string };

export function validateCallLog(input: CallLogInput): CallLogValidation {
  const fieldsCode = validateCallFields("call", input);
  if (fieldsCode) return { ok: false, code: fieldsCode };
  const subject = input.subject.trim();
  if (!subject || subject.length > 200) return { ok: false, code: "ERR_VALIDATION" };
  if (input.outcome && input.outcome.length > 40) return { ok: false, code: "ERR_VALIDATION" };
  if (
    input.duration_sec !== null &&
    input.duration_sec !== undefined &&
    (!Number.isInteger(input.duration_sec) || input.duration_sec < 0)
  ) {
    return { ok: false, code: "ERR_VALIDATION" };
  }
  if (!input.contact_id && !input.deal_id) return { ok: false, code: "ERR_LINK_REQUIRED" };
  return {
    ok: true,
    body: {
      type: "call",
      subject,
      body: input.body ?? null,
      contact_id: input.contact_id ?? null,
      deal_id: input.deal_id ?? null,
      outcome: input.outcome || null,
      duration_sec: input.duration_sec ?? null,
    },
  };
}

/** POST /activities — log a call (FR-404). Calls have no done state. */
export async function logCall(
  body: CallLogInput & { type: "call" },
): Promise<ApiResult<Activity>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/activities", { body });
    return decodeItem(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
