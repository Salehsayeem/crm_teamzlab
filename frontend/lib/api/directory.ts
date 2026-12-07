import { api } from "@/lib/api/client";

/**
 * Lookup contracts the contacts screens need (P3.8): members (owner-filter +
 * timeline assignee handles; owner/admin only — member/viewer get 403 and the
 * UI degrades honestly to bare ids), pipelines+stages (deal stage/pipeline
 * names for the 360 timeline) and companies (company names). Literal paths,
 * opaque 200s decoded via the { ok, data | error.code } envelope (auth.ts
 * pattern). No user-name field exists in any payload (P3.7 ruling) — display
 * handles are the phone/email.
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

/** members_service.list_members row. */
export type MemberRow = {
  membership_id: string;
  user_id: string;
  phone: string | null;
  email: string | null;
  role: string;
  status: "active" | "deactivated";
  joined_at: string | null;
};

export type MembersPage = { items: MemberRow[] };

/** deals_service._pipeline_dict / _stage_dict (trimmed to what screens render). */
export type Pipeline = {
  id: string;
  name: string;
  stages: { id: string; name: string; position: number; probability: number }[];
};

/** contacts_service._company_dict. */
export type Company = {
  id: string;
  name: string;
  domain: string | null;
  address: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type CompaniesPage = { items: Company[]; next_cursor: string | null };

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

export async function listMembers(): Promise<ApiResult<MembersPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/members");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function listPipelines(): Promise<ApiResult<Pipeline[]>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/pipelines");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/**
 * POST /pipelines/sample (settings.write, P2.7): the onboarding sample
 * "Sales" pipeline. The P3.9 picker offers it as the empty-state action for
 * owner/admin when a workspace has no pipelines.
 */
export async function createSamplePipeline(): Promise<ApiResult<Pipeline>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/pipelines/sample");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function listCompanies(
  params: { query?: string; limit?: number; cursor?: string } = {},
): Promise<ApiResult<CompaniesPage>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/companies", {
      params: { query: { ...params } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function getCompany(id: string): Promise<ApiResult<Company>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/companies/{company_id}", {
      params: { path: { company_id: id } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Custom fields consumed by the contact form + import mapping (FR-201; management is P3.14's). */
export type CustomField = {
  id: string;
  entity: string;
  key: string;
  label: string;
  type: "text" | "number" | "date" | "select" | "multiselect";
  options: unknown[] | null;
  required: boolean;
  position: number;
};

export async function listCustomFields(
  entity: "contact" | "company" | "deal" = "contact",
): Promise<ApiResult<CustomField[]>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/custom-fields", {
      params: { query: { entity } },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
