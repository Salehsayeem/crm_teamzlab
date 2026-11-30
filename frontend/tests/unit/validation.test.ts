import { describe, expect, it } from "vitest";

import { isEmail, normalizeTarget } from "@/lib/validation";
import { otpCells, sanitizeOtp, OTP_LENGTH } from "@/lib/otp";

describe("normalizeTarget (BD phone locked v1 + email)", () => {
  const okPhone = (raw: string, target = "+8801712345678") => {
    const r = normalizeTarget(raw);
    expect(r).toEqual({ ok: true, kind: "phone", target });
  };

  it("accepts the common local spellings and normalizes to E.164", () => {
    okPhone("+8801712345678");
    okPhone("8801712345678");
    okPhone("01712345678");
    okPhone("1712345678");
    okPhone("+880 1712-345 678");
    okPhone("01 7123-45678");
  });

  it("normalizes each prefix class independently", () => {
    okPhone("01812345678", "+8801812345678");
    okPhone("+880 1875-123456", "+8801875123456");
  });

  it("rejects invalid BD numbers", () => {
    expect(normalizeTarget("0171234567").ok).toBe(false); // 9 digits
    expect(normalizeTarget("01012345678").ok).toBe(false); // operator digit 0
    expect(normalizeTarget("01212345678").ok).toBe(false); // operator digit 2
    expect(normalizeTarget("not phone").ok).toBe(false);
    expect(normalizeTarget("").ok).toBe(false);
  });

  it("accepts emails (lowercased) and rejects junk", () => {
    expect(normalizeTarget("User@Example.COM")).toEqual({
      ok: true,
      kind: "email",
      target: "user@example.com",
    });
    expect(isEmail("a@b.co")).toBe(true);
    expect(isEmail("nope@@x")).toBe(false);
    expect(isEmail("01712345678")).toBe(false);
  });
});

describe("otp input helpers", () => {
  it("sanitizeOtp keeps digits and caps at 6 (paste degrades)", () => {
    expect(sanitizeOtp("1 2-3a456789")).toBe("123456");
    expect(sanitizeOtp("12")).toBe("12");
    expect(sanitizeOtp("")).toBe("");
    expect(OTP_LENGTH).toBe(6);
  });

  it("otpCells renders six boxes, filled then empty", () => {
    expect(otpCells("12")).toEqual(["1", "2", "", "", "", ""]);
    expect(otpCells("123456")).toEqual(["1", "2", "3", "4", "5", "6"]);
  });
});
