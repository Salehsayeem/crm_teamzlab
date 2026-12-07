import { api } from "@/lib/api/client";

/**
 * Files contract (04_TRD §4.5) over the frozen backend: backend/app/api/v1/
 * files.py + app/services/files_service.py. Upload is RAW request-body bytes —
 * NOT multipart (R-A12: python-multipart is forbidden); the backend sniffs
 * magic bytes (allowlist PDF/PNG/JPEG/WEBP for kind=receipt) and counts the
 * real bytes (10MB cap). The identity bodySerializer + octet-stream header
 * send the bytes untouched, same as lib/api/imports.ts.
 *
 * CONTRACT GAP (report, not fix): POST /files/upload declares NO requestBody
 * in openapi.json, so codegen types the request init without a usable body
 * slot — the raw bytes are not type-expressible. The single localized
 * `as unknown as Parameters<typeof api.POST>[1]` cast below is the one place
 * that bridges the gap; it still rides the SHARED client (bearer injection +
 * single-flight 401 refresh middleware apply — rule 6). No hand-written
 * fetch, no second client.
 */

export type FileKind = "receipt" | "attachment" | "import";

/** files_service.upload result — money-free metadata, ids/times strings. */
export type UploadedFile = {
  id: string;
  kind: FileKind;
  mime: string;
  size_bytes: number;
  uploader_id: string;
  created_at: string;
};

/** files_service.download_url result — signed URL, ≤15 min (MAX_SIGNED_TTL_S). */
export type DownloadUrl = {
  file_id: string;
  url: string;
  expires_at: string;
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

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

export async function uploadFile(input: {
  filename: string;
  kind: FileKind;
  bytes: Blob;
}): Promise<ApiResult<UploadedFile>> {
  try {
    const { data, error, response } = await api.POST(
      "/api/v1/files/upload",
      {
        params: { query: { filename: input.filename, kind: input.kind } },
        // Raw bytes as the body (server sniffs magic bytes, not this header);
        // identity serializer + octet-stream — see module comment.
        body: input.bytes,
        bodySerializer: (b: unknown) => b as string,
        headers: { "Content-Type": "application/octet-stream" },
      } as unknown as Parameters<typeof api.POST>[1],
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function getDownloadUrl(
  fileId: string,
): Promise<ApiResult<DownloadUrl>> {
  try {
    const { data, error, response } = await api.GET(
      "/api/v1/files/{file_id}/download-url",
      { params: { path: { file_id: fileId } } },
    );
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
