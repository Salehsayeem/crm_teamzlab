import { expect, test } from "@playwright/test";

// Scaffold smoke stub — real golden paths land with app routes (P3.5+).
// No browser launch needed until tests use page fixtures.
test("runner is wired", () => {
  expect(1).toBe(1);
});
