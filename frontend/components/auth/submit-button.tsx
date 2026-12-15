"use client";

import { useTranslations } from "next-intl";
import { Press } from "@/components/motion";

/**
 * §5 Button: primary variant, loading = label → spinner+"সংরক্ষণ হচ্ছে…" with
 * width locked (two grid-stacked spans take the wider of the two labels),
 * disabled while pending. Press primitive owns the active scale (rule 5).
 */
export default function SubmitButton({
  pending,
  label,
  pendingLabel,
  type = "submit",
  onClick,
  disabled,
}: {
  pending: boolean;
  label: string;
  /** Loading-label override (default stays the auth "Signing in…" copy). */
  pendingLabel?: string;
  type?: "submit" | "button";
  onClick?: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations("auth.common");
  return (
    <Press
      type={type}
      onClick={onClick}
      disabled={disabled || pending}
      // Accessible name pinned to the label (P4.7): the pending swap hides the
      // label span (visibility), which left the button unnamed mid-submit
      // (P3.5 ledgered minor). Content is presentational; the name is the prop.
      aria-label={label}
      className="flex h-11 w-full items-center justify-center gap-2 rounded-sm bg-brand px-4 text-base font-medium text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span aria-hidden="true" className="grid place-items-center [&>span]:col-start-1 [&>span]:row-start-1">
        <span className={pending ? "invisible" : undefined}>{label}</span>
        <span className={pending ? undefined : "invisible"}>
          <span className="flex items-center gap-2">
            <span className="h-4 w-4 rounded-full border-2 border-white/40 border-t-white animate-spin motion-reduce:animate-none" />
            {pendingLabel ?? t("loading")}
          </span>
        </span>
      </span>
    </Press>
  );
}
