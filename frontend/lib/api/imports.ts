import { api } from "@/lib/api/client";

/**
 * Import wizard contract (FR-203, P3.8) over the frozen backend:
 * backend/app/api/v1/contacts.py import endpoints + contacts_service. Chain
 * per 02_AppFlow §3: template → upload (raw file bytes as the request body —
 * the server sniffs xlsx-zip vs CSV; NOT multipart) → mapping/preview →
 * async job poll → row report. Literal paths compile-check MappingIn; 200
 * bodies are opaque in codegen, so the { ok, data | error.code } envelope is
 * asserted here (auth.ts pattern).
 *
 * Two raw-body surfaces handled through the generated client only:
 * - template download: non-JSON body → parseAs "blob";
 * - POST /imports: codegen declares no requestBody (raw bytes endpoint), so
 *   the fetch options are cast once at this boundary with an identity
 *   bodySerializer — openapi-fetch then sends the bytes untouched.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false, code: string };

/** The 7 canonical mapping targets (contacts_service.CONTACT_FIELDS); custom fields ride as custom.<key>. */
export const CANONICAL_TARGETS = [
  "name",
  "primary_phone",
  "secondary_phone",
  "email",
  "company",
  "tags",
  "address",
] as const;

export type DuplicatePolicy = "skip" | "merge" | "error";

/** Row-level report entry (import_row_errors). */
export type ImportError = {
  row_number: number;
  column_name: string | null;
  error_code: string;
  raw_value: string | null;
};

/**
 * Fill-blanks-only merge marker (OWNER-APPROVED 2026-12-01): raw_value is the
 * existing contact id, column_name the comma-joined filled fields. These rows
 * count inside imported_rows and render "merged with" — NEVER as errors.
 */
export const MERGED_MARKER = "MERGED_WITH_EXISTING";

export type ImportValidity = {
  total_rows: number;
  valid: number;
  invalid: number;
  errors: ImportError[];
  errors_truncated: boolean;
  on_duplicate: DuplicatePolicy;
};

export type UploadResult = {
  job_id: string;
  status: "mapping" | "pending";
  total_rows: number;
  columns: string[];
  suggested_mapping: Record<string, string>;
  preview: Record<string, string>[];
  validity: ImportValidity;
};

export type ImportJobStatus = "pending" | "mapping" | "running" | "done" | "failed";

export type ImportJob = {
  job_id: string;
  entity: string;
  status: ImportJobStatus;
  total_rows: number;
  imported_rows: number;
  skipped_rows: number;
  failed_rows: number;
  mapping: Record<string, unknown>;
  created_at: string;
  finished_at: string | null;
};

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

export async function downloadTemplate(
  fmt: "xlsx" | "csv",
): Promise<ApiResult<{ blob: Blob; filename: string }>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/imports/template", {
      params: { query: { fmt } },
      parseAs: "blob",
    });
    if (!response.ok) return decode(response, undefined, error);
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const match = /filename="?([^";]+)"?/.exec(disposition);
    return {
      ok: true,
      data: { blob: data as Blob, filename: match?.[1] ?? `contacts-template.${fmt}` },
    };
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function uploadContacts(
  file: Blob,
): Promise<ApiResult<UploadResult>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/imports",
      {
        params: { query: { entity: "contact", on_duplicate: "skip" } },
        // Raw file bytes as the body (server sniffes xlsx-zip vs CSV);
        // identity serializer + explicit content type — see module comment.
        body: file,
        bodySerializer: (b: unknown) => b as string,
        headers: { "Content-Type": "application/octet-stream" },
      } as unknown as Parameters<typeof api.POST>[1],
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function previewImport(
  jobId: string,
  mapping: Record<string, string>,
  onDuplicate: DuplicatePolicy,
): Promise<ApiResult<ImportValidity>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/imports/{job_id}/preview",
      { params: { path: { job_id: jobId } }, body: { mapping, on_duplicate: onDuplicate } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Validates + dispatches the worker; only while status "mapping". */
export async function applyImportMapping(
  jobId: string,
  mapping: Record<string, string>,
  onDuplicate: DuplicatePolicy,
): Promise<ApiResult<ImportJob>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/imports/{job_id}/mapping",
      { params: { path: { job_id: jobId } }, body: { mapping, on_duplicate: onDuplicate } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function getImport(jobId: string): Promise<ApiResult<ImportJob>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/imports/{job_id}", {
      params: { path: { job_id: jobId } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Full row report (≤1000, ordered by row_number) — MERGED_WITH_EXISTING rows included. */
export async function listImportErrors(
  jobId: string,
): Promise<ApiResult<ImportError[]>> {
  try {
    const { data, error, response } = await api.GET(
      "/api/v1/imports/{job_id}/errors",
      { params: { path: { job_id: jobId } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
