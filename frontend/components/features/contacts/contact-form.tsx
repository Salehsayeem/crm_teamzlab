"use client";

import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  listCompanies,
  listCustomFields,
  listMembers,
  type CustomField,
} from "@/lib/api/directory";
import {
  createContact,
  updateContact,
  type ApiResult,
  type Contact,
} from "@/lib/api/contacts";
import { Checkbox, SelectField, TextArea, TextInput } from "./fields";
import { Btn } from "@/components/ui";

/**
 * FR-201 contact create/edit (02_AppFlow §4 form rule): ≤5 visible fields
 * (name, phone, email, tags, owner); the rest — secondary phone, company,
 * address, custom fields — behind the "আরও তথ্য" disclosure. Backend error
 * codes map inline at fields; the backend stays the validation authority.
 * Rendered inside a Dialog by the host screen.
 */

type FormError = { field: "name" | "primary_phone" | "form"; message: string };

export default function ContactForm({
  contact = null,
  onSaved,
}: {
  contact?: Contact | null;
  onSaved: (contact: Contact) => void;
}) {
  const t = useTranslations("contacts");
  const [name, setName] = useState(contact?.name ?? "");
  const [primaryPhone, setPrimaryPhone] = useState(contact?.primary_phone ?? "");
  const [email, setEmail] = useState(contact?.email ?? "");
  const [tags, setTags] = useState((contact?.tags ?? []).join(", "));
  const [ownerId, setOwnerId] = useState(contact?.owner_id ?? "");
  const [secondaryPhone, setSecondaryPhone] = useState(contact?.secondary_phone ?? "");
  const [companyId, setCompanyId] = useState(contact?.company_id ?? "");
  const [address, setAddress] = useState(contact?.address ?? "");
  const [custom, setCustom] = useState<Record<string, unknown>>(contact?.custom ?? {});
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<FormError | null>(null);

  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => {
      const res = await listMembers();
      if (!res.ok) return { items: [], failed: res.code };
      return res.data;
    },
    retry: false,
    staleTime: 60_000,
  });
  const companies = useQuery({
    queryKey: ["companies"],
    queryFn: async () => {
      const res = await listCompanies({ limit: 100 });
      if (!res.ok) return { items: [], failed: res.code };
      return res.data;
    },
    staleTime: 60_000,
  });
  const customFields = useQuery({
    queryKey: ["custom-fields", "contact"],
    queryFn: async () => {
      const res = await listCustomFields("contact");
      if (!res.ok) return [];
      return res.data;
    },
    staleTime: 60_000,
  });

  const ownerOptions = useMemo(
    () => (members.data?.items ?? []).filter((m) => m.status === "active"),
    [members.data],
  );

  function fieldError(field: FormError["field"]): string | undefined {
    return err?.field === field ? err.message : undefined;
  }

  function parseTags(): string[] {
    return tags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
  }

  function setCustomValue(key: string, value: unknown) {
    setCustom((prev) => {
      const next = { ...prev };
      if (value === "" || value === null || value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  async function submit() {
    if (!name.trim()) {
      setErr({ field: "name", message: t("form.nameRequired") });
      return;
    }
    setSaving(true);
    setErr(null);
    const payload = {
      name: name.trim(),
      primary_phone: primaryPhone.trim() || null,
      secondary_phone: secondaryPhone.trim() || null,
      email: email.trim() || null,
      address: address.trim() || null,
      company_id: companyId || null,
      owner_id: ownerId || null,
      tags: parseTags(),
      custom,
    };
    const result: ApiResult<Contact> = contact
      ? await updateContact(contact.id, payload)
      : await createContact(payload);
    setSaving(false);
    if (result.ok) {
      onSaved(result.data);
      return;
    }
    const code = result.code;
    if (code === "ERR_DUPLICATE_PHONE" || code === "ERR_PHONE_INVALID") {
      setErr({ field: "primary_phone", message: t(`errors.${code}`) });
    } else if (code === "ERR_NAME_TOO_LONG" || code === "ERR_VALIDATION") {
      setErr({ field: "name", message: t(`errors.${code}`) });
    } else {
      // ERR_FORBIDDEN / ERR_CUSTOM_FIELD_* / limits / server — form banner.
      setErr({ field: "form", message: t(`errors.${code}`) });
    }
  }

  function renderCustomField(field: CustomField) {
    const value = custom[field.key];
    const id = `contact-custom-${field.key}`;
    switch (field.type) {
      case "select":
        return (
          <SelectField
            key={field.key}
            label={field.label}
            htmlFor={id}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => setCustomValue(field.key, e.target.value)}
          >
            <option value="">{t("form.customNone")}</option>
            {(field.options ?? []).map((opt) => (
              <option key={String(opt)} value={String(opt)}>
                {String(opt)}
              </option>
            ))}
          </SelectField>
        );
      case "multiselect":
        return (
          <fieldset key={field.key} className="flex flex-col gap-1">
            <legend className="text-sm font-medium text-ink">{field.label}</legend>
            <div className="flex flex-wrap gap-x-4">
              {(field.options ?? []).map((opt) => {
                const selected =
                  Array.isArray(value) && (value as string[]).includes(String(opt));
                return (
                  <Checkbox
                    key={String(opt)}
                    label={String(opt)}
                    name={`${id}-${String(opt)}`}
                    checked={selected}
                    onChange={(e) => {
                      const current = Array.isArray(value) ? (value as string[]) : [];
                      const next = e.target.checked
                        ? [...current, String(opt)]
                        : current.filter((v) => v !== String(opt));
                      setCustomValue(field.key, next.length > 0 ? next : "");
                    }}
                  />
                );
              })}
            </div>
          </fieldset>
        );
      default: {
        const type =
          field.type === "number" ? "number" : field.type === "date" ? "date" : "text";
        return (
          <TextInput
            key={field.key}
            label={field.label}
            htmlFor={id}
            type={type}
            value={
              typeof value === "string" || typeof value === "number" ? String(value) : ""
            }
            onChange={(e) => setCustomValue(field.key, e.target.value)}
          />
        );
      }
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-3"
    >
      {err?.field === "form" ? (
        <p
          role="alert"
          className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-sm text-danger-soft-text dark:border-border dark:bg-surface-1 dark:text-danger-text"
        >
          {err.message}
        </p>
      ) : null}
      <TextInput
        label={t("form.nameLabel")}
        htmlFor="contact-name"
        required
        maxLength={200}
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={fieldError("name")}
      />
      <TextInput
        label={t("form.phoneLabel")}
        htmlFor="contact-phone"
        type="tel"
        value={primaryPhone}
        onChange={(e) => setPrimaryPhone(e.target.value)}
        error={fieldError("primary_phone")}
        hint={t("form.phoneHint")}
      />
      <TextInput
        label={t("form.emailLabel")}
        htmlFor="contact-email"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <TextInput
        label={t("form.tagsLabel")}
        htmlFor="contact-tags"
        value={tags}
        onChange={(e) => setTags(e.target.value)}
        hint={t("form.tagsHint")}
      />
      {ownerOptions.length > 0 ? (
        <SelectField
          label={t("form.ownerLabel")}
          htmlFor="contact-owner"
          value={ownerId}
          onChange={(e) => setOwnerId(e.target.value)}
        >
          <option value="">{t("form.ownerNone")}</option>
          {ownerOptions.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.phone ?? m.email ?? m.user_id.slice(0, 8)}
            </option>
          ))}
        </SelectField>
      ) : null}
      <button
        type="button"
        aria-expanded={more}
        onClick={() => setMore((v) => !v)}
        className="flex h-11 items-center gap-2 text-sm font-medium text-brand-text underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        {more ? t("form.lessInfo") : t("form.moreInfo")}
      </button>
      {more ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <TextInput
            label={t("form.secondaryPhoneLabel")}
            htmlFor="contact-phone2"
            value={secondaryPhone}
            onChange={(e) => setSecondaryPhone(e.target.value)}
          />
          {(companies.data?.items?.length ?? 0) > 0 ? (
            <SelectField
              label={t("form.companyLabel")}
              htmlFor="contact-company"
              value={companyId}
              onChange={(e) => setCompanyId(e.target.value)}
            >
              <option value="">{t("form.companyNone")}</option>
              {companies.data?.items.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          <TextArea
            label={t("form.addressLabel")}
            htmlFor="contact-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          {(customFields.data ?? []).map(renderCustomField)}
        </div>
      ) : null}
      <div className="flex justify-end pt-1">
        <Btn variant="secondary" type="submit" loading={saving}>
          {contact ? t("form.saveChanges") : t("form.create")}
        </Btn>
      </div>
    </form>
  );
}
