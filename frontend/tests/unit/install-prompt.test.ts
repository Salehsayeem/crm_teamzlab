import { describe, expect, it } from "vitest";

import { installDecision } from "@/components/shell/install-prompt";

describe("installDecision — event-gated install affordance (TECH §8)", () => {
  it.each([
    [true, false, true],
    [true, true, false],
    [false, false, false],
    [false, true, false],
  ])(
    "event=%s standalone=%s → affordance=%s",
    (hasEvent, standalone, expected) => {
      expect(installDecision(hasEvent, standalone)).toBe(expected);
    },
  );
});
