import { api } from "@/lib/api/client";

/**
 * Auth contract (frozen backend, FR-101..106): OTP-only. Calls go through the
 * generated client with LITERAL paths so request payloads are compile-checked
 * against OtpRequestIn/OtpVerifyIn (schema.d.ts — rule 6: OpenAPI is the
 * contract source; a payload drift fails typecheck and the drift gate).
 * Codegen types responses opaque, so the response envelope is asserted here —
 * { ok, data | error.code } per backend app.core.responses. Purpose values
 * are pinned by the otp_codes CHECK constraint ('signup' | 'login' | 'reset').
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

function decode<T>(
  response: Response,
  data: unknown,
  error: unknown,
): AuthResult<T> {
  const envelope = (response.ok ? data : error) as Envelope<T> | undefined;
  if (envelope?.ok === true) return { ok: true, data: envelope.data };
  if (envelope?.ok === false) return { ok: false, code: envelope.error.code };
  return { ok: false, code: response.status >= 500 ? "ERR_SERVER" : "ERR_HTTP" };
}

export async function requestOtp(
  target: string,
  purpose: OtpPurpose,
): Promise<AuthResult<{ sent: boolean }>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/auth/otp/request", {
      body: { target, purpose },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function verifyOtp(input: {
  target: string;
  purpose: OtpPurpose;
  code: string;
  workspaceName?: string | null;
}): Promise<AuthResult<VerifyOk>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/auth/otp/verify", {
      body: {
        target: input.target,
        purpose: input.purpose,
        code: input.code,
        workspace_name: input.workspaceName ?? null,
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * POST /auth/logout-all — the contract's only logout surface: revokes the
 * whole refresh family (every device), then the caller clears the local
 * session. The 200 body is opaque in codegen; only ok/error-code matter.
 */
export async function logoutAll(): Promise<AuthResult<Record<string, never>>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/auth/logout-all");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
