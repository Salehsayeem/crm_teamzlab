import type {
  DuplicatePolicy,
  ImportJob,
  ImportError,
  ImportValidity,
  UploadResult,
} from "@/lib/api/imports";
import { MERGED_MARKER } from "@/lib/api/imports";

export type {
  DuplicatePolicy,
  ImportJob,
  ImportError,
  UploadResult,
} from "@/lib/api/imports";

/**
 * Import wizard state machine (02_AppFlow §3 chain, pure + table-tested):
 * upload → mapping (auto-guess pre-filled, editable, re-runnable preview) →
 * progress (job poll) → result (counts + row report) with a conflict branch
 * for 409 ERR_IMPORT_STATE (job left "mapping" — the honest recovery is the
 * re-upload path). The run itself happens server-side at mapping-apply.
 */

export type WizardState =
  | { step: "upload"; error: string | null }
  | {
      step: "mapping";
      job: UploadResult;
      mapping: Record<string, string>;
      onDuplicate: DuplicatePolicy;
      validity: ImportValidity;
      previewing: boolean;
      error: string | null;
    }
  | { step: "progress"; job: ImportJob; pollCount: number }
  | {
      step: "result";
      job: ImportJob;
      errors: ImportError[];
      errorsLoaded: boolean;
      error: string | null;
    }
  | { step: "conflict"; code: string };

export type WizardEvent =
  | { type: "UPLOADED"; result: UploadResult }
  | { type: "UPLOAD_FAILED"; code: string }
  | { type: "SET_TARGET"; column: string; target: string }
  | { type: "SET_DUPLICATE"; policy: DuplicatePolicy }
  | { type: "PREVIEW_STARTED" }
  | { type: "PREVIEW_OK"; validity: ImportValidity }
  | { type: "PREVIEW_FAILED"; code: string }
  | { type: "RUN_ACCEPTED"; job: ImportJob }
  | { type: "RUN_FAILED"; code: string }
  | { type: "JOB_POLLED"; job: ImportJob }
  | { type: "ERRORS_LOADED"; errors: ImportError[] }
  | { type: "ERRORS_FAILED"; code: string }
  | { type: "RESTART" }
  | { type: "ERRORS_RETRY" };

export function initialWizardState(): WizardState {
  return { step: "upload", error: null };
}

export function isTerminalJob(job: ImportJob): boolean {
  return job.status === "done" || job.status === "failed";
}

/**
 * Poll backoff for the async worker (brief: honest pending state, poll with
 * backoff — without a worker a job stays "pending" forever). 1.5s doubling,
 * capped at 10s.
 */
export function pollDelayMs(pollCount: number): number {
  return Math.min(1500 * 2 ** Math.min(pollCount, 4), 10_000);
}

/**
 * Splits the row report: MERGED_WITH_EXISTING rows are merge outcomes
 * (raw_value = existing contact id) — never errors (OWNER-APPROVED ruling,
 * fill-blanks-only merge).
 */
export function splitJobErrors(errors: ImportError[]): {
  merged: ImportError[];
  failures: ImportError[];
} {
  const merged: ImportError[] = [];
  const failures: ImportError[] = [];
  for (const e of errors) {
    if (e.error_code === MERGED_MARKER) merged.push(e);
    else failures.push(e);
  }
  return { merged, failures };
}

export function wizardReducer(state: WizardState, event: WizardEvent): WizardState {
  switch (event.type) {
    case "RESTART":
      return initialWizardState();
    case "UPLOADED":
      if (state.step !== "upload") return state;
      return {
        step: "mapping",
        job: event.result,
        mapping: { ...event.result.suggested_mapping },
        onDuplicate: event.result.validity.on_duplicate,
        validity: event.result.validity,
        previewing: false,
        error: null,
      };
    case "UPLOAD_FAILED":
      if (state.step !== "upload") return state;
      return { ...state, error: event.code };
    case "SET_TARGET": {
      if (state.step !== "mapping") return state;
      const mapping = { ...state.mapping };
      // "" = ignore the column — omit it from the mapping sent to the server.
      if (event.target === "") delete mapping[event.column];
      else mapping[event.column] = event.target;
      return { ...state, mapping };
    }
    case "SET_DUPLICATE":
      if (state.step !== "mapping") return state;
      return { ...state, onDuplicate: event.policy };
    case "PREVIEW_STARTED":
      if (state.step !== "mapping") return state;
      return { ...state, previewing: true, error: null };
    case "PREVIEW_OK":
      if (state.step !== "mapping") return state;
      return { ...state, validity: event.validity, previewing: false };
    case "PREVIEW_FAILED":
      if (state.step !== "mapping") return state;
      // 409 ERR_IMPORT_STATE: the job left "mapping" — recovery is re-upload.
      if (event.code === "ERR_IMPORT_STATE") return { step: "conflict", code: event.code };
      return { ...state, previewing: false, error: event.code };
    case "RUN_ACCEPTED":
      if (state.step !== "mapping") return state;
      return { step: "progress", job: event.job, pollCount: 0 };
    case "RUN_FAILED":
      if (state.step !== "mapping") return state;
      if (event.code === "ERR_IMPORT_STATE") return { step: "conflict", code: event.code };
      return { ...state, error: event.code };
    case "JOB_POLLED":
      if (state.step !== "progress") return state;
      if (isTerminalJob(event.job)) {
        return {
          step: "result",
          job: event.job,
          errors: [],
          errorsLoaded: false,
          error: null,
        };
      }
      return { ...state, job: event.job, pollCount: state.pollCount + 1 };
    case "ERRORS_LOADED":
      if (state.step !== "result") return state;
      return { ...state, errors: event.errors, errorsLoaded: true };
    case "ERRORS_FAILED":
      if (state.step !== "result") return state;
      return { ...state, error: event.code, errorsLoaded: true };
    case "ERRORS_RETRY":
      if (state.step !== "result") return state;
      return { ...state, error: null, errorsLoaded: false };
    default:
      return state;
  }
}
