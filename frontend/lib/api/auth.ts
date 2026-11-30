import { api } from "@/lib/api/client";

/**
 * Auth contract (frozen backend, FR-101..106): OTP-only. Endpoints and
 * payloads are the generated OpenAPI types; the codegen types responses as
 * opaque `{}` so the envelope is asserted here — { ok, data | error.code } per
 * backend app.core.responses. Purpose values are pinned by the otp_codes
 * CHECK constraint ('signup' | 'login' | 'reset').
 */
export type OtpPurpose = "signup" | "login" | "reset";

export type VerifyOk = {
  access_token: string;
  user_id: string;
  workspace_id: string;
  role: string;
};

export type AuthResult<T> = { ok: true; data: T } | { ok: false; code: string };

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

async function post<T>(
  path: "/api/v1/auth/otp/request" | "/api/v1/auth/otp/verify",
  body: Record<string, string | null>,
): Promise<AuthResult<T>> {
  try {
    const { data, error, response } = await api.POST(path, {
      body: body as never,
    });
    const envelope = (response.ok ? data : error) as unknown as Envelope<T> | undefined;
    if (envelope?.ok === true) return { ok: true, data: envelope.data };
    if (envelope?.ok === false) return { ok: false, code: envelope.error.code };
    return { ok: false, code: response.status >= 500 ? "ERR_SERVER" : "ERR_HTTP" };
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export function requestOtp(
  target: string,
  purpose: OtpPurpose,
): Promise<AuthResult<{ sent: boolean }>> {
  return post("/api/v1/auth/otp/request", { target, purpose });
}

export function verifyOtp(input: {
  target: string;
  purpose: OtpPurpose;
  code: string;
  workspaceName?: string | null;
}): Promise<AuthResult<VerifyOk>> {
  return post("/api/v1/auth/otp/verify", {
    target: input.target,
    purpose: input.purpose,
    code: input.code,
    workspace_name: input.workspaceName ?? null,
  });
}
