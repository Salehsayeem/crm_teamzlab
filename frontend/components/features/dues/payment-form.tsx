"use client";

import { useTranslations } from "next-intl";
import { useReducer, useRef, useState } from "react";
import { addPayment, PAY_METHODS, type PayMethod } from "@/lib/api/dues";
import { uploadFile } from "@/lib/api/files";
import { useFormatters } from "@/lib/use-formatters";
import { SelectField, TextInput } from "./fields";
import {
  initialPaymentForm,
  isAmountAboveBalance,
  paymentFormReducer,
  receiptSizeLabel,
  validateMoneyAmount,
} from "./model";
import { ReceiptIcon } from "./icons";
import { Btn } from "@/components/ui";
import { ErrorBanner } from "./ui";

/**
 * Payment entry (FR-602, 02_AppFlow §3 — exactly 5 visible fields at the §5
 * limit): amount, method, date, receipt, note. The receipt rides
 * lib/api/files.ts (kind=receipt, RAW bytes); accept + 10MB are cheap client
 * hints only — the backend sniff + byte count are the authority. Money law:
 * the amount travels as the typed decimal STRING (never Number()), and the
 * server's ERR_OVERPAY is the only hard block — mapped inline under the
 * amount field with every value preserved (never toast-only), per the pure
 * table-tested reducer in model.ts.
 */
export default function PaymentForm({
  duesId,
  balance,
  onSaved,
  initialState = initialPaymentForm,
}: {
  duesId: string;
  balance: string;
  onSaved: () => void;
  /** Test seam: render a pre-mapped reducer state statically (house pattern). */
  initialState?: typeof initialPaymentForm;
}) {
  const t = useTranslations("dues.payment");
  const tc = useTranslations("dues");
  const terr = useTranslations("dues.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { money, opts } = useFormatters();
  const [state, dispatch] = useReducer(paymentFormReducer, initialState);
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function pickFile(file: File | null) {
    setPickedFile(file);
    if (file) dispatch({ type: "PICK_FILE", file: { name: file.name, sizeBytes: file.size } });
    else dispatch({ type: "REMOVE_FILE" });
  }

  function clearFileInput() {
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function submit() {
    if (validateMoneyAmount(state.amount) !== null) {
      dispatch({ type: "SUBMIT" });
      return;
    }
    dispatch({ type: "SUBMIT" });
    const amount = state.amount.trim();
    let receiptFileId = state.receiptFileId;
    if (pickedFile) {
      const res = await uploadFile({
        filename: pickedFile.name,
        kind: "receipt",
        bytes: pickedFile,
      });
      if (!res.ok) {
        dispatch({ type: "UPLOAD_FAILED", code: res.code });
        return;
      }
      receiptFileId = res.data.id;
      dispatch({ type: "UPLOAD_OK", fileId: res.data.id });
    }
    const out = await addPayment(duesId, {
      amount,
      method: state.method,
      paid_at: state.paidAt || null,
      receipt_file_id: receiptFileId,
      note: state.note || null,
    });
    if (out.ok) {
      dispatch({ type: "SAVE_OK" });
      setPickedFile(null);
      clearFileInput();
      onSaved();
    } else {
      dispatch({ type: "SAVE_FAILED", code: out.code });
    }
  }

  const busy = state.phase !== "idle";
  const amountHint =
    state.amountError === null && isAmountAboveBalance(state.amount.trim(), balance);

  return (
    <form
      aria-label={t("heading")}
      className="flex flex-col gap-3 rounded-md border border-border bg-surface-1 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="text-sm font-semibold text-ink">{t("heading")}</h2>

      {state.bannerCode ? (
        <ErrorBanner
          message={codeText(state.bannerCode)}
          retryLabel={terr("retry")}
          onRetry={() => void submit()}
        />
      ) : null}

      {/* 1/5 amount — ERR_OVERPAY lands INLINE here (form values preserved). */}
      <div>
        <TextInput
          htmlFor="payment-amount"
          label={t("amount")}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={state.amount}
          live
          error={
            state.amountError
              ? t(`amountErr.${state.amountError}`)
              : undefined
          }
          onChange={(e) => dispatch({ type: "SET", patch: { amount: e.target.value } })}
        />
        {amountHint ? (
          <p id="payment-amount-hint" aria-live="polite" className="text-xs text-warn">
            {t("overpayHint", { balance: money(balance) })}
          </p>
        ) : null}
      </div>

      {/* 2/5 method */}
      <SelectField
        htmlFor="payment-method"
        label={t("method")}
        value={state.method}
        onChange={(e) =>
          dispatch({ type: "SET", patch: { method: e.target.value as PayMethod } })
        }
      >
        {PAY_METHODS.map((m) => (
          <option key={m} value={m}>
            {tc(`methods.${m}`)}
          </option>
        ))}
      </SelectField>

      {/* 3/5 date (optional) */}
      <TextInput
        htmlFor="payment-date"
        label={t("date")}
        type="date"
        value={state.paidAt}
        onChange={(e) => dispatch({ type: "SET", patch: { paidAt: e.target.value } })}
      />

      {/* 4/5 receipt (optional) — upload states composed per §5 (no dedicated
          upload row in the spec): hints, loading, inline field error. */}
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-ink">{t("receipt")}</span>
        <input
          ref={fileInputRef}
          id="payment-receipt"
          type="file"
          aria-label={t("receipt")}
          accept="image/png,image/jpeg,image/webp,application/pdf"
          className="w-full cursor-pointer rounded-sm border border-border bg-surface-2 p-2 text-sm text-ink file:mr-3 file:rounded-sm file:border-0 file:bg-surface-1 file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink"
          onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
        />
        <p className="text-xs text-ink-muted">{t("receiptHint")}</p>
        {state.receipt ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <ReceiptIcon className="h-4 w-4" />
            <span className="min-w-0 truncate">
              {state.receipt.name} · {receiptSizeLabel(state.receipt.sizeBytes, opts)}
            </span>
            <button
              type="button"
              className="h-11 rounded-sm px-3 font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              onClick={() => {
                pickFile(null);
                clearFileInput();
              }}
            >
              {t("receiptRemove")}
            </button>
          </div>
        ) : null}
        {state.receiptError ? (
          <p id="payment-receipt-error" aria-live="polite" className="text-xs text-danger-text">
            {t(`receiptErr.${state.receiptError}`)}
          </p>
        ) : null}
      </div>

      {/* 5/5 note (optional) */}
      <TextInput
        htmlFor="payment-note"
        label={t("note")}
        value={state.note}
        onChange={(e) => dispatch({ type: "SET", patch: { note: e.target.value } })}
      />

      <div className="flex justify-end">
        <Btn type="submit" loading={busy}>
          {t("save")}
        </Btn>
      </div>
    </form>
  );
}