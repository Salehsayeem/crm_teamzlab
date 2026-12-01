import { api } from "@/lib/api/client";

/**
 * Onboarding contract (FR-1001/1002, P3.6) over the frozen backend:
 * GET/PATCH /workspace (the owner_onboarded flag), POST /pipelines/sample,
 * POST /contacts (demo contacts — standing ruling: demo contacts are
 * client-side, no dedicated endpoint), POST /members/invite. Literal paths
 * keep payloads compile-checked against schema.d.ts (rule 6). Codegen types
 * the workspace/sample responses opaque (Record<string, never>), so the
 * { ok, data | error.code } envelope is asserted here (auth.ts pattern); data
 * shapes mirror the backend services (app/services/workspace_service,
 * deals_service._pipeline_dict, contacts_service._contact_dict,
 * members_service.invite).
 */

export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: string };

/** GET/PATCH /workspace payload (workspace_service.get_workspace). */
export type Workspace = {
  id: string;
  name: string | null;
  currency: string;
  locale_default: string;
  timezone: string | null;
  plan: string;
  trial_active: boolean;
  trial_ends_at: string | null;
  owner_onboarded: boolean;
};

/** deals_service._pipeline_dict stage shape (names are editable data). */
export type SampleStage = {
  id: string;
  name: string;
  position: number;
  probability: number;
};

/** deals_service._pipeline_dict, trimmed to what the wizard renders. */
export type SamplePipeline = {
  id: string;
  name: string;
  stages: SampleStage[];
};

/** members_service.invite: nothing is sent — the returned token IS the invite. */
export type InviteResult = { invite_token: string; role: string };

/** contacts_service._contact_dict, trimmed to what the wrapper returns. */
export type ContactCreated = {
  id: string;
  name: string;
  primary_phone: string | null;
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

export async function getWorkspace(): Promise<ApiResult<Workspace>> {
  try {
    const { data, error, response } = await api.GET("/api/v1/workspace");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

/** Wizard done AND skip finalize here (02_AppFlow §1); owner-only backend. */
export async function patchOwnerOnboarded(): Promise<ApiResult<Workspace>> {
  try {
    const { data, error, response } = await api.PATCH("/api/v1/workspace", {
      body: { owner_onboarded: true },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function createSamplePipeline(): Promise<ApiResult<SamplePipeline>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/pipelines/sample");
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function inviteMember(
  target: string,
): Promise<ApiResult<InviteResult>> {
  try {
    // role is required by the generated InviteIn type; "member" is the
    // backend's own default (members_service.InviteIn)
    const { data, error, response } = await api.POST("/api/v1/members/invite", {
      body: { target, role: "member" },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}

export async function createContact(input: {
  name: string;
  primary_phone: string;
}): Promise<ApiResult<ContactCreated>> {
  try {
    const { data, error, response } = await api.POST("/api/v1/contacts", {
      body: {
        name: input.name,
        primary_phone: input.primary_phone,
        tags: [],
        custom: {},
      },
    });
    return decode(response, data, error);
  } catch {
    return { ok: false, code: "ERR_NETWORK" };
  }
}
