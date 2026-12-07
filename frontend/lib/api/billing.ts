import { api } from "@/lib/api/client";

/**
 * Billing contract (FR-903/904, P3.15) over the frozen backend:
 * backend/app/api/v1/billing.py + app/services/{billing,limits}_service.py.
 * Literal paths keep payloads compile-checked against CheckoutIn /
 * ManualInvoiceIn (schema.d.ts — rule 6). Codegen types all six billing
 * responses opaque (Record<string, never>), so the { ok, data | error.code }
 * envelope is asserted here (auth.ts pattern); data shapes mirror the frozen
 * backend source — no invented fields.
 *
 * Money is a NUMERIC wire string end-to-end: `amount`/`price` are passed to
 * formatMoney untouched, never parseFloat (CLAUDE.md rule 2). Non-owner calls
 * get 403 ERR_FORBIDDEN (billing.manage is owner-only, FR-901); the double
 * mark-paid guard is 409 ERR_CONFLICT, an unknown invoice 404 ERR_NOT_FOUND.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

export type PlanId = "free" | "starter" | "pro" | "business";
/** CheckoutIn/ManualInvoiceIn accept exactly these (backend Literal). */
export type PaidPlan = Exclude<PlanId, "free">;
export type CheckoutProvider = "bkash" | "nagad" | "stripe";
export type InvoiceProvider = CheckoutProvider | "manual";
/** 05_Schema §3 invoice_status CHECK. */
export type InvoiceStatus = "pending" | "paid" | "failed" | "refunded";

/** GET /billing/plans row — limits keys are users/contacts/pipelines here. */
export type PlanCard = {
  id: PlanId;
  name: string;
  price: string;
  limits: {
    users: number | null;
    contacts: number | null;
    pipelines: number | null;
  };
};

export type UsageEntry = { used: number; limit: number | null };

/** GET /billing/subscription — the only usage/caps surface in the API. */
export type Subscription = {
  plan: string;
  trial_active: boolean;
  trial_ends_at: string | null;
  usage: {
    contacts: UsageEntry;
    pipelines: UsageEntry;
    seats: UsageEntry;
  };
};

export type Invoice = {
  id: string;
  subscription_id: string | null;
  provider: InvoiceProvider;
  amount: string;
  status: InvoiceStatus;
  external_id: string | null;
  paid_at: string | null;
  created_at: string | null;
};

/** POST /billing/checkout — invoice plus plan and the provider URL. */
export type CheckoutResult = Invoice & {
  plan: PaidPlan;
  checkout_url: string;
};

/** POST /billing/manual-invoice — provider "manual", external_id null. */
export type ManualInvoiceResult = Invoice & { plan: PaidPlan };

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

/** Authenticated, any role (wave-A1 ruling) — the pricing catalog. */
export async function getPlans(): Promise<ApiResult<PlanCard[]>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/billing/plans");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Owner only (billing.manage); non-owner → 403 ERR_FORBIDDEN. */
export async function getSubscription(): Promise<ApiResult<Subscription>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/billing/subscription");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function startCheckout(
  provider: CheckoutProvider,
  plan: PaidPlan,
): Promise<ApiResult<CheckoutResult>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/billing/checkout", {
      body: { provider, plan },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function createManualInvoice(
  plan: PaidPlan,
): Promise<ApiResult<ManualInvoiceResult>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/billing/manual-invoice", {
      body: { plan },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Idempotent paid-once guard: non-payable → 409 ERR_CONFLICT; unknown → 404. */
export async function markInvoicePaid(
  invoiceId: string,
): Promise<ApiResult<Invoice>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/billing/manual-invoice/{invoice_id}/mark-paid",
      { params: { path: { invoice_id: invoiceId } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function listInvoices(): Promise<ApiResult<Invoice[]>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/billing/invoices");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
