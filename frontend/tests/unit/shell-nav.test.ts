import { describe, expect, it } from "vitest";
import {
  MOBILE_TAB_KEYS,
  NAV_ENTRIES,
  isActiveEntry,
  splitNav,
  visibleNav,
  workspaceInitials,
} from "@/components/shell/nav";

/**
 * P3.7 DoD: the nav mirror is a table-driven check across all four FR-901
 * roles × 7 entries, plus contract pins against 02_AppFlow §2/§6 — the map
 * must never drift from the route table (brief: a mirror, not a guess).
 */
describe("NAV_ENTRIES contract pins (02_AppFlow §2/§6)", () => {
  it("exposes exactly the seven §6 entries in §6 order", () => {
    expect(NAV_ENTRIES.map((e) => e.key)).toEqual([
      "today",
      "pipeline",
      "contacts",
      "inbox",
      "dues",
      "reports",
      "settings",
    ]);
  });

  it("targets the exact §2 routes", () => {
    expect(NAV_ENTRIES.map((e) => e.href)).toEqual([
      "/app/today",
      "/app/pipeline",
      "/app/contacts",
      "/app/inbox",
      "/app/dues",
      "/app/reports",
      "/app/settings/workspace",
    ]);
  });

  it("mirrors the §2 Roles column", () => {
    const all = ["owner", "admin", "member", "viewer"];
    const expected: Record<string, string[]> = {
      today: all,
      pipeline: all,
      contacts: all,
      inbox: all,
      dues: ["owner", "admin", "viewer"], // member excluded per §2
      reports: ["owner", "admin"],
      settings: ["owner", "admin"],
    };
    for (const entry of NAV_ENTRIES) {
      expect([...entry.roles], entry.key).toEqual(expected[entry.key]);
    }
  });

  it("mobile tabs are the §6 first four, in order", () => {
    expect([...MOBILE_TAB_KEYS]).toEqual([
      "today",
      "pipeline",
      "contacts",
      "inbox",
    ]);
  });
});

describe("visibleNav — all four roles × 7 entries", () => {
  const all = ["today", "pipeline", "contacts", "inbox", "dues", "reports", "settings"];
  const work = ["today", "pipeline", "contacts", "inbox"];
  it.each([
    ["owner", all],
    ["admin", all],
    ["member", work],
    ["viewer", ["today", "pipeline", "contacts", "inbox", "dues"]],
    // deny-by-default mirrors FR-901's treatment of unknown roles
    ["superadmin", []],
    [null, []],
  ])("role=%s sees %s", (role, keys) => {
    expect(visibleNav(role).map((e) => e.key)).toEqual(keys);
  });
});

describe("splitNav (§6 mobile tabs + More sheet)", () => {
  it("owner: four tabs, dues/reports/settings in the More sheet", () => {
    const { tabs, sheet } = splitNav("owner");
    expect(tabs.map((e) => e.key)).toEqual(["today", "pipeline", "contacts", "inbox"]);
    expect(sheet.map((e) => e.key)).toEqual(["dues", "reports", "settings"]);
  });

  it("member: More sheet empty (dues/reports/settings all gated)", () => {
    const { tabs, sheet } = splitNav("member");
    expect(tabs.map((e) => e.key)).toEqual(["today", "pipeline", "contacts", "inbox"]);
    expect(sheet).toEqual([]);
  });

  it("viewer: dues moves into the More sheet", () => {
    const { tabs, sheet } = splitNav("viewer");
    expect(tabs.map((e) => e.key)).toEqual(["today", "pipeline", "contacts", "inbox"]);
    expect(sheet.map((e) => e.key)).toEqual(["dues"]);
  });
});

describe("isActiveEntry", () => {
  const settings = NAV_ENTRIES.find((e) => e.key === "settings")!;
  const dues = NAV_ENTRIES.find((e) => e.key === "dues")!;
  const pipeline = NAV_ENTRIES.find((e) => e.key === "pipeline")!;
  it("exact match", () => {
    expect(isActiveEntry(dues, "/app/dues")).toBe(true);
    expect(isActiveEntry(dues, "/app/today")).toBe(false);
  });
  it("child routes keep the parent active", () => {
    expect(isActiveEntry(pipeline, "/app/pipeline/abc")).toBe(true);
    expect(isActiveEntry(dues, "/app/dues/1")).toBe(true);
  });
  it("settings matches every /app/settings/* route via its prefix", () => {
    expect(isActiveEntry(settings, "/app/settings/workspace")).toBe(true);
    expect(isActiveEntry(settings, "/app/settings/members")).toBe(true);
    expect(isActiveEntry(settings, "/app/settings/audit", "owner")).toBe(true);
    expect(isActiveEntry(settings, "/app/dues")).toBe(false);
  });
  it("P3.14 carry: the §2 Owner-only children stay active for the Owner only", () => {
    expect(isActiveEntry(settings, "/app/settings/audit", "owner")).toBe(true);
    expect(isActiveEntry(settings, "/app/settings/billing", "owner")).toBe(true);
    expect(isActiveEntry(settings, "/app/settings/audit", "admin")).toBe(false);
    expect(isActiveEntry(settings, "/app/settings/billing", "admin")).toBe(false);
    // Deny-by-default for null/unknown roles (mirrors visibleNav's treatment).
    expect(isActiveEntry(settings, "/app/settings/audit", null)).toBe(false);
    expect(isActiveEntry(settings, "/app/settings/audit", "ghost")).toBe(false);
  });
});

describe("workspaceInitials (R-D10: initials on brand-soft, no images)", () => {
  it("takes up to two word initials", () => {
    expect(workspaceInitials("Rahim Store")).toBe("RS");
    expect(workspaceInitials("  Multiple   Words Here ")).toBe("MW");
    expect(workspaceInitials("Solo")).toBe("S");
  });
  it("empty name yields empty initials (header falls back to APP_NAME)", () => {
    expect(workspaceInitials("   ")).toBe("");
  });
});
