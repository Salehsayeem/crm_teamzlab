import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import AppGuard, {
  guardRedirect,
  loginRedirectPath,
} from "@/components/shell/app-guard";
import RoleGate from "@/components/shell/role-gate";
import Dialog from "@/components/ui";
import OfflineBanner from "@/components/shell/offline-banner";
import PermissionDenied from "@/components/shell/permission-denied";
import { ToastList } from "@/components/shell/toast";
import en from "@/messages/en.json";
import type { ReactElement } from "react";

/**
 * Node-env static renders. Two consequences pin the test design:
 * 1. Effects never run — the redirect WIRING is proven by the e2e shell
 *    spec; here we pin the render branches and the pure decision
 *    (loginRedirectPath). The P3.6 disclosure pattern.
 * 2. useSyncExternalStore's SERVER snapshot is the store's initial state, so
 *    setState-seeding is invisible — the session module is mocked with a
 *    mutable module-level session instead.
 */
const mockSession: {
  token: string | null;
  user: { userId: string; workspaceId: string; role: string } | null;
} = { token: null, user: null };

vi.mock("@/lib/session", () => ({
  // .persist stub: FE-FIX-1's useSessionHydrated reads useSessionStore.persist
  // in effects; static renders never run them, this only keeps the mock
  // shape-complete so future effect-running tests don't throw on access.
  useSessionStore: Object.assign(
    (selector: (s: unknown) => unknown) => selector(mockSession),
    { persist: { hasHydrated: () => false, onFinishHydration: () => () => {} } },
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  usePathname: () => "/app/today",
}));

function render(node: ReactElement): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en}>
      {node}
    </NextIntlClientProvider>,
  );
}

function seedSession(token: string | null, role: string | null = "owner"): void {
  mockSession.token = token;
  mockSession.user =
    token === null
      ? null
      : { userId: "u1", workspaceId: "w1", role: role ?? "owner" };
}

describe("PermissionDenied (02_AppFlow §4 shared 403 panel)", () => {
  it("renders what's needed + who to ask + the backend ERR_ code", () => {
    seedSession("test-token", "member");
    const html = render(<PermissionDenied code="ERR_FORBIDDEN" />);
    expect(html).toContain("Permission needed");
    expect(html).toContain("Member");
    // P3.17: member/viewer surfaces ask the member context (workspace Admin).
    expect(html).toContain("Ask your workspace Admin");
    expect(html).toContain("ERR_FORBIDDEN");
  });

  it("names the lowest role holding the permission (ruled ask map)", () => {
    seedSession("test-token", "member");
    // owner-only surface → Owner
    expect(render(<PermissionDenied code="ERR_FORBIDDEN" ask="owner" />)).toContain(
      "Ask your workspace Owner",
    );
    // admin-reachable → an Admin
    expect(render(<PermissionDenied code="ERR_FORBIDDEN" ask="admin" />)).toContain(
      "Ask an Admin",
    );
  });

  it("degrades unknown roles to the fallback label", () => {
    seedSession("test-token", "ghost");
    const html = render(<PermissionDenied code="ERR_FORBIDDEN" />);
    expect(html).toContain("Unknown role");
  });
});

describe("RoleGate (P3.17 fix round 1: client mirror for server pages)", () => {
  it("member/viewer deep links hit the denied panel naming an Admin (I1)", () => {
    seedSession("test-token", "member");
    const html = render(
      <RoleGate navKey="reports" ask="admin">
        <p>secret reports</p>
      </RoleGate>,
    );
    expect(html).toContain("Permission needed");
    expect(html).toContain("Ask an Admin");
    expect(html).toContain("ERR_FORBIDDEN");
    expect(html).not.toContain("secret reports");
  });

  it("owner/admin renders the gated children", () => {
    seedSession("test-token", "owner");
    expect(
      renderToStaticMarkup(
        <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Dhaka">
          <RoleGate navKey="reports" ask="admin">
            <p>reports shell</p>
          </RoleGate>
        </NextIntlClientProvider>,
      ),
    ).toContain("reports shell");
  });

  it("null role is deny-by-default — denied panel, never the children", () => {
    seedSession(null);
    const html = render(
      <RoleGate navKey="reports" ask="admin">
        <p>hidden</p>
      </RoleGate>,
    );
    expect(html).toContain("Permission needed");
    expect(html).not.toContain("hidden");
  });
});

