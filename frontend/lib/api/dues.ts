import { api } from "@/lib/api/client";

/**
 * Dues/khata contract (FR-601/602/603, P3.12) over the frozen backend:
 * backend/app/api/v1/dues.py + app/services/dues_service.py. Literal paths
 * keep payloads compile-checked against DuesCreateIn/PaymentIn (schema.d.ts —
 * rule 6). Codegen types the 200 bodies opaque (Record<string, never>), so the
 * response envelope { ok, data | error.code } is asserted here (auth.ts
 * pattern).
 *
 * Money law (CLAUDE.md rule 2): every amount on the wire is a decimal STRING
 * (`dues_service.as_money`); this module never converts to number and screens
 * render strings only through useFormatters. Balance is server-derived —
 * nothing here computes total − Σ payments. POST bodies send money as
 * decimal strings (schema types allow number|string; strings are the law).
 */

export type DuesStatus = "open" | "settled" | "written_off";
/** Backend-assigned aging bucket (dues_service.BUCKETS) — FE never recomputes. */
export type AgingBucket = "current" | "1_30" | "31_60" | "61_90" | "90_plus";
export type PayMethod = "cash" | "bkash" | "nagad" | "bank" | "other";

export const PAY_METHODS: readonly PayMethod[] = ["cash", "bkash", "nagad", "bank", "other"];
export const AGING_BUCKETS: readonly AgingBucket[] = [
  "current",
  "1_30",
  "31_60",
  "61_90",
  "90_plus",
];

/** dues_service._dues_data — ids/money are strings per contract. */
export type DuesRow = {
  id: string;
  contact_id: string;
  deal_id: string | null;
  title: string;
  total: string;
  paid: string;
  balance: string;
  status: DuesStatus;
  due_date: string | null;
  aging: AgingBucket;
};

/** dues_service.list_dues summary — one endpoint feeds the whole FR-603 dashboard. */
export type DuesSummary = Record<AgingBucket, string> & {
  outstanding: string;
  overdue: string;
};

export type DuesListPage = { summary: DuesSummary; items: DuesRow[] };

/** dues_service._payment_data; statement payments arrive ascending by created_at. */
export type PaymentRow = {
  id: string;
  amount: string;
  method: PayMethod;
  paid_at: string | null;
  receipt_file_id: string | null;
  note: string | null;
  entered_by: string;
  created_at: string;
};

export type Statement = DuesRow & { payments: PaymentRow[] };

/** dues_service.add_payment result. */
export type PaymentSaveResult = {
  payment_id: string;
  dues_id: string;
  balance: string;
  status: DuesStatus;
};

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

export async function listDues(): Promise<ApiResult<DuesListPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/dues");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function getStatement(
  duesId: string,
): Promise<ApiResult<Statement>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/dues/{dues_id}", {
      params: { path: { dues_id: duesId } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export type DuesCreateInput = {
  contact_id: string;
  title: string;
  /** Decimal string — never a JS number (money law). */
  total: string;
  deal_id?: string | null;
  /** YYYY-MM-DD or null. */
  due_date?: string | null;
  /** Decimal string; recorded server-side as the FIRST payment (FR-601). */
  advance?: string | null;
  advance_method?: PayMethod;
};

export async function createDues(
  input: DuesCreateInput,
): Promise<ApiResult<DuesRow>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/dues", {
      body: {
        contact_id: input.contact_id,
        title: input.title,
        total: input.total,
        deal_id: input.deal_id ?? null,
        due_date: input.due_date ?? null,
        advance: input.advance ?? null,
        advance_method: input.advance_method ?? "cash",
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export type PaymentInput = {
  /** Decimal string — never a JS number (money law). */
  amount: string;
  method: PayMethod;
  /** YYYY-MM-DD or null. */
  paid_at?: string | null;
  receipt_file_id?: string | null;
  note?: string | null;
};

export async function addPayment(
  duesId: string,
  input: PaymentInput,
): Promise<ApiResult<PaymentSaveResult>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/dues/{dues_id}/payments",
      {
        params: { path: { dues_id: duesId } },
        body: {
          amount: input.amount,
          method: input.method,
          paid_at: input.paid_at ?? null,
          receipt_file_id: input.receipt_file_id ?? null,
          note: input.note ?? null,
        },
      },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * GET /deals/{deal_id} — ONLY the ?deal= prefill for /app/dues/new (P3.9's
 * won-sheet destination). Lives here, not lib/api/deals.ts, because P3.9 owns
 * that module in a parallel branch (2026-12-07 fanout discipline); move it
 * there in the sweep once both land. Shape per deals_service._deal_dict.
 */
export type DealPrefill = {
  id: string;
  title: string;
  value: string;
  status: string;
  contact_id: string | null;
};

export async function getDealForPrefill(
  dealId: string,
): Promise<ApiResult<DealPrefill>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/deals/{deal_id}", {
      params: { path: { deal_id: dealId } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
