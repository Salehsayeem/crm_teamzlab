import type { FieldErrors, Resolver } from "react-hook-form";
import type { ZodTypeAny, z } from "zod";

/**
 * Minimal zod ⇄ react-hook-form bridge. @hookform/resolvers is not a locked
 * dependency (04_TRD §1 — no additions without a TRD update), so the ~15-line
 * resolver lives here; both libraries were landed as deps on purpose.
 */
export function zodResolver<T extends ZodTypeAny>(
  schema: T,
): Resolver<z.infer<T>> {
  return async (values) => {
    const parsed = schema.safeParse(values);
    if (parsed.success) {
      return { values: parsed.data, errors: {} };
    }
    const errors: FieldErrors = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "root");
      if (!(key in errors)) {
        errors[key] = { type: issue.code, message: issue.message };
      }
    }
    return { values: {}, errors };
  };
}