describe("ToastList (the ONE shared §5 toast; P3.17 unified surface)", () => {
  it("renders error Retry (persistent) and success with a transient undo action", () => {
    const html = render(
      <ToastList
        toasts={[
          { id: 1, kind: "error", message: "boom", retry: () => {} },
          { id: 2, kind: "success", message: "done", action: { label: "Undo", onAction: () => {} } },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Retry");
    expect(html).toContain('role="status"');
    expect(html).toContain("Undo");
  });
});

describe("Dialog (the ONE shared §5 modal/bottom-sheet host; P3.17 kit)", () => {
  it("renders a named dialog with a labelled close button", () => {
    const html = renderToStaticMarkup(
      <Dialog open onClose={() => {}} title="Edit contact" closeLabel="Close">
        <p>body</p>
      </Dialog>,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="Edit contact"');
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain("body");
  });

  it("P4.7 K7: mobile bottom-sheet branch hosts role=dialog ONCE (Sheet wrapper) — panel carries no second dialog role", () => {
    const html = renderToStaticMarkup(
      <Dialog open onClose={() => {}} title="Edit contact" closeLabel="Close">
        <p>body</p>
      </Dialog>,
    );
    expect((html.match(/role="dialog"/g) ?? []).length).toBe(1);
  });

  it("closed (mobile branch, pre-hydration) renders nothing", () => {
    expect(
      renderToStaticMarkup(
        <Dialog open={false} onClose={() => {}} title="x" closeLabel="Close">
          <p>y</p>
        </Dialog>,
      ),
    ).toBe("");
  });
});

describe("OfflineBanner (P3.16: queue-backed via the injectable BannerInput)", () => {
  it("shows the honest offline copy while offline", () => {
    const html = render(<OfflineBanner input={{ offline: true, flushing: false, queuedCount: 0, failedCount: 0, showFlushed: false, flushedCount: null, failedDismissedFor: 0 }} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Offline");
  });

  it("renders nothing while online with an empty queue", () => {
    expect(render(<OfflineBanner input={{ offline: false, flushing: false, queuedCount: 0, failedCount: 0, showFlushed: false, flushedCount: null, failedDismissedFor: 0 }} />)).toBe("");
  });
});

describe("AppGuard render branches (§1 /app/* auth gate)", () => {
  it("renders nothing while unauthenticated (redirect in flight)", () => {
    seedSession(null);
    expect(renderToStaticMarkup(<AppGuard><p>secret</p></AppGuard>)).toBe("");
  });

  // FE-2: a live token no longer renders children immediately — during the
  // hydration render the token is the pre-hydration initial state, so the
  // guard waits for the gate (opens in the mount effect, which static
  // renders never run). Pre-fix this branch RENDERED children (the bounce
  // companion flash); the redirect decision itself is pinned by the
  // guardRedirect table below.
  it("withholds children until the hydration gate opens (FE-2)", () => {
    seedSession("test-token");
    expect(renderToStaticMarkup(<AppGuard><p>content</p></AppGuard>)).toBe("");
  });
});

describe("guardRedirect (FE-2 hydration gate — decision table)", () => {
  it.each([
    // gate closed: token state unknown — never bounce (the FE-2 defect state)
    { hydrated: false, token: null, pathname: "/app/contacts", want: null },
    { hydrated: false, token: "tok", pathname: "/app/contacts", want: null },
    // gate open: §1 resumes — unauth deep link keeps ?next=, session stays
    { hydrated: true, token: null, pathname: "/app/contacts", want: "/login?next=%2Fapp%2Fcontacts" },
    { hydrated: true, token: "tok", pathname: "/app/contacts", want: null },
  ])("$#: hydrated=$hydrated token=$token -> $want", ({ hydrated, token, pathname, want }) => {
    expect(guardRedirect({ hydrated, token, pathname })).toBe(want);
  });
});

describe("loginRedirectPath (§1 ?next= preservation)", () => {
  it("encodes the app route into the login URL", () => {
    expect(loginRedirectPath("/app/today")).toBe("/login?next=%2Fapp%2Ftoday");
    expect(loginRedirectPath("/app/settings/members")).toBe(
      "/login?next=%2Fapp%2Fsettings%2Fmembers",
    );
  });
});
