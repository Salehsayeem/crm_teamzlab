import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/format";
import {
  agingBadgeVariant,
  bucketLabelKey,
  compareDecimal,
  groupRowsByContact,
  initialPaymentForm,
  isAmountAboveBalance,
  paymentFailureSurface,
  paymentFormReducer,
  receiptErrorKey,
  receiptSizeLabel,
  validateMoneyAmount,
} from "@/components/features/dues/model";
import type { DuesRow } from "@/lib/api/dues";

/** Dues pure model (P3.12) — table-driven per CLAUDE.md rule 8: money
 * comparisons, aging labels, overpay mapping, form preservation. */

const row = (over: Partial<DuesRow> & { id: string }): DuesRow => ({
  contact_id: "c1",
  deal_id: null,
  title: `Account ${over.id}`,
  total: "1000.00",
  paid: "0.00",
  balance: "1000.00",
  status: "open",
  due_date: null,
  aging: "current",
  ...over,
});

describe("bucketLabelKey — backend bucket to i18n key", () => {
  it("maps every known bucket, rejects unknown", () => {
    const cases: Array<[string, string | null]> = [
      ["current", "buckets.current"],
      ["1_30", "buckets.1_30"],
      ["31_60", "buckets.31_60"],
      ["61_90", "buckets.61_90"],
      ["90_plus", "buckets.90_plus"],
      ["", null],
      ["0_15", null],
      ["CURRENT", null],
    ];
    for (const [bucket, expected] of cases) {
      expect(bucketLabelKey(bucket)).toBe(expected);
    }
  });
});

describe("agingBadgeVariant", () => {
  it("neutral current, warn <=60, danger >60", () => {
    const cases: Array<[string, string]> = [
      ["current", "neutral"],
      ["1_30", "warn"],
      ["31_60", "warn"],
      ["61_90", "danger"],
      ["90_plus", "danger"],
    ];
    for (const [bucket, expected] of cases) {
      expect(agingBadgeVariant(bucket)).toBe(expected);
    }
  });
});

describe("groupRowsByContact — FR-603 per-customer aging", () => {
  it("groups by contact_id preserving first-seen order", () => {
    const items = [
      row({ id: "d1", contact_id: "c2" }),
      row({ id: "d2", contact_id: "c1" }),
      row({ id: "d3", contact_id: "c2" }),
    ];
    const groups = groupRowsByContact(items);
    expect(groups.map((g) => g.contactId)).toEqual(["c2", "c1"]);
    expect(groups[0].rows.map((r) => r.id)).toEqual(["d1", "d3"]);
    expect(groups[1].rows.map((r) => r.id)).toEqual(["d2"]);
  });

  it("single row, single group", () => {
    expect(groupRowsByContact([row({ id: "d1" })])).toEqual([
      { contactId: "c1", rows: [row({ id: "d1" })] },
    ]);
  });
});

describe("compareDecimal / isAmountAboveBalance — digit-wise, no float", () => {
  it("orders decimal strings exactly", () => {
    const cases: Array<[string, string, number]> = [
      ["0", "0", 0],
      ["0.00", "0", 0],
      ["2", "10", -1],
      ["10", "2", 1],
      ["125000.55", "125000.55", 0],
      ["0.1", "0.10", 0],
      ["0.10", "0.09", 1],
      ["999.99", "1000", -1],
      ["12345678.90", "1234567.90", 1],
      ["5.5", "5.45", 1],
    ];
    for (const [a, b, expected] of cases) {
      expect(compareDecimal(a, b)).toBe(expected);
    }
  });

  it("soft overpay hint: strictly-above only (exact settle passes)", () => {
    const cases: Array<[string, string, boolean]> = [
      ["124999.45", "124999.45", false], // exact settle — allowed
      ["124999.45", "124999.44", true],
      ["124999.44", "124999.45", false],
      ["0.01", "0.00", true],
      ["0.00", "0.00", false],
      ["0.1", "0.09", true],
      ["999999999999.99", "999999999999.98", true],
    ];
    for (const [amount, balance, expected] of cases) {
      expect(isAmountAboveBalance(amount, balance)).toBe(expected);
    }
  });
});

describe("validateMoneyAmount — paisa-exact input law", () => {
  it("accepts plain decimals <=2 fraction digits, > 0", () => {
    const cases: Array<[string, string | null]> = [
      ["125000.55", null],
      ["0.01", null],
      ["500", null],
      [" 500.5 ", null], // trimmed
      ["", "errRequired"],
      ["   ", "errRequired"],
      ["0", "errPositive"],
      ["0.00", "errPositive"],
      ["12.345", "errInvalid"], // sub-paisa
      ["12.", "errInvalid"],
      ["12,000", "errInvalid"], // grouping typed by hand
      ["-5", "errInvalid"], // negative will not occur (domain ruling)
      ["abc", "errInvalid"],
      ["1e3", "errInvalid"],
    ];
    for (const [input, expected] of cases) {
      expect(validateMoneyAmount(input)).toBe(expected);
    }
  });
});

