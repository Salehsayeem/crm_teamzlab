import type { AgingBucket, DuesRow } from "@/lib/api/dues";
import { formatNumber } from "@/lib/format";

/**
 * Dues pure model (P3.12) — the money-law helpers the screens bind to, all
 * table-tested (CLAUDE.md rule 8). NO parseFloat/Number() on money anywhere:
 * comparisons are digit-wise over decimal strings; the wire strings render
 * untouched through useFormatters. Balance is never computed here — the
 * server's derived strings are the only truth (FR-602).
 */

/* ------------------------------------------------------------------ aging */

const KNOWN_BUCKETS: readonly string[] = [
  "current",
  "1_30",
  "31_60",
  "61_90",
  "90_plus",
];

/** Known bucket → i18n key under dues.buckets; null = unknown (render code). */
export function bucketLabelKey(bucket: string): string | null {
  return KNOWN_BUCKETS.includes(bucket) ? `buckets.${bucket}` : null;
}

export const BUCKET_ORDER: readonly AgingBucket[] = [
  "current",
  "1_30",
  "31_60",
  "61_90",
  "90_plus",
];

/** Badge severity per bucket — presentational only (server owns the bucket). */
export function agingBadgeVariant(
  bucket: string,
): "neutral" | "warn" | "danger" {
  if (bucket === "61_90" || bucket === "90_plus") return "danger";
  if (bucket === "1_30" || bucket === "31_60") return "warn";
  return "neutral";
}

/** FR-603 per-customer aging: group rows by contact, first-seen order. */
export type ContactGroup = { contactId: string; rows: DuesRow[] };

export function groupRowsByContact(items: DuesRow[]): ContactGroup[] {
  const groups = new Map<string, ContactGroup>();
  for (const row of items) {
    const g = groups.get(row.contact_id);
    if (g) g.rows.push(row);
    else groups.set(row.contact_id, { contactId: row.contact_id, rows: [row] });
  }
  return [...groups.values()];
}

/* ------------------------------------------------- decimal-string compare */

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

/**
 * Digit-wise compare of two non-negative decimal strings (no float math).
 * Returns -1 | 0 | 1. Malformed input falls back to raw-string order —
 * callers validate first (validateMoneyAmount / server as_money strings).
 */
export function compareDecimal(a: string, b: string): number {
  const ma = DECIMAL_RE.exec(a.trim());
  const mb = DECIMAL_RE.exec(b.trim());
  if (!ma || !mb) return a < b ? -1 : a > b ? 1 : 0;
  const intA = ma[1];
  const intB = mb[1];
  const width = Math.max(intA.length, intB.length);
  const fracA = (ma[2] ?? "").padEnd(Math.max((ma[2] ?? "").length, (mb[2] ?? "").length), "0");
  const fracB = (mb[2] ?? "").padEnd(fracA.length, "0");
  const normA = intA.padStart(width, "0") + fracA;
  const normB = intB.padStart(width, "0") + fracB;
  return normA < normB ? -1 : normA > normB ? 1 : 0;
}

/** Soft hint only (the 400 ERR_OVERPAY is the authority): strictly above. */
export function isAmountAboveBalance(amount: string, balance: string): boolean {
  return compareDecimal(amount, balance) > 0;
}

/* ------------------------------------------------------- amount validation */

export type AmountError = "errRequired" | "errInvalid" | "errPositive" | null;

/** Money input law: plain decimal, ≤2 fraction digits (paisa), > 0 (backend Money gt=0). */
export function validateMoneyAmount(raw: string): AmountError {
  const text = raw.trim();
  if (text === "") return "errRequired";
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return "errInvalid";
  return compareDecimal(text, "0") > 0 ? null : "errPositive";
}

/* ------------------------------------------------------ payment form state */

export type ReceiptPick = { name: string; sizeBytes: number };

export type PaymentFormState = {
  amount: string;
  method: "cash" | "bkash" | "nagad" | "bank" | "other";
  paidAt: string;
  note: string;
  receipt: ReceiptPick | null;
  receiptFileId: string | null;
  amountError: AmountError | "errOverpay";
  receiptError: string | null;
  bannerCode: string | null;
  phase: "idle" | "uploading" | "saving";
};

