import { describe, expect, it } from "vitest";
import { settingsAffordances } from "@/components/features/settings/roles";
import { isActiveEntry, NAV_ENTRIES, ROLES } from "@/components/shell/nav";
import { SETTINGS_ROLES } from "@/lib/api/settings";

/**
 * P3.14 gates as ONE table (DoD 7): 4 roles × 4 tabs, over §2's Roles
 * column (workspace/members/integrations = Owner/Admin, audit = Owner) and
 * the stricter per-action backend gates (PATCH /workspace + PATCH role =
 * owner-only). Plus the P3.14 carry: the settings nav active-prefix must
 * NOT span §2's Owner-only children for an Admin.
 */
const DENIED: string[] = [];

describe("settingsAffordances (§2 roles mirror, 4-role table)", () => {
  it.each([
    ["owner", {
      tabs: ["workspace", "members", "integrations", "audit"],
      canEditWorkspaceName: true,
      canInvite: true,
      canChangeRole: true,
      canDeactivate: true,
    }],
    ["admin", {
      tabs: ["workspace", "members", "integrations"],
      canEditWorkspaceName: false,
      canInvite: true,
      canChangeRole: false,
      canDeactivate: true,
    }],
    ["member", { tabs: DENIED, canEditWorkspaceName: false, canInvite: false, canChangeRole: false, canDeactivate: false }],
    ["viewer", { tabs: DENIED, canEditWorkspaceName: false, canInvite: false, canChangeRole: false, canDeactivate: false }],
    [null, { tabs: DENIED, canEditWorkspaceName: false, canInvite: false, canChangeRole: false, canDeactivate: false }],
    ["ghost", { tabs: DENIED, canEditWorkspaceName: false, canInvite: false, canChangeRole: false, canDeactivate: false }],
  ])("role %j -> %j", (role, expected) => {
    expect(settingsAffordances(role as string | null)).toEqual(expected);
  });
});

describe("role enum (backend ROLES verbatim — no fifth value)", () => {
  it("mirrors backend/app/core/permissions.py", () => {
    expect(ROLES).toEqual(["owner", "admin", "member", "viewer"]);
    expect([...SETTINGS_ROLES]).toEqual(ROLES);
  });
});

describe("settings nav active-prefix scoping (P3.14 carry)", () => {
  const settings = NAV_ENTRIES.find((e) => e.key === "settings")!;
  it("entry keeps its §2 shape", () => {
    expect(settings.match).toBe("/app/settings");
    expect(settings.exclude).toEqual([
      { prefix: "/app/settings/audit", roles: ["owner"] },
      { prefix: "/app/settings/billing", roles: ["owner"] },
    ]);
  });
  it.each([
    ["owner", "/app/settings/workspace", true],
    ["owner", "/app/settings/audit", true],
    ["owner", "/app/settings/billing", true],
    ["admin", "/app/settings/workspace", true],
    ["admin", "/app/settings/members", true],
    ["admin", "/app/settings/audit", false],
    ["admin", "/app/settings/billing", false],
  ])("%j on %j -> active %j", (role, path, want) => {
    const visible = NAV_ENTRIES.filter((e) => (e.roles as readonly string[]).includes(role as string));
    const active = visible.filter((e) => isActiveEntry(e, path as string, role as string));
    expect(active.map((e) => e.key)).toEqual(want ? ["settings"] : []);
  });
});
