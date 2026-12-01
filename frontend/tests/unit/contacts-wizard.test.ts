import { describe, expect, it } from "vitest";
import {
  initialWizardState,
  isTerminalJob,
  pollDelayMs,
  splitJobErrors,
  wizardReducer,
  type ImportJob,
  type ImportError,
  type UploadResult,
} from "@/components/features/contacts/wizard-machine";

const upload = (overrides: Partial<UploadResult> = {}): UploadResult => ({
  job_id: "j1",
  status: "mapping",
  total_rows: 3,
  columns: ["Name", "Phone"],
  suggested_mapping: { Name: "name", Phone: "primary_phone" },
  preview: [{ Name: "A", Phone: "1" }],
  validity: {
    total_rows: 3,
    valid: 2,
    invalid: 1,
    errors: [{ row_number: 2, column_name: "name", error_code: "ERR_NAME_REQUIRED", raw_value: "" }],
    errors_truncated: false,
    on_duplicate: "skip",
  },
  ...overrides,
});

const job = (status: ImportJob["status"]): ImportJob => ({
  job_id: "j1",
  entity: "contact",
  status,
  total_rows: 3,
  imported_rows: 1,
  skipped_rows: 1,
  failed_rows: 1,
  mapping: {},
  created_at: "2026-12-01T00:00:00Z",
  finished_at: null,
});

describe("wizard state machine (02_AppFlow §3 chain)", () => {
  it("upload -> mapping seeds the auto-guess and the backend dedupe default", () => {
    const s = wizardReducer(initialWizardState(), { type: "UPLOADED", result: upload() });
    expect(s.step).toBe("mapping");
    if (s.step === "mapping") {
      expect(s.mapping).toEqual({ Name: "name", Phone: "primary_phone" });
      expect(s.onDuplicate).toBe("skip");
      expect(s.validity.valid).toBe(2);
    }
  });

  it("SET_TARGET '' removes the column (ignored); SET_DUPLICATE switches policy", () => {
    let s = wizardReducer(initialWizardState(), { type: "UPLOADED", result: upload() });
    s = wizardReducer(s, { type: "SET_TARGET", column: "Phone", target: "" });
    s = wizardReducer(s, { type: "SET_TARGET", column: "Name", target: "name" });
    s = wizardReducer(s, { type: "SET_DUPLICATE", policy: "merge" });
    if (s.step === "mapping") {
      expect(s.mapping).toEqual({ Name: "name" });
      expect(s.onDuplicate).toBe("merge");
    }
  });

  it("preview ok/failed; 409 ERR_IMPORT_STATE goes to the re-upload recovery", () => {
    let s = wizardReducer(initialWizardState(), { type: "UPLOADED", result: upload() });
    s = wizardReducer(s, { type: "PREVIEW_STARTED" });
    if (s.step === "mapping") expect(s.previewing).toBe(true);
    s = wizardReducer(s, { type: "PREVIEW_FAILED", code: "ERR_IMPORT_STATE" });
    expect(s.step).toBe("conflict");
    s = wizardReducer(s, { type: "RESTART" });
    expect(s).toEqual({ step: "upload", error: null });
  });

  it("run -> progress -> poll -> terminal result; ERRORS_LOADED completes the report", () => {
    let s = wizardReducer(initialWizardState(), { type: "UPLOADED", result: upload() });
    s = wizardReducer(s, { type: "RUN_ACCEPTED", job: job("pending") });
    expect(s.step).toBe("progress");
    s = wizardReducer(s, { type: "JOB_POLLED", job: job("running") });
    if (s.step === "progress") expect(s.pollCount).toBe(1);
    s = wizardReducer(s, { type: "JOB_POLLED", job: job("done") });
    expect(s.step).toBe("result");
    s = wizardReducer(s, {
      type: "ERRORS_LOADED",
      errors: [{ row_number: 2, column_name: null, error_code: "MERGED_WITH_EXISTING", raw_value: "c9" }],
    });
    if (s.step === "result") expect(s.errorsLoaded).toBe(true);
  });

  it("ERRORS_RETRY clears the error and reloads; RUN_FAILED keeps mapping", () => {
    let s = wizardReducer(initialWizardState(), { type: "UPLOADED", result: upload() });
    s = wizardReducer(s, { type: "RUN_FAILED", code: "ERR_IMPORT_MAPPING_INVALID" });
    if (s.step === "mapping") expect(s.error).toBe("ERR_IMPORT_MAPPING_INVALID");
    s = wizardReducer(s, { type: "RUN_ACCEPTED", job: job("done") });
    s = wizardReducer(s, { type: "ERRORS_FAILED", code: "ERR_SERVER" });
    if (s.step === "result") expect(s.errorsLoaded).toBe(true);
    s = wizardReducer(s, { type: "ERRORS_RETRY" });
    if (s.step === "result") {
      expect(s.error).toBeNull();
      expect(s.errorsLoaded).toBe(false);
    }
  });

  it("isTerminalJob covers exactly done|failed", () => {
    expect(["pending", "mapping", "running"].map((s) => isTerminalJob(job(s as ImportJob["status"])))).toEqual([false, false, false]);
    expect(isTerminalJob(job("done"))).toBe(true);
    expect(isTerminalJob(job("failed"))).toBe(true);
  });

  it("poll backoff doubles and caps at 10s (honest pending state)", () => {
    expect([0, 1, 2, 3, 4, 5].map(pollDelayMs)).toEqual([1500, 3000, 6000, 10000, 10000, 10000]);
  });
});

describe("splitJobErrors — MERGED_WITH_EXISTING is never an error (OWNER-APPROVED)", () => {
  const rows: ImportError[] = [
    { row_number: 2, column_name: "name", error_code: "ERR_NAME_REQUIRED", raw_value: "" },
    { row_number: 3, column_name: "name,phone", error_code: "MERGED_WITH_EXISTING", raw_value: "c9" },
    { row_number: 4, column_name: null, error_code: "ERR_CONTACT_LIMIT", raw_value: null },
  ];
  it("splits merged from failures", () => {
    const { merged, failures } = splitJobErrors(rows);
    expect(merged.map((e) => e.raw_value)).toEqual(["c9"]);
    expect(failures.map((e) => e.error_code)).toEqual(["ERR_NAME_REQUIRED", "ERR_CONTACT_LIMIT"]);
  });
  it("empty report -> both empty", () => {
    expect(splitJobErrors([])).toEqual({ merged: [], failures: [] });
  });
});