describe("paymentFailureSurface — machine-code mapping", () => {
  it("maps overpay to the amount field, upload codes to receipt, rest to banner", () => {
    const cases: Array<[string, unknown]> = [
      ["ERR_OVERPAY", { kind: "amount", key: "errOverpay" }],
      ["ERR_MIME", { kind: "receipt", key: "receiptErrMime" }],
      ["ERR_TOO_LARGE", { kind: "receipt", key: "receiptErrTooLarge" }],
      ["ERR_EMPTY", { kind: "receipt", key: "receiptErrEmpty" }],
      ["ERR_NETWORK", { kind: "banner", code: "ERR_NETWORK" }],
      ["ERR_FORBIDDEN", { kind: "banner", code: "ERR_FORBIDDEN" }],
      ["ERR_HTTP", { kind: "banner", code: "ERR_HTTP" }],
    ];
    for (const [code, expected] of cases) {
      expect(paymentFailureSurface(code)).toEqual(expected);
    }
  });

  it("receiptErrorKey returns null for non-upload codes", () => {
    expect(receiptErrorKey("ERR_MIME")).toBe("receiptErrMime");
    expect(receiptErrorKey("ERR_OVERPAY")).toBeNull();
  });
});

describe("paymentFormReducer — form-preservation law (02_AppFlow §3)", () => {
  const filled = {
    ...initialPaymentForm,
    amount: "1500",
    method: "bkash" as const,
    note: "part payment",
    paidAt: "2026-12-01",
  };

  it("SAVE_FAILED ERR_OVERPAY: inline amount error, EVERY value preserved", () => {
    const next = paymentFormReducer(filled, { type: "SAVE_FAILED", code: "ERR_OVERPAY" });
    expect(next.amountError).toBe("errOverpay");
    expect(next.amount).toBe("1500");
    expect(next.method).toBe("bkash");
    expect(next.note).toBe("part payment");
    expect(next.paidAt).toBe("2026-12-01");
    expect(next.phase).toBe("idle");
    expect(next.bannerCode).toBeNull();
  });

  it("banner-class failures keep values too", () => {
    const next = paymentFormReducer(filled, { type: "SAVE_FAILED", code: "ERR_NETWORK" });
    expect(next.bannerCode).toBe("ERR_NETWORK");
    expect(next.amount).toBe("1500");
    expect(next.amountError).toBeNull();
  });

  it("UPLOAD_FAILED maps upload codes to the receipt field", () => {
    const next = paymentFormReducer(
      { ...filled, phase: "uploading" as const },
      { type: "UPLOAD_FAILED", code: "ERR_MIME" },
    );
    expect(next.receiptError).toBe("receiptErrMime");
    expect(next.phase).toBe("idle");
    expect(next.amount).toBe("1500");
  });

  it("SAVE_OK is the only reset", () => {
    const next = paymentFormReducer(filled, { type: "SAVE_OK" });
    expect(next).toEqual(initialPaymentForm);
  });

  it("SUBMIT with an invalid amount blocks (idle) and surfaces the field error", () => {
    const next = paymentFormReducer(
      { ...initialPaymentForm, amount: "12.345" },
      { type: "SUBMIT" },
    );
    expect(next.amountError).toBe("errInvalid");
    expect(next.phase).toBe("idle");
  });

  it("SUBMIT valid: uploading when a file is picked, saving when not", () => {
    expect(
      paymentFormReducer(filled, { type: "SUBMIT" }).phase,
    ).toBe("saving");
    expect(
      paymentFormReducer(
        { ...filled, receipt: { name: "r.png", sizeBytes: 10 } },
        { type: "SUBMIT" },
      ).phase,
    ).toBe("uploading");
  });

  it("editing the amount clears a stale overpay block", () => {
    const blocked = paymentFormReducer(filled, { type: "SAVE_FAILED", code: "ERR_OVERPAY" });
    const edited = paymentFormReducer(blocked, {
      type: "SET",
      patch: { amount: "500" },
    });
    expect(edited.amountError).toBeNull();
    expect(edited.amount).toBe("500");
  });

  it("PICK_FILE replaces and REMOVE_FILE clears the receipt surface", () => {
    const picked = paymentFormReducer(initialPaymentForm, {
      type: "PICK_FILE",
      file: { name: "a.pdf", sizeBytes: 2048 },
    });
    expect(picked.receipt).toEqual({ name: "a.pdf", sizeBytes: 2048 });
    const removed = paymentFormReducer(picked, { type: "REMOVE_FILE" });
    expect(removed.receipt).toBeNull();
    expect(removed.receiptFileId).toBeNull();
  });
});

describe("formatMoney passthrough — wire strings render paisa-exact (P4.3 duty)", () => {
  it("server decimal strings render untouched through the one util", () => {
    const cases: Array<[string, string, string]> = [
      ["125000.55", "en", "৳1,25,000.55"],
      ["12345678.90", "en", "৳1,23,45,678.90"], // crore grouping
      ["0.05", "en", "৳0.05"],
      ["125000.55", "bn", "৳1,25,000.55"], // latin numerals option
    ];
    for (const [amount, locale, expected] of cases) {
      expect(
        formatMoney(amount, { locale: locale as "bn" | "en", numerals: "latin" }),
      ).toBe(expected);
    }
  });
});

describe("receiptSizeLabel: numerals-aware size label (P3.17 numerals sweep)", () => {
  it.each([
    { bytes: 1_572_864, locale: "en", numerals: "latin", want: "1.5 MB" },
    { bytes: 1_572_864, locale: "bn", numerals: "bengali", want: "১.৫ MB" },
    { bytes: 512_000, locale: "bn", numerals: "bengali", want: "৫০০ KB" },
    { bytes: 512_000, locale: "en", numerals: "latin", want: "500 KB" },
  ])("formats $bytes bytes as $want", ({ bytes, locale, numerals, want }) => {
    expect(
      receiptSizeLabel(bytes, {
        locale: locale as "bn" | "en",
        numerals: numerals as "bengali" | "latin",
      }),
    ).toBe(want);
  });
});