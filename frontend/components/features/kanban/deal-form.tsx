"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { createDeal } from "@/lib/api/deals";
import type { Pipeline } from "@/lib/api/directory";
import { validMoneyInput } from "./board-model";
import { SelectField, TextInput } from "./fields";

/**
 * Empty-state "first deal" form (FR-1003 / §5 form rule: <=5 visible fields):
 * title, value, stage - pipeline is the board context. Money stays a string;
 * invalid money refuses to submit with an inline message. Backend errors map
 * inline at the field (§4); the backend stays the validation authority.
 */
export default function DealForm({
  pipelineId,
  stages,
  onCreated,
}: {
  pipelineId: string;
  stages: Pipeline["stages"];
  onCreated: () => void;
}) {
  const t = useTranslations("kanban.dealForm");
  const terr = useTranslations("kanban.errors");
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  const [stageId, setStageId] = useState(stages[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<{ field: "title" | "value" | "form"; message: string } | null>(null);

  const valueValid = value.trim() === "" || validMoneyInput(value) !== null;

  async function submit() {
    const trimmed = title.trim();
    if (!trimmed) {
      setFieldError({ field: "title", message: t("titleRequired") });
      return;
    }
    const cleanValue = value.trim() === "" ? "0.00" : validMoneyInput(value);
    if (cleanValue === null) {
      setFieldError({ field: "value", message: t("moneyInvalid") });
      return;
    }
    if (!stageId) return;
    setBusy(true);
    setFieldError(null);
    const res = await createDeal({
      title: trimmed,
      value: cleanValue,
      pipeline_id: pipelineId,
      stage_id: stageId,
    });
    setBusy(false);
    if (!res.ok) {
      const message = terr.has(res.code) ? terr(res.code) : terr("ERR_HTTP");
      setFieldError({ field: "form", message });
      return;
    }
    onCreated();
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <TextInput
        htmlFor="deal-title"
        label={t("titleLabel")}
        maxLength={200}
        value={title}
        error={fieldError?.field === "title" ? fieldError.message : undefined}
        onChange={(e) => setTitle(e.target.value)}
      />
      <TextInput
        htmlFor="deal-value"
        label={t("valueLabel")}
        inputMode="decimal"
        placeholder={t("valuePlaceholder")}
        value={value}
        error={
          fieldError?.field === "value"
            ? fieldError.message
            : valueValid
              ? undefined
              : t("moneyInvalid")
        }
        onChange={(e) => setValue(e.target.value)}
      />
      <SelectField
        htmlFor="deal-stage"
        label={t("stageLabel")}
        value={stageId}
        onChange={(e) => setStageId(e.target.value)}
      >
        {stages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      {fieldError?.field === "form" ? (
        <p role="alert" className="text-xs text-danger-text">
          {fieldError.message}
        </p>
      ) : null}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={busy}
          className="flex h-11 items-center rounded-sm bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("submit")}
        </button>
      </div>
    </form>
  );
}
