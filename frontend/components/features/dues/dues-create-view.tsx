"use client";

import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createDues } from "@/lib/api/dues";
import { getDealForPrefill } from "@/lib/api/deals";
import { getContact, listContacts } from "@/lib/api/contacts";
import { PAY_METHODS, type PayMethod } from "@/lib/api/dues";
import PermissionDenied from "@/components/shell/permission-denied";
import { useFormatters } from "@/lib/use-formatters";
import { validateMoneyAmount } from "./model";
import { SelectField, TextInput } from "./fields";
import { Badge, Btn } from "@/components/ui";
import { ErrorBanner } from "./ui";

const PICKER_PAGE_LIMIT = 25;

function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/**
 * /app/dues/new?deal= create page (FR-601, 02_AppFlow §3 Kanban item 4 —
 * P3.9's won-sheet destination; ?deal= is OPTIONAL, the page works
 * standalone). §5 form rule: exactly 4 visible fields (contact, title,
 * total, due date) + advance/advance_method behind the "more" disclosure.
 * ?deal= prefill via GET /deals/{deal_id} (title/value/contact); the advance
 * is recorded SERVER-SIDE as the first payment (FR-601) — never a separate
 * payment POST. Viewer deep-links stay unblocked client-side; the create
 * POST surfaces the shared denied panel on the backend 403.
 */
