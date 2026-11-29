import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/lib/brand";

describe("brand", () => {
  it("exposes the product name used by shell metadata", () => {
    expect(APP_NAME).toBe("Bikri");
  });
});
