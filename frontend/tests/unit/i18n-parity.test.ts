import { describe, expect, it } from "vitest";
import { flatten, loadMessages } from "@/scripts/check-message-parity.mjs";

// CI is the gate (.github/workflows/ci.yml, frontend job); this mirrors it for
// instant local feedback (CLAUDE.md rule 4).
describe("message parity (CLAUDE.md rule 4)", () => {
  const en: [string, unknown][] = loadMessages("en");
  const bn: [string, unknown][] = loadMessages("bn");
  const enKeys = en.map(([key]) => key);
  const bnKeys = bn.map(([key]) => key);

  it("en.json and bn.json carry identical key sets", () => {
    expect([...bnKeys].sort()).toEqual([...enKeys].sort());
  });

  it("every message is a non-empty string", () => {
    for (const [, value] of [...en, ...bn]) {
      expect(typeof value).toBe("string");
      expect((value as string).trim().length).toBeGreaterThan(0);
    }
  });

  it("flatten produces dotted paths", () => {
    expect(Object.fromEntries(flatten({ a: { b: "x" } }))).toEqual({
      "a.b": "x",
    });
  });
});
