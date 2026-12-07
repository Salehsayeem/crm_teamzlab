import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

import { api } from "@/lib/api/client";
import { getDownloadUrl, uploadFile } from "@/lib/api/files";

type MockApi = { GET: ReturnType<typeof vi.fn>; POST: ReturnType<typeof vi.fn> };
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400) =>
  ({ ok, status }) as unknown as Response;
const envelope = (data: unknown) => ({
  data: { ok: true, data },
  error: undefined,
  response: res(true),
});
const errEnvelope = (code: string, status = 400) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: res(false, status),
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
});

/**
 * Files contract (04_TRD §4.5): upload is RAW request-body bytes (R-A12 —
 * NOT multipart), filename/kind ride the query string, and the single
 * localized cast for the codegen requestBody gap keeps the shared client
 * (bearer + 401 refresh). Error-code mapping table per 03_UI_Spec §5.
 */

describe("uploadFile — raw bytes over the shared client", () => {
  it("sends the bytes untouched with octet-stream + query params", async () => {
    mockApi.POST.mockResolvedValue(
      envelope({
        id: "f1",
        kind: "receipt",
        mime: "image/png",
        size_bytes: 3,
        uploader_id: "u1",
        created_at: "2026-12-01T00:00:00Z",
      }),
    );
    const bytes = new Blob([new Uint8Array([1, 2, 3])]);
    const out = await uploadFile({ filename: "receipt.png", kind: "receipt", bytes });
    expect(mockApi.POST).toHaveBeenCalledTimes(1);
    const [path, opts] = mockApi.POST.mock.calls[0];
    expect(path).toBe("/api/v1/files/upload");
    expect(opts.params.query).toEqual({ filename: "receipt.png", kind: "receipt" });
    expect(opts.body).toBe(bytes); // identity — not multipart, not JSON
    expect(opts.bodySerializer(bytes)).toBe(bytes);
    expect(opts.headers["Content-Type"]).toBe("application/octet-stream");
    expect(out.ok && out.data.id).toBe("f1");
  });

  it("maps the upload error codes (03_UI_Spec §5)", async () => {
    const cases: Array<[string, number, string]> = [
      ["ERR_MIME", 415, "ERR_MIME"],
      ["ERR_TOO_LARGE", 413, "ERR_TOO_LARGE"],
      ["ERR_EMPTY", 400, "ERR_EMPTY"],
      ["ERR_FORBIDDEN", 403, "ERR_FORBIDDEN"],
    ];
    for (const [wireCode, status, expected] of cases) {
      mockApi.POST.mockResolvedValue(errEnvelope(wireCode, status));
      expect(
        await uploadFile({ filename: "x.bin", kind: "receipt", bytes: new Blob(["a"]) }),
      ).toEqual({ ok: false, code: expected });
    }
    mockApi.POST.mockRejectedValue(new Error("offline"));
    expect(
      await uploadFile({ filename: "x.bin", kind: "receipt", bytes: new Blob(["a"]) }),
    ).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});

describe("getDownloadUrl — the only receipt surface (signed <=15 min)", () => {
  it("decodes url + expires_at on the literal path", async () => {
    mockApi.GET.mockResolvedValue(
      envelope({
        file_id: "f1",
        url: "https://minio.local/signed",
        expires_at: "2026-12-01T00:15:00Z",
      }),
    );
    const out = await getDownloadUrl("f1");
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/files/{file_id}/download-url", {
      params: { path: { file_id: "f1" } },
    });
    expect(out.ok && out.data.url).toBe("https://minio.local/signed");
    mockApi.GET.mockResolvedValue(errEnvelope("ERR_NOT_FOUND", 404));
    expect(await getDownloadUrl("zz")).toEqual({ ok: false, code: "ERR_NOT_FOUND" });
    mockApi.GET.mockRejectedValue(new Error("offline"));
    expect(await getDownloadUrl("f1")).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});