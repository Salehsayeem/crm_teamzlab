import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { isNoopNavigation } from "@/lib/url-sync";

/**
 * FE-FIX-5 covering units for the P4.6 offline reload-loop fix. The loop's
 * repeating driver is a same-URL navigation dispatch: the contacts/pipeline
 * URL-sync effects fire on mount and `router.replace` the current URL, which
 * next 15.1.3 turns into an offline MPA reload (fetch-server-response.js
 * catch -> string flightData -> mpaNavigation -> window.location.replace)
 * that the SW answers from SHELL_CACHE, re-firing the effect — the live loop
 * P4.6 report §6.3 observed across a full 30s window. The live proof is the
 * offline-project e2e re-run; these structural units pin the guard.
 */
describe("isNoopNavigation (FE-FIX-5 anti-loop guard) — predicate table", () => {
  it.each([
    // [label, target, current pathname, current search, expect skip]
    ["mount, no filters", "/app/contacts", "/app/contacts", "", true],
    ["mount, URL query round-trips", "/app/contacts?owner_id=o1&tag=hot", "/app/contacts", "?owner_id=o1&tag=hot", true],
    ["query typed (URL must update)", "/app/contacts?query=abc", "/app/contacts", "", false],
    ["filter cleared (URL must update)", "/app/contacts", "/app/contacts", "?owner_id=o1&tag=hot", false],
    ["pipeline mount, view=list round-trips", "/app/pipeline/p1?view=list", "/app/pipeline/p1", "?view=list", true],
    ["pipeline filter added", "/app/pipeline/p1?stage=s1&view=list", "/app/pipeline/p1", "?view=list", false],
    ["pipeline switch (pathname differs)", "/app/pipeline/p2?view=list", "/app/pipeline/p1", "?view=list", false],
    ["view toggled off (URL must update)", "/app/pipeline/p1", "/app/pipeline/p1", "?view=list", false],
  ])("%s", (label, target, pathname, search, expected) => {
    expect(isNoopNavigation(target, { pathname, search })).toBe(expected);
    // exact match only: no prefix or suffix tolerance (the guard would
    // otherwise eat real filter changes)
    expect(isNoopNavigation(target + "x", { pathname, search })).toBe(false);
  });
});

/**
 * Wiring assertions over ALL swept URL-sync call sites (the complete sweep:
 * these two effects are the only mount-driven same-URL writers in the tree —
 * every other router.replace/push site is a user action or guard to a
 * DIFFERENT URL, so it can neither loop nor wrongly skip). Structural
 * because the effects are mount-time (node-env vitest runs no effects); each
 * row asserts the guard is imported and sits before the dispatch.
 */
describe("anti-loop guard wiring over the swept URL-sync effects", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  it.each([
    [
      "contacts-view (contacts filter round-trip)",
      "components/features/contacts/contacts-view.tsx",
    ],
    [
      "kanban-screen (pipeline filters + view mode round-trip)",
      "components/features/kanban/kanban-screen.tsx",
    ],
  ])("%s guards its router.replace with isNoopNavigation", (_label, file) => {
    const src = readFileSync(path.join(root, file), "utf8");
    expect(src).toContain('from "@/lib/url-sync"'); // wired via the module
    const guardAt = src.indexOf("isNoopNavigation(target, window.location)");
    expect(guardAt).toBeGreaterThanOrEqual(0); // guard present
    const replaceAt = src.indexOf("router.replace(target");
    expect(replaceAt).toBeGreaterThan(guardAt); // guard precedes the dispatch
  });
});
