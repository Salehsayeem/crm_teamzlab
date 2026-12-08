import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import WorkspaceView, {
  WorkspaceDetails,
} from "@/components/features/settings/workspace-view";
import MembersView from "@/components/features/settings/members-view";
import AuditView from "@/components/features/settings/audit-view";
import IntegrationsView from "@/components/features/settings/integrations-view";
import { InviteTokenCard, DeactivateDialog } from "@/components/features/settings/members-dialogs";
import { MembersTable, memberHandle } from "@/components/features/settings/members-table";
import { AuditTable } from "@/components/features/settings/audit-view";
import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import type { ReactElement } from "react";
import type { Workspace } from "@/lib/api/onboarding";
import type { MemberRow } from "@/lib/api/directory";
import type { AuditEvent } from "@/lib/api/settings";

/**
 * Node-env static renders (house pattern: effects never run; the session
 * module is mocked with a mutable module-level session; queries mount
 * per-test with a fresh QueryClient — controller ruling 1: no runtime
 * provider changes). Tables drive the 4 roles × 4 tabs matrix (DoD 7).
 */
const mockSession: {
  token: string | null;
  user: { userId: string; workspaceId: string; role: string } | null;
} = { token: "t", user: null };

vi.mock("@/lib/session", () => ({
  useSessionStore: (selector: (s: unknown) => unknown) => selector(mockSession),
}));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() },
}));

function render(node: ReactElement, messages: object = en): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={messages as never}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const workspace: Workspace = {
  id: "w1",
  name: "Rahim Store",
  currency: "BDT",
  locale_default: "bn",
  timezone: null,
  plan: "trial",
  trial_active: false,
  trial_ends_at: null,
  owner_onboarded: true,
};

const memberFixture = (over: Partial<MemberRow>): MemberRow => ({
  membership_id: "m2",
  user_id: "u2",
  phone: "+8801712345678",
  email: null,
  role: "member",
  status: "active",
  joined_at: "2026-01-15T10:00:00Z",
  ...over,
});

const auditFixture: AuditEvent = {
  id: "e1",
  actor_id: "u1",
  actor_type: "user",
  action: "auth.login",
  entity: null,
  entity_id: null,
  diff: null,
  ip: "103.1.2.3",
  created_at: "2026-01-15T10:00:00Z",
};

describe("4 roles × 4 tabs page-entry matrix (DoD 7)", () => {
  const CASES: [string, string, boolean][] = [
    // [role, tab, seesDeniedPanel]
    ["owner", "workspace", false],
    ["owner", "members", false],
    ["owner", "integrations", false],
    ["owner", "audit", false],
    ["admin", "workspace", false],
    ["admin", "members", false],
    ["admin", "integrations", false],
    ["admin", "audit", true],
    ["member", "workspace", true],
    ["member", "members", true],
    ["member", "integrations", true],
    ["member", "audit", true],
    ["viewer", "workspace", true],
    ["viewer", "members", true],
    ["viewer", "integrations", true],
    ["viewer", "audit", true],
  ];
  const VIEWS: Record<string, ReactElement> = {
    workspace: <WorkspaceView />,
    members: <MembersView />,
    integrations: <IntegrationsView />,
    audit: <AuditView />,
  };

  it.each(CASES)("%s on %s -> denied=%j", (role, tab, denied) => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role };
    const html = render(VIEWS[tab]);
    expect(html.includes("Permission needed")).toBe(denied);
  });
});

describe("workspace tab (currency/locale strictly read-only)", () => {
  it("currency + locale render as display text with no editor affordances", () => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role: "owner" };
    const html = render(
      <WorkspaceDetails workspace={workspace} locale="en" />,
    );
    expect(html).toContain("BDT");
    expect(html).toContain("fixed to BDT in v1");
    expect(html).toContain("bn");
    const inputs = html.match(/<input/g) ?? [];
    const selects = html.match(/<select/g) ?? [];
    expect(inputs.length + selects.length).toBe(0);
  });
  it("name renders as text for admin (no edit affordance), editor only for owner", () => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role: "admin" };
    const adminHtml = render(
      <WorkspaceDetails workspace={workspace} locale="en" />,
    );
    expect(adminHtml).toContain("Rahim Store");
    expect(adminHtml).not.toContain("Edit name");
    const ownerHtml = render(
      <WorkspaceDetails
        workspace={workspace}
        locale="en"
        nameEditor={<button>Edit name</button>}
      />
    );
    expect(ownerHtml).toContain("Edit name");
  });
  it("member/viewer direct URL renders the shared denied panel without fetching", () => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role: "member" };
    const html = render(<WorkspaceView />);
    expect(html).toContain("Permission needed");
    expect(html).toContain("ERR_FORBIDDEN");
  });
});