export default function DuesCreateView() {
  const t = useTranslations("dues.create");
  const tc = useTranslations("dues");
  const terr = useTranslations("dues.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const { money } = useFormatters();
  const router = useRouter();
  const searchParams = useSearchParams();
  // No client-side role blocking here: the create POST is server-gated, and a
  // deep-linked viewer gets the shared denied panel on the backend 403.
  const [contactId, setContactId] = useState("");
  const [contactQuery, setContactQuery] = useState("");
  const [title, setTitle] = useState("");
  const [total, setTotal] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [showAdvance, setShowAdvance] = useState(false);
  const [advance, setAdvance] = useState("");
  const [advanceMethod, setAdvanceMethod] = useState<PayMethod>("cash");
  const [errors, setErrors] = useState<{ contactId?: string; title?: string; total?: string }>({});
  const [bannerCode, setBannerCode] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);

  // ?deal= prefill (02_AppFlow §3 Kanban item 4): deal title/value/contact
  // seed the form; the deal fetch failing is a non-fatal banner (the page
  // works standalone — brief: ?deal= optional).
  const dealId = searchParams.get("deal");
  const deal = useQuery({
    queryKey: ["deal", dealId],
    queryFn: async () => {
      const res = await getDealForPrefill(dealId as string);
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    enabled: dealId !== null && dealId !== "",
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (!deal.data) return;
    setTitle((prev) => prev || deal.data.title);
    setTotal((prev) => prev || deal.data.value);
    setContactId((prev) => prev || deal.data.contact_id || "");
  }, [deal.data]);

  const contactName = useQuery({
    queryKey: ["contact", contactId],
    queryFn: async () => {
      const res = await getContact(contactId);
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    enabled: contactId !== "",
    retry: false,
    staleTime: 60_000,
  });

  // Contact picker: debounced server search (contacts.list), single page.
  const debouncedContactQuery = useDebouncedValue(contactQuery, 300);
  const contacts = useQuery({
    queryKey: ["contacts", "picker", debouncedContactQuery],
    queryFn: async () => {
      const res = await listContacts({
        query: debouncedContactQuery || undefined,
        limit: PICKER_PAGE_LIMIT,
      });
      return res.ok ? res.data.items : [];
    },
    staleTime: 60_000,
    retry: false,
  });
  const contactOptions = contacts.data ?? [];

  function submit() {
    const nextErrors: typeof errors = {};
    if (!contactId) nextErrors.contactId = t("errContactRequired");
    if (!title.trim()) nextErrors.title = t("errTitleRequired");
    const amountError = validateMoneyAmount(total);
    if (amountError) {
      nextErrors.total =
        amountError === "errRequired"
          ? t("errTotalRequired")
          : t(`errTotal.${amountError}`);
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});
    setBannerCode(null);
    setBusy(true);
    void (async () => {
      const res = await createDues({
        contact_id: contactId,
        title: title.trim(),
        total: total.trim(),
        due_date: dueDate || null,
        advance: showAdvance && advance.trim() ? advance.trim() : null,
        advance_method: advanceMethod,
      });
      setBusy(false);
      if (!res.ok) {
        if (res.code === "ERR_FORBIDDEN") {
          setDenied(true);
          setBusy(false);
          return;
        }
        setBannerCode(res.code);
        setBusy(false);
        return;
      }
      void router.push(`/app/dues/${res.data.id}`);
    })();
  }

  const totalErrorText =
    errors.total ??
    (validateMoneyAmount(total) === "errInvalid" || validateMoneyAmount(total) === "errPositive"
      ? t(`errTotal.${validateMoneyAmount(total)}` as string)
      : undefined);

  // Live paisa-exact preview through the one money util (only when the input
  // is a valid amount — formatMoney throws on sub-paisa/partial input).
  const totalHint =
    errors.total === undefined && validateMoneyAmount(total) === null
      ? t("totalPreview", { total: money(total.trim()) })
      : undefined;

  if (denied) {
    return <PermissionDenied code="ERR_FORBIDDEN" ask="admin" />;
  }

  return (
    <form
      aria-label={t("heading")}
      className="mx-auto flex w-full max-w-md flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h1 className="text-lg font-semibold text-ink">{t("heading")}</h1>

      {bannerCode ? (
        <ErrorBanner
          message={codeText(bannerCode)}
          retryLabel={terr("retry")}
          onRetry={submit}
        />
      ) : null}
      {deal.isError ? (
        <p role="alert" className="text-xs text-warn">
          {t("dealPrefillFailed")}
        </p>
      ) : null}

      {/* 1/4 contact picker: debounced search → select. Selected name shows
          beside the field (resolved via GET /contacts/{id}). */}
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <TextInput
            htmlFor="dues-contact-search"
            label={t("contactLabel")}
            type="search"
            placeholder={t("contactSearchPlaceholder")}
            aria-label={t("contactSearchLabel")}
            value={contactQuery}
            onChange={(e) => setContactQuery(e.target.value)}
          />
        </div>
        <div className="flex-1">
          <SelectField
            htmlFor="dues-contact"
            label={t("contactPickLabel")}
            error={errors.contactId}
            value={contactId}
            onChange={(e) => setContactId(e.target.value)}
          >
            <option value="">{t("contactPickPlaceholder")}</option>
            {contactOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      {contactId !== "" && contactName.data ? (
        <p className="text-xs text-ink-muted">
          {t("contactSelected", { name: contactName.data.name })}
          {" "}
          <Badge variant="brand">{contactName.data.primary_phone ?? contactId.slice(0, 8)}</Badge>
        </p>
      ) : null}

      {/* 2/4 title */}
      <TextInput
        htmlFor="dues-title"
        label={t("titleLabel")}
        maxLength={200}
        value={title}
        error={errors.title}
        onChange={(e) => setTitle(e.target.value)}
      />

      {/* 3/4 total */}
      <TextInput
        htmlFor="dues-total"
        label={t("totalLabel")}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.00"
        hint={totalHint}
        error={totalErrorText}
        value={total}
        onChange={(e) => setTotal(e.target.value)}
      />

      {/* 4/4 due date (optional) */}
      <TextInput
        htmlFor="dues-due"
        label={t("dueDateLabel")}
        type="date"
        value={dueDate}
        onChange={(e) => setDueDate(e.target.value)}
      />

      {/* Advance + method behind the §5 disclosure — NOT counted against the
          visible-field limit (brief: "behind the আরো তথ্য disclosure"). */}
      {showAdvance ? (
        <div id="dues-advance-disclosure" className="flex flex-col gap-3">
          <TextInput
            htmlFor="dues-advance"
            label={t("advanceAmount")}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={advance}
            onChange={(e) => setAdvance(e.target.value)}
          />
          <SelectField
            htmlFor="dues-advance-method"
            label={t("advanceMethodLabel")}
            value={advanceMethod}
            onChange={(e) => setAdvanceMethod(e.target.value as PayMethod)}
          >
            {PAY_METHODS.map((m) => (
              <option key={m} value={m}>
                {tc(`methods.${m}`)}
              </option>
            ))}
          </SelectField>
        </div>
      ) : null}
      <button
        type="button"
        aria-expanded={showAdvance}
        aria-controls="dues-advance-disclosure"
        className="h-11 text-start text-sm font-medium text-ink-muted underline transition-colors duration-(--dur-fast) hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        onClick={() => setShowAdvance((v) => !v)}
      >
        {showAdvance ? t("advanceHide") : t("advanceShow")}
      </button>

      <div className="flex justify-end">
        <Btn type="submit" loading={busy}>
          {t("submit")}
        </Btn>
      </div>
    </form>
  );
}