export const initialPaymentForm: PaymentFormState = {
  amount: "",
  method: "cash",
  paidAt: "",
  note: "",
  receipt: null,
  receiptFileId: null,
  amountError: null,
  receiptError: null,
  bannerCode: null,
  phase: "idle",
};

export type PaymentFormEvent =
  | { type: "SET"; patch: Partial<Pick<PaymentFormState, "amount" | "method" | "paidAt" | "note">> }
  | { type: "PICK_FILE"; file: ReceiptPick }
  | { type: "REMOVE_FILE" }
  | { type: "SUBMIT" }
  | { type: "UPLOAD_OK"; fileId: string }
  | { type: "UPLOAD_FAILED"; code: string }
  | { type: "SAVE_FAILED"; code: string }
  | { type: "SAVE_OK" };

/** Field-level upload error keys (machine-code-mapped, 03_UI_Spec §5). */
export function receiptErrorKey(code: string): string | null {
  const map: Record<string, string> = {
    ERR_MIME: "receiptErrMime",
    ERR_TOO_LARGE: "receiptErrTooLarge",
    ERR_EMPTY: "receiptErrEmpty",
  };
  return map[code] ?? null;
}

export type FailureSurface =
  | { kind: "amount"; key: "errOverpay" }
  | { kind: "receipt"; key: string }
  | { kind: "banner"; code: string };

/** One mapper for every failure code the payment flow can surface. */
export function paymentFailureSurface(code: string): FailureSurface {
  if (code === "ERR_OVERPAY") return { kind: "amount", key: "errOverpay" };
  const receipt = receiptErrorKey(code);
  if (receipt) return { kind: "receipt", key: receipt };
  return { kind: "banner", code };
}

/**
 * The submit flow's state transitions, pure so the money behaviors are
 * table-tested: SAVE_FAILED never touches the field values (form preserved),
 * ERR_OVERPAY lands inline under amount, and SAVE_OK is the ONLY reset.
 */
export function paymentFormReducer(
  state: PaymentFormState,
  event: PaymentFormEvent,
): PaymentFormState {
  switch (event.type) {
    case "SET":
      return {
        ...state,
        // Editing the amount clears its error (incl. a stale overpay block).
        amountError: event.patch.amount !== undefined ? null : state.amountError,
        ...event.patch,
      };
    case "PICK_FILE":
      return { ...state, receipt: event.file, receiptError: null, receiptFileId: null };
    case "REMOVE_FILE":
      return { ...state, receipt: null, receiptError: null, receiptFileId: null };
    case "SUBMIT": {
      const amountError = validateMoneyAmount(state.amount);
      if (amountError) return { ...state, amountError, bannerCode: null, phase: "idle" };
      return {
        ...state,
        amountError: null,
        receiptError: null,
        bannerCode: null,
        phase: state.receipt ? "uploading" : "saving",
      };
    }
    case "UPLOAD_OK":
      return { ...state, receiptFileId: event.fileId, phase: "saving" };
    case "UPLOAD_FAILED":
    case "SAVE_FAILED": {
      const surface = paymentFailureSurface(event.code);
      if (surface.kind === "amount")
        return { ...state, amountError: surface.key, phase: "idle" };
      if (surface.kind === "receipt")
        return { ...state, receiptError: surface.key, phase: "idle" };
      return { ...state, bannerCode: surface.code, phase: "idle" };
    }
    case "SAVE_OK":
      // Success is the only reset — failed submits keep every value.
      return { ...initialPaymentForm };
  }
}

/* ------------------------------------------------------------- receipt meta */

/** Human receipt size via the numerals formatter (display-only, not money). */
export function receiptSizeLabel(
  sizeBytes: number,
  opts: { locale: "bn" | "en"; numerals: "bengali" | "latin" },
): string {
  return sizeBytes >= 1_048_576
    ? `${formatNumber(Number((sizeBytes / 1_048_576).toFixed(1)), opts)} MB`
    : `${formatNumber(Math.max(1, Math.round(sizeBytes / 1024)), opts)} KB`;
}