describe("members tab (owner-row protection + deactivated rows)", () => {
  const rows: MemberRow[] = [
    {
      membership_id: "m1",
      user_id: "u1",
      phone: "+8801700000001",
      email: null,
      role: "owner",
      status: "active",
      joined_at: "2026-01-01T00:00:00Z",
    },
    memberFixture({ membership_id: "m2", user_id: "u2", role: "admin" }),
    memberFixture({ membership_id: "m3", user_id: "x3", role: "member" }),
    memberFixture({ membership_id: "m4", user_id: "u4", status: "deactivated" }),
  ];

  it("owner row renders NO action buttons even for an owner viewer", () => {
    const html = render(
      <MembersTable
        items={rows}
        canChangeRole
        canDeactivate
        onRole={() => {}}
        onDeactivate={() => {}}
      />,
    );
    expect(html).toContain("+8801700000001");
    expect(html).toContain("Deactivated");
    // 3 non-owner, non-deactivated rows would show 2 buttons each (6 total);
    // owner row (m1) and deactivated row (m4) show none.
    const buttons = html.match(/<button/g) ?? [];
    expect(buttons.length).toBe(4);
  });
  it("admin loses role-change control but keeps deactivate", () => {
    const html = render(
      <MembersTable
        items={rows}
        canChangeRole={false}
        canDeactivate
        onRole={() => {}}
        onDeactivate={() => {}}
      />,
    );
    expect(html).toContain("Deactivate");
    expect(html).not.toContain("Change role");
  });

  it("identity handle prefers phone, then email, then id slice", () => {
    expect(memberHandle(rows[0])).toBe("+8801700000001");
    expect(memberHandle(memberFixture({ phone: null, email: "a@b.co" }))).toBe("a@b.co");
    expect(memberHandle(memberFixture({ phone: null, email: null }))).toBe("m2");
  });

  it("deactivate dialog demands the typed DEACTIVATE word (button disabled until then)", () => {
    const html = render(
      <DeactivateDialog
        open
        row={memberFixture({ membership_id: "m2" })}
        busy={false}
        error={null}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(html).toContain("Type DEACTIVATE to confirm");
    expect(html).toContain("disabled");
  });
});

describe("invite token handover (no 'sent' claim — rule 12)", () => {
  it("shows the token and states nothing was sent", () => {
    const html = render(
      <InviteTokenCard token="tok-123" onClose={() => {}} />,
    );
    expect(html).toContain("tok-123");
    expect(html).toContain("Nothing was sent automatically");
  });
  it("settings catalogs never promise an automatic send (en + bn)", () => {
    const scan = (catalog: Record<string, unknown>): string[] => {
      const out: string[] = [];
      const walk = (node: unknown, path: string) => {
        if (typeof node === "string") out.push(`${path}=${node}`);
        else if (node && typeof node === "object")
          for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, `${path}.${k}`);
      };
      for (const ns of ["settings"]) walk((catalog as never)[ns], ns);
      return out;
    };
    const FORBIDDEN = ["will send", "will email", "will text", "পাঠানো হবে"];
    for (const catalog of [en, bn] as const) {
      for (const line of scan(catalog as never)) {
        for (const word of FORBIDDEN) {
          expect(line.toLowerCase().includes(word.toLowerCase())).toBe(false);
        }
      }
    }
  });
});

describe("audit tab (display-only, filter from the six constants)", () => {
  it("table renders events with mapped labels, entity, actor, IP", () => {
    const html = render(<AuditTable items={[auditFixture]} locale="en" />);
    expect(html).toContain("Log in");
    expect(html).toContain("103.1.2.3");
    expect(html).toContain("User");
  });
  it("container (owner) exposes the filter select with the six action options", () => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role: "owner" };
    const html = render(<AuditView />);
    expect(html).toContain("Filter by action");
    for (const label of [
      "Log in",
      "Contact deleted",
      "Export run",
      "Role changed",
      "Member deactivated",
      "Impersonation started",
    ]) {
      expect(html).toContain(label);
    }
  });
  it("audit direct URL denies non-owners with the shared panel", () => {
    mockSession.user = { userId: "u1", workspaceId: "w1", role: "admin" };
    expect(render(<AuditView />)).toContain("Permission needed");
  });
  it("the ERR_INVALID_CURSOR line exists in both locales", () => {
    for (const catalog of [en, bn] as const) {
      const errors = (catalog as never as { settings: { errors: Record<string, string> } }).settings.errors;
      expect(errors.ERR_INVALID_CURSOR).toBeTruthy();
    }
  });
});
