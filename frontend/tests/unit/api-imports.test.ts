import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

import { api } from "@/lib/api/client";
import {
  applyImportMapping,
  downloadTemplate,
  getImport,
  listImportErrors,
  previewImport,
  uploadContacts,
} from "@/lib/api/imports";

type MockApi = { GET: ReturnType<typeof vi.fn>; POST: ReturnType<typeof vi.fn> };
const mockApi = api as unknown as MockApi;

const res = (ok: boolean, status = ok ? 200 : 400, headers = new Headers()) =>
  ({ ok, status, headers }) as unknown as Response;
const envelope = (data: unknown) => ({ data: { ok: true, data }, error: undefined, response: res(true) });
const errEnvelope = (code: string, status = 400) => ({
  data: undefined,
  error: { ok: false, error: { code, message: "x" } },
  response: res(false, status),
});

beforeEach(() => {
  mockApi.GET.mockReset();
  mockApi.POST.mockReset();
});

describe("imports contract (FR-203)", () => {
  it("upload sends the RAW file bytes as the body (not multipart, not JSON)", async () => {
    mockApi.POST.mockResolvedValue(
      envelope({ job_id: "j1", status: "mapping", total_rows: 3, columns: ["Name"], suggested_mapping: { Name: "name" }, preview: [], validity: {} }),
    );
    const file = new Blob(["name\nA"]);
    await uploadContacts(file);
    const call = mockApi.POST.mock.calls[0];
    expect(call[0]).toBe("/api/v1/imports");
    const opts = call[1] as { body: unknown; headers: Record<string, string>; bodySerializer: (b: unknown) => unknown; params: { query: Record<string, string> } };
    expect(opts.body).toBe(file);
    expect(opts.bodySerializer(file)).toBe(file);
    expect(opts.headers["Content-Type"]).toBe("application/octet-stream");
    expect(opts.params.query).toEqual({ entity: "contact", on_duplicate: "skip" });
  });

  it("preview and mapping send MappingIn bodies on literal paths", async () => {
    mockApi.POST.mockResolvedValue(envelope({ total_rows: 3, valid: 2, invalid: 1, errors: [], errors_truncated: false, on_duplicate: "merge" }));
    const out = await previewImport("j1", { Name: "name" }, "merge");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/imports/{job_id}/preview", {
      params: { path: { job_id: "j1" } },
      body: { mapping: { Name: "name" }, on_duplicate: "merge" },
    });
    expect(out).toEqual({
      ok: true,
      data: { total_rows: 3, valid: 2, invalid: 1, errors: [], errors_truncated: false, on_duplicate: "merge" },
    });
    mockApi.POST.mockResolvedValue(envelope({ job_id: "j1", status: "pending" }));
    await applyImportMapping("j1", { Name: "name" }, "skip");
    expect(mockApi.POST).toHaveBeenCalledWith("/api/v1/imports/{job_id}/mapping", {
      params: { path: { job_id: "j1" } },
      body: { mapping: { Name: "name" }, on_duplicate: "skip" },
    });
  });

  it("job poll and errors list decode; 409 ERR_IMPORT_STATE passes through", async () => {
    mockApi.GET.mockResolvedValue(
      envelope({ job_id: "j1", entity: "contact", status: "running", total_rows: 3, imported_rows: 1, skipped_rows: 0, failed_rows: 0, mapping: {}, created_at: "2026-12-01T00:00:00Z", finished_at: null }),
    );
    const job = await getImport("j1");
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/imports/{job_id}", { params: { path: { job_id: "j1" } } });
    expect(job).toEqual({
      ok: true,
      data: expect.objectContaining({ status: "running", imported_rows: 1 }),
    });
    mockApi.GET.mockResolvedValue(
      envelope([
        { row_number: 2, column_name: "name", error_code: "ERR_NAME_REQUIRED", raw_value: "" },
        { row_number: 3, column_name: "name,phone", error_code: "MERGED_WITH_EXISTING", raw_value: "c9" },
      ]),
    );
    expect(await listImportErrors("j1")).toEqual({
      ok: true,
      data: expect.arrayContaining([expect.objectContaining({ error_code: "MERGED_WITH_EXISTING" })]),
    });
    mockApi.POST.mockResolvedValue(errEnvelope("ERR_IMPORT_STATE", 409));
    expect(await previewImport("j1", {}, "skip")).toEqual({ ok: false, code: "ERR_IMPORT_STATE" });
  });

  it("template downloads raw bytes with the contract filename", async () => {
    mockApi.GET.mockResolvedValue({
      data: new Blob(["xlsx-bytes"]),
      error: undefined,
      response: res(true, 200, new Headers({ "Content-Disposition": 'attachment; filename="contacts-template.xlsx"' })),
    });
    const out = await downloadTemplate("xlsx");
    expect(mockApi.GET).toHaveBeenCalledWith("/api/v1/imports/template", {
      params: { query: { fmt: "xlsx" } },
      parseAs: "blob",
    });
    expect(out).toEqual({ ok: true, data: { blob: expect.any(Blob), filename: "contacts-template.xlsx" } });
    mockApi.GET.mockResolvedValue({
      data: new Blob(["csv"]),
      error: undefined,
      response: res(true, 200, new Headers({ "Content-Disposition": 'attachment; filename="contacts-template.csv"' })),
    });
    expect((await downloadTemplate("csv")).ok).toBe(true);
  });

  it("network failures surface as ERR_NETWORK", async () => {
    mockApi.POST.mockRejectedValue(new Error("offline"));
    expect(await uploadContacts(new Blob(["x"]))).toEqual({ ok: false, code: "ERR_NETWORK" });
  });
});